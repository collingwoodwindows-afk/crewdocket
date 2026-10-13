// The AI quote writer: what the model is shown, and what is kept of its
// answer — every price from the price book, nothing from the model.
//
//   node functions/test/aiquote.test.cjs

'use strict';
const Q = require('../lib/aiquote.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } }
function eq(got, want, name) { ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }

const settings = { pricing: {
  order: ['wc-both', 'gutters', 'screens', 'pressure', 'old'],
  catalog: {
    'wc-both': { label: 'Window cleaning · both sides', unit: 'per window', rate: 12 },
    gutters: { label: 'Gutter cleaning', unit: 'flat', rate: 175 },
    screens: { label: 'Screen cleaning', unit: 'per screen' },
    pressure: { label: 'Pressure washing', unit: 'per hour', rate: 110 },
    old: { label: 'Old', unit: 'flat', rate: 5, hidden: true },
    skylights: { label: 'Skylight cleaning', unit: 'each', rate: 35 }
  }
} };
const cat = Q.catalogForAi(settings);
eq(cat.map((c) => c.key), ['wc-both', 'gutters', 'screens', 'pressure', 'skylights'], 'the price book in its order; hidden left out; extras after');
eq(cat.find((c) => c.key === 'screens').rate, null, 'an unpriced service has no price');

const fromApp = Q.catalogFromBook([
  { key: 'wc-both', label: 'Window cleaning · both sides', unit: 'per window', rate: 12, priced: true },
  { key: 'wc-ext', label: 'Window cleaning · exterior', unit: 'per window', rate: 0, priced: false },
  { key: 'gone', label: 'Gone', unit: 'flat', rate: 9, priced: true, hidden: true },
  { key: 'custom', label: 'Sneaky', unit: 'flat', rate: 1 },
  { key: 'wc-both', label: 'Dupe', unit: 'flat', rate: 1 },
  { key: 'big', label: 'x'.repeat(300), unit: 'flat', rate: 1e9 },
  null, 'nope'
]);
eq(fromApp.map((c) => [c.key, c.rate]), [['wc-both', 12], ['wc-ext', null], ['big', null]], "the app's live book: hidden, custom, duplicates and junk left out; unpriced and silly prices have no price");
ok(fromApp[2].label.length === 80, 'a long name is clipped');

const schema = Q.draftSchema(cat.map((c) => c.key));
eq(schema.properties.lines.items.properties.key.enum, ['wc-both', 'gutters', 'screens', 'pressure', 'skylights', 'custom'], 'the model can only name a real service or "custom"');
ok(schema.additionalProperties === false && schema.properties.lines.items.additionalProperties === false, 'strict: no extra fields (no prices)');
ok(!JSON.stringify(Q.userPrompt(cat, 'x')).includes('175'), 'the model is never shown prices');
ok(Q.userPrompt(cat, 'x'.repeat(5000)).length < 2600, 'the job text is clipped');

const raw = { lines: [
  { key: 'wc-both', qty: 22, description: 'Windows, both sides — 22', rate: 1, amount: 1 },
  { key: 'gutters', qty: 2.4, description: '' },
  { key: 'screens', qty: 22, description: 'Screens — 22' },
  { key: 'pressure', qty: 3, description: 'Driveway wash' },
  { key: 'custom', qty: 1, description: 'Remove bird nest from vent' },
  { key: 'made-up', qty: 1, description: 'nope' },
  { key: 'custom', qty: 1, description: '' },
  { key: 'skylights', qty: -3, description: 'Skylight' },
  null
], questions: ['How many storeys?', '', 'x'.repeat(400)] };
const d = Q.priceDraft(raw, cat);
eq(d.lines.map((l) => [l.key, l.qty, l.rate, l.amount, l.priced]), [
  ['wc-both', 22, 12, 264, true],
  ['gutters', 2, 175, 350, true],
  ['screens', 22, 0, 0, false],
  ['pressure', 3, 110, 330, true],
  [null, 1, 0, 0, false],
  ['skylights', 1, 35, 35, true]
], 'prices from the price book only; flat services are whole numbers; unknown keys and empty customs dropped; a bad quantity becomes 1');
eq(d.lines[1].description, 'Gutter cleaning', 'a line with no description takes the service name');
eq(d.questions.length, 2, 'blank questions dropped');
ok(d.questions[1].length === 160, 'a long question is clipped');
eq(Q.priceDraft(null, cat), { lines: [], questions: [] }, 'nothing back, nothing drafted');
eq([Q.kindOf('per window'), Q.kindOf('flat'), Q.kindOf('per visit'), Q.kindOf('per hour')], ['count', 'fixed', 'fixed', 'rate'], 'unit kinds');

// Photos of the property.
const jpg = { media_type: 'image/jpeg', data: 'AAAA' };
eq(Q.photoBlocks(undefined), { blocks: [] }, 'no photos is fine');
eq(Q.photoBlocks([jpg]).blocks[0], { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } }, 'a photo becomes an image block');
eq(Q.photoBlocks([jpg, jpg, jpg, jpg, jpg]).error, 'too-many-photos', 'four at most');
eq(Q.photoBlocks([{ media_type: 'image/svg+xml', data: 'AAAA' }]).error, 'bad-photo', 'only real photo formats');
eq(Q.photoBlocks([{ media_type: 'image/jpeg', data: 'x'.repeat(4 * 1024 * 1024) }]).error, 'bad-photo', 'not huge');
eq(Q.photoBlocks([{ media_type: 'image/jpeg', data: '<script>' }]).error, 'bad-photo', 'base64 only');
ok(/Photos of the property: 2/.test(Q.userPrompt(cat, '', { photos: 2 })) && /Quote what you see in the photos\./.test(Q.userPrompt(cat, '', { photos: 2 })), 'photos only: the model is told to quote what it sees');
ok(/Never count what you can't see as if you saw it/.test(Q.systemPrompt('window cleaning')), "and to ask about what the photos don't show");
ok(Q.systemPrompt('x') === Q.systemPrompt('x'), 'the system prompt is stable (cacheable)');

console.log(`ai quote: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
