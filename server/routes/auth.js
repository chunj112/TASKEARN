const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const User = require('../models/User');
const rateLimit = require('../middleware/rateLimit');

const { getJwtSecret } = require('../utils/jwtSecret');
const { sendMail } = require('../utils/mail');
const FRONTEND_URL = process.env.FRONTEND_URL || process.env.CLIENT_URL || 'http://localhost:4000';

function signToken(user) {
  return jwt.sign({ username: user.username, role: user.role }, getJwtSecret(), { expiresIn: process.env.JWT_EXPIRES_IN || '7d' });
}

function clientIp(req) {
  return req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress || '';
}

function publicUser(user) {
  return { username: user.username, name: user.name, role: user.role };
}

function deletedUsernameFor(user) {
  return `${String(user.username || 'user')}__deleted__${String(user._id)}`;
}

async function releaseDeletedUserIdentity({ username, email, phone }) {
  const clauses = [];
  if (username) clauses.push({ username });
  if (email) clauses.push({ email });
  if (phone) clauses.push({ phone });
  if (!clauses.length) return;
  const deletedUsers = await User.find({ deleted: true, $or: clauses }).select('_id username');
  for (const user of deletedUsers) {
    await User.updateOne(
      { _id: user._id, deleted: true },
      {
        $set: { username: deletedUsernameFor(user), banned: true },
        $unset: { email: '', phone: '', resetToken: '', resetExpires: '' }
      }
    );
  }
}

function normalizeVietnamPhone(phone) {
  const raw = String(phone || '').trim();
  let digits = raw.replace(/[^0-9]/g, '');
  if (digits.startsWith('84') && digits.length === 11) digits = '0' + digits.slice(2);
  return digits;
}

function isValidVietnamMobile(phone) {
  const normalized = normalizeVietnamPhone(phone);
  return /^0(3|5|7|8|9)\d{8}$/.test(normalized);
}

router.post('/register', rateLimit({ windowMs: 60_000, max: 6, keyPrefix: 'register' }), async (req, res) => {
  try {
    let { username, password, name, phone, birth, email } = req.body;
    username = String(username || '').trim().toLowerCase();
    email = email ? String(email).trim().toLowerCase() : undefined;
    phone = normalizeVietnamPhone(phone);
    name = String(name || '').trim();

    if (!username || !password || !name || !birth || !phone) return res.status(400).json({ error: 'Bạn chưa nhập đủ thông tin bắt buộc, bao gồm số điện thoại.' });
    if (!/^[a-z0-9_\.]{3,30}$/.test(username)) return res.status(400).json({ error: 'Username chỉ gồm chữ thường, số, dấu _ hoặc ., dài 3-30 ký tự.' });
    try {
      if (!/^[\p{L}\s]+$/u.test(name)) return res.status(400).json({ error: 'Họ và tên chỉ được chứa chữ cái và khoảng trắng.' });
    } catch(e) {
      if (!/^[A-Za-z\s]+$/.test(name)) return res.status(400).json({ error: 'Họ và tên chỉ được chứa chữ cái và khoảng trắng.' });
    }
    const by = parseInt(birth,10);
    const thisYear = new Date().getFullYear();
    if (!by || by < 1900 || by > thisYear) return res.status(400).json({ error: 'Năm sinh không hợp lệ.' });
    if (thisYear - by < 18) return res.status(400).json({ error: 'Bạn phải từ 18 tuổi trở lên để đăng ký.' });
    if (username === password) return res.status(400).json({ error: 'Tên đăng nhập và mật khẩu không được giống nhau.' });
    const pwdRe = /(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^\da-zA-Z]).{8,}/;
    if (!pwdRe.test(password)) return res.status(400).json({ error: 'Mật khẩu yếu: cần ít nhất 8 ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt.' });
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Email không hợp lệ.' });
    if (!isValidVietnamMobile(phone)) return res.status(400).json({ error: 'Số điện thoại không hợp lệ. Vui lòng nhập số di động Việt Nam có thật theo dạng 0xxxxxxxxx hoặc +84xxxxxxxxx.' });

    await releaseDeletedUserIdentity({ username, email, phone });
    if (await User.findOne({ username, deleted: { $ne: true } })) return res.status(400).json({ error: 'Tên đăng nhập này đã tồn tại.' });
    if (email && await User.findOne({ email, deleted: { $ne: true } })) return res.status(400).json({ error: 'Email này đã được sử dụng.' });
    if (await User.findOne({ phone, deleted: { $ne: true } })) return res.status(400).json({ error: 'Số điện thoại này đã được đăng ký cho một tài khoản khác.' });

    const hash = await bcrypt.hash(password, 10);
    const user = new User({
      username,
      password: hash,
      name,
      phone,
      birth,
      email,
      createdIp: clientIp(req)
    });

    await user.save();

    const token = signToken(user);
    res.json({ user: publicUser(user), token });
  } catch(err) {
    console.error(err);
    if (err && err.code === 11000 && err.keyPattern && err.keyPattern.phone) {
      return res.status(400).json({ error: 'Số điện thoại này đã được đăng ký cho một tài khoản khác.' });
    }
    if (err && err.code === 11000 && err.keyPattern && err.keyPattern.username) {
      return res.status(400).json({ error: 'Tên đăng nhập này đã tồn tại.' });
    }
    res.status(500).json({ error: 'Lỗi server. Hãy kiểm tra terminal backend để xem chi tiết.' });
  }
});

router.post('/forgot', rateLimit({ windowMs: 60_000, max: 4, keyPrefix: 'forgot' }), async (req,res) => {
  try{
    const { usernameOrEmail } = req.body;
    if (!usernameOrEmail) return res.status(400).json({ error: 'Vui lòng nhập username hoặc email' });
    const value = String(usernameOrEmail).trim().toLowerCase();
    const user = await User.findOne({ $or: [ { username: value }, { email: value } ] });
    if (!user) return res.status(400).json({ error: 'Không tìm thấy tài khoản' });
    if (user.role === 'admin') return res.status(403).json({ error: 'Admin không được dùng chức năng này. Liên hệ DevOps để reset.' });
    if (!user.email) return res.status(400).json({ error: 'Tài khoản này chưa có email. Liên hệ admin để reset.' });

    const token = crypto.randomBytes(20).toString('hex');
    user.resetToken = token;
    user.resetExpires = Date.now() + 3600*1000;
    await user.save();

    const link = `${FRONTEND_URL}?reset=${token}`;
    const html = `<p>Xin chào <strong>${user.name || user.username}</strong>,</p><p>Nhấn vào link sau để đặt lại mật khẩu trong 1 giờ:</p><p><a href="${link}">${link}</a></p><p>Nếu bạn không yêu cầu, hãy bỏ qua email này.</p>`;
    await sendMail(user.email, 'Task Earn: Đặt lại mật khẩu', html);
    return res.json({ ok: true, message: 'Email đã được gửi. Vui lòng kiểm tra inbox.' });
  }catch(e){ console.error(e); res.status(500).json({ error: 'Lỗi server' }); }
});

router.post('/reset', rateLimit({ windowMs: 60_000, max: 6, keyPrefix: 'reset' }), async (req,res) => {
  try{
    const { token, newPassword } = req.body;
    if (!token || !newPassword) return res.status(400).json({ error: 'Thiếu token hoặc mật khẩu' });
    const user = await User.findOne({ resetToken: token, resetExpires: { $gt: Date.now() } });
    if (!user) return res.status(400).json({ error: 'Link hết hạn hoặc không hợp lệ. Yêu cầu link mới.' });
    if (user.role === 'admin') return res.status(403).json({ error: 'Admin không được dùng chức năng này. Liên hệ DevOps để reset.' });
    const pwdRe = /(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^\da-zA-Z]).{8,}/;
    if (!pwdRe.test(newPassword)) return res.status(400).json({ error: 'Mật khẩu yếu (cần: hoa, thường, số, ký tự đặc biệt, ≥8 ký tự)' });
    user.password = await bcrypt.hash(newPassword, 10);
    user.resetToken = undefined;
    user.resetExpires = undefined;
    await user.save();
    res.json({ ok: true, message: 'Mật khẩu đã được cập nhật. Vui lòng đăng nhập lại.' });
  }catch(e){ console.error(e); res.status(500).json({ error: 'Lỗi server' }); }
});

router.post('/login', rateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'login' }), async (req, res) => {
  try {
    const username = String(req.body.username || '').trim().toLowerCase();
    const { password } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'Bạn chưa nhập đủ thông tin bắt buộc.' });
    const user = await User.findOne({ username, deleted: { $ne: true } });
    if (!user) return res.status(400).json({ error: 'Tên đăng nhập hoặc mật khẩu không đúng.' });
    const ok = await bcrypt.compare(password, user.password);
    if (!ok) return res.status(400).json({ error: 'Tên đăng nhập hoặc mật khẩu không đúng.' });
    if (user.banned) return res.status(403).json({ error: 'Tài khoản này đã bị khóa. Vui lòng liên hệ admin.' });
    user.lastLoginAt = new Date();
    await user.save();
    const token = signToken(user);
    res.json({ user: publicUser(user), token });
  } catch(err){ console.error(err); res.status(500).json({ error: 'Lỗi server. Hãy kiểm tra terminal backend để xem chi tiết.' }); }
});

module.exports = router;
