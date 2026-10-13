// Quote templates: what a template keeps, what using one does, and the list.
//
//   node scripts/quote-templates.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import * as T from '../src/lib/quoteTemplates.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');
let pass = 0;
const failures = [];
const ok = (c, n, d = '') => { if (c) pass++; else failures.push(n + (d ? ' — ' + d : '')); };
const eq = (n, g, w) => ok(JSON.stringify(g) === JSON.stringify(w), n, `got ${JSON.stringify(g)}, want ${JSON.stringify(w)}`);

const q = {
  num: 1004, clientId: 7, clientName: 'Priya Nand', title: 'Spring cleanup package', service: 'Spring cleanup',
  bullets: ['Beds edged', '', 'Leaves bagged'], bulletsTitle: "What's included", notes: 'Two-person crew, about 4 hours.',
  terms: 'Due on completion.', depositPct: 25, selectedTier: 'better', internalNotes: 'haggles'
};
const items = [
  { _key: 'a', kind: 'item', description: 'Spring cleanup', qty: 4, rate: 60, amount: 240, unit: 'per hour', serviceKey: 'spring-cleanup' },
  { _key: 'b', kind: 'item', description: 'Mulch', qty: 3, rate: 85, amount: 255, tier: 'better', optRate: 85 },
  { _key: 'c', kind: 'item', description: 'Aeration', qty: 1, rate: 0, amount: 0, optional: true, selected: false, optRate: 90 },
  { _key: 'd', kind: 'discount', description: 'Returning customer', percent: true, qty: 1, rate: 10, amount: 0 },
  { _key: 'e', kind: 'item', description: '', qty: 1, rate: 0 },
  { _key: 'f', kind: 'item', description: 'Sneaky', qty: 1, rate: 1, amount: 1, clientId: 99, __proto__: { x: 1 } }
];
const t = T.templateFromQuote(q, items, '  Spring package  ', { id: 'tabc1234567', nowIso: '2026-10-13T12:00:00Z' });
eq('kept: the name, the lines (no row keys, no strays), packages and extras', [t.name, t.items.length, t.items.some((i) => '_key' in i || 'clientId' in i)], ['Spring package', 5, false]);
eq('a package line and an extra keep their flags', [t.items[1].tier, t.items[1].optRate, t.items[2].optional, t.items[2].selected, t.items[3].percent], ['better', 85, true, false, true]);
eq('what\'s included, notes, terms, deposit, the package shown — not the customer or the private notes', [t.bullets, t.notes, t.terms, t.depositPct, t.selectedTier, 'clientId' in t, 'internalNotes' in t],
  [['Beds edged', 'Leaves bagged'], 'Two-person crew, about 4 hours.', 'Due on completion.', 25, 'better', false, false]);
eq('no name given: the quote\'s title', T.templateFromQuote(q, items, '', { id: 'x', nowIso: '' }).name, 'Spring cleanup package');
ok(/^t[a-z0-9]{10}$/.test(T.newTemplateId()), 'ids are valid settings keys');

// Using one.
let n = 0;
const key = () => 'k' + (++n);
const onEmpty = T.applyTemplate(t, [], key);
eq('on an empty quote: every line, with fresh row keys', [onEmpty.added, onEmpty.patch.items.map((i) => i._key)], [5, ['k1', 'k2', 'k3', 'k4', 'k5']]);
eq('…and the rest of the quote', [onEmpty.patch.bullets, onEmpty.patch.notes, onEmpty.patch.terms, onEmpty.patch.depositPct, onEmpty.patch.selectedTier], [t.bullets, t.notes, t.terms, 25, 'better']);
const onto = T.applyTemplate(t, [{ _key: 'z', description: 'Already here', qty: 1, rate: 5, amount: 5 }], key);
eq('on a quote with lines: the lines are added after, nothing else is touched', [onto.patch.items.length, onto.patch.items[0]._key, Object.keys(onto.patch)], [6, 'z', ['items']]);

// The list.
const settings = { quoteTemplates: {
  tolder000001: { ...t, name: 'Older', savedAt: '2026-01-01' },
  tnewer000001: { ...t, name: 'Newer', savedAt: '2026-10-01' },
  tremoved0001: null,
  tempty000001: { name: 'Empty', items: [] },
  'bad key': { ...t, name: 'Bad' }
} };
eq('newest first; removed, empty and malformed ones left out', T.listTemplates(settings).map((x) => x.name), ['Newer', 'Older']);
eq('no templates yet', T.listTemplates({}), []);
eq('the summary line', T.templateSummary(t), '5 lines · 1 package · $241');

// Wiring.
const qd = read('lib/QuoteDrill.svelte');
ok(/<QuoteTemplates \{q\} \{items\} onuse=\{useTemplate\} \/>/.test(qd), 'the quote builder has templates');
ok(/toast\.undo\(`Added "\$\{t\.name\}"/.test(qd), 'using one can be undone');
const box = read('lib/QuoteTemplates.svelte');
ok(/quoteTemplates\.\$\{id\}/.test(box) && /canSave = \$derived\(isAdminView\(\)\)/.test(box), 'saved per template in the settings, by the owner');
ok(/value: null/.test(box), 'and removable');

console.log(`quote templates: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
