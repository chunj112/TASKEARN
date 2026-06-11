const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const SupportMessageSchema = new Schema({
  sender: { type: String, enum: ['user', 'admin', 'system'], required: true },
  text: { type: String, default: '', trim: true, maxlength: 2000 },
  imageUrl: String,
  imagePublicId: String,
  imageMimeType: String,
  imageSizeBytes: Number,
  readByUser: { type: Boolean, default: false },
  readByAdmin: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
}, { _id: true });

const SupportConversationSchema = new Schema({
  username: { type: String, required: true, index: true, lowercase: true, trim: true },
  name: { type: String, trim: true },
  status: { type: String, enum: ['open', 'closed'], default: 'open', index: true },
  messages: [SupportMessageSchema],
  userUnread: { type: Number, default: 0, min: 0 },
  adminUnread: { type: Number, default: 0, min: 0 },
  lastMessage: { type: String, default: '' },
  lastMessageAt: { type: Date, default: Date.now, index: true },
  closedAt: Date,
  closedBy: String
}, { timestamps: true });

SupportConversationSchema.index({ status: 1, lastMessageAt: -1 });
SupportConversationSchema.index({ username: 1, status: 1 });

module.exports = mongoose.model('SupportConversation', SupportConversationSchema);
