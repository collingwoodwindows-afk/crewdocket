// platformOverview — every business on CrewDocket, for the people who run it.
//
//   callable, no arguments → { ok, generatedAt, summary, rows }
//
// Only uids listed in PLATFORM_ADMIN_UIDS may call it (functions/.env.<project>;
// empty means nobody). It reads across every business, so it never trusts
// anything the caller sends — the uid on the verified token is the whole
// check. Read-only: it changes nothing.
//
// Cost: one listing of orgs, then per business a handful of count()
// aggregations and five small reads, a few at a time. Fine into the
// hundreds of businesses; past that it wants a nightly rollup instead.
//
// platformTexting — the one thing the team changes from the console: who may
// have a business number, and pausing one that is misbehaving.
//
//   callable { org, action: allow|revoke|suspend|resume|cap, dailyCap? }

'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { defineString } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const P = require('./lib/platform.js');
const T = require('./lib/texting.js');
const CE = require('./lib/clientErrors.js');
const { FieldValue } = require('firebase-admin/firestore');

const PLATFORM_ADMIN_UIDS = defineString('PLATFORM_ADMIN_UIDS', { default: '' });
const MAX_ORGS = 500;
const db = () => admin.firestore();

async function count(q) {
  try { return (await q.count().get()).data().count; } catch (_) { return 0; }
}

async function facts(id, org) {
  const base = db().collection('orgs').doc(id);
  const col = (name) => base.collection(name);
  const [owner, members, shared, counters, clients, jobs, quotes, acceptedQuotes, invoices, paidInvoices, leads, textingAcct, textingMonth] = await Promise.all([
    org.ownerUid ? admin.auth().getUser(org.ownerUid).then((u) => ({
      email: u.email || '', displayName: u.displayName || '',
      creationTime: u.metadata.creationTime, lastSignInTime: u.metadata.lastSignInTime,
      lastRefreshTime: u.metadata.lastRefreshTime || null
    })).catch(() => ({})) : Promise.resolve({}),
    count(col('members').where('active', '==', true)),
    base.collection('meta').doc('shared').get(),
    base.collection('meta').doc('counters').get(),
    count(col('clients')),
    count(col('jobs')),
    count(col('quotes')),
    count(col('quotes').where('status', '==', 'accepted')),
    count(col('invoices')),
    count(col('invoices').where('paid', '==', true)),
    count(col('leads')),
    db().doc(`textingAccounts/${id}`).get(),
    base.collection('usage').doc(T.monthKey()).get()
  ]);
  const sharedData = shared.exists ? shared.data() : {};
  return {
    id, org, owner, members,
    // Only the settings the panel shows — never templates, crew or pay.
    shared: { settings: {
      business: sharedData.settings?.business || {},
      trade: sharedData.settings?.trade || {},
      pricing: sharedData.settings?.pricing || {},
      texting: sharedData.settings?.texting ? { number: sharedData.settings.texting.number || '' } : null
    } },
    counts: { clients, jobs, quotes, acceptedQuotes, invoices, paidInvoices, leads },
    textingAcct: textingAcct.exists ? textingAcct.data() : null,
    textingMonth: textingMonth.exists ? textingMonth.data() : null,
    metaTimes: [shared.updateTime, counters.updateTime].filter(Boolean)
  };
}

function requirePlatformAdmin(request, what) {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in first.');
  if (!P.isPlatformAdmin(uid, PLATFORM_ADMIN_UIDS.value())) {
    logger.warn(`${what}: refused`, { uid });
    throw new HttpsError('permission-denied', 'This page is for the CrewDocket team.');
  }
  return uid;
}

exports.platformOverview = onCall({ timeoutSeconds: 120, memory: '512MiB' }, async (request) => {
  const uid = requirePlatformAdmin(request, 'platformOverview');
  const snap = await db().collection('orgs').limit(MAX_ORGS).get();
  const docs = snap.docs.map((d) => ({ id: d.id, data: d.data() || {} }));
  const raws = [];
  // A few businesses at a time: each one fans out to ~11 reads.
  for (let i = 0; i < docs.length; i += 8) {
    raws.push(...await Promise.all(docs.slice(i, i + 8).map((d) => facts(d.id, d.data))));
  }
  const now = Date.now();
  const rows = raws.map((r) => P.businessRow(r, now)).sort((a, b) => b.createdAt - a.createdAt);
  // Crash reports from phones (error-fns.js clientError): the most recent
  // failures, open ones first, and today's tally.
  const [errSnap, errDay] = await Promise.all([
    db().collection('clientErrors').orderBy('lastAt', 'desc').limit(40).get().catch(() => ({ docs: [] })),
    db().doc(`clientErrorDays/${CE.dayKey(now)}`).get().catch(() => null)
  ]);
  const errors = errSnap.docs.map((d) => CE.consoleRow(d.id, d.data() || {}, now));
  // Messages from inside the app (support-fns.js), newest first.
  const supSnap = await db().collection('supportTickets').orderBy('createdAt', 'desc').limit(30).get().catch(() => ({ docs: [] }));
  const support = supSnap.docs.map((d) => {
    const t = d.data() || {};
    return { id: d.id, business: t.business || '', name: t.name || '', email: t.email || '', phone: t.phone || '',
      text: t.text || '', route: t.route || '', status: t.status || 'open', createdAt: Number(t.createdAt) || 0 };
  });
  // Website visits (visit-fns.js siteHit): the last 30 days of counters.
  const V = require('./lib/visits.js');
  const dayIds = Array.from({ length: 30 }, (_, i) => V.dayKey(now - i * 86400000));
  const daySnaps = await db().getAll(...dayIds.map((d) => db().doc(`siteDays/${d}`))).catch(() => []);
  const visits = V.summarizeVisits(daySnaps.filter((d) => d.exists).map((d) => ({ day: d.id, data: d.data() })), now);
  const errorsToday = errDay && errDay.exists ? (Number(errDay.data().stored) || 0) + (Number(errDay.data().dropped) || 0) : 0;
  logger.info('platformOverview', { uid, businesses: rows.length });
  return { ok: true, generatedAt: now, truncated: docs.length >= MAX_ORGS, summary: P.summarize(rows, now), rows, errors, errorsToday, support, visits };
});

exports.platformTexting = onCall(async (request) => {
  const uid = requirePlatformAdmin(request, 'platformTexting');
  const org = String(request.data?.org || '');
  const action = String(request.data?.action || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(org)) throw new HttpsError('invalid-argument', 'Which business?');
  const patch = T.textingActionPatch(action, { dailyCap: request.data?.dailyCap });
  if (!patch) throw new HttpsError('invalid-argument', action === 'cap' ? 'A daily cap is a number from 1 to 5,000.' : 'Unknown action.');
  const orgSnap = await db().doc(`orgs/${org}`).get();
  if (!orgSnap.exists) throw new HttpsError('not-found', 'No such business.');

  const acctRef = db().doc(`textingAccounts/${org}`);
  const acct = (await acctRef.get()).data() || {};
  const batch = db().batch();
  // set() with merge deep-merges maps: audit keeps the last of each action.
  batch.set(acctRef, { ...patch, audit: { [action]: { uid, at: FieldValue.serverTimestamp() } } }, { merge: true });
  // A paused number stops in the app too: settings.texting.status is what the
  // app reads to send from the number or hand the text to the phone instead.
  if ((action === 'suspend' || action === 'resume') && acct.number) {
    batch.update(db().doc(`orgs/${org}/meta/shared`), {
      'settings.texting': { number: acct.number, status: action === 'suspend' ? 'suspended' : 'active' }
    });
  }
  await batch.commit();
  logger.info('platformTexting', { uid, org, action });
  return { ok: true, org, action, ...patch };
});

// Mark a crash fixed (it drops off the list until it happens again), or put it back.
exports.platformErrors = onCall(async (request) => {
  const uid = requirePlatformAdmin(request, 'platformErrors');
  const id = String(request.data?.id || '');
  const action = String(request.data?.action || '');
  if (!/^[0-9a-f]{24}$/.test(id)) throw new HttpsError('invalid-argument', 'Which error?');
  if (action !== 'resolve' && action !== 'reopen') throw new HttpsError('invalid-argument', 'Unknown action.');
  const ref = db().doc(`clientErrors/${id}`);
  if (!(await ref.get()).exists) throw new HttpsError('not-found', 'No such error.');
  await ref.update(action === 'resolve'
    ? { resolvedAt: Date.now(), resolvedBy: uid }
    : { resolvedAt: FieldValue.delete(), resolvedBy: FieldValue.delete() });
  logger.info('platformErrors', { uid, id, action });
  return { ok: true, id, action };
});

// Close a support message (it stays listed, marked done), or reopen it.
exports.platformSupport = onCall(async (request) => {
  const uid = requirePlatformAdmin(request, 'platformSupport');
  const id = String(request.data?.id || '');
  const action = String(request.data?.action || '');
  if (!/^[A-Za-z0-9]{10,40}$/.test(id)) throw new HttpsError('invalid-argument', 'Which message?');
  if (action !== 'done' && action !== 'reopen') throw new HttpsError('invalid-argument', 'Unknown action.');
  const ref = db().doc(`supportTickets/${id}`);
  if (!(await ref.get()).exists) throw new HttpsError('not-found', 'No such message.');
  await ref.update({ status: action === 'done' ? 'done' : 'open', handledBy: uid, handledAt: Date.now() });
  return { ok: true, id, action };
});
