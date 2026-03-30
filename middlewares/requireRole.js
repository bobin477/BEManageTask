// middlewares/requireRole.js
module.exports = function(requiredRole) {
  return async (request, reply) => {
    // request.user được gán bởi middleware authenticate
    const user = request.user;
    if (!user) {
      return reply.code(401).send({ error: 'Chưa đăng nhập' });
    }
    // Hỗ trợ 1 role hoặc mảng roles
    const roles = Array.isArray(requiredRole) ? requiredRole : [requiredRole];
    if (!roles.includes(user.role)) {
      return reply.code(403).send({ error: 'Không đủ quyền truy cập' });
    }
  };
};
