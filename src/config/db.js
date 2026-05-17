'use strict';

const { MongoClient } = require('mongodb');
const logger = require('./logger');

let sourceClient, crmClient, sourceDb, crmDb;

async function connect() {
  const srcUri = process.env.SOURCE_MONGO_URI;
  const crmUri = process.env.CRM_MONGO_URI || srcUri;

  if (!srcUri) throw new Error('SOURCE_MONGO_URI is not set');

  sourceClient = new MongoClient(srcUri);
  await sourceClient.connect();
  sourceDb = sourceClient.db(process.env.SOURCE_DB_NAME || 'admin');
  logger.info(`Source DB connected → ${process.env.SOURCE_DB_NAME || 'admin'}`);

  if (crmUri === srcUri) {
    crmClient = sourceClient;
  } else {
    crmClient = new MongoClient(crmUri);
    await crmClient.connect();
  }
  crmDb = crmClient.db(process.env.CRM_DB_NAME || 'sigma_crm');
  logger.info(`CRM DB connected → ${process.env.CRM_DB_NAME || 'sigma_crm'}`);

  await ensureIndexes();
}

async function ensureIndexes() {
  try {
    const leads = crmDb.collection('crm_leads');
    await leads.createIndex({ userId: 1 }, { unique: true });
    await leads.createIndex({ tier: 1 });
    await leads.createIndex({ assignedTo: 1 });
    await leads.createIndex({ leadScore: -1 });
    await leads.createIndex({ lastActivityDate: -1 });
    await leads.createIndex({ type: 1 });
    await leads.createIndex({ 'credits.remaining': 1 });

    const followups = crmDb.collection('crm_followups');
    await followups.createIndex({ assignedTo: 1, status: 1, scheduledFor: 1 });

    const registered = crmDb.collection('crm_registered');
    await registered.createIndex({ email: 1 });
    await registered.createIndex({ phone: 1 });
    await registered.createIndex({ matched: 1 });
    await registered.createIndex({ batchId: 1 });

    logger.info('MongoDB indexes ensured');
  } catch (e) {
    logger.warn('Index creation warning:', e.message);
  }
}

function getSourceDb() { return sourceDb; }
function getCrmDb()    { return crmDb; }
function getSourceClient() { return sourceClient; }

async function close() {
  if (sourceClient) await sourceClient.close();
  if (crmClient && crmClient !== sourceClient) await crmClient.close();
}

module.exports = { connect, getSourceDb, getCrmDb, getSourceClient, close };
