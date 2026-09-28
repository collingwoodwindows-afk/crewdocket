// Texting without a business number: one-person sends hand off to the phone's
// Messages app; group sends, scheduled texts and the outbox are refused.
//
//   node app/scripts/texting-handoff.test.mjs
//
// Source-level: the send path needs the whole store to run, and the campaign
// and data-layer suites already exercise it with a number. What this file
// holds is WHICH callers may hand off — the thing a refactor can quietly break.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else { fail++; failures.push(name); } }

const comms = read('lib/comms.svelte.js');
const send = comms.slice(comms.indexOf('export async function sendSMS('));
const beforeFetch = send.slice(0, send.indexOf('fetch('));

ok(/export function inAppTexting\(\)/.test(comms), 'there is one answer to "can this business text from the app"');
ok(/settings\?\.texting/.test(comms), '…read from the business settings the server writes');
ok(/handoff = false/.test(send), 'hand-off is opt-in: a caller that says nothing is refused, never handed off');
ok(beforeFetch.includes('if (!inAppTexting())'), 'the check comes before anything is sent to the server');
ok(/scheduledFor\)[\s\S]{0,200}no-number/.test(beforeFetch), 'a scheduled text without a number is refused');
ok(/code: 'no-number'/.test(beforeFetch), 'the refusal has its own reason code');
ok(/sms:\$\{to\}\?&body=/.test(comms), 'the hand-off link works on iPhone and Android alike');

// One person, one tap: these may hand off.
for (const rel of ['lib/SendComposer.svelte', 'lib/comms/ConversationPane.svelte', 'routes/Comms.svelte',
                   'lib/NightBoard.svelte', 'lib/drafts.svelte.js']) {
  const src = read(rel);
  ok(/handoff: true/.test(src), `${rel} hands a single text to the phone`);
}
// Said honestly: a hand-off is never announced as "Sent".
for (const rel of ['lib/SendComposer.svelte', 'lib/comms/ConversationPane.svelte', 'routes/Comms.svelte',
                   'lib/NightBoard.svelte', 'lib/DraftsPanel.svelte']) {
  ok(/handedOff\)\s*\{?\s*toast\.info\(handoffSentence\(/.test(read(rel)), `${rel} says "opened in Messages", not "Sent"`);
}
// Many people, or nobody pressing a button: these must never hand off.
for (const rel of ['lib/campaigns.svelte.js', 'routes/Invoices.svelte', 'lib/ChaseQueue.svelte']) {
  ok(!/handoff: true/.test(read(rel)), `${rel} does not hand off (it sends to many)`);
}
{
  // The day sheet sends one customer's on-my-way or wrap-up text (those hand
  // off) and texts the whole crew their sheets (that one never may).
  const day = read('lib/DaySheet.svelte');
  const fanOut = day.slice(day.indexOf('const plan = planFor(blocks);'), day.indexOf('const plan = planFor(blocks);') + 1200);
  ok(fanOut.length > 100 && !/handoff: true/.test(fanOut), "the crew's morning texts do not hand off");
  ok((day.match(/handoff: true/g) || []).length === 2, 'on-my-way and wrap-up hand off, nothing else on the sheet');
}
const outbox = comms.slice(comms.indexOf('async function flushNetFailed'), comms.indexOf('async function flushNetFailed') + 1500);
ok(!/handoff: true/.test(outbox), 'the offline outbox never hands off (nobody pressed anything)');

console.log(`\ntexting hand-off: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
