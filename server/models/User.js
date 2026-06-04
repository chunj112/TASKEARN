const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const UserSchema = new Schema({
  username: { type: String, required: true, unique: true, trim: true, lowercase: true },
  password: { type: String, required: true },
  name: { type: String, trim: true },
  email: { type: String, required: false, unique: true, sparse: true, trim: true, lowercase: true },
  phone: { type: String, unique: true, sparse: true, trim: true },
  birth: String,
  banned: { type: Boolean, default: false },
  deleted: { type: Boolean, default: false, index: true },
  deletedAt: Date,
  deletedBy: String,
  role: { type: String, enum: ['user','admin'], default: 'user' },
  // Balance is always clamped to 0+. Reversals can reduce available balance, but must never create a negative balance.
  balance: { type: Number, default: 0, min: 0 },
  totalWithdrawn: { type: Number, default: 0, min: 0 },
  totalIncome: { type: Number, default: 0, min: 0 },
  completedTasksCount: { type: Number, default: 0, min: 0 },
  rejectedTasksCount: { type: Number, default: 0, min: 0 },
  completedBasicTaskCategories: [{ type: String }],
  milestoneBonusesClaimed: [{ type: Number }],
  createdIp: String,
  lastLoginAt: Date,
  bankInfo: {
    bankName: String,
    bankAccount: String,
    accountHolder: String
  },
  resetToken: String,
  resetExpires: Date
}, { timestamps: true });


UserSchema.pre('save', function(next) {
  if (typeof this.balance !== 'number' || Number.isNaN(this.balance) || this.balance < 0) this.balance = 0;
  if (typeof this.totalIncome !== 'number' || Number.isNaN(this.totalIncome) || this.totalIncome < 0) this.totalIncome = 0;
  if (typeof this.totalWithdrawn !== 'number' || Number.isNaN(this.totalWithdrawn) || this.totalWithdrawn < 0) this.totalWithdrawn = 0;
  if (typeof this.completedTasksCount !== 'number' || Number.isNaN(this.completedTasksCount) || this.completedTasksCount < 0) this.completedTasksCount = 0;
  if (typeof this.rejectedTasksCount !== 'number' || Number.isNaN(this.rejectedTasksCount) || this.rejectedTasksCount < 0) this.rejectedTasksCount = 0;
  next();
});

UserSchema.index({ role: 1, deleted: 1, createdAt: -1 });

module.exports = mongoose.model('User', UserSchema);
