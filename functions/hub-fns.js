// The customer page — one link per customer (lib/hub.js decides what it shows).
//
//   clientHubLink   callable { clientId }             → { ok, token }
//                   callable { clientId, stop: true } → { ok, stopped }
//   hubOnJob / hubOnInvoice / hubOnQuote   Firestore triggers
//
// The page is rebuilt HERE, on every write that changes something it shows,
// whichever device made the write — the crew marking a visit done from the
// truck refreshes the customer's page the same as the office sending a bill.
// The app never writes a hub doc (firestore.rules only lets it write
// quote/inv/bundle shares); the admin SDK does, so the doc is always whole.
//
// Cost: a write to a job, invoice or quote of a customer WITHOUT a page is
// one client read. With a page: three equality queries on that customer's
// records (select()ed down to the fields the page uses) and one write.

'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const crypto = require('crypto');
const H = require('./lib/hub.js');
const REF = require('./lib/referrals.js');
const { requireMember } = require('./lib/http.js');

const db = () => admin.firestore();
const OFFICE = ['owner', 'admin', 'sales'];

const JOB_FIELDS = ['clientId', 'date', 'time', 'service', 'status', 'completedAt', 'cancelled', 'changeAsk'];
const INVOICE_FIELDS = ['clientId', 'num', 'id', 'date', 'grand', 'total', 'paid', 'payStatus', 'paidAt', 'shareId', 'status', 'void', 'deleted', 'jobId', 'hidePhotos'];
const QUOTE_FIELDS = ['clientId', 'num', 'id', 'service', 'title', 'grand', 'totalOverride', 'status', 'expires', 'shareId', 'convertedJobId'];

async function forClient(org, name, clientId, fields) {
  const col = db().collection('orgs').doc(org).collection(name);
  // Records written by older code carry the id as text; both are the customer.
  const snap = await col.where('clientId', 'in', [clientId, String(clientId)]).select(...fields).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** Rebuild one customer's page, if they have one. Returns the token or null. */
async function rebuildHub(org, clientId) {
  const clientRef = db().doc(`orgs/${org}/clients/${clientId}`);
  const clientSnap = await clientRef.get();
  const client = clientSnap.exists ? clientSnap.data() : null;
  const token = client && typeof client.hubShareId === 'string' && H.HUB_TOKEN_RE.test(client.hubShareId) ? client.hubShareId : null;
  if (!token) return null;
  const [shared, jobs, invoices, quotes] = await Promise.all([
    db().doc(`orgs/${org}/meta/shared`).get(),
    forClient(org, 'jobs', clientId, JOB_FIELDS),
    forClient(org, 'invoices', clientId, INVOICE_FIELDS),
    forClient(org, 'quotes', clientId, QUOTE_FIELDS)
  ]);
  const settings = (shared.exists && shared.data().settings) || {};
  // The referral program is on and this customer has no code yet: give them one.
  if (REF.referralConfig(settings).on && !REF.REF_RE.test(String(client.refCode || ''))) {
    client.refCode = REF.newRefCode(crypto.randomBytes);
    await clientRef.update({ refCode: client.refCode });
  }
  const doc = H.hubDoc({ client: { ...client, id: client.id ?? clientId }, jobs, invoices, quotes, settings });
  await db().doc(`publicShares/${token}`).set({ ...doc, org }, { merge: false });
  return token;
}

exports.clientHubLink = onCall(async (request) => {
  const me = requireMember(request);
  if (!OFFICE.includes(me.role)) throw new HttpsError('permission-denied', 'Only the office can share a customer page.');
  const clientId = Math.floor(Number(request.data?.clientId));
  if (!Number.isFinite(clientId) || clientId < 0) throw new HttpsError('invalid-argument', 'Which customer?');
  const clientRef = db().doc(`orgs/${me.org}/clients/${clientId}`);
  const snap = await clientRef.get();
  if (!snap.exists) throw new HttpsError('not-found', 'No such customer.');
  const existing = snap.data().hubShareId;

  // Stop sharing: the link stops working for good. A new link is a new token.
  if (request.data?.stop === true) {
    if (typeof existing === 'string' && H.HUB_TOKEN_RE.test(existing)) {
      const batch = db().batch();
      batch.set(db().doc(`publicShares/${existing}`), { kind: 'retired', retired: true, org: me.org, retiredAt: Date.now() }, { merge: false });
      batch.update(clientRef, { hubShareId: admin.firestore.FieldValue.delete() });
      await batch.commit();
    }
    logger.info('clientHubLink: stopped', { org: me.org, clientId });
    return { ok: true, stopped: true };
  }

  if (!(typeof existing === 'string' && H.HUB_TOKEN_RE.test(existing))) {
    await clientRef.update({ hubShareId: H.newHubToken(clientId) });
  }
  const token = await rebuildHub(me.org, clientId);
  logger.info('clientHubLink', { org: me.org, clientId, fresh: !existing });
  return { ok: true, token };
});

function onRecord(collection) {
  return onDocumentWritten(`orgs/{org}/${collection}/{id}`, async (event) => {
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    if (!H.hubRelevantChange(before, after)) return;
    for (const clientId of H.touchedClients(before, after)) {
      try { await rebuildHub(event.params.org, clientId); }
      catch (e) { logger.error('hub rebuild failed', { org: event.params.org, collection, clientId, err: e.message }); }
    }
  });
}

// The customer renamed (the greeting) or deleted — a deleted customer's page
// stops working rather than staying readable with what it last showed.
exports.hubOnClient = onDocumentWritten('orgs/{org}/clients/{id}', async (event) => {
  const before = event.data?.before?.exists ? event.data.before.data() : null;
  const after = event.data?.after?.exists ? event.data.after.data() : null;
  const action = H.clientHubAction(before, after);
  if (!action) return;
  const org = event.params.org;
  try {
    if (action === 'retire') {
      await db().doc(`publicShares/${before.hubShareId}`).set({ kind: 'retired', retired: true, org, retiredAt: Date.now() }, { merge: false });
    } else {
      await rebuildHub(org, Number(after.id ?? event.params.id));
    }
  } catch (e) { logger.error('hub client update failed', { org, action, err: e.message }); }
});

// The business changed its name, phone, email or request form: every page
// it has out carries the letterhead, so each is rebuilt. Settings writes that
// don't touch the letterhead (templates, the crew roster) are skipped.
exports.hubOnSettings = onDocumentWritten('orgs/{org}/meta/shared', async (event) => {
  const before = event.data?.before?.exists ? event.data.before.data() : null;
  const after = event.data?.after?.exists ? event.data.after.data() : null;
  if (!after || !H.letterheadChanged(before && before.settings, after.settings)) return;
  const org = event.params.org;
  const snap = await db().collection('orgs').doc(org).collection('clients').where('hubShareId', '>', '').select('id').get();
  for (const d of snap.docs) {
    try { await rebuildHub(org, Number(d.data().id ?? d.id)); }
    catch (e) { logger.error('hub letterhead rebuild failed', { org, client: d.id, err: e.message }); }
  }
  logger.info('hub letterhead rebuild', { org, pages: snap.size });
});

exports.hubOnJob = onRecord('jobs');
exports.hubOnInvoice = onRecord('invoices');
exports.hubOnQuote = onRecord('quotes');
exports.rebuildHub = rebuildHub;
