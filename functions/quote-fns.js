// The customer's answer to a quote: quoteAccept.
//
//   POST { token, decision, name, num?, optionKey?, addOns?, selection?,
//          reason?, note? }
//
//   token     the ?share= token off the customer's own link (quote_… or
//             bundle_…). It is the only credential: the share doc names the
//             business (`org`) and the quote number, never the request.
//   decision  "accept" | "decline" — anything else is a 400
//   name      the typed name (required to accept; it is the signature)
//   num       which quote, for a bundle link; a cross-check otherwise
//   optionKey / addOns / selection.tier
//             what the customer ticked, validated against the quote's own
//             packages and optional lines (lib/quotes.js validateSelection)
//   reason / note        decline only
//   when / acceptNote    accept only, optional: when they'd like it done
//                        (lib/quotes.js ACCEPT_TIMINGS) and anything to know
//   bookDate             accept only, optional: the day they picked, kept only
//                        if the business takes online booking and that day
//                        still has room (booking-fns.js daysForOrg)
//
// Answers { ok, status, already, num, total?, deposit?, balance?,
// depositUrl, message } or { ok: false, code, message }. `message` is shown
// to the customer verbatim, and names the business.
//
// Ported from CWC Pro's live endpoint, per business: the quote is
// orgs/{org}/quotes/{num}, the office hears about it by push (push-fns.js).
// No deposit link is minted yet — that arrives with card payments — so an
// accepted quote with a deposit tells the office there is one to collect.

'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { defineString } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const Q = require('./lib/quotes.js');
const { cors, callerIp } = require('./lib/http.js');
const { sendPush, PUSH_SECRETS } = require('./push-fns.js');
const { daysForOrg } = require('./booking-fns.js');

const db = () => admin.firestore();

// ── Rate limits: in memory, before any Firestore read ──────────────────────
// A scripted spray of made-up tokens must not cost a read each. Per instance,
// so a determined caller spread across instances gets a little further —
// every one of those requests still needs a real token to do anything.
const WINDOW_MS = 10 * 60 * 1000;
// Raised only in the emulator env, where every test run comes from one address.
const ACCEPTS_PER_IP = defineString('QUOTE_ACCEPTS_PER_IP', { default: '30' });
const MAX_PER_TOKEN = 10;
const perIp = () => { const n = Number(ACCEPTS_PER_IP.value()); return Number.isFinite(n) && n > 0 ? n : 30; };
const buckets = new Map();
function limited(key, max) {
  const now = Date.now();
  let hits = buckets.get(key);
  if (!hits) { hits = []; buckets.set(key, hits); }
  while (hits.length && now - hits[0] > WINDOW_MS) hits.shift();
  if (hits.length >= max) return true;
  hits.push(now);
  if (buckets.size > 2000) {
    for (const [k, v] of buckets) if (!v.length || now - v[v.length - 1] > WINDOW_MS) buckets.delete(k);
    if (buckets.size > 4000) buckets.clear();
  }
  return false;
}

// The random suffix of a share token IS the credential; logs get the kind only.
const tokenKind = (t) => String(t || '').split('_')[0] + '_…';
const clamp = (s, max) => {
  const str = String(s == null ? '' : s).trim();
  return str.length > max ? str.slice(0, max) : str;
};
const money = (n) => '$' + Number(n || 0).toFixed(2);
const DECLINE_REASONS = new Set(['price', 'competitor', 'timing', 'other']);

/** The business's name, owner, phone and time zone, from its settings. */
async function profileOf(org) {
  try {
    const snap = await db().doc(`orgs/${org}/meta/shared`).get();
    const b = (snap.exists && snap.data().settings && snap.data().settings.business) || {};
    return {
      businessName: String(b.name || ''),
      ownerName: String(b.ownerName || ''),
      phone: String(b.phone || ''),
      timeZone: typeof b.timeZone === 'string' && b.timeZone ? b.timeZone : 'America/Toronto'
    };
  } catch (e) {
    logger.warn('quoteAccept: business profile unreadable', { org, err: e.message });
    return { businessName: '', ownerName: '', phone: '', timeZone: 'America/Toronto' };
  }
}

// "Total $689.30 · Better package." — the package the customer picked, in
// the words their quote page used ("Better package"), not the raw tier key.
function packageNote(sel) {
  if (sel.tier) return ` · ${sel.tier.charAt(0).toUpperCase()}${sel.tier.slice(1)} package`;
  return sel.optionKey ? ` · ${sel.optionKey}` : '';
}

exports.quoteAccept = onRequest({ invoker: 'public', secrets: PUSH_SECRETS }, async (req, res) => {
  if (cors(req, res)) return;
  let MSG = Q.acceptMessages({});
  if (req.method !== 'POST') return res.status(405).json({ ok: false, code: 'method', message: 'POST only' });

  try {
    const ip = callerIp(req);
    if (limited('ip:' + ip, perIp())) {
      logger.warn('quoteAccept: IP rate-limited', { ip });
      return res.status(429).json({ ok: false, code: 'rate-limited', message: MSG.rateLimited });
    }
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const token = String(body.token || '').trim().slice(0, 200);
    if (!/^(quote|bundle)_\w+$/i.test(token)) {
      return res.status(400).json({ ok: false, code: 'bad-token', message: MSG.badLink });
    }
    if (limited('tok:' + token, MAX_PER_TOKEN)) {
      logger.warn('quoteAccept: token rate-limited', { token: tokenKind(token), ip });
      return res.status(429).json({ ok: false, code: 'rate-limited', message: MSG.rateLimited });
    }
    // Strict: defaulting garbage to "accept" would accept for someone who never did.
    const decision = body.decision === 'accept' ? 'accept' : body.decision === 'decline' ? 'decline' : null;
    if (!decision) {
      return res.status(400).json({ ok: false, code: 'bad-decision', message: 'decision must be accept or decline' });
    }
    const name = clamp(body.name, 120);
    if (decision === 'accept' && !name) {
      return res.status(400).json({ ok: false, code: 'name-required', message: MSG.nameRequired });
    }
    const declineReason = DECLINE_REASONS.has(body.reason) ? body.reason : '';
    const declineNote = clamp(body.note, 300);
    const extras = decision === 'accept' ? Q.acceptExtras(body) : { timing: '', note: '' };

    // ── 1. The token must name a live share doc, which names the business ──
    const shareRef = db().doc(`publicShares/${token}`);
    const shareSnap = await shareRef.get();
    const share = shareSnap.exists ? shareSnap.data() || {} : null;
    const org = share && typeof share.org === 'string' ? share.org : '';
    if (!share || !org || share.retired === true || share.kind === 'retired') {
      logger.warn('quoteAccept: unknown token', { token: tokenKind(token), ip });
      return res.status(404).json({ ok: false, code: 'bad-token', message: MSG.badLink });
    }
    const profile = await profileOf(org);
    MSG = Q.acceptMessages(profile);

    const isBundle = share.kind === 'bundle' || /^bundle_/i.test(token);
    let num;
    if (isBundle) {
      num = Number(body.num);
      const inBundle = Array.isArray(share.quotes) && share.quotes.some((x) => x && Number(x.num ?? x.id) === num);
      if (!Number.isFinite(num) || !inBundle) {
        return res.status(400).json({ ok: false, code: 'bad-quote', message: MSG.badLink });
      }
    } else {
      num = Number(share.num);
      if (!Number.isFinite(num) || (body.num != null && Number(body.num) !== num)) {
        return res.status(400).json({ ok: false, code: 'bad-quote', message: MSG.badLink });
      }
    }

    // ── 2. Pre-read: polite refusals before anything is written ──────────
    const quoteRef = db().doc(`orgs/${org}/quotes/${num}`);
    const preSnap = await quoteRef.get();
    const preQ = preSnap.exists ? preSnap.data() || {} : null;
    if (!preQ) {
      logger.error('quoteAccept: share points at a missing quote', { org, num, token: tokenKind(token) });
      return res.status(404).json({ ok: false, code: 'not-found', message: MSG.notFound });
    }
    const preStatus = String(preQ.status || 'draft');
    if (preStatus === 'accepted') {
      if (decision === 'accept') {
        return res.json({ ok: true, status: 'accepted', already: true, num, depositUrl: preQ.depositLinkUrl || null, message: MSG.acceptedAlready });
      }
      return res.status(409).json({ ok: false, code: 'settled', message: MSG.acceptedNoDecline });
    }
    if (preStatus === 'declined') {
      if (decision === 'decline') return res.json({ ok: true, status: 'declined', already: true, num, message: MSG.declinedThanks });
      return res.status(409).json({ ok: false, code: 'settled', message: MSG.declinedAlready });
    }
    const expiry = Q.quoteExpiryDay(preQ);
    if (expiry && expiry < Q.todayIn(profile.timeZone)) {
      return res.status(409).json({ ok: false, code: 'expired', message: MSG.expired });
    }

    const sel = Q.validateSelection(preQ, body);
    const figures = Q.computeQuoteMoney(preQ, sel);
    // A day picked from the business's open days — re-checked here, so a
    // page left open overnight can't ask for a day that has since filled.
    let requestedDate = '';
    if (decision === 'accept' && typeof body.bookDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.bookDate)) {
      try {
        const sharedSnap = await db().doc(`orgs/${org}/meta/shared`).get();
        const open = await daysForOrg(org, (sharedSnap.exists && sharedSnap.data().settings) || {});
        if (open.days.some((d) => d.date === body.bookDate)) requestedDate = body.bookDate;
      } catch (e) { logger.warn('quoteAccept: booking check failed', { org, err: e.message }); }
    }
    const nowIso = new Date().toISOString();
    const pushData = { id: 'quote:' + num, url: '/#/quotes?id=' + encodeURIComponent(String(num)) };

    // ── 2b. The number on the page must be the number recorded ───────────
    // Accept only: saying no to a stale quote is a perfectly good answer.
    if (decision === 'accept') {
      const drift = Q.reconcileAcceptTotal(preQ, share, isBundle, num, figures, body);
      if (drift) {
        logger.error('quoteAccept REFUSED — the quote no longer prices to the page the customer read', {
          org, num, check: drift.kind, serverTotal: drift.server, pageTotal: drift.customer
        });
        await sendPush(org, 'quote', `Quote #${num} couldn't be accepted`,
          `${name || 'The customer'} tried to accept at ${money(drift.customer)}, but the quote now prices at ${money(drift.server)}. Re-send the link and give them a call.`,
          pushData);
        return res.status(409).json({ ok: false, code: 'price-changed', message: MSG.priceChanged });
      }
    }

    // ── 3. One transition, in a transaction: two racing taps flip once ───
    let outcome = null;
    await db().runTransaction(async (tx) => {
      outcome = null;
      const snap = await tx.get(quoteRef);
      const shareTx = await tx.get(shareRef);
      if (!snap.exists) { outcome = { action: 'vanished' }; return; }
      const q = snap.data() || {};
      const status = String(q.status || 'draft');
      if (status === 'accepted') {
        outcome = decision === 'accept' ? { action: 'already', depositUrl: q.depositLinkUrl || null } : { action: 'settled' };
        return;
      }
      if (status === 'declined') {
        outcome = decision === 'decline' ? { action: 'already-declined' } : { action: 'settled' };
        return;
      }

      const stamp = { lastEditedAt: nowIso, lastEditedBy: 'customer', updatedAt: Date.now() };
      if (decision === 'accept') {
        tx.update(quoteRef, {
          status: 'accepted',
          acceptedAt: nowIso,
          acceptedBy: name,
          acceptedVia: 'share-link',
          selectedOption: sel.optionKey,
          acceptedOptions: sel.addOns,
          // The package the customer picked, when the quote's lines carry
          // packages. Not `selectedTier`: the lines still hold the previous
          // package's figures until someone re-applies the choice in the app.
          ...(sel.tier ? { acceptedTier: sel.tier } : {}),
          acceptedTotal: figures.total,
          ...(figures.hasLadder ? { depositDue: figures.deposit } : {}),
          ...(extras.timing ? { acceptedTiming: extras.timing } : {}),
          ...(extras.note ? { acceptedNote: extras.note } : {}),
          ...(requestedDate ? { requestedDate, requestedAt: nowIso } : {}),
          ...stamp
        });
      } else {
        tx.update(quoteRef, {
          status: 'declined',
          declinedAt: nowIso,
          ...(name ? { declinedBy: name } : {}),
          ...(declineReason ? { declineReason } : {}),
          ...(declineNote ? { declineNote } : {}),
          declinedVia: 'share-link',
          ...stamp
        });
      }

      // The customer's link shows the settled state on every later open.
      const sraw = shareTx.exists ? shareTx.data() || {} : {};
      const settled = decision === 'accept'
        // Their own note rides along, so the page can say it's on the job
        // instead of asking for it again on every later open.
        ? { status: 'accepted', acceptedAt: nowIso, acceptedBy: name, ...(extras.note ? { acceptedNote: extras.note } : {}) }
        : { status: 'declined', declinedAt: nowIso };
      if (isBundle) {
        const list = Array.isArray(sraw.quotes) ? sraw.quotes.slice() : [];
        const i = list.findIndex((x) => x && Number(x.num ?? x.id) === num);
        if (i >= 0) {
          list[i] = { ...list[i], ...settled };
          tx.update(shareRef, { quotes: list, updatedAt: Date.now() });
        }
      } else if (shareTx.exists) {
        tx.update(shareRef, { ...settled, updatedAt: Date.now() });
      }
      outcome = { action: decision === 'accept' ? 'accepted' : 'declined' };
    });

    if (!outcome || outcome.action === 'vanished') {
      return res.status(404).json({ ok: false, code: 'not-found', message: MSG.notFound });
    }
    if (outcome.action === 'already') {
      return res.json({ ok: true, status: 'accepted', already: true, num, depositUrl: outcome.depositUrl || null, message: MSG.acceptedAlready });
    }
    if (outcome.action === 'already-declined') {
      return res.json({ ok: true, status: 'declined', already: true, num, message: MSG.declinedThanks });
    }
    if (outcome.action === 'settled') {
      return res.status(409).json({ ok: false, code: 'settled', message: decision === 'accept' ? MSG.declinedAlready : MSG.acceptedNoDecline });
    }

    // ── 4. A fresh answer — the office hears about it exactly once ───────
    if (outcome.action === 'accepted') {
      await sendPush(org, 'quote', `Quote #${num} accepted by ${name}`,
        `Total ${money(figures.total)}` +
        (figures.hasLadder ? `, deposit ${money(figures.deposit)} to collect` : '') +
        packageNote(sel) + '.' +
        (requestedDate ? ` Picked ${new Date(requestedDate + 'T12:00:00Z').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}.` : '') +
        (extras.timing ? ` Wants it: ${Q.ACCEPT_TIMINGS[extras.timing].toLowerCase()}.` : '') +
        (extras.note ? ` “${extras.note.slice(0, 80)}”` : ''),
        pushData);
      logger.info('quoteAccept: accepted', { org, num, total: figures.total, deposit: figures.deposit });
      return res.json({
        ok: true, status: 'accepted', already: false, num,
        total: figures.total, deposit: figures.deposit, balance: figures.balance,
        depositUrl: null,
        requestedDate: requestedDate || null,
        message: MSG.acceptedThanks
      });
    }
    await sendPush(org, 'quote', `Quote #${num} declined${name ? ' by ' + name : ''}`,
      (declineReason ? { price: 'The price.', competitor: 'Went with someone else.', timing: 'Not right now.', other: 'Something else.' }[declineReason] : 'No reason given.') +
      (declineNote ? ' ' + declineNote.slice(0, 80) : ''),
      pushData);
    logger.info('quoteAccept: declined', { org, num, reason: declineReason });
    return res.json({ ok: true, status: 'declined', already: false, num, message: MSG.declinedThanks });
  } catch (err) {
    logger.error('quoteAccept failed', { err: err.message });
    return res.status(500).json({ ok: false, code: 'error', message: MSG.error });
  }
});
