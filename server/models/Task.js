const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const TaskSchema = new Schema({
  id: { type: String, required: true, unique: true, trim: true },
  name: { type: String, required: true, trim: true },
  icon: String,
  iconClass: String,
  category: { type: String, required: true, trim: true, index: true },
  reward: { type: Number, default: 0, min: 0 },
  desc: String,
  instructions: [{
    title: String,
    text: String,
    tagTitle: String,
    tagText: String,
    linkUrl: String,
    linkLabel: String,
    imageUrl: String,
    imageAlt: String,
    links: [{ url: String, label: String }],
    images: [{ url: String, alt: String }],
    samples: [{ title: String, text: String }]
  }],
  instructionWarning: String,
  note: String,
  isBasic: { type: Boolean, default: true, index: true },
  isActive: { type: Boolean, default: true, index: true },
  maxSubmissionsPerUser: { type: Number, default: 1, min: 0 },
  sortOrder: { type: Number, default: 0 }
}, { timestamps: true });

TaskSchema.index({ isActive: 1, sortOrder: 1, createdAt: 1 });

module.exports = mongoose.model('Task', TaskSchema);
