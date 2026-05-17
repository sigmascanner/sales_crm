'use strict';

const router = require('express').Router();
const { getCrmDb, getSourceDb } = require('../config/db');
const { requireManager } = require('../middleware/auth');

router.get('/funnel', async (req, res) => {
  try {
    const crm = getCrmDb();
    const src = getSourceDb();

    const [total, usedAny, usedBacktest, hasPortfolio, hasBroker, tribeTotal, converted] = await Promise.all([
      crm.collection('crm_leads').countDocuments({}),
      crm.collection('crm_leads').countDocuments({ $or: [{ 'features.stockScoring.used': true }, { 'features.etfScoring.used': true }] }),
      crm.collection('crm_leads').countDocuments({ 'features.stockBacktest.used': true }),
      crm.collection('crm_leads').countDocuments({ 'features.portfolio.used': true }),
      crm.collection('crm_leads').countDocuments({ 'features.broker.linked': true }),
      src.collection('userdetail').countDocuments({ type: 'Tribe' }),
      crm.collection('crm_leads').countDocuments({ status: 'converted' }),
    ]);

    res.json({ ok: true, data: { total, usedAny, usedBacktest, hasPortfolio, hasBroker, tribeTotal, converted } });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

router.get('/credits', async (req, res) => {
  try {
    const crm = getCrmDb();
    const buckets = await crm.collection('crm_leads').aggregate([
      { $match: { 'credits.total': { $gt: 0 } } },
      { $bucket: {
          groupBy: '$credits.exhaustionPct',
          boundaries: [0, 20, 40, 60, 80, 90, 100, 101],
          default: 'other',
          output: { count: { $sum: 1 } }
      }}
    ]).toArray();
    res.json({ ok: true, data: buckets });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

router.get('/team', requireManager, async (req, res) => {
  try {
    const crm = getCrmDb();
    const d7 = new Date(Date.now() - 7 * 86400000);

    const [notes, assigned] = await Promise.all([
      crm.collection('crm_notes').aggregate([
        { $match: { createdAt: { $gte: d7 } } },
        { $group: { _id: '$authorId', name: { $first: '$authorName' }, notes: { $sum: 1 },
            converted: { $sum: { $cond: [{ $eq: ['$outcome', 'converted'] }, 1, 0] } } } }
      ]).toArray(),
      crm.collection('crm_leads').aggregate([
        { $match: { assignedTo: { $ne: null } } },
        { $group: { _id: '$assignedTo', assigned: { $sum: 1 },
            hot: { $sum: { $cond: [{ $eq: ['$tier', 'Hot'] }, 1, 0] } } } }
      ]).toArray(),
    ]);

    const assignedMap = Object.fromEntries(assigned.map(a => [a._id, a]));
    const data = notes.map(n => ({ ...n, ...assignedMap[n._id] }));
    res.json({ ok: true, data });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

router.get('/inactive', async (req, res) => {
  try {
    const crm = getCrmDb();
    const now = new Date();
    const d7  = new Date(now - 7  * 86400000);
    const d14 = new Date(now - 14 * 86400000);
    const d30 = new Date(now - 30 * 86400000);

    const proj = { userId: 1, name: 1, email: 1, mobile: 1, tier: 1, leadScore: 1, lastActivityDate: 1, daysSinceLastActivity: 1, flags: 1, features: 1, assignedTo: 1 };

    const [goingCold, cold, lost] = await Promise.all([
      crm.collection('crm_leads').find({ lastActivityDate: { $gte: d14, $lt: d7 } }, { projection: proj }).sort({ leadScore: -1 }).limit(200).toArray(),
      crm.collection('crm_leads').find({ lastActivityDate: { $gte: d30, $lt: d14 } }, { projection: proj }).sort({ leadScore: -1 }).limit(200).toArray(),
      crm.collection('crm_leads').find({ $or: [{ lastActivityDate: { $lt: d30 } }, { lastActivityDate: null }] }, { projection: proj }).sort({ leadScore: -1 }).limit(200).toArray(),
    ]);

    res.json({ ok: true, data: { goingCold, cold, lost } });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

router.get('/recent-signups', async (req, res) => {
  try {
    const src = getSourceDb();
    const limit = Math.min(parseInt(req.query.limit) || 20, 50);
    const data = await src.collection('userdetail')
      .find(
        { type: { $in: ['Free', 'Webinar'] } },
        { projection: { _id: 1, name: 1, email: 1, mobile: 1, type: 1, createdOn: 1 } }
      )
      .sort({ createdOn: -1 })
      .limit(limit)
      .toArray();
    res.json({ ok: true, data: data.map(u => ({ ...u, userId: u._id.toString() })) });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

router.get('/signups-trend', async (req, res) => {
  try {
    const src = getSourceDb();
    const groupBy = req.query.groupBy || 'day';

    let since, groupStage;

    if (groupBy === 'quarter') {
      since = new Date(Date.now() - 548 * 86400000); // ~18 months
      groupStage = { $group: {
        _id: {
          year:    { $year:  { date: '$createdOn', timezone: 'Asia/Kolkata' } },
          quarter: { $ceil:  { $divide: [{ $month: { date: '$createdOn', timezone: 'Asia/Kolkata' } }, 3] } },
        },
        count: { $sum: 1 }
      }};
    } else if (groupBy === 'month') {
      since = new Date(Date.now() - 365 * 86400000);
      groupStage = { $group: {
        _id: { $dateToString: { format: '%Y-%m', date: '$createdOn', timezone: 'Asia/Kolkata' } },
        count: { $sum: 1 }
      }};
    } else {
      const days = Math.min(parseInt(req.query.days) || 30, 90);
      since = new Date(Date.now() - days * 86400000);
      groupStage = { $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdOn', timezone: 'Asia/Kolkata' } },
        count: { $sum: 1 }
      }};
    }

    const raw = await src.collection('userdetail').aggregate([
      { $match: { type: { $in: ['Free', 'Webinar'] }, createdOn: { $gte: since } } },
      groupStage,
      { $sort: { _id: 1 } }
    ]).toArray();

    const data = groupBy === 'quarter'
      ? raw.map(d => ({ _id: `${d._id.year} Q${d._id.quarter}`, count: d.count }))
      : raw;

    res.json({ ok: true, data });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

router.get('/sales-kpis', async (req, res) => {
  try {
    const crm = getCrmDb();
    const src = getSourceDb();
    const d7  = new Date(Date.now() - 7  * 86400000);
    const d14 = new Date(Date.now() - 14 * 86400000);

    const [
      signupsThisWeek, signupsLastWeek,
      totalLeads, funnelLeads, creditExhausted,
      notedLeads, converted,
      avgScores,
    ] = await Promise.all([
      src.collection('userdetail').countDocuments({ type: { $in: ['Free','Webinar'] }, createdOn: { $gte: d7 } }),
      src.collection('userdetail').countDocuments({ type: { $in: ['Free','Webinar'] }, createdOn: { $gte: d14, $lt: d7 } }),
      crm.collection('crm_leads').countDocuments({}),
      crm.collection('crm_leads').countDocuments({ funnelIds: { $exists: true, $not: { $size: 0 } } }),
      crm.collection('crm_leads').countDocuments({ 'credits.exhaustionPct': { $gte: 90 } }),
      crm.collection('crm_notes').aggregate([
        { $match: { createdAt: { $gte: d7 } } },
        { $group: { _id: '$userId' } },
        { $count: 'n' },
      ]).toArray(),
      crm.collection('crm_leads').countDocuments({ status: 'converted' }),
      crm.collection('crm_leads').aggregate([
        { $group: { _id: null, all: { $avg: '$leadScore' }, hot: { $avg: { $cond: [{ $eq: ['$tier','Hot'] }, '$leadScore', null] } } } }
      ]).toArray(),
    ]);

    const signupsWoWPct  = signupsLastWeek > 0 ? Math.round((signupsThisWeek - signupsLastWeek) / signupsLastWeek * 100) : null;
    const funnelFillRate = totalLeads > 0 ? Math.round(funnelLeads / totalLeads * 100) : 0;
    const creditExhPct   = totalLeads > 0 ? Math.round(creditExhausted / totalLeads * 100) : 0;
    const convRate       = totalLeads > 0 ? Math.round(converted / totalLeads * 100) : 0;

    res.json({ ok: true, data: {
      signupsThisWeek, signupsLastWeek, signupsWoWPct,
      leadsContactedLast7d: notedLeads[0]?.n || 0,
      funnelFillRate,
      creditExhPct,
      convRate,
      avgScoreAll: Math.round(avgScores[0]?.all || 0),
      avgScoreHot: Math.round(avgScores[0]?.hot || 0),
    }});
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

module.exports = router;
