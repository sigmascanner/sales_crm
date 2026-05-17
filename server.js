'use strict';

require('dotenv').config();

const express    = require('express');
const http       = require('http');
const { Server } = require('socket.io');
const cors       = require('cors');
const path       = require('path');

const logger   = require('./src/config/logger');
const db       = require('./src/config/db');
const sockets  = require('./src/sockets/events');
const { startJobs } = require('./src/jobs/cron');
const { verifyToken } = require('./src/middleware/auth');

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, { cors: { origin: '*' } });

// ── Middleware ───────────────────────────────────────────────────────────────
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'frontend')));

// ── API Routes ───────────────────────────────────────────────────────────────
app.use('/api/auth',      require('./src/routes/auth'));
app.use('/api/leads',     verifyToken, require('./src/routes/leads'));
app.use('/api/notes',     verifyToken, require('./src/routes/notes'));
app.use('/api/followups', verifyToken, require('./src/routes/followups'));
app.use('/api/users',     verifyToken, require('./src/routes/users'));
app.use('/api/analytics', verifyToken, require('./src/routes/analytics'));
app.use('/api/renewals',  verifyToken, require('./src/routes/renewals'));
app.use('/api/funnels',   verifyToken, require('./src/routes/funnels'));
app.use('/api/webinars',  verifyToken, require('./src/routes/webinars'));

app.get('/api/health', (_req, res) => res.json({ ok: true, ts: new Date() }));

// ── SPA fallback ─────────────────────────────────────────────────────────────
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'frontend', 'index.html'));
});

// ── Global error handler ─────────────────────────────────────────────────────
app.use((err, _req, res, _next) => {
  logger.error('Unhandled error:', err.message);
  res.status(500).json({ ok: false, error: 'Internal server error' });
});

// ── Startup ──────────────────────────────────────────────────────────────────
(async () => {
  try {
    await db.connect();
    sockets.init(io, db.getSourceClient());
    startJobs();

    const PORT = process.env.PORT || 4000;
    server.listen(PORT, () => {
      logger.info(`Sigma CRM running → http://localhost:${PORT}`);
    });
  } catch (e) {
    logger.error('Startup failed:', e.message);
    process.exit(1);
  }
})();

process.on('SIGTERM', async () => { await db.close(); process.exit(0); });
process.on('SIGINT',  async () => { await db.close(); process.exit(0); });
