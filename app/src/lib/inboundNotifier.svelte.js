// Inbound notifier — the app's ears.
//
// Watches the live arrays that can contain something the owner would want to
// know this minute, and hands what it finds to notify.js, which owns the
// decision about how loudly a person deserves to be interrupted and which
// channel actually reaches them. Five sources:
//
//   comms.threads   a customer texted
//   store.leads     somebody filled in the website form
//   comms.emails    business mail landed through the Gmail bridge
//   store.quotes    a quote was accepted or declined
//   store.invoices  an invoice was paid by card
//
// The last three were silent for months while the SERVER already texted the
// owner's phone about the same facts (functions/index.js pings on quote
// accept and on payment). Somebody with the app open in front of them learned
// less than the same person with the app closed.
//
// This file supplies FACTS. notify.js supplies POLICY. The split is
// deliberate: every source hands notify.js an event, and there is exactly one
// definition of "urgent" in the app instead of five that drift.
//
// NOTHING HERE CONTACTS ANYBODY. Every path in this file ends at a toast, a
// badge or an OS notification aimed at the operator's own screen.
//
// ── What "reliably" had to mean ──────────────────────────────────────────
// The original rule was `lastMsgAt > bootedAt`, comparing a Firestore SERVER
// timestamp against the client's `Date.now()`. On a laptop whose clock runs
// five minutes fast — extremely common, and completely invisible to the user
// — every inbound text for the next five minutes silently failed the gate and
// Sam was never told. A missed customer text is the most expensive bug this
// app can have, so the clock is out of the decision entirely:
//
//   • Prime on the first non-empty snapshot; remember each thread's stamp.
//   • A thread we already know only fires when its OWN stamp advances. That
//     is skew-proof: it compares two server values to each other.
//   • A thread id we've never seen fires too — the query is
//     `orderBy lastMsgAt desc limit 200`, so a thread can only enter that
//     window by receiving a message — except during a short settle window
//     after priming, where an id we haven't seen is Firestore swapping its
//     cached snapshot for the server's. That's backfill, not news.
//
// ── The gap priming used to leave ────────────────────────────────────────
// Priming is silent by design, which means everything that arrived while the
// app was CLOSED was absorbed without a word: open the laptop at 7am and last
// night's "the screen is smashed" looked exactly like every other read row.
// A high-water mark now persists across reloads, so the first thing a cold
// start says is what came in while nobody was here — once, as one line, at
// notice level so it can never buzz a phone about something eleven hours old.
//
// ── Not spamming ─────────────────────────────────────────────────────────
//   • One row per thread per priority (keyed toast). A customer who fires off
//     five texts gets one row that says "5 new", not five rows.
//   • More than TICK_MAX threads in a single snapshot is a batch — a resumed
//     tab, a reconnect, a campaign's replies landing at once — and collapses
//     to one line. This is also what keeps a signed-out/signed-in user swap
//     from carpet-bombing the screen.
//   • Archived threads never fire. Snoozed threads only fire if the read is
//     interrupt-level — "not now" is the user's word, but a damage report
//     overrides it.
//   • Manually-typed leads never fire. Only a lead that arrived through the
//     website form, with a stamp fresh enough to still be worth chasing.

import { untrack } from 'svelte';
import { comms, selectThread, formatPhone } from './comms.svelte.js';
import { threadInsight, emailInsight } from './comms/smartParse.js';
import { route, navigate } from './router.svelte.js';
import { store } from './store.svelte.js';
import { openQuote, openInvoice } from './drills.svelte.js';
import { isInvoicePaid } from './pay.js';
import { invoiceBalance, invoiceDue, money, moneyExact, daysSince } from './format.js';
import {
  notify, rankInbound, rankLead, rankEmail, chime, primeAudioOnGesture,
  notifySeen, offerNotifyPermission, notifyState, levelRank,
  isAway, requestNotifyPermission, resetNotifyMemory, hashForPushId
} from './notify.js';

// The permission API's canonical home is notify.js. Re-exported here because
// this module was the only public entry point for a while and a Settings row
// wired to the old names must not break.
export { requestNotifyPermission as enableDesktopNotifications } from './notify.js';
export function desktopNotifyState() { return notifyState().permission; }

// What each watched row looked like the last time we saw it. Threads key on
// their bare id and store lastMsgAt (ms epoch, server clock); the other
// sources namespace their keys ('e:' email, 'q:' quote, 'i:' invoice) and
// store whatever fact they diff on, so one bounded map covers all of them and
// one teardown clears all of them.
const seenLastAt = new Map();
// Bounded: the query window is 200 threads, but a long session can rotate
// more than that through it. Without a cap this Map is the one structure here
// that grows for the life of the tab. Headroom matters more than tightness
// now that four sources share it — eviction is oldest-first, threads prime
// first, so a cap that bites would drop THREAD ids and make an old
// conversation read as a brand-new number.
const SEEN_CAP = 1200;

let started = false;
let stopRoot = null;
let onVisible = null;
let onFocus = null;
let primed = false;      // skip the very first snapshot
let primedAt = 0;

// After priming, unknown thread ids are treated as backfill for this long —
// long enough to cover Firestore's cache→server snapshot handoff, short
// enough that a text arriving while Sam watches the app still lands.
const SETTLE_MS = 3500;

// More than this many threads newly inbound in ONE snapshot is a batch, not
// a conversation. Batches get a single summary row.
const TICK_MAX = 2;

// More than this many never-before-seen thread ids in one snapshot isn't a
// rush of texts, it's a different dataset (user swap, subscription restart).
// Re-prime silently rather than announcing someone else's history.
const REPRIME_MAX = 5;

// Persisted high-water mark: the newest inbound stamp this device has already
// been told about. Survives reload, which is the whole point.
const HIGH_KEY = 'cwc:inbound:high';
// A catch-up line only reaches back this far. Come back from a two-week
// holiday and "63 texts while you were away" is not a useful sentence.
const CATCHUP_WINDOW_MS = 7 * 86400000;

function readHigh() {
  try { return Number(localStorage.getItem(HIGH_KEY)) || 0; } catch (e) { return 0; }
}
function writeHigh(ms) {
  if (!(ms > 0)) return;
  try { localStorage.setItem(HIGH_KEY, String(ms)); } catch (e) {}
}

function tsMs(v) {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  return 0;
}

// The `url` on an event is what a service worker opens when NOTHING is
// running — the 5am tap with the app closed. It is a PATH, and this app is a
// hash router, so '/comms' boots the shell and lands on the dashboard: the
// notification told the truth and then dropped the person somewhere else.
// hashForPushId already owns the id -> destination vocabulary; this is the
// same string in the spelling openWindow needs ('#/x' for location.hash,
// '/#/x' for a cold tab), converted once rather than re-spelled per event.
function pushUrl(id) {
  const h = hashForPushId(id);
  return h ? '/' + h : '/';
}

function whoOf(t) {
  return t.matchedName || formatPhone(t.phone) || 'New number';
}

function clip(s, n) {
  const str = String(s || '').replace(/\s+/g, ' ').trim();
  if (str.length <= n) return str;
  // Cut on a word boundary — a truncation rail, not a chopped syllable.
  const cut = str.slice(0, n);
  const sp = cut.lastIndexOf(' ');
  return (sp > n * 0.6 ? cut.slice(0, sp) : cut).trimEnd() + '…';
}

function rememberSeen(id, at) {
  seenLastAt.set(id, at);
  if (seenLastAt.size > SEEN_CAP) {
    // Map preserves insertion order — drop the oldest recorded ids. They can
    // only come back by receiving a message, which is a thing worth saying.
    const drop = seenLastAt.size - SEEN_CAP;
    let i = 0;
    for (const k of seenLastAt.keys()) {
      if (i++ >= drop) break;
      seenLastAt.delete(k);
    }
  }
}

// ─────────────── Money already owing ───────────────
// "Aged", not "issued on Tuesday". Matches the dashboard's AR read, where
// anything past the fresh bucket is what Sam actually chases.
const AR_AGE_DAYS = 21;

// Read-only — invoiceDue() is the same customer-facing amount every other
// surface quotes, so the toast can never disagree with the invoice screen.
// Takes anything carrying { matchedKind, matchedId }: a thread, or an email
// the bridge matched to a client. Same money, one implementation.
function arFor(thread) {
  if (!thread || thread.matchedKind !== 'client' || thread.matchedId == null) return null;
  const list = store?.invoices;
  if (!Array.isArray(list)) return null;
  let owed = 0;
  let oldest = 0;
  for (const inv of list) {
    if (inv.clientId !== thread.matchedId || isInvoicePaid(inv)) continue;
    const age = daysSince(inv.date);
    if (!Number.isFinite(age)) continue;
    owed += invoiceBalance(inv);
    if (age > oldest) oldest = age;
  }
  if (!(owed > 0) || oldest < AR_AGE_DAYS) return null;
  return { owed, days: Math.round(oldest) };
}

// ─────────────── Composing ───────────────

function tagsFor(t, g) {
  const tags = [];
  if (g.urgent) tags.push('urgent');
  if (g.insight?.label) tags.push(g.insight.label);
  else if (g.stranger) tags.push('new number');
  if (g.ar) tags.push(`owes ${money(g.ar.owed)} · ${g.ar.days}d`);
  return tags;
}

// If nothing here reached the OS but it should have, this is the sentence the
// permission offer opens with. Set only by an interrupt-level event that was
// missed while the app was away — the one moment the question is honest.
let offerReason = null;

function deliver(t, g) {
  const who = whoOf(t);
  const tags = tagsFor(t, g);
  const head = tags.length ? `${who} · ${tags.join(' · ')}` : who;
  const preview = clip(t.lastMsgPreview, 84);

  const res = notify({
    id: 'thread:' + t.id,
    channel: 'inbound',
    level: g.level,
    tone: g.tone,
    sticky: g.sticky,
    icon: 'comms',
    title: who,
    body: clip(t.lastMsgPreview, 140),
    message: preview ? `${head} — ${preview}` : head,
    countLabel: `${who} · ${g.insight?.label ? g.insight.label + ' · ' : ''}{n} new texts`,
    url: pushUrl('thread:' + t.id),
    open: () => {
      navigate('/comms');
      setTimeout(() => selectThread(t.id), 0);
    }
  });

  if (g.level === 'interrupt' && !res.os && isAway() && notifyState().canAsk) {
    offerReason = g.urgent ? 'An urgent text came in'
      : g.insight?.kind === 'damage' ? 'A damage report came in'
      : g.stranger ? 'A new number texted you'
      : 'Something came in';
  }
}

function deliverBatch(graded, loudest) {
  const n = graded.length;
  const who = whoOf(loudest.t);
  const label = loudest.g.insight?.label;
  const tail = loudest.g.level === 'ambient' ? '' : ` · ${who}${label ? ' · ' + label : ''}`;
  // A batch is never an interrupt. Its loudest member might be, but by
  // definition a dozen threads landing at once is a reconnect or a resumed
  // tab — the messages are minutes to hours old and the honest channel for
  // that is a badge and a line, not a buzz.
  const level = loudest.g.level === 'interrupt' ? 'notice' : loudest.g.level;
  const res = notify({
    id: 'batch',
    channel: 'inbound',
    level,
    tone: loudest.g.tone,
    icon: 'comms',
    title: `${n} new texts`,
    body: n > 1 ? `${who} and ${n - 1} other${n === 2 ? '' : 's'}` : who,
    message: `${n} new texts${tail}`,
    countLabel: '{n} bursts of new texts — open Comms',
    url: '/#/comms',
    open: () => navigate('/comms')
  });
  if (loudest.g.level === 'interrupt' && !res.os && isAway() && notifyState().canAsk) {
    offerReason = `${n} texts came in`;
  }
}

// ─────────────── Catch-up: what happened while nobody was here ───────────
function catchUp(threads) {
  const high = readHigh();
  let newest = 0;
  for (const t of threads) newest = Math.max(newest, tsMs(t.lastMsgAt));

  // First run on this device: record where we are and say nothing. Announcing
  // here would recite the entire inbox at someone who just installed the app.
  if (!high) { writeHigh(newest); return; }

  const now = Date.now();
  const missed = [];
  for (const t of threads) {
    if (t.archived || t.lastMsgDirection !== 'in') continue;
    const at = tsMs(t.lastMsgAt);
    if (!at || at <= high) continue;
    if (now - at > CATCHUP_WINDOW_MS) continue;
    missed.push(t);
  }
  writeHigh(newest);
  if (missed.length === 0) return;

  let loudest = null;
  let loudestG = null;
  for (const t of missed) {
    const g = rankInbound(t, { ar: arFor(t) });
    if (!loudestG || levelRank(g.level) > levelRank(loudestG.level)) { loudest = t; loudestG = g; }
  }
  // Nothing here was worth more than a glance — the inbox row already says it.
  if (levelRank(loudestG.level) < 1) return;

  const who = whoOf(loudest);
  const label = loudestG.insight?.label || (loudestG.urgent ? 'urgent' : null);
  const tail = `${who}${label ? ' · ' + label : ''}`;
  const message = missed.length === 1
    ? `While you were away — ${tail}`
    : `${missed.length} texts while you were away · loudest: ${tail}`;

  notify({
    id: 'catchup',
    channel: 'inbound',
    // Never an interrupt. This is history by the time anyone reads it, and a
    // browser that restores tabs in the background at login must not be able
    // to turn last night into a buzz this morning.
    level: 'notice',
    tone: loudestG.tone,
    icon: 'inbox',
    title: message,
    message,
    url: '/#/comms',
    open: () => navigate('/comms')
  });
}

// ─────────────── Leads ───────────────
// A web lead is somebody standing at the door with their wallet out. It is
// the single most time-sensitive row in the database and, until now, it made
// no sound at all — the cloud function forwarded an SMS and that was it.

const seenLeads = new Set();
let leadsPrimed = false;
// A lead typed into the app by hand is not news to the person typing it, and
// a webhook row older than this is a backfill, not a doorbell.
const LEAD_FRESH_MS = 6 * 3600000;

function leadStamp(l) {
  const raw = l?.createdAt;
  if (!raw) return 0;
  if (typeof raw === 'number') return raw;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

function leadIsNews(l) {
  if (!l || !l.webLead) return false;
  const at = leadStamp(l);
  // No parseable stamp means we cannot tell fresh from imported. Stay quiet:
  // a false alarm on a two-year-old record costs more than a missed ping on a
  // malformed one, and the Leads page still shows it.
  if (!at) return false;
  return Date.now() - at < LEAD_FRESH_MS;
}

function deliverLead(l) {
  const g = rankLead(l);
  const who = l.name || l.phone || l.email || 'New lead';
  const bits = [l.service, l.address].filter(Boolean).map((s) => clip(s, 40));
  const body = bits.join(' · ') || clip(l.notes, 90);
  const res = notify({
    id: 'lead:' + l.id,
    channel: 'lead',
    level: g.level,
    tone: g.tone,
    icon: 'leads',
    title: `New lead — ${who}`,
    body,
    message: body ? `New lead · ${who} — ${body}` : `New lead · ${who}`,
    countLabel: '{n} new leads — open Leads',
    url: pushUrl('lead:' + l.id),
    open: () => navigate('/leads')
  });
  if (!res.os && isAway() && notifyState().canAsk) offerReason = 'A new lead came in';
}

// ─────────────── Email ───────────────
// The Gmail bridge has been landing business mail in Firestore for months and
// the app never said a word about it: no toast, no badge, no buzz. An email
// reading "cancel tomorrow, we are away" was invisible unless somebody opened
// Comms AND switched folders. notify.js already had the grader written and
// zero callers; this is the source half.
//
// Graded by rankEmail, which is the SAME two maps a text is graded by, with
// two honest differences written down beside it: mail older than today never
// reaches the OS, and an unknown ADDRESS is a newsletter as often as it is a
// customer, so it is worth a badge and never a buzz on its own.
//
// Its own high-water mark, NOT the threads one. They are different clocks: a
// text arriving at 10am would otherwise suppress an email received at 9am and
// delivered by the bridge poller at 10:05, which is the exact mail nobody has
// noticed yet.
const HIGH_EMAIL_KEY = 'cwc:inbound:email:high';
let emailsPrimed = false;

function readEmailHigh() {
  try { return Number(localStorage.getItem(HIGH_EMAIL_KEY)) || 0; } catch (e) { return 0; }
}
function writeEmailHigh(ms) {
  if (!(ms > 0)) return;
  try { localStorage.setItem(HIGH_EMAIL_KEY, String(ms)); } catch (e) {}
}

function deliverEmail(e) {
  // The insight is computed once and handed to the ranker, so the toast and
  // the chip on the EmailDeck row are provably reading the same object.
  const g = rankEmail(e, {
    insight: emailInsight(e),
    ar: arFor({ matchedKind: e.matchedKind, matchedId: e.matchedId })
  });
  const who = e.fromName || e.fromEmail || 'New email';
  const body = clip(e.subject || e.snippet, 90);
  const res = notify({
    id: 'email:' + e.id,
    channel: 'email',
    level: g.level,
    tone: g.tone,
    sticky: g.sticky,
    icon: 'mail',
    title: who,
    body,
    message: body ? `Email · ${who} — ${body}` : `Email · ${who}`,
    countLabel: `${who} · {n} new emails`,
    url: pushUrl('email:' + e.id),
    open: () => navigate('/comms?f=email&e=' + encodeURIComponent(e.id))
  });
  if (g.level === 'interrupt' && !res.os && isAway() && notifyState().canAsk) {
    offerReason = g.urgent ? 'An urgent email came in'
      : g.insight?.kind === 'damage' ? 'A damage report came in by email'
      : 'An email came in';
  }
  return g;
}

// ─────────────── Quotes and payments ───────────────
// Two facts that arrive without anybody writing a sentence, both of which the
// SERVER already texts the owner about (functions/index.js on quote accept and
// on payment) while the app itself stayed silent.
//
// Both are prime-then-diff on a FIELD, not on a stamp: a quote row is not
// news because it changed, it is news because its status became accepted or
// declined. Rows that are already in the end state when we first see them are
// history — they are never recorded and never announced.
// 'won'/'lost' are the legacy spellings of the same two decisions; Quotes.svelte
// treats them as synonyms everywhere it counts a quote, so this does too.
const QUOTE_NEWS = { accepted: 'accepted', won: 'accepted', declined: 'declined', lost: 'declined' };
let quotesPrimed = false;
let invoicesPrimed = false;

const quoteStatus = (q) => String(q?.status || '').toLowerCase();
// THE CUSTOMER'S MOVE, NOT OURS — the same rule the card-payment line below
// states. `status: 'accepted'` is also written from inside this app, by
// QuoteDrill's convert-to-invoice, on the operator's own click; announcing
// that is telling somebody what they just pressed. The share-link function is
// the only writer of a decision the customer made, and it stamps this on both
// its accept and its decline branch (functions/quote-fns.js quoteAccept).
// CrewDocket's port stamps lastEditedBy 'customer' and acceptedVia /
// declinedVia 'share-link' — checking only the old 'quoteAccept-fn' value
// meant no in-app alert ever fired for a customer's answer.
const customerDecided = (q) => {
  const by = String(q?.lastEditedBy || '');
  return by === 'customer' || by === 'quoteAccept-fn'
    || q?.acceptedVia === 'share-link' || q?.declinedVia === 'share-link';
};
// Card payments only. Cash and e-transfer are marked paid BY a person inside
// this app, and telling them what they just did is noise.
const cardPaid = (i) => isInvoicePaid(i) && String(i?.payMethod || '').toLowerCase() === 'card';

function deliverQuote(q, outcome) {
  const who = q.clientName || q.name || q.to || 'a customer';
  const num = q.num ?? q.id;
  const amount = Number(q.grand) || Number(q.total) || 0;
  const head = outcome === 'accepted' ? 'Quote accepted' : 'Quote declined';
  // To the cent: "$893" for a $892.70 quote is a figure the customer never saw.
  const body = amount > 0 ? `${who} · ${moneyExact(amount)} · #${num}` : `${who} · #${num}`;
  const res = notify({
    id: 'quote:' + q.id,
    channel: 'quote',
    // A decision on money that was asked for. Accepted needs scheduling
    // today; declined changes what the week is worth. Either way it is the
    // customer's move and it does not wait for somebody to open a page.
    level: 'interrupt',
    tone: outcome === 'accepted' ? 'success' : 'warn',
    icon: 'quote',
    title: `${head} — ${who}`,
    body,
    message: `${head} · ${body}`,
    countLabel: '{n} quote decisions — open Quotes',
    url: pushUrl('quote:' + q.id),
    open: () => openQuote(q.id)
  });
  if (!res.os && isAway() && notifyState().canAsk) offerReason = head;
}

function deliverPaid(inv) {
  const num = inv.num ?? inv.id;
  const amount = invoiceDue(inv);
  const body = amount > 0 ? `#${num} · ${money(amount)}` : `#${num}`;
  notify({
    id: 'invoice:' + inv.id,
    channel: 'payment',
    // Good news does not get to buzz a pocket. Badge and a line; the ledger
    // has it either way.
    level: 'notice',
    tone: 'success',
    icon: 'invoices',
    title: `Paid by card — #${num}`,
    body,
    message: `Card payment landed · ${body}`,
    countLabel: '{n} card payments landed',
    url: pushUrl('invoice:' + inv.id),
    open: () => openInvoice(inv.id)
  });
}

// ─────────────── Wiring ───────────────
export function startInboundNotifier() {
  if (started) return;
  started = true;

  primeAudioOnGesture();

  if (typeof document !== 'undefined') {
    const back = () => {
      if (document.visibilityState !== 'visible') return;
      notifySeen();
      // They're back. If they missed something that mattered, this is the one
      // honest moment to ask whether they'd like to be told next time.
      if (offerReason) {
        offerNotifyPermission(offerReason);
        offerReason = null;
      }
    };
    onVisible = back;
    onFocus = back;
    document.addEventListener('visibilitychange', onVisible);
    // visibilitychange does NOT fire when a visible window merely regains
    // focus from another app — which is most of how someone "comes back" on a
    // desktop. Without this the badge stayed on the tab title after they were
    // demonstrably reading it.
    window.addEventListener('focus', onFocus);
  }

  stopRoot = $effect.root(() => {
    // ── Threads ──────────────────────────────────────────────────────────
    $effect(() => {
      const threads = comms.threads;

      if (!primed) {
        // Prime ONLY on the first non-empty snapshot. Priming on an empty
        // initial array (subscription not yet delivered) would make the next
        // snapshot look like brand-new threads and toast every one of them.
        if (threads.length === 0) return;
        for (const t of threads) rememberSeen(t.id, tsMs(t.lastMsgAt));
        primed = true;
        primedAt = Date.now();
        untrack(() => catchUp(threads));
        return;
      }

      // Pass 1 — tracked. Read only what makes this effect re-run: the
      // threads themselves. Everything downstream (store.invoices, the
      // route, the active thread) is read-at-this-instant state, not a
      // dependency; tracking it would re-run the whole notifier on every
      // invoice edit and every navigation.
      const fresh = [];
      let strangers = 0;   // inbound threads whose id we have never recorded
      let newest = 0;
      for (const t of threads) {
        const at = tsMs(t.lastMsgAt);
        const wasAt = seenLastAt.get(t.id);
        const known = wasAt !== undefined;
        rememberSeen(t.id, at);
        if (at > newest) newest = at;

        if (t.lastMsgDirection !== 'in') continue;
        if (!at) continue;                 // stamp not written yet — wait for it
        if (known) { if (at <= wasAt) continue; }
        else if (Date.now() - primedAt < SETTLE_MS) continue;  // backfill
        else strangers++;
        if (t.archived) continue;
        fresh.push(t);
      }
      if (newest) writeHigh(newest);
      if (fresh.length === 0) return;

      // A wall of thread ids we've never recorded is a new DATASET, not new
      // messages: a sign-out/sign-in swap, or the subscription restarting
      // against a different identity. Nothing here actually arrived while
      // anyone was watching, so record it and say nothing. (A real morning
      // rush is threads we already know, advancing — that still gets through
      // as a batch below.)
      if (strangers > REPRIME_MAX) { primedAt = Date.now(); return; }

      untrack(() => {
        // The one case where a toast is pure noise: the message is already on
        // screen, in the open thread, on a tab the user is looking at.
        const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
        const onComms = route.pathname.startsWith('/comms') || route.pathname.startsWith('/messages');
        const now = Date.now();

        const graded = [];
        for (const t of fresh) {
          if (visible && onComms && comms.activeThreadId === t.id) continue;
          // The insight is computed once here and handed to the ranker, so
          // the toast and the inbox chip are provably reading the same object.
          const insight = threadInsight(t);
          const ar = arFor(t);   // one invoice scan per thread, not two
          const g = rankInbound(t, { insight, ar });
          g.ar = ar;
          // Snoozed is the user saying "not now" — honoured, unless the read
          // is interrupt-level (something broke, or they said it can't wait).
          if (t.snoozedUntil && t.snoozedUntil > now && g.level !== 'interrupt') continue;
          graded.push({ t, g });
        }
        if (graded.length === 0) return;

        let loudest = graded[0];
        for (const row of graded) {
          if (levelRank(row.g.level) > levelRank(loudest.g.level)) loudest = row;
        }

        if (graded.length > TICK_MAX) deliverBatch(graded, loudest);
        else for (const { t, g } of graded) deliver(t, g);

        // One chime per snapshot, pitched to the loudest thing in it.
        chime(loudest.g.level);
      });
    });

    // ── Leads ────────────────────────────────────────────────────────────
    $effect(() => {
      const leads = store.leads;
      if (!Array.isArray(leads)) return;

      if (!leadsPrimed) {
        if (leads.length === 0) return;
        for (const l of leads) seenLeads.add(l.id);
        leadsPrimed = true;
        return;
      }

      const fresh = [];
      for (const l of leads) {
        if (seenLeads.has(l.id)) continue;
        seenLeads.add(l.id);
        fresh.push(l);
      }
      if (fresh.length === 0) return;

      untrack(() => {
        // A wall of unseen ids is the dataset changing under us (user swap,
        // a re-subscription), not a rush of customers.
        if (fresh.length > REPRIME_MAX) return;
        const news = fresh.filter(leadIsNews);
        if (news.length === 0) return;
        if (news.length > TICK_MAX) {
          notify({
            id: 'lead:batch',
            channel: 'lead',
            level: 'notice',
            tone: 'warn',
            icon: 'leads',
            title: `${news.length} new leads`,
            body: 'From the website form.',
            message: `${news.length} new leads from the website`,
            url: '/#/leads',
            open: () => navigate('/leads')
          });
        } else {
          for (const l of news) deliverLead(l);
        }
        chime('interrupt');
      });
    });

    // ── Email ────────────────────────────────────────────────────────────
    $effect(() => {
      const emails = comms.emails;
      if (!Array.isArray(emails)) return;

      if (!emailsPrimed) {
        // The first snapshot of a collection that has been filling for weeks
        // is history, not events. Record where we are and say nothing.
        if (emails.length === 0) return;
        let newest = 0;
        for (const e of emails) {
          const at = tsMs(e.receivedAt);
          rememberSeen('e:' + e.id, at);
          if (at > newest) newest = at;
        }
        emailsPrimed = true;
        if (!readEmailHigh()) writeEmailHigh(newest);
        return;
      }

      const high = readEmailHigh();
      const fresh = [];
      let strangers = 0;
      let newest = 0;
      for (const e of emails) {
        const at = tsMs(e.receivedAt);
        const known = seenLastAt.has('e:' + e.id);
        rememberSeen('e:' + e.id, at);
        if (at > newest) newest = at;
        if (known || !at || at <= high) continue;
        strangers++;
        // Read is the deck saying "this one is open in front of me" — the
        // reader stamps read the instant it renders an email. Archived is a
        // decision already taken.
        if (e.read || e.archived) continue;
        fresh.push(e);
      }
      if (newest) writeEmailHigh(newest);
      if (fresh.length === 0) return;
      // A wall of ids we have never recorded is a different dataset (a user
      // swap, the subscription restarting), not a rush of mail.
      if (strangers > REPRIME_MAX) return;

      untrack(() => {
        if (fresh.length > TICK_MAX) {
          notify({
            id: 'email:batch',
            channel: 'email',
            level: 'notice',
            tone: 'warn',
            icon: 'mail',
            title: `${fresh.length} new emails`,
            body: 'In the email hub.',
            message: `${fresh.length} new emails — open the hub`,
            url: '/#/comms?f=email',
            open: () => navigate('/comms?f=email')
          });
          chime('notice');
          return;
        }
        let loudest = 'ambient';
        for (const e of fresh) {
          const g = deliverEmail(e);
          if (levelRank(g.level) > levelRank(loudest)) loudest = g.level;
        }
        chime(loudest);
      });
    });

    // ── Quote decisions ──────────────────────────────────────────────────
    $effect(() => {
      const quotes = store.quotes;
      if (!Array.isArray(quotes)) return;

      if (!quotesPrimed) {
        if (quotes.length === 0) return;
        // Only quotes that can still MOVE are recorded. One already accepted
        // when we first see it is history, and leaving it out keeps this map
        // small enough that it can never evict a thread id.
        for (const q of quotes) {
          const st = quoteStatus(q);
          if (!QUOTE_NEWS[st]) rememberSeen('q:' + q.id, st);
        }
        quotesPrimed = true;
        return;
      }

      const news = [];
      for (const q of quotes) {
        const st = quoteStatus(q);
        const was = seenLastAt.get('q:' + q.id);
        if (!QUOTE_NEWS[st]) { rememberSeen('q:' + q.id, st); continue; }
        // An end state we have never seen the "before" of is backfill.
        if (was === undefined || QUOTE_NEWS[was]) continue;
        // Recorded either way, so a decision made in this app can never
        // surface as news on a later snapshot.
        seenLastAt.set('q:' + q.id, st);
        if (!customerDecided(q)) continue;
        news.push({ q, outcome: QUOTE_NEWS[st] });
      }
      if (news.length === 0) return;

      untrack(() => {
        if (news.length > REPRIME_MAX) return;
        if (news.length > TICK_MAX) {
          notify({
            id: 'quote:batch',
            channel: 'quote',
            level: 'notice',
            tone: 'warn',
            icon: 'quote',
            title: `${news.length} quote decisions`,
            body: 'Customers answered.',
            message: `${news.length} quotes were answered — open Quotes`,
            url: '/#/quotes',
            open: () => navigate('/quotes')
          });
        } else {
          for (const row of news) deliverQuote(row.q, row.outcome);
        }
        chime('interrupt');
      });
    });

    // ── Card payments ────────────────────────────────────────────────────
    $effect(() => {
      const invoices = store.invoices;
      if (!Array.isArray(invoices)) return;

      if (!invoicesPrimed) {
        if (invoices.length === 0) return;
        // Same shape as quotes: only rows that can still change hands.
        for (const i of invoices) if (!isInvoicePaid(i)) rememberSeen('i:' + i.id, 0);
        invoicesPrimed = true;
        return;
      }

      const news = [];
      for (const i of invoices) {
        const key = 'i:' + i.id;
        if (!isInvoicePaid(i)) { rememberSeen(key, 0); continue; }
        if (!seenLastAt.has(key)) continue;        // paid before we ever saw it
        seenLastAt.delete(key);
        if (cardPaid(i)) news.push(i);
      }
      if (news.length === 0) return;

      untrack(() => {
        if (news.length > REPRIME_MAX) return;
        for (const inv of news) deliverPaid(inv);
        chime('notice');
      });
    });
  });
}

// Tear the notifier down (user swap, teardown in a test). Exported so the
// module is honest about its own lifecycle rather than assuming it owns the
// tab forever.
export function stopInboundNotifier() {
  if (stopRoot) { try { stopRoot(); } catch (e) {} stopRoot = null; }
  if (typeof document !== 'undefined' && onVisible) {
    document.removeEventListener('visibilitychange', onVisible);
    onVisible = null;
  }
  if (typeof window !== 'undefined' && onFocus) {
    window.removeEventListener('focus', onFocus);
    onFocus = null;
  }
  started = false;
  primed = false;
  primedAt = 0;
  leadsPrimed = false;
  emailsPrimed = false;
  quotesPrimed = false;
  invoicesPrimed = false;
  offerReason = null;
  seenLastAt.clear();
  seenLeads.clear();
  // A different identity must not be graded against the previous one's
  // interrupt history, and the badge belonged to the person who just left.
  resetNotifyMemory();
}
