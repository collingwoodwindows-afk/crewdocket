// ═══════════════════════════════════════════════════════════════════════════
// clientImport.js — bring the customer list you already have.
//
// A business moving to CrewDocket has its customers somewhere already: a
// spreadsheet, Jobber, Housecall Pro, QuickBooks, Google Contacts. Typing
// them in one at a time is the chore that stops people switching. Every one
// of those exports a CSV; this reads it.
//
// Nothing is positional: each column is matched by what its HEADER says, so
// "Display Name", "First Name"+"Last Name", "Mobile Phone", "Main Phone #s",
// "E-mails", "Billing Street 1"+"Billing City"… all land where they belong.
// A column we don't recognise is carried into the client's notes rather than
// dropped — it is still the business telling us something.
//
// NOTHING HERE CONTACTS ANYBODY. It creates client records, deduped by phone
// and email against the book and within the file.
//
// Off the boot path (reached only from ClientImport.svelte on the lazy
// Clients route) and DOM-free, so it is tested directly in node. The write
// takes patchData/viewerName from its caller, like leadImport.js.
// ═══════════════════════════════════════════════════════════════════════════

import { parseDelimited } from './leadImport.js';
import { nextId } from './data/core.js';

// What a header has to contain (lowercased, punctuation folded to spaces) to
// be that field. First match wins, so the order matters: "e-mail address" is
// an email, "company name" a company, "first name" a first name.
const PATTERNS = [
  ['formatted', [/formatted/]],
  ['email',   [/\be ?mails?\b/, /\bemail/]],
  ['phone',   [/phone/, /mobile/, /\bcell/, /\btel\b/, /telephone/, /(home|work|main|office|contact|primary) number/]],
  ['first',   [/first ?name/, /given ?name/, /^first$/]],
  ['last',    [/last ?name/, /surname/, /family ?name/, /^last$/]],
  ['company', [/company/, /business ?name/, /organi[sz]ation/]],
  ['name',    [/display ?name/, /full ?name/, /client ?name/, /customer ?name/, /^customer$/, /^client$/, /^name$/, /\bname\b/, /contact/]],
  ['postal',  [/postal/, /\bzip\b/, /post ?code/]],
  ['city',    [/\bcity\b/, /\btown\b/]],
  ['region',  [/province/, /\bstate\b/, /\bregion\b/]],
  ['street',  [/street/, /address ?(line )?1\b/, /address ?1\b/]],
  ['address', [/address/, /location/, /property/]],
  ['notes',   [/note/, /comment/, /details/]],
  ['tags',    [/\btags?\b/, /\blabels?\b/, /categor/]]
];
// Columns that are someone's bookkeeping or a label for another column, not
// the customer: skipped BEFORE field matching ("Phone 1 - Type" holds the
// word "Mobile"; "Address 1 - Country" is not a street).
const IGNORE = [/\bid\b/, /created/, /updated/, /modified/, /balance/, /archived/, /lead ?source/, /country/, /street ?2/, /address ?(line )?2/, /\btype\b/, /\bkind\b/, /\btitle\b/, /prefix/, /suffix/, /^\s*$/];

const fold = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9#]+/g, ' ').trim();

/** header → our field, or '' (then maybe carried into notes). */
export function clientFieldFor(header) {
  const h = fold(header);
  if (!h) return '';
  // "Billing …" and "Service …" both describe addresses; prefer the service
  // (property) address when a file has both — see mapHeaders().
  for (const [field, pats] of PATTERNS) for (const p of pats) if (p.test(h)) return field;
  return '';
}

/**
 * Header row → one column index per field. When a field appears more than
 * once (Jobber has billing AND service address blocks; Google has Phone 1 and
 * Phone 2), the SERVICE/property one wins for address parts and the first
 * non-empty value wins per row otherwise (see rowToClient).
 */
export function mapHeaders(headers) {
  const cols = {};
  const extra = [];
  headers.forEach((raw, i) => {
    const h = fold(raw);
    if (IGNORE.some((p) => p.test(h))) return;
    const field = clientFieldFor(raw);
    if (!field) { extra.push({ i, label: String(raw).trim() }); return; }
    (cols[field] ||= []).push({ i, service: /service|property|site|job/.test(h), billing: /billing|mailing/.test(h) });
  });
  // Address parts: service/property columns first, then plain, then billing.
  for (const f of ['street', 'city', 'region', 'postal', 'address', 'formatted']) {
    if (cols[f]) cols[f].sort((a, b) => (b.service - a.service) || (a.billing - b.billing));
  }
  return { cols, extra };
}

const firstOf = (row, list) => {
  for (const c of list || []) {
    const v = String(row[c.i] ?? '').trim();
    if (v) return v;
  }
  return '';
};
// "Main Phone #s" and "E-mails" can hold several, split by comma/semicolon/
// newline: the first is the one to call.
const firstPart = (v) => String(v || '').split(/[;,\n]| \| /)[0].trim();

/** One CSV row → a client shape, or null when there is nobody in it. */
export function rowToClient(row, map) {
  const { cols, extra } = map;
  const first = firstOf(row, cols.first);
  const last = firstOf(row, cols.last);
  const company = firstOf(row, cols.company);
  const name = firstOf(row, cols.name) || [first, last].filter(Boolean).join(' ') || company;
  const phone = firstPart(firstOf(row, cols.phone));
  const email = firstPart(firstOf(row, cols.email)).toLowerCase();
  // A formatted one-piece address wins; otherwise the street (or a plain
  // "Address" column holding the street) plus whatever city / province /
  // postal columns the file has.
  const formatted = firstOf(row, cols.formatted).replace(/\s*\n\s*/g, ', ');
  const street = firstOf(row, cols.street) || firstOf(row, cols.address);
  const address = formatted || [street, firstOf(row, cols.city), firstOf(row, cols.region), firstOf(row, cols.postal)].filter(Boolean).join(', ');
  const notes = [
    firstOf(row, cols.notes),
    ...extra.map(({ i, label }) => {
      const v = String(row[i] ?? '').trim();
      return v ? `${label}: ${v}` : '';
    })
  ].filter(Boolean).join('\n');
  const tags = firstOf(row, cols.tags).split(/[;,]/).map((t) => t.trim()).filter(Boolean).slice(0, 8);
  if (!name && !phone && !email) return null;
  return {
    name: name || phone || email,
    phone, email, address,
    ...(company && name !== company ? { company } : {}),
    notes,
    ...(tags.length ? { tags } : {})
  };
}

/**
 * THE WHOLE READ: pasted/opened text → client rows.
 * @returns {{ rows: object[], columns: Record<string,string>, skipped: number }}
 *   columns: which header each field came from (the sheet shows it, so the
 *   owner can see "Phone ← Mobile Phone" before anything is written).
 */
export function parseClientFile(text) {
  const table = parseDelimited(text);
  if (table.length < 2) return { rows: [], columns: {}, skipped: 0 };
  const headers = table[0].map((h) => String(h).trim());
  const map = mapHeaders(headers);
  const columns = {};
  for (const [f, list] of Object.entries(map.cols)) columns[f] = headers[list[0].i];
  const rows = [];
  let skipped = 0;
  for (const r of table.slice(1)) {
    const c = rowToClient(r, map);
    if (c) rows.push(c); else skipped++;
  }
  return { rows, columns, skipped };
}

const digits = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const mail = (e) => String(e || '').trim().toLowerCase();

/** Rows not already in the book (or earlier in the file), by phone/email. */
export function splitNew(rows, book) {
  const phones = new Set(), emails = new Set();
  for (const c of book || []) {
    const d = digits(c?.phone); if (d) phones.add(d);
    const m = mail(c?.email); if (m) emails.add(m);
  }
  const fresh = [], dupes = [];
  for (const r of rows || []) {
    const d = digits(r.phone), m = mail(r.email);
    if ((d && phones.has(d)) || (m && emails.has(m))) { dupes.push(r); continue; }
    if (d) phones.add(d);
    if (m) emails.add(m);
    fresh.push(r);
  }
  return { fresh, dupes };
}

// One transaction per chunk: Firestore caps a transaction at 500 writes.
const CHUNK = 200;

/**
 * Write the clients. Dedupes again inside each transaction against the live
 * book (a second tab, a double tap), numbers them from the book's own
 * counter, and stamps them imported.
 * @returns {Promise<{ created: number, skipped: number }>}
 */
export async function importClients(rows, { patchData, viewerName = () => '' } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  let created = 0, skipped = 0;
  const nowIso = new Date().toISOString();
  const who = viewerName();
  for (let at = 0; at < list.length; at += CHUNK) {
    const chunk = list.slice(at, at + CHUNK);
    let made = 0, dup = 0;
    await patchData((raw) => {
      const { fresh, dupes } = splitNew(chunk, raw.clients || []);
      made = fresh.length; dup = dupes.length;
      let id = nextId(raw, 'clients') - 1;
      const add = fresh.map((r) => ({
        name: r.name, phone: r.phone || '', email: r.email || '', address: r.address || '',
        service: '', notes: r.notes || '',
        ...(r.company ? { company: r.company } : {}),
        ...(r.tags ? { tags: r.tags } : {}),
        type: 'client',
        createdAt: nowIso, createdBy: who, lastEditedAt: nowIso, lastEditedBy: who,
        _createdBy: 'client-import',
        id: ++id
      }));
      return add.length ? { clients: [...(raw.clients || []), ...add] } : {};
    });
    created += made; skipped += dup;
  }
  return { created, skipped };
}
