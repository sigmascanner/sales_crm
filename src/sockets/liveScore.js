'use strict';

const { ObjectId }    = require('mongodb');
const { fetchUserData } = require('../aggregations/buildLeads');
const { computeScore, computeFlags } = require('../services/scoring');
const { getCrmDb, getSourceDb } = require('../config/db');
const logger = require('../config/logger');

// Collections that indicate user activity in Sigma Scanner
const ACTIVITY_COLLECTIONS = [
  'liveScoring_User_Tracking',
  'backtest_Result',
  'etf_liveScoring_User_Tracking',
  'ETF_Backtest_Result',
];

// Debounce per user — if someone runs 5 backtests in 2s, rescore only once
const pending = new Map();
const DEBOUNCE_MS = 3000;

async function rescore(userId, io) {
  try {
    const src = getSourceDb();
    const crm = getCrmDb();

    let oid;
    try { oid = new ObjectId(userId); } catch { return; }

    const user = await src.collection('userdetail').findOne(
      { _id: oid },
      { projection: { name: 1, email: 1, mobile: 1, type: 1, createdOn: 1 } }
    );
    if (!user) return;

    const now = new Date();
    const signupDate = user.createdOn ? new Date(user.createdOn) : null;
    const daysSinceSignup = signupDate ? Math.floor((now - signupDate) / 86400000) : null;

    const data = await fetchUserData(src, userId);
    const scoreData = {
      credits:       data.credits,
      stockScoring:  data._raw.stockScoring,
      stockBacktest: data._raw.stockBacktest,
      etf:           data._raw.etf,
      portfolio:     data._raw.portfolio,
      broker:        data._raw.broker,
      daysSinceLastActivity: data.daysSinceLastActivity,
      daysSinceSignup,
    };

    const { scoreBreakdown, leadScore, tier } = computeScore(scoreData);
    const flags = computeFlags({ ...scoreData, daysSinceSignup });

    await crm.collection('crm_leads').updateOne(
      { userId },
      {
        $set: {
          features:             data.features,
          credits:              data.credits,
          lastActivityDate:     data.lastActivityDate,
          daysSinceLastActivity: data.daysSinceLastActivity,
          leadScore,
          scoreBreakdown,
          tier,
          flags,
          computedAt: now,
        },
      }
    );

    if (io) io.emit('lead_updated', { userId, leadScore, tier, flags });
    logger.debug(`liveScore: rescored ${userId} → ${tier} (${leadScore})`);
  } catch (e) {
    logger.error(`liveScore rescore error [${userId}]:`, e.message);
  }
}

function scheduleRescore(userId, io) {
  if (pending.has(userId)) clearTimeout(pending.get(userId));
  pending.set(userId, setTimeout(() => {
    pending.delete(userId);
    rescore(userId, io);
  }, DEBOUNCE_MS));
}

function initLiveScore(io, sourceClient) {
  const srcDb = sourceClient.db(process.env.SOURCE_DB_NAME || 'admin');

  for (const colName of ACTIVITY_COLLECTIONS) {
    try {
      const stream = srcDb.collection(colName).watch(
        [{ $match: { operationType: 'insert' } }],
        { fullDocument: 'updateLookup' }
      );

      stream.on('change', ({ fullDocument: doc }) => {
        const uid = doc?.userId || doc?.erId;
        if (!uid) return;
        scheduleRescore(String(uid), io);
      });

      stream.on('error', (e) => {
        logger.warn(`liveScore: ${colName} stream error: ${e.message}`);
      });

      logger.info(`liveScore: watching ${colName}`);
    } catch (e) {
      logger.warn(`liveScore: cannot watch ${colName}: ${e.message}`);
    }
  }
}

module.exports = { initLiveScore, scheduleRescore };
