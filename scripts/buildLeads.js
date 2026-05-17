'use strict';

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const { connect, close } = require('../src/config/db');
const { buildLeads } = require('../src/aggregations/buildLeads');

(async () => {
  await connect();
  console.log('Starting lead rebuild…');
  const stats = await buildLeads();
  console.log('\nTop stats:', stats);
  await close();
})().catch(e => { console.error(e.message); process.exit(1); });
