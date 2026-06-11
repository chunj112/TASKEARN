const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const bcrypt = require('bcryptjs');

const authRoutes = require('./routes/auth');
const taskRoutes = require('./routes/tasks');
const subRoutes = require('./routes/submissions');
const userRoutes = require('./routes/users');
const withdrawalRoutes = require('./routes/withdrawals');
const transactionRoutes = require('./routes/transactions');
const supportChatRoutes = require('./routes/supportChat');
const User = require('./models/User');
const { getJwtSecret } = require('./utils/jwtSecret');

const app = express();
const PORT = process.env.PORT || 4000;
const isProduction = process.env.NODE_ENV === 'production';
const MONGO_URI = process.env.MONGODB_URI || process.env.MONGO_URI || (!isProduction ? 'mongodb://localhost:27017/taskearn' : '');
if (!MONGO_URI) {
  throw new Error('Missing MONGODB_URI. Set your MongoDB Atlas connection string before starting production.');
}
const CLIENT_URL = process.env.CLIENT_URL || process.env.FRONTEND_URL || '';
getJwtSecret();

function normalizeOrigin(origin) {
  return String(origin || '').trim().replace(/\/$/, '');
}

function getAllowedOrigins() {
  const envOrigins = CLIENT_URL
    .split(',')
    .map(normalizeOrigin)
    .filter(Boolean);

  const defaultLocalOrigins = [
    'http://localhost:4000',
    'http://127.0.0.1:4000',
    'http://localhost:5000',
    'http://127.0.0.1:5000',
    'http://localhost:5500',
    'http://127.0.0.1:5500'
  ];

  return [...new Set([...envOrigins, ...defaultLocalOrigins])];
}

const allowedOrigins = getAllowedOrigins();

function isAllowedCorsOrigin(origin) {
  if (!origin) return true;

  const normalizedOrigin = normalizeOrigin(origin);

  if (allowedOrigins.includes(normalizedOrigin)) {
    return true;
  }

  const isDev = process.env.NODE_ENV !== 'production';

  if (isDev) {
    try {
      const url = new URL(normalizedOrigin);

      if (
        url.hostname === 'localhost' ||
        url.hostname === '127.0.0.1' ||
        url.hostname.endsWith('.trycloudflare.com') ||
        url.hostname.endsWith('.ngrok-free.app')
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

app.use(cors({
  origin(origin, callback) {
    if (isAllowedCorsOrigin(origin)) {
      return callback(null, true);
    }

    return callback(
      new Error(`Lỗi CORS: domain frontend chưa được cho phép: ${origin}`)
    );
  },
  credentials: true
}));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

app.use(express.json({ limit: process.env.JSON_LIMIT || '2mb' }));
app.use(express.urlencoded({ limit: process.env.JSON_LIMIT || '2mb', extended: true }));


async function normalizeNonNegativeBalances() {
  const result = await User.updateMany(
    { balance: { $lt: 0 } },
    { $set: { balance: 0 } }
  );
  const changed = result.modifiedCount || result.nModified || 0;
  if (changed) console.log(`[DATA] Normalized ${changed} negative user balance(s) to 0.`);
}

async function seedAdminAccounts() {
  const username = process.env.ADMIN_USERNAME || (!isProduction ? 'admin' : '');
  const password = process.env.ADMIN_PASSWORD || (!isProduction ? 'Admin@12345' : '');
  if (!username || !password) {
    console.warn('[WARN] ADMIN_USERNAME/ADMIN_PASSWORD not set. Skipping admin seed.');
    return;
  }

  const normalizedUsername = username.trim().toLowerCase();
  const hash = await bcrypt.hash(password, 10);
  const admin = await User.findOne({ username: normalizedUsername });
  if (!admin) {
    await User.create({
      username: normalizedUsername,
      password: hash,
      role: 'admin',
      name: process.env.ADMIN_NAME || 'Admin',
      phone: process.env.ADMIN_PHONE || undefined,
      email: process.env.ADMIN_EMAIL || undefined,
      birth: process.env.ADMIN_BIRTH || undefined
    });
    console.log(`[ADMIN] Admin account created. Username: ${normalizedUsername}`);
    return;
  }
  if (String(process.env.SYNC_ADMIN_PASSWORD_ON_START || '').toLowerCase() === 'true' || !isProduction) {
    admin.password = hash;
  }
  admin.role = 'admin';
  admin.deleted = false;
  admin.banned = false;
  if (process.env.ADMIN_NAME) admin.name = process.env.ADMIN_NAME;
  if (process.env.ADMIN_PHONE) admin.phone = process.env.ADMIN_PHONE;
  if (process.env.ADMIN_EMAIL) admin.email = process.env.ADMIN_EMAIL;
  if (process.env.ADMIN_BIRTH) admin.birth = process.env.ADMIN_BIRTH;
  await admin.save();
  console.log(`[ADMIN] Admin account ready. Username: ${normalizedUsername}`);
}


function getPublicConfig() {
  return {
    minWithdraw: Number(process.env.MIN_WITHDRAW || 250000),
    minApprovedTasks: Number(process.env.MIN_APPROVED_TASKS || 10),
    milestoneTaskCount: Number(process.env.MILESTONE_TASK_COUNT || 10),
    milestoneBonus: Number(process.env.MILESTONE_BONUS || 50000),
    maxImageBytes: Number(process.env.MAX_IMAGE_BYTES || 8 * 1024 * 1024),
    maxImagesPerSubmission: Number(process.env.MAX_IMAGES_PER_SUBMISSION || 6),
    requireCloudinaryUpload: process.env.NODE_ENV === 'production' || String(process.env.REQUIRE_CLOUDINARY_UPLOAD || '').toLowerCase() === 'true'
  };
}

// Withdraw requests are stored directly in the `withdrawrequests` collection.

app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'taskearn-api', time: new Date().toISOString() });
});

app.get('/api/config', (req, res) => {
  res.json(getPublicConfig());
});

mongoose.connect(MONGO_URI)
  .then(async () => {
    console.log('MongoDB connected');
    await seedAdminAccounts();
    await normalizeNonNegativeBalances();

    app.use('/api/auth', authRoutes);
    app.use('/api/tasks', taskRoutes);
    app.use('/api/submissions', subRoutes);
    app.use('/api/users', userRoutes);
    app.use('/api/withdrawals', withdrawalRoutes);
    app.use('/api/transactions', transactionRoutes);
    app.use('/api/support-chat', supportChatRoutes);

    const publicDir = path.join(__dirname, '..', 'public');
    app.use(express.static(publicDir, {
      extensions: ['html'],
      maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0
    }));
    app.get(/^\/(?!api).*/, (req, res) => {
      res.sendFile(path.join(publicDir, 'index.html'));
    });

    app.use((err, req, res, next) => {
      console.error(err);
      res.status(500).json({ error: err.message || 'Lỗi server. Hãy kiểm tra terminal backend để xem chi tiết.' });
    });

    app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
  })
  .catch(err => {
    console.error('MongoDB connection error', err);
    process.exit(1);
  });
