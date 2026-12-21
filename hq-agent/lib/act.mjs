// What happens when Sam taps Approve. Deterministic: no model in this path.
import { execFile } from 'node:child_process';
import { db, FieldValue } from './fire.mjs';

const WHO = 'Cullen HQ';

/** '(705) 555-0100' → '+17055550100'; anything else (an email handle) unchanged. */
export function toHandle(raw) {
  const s = String(raw || '').trim();
  if (s.includes('@')) return s;
  const d = s.replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d[0] === '1') return '+' + d;
  return s;
}

// Messages on this Mac sends from Sam's own number. The handle and words go in
// as arguments, never pasted into the script, so a message can't break it.
const SEND = `on run argv
  set target to item 1 of argv
  set msg to item 2 of argv
  set via to item 3 of argv
  tell application "Messages"
    -- Some accounts on newer macOS refuse to be read, so a "whose" filter fails.
    -- Walk them one by one and keep the first enabled account of the right type.
    set svc to missing value
    repeat with a in (every account)
      try
        set t to service type of a
        if ((via is "sms" and t is SMS) or (via is not "sms" and t is iMessage)) and (enabled of a) then
          set svc to a
          exit repeat
        end if
      end try
    end repeat
    if svc is missing value then error "No " & via & " account is set up in Messages."
    send msg to participant target of svc
  end tell
end run`;

function osa(args) {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', ['-e', SEND, ...args], { timeout: 30000 }, (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).trim())) : resolve(out)));
  });
}

export async function sendText(phone, body) {
  const to = toHandle(phone);
  if (!to) throw new Error('No phone number for this text.');
  if (!String(body || '').trim()) throw new Error('The message is empty.');
  try { await osa([to, body, 'imessage']); return 'iMessage'; }
  catch (e1) {
    try { await osa([to, body, 'sms']); return 'SMS'; }
    catch (e2) { throw new Error(`Messages couldn't send it. iMessage: ${e1.message}. SMS: ${e2.message}`); }
  }
}

/** Move, reschedule, cancel or reopen a CrewDocket job. */
export async function changeJob(org, jobId, after) {
  const ref = db.doc(`orgs/${org}/jobs/${String(jobId)}`);
  const snap = await ref.get();
  if (!snap.exists) throw new Error(`Job ${jobId} isn't in CrewDocket any more.`);
  const patch = { lastEditedAt: new Date().toISOString(), lastEditedBy: WHO };
  if (after.date) patch.date = after.date;
  if (after.time) patch.time = after.time;
  if (after.status) {
    patch.status = after.status;
    if (after.status === 'cancelled') patch.cancelledAt = new Date().toISOString();
    if (after.status === 'confirmed') { patch.confirmedAt = new Date().toISOString(); patch.confirmedBy = WHO; }
  }
  if (after.note) patch.notes = [snap.get('notes'), `${WHO}: ${after.note}`].filter(Boolean).join('\n');
  await ref.update(patch);
  return { id: jobId, ...patch };
}

/** Book a new job, numbered the way CrewDocket numbers them. */
export async function newJob(org, f) {
  const nowIso = new Date().toISOString();
  return db.runTransaction(async (tx) => {
    const countersRef = db.doc(`orgs/${org}/meta/counters`);
    const [counters, top] = await Promise.all([
      tx.get(countersRef),
      tx.get(db.collection(`orgs/${org}/jobs`).orderBy('id', 'desc').limit(1))
    ]);
    const maxRow = top.empty ? 0 : Number(top.docs[0].get('id')) || 0;
    const id = Math.max(maxRow, Number(counters.get('jobs')) || 0) + 1;
    const job = {
      id, clientId: f.clientId ?? null, clientName: f.clientName || '', date: f.date, time: f.time || '09:00',
      dur: Number(f.dur) || 2, cleaner: f.cleaner || '', service: f.service || '', total: Number(f.total) || 0,
      status: 'scheduled', payStatus: 'unpaid', paid: false, payMethod: '', notes: f.notes || '',
      soldBy: WHO, createdAt: nowIso, createdBy: WHO, lastEditedAt: nowIso, lastEditedBy: WHO,
      _createdAt: nowIso, _createdBy: 'cullen-hq'
    };
    tx.set(db.doc(`orgs/${org}/jobs/${id}`), job);
    tx.set(countersRef, { jobs: id }, { merge: true });
    return job;
  });
}

// Rehearsal: a text meant for a sandbox client goes to Sam's own phone instead,
// labelled, and lands in the sandbox conversation as if the listener saw it.
export const REHEARSAL_PHONE = process.env.HQ_REHEARSAL_PHONE || ''; // Sam's own number, set in the LaunchAgent
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);

async function rehearse(a) {
  if (!REHEARSAL_PHONE) throw new Error("No rehearsal phone set (HQ_REHEARSAL_PHONE), so practice texts have nowhere safe to go.");
  const via = await sendText(REHEARSAL_PHONE, `[Rehearsal → ${a.text.name}] ${a.text.body}`);
  const s = await db.collection(`orgs/${a.org}/ambientThreads`).get();
  const t = s.docs.find((d) => last10(d.get('phone')) === last10(a.text.phone));
  if (t) await t.ref.update({ msgs: [...(t.get('msgs') || []), { me: true, sender: 'Me', text: a.text.body, ts: Date.now() }], updatedAt: Date.now() });
  return `Rehearsal: sent to your phone by ${via} (meant for ${a.text.name})`;
}

/** Carry out one approved card. Returns a line for the card's done state. */
export async function execute(a) {
  const sandbox = (await db.doc(`orgs/${a.org}`).get()).get('sandbox') === true;
  if (a.kind === 'text') {
    // Last line of defence: a number that texted STOP never gets a text from HQ.
    const stop = await db.collection(`orgs/${a.org}/leads`).where('_phone', '==', toHandle(a.text.phone)).get();
    if (stop.docs.some((d) => d.get('smsOptOut'))) throw new Error(`${a.text.name || 'This number'} texted STOP, so HQ won't text them.`);
    if (sandbox) return rehearse(a);
    const via = await sendText(a.text.phone, a.text.body);
    return `Sent to ${a.text.name || a.text.phone} by ${via}`;
  }
  if (a.kind === 'job_change') {
    await changeJob(a.org, a.job.id, a.job.after || {});
    return a.job.after?.status === 'cancelled' ? (sandbox ? 'Cancelled on the practice copy' : 'Cancelled in CrewDocket') : (sandbox ? 'Updated the practice copy' : 'Updated in CrewDocket');
  }
  if (a.kind === 'lead') {
    const ref = db.doc(`orgs/${a.org}/leads/${String(a.lead.id)}`);
    const snap = await ref.get();
    if (!snap.exists) throw new Error(`Lead ${a.lead.id} isn't in CrewDocket any more.`);
    const af = a.lead.after || {};
    const patch = { lastEditedAt: new Date().toISOString(), lastEditedBy: WHO };
    if (af.status) patch.status = af.status;
    if (af.status === 'contacted' || af.status === 'quoted') patch.lastContacted = new Date().toISOString();
    if (af.quote != null) patch.quote = af.quote;
    if (af.note) patch.hqNotes = [snap.get('hqNotes'), `${new Date().toLocaleDateString('en-CA')} ${af.note}`].filter(Boolean).join('\n');
    await ref.update(patch);
    return sandbox ? 'Updated the lead on the practice copy' : 'Updated the lead in CrewDocket';
  }
  if (a.kind === 'new_job') {
    const j = await newJob(a.org, a.newJob);
    return sandbox ? `Booked on the practice copy as job ${j.id}` : `Booked in CrewDocket as job ${j.id}`;
  }
  throw new Error(`HQ doesn't know how to do "${a.kind}" yet.`);
}

export { FieldValue };
