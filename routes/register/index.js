// routes/register/index.js

const User = require('../../models/User');

module.exports = async function (fastify, opts) {
  fastify.post('/register', async (request, reply) => {
    const { username, password } = request.body || {};
    if (!username || !password) {
      return reply.code(400).send({ error: 'Thiếu username hoặc password' });
    }
    // Luôn tạo user với role là 'editor'
    const userRole = 'editor';
    try {
      // Kiểm tra trùng username
      const existed = await User.findOne({ username });
      if (existed) {
        return reply.code(409).send({ error: 'Username đã tồn tại' });
      }
      // Tạo user mới
      const user = await User.create({ username, password, role: userRole });
      return { message: 'Đăng ký thành công', user: { id: user._id, username: user.username, role: user.role } };
    } catch (err) {
      return reply.code(500).send({ error: 'Lỗi server', detail: err.message });
    }
  });
}
