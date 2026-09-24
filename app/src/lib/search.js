// CWC Pro v2 — THE search engine.
//
// WHAT THIS REPLACES
// ------------------
// The command palette used to hand-roll its matching: a `score()` that did
// `===` / `startsWith` / `includes` on a handful of fields, applied per record
// on every keystroke. That answers "what's the client called Robertson" and
// nothing else. It could not answer the three questions the owner actually
// asks a search box:
//
//   "where's that job on Balsam St"      → address was never indexed on jobs
//   "what did we charge the Abernathys"  → no way to reach an invoice by the
//                                          customer's name + a time hint
//   "find the text where they gave us
//    the gate code"                      → message text was never searched
//
// So this module is a real index: every searchable string on every record,
// flattened once, weighted by field, ranked by a tier ladder with recency and
// live-work tie-breakers, with bounded typo tolerance and a query parser that
// understands kinds, money, phone numbers and months.
//
// PURITY / TESTABILITY
// --------------------
// No DOM, no runes. `buildSearchIndex(sources)` and `searchIndex(index, query)`
// are deterministic given their inputs (the only ambient read is today's date,
// and callers can pin it via `opts.today`). The one piece of module-level
// mutable state is `searchRecords`' single-entry index memo at the bottom of
// this file — a pure memo keyed on argument identity: it changes how fast an
// answer arrives, never which answer.
// Every scoring primitive is exported so it can be tested in isolation.
//
// The one non-trivial import is `phoneMatches` from comms.svelte.js. That is
// deliberate and required: the app must have exactly ONE law for "does this
// typed number match this stored number", and that law already lives there
// (Sam's book has phones in five different formats from legacy imports). It is
// a pure function; importing it costs this module a Svelte-flavoured module in
// its graph but buys us the guarantee that palette search and Comms search can
// never disagree about a phone number.
//
// WHERE THE COST GOES
// -------------------
// Building the index walks every record once and lowercases every field. That
// is the expensive half, and it happens ONCE PER DATA CHANGE — the caller owns
// it in a `$derived`, never in the keystroke path. Querying is a two-phase
// scan over the flattened docs:
//
//   phase 1  one `indexOf` per term against a single pre-joined blob per doc.
//            Kills ~all non-matching docs for the price of one string search.
//   phase 2  per-field tier scoring, only on survivors.
//
// Typo tolerance is a THIRD phase that only runs when phase 1+2 produced fewer
// than FUZZY_MIN hits — i.e. when you actually mistyped. When you typed the
// name correctly, edit distance is never computed at all, and when it does run
// it burns a fixed comparison budget and then stops. Exact/prefix/word-start
// always run over everything, so degrading fuzzy can never drop a real hit.

import { phoneMatches } from './comms.svelte.js';
import { todayISO, toDateString, daysSince, invoiceDue, displayCleaner } from './format.js';
import { isInvoicePaid, isJobDone } from './pay.js';

// ─── Tiers ────────────────────────────────────────────────────────────────
// The ladder the brief asks for: exact > prefix > word-start > fuzzy, with a
// mid-word substring band below word-start (a real signal — "balsam" inside
// "Balsamwood Ct" — but a weak one). Gaps are wide enough that a field weight
// can never promote a weaker tier past a stronger one on a stronger field:
// the lightest weight is 0.35, so the best possible INFIX hit (200) still
// loses to the worst possible WORD hit on a primary field (400 × 1.0).
export const SEARCH_TIERS = Object.freeze({
  EXACT: 1000,  // the whole field is the term
  PREFIX: 600,  // the field starts with the term
  WHOLE: 480,   // the term is a whole word inside the field
  WORD: 400,    // the term starts a word inside the field
  INFIX: 200,   // the term appears mid-word
  FUZZY: 90     // a token is within a bounded edit distance of the term
});

// Nudges. These are TIE-BREAKERS, not tiers, and the code enforces that: the
// whole stack is clamped to BONUS_CEILING × the doc's own match total before
// it is added (see scoreDoc). So a 1000-point exact hit can be nudged by up to
// 83, while a 150-point fuzzy guess can be nudged by 18 — a weak match can
// never be promoted past a strong one just because it is recent and unpaid.
// Before the clamp, a stale exact-name match lost to a fuzzy guess on an
// unpaid invoice, which is exactly backwards.
const BONUS_OPEN = 25;   // live work: unpaid invoice, upcoming job, open lead
const BONUS_DATE = 30;   // the record falls inside a month/year the query named
const BONUS_CEILING = 0.12;
const KIND_BIAS = Object.freeze({
  client: 8, job: 6, invoice: 5, quote: 4, lead: 4,
  thread: 3, message: 3, campaign: 1, batch: 1
});

// Every term after the first that a doc also satisfies. This is what makes
// multi-word search behave: "gate code" puts the text containing BOTH words
// above the one that merely contains "gate" in a stronger field, and it is
// large enough (300 > the 200-point gap between adjacent tiers) that coverage
// always beats a single better-placed word.
const COVERAGE_STEP = 300;

const DEFAULT_LIMIT = 30;
// Typo tolerance is a rescue, not a default. It runs only when the strict pass
// found nothing at all, or found nothing that matched at word level or better
// — i.e. when the operator plainly did not get what they typed. A query that
// lands a real hit never pays for edit distance.
const FUZZY_RESCUE_TIER = SEARCH_TIERS.WORD;
// Hard ceiling on edit-distance comparisons per query. A comparison is ~len²
// character ops on short tokens, so 6000 of them is a fraction of a frame even
// on the slowest phone Sam's crew carries.
const FUZZY_BUDGET = 6000;
// Per-doc ceiling on tokens offered to the fuzzy matcher, so one pathological
// record (a 2000-word note) can't eat the whole budget alone.
const FUZZY_TOKENS_PER_DOC = 32;

// ─── Text normalization ───────────────────────────────────────────────────
const RE_NON_ASCII = /[^\x00-\x7F]/;
const RE_COMBINING = /[\u0300-\u036f]/g;
const RE_WS = /\s+/g;
const RE_SPLIT = /[^a-z0-9]+/;
const RE_APOS = /['’]/g;

/**
 * Lowercase, de-accent, drop apostrophes, collapse whitespace. Other
 * punctuation is PRESERVED — a phone number has to survive as one token so the
 * phone matcher can see it, and "#1042" has to keep its shape long enough for
 * the parser to read it.
 *
 * Apostrophes go because they are never a search boundary and always a
 * nuisance: "O'Brien" has to be reachable from "obrien", and "where's that
 * job" has to reduce to the stopword "wheres" rather than surviving as a
 * literal term that matches nothing.
 */
export function normalizeText(s) {
  if (s == null) return '';
  let out = String(s);
  if (!out) return '';
  out = out.toLowerCase();
  // .normalize is the expensive call; skip it for the ~all-ASCII common case.
  if (RE_NON_ASCII.test(out)) out = out.normalize('NFD').replace(RE_COMBINING, '');
  if (out.indexOf("'") >= 0 || out.indexOf('’') >= 0) out = out.replace(RE_APOS, '');
  return out.replace(RE_WS, ' ').trim();
}

/* (`tokenize(s)` lived here — normalizeText + split on RE_SPLIT, documented
   as "used for fuzzy matching". It was exported and never imported, and it
   was never called inside this module either: the ranked scan works on whole
   normalized strings via rawMatch, and buildSearchIndex builds its own field
   text. A tokenizer nothing tokenizes with is a second, untested definition
   of what a search term IS. Deleted. RE_SPLIT itself stays — buildSearchIndex
   splits field text with it when it counts tokens.) */

const isWordChar = (code) =>
  (code >= 97 && code <= 122) || (code >= 48 && code <= 57);

/**
 * Tier for one already-normalized needle against one already-normalized
 * haystack. Exported through matchScore() for callers with raw strings.
 *
 * The word-start scan is deliberately not "first occurrence wins": in
 * "Balsamwood 12 Balsam St" the first hit for "balsam" is mid-word while a
 * real word-start hit sits later, and reporting INFIX there would bury the
 * street the operator was actually looking for. The scan is capped at 6
 * occurrences so a term that repeats 400 times in a note stays O(1)-ish.
 *
 * SHORT-TERM GUARD: at 1–2 characters the INFIX tier is disabled. Without it,
 * typing "a" returns every record in the business, ranked by noise.
 */
export function rawMatch(h, t) {
  if (!h || !t) return 0;
  if (h === t) return SEARCH_TIERS.EXACT;
  let i = h.indexOf(t);
  if (i < 0) return 0;
  const tl = t.length;
  const endsWord = (at) => {
    const after = at + tl;
    return after >= h.length || !isWordChar(h.charCodeAt(after));
  };
  // "balsam" against "Balsam St" is a cleaner hit than against "Balsamwood Ct":
  // both are prefixes, but only one is the whole first word.
  if (i === 0) return endsWord(0) ? SEARCH_TIERS.PREFIX : SEARCH_TIERS.PREFIX - 40;
  let guard = 0;
  while (i >= 0 && guard++ < 6) {
    if (!isWordChar(h.charCodeAt(i - 1))) {
      return endsWord(i) ? SEARCH_TIERS.WHOLE : SEARCH_TIERS.WORD;
    }
    i = h.indexOf(t, i + 1);
  }
  return tl <= 2 ? 0 : SEARCH_TIERS.INFIX;
}

/** Convenience wrapper for callers holding raw (unnormalized) strings. */
export function matchScore(text, term) {
  return rawMatch(normalizeText(text), normalizeText(term));
}

/**
 * Optimal-string-alignment (Damerau-Levenshtein with adjacent transposition)
 * distance between `a` and `b`, but ONLY if it is ≤ max. Returns -1 otherwise.
 *
 * Bounded on purpose: we never need to know that two words are 9 apart, only
 * whether they are within typo range, and bailing the moment a whole DP row
 * exceeds `max` turns the worst case from len² into "one or two rows".
 *
 * Transposition is included because it is the single most common real typo —
 * "Aberanthy" for "Abernathy" is distance 1 with it and 2 without, which is
 * the difference between finding the customer and not.
 */
export function editDistanceWithin(a, b, max) {
  if (a === b) return 0;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > max) return -1;
  if (la === 0) return lb <= max ? lb : -1;
  if (lb === 0) return la <= max ? la : -1;

  let two = null;                  // row i-2 (for the transposition step)
  let one = new Array(lb + 1);     // row i-1
  let cur = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) one[j] = j;

  for (let i = 1; i <= la; i++) {
    cur[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      let v = one[j] + 1;
      const del = cur[j - 1] + 1;    if (del < v) v = del;
      const sub = one[j - 1] + cost; if (sub < v) v = sub;
      if (two && i > 1 && j > 1 &&
          ca === b.charCodeAt(j - 2) &&
          a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) {
        const tr = two[j - 2] + 1;   if (tr < v) v = tr;
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return -1;
    const spare = two; two = one; one = cur; cur = spare || new Array(lb + 1);
  }
  const d = one[lb];
  return d <= max ? d : -1;
}

// ─── Query parsing ────────────────────────────────────────────────────────
// The parser's whole job is to pull STRUCTURE out of a typed phrase so the
// scan below can be both cheaper and smarter. Everything it extracts is
// optional; a bare name still parses to a single term and behaves like the
// old palette did, only better ranked.

const KIND_ALIASES = new Map(Object.entries({
  client: 'client', clients: 'client', customer: 'client', customers: 'client',
  job: 'job', jobs: 'job', booking: 'job', bookings: 'job',
  invoice: 'invoice', invoices: 'invoice', bill: 'invoice', bills: 'invoice',
  quote: 'quote', quotes: 'quote', estimate: 'quote', estimates: 'quote',
  lead: 'lead', leads: 'lead',
  text: 'thread', texts: 'thread', sms: 'thread', msg: 'thread',
  message: 'thread', messages: 'thread',
  campaign: 'campaign', campaigns: 'campaign', blast: 'campaign',
  batch: 'batch', batches: 'batch', contractor: 'batch'
}));
// 'thread' as a kind filter also admits individual message bubbles — when you
// type "text gate code" you want the bubble, not just the conversation.
const KIND_EXPANDS = { thread: ['thread', 'message'] };

const MONTHS = Object.freeze({
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7,
  sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10,
  dec: 11, december: 11
});
const SEASONS = Object.freeze({
  spring: [2, 3, 4], summer: [5, 6, 7],
  fall: [8, 9, 10], autumn: [8, 9, 10], winter: [11, 0, 1]
});

// Question scaffolding. Stripped ONLY when real terms survive — a search for
// the client literally named "The Bay" still works, because "the" is only
// dropped while "bay" remains.
const STOPWORDS = new Set([
  'a', 'an', 'and', 'the', 'of', 'for', 'to', 'at', 'in', 'on', 'or',
  'we', 'us', 'our', 'my', 'me', 'i', 'it', 'is', 'was', 'were', 'be', 'been',
  'they', 'them', 'their', 'there', 'you', 'your', 'he', 'she', 'him', 'her',
  'what', 'whats', 'who', 'whose', 'where', 'wheres', 'when', 'how', 'much',
  'did', 'do', 'does', 'find', 'show', 'search', 'get', 'that', 'this',
  'last', 'about', 'from', 'with', 'gave', 'give', 'said', 'told'
]);

// Strips decorative punctuation off each end of a typed token. `$` survives at
// the head (it means "amount") and `+` survives (a pasted +1 phone number);
// `#` is deliberately NOT kept, so "#1042" arrives as the term "1042" and hits
// the invoice's indexed number exactly.
const RE_TRIM = /^[^a-z0-9$+]+|[^a-z0-9]+$/g;
const RE_DIGITS = /\D/g;
const RE_ALLNUM = /^\d+$/;
const RE_HASDIGIT = /\d/;

/**
 * Turn a typed string into a query plan.
 *
 * @returns {{
 *   raw: string, terms: Array<object>, kinds: Set<string>|null,
 *   months: Set<number>|null, year: number|null, fuzzyable: boolean
 * }}
 *
 * Term shape: { text, digits, number, amountOnly, alt, fuzzy, maxDist, short }
 *
 * DECISIONS WORTH KNOWING
 * • A month or season word is a HARD filter on records that carry a date, and
 *   a no-op on records that don't (a client card has no date to contradict) —
 *   so "abernathy spring" narrows the jobs and invoices without hiding the
 *   customer. It only engages when something else is being searched for,
 *   because a bare "may" or "march" is far more likely to be a name.
 * • A 4-digit year is a SOFT boost and stays in the term list, because in this
 *   business "2024" is at least as likely to be an invoice number as a year.
 * • A trailing "s" gets a singular alternate at 0.9× tier, so "the Abernathys"
 *   reaches the Abernathy record without paying for edit distance.
 * • "$500" searches amounts only. Bare "500" searches text AND amounts.
 */
export function parseQuery(raw, opts = {}) {
  const norm = normalizeText(raw);
  const plan = {
    raw: String(raw ?? ''), terms: [], kinds: null,
    months: null, year: null, fuzzyable: false
  };
  if (!norm) return plan;

  let toks = norm.split(' ')
    .map(t => t.replace(RE_TRIM, ''))
    .filter(Boolean);
  if (!toks.length) return plan;

  // 1. Date words. Collected first, applied only if terms survive.
  const months = new Set();
  let year = null;
  const kept = [];
  for (const t of toks) {
    if (Object.prototype.hasOwnProperty.call(MONTHS, t)) { months.add(MONTHS[t]); continue; }
    if (Object.prototype.hasOwnProperty.call(SEASONS, t)) { for (const m of SEASONS[t]) months.add(m); continue; }
    if (/^(19|20)\d{2}$/.test(t)) { year = Number(t); kept.push(t); continue; }
    kept.push(t);
  }
  // A date word only *filters* when there is something else to find. Otherwise
  // put it back as a plain term so "april" can still reach a client named April.
  if (months.size && kept.some(t => !STOPWORDS.has(t))) {
    plan.months = months;
    toks = kept;
  } else if (months.size) {
    // fall through with the original tokens — no date semantics
  } else {
    toks = kept;
  }
  plan.year = year;

  // 2. Stopwords — dropped only while real terms remain.
  const meaty = toks.filter(t => !STOPWORDS.has(t));
  if (meaty.length) toks = meaty;

  // 3. Kind filter — a leading or trailing kind word, only when something else
  //    remains to search for. This runs AFTER stopword removal on purpose: in
  //    "where's that job on balsam st" the kind word is buried in the middle
  //    until the question scaffolding comes off, and then it is the first
  //    token and the query becomes a scoped street search.
  if (toks.length >= 2) {
    for (const end of [0, toks.length - 1]) {
      const k = KIND_ALIASES.get(toks[end]);
      if (!k) continue;
      plan.kinds = new Set(KIND_EXPANDS[k] || [k]);
      toks = toks.slice(0, end).concat(toks.slice(end + 1));
      break;
    }
  }
  if (opts.kinds) {
    // Caller-supplied restriction intersects with (or replaces) the typed one.
    const forced = new Set(opts.kinds);
    plan.kinds = plan.kinds
      ? new Set([...plan.kinds].filter(k => forced.has(k)))
      : forced;
  }

  // 4. Build terms.
  const seen = new Set();
  for (const t of toks) {
    if (seen.has(t)) continue;
    seen.add(t);
    const amountOnly = t.startsWith('$');
    const body = amountOnly ? t.slice(1).replace(/,/g, '') : t;
    if (!body) continue;
    const digits = body.replace(RE_DIGITS, '');
    const numeric = RE_ALLNUM.test(body.replace(/,/g, '')) || (amountOnly && RE_ALLNUM.test(body.replace(/\./g, '')));
    const number = numeric ? Number(body.replace(/,/g, '')) : null;
    const len = body.length;
    const fuzzy = len >= 4 && !numeric;
    const term = {
      text: body,
      digits: digits.length >= 3 ? digits : '',
      number: Number.isFinite(number) ? number : null,
      amountOnly,
      // Plural fallback: "abernathys" → "abernathy", "boxes" → "box".
      alt: (!numeric && len >= 5 && body.endsWith('s'))
        ? (body.endsWith('es') && len >= 6 ? body.slice(0, -2) : body.slice(0, -1))
        : null,
      fuzzy,
      maxDist: len >= 7 ? 2 : 1,
      short: len <= 2
    };
    plan.terms.push(term);
    if (fuzzy) plan.fuzzyable = true;
    if (plan.terms.length >= 8) break; // nobody types nine meaningful words
  }
  return plan;
}

// ─── Index construction ───────────────────────────────────────────────────

/** One indexed field. `long` marks the fields worth quoting back at the user. */
function field(label, text, w, o = {}) {
  const raw = text == null ? '' : String(text);
  if (!raw.trim()) return null;
  return {
    label,
    raw,
    norm: normalizeText(raw),
    w,
    phone: !!o.phone,
    long: !!o.long
  };
}

function pushDoc(out, spec) {
  const fields = spec.fields.filter(Boolean);
  if (!fields.length) return;
  // The phase-1 blob. One string per doc, one indexOf per term to reject it.
  let blob = '';
  let digits = '';
  for (const f of fields) {
    blob += f.norm + '\n';
    if (f.phone) digits += f.norm.replace(RE_DIGITS, '') + ' ';
  }
  const dateISO = spec.date ? toDateString(spec.date) : '';
  let month = -1, year = -1;
  if (dateISO.length >= 7) {
    year = Number(dateISO.slice(0, 4));
    month = Number(dateISO.slice(5, 7)) - 1;
  }
  out.push({
    key: spec.key,
    kind: spec.kind,
    ref: spec.ref,
    fields,
    blob,
    digits,
    dateISO,
    month,
    year,
    amount: Number.isFinite(spec.amount) ? spec.amount : null,
    open: !!spec.open,
    recency: recencyBonus(dateISO),
    bias: KIND_BIAS[spec.kind] || 0,
    tokens: null // built lazily, only if the fuzzy phase ever reaches this doc
  });
}

// Live work first, then a decaying tail. Absolute value, so a job booked for
// next Tuesday ranks like one done last Tuesday — both are "current".
function recencyBonus(dateISO) {
  if (!dateISO) return 0;
  const a = Math.abs(daysSince(dateISO));
  if (!Number.isFinite(a)) return 0;
  if (a <= 14) return 20;
  if (a <= 60) return 14;
  if (a <= 180) return 8;
  if (a <= 400) return 3;
  return 0;
}

const joinList = (v) => Array.isArray(v) ? v.filter(Boolean).join(' · ') : '';

/* (`EMPTY_INDEX` — a frozen { docs: [], built: 0, counts: {} } — lived here.
   Exported, never imported, never used internally: buildSearchIndex({}) is
   the honest empty index and it is one call away, whereas a hand-written
   constant of the index SHAPE is a second declaration of that shape, free to
   go stale the moment a field is added. Deleted.) */

/**
 * Flatten every searchable record into ranked-scan-ready docs.
 *
 * CALLERS OWN SCOPING. This function indexes exactly what it is handed — pass
 * the role-scoped arrays (scopedJobs/scopedClients/…) and a cleaner can never
 * reach a record they aren't allowed to see, because it was never indexed.
 * Pass `[]` for a collection the viewer has no business searching.
 *
 * @param {object} sources
 *   clients, jobs, invoices, quotes, leads, threads, campaigns, batches — arrays
 *   messages      — raw message docs for the OPEN thread (see note below)
 *   messageThread — { id, name } naming context for those messages
 *   today         — ISO date override, for tests
 */
export function buildSearchIndex(sources = {}) {
  const {
    clients = [], jobs = [], invoices = [], quotes = [], leads = [],
    threads = [], messages = [], campaigns = [], batches = [],
    messageThread = null
  } = sources;
  const today = sources.today || todayISO();

  const docs = [];
  const clientById = new Map();
  for (const c of clients) if (c && c.id != null) clientById.set(c.id, c);

  // Cross-record liveness, computed in one pass so the "open" tie-breaker on a
  // CLIENT can mean "this customer has something live", not just "exists".
  const liveClients = new Set();
  for (const j of jobs) {
    if (j?.clientId == null) continue;
    if (String(j.date || '') >= today && !isJobDone(j)) liveClients.add(j.clientId);
  }
  for (const i of invoices) {
    if (i?.clientId == null) continue;
    if (!isInvoicePaid(i)) liveClients.add(i.clientId);
  }

  // ── Clients ──
  for (const c of clients) {
    if (!c || c.id == null) continue;
    const knowledge = [joinList(c.access), joinList(c.pets)].filter(Boolean).join(' · ');
    pushDoc(docs, {
      key: 'c:' + c.id, kind: 'client', ref: c,
      date: c.lastEditedAt || c.createdAt || '',
      open: liveClients.has(c.id),
      fields: [
        field('name', c.name, 1.0),
        field('address', c.address, 0.9, { long: true }),
        field('phone', c.phone, 0.85, { phone: true }),
        field('email', c.email, 0.7),
        field('tag', joinList(c.tags), 0.65),
        field('service', c.service, 0.55),
        // The durable knowledge the conversation brain scraped off texts —
        // gate codes, dog warnings, "key under the mat". This is the field
        // that answers "where's the gate code" AFTER the text has scrolled
        // out of the thread preview.
        field('access', knowledge, 0.6, { long: true }),
        field('note', c.notes, 0.45, { long: true })
      ]
    });
  }

  // ── Jobs ──
  // Address is weighted almost as high as the customer name: "where's that job
  // on Balsam St" is a location question, and half the time Sam does not
  // remember whose house it is.
  for (const j of jobs) {
    if (!j || j.id == null) continue;
    const c = clientById.get(j.clientId);
    const addr = String(j.address || c?.address || '').trim();
    const notes = [j.notes, j.completionNotes].filter(Boolean).join(' · ');
    pushDoc(docs, {
      key: 'j:' + j.id, kind: 'job', ref: j,
      date: j.date || '',
      amount: Number(j.total) || null,
      open: String(j.date || '') >= today && !isJobDone(j),
      fields: [
        field('address', addr, 0.95, { long: true }),
        field('client', c?.name || j.clientName, 0.9),
        field('service', j.service, 0.7),
        field('crew', displayCleaner(j.cleaner), 0.6),
        field('date', j.date, 0.35),
        field('note', notes, 0.45, { long: true })
      ]
    });
  }

  // ── Invoices ──
  for (const inv of invoices) {
    if (!inv || inv.id == null) continue;
    const c = clientById.get(inv.clientId);
    const num = String(inv.num ?? inv.id);
    const paid = isInvoicePaid(inv);
    pushDoc(docs, {
      key: 'i:' + inv.id, kind: 'invoice', ref: inv,
      date: inv.date || inv.createdAt || '',
      amount: invoiceDue(inv),
      open: !paid,
      fields: [
        field('number', num, 1.0),
        field('client', c?.name || inv.billToName, 0.8),
        field('address', inv.billToAddress || c?.address, 0.65, { long: true }),
        field('service', inv.service, 0.6),
        field('status', paid ? 'paid' : 'unpaid open owing', 0.5),
        field('note', inv.notes, 0.45, { long: true })
      ]
    });
  }

  // ── Quotes ──
  for (const q of quotes) {
    if (!q) continue;
    const id = q.num ?? q.id;
    if (id == null) continue;
    const c = clientById.get(q.clientId);
    const status = String(q.status || 'draft').toLowerCase();
    pushDoc(docs, {
      key: 'q:' + id, kind: 'quote', ref: q,
      date: q.date || q.createdAt || '',
      amount: Number(q.grand ?? q.totalOverride ?? q.total) || null,
      open: status === 'draft' || status === 'sent' || status === 'quoted',
      fields: [
        field('number', String(id), 1.0),
        field('client', q.clientName || q.contactName || c?.name, 0.85),
        field('title', q.title || q.service, 0.7),
        field('address', q.contactAddress || q.clientAddress || c?.address, 0.65, { long: true }),
        field('status', status, 0.5),
        field('note', q.notes, 0.45, { long: true })
      ]
    });
  }

  // ── Leads ──
  for (const l of leads) {
    if (!l || l.id == null) continue;
    const status = String(l.status || 'new').toLowerCase();
    pushDoc(docs, {
      key: 'l:' + l.id, kind: 'lead', ref: l,
      date: l.lastContacted || l.createdAt || '',
      amount: Number(l.total) || null,
      open: status !== 'won' && status !== 'lost' && status !== 'booked',
      fields: [
        field('name', l.name, 1.0),
        field('address', l.address, 0.85, { long: true }),
        field('phone', l.phone, 0.85, { phone: true }),
        field('email', l.email, 0.7),
        field('service', l.service, 0.6),
        field('status', status, 0.5),
        field('source', l.source || l.sourceForm, 0.4),
        // The lead's own words off the website form — this is where "we need
        // the eaves done before the party" actually lives.
        field('message', l.notes, 0.5, { long: true })
      ]
    });
  }

  // ── Message threads ──
  // WHAT IS AND ISN'T HERE. `thread.lastMsgPreview` is the only message text
  // that exists client-side for every conversation; full bodies live in a
  // Firestore subcollection that is only subscribed for the OPEN thread. So
  // thread search covers the most recent line of every conversation plus every
  // bubble of the one you have open, and the durable version of anything
  // important is on the client record's `access` field above (the brain writes
  // it there precisely so it outlives the preview). A full historical message
  // index needs a server-side search or a mirrored index doc — see the module
  // README note in the palette.
  for (const t of threads) {
    if (!t || t.id == null) continue;
    const unread = Number(t.unread?.any) || 0;
    pushDoc(docs, {
      key: 't:' + t.id, kind: 'thread', ref: t,
      date: t.lastMsgAt || '',
      open: unread > 0,
      fields: [
        field('name', t.matchedName, 0.9),
        field('phone', t.phone, 0.85, { phone: true }),
        field('text', t.lastMsgPreview, 0.6, { long: true })
      ]
    });
  }

  // Internal notes (direction 'note') are indexed alongside real bubbles on
  // purpose — "what did I write down about the Abernathys" is the same
  // question as "what did they text me", and both live in this subcollection.
  for (const m of messages) {
    if (!m || m.id == null) continue;
    pushDoc(docs, {
      key: 'm:' + m.id, kind: 'message', ref: { ...m, _thread: messageThread || null },
      date: m.ts || '',
      open: false,
      fields: [
        field('text', m.body, 0.7, { long: true }),
        field('name', messageThread?.name, 0.5)
      ]
    });
  }

  // ── Campaigns / contractor batches ──
  for (const c of campaigns) {
    if (!c || c.id == null) continue;
    pushDoc(docs, {
      key: 'cmp:' + c.id, kind: 'campaign', ref: c,
      date: c.sentAt || c.createdAt || '',
      open: String(c.status || '') === 'draft',
      fields: [
        field('name', c.name, 1.0),
        field('audience', c.audienceLabel, 0.6),
        field('text', c.body, 0.45, { long: true }),
        field('status', c.status, 0.4)
      ]
    });
  }
  for (const b of batches) {
    if (!b || b.id == null) continue;
    pushDoc(docs, {
      key: 'b:' + b.id, kind: 'batch', ref: b,
      date: b.date || b.createdAt || '',
      open: String(b.status || 'open') === 'open',
      fields: [
        field('name', b.label, 1.0),
        field('contractor', b.contractorId, 0.7),
        field('status', b.status, 0.4),
        field('note', b.notes, 0.45, { long: true })
      ]
    });
  }

  const counts = {};
  for (const d of docs) counts[d.kind] = (counts[d.kind] || 0) + 1;
  return { docs, built: docs.length, counts, today };
}

// ─── Scanning ─────────────────────────────────────────────────────────────

/** Phone tier: delegates the "do these numbers match" question to comms. */
function phoneTier(fieldNorm, term) {
  const t = term.digits || term.text;
  if (!phoneMatches(fieldNorm, t)) return 0;
  const s = fieldNorm.replace(RE_DIGITS, '');
  const q = String(t).replace(RE_DIGITS, '');
  if (!q) return 0;
  if (s === q) return SEARCH_TIERS.EXACT;
  // A 10-digit query against an 11-digit stored number (the leading 1) is an
  // exact match by any human standard.
  if (s.endsWith(q) && s.length - q.length <= 1) return SEARCH_TIERS.EXACT;
  // People remember the tail of a number ("ends in 0331"), so a suffix hit
  // outranks a middle one.
  if (s.endsWith(q)) return SEARCH_TIERS.PREFIX;
  if (s.startsWith(q)) return SEARCH_TIERS.PREFIX;
  return SEARCH_TIERS.WORD;
}

/** Amount tier — "$1,200" or a bare "1200" against a document total. */
function amountTier(amount, n) {
  if (amount == null || n == null || n < 20) return 0;
  const a = Math.round(amount);
  if (a === Math.round(n)) return SEARCH_TIERS.EXACT * 0.9;
  const tol = Math.max(1, n * 0.02);
  if (Math.abs(amount - n) <= tol) return SEARCH_TIERS.WORD * 0.9;
  return 0;
}

/**
 * Distinct tokens for the fuzzy matcher, each carrying the BEST field weight
 * it appears under. Built lazily and cached on the doc, because the fuzzy
 * phase reaches only a small slice of the index and only on rescue queries.
 *
 * Carrying the weight matters: without it a typo'd surname scored the same
 * whether it hit a customer's name or the third word of a job note, so
 * "abernthy" surfaced a random message before the actual Abernathy record.
 */
function docTokens(d) {
  if (d.tokens) return d.tokens;
  const byTok = new Map();
  for (const f of d.fields) {
    if (f.phone) continue;
    for (const tk of f.norm.split(RE_SPLIT)) {
      if (tk.length < 3) continue;
      const prev = byTok.get(tk);
      if (prev === undefined || f.w > prev) byTok.set(tk, f.w);
      if (byTok.size >= FUZZY_TOKENS_PER_DOC) break;
    }
    if (byTok.size >= FUZZY_TOKENS_PER_DOC) break;
  }
  d.tokens = Array.from(byTok, ([tk, w]) => ({ tk, w }));
  return d.tokens;
}

/**
 * Phase 1. One indexOf per term against the pre-joined blob (plus the digit
 * blob for phone-shaped terms, plus an amount probe for numeric terms).
 *
 * OR semantics — one satisfiable term is enough to survive into scoring.
 *
 * This is not laziness, it is the difference between a search box and a
 * riddle. Under the AND reading this started with, "where's that job on Balsam
 * St" and "what did we charge the Abernathys last spring" both returned
 * exactly nothing, because "job" and "charge" appear on no record in the
 * business. Requiring every word means the operator has to guess which of
 * their own words the index happens to know. Instead every word is optional
 * and COVERAGE_STEP pays for each extra one a doc does satisfy, so the record
 * matching the most of what you said still lands on top — and the one matching
 * only some of it is still reachable instead of silently absent.
 */
function couldMatch(d, plan) {
  for (const term of plan.terms) {
    if (term.amountOnly) {
      if (amountTier(d.amount, term.number)) return true;
      continue;
    }
    if (d.blob.includes(term.text)) return true;
    if (term.alt && d.blob.includes(term.alt)) return true;
    if (term.digits && d.digits.includes(term.digits)) return true;
    if (term.number != null && amountTier(d.amount, term.number)) return true;
  }
  return false;
}

/**
 * Phase 2/3. Full per-field tier scoring for one doc. Returns null when NO
 * term matched, or when the date filter rejects the doc.
 *
 * `budget` is a one-slot array so the fuzzy allowance is shared across the
 * whole scan rather than reset per doc.
 */
function scoreDoc(d, plan, allowFuzzy, budget) {
  // Date filter — hard on dated records, transparent to undated ones. A client
  // card has no date to contradict "last spring", so it is never hidden by it;
  // the jobs and invoices under that client are.
  let dateHit = false;
  if (plan.months && d.month >= 0) {
    if (!plan.months.has(d.month)) return null;
    dateHit = true;
  }
  if (plan.year != null && d.year === plan.year) dateHit = true;

  let total = 0;
  let matched = 0;
  let why = null;

  for (const term of plan.terms) {
    let best = 0;
    let bestField = null;

    if (!term.amountOnly) {
      for (const f of d.fields) {
        let s;
        if (f.phone) {
          // Only a term carrying digits is worth asking the phone matcher
          // about; "jane" against a phone field is pure waste.
          s = RE_HASDIGIT.test(term.text) ? phoneTier(f.norm, term) * f.w : 0;
        } else {
          s = rawMatch(f.norm, term.text) * f.w;
          if (!s && term.alt) s = rawMatch(f.norm, term.alt) * f.w * 0.9;
          // A 1–2 character term is only allowed to match at word boundaries
          // (rawMatch already suppresses INFIX for it) — this keeps "st" from
          // lighting up every record containing the letters s and t.
        }
        if (s > best) { best = s; bestField = f; }
      }
    }

    if (!best && term.number != null) {
      const s = amountTier(d.amount, term.number);
      if (s) { best = s; bestField = null; }
    }

    if (!best && allowFuzzy && term.fuzzy && budget[0] > 0) {
      const toks = docTokens(d);
      let bestFz = 0;
      for (let ti = 0; ti < toks.length; ti++) {
        if (budget[0] <= 0) break;
        const { tk, w } = toks[ti];
        // Cheap pre-filters before paying for DP: same first letter, and a
        // length within the distance bound. Both are standard, and the
        // first-letter guard is what stops a 3-letter typo from matching half
        // the book — it is a deliberate trade, documented so nobody "fixes" it.
        if (tk.charCodeAt(0) !== term.text.charCodeAt(0)) continue;
        if (Math.abs(tk.length - term.text.length) > term.maxDist) continue;
        budget[0]--;
        const dist = editDistanceWithin(tk, term.text, term.maxDist);
        if (dist < 0) continue;
        // Weighted like every other tier — a typo'd surname on the name field
        // has to beat the same typo landing in the middle of a note.
        const s = Math.max(SEARCH_TIERS.FUZZY - (dist - 1) * 20, 40) * w;
        if (s > bestFz) bestFz = s;
      }
      if (bestFz > 0) { best = bestFz; bestField = null; }
    }

    if (!best) continue;   // OR semantics — an unmatched word costs nothing
    matched++;
    total += best;

    // The "why" line quotes the record back at the operator, but only from a
    // field worth quoting: a note, an address, a text body, a scraped gate
    // code. A hit on the name needs no explanation — the label already is it.
    if (bestField?.long && (!why || best > why.score)) {
      why = { score: best, field: bestField };
    }
  }

  if (!matched) return null;
  // Coverage: every word past the first that this record also answered.
  if (matched > 1) total += COVERAGE_STEP * (matched - 1);

  // Tie-breakers, clamped to a fraction of what the match itself earned.
  let bonus = d.bias + d.recency;
  if (d.open) bonus += BONUS_OPEN;
  if (dateHit) bonus += BONUS_DATE;
  total += Math.min(bonus, total * BONUS_CEILING);

  return {
    key: d.key,
    kind: d.kind,
    ref: d.ref,
    score: total,
    matched,
    terms: plan.terms.length,
    // The FIELD, not the rendered snippet. Windowing and highlight-splitting a
    // string is the single most expensive thing per hit, and a query on a
    // common street can match thousands of records of which thirty are ever
    // shown — so snippets are materialized after the sort, in searchIndex.
    _why: why ? why.field : null,
    why: null
  };
}

// ─── "Why" snippets ───────────────────────────────────────────────────────
const SNIPPET_WIDTH = 96;

/**
 * A window of the matched field with the query terms marked, returned as
 * render-ready PARTS rather than HTML — the caller renders spans, so nothing
 * from a customer's note can ever be injected as markup.
 *
 * OFFSETS COME FROM `raw.toLowerCase()`, NOT from `f.norm`. The normalized
 * copy has had diacritics decomposed away and runs of whitespace collapsed, so
 * its character indices do not line up with the original string — slicing the
 * original at a normalized index would cut words in half and mis-place every
 * highlight. Lowercasing alone is length-preserving for everything this app
 * stores. The cost is that an accented match won't get a highlight band; the
 * snippet still renders, anchored at the start of the field.
 *
 * @returns {{ label: string, text: string, parts: Array<{t: string, hit: boolean}> }}
 */
function buildWhy(f, plan) {
  const raw = f.raw;
  const low = raw.toLowerCase();
  // Anchor on the earliest term occurrence so the window contains the reason.
  let at = -1;
  for (const term of plan.terms) {
    const i = low.indexOf(term.text);
    if (i >= 0 && (at < 0 || i < at)) at = i;
    if (term.alt) {
      const j = low.indexOf(term.alt);
      if (j >= 0 && (at < 0 || j < at)) at = j;
    }
  }
  if (at < 0) at = 0;

  let start = 0, end = raw.length;
  if (raw.length > SNIPPET_WIDTH) {
    start = Math.max(0, at - Math.floor(SNIPPET_WIDTH / 3));
    // Don't cut a word in half at the left edge.
    if (start > 0) {
      const sp = raw.indexOf(' ', start);
      if (sp >= 0 && sp - start < 14) start = sp + 1;
    }
    end = Math.min(raw.length, start + SNIPPET_WIDTH);
    if (end < raw.length) {
      const sp = raw.lastIndexOf(' ', end);
      if (sp > start + 20) end = sp;
    }
  }

  const slice = raw.slice(start, end);
  const sliceLow = low.slice(start, end);
  const marks = [];
  for (const term of plan.terms) {
    for (const needle of [term.text, term.alt]) {
      if (!needle || needle.length < 2) continue;
      let i = sliceLow.indexOf(needle);
      let guard = 0;
      while (i >= 0 && guard++ < 4) {
        marks.push([i, i + needle.length]);
        i = sliceLow.indexOf(needle, i + needle.length);
      }
    }
  }
  marks.sort((a, b) => a[0] - b[0]);

  const parts = [];
  let cursor = 0;
  for (const [a, b] of marks) {
    if (a < cursor) continue;
    if (a > cursor) parts.push({ t: slice.slice(cursor, a), hit: false });
    parts.push({ t: slice.slice(a, b), hit: true });
    cursor = b;
  }
  if (cursor < slice.length) parts.push({ t: slice.slice(cursor), hit: false });
  if (start > 0) parts.unshift({ t: '…', hit: false });
  if (end < raw.length) parts.push({ t: '…', hit: false });

  return { label: f.label, text: slice, parts };
}

// ─── The entry point ──────────────────────────────────────────────────────

/**
 * Run a query against a built index.
 *
 * @param {object} index  from buildSearchIndex
 * @param {string} raw    what the operator typed
 * @param {object} [opts] { limit, kinds, parsed }
 * @returns {{ hits: Array, parsed: object, scanned: number, fuzzy: boolean }}
 *   hits: [{ key, kind, ref, score, why }] — highest first, capped at `limit`.
 *
 * The caller turns `ref` into a row. This module deliberately renders nothing
 * and knows nothing about drills, routes or money formatting.
 */
export function searchIndex(index, raw, opts = {}) {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const plan = opts.parsed || parseQuery(raw, { kinds: opts.kinds });
  const out = { hits: [], parsed: plan, scanned: 0, fuzzy: false };
  const docs = index?.docs;
  if (!docs || !docs.length || !plan.terms.length) return out;

  const kinds = plan.kinds;
  const budget = [FUZZY_BUDGET];
  const hits = [];
  let bestStrict = 0;

  for (let i = 0; i < docs.length; i++) {
    const d = docs[i];
    if (kinds && !kinds.has(d.kind)) continue;
    out.scanned++;
    if (!couldMatch(d, plan)) continue;
    const r = scoreDoc(d, plan, false, budget);
    if (r) { hits.push(r); if (r.score > bestStrict) bestStrict = r.score; }
  }

  // Phase 3 — typo tolerance. It runs only when the strict pass found nothing,
  // or found nothing that matched at word level or better: if you got a real
  // hit, you spelled it right and edit distance has nothing to add. That gate
  // is what keeps the common keystroke free — the earlier "fewer than N hits"
  // rule fired a full fuzzy pass on perfectly good 4-result queries.
  //
  // The misses are RE-SCANNED rather than collected during the strict pass.
  // Collecting them would mean pushing several thousand references into an
  // array on every keystroke to serve a branch that almost never runs;
  // re-walking the list costs nothing in the common case (branch skipped) and
  // one extra pass in the rare one.
  if (plan.fuzzyable && bestStrict < FUZZY_RESCUE_TIER) {
    out.fuzzy = true;
    const seen = hits.length ? new Set(hits.map(h => h.key)) : null;
    for (let i = 0; i < docs.length; i++) {
      if (budget[0] <= 0) break;
      const d = docs[i];
      if (kinds && !kinds.has(d.kind)) continue;
      if (seen?.has(d.key)) continue;
      const r = scoreDoc(d, plan, true, budget);
      if (r) hits.push(r);
    }
  }

  hits.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  out.total = hits.length;
  const top = hits.length > limit ? hits.slice(0, limit) : hits;
  for (let i = 0; i < top.length; i++) {
    if (top[i]._why) top[i].why = buildWhy(top[i]._why, plan);
  }
  out.hits = top;
  return out;
}

// ─── The list-route entry point ───────────────────────────────────────────

/** Doc kind → the `buildSearchIndex` source key that produces it. */
const KIND_SOURCE = Object.freeze({
  client: 'clients', job: 'jobs', invoice: 'invoices',
  quote: 'quotes', lead: 'leads', thread: 'threads',
  campaign: 'campaigns', batch: 'batches'
});
/** Plural source key → doc kind, so a caller may pass either spelling. */
const SOURCE_KIND = Object.freeze(
  Object.fromEntries(Object.entries(KIND_SOURCE).map(([k, v]) => [v, k]))
);

// ONE-ENTRY MEMO. A list route re-runs its filter on every keystroke, and
// rebuilding the index per keystroke would flatten the whole collection each
// time. The rows array identity is the cache key: Svelte hands the same array
// back until the store actually changes, so the index is built once per data
// change and reused for the whole typing burst. One entry, not a Map, because
// exactly one list route is on screen at a time — a Map would pin every
// collection the session ever searched in memory for no benefit.
let memoKind = null;
let memoRows = null;
let memoClients = null;
let memoIndex = null;

/**
 * Search ONE collection the way the command palette searches all of them.
 *
 * The five list routes each hand-rolled `.toLowerCase().includes()` over three
 * or four fields, so the same typed word reached different records depending
 * on which page you were standing on, and none of them knew about tiers,
 * plural fallbacks, typo rescue, amounts or month words. This routes them all
 * through the one engine.
 *
 * FILTER, NOT RANK. The caller keeps its own sort — a dispatch board is
 * chronological and must stay chronological while you type. So this returns
 * the caller's rows in the caller's order, minus the ones that did not match;
 * it never reorders by score.
 *
 * MEMBERSHIP IS BY IDENTITY, not by `id`. `buildSearchIndex` stores the row
 * object itself as `ref`, and quotes are keyed by `num ?? id` — an id-based
 * set would mis-associate a quote whose number differs from its id.
 *
 * PASS `clients` FOR ANY KIND THAT BORROWS FROM ONE. A job, invoice, quote or
 * lead is searchable by its CUSTOMER's name and address, and `buildSearchIndex`
 * resolves those through the client book — hand it none and "abernathy" stops
 * finding the Abernathy job, which is the single most common thing anyone types
 * into these boxes. The client rows are indexed as their own docs too; the kind
 * filter keeps them out of the answer.
 *
 * @param {string} kind  doc kind ('job') or source key ('jobs')
 * @param {Array}  rows  the rows to search, in the caller's order
 * @param {string} term  what the operator typed
 * @param {object} [opts] { clients, today } — the client book to resolve names
 *                        and addresses through; a pinned date, for tests
 * @returns {Array} the subset of `rows` that matched, in the same order
 */
export function searchRecords(kind, rows, term, opts = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const text = String(term ?? '').trim();
  if (!text || list.length === 0) return list;

  const docKind = SOURCE_KIND[kind] || kind;
  const sourceKey = KIND_SOURCE[docKind];
  // An unknown kind must not silently return everything as if it had matched:
  // hand the rows back untouched and let the caller's own filters stand.
  if (!sourceKey) return list;

  const book = Array.isArray(opts.clients) ? opts.clients : null;
  const sources = book && sourceKey !== 'clients'
    ? { [sourceKey]: list, clients: book }
    : { [sourceKey]: list };

  // A pinned date is a test call: build fresh and leave the memo alone, so a
  // test can never poison the index the live route is about to reuse.
  let index;
  if (opts.today) {
    index = buildSearchIndex({ ...sources, today: opts.today });
  } else {
    if (memoKind !== docKind || memoRows !== list || memoClients !== book) {
      memoIndex = buildSearchIndex(sources);
      memoKind = docKind;
      memoRows = list;
      memoClients = book;
    }
    index = memoIndex;
  }

  // The route already scopes to one kind, so a kind word the operator typed
  // ("smith job" on the clients list) must not be able to intersect the scope
  // down to nothing — it is dropped from the terms by parseQuery and the
  // route's own kind is the final word.
  const plan = parseQuery(text);
  plan.kinds = new Set([docKind]);

  const res = searchIndex(index, text, { parsed: plan, limit: list.length });
  if (!res.hits.length) return [];
  const keep = new Set(res.hits.map(h => h.ref));
  return list.filter(r => keep.has(r));
}
