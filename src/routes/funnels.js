'use strict';

const router     = require('express').Router();
const { ObjectId } = require('mongodb');
const { getCrmDb } = require('../config/db');

const DEFAULTS = ['Demo 1v1', 'Direct Call', 'Algo Only'];

async function seedDefaults(crm) {
  const count = await crm.collection('crm_funnels').countDocuments({});
  if (count === 0) {
    await crm.collection('crm_funnels').insertMany(
      DEFAULTS.map(name => ({ name, createdAt: new Date() }))
    );
  }
}

// GET /funnels
router.get('/', async (req, res) => {
  try {
    const crm = getCrmDb();
    await seedDefaults(crm);
    const funnels = await crm.collection('crm_funnels').find({}).sort({ createdAt: 1 }).toArray();

    const counts = await crm.collection('crm_leads').aggregate([
      { $match: { funnelIds: { $exists: true, $ne: [] } } },
      { $unwind: '$funnelIds' },
      { $group: { _id: '$funnelIds', count: { $sum: 1 } } },
    ]).toArray();

    const countMap = Object.fromEntries(counts.map(c => [c._id, c.count]));
    const data = funnels.map(f => ({ ...f, leadCount: countMap[f._id.toString()] || 0 }));
    res.json({ ok: true, data });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// POST /funnels
router.post('/', async (req, res) => {
  try {
    const crm = getCrmDb();
    const name = req.body.name?.trim();
    if (!name) return res.status(400).json({ ok: false, error: 'Name required' });
    const result = await crm.collection('crm_funnels').insertOne({ name, createdAt: new Date() });
    res.json({ ok: true, data: { _id: result.insertedId, name, leadCount: 0 } });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// DELETE /funnels/:id
router.delete('/:id', async (req, res) => {
  try {
    const crm = getCrmDb();
    const id = req.params.id;
    await crm.collection('crm_funnels').deleteOne({ _id: new ObjectId(id) });
    await crm.collection('crm_leads').updateMany({ funnelIds: id }, { $pull: { funnelIds: id } });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// GET /funnels/:id/leads
router.get('/:id/leads', async (req, res) => {
  try {
    const crm = getCrmDb();
    const data = await crm.collection('crm_leads')
      .find({ funnelIds: req.params.id }, { projection: { scoreBreakdown: 0 } })
      .sort({ leadScore: -1 }).limit(200).toArray();
    res.json({ ok: true, data, total: data.length });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// POST /funnels/:id/upload  { rows:[{name,email,mobile}] }
router.post('/:id/upload', async (req, res) => {
  try {
    const crm = getCrmDb();
    const { getSourceDb } = require('../config/db');
    const src = getSourceDb();
    const funnelId = req.params.id;
    const rows = req.body.rows || [];
    if (!rows.length) return res.status(400).json({ ok: false, error: 'No rows provided' });

    let matched = 0, created = 0, added = 0;
    const now = new Date();

    for (const row of rows) {
      const email = (row.email || '').trim().toLowerCase();
      if (!email) continue;

      const srcUser = await src.collection('userdetail').findOne(
        { email: { $regex: `^${email}$`, $options: 'i' } },
        { projection: { _id: 1, name: 1, email: 1, mobile: 1, type: 1 } }
      );

      let userId, sigmaUser;
      if (srcUser) {
        userId = srcUser._id.toString();
        sigmaUser = true;
        matched++;
      } else {
        userId = `ext_${email.replace(/[^a-z0-9]/g, '_')}`;
        sigmaUser = false;
        created++;
      }

      await crm.collection('crm_leads').updateOne(
        { userId },
        {
          $setOnInsert: {
            userId,
            name: srcUser?.name || row.name || email,
            email: srcUser?.email || email,
            mobile: srcUser?.mobile || row.mobile || null,
            type: srcUser?.type || 'External',
            sigmaUser,
            leadScore: 0, tier: 'Dormant', flags: [], features: {}, credits: {},
            status: 'new', assignedTo: null, createdAt: now,
          },
          $set: { computedAt: now },
        },
        { upsert: true }
      );

      await crm.collection('crm_leads').updateOne(
        { userId },
        { $addToSet: { funnelIds: funnelId } }
      );
      added++;
    }

    res.json({ ok: true, data: { matched, created, added } });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// PATCH /funnels/:id/assign  { userId, action:'add'|'remove' }
router.patch('/:id/assign', async (req, res) => {
  try {
    const crm = getCrmDb();
    const { userId, action } = req.body;
    const funnelId = req.params.id;
    const op = action === 'remove' ? { $pull: { funnelIds: funnelId } } : { $addToSet: { funnelIds: funnelId } };
    await crm.collection('crm_leads').updateOne({ userId }, op);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

module.exports = router;
