'use strict';

const { getSourceDb, getCrmDb } = require('../config/db');
const { computeScore, computeFlags } = require('../services/scoring');
const logger = require('../config/logger');

const BATCH = 50;
const now = () => new Date();

function daysAgo(n) { return new Date(Date.now() - n * 86400000); }
function daysBetween(a, b) {
  if (!a) return null;
  return Math.floor((b - new Date(a)) / 86400000);
}

async function fetchUserData(src, userId) {
  const d7  = daysAgo(7);
  const d30 = daysAgo(30);

  const [ss7, ss30, ssAll, ssLast,
         sb7, sb30, sbAll, sbLast,
         es30, esAll, esLast,
         eb30, ebAll, ebLast,
         portfolios, brokers, credit] = await Promise.all([
    src.collection('liveScoring_User_Tracking').countDocuments({ userId, savedDate: { $gte: d7 } }),
    src.collection('liveScoring_User_Tracking').countDocuments({ userId, savedDate: { $gte: d30 } }),
    src.collection('liveScoring_User_Tracking').countDocuments({ userId }),
    src.collection('liveScoring_User_Tracking').findOne({ userId }, { sort: { savedDate: -1 }, projection: { savedDate: 1 } }),

    src.collection('backtest_Result').countDocuments({ userId, savedDate: { $gte: d7 } }),
    src.collection('backtest_Result').countDocuments({ userId, savedDate: { $gte: d30 } }),
    src.collection('backtest_Result').countDocuments({ userId }),
    src.collection('backtest_Result').findOne({ userId }, { sort: { savedDate: -1 }, projection: { savedDate: 1 } }),

    src.collection('etf_liveScoring_User_Tracking').countDocuments({ userId, requestedAt: { $gte: d30 } }),
    src.collection('etf_liveScoring_User_Tracking').countDocuments({ userId }),
    src.collection('etf_liveScoring_User_Tracking').findOne({ userId }, { sort: { requestedAt: -1 }, projection: { requestedAt: 1 } }),

    src.collection('ETF_Backtest_Result').countDocuments({ userId, savedDate: { $gte: d30 } }),
    src.collection('ETF_Backtest_Result').countDocuments({ userId }),
    src.collection('ETF_Backtest_Result').findOne({ userId }, { sort: { savedDate: -1 }, projection: { savedDate: 1 } }),

    src.collection('portfolio_details').find({ userId }, {
      projection: { portfolioName: 1, createdAt: 1, updatedAt: 1, borkrageType: 1, isInvested: 1, stockDetails: 1 }
    }).toArray(),

    src.collection('borkrage_details').find({ userId }, {
      projection: { borkrageType: 1, createdAt: 1 }
    }).toArray(),

    src.collection('user_Credit').findOne({ userId }, { sort: { endDate: -1 } }),
  ]);

  const portLastUsed = portfolios.reduce((max, p) => {
    const d = p.updatedAt ?? p.createdAt;
    return d && (!max || new Date(d) > new Date(max)) ? d : max;
  }, null);

  const allDates = [ssLast?.savedDate, sbLast?.savedDate, esLast?.requestedAt, ebLast?.savedDate, portLastUsed]
    .filter(Boolean).map(d => new Date(d));
  const lastActivityDate = allDates.length ? new Date(Math.max(...allDates)) : null;
  const n = now();
  const daysUntilEnd = credit?.endDate ? Math.ceil((new Date(credit.endDate) - n) / 86400000) : null;

  return {
    features: {
      stockScoring:  { used: ssAll > 0, count7d: ss7, count30d: ss30, countAll: ssAll, lastUsed: ssLast?.savedDate ?? null },
      stockBacktest: { used: sbAll > 0, count7d: sb7, count30d: sb30, countAll: sbAll, lastUsed: sbLast?.savedDate ?? null },
      etfScoring:    { used: esAll > 0, count30d: es30, countAll: esAll, lastUsed: esLast?.requestedAt ?? null },
      etfBacktest:   { used: ebAll > 0, count30d: eb30, countAll: ebAll, lastUsed: ebLast?.savedDate ?? null },
      portfolio:     { used: portfolios.length > 0, count: portfolios.length, totalStocks: portfolios.reduce((s, p) => s + (p.stockDetails?.length ?? 0), 0), hasPaperTrade: portfolios.some(p => p.isInvested === false), lastUsed: portLastUsed },
      broker:        { linked: brokers.length > 0, brokers: brokers.map(b => b.borkrageType), firstLinkedAt: brokers[0]?.createdAt ?? null },
    },
    credits: {
      total: credit?.totalCredits ?? 0,
      remaining: credit?.remainingCredits ?? 0,
      exhaustionPct: credit?.totalCredits > 0 ? Math.round((credit.totalCredits - credit.remainingCredits) / credit.totalCredits * 100) : 0,
      endDate: credit?.endDate ?? null,
      daysUntilEnd,
    },
    lastActivityDate,
    daysSinceLastActivity: daysBetween(lastActivityDate, n),
    _raw: {
      stockScoring: { count30d: ss30 },
      stockBacktest: { count30d: sb30 },
      etf: { scoringCount30d: es30, backtestCount30d: eb30 },
      portfolio: { count: portfolios.length },
      broker: { linked: brokers.length > 0 },
    },
  };
}

async function buildLeads(emitProgress) {
  const src = getSourceDb();
  const crm = getCrmDb();
  const startTime = Date.now();

  const users = await src.collection('userdetail')
    .find({ type: { $in: ['Free', 'Webinar'] } }, {
      projection: { _id: 1, name: 1, email: 1, mobile: 1, whatsappNumber: 1, type: 1, createdOn: 1 }
    }).toArray();

  logger.info(`buildLeads: processing ${users.length} users in batches of ${BATCH}`);

  const stats = { total: users.length, processed: 0, errors: 0, tiers: { Hot: 0, Warm: 0, Cold: 0, Dormant: 0 } };

  for (let i = 0; i < users.length; i += BATCH) {
    const batch = users.slice(i, i + BATCH);
    await Promise.all(batch.map(async (user) => {
      try {
        const userId = user._id.toString();
        const n = now();
        const signupDate = user.createdOn ? new Date(user.createdOn) : null;
        const daysSinceSignup = signupDate ? Math.floor((n - signupDate) / 86400000) : null;

        const data = await fetchUserData(src, userId);
        const scoreData = {
          credits: data.credits,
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

        const doc = {
          userId,
          name: user.name,
          email: user.email,
          mobile: user.mobile,
          whatsappNumber: user.whatsappNumber,
          type: user.type,
          signupDate,
          daysSinceSignup,
          features: data.features,
          credits: data.credits,
          lastActivityDate: data.lastActivityDate,
          daysSinceLastActivity: data.daysSinceLastActivity,
          leadScore,
          scoreBreakdown,
          tier,
          flags,
          computedAt: n,
        };

        await crm.collection('crm_leads').updateOne(
          { userId },
          {
            $set: doc,
            $setOnInsert: { assignedTo: null, status: 'new', createdAt: n },
          },
          { upsert: true }
        );

        stats.processed++;
        stats.tiers[tier]++;
      } catch (e) {
        stats.errors++;
        logger.error(`buildLeads error for user ${user._id}:`, e.message);
      }
    }));

    if (emitProgress) emitProgress({ done: Math.min(i + BATCH, users.length), total: users.length });
    logger.debug(`buildLeads: ${Math.min(i + BATCH, users.length)}/${users.length}`);
  }

  stats.runtimeMs = Date.now() - startTime;
  logger.info(`buildLeads complete: ${stats.processed} processed, ${stats.errors} errors in ${(stats.runtimeMs / 1000).toFixed(1)}s`);
  logger.info(`Tiers: Hot=${stats.tiers.Hot} Warm=${stats.tiers.Warm} Cold=${stats.tiers.Cold} Dormant=${stats.tiers.Dormant}`);

  return stats;
}

module.exports = { buildLeads, fetchUserData };
