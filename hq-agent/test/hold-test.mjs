// The undo window, end to end on the practice copy: one card approved with a
// 15 s hold must not go early and must go after; one undone inside its hold
// must never go. Texts go to Sam's own phone, labelled [Rehearsal].
import { hqRef } from '../lib/fire.mjs';
const r = await hqRef();
const base = { org: 'hq-rehearsal', orgName: 'Practice copy', kind: 'text', run: 'hold-test', createdAt: Date.now() };
const a = await r.collection('approvals').add({ ...base, title: 'Hold test A', status: 'waiting', text: { phone: '+15550101099', name: 'Hold test', body: 'HQ undo-window test A (should arrive)' } });
const b = await r.collection('approvals').add({ ...base, title: 'Hold test B', status: 'waiting', text: { phone: '+15550101099', name: 'Hold test', body: 'HQ undo-window test B (should NOT arrive)' } });
const due = Date.now() + 15000;
await a.update({ status: 'approved', decidedAt: Date.now(), sendAt: due, quiet: false });
await b.update({ status: 'approved', decidedAt: Date.now(), sendAt: due, quiet: false });
await new Promise((x) => setTimeout(x, 6000));
await b.update({ status: 'waiting', sendAt: null, quiet: false, decidedAt: null });   // Sam taps Undo
const at6 = (await a.get()).get('status');
await new Promise((x) => setTimeout(x, 20000));
const A = (await a.get()).data(), B = (await b.get()).data();
console.log('A at 6s:', at6, '(want approved) | A at 26s:', A.status, A.result || A.error || '', '| B:', B.status, '(want waiting)');
await a.delete(); await b.delete();
process.exit(0);
