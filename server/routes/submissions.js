const express = require('express');
const router = express.Router();
const Submission = require('../models/Submission');
const Task = require('../models/Task');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const { auth, adminOnly } = require('../middleware/auth');
const multer = require('multer');
const { normalizeSubmissionImages, normalizeSubmissionFiles, MAX_IMAGE_BYTES, MAX_IMAGES_PER_SUBMISSION } = require('../utils/mediaStorage');
const rateLimit = require('../middleware/rateLimit');
const { runAtomic } = require('../utils/mongoTransaction');

const uploadProofImages = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_IMAGE_BYTES,
    files: MAX_IMAGES_PER_SUBMISSION
  },
  fileFilter(req, file, callback) {
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.mimetype || '')) {
      return callback(new Error('Chỉ hỗ trợ ảnh PNG, JPG/JPEG hoặc WEBP.'));
    }
    return callback(null, true);
  }
});

function handleMulterError(err, req, res, next) {
  if (!err) return next();
  if (err instanceof multer.MulterError) {
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? `Mỗi ảnh phải nhỏ hơn ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MB.`
      : err.code === 'LIMIT_FILE_COUNT'
        ? `Tối đa ${MAX_IMAGES_PER_SUBMISSION} ảnh cho mỗi đơn.`
        : 'Dữ liệu upload không hợp lệ.';
    return res.status(400).json({ error: message });
  }
  return res.status(400).json({ error: err.message || 'Dữ liệu upload không hợp lệ.' });
}

function taskLocksByCategory(task) {
  return Boolean(task && task.isBasic && String(task.category || '').toLowerCase() !== 'bank');
}

function exposeSubmission(sub) {
  const obj = sub.toObject ? sub.toObject() : sub;
  if (Array.isArray(obj.screenshots)) {
    obj.screenshots = obj.screenshots.map(img => {
      if (typeof img === 'string') return img;
      return img?.url || '';
    }).filter(Boolean);
  }
  return obj;
}

router.post('/', auth, rateLimit({ windowMs: 60_000, max: 8, keyPrefix: 'submit' }), uploadProofImages.array('screenshots', MAX_IMAGES_PER_SUBMISSION), handleMulterError, async (req,res)=>{
  try{
    const { taskId, name, phone, birth, proofText } = req.body;
    const uploadedFiles = Array.isArray(req.files) ? req.files : [];
    const screenshots = Array.isArray(req.body?.screenshots) ? req.body.screenshots : (req.body?.screenshots ? [req.body.screenshots] : []);
    if (!taskId || (!uploadedFiles.length && screenshots.length === 0)) {
      return res.status(400).json({ error: 'Thiếu nhiệm vụ hoặc ảnh minh chứng.' });
    }

    const task = await Task.findOne({ id: taskId, isActive: true });
    if (!task) {
      const pausedTask = await Task.findOne({ id: taskId });
      return res.status(404).json({
        error: pausedTask
          ? 'Nhiệm vụ này đang bị tạm dừng, user không thể nộp bằng chứng.'
          : 'Nhiệm vụ không tồn tại trong database. Vui lòng tải lại trang hoặc nhờ admin tạo lại nhiệm vụ.'
      });
    }

    if (taskLocksByCategory(task)) {
      const duplicated = await Submission.findOne({
        username: req.user.username,
        taskCategory: task.category,
        isBasicTask: true,
        status: { $in: ['pending', 'approved'] }
      });
      if (duplicated) {
        return res.status(409).json({ error: duplicated.status === 'pending' ? 'Bạn đã gửi nhiệm vụ cơ bản cùng nhóm và đang chờ duyệt.' : 'Bạn đã hoàn thành nhóm nhiệm vụ cơ bản này rồi.' });
      }
    } else {
      const limit = Number(task.maxSubmissionsPerUser || 1);
      if (limit > 0) {
        const existingCount = await Submission.countDocuments({
          username: req.user.username,
          taskId: task.id,
          status: { $in: ['pending', 'approved'] }
        });
        if (existingCount >= limit) {
          return res.status(409).json({ error: 'Bạn đã đạt giới hạn gửi cho nhiệm vụ này.' });
        }
      }
    }

    const normalizedImages = uploadedFiles.length ? await normalizeSubmissionFiles(uploadedFiles) : await normalizeSubmissionImages(screenshots);
    const hashes = normalizedImages.map(img => img.hash);
    const duplicateImage = await Submission.findOne({
      username: { $ne: req.user.username },
      'screenshots.hash': { $in: hashes },
      status: { $in: ['pending', 'approved'] }
    }).select('_id username taskId status');

    const sub = new Submission({
      username: req.user.username,
      taskId: task.id,
      taskCategory: task.category,
      isBasicTask: Boolean(task.isBasic),
      name,
      phone,
      birth,
      screenshots: normalizedImages,
      proofText,
      rewardAmount: Number(task.reward || 0),
      bonusAmount: 0,
      paidAmount: 0,
      rejectionReason: duplicateImage ? `Cảnh báo hệ thống: ảnh có thể trùng với đơn ${duplicateImage._id}. Admin cần kiểm tra thủ công.` : undefined
    });
    await sub.save();
    res.status(201).json(exposeSubmission(sub));
  }catch(err){
    console.error('Submission error:', err.message);
    const status = /ảnh|image|Tối đa|nhỏ hơn|hỗ trợ|Cloudinary/i.test(err.message) ? 400 : 500;
    res.status(status).json({ error: status === 400 ? err.message : 'Server error' });
  }
});

router.get('/', auth, adminOnly, async (req,res)=>{
  try {
    const { status, username } = req.query;
    const filter = {};
    if (status && ['pending','approved','rejected'].includes(status)) filter.status = status;
    if (username) filter.username = String(username).toLowerCase();
    const subs = await Submission.find(filter).sort({ submittedAt: -1 }).limit(500);
    res.json(subs.map(exposeSubmission));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/mine', auth, async (req, res) => {
  try {
    const subs = await Submission.find({ username: req.user.username }).sort({ submittedAt: -1 }).limit(200);
    res.json(subs.map(exposeSubmission));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/:id', auth, async (req, res) => {
  try {
    const sub = await Submission.findById(req.params.id);
    if (!sub) return res.status(404).json({ error: 'Not found' });
    if (req.user.role !== 'admin' && sub.username !== req.user.username) return res.status(403).json({ error: 'Forbidden' });
    res.json(exposeSubmission(sub));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/:id/approve', auth, adminOnly, async (req,res)=>{
  try{
    const result = await runAtomic(async (session) => {
      const sub = await Submission.findById(req.params.id).session(session);
      if (!sub) { const error = new Error('Not found'); error.status = 404; throw error; }
      if (sub.status === 'approved') return { ok: true, submission: exposeSubmission(sub), message: 'Đơn đã được duyệt trước đó.' };
      if (sub.status !== 'pending') { const error = new Error('Chỉ có thể duyệt đơn đang pending.'); error.status = 409; throw error; }

      const task = await Task.findOne({ id: sub.taskId }).session(session);
      const user = await User.findOne({ username: sub.username, deleted: { $ne: true } }).session(session);
      if (!task || !user) { const error = new Error('Không tìm thấy task hoặc user.'); error.status = 404; throw error; }

      const reward = Number(sub.rewardAmount || task.reward || 0);
      const total = reward;

      sub.status = 'approved';
      sub.rewardAmount = reward;
      sub.bonusAmount = 0;
      sub.paidAmount = total;
      sub.reviewedBy = req.user.username;
      sub.reviewedAt = new Date();
      sub.rejectionReason = undefined;

      user.balance = Number(user.balance || 0) + total;
      user.totalIncome = Number(user.totalIncome || 0) + total;
      user.completedTasksCount = Number(user.completedTasksCount || 0) + 1;
      if (sub.isBasicTask && sub.taskCategory && sub.taskCategory !== 'bank' && !user.completedBasicTaskCategories.includes(sub.taskCategory)) {
        user.completedBasicTaskCategories.push(sub.taskCategory);
      }

      await sub.save({ session });
      await user.save({ session });

      await Transaction.create([{ username: user.username, amount: reward, type: 'TASK_REWARD', status: 'completed', sourceModel: 'Submission', sourceId: String(sub._id), createdBy: req.user.username, note: `Duyệt nhiệm vụ ${sub.taskId}` }], { session });
      return { ok: true, submission: exposeSubmission(sub) };
    });
    res.json(result);
  }catch(err){ console.error(err); res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' }); }
});

router.post('/:id/reject', auth, adminOnly, async (req,res)=>{
  try{
    const reason = String(req.body?.reason || '').trim();
    const reasonNote = reason || 'Admin không nhập lý do cụ thể.';

    const result = await runAtomic(async (session) => {
      const sub = await Submission.findById(req.params.id).session(session);
      if (!sub) { const error = new Error('Không tìm thấy đơn cần từ chối.'); error.status = 404; throw error; }

      if (sub.status === 'rejected') {
        sub.rejectionReason = reason || undefined;
        sub.reviewedBy = req.user.username;
        sub.reviewedAt = new Date();
        await sub.save({ session });
        return { ok: true, submission: exposeSubmission(sub), message: 'Đơn đã bị từ chối trước đó. Đã cập nhật lại lý do từ chối.' };
      }

      const previousStatus = sub.status;
      const user = await User.findOne({ username: sub.username, deleted: { $ne: true } }).session(session);
      if (!user) { const error = new Error('Không tìm thấy user của đơn này.'); error.status = 404; throw error; }

      let reversedAmount = 0;
      if (previousStatus === 'approved') {
        const task = await Task.findOne({ id: sub.taskId }).session(session);
        const fallbackReward = Number(task?.reward || 0);
        reversedAmount = Number(sub.paidAmount || (Number(sub.rewardAmount || 0) + Number(sub.bonusAmount || 0)) || fallbackReward || 0);

        if (reversedAmount > 0) {
          const currentBalance = Math.max(0, Number(user.balance || 0));
          const actualDeducted = Math.min(currentBalance, reversedAmount);
          user.balance = Math.max(0, currentBalance - actualDeducted);
          user.totalIncome = Math.max(0, Number(user.totalIncome || 0) - reversedAmount);
        }

        user.completedTasksCount = Math.max(0, Number(user.completedTasksCount || 0) - 1);

        if (sub.isBasicTask && sub.taskCategory && sub.taskCategory !== 'bank') {
          const stillHasApprovedCategory = await Submission.exists({
            _id: { $ne: sub._id },
            username: sub.username,
            taskCategory: sub.taskCategory,
            isBasicTask: true,
            status: 'approved'
          }).session(session);
          if (!stillHasApprovedCategory) {
            user.completedBasicTaskCategories = (user.completedBasicTaskCategories || []).filter(c => c !== sub.taskCategory);
          }
        }
      }

      user.rejectedTasksCount = Number(user.rejectedTasksCount || 0) + 1;

      sub.status = 'rejected';
      sub.rejectionReason = reason || undefined;
      sub.reviewedBy = req.user.username;
      sub.reviewedAt = new Date();

      await sub.save({ session });
      await user.save({ session });

      if (previousStatus === 'approved' && reversedAmount > 0) {
        await Transaction.create([{
          username: user.username,
          amount: -reversedAmount,
          type: 'ADMIN_ADJUSTMENT',
          status: 'completed',
          sourceModel: 'Submission',
          sourceId: String(sub._id),
          createdBy: req.user.username,
          note: `Thu hồi tiền do từ chối lại đơn đã duyệt${reason ? ': ' + reason : ''}`
        }], { session });
      }

      return { ok: true, reversedAmount, submission: exposeSubmission(sub) };
    });
    res.json(result);
  }catch(err){
    console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
  }
});


module.exports = router;
