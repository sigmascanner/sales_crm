'use strict';

const jwt = require('jsonwebtoken');

function verifyToken(req, res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return res.status(401).json({ ok: false, error: 'No token provided' });
  }
  try {
    req.user = jwt.verify(header.slice(7), process.env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ ok: false, error: 'Invalid or expired token' });
  }
}

function requireManager(req, res, next) {
  if (req.user?.role !== 'manager') {
    return res.status(403).json({ ok: false, error: 'Manager access required' });
  }
  next();
}

module.exports = { verifyToken, requireManager };
