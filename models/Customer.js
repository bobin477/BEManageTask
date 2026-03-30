const mongoose = require('mongoose');

const customerSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  company: { type: String, default: '', trim: true },
  contact: { type: String, default: '', trim: true },
  note: { type: String, default: '', trim: true },
  createdAt: { type: Date, default: Date.now },
}, {
  timestamps: false,
});

module.exports = mongoose.model('Customer', customerSchema);
