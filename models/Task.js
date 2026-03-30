const mongoose = require('mongoose');

const taskSchema = new mongoose.Schema({
  title: { type: String, required: true },
  description: { type: String, default: '' },
  assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null },
  videoType: {
    type: String,
    enum: ['short', 'long', 'ads'],
    default: 'short'
  },
  status: {
    type: String,
    enum: ['pending', 'in-progress', 'completed', 'sent-to-client', 'feedback', 'client-feedback', 'done'],
    default: 'pending'
  },
  projectLink: { type: String, default: '' },
  feedback: { type: String, default: '' },
  price: { type: Number, default: 0 },
  paid: { type: Boolean, default: false },
  deadline: { type: Date },
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Task', taskSchema);
