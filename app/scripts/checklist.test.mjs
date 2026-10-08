// Job checklists — the steps a service carries (price book) and the ticks a
// job carries. Pins the rules in lib/checklist.js and that the writers stay
// off the boot path and the job sheet shows the list.
//
//   node scripts/checklist.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { cleanSteps, stepKey, servicesForJob, jobChecklist, withCheck, MAX_STEPS, MAX_STEP_LEN } from '../src/lib/checklist.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

let pass = 0;
const failures = [];
const ok = (cond, name, detail = '') => { if (cond) pass++; else failures.push(name + (detail ? ' — ' + detail : '')); };
const eq = (name, got, want) => ok(JSON.stringify(got) === JSON.stringify(want), name, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// ─── 1. Steps ─────────────────────────────────────────────────────────────
eq('trimmed, empties and repeats dropped', cleanSteps(['  Trim  the edges ', '', 'trim the edges', 'Blow off driveway', null, 7]), ['Trim the edges', 'Blow off driveway']);
eq(`no more than ${MAX_STEPS}`, cleanSteps(Array.from({ length: 20 }, (_, i) => 'Step ' + i)).length, MAX_STEPS);
eq('a step is clipped, not refused', cleanSteps(['x'.repeat(200)])[0].length, MAX_STEP_LEN);
eq('not a list: nothing', cleanSteps('Trim'), []);
eq('the tick key ignores capitals and spacing', stepKey('  Blow off the Driveway! '), 'blow-off-the-driveway');
eq('accents fold', stepKey('Façade rinse'), 'facade-rinse');
eq('nothing usable: no key', stepKey('!!!'), '');

// ─── 2. Which service a job is ───────────────────────────────────────────
const catalog = {
  mow: { label: 'Mow · standard lot', rate: 55, checklist: ['Mow', 'Trim the edges', 'Blow off the driveway', 'Close the gate'] },
  edging: { label: 'Edging', rate: 20, checklist: ['Edge the beds', 'Close the gate'] },
  aeration: { label: 'Core aeration', rate: 90 },
  old: { label: 'Old service', hidden: true, checklist: ['Should not show'] },
  gone: null
};
eq('an exact label', servicesForJob('Mow · standard lot', catalog).map((s) => s.key), ['mow']);
eq('label match ignores case and spacing', servicesForJob('  mow ·  STANDARD lot', catalog).map((s) => s.key), ['mow']);
eq('a key works too', servicesForJob('edging', catalog).map((s) => s.key), ['edging']);
eq('a combined job: each part', servicesForJob('Mow · standard lot + Edging', catalog).map((s) => s.key), ['mow', 'edging']);
eq('a hidden service is not matched', servicesForJob('Old service', catalog), []);
eq('an unknown service: nothing', servicesForJob('Snow plow', catalog), []);
eq('no catalog: nothing', servicesForJob('Mow · standard lot', null), []);

// ─── 3. The job's list ────────────────────────────────────────────────────
const job = { id: 4, service: 'Mow · standard lot + Edging', checks: { 'trim-the-edges': { by: 'Jules', at: '2026-10-08T14:02:00Z' }, 'close-the-gate': { by: 'Jules', at: '2026-10-08T14:20:00Z' }, 'stale-step': { by: 'x', at: 'y' } } };
const view = jobChecklist(job, catalog);
eq('steps from both services, a shared step once', view.steps.map((s) => s.text), ['Mow', 'Trim the edges', 'Blow off the driveway', 'Close the gate', 'Edge the beds']);
eq('ticks read off the job', view.steps.map((s) => s.done), [false, true, false, true, false]);
eq('a tick for a step that no longer exists is not counted', [view.done, view.total], [2, 5]);
eq('who ticked it', view.steps[1].by, 'Jules');
eq('a service without steps: an empty list', jobChecklist({ service: 'Core aeration' }, catalog).total, 0);
eq('a job with no service', jobChecklist({}, catalog).total, 0);

// ─── 4. Ticking ───────────────────────────────────────────────────────────
const before = { a: { by: 'x', at: '1' } };
const after = withCheck(before, 'b', true, { by: 'Sam', at: '2' });
eq('ticks one step', after, { a: { by: 'x', at: '1' }, b: { by: 'Sam', at: '2' } });
eq('without touching the original', before, { a: { by: 'x', at: '1' } });
eq('unticks', withCheck(after, 'a', false), { b: { by: 'Sam', at: '2' } });
eq('no key: unchanged', withCheck(before, '', true), before);

// ─── 5. Starter kits and the compiler ────────────────────────────────────
const { pricingFromServices } = await import('../src/lib/catalog.js');
const { starterKit } = await import('../src/lib/starterKits.js');
const { tradePricing } = await import('../src/lib/tradePacks.js');
const long = Array.from({ length: 20 }, (_, i) => 'Step ' + i + ' ' + 'x'.repeat(100));
const compiled = pricingFromServices([{ key: 'mow', label: 'Mow', checklist: long }]).pricing.catalog.mow.checklist;
eq('the compiler keeps the same step limits as checklist.js', [compiled.length, compiled[0].length], [MAX_STEPS, MAX_STEP_LEN]);
eq('a service without steps compiles without a checklist', 'checklist' in pricingFromServices([{ key: 'x', label: 'X' }]).pricing.catalog.x, false);
for (const id of ['window-cleaning', 'pressure-washing', 'gutters', 'landscaping', 'snow-removal', 'holiday-lighting', 'painting', 'pools', 'property-maintenance', 'general']) {
  const kit = starterKit(id);
  const withSteps = kit.services.filter((s) => Array.isArray(s.checklist));
  ok(withSteps.length > 0, `${id}: its core services ship with a starter checklist`);
  for (const s of withSteps) ok(JSON.stringify(cleanSteps(s.checklist)) === JSON.stringify(s.checklist), `${id}.${s.key}: its steps are already clean`);
  const node = tradePricing(id).catalog;
  ok(withSteps.every((s) => Array.isArray(node[s.key]?.checklist)), `${id}: a new business is born with them`);
}
const mowJob = jobChecklist({ service: 'Mow · standard lot' }, tradePricing('landscaping').catalog);
ok(mowJob.total >= 4, "a new lawn business's first mow shows its checklist", String(mowJob.total));

// ─── 6. Wiring ───────────────────────────────────────────────────────────
const store = read('lib/store.svelte.js');
ok(!/function setJobStep\(/.test(store), 'the writers stay off the boot path (not in the store)');
const writes = read('lib/jobChecks.js');
ok(/patchData\(\(raw\) =>/.test(writes), 'ticking reads the job fresh inside the write, so two ticks at once both land');
ok(/pricing\.catalog\.\$\{serviceKey\}\.checklist/.test(writes), 'steps are saved on the service in the price book');
ok(/<JobChecklist \{job\} \/>/.test(read('lib/JobDrill.svelte')), 'the job sheet shows the checklist');
ok(/isAdminView\(\) && !!oneService/.test(read('lib/JobChecklist.svelte')), 'only the owner writes steps, and only for a single-service job');

console.log(`checklist: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
