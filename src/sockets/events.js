'use strict';

const { initLiveScore } = require('./liveScore');

let io;

function init(socketIo, sourceClient) {
  io = socketIo;

  io.on('connection', (socket) => {
    const user = socket.handshake.auth?.user;
    if (user) socket.join(`user:${user.userId}`);
  });

  // Watch for new Free/Webinar signups on the source DB
  try {
    const userdetail = sourceClient.db(process.env.SOURCE_DB_NAME || 'admin').collection('userdetail');
    const stream = userdetail.watch([
      { $match: { operationType: 'insert', 'fullDocument.type': { $in: ['Free', 'Webinar'] } } }
    ], { fullDocument: 'updateLookup' });

    stream.on('change', (change) => {
      const doc = change.fullDocument;
      io.emit('new_signup', {
        name: doc.name,
        email: doc.email,
        mobile: doc.mobile,
        type: doc.type,
        signupAt: doc.createdOn || new Date(),
      });
    });

    stream.on('error', (e) => {
      // Change streams require replica set — silently skip in standalone mode
      require('../config/logger').warn('Change stream unavailable:', e.message);
    });
  } catch (e) {
    require('../config/logger').warn('Change stream init failed:', e.message);
  }

  // Live activity scoring — rescore individual users on each activity insert
  initLiveScore(io, sourceClient);
}

function getIo() { return io; }

function emitFollowupDue(assignedTo, followup) {
  if (io) io.to(`user:${assignedTo}`).emit('followup_due', followup);
}

module.exports = { init, getIo, emitFollowupDue };
