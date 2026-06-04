const jwt = require('jsonwebtoken');
const User = require('../models/User');

const { getJwtSecret } = require('../utils/jwtSecret');

async function auth(req, res, next) {
  const header = req.headers.authorization;
  if (!header) return res.status(401).json({ error: 'Bạn chưa đăng nhập hoặc phiên đăng nhập đã mất. Hãy đăng nhập lại.' });

  const token = header.split(' ')[1];
  try {
    const payload = jwt.verify(token, getJwtSecret());
    const user = await User.findOne({ username: payload.username, deleted: { $ne: true } }).select('username role banned deleted name');
    if (!user) return res.status(401).json({ error: 'Tài khoản không tồn tại hoặc đã bị xóa. Hãy đăng nhập lại.' });
    if (user.banned) return res.status(403).json({ error: 'Tài khoản này đã bị khóa. Vui lòng liên hệ admin.' });
    req.user = { username: user.username, role: user.role, name: user.name };
    return next();
  } catch (error) {
    return res.status(401).json({ error: 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ. Hãy đăng nhập lại.' });
  }
}

function adminOnly(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Bạn không có quyền thực hiện thao tác này.' });
  }
  return next();
}

module.exports = { auth, adminOnly };
