// Who a text says it's from, and who it says hello to.
//
// Walking a crew member's day: Jules tapped On my way and the text, leaving
// Jules's own phone, read "Hi Hal Whitmore, it's Dana - on our way". Two
// faults: the full name in the greeting, and the owner's name on a text the
// owner never sent. greetName/greetClient are the one greeting rule; signAs
// signs a crew member's template with their own name.
//
//   node scripts/crew-signoff.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { greetName, greetClient } from '../src/lib/format.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else failures.push(name + (detail ? ' — ' + detail : ''));
}
const eq = (name, got, want) => ok(got === want, name, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// ─── 1. Greeting ──────────────────────────────────────────────────────────
eq('a full name greets by first name', greetName('Hal Whitmore'), 'Hal');
eq('a title keeps the surname', greetName('Mrs. McCrae'), 'Mrs. McCrae');
eq('an address-shaped record greets "there"', greetName('141 Craigleith Road'), 'there');
eq('an email greets "there"', greetName('hal@example.com'), 'there');
eq('nothing greets "there"', greetName(''), 'there');
eq('a company is "there", never its first word', greetClient({ name: 'Harbour Point Dental', type: 'commercial' }), 'there');
eq('a client record greets by first name', greetClient({ name: 'Nadia Osei' }), 'Nadia');
eq('no client record falls back to the job\'s name', greetClient(null, 'Owen Pratt'), 'Owen');

// ─── 2. One greeting rule ─────────────────────────────────────────────────
ok(/export const firstName = greetName/.test(read('lib/drafts.svelte.js')), 'drafts greets with the same rule, not a copy of it');

// ─── 3. Crew sign their own texts ─────────────────────────────────────────
const comms = read('lib/comms.svelte.js');
ok(/export function signAs\(body, first\)/.test(comms), 'there is one way to sign a template as the sender');
ok(/replace\(\/\\\{owner\\\}\/g, who\)/.test(comms), '…and it replaces {owner}, nothing else');
const ds = read('lib/DaySheet.svelte');
ok(/crewView \? signAs\(body, greetName\(viewerName\(\)\)\) : body/.test(ds), 'the Day sheet signs a crew member\'s on-my-way and wrap-up with their name');
ok(/name:\s+greetClient\(c, j\.clientName\)/.test(ds), 'the Day sheet greets the client by first name');
const jd = read('lib/JobDrill.svelte');
ok(/canManage\(\) \? tpl\.body : signAs\(tpl\.body, greetName\(viewerName\(\)\)\)/.test(jd), 'the job sheet signs a crew member\'s on-my-way with their name');
ok(/name:\s+greetClient\(c, job\.clientName\)/.test(jd), 'the job sheet greets the client by first name');

// ─── 3b. Every customer text greets the same way ──────────────────────────
// Invoice and quote bodies split the first word ("Hi Harbour," to a dental
// office); composer contexts passed full names and raw ISO dates.
const inv = read('lib/InvoiceDrill.svelte');
ok(!inv.includes(".split(/\\s+/)[0] || 'there'"), 'invoice texts use the greeting rule, not the first word');
ok(/context=\{\{ name: greetClient\(c\), total: moneyExact\(due\) \}\}/.test(inv), "the invoice composer greets by first name");
const qd = read('lib/QuoteDrill.svelte');
ok(/const firstName = c \? greetClient\(c\) : greetName\(contactName\);/.test(qd), 'the quote text greets by first name');
const cm = read('routes/Comms.svelte');
ok(/date: next\?\.date \? relativeDay\(next\.date\) : ''/.test(cm), 'the Comms composer fills {date} in words, not 2026-10-09');
ok(/date: job\.date \? relativeDay\(job\.date\) : ''/.test(jd), 'so does the job composer');

// ─── 3c. No hand-rolled "Hi {first word}" left in anything that gets sent ─
for (const rel of ['routes/Comms.svelte', 'routes/Invoices.svelte', 'lib/ChaseQueue.svelte', 'lib/NightBoard.svelte',
                   'lib/JobDrill.svelte', 'lib/InvoiceDrill.svelte', 'lib/comms/ContextRail.svelte']) {
  const src = read(rel);
  const handRolled = [".split(' ')[0] || 'there'", ".split(/\\s+/)[0] || 'there'", "Hi ${(c.name || '').split", "name.split(' ')[0]"]
    .filter((frag) => src.includes(frag));
  ok(handRolled.length === 0, `${rel} greets through the shared rule`, handRolled.join(' | '));
}
ok(!/quick reminder —/.test(read('routes/Comms.svelte')), 'the Comms quick replies stay GSM-7 (no em dash)');

// ─── 4. The ladder doesn't offer a step that already passed ───────────────
ok(/\{#if !j\.omwAt && !j\.arrivedAt && !j\.startedAt\}/.test(ds), 'On my way leaves the Day sheet once the crew is on site');

console.log(`crew signoff: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
