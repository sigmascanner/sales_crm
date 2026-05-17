'use strict';

const router = require('express').Router();
const { ObjectId } = require('mongodb');
const { getCrmDb, getSourceDb } = require('../config/db');
const { requireManager } = require('../middleware/auth');
const { buildLeads } = require('../aggregations/buildLeads');
const logger = require('../config/logger');

// ── GET /leads ──────────────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const crm = getCrmDb();
    const { tier, type, assignedTo, hasPortfolio, brokerLinked, creditsLow,
            sort = 'leadScore', order = 'desc', limit = 50, skip = 0, search,
            dateFrom, dateTo, status, flagged, funnelId } = req.query;

    const filter = {};

    if (tier)   filter.tier = { $in: tier.split(',') };
    if (type)   filter.type = { $in: type.split(',') };
    if (status) filter.status = { $in: status.split(',') };

    if (assignedTo === 'me')         filter.assignedTo = req.user.userId;
    else if (assignedTo === 'unassigned') filter.assignedTo = null;
    else if (assignedTo)             filter.assignedTo = assignedTo;

    if (hasPortfolio === 'true')  filter['features.portfolio.used'] = true;
    if (brokerLinked  === 'true') filter['features.broker.linked'] = true;
    if (creditsLow    === 'true') filter['credits.exhaustionPct'] = { $gte: 80 };
    if (flagged)                  filter.flags = { $in: flagged.split(',') };
    if (funnelId)                 filter.funnelIds = funnelId;

    if (dateFrom || dateTo) {
      filter.signupDate = {};
      if (dateFrom) filter.signupDate.$gte = new Date(dateFrom);
      if (dateTo)   filter.signupDate.$lte = new Date(dateTo);
    }

    if (search) {
      const re = { $regex: search, $options: 'i' };
      filter.$or = [{ name: re }, { email: re }, { mobile: re }];
    }

    const sortMap = { leadScore: 'leadScore', lastActive: 'lastActivityDate', signupDate: 'signupDate', backtestCount: 'features.stockBacktest.countAll' };
    const sortField = sortMap[sort] || 'leadScore';
    const sortDir   = order === 'asc' ? 1 : -1;

    const [leads, total] = await Promise.all([
      crm.collection('crm_leads')
        .find(filter, { projection: { scoreBreakdown: 0 } })
        .sort({ [sortField]: sortDir })
        .skip(Number(skip))
        .limit(Number(limit))
        .toArray(),
      crm.collection('crm_leads').countDocuments(filter),
    ]);

    // Attach agent names
    const agentIds = [...new Set(leads.map(l => l.assignedTo).filter(Boolean))];
    let agentMap = {};
    if (agentIds.length) {
      const agents = await crm.collection('crm_users').find(
        { _id: { $in: agentIds.map(id => { try { return new ObjectId(id); } catch { return null; } }).filter(Boolean) } },
        { projection: { name: 1 } }
      ).toArray();
      agentMap = Object.fromEntries(agents.map(a => [a._id.toString(), a.name]));
    }
    const data = leads.map(l => ({ ...l, assignedToName: agentMap[l.assignedTo] || null }));

    res.json({ ok: true, data, total, skip: Number(skip), limit: Number(limit) });
  } catch (e) {
    logger.error('GET /leads:', e.message);
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// ── PATCH /leads/bulk-assign ────────────────────────────────────────────────
router.patch('/bulk-assign', requireManager, async (req, res) => {
  try {
    const crm = getCrmDb();
    const { mode, leadIds, filter: clientFilter, assignTo } = req.body;

    let mongoFilter = {};
    if (mode === 'ids') {
      if (!Array.isArray(leadIds) || !leadIds.length)
        return res.status(400).json({ ok: false, error: 'leadIds array required' });
      mongoFilter = { userId: { $in: leadIds } };
    } else if (mode === 'filter') {
      mongoFilter = buildFilterFromClient(clientFilter || {}, req.user.userId);
    } else {
      return res.status(400).json({ ok: false, error: 'mode must be ids or filter' });
    }

    const update = {
      $set: {
        assignedTo: assignTo || null,
        assignedAt: new Date(),
      }
    };

    const result = await crm.collection('crm_leads').updateMany(mongoFilter, update);

    // Log activity
    await crm.collection('crm_activity_log').insertOne({
      actorId: req.user.userId,
      actorName: req.user.name,
      action: 'bulk_assign',
      entityType: 'lead',
      entityId: 'bulk',
      details: { mode, count: result.modifiedCount, assignTo },
      createdAt: new Date(),
    });

    res.json({ ok: true, data: { modified: result.modifiedCount } });
  } catch (e) {
    logger.error('PATCH /leads/bulk-assign:', e.message);
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// ── GET /leads/stats ────────────────────────────────────────────────────────
router.get('/stats', async (req, res) => {
  try {
    const crm = getCrmDb();
    const src = getSourceDb();
    const d7 = new Date(Date.now() - 7 * 86400000);

    const [tierCounts, totalLeads, creditLow, followupsToday, newSignups7d] = await Promise.all([
      crm.collection('crm_leads').aggregate([{ $group: { _id: '$tier', count: { $sum: 1 } } }]).toArray(),
      crm.collection('crm_leads').countDocuments({}),
      crm.collection('crm_leads').countDocuments({ 'credits.exhaustionPct': { $gte: 90 } }),
      crm.collection('crm_followups').countDocuments({
        status: 'pending',
        scheduledFor: { $gte: startOfToday(), $lt: endOfToday() },
      }),
      src.collection('userdetail').countDocuments({ type: { $in: ['Free', 'Webinar'] }, createdOn: { $gte: d7 } }),
    ]);

    const tiers = Object.fromEntries(tierCounts.map(t => [t._id, t.count]));
    res.json({ ok: true, data: { tiers, totalLeads, creditLow, followupsToday, newSignups7d } });
  } catch (e) {
    logger.error('GET /leads/stats:', e.message);
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// ── GET /leads/:userId ──────────────────────────────────────────────────────
router.get('/:userId', async (req, res) => {
  try {
    const crm = getCrmDb();
    const [lead, notes] = await Promise.all([
      crm.collection('crm_leads').findOne({ userId: req.params.userId }),
      crm.collection('crm_notes').find({ userId: req.params.userId }).sort({ createdAt: -1 }).limit(20).toArray(),
    ]);
    if (!lead) return res.status(404).json({ ok: false, error: 'Lead not found' });
    res.json({ ok: true, data: { ...lead, notes } });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// ── PATCH /leads/:userId ────────────────────────────────────────────────────
router.patch('/:userId', async (req, res) => {
  try {
    const crm = getCrmDb();
    const allowed = ['assignedTo', 'status'];
    const update = {};
    for (const key of allowed) {
      if (req.body[key] !== undefined) update[key] = req.body[key];
    }
    if (!Object.keys(update).length)
      return res.status(400).json({ ok: false, error: 'Nothing to update' });

    update.updatedAt = new Date();
    if (update.assignedTo !== undefined) update.assignedAt = new Date();

    await crm.collection('crm_leads').updateOne({ userId: req.params.userId }, { $set: update });

    await crm.collection('crm_activity_log').insertOne({
      actorId: req.user.userId, actorName: req.user.name,
      action: 'lead_updated', entityType: 'lead', entityId: req.params.userId,
      details: update, createdAt: new Date(),
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// ── GET /leads/:userId/summary ──────────────────────────────────────────────
router.get('/:userId/summary', async (req, res) => {
  try {
    const crm = getCrmDb();
    const lead = await crm.collection('crm_leads').findOne({ userId: req.params.userId });
    if (!lead) return res.status(404).json({ ok: false, error: 'Lead not found' });

    res.json({ ok: true, data: generateSummary(lead) });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// ── POST /leads/rebuild ─────────────────────────────────────────────────────
router.post('/rebuild', requireManager, async (req, res) => {
  try {
    res.json({ ok: true, message: 'Rebuild started' });
    const { getIo } = require('../sockets/events');
    const io = getIo();
    const stats = await buildLeads((progress) => {
      if (io) io.emit('rebuild_progress', progress);
    });
    if (io) io.emit('lead_score_updated', { stats });
  } catch (e) {
    logger.error('POST /leads/rebuild:', e.message);
  }
});

// ── Helpers ─────────────────────────────────────────────────────────────────
function buildFilterFromClient(f, myUserId) {
  const filter = {};
  if (f.tier)   filter.tier = { $in: f.tier.split(',') };
  if (f.type)   filter.type = { $in: f.type.split(',') };
  if (f.assignedTo === 'me') filter.assignedTo = myUserId;
  else if (f.assignedTo === 'unassigned') filter.assignedTo = null;
  if (f.creditsLow === 'true') filter['credits.exhaustionPct'] = { $gte: 80 };
  if (f.hasPortfolio === 'true') filter['features.portfolio.used'] = true;
  if (f.brokerLinked === 'true') filter['features.broker.linked'] = true;
  return filter;
}

function startOfToday() {
  const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d;
}
function endOfToday() {
  const d = new Date(); d.setUTCHours(23, 59, 59, 999); return d;
}

function generateSummary(lead) {
  const { name, type, daysSinceSignup, features: f, credits, tier, flags, lastActivityDate } = lead;
  const rel = lastActivityDate
    ? relativeTime(new Date(lastActivityDate))
    : 'never';

  const topFeature = getTopFeature(f);
  const featureDesc = topFeature ? ` Their most-used feature is ${topFeature}.` : '';

  const story = [
    `${name} signed up ${daysSinceSignup ?? '?'} days ago via the ${type} funnel.`,
    featureDesc,
    ` Has ${credits.remaining}/${credits.total} credits left${credits.daysUntilEnd > 0 ? `, plan ends in ${credits.daysUntilEnd} days` : credits.daysUntilEnd !== null && credits.daysUntilEnd <= 0 ? `, plan expired` : ''}.`,
    ` Last active ${rel}.`,
  ].join('');

  const pitch = getPitch(name, tier, flags, f);
  const highlights = getHighlights(lead);

  return { story, pitch, highlights };
}

function getTopFeature(f) {
  const candidates = [
    { name: 'Stock Scoring', count: f.stockScoring?.countAll ?? 0 },
    { name: 'Stock Backtest', count: f.stockBacktest?.countAll ?? 0 },
    { name: 'ETF Scoring', count: f.etfScoring?.countAll ?? 0 },
    { name: 'ETF Backtest', count: f.etfBacktest?.countAll ?? 0 },
    { name: 'Portfolio', count: f.portfolio?.count ?? 0 },
  ].sort((a, b) => b.count - a.count);
  return candidates[0]?.count > 0 ? candidates[0].name : null;
}

function getPitch(name, tier, flags, f) {
  if (flags.includes('CREDIT_EXHAUSTED') && (tier === 'Hot' || tier === 'Warm'))
    return `Hi ${name}, noticed you're hitting your credit limit — Tribe gives you unlimited runs. Want a quick walkthrough?`;
  if (flags.includes('POWER_EXPLORER'))
    return `Hi ${name}, you've explored ${Object.values(f).filter(v => v.used).length} features already — Tribe unlocks everything with priority support.`;
  if (flags.includes('STUCK_AT_BROKER'))
    return `Hi ${name}, saw you linked your broker but haven't built a portfolio yet — let me walk you through it in 5 minutes.`;
  if (flags.includes('PLAN_ENDING'))
    return `Hi ${name}, your plan ends soon — let's talk about upgrading before you lose access.`;
  if (tier === 'Hot')
    return `Hi ${name}, you've been actively using Sigma Scanner — Tribe removes all limits and adds live alerts. Shall we connect?`;
  return `Hi ${name}, hope Sigma Scanner has been useful — I'd love to share what Tribe members are doing differently.`;
}

function getHighlights(lead) {
  const h = [];
  const f = lead.features;
  if (f.stockScoring.count30d > 0)  h.push(`Ran ${f.stockScoring.count30d} stock scans in last 30 days`);
  if (f.stockBacktest.count30d > 0) h.push(`Ran ${f.stockBacktest.count30d} backtests in last 30 days`);
  if (f.portfolio.count > 0)        h.push(`Has ${f.portfolio.count} portfolio(s) with ${f.portfolio.totalStocks} stocks`);
  if (f.broker.linked)              h.push(`Broker linked: ${f.broker.brokers.join(', ')}`);
  if (lead.credits.exhaustionPct > 80) h.push(`${lead.credits.exhaustionPct}% credits used — strong paywall pressure`);
  if (lead.flags.length)            h.push(`Flags: ${lead.flags.join(', ')}`);
  return h;
}

function relativeTime(date) {
  const diff = Math.floor((Date.now() - date) / 1000);
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

module.exports = router;
