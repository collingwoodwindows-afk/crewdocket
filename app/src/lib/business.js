// The business profile — who this business is, as its customers see it.
//
// Every business on CrewDocket sets its own identity in `settings.business`
// (name, phone, e-transfer address, tax number…). This module is the one place
// that answers "who is this business"; every document, message template and
// letterhead reads it through the resolvers below.
//
// NOTHING IS COMPILED IN. An unset customer-facing field resolves to '' — an
// empty state every consumer handles (paymentLine() drops the e-transfer
// clause, telHref() returns '', identity() omits the token so `{etransfer}`
// stays visible in a draft for the owner to fix). A blank the owner can see is
// always better than another company's value their customer can't. Onboarding
// asks for the blockers (identityBlockers()) before anything is sent.
//
// NOT HERE: the tax RATE (settings.svelte.js hstRate), pay rates
// (settings.pay), the trade vocabulary (workspace.svelte.js / trades.js), and
// infrastructure (env.js).
//
// IMPORT DIRECTION. This module is a leaf — it imports format.js only — because
// it renders on the customer-facing public chunk (PublicApp → InvoicePublic /
// QuotePublic → letterhead()). It must never import settings.svelte.js or the
// store: the owner's settings arrive through installBusinessResolvers(), pushed
// in by main.js at boot.
//
// STORAGE: meta/shared → settings.business: {
//   name, legalName, shortName, tagline, ownerName, ownerFirstName, signoff,
//   phone, phoneE164, email, etransferEmail, website, smsFromNumber,
//   city, region, regionCode, country, serviceArea, latitude, longitude,
//   businessNumber, taxLabel, currency, locale, timeZone, reviewUrl }
// Sparse: a key exists only where the owner set one.

import { coerceText, coerceUrl } from './format.js';

// ─── The settings feed — installed, not imported ────────────────────────────
// FUNCTIONS, NOT VALUES: they read `store.settings` ($state) at call time, so a
// $derived that calls businessName() re-runs the moment the owner saves.
let _rawOverride = null;
let _reviewUrl = null;

/** Wired by main.js installOwnerSettings() before the app mounts. */
export function installBusinessResolvers({ rawOverride, reviewUrl } = {}) {
  if (typeof rawOverride === 'function') _rawOverride = rawOverride;
  if (typeof reviewUrl === 'function')   _reviewUrl   = reviewUrl;
}

/** Drop every installed reader. Test support. */
export function resetBusinessResolvers() {
  _rawOverride = null;
  _reviewUrl = null;
}

/** DEV visibility — same contract as payResolverStatus(). */
export function businessResolverStatus() {
  const missing = [];
  if (!_rawOverride) missing.push('rawOverride');
  if (!_reviewUrl)   missing.push('reviewUrl');
  return { installed: missing.length === 0, missing };
}

/** The owner's stored value at `settings.<path>`, or undefined. */
function rawOverride(path) {
  return _rawOverride ? _rawOverride(path) : undefined;
}

// ─── The product — the software, not the business running it ─────────────
// productName() names CrewDocket on the operator's own screens. It must never
// appear on anything a customer receives; that is businessName().
export const PRODUCT = Object.freeze({
  name: 'CrewDocket',
  envKey: 'VITE_PRODUCT_NAME'
});

export const PRODUCT_DEFAULTS = Object.freeze({
  appName: PRODUCT.name
});

/**
 * How bad it is when a business has not set a field, worst first. Orders
 * tenantIdentityGaps() so onboarding asks where the money goes before it asks
 * for the town.
 *
 *   money    the customer cannot be told where to pay
 *   legal    documents carry no registration number
 *   contact  the customer cannot reach the business
 *   brand    documents do not name the business
 *   internal only the crew's own screens are affected
 */
export const IDENTITY_SEVERITY = Object.freeze(['money', 'legal', 'contact', 'brand', 'internal']);

/**
 * One identity field.
 * @param {*} value          the empty default ('' or null)
 * @param {string} severity  one of IDENTITY_SEVERITY
 * @param {string} sees      what the business's customer sees while it is unset
 * @param {string|string[]|null} derivedFrom  fields this one's resolver falls
 *        back to first — when those are set, this field is not a gap
 */
function req(value, severity, sees, derivedFrom = null) {
  return Object.freeze({ value, severity, sees, derivedFrom: Object.freeze(derivedFrom) });
}

/** Facts every business supplies for itself. None has a compiled value. */
export const TENANT_REQUIRED = Object.freeze({
  name: req('', 'brand',
    'Invoices, quotes, texts and emails carry no business name.'),
  legalName: req('', 'legal',
    'The legal letterhead falls back to the trading name.', 'name'),
  shortName: req('', 'internal',
    'The sidebar wordmark shows initials from the trading name, or the product name.'),
  tagline: req('', 'brand',
    'The line under the business name on documents is empty.'),
  ownerName: req('', 'contact',
    'Documents name no contact person.'),
  ownerFirstName: req('', 'contact',
    'Texts and emails sign off without a name.', 'ownerName'),
  signoff: req('', 'contact',
    'The email sign-off is built from the owner\'s first name and the business name.',
    ['ownerFirstName', 'name']),
  phone: req('', 'contact',
    'Documents print no phone number.'),
  phoneE164: req('', 'contact',
    'The call and text buttons on customer documents do nothing.'),
  email: req('', 'contact',
    'Documents print no email address.'),
  etransferEmail: req('', 'money',
    'Invoices and payment reminders cannot tell the customer where to e-transfer; they ask the customer to reply for payment details instead.',
    'email'),
  website: req('', 'brand',
    'Document footers print no website.'),
  smsFromNumber: req('', 'contact',
    'Templates cannot say which number to text back.'),
  city: req('', 'internal',
    'Map links pass the address as written.'),
  region: req('', 'internal',
    'Map links pass the address as written.'),
  regionCode: req('', 'internal',
    'Province or state code; nothing customer-facing reads it.'),
  serviceArea: req('', 'internal',
    'Map links pass the address as written.', ['city', 'region']),
  // Worked out from the town (weather.svelte.js) — naming the town answers it.
  latitude: req(null, 'internal',
    'The crew\'s weather strip has no location and stays hidden.', ['city']),
  longitude: req(null, 'internal',
    'The other half of the weather location — set as a pair.', ['city']),
  businessNumber: req('', 'legal',
    'Invoice and quote footers print no tax registration number.')
});

/**
 * REGIONAL LAYER — shipped conventions, not identity.
 *
 * A tenant outside Ontario should change these, and until they do the app is
 * wrong in degree rather than in kind: no money is misdirected and no other
 * company is named. Kept out of TENANT_REQUIRED so the gap report stays a list
 * of things that can actually hurt a customer.
 */
export const REGIONAL_DEFAULTS = Object.freeze({
  /** ISO 3166-1 alpha-2. Drives nothing today; named because a US operator
   *  changes tax, currency and phone formatting all at once. */
  country: 'CA',
  /** What the tax LINE is called. The RATE is settings.svelte.js `hstRate()` —
   *  do not add a rate here. A BC operator wants "GST + PST", a US operator
   *  wants "Sales tax". */
  taxLabel: 'HST',
  /** ISO 4217. lib/format.js:3-13 hard-codes 'CAD' in both Intl formatters. */
  currency: 'CAD',
  /** BCP 47. Threaded through ~30 `toLocaleDateString('en-CA', …)` calls. */
  locale: 'en-CA',
  /** IANA zone. Nothing reads it today — the app runs on the browser's local
   *  zone, which is correct for a single-region operator and quietly wrong the
   *  first time an owner and a crew member are in different zones. */
  timeZone: 'America/Toronto'
});

/**
 * The flat map every resolver below still reads, composed from the three
 * layers. Same keys and same values as the single object this replaced —
 * `field()`, `spec()` and `coordinates()` are untouched by the split.
 */
export const BUSINESS_DEFAULTS = Object.freeze({
  ...PRODUCT_DEFAULTS,
  // A line or two for the business's website page (the request-form link).
  about: '',
  ...Object.fromEntries(Object.entries(TENANT_REQUIRED).map(([k, e]) => [k, e.value])),
  ...REGIONAL_DEFAULTS
});

/**
 * Which TENANT_REQUIRED fields this tenant has NOT answered — worst first.
 *
 * NOT WIRED TO ANY SCREEN YET, deliberately: it is the machine-readable form of
 * the danger, so an onboarding checklist, a pre-send guard or an identity test
 * can ask the question without re-deriving the list from comments. Reads
 * `store.settings` through `rawOverride`, so it is safe inside a `$derived`.
 *
 * A field whose resolver derives from another field is NOT reported once that
 * source is answered — `signoff` follows `ownerFirstName` + `name`,
 * `serviceArea` follows `city` + `region`. Derivation is TRANSITIVE and
 * resolved as such: `signoff` is satisfied by `ownerName` alone, because
 * `ownerFirstName` is itself derived from it. `legalName` looks like it should
 * be on this list and is not — see its entry for why.
 *
 * With no settings reader installed (the customer-facing public chunk) every
 * field comes back as a gap. That is accurate, not a bug: that page has always
 * rendered compiled literals, and this function is never called there.
 *
 * @returns {ReadonlyArray<{key:string, severity:string, sees:string, compiled:*}>}
 */
export function tenantIdentityGaps() {
  const isSet = (key) => {
    const raw = rawOverride(`business.${key}`);
    if (raw === undefined || raw === null) return false;
    return typeof raw === 'string' ? raw.trim() !== '' : true;
  };
  // Transitive: `signoff` derives from `ownerFirstName`, which derives from
  // `ownerName`. An operator who typed their full name has answered all three,
  // and a checklist that still nags for two of them is a checklist people
  // learn to ignore. `seen` guards a derivedFrom cycle a future edit could
  // introduce — a cycle degrades to "unanswered", never to a hang.
  const answered = (key, seen = new Set()) => {
    if (isSet(key)) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    const src = TENANT_REQUIRED[key]?.derivedFrom;
    const sources = src == null ? [] : (Array.isArray(src) ? src : [src]);
    return sources.length > 0 && sources.every((s) => answered(s, seen));
  };
  const out = [];
  for (const [key, entry] of Object.entries(TENANT_REQUIRED)) {
    if (answered(key)) continue;
    out.push(Object.freeze({
      key,
      severity: entry.severity,
      sees: entry.sees,
      compiled: entry.value
    }));
  }
  out.sort((a, b) => IDENTITY_SEVERITY.indexOf(a.severity) - IDENTITY_SEVERITY.indexOf(b.severity));
  return Object.freeze(out);
}

// ───────────────────────────────────────────────────────────────────────────
// COERCION
//
// Same contract as settings.svelte.js: a value that is missing, the wrong
// type, or malformed returns null, and the caller substitutes the compiled
// default. `coerceText` and `coerceUrl` are imported from format.js — the one
// dependency-free home, which settings.svelte.js re-exports too — so the two
// modules can never disagree about what a valid string is.
// ───────────────────────────────────────────────────────────────────────────

/**
 * E.164: a leading `+`, a non-zero country digit, 8–15 digits total.
 *
 * Tolerant on input, strict on output — spaces, dashes, brackets and a leading
 * `1-` are all stripped before validation, because an owner typing a phone
 * number into a settings box types it the way he says it, not the way a
 * telephony API wants it. `tel:` and `sms:` hrefs are built from the RESULT, so
 * anything that fails here falls back to the compiled number rather than
 * producing a link that silently dials nothing.
 */
export function coercePhoneE164(v) {
  if (v == null || typeof v === 'object') return null;
  let s = String(v).trim().replace(/[\s()\-.]/g, '');
  if (!s) return null;
  if (s.startsWith('00')) s = '+' + s.slice(2);
  // A bare 10-digit string is a NANP local number; assume +1. Deliberately
  // narrow — this app's whole customer book is +1, and guessing a country code
  // for anything else would be worse than refusing.
  if (/^\d{10}$/.test(s)) s = '+1' + s;
  else if (/^1\d{10}$/.test(s)) s = '+' + s;
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

/**
 * A single deliverable-looking address. Not RFC 5322 — that grammar accepts
 * things no mail server will. One `@`, no whitespace, a dot in the domain, and
 * a length real mailboxes stay under.
 */
export function coerceEmail(v) {
  const s = coerceText(v);
  if (!s || s.length > 254) return null;
  return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(s) ? s.toLowerCase() : null;
}

/**
 * A bare host for a document footer: scheme and trailing slash stripped, so
 * both `https://example.ca/` and `example.ca` store and print identically.
 * Returns null for anything that is not plausibly a hostname.
 */
/** A brand colour as #rrggbb, or null. Accepts #abc, abc, #aabbcc. */
export function coerceHex(v) {
  const s = String(v ?? '').trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{3}$/.test(s)) return '#' + s.split('').map((c) => c + c).join('');
  if (/^[0-9a-f]{6}$/.test(s)) return '#' + s;
  return null;
}

function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function rgbHex(r, g, b) { return '#' + [r, g, b].map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join(''); }
function lum([r, g, b]) {
  const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function onWhite(rgb) { return 1.05 / (lum(rgb) + 0.05); }
function darken(rgb, t) { return rgb.map((c) => c * (1 - t)); }

/**
 * The accent ramp a customer page paints with, from one brand colour. The
 * solid is darkened only as far as it takes for white text on it to pass AA
 * (4.5:1), so any colour a business picks stays readable.
 */
export function accentPalette(hex) {
  const h = coerceHex(hex);
  if (!h) return null;
  let rgb = hexRgb(h);
  for (let i = 0; i < 30 && onWhite(rgb) < 4.6; i++) rgb = darken(rgb, 0.06);
  const [r, g, b] = rgb;
  return {
    '--accent': rgbHex(r, g, b),
    '--accent-solid': rgbHex(r, g, b),
    '--accent-solid-hover': rgbHex(...darken(rgb, 0.12)),
    '--accent-solid-press': rgbHex(...darken(rgb, 0.22)),
    '--accent-fill': `rgba(${r},${g},${b},.08)`,
    '--accent-edge': `rgba(${r},${g},${b},.26)`
  };
}

export function coerceHost(v) {
  const s = coerceText(v);
  if (!s) return null;
  const host = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/.*$/, '').trim();
  if (!host || host.length > 253) return null;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(host)
    ? host.toLowerCase()
    : null;
}

/** Latitude in degrees, -90..90, 6dp (≈11 cm — far past what a forecast needs). */
export function coerceLatitude(v) {
  return coerceDegrees(v, 90);
}

/** Longitude in degrees, -180..180, 6dp. */
export function coerceLongitude(v) {
  return coerceDegrees(v, 180);
}

function coerceDegrees(v, limit) {
  let n;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && /^-?(\d+\.?\d*|\.\d+)$/.test(v.trim())) n = Number(v.trim());
  else return null;
  if (!Number.isFinite(n) || n < -limit || n > limit) return null;
  return Math.round(n * 1e6) / 1e6;
}

/**
 * A short code (currency, region, country). Uppercased, letters only, 2–3
 * characters — deliberately narrow so a typo lands on the default rather than
 * on an Intl constructor, which THROWS on an unknown currency code and would
 * take down every money figure on the screen at once.
 */
export function coerceCode(v, { min = 2, max = 3 } = {}) {
  const s = coerceText(v);
  if (!s) return null;
  const t = s.toUpperCase();
  return new RegExp(`^[A-Z]{${min},${max}}$`).test(t) ? t : null;
}

/**
 * A BCP 47 language tag, validated by asking Intl whether it can use it.
 * Same reasoning as coerceCode: `Intl.NumberFormat` throws a RangeError on a
 * malformed tag, and the throw would happen inside a `$derived` painting money.
 */
export function coerceLocale(v) {
  const s = coerceText(v);
  if (!s || !/^[A-Za-z]{2,8}(-[A-Za-z0-9]{2,8})*$/.test(s)) return null;
  try {
    return Intl.NumberFormat.supportedLocalesOf([s]).length ? s : null;
  } catch { return null; }
}

/** An IANA time-zone name, validated the same way. */
export function coerceTimeZone(v) {
  const s = coerceText(v);
  if (!s || !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){1,2}$/.test(s)) return null;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: s });
    return s;
  } catch { return null; }
}

/**
 * The zones a picker OFFERS. Not the zones it ACCEPTS.
 *
 * That distinction is the whole reason `timeZone` is its own SETTING_KIND and
 * not a plain `choice`: a `choice` is a CLOSED list and rejects anything off it,
 * which would mean an operator in a zone nobody thought to type here could not
 * set their own timezone at all. The real boundary is `coerceTimeZone()` — "a
 * zone this browser's Intl can actually use" — and that is exactly what the
 * settings layer validates against, so what the settings screen accepts and
 * what `timeZone()` accepts are the SAME SET. A shortlist plus an escape hatch;
 * never a shortlist that quietly is the rule.
 *
 * Ordered north-America-first because that is where every operator this product
 * has met so far works, with the offsets spelled out because "America/Regina"
 * means nothing to somebody who just wants to say "Saskatchewan".
 */
export const TIME_ZONE_OPTIONS = Object.freeze([
  Object.freeze({ value: 'America/St_Johns',   label: 'Newfoundland — St. John’s' }),
  Object.freeze({ value: 'America/Halifax',    label: 'Atlantic — Halifax, Moncton' }),
  Object.freeze({ value: 'America/Toronto',    label: 'Eastern — Toronto, Ottawa, New York' }),
  Object.freeze({ value: 'America/Winnipeg',   label: 'Central — Winnipeg, Chicago' }),
  Object.freeze({ value: 'America/Regina',     label: 'Saskatchewan — Regina (no daylight saving)' }),
  Object.freeze({ value: 'America/Edmonton',   label: 'Mountain — Calgary, Edmonton, Denver' }),
  Object.freeze({ value: 'America/Phoenix',    label: 'Arizona — Phoenix (no daylight saving)' }),
  Object.freeze({ value: 'America/Vancouver',  label: 'Pacific — Vancouver, Seattle, Los Angeles' }),
  Object.freeze({ value: 'America/Whitehorse', label: 'Yukon — Whitehorse (no daylight saving)' }),
  Object.freeze({ value: 'America/Anchorage',  label: 'Alaska — Anchorage' }),
  Object.freeze({ value: 'Pacific/Honolulu',   label: 'Hawaii — Honolulu' }),
  Object.freeze({ value: 'Europe/London',      label: 'United Kingdom — London' }),
  Object.freeze({ value: 'Europe/Dublin',      label: 'Ireland — Dublin' }),
  Object.freeze({ value: 'Australia/Sydney',   label: 'Australia — Sydney' }),
  Object.freeze({ value: 'Pacific/Auckland',   label: 'New Zealand — Auckland' })
]);

/**
 * Multi-line text (a signature, a payment instruction). Unlike `coerceText`
 * this KEEPS newlines — a sign-off is three lines by design — but still caps
 * length and normalises CRLF so a Windows paste does not double-space.
 */
export function coerceBlock(v, max = 400) {
  if (v == null || typeof v === 'object') return null;
  const s = String(v).replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!s || s.length > max) return null;
  return s;
}

// ───────────────────────────────────────────────────────────────────────────
// The read-through helper
// ───────────────────────────────────────────────────────────────────────────

/**
 * Resolve one field: the owner's stored value when present AND valid,
 * otherwise the compiled default.
 *
 * Reads `store.settings` (via rawOverride), which is `$state` — so calling any
 * resolver below inside a `$derived` re-runs it the moment the owner saves.
 *
 * FOR NON-CUSTOMER-FACING FIELDS ONLY. Anything a homeowner reads goes through
 * `customerFacingField()` instead — see the block under it.
 */
function field(key, coerce) {
  const raw = rawOverride(`business.${key}`);
  if (raw === undefined || raw === null) return BUSINESS_DEFAULTS[key];
  const v = coerce(raw);
  return v == null ? BUSINESS_DEFAULTS[key] : v;
}

/** The severities a customer can see on a document. */
export const CUSTOMER_FACING_SEVERITIES = Object.freeze(['money', 'legal', 'contact', 'brand']);

/**
 * Exactly which TENANT_REQUIRED fields are customer-facing, derived from the
 * severities already declared on each entry. Derived rather than hand-listed so
 * a field added to TENANT_REQUIRED with a customer-facing severity is protected
 * the moment it is added, instead of the moment someone remembers a second list.
 */
export const CUSTOMER_FACING_KEYS = Object.freeze(
  Object.keys(TENANT_REQUIRED)
    .filter((k) => CUSTOMER_FACING_SEVERITIES.includes(TENANT_REQUIRED[k].severity))
);

// Customer-facing identity: the owner's value, or '' — never a default. See
// the header for how every consumer renders the empty state.
function customerFacingField(key, coerce) {
  const raw = rawOverride(`business.${key}`);
  if (raw !== undefined && raw !== null) {
    const v = coerce(raw);
    if (v != null) return v;
  }
  return '';
}

// ───────────────────────────────────────────────────────────────────────────
// RESOLVERS
//
// One per field. With an empty settings map every one returns exactly the
// literal the app ships with today.
// ───────────────────────────────────────────────────────────────────────────

/** Trading name — what a customer calls the business. */
export function businessName()    { return customerFacingField('name', coerceText); }
/** Registered name for the legal letterhead. Falls back to the trading name. */
export function legalName()       { return customerFacingField('legalName', coerceText) || businessName(); }
/**
 * Wordmark / initials. INTERNAL — the crew's own chrome, never a customer.
 *
 * THREE STEPS, most specific first, and the order is the whole point:
 *
 *   1. what the operator set             — their own initials, always wins
 *   2. initials derived from their name  — "Northside Exteriors" → "NE"
 *   3. the product name                  — "CrewDocket"
 */
export function shortName() {
  const raw = rawOverride('business.shortName');
  const set = (raw === undefined || raw === null) ? null : coerceText(raw);
  if (set) return set;

  // Initials from the trading name. Skip the words that carry no identity —
  // "The Blue Mountains Window Co." should read "BMW", not "TBMWC".
  const SKIP = new Set(['the', 'and', 'of', 'co', 'company', 'inc', 'ltd', 'llc', 'corp', 'group']);
  const biz = businessName();
  if (biz) {
    const initials = String(biz)
      .split(/[\s\-&/]+/)
      .filter(Boolean)
      .filter(w => !SKIP.has(w.replace(/[^a-z]/gi, '').toLowerCase()))
      .map(w => w[0])
      .filter(c => /[a-z0-9]/i.test(c))
      .join('')
      .toUpperCase()
      .slice(0, 4);
    if (initials) return initials;
  }

  // No business yet (the sign-in screen) — say what the software is.
  const product = String(productName() || '').trim();
  return product.split(/\s+/)[0] || PRODUCT.name;
}
/**
 * THE PRODUCT NAME — the software, never the operator. Class P only.
 *
 * Reads the build-time white-label hook first and the compiled literal second.
 * It deliberately does NOT consult the owner's settings: see the PRODUCT block
 * for why the product name is build configuration and not a tenant field.
 *
 * If you are about to put this on something a customer receives, you want
 * `businessName()` instead — that is class X and it is always a bug.
 */
export function productName() {
  // WRITTEN AS A STATIC PROPERTY ACCESS ON PURPOSE. Vite substitutes
  // `import.meta.env.VITE_*` at build time by matching the literal expression;
  // a computed lookup (`import.meta.env[key]`) is not guaranteed to be
  // rewritten, which is the difference between a white-label build working and
  // an undefined reaching a page title. PRODUCT.envKey documents the name of
  // the variable — this line is the one that reads it.
  return coerceText(import.meta.env?.VITE_PRODUCT_NAME) || PRODUCT.name;
}

/**
 * The product name. ALIAS of productName(), kept because LoginScreen.svelte and
 * `businessProfile()` already import this spelling and renaming across a live
 * surface buys nothing. `productName` is the name to use in new code — it says
 * which of the two names it is, where "app" reads like either.
 */
export function appName()         { return productName(); }
/** Letterhead sub-line. */
export function tagline()         { return customerFacingField('tagline', coerceText); }

/** The owner's full name, as printed on a document. */
export function ownerName()       { return customerFacingField('ownerName', coerceText); }
/**
 * The owner's first name — how they sign a text. Falls back to the first
 * word of `ownerName`, so an owner who sets only their full name still signs
 * their own messages.
 */
export function ownerFirstName() {
  const set = rawOverride('business.ownerFirstName');
  const v = (set === undefined || set === null) ? null : coerceText(set);
  if (v) return v.split(/\s+/)[0];
  const full = coerceText(rawOverride('business.ownerName'));
  if (full) return full.split(/\s+/)[0];
  return '';
}
/**
 * The "go and find a human" tail of an error sentence.
 *
 * Every refusal the app cannot fix by itself ends by naming who can: a
 * permission the account lacks, a guard that stopped a wipe, a service that
 * is down. Composed at call time from the owner's name.
 *
 *   askOwner()  -> 'Ask Jordan.'   / 'Ask whoever set up your account.'
 *   tellOwner() -> 'tell Jordan.'  / 'tell whoever set up your account.'
 *
 * tellOwner() is lower-case because it always follows a semicolon or a comma
 * ("Nothing was saved; tell Jordan."); askOwner() opens its own sentence.
 */
export function askOwner() {
  const who = ownerFirstName();
  return who ? `Ask ${who}.` : 'Ask whoever set up your account.';
}
export function tellOwner() {
  const who = ownerFirstName();
  return who ? `tell ${who}.` : 'tell whoever set up your account.';
}
/**
 * Default email sign-off block.
 *
 * `store.emailSignature` (Templates → Email signature) still wins at the call
 * site in emailTemplates.js; this is only the fallback, and it is derived from
 * the live name/owner so it is right for a second operator on day one.
 */
export function signoff() {
  const set = coerceBlock(rawOverride('business.signoff'));
  if (set) return set;
  const owner = ownerFirstName();
  const biz = businessName();
  if (owner && biz) return `${owner} — ${biz}`;
  return biz || '';
}

/** Display phone, e.g. "(705) 555-0100". */
export function phone()           { return customerFacingField('phone', coerceText); }
/** Dial phone in E.164, e.g. "+17055550100" — set, or read off the display phone. */
export function phoneE164() {
  return customerFacingField('phoneE164', coercePhoneE164) || coercePhoneE164(rawOverride('business.phone')) || '';
}
/** Business inbox. */
export function email()           { return customerFacingField('email', coerceEmail); }
/**
 * Where customers e-transfer. Falls back to the business inbox; with
 * neither set, payment copy asks the customer to reply for details.
 */
export function etransferEmail()  { return customerFacingField('etransferEmail', coerceEmail) || email(); }
/** Marketing site as a bare host, for a document footer. */
export function website()         { return customerFacingField('website', coerceHost); }
/**
 * The business's own address for customer links (my.theirbusiness.ca), as a
 * bare host. It only takes effect once CrewDocket has connected it — see
 * env.js setLinkOrigin and the linkDomains collection.
 */
/** The colour customers see on buttons and the monogram. */
export function brandColor()      { return customerFacingField('brandColor', coerceHex) || ''; }
export function linkDomain()      { return customerFacingField('linkDomain', coerceHost); }
/** The same host as a clickable absolute URL. */
export function websiteUrl() {
  const custom = coerceUrl(rawOverride('business.websiteUrl'));
  if (custom) return custom;
  const host = website();
  return host ? `https://${host}` : '';
}
/** The number outbound texts appear to come from. Display only — see defaults. */
export function smsFromNumber()   { return customerFacingField('smsFromNumber', coercePhoneE164); }

/** Town. */
export function city()            { return field('city', coerceText); }
/** Province / state, spelled out. */
export function region()          { return field('region', coerceText); }
/** Province / state code, e.g. "ON". */
export function regionCode()      { return field('regionCode', (v) => coerceCode(v, { min: 2, max: 3 })); }
/** ISO 3166-1 alpha-2 country. */
export function country()         { return field('country', (v) => coerceCode(v, { min: 2, max: 2 })); }
/**
 * The locality string appended to a bare street address before it is handed to
 * Google Maps. Falls back to "City, Region" so an operator who fills in the
 * town gets working map links without touching this field.
 */
export function serviceArea() {
  const set = coerceText(rawOverride('business.serviceArea'));
  if (set) return set;
  const parts = [city(), region()].filter(Boolean);
  return parts.length ? parts.join(', ') : BUSINESS_DEFAULTS.serviceArea;
}
/**
 * Forecast coordinates as a pair.
 *
 * Returned TOGETHER, never as two independent resolvers, because a half-applied
 * override — a valid latitude beside a malformed longitude — would put the
 * crew's weather in the Atlantic. If either side fails validation, BOTH fall
 * back to the compiled pair.
 */
export function coordinates() {
  const rawLat = rawOverride('business.latitude');
  const rawLon = rawOverride('business.longitude');
  if (rawLat == null || rawLon == null) {
    return { lat: BUSINESS_DEFAULTS.latitude, lon: BUSINESS_DEFAULTS.longitude };
  }
  const lat = coerceLatitude(rawLat);
  const lon = coerceLongitude(rawLon);
  if (lat == null || lon == null) {
    return { lat: BUSINESS_DEFAULTS.latitude, lon: BUSINESS_DEFAULTS.longitude };
  }
  return { lat, lon };
}

/** Tax registration / CRA business number for document footers. */
export function businessNumber()  { return customerFacingField('businessNumber', coerceText); }
/** Where Email buttons compose: 'auto' | 'gmail' | 'mail-app'. */
export function emailApp() {
  const v = rawOverride('business.emailApp');
  return v === 'gmail' || v === 'mail-app' ? v : 'auto';
}

/** What the tax line is CALLED. The rate is settings.svelte.js `hstRate()`. */
export function taxLabel()        { return field('taxLabel', coerceText); }
/** ISO 4217 currency code. */
export function currency()        { return field('currency', (v) => coerceCode(v, { min: 3, max: 3 })); }
/** BCP 47 locale for money and date formatting. */
export function locale()          { return field('locale', coerceLocale); }
/**
 * The business's time zone (IANA), 'America/Toronto' until set.
 *
 * KNOWN GAP: nothing reads this yet. Calendar days still come from each
 * device's own zone (format.js todayISO), which is right while the owner and
 * crew share a zone. Wiring it means pure helpers take `tz` as an argument —
 * format.js must not import this file — and the server functions read it from
 * the business's settings.
 */
export function timeZone()        { return field('timeZone', coerceTimeZone); }

/**
 * The Google review link. The admin app installs a settings-backed reader;
 * the public chunk has none and gets '' — every consumer hides its review
 * line when this is blank.
 */
export function reviewUrl() {
  return _reviewUrl ? _reviewUrl() : '';
}

// ─── The letterhead a customer's link carries ─────────────────────────────
// A customer opening a share link is not signed in and cannot read the
// business's settings, so each share doc carries the customer-facing part of
// the profile (publicShares is world-readable: nothing here that the business
// would not print on a quote). Stored RAW, so the public page runs it through
// these same resolvers and coercions. Every key is written — null where unset
// — because shares are merged on re-mint, and a field the owner cleared must
// clear on the customer's link too.
export const PUBLIC_BUSINESS_KEYS = Object.freeze([
  'name', 'legalName', 'shortName', 'tagline', 'ownerName', 'ownerFirstName', 'signoff',
  'phone', 'phoneE164', 'email', 'etransferEmail', 'website', 'websiteUrl', 'brandColor',
  'city', 'region', 'regionCode', 'country', 'serviceArea', 'about',
  'businessNumber', 'taxLabel', 'currency', 'locale', 'timeZone'
]);

/** The customer-facing profile, for a share doc's `business` field. */
export function publicBusinessSnapshot() {
  const out = {};
  for (const k of PUBLIC_BUSINESS_KEYS) {
    const v = rawOverride(`business.${k}`);
    out[k] = (typeof v === 'string' && v.trim()) || (typeof v === 'number' && Number.isFinite(v)) ? v : null;
  }
  out.reviewUrl = reviewUrl() || null;
  return out;
}

/**
 * The public page's reader: resolves `business.*` from a share doc's snapshot.
 * `read` returns the snapshot — call it from a component that keeps it in
 * $state and every resolver re-runs when the doc arrives. Installed ONLY by
 * the public root: the signed-in app has its own settings reader, and the
 * document components it previews must keep reading that.
 */
export function installPublicBusiness(read) {
  const snap = () => { const s = read(); return s && typeof s === 'object' ? s : null; };
  installBusinessResolvers({
    rawOverride: (path) => (path.startsWith('business.') ? snap()?.[path.slice(9)] ?? undefined : undefined),
    reviewUrl: () => { const u = snap()?.reviewUrl; return typeof u === 'string' ? u : ''; }
  });
}

// ───────────────────────────────────────────────────────────────────────────
// COMPOSED READS — the shapes consumers actually want
// ───────────────────────────────────────────────────────────────────────────

/**
 * The whole profile in one object.
 *
 * The three public document components each hold a `BIZ` const of very nearly
 * this shape (InvoicePublic.svelte:28, QuotePublic.svelte:21,
 * BundlePublic.svelte:35). `letterhead()` below returns that exact shape; this
 * is the superset for anything that needs more.
 *
 * Call it inside a `$derived` — it reads `$state` and will track correctly.
 * Frozen so a component cannot mutate the profile and surprise the next reader.
 */
export function businessProfile() {
  const { lat, lon } = coordinates();
  return Object.freeze({
    name: businessName(),
    legalName: legalName(),
    shortName: shortName(),
    appName: appName(),
    tagline: tagline(),

    ownerName: ownerName(),
    ownerFirstName: ownerFirstName(),
    signoff: signoff(),

    phone: phone(),
    phoneE164: phoneE164(),
    tel: telHref(),
    sms: smsHref(),
    email: email(),
    etransferEmail: etransferEmail(),
    website: website(),
    websiteUrl: websiteUrl(),
    smsFromNumber: smsFromNumber(),

    city: city(),
    region: region(),
    regionCode: regionCode(),
    country: country(),
    serviceArea: serviceArea(),
    latitude: lat,
    longitude: lon,

    businessNumber: businessNumber(),
    taxLabel: taxLabel(),
    currency: currency(),
    locale: locale(),
    timeZone: timeZone(),

    reviewUrl: reviewUrl()
  });
}

/**
 * Exactly the `BIZ` shape the three public document components already use, so
 * wiring one is a one-line swap of the const for a `$derived(letterhead())`
 * with no other edit to the markup.
 *
 * `smsNum` and `sms` are both present because QuotePublic reads `smsNum` (a
 * bare number) while InvoicePublic reads `sms` (an href). Carrying both costs
 * nothing and means neither component's template has to change.
 */
export function letterhead() {
  const e164 = phoneE164();
  return Object.freeze({
    name: businessName(),
    tag: tagline(),
    owner: ownerName(),
    phone: phone(),
    tel: e164 ? `tel:${e164}` : '',
    sms: e164 ? `sms:${e164}` : '',
    smsNum: e164,
    email: email(),
    bizNum: businessNumber()
  });
}

/**
 * The business's own area code ('403'), or '' — for examples and prefills
 * that should look local instead of like somebody else's town.
 */
export function areaCode() {
  const e = phoneE164();
  return /^\+1\d{10}$/.test(e) ? e.slice(2, 5) : '';
}

/**
 * A fictional phone number in the business's own area code, for placeholders:
 * "(403) 555-0123" (555-01xx is the NANP fiction block). '' without a phone.
 */
export function examplePhone(last = '0123') {
  const ac = areaCode();
  return ac ? `(${ac}) 555-${last}` : '';
}

/** `tel:` href, or '' when no valid number resolves. */
export function telHref() {
  const e164 = phoneE164();
  return e164 ? `tel:${e164}` : '';
}

/** `sms:` href, or '' when no valid number resolves. */
export function smsHref() {
  const e164 = phoneE164();
  return e164 ? `sms:${e164}` : '';
}

// ───────────────────────────────────────────────────────────────────────────
// MESSAGE IDENTITY — the token registry every message template renders through
//
// A template body says `{business}`, never a business's literal name. This
// array is the ONE place that maps a token to the resolver behind it, so the
// renderer (comms.svelte.js `renderTemplate`) and the Templates editor's
// variable palette read the same list and cannot drift apart.
//
// TWO NAMESPACES, DELIBERATELY SEPARATE:
//   • IDENTITY tokens — {business}, {owner}, {etransfer}, {phone}, {website},
//     {review} — are facts about US. They resolve HERE and only here; a caller
//     cannot override one by passing a stray context key. That is the point: a
//     template that tells a customer where to send money must not be able to
//     have that address supplied by whichever screen happened to render it.
//   • CONTEXT tokens — {name}, {date}, {time}, {service}, {total} — are facts
//     about THEM, and come from the call site. Owned by comms.svelte.js.
//
// The two sets share one flat `{token}` syntax because that is what the editor,
// the previews and the operator already understand. They must stay disjoint:
// adding an identity token that collides with a context key would silently take
// that key away from every caller. Nothing here collides today.
//
// EVERY resolver below falls through to a compiled literal, so an identity
// token cannot render empty and leave a hole mid-sentence.
// ───────────────────────────────────────────────────────────────────────────

export const IDENTITY_TOKENS = Object.freeze([
  Object.freeze({ token: 'business',  fills: 'your business name',      resolve: businessName }),
  Object.freeze({ token: 'owner',     fills: 'your first name',         resolve: ownerFirstName }),
  Object.freeze({ token: 'etransfer', fills: 'your e-transfer address', resolve: etransferEmail }),
  Object.freeze({ token: 'phone',     fills: 'your business number',    resolve: phone }),
  Object.freeze({ token: 'website',   fills: 'your website',            resolve: website }),
  Object.freeze({ token: 'review',    fills: 'your Google review link', resolve: reviewUrl })
]);

/**
 * The identity map a renderer substitutes from — `{ business, owner, … }`.
 *
 * Reads `store.settings` through the resolvers, so calling this inside a
 * `$derived` re-runs the moment the owner saves a new name or address.
 *
 * A resolver that somehow yields nothing is OMITTED rather than written in as
 * an empty string. The token then survives into the message visibly, which is
 * a bug an operator can see and fix — where "E-transfer to  is easiest" is a
 * bug that only the customer notices, and only by being confused.
 */
export function identity() {
  const out = {};
  for (const t of IDENTITY_TOKENS) {
    let v;
    try { v = t.resolve(); } catch { v = null; }
    if (v != null && String(v).trim() !== '') out[t.token] = String(v);
  }
  return Object.freeze(out);
}

/**
 * The one-line payment instruction that three consumers still spell out by
 * hand (InvoiceDrill.svelte:276, JobDrill.svelte:69, legacy index.html:12399).
 * One sentence, one address, one place to change it.
 *
 * comms.svelte.js no longer needs it: its two money templates carry the same
 * sentence with an `{etransfer}` token in the address slot, so the operator can
 * still reword the sentence without ever retyping the address.
 */
export function paymentLine() {
  const to = etransferEmail();
  return to
    ? `E-transfer to ${to} is easiest. Cash or cheque work too.`
    : 'Cash or cheque work — reply here and I\'ll send payment details.';
}

/**
 * The document footer line: "example.ca · Business # …".
 * Drops either half cleanly when it is not set.
 */
export function documentFooter() {
  return [website(), businessNumber() ? `Business # ${businessNumber()}` : '']
    .filter(Boolean)
    .join(' · ');
}

/**
 * THE SEND GATE. Which customer-facing identity fields resolve to NOTHING
 * right now — worst first.
 *
 * This is the machine-readable form of "this workspace is not ready to send
 * anything to a customer". It differs from `tenantIdentityGaps()` in the one
 * way that matters at send time: gaps asks "has the operator answered this
 * question", blockers asks "would a document rendered THIS SECOND have a hole
 * in it". A field satisfied by derivation (signoff from ownerName) is a gap and
 * not a blocker; a field whose stored value is malformed is a blocker and not a
 * gap.
 *
 * NOT WIRED TO A SCREEN YET, deliberately, and the wiring is a decision rather
 * than a chore: the honest place for it is onboarding refusing to arm the
 * send/share buttons until it returns empty. Whoever wires it — the COVENANT
 * still holds. This gates the BUTTON, it does not send anything.
 *
 * @returns {ReadonlyArray<{key:string, severity:string, sees:string}>}
 */
export function identityBlockers() {
  const resolved = {
    name: businessName(),
    legalName: legalName(),
    tagline: tagline(),
    ownerName: ownerName(),
    ownerFirstName: ownerFirstName(),
    signoff: signoff(),
    phone: phone(),
    phoneE164: phoneE164(),
    email: email(),
    etransferEmail: etransferEmail(),
    website: website(),
    smsFromNumber: smsFromNumber(),
    businessNumber: businessNumber()
  };
  const out = [];
  for (const key of CUSTOMER_FACING_KEYS) {
    const v = resolved[key];
    if (v != null && String(v).trim() !== '') continue;
    const entry = TENANT_REQUIRED[key];
    out.push(Object.freeze({ key, severity: entry.severity, sees: entry.sees }));
  }
  out.sort((a, b) => IDENTITY_SEVERITY.indexOf(a.severity) - IDENTITY_SEVERITY.indexOf(b.severity));
  return Object.freeze(out);
}

// ───────────────────────────────────────────────────────────────────────────
// MANIFEST ADDENDUM — for the pass that gives these fields a settings UI
//
// WIRED. settings.svelte.js merges this array into SETTINGS_SPECS through its
// `promoteSpec()` pipeline, which swaps each `needsKind` placeholder for the
// real SETTING_KIND. Kept in THIS file (rather than moved there) so a field's
// spec sits beside the resolver and the compiled default it describes, and so
// a test can iterate it and assert every entry has a resolver above.
//
// THE `needsKind` CONTRACT. An entry declares `kind: 'text'` plus
// `needsKind: '<real kind>'` when the value it holds is NOT free text and the
// promotion has to install a stricter validator. The rule that makes it safe:
// the kind promotion picks must run THE SAME COERCER the resolver above runs.
// If the settings screen accepts a value `field()` rejects, the operator is
// shown a saved setting the documents do not honour — the one failure mode this
// whole layer exists to make impossible. `phoneE164`/`email`/`etransferEmail`/
// `latitude`/`longitude` take coercers exported from this file for exactly that
// reason; `website` is promoted to `host` and `timeZone` to `timezone` on the
// same grounds.
// ───────────────────────────────────────────────────────────────────────────

/** Where "Email" buttons compose — see emailTemplates.js composeTarget(). */
export const EMAIL_APP_OPTIONS = Object.freeze([
  Object.freeze({ value: 'auto', label: 'Automatic' }),
  Object.freeze({ value: 'gmail', label: 'Gmail (including Google Workspace)' }),
  Object.freeze({ value: 'mail-app', label: 'My mail app (Outlook, Apple Mail, phone)' })
]);

export const BUSINESS_SETTINGS_SPECS = Object.freeze([
  spec('name', 'Business name', 'The trading name customers see on invoices, quotes and texts.', 'text'),
  spec('legalName', 'Legal name', 'The registered name, if it differs from the trading name. Printed on the invoice letterhead.', 'text'),
  spec('brandColor', 'Brand colour', 'The colour of the buttons and your monogram on quotes and invoices customers open. A hex code, like #1A6FC4. Very light colours are deepened so the text on them stays readable.', 'text'),
  spec('tagline', 'Letterhead line', 'The one line under your name on a customer document.', 'text'),
  spec('ownerName', 'Your name', 'Printed as the contact on quotes and invoices.', 'text'),
  // Worked examples are fictional: +1 613 555 01xx is the NANP fiction block.
  spec('ownerFirstName', 'How you sign texts', 'The first name your texts use — “it’s Alex here”, “- Alex”.', 'text'),
  spec('phone', 'Business phone', 'Printed on quotes and invoices, written the way you want it to read.', 'text'),
  spec('phoneE164', 'Phone (to dial)', "Only if tap-to-call should ring a different number than the one above. Left blank, it's worked out from your phone.", 'text', { needsKind: 'phone' }),
  spec('email', 'Business email', 'Where customers reply — printed on your quotes and invoices.', 'text', { needsKind: 'email' }),
  spec('etransferEmail', 'E-transfer address', 'Where customers send money. Usually the same as your business email.', 'text', { needsKind: 'email' }),
  spec('website', 'Website', 'Printed in the footer of every customer document.', 'text'),
  spec('linkDomain', 'Your link address', 'Quote, invoice and booking links use this address, like my.yourbusiness.ca, instead of CrewDocket. It switches on once the address is connected.', 'text'),
  spec('serviceArea', 'Where you work', 'Towns you cover. Blank: your town.', 'text'),
  spec('about', 'About your business', 'A line or two about you.', 'text'),
  spec('city', 'Town', "Map links land in the right place, and the crew's weather forecast is for here.", 'text'),
  spec('region', 'Province', 'Spelled out, e.g. Ontario.', 'text'),
  spec('latitude', 'Forecast latitude', 'Only to pin the weather somewhere other than your town — it is worked out from the town otherwise.', 'text', { needsKind: 'geo' }),
  spec('longitude', 'Forecast longitude', 'The other half of that pin; set both or neither.', 'text', { needsKind: 'geo' }),
  spec('businessNumber', 'Business number', 'Your tax registration number, printed on invoices and quotes.', 'text'),
  spec('taxLabel', 'Tax name', 'What the tax line is called — HST, GST, Sales tax.', 'text'),
  spec('emailApp', 'Email opens in', 'Where the Email buttons write your message. Automatic uses Gmail on a computer when your business email is a Gmail address, and your own mail app everywhere else.', 'choice', {
    options: EMAIL_APP_OPTIONS,
    default: 'auto'
  }),
  spec('timeZone', 'Time zone', 'The zone your working day is in. Decides what the app calls "today" and "tomorrow" — so every crew phone agrees, wherever it happens to be.', 'text', {
    needsKind: 'timezone',
    options: TIME_ZONE_OPTIONS,
    affects: 'What counts as today, tomorrow and this week — once the day helpers read it. See the routing instruction on timeZone().',
    // The one entry here that is NOT identity. Nobody's invoice changes; the
    // calendar's idea of a day does, which is why its retro note is its own.
    retroNote: 'Changes which calendar day a future job or reminder lands on. Nothing already dated moves — a job stores its own date string.'
  })
]);

function spec(key, label, help, kind, extra = {}) {
  return Object.freeze({
    path: `business.${key}`,
    label,
    help,
    kind,
    min: null,
    max: null,
    default: BUSINESS_DEFAULTS[key],
    group: 'business',
    // Customer-facing: an unset value is an empty state the settings screen
    // prompts for, never a default. Derived from TENANT_REQUIRED's severity.
    customerFacing: CUSTOMER_FACING_KEYS.includes(key),
    // Identity, not arithmetic. The one field here that touches money —
    // `etransferEmail` — changes where a customer SENDS money, not how much
    // they owe, so no historical figure can move.
    sensitivity: 'ops',
    affects: 'Customer-facing documents and messages sent from now on.',
    frozenBy: null,
    retroRisk: 'none',
    retroNote: 'Text only. Documents already sent are unchanged; documents already stored keep whatever was rendered into them.',
    conflictsWith: null,
    ...extra
  });
}
