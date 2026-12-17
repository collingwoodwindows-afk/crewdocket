// Cullen HQ: what the iPhone app needs that the database rules keep server-side.
// One call, owner and admins only: the Mac's state and what the listener did today.
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const H = require('./lib/http.js');

const db = () => admin.firestore();
const DAY = 86400000;
const startOfTodayToronto = () => {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Toronto' }));
  const offset = Date.now() - d.getTime();
  d.setHours(0, 0, 0, 0);
  return d.getTime() + offset;
};

exports.hqStatus = onCall({ cors: true }, async (request) => {
  const me = H.requireMember(request);
  if (!['owner', 'admin'].includes(me.role)) throw new HttpsError('permission-denied', 'Owner only.');
  const since = startOfTodayToronto();
  const [devs, meta, threads] = await Promise.all([
    db().collection('ambientDevices').where('org', '==', me.org).get(),
    db().doc(`orgs/${me.org}/meta/ambient`).get(),
    db().collection(`orgs/${me.org}/ambientThreads`).where('updatedAt', '>', since).get()
  ]);
  const deals = threads.docs.map((d) => d.get('deal')).filter(Boolean);
  return {
    now: Date.now(),
    live: !!meta.get('live'),
    devices: devs.docs.map((d) => ({
      label: d.get('label') || 'Device',
      lastSeen: Number(d.get('lastSeen')) || 0,
      heartbeats: !!d.get('beats'),
      access: d.get('access') ?? null
    })),
    today: {
      conversations: threads.size,
      deals: deals.filter((x) => x && !['none', 'inquiry'].includes(x.stage)).length
    }
  };
});
