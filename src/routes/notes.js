'use strict';

const router = require('express').Router();
const { getCrmDb } = require('../config/db');
const logger = require('../config/logger');

router.post('/', async (req, res) => {
  try {
    const crm = getCrmDb();
    const { leadId, userId, outcome, text, followupDate } = req.body;
    if (!leadId || !outcome || !text)
      return res.status(400).json({ ok: false, error: 'leadId, outcome, text required' });

    const note = {
      leadId, userId,
      authorId: req.user.userId,
      authorName: req.user.name,
      outcome, text,
      followupDate: followupDate ? new Date(followupDate) : null,
      createdAt: new Date(),
    };

    const result = await crm.collection('crm_notes').insertOne(note);

    // Create followup record if followupDate given
    if (followupDate) {
      await crm.collection('crm_followups').insertOne({
        leadId, userId,
        noteId: result.insertedId.toString(),
        scheduledFor: new Date(followupDate),
        assignedTo: req.user.userId,
        status: 'pending',
        completedAt: null,
        createdAt: new Date(),
      });
    }

    // Update lead status if outcome is terminal
    const statusMap = { converted: 'converted', not_interested: 'not_interested', interested: 'interested', connected: 'contacted' };
    if (statusMap[outcome]) {
      await crm.collection('crm_leads').updateOne({ userId }, { $set: { status: statusMap[outcome] } });
    }

    await crm.collection('crm_activity_log').insertOne({
      actorId: req.user.userId, actorName: req.user.name,
      action: 'note_added', entityType: 'lead', entityId: userId,
      details: { outcome, hasFollowup: !!followupDate }, createdAt: new Date(),
    });

    const { getIo } = require('../sockets/events');
    const io = getIo();
    if (io) io.emit('note_added', { leadId, userId, note: { ...note, _id: result.insertedId } });

    res.json({ ok: true, data: { _id: result.insertedId, ...note } });
  } catch (e) {
    logger.error('POST /notes:', e.message);
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

router.get('/', async (req, res) => {
  try {
    const crm = getCrmDb();
    const { leadId, userId } = req.query;
    const filter = {};
    if (leadId) filter.leadId = leadId;
    if (userId) filter.userId = userId;

    const notes = await crm.collection('crm_notes')
      .find(filter).sort({ createdAt: -1 }).limit(50).toArray();
    res.json({ ok: true, data: notes });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

module.exports = router;
