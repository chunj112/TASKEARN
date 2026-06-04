const crypto = require('crypto');

const MAX_IMAGE_BYTES = Number(process.env.MAX_IMAGE_BYTES || 8 * 1024 * 1024);
const MAX_IMAGES_PER_SUBMISSION = Number(process.env.MAX_IMAGES_PER_SUBMISSION || 6);

function validateImageBuffer(buffer, mimeType) {
  const normalizedMime = String(mimeType || '').toLowerCase();
  if (!/^image\/(png|jpe?g|webp)$/i.test(normalizedMime)) throw new Error('Chỉ hỗ trợ ảnh PNG, JPG/JPEG hoặc WEBP.');
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_IMAGE_BYTES) {
    throw new Error(`Mỗi ảnh phải nhỏ hơn ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MB.`);
  }
  return { mimeType: normalizedMime, buffer };
}

function bufferToDataUrl(buffer, mimeType) {
  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

function parseDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') throw new Error('Invalid image');
  const match = dataUrl.match(/^data:(image\/(png|jpe?g|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) throw new Error('Chỉ hỗ trợ ảnh PNG, JPG/JPEG hoặc WEBP.');
  const mimeType = match[1].toLowerCase();
  const buffer = Buffer.from(match[3], 'base64');
  validateImageBuffer(buffer, mimeType);
  return { mimeType, buffer, original: dataUrl };
}

function cloudinaryConfigMissing() {
  const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = process.env;
  return !CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET || typeof fetch !== 'function';
}

function shouldRequireCloudinary() {
  return process.env.NODE_ENV === 'production' || String(process.env.REQUIRE_CLOUDINARY_UPLOAD || '').toLowerCase() === 'true';
}

async function uploadToCloudinary(dataUrl) {
  const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = process.env;
  if (cloudinaryConfigMissing()) {
    if (shouldRequireCloudinary()) {
      throw new Error('Production yêu cầu cấu hình Cloudinary để lưu ảnh minh chứng. Thiếu CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY hoặc CLOUDINARY_API_SECRET.');
    }
    return null;
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const folder = process.env.CLOUDINARY_FOLDER || 'taskearn/submissions';
  const toSign = `folder=${folder}&timestamp=${timestamp}${CLOUDINARY_API_SECRET}`;
  const signature = crypto.createHash('sha1').update(toSign).digest('hex');

  const body = new URLSearchParams();
  body.append('file', dataUrl);
  body.append('api_key', CLOUDINARY_API_KEY);
  body.append('timestamp', String(timestamp));
  body.append('folder', folder);
  body.append('signature', signature);

  const response = await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`, {
    method: 'POST',
    body
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Cloudinary upload failed: ${response.status} ${text.slice(0, 120)}`);
  }

  const data = await response.json();
  return { url: data.secure_url, publicId: data.public_id };
}

async function normalizeParsedImages(parsedImages) {
  const result = [];
  for (const parsed of parsedImages) {
    const dataUrl = parsed.original || bufferToDataUrl(parsed.buffer, parsed.mimeType);
    const hash = crypto.createHash('sha256').update(parsed.buffer).digest('hex');
    const uploaded = await uploadToCloudinary(dataUrl);
    result.push({
      url: uploaded?.url || dataUrl, // Dev fallback only. Production requires Cloudinary by default.
      publicId: uploaded?.publicId || null,
      mimeType: parsed.mimeType,
      sizeBytes: parsed.buffer.length,
      hash
    });
  }
  return result;
}

async function normalizeSubmissionImages(images) {
  if (!Array.isArray(images) || images.length === 0) throw new Error('Thiếu ảnh minh chứng.');
  if (images.length > MAX_IMAGES_PER_SUBMISSION) throw new Error(`Tối đa ${MAX_IMAGES_PER_SUBMISSION} ảnh cho mỗi đơn.`);
  const parsedImages = images.map(parseDataUrl);
  return normalizeParsedImages(parsedImages);
}

async function normalizeSubmissionFiles(files) {
  if (!Array.isArray(files) || files.length === 0) throw new Error('Thiếu ảnh minh chứng.');
  if (files.length > MAX_IMAGES_PER_SUBMISSION) throw new Error(`Tối đa ${MAX_IMAGES_PER_SUBMISSION} ảnh cho mỗi đơn.`);
  const parsedImages = files.map(file => {
    const parsed = validateImageBuffer(file.buffer, file.mimetype);
    return { mimeType: parsed.mimeType, buffer: parsed.buffer };
  });
  return normalizeParsedImages(parsedImages);
}

module.exports = { normalizeSubmissionImages, normalizeSubmissionFiles, MAX_IMAGE_BYTES, MAX_IMAGES_PER_SUBMISSION };
