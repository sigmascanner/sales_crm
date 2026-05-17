'use strict';

const cron   = require('node-cron');
const logger = require('../config/logger');
const { buildLeads } = require('../aggregations/buildLeads');
const { emitFollowupDue } = require('../sockets/events');
const { getCrmDb, getSourceDb } = require('../config/db');
const { scheduleRescore } = require('../sockets/liveScore');

function startJobs() {
  // Nightly lead rebuild — 03:00 IST = 21:30 UTC
  const rebuildSchedule = process.env.REBUILD_CRON || '30 21 * * *';
  cron.schedule(rebuildSchedule, async () => {
    logger.info('Cron: starting nightly lead rebuild');
    try {
      const stats = await buildLeads();
      logger.info('Cron: rebuild complete', stats);
      const { getIo } = require('../sockets/events');
      const io = getIo();
      if (io) io.emit('lead_score_updated', { stats });
    } catch (e) {
      logger.error('Cron: rebuild failed:', e.message);
    }
  });

  // Followup reminders — every 5 minutes
  cron.schedule('*/5 * * * *', async () => {
    try {
      const crm = getCrmDb();
      const soon = new Date(Date.now() + 15 * 60 * 1000);
      const now  = new Date();
      const dues = await crm.collection('crm_followups').find({
        status: 'pending',
        scheduledFor: { $gte: now, $lte: soon },
        remindedAt: { $exists: false },
      }).toArray();

      for (const f of dues) {
        emitFollowupDue(f.assignedTo, f);
        await crm.collection('crm_followups').updateOne({ _id: f._id }, { $set: { remindedAt: new Date() } });
      }
    } catch (e) {
      logger.error('Cron: followup reminder error:', e.message);
    }
  });

  // Activity polling — every 5 minutes, rescore users who did anything in source DB
  cron.schedule('*/5 * * * *', async () => {
    try {
      const src = getSourceDb();
      const crm = getCrmDb();
      const { getIo } = require('../sockets/events');
      const io = getIo();
      const since = new Date(Date.now() - 6 * 60 * 1000);

      const userIds = new Set();

      // Collections where userId is the ObjectId string
      const activityCols = [
        { col: 'liveScoring_User_Tracking',    tsField: 'savedDate'    },
        { col: 'backtest_Result',              tsField: 'savedDate'    },
        { col: 'etf_liveScoring_User_Tracking', tsField: 'requestedAt' },
        { col: 'ETF_Backtest_Result',          tsField: 'savedDate'    },
      ];

      for (const { col, tsField } of activityCols) {
        const docs = await src.collection(col).find(
          { [tsField]: { $gte: since } },
          { projection: { userId: 1 } }
        ).toArray();
        docs.forEach(d => { if (d.userId) userIds.add(String(d.userId)); });
      }

      // portfolio_details — userId is email, look up crm_leads to get ObjectId userId
      const portfolioDocs = await src.collection('portfolio_details').find(
        { createdAt: { $gte: since } },
        { projection: { userId: 1 } }
      ).toArray();

      if (portfolioDocs.length) {
        const emails = [...new Set(portfolioDocs.map(d => d.userId).filter(Boolean))];
        const leads = await crm.collection('crm_leads').find(
          { email: { $in: emails } },
          { projection: { userId: 1 } }
        ).toArray();
        leads.forEach(l => { if (l.userId) userIds.add(l.userId); });
      }

      if (userIds.size > 0) {
        logger.info(`Cron: activity poll → ${userIds.size} active user(s) queued for rescore`);
        for (const uid of userIds) scheduleRescore(uid, io);
      }
    } catch (e) {
      logger.error('Cron: activity poll error:', e.message);
    }
  });

  logger.info('Cron jobs started');
}

module.exports = { startJobs };