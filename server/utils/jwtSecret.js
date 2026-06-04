const crypto = require('crypto');

let devSecret = '';
let warned = false;

function getJwtSecret() {
  const configured = String(process.env.JWT_SECRET || '').trim();
  if (configured) return configured;

  if (process.env.NODE_ENV === 'production') {
    throw new Error('Missing JWT_SECRET. Set a strong JWT_SECRET in environment before starting production.');
  }

  if (!devSecret) devSecret = crypto.randomBytes(48).toString('hex');
  if (!warned) {
    warned = true;
    console.warn('[WARN] JWT_SECRET is not set. Using a temporary random development secret for this process.');
  }
  return devSecret;
}

module.exports = { getJwtSecret };
