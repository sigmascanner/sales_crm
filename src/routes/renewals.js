'use strict';

const router = require('express').Router();
const { getCrmDb, getSourceDb } = require('../config/db');

const RENEWAL_CUTOFF = new Date('2025-04-21T00:00:00.000Z');

router.get('/stats', async (req, res) => {
  try {
    const src = getSourceDb();
    const crm = getCrmDb();

    const [total, crmRecs] = await Promise.all([
      src.collection('userdetail').countDocuments({ type: 'Tribe', createdOn: { $gte: RENEWAL_CUTOFF } }),
      crm.collection('crm_renewals').find({}).toArray(),
    ]);

    const paid    = crmRecs.filter(r => r.status === 'paid').length;
    const churned = crmRecs.filter(r => r.status === 'churned').length;
    const renewalRate = (paid + churned) > 0 ? Math.round(paid / (paid + churned) * 100) : null;

    const now = new Date();
    const m0 = new Date(now.getFullYear(), now.getMonth(), 1);
    const m1 = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const dueThisMonth = await src.collection('userdetail').countDocuments({
      type: 'Tribe',
      createdOn: {
        $gte: new Date(m0.getTime() - 365 * 86400000),
        $lt:  new Date(m1.getTime() - 365 * 86400000),
      }
    });

    res.json({ ok: true, data: { total, paid, churned, renewalRate, dueThisMonth } });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

router.get('/forecast', async (req, res) => {
  try {
    const src = getSourceDb();
    const crm = getCrmDb();

    const [users, crmRecs] = await Promise.all([
      src.collection('userdetail')
        .find({ type: 'Tribe', createdOn: { $gte: RENEWAL_CUTOFF } }, { projection: { _id: 1, createdOn: 1 } })
        .toArray(),
      crm.collection('crm_renewals').find({}).toArray(),
    ]);

    const crmMap = new Map(crmRecs.map(r => [r.userId, r]));
    const now = new Date();

    const months = [];
    for (let i = -1; i < 5; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      months.push({
        year: d.getFullYear(),
        month: d.getMonth(),
        label: d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }),
      });
    }

    const forecast = months.map(({ year, month, label }) => {
      const bucket = users.filter(u => {
        const rd = new Date(new Date(u.createdOn).getTime() + 365 * 86400000);
        return rd.getFullYear() === year && rd.getMonth() === month;
      });
      const paid    = bucket.filter(u => crmMap.get(u._id.toString())?.status === 'paid').length;
      const churned = bucket.filter(u => crmMap.get(u._id.toString())?.status === 'churned').length;
      return { label, total: bucket.length, paid, churned };
    });

    res.json({ ok: true, data: forecast });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

router.get('/', async (req, res) => {
  try {
    const src = getSourceDb();
    const crm = getCrmDb();

    const { month, status, assignedTo, skip = 0, limit = 100 } = req.query;

    const [users, crmRecs] = await Promise.all([
      src.collection('userdetail')
        .find({ type: 'Tribe', createdOn: { $gte: RENEWAL_CUTOFF } },
              { projection: { _id: 1, name: 1, email: 1, mobile: 1, createdOn: 1 } })
        .toArray(),
      crm.collection('crm_renewals').find({}).toArray(),
    ]);

    const crmMap = new Map(crmRecs.map(r => [r.userId, r]));
    const now = new Date();

    let data = users.map(u => {
      const userId    = u._id.toString();
      const crmRec    = crmMap.get(userId) || {};
      const renewalDate = new Date(new Date(u.createdOn).getTime() + 365 * 86400000);
      const daysToRenewal = Math.round((renewalDate - now) / 86400000);
      return {
        userId,
        name: u.name,
        email: u.email,
        mobile: u.mobile,
        createdOn: u.createdOn,
        renewalDate,
        daysToRenewal,
        status:     crmRec.status     || 'active',
        assignedTo: crmRec.assignedTo || null,
        markedAt:   crmRec.markedAt   || null,
      };
    });

    if (month) {
      const [yr, mo] = month.split('-').map(Number);
      data = data.filter(u => {
        const rd = new Date(u.renewalDate);
        return rd.getFullYear() === yr && rd.getMonth() + 1 === mo;
      });
    }

    if (status)     data = data.filter(u => u.status === status);
    if (assignedTo === 'me')          data = data.filter(u => u.assignedTo === req.user.id);
    else if (assignedTo === 'unassigned') data = data.filter(u => !u.assignedTo);
    else if (assignedTo)              data = data.filter(u => u.assignedTo === assignedTo);

    data.sort((a, b) => a.daysToRenewal - b.daysToRenewal);

    const total = data.length;
    res.json({ ok: true, data: data.slice(Number(skip), Number(skip) + Number(limit)), total });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

router.patch('/:userId/mark', async (req, res) => {
  try {
    const crm = getCrmDb();
    const { userId } = req.params;
    const { status, assignedTo } = req.body;

    if (!['paid', 'churned', 'active'].includes(status)) {
      return res.status(400).json({ ok: false, error: 'Invalid status' });
    }

    const upd = { status, updatedAt: new Date() };
    if (status !== 'active') upd.markedAt = new Date();
    if (assignedTo !== undefined) upd.assignedTo = assignedTo;

    await crm.collection('crm_renewals').updateOne(
      { userId },
      { $set: upd, $setOnInsert: { userId, createdAt: new Date() } },
      { upsert: true }
    );

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

module.exports = router;
