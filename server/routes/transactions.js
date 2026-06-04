const express = require('express');
const router = express.Router();
const Transaction = require('../models/Transaction');
const { auth, adminOnly } = require('../middleware/auth');

function expose(item) { return item?.toObject ? item.toObject() : item; }

router.get('/mine', auth, async (req, res) => {
  try {
    const rows = await Transaction.find({ username: req.user.username }).sort({ createdAt: -1 }).limit(200);
    res.json(rows.map(expose));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/', auth, adminOnly, async (req, res) => {
  try {
    const { username, type } = req.query;
    const filter = {};
    if (username) filter.username = String(username).toLowerCase();
    if (type) filter.type = String(type);
    const rows = await Transaction.find(filter).sort({ createdAt: -1 }).limit(500);
    res.json(rows.map(expose));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
