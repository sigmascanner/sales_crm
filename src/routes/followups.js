'use strict';

const router = require('express').Router();
const { getCrmDb } = require('../config/db');

function startOfToday() { const d = new Date(); d.setUTCHours(0,0,0,0); return d; }
function endOfToday()   { const d = new Date(); d.setUTCHours(23,59,59,999); return d; }

router.get('/', async (req, res) => {
  try {
    const crm = getCrmDb();
    const { status = 'pending', for: forWhom } = req.query;
    const filter = { status };
    if (forWhom === 'me') filter.assignedTo = req.user.userId;

    const [overdue, today, upcoming] = await Promise.all([
      crm.collection('crm_followups').find({ ...filter, scheduledFor: { $lt: startOfToday() } }).sort({ scheduledFor: 1 }).limit(50).toArray(),
      crm.collection('crm_followups').find({ ...filter, scheduledFor: { $gte: startOfToday(), $lte: endOfToday() } }).sort({ scheduledFor: 1 }).limit(50).toArray(),
      crm.collection('crm_followups').find({ ...filter, scheduledFor: { $gt: endOfToday(), $lte: new Date(Date.now() + 7*86400000) } }).sort({ scheduledFor: 1 }).limit(50).toArray(),
    ]);

    // Attach lead info
    const all = [...overdue, ...today, ...upcoming];
    const userIds = [...new Set(all.map(f => f.userId).filter(Boolean))];
    const leads = userIds.length
      ? await crm.collection('crm_leads').find({ userId: { $in: userIds } }, { projection: { userId:1, name:1, email:1, mobile:1, tier:1, flags:1 } }).toArray()
      : [];
    const leadMap = Object.fromEntries(leads.map(l => [l.userId, l]));
    const enrich = f => ({ ...f, lead: leadMap[f.userId] || null });

    res.json({ ok: true, data: { overdue: overdue.map(enrich), today: today.map(enrich), upcoming: upcoming.map(enrich) } });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

router.patch('/:id', async (req, res) => {
  try {
    const crm = getCrmDb();
    const { ObjectId } = require('mongodb');
    const { status, scheduledFor } = req.body;
    const update = { status };
    if (status === 'completed') update.completedAt = new Date();
    if (scheduledFor) { update.scheduledFor = new Date(scheduledFor); update.status = 'rescheduled'; }

    await crm.collection('crm_followups').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: update }
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

module.exports = router;
