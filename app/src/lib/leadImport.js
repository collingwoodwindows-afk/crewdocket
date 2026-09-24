// ═══════════════════════════════════════════════════════════════════════════
// leadImport.js — THE FORMSPREE RECOVERY PATH.
//
// The website webhook has never been connected, so every enquiry since the
// form went up is sitting in Formspree's own dashboard and not in the app.
// Formspree exports them as CSV. This reads that export and writes the leads.
//
// IT LIVES OUT HERE, NOT IN store.svelte.js, AND THAT IS DELIBERATE: the store
// is on the boot path, and a recovery tool nobody touches twice a year has no
// business in the bundle every crew phone downloads to see today's jobs. This
// module is reached only from LeadImport.svelte, which is reached only from
// the lazy Leads route — so it costs a cold boot nothing. It is also plain
// JavaScript with no DOM, which is what lets the parser be tested directly.
//
// NOTHING HERE CONTACTS ANYBODY. It creates lead records.
//
// It imports only the pure id helper. importLeads() is handed patchData and viewerName by
// its caller rather than reaching for the store, which is what lets the id
// allocation and the dedupe — the two parts that can silently duplicate a
// customer — be run against a fake document in a plain node test.
// ═══════════════════════════════════════════════════════════════════════════
// ─── THE PARSER, EXPORTED SO IT CAN BE TESTED WITHOUT A DOM ──────────────
// Formspree's export is a CSV whose columns are whatever fields the form
// has, in whatever order, with a "Submitted At" style timestamp somewhere.
// So nothing here is positional: every column is matched by what its HEADER
// says, and a column we do not recognise is carried into the notes rather
// than dropped — a form field the owner added last spring is still the
// customer telling us something.

/**
 * A real CSV reader: quoted fields, commas and newlines inside quotes, and
 * the doubled-quote escape. Also reads TSV, because a paste out of a
 * spreadsheet is tab-separated and looks identical to the eye.
 * @returns {string[][]} rows of cells
 */
import { nextId } from './data/core.js';

export function parseDelimited(text) {
  const src = String(text || '').replace(/\r\n?/g, '\n');
  if (!src.trim()) return [];
  // Decide the delimiter from the header line only — a comma inside a
  // message body must never outvote the tabs that actually separate columns.
  const head = src.slice(0, src.indexOf('\n') === -1 ? src.length : src.indexOf('\n'));
  const delim = (head.split('\t').length > head.split(',').length) ? '\t' : ',';
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === delim) { row.push(cell); cell = ''; continue; }
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue; }
    cell += ch;
  }
  row.push(cell);
  rows.push(row);
  return rows.filter(r => r.some(c => String(c).trim() !== ''));
}

// What a header has to CONTAIN (lowercased) to be that field. Ordered: the
// first pattern that matches wins, so "email address" is an email and not an
// address, and "phone number" is a phone and not a number.
const FIELD_PATTERNS = [
  ['email',   [/e-?mail/]],
  ['phone',   [/phone/, /mobile/, /cell/, /tel(ephone)?\b/, /number/]],
  ['name',    [/full ?name/, /your name/, /\bname\b/, /contact/]],
  ['address', [/address/, /street/, /location/, /property/]],
  ['service', [/service/, /job/, /interested/, /what.*(need|want)/, /type/]],
  ['date',    [/submitted/, /\bdate\b/, /\btime\b/, /created/, /received/]],
  ['notes',   [/message/, /comment/, /details/, /note/, /how can we help/, /describe/]]
];

/** header string → our field name, or '' when it is something else. */
export function fieldFor(header) {
  const h = String(header || '').trim().toLowerCase();
  if (!h) return '';
  for (const [field, pats] of FIELD_PATTERNS) {
    for (const p of pats) if (p.test(h)) return field;
  }
  return '';
}

/** A Formspree timestamp → an ISO string, or '' when it cannot be read. */
export function isoFrom(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : '';
}

/**
 * THE WHOLE IMPORT, as one pure function: pasted text in, lead rows out.
 * Accepts a Formspree CSV/TSV export, or a JSON array (what their API
 * returns), or a single JSON object.
 * @returns {{ rows: Array<object>, unmapped: string[], badRows: number }}
 */
export function parseLeadPaste(text) {
  const src = String(text || '').trim();
  if (!src) return { rows: [], unmapped: [], badRows: 0 };

  // JSON first — a paste that starts with a bracket is not a CSV.
  if (src[0] === '[' || src[0] === '{') {
    try {
      const j = JSON.parse(src);
      const arr = Array.isArray(j) ? j : (Array.isArray(j?.submissions) ? j.submissions : [j]);
      const rows = [];
      for (const o of arr) {
        if (!o || typeof o !== 'object') continue;
        const bag = (o.data && typeof o.data === 'object') ? o.data : o;
        const out = { name: '', phone: '', email: '', address: '', service: '', notes: '', createdAt: '' };
        const extra = [];
        for (const [k, v] of Object.entries(bag)) {
          if (v == null || typeof v === 'object') continue;
          const field = fieldFor(k);
          const val = String(v).trim();
          if (!val) continue;
          if (field === 'date') out.createdAt = isoFrom(val);
          else if (field && !out[field]) out[field] = val;
          else if (!field) extra.push(k + ': ' + val);
        }
        if (!out.createdAt) out.createdAt = isoFrom(o.submitted_at || o.createdAt || o.date || '');
        out.notes = [out.notes, ...extra].filter(Boolean).join('\n');
        rows.push(out);
      }
      return { rows, unmapped: [], badRows: 0 };
    } catch (_) { /* not JSON after all — fall through to CSV */ }
  }

  const table = parseDelimited(src);
  if (table.length < 2) return { rows: [], unmapped: [], badRows: 0 };
  const headers = table[0].map(h => String(h).trim());
  const map = headers.map(fieldFor);
  const unmapped = headers.filter((h, i) => h && !map[i]);
  const rows = [];
  let badRows = 0;
  for (let r = 1; r < table.length; r++) {
    const cells = table[r];
    const out = { name: '', phone: '', email: '', address: '', service: '', notes: '', createdAt: '' };
    const extra = [];
    for (let c = 0; c < headers.length; c++) {
      const val = String(cells[c] ?? '').trim();
      if (!val) continue;
      const field = map[c];
      if (field === 'date') { if (!out.createdAt) out.createdAt = isoFrom(val); }
      else if (field && !out[field]) out[field] = val;
      else if (!field && headers[c]) extra.push(headers[c] + ': ' + val);
    }
    out.notes = [out.notes, ...extra].filter(Boolean).join('\n');
    // A row with no way to reach them is not a lead. Counted, never hidden.
    if (!String(out.phone).replace(/\D/g, '') && !out.email) { badRows++; continue; }
    rows.push(out);
  }
  return { rows, unmapped, badRows };
}

/**
 * BULK LEAD IMPORT — the write half of the recovery path.
 *
 * WRITES: appends N rows to `formspreeLeads[]` in ONE transaction. One write,
 * not N: the fat doc is a single document, and N sequential patchData calls on
 * a 40-row import is 40 read-modify-writes racing each other and the snapshot.
 *
 * GUARANTEES:
 *   · ids are allocated INSIDE the transaction, sequentially from the live max,
 *     so an import cannot collide with a lead the webhook or another device
 *     appended while the operator was reading the preview.
 *   · DEDUPE RUNS AGAIN IN HERE, against the fresh `raw`, on normalised phone
 *     and lowercased email, across BOTH the lead book and the client book. The
 *     preview the operator approved was computed against a snapshot; this is
 *     the check that is actually true at write time, and it is what makes the
 *     button safe to press twice.
 *   · the `formspreeLeads` / `leads` alias is read the same way createLead
 *     reads it — that alias has destroyed real data before and there is one
 *     spelling of it.
 *   · every row is stamped `_createdBy: 'lead-import'`, so an imported lead can
 *     always be told from one the webhook delivered.
 *
 * Returns { created, skipped }, counted from what the transaction actually
 * wrote rather than from what the caller hoped it would.
 *
 * @param {Array<object>} rows  { name, phone, email, address, service, notes, createdAt }
 * @param {{ patchData: Function, viewerName?: Function }} io  the store, handed in
 */
export async function importLeads(rows, { patchData, viewerName = () => '' } = {}) {
const list = Array.isArray(rows) ? rows : [];
if (!list.length) return { created: 0, skipped: 0 };
const nowIso = new Date().toISOString();
const digits = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const mail = (e) => String(e || '').trim().toLowerCase();
let created = 0, skipped = 0;

await patchData((raw) => {
  const arr = raw.leads || [];
  const seenPhone = new Set();
  const seenEmail = new Set();
  for (const r of [...arr, ...(raw.clients || [])]) {
    const d = digits(r?.phone); if (d) seenPhone.add(d);
    const m = mail(r?.email);   if (m) seenEmail.add(m);
  }
  let lastId = nextId(raw, 'leads') - 1;
  const add = [];
  created = 0; skipped = 0;
  for (const r of list) {
    const d = digits(r?.phone);
    const m = mail(r?.email);
    // A row with neither a phone nor an email cannot be deduped and cannot
    // be contacted — it is a note, not a lead, and it is skipped rather than
    // silently multiplied on the next import.
    if (!d && !m) { skipped++; continue; }
    if ((d && seenPhone.has(d)) || (m && seenEmail.has(m))) { skipped++; continue; }
    if (d) seenPhone.add(d);
    if (m) seenEmail.add(m);
    lastId += 1;
    created += 1;
    add.push({
      name: String(r?.name || '').trim(),
      phone: String(r?.phone || '').trim(),
      email: String(r?.email || '').trim(),
      address: String(r?.address || '').trim(),
      service: String(r?.service || '').trim(),
      notes: String(r?.notes || '').trim(),
      status: 'new',
      source: 'web',
      webLead: true,
      createdAt: r?.createdAt || nowIso,
      _createdAt: nowIso,
      _createdBy: 'lead-import',
      _importedBy: viewerName(),
      lastContacted: null,
      id: lastId
    });
  }
  return add.length ? { formspreeLeads: [...arr, ...add] } : {};
});

return { created, skipped };
}
