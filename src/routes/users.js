'use strict';

const router  = require('express').Router();
const bcrypt  = require('bcrypt');
const { ObjectId } = require('mongodb');
const { getCrmDb } = require('../config/db');
const { requireManager } = require('../middleware/auth');

// List all agents (any authenticated user can see the list for assign dropdowns)
router.get('/', async (req, res) => {
  try {
    const crm   = getCrmDb();
    const users = await crm.collection('crm_users')
      .find({}, { projection: { passwordHash: 0 } })
      .sort({ name: 1 }).toArray();
    res.json({ ok: true, data: users });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// Add new agent — manager only
router.post('/', requireManager, async (req, res) => {
  try {
    const crm = getCrmDb();
    const { name, username, email, password, role = 'rep' } = req.body;
    if (!name || !username || !email || !password)
      return res.status(400).json({ ok: false, error: 'name, username, email, password required' });

    const existing = await crm.collection('crm_users').findOne({ username: username.toLowerCase() });
    if (existing) return res.status(409).json({ ok: false, error: 'Username already taken' });

    const passwordHash = await bcrypt.hash(password, Number(process.env.BCRYPT_ROUNDS) || 10);
    const result = await crm.collection('crm_users').insertOne({
      name, username: username.toLowerCase(), email: email.toLowerCase(),
      passwordHash, role, active: true,
      notificationSound: true, createdAt: new Date(),
    });
    res.json({ ok: true, data: { id: result.insertedId, name, username, email, role } });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// Update agent — manager only
router.patch('/:id', requireManager, async (req, res) => {
  try {
    const crm = getCrmDb();
    const allowed = ['role', 'active', 'name', 'email', 'notificationSound'];
    const update = {};
    for (const k of allowed) if (req.body[k] !== undefined) update[k] = req.body[k];

    if (req.body.password) {
      update.passwordHash = await bcrypt.hash(req.body.password, Number(process.env.BCRYPT_ROUNDS) || 10);
    }

    await crm.collection('crm_users').updateOne({ _id: new ObjectId(req.params.id) }, { $set: update });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

module.exports = router;
