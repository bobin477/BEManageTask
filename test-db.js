
require('dotenv').config();
const { PrismaClient } = require('@prisma/client');

async function testConnection() {
  const prisma = new PrismaClient();
  try {
  await mongoose.connect(process.env.DATABASE_URL, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });
  console.log('Kết nối MongoDB thành công với mongoose!');
  process.exit(0);
  } catch (err) {
    console.error('Kết nối MongoDB thất bại:', err);
    process.exit(1);
  }
}

testConnection();
