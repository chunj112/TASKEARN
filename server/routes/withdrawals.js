const express = require('express');
const router = express.Router();
const User = require('../models/User');
const Submission = require('../models/Submission');
const Withdrawal = require('../models/Withdrawal');
const Transaction = require('../models/Transaction');
const { auth, adminOnly } = require('../middleware/auth');
const rateLimit = require('../middleware/rateLimit');
const { runAtomic } = require('../utils/mongoTransaction');

const MIN_WITHDRAW = Number(process.env.MIN_WITHDRAW || 250000);
const MIN_APPROVED_TASKS = Number(process.env.MIN_APPROVED_TASKS || 10);

function expose(item) {
  return item?.toObject ? item.toObject() : item;
}


router.post('/', auth, rateLimit({ windowMs: 60_000, max: 5, keyPrefix: 'withdraw' }), async (req, res) => {
  try {
    const { amount, bank, bankName, account, bankAccount, owner, accountHolder } = req.body;
    const parsedAmount = Number.parseInt(amount, 10) || 0;
    const finalBankName = String(bankName || bank || '').trim();
    const finalBankAccount = String(bankAccount || account || '').trim();
    const finalAccountHolder = String(accountHolder || owner || '').trim();

    if (!finalBankName || !finalBankAccount || !finalAccountHolder) return res.status(400).json({ error: 'Thiếu thông tin ngân hàng.' });
    if (parsedAmount < MIN_WITHDRAW) return res.status(400).json({ error: `Số tiền rút tối thiểu là ${MIN_WITHDRAW}.` });

    const result = await runAtomic(async (session) => {
      const user = await User.findOne({ username: req.user.username, deleted: { $ne: true } }).session(session);
      if (!user) { const error = new Error('Không tìm thấy user.'); error.status = 404; throw error; }
      if (Number(user.balance || 0) < 0) { const error = new Error('Tài khoản đang bị thu hồi tiền, chưa thể tạo yêu cầu rút mới.'); error.status = 400; throw error; }

      if ((user.balance || 0) < parsedAmount) { const error = new Error('Số dư không đủ.'); error.status = 400; throw error; }
      const approvedTasks = await Submission.countDocuments({ username: user.username, status: 'approved' }).session(session);
      if (approvedTasks < MIN_APPROVED_TASKS) { const error = new Error(`Cần tối thiểu ${MIN_APPROVED_TASKS} nhiệm vụ đã duyệt để rút tiền.`); error.status = 400; throw error; }

      const pendingWithdrawal = await Withdrawal.findOne({ username: user.username, status: 'pending' }).session(session);
      if (pendingWithdrawal) { const error = new Error('Bạn đang có một yêu cầu rút tiền chờ duyệt.'); error.status = 409; throw error; }

      const [withdrawal] = await Withdrawal.create([{
        username: user.username,
        amount: parsedAmount,
        bankName: finalBankName,
        bankAccount: finalBankAccount,
        accountHolder: finalAccountHolder
      }], { session });

      user.balance = Math.max(0, Number(user.balance || 0) - parsedAmount);
      user.bankInfo = { bankName: finalBankName, bankAccount: finalBankAccount, accountHolder: finalAccountHolder };
      await user.save({ session });

      await Transaction.create([{
        username: user.username,
        amount: -parsedAmount,
        type: 'WITHDRAWAL_HOLD',
        status: 'pending',
        sourceModel: 'Withdrawal',
        sourceId: String(withdrawal._id),
        note: 'Giữ số dư khi user tạo yêu cầu rút tiền'
      }], { session });

      return { withdrawal, user };
    });

    res.status(201).json({ ok: true, withdrawal: expose(result.withdrawal), user: expose(result.user) });
  } catch (error) {
    console.error(error);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Server error' });
  }
});

router.get('/mine', auth, async (req, res) => {
  try {
    const withdrawals = await Withdrawal.find({ username: req.user.username }).sort({ createdAt: -1 }).limit(100);
    res.json(withdrawals.map(expose));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/', auth, adminOnly, async (req, res) => {
  try {
    const { status, username } = req.query;
    const filter = {};
    if (status && ['pending','paid','rejected'].includes(status)) filter.status = status;
    if (username) filter.username = String(username).toLowerCase();
    const withdrawals = await Withdrawal.find(filter).sort({ createdAt: -1 }).limit(500);
    res.json(withdrawals.map(expose));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/:id/paid', auth, adminOnly, async (req, res) => {
  try {
    const result = await runAtomic(async (session) => {
      const withdrawal = await Withdrawal.findById(req.params.id).session(session);
      if (!withdrawal) { const error = new Error('Không tìm thấy yêu cầu rút tiền.'); error.status = 404; throw error; }
      if (withdrawal.status !== 'pending') { const error = new Error('Yêu cầu này không còn ở trạng thái pending.'); error.status = 409; throw error; }

      withdrawal.status = 'paid';
      withdrawal.reviewedBy = req.user.username;
      withdrawal.reviewedAt = new Date();
      withdrawal.paidAt = new Date();
      withdrawal.adminNote = String(req.body?.note || '').trim();
      await withdrawal.save({ session });

      await Transaction.updateOne(
        { sourceModel: 'Withdrawal', sourceId: String(withdrawal._id), type: 'WITHDRAWAL_HOLD' },
        { $set: { status: 'completed', createdBy: req.user.username } },
        { session }
      );
      await Transaction.create([{ username: withdrawal.username, amount: 0, type: 'WITHDRAWAL_PAID', status: 'completed', sourceModel: 'Withdrawal', sourceId: `${withdrawal._id}:paid`, createdBy: req.user.username, note: 'Admin xác nhận đã chuyển khoản' }], { session });
      await User.updateOne({ username: withdrawal.username, deleted: { $ne: true } }, { $inc: { totalWithdrawn: withdrawal.amount } }, { session });
      return withdrawal;
    });

    res.json({ ok: true, withdrawal: expose(result) });
  } catch (error) {
    console.error(error);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Server error' });
  }
});

router.post('/:id/reject', auth, adminOnly, async (req, res) => {
  try {
    const reason = String(req.body?.reason || '').trim();
    const reasonNote = reason || 'Admin không nhập lý do cụ thể.';

    const result = await runAtomic(async (session) => {
      const withdrawal = await Withdrawal.findById(req.params.id).session(session);
      if (!withdrawal) { const error = new Error('Không tìm thấy yêu cầu rút tiền.'); error.status = 404; throw error; }
      if (withdrawal.status !== 'pending') { const error = new Error('Yêu cầu này không còn ở trạng thái pending.'); error.status = 409; throw error; }

      withdrawal.status = 'rejected';
      withdrawal.reviewedBy = req.user.username;
      withdrawal.reviewedAt = new Date();
      withdrawal.adminNote = reason || undefined;
      await withdrawal.save({ session });

      await User.updateOne({ username: withdrawal.username, deleted: { $ne: true } }, { $inc: { balance: withdrawal.amount } }, { session });
      await User.updateOne({ username: withdrawal.username, balance: { $lt: 0 } }, { $set: { balance: 0 } }, { session });
      await Transaction.updateOne(
        { sourceModel: 'Withdrawal', sourceId: String(withdrawal._id), type: 'WITHDRAWAL_HOLD' },
        { $set: { status: 'cancelled', createdBy: req.user.username } },
        { session }
      );
      await Transaction.create([{ username: withdrawal.username, amount: withdrawal.amount, type: 'WITHDRAWAL_REFUND', status: 'completed', sourceModel: 'Withdrawal', sourceId: `${withdrawal._id}:refund`, createdBy: req.user.username, note: reasonNote }], { session });
      return withdrawal;
    });

    res.json({ ok: true, withdrawal: expose(result) });
  } catch (error) {
    console.error(error);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Server error' });
  }
});

module.exports = router;
