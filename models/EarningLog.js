const mongoose = require('mongoose');

const earningLogSchema = new mongoose.Schema({
  editorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  type: { type: String, enum: ['advance', 'pay'], required: true },
  amount: { type: Number, required: true },
  advanceUsed: { type: Number, default: 0 },
  taskCount: { type: Number, default: 0 },
  note: { type: String, default: '' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  createdAt: { type: Date, default: Date.now },
});

module.exports = mongoose.model('EarningLog', earningLogSchema);
