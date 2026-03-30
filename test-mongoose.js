require('dotenv').config();
const mongoose = require('mongoose');

async function testConnection() {
  try {
    await mongoose.connect(process.env.DATABASE_URL);
    console.log('Kết nối MongoDB thành công với mongoose!');
    process.exit(0);
  } catch (err) {
    console.error('Kết nối MongoDB thất bại:', err);
    process.exit(1);
  }
}

testConnection();
