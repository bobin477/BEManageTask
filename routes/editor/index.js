const authenticate = require('../../middlewares/authenticate');
const requireRole = require('../../middlewares/requireRole');
const User = require('../../models/User');
const Task = require('../../models/Task');
const Notification = require('../../models/Notification');
const { emitToUser } = require('../../socket');

module.exports = async function (fastify, opts) {
  // Tất cả route editor cần authenticate + role editor hoặc admin
  fastify.addHook('preHandler', authenticate);
  fastify.addHook('preHandler', requireRole(['editor', 'admin']));

  const notifyAdmins = async (message, taskId = null) => {
    const admins = await User.find({ role: 'admin' }, '_id');
    if (admins.length === 0) return;
    const docs = admins.map((a) => ({
      userId: a._id,
      message,
      taskId,
      targetPath: taskId ? `/dashboard/manage-tasks?taskId=${taskId}` : '',
    }));
    const notifications = await Notification.insertMany(docs);
    notifications.forEach((n) => emitToUser(n.userId.toString(), 'new-notification', n));
  };

  // Lấy thông tin profile
  fastify.get('/me', async (request, reply) => {
    const user = await User.findById(request.user.id, '-password');
    if (!user) return reply.code(404).send({ error: 'User không tìm thấy' });
    return { user: { id: user._id, username: user.username, role: user.role, qrImage: user.qrImage || '', createdAt: user.createdAt } };
  });

  // Upload QR thanh toán
  fastify.post('/me/qr', async (request, reply) => {
    const data = await request.file();
    if (!data) return reply.code(400).send({ error: 'Vui lòng chọn ảnh QR' });

    const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
    if (!allowedTypes.includes(data.mimetype)) {
      return reply.code(400).send({ error: 'Chỉ chấp nhận ảnh PNG, JPG, WEBP' });
    }

    const buffer = await data.toBuffer();
    const base64 = `data:${data.mimetype};base64,${buffer.toString('base64')}`;

    const user = await User.findByIdAndUpdate(
      request.user.id,
      { qrImage: base64 },
      { new: true, select: '-password' }
    );
    if (!user) return reply.code(404).send({ error: 'User không tìm thấy' });
    return { message: 'Upload QR thành công', qrImage: user.qrImage };
  });

  // Xóa QR thanh toán
  fastify.delete('/me/qr', async (request, reply) => {
    await User.findByIdAndUpdate(request.user.id, { qrImage: '' });
    return { message: 'Xóa QR thành công' };
  });

  // Cập nhật hồ sơ cá nhân (đổi username, đổi password)
  fastify.put('/me', async (request, reply) => {
    const { username, currentPassword, newPassword } = request.body || {};
    const user = await User.findById(request.user.id);
    if (!user) return reply.code(404).send({ error: 'User không tìm thấy' });

    // Nếu muốn đổi password, phải nhập đúng password hiện tại
    if (newPassword) {
      if (!currentPassword) {
        return reply.code(400).send({ error: 'Vui lòng nhập mật khẩu hiện tại' });
      }
      if (user.password !== currentPassword) {
        return reply.code(400).send({ error: 'Mật khẩu hiện tại không đúng' });
      }
      if (newPassword.length < 3) {
        return reply.code(400).send({ error: 'Mật khẩu mới phải có ít nhất 3 ký tự' });
      }
      user.password = newPassword;
    }

    // Đổi username
    if (username && username !== user.username) {
      const existed = await User.findOne({ username });
      if (existed) return reply.code(409).send({ error: 'Username đã tồn tại' });
      user.username = username;
    }

    await user.save();
    return {
      message: 'Cập nhật hồ sơ thành công',
      user: { id: user._id, username: user.username, role: user.role, qrImage: user.qrImage || '', createdAt: user.createdAt }
    };
  });

  // Lấy danh sách task của editor
  fastify.get('/my-tasks', async (request, reply) => {
    const tasks = await Task.find({ assignedTo: request.user.id })
      .populate('customer', 'name company contact')
      .sort({ createdAt: -1 });
    return { tasks };
  });

  // Lấy chi tiết 1 task của editor
  fastify.get('/my-tasks/:id', async (request, reply) => {
    const task = await Task.findOne({ _id: request.params.id, assignedTo: request.user.id })
      .populate('customer', 'name company contact');
    if (!task) return reply.code(404).send({ error: 'Task không tìm thấy' });
    return { task };
  });

  // Editor cập nhật trạng thái task
  fastify.put('/my-tasks/:id/status', async (request, reply) => {
    const { status, projectLink } = request.body || {};
    if (!status || !['in-progress', 'completed'].includes(status)) {
      return reply.code(400).send({ error: 'Trạng thái không hợp lệ' });
    }
    const task = await Task.findOne({ _id: request.params.id, assignedTo: request.user.id });
    if (!task) return reply.code(404).send({ error: 'Task không tìm thấy' });

    // Khi hoàn thành phải có link dự án
    if (status === 'completed') {
      if (!projectLink || !projectLink.trim()) {
        return reply.code(400).send({ error: 'Vui lòng nhập link dự án' });
      }
      task.projectLink = projectLink.trim();
      task.feedback = ''; // xóa feedback cũ khi gửi lại
    }

    task.status = status;
    await task.save();

    const message = status === 'completed'
      ? `Editor đã gửi task "${task.title}" và chờ admin feedback`
      : `Editor đã cập nhật task "${task.title}" sang đang làm`;
    await notifyAdmins(message, task._id);

    return { message: 'Cập nhật trạng thái thành công', task };
  });

  // Editor cập nhật link dự án (khi đã gửi khách)
  fastify.put('/my-tasks/:id/link', async (request, reply) => {
    const { projectLink } = request.body || {};
    if (!projectLink || !projectLink.trim()) {
      return reply.code(400).send({ error: 'Vui lòng nhập link dự án' });
    }
    const task = await Task.findOne({ _id: request.params.id, assignedTo: request.user.id });
    if (!task) return reply.code(404).send({ error: 'Task không tìm thấy' });
    if (task.status !== 'completed') {
      return reply.code(400).send({ error: 'Chỉ có thể sửa link khi task đang ở trạng thái gửi khách' });
    }
    task.projectLink = projectLink.trim();
    await task.save();

    await notifyAdmins(`Editor đã cập nhật link dự án cho task "${task.title}"`, task._id);

    return { message: 'Cập nhật link thành công', task };
  });

  // Lấy thu nhập của editor
  fastify.get('/my-earnings', async (request, reply) => {
    const completedTasks = await Task.find({ assignedTo: request.user.id, status: 'done' });
    const total = completedTasks.reduce((sum, t) => sum + (t.price || 0), 0);
    return { tasks: completedTasks, total };
  });

  // ==================== NOTIFICATIONS ====================

  // Lấy danh sách thông báo
  fastify.get('/notifications', async (request, reply) => {
    const notifications = await Notification.find({ userId: request.user.id })
      .sort({ createdAt: -1 })
      .limit(50);
    const unreadCount = await Notification.countDocuments({ userId: request.user.id, read: false });
    return { notifications, unreadCount };
  });

  // Đánh dấu tất cả đã đọc
  fastify.put('/notifications/read-all', async (request, reply) => {
    await Notification.updateMany({ userId: request.user.id, read: false }, { read: true });
    return { message: 'Đã đánh dấu tất cả đã đọc' };
  });
};
