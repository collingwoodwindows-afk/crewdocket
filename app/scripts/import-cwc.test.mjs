// The CWC import's plan: what moves, what the new business keeps, and that
// every record is stamped the way the app stamps it.
//
//   node app/scripts/import-cwc.test.mjs
//
// The fixture is the demo book — written in CWC Pro's old one-document shape
// (cwc/data + cwc/quotes) — plus the old `formspreeLeads`
// name for leads. The write itself runs on the emulators in import-cwc.e2e.mjs.

import { loadStore } from './tools/ssr-store.mjs';
import { planImport } from './tools/import-cwc.mjs';

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else failures.push(name + (detail ? ' — ' + detail : ''));
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

const { server } = await loadStore();
let seed;
try {
  seed = (await server.ssrLoadModule('/src/lib/seed.js')).buildSeed('demo');
} finally {
  await server.close();
}

// CWC Pro's disk shape: leads under their old name, pay rates in settings.
const data = JSON.parse(JSON.stringify(seed.data));
data.formspreeLeads = data.leads || data.formspreeLeads || [];
delete data.leads;
data.settings = { ...(data.settings || {}), pay: { cleanerPct: { marcus: 0.35 } }, business: { name: 'The Old Name' }, tax: { hstRate: 0.13 } };
data.someLegacyThing = [1, 2, 3];
const quotes = JSON.parse(JSON.stringify(seed.quotes));

const target = {
  settings: { business: { name: 'Ridgeline Gutters', ownerName: 'Jordan Blake' }, trade: { key: 'gutters' }, tax: { hstRate: 0.05 }, pricing: { order: [] } },
  crewRoster: [{ key: 'jordan', name: 'Jordan', role: 'owner' }]
};
const plan = planImport(data, quotes, { targetShared: target, targetCounters: { quotes: 1000 } });

// ─── What moves ───────────────────────────────────────────────────────────
ok(plan.counts.clients >= 5 && plan.counts.jobs >= 5 && plan.counts.invoices > 0, 'the book moves: clients, jobs, invoices', JSON.stringify(plan.counts));
eq(plan.counts.leads, data.formspreeLeads.length, "leads under CWC's old name (formspreeLeads) come across");
eq(plan.counts.quotes, (quotes.quotes || []).length, 'every quote comes across');
const byCol = {};
for (const d of plan.docs) (byCol[d.collection] ||= new Set()).add(d.id);
ok(Object.entries(byCol).every(([c, ids]) => ids.size === plan.docs.filter((d) => d.collection === c).length), 'no two records share an id in a collection');
ok(plan.docs.filter((d) => d.collection === 'clients').every((d) => String(d.row.id) === d.id), 'records keep their numbers');

// ─── Stamped as the app stamps ────────────────────────────────────────────
const phoned = plan.docs.filter((d) => d.collection === 'clients' && d.row.phone);
ok(phoned.length > 0 && phoned.every((d) => /^\+\d{11,}$/.test(d.row._phone)), 'clients are findable by phone (_phone), like app-made ones', JSON.stringify(phoned[0]?.row?._phone));
const payouts = plan.docs.filter((d) => d.collection === 'payouts');
ok(payouts.every((d) => typeof d.row._who === 'string'), 'payouts carry whose they are (_who)');

// ─── What the new business keeps ──────────────────────────────────────────
eq(plan.shared.settings.business, target.settings.business, "the new business's name and owner win");
eq(plan.shared.settings.trade, target.settings.trade, 'its trade wins');
eq(plan.shared.settings.tax, target.settings.tax, 'its tax wins');
eq(plan.keptFromTarget.sort(), ['business', 'tax', 'trade'], '…and the plan says so');
ok(!('pay' in plan.shared.settings), 'pay rates are not on the shared document');
eq(plan.private, { pay: { cleanerPct: { marcus: 0.35 } } }, 'they go to the owner-only document');
eq(plan.shared.crewRoster[0].key, 'jordan', 'the owner who signed up stays first on the roster');
ok(new Set(plan.shared.crewRoster.map((p) => (p.key || p.name).toLowerCase())).size === plan.shared.crewRoster.length, 'nobody is on the roster twice');
ok(plan.counters.quotes >= 1000 && plan.counters.clients >= plan.counts.clients, 'counters only move forward', JSON.stringify(plan.counters));
ok(plan.report.dropped.someLegacyThing === 3, 'what has no home here is reported, not silently lost', JSON.stringify(plan.report.dropped));

console.log(`import cwc (plan): ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
process.exit(0);
