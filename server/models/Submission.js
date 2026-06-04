const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const ProofImageSchema = new Schema({
  url: { type: String, required: true },
  publicId: String,
  mimeType: String,
  sizeBytes: Number,
  hash: { type: String, index: true },
  uploadedAt: { type: Date, default: Date.now }
}, { _id: false });

const SubmissionSchema = new Schema({
  username: { type: String, required: true, index: true },
  taskId: { type: String, required: true, index: true },
  taskCategory: { type: String, index: true },
  isBasicTask: { type: Boolean, default: true, index: true },
  status: { type: String, enum: ['pending','approved','rejected'], default: 'pending', index: true },
  submittedAt: { type: Date, default: Date.now },
  name: String,
  phone: String,
  birth: String,
  screenshots: [ProofImageSchema],
  proofText: String,
  rejectionReason: String,
  reviewedBy: String,
  reviewedAt: Date,
  rewardAmount: { type: Number, default: 0, min: 0 },
  bonusAmount: { type: Number, default: 0, min: 0 },
  paidAmount: { type: Number, default: 0, min: 0 }
}, { timestamps: true });

SubmissionSchema.index({ username: 1, taskCategory: 1, status: 1 });
SubmissionSchema.index({ username: 1, taskId: 1, status: 1 });

module.exports = mongoose.model('Submission', SubmissionSchema);
