'use strict';
const A = require('../lib/ambient.js');
let pass = 0, fail = 0; const failures = [];
const eq = (a, b, m) => { if (JSON.stringify(a) === JSON.stringify(b)) pass++; else { fail++; failures.push(`${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); } };
const ok = (c, m) => eq(!!c, true, m);
const GM = 'com.google.android.apps.messaging';

// cleanItems
const items = A.cleanItems([
  { app: GM, title: 'Sarah K', text: 'Thursday at 10 works, $260 is fine', ts: 1000 },
  { app: 'com.evil.app', title: 'x', text: 'y' },
  { app: GM, title: '', text: 'no title' },
  { app: GM, title: 'Mom', text: '' },
  null
]);
eq(items.length, 1, 'only known apps with a title and text are kept');
eq(items[0].sender, 'Sarah K', 'sender falls back to the title');
eq(items[0].me, false, 'me defaults to false');
eq(A.cleanItems(Array(40).fill({ app: GM, title: 'a', text: 'b' })).length, A.MAX_ITEMS, 'uploads are capped');
eq(A.cleanItems('nope'), [], 'junk body → nothing');
eq(A.cleanItems([{ app: GM, title: 'a', text: 'x'.repeat(900) }])[0].text.length, 600, 'long text is cut');

// threadKey
eq(A.threadKey(GM, 'Sarah K'), A.threadKey(GM, 'sarah k'), 'thread id ignores case');
ok(A.threadKey(GM, 'Sarah K') !== A.threadKey('com.whatsapp', 'Sarah K'), 'different apps are different threads');

// mergeThread
const m1 = A.mergeThread([], [{ sender: 'S', text: 'hi', me: false, ts: 60000 }, { sender: 'S', text: 'hi', me: false, ts: 61000 }]);
eq(m1.length, 1, 'the same message twice in a minute is kept once');
const many = Array.from({ length: 30 }, (_, i) => ({ sender: 'S', text: 'm' + i, me: false, ts: i * 120000 }));
const m2 = A.mergeThread([], many);
eq([m2.length, m2[0].text, m2[19].text], [20, 'm10', 'm29'], 'keeps the newest 20, oldest first');

// worthAsking
eq(A.worthAsking([{ text: 'Thursday at 10 works', me: false }]), true, 'a day and time → ask');
eq(A.worthAsking([{ text: 'lol ok love you', me: false }]), false, 'chit-chat → no model call');
eq(A.worthAsking([{ text: 'Can you come by?', me: false }, { text: 'Thursday at 10 then, $280', me: true }]), true, 'the owner settling it counts too');
eq(A.cleanItems([{ app: 'com.apple.MobileSMS', title: '+17055550144', text: 'hi' }]).length, 1, 'iMessage from the Mac is a known source');
eq(A.worthAsking([]), false, 'empty → no');

// parseVerdict
eq(A.parseVerdict('{"action":"book","summary":"Sarah: Thu 10am, windows, $260","customer":"Sarah","when":"Thu 10am","price":260,"confidence":0.9}'),
  { stage: 'agreed', action: 'book', service: '', changes: [], summary: 'Sarah: Thu 10am, windows, $260', customer: 'Sarah', when: 'Thu 10am', price: 260, confidence: 0.9 }, 'a booking verdict');
eq(A.parseVerdict('{"stage":"negotiating","action":"book","summary":"x","confidence":0.9}').action, 'none', 'still negotiating never asks the owner');
eq(A.parseVerdict('{"stage":"changed","action":"reschedule","summary":"x","changes":["Tuesday → Thursday","Gutters dropped","$420 → $280","extra"],"confidence":0.9}').changes.length, 3, 'up to three changes');
eq(A.evidence({ msgs: [{ text: 'a', me: false }, { text: 'b', me: true }, { text: 'c', me: false }, { text: 'd', me: false }] }), ['c', 'd'], 'proof is the customer\'s last two messages');
ok(A.prompt({ app: 'com.whatsapp', title: 'S', msgs: [] }, 'today', { stage: 'negotiating', summary: 'Tue $420' }).includes('negotiating: Tue $420'), 'the last understanding is passed back in');
eq(A.parseVerdict('Sure! {"action":"none","summary":"","confidence":1}').action, 'none', 'JSON inside prose is found');
eq(A.parseVerdict('{"action":"buy_bitcoin"}'), null, 'an unknown action is refused');
eq(A.parseVerdict('not json'), null, 'no JSON → null');
eq(A.parseVerdict('{"action":"book","summary":"x","price":-5,"confidence":7}').price, null, 'a negative price is dropped');
eq(A.parseVerdict('{"action":"book","summary":"x","confidence":7}').confidence, 1, 'confidence is clamped');

// worthPinging + summaryKey
eq(A.worthPinging({ action: 'book', summary: 'x', confidence: 0.8 }), true, 'sure booking → ping');
eq(A.worthPinging({ action: 'book', summary: 'x', confidence: 0.4 }), false, 'unsure → no ping');
eq(A.worthPinging({ action: 'none', summary: 'x', confidence: 1 }), false, 'none → no ping');
eq(A.summaryKey('t', { action: 'book', summary: 'Sarah  Thu' }), A.summaryKey('t', { action: 'book', summary: 'sarah thu' }), 'same pickup → same key');

// prompt + seed
const thread = { app: GM, title: 'Sarah K', msgs: [{ sender: 'Sarah K', text: 'Can you do Thursday?', me: false }, { sender: 'me', text: 'Yes 10am, $260', me: true }] };
ok(A.prompt(thread, 'Wednesday, December 2, 2026').includes('Owner: Yes 10am, $260'), 'the owner\'s side is labelled');
ok(A.seedPrompt(thread, { action: 'book' }).startsWith('Book this. From my Messages conversation with Sarah K'), 'seed starts with the ask');

eq(A.urgent({ stage: 'agreed', when: 'tomorrow 9am', summary: 'x' }), true, 'tomorrow interrupts');
eq(A.urgent({ stage: 'agreed', when: 'Thu Dec 10', summary: 'Sarah: Thu Dec 10, windows' }), false, 'next week waits for the roundup');
eq(A.urgent({ stage: 'cancelled', when: 'next month', summary: 'x' }), true, 'a cancellation always interrupts');

if (fail) console.error(failures.map((f) => '  ✗ ' + f).join('\n'));
console.log(`ambient: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
