const authenticate = require('../../middlewares/authenticate');
const requireRole = require('../../middlewares/requireRole');
const User = require('../../models/User');
const Task = require('../../models/Task');
const Customer = require('../../models/Customer');
const Notification = require('../../models/Notification');
const EarningLog = require('../../models/EarningLog');
const { emitToUser } = require('../../socket');

module.exports = async function (fastify, opts) {
  // Tất cả route admin cần authenticate + role admin
  fastify.addHook('preHandler', authenticate);
  fastify.addHook('preHandler', requireRole('admin'));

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

  // Lấy danh sách tất cả user (có phân trang)
  fastify.get('/admin/users', async (request, reply) => {
    const page = Math.max(1, parseInt(request.query.page) || 1);
    const limit = Math.max(1, Math.min(100, parseInt(request.query.limit) || 10));
    const search = request.query.search || '';
    const role = request.query.role || '';
    const busy = request.query.busy || ''; // 'true' or 'false'

    const filter = {};
    if (search) {
      filter.username = { $regex: search, $options: 'i' };
    }
    if (role && ['admin', 'editor'].includes(role)) {
      filter.role = role;
    }

    // If filtering by busy status, we need to find users with/without active tasks first
    if (busy === 'true' || busy === 'false') {
      const busyUserIds = await Task.distinct('assignedTo', { status: { $in: ['pending', 'in-progress'] } });
      if (busy === 'true') {
        filter._id = { $in: busyUserIds };
      } else {
        filter._id = { $nin: busyUserIds };
      }
    }

    const total = await User.countDocuments(filter);
    const totalPages = Math.ceil(total / limit);
    const users = await User.find(filter, '-password')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit);

    // Đếm task chưa hoàn thành cho mỗi user
    const userIds = users.map(u => u._id);
    const busyCounts = await Task.aggregate([
      { $match: { assignedTo: { $in: userIds }, status: { $in: ['pending', 'in-progress'] } } },
      { $group: { _id: '$assignedTo', count: { $sum: 1 } } }
    ]);
    const busyMap = {};
    busyCounts.forEach(b => { busyMap[b._id.toString()] = b.count; });

    const usersWithStatus = users.map(u => ({
      ...u.toObject(),
      activeTasks: busyMap[u._id.toString()] || 0,
      isBusy: (busyMap[u._id.toString()] || 0) > 0,
    }));

    return { users: usersWithStatus, total, page, limit, totalPages };
  });

  // Cập nhật role user
  fastify.put('/admin/users/:id/role', async (request, reply) => {
    const { role } = request.body || {};
    if (!['admin', 'editor'].includes(role)) {
      return reply.code(400).send({ error: 'Role không hợp lệ (admin hoặc editor)' });
    }
    const user = await User.findByIdAndUpdate(
      request.params.id,
      { role },
      { new: true, select: '-password' }
    );
    if (!user) {
      return reply.code(404).send({ error: 'User không tìm thấy' });
    }
    return { message: 'Cập nhật role thành công', user };
  });

  // Admin cập nhật hồ sơ user (username, password, role)
  fastify.put('/admin/users/:id', async (request, reply) => {
    const { username, password, role } = request.body || {};
    const user = await User.findById(request.params.id);
    if (!user) return reply.code(404).send({ error: 'User không tìm thấy' });

    if (username && username !== user.username) {
      const existed = await User.findOne({ username });
      if (existed) return reply.code(409).send({ error: 'Username đã tồn tại' });
      user.username = username;
    }
    if (password) {
      if (password.length < 3) return reply.code(400).send({ error: 'Mật khẩu phải có ít nhất 3 ký tự' });
      user.password = password;
    }
    if (role) {
      if (!['admin', 'editor'].includes(role)) return reply.code(400).send({ error: 'Role không hợp lệ' });
      user.role = role;
    }

    await user.save();
    return {
      message: 'Cập nhật user thành công',
      user: { _id: user._id, username: user.username, role: user.role, createdAt: user.createdAt }
    };
  });

  // Xóa user
  fastify.delete('/admin/users/:id', async (request, reply) => {
    const user = await User.findByIdAndDelete(request.params.id);
    if (!user) {
      return reply.code(404).send({ error: 'User không tìm thấy' });
    }
    return { message: 'Xóa user thành công' };
  });

  // Xóa nhiều user
  fastify.post('/admin/users/bulk-delete', async (request, reply) => {
    const { ids } = request.body || {};
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return reply.code(400).send({ error: 'Vui lòng chọn ít nhất 1 user' });
    }
    const result = await User.deleteMany({ _id: { $in: ids } });
    // Xóa luôn task của các user bị xóa
    await Task.deleteMany({ assignedTo: { $in: ids } });
    return { message: `Đã xóa ${result.deletedCount} user` };
  });

  // Tạo user mới (admin)
  fastify.post('/admin/users', async (request, reply) => {
    const { username, password, role } = request.body || {};
    if (!username || !password) {
      return reply.code(400).send({ error: 'Thiếu username hoặc password' });
    }
    if (role && !['admin', 'editor'].includes(role)) {
      return reply.code(400).send({ error: 'Role không hợp lệ' });
    }
    const existed = await User.findOne({ username });
    if (existed) {
      return reply.code(409).send({ error: 'Username đã tồn tại' });
    }
    const user = await User.create({ username, password, role: role || 'editor' });
    return { message: 'Tạo user thành công', user: { id: user._id, username: user.username, role: user.role } };
  });

  // ==================== CUSTOMER ROUTES ====================

  // Lấy danh sách khách hàng
  fastify.get('/admin/customers', async (request, reply) => {
    const page = Math.max(1, parseInt(request.query.page) || 1);
    const limit = Math.max(1, Math.min(100, parseInt(request.query.limit) || 10));
    const search = (request.query.search || '').trim();

    const filter = {};
    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: 'i' } },
        { company: { $regex: search, $options: 'i' } },
        { contact: { $regex: search, $options: 'i' } },
      ];
    }

    const total = await Customer.countDocuments(filter);
    const totalPages = Math.ceil(total / limit);
    const customers = await Customer.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit);

    return { customers, total, page, limit, totalPages };
  });

  // Tạo khách hàng mới
  fastify.post('/admin/customers', async (request, reply) => {
    const { name, company, contact, note } = request.body || {};
    if (!name || !name.trim()) {
      return reply.code(400).send({ error: 'Vui lòng nhập tên khách hàng' });
    }

    const customer = await Customer.create({
      name: name.trim(),
      company: (company || '').trim(),
      contact: (contact || '').trim(),
      note: (note || '').trim(),
    });

    return { message: 'Tạo khách hàng thành công', customer };
  });

  // Cập nhật khách hàng
  fastify.put('/admin/customers/:id', async (request, reply) => {
    const { name, company, contact, note } = request.body || {};
    if (name !== undefined && !String(name).trim()) {
      return reply.code(400).send({ error: 'Tên khách hàng không được để trống' });
    }

    const customer = await Customer.findById(request.params.id);
    if (!customer) return reply.code(404).send({ error: 'Khách hàng không tìm thấy' });

    if (name !== undefined) customer.name = String(name).trim();
    if (company !== undefined) customer.company = String(company || '').trim();
    if (contact !== undefined) customer.contact = String(contact || '').trim();
    if (note !== undefined) customer.note = String(note || '').trim();

    await customer.save();
    return { message: 'Cập nhật khách hàng thành công', customer };
  });

  // Xóa khách hàng
  fastify.delete('/admin/customers/:id', async (request, reply) => {
    const inUse = await Task.exists({ customer: request.params.id });
    if (inUse) {
      return reply.code(400).send({ error: 'Không thể xóa khách hàng đang có task' });
    }

    const customer = await Customer.findByIdAndDelete(request.params.id);
    if (!customer) return reply.code(404).send({ error: 'Khách hàng không tìm thấy' });

    return { message: 'Xóa khách hàng thành công' };
  });

  // ==================== TASK ROUTES ====================

  // Lấy danh sách task (có phân trang)
  fastify.get('/admin/tasks', async (request, reply) => {
    const page = Math.max(1, parseInt(request.query.page) || 1);
    const limit = Math.max(1, Math.min(100, parseInt(request.query.limit) || 10));
    const status = request.query.status || '';
    const search = request.query.search || '';
    const assignedTo = request.query.assignedTo || '';
    const customer = request.query.customer || '';
    const videoType = request.query.videoType || '';

    const filter = {};
    if (status && ['pending', 'in-progress', 'completed', 'sent-to-client', 'feedback', 'client-feedback', 'done'].includes(status)) {
      filter.status = status;
    }
    if (search) {
      filter.title = { $regex: search, $options: 'i' };
    }
    if (assignedTo) {
      filter.assignedTo = assignedTo;
    }
    if (customer) {
      filter.customer = customer;
    }
    if (videoType && ['short', 'long', 'ads'].includes(videoType)) {
      filter.videoType = videoType;
    }

    const total = await Task.countDocuments(filter);
    const totalPages = Math.ceil(total / limit);
    const tasks = await Task.find(filter)
      .populate('assignedTo', 'username role')
      .populate('customer', 'name company contact')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit);

    return { tasks, total, page, limit, totalPages };
  });

  // Lấy chi tiết 1 task
  fastify.get('/admin/tasks/:id', async (request, reply) => {
    const task = await Task.findById(request.params.id)
      .populate('assignedTo', 'username role')
      .populate('customer', 'name company contact');
    if (!task) return reply.code(404).send({ error: 'Task không tìm thấy' });
    return { task };
  });

  // Tạo task mới
  fastify.post('/admin/tasks', async (request, reply) => {
    const { title, description, assignedTo, customer, videoType, price, deadline } = request.body || {};
    if (!title || !assignedTo) {
      return reply.code(400).send({ error: 'Thiếu tiêu đề hoặc người được giao' });
    }
    if (!customer) {
      return reply.code(400).send({ error: 'Vui lòng chọn khách hàng' });
    }
    if (!videoType || !['short', 'long', 'ads'].includes(videoType)) {
      return reply.code(400).send({ error: 'Loại video không hợp lệ' });
    }

    const editor = await User.findById(assignedTo);
    if (!editor) return reply.code(404).send({ error: 'User không tìm thấy' });

    const customerDoc = await Customer.findById(customer);
    if (!customerDoc) return reply.code(404).send({ error: 'Khách hàng không tìm thấy' });

    const task = await Task.create({
      title,
      description: description || '',
      assignedTo,
      customer,
      videoType,
      price: price || 0,
      deadline: deadline || null,
    });

    // Tạo thông báo cho editor
    const notif = await Notification.create({
      userId: assignedTo,
      message: `Bạn được giao task mới: "${title}"`,
      taskId: task._id,
      targetPath: `/dashboard/my-tasks?taskId=${task._id}`,
    });
    emitToUser(assignedTo, 'new-notification', notif);
    await notifyAdmins(`Task mới đã được tạo: "${title}"`, task._id);

    return { message: 'Tạo task thành công', task };
  });

  // Cập nhật task
  fastify.put('/admin/tasks/:id', async (request, reply) => {
    const { title, description, assignedTo, customer, videoType, status, price, deadline } = request.body || {};
    const task = await Task.findById(request.params.id);
    if (!task) return reply.code(404).send({ error: 'Task không tìm thấy' });

    const oldAssignedTo = task.assignedTo?.toString();

    if (title) task.title = title;
    if (description !== undefined) task.description = description;
    if (assignedTo) {
      const editor = await User.findById(assignedTo);
      if (!editor) return reply.code(404).send({ error: 'User không tìm thấy' });
      task.assignedTo = assignedTo;
    }
    if (customer !== undefined) {
      if (!customer) {
        task.customer = null;
      } else {
        const customerDoc = await Customer.findById(customer);
        if (!customerDoc) return reply.code(404).send({ error: 'Khách hàng không tìm thấy' });
        task.customer = customer;
      }
    }
    if (videoType && ['short', 'long', 'ads'].includes(videoType)) {
      task.videoType = videoType;
    }
    if (status && ['pending', 'in-progress', 'completed', 'sent-to-client', 'feedback', 'client-feedback', 'done'].includes(status)) {
      task.status = status;
    }
    if (price !== undefined) task.price = price;
    if (deadline !== undefined) task.deadline = deadline || null;

    await task.save();

    // Thông báo nếu giao cho editor mới
    if (assignedTo && assignedTo !== oldAssignedTo) {
      const notif = await Notification.create({
        userId: assignedTo,
        message: `Bạn được giao task: "${task.title}"`,
        taskId: task._id,
        targetPath: `/dashboard/my-tasks?taskId=${task._id}`,
      });
      emitToUser(assignedTo, 'new-notification', notif);
    }

    // Thông báo realtime khi task có chỉnh sửa
    const editorNotif = await Notification.create({
      userId: task.assignedTo,
      message: `Task "${task.title}" đã được admin cập nhật`,
      taskId: task._id,
      targetPath: `/dashboard/my-tasks?taskId=${task._id}`,
    });
    emitToUser(task.assignedTo.toString(), 'new-notification', editorNotif);
    await notifyAdmins(`Task "${task.title}" đã được cập nhật`, task._id);

    const populated = await Task.findById(task._id)
      .populate('assignedTo', 'username role')
      .populate('customer', 'name company contact');
    return { message: 'Cập nhật task thành công', task: populated };
  });

  // Gửi feedback cho task (chuyển status sang feedback)
  fastify.post('/admin/tasks/:id/feedback', async (request, reply) => {
    const { feedback } = request.body || {};
    if (!feedback || !feedback.trim()) {
      return reply.code(400).send({ error: 'Vui lòng nhập nội dung feedback' });
    }
    const { type } = request.body || {};
    const task = await Task.findById(request.params.id);
    if (!task) return reply.code(404).send({ error: 'Task không tìm thấy' });
    if (!['completed', 'sent-to-client', 'client-feedback'].includes(task.status)) {
      return reply.code(400).send({ error: 'Chỉ có thể feedback task đang chờ admin hoặc đã gửi khách' });
    }

    task.feedback = feedback.trim();
    task.status = type === 'client-feedback' ? 'client-feedback' : 'feedback';
    await task.save();

    // Thông báo realtime cho editor
    const notif = await Notification.create({
      userId: task.assignedTo,
      message: type === 'client-feedback'
        ? `Task "${task.title}" có feedback từ khách`
        : `Task "${task.title}" có feedback từ admin`,
      taskId: task._id,
      targetPath: `/dashboard/my-tasks?taskId=${task._id}`,
    });
    emitToUser(task.assignedTo.toString(), 'new-notification', notif);
    await notifyAdmins(`Task "${task.title}" đã được cập nhật feedback`, task._id);

    const populated = await Task.findById(task._id)
      .populate('assignedTo', 'username role')
      .populate('customer', 'name company contact');
    return { message: 'Gửi feedback thành công', task: populated };
  });

  // Admin cập nhật trạng thái gửi khách
  fastify.post('/admin/tasks/:id/send-client', async (request, reply) => {
    const task = await Task.findById(request.params.id);
    if (!task) return reply.code(404).send({ error: 'Task không tìm thấy' });
    if (!['completed', 'feedback'].includes(task.status)) {
      return reply.code(400).send({ error: 'Chỉ gửi khách khi task chờ admin hoặc có feedback admin' });
    }

    task.status = 'sent-to-client';
    await task.save();

    const notif = await Notification.create({
      userId: task.assignedTo,
      message: `Task "${task.title}" đã được admin gửi khách`,
      taskId: task._id,
      targetPath: `/dashboard/my-tasks?taskId=${task._id}`,
    });
    emitToUser(task.assignedTo.toString(), 'new-notification', notif);
    await notifyAdmins(`Task "${task.title}" đã chuyển sang trạng thái gửi khách`, task._id);

    const populated = await Task.findById(task._id)
      .populate('assignedTo', 'username role')
      .populate('customer', 'name company contact');
    return { message: 'Đã cập nhật trạng thái gửi khách', task: populated };
  });

  // Đánh dấu hoàn thành task
  fastify.post('/admin/tasks/:id/done', async (request, reply) => {
    const task = await Task.findById(request.params.id);
    if (!task) return reply.code(404).send({ error: 'Task không tìm thấy' });
    if (!['completed', 'sent-to-client', 'feedback', 'client-feedback'].includes(task.status)) {
      return reply.code(400).send({ error: 'Task chưa ở trạng thái phù hợp để hoàn thành' });
    }
    task.status = 'done';
    await task.save();

    const notif = await Notification.create({
      userId: task.assignedTo,
      message: `Task "${task.title}" đã hoàn thành!`,
      taskId: task._id,
      targetPath: `/dashboard/my-tasks?taskId=${task._id}`,
    });
    emitToUser(task.assignedTo.toString(), 'new-notification', notif);
    await notifyAdmins(`Task "${task.title}" đã được đánh dấu hoàn thành`, task._id);

    const populated = await Task.findById(task._id)
      .populate('assignedTo', 'username role')
      .populate('customer', 'name company contact');
    return { message: 'Task đã hoàn thành', task: populated };
  });

  // Xóa task
  fastify.delete('/admin/tasks/:id', async (request, reply) => {
    const task = await Task.findByIdAndDelete(request.params.id);
    if (!task) return reply.code(404).send({ error: 'Task không tìm thấy' });
    const notif = await Notification.create({
      userId: task.assignedTo,
      message: `Task "${task.title}" đã bị xóa bởi admin`,
      taskId: task._id,
      targetPath: `/dashboard/my-tasks?taskId=${task._id}`,
    });
    emitToUser(task.assignedTo.toString(), 'new-notification', notif);
    await notifyAdmins(`Task "${task.title}" đã bị xóa`, task._id);
    return { message: 'Xóa task thành công' };
  });

  // Xóa nhiều task
  fastify.post('/admin/tasks/bulk-delete', async (request, reply) => {
    const { ids } = request.body || {};
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return reply.code(400).send({ error: 'Vui lòng chọn ít nhất 1 task' });
    }
    const tasks = await Task.find({ _id: { $in: ids } }, 'title assignedTo');
    const result = await Task.deleteMany({ _id: { $in: ids } });
    for (const t of tasks) {
      const notif = await Notification.create({
        userId: t.assignedTo,
        message: `Task "${t.title}" đã bị xóa bởi admin`,
        taskId: t._id,
        targetPath: `/dashboard/my-tasks?taskId=${t._id}`,
      });
      emitToUser(t.assignedTo.toString(), 'new-notification', notif);
    }
    await notifyAdmins(`Đã xóa ${result.deletedCount} task`);
    return { message: `Đã xóa ${result.deletedCount} task` };
  });

  // Lấy danh sách editor (cho dropdown giao task)
  fastify.get('/admin/editors', async (request, reply) => {
    const editors = await User.find({}, '-password');
    // Đếm task chưa hoàn thành cho mỗi user
    const busyCounts = await Task.aggregate([
      { $match: { status: { $in: ['pending', 'in-progress'] } } },
      { $group: { _id: '$assignedTo', count: { $sum: 1 } } }
    ]);
    const busyMap = {};
    busyCounts.forEach(b => { busyMap[b._id.toString()] = b.count; });

    const result = editors.map(e => ({
      _id: e._id,
      username: e.username,
      role: e.role,
      activeTasks: busyMap[e._id.toString()] || 0,
      isBusy: (busyMap[e._id.toString()] || 0) > 0,
    }));
    return { editors: result };
  });

  // Thống kê thu nhập của tất cả editor
  fastify.get('/admin/earnings', async (request, reply) => {
    const search = request.query.search || '';

    // Tổng hợp thu nhập từ task completed chưa thanh toán
    const earningsAgg = await Task.aggregate([
      { $match: { status: 'done', paid: { $ne: true } } },
      {
        $group: {
          _id: '$assignedTo',
          totalEarnings: { $sum: '$price' },
          completedTasks: { $sum: 1 },
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'user',
        },
      },
      { $unwind: '$user' },
      ...(search
        ? [{ $match: { 'user.username': { $regex: search, $options: 'i' } } }]
        : []),
      { $sort: { totalEarnings: -1 } },
      {
        $project: {
          _id: 1,
          username: '$user.username',
          role: '$user.role',
          qrImage: '$user.qrImage',
          advanceBalance: '$user.advanceBalance',
          totalEarnings: 1,
          completedTasks: 1,
        },
      },
    ]);

    const editorsWithPayable = earningsAgg.map((e) => {
      const advanceBalance = e.advanceBalance || 0;
      const advanceUsed = Math.min(advanceBalance, e.totalEarnings || 0);
      return {
        ...e,
        advanceBalance,
        advanceUsed,
        payableNow: Math.max((e.totalEarnings || 0) - advanceUsed, 0),
      };
    });

    // Tổng tất cả
    const grandTotal = editorsWithPayable.reduce((s, e) => s + e.totalEarnings, 0);
    const grandPayable = editorsWithPayable.reduce((s, e) => s + e.payableNow, 0);
    const totalCompleted = editorsWithPayable.reduce((s, e) => s + e.completedTasks, 0);

    return { editors: editorsWithPayable, grandTotal, grandPayable, totalCompleted };
  });

  // Ứng tiền trước cho editor
  fastify.post('/admin/earnings/:editorId/advance', async (request, reply) => {
    const { editorId } = request.params;
    const amount = Number(request.body?.amount || 0);
    if (!amount || amount <= 0) {
      return reply.code(400).send({ error: 'Số tiền ứng phải lớn hơn 0' });
    }

    const editor = await User.findById(editorId);
    if (!editor) return reply.code(404).send({ error: 'Editor không tìm thấy' });

    editor.advanceBalance = (editor.advanceBalance || 0) + amount;
    await editor.save();

    await EarningLog.create({
      editorId: editor._id,
      type: 'advance',
      amount,
      note: `Ứng tiền trước cho ${editor.username}`,
      createdBy: request.user.id,
    });

    const notif = await Notification.create({
      userId: editor._id,
      message: `Bạn đã được ứng trước ${amount.toLocaleString('vi-VN')} VND`,
      targetPath: '/dashboard/earnings',
    });
    emitToUser(editor._id.toString(), 'new-notification', notif);

    return {
      message: `Đã ứng ${amount.toLocaleString('vi-VN')} VND cho ${editor.username}`,
      advanceBalance: editor.advanceBalance,
    };
  });

  // Lấy dữ liệu đối soát theo editor (task + log ứng/trả)
  fastify.get('/admin/earnings/:editorId/audit', async (request, reply) => {
    const { editorId } = request.params;
    const editor = await User.findById(editorId, 'username role advanceBalance');
    if (!editor) return reply.code(404).send({ error: 'Editor không tìm thấy' });

    const tasks = await Task.find({ assignedTo: editorId, status: 'done' })
      .select('_id title price paid createdAt deadline')
      .sort({ createdAt: -1 })
      .lean();

    const logs = await EarningLog.find({ editorId })
      .populate('createdBy', 'username role')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    const totalTasks = tasks.length;
    const paidTasks = tasks.filter((t) => t.paid).length;
    const unpaidTasks = totalTasks - paidTasks;
    const totalAmount = tasks.reduce((sum, t) => sum + (t.price || 0), 0);
    const paidAmount = tasks.filter((t) => t.paid).reduce((sum, t) => sum + (t.price || 0), 0);
    const unpaidAmount = tasks.filter((t) => !t.paid).reduce((sum, t) => sum + (t.price || 0), 0);
    const totalAdvanced = logs.filter((l) => l.type === 'advance').reduce((sum, l) => sum + (l.amount || 0), 0);
    const totalPaidOut = logs.filter((l) => l.type === 'pay').reduce((sum, l) => sum + (l.amount || 0), 0);

    return {
      editor,
      summary: {
        totalTasks,
        paidTasks,
        unpaidTasks,
        totalAmount,
        paidAmount,
        unpaidAmount,
        totalAdvanced,
        totalPaidOut,
        advanceBalance: editor.advanceBalance || 0,
      },
      tasks,
      logs,
    };
  });

  // Thanh toán cho editor (đánh dấu tất cả task completed chưa trả là đã trả)
  fastify.post('/admin/earnings/:editorId/pay', async (request, reply) => {
    const { editorId } = request.params;
    const editor = await User.findById(editorId);
    if (!editor) return reply.code(404).send({ error: 'Editor không tìm thấy' });

    const tasks = await Task.find({ assignedTo: editorId, status: 'done', paid: { $ne: true } });
    const totalEarnings = tasks.reduce((sum, t) => sum + (t.price || 0), 0);
    const advanceUsed = Math.min(editor.advanceBalance || 0, totalEarnings);
    const finalPay = Math.max(totalEarnings - advanceUsed, 0);

    const result = await Task.updateMany(
      { assignedTo: editorId, status: 'done', paid: { $ne: true } },
      { $set: { paid: true } }
    );

    editor.advanceBalance = Math.max((editor.advanceBalance || 0) - advanceUsed, 0);
    await editor.save();

    await EarningLog.create({
      editorId: editor._id,
      type: 'pay',
      amount: finalPay,
      advanceUsed,
      taskCount: result.modifiedCount,
      note: `Thanh toán ${editor.username} (${result.modifiedCount} task)`,
      createdBy: request.user.id,
    });

    const notif = await Notification.create({
      userId: editor._id,
      message: `Admin đã xác nhận thanh toán cho bạn: ${finalPay.toLocaleString('vi-VN')} VND`,
      targetPath: '/dashboard/earnings',
    });
    emitToUser(editor._id.toString(), 'new-notification', notif);

    return {
      message: `Đã thanh toán cho ${editor.username} (${result.modifiedCount} task). Ứng đã trừ: ${advanceUsed.toLocaleString('vi-VN')} VND`,
      finalPay,
      advanceUsed,
      advanceBalance: editor.advanceBalance,
    };
  });

  // Thống kê dashboard cho admin
  fastify.get('/admin/dashboard', async (request, reply) => {
    const totalUsers = await User.countDocuments();
    const totalEditors = await User.countDocuments({ role: 'editor' });
    const totalTasks = await Task.countDocuments();
    const pendingTasks = await Task.countDocuments({ status: 'pending' });
    const inProgressTasks = await Task.countDocuments({ status: 'in-progress' });
    const completedTasks = await Task.countDocuments({ status: { $in: ['completed', 'done'] } });
    const doneTasks = await Task.countDocuments({ status: 'done' });

    // Tổng tiền đã trả (task done)
    const paidAgg = await Task.aggregate([
      { $match: { status: 'done' } },
      { $group: { _id: null, total: { $sum: '$price' } } }
    ]);
    const totalPaid = paidAgg[0]?.total || 0;

    // Tổng tiền đang chờ (task pending + in-progress)
    const pendingAgg = await Task.aggregate([
      { $match: { status: { $in: ['pending', 'in-progress'] } } },
      { $group: { _id: null, total: { $sum: '$price' } } }
    ]);
    const totalPending = pendingAgg[0]?.total || 0;

    return {
      totalUsers,
      totalEditors,
      totalTasks,
      pendingTasks,
      inProgressTasks,
      completedTasks,
      doneTasks,
      totalPaid,
      totalPending,
      totalAll: totalPaid + totalPending,
    };
  });
};
