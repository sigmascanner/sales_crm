'use strict';

const router = require('express').Router();
const { getCrmDb, getSourceDb } = require('../config/db');

// GET /webinars — list all webinar batches with stats
router.get('/', async (req, res) => {
  try {
    const crm = getCrmDb();
    const tags = await crm.collection('crm_webinar_registers').aggregate([
      { $group: {
          _id: '$webinarTag',
          webinarTag: { $first: '$webinarTag' },
          webinarDate: { $first: '$webinarDate' },
          total: { $sum: 1 },
          sigmaUsers: { $sum: { $cond: ['$sigmaUser', 1, 0] } },
          uploadedAt: { $max: '$uploadedAt' },
      }},
      { $sort: { webinarDate: -1 } },
    ]).toArray();
    res.json({ ok: true, data: tags });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// POST /webinars/upload  { rows:[{name,email,mobile}], webinarDate, webinarTag }
router.post('/upload', async (req, res) => {
  try {
    const crm = getCrmDb();
    const src = getSourceDb();
    const { rows = [], webinarDate, webinarTag } = req.body;
    if (!rows.length || !webinarTag) return res.status(400).json({ ok: false, error: 'rows and webinarTag required' });

    const now = new Date();
    let matched = 0;

    const ops = [];
    for (const row of rows) {
      const email = (row.email || '').trim().toLowerCase();
      if (!email) continue;

      const srcUser = await src.collection('userdetail').findOne(
        { email: { $regex: `^${email}$`, $options: 'i' } },
        { projection: { _id: 1, name: 1, type: 1, 'features.stockBacktest': 1 } }
      );

      const sigmaUser = !!srcUser;
      if (sigmaUser) matched++;

      ops.push({
        updateOne: {
          filter: { email, webinarTag },
          update: {
            $set: {
              name: row.name || email,
              email,
              mobile: row.mobile || null,
              webinarDate: webinarDate ? new Date(webinarDate) : now,
              webinarTag,
              sigmaUser,
              sigmaUserId: srcUser?._id?.toString() || null,
              uploadedAt: now,
            },
          },
          upsert: true,
        },
      });
    }

    if (ops.length) await crm.collection('crm_webinar_registers').bulkWrite(ops);
    res.json({ ok: true, data: { total: ops.length, matched, unmatched: ops.length - matched, upserted: ops.length } });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /webinars/:tag/registers — list registrants for a webinar
router.get('/:tag/registers', async (req, res) => {
  try {
    const crm = getCrmDb();
    const tag = decodeURIComponent(req.params.tag);
    const data = await crm.collection('crm_webinar_registers')
      .find({ webinarTag: tag })
      .sort({ sigmaUser: -1, name: 1 })
      .toArray();
    res.json({ ok: true, data, total: data.length });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

module.exports = router;
