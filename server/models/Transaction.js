const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const TransactionSchema = new Schema({
  username: { type: String, required: true, index: true },
  amount: { type: Number, required: true },
  type: {
    type: String,
    enum: ['TASK_REWARD', 'MILESTONE_BONUS', 'WITHDRAWAL_HOLD', 'WITHDRAWAL_PAID', 'WITHDRAWAL_REFUND', 'ADMIN_ADJUSTMENT'],
    required: true,
    index: true
  },
  status: { type: String, enum: ['pending', 'completed', 'cancelled'], default: 'completed', index: true },
  sourceModel: String,
  sourceId: String,
  note: String,
  createdBy: String
}, { timestamps: true });

TransactionSchema.index({ username: 1, createdAt: -1 });
TransactionSchema.index({ sourceModel: 1, sourceId: 1, type: 1 });

module.exports = mongoose.model('Transaction', TransactionSchema);
