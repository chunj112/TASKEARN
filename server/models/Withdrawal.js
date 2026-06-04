const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const WithdrawalSchema = new Schema({
  username: { type: String, required: true, index: true },
  amount: { type: Number, required: true, min: 250000 },
  bankName: { type: String, required: true },
  bankAccount: { type: String, required: true },
  accountHolder: { type: String, required: true },
  status: { type: String, enum: ['pending', 'paid', 'rejected'], default: 'pending', index: true },
  adminNote: String,
  reviewedBy: String,
  reviewedAt: Date,
  paidAt: Date,
  legacyRequestId: { type: String, index: true }
}, { timestamps: true });

WithdrawalSchema.index({ username: 1, createdAt: -1 });

// API vẫn giữ tên /api/withdrawals, nhưng collection thật trong MongoDB là withdrawrequests để không tạo collection withdrawals dư.
module.exports = mongoose.model('Withdrawal', WithdrawalSchema, 'withdrawrequests');
