
require('dotenv').config();
const mongoose = require('mongoose');
const fastify = require('fastify')({ logger: process.env.NODE_ENV !== 'production' })
const { Server } = require('socket.io');
const { setIO, userSockets } = require('./socket');

const PORT = Number(process.env.PORT || 3000);
const CORS_ORIGIN = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map((x) => x.trim())
  : true;
const IS_VERCEL = process.env.VERCEL === '1';
let dbConnectPromise = null;
let ioInitialized = false;
let fastifyReady = false;

fastify.register(require('@fastify/cors'), {
  origin: CORS_ORIGIN,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
})

fastify.register(require('@fastify/multipart'), {
  limits: { fileSize: 5 * 1024 * 1024 } // 5MB
})

fastify.get('/', async (request, reply) => {
  return { hello: 'world' }
})

// Route test trực tiếp
fastify.post('/test', async (request, reply) => {
  return { message: 'Test OK' }
})

// Đăng ký các route từ folder
fastify.register(require('./routes/register'))
fastify.register(require('./routes/login'))
fastify.register(require('./routes/admin'))
fastify.register(require('./routes/editor'))
fastify.register(require('./routes/chat'))

const ensureDbConnected = async () => {
  if (mongoose.connection.readyState === 1) return;
  if (!dbConnectPromise) {
    dbConnectPromise = mongoose.connect(process.env.DATABASE_URL, {
      serverSelectionTimeoutMS: 5000,
      maxPoolSize: 10,
    }).finally(() => {
      dbConnectPromise = null;
    });
  }
  await dbConnectPromise;
}

const initSocketServer = () => {
  if (ioInitialized) return;

  // Socket.IO is only initialized in long-running server mode.
  const io = new Server(fastify.server, {
    cors: { origin: true, credentials: true }
  });
  setIO(io);

  io.on('connection', (socket) => {
    socket.on('register', (userId) => {
      if (!userId) return;
      if (!userSockets.has(userId)) userSockets.set(userId, new Set());
      userSockets.get(userId).add(socket.id);
      socket.userId = userId;
    });

    socket.on('disconnect', () => {
      if (socket.userId && userSockets.has(socket.userId)) {
        userSockets.get(socket.userId).delete(socket.id);
        if (userSockets.get(socket.userId).size === 0) userSockets.delete(socket.userId);
      }
    });
  });

  ioInitialized = true;
}

const start = async () => {
  try {
    await ensureDbConnected();
    await fastify.listen({ port: PORT, host: '0.0.0.0' })
    initSocketServer();

    console.log(`Server listening on port ${PORT}`)
  } catch (err) {
    fastify.log.error(err)
    process.exit(1)
  }
}

if (IS_VERCEL) {
  module.exports = async (req, res) => {
    try {
      await ensureDbConnected();
      if (!fastifyReady) {
        await fastify.ready();
        fastifyReady = true;
      }
      fastify.server.emit('request', req, res);
    } catch (err) {
      console.error('Vercel handler error:', err);
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: 'Internal Server Error' }));
    }
  }
} else {
  start()
}
