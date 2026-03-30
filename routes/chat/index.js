const authenticate = require('../../middlewares/authenticate');
const User = require('../../models/User');
const Message = require('../../models/Message');
const Notification = require('../../models/Notification');
const { emitToUser } = require('../../socket');

module.exports = async function (fastify, opts) {
  fastify.addHook('preHandler', authenticate);

  // Danh sách user để chat + số tin nhắn chưa đọc
  fastify.get('/chat/users', async (request, reply) => {
    const me = request.user.id;
    const users = await User.find({ _id: { $ne: me } }, 'username role').sort({ username: 1 });

    const unreadAgg = await Message.aggregate([
      { $match: { toUser: request.user.id, read: false } },
      { $group: { _id: '$fromUser', unread: { $sum: 1 } } }
    ]);

    const unreadMap = {};
    unreadAgg.forEach((r) => {
      unreadMap[r._id.toString()] = r.unread;
    });

    return {
      users: users.map((u) => ({
        _id: u._id,
        username: u.username,
        role: u.role,
        unread: unreadMap[u._id.toString()] || 0,
      }))
    };
  });

  // Lấy hội thoại với 1 user
  fastify.get('/chat/messages/:userId', async (request, reply) => {
    const me = request.user.id;
    const other = request.params.userId;

    const user = await User.findById(other, 'username role');
    if (!user) return reply.code(404).send({ error: 'User không tìm thấy' });

    const messages = await Message.find({
      $or: [
        { fromUser: me, toUser: other },
        { fromUser: other, toUser: me },
      ],
    })
      .sort({ createdAt: 1 })
      .limit(300);

    await Message.updateMany({ fromUser: other, toUser: me, read: false }, { read: true });

    return { user, messages };
  });

  // Gửi tin nhắn
  fastify.post('/chat/messages', async (request, reply) => {
    const { toUserId, content } = request.body || {};
    const fromUserId = request.user.id;

    if (!toUserId || !content || !content.trim()) {
      return reply.code(400).send({ error: 'Thiếu người nhận hoặc nội dung' });
    }
    if (toUserId === fromUserId) {
      return reply.code(400).send({ error: 'Không thể nhắn cho chính mình' });
    }

    const toUser = await User.findById(toUserId, 'username role');
    if (!toUser) return reply.code(404).send({ error: 'Người nhận không tồn tại' });

    const fromUser = await User.findById(fromUserId, 'username role');

    const message = await Message.create({
      fromUser: fromUserId,
      toUser: toUserId,
      content: content.trim(),
    });

    const payload = {
      _id: message._id,
      fromUser: message.fromUser,
      toUser: message.toUser,
      content: message.content,
      read: message.read,
      createdAt: message.createdAt,
    };

    emitToUser(toUserId, 'chat:new-message', payload);
    emitToUser(fromUserId, 'chat:new-message', payload);

    const notif = await Notification.create({
      userId: toUserId,
      message: `Tin nhắn mới từ ${fromUser?.username || 'user'}`,
      targetPath: `/dashboard/chat?userId=${fromUserId}`,
    });
    emitToUser(toUserId, 'new-notification', notif);

    return { message: 'Gửi tin nhắn thành công', data: payload };
  });
};
