// A nameless lead is labelled by something you can act on.
//
//   node app/scripts/who-label.test.mjs
//
// A lead from a quick "New lead" or a phone call often has only a number.
// "Unnamed lead" told the office nothing; "(705) 555-0143" is someone to
// call. format.js whoLabel() is the one rule: name, else phone, else email.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { whoLabel } from '../src/lib/format.js';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

let pass = 0;
const failures = [];
function eq(got, want, name) { if (got === want) pass++; else failures.push(`${name} — want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

eq(whoLabel({ name: 'Pat Doyle', phone: '7055550143' }), 'Pat Doyle', 'a name wins');
eq(whoLabel({ name: '  ', phone: '+1 705-555-0143' }), '(705) 555-0143', 'no name: the number, formatted');
eq(whoLabel({ email: 'riley@example.com' }), 'riley@example.com', 'no number: the email');
eq(whoLabel({}), 'No name yet', 'nothing at all');
eq(whoLabel(null, 'Someone'), 'Someone', 'a caller-chosen fallback');

ok(!/'Unnamed lead'/.test(read('routes/Leads.svelte')) && (read('routes/Leads.svelte').match(/whoLabel\(l\)/g) || []).length === 3, 'the Leads board, list and cards use it');
ok(/title=\{whoLabel\(lead\)\}/.test(read('lib/LeadDrill.svelte')), 'so does the lead sheet');
ok(/const leadWho = \(l\) => whoLabel\(l\);/.test(read('routes/Dashboard.svelte')), 'and the dashboard rail');

console.log(`who label: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
