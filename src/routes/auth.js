'use strict';

const router  = require('express').Router();
const bcrypt  = require('bcrypt');
const jwt     = require('jsonwebtoken');
const { getCrmDb } = require('../config/db');

router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password)
      return res.status(400).json({ ok: false, error: 'Username and password required' });

    const db   = getCrmDb();
    const user = await db.collection('crm_users').findOne({ username: username.toLowerCase().trim(), active: true });
    if (!user) return res.status(401).json({ ok: false, error: 'Invalid credentials' });

    const match = await bcrypt.compare(password, user.passwordHash);
    if (!match) return res.status(401).json({ ok: false, error: 'Invalid credentials' });

    const token = jwt.sign(
      { userId: user._id.toString(), username: user.username, name: user.name, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRY || '12h' }
    );

    res.json({ ok: true, data: { token, user: { id: user._id, name: user.name, username: user.username, role: user.role, email: user.email } } });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

router.post('/logout', (_req, res) => res.json({ ok: true }));

module.exports = router;
