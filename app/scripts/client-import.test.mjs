// Bring the customer list you already have.
//
//   node app/scripts/client-import.test.mjs
//
// Typing a customer list in one at a time is what stops a business switching.
// Clients → Import reads the CSV that a spreadsheet, Jobber, Housecall Pro or
// Google Contacts exports, matches columns by their headers, dedupes by phone
// and email (against the book and within the file) and writes the rest.

import { parseClientFile, splitNew, clientFieldFor } from '../src/lib/clientImport.js';
import { loadStore, startBusiness } from './tools/ssr-store.mjs';

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else failures.push(name + (detail ? ' — ' + detail : '')); }
function eq(got, want, name) { ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }

// ── Headers ────────────────────────────────────────────────────────────────
eq(['E-mail Address', 'Mobile Phone', 'First Name', 'Surname', 'Company Name', 'Display Name', 'Postal Code', 'City', 'Province', 'Street'].map(clientFieldFor),
   ['email', 'phone', 'first', 'last', 'company', 'name', 'postal', 'city', 'region', 'street'], 'headers map by what they say');

// ── Jobber-style client export ─────────────────────────────────────────────
const jobber = [
  'J-ID,Display Name,Company Name,Title,First Name,Last Name,E-mails,Main Phone #s,Mobile Phone #s,Billing Street 1,Billing Street 2,Billing City,Billing Province,Billing Postal Code,Service Property Street 1,Service Property City,Service Property Province,Service Property Postal Code,Tags,Lead Source',
  '101,Dana Whitfield,,Mrs.,Dana,Whitfield,"dana@example.com, dana.w@work.example",,(705) 555-0142,PO Box 4,,Barrie,ON,L4M 1A1,14 Birch Lane,Barrie,ON,L4M 2B2,"VIP, Spring",Google',
  '102,Harbour Condos,Harbour Condos Inc.,,,,office@harbour.example,705-555-0199,,1 Bay St,,Barrie,ON,L4M 3C3,,,,,,'
].join('\n');
const j = parseClientFile(jobber);
eq(j.rows.length, 2, 'Jobber: two clients');
eq(j.rows[0], { name: 'Dana Whitfield', phone: '(705) 555-0142', email: 'dana@example.com', address: '14 Birch Lane, Barrie, ON, L4M 2B2', notes: '', tags: ['VIP', 'Spring'] },
   'Jobber: display name, the first email, the mobile, the SERVICE address over billing, tags; no ID/title/lead-source noise');
eq([j.rows[1].name, j.rows[1].phone, j.rows[1].address], ['Harbour Condos', '705-555-0199', '1 Bay St, Barrie, ON, L4M 3C3'], 'Jobber: a company client, billing address when there is no service one');
eq(j.columns.phone, 'Main Phone #s', 'the sheet can show which column became Phone');

// ── Housecall Pro-style ─────────────────────────────────────────────────────
const hcp = [
  'First Name,Last Name,Mobile Number,Home Number,Email,Address,City,State,Zip,Notes',
  'Pat,Doyle,,705-555-0143,pat@example.com,8 Cedar Court,Orillia,ON,L3V 1A1,Dog in the yard'
].join('\n');
eq(parseClientFile(hcp).rows[0], { name: 'Pat Doyle', phone: '705-555-0143', email: 'pat@example.com', address: '8 Cedar Court, Orillia, ON, L3V 1A1', notes: 'Dog in the yard' },
   'Housecall Pro: first+last, the home number when there is no mobile, street + city/state/zip, notes');

// ── Google Contacts ─────────────────────────────────────────────────────────
const google = [
  'Name,Given Name,Family Name,E-mail 1 - Type,E-mail 1 - Value,Phone 1 - Type,Phone 1 - Value,Address 1 - Type,Address 1 - Formatted,Address 1 - Street,Address 1 - City,Address 1 - Country',
  'Morgan Lee,Morgan,Lee,* Home,morgan@example.com,Mobile,+1 705-555-0177,Home,"22 Harbour Rd\nCollingwood ON L9Y 1A1\nCanada",22 Harbour Rd,Collingwood,Canada'
].join('\n');
eq(parseClientFile(google).rows[0], { name: 'Morgan Lee', phone: '+1 705-555-0177', email: 'morgan@example.com', address: '22 Harbour Rd, Collingwood ON L9Y 1A1, Canada', notes: '' },
   'Google Contacts: the value columns, never the "Mobile"/"* Home" type labels; the formatted address once');

// ── A paste out of a spreadsheet (tabs) ─────────────────────────────────────
const sheet = 'Customer\tPhone\tAddress\tWhat we do\nJordan Pike\t306 555 0181\t12 Elm St\tWeekly mow\n\t\t\t\nRiley Chen\t\t\tFall cleanup';
const s = parseClientFile(sheet);
eq(s.rows.map((r) => r.name), ['Jordan Pike', 'Riley Chen'], 'a spreadsheet paste: blank rows skipped');
eq(s.rows[0].notes, 'What we do: Weekly mow', "a column we don't know is kept in the notes, not dropped");

// ── Dedupe ──────────────────────────────────────────────────────────────────
const book = [{ name: 'Dana W', phone: '705.555.0142' }];
const d = splitNew([...j.rows, { name: 'Dana again', phone: '+1 (705) 555-0142' }, { name: 'Office twin', email: 'OFFICE@harbour.example' }], book);
eq(d.fresh.map((r) => r.name), ['Harbour Condos'], 'already in the book (any phone format), or twice in the file (any email case): skipped');
eq(d.dupes.length, 3, '…and counted');

// ── A real import through the store ─────────────────────────────────────────
const { server, S, memoryBackend } = await loadStore();
try {
  ok(await startBusiness(S, memoryBackend), 'a business loads');
  await S.createClient({ name: 'Dana Whitfield', phone: '705-555-0142' });
  const { importClients } = await import('../src/lib/clientImport.js');
  const rows = [...j.rows, ...parseClientFile(hcp).rows, ...s.rows];
  const res = await importClients(rows, { patchData: S.patchData, viewerName: S.viewerName });
  await new Promise((r) => setTimeout(r, 50));
  eq([res.created, res.skipped], [4, 1], 'four new clients, Dana skipped (already in the book)');
  const names = S.store.clients.map((c) => c.name).sort();
  eq(names, ['Dana Whitfield', 'Harbour Condos', 'Jordan Pike', 'Pat Doyle', 'Riley Chen'], 'the book has them, once each');
  const ids = S.store.clients.map((c) => c.id);
  ok(new Set(ids).size === ids.length, 'every client has its own number');
  ok(S.store.clients.filter((c) => c._createdBy === 'client-import').length === 4 && S.store.clients.every((c) => c.type === 'client'), 'stamped as imported, ordinary clients otherwise');
  const again = await importClients(rows, { patchData: S.patchData, viewerName: S.viewerName });
  eq([again.created, again.skipped], [1, 4], 'running it again adds only the one with no phone or email to match on');
} catch (e) {
  ok(false, 'store section could not run', e.stack || e.message);
} finally {
  await server.close();
}

console.log(`client import: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
process.exit(0);
