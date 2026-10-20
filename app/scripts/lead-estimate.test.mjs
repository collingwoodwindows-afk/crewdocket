// Instant estimates on the request form. The form shows a price from the
// business's price book; the server recomputes it from the published prices
// and keeps only its own figures. Both halves must agree to the cent.
//
//   node scripts/lead-estimate.test.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import * as A from '../src/lib/leadEstimate.js';

const require = createRequire(import.meta.url);
const S = require('../../functions/lib/estimate.js');
const L = require('../../functions/lib/leads.js');
const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

let pass = 0;
const failures = [];
const ok = (c, n, d = '') => { if (c) pass++; else failures.push(n + (d ? ' — ' + d : '')); };
const eq = (n, g, w) => ok(JSON.stringify(g) === JSON.stringify(w), n, `got ${JSON.stringify(g)}, want ${JSON.stringify(w)}`);

// ── Units ─────────────────────────────────────────────────────────────────
for (const [u, kind, noun] of [
  ['per window', 'count', 'windows'], ['per sq ft', 'count', 'sq ft'], ['per linear foot', 'count', 'feet'],
  ['per screen', 'count', 'screens'], ['per pane', 'count', 'panes'], ['each', 'count', 'items'], ['per room', 'count', 'rooms'],
  ['per storey', 'count', 'storeys'], ['per box', 'count', 'boxes'], ['per category', 'count', 'categories'],
  ['flat', 'fixed', null], ['per visit', 'fixed', null], ['per season', 'fixed', null], ['', 'fixed', null],
  ['per hour', 'rate', null], ['hourly', 'rate', null], ['per day', 'rate', null]
]) {
  eq(`${u || '(none)'} is ${kind}`, [A.unitKind(u), S.unitKind(u)], [kind, kind]);
  if (noun) eq(`${u} counts ${noun}`, [A.unitNoun(u), S.unitNoun(u)], [noun, noun]);
}

// ── Publishing ────────────────────────────────────────────────────────────
const book = [
  { key: 'wc-int', label: 'Window cleaning · interior', rate: 6, unit: 'per window', priced: true },
  { key: 'wc-both', label: 'Window cleaning · both sides', rate: 12, unit: 'per window', priced: true },
  { key: 'wc-ext', label: 'Window cleaning · exterior', rate: 0, unit: 'per window', priced: false },
  { key: 'gutters', label: 'Gutter cleaning', rate: 175, unit: 'flat', priced: true },
  { key: 'pressure', label: 'Pressure washing', rate: 110, unit: 'per hour', priced: true },
  { key: 'old', label: 'Old thing', rate: 50, unit: 'flat', priced: true, hidden: true },
  { key: 'minimum-visit', label: 'Minimum visit charge', rate: 120, unit: 'flat', priced: true },
  { key: 'trip', label: 'Trip fee', rate: 25, unit: 'flat', priced: true }
];
const pricing = A.buildFormPricing(book);
eq('services group their priced variants under the name the form shows', Object.keys(pricing.services), ['Window cleaning', 'Gutter cleaning', 'Pressure washing']);
eq('…with each variant, rate and unit', pricing.services['Window cleaning'], [
  { key: 'wc-int', variant: 'interior', rate: 6, unit: 'per window' }, { key: 'wc-both', variant: 'both sides', rate: 12, unit: 'per window' }]);
eq('an unpriced variant, a hidden service and fees never show', JSON.stringify(pricing).includes('wc-ext') || JSON.stringify(pricing).includes('old') || JSON.stringify(pricing).includes('trip'), false);
eq('the minimum visit charge rides along', pricing.minimum, 120);

// ── The estimate, both halves ─────────────────────────────────────────────
const cases = [
  ['18 windows both sides + gutters', [{ service: 'Window cleaning', key: 'wc-both', qty: 18 }, { service: 'Gutter cleaning', key: 'gutters' }], 391, false],
  ['a small job lifts to the minimum', [{ service: 'Window cleaning', key: 'wc-int', qty: 5 }], 120, true],
  ['hourly is shown, not added', [{ service: 'Pressure washing', key: 'pressure', qty: 3 }, { service: 'Gutter cleaning', key: 'gutters' }], 175, false],
  ['a key from another service is refused', [{ service: 'Gutter cleaning', key: 'wc-both', qty: 100 }], 0, false],
  ['no quantity, no line', [{ service: 'Window cleaning', key: 'wc-both' }], 0, false],
  ['a silly quantity is refused', [{ service: 'Window cleaning', key: 'wc-both', qty: 1e9 }], 0, false],
  ['a negative quantity is refused', [{ service: 'Window cleaning', key: 'wc-both', qty: -4 }], 0, false],
  ['the same row twice counts once', [{ service: 'Gutter cleaning', key: 'gutters' }, { service: 'Gutter cleaning', key: 'gutters' }], 175, false],
  ['a made-up service is ignored', [{ service: '__proto__', key: 'x', qty: 1 }, { service: 'constructor', key: 'x' }], 0, false]
];
for (const [name, picks, total, minimumApplied] of cases) {
  const a = A.computeEstimate(pricing, picks);
  const s = S.computeEstimate(pricing, picks);
  eq(`${name}: the form and the server agree`, JSON.stringify(a), JSON.stringify(s));
  eq(`${name}: total`, [a.total, a.minimumApplied], [total, minimumApplied]);
}
eq('hourly lands in rateOnly', A.computeEstimate(pricing, [{ service: 'Pressure washing', key: 'pressure' }]).rateOnly.map((r) => r.key), ['pressure']);

// ── The server keeps only its own numbers ─────────────────────────────────
const form = { services: ['Window cleaning', 'Gutter cleaning'], showPrices: true, pricing, business: { taxLabel: 'HST' } };
const good = { name: 'Dana Whitfield', phone: '705-555-0142', elapsedMs: 9000 };
const v = L.validateRequest({ ...good, estimate: [{ service: 'Window cleaning', key: 'wc-both', qty: 18, amount: 1, rate: 0.01 }] }, form).value;
eq('the stored estimate is recomputed (the customer sent $0.01 a window)', [v.estimate.total, v.estimate.lines[0].rate, v.estimate.taxLabel], [216, 12, 'HST']);
eq('a form with prices off keeps no estimate', L.validateRequest({ ...good, estimate: [{ service: 'Window cleaning', key: 'wc-both', qty: 18 }] }, { ...form, showPrices: false }).value.estimate, null);
eq('no estimate sent, none kept', L.validateRequest(good, form).value.estimate, null);
const lead = L.newLead(7, v, '2026-10-08T12:00:00Z', 'f');
eq('the lead carries it', lead.estimate.total, 216);
ok(lead.notes.includes('Estimate shown: $216.00 before HST') && lead.notes.includes('18 windows · Window cleaning, both sides'), 'and its notes say what was shown', lead.notes);
ok(L.pushText(v).body.includes('est. $216'), 'the office push says it', L.pushText(v).body);

// ── Into a quote ──────────────────────────────────────────────────────────
const items = A.estimateItems(v.estimate);
eq('the quote starts with the lines the customer saw', items.map((i) => [i.description, i.qty, i.rate, i.amount, i.kind]), [['Window cleaning · both sides', 18, 12, 216, 'item']]);
ok(items.every((i) => typeof i._key === 'string' && i._key), 'each line has a stable key for the builder');

// ── Wiring ───────────────────────────────────────────────────────────────
ok(/\.\.\.formPayload\(\)/.test(read('lib/leadForm.js')), 'the form publishes its prices with everything else');
ok(/rawOverride\('leadForm\.showPrices'\) === true/.test(read('lib/leadForm.js')), 'prices are off unless the owner turns them on');
ok(/<LeadFormSync \/>/.test(read('lib/AuthedRoot.svelte')), 'a price-book change republishes the form');
ok(/estimate: picks/.test(read('lib/LeadFormPublic.svelte')), 'the form sends its picks, not its figures');
ok(/estimateItems\(lead\.estimate\)/.test(read('lib/LeadDrill.svelte')), 'Quote it starts from the estimate');

// ── The business page above the form ─────────────────────────────────────
const pub = read('lib/LeadFormPublic.svelte');
ok(/class="lf-site"/.test(pub) && /Serving \{areaLine\}/.test(pub), 'the form link opens as the business page: about, area, services, reviews');
ok(/bizRaw\.serviceArea \? area/.test(pub), '…and says the town once: a derived area hides when the tagline already names it');
const biz = await import('../src/lib/business.js');
ok(biz.PUBLIC_BUSINESS_KEYS.includes('about') && biz.PUBLIC_BUSINESS_KEYS.includes('serviceArea'), 'the about line and service area are published with the form');
ok(biz.BUSINESS_SETTINGS_SPECS.some((s) => s.path === 'business.about') && biz.BUSINESS_SETTINGS_SPECS.some((s) => s.path === 'business.serviceArea'), 'the owner can write both in Settings');

console.log(`lead estimate: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
