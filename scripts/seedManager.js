'use strict';

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const bcrypt     = require('bcrypt');
const { connect, getCrmDb, close } = require('../src/config/db');

const ACCOUNTS = [
  { name: 'Admin Manager', username: 'admin',   email: 'admin@greensigma.com',  password: 'GreenSigma@2025', role: 'manager' },
  { name: 'Sales Rep 1',   username: 'rep1',    email: 'rep1@greensigma.com',   password: 'Rep1@2025',        role: 'rep' },
  { name: 'Sales Rep 2',   username: 'rep2',    email: 'rep2@greensigma.com',   password: 'Rep2@2025',        role: 'rep' },
  { name: 'Sales Rep 3',   username: 'rep3',    email: 'rep3@greensigma.com',   password: 'Rep3@2025',        role: 'rep' },
  { name: 'Sales Rep 4',   username: 'rep4',    email: 'rep4@greensigma.com',   password: 'Rep4@2025',        role: 'rep' },
];

async function seed() {
  await connect();
  const crm = getCrmDb();
  const rounds = Number(process.env.BCRYPT_ROUNDS) || 10;

  for (const account of ACCOUNTS) {
    const existing = await crm.collection('crm_users').findOne({ username: account.username });
    if (existing) {
      console.log(`  SKIP  ${account.username} (already exists)`);
      continue;
    }
    const passwordHash = await bcrypt.hash(account.password, rounds);
    await crm.collection('crm_users').insertOne({
      name: account.name,
      username: account.username,
      email: account.email,
      passwordHash,
      role: account.role,
      active: true,
      notificationSound: true,
      createdAt: new Date(),
    });
    console.log(`  ✅    ${account.username} (${account.role}) — password: ${account.password}`);
  }

  console.log('\nDone. Change passwords in Settings after first login.\n');
  await close();
}

seed().catch(e => { console.error(e.message); process.exit(1); });
