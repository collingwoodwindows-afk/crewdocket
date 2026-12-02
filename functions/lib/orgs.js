// The pure half of the account functions: validation, key allocation and the
// exact documents each operation writes. No Firebase here, so all of it runs
// under plain node in test/orgs.test.cjs.
//
// THE MODEL
//   orgs/{orgId}                     the business: name, owner, trade, status
//   orgs/{orgId}/members/{uid}       a person with a login: key, name, role
//   orgs/{orgId}/meta/shared         settings + crewRoster (what the app reads)
//   orgs/{orgId}/meta/private        owner-only: pay rates
//   orgs/{orgId}/meta/counters       id counters for the data layer
//   users/{uid}                      { org } — which business a login belongs to
//   invites/{code}                   a pending join code (6 digits, global)
//
// A person's KEY is the lowercase form of their display name. The app's pay
// math and job assignment match on it (app/src/lib/pay.js normCleaner), so it
// must be unique within a business and must not change once work is assigned.

'use strict';

// Each trade's starting price book (services, units, order — no rates),
// generated from the app's starter kits by app/scripts/tools/export-trade-packs.mjs.
const TRADE_PACKS = require('./trade-packs.json');
// Each province's tax, tax name and time zone, and the area codes that name
// the province — generated from app/src/lib/tax.js by the same tool.
const TAX_REGIONS = require('./tax-regions.json');

const ROLES = Object.freeze(['owner', 'admin', 'sales', 'cleaner']);
const INVITABLE_ROLES = Object.freeze(['admin', 'sales', 'cleaner']);
const MIN_PW = 8;
const MAX_PW = 200;
const CODE_LEN = 6;
const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;
const TRIAL_MS = 30 * 24 * 3600 * 1000;

// Names the pay math reserves: 'owner' / 'me' fold to the owner, 'admin' is
// the owner's own view key.
const RESERVED_KEYS = new Set(['owner', 'me', 'me (owner)', 'admin', '_unassigned']);

function cleanText(v, max = 120) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalizeEmail(v) {
  return typeof v === 'string' ? v.trim().toLowerCase() : '';
}

function isValidEmail(v) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length <= 254;
}

/** The key a display name maps to — the same fold pay.js normCleaner makes. */
function keyFor(name) {
  return cleanText(name, 60).toLowerCase();
}

/**
 * Validate a signup request. Returns { value } or { error, field }.
 * Error codes are the ones app/src/routes/Signup.svelte understands.
 */
function validateSignup(body, { passwordless = false } = {}) {
  const b = body && typeof body === 'object' ? body : {};
  const businessName = cleanText(b.businessName, 80);
  const email = normalizeEmail(b.email);
  const password = typeof b.password === 'string' ? b.password : '';
  const trade = typeof b.trade === 'string' ? b.trade.trim() : '';
  const ownerName = cleanText(b.ownerName, 60) || nameFromEmail(email);
  const phone = cleanText(b.phone, 30);
  // The owner's browser time zone — where the business probably is, when no
  // phone says so. Shape-checked only; startingRegion looks it up.
  const tz = cleanText(b.timeZone, 64);
  const timeZone = /^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+){1,2}$/.test(tz) ? tz : '';

  // Where they came from (app/src/lib/signupSource.js). Short tags only;
  // anything else is dropped rather than refused — it never blocks a signup.
  const source = cleanSource(b.source);

  if (!businessName || businessName.length < 2) return { error: 'invalid-name', field: 'business-name' };
  if (!isValidEmail(email)) return { error: 'invalid-email', field: 'email' };
  if (!passwordless && password.length < MIN_PW) return { error: 'weak-password', field: 'password' };
  if (!passwordless && password.length > MAX_PW) return { error: 'password', field: 'password' };
  if (trade && !Object.prototype.hasOwnProperty.call(TRADE_PACKS.trades, trade)) return { error: 'invalid-trade', field: 'trade' };
  const key = keyFor(ownerName);
  if (!key || RESERVED_KEYS.has(key)) return { error: 'invalid-owner-name', field: 'owner-name' };

  return { value: { businessName, email, password: passwordless ? '' : password, trade: trade || TRADE_PACKS.defaultTrade, ownerName, key, phone, timeZone, source } };
}

const SOURCE_FIELDS = ['ref', 'utm_source', 'utm_medium', 'utm_campaign', 'referrer'];
function cleanSource(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const f of SOURCE_FIELDS) {
    const v = String(raw[f] == null ? '' : raw[f]).trim().toLowerCase().slice(0, 40);
    if (/^[a-z0-9][a-z0-9._-]*$/.test(v)) out[f] = v;
  }
  return Object.keys(out).length ? out : null;
}

function nameFromEmail(email) {
  const local = String(email || '').split('@')[0].split(/[._+-]/)[0] || '';
  const clean = local.replace(/[^a-z]/gi, '');
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase() : '';
}

/**
 * Every document a new business starts with.
 * @returns {{ writes: Array<[string, object]>, claims: object }}
 */
function planOrg({ orgId, uid, value, now = Date.now() }) {
  const at = new Date(now).toISOString();
  const { businessName, email, trade, ownerName, key, phone, timeZone, source } = value;
  const owner = { key, name: ownerName, role: 'owner', uid, email, phone: phone || '', notCrew: true };
  const where = startingRegion(phone, timeZone);
  return {
    writes: [
      [`orgs/${orgId}`, {
        name: businessName, ownerUid: uid, trade, status: 'trial',
        createdAt: at, trialEndsAt: new Date(now + TRIAL_MS).toISOString(),
        // New businesses start their 30 free days by adding a card (charged
        // only when the trial ends). Older businesses never had this asked
        // of them, so the flag is only ever set here, at signup.
        cardRequired: true,
        ...(source ? { source } : {})
      }],
      [`orgs/${orgId}/members/${uid}`, {
        key, name: ownerName, role: 'owner', email, active: true, joinedAt: at
      }],
      [`orgs/${orgId}/meta/shared`, {
        settings: {
          business: { name: businessName, ownerName, email, ...(phone ? { phone } : {}), ...where.business },
          trade: { key: trade },
          pricing: startingPriceBook(trade),
          ...(where.tax ? { tax: where.tax } : {})
        },
        crewRoster: [owner],
        templates: []
      }],
      [`orgs/${orgId}/meta/private`, { pay: {} }],
      [`orgs/${orgId}/meta/counters`, {}],
      [`users/${uid}`, { org: orgId, createdAt: at }]
    ],
    claims: { org: orgId, role: 'owner', key }
  };
}

/** The province a phone's area code belongs to, or '' (not Canadian / none). */
function regionForPhone(phone) {
  let d = String(phone == null ? '' : phone).replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  if (d.length !== 10) return '';
  return TAX_REGIONS.areaCodes[d.slice(0, 3)] || '';
}

/**
 * Where a new business works: its tax, what the tax line is called, and its
 * clock — read off its phone's area code, else the time zone the owner's
 * browser reported. Nothing is guessed from neither; the app then starts at
 * the compiled defaults and the owner picks in Settings. Raw settings shapes,
 * exactly as the Settings screen would save them.
 */
function startingRegion(phone, timeZone = '') {
  const code = regionForPhone(phone) || TAX_REGIONS.timeZones[timeZone] || '';
  const r = code && TAX_REGIONS.regions[code];
  if (!r) return { business: {}, tax: null };
  return {
    business: {
      regionCode: code, region: r.name, country: 'CA', taxLabel: r.label,
      // The browser's own zone when it is in this province (it is the more
      // exact of the two), else the province's.
      timeZone: TAX_REGIONS.timeZones[timeZone] === code ? timeZone : r.timeZone
    },
    tax: { hstRate: r.rate }
  };
}

/** A fresh copy of a trade's starting price book: its services, unpriced. */
function startingPriceBook(trade) {
  const pack = TRADE_PACKS.trades[trade] || TRADE_PACKS.trades[TRADE_PACKS.defaultTrade];
  return JSON.parse(JSON.stringify(pack.pricing));
}

/** A random numeric join code. `rand(n)` returns an integer in [0, n). */
function makeCode(rand) {
  let s = '';
  for (let i = 0; i < CODE_LEN; i++) s += String(rand(10));
  // No leading zero, so a code survives being typed into a numeric field.
  return s[0] === '0' ? String(1 + rand(9)) + s.slice(1) : s;
}

/** A long random token for invite links. */
function makeLinkToken(rand) {
  const A = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 22; i++) s += A[rand(A.length)];
  return s;
}

/**
 * Validate an invite request from an owner/admin and decide the roster entry.
 * `roster` is the business's current crewRoster; `members` the keys that
 * already have a login.
 * Returns { value } or { error }.
 */
function planInvite({ body, roster, memberKeys, callerRole }) {
  if (!['owner', 'admin'].includes(callerRole)) return { error: 'permission-denied' };
  const name = cleanText(body?.name, 60);
  const role = INVITABLE_ROLES.includes(body?.role) ? body.role : 'cleaner';
  if (role === 'admin' && callerRole !== 'owner') return { error: 'permission-denied' };
  const key = keyFor(name);
  if (!key || RESERVED_KEYS.has(key)) return { error: 'invalid-name' };
  const existing = (roster || []).find((m) => keyFor(m?.key || m?.name) === key);
  if (existing && existing.role === 'owner') return { error: 'invalid-name' };
  if ((memberKeys || []).includes(key)) return { error: 'already-member' };
  const phone = cleanText(body?.phone, 30);
  const entry = existing
    ? { ...existing, role, ...(phone ? { phone } : {}) }
    : { key, name, role, phone, notCrew: role !== 'cleaner' };
  return { value: { key, name: existing?.name || name, role, entry } };
}

/** Put `entry` into the roster, replacing any row with the same key. */
function withRosterEntry(roster, entry) {
  const list = Array.isArray(roster) ? roster.slice() : [];
  const i = list.findIndex((m) => keyFor(m?.key || m?.name) === entry.key);
  if (i >= 0) list[i] = { ...list[i], ...entry };
  else list.push(entry);
  return list;
}

/**
 * Decide whether an invite can be redeemed right now.
 * Returns { ok: true } or { error, status } with the codes Join.svelte reads.
 */
function checkInvite(invite, now = Date.now()) {
  if (!invite) return { error: 'no-such-code', status: 404 };
  if (invite.usedAt) return { error: 'used', status: 410 };
  if (invite.revokedAt) return { error: 'no-such-code', status: 404 };
  if (Date.parse(invite.expiresAt) <= now) return { error: 'expired', status: 410 };
  return { ok: true };
}

// ─── rate limiting ─────────────────────────────────────────────────────────
// A fixed window per caller and action. `state` is the stored { start, n }.
function rateStep(state, { now = Date.now(), windowMs, max }) {
  const fresh = !state || now - Number(state.start || 0) >= windowMs;
  const next = fresh ? { start: now, n: 1 } : { start: Number(state.start), n: Number(state.n || 0) + 1 };
  return { allowed: next.n <= max, next };
}

module.exports = {
  ROLES, INVITABLE_ROLES, MIN_PW, MAX_PW, CODE_LEN, INVITE_TTL_MS, TRIAL_MS, RESERVED_KEYS,
  cleanText, normalizeEmail, isValidEmail, keyFor, nameFromEmail,
  validateSignup, planOrg, makeCode, makeLinkToken, regionForPhone, startingRegion,
  planInvite, withRosterEntry, checkInvite, rateStep
};
