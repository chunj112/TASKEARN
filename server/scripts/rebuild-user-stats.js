require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const User = require('../models/User');
const Submission = require('../models/Submission');
const Task = require('../models/Task');

const MONGO_URI = process.env.MONGODB_URI || process.env.MONGO_URI || 'mongodb://localhost:27017/taskearn';

async function main() {
  await mongoose.connect(MONGO_URI);
  const users = await User.find({});
  for (const user of users) {
    const approved = await Submission.find({ username: user.username, status: 'approved' });
    const rejectedCount = await Submission.countDocuments({ username: user.username, status: 'rejected' });
    const categories = new Set();
    for (const sub of approved) {
      let category = sub.taskCategory;
      let isBasic = sub.isBasicTask;
      if (!category) {
        const task = await Task.findOne({ id: sub.taskId });
        category = task?.category;
        isBasic = task?.isBasic !== false;
      }
      if (isBasic && category) categories.add(category);
    }
    user.completedTasksCount = approved.length;
    user.rejectedTasksCount = rejectedCount;
    user.completedBasicTaskCategories = Array.from(categories);
    await user.save();
    console.log(`Updated ${user.username}: approved=${approved.length}, rejected=${rejectedCount}`);
  }
  await mongoose.disconnect();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
