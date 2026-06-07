const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const { auth, adminOnly } = require('../middleware/auth');
const Transaction = require('../models/Transaction');
const Submission = require('../models/Submission');
const { runAtomic } = require('../utils/mongoTransaction');

function sanitizeUser(user) {
  if (!user) return null;
  const obj = user.toObject ? user.toObject() : user;
  obj.balance = Math.max(0, Number(obj.balance || 0));
  obj.totalIncome = Math.max(0, Number(obj.totalIncome || 0));
  obj.totalWithdrawn = Math.max(0, Number(obj.totalWithdrawn || 0));
  delete obj.password;
  delete obj.resetToken;
  delete obj.resetExpires;
  return obj;
}

function deletedUsernameFor(user) {
  return `${String(user.username || 'user')}__deleted__${String(user._id)}`;
}

router.get('/me', auth, async (req, res) => {
  try {
    const user = await User.findOne({ username: req.user.username, deleted: { $ne: true } });
    if (!user) return res.status(404).json({ error: 'Not found' });
    res.json(sanitizeUser(user));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error' });
  }
});


router.post('/me/claim-milestone', auth, async (req, res) => {
  const milestoneTaskCount = Number(process.env.MILESTONE_TASK_COUNT || 10);
  const milestoneBonus = Number(process.env.MILESTONE_BONUS || 50000);

  try {
    const result = await runAtomic(async (session) => {
      const approvedCount = await Submission.countDocuments({
        username: req.user.username,
        status: 'approved'
      }).session(session);

      if (approvedCount < milestoneTaskCount) {
        const error = new Error(`Bạn cần hoàn thành đủ ${milestoneTaskCount} nhiệm vụ đã được duyệt để nhận thưởng.`);
        error.status = 400;
        throw error;
      }

      const user = await User.findOneAndUpdate(
        {
          username: req.user.username,
          deleted: { $ne: true },
          role: { $ne: 'admin' },
          milestoneBonusesClaimed: { $ne: milestoneTaskCount }
        },
        {
          $inc: { balance: milestoneBonus, totalIncome: milestoneBonus },
          $addToSet: { milestoneBonusesClaimed: milestoneTaskCount }
        },
        { new: true, runValidators: true, session }
      );

      if (!user) {
        const existing = await User.findOne({ username: req.user.username, deleted: { $ne: true } }).session(session);
        if (!existing) { const error = new Error('Không tìm thấy user.'); error.status = 404; throw error; }
        if (existing.role === 'admin') { const error = new Error('Admin không nhận thưởng mốc nhiệm vụ.'); error.status = 403; throw error; }
        const error = new Error('Bạn đã nhận thưởng mốc này rồi.');
        error.status = 409;
        throw error;
      }

      await Transaction.create([{
        username: user.username,
        amount: milestoneBonus,
        type: 'MILESTONE_BONUS',
        status: 'completed',
        sourceModel: 'User',
        sourceId: `${user.username}:milestone:${milestoneTaskCount}`,
        createdBy: 'system',
        note: `User nhận thưởng mốc ${milestoneTaskCount} nhiệm vụ`
      }], { session });

      return { user, approvedCount };
    });

    return res.json({
      ok: true,
      milestoneTaskCount,
      milestoneBonus,
      approvedCount: result.approvedCount,
      user: sanitizeUser(result.user)
    });
  } catch (error) {
    console.error(error);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Server error' });
  }
});


router.get('/', auth, adminOnly, async (req, res) => {
  try {
    const { search } = req.query;
    // don't return admin accounts in the listing
    const baseFilter = { role: { $ne: 'admin' }, deleted: { $ne: true } };
    let query = baseFilter;
    if (search && typeof search === 'string' && search.trim().length) {
      // escape regex special chars
      const esc = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(esc, 'i');
      query = { $and: [ baseFilter, { $or: [ { username: regex }, { name: regex }, { email: regex }, { phone: regex } ] } ] };
    }
    const users = await User.find(query).sort({ createdAt: -1 }).limit(200);
    res.json(users.map(sanitizeUser));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/:username', auth, adminOnly, async (req, res) => {
  try {
    const user = await User.findOne({ username: req.params.username, deleted: { $ne: true } });
    if (!user) return res.status(404).json({ error: 'Not found' });
    res.json(sanitizeUser(user));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/', auth, adminOnly, async (req, res) => {
  try {
    const { username, password, name, email, phone, birth, role, banned } = req.body;
    if (!username || !password || !name) {
      return res.status(400).json({ error: 'Missing fields' });
    }
    const exists = await User.findOne({ username });
    if (exists) return res.status(400).json({ error: 'Username exists' });
    const hash = await bcrypt.hash(password, 10);
    const user = new User({
      username,
      password: hash,
      name,
      email,
      phone,
      birth,
      role: role === 'admin' ? 'admin' : 'user',
      banned: Boolean(banned),
    });
    await user.save();
    res.status(201).json(sanitizeUser(user));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/:username', auth, adminOnly, async (req, res) => {
  try {
    const user = await User.findOne({ username: req.params.username, deleted: { $ne: true } });
    if (!user) return res.status(404).json({ error: 'Not found' });

    const { password, name, email, phone, birth, banned, role } = req.body;
    if (typeof name === 'string') user.name = name;
    if (typeof email === 'string') user.email = email;
    if (typeof phone === 'string') user.phone = phone;
    if (typeof birth === 'string') user.birth = birth;
    if (typeof banned === 'boolean') user.banned = banned;
    if (role === 'user' || role === 'admin') user.role = role;
    if (password) user.password = await bcrypt.hash(password, 10);

    await user.save();
    res.json(sanitizeUser(user));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error' });
  }
});

router.patch('/:username/ban', auth, adminOnly, async (req, res) => {
  try {
    const user = await User.findOne({ username: req.params.username, deleted: { $ne: true } });
    if (!user) return res.status(404).json({ error: 'Not found' });
    user.banned = !user.banned;
    await user.save();
    res.json(sanitizeUser(user));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/me/withdraw', auth, async (req, res, next) => {
  // Backward-compatible endpoint. New code should call POST /api/withdrawals.
  req.url = '/';
  return require('./withdrawals')(req, res, next);
});

router.post('/:username/balance', auth, adminOnly, async (req, res) => {
  try {
    const { balance } = req.body;
    if (typeof balance !== 'number' || balance < 0) {
      return res.status(400).json({ error: 'Invalid balance (must be number ≥ 0)' });
    }

    const result = await runAtomic(async (session) => {
      const user = await User.findOne({ username: req.params.username, deleted: { $ne: true } }).session(session);
      if (!user) { const error = new Error('User not found'); error.status = 404; throw error; }

      const oldBalance = Number(user.balance || 0);
      const oldTotalIncome = Number(user.totalIncome || 0);
      const delta = balance - oldBalance;
      user.balance = balance;
      user.totalIncome = Math.max(0, oldTotalIncome + delta);
      await user.save({ session });

      await Transaction.create([{
        username: user.username,
        amount: delta,
        type: 'ADMIN_ADJUSTMENT',
        status: 'completed',
        sourceModel: 'User',
        sourceId: user.username,
        createdBy: req.user.username,
        note: `Admin chỉnh số dư: ${oldBalance} → ${balance}; tổng thu nhập: ${oldTotalIncome} → ${user.totalIncome}`
      }], { session });

      return { user, oldBalance };
    });

    console.log(`[ADMIN] Set balance for ${req.params.username}: ${result.oldBalance} → ${balance}`);
    res.json({ ok: true, user: sanitizeUser(result.user), message: `Balance updated: ${result.oldBalance} → ${balance}` });
  } catch (error) {
    console.error(error);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Server error' });
  }
});

router.delete('/:username', auth, adminOnly, async (req, res) => {
  try {
    const user = await User.findOne({ username: req.params.username, deleted: { $ne: true } });
    if (!user) return res.status(404).json({ error: 'Not found' });
    if (user.role === 'admin') return res.status(403).json({ error: 'Không thể xóa mềm tài khoản admin qua API này.' });
    user.deleted = true;
    user.deletedAt = new Date();
    user.deletedBy = req.user.username;
    user.banned = true;
    user.username = deletedUsernameFor(user);
    user.email = undefined;
    user.phone = undefined;
    user.resetToken = undefined;
    user.resetExpires = undefined;
    await user.save();
    res.json({ ok: true, user: sanitizeUser(user), message: 'Đã khóa và ẩn tài khoản user. Dữ liệu giao dịch/đơn vẫn được giữ để đối soát.' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
