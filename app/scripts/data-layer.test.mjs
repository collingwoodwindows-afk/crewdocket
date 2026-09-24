// The data layer: diffing builders into per-document writes, the delete
// guard, id allocation under contention, overlays, and the send-lock decide.
// Runs the real layer against the in-memory backend.
//
//   node scripts/data-layer.test.mjs

import {
  diffPatch, checkDeletes, nextId, applyOverlays, sameValue, GuardError
} from '../src/lib/data/core.js';
import { createDataLayer } from '../src/lib/data/layer.js';
import { memoryBackend } from '../src/lib/data/backends.js';

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name) {
  if (cond) pass++;
  else { fail++; failures.push(name); console.log('  ✗ ' + name); }
}
async function section(name, fn) {
  console.log('• ' + name);
  try { await fn(); } catch (e) { fail++; failures.push(name + ' threw: ' + e.message); console.log('  ✗ threw', e); }
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };

// ─── core ──────────────────────────────────────────────────────────────────
await section('diffPatch: create, update, delete, untouched', () => {
  const a = { id: 1, name: 'A' }, b = { id: 2, name: 'B' }, c = { id: 3, name: 'C' };
  const base = { jobs: [a, b, c] };
  const d = diffPatch(base, { jobs: [a, { ...b, name: 'B2' }, { id: 4, name: 'D' }] });
  const ops = d.collections.jobs;
  ok(ops.upserts.size === 2, 'two upserts (changed + new)');
  ok(ops.upserts.has('2') && ops.upserts.has('4'), 'upserts are job 2 and job 4');
  ok(!ops.upserts.has('1'), 'untouched row is not rewritten');
  ok(ops.deletes.size === 1 && ops.deletes.has('3'), 'missing row is deleted');
  ok(d.counters.jobs === 4, 'counter moves to the new id');
});

await section('diffPatch: an equal copy is not a change', () => {
  const a = { id: 1, tags: ['x'], meta: { n: 1 } };
  const d = diffPatch({ jobs: [a] }, { jobs: [{ id: 1, tags: ['x'], meta: { n: 1 } }] });
  ok(d.empty, 'deep-equal row produces no write');
});

await section('diffPatch: shared keys, quote counter, unknown keys', () => {
  const d = diffPatch({ settings: { a: 1 } }, { settings: { a: 2 }, nextQuoteNum: 1010, bogus: [1], savedAt: 'x' });
  ok(sameValue(d.shared.settings, { a: 2 }), 'settings goes to shared');
  ok(d.counters.quotes === 1009, 'nextQuoteNum N means quote counter N-1');
  ok(d.unknownKeys.includes('bogus'), 'unknown key reported');
  ok(!d.unknownKeys.includes('savedAt'), 'known CWC bookkeeping key silently ignored');
  const same = diffPatch({ settings: { a: 1 } }, { settings: { a: 1 } });
  ok(same.empty, 'unchanged settings is not a write');
});

await section('diffPatch: rows must have unique ids', () => {
  let threw = false;
  try { diffPatch({ jobs: [] }, { jobs: [{ name: 'no id' }] }); } catch { threw = true; }
  ok(threw, 'row without id refused');
  threw = false;
  try { diffPatch({ jobs: [] }, { jobs: [{ id: 1 }, { id: 1 }] }); } catch { threw = true; }
  ok(threw, 'duplicate id refused');
});

await section('checkDeletes: wipe, truncation, drain, waiver', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ id: i + 1 }));
  const wipe = diffPatch({ clients: rows }, { clients: [] });
  let e = null;
  try { checkDeletes(wipe, { clients: 40 }, new Map()); } catch (x) { e = x; }
  ok(e instanceof GuardError && e.guardKind === 'wipe', 'emptying a collection is refused');

  const cut = diffPatch({ clients: rows }, { clients: rows.slice(0, 30) });
  e = null;
  try { checkDeletes(cut, { clients: 40 }, new Map()); } catch (x) { e = x; }
  ok(e?.guardKind === 'truncation', 'deleting 10 of 40 in one write is refused');

  const one = diffPatch({ clients: rows }, { clients: rows.slice(1) });
  ok(checkDeletes(one, { clients: 40 }, new Map()).clients === 1, 'deleting one is fine and charged');

  e = null;
  try { checkDeletes(one, { clients: 40 }, new Map([['clients', 10]])); } catch (x) { e = x; }
  ok(e?.guardKind === 'drain', 'a session that already deleted 10 of 50 is stopped');

  ok(!!checkDeletes(cut, { clients: 40 }, new Map(), { allowShrink: ['clients'] }), 'allowShrink waives it');

  const single = diffPatch({ recurringSeries: [{ id: 'a' }] }, { recurringSeries: [] });
  ok(!!checkDeletes(single, { recurringSeries: 1 }, new Map()), 'deleting the only record is allowed');
});

await section('nextId: rows and counter both count', () => {
  ok(nextId({ jobs: [{ id: 5 }] }, 'jobs') === 6, 'max row + 1');
  ok(nextId({ jobs: [{ id: 5 }], __counters: { jobs: 9 } }, 'jobs') === 10, 'counter wins when higher');
  ok(nextId({ jobs: [] }, 'jobs', { floor: 1001 }) === 1001, 'floor for a fresh book');
});

await section('applyOverlays: in order, deletes then upserts', () => {
  const server = [{ id: 1, v: 1 }, { id: 2, v: 1 }];
  const ov1 = { diff: diffPatch({ jobs: server }, { jobs: [{ id: 1, v: 2 }, { id: 2, v: 1 }, { id: 3, v: 1 }] }) };
  const ov2 = { diff: diffPatch({ jobs: [] }, { jobs: [] }) };
  ov2.diff.collections.jobs = { upserts: new Map(), deletes: new Set(['2']), created: [] };
  const out = applyOverlays('jobs', server, [ov1, ov2]);
  ok(out.length === 2 && out[0].v === 2 && out[1].id === 3, 'overlay result is server + both writes');
});

// ─── layer on the memory backend ───────────────────────────────────────────
function makeLayer(seed) {
  const backend = memoryBackend(seed);
  const changes = [];
  const errors = [];
  const layer = createDataLayer({
    backend,
    onChange: (k) => changes.push(k),
    onError: (e) => errors.push(e),
    log: { error: () => {} }
  });
  return { backend, layer, changes, errors };
}

const JOB = (id, extra = {}) => ({ id, clientId: 1, total: 100, status: 'scheduled', ...extra });

await section('layer: loads and becomes ready', async () => {
  const { layer } = makeLayer({ rows: { jobs: [JOB(2), JOB(1)] }, shared: { settings: { x: 1 } } });
  layer.start('org1');
  ok(!layer.ready(), 'not ready before the first snapshots');
  await settle();
  ok(layer.ready(), 'ready after snapshots');
  ok(layer.rows('jobs').map((j) => j.id).join() === '1,2', 'jobs sorted by numeric id');
  ok(layer.raw().settings.x === 1, 'shared settings in raw');
  layer.stop();
});

await section('layer: create paints instantly, commits, settles', async () => {
  const { layer, backend } = makeLayer({ rows: { jobs: [JOB(1)] } });
  layer.start('org1'); await settle();
  let newId;
  const p = layer.write((raw) => {
    newId = nextId(raw, 'jobs');
    return { jobs: [...raw.jobs, JOB(newId)] };
  });
  ok(layer.rows('jobs').length === 2, 'painted before the commit resolves');
  await p; await settle();
  ok(backend._serverRows('org1', 'jobs').length === 2, 'on the server');
  ok(backend._serverCounters('org1').jobs === 2, 'counter bumped');
  ok(layer.rows('jobs').length === 2, 'still two after settling (no double)');
  layer.stop();
});

await section('layer: two phones create at once — no overwrite', async () => {
  const { layer, backend } = makeLayer({ rows: { jobs: [JOB(1)] }, counters: { jobs: 1 } });
  layer.start('org1'); await settle();
  // The other phone creates job 2 on the server, and this phone has not seen it.
  let ids = [];
  const p = layer.write((raw) => {
    const id = nextId(raw, 'jobs');
    ids.push(id);
    return { jobs: [...raw.jobs, JOB(id, { mine: true })] };
  });
  backend._serverSet('org1', 'jobs', JOB(2, { theirs: true }), { silent: true });
  backend._serverCounters_set('org1', { jobs: 2 }, { silent: true });
  await p; await settle();
  const server = backend._serverRows('org1', 'jobs');
  ok(server.length === 3, 'both jobs exist (' + server.map((j) => j.id).join() + ')');
  ok(server.some((j) => j.theirs) && server.some((j) => j.mine), 'neither was overwritten');
  ok(ids.at(-1) === 3, 'this phone ended up with id 3');
  layer.stop();
});

await section('layer: concurrent edit to the same record is merged, not lost', async () => {
  const { layer, backend } = makeLayer({ rows: { jobs: [JOB(1, { notes: '' })] } });
  layer.start('org1'); await settle();
  const p = layer.write((raw) => ({
    jobs: raw.jobs.map((j) => j.id === 1 ? { ...j, status: 'done' } : j)
  }));
  // Another phone edits the notes on the same job before this commit lands.
  backend._serverSet('org1', 'jobs', JOB(1, { notes: 'gate code 1234' }));
  await p; await settle();
  const j = backend._serverRows('org1', 'jobs')[0];
  ok(j.status === 'done', 'our change landed');
  ok(j.notes === 'gate code 1234', 'their change survived');
  layer.stop();
});

await section('layer: a refused write unpaints', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, name: 'c' + i }));
  const { layer, backend } = makeLayer({ rows: { clients: rows } });
  layer.start('org1'); await settle();
  let err = null;
  try { await layer.write(() => ({ clients: [] })); } catch (e) { err = e; }
  ok(err?.code === 'wipe-guard', 'wipe refused');
  ok(layer.rows('clients').length === 20, 'screen still shows all 20');
  ok(backend._serverRows('org1', 'clients').length === 20, 'server untouched');
  layer.stop();
});

await section('layer: a failing transaction unpaints', async () => {
  const { layer, backend } = makeLayer({ rows: { jobs: [JOB(1)] } });
  layer.start('org1'); await settle();
  const orig = backend.transact;
  backend.transact = async () => { throw Object.assign(new Error('offline'), { code: 'unavailable' }); };
  let err = null;
  const p = layer.write((raw) => ({ jobs: raw.jobs.map((j) => ({ ...j, status: 'done' })) }));
  ok(layer.rows('jobs')[0].status === 'done', 'painted');
  try { await p; } catch (e) { err = e; }
  ok(err?.code === 'unavailable', 'error reaches the caller');
  ok(layer.rows('jobs')[0].status === 'scheduled', 'unpainted');
  backend.transact = orig;
  layer.stop();
});

await section('layer: undo of a delete restores the same id', async () => {
  const { layer, backend } = makeLayer({ rows: { jobs: [JOB(1), JOB(2), JOB(3)] }, counters: { jobs: 3 } });
  layer.start('org1'); await settle();
  const gone = layer.rows('jobs').find((j) => j.id === 2);
  await layer.write((raw) => ({ jobs: raw.jobs.filter((j) => j.id !== 2) })); await settle();
  ok(backend._serverRows('org1', 'jobs').length === 2, 'deleted');
  await layer.write((raw) => ({ jobs: [...raw.jobs, gone] })); await settle();
  ok(backend._serverRows('org1', 'jobs').some((j) => j.id === 2), 'restored under id 2');
  layer.stop();
});

await section('layer: a builder that skips nextId is caught, not silently overwriting', async () => {
  const { layer, backend } = makeLayer({ rows: { jobs: [JOB(1)] }, counters: { jobs: 1 } });
  layer.start('org1'); await settle();
  // Server already has job 2 that this phone has not seen.
  const p = layer.write((raw) => {
    const id = raw.jobs.reduce((m, j) => Math.max(m, j.id), 0) + 1;   // the old way
    return { jobs: [...raw.jobs, JOB(id, { mine: true })] };
  });
  backend._serverSet('org1', 'jobs', JOB(2, { theirs: true }), { silent: true });
  backend._serverCounters_set('org1', { jobs: 2 }, { silent: true });
  let err = null;
  try { await p; } catch (e) { err = e; }
  await settle();
  // This phone's listener has not delivered job 2, so the old max+1 picks 2
  // again. The transaction must catch that rather than overwrite it.
  const theirs = backend._serverRows('org1', 'jobs').find((j) => j.id === 2);
  ok(theirs?.theirs === true, 'their job 2 was not overwritten');
  ok(!!err, 'the write was refused');
  layer.stop();
});

await section('layer: decide() reads fresh and never paints', async () => {
  const { layer, backend } = makeLayer({ shared: {} });
  layer.start('org1'); await settle();
  const LEASE = 'campaignSendLease';
  const r1 = await layer.decide((raw) => {
    if (raw[LEASE]) throw new Error('held');
    return { patch: { [LEASE]: { at: 1, by: 'a' } }, value: 'mine' };
  });
  ok(r1.value === 'mine', 'first claim wins');
  await settle();
  ok(backend._serverShared('org1')[LEASE]?.by === 'a', 'lease stored on shared');
  let err = null;
  try {
    await layer.decide((raw) => {
      if (raw[LEASE]) throw new Error('held');
      return { patch: { [LEASE]: { at: 2, by: 'b' } }, value: 'b' };
    });
  } catch (e) { err = e; }
  ok(err?.message === 'held', 'second claim sees the lease and refuses');
  layer.stop();
});

await section('layer: stop() clears everything', async () => {
  const { layer } = makeLayer({ rows: { jobs: [JOB(1)] } });
  layer.start('org1'); await settle();
  layer.stop();
  ok(layer.rows('jobs').length === 0 && !layer.ready(), 'empty and not ready');
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log(failures.map((f) => ' - ' + f).join('\n')); process.exit(1); }
