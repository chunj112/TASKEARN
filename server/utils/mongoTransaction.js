const mongoose = require('mongoose');

function isTransactionUnsupported(error) {
  const message = String(error && (error.message || error.errmsg) || '');
  return /Transaction numbers are only allowed|replica set member|not supported|Transaction.*not allowed/i.test(message);
}

async function runAtomic(work) {
  if (String(process.env.DISABLE_MONGO_TRANSACTIONS || '').toLowerCase() === 'true') {
    return work(null);
  }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (error) {
    if (isTransactionUnsupported(error)) {
      console.warn('[WARN] MongoDB transaction is not available in this environment. Running operation without transaction. Use MongoDB replica set/Atlas for production-grade atomic writes.');
      return work(null);
    }
    throw error;
  } finally {
    await session.endSession();
  }
}

function withSession(options, session) {
  return session ? Object.assign({}, options || {}, { session }) : (options || {});
}

module.exports = { runAtomic, withSession };
