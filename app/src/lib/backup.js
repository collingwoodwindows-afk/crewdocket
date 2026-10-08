// ═══════════════════════════════════════════════════════════════════════════
// THE BACKUP — the local copy of the business that should always have existed
// ═══════════════════════════════════════════════════════════════════════════
//
// WHY THIS FILE EXISTS
// --------------------
// Before it, there was no backup. At all.
//
//   · The legacy app (public/dist/cwc-app.js) minted a "download my data"
//     button and stamped its file `cwc-pro-2026 manual backup`. That button is
//     DEAD: legacy no longer loads firebase-auth, so every read it makes is
//     unauthenticated and firestore.rules denies it. It downloads nothing.
//   · Nothing in v2 replaced it. firebase.json declares no backup config and
//     there is no scheduled-export function anywhere in the repo.
//
// So the entire disaster plan was Firestore PITR — a console feature with a
// 7-day window and no copy that lives outside the project. PITR does not
// survive project deletion, billing suspension, or an account action against
// the owner's Google account: in all three the data and the mechanism that
// would recover it die at the same moment.
//
// This module is the copy that lives on Sam's own disk.
//
// EXPORT ONLY — AND THAT IS DELIBERATE
// ------------------------------------
// There is no restore-from-file here and there must not be one. Writing a
// whole document back is precisely the shape of the write that destroyed 27
// leads on 2026-05-15 (see functions/wipe-guard.js and
// v2/scripts/aliasing.test.mjs). A restore path would be a wipe with a
// friendly button on it. Recovery from one of these files is a deliberate,
// supervised act performed by a human who has read the file — not a tap.
//
// WHY IT TAKES ITS INPUT INSTEAD OF READING THE STORE
// ---------------------------------------------------
// This is a LEAF: it imports nothing. store.svelte.js calls initializeApp() at
// module eval and is a runes module, so anything that imports it cannot be run
// by a plain `node` script — which would leave the one piece of code standing
// between this business and total data loss with no test suite at all.
// BackupPanel.svelte hands us `store.raw` and `store.quotes`; every function
// below is pure and node-executable. See v2/scripts/backup.test.mjs.
//
// THE LEAD ALIAS IS THE WHOLE GAME
// --------------------------------
// The lead array is stored on disk as `formspreeLeads` and read into the store
// as `leads`. A backup that writes the wrong key is a backup that cannot be
// restored — the rows would be there and the app would not find them. So:
//
//   · `data` is a VERBATIM copy of the cwc/data document. Whatever key the
//     leads are actually stored under is the key they are written out under.
//     Nothing here renames, normalizes or canonicalizes a field name.
//   · The lead COUNT resolves through the same max(own, alias) rule the wipe
//     guard uses (rowsUnder below is prevLengthOf, behaviour for behaviour), so
//     a doc that keeps its leads under `leads` still reports the real number
//     instead of zero.
//
// ═══════════════════════════════════════════════════════════════════════════

/** Machine marker. A file without this exact string is not one of ours. */
export const BACKUP_FORMAT = 'crewdocket-backup';

/** Schema version of the wrapper. Bump only when the SHAPE changes. */
export const BACKUP_VERSION = 1;

/** localStorage key for "when did THIS device last take a copy". */
export const LAST_BACKUP_KEY = 'cwc-v2:lastBackup';

/**
 * Two names for one array — copied from functions/wipe-guard.js FIELD_ALIASES.
 * If these two maps ever disagree, backup.test.mjs fails: a rename that the
 * guard knows about and the backup does not is a silent restore failure.
 */
// Backups written before CrewDocket stored leads as `formspreeLeads`.
export const LEAD_FIELD_ALIASES = { leads: 'formspreeLeads', formspreeLeads: 'leads' };

/**
 * WHAT IS IN THE BACKUP, in the order a human would want to read it.
 *
 * `key` is the ON-DISK field name (so `formspreeLeads`, not `leads`).
 * `source` says which document it comes from — cwc/data, or the separate
 * cwc/quotes doc that both v2 and the legacy CRM write to.
 * `kind` is 'array' for record collections and 'map' for the settings object
 * (guarded as a map by the wipe guard for the same reason: emptying the
 * pay-rate map is destruction that looks like nothing on screen).
 *
 * This roster must cover every guarded array field in functions/wipe-guard.js.
 * The test asserts it, so a new business collection cannot be added to the app,
 * guarded against loss, and then quietly left out of the only copy of it.
 */
export const BACKUP_COLLECTIONS = [
  { key: 'clients',           label: 'Clients',            source: 'data',   kind: 'array' },
  { key: 'jobs',              label: 'Jobs',               source: 'data',   kind: 'array' },
  { key: 'invoices',          label: 'Invoices',           source: 'data',   kind: 'array' },
  { key: 'quotes',            label: 'Quotes',             source: 'quotes', kind: 'array' },
  { key: 'leads',             label: 'Leads',              source: 'data',   kind: 'array' },
  { key: 'payments',          label: 'Payments',           source: 'data',   kind: 'array' },
  { key: 'recurringSeries',   label: 'Recurring plans',    source: 'data',   kind: 'array' },
  { key: 'campaigns',         label: 'Campaigns',          source: 'data',   kind: 'array' },
  { key: 'smsDrafts',         label: 'Drafts',             source: 'data',   kind: 'array' },
  { key: 'crewRoster',        label: 'Team',               source: 'data',   kind: 'array' },
  { key: 'cleanerExtras',     label: 'Crew adjustments',   source: 'data',   kind: 'array' },
  { key: 'payoutRecords',     label: 'Payouts',            source: 'data',   kind: 'array' },
  { key: 'expenses',          label: 'Expenses',           source: 'data',   kind: 'array' },
  { key: 'templates',         label: 'Message templates',  source: 'data',   kind: 'array' },
  { key: 'photoTombstones',   label: 'Deleted photos log', source: 'data',   kind: 'array' },
  { key: 'settings',          label: 'Settings',           source: 'data',   kind: 'map'   }
];

// ─── small pure helpers ────────────────────────────────────────────────────

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * EVERYTHING ELSE THE DOCUMENT IS CARRYING.
 *
 * The roster above is hand-written, and a hand-written roster is exactly how a
 * backup quietly stops being complete: someone adds a business array to the app
 * next year, nobody remembers to edit this file, and that collection is never
 * counted, never shown, and — the part that actually bites — never CHECKED.
 *
 * The PAYLOAD is safe either way, because `data` is a verbatim copy of the
 * whole document: an unrostered array still lands in the file. What would go
 * missing is the knowledge that it is supposed to be there, and that is the
 * whole difference between validateBackup catching a truncated file and
 * blessing one. A file that lost an entire unrostered collection would have no
 * stated count to disagree with, so it would pass silently.
 *
 * So the roster is the FLOOR, not the list. On top of it goes every top-level
 * array the document actually holds — the same derive-from-the-live-shape rule
 * functions/wipe-guard.js `guardedArrayFieldsFor()` uses, for the same reason:
 * a list nobody has to remember to update cannot drift.
 *
 * Keys the roster already claims are skipped, including the OTHER spelling of
 * the lead array (so a doc holding `leads` is not reported as some new
 * collection) and `quotes` (the fat doc's stale empty legacy array is not a
 * second quote list — the real one lives in cwc/quotes).
 *
 * Unlike the guard there is no opt-out list here. The guard excuses fields to
 * avoid refusing legitimate SHRINKING WRITES — auditLog rotates by design,
 * notifications get cleared on purpose. This check only ever compares a file
 * against ITSELF at the instant it was written, so there is no such thing as a
 * false refusal to avoid, and anything the document carries gets counted.
 */
function rosterClaims() {
  const claimed = new Set();
  for (const spec of BACKUP_COLLECTIONS) {
    claimed.add(spec.key);
    const alias = LEAD_FIELD_ALIASES[spec.key];
    if (alias) claimed.add(alias);
  }
  return claimed;
}

/**
 * Collections present in this object that BACKUP_COLLECTIONS does not name.
 *
 * Read from the payload AND from the stated `counts` map, so the cross-check
 * works in both directions: an array that is present but uncounted, and a
 * stated count whose array was deleted outright, are both surfaced.
 *
 * The label is the raw field name on purpose. An unlabelled key in the panel is
 * the visible signal that a collection was added to the app without anyone
 * teaching this file what to call it.
 */
export function extraCollectionsIn(obj) {
  const claimed = rosterClaims();
  const found = new Set();
  const data = obj?.data;
  if (isPlainObject(data)) {
    for (const k of Object.keys(data)) {
      if (Array.isArray(data[k]) && !claimed.has(k) && !k.startsWith('__')) found.add(k);
    }
  }
  if (isPlainObject(obj?.counts)) {
    for (const k of Object.keys(obj.counts)) {
      if (!claimed.has(k)) found.add(k);
    }
  }
  return [...found].sort().map((key) => ({
    key, label: key, source: 'data', kind: 'array', unrostered: true
  }));
}

/** The roster, then whatever else this document turned out to be holding. */
export function collectionsIn(obj) {
  return BACKUP_COLLECTIONS.concat(extraCollectionsIn(obj));
}

/** UTF-8 byte length of a string. Client names carry accents, notes carry
 *  emoji — UTF-16 code units would undercount both. */
function textBytes(s) {
  const str = typeof s === 'string' ? s : '';
  try {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).length;
  } catch (e) { /* fall through */ }
  return str.length;
}

/** UTF-8 byte length of a value once serialized. Never throws — a size
 *  reading must not be the thing that stops a backup being taken. */
function jsonBytes(v) {
  try {
    const json = JSON.stringify(v);
    return typeof json === 'string' ? textBytes(json) : 0;
  } catch (e) {
    return 0;
  }
}

/**
 * How many records the document actually holds under this name.
 *
 * This is functions/wipe-guard.js `prevLengthOf`, behaviour for behaviour, and
 * backup.test.mjs pins the two together against the same truth table
 * aliasing.test.mjs uses. The answer is max(own, aliased) because the
 * 2026-05-15 shape — an empty-but-present `formspreeLeads` beside a populated
 * `leads` — reads as 0 under a naive `doc[field]?.length ?? 0`, and a backup
 * that reports 0 leads while 27 sit in the file is a backup nobody trusts.
 * Junk shapes count as nothing rather than throwing.
 */
export function rowsUnder(doc, field) {
  const own = Array.isArray(doc?.[field]) ? doc[field].length : 0;
  const alias = LEAD_FIELD_ALIASES[field];
  const aliased = alias && Array.isArray(doc?.[alias]) ? doc[alias].length : 0;
  return Math.max(own, aliased);
}

/**
 * Which key the leads are ACTUALLY stored under in this document, or null when
 * the document has neither. Purely informational — the panel shows it so a
 * human reading the file knows what to look for. Own name wins a tie.
 */
export function leadFieldOf(doc) {
  const own = Array.isArray(doc?.formspreeLeads) ? doc.formspreeLeads.length : 0;
  const alias = Array.isArray(doc?.leads) ? doc.leads.length : 0;
  if (alias > own) return 'leads';
  if (own > 0) return 'formspreeLeads';
  if (Array.isArray(doc?.formspreeLeads)) return 'formspreeLeads';
  if (Array.isArray(doc?.leads)) return 'leads';
  return null;
}

/**
 * Rows (or map keys) one collection holds inside a backup-shaped object.
 * Reads `obj.data` / `obj.quotes`, so it works on a finished backup AND on a
 * bare `{ data, quotes }` source — which is what lets the panel preview the
 * counts without serializing the whole fat doc on every render.
 */
export function countFor(spec, obj) {
  if (!spec) return 0;
  if (spec.source === 'quotes') {
    return Array.isArray(obj?.quotes) ? obj.quotes.length : 0;
  }
  const data = obj?.data;
  if (spec.kind === 'map') {
    return isPlainObject(data?.[spec.key]) ? Object.keys(data[spec.key]).length : 0;
  }
  return rowsUnder(data, spec.key);
}

// ─── the build ─────────────────────────────────────────────────────────────

/**
 * Best available identity for the build that wrote the file. Production
 * bundles are content-hashed, so the chunk this module was loaded from is a
 * real fingerprint; in dev and under node it honestly says 'dev'. A future
 * build-time define can set `globalThis.__CWC_BUILD__` and win without any
 * call site moving.
 */
function resolveAppVersion(explicit) {
  if (explicit) return String(explicit);
  try {
    const g = globalThis;
    if (g && g.__CWC_BUILD__) return String(g.__CWC_BUILD__);
  } catch (e) { /* ignore */ }
  try {
    const file = String(import.meta.url).split('/').pop() || '';
    const m = /-([A-Za-z0-9_-]{6,})\.js$/.exec(file);
    if (m) return m[1];
  } catch (e) { /* ignore */ }
  return 'dev';
}

/**
 * Assemble the backup object from what is already resident in memory.
 *
 * @param {{ data?: object, quotes?: Array }} source
 *        `data`   — store.raw, the whole cwc/data document as Firestore
 *                   handed it to us. Copied VERBATIM (shallow): no field is
 *                   renamed, dropped or normalized on the way out.
 *        `quotes` — store.quotes, the cwc/quotes rows. normalizeQuote spreads
 *                   the stored record, so every legacy field survives on them
 *                   alongside the v2 aliases. `nextQuoteNum` lives on the
 *                   quotes DOC and is module-private to the store, so it is
 *                   deliberately NOT claimed here.
 * @param {{ appVersion?: string, now?: string|number|Date }} [opts]
 * @returns {object} the backup, summary fields first so a human opening the
 *          JSON sees what it holds before the payload.
 * @throws  when there is nothing loaded to copy — better a plain refusal than
 *          a file full of empty arrays that looks like a backup.
 *
 * WRITES NOTHING. Pure apart from the clock.
 */
export function buildBackup(source = {}, opts = {}) {
  const data = source?.data;
  if (!isPlainObject(data)) {
    throw new Error("Your records haven't finished loading on this device yet.");
  }

  const generatedAt = (() => {
    const d = opts?.now === undefined || opts?.now === null ? new Date() : new Date(opts.now);
    return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  })();

  const backup = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    generatedAt,
    appVersion: resolveAppVersion(opts?.appVersion),
    counts: {},
    totalRows: 0,
    bytes: { data: 0, quotes: 0, total: 0 },
    // Verbatim. A shallow copy so a later snapshot replacing store.raw cannot
    // change the object we are about to serialize; the arrays underneath are
    // shared by reference and are never mutated in place anywhere in the app
    // (every write path replaces them wholesale — see store.svelte.js §1).
    data: { ...data },
    quotes: Array.isArray(source?.quotes) ? source.quotes.slice() : []
  };

  let totalRows = 0;
  // Derived from the document in front of us, not from the roster alone — a
  // collection this file has never heard of is still counted, and so is still
  // checkable later. See extraCollectionsIn().
  for (const spec of collectionsIn(backup)) {
    const n = countFor(spec, backup);
    backup.counts[spec.key] = n;
    if (spec.kind !== 'map') totalRows += n;
  }
  backup.totalRows = totalRows;

  const dataBytes = jsonBytes(backup.data);
  const quoteBytes = jsonBytes(backup.quotes);
  backup.bytes = { data: dataBytes, quotes: quoteBytes, total: dataBytes + quoteBytes };

  return backup;
}

/**
 * What the panel renders: one row per collection, the totals, and which key
 * the leads landed under.
 *
 * Tolerant by design — it takes a finished backup OR the bare
 * `{ data, quotes }` source, so the panel can show live counts without paying
 * for a full serialization on every render. It makes no claim about validity;
 * that is validateBackup's job and only its job.
 *
 * WRITES NOTHING. Pure.
 */
export function summarizeBackup(obj) {
  const src = isPlainObject(obj) ? obj : {};
  const rows = collectionsIn(src).map((spec) => ({
    key: spec.key,
    label: spec.label,
    kind: spec.kind,
    source: spec.source,
    unrostered: !!spec.unrostered,
    count: countFor(spec, src)
  }));
  const totalRows = rows.reduce((sum, r) => (r.kind === 'map' ? sum : sum + r.count), 0);
  return {
    generatedAt: typeof src.generatedAt === 'string' ? src.generatedAt : null,
    appVersion: typeof src.appVersion === 'string' ? src.appVersion : null,
    rows,
    totalRows,
    bytes: Number(src?.bytes?.total) || 0,
    leadField: leadFieldOf(src.data),
    quotesIncluded: Array.isArray(src.quotes)
  };
}

// ─── the gate ──────────────────────────────────────────────────────────────

const refuse = (error) => ({ ok: false, error, backup: null });

/**
 * Is this parsed file actually one of ours, and is it whole?
 *
 * Nothing in this app restores from a file, and nothing should. This exists so
 * that on the day a human is standing in front of a dead project with a JSON
 * file in one hand, the FIRST question — "is this the real thing, and is all
 * of it here" — has an answer that is not "open it and squint".
 *
 * @param {object|string} input a parsed backup, or the raw file text.
 * @returns {{ok: boolean, error: string, backup: object|null}}
 *
 * The count cross-check at the end is the part that earns its keep: a file
 * chopped mid-write does not parse at all, but a file whose arrays were
 * shortened by a bad copy, a half-finished download or a well-meaning edit
 * parses perfectly and looks fine. Every stated count is re-derived from the
 * payload — through the same lead alias rule — and any disagreement is named.
 */
export function validateBackup(input) {
  let obj = input;
  if (typeof input === 'string') {
    try {
      obj = JSON.parse(input);
    } catch (e) {
      return refuse("That file isn't readable JSON — it looks cut off or damaged.");
    }
  }

  if (!isPlainObject(obj)) return refuse("That isn't a backup file — the top level isn't an object.");
  if (obj.format !== BACKUP_FORMAT) return refuse('That file was not written by this app.');
  if (!Number.isInteger(obj.version) || obj.version < 1) return refuse("That backup's version stamp is missing or unreadable.");
  if (obj.version > BACKUP_VERSION) return refuse('That backup was written by a newer version of the app than this one.');
  if (typeof obj.generatedAt !== 'string' || Number.isNaN(Date.parse(obj.generatedAt))) {
    return refuse("That backup carries no readable date, so there's no way to tell how old it is.");
  }
  if (!isPlainObject(obj.data)) return refuse('That backup carries no records.');
  if (!Array.isArray(obj.quotes)) return refuse("That backup's quote list is missing.");
  if (!isPlainObject(obj.counts)) return refuse("That backup carries no row counts, so it can't be checked for completeness.");

  const problems = [];
  // The roster PLUS anything else this particular file is carrying, so a
  // collection added to the app after this code was written is checked for
  // completeness too rather than passing unexamined.
  for (const spec of collectionsIn(obj)) {
    const stated = obj.counts[spec.key];
    if (!Number.isFinite(stated)) {
      problems.push(`${spec.label} has no count`);
      continue;
    }
    const actual = countFor(spec, obj);
    if (stated !== actual) problems.push(`${spec.label}: says ${stated}, holds ${actual}`);
  }
  if (problems.length) {
    return refuse('That backup is incomplete — ' + problems.join('; ') + '.');
  }

  return { ok: true, error: '', backup: obj };
}

// ─── the file ──────────────────────────────────────────────────────────────

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Dated filename, in the operator's own local time — the date he will look for
 * in his Downloads folder, not UTC. Carries the time as well so two copies
 * taken on the same day don't overwrite one another.
 */
export function backupFilename(obj, prefix = 'crewdocket-backup') {
  const iso = typeof obj?.generatedAt === 'string' ? obj.generatedAt : '';
  const d = iso ? new Date(iso) : new Date();
  const stamp = Number.isNaN(d.getTime())
    ? 'undated'
    : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
  return `${prefix}-${stamp}.json`;
}

/**
 * Write the backup to the operator's disk.
 *
 * Validates FIRST — this function will not hand someone a file it cannot
 * vouch for. Pretty-printed on purpose: the whole point of a local copy is
 * that a human can open it in any text editor on a bad day.
 *
 * WRITES: one file, via the browser's own download path. Touches no state and
 * no network.
 *
 * @returns {{filename: string, bytes: number}}
 */
export function downloadBackup(obj, opts = {}) {
  const check = validateBackup(obj);
  if (!check.ok) throw new Error(check.error);

  if (typeof document === 'undefined' || typeof Blob === 'undefined' ||
      typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error("This browser can't save a file from the page.");
  }

  const text = JSON.stringify(obj, null, 2);
  const filename = opts.filename || backupFilename(obj);
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked late, not immediately: Safari has historically cancelled the
  // download when the object URL is released in the same tick as the click.
  if (typeof setTimeout === 'function') setTimeout(() => URL.revokeObjectURL(url), 60000);

  return { filename, bytes: textBytes(text) };
}

// ─── "when did this device last take one" ──────────────────────────────────
// Per DEVICE, deliberately: the point of the line in the panel is "is there a
// copy on THIS laptop", which is not a question a Firestore field can answer.
// Storing it in the fat doc would also mean the act of backing up wrote to the
// very document being backed up.

/** @returns {{at: string, totalRows: number, bytes: number, filename: string}|null} */
export function readLastBackup() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LAST_BACKUP_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (!isPlainObject(v) || typeof v.at !== 'string' || Number.isNaN(Date.parse(v.at))) return null;
    return {
      at: v.at,
      totalRows: Number(v.totalRows) || 0,
      bytes: Number(v.bytes) || 0,
      filename: typeof v.filename === 'string' ? v.filename : ''
    };
  } catch (e) {
    return null;
  }
}

/** Stamp "a copy was taken here". Never throws — a full quota must not turn a
 *  successful download into an error message. */
export function recordLastBackup(obj, filename = '') {
  const rec = {
    at: typeof obj?.generatedAt === 'string' ? obj.generatedAt : new Date().toISOString(),
    totalRows: Number(obj?.totalRows) || 0,
    bytes: Number(obj?.bytes?.total) || 0,
    filename: String(filename || '')
  };
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LAST_BACKUP_KEY, JSON.stringify(rec));
  } catch (e) { /* ignore */ }
  return rec;
}

/** Human byte size for the panel. Whole KB below a megabyte — nobody needs
 *  three significant figures to know whether a file downloaded. */
export function formatBytes(n) {
  const b = Number(n);
  if (!Number.isFinite(b) || b <= 0) return '0 KB';
  if (b < 1024) return `${Math.round(b)} B`;
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}
