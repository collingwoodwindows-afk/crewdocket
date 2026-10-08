// Crash reports from the app — pure, so it is tested without Firebase.
//
// The app (app/src/lib/errorReport.js) sends each NEW error a phone hits, once
// per session. error-fns.js clientError cleans it with this file and folds it
// into one document per fingerprint (clientErrors/{fp}) with a count, so the
// platform console shows "this broke 40 times on 12 phones since Tuesday"
// instead of 40 rows.
//
// Nothing personal is kept: emails, phone numbers, customer link tokens and
// sign-in tokens are scrubbed out of every text field before it is stored,
// and there is no business, user or IP on the record.

'use strict';

const crypto = require('crypto');

const SOURCES = new Set(['uncaught', 'rejection', 'boundary', 'resource', 'handled']);
const LIMITS = Object.freeze({ name: 60, message: 300, frame: 200, stack: 1500, v: 80, route: 60, ua: 200 });
const DAILY_CAP = 5000;   // reports written per day across every business; past it they're counted, not stored

/** Take out anything that could name a person or open a door. */
function scrub(text) {
  return String(text == null ? '' : text)
    .replace(/[^\s@"'<>()]+@[^\s@"'<>()]+\.[a-z]{2,}/gi, '[email]')
    .replace(/\b(quote|inv|bundle|hub)_\d+_[a-z0-9]{8,}\b/gi, '[link]')
    .replace(/\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*/g, '[token]')
    .replace(/(?<![\w.:/-])\+?\(?\d[\d\s().-]{8,}\d(?![\w.:/-])/g, '[number]');
}

const clip = (v, max) => scrub(typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);

/**
 * The report as stored, or null when there's nothing to keep.
 * @param {object|string} body what the app sent (sendBeacon posts text)
 */
function cleanReport(body) {
  let b = body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (_) { return null; } }
  if (Buffer.isBuffer && Buffer.isBuffer(b)) { try { b = JSON.parse(b.toString('utf8')); } catch (_) { return null; } }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  const message = clip(b.message, LIMITS.message).trim();
  if (!message) return null;
  const v = typeof b.v === 'string' && /^[\w.-]{1,80}$/.test(b.v) ? b.v : '';
  // A customer page's path IS its key: never keep more than /s or /r.
  const r0 = typeof b.route === 'string' ? b.route.replace(/^#/, '').replace(/^\/(s|r)\/.*/, '/$1') : '';
  const route = /^\/?[\w/-]{0,59}$/.test(r0) ? r0 : '';
  return {
    source: SOURCES.has(b.source) ? b.source : 'other',
    name: clip(b.name, LIMITS.name).trim() || 'Error',
    message,
    frame: clip(b.frame, LIMITS.frame).trim(),
    stack: clip(b.stack, LIMITS.stack),
    v,
    route,
    ua: clip(b.ua, LIMITS.ua),
    standalone: b.standalone === true
  };
}

/** A file name without its build hash or position: index-CvWbpJyO.js:12:3456 → index.js */
function normalizeFrame(frame) {
  return String(frame || '')
    .replace(/https?:\/\/[^/\s)]+/g, '')
    .replace(/[?#][^\s):]*/g, '')
    .replace(/-[A-Za-z0-9_-]{8}\.js/g, '.js')
    .replace(/:\d+(:\d+)?/g, '');
}
/** The message with the parts that change between occurrences taken out. */
function normalizeMessage(message) {
  return String(message || '')
    .replace(/\b[0-9a-f]{8,}\b/gi, 'X')
    .replace(/\d+/g, 'N');
}

/** One fingerprint per distinct failure, stable across deploys. */
function fingerprint(r) {
  const key = [r.source, r.name, normalizeMessage(r.message), normalizeFrame(r.frame)].join('|');
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 24);
}

/** UTC day key for the daily counter. */
const dayKey = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

/** What the console shows for one fingerprint doc. Hides a fixed error unless it came back. */
function consoleRow(id, d, now = Date.now()) {
  const ms = (v) => (typeof v === 'number' ? v : v && typeof v.toMillis === 'function' ? v.toMillis() : 0);
  const lastAt = ms(d.lastAt);
  const resolvedAt = ms(d.resolvedAt);
  return {
    id,
    source: d.source || 'other',
    name: d.name || 'Error',
    message: d.message || '',
    frame: d.frame || '',
    stack: d.stack || '',
    count: Number(d.count) || 0,
    firstAt: ms(d.firstAt),
    lastAt,
    lastVersion: d.lastVersion || '',
    lastRoute: d.lastRoute || '',
    lastUa: d.lastUa || '',
    resolvedAt,
    reopened: resolvedAt > 0 && lastAt > resolvedAt,
    open: !resolvedAt || lastAt > resolvedAt,
    recent: lastAt > 0 && now - lastAt < 7 * 86400e3
  };
}

module.exports = { SOURCES, LIMITS, DAILY_CAP, scrub, cleanReport, normalizeFrame, normalizeMessage, fingerprint, dayKey, consoleRow };
