// routes/login/index.js

const User = require('../../models/User');
const jwt = require('jsonwebtoken');

module.exports = async function (fastify, opts) {
  fastify.post('/login', async (request, reply) => {
    const { username, password } = request.body || request.payload || {}
    if (!username || !password) {
      return reply.code(400).send({ error: 'Thiếu username hoặc password' })
    }
    // Kiểm tra user từ database
    const user = await User.findOne({ username });
    if (!user || user.password !== password) {
      return reply.code(401).send({ error: 'Sai thông tin đăng nhập' })
    }
    // Tạo JWT token
    const token = jwt.sign(
      { id: user._id, username: user.username, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );
    return {
      message: 'Đăng nhập thành công',
      token,
      user: { id: user._id, username: user.username, role: user.role }
    }
  })
}
