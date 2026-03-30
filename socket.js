// Shared socket state — set after server starts
let io = null;
const userSockets = new Map();

module.exports = {
  getIO: () => io,
  setIO: (ioInstance) => { io = ioInstance; },
  userSockets,
  emitToUser: (userId, event, data) => {
    if (!io || !userId) return;
    const socketIds = userSockets.get(userId.toString());
    if (socketIds) {
      for (const sid of socketIds) {
        io.to(sid).emit(event, data);
      }
    }
  },
};
