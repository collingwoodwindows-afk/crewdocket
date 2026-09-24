// contractor-take.test.mjs — the contractor take pct LABEL follows the money.
//
// CONTRACTORS.<id>.myTakePct is what the Contractors page and the batch drill
// print ("60% to me"); pay.contractorOwnerPctFor() is what ownerRevenue() —
// and therefore every myTake / myNet / owner-revenue figure — actually uses.
// The label used to be a plain property captured from CONTRACTOR_OWNER_PCT at
// module eval, so once the owner changed the split in Settings the page kept
// saying 60% while the dollars underneath were computed at the new rate.
//
// WHAT THIS SUITE EXISTS TO STOP
//   · a label that disagrees with the money on the same card
//   · a config spread (`{ ...CONTRACTORS.dazzle }`) silently freezing the
//     getter back into a snapshot
//   · a hostile or missing resolver leaving the label blank or NaN
//
// Pure node, zero deps. Run: node v2/scripts/contractor-take.test.mjs
import {
  CONTRACTOR_OWNER_PCT, contractorOwnerPctFor, ownerRevenue,
  installPayResolvers, resetPayResolvers
} from '../src/lib/pay.js';
import { CONTRACTORS, contractorForJob, rollupBatch } from '../src/lib/contractors.js';

let pass = 0, fail = 0;
const failures = [];
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.0005;
function ok(name, cond, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eqN(name, got, want) { ok(name, near(got, want), `want ${want}, got ${got}`); }

const healthy = (dazzle, northern) => ({
  cleanerPct: () => undefined,
  salesTable: () => null,
  contractorOwnerPct: (id) => (id === 'dazzle' ? dazzle : id === 'northern' ? northern : undefined),
  staleLeadDays: () => 7,
  overdueCadenceMultiplier: () => 1.25,
  overdueMinDays: () => 14,
  maxPlausibleGapDays: () => 400
});

// ─── 1 · compiled state: the getter reads the table ────────────────────────
resetPayResolvers();
eqN('dazzle label is the compiled 60%',   CONTRACTORS.dazzle.myTakePct,   CONTRACTOR_OWNER_PCT.dazzle);
eqN('northern label is the compiled 100%', CONTRACTORS.northern.myTakePct, CONTRACTOR_OWNER_PCT.northern);
eqN('dazzle label equals the resolver',   CONTRACTORS.dazzle.myTakePct,   contractorOwnerPctFor('dazzle'));
ok('myTakePct is a live getter, not a data property',
   typeof Object.getOwnPropertyDescriptor(CONTRACTORS.dazzle, 'myTakePct').get === 'function');

// ─── 2 · the owner changes the split: label and money move together ───────
installPayResolvers(healthy(0.65, undefined));
eqN('override moves the dazzle label',    CONTRACTORS.dazzle.myTakePct, 0.65);
eqN('override moves owner revenue',       ownerRevenue({ total: 200, contractorId: 'dazzle' }), 130);
eqN('label × total === owner revenue',
    Math.round(200 * CONTRACTORS.dazzle.myTakePct * 100) / 100,
    ownerRevenue({ total: 200, contractorId: 'dazzle' }));
eqN('northern label falls back to compiled', CONTRACTORS.northern.myTakePct, 1);
{
  const jobs = [
    { id: 1, total: 200, contractorId: 'dazzle', cleaner: 'Duk', status: 'done' },
    { id: 2, total: 300, contractorId: 'dazzle', cleaner: 'Duk', status: 'done' }
  ];
  const r = rollupBatch(jobs);
  eqN('batch myTake agrees with the label', r.myTake, Math.round(500 * CONTRACTORS.dazzle.myTakePct * 100) / 100);
  ok('contractorForJob returns the live config', contractorForJob(jobs[0]).myTakePct === CONTRACTORS.dazzle.myTakePct);
}

// ─── 3 · a second change is seen without a reload ─────────────────────────
installPayResolvers(healthy(0.5, 0.9));
eqN('second override moves the dazzle label', CONTRACTORS.dazzle.myTakePct, 0.5);
eqN('northern override moves its label',      CONTRACTORS.northern.myTakePct, 0.9);
eqN('northern money follows its label',       ownerRevenue({ total: 1000, contractorId: 'northern' }), 900);

// ─── 4 · hostile resolvers degrade to the compiled rate, never NaN ────────
installPayResolvers({
  cleanerPct: () => { throw new Error('settings doc is corrupt'); },
  salesTable: () => 'junk',
  contractorOwnerPct: () => 42,
  staleLeadDays: () => -5,
  overdueCadenceMultiplier: () => NaN,
  overdueMinDays: () => null,
  maxPlausibleGapDays: () => 'soon'
});
eqN('out-of-range pct leaves the label at 60%', CONTRACTORS.dazzle.myTakePct, 0.6);
ok('label is always a finite number', Number.isFinite(CONTRACTORS.dazzle.myTakePct) && Number.isFinite(CONTRACTORS.northern.myTakePct));
installPayResolvers({
  ...healthy(undefined, undefined),
  contractorOwnerPct: () => { throw new Error('boom'); }
});
eqN('a throwing resolver leaves the label at 60%', CONTRACTORS.dazzle.myTakePct, 0.6);

// ─── 5 · reset restores the compiled label ────────────────────────────────
resetPayResolvers();
eqN('reset restores the dazzle label',   CONTRACTORS.dazzle.myTakePct, 0.6);
eqN('reset restores the northern label', CONTRACTORS.northern.myTakePct, 1);

// ─── 6 · a config spread would freeze the getter: pin that nobody does ────
// The six display sites read `c.myTakePct` off the config object itself.
// A `{ ...CONTRACTORS.dazzle }` copy would snapshot the current value and the
// label would drift again, so the source is pinned against it.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
{
  const files = [
    'v2/src/routes/Contractors.svelte',
    'v2/src/lib/ContractorBatchDrill.svelte',
    'v2/src/lib/contractors.js'
  ];
  for (const f of files) {
    const src = readFileSync(resolve(f), 'utf8');
    ok(`${f} never spreads a contractor config`,
       !/\.\.\.\s*CONTRACTORS\b/.test(src) && !/\.\.\.\s*contractorForJob\(/.test(src));
  }
  const cfg = readFileSync(resolve('v2/src/lib/contractors.js'), 'utf8');
  ok('contractors.js carries no myTakePct snapshot literal', !/myTakePct:\s*CONTRACTOR_OWNER_PCT/.test(cfg));
  ok('both contractors use the live getter', (cfg.match(/get myTakePct\(\)/g) || []).length === 2);
}

if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\ncontractor take: ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
