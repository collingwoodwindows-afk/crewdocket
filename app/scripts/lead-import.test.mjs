#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// lead-import.test.mjs — THE FORMSPREE RECOVERY PASTE, PINNED.
//
// The website webhook was never connected, so every enquiry since the form
// went up is in Formspree's dashboard and not in the app. The import takes
// their CSV export. This pins the two halves that can silently lose or
// duplicate a customer:
//
//   THE READ  — column ORDER is never assumed, quoted commas and newlines
//               survive, a row with no way to reach anybody is refused rather
//               than created, and an unrecognised column is kept as a note.
//   THE WRITE — ids are allocated inside the transaction, and the dedupe is
//               re-run there against the live document, so pressing the button
//               twice cannot double a lead.
//
// lib/leadImport.js imports nothing and is handed patchData by its caller,
// which is exactly what lets the write be run here against a fake document.
//
// Run:  node v2/scripts/lead-import.test.mjs
// ═══════════════════════════════════════════════════════════════════════════
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  parseDelimited, fieldFor, isoFrom, parseLeadPaste, importLeads
} from '../src/lib/leadImport.js';

const here = dirname(fileURLToPath(import.meta.url));
const src = (p) => readFileSync(resolve(here, '..', p), 'utf8');

let pass = 0, fail = 0;
const failures = [];
function t(name, fn) {
  try { const r = fn(); if (r instanceof Promise) return r.then(() => { pass++; }, e => { fail++; failures.push(name + ' — ' + (e?.message || e)); }); pass++; }
  catch (e) { fail++; failures.push(name + ' — ' + (e && e.message ? e.message : e)); }
}
function ok(cond, msg) { if (!cond) throw new Error(msg || 'expected true'); }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || 'eq') + ': got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b)); }

// A stand-in for the store: runs the caller's builder against `raw` and folds
// the result back, exactly as patchData does.
function fakeStore(raw) {
  const doc = JSON.parse(JSON.stringify(raw));
  return {
    doc,
    patchData: async (build) => { Object.assign(doc, build(doc) || {}); },
    viewerName: () => 'Sam'
  };
}

// ─── the reader ───────────────────────────────────────────────────────────
t('parseDelimited: quoted commas, quoted newlines and doubled quotes survive', () => {
  const csv = 'a,b,c\n1,"two, with comma",3\n4,"line\nbreak","say ""hi"""';
  const rows = parseDelimited(csv);
  eq(rows.length, 3);
  eq(rows[1][1], 'two, with comma');
  eq(rows[2][1], 'line\nbreak');
  eq(rows[2][2], 'say "hi"');
});
t('parseDelimited: a tab export is read as tabs even when a message has commas', () => {
  const rows = parseDelimited('Name\tMessage\nJane\tHi, please quote, thanks');
  eq(rows.length, 2);
  eq(rows[1][0], 'Jane');
  eq(rows[1][1], 'Hi, please quote, thanks');
});
t('parseDelimited: CRLF and blank lines do not make phantom rows', () => {
  eq(parseDelimited('a,b\r\n1,2\r\n\r\n').length, 2);
  eq(parseDelimited('').length, 0);
  eq(parseDelimited('   ').length, 0);
});

// ─── the column matcher ───────────────────────────────────────────────────
t('fieldFor: email beats address, phone beats number, and order never matters', () => {
  eq(fieldFor('Email Address'), 'email');
  eq(fieldFor('E-mail'), 'email');
  eq(fieldFor('Phone Number'), 'phone');
  eq(fieldFor('Mobile'), 'phone');
  eq(fieldFor('Your Name'), 'name');
  eq(fieldFor('Street Address'), 'address');
  eq(fieldFor('What service are you interested in?'), 'service');
  eq(fieldFor('Submitted At'), 'date');
  eq(fieldFor('Message'), 'notes');
  eq(fieldFor('How can we help?'), 'notes');
  eq(fieldFor('_replyto'), '');
  eq(fieldFor(''), '');
});
t('isoFrom: a readable stamp becomes ISO, an unreadable one becomes empty', () => {
  ok(isoFrom('2026-08-14 09:12').startsWith('2026-08-14'));
  eq(isoFrom('not a date'), '');
  eq(isoFrom(''), '');
});

// ─── the whole paste ──────────────────────────────────────────────────────
t('parseLeadPaste: a Formspree CSV in any column order maps to lead rows', () => {
  const csv = [
    'Message,Submitted At,Phone Number,Your Name,Email',
    '"Need a quote for eaves, two storey",2026-08-14 09:12,705-555-0134,Jane Doe,jane@example.com',
    'Windows please,2026-08-15 11:02,(705) 555-0199,Bob Smith,bob@example.com'
  ].join('\n');
  const { rows, badRows } = parseLeadPaste(csv);
  eq(rows.length, 2); eq(badRows, 0);
  eq(rows[0].name, 'Jane Doe');
  eq(rows[0].email, 'jane@example.com');
  eq(rows[0].phone, '705-555-0134');
  eq(rows[0].notes, 'Need a quote for eaves, two storey');
  ok(rows[0].createdAt.startsWith('2026-08-14'), 'the submitted date is kept: ' + rows[0].createdAt);
  eq(rows[1].name, 'Bob Smith');
});
t('parseLeadPaste: a row with no phone and no email is refused, not created', () => {
  const { rows, badRows } = parseLeadPaste('Name,Email,Phone\nGhost,,\nReal,real@example.com,');
  eq(rows.length, 1); eq(rows[0].name, 'Real'); eq(badRows, 1);
});
t('parseLeadPaste: an unrecognised column is kept as a note, never dropped', () => {
  const { rows, unmapped } = parseLeadPaste('Name,Email,Budget\nJane,jane@example.com,Around $400');
  eq(rows.length, 1);
  ok(rows[0].notes.includes('Budget: Around $400'), 'notes: ' + rows[0].notes);
  eq(unmapped.join(','), 'Budget');
});
t('parseLeadPaste: the JSON shapes Formspree returns are read too', () => {
  const j = JSON.stringify([
    { name: 'Jane', email: 'jane@example.com', phone: '7055550134', submitted_at: '2026-08-14T09:12:00Z' },
    { data: { 'Your Name': 'Bob', Email: 'bob@example.com', Message: 'hi' } }
  ]);
  const { rows } = parseLeadPaste(j);
  eq(rows.length, 2);
  eq(rows[0].name, 'Jane');
  ok(rows[0].createdAt.startsWith('2026-08-14'));
  eq(rows[1].name, 'Bob'); eq(rows[1].notes, 'hi');
});
t('parseLeadPaste: headerless, empty and junk pastes produce nothing rather than garbage', () => {
  eq(parseLeadPaste('').rows.length, 0);
  eq(parseLeadPaste('   \n  ').rows.length, 0);
  eq(parseLeadPaste('Name,Email').rows.length, 0, 'a header with no data rows');
  eq(parseLeadPaste('{ broken json').rows.length, 0);
});

// ─── the write ────────────────────────────────────────────────────────────
await t('importLeads: one write, ids from the live max, stamped as imported', async () => {
  const s = fakeStore({ leads: [{ id: 7, phone: '7055551111' }], clients: [] });
  const res = await importLeads(
    [{ name: 'Jane', phone: '705-555-0134', email: 'jane@example.com', createdAt: '2026-08-14T09:12:00.000Z' },
     { name: 'Bob', phone: '7055550199' }],
    s
  );
  eq(res.created, 2); eq(res.skipped, 0);
  eq(s.doc.leads.length, 3);
  const added = s.doc.leads.slice(1);
  eq(added.map(l => l.id).join(','), '8,9', 'ids continue from the live max');
  eq(added[0].createdAt, '2026-08-14T09:12:00.000Z', 'the submitted date is preserved');
  eq(added[0]._createdBy, 'lead-import');
  eq(added[0].source, 'web');
  eq(added[0].status, 'new');
  eq(added[0]._importedBy, 'Sam');
});
await t('importLeads: pressing it twice cannot double a lead', async () => {
  const s = fakeStore({ leads: [], clients: [] });
  const rows = [{ name: 'Jane', phone: '705-555-0134', email: 'jane@example.com' }];
  const first = await importLeads(rows, s);
  const second = await importLeads(rows, s);
  eq(first.created, 1);
  eq(second.created, 0); eq(second.skipped, 1);
  eq(s.doc.leads.length, 1);
});
await t('importLeads: dedupes against the CLIENT book, and on either phone or email', async () => {
  const s = fakeStore({
    leads: [{ id: 1, email: 'bob@example.com' }],
    clients: [{ id: 5, phone: '(705) 555-0134' }]
  });
  const res = await importLeads([
    { name: 'Jane', phone: '705-555-0134' },              // same number as a client
    { name: 'Bob', email: 'BOB@example.com' },            // same email, different case
    { name: 'Carol', phone: '7055550222' }                // genuinely new
  ], s);
  eq(res.created, 1); eq(res.skipped, 2);
  eq(s.doc.leads.length, 2);
  eq(s.doc.leads[1].name, 'Carol');
});
await t('importLeads: a row with no phone and no email is skipped at write time too', async () => {
  const s = fakeStore({ leads: [], clients: [] });
  const res = await importLeads([{ name: 'Ghost' }], s);
  eq(res.created, 0); eq(res.skipped, 1);
  eq(s.doc.leads.length, 0);
});
await t('importLeads: nothing to do writes nothing at all', async () => {
  const s = fakeStore({ leads: [{ id: 1 }], clients: [] });
  const res = await importLeads([], s);
  eq(res.created, 0);
  eq(s.doc.leads.length, 1);
});
t('importLeads: one transaction, ids from nextId', () => {
  const mod = src('src/lib/leadImport.js');
  eq((mod.match(/await patchData\(/g) || []).length, 1, 'exactly one write, never one per row');
  ok(mod.includes("nextId(raw, 'leads')"), 'new ids come from the counter-aware nextId, not max+1 over the array');
  ok((mod.match(/^import .*$/gm) || []).every((l) => /from '\.\/data\/core\.js'/.test(l)),
     'the module imports only the pure id helper, so it can be tested and stays off the boot path');
  ok(!mod.includes('sendSMS'), 'importing contacts nobody');
});

// ─── the door ─────────────────────────────────────────────────────────────
t('Leads: the import door exists and the disconnected-form notice points at it', () => {
  const route = src('src/routes/Leads.svelte');
  ok(route.includes("import LeadImport from '../lib/LeadImport.svelte';"), 'mounted');
  ok(route.includes('<LeadImport bind:open={importOpen} />'), 'bound');
  ok(route.includes('class="door-act"'), 'the notice offers the import');
  const store = src('src/lib/store.svelte.js');
  ok(!store.includes('importLeads'), 'the recovery tool stays off the boot path');
});

// ─── the legacy spelling ─────────────────────────────────────────────────
t('Leads: a lead marked "won" reads as booked, not as a new request', () => {
  const route = src('src/routes/Leads.svelte');
  ok(/=== 'won'\) l\.status = 'booked'/.test(route), 'the list files it with the booked ones');
  ok(/=== 'won' \? 'booked'/.test(src('src/lib/LeadDrill.svelte')), 'and the lead sheet agrees');
  ok(/kpis\.won \+ kpis\.lost < 3/.test(route), 'no win rate off fewer than three decisions');
});

console.log(`lead-import: ${pass} pass, ${fail} fail`);
for (const f of failures) console.log('  ✗ ' + f);
process.exit(fail ? 1 : 0);
