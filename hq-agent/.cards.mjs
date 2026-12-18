// Rehearsal helper: what's waiting in HQ right now, plus HQ's notes from the last N minutes.
import { hqRef } from './lib/fire.mjs';
const mins = Number(process.argv[2] || 15);
const r = await hqRef();
const since = Date.now() - mins * 60e3;
const q = await r.collection('approvals').where('createdAt', '>', since).get();
q.docs.map((d) => d.data()).filter((c) => c.status !== 'skipped').sort((a, b) => a.createdAt - b.createdAt).forEach((c) =>
  console.log(`${c.status} | ${c.kind} | ${c.group || c.batch || ''} | ${c.title} | ${c.text?.body || JSON.stringify(c.job?.after || c.newJob || '')}`));
const ch = await r.collection('chat').where('at', '>', since).get();
ch.docs.map((d) => d.data()).filter((x) => x.role !== 'user').sort((a, b) => a.at - b.at).forEach((x) => console.log(`NOTE (${x.about || 'HQ'}): ${x.text}`));
const st = (await r.collection('state').doc('agent').get()).data();
console.log('agent busy:', st.busy || 'no');
process.exit(0);
