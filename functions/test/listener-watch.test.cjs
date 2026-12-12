'use strict';
const W = require('../lib/listener-watch.js');
let pass = 0, fail = 0; const failures = [];
const eq = (a, b, m) => { if (JSON.stringify(a) === JSON.stringify(b)) pass++; else { fail++; failures.push(`${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); } };
const kind = (d) => (d ? d.kind : null);

const now = Date.UTC(2026, 11, 12, 19, 0);   // 2pm in Toronto
const min = 60000;
const mac = (o = {}) => ({ label: "Sam's Mac mini", beats: true, lastSeen: now - 5 * min, health: 'ok', ...o });

eq(W.cleanBeat(null), null, 'no beat object → null');
eq(W.cleanBeat({ health: 'hacked', version: 'x'.repeat(50) }), { health: 'ok', version: 'x'.repeat(20) }, 'unknown health reads as ok, version capped');
eq(W.beatUpdate({ health: 'ok' }, { health: 'paused', version: '1' }, now).healthSince, now, 'a change of health starts its clock');
eq(W.beatUpdate({ health: 'ok' }, { health: 'ok', version: '1' }, now).healthSince, undefined, 'same health keeps its clock');

eq(W.decide({ label: 'Android', lastSeen: 0 }, now), null, 'a device that never beat is never judged');
eq(W.decide(mac(), now), null, 'a healthy Mac says nothing');
eq(kind(W.decide(mac({ lastSeen: now - 30 * min }), now)), null, 'one missed beat is not yet a stall');
eq(kind(W.decide(mac({ lastSeen: now - 40 * min }), now)), 'stale', 'two missed beats is a stall');
eq(W.decide(mac({ lastSeen: now - 40 * min }), now).body.includes('1:20pm'), true, 'the stall says when it last checked in, Toronto time');
eq(W.decide(mac({ lastSeen: now - 40 * min, alerted: 'stale' }), now), null, 'a stall is told once');
eq(kind(W.decide(mac({ health: 'no-disk-access' }), now)), 'no-disk-access', 'lost Full Disk Access is told');
eq(kind(W.decide(mac({ health: 'error' }), now)), 'error', 'a read error is told');
eq(kind(W.decide(mac({ health: 'paused', healthSince: now - 60 * min }), now)), null, 'a short pause is left alone');
eq(kind(W.decide(mac({ health: 'paused', healthSince: now - 4 * 60 * min }), now)), 'paused', 'a long pause gets one reminder');
eq(kind(W.decide(mac({ alerted: 'stale' }), now)), 'back', 'after a stall, the first healthy look says it is back');
eq(kind(W.decide(mac({ health: 'no-disk-access', alerted: 'stale' }), now)), 'no-disk-access', 'back but broken tells the new problem');

if (fail) console.error(failures.map((f) => '  ✗ ' + f).join('\n'));
console.log(`listener-watch: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
