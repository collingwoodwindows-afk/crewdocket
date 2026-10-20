// A customer asked for another day: the office's yes or no, and the reply.
//
//   node scripts/day-ask.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import * as D from '../src/lib/dayAsk.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');
let pass = 0;
const failures = [];
const ok = (c, n, d = '') => { if (c) pass++; else failures.push(n + (d ? ' — ' + d : '')); };
const eq = (n, g, w) => ok(JSON.stringify(g) === JSON.stringify(w), n, `got ${JSON.stringify(g)}, want ${JSON.stringify(w)}`);

const job = { id: 5, date: '2026-10-16', time: '08:30', status: 'scheduled', changeAsk: { date: '2026-10-20', from: '2026-10-16', at: '2026-10-13T15:00:00Z' } };
ok(D.askPending(job), 'an unanswered ask');
ok(!D.askPending({ ...job, date: '2026-10-17' }), 'stale once the visit moved some other way');
ok(!D.askPending({ ...job, status: 'done' }) && !D.askPending({ ...job, changeAsk: null }) && !D.askPending({ ...job, changeAsk: { date: 'soon', from: '2026-10-16' } }), 'done, answered, or junk: nothing pending');
eq('oldest ask first; deleted jobs skipped', D.pendingAsks([
  { ...job, id: 1, changeAsk: { ...job.changeAsk, at: '2026-10-13T18:00:00Z' } }, { ...job, id: 2 }, { ...job, id: 3, deletedAt: 'x' }, { id: 4 }
]).map((j) => j.id), [2, 1]);

eq('yes: the day they picked, confirmed, the move kept on record, the ask answered', D.acceptPatch(job, 'NOW'), { date: '2026-10-20', status: 'confirmed', movedFrom: '2026-10-16', movedAt: 'NOW', movedReason: 'customer', changeAsk: null });

const today = '2026-10-13';
eq('the yes text', D.askReply({ yes: true, name: 'Priya', from: '2026-10-16', to: '2026-10-20', time: '08:30', business: 'Northfield Lawn', today }),
  "Hi Priya, done - we've moved your visit to Tue, Oct 20 at 8:30am. See you then! - Northfield Lawn");
eq('the no text', D.askReply({ yes: false, name: 'Priya', from: '2026-10-16', to: '2026-10-17', time: '', business: '', today }),
  "Hi Priya, sorry, we can't make Saturday work. We'll keep you on Friday - reply if that's a problem and we'll sort something out.");

// ── Wiring ───────────────────────────────────────────────────────────────
ok(/<DayAsk \{job\} client=\{c\} \/>/.test(read('lib/JobDrill.svelte')), 'the job sheet shows the ask');
const dash = read('routes/Dashboard.svelte');
ok(/key: 'day-asks'/.test(dash) && /label: 'Asked for another day'/.test(dash) && !/from '\.\.\/lib\/dayAsk\.js'/.test(dash), 'the dashboard lists them (without pulling the module onto the boot path)');
const page = read('lib/ClientHubPublic.svelte');
ok(/kind: 'move'/.test(page) && /kind: 'again'/.test(page) && /kind: 'days'/.test(page), 'their page asks for days, a move, the same again');
ok(/waiting to hear back/.test(page), 'and says it\'s waiting on the business');
const sheet = read('lib/DayAsk.svelte');
ok(/acceptPatch\(/.test(sheet) && /changeAsk: null/.test(sheet) && /handoff: true/.test(sheet) && /reach\.blocked/.test(sheet), 'yes moves it, no clears it; the reply goes one tap at a time, never to an opted-out number');

ok(/list\(hub\?\.upcoming\)\.filter\(\(u\) => [^\n]*String\(u\.date \|\| ''\) >= today\)/.test(page) && /timeZone: hub\?\.business\?\.timeZone/.test(page),
  'a visit whose day has passed since the snapshot is not "coming up" (business time zone)');

console.log(`day ask: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
