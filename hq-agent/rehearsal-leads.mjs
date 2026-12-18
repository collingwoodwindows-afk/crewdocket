// Rehearsal: website leads. Copies real Formspree quote requests (Oct–Nov 2026)
// into the practice copy as new CrewDocket leads, with phone numbers swapped for
// 555 numbers, plus the matching client and job history so repeat customers are
// recognised. One real lead that texted STOP is included to prove HQ won't text it.
//
//   node rehearsal-leads.mjs seed      add the leads (one every 20 s, like real arrivals)
//   node rehearsal-leads.mjs clear     remove rehearsal leads
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db, rehearsal, SANDBOX } from './lib/fire.mjs';

const REAL = 'YbX6PFH0WMQd6O6yIYX5';
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
// The real requests live outside the repo (customer details): ~/.cullen-hq/rehearsal-leads.json
const LEADS = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.cullen-hq/rehearsal-leads.json'), 'utf8'));

if (!(await rehearsal())) { console.log('Rehearsal is off. Not touching anything.'); process.exit(1); }
const cmd = process.argv[2];
const leadsCol = db.collection(`orgs/${SANDBOX}/leads`);

if (cmd === 'clear') {
  const s = await leadsCol.where('rehearsal', '==', true).get();
  for (const d of s.docs) await d.ref.delete();
  console.log('Removed', s.size, 'rehearsal leads');
  process.exit(0);
}
if (cmd !== 'seed') { console.log('Use: seed | clear'); process.exit(1); }

// Real clients and jobs for these numbers, copied with the same swapped number.
const fake = (i) => `+1555020${String(i).padStart(4, '0')}`;
const realClients = (await db.collection(`orgs/${REAL}/clients`).get()).docs.map((d) => ({ ref: d.id, ...d.data() }));
const realJobs = (await db.collection(`orgs/${REAL}/jobs`).get()).docs.map((d) => ({ ref: d.id, ...d.data() }));
let copied = 0;
for (const [i, l] of LEADS.entries()) {
  for (const c of realClients.filter((c) => last10(c.phone) === l.phone)) {
    await db.doc(`orgs/${SANDBOX}/clients/${c.ref}`).set({ ...c, phone: fake(i), ref: null });
    for (const j of realJobs.filter((j) => String(j.clientId) === String(c.id))) {
      await db.doc(`orgs/${SANDBOX}/jobs/${j.ref}`).set({ ...j, ref: null });
    }
    copied++;
  }
}
console.log('Copied', copied, 'existing clients with their job history');

const top = (await leadsCol.get()).docs.reduce((m, d) => Math.max(m, Number(d.get('id')) || 0), 1778090000);
for (const [i, l] of LEADS.entries()) {
  const id = top + 1 + i;
  const now = new Date().toISOString();
  const { phone, ...rest } = l;
  await leadsCol.doc(String(id)).set({
    id, ...rest, phone: fake(i), _phone: fake(i), email: l.email || '', message: l.message || '',
    status: 'new', source: 'web', webLead: true, createdAt: now, dateReceived: now,
    _createdBy: 'rehearsal', rehearsal: true,
    ...(l.smsOptOut ? { smsOptOut: true, smsOptOutVia: 'sms-stop' } : {})
  });
  console.log('Lead in:', l.name, '-', l.service);
  if (i < LEADS.length - 1) await new Promise((r) => setTimeout(r, 20000));
}
process.exit(0);
