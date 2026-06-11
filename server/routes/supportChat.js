const express = require('express');
const router = express.Router();
const SupportConversation = require('../models/SupportConversation');
const { auth, adminOnly } = require('../middleware/auth');
const multer = require('multer');
const { normalizeSubmissionFiles, normalizeSubmissionImages, MAX_IMAGE_BYTES } = require('../utils/mediaStorage');

const MAX_MESSAGES_PER_CONVERSATION = 200;

const uploadChatImage = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_IMAGE_BYTES,
    files: 1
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
      : 'Dữ liệu upload không hợp lệ.';
    return res.status(400).json({ error: message });
  }
  return res.status(400).json({ error: err.message || 'Dữ liệu upload không hợp lệ.' });
}

function expose(doc) {
  const obj = doc?.toObject ? doc.toObject() : doc;
  if (!obj) return obj;
  return obj;
}

function cleanText(value) {
  return String(value || '').replace(/\r\n/g, '\n').trim().slice(0, 2000);
}

async function normalizeChatImage(req) {
  if (req.file) {
    const images = await normalizeSubmissionFiles([req.file]);
    return images[0] || null;
  }
  const bodyImage = req.body?.image || req.body?.imageData;
  if (bodyImage) {
    const images = await normalizeSubmissionImages([bodyImage]);
    return images[0] || null;
  }
  return null;
}

function buildMessage(sender, text, image, readByUser, readByAdmin) {
  const message = { sender, text, readByUser, readByAdmin };
  if (image) {
    message.imageUrl = image.url;
    message.imagePublicId = image.publicId || null;
    message.imageMimeType = image.mimeType;
    message.imageSizeBytes = image.sizeBytes;
  }
  return message;
}

function isImageUploadError(error) {
  return /ảnh|image|PNG|JPG|JPEG|WEBP|Cloudinary|upload|nhỏ hơn|hỗ trợ/i.test(error?.message || '');
}

async function getOrCreateConversation(user) {
  const username = String(user.username || '').toLowerCase();
  let conversation = await SupportConversation.findOne({ username, status: 'open' }).sort({ lastMessageAt: -1 });
  if (conversation) return conversation;

  conversation = await SupportConversation.create({
    username,
    name: user.name || username,
    status: 'open',
    messages: [{
      sender: 'system',
      text: `Xin chào ${user.name || username}, bạn có thắc mắc gì cần hỗ trợ không?`,
      readByUser: true,
      readByAdmin: true
    }],
    lastMessage: 'Cuộc trò chuyện hỗ trợ đã được mở.',
    lastMessageAt: new Date()
  });
  return conversation;
}

function pushMessage(conversation, message) {
  conversation.messages.push(message);
  if (conversation.messages.length > MAX_MESSAGES_PER_CONVERSATION) {
    conversation.messages = conversation.messages.slice(-MAX_MESSAGES_PER_CONVERSATION);
  }
  conversation.lastMessage = message.text || (message.imageUrl ? 'Đã gửi ảnh' : '');
  conversation.lastMessageAt = new Date();
  conversation.status = 'open';
  conversation.closedAt = undefined;
  conversation.closedBy = undefined;
}

router.get('/mine', auth, async (req, res) => {
  try {
    const conversation = await getOrCreateConversation(req.user);
    const markRead = String(req.query.markRead || 'true').toLowerCase() !== 'false';
    if (markRead) {
      conversation.userUnread = 0;
      conversation.messages.forEach(message => {
        if (message.sender === 'admin' || message.sender === 'system') message.readByUser = true;
      });
      await conversation.save();
    }
    res.json(expose(conversation));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Không tải được cuộc trò chuyện hỗ trợ.' });
  }
});

router.post('/mine/messages', auth, uploadChatImage.single('image'), handleMulterError, async (req, res) => {
  try {
    const text = cleanText(req.body.text);
    const image = await normalizeChatImage(req);
    if (!text && !image) return res.status(400).json({ error: 'Vui lòng nhập nội dung hoặc chọn ảnh cần hỗ trợ.' });

    const conversation = await getOrCreateConversation(req.user);
    pushMessage(conversation, buildMessage('user', text, image, true, false));
    conversation.adminUnread = Number(conversation.adminUnread || 0) + 1;
    await conversation.save();
    res.status(201).json(expose(conversation));
  } catch (error) {
    console.error(error);
    res.status(isImageUploadError(error) ? 400 : 500).json({ error: isImageUploadError(error) ? error.message : 'Không gửi được tin nhắn hỗ trợ.' });
  }
});

router.get('/', auth, adminOnly, async (req, res) => {
  try {
    const rows = await SupportConversation.find({ messages: { $elemMatch: { sender: { $in: ['user', 'admin'] } } } })
      .sort({ lastMessageAt: -1 })
      .limit(200);
    res.json(rows.map(expose));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Không tải được danh sách hỗ trợ.' });
  }
});

router.get('/:id', auth, adminOnly, async (req, res) => {
  try {
    const conversation = await SupportConversation.findById(req.params.id);
    if (!conversation) return res.status(404).json({ error: 'Không tìm thấy cuộc trò chuyện.' });
    conversation.adminUnread = 0;
    conversation.messages.forEach(message => {
      if (message.sender === 'user') message.readByAdmin = true;
    });
    await conversation.save();
    res.json(expose(conversation));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Không tải được cuộc trò chuyện.' });
  }
});

router.post('/:id/messages', auth, adminOnly, uploadChatImage.single('image'), handleMulterError, async (req, res) => {
  try {
    const text = cleanText(req.body.text);
    const image = await normalizeChatImage(req);
    if (!text && !image) return res.status(400).json({ error: 'Vui lòng nhập nội dung hoặc chọn ảnh phản hồi.' });

    const conversation = await SupportConversation.findById(req.params.id);
    if (!conversation) return res.status(404).json({ error: 'Không tìm thấy cuộc trò chuyện.' });
    pushMessage(conversation, buildMessage('admin', text, image, false, true));
    conversation.userUnread = Number(conversation.userUnread || 0) + 1;
    conversation.adminUnread = 0;
    await conversation.save();
    res.status(201).json(expose(conversation));
  } catch (error) {
    console.error(error);
    res.status(isImageUploadError(error) ? 400 : 500).json({ error: isImageUploadError(error) ? error.message : 'Không gửi được phản hồi.' });
  }
});

router.patch('/:id/close', auth, adminOnly, async (req, res) => {
  try {
    const conversation = await SupportConversation.findById(req.params.id);
    if (!conversation) return res.status(404).json({ error: 'Không tìm thấy cuộc trò chuyện.' });
    conversation.status = 'closed';
    conversation.closedAt = new Date();
    conversation.closedBy = req.user.username;
    await conversation.save();
    res.json(expose(conversation));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Không đóng được cuộc trò chuyện.' });
  }
});

module.exports = router;
