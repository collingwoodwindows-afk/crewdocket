// The tools HQ's agent works with, served to Claude Code over MCP (stdio).
// Reading is free; anything that changes the world is only PROPOSED here and
// becomes a card in HQ that Sam approves. Execution lives in lib/act.mjs.
import { owedOf } from './lib/owed.mjs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { db, businesses, hqRef } from './lib/fire.mjs';
import { toHandle } from './lib/act.mjs';

const RUN = process.env.HQ_RUN || '';
const ok = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 1) }] });
const DAY = 86400000;
const tz = (ms) => new Date(ms).toLocaleString('en-CA', { timeZone: 'America/Toronto', dateStyle: 'medium', timeStyle: 'short' });
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);

async function orgName(org) { return (await businesses()).find((b) => b.org === org)?.name || org; }
async function orgsOr(org) { return org ? [org] : (await businesses()).map((b) => b.org); }

const server = new McpServer({ name: 'hq', version: '0.1.0' });
// Audit trail: every tool call, its arguments and the start of its answer, so a
// run that claims something can be checked against what it really did.
const AUDIT = `${process.env.HOME}/.cullen-hq/tools.log`;
const _tool = server.tool.bind(server);
server.tool = (name, ...rest) => {
  const fn = rest.pop();
  return _tool(name, ...rest, async (args, extra) => {
    const fs = await import('node:fs');
    const line = (t) => { try { fs.appendFileSync(AUDIT, `${new Date().toISOString()} ${RUN} ${name} ${t}\n`); } catch {} };
    try { const r = await fn(args, extra); line(`${JSON.stringify(args).slice(0, 400)} -> ${String(r?.content?.[0]?.text || '').slice(0, 200).replace(/\n/g, ' ')}`); return r; }
    catch (e) { line(`${JSON.stringify(args).slice(0, 400)} -> THREW ${e.message}`); throw e; }
  });
};

server.tool('businesses', 'Every business Sam owns in CrewDocket, with its org id. Call first when a request could touch more than one.', {}, async () => ok(await businesses()));

server.tool('conversations',
  'Business text conversations the Mac listener has seen (iMessage/SMS from Sam\'s phone), newest first, with the last messages of each. Use for audits ("what did I cancel for weather last week").',
  { days: z.number().int().min(1).max(60).default(7), search: z.string().optional().describe('Only conversations whose name, number or messages contain this'), org: z.string().optional() },
  async ({ days, search, org }) => {
    const since = Date.now() - days * DAY;
    const out = [];
    for (const o of await orgsOr(org)) {
      const s = await db.collection(`orgs/${o}/ambientThreads`).where('updatedAt', '>', since).get();
      for (const d of s.docs) {
        const x = d.data();
        const msgs = (x.msgs || []).filter((m) => !m.ts || m.ts > since - 3 * DAY).slice(-14);
        const hay = `${x.title} ${x.phone} ${msgs.map((m) => m.text).join(' ')}`.toLowerCase();
        if (search && !hay.includes(search.toLowerCase())) continue;
        out.push({ org: o, thread: d.id, name: x.title, phone: x.phone || '', clientId: x.clientId ?? null, deal: x.deal || null, updated: tz(x.updatedAt),
          messages: msgs.map((m) => `${m.me ? 'Sam' : x.title} (${m.ts ? tz(m.ts) : '?'}): ${m.text}`) });
      }
    }
    out.sort((a, b) => (a.updated < b.updated ? 1 : -1));
    return ok(out.slice(0, 60));
  });

server.tool('conversation', 'One conversation in full, by phone number or thread id.',
  { phone: z.string().optional(), thread: z.string().optional(), org: z.string().optional() },
  async ({ phone, thread, org }) => {
    for (const o of await orgsOr(org)) {
      let d = null;
      if (thread) { const s = await db.doc(`orgs/${o}/ambientThreads/${thread}`).get(); if (s.exists) d = s; }
      else if (phone) {
        const s = await db.collection(`orgs/${o}/ambientThreads`).get();
        d = s.docs.find((x) => last10(x.get('phone')) === last10(phone)) || null;
      }
      if (d) { const x = d.data(); return ok({ org: o, thread: d.id, name: x.title, phone: x.phone, clientId: x.clientId ?? null, deal: x.deal || null, messages: (x.msgs || []).map((m) => `${m.me ? 'Sam' : x.title} (${m.ts ? tz(m.ts) : '?'}): ${m.text}`) }); }
    }
    return ok('No conversation found.');
  });

server.tool('jobs', 'CrewDocket jobs between two dates (YYYY-MM-DD), optionally for one client name or status (scheduled, confirmed, done, cancelled).',
  { from: z.string(), to: z.string(), client: z.string().optional(), status: z.string().optional(), org: z.string().optional() },
  async ({ from, to, client, status, org }) => {
    const out = [];
    for (const o of await orgsOr(org)) {
      const s = await db.collection(`orgs/${o}/jobs`).where('date', '>=', from).where('date', '<=', to).get();
      for (const d of s.docs) {
        const j = d.data();
        if (client && !String(j.clientName || '').toLowerCase().includes(client.toLowerCase())) continue;
        if (status && String(j.status || '') !== status) continue;
        out.push({ org: o, id: j.id, date: j.date, time: j.time, client: j.clientName, clientId: j.clientId, service: j.service, total: j.total, status: j.status || 'scheduled', crew: j.cleaner || '', notes: String(j.notes || '').slice(0, 160) });
      }
    }
    // Cards still waiting for Sam count as if they were already done, so two
    // replies can't both be promised the same day or the same arrival time.
    const waiting = (await (await hqRef()).collection('approvals').where('status', '==', 'waiting').get()).docs.map((d) => d.data());
    for (const c of waiting) {
      if (org && c.org !== org) continue;
      if (c.kind === 'job_change' && c.job) {
        const j = out.find((x) => x.org === c.org && String(x.id) === String(c.job.id));
        if (j) j.pending = c.job.after;
        else if (c.job.after?.date >= from && c.job.after?.date <= to) out.push({ org: c.org, id: c.job.id, client: c.job.client, total: c.job.total, date: c.job.before?.date, time: c.job.before?.time, status: c.job.before?.status, pending: c.job.after });
      }
      if (c.kind === 'new_job' && c.newJob && c.newJob.date >= from && c.newJob.date <= to) out.push({ org: c.org, id: null, client: c.newJob.clientName, total: c.newJob.total, date: c.newJob.date, time: c.newJob.time, status: 'pending new booking' });
    }
    const days = {};
    for (const j of out) {
      const d = j.pending?.status === 'cancelled' ? null : j.pending?.date || j.date;
      if (!d || d < from || d > to || j.status === 'cancelled' && !j.pending) continue;
      const t = j.pending?.time || j.time || '';
      (days[d] ||= { total: 0, jobs: [] }).total += Number(j.total) || 0;
      days[d].jobs.push(`${t} ${j.client}${j.pending ? ' (waiting for your OK)' : ''}`);
    }
    return ok({ jobs: out.sort((a, b) => (a.date + a.time < b.date + b.time ? -1 : 1)), perDay: days, note: 'perDay counts booked jobs plus moves and bookings still waiting on a card.' });
  });

server.tool('clients', 'Find CrewDocket clients by name, phone or address.',
  { search: z.string(), org: z.string().optional() },
  async ({ search, org }) => {
    const q = search.toLowerCase(); const digits = last10(search);
    const out = [];
    for (const o of await orgsOr(org)) {
      const s = await db.collection(`orgs/${o}/clients`).get();
      for (const d of s.docs) {
        const c = d.data();
        const hit = `${c.name} ${c.address} ${c.email}`.toLowerCase().includes(q) || (digits.length >= 7 && last10(c.phone || c._phone).includes(digits));
        if (hit) out.push({ org: o, id: c.id, name: c.name, phone: c.phone || '', address: c.address || '', service: c.service || '', lastServiceDate: c.lastServiceDate || '', notes: String(c.notes || '').slice(0, 200) });
      }
    }
    return ok(out.slice(0, 20));
  });

server.tool('unpaid_invoices', 'Invoices not yet paid, oldest first.', { org: z.string().optional() }, async ({ org }) => {
  const out = [];
  for (const o of await orgsOr(org)) {
    const s = await db.collection(`orgs/${o}/invoices`).get();
    for (const d of s.docs) {
      const i = d.data();
      if (i.paid === true || i.payStatus === 'paid' || /^void/i.test(i.payStatus || '')) continue;
      out.push({ org: o, id: i.id, num: i.num, client: i.clientName || i.billToName, date: i.date, owed: owedOf(i) });
    }
  }
  return ok(out.sort((a, b) => (a.date < b.date ? -1 : 1)));
});

server.tool('waiting_cards', 'Cards already waiting for Sam in HQ. Check before proposing, so you update instead of duplicating.', {}, async () => {
  const s = await (await hqRef()).collection('approvals').where('status', '==', 'waiting').get();
  return ok(s.docs.map((d) => ({ id: d.id, kind: d.get('kind'), title: d.get('title'), to: d.get('text')?.name || d.get('job')?.client || '', group: d.get('group') || '' })));
});

async function propose(card) {
  const ref = (await hqRef()).collection('approvals').doc();
  await ref.set({ ...card, status: 'waiting', run: RUN, createdAt: Date.now(), orgName: await orgName(card.org) });
  return ok(`Card ${ref.id} is waiting for Sam.`);
}

const common = {
  org: z.string(),
  why: z.string().describe('One short line Sam reads above the card: what you saw that led to this'),
  group: z.string().optional().describe('Same value on cards that belong together, e.g. the reply text and the job change for one client'),
  batch: z.string().optional().describe('Same short label on many similar cards proposed at once, e.g. "Weather reschedule texts"')
};

server.tool('propose_text',
  'Draft a text from Sam\'s own number. It is NOT sent: Sam sees it as a card and taps Send. Write like Sam texts: short, friendly, first name, no emoji unless the client uses them, sign nothing.',
  { ...common, phone: z.string(), name: z.string(), body: z.string(), thread: z.string().optional(), job_id: z.number().optional() },
  async ({ org, why, group, batch, phone, name: rawName, body, thread, job_id }) => {
    const optedOut = (await Promise.all((await orgsOr(org)).map((o) => db.collection(`orgs/${o}/leads`).where('_phone', '==', toHandle(phone)).get())))
      .some((q) => q.docs.some((d) => d.get('smsOptOut')));
    if (optedOut) return ok('Not drafted: this number texted STOP, so Sam cannot text them. Tell Sam, and suggest email or a call if there is an email or it seems worth it.');
    let name = String(rawName).replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim() || rawName;
    if (/^(there|client|customer|hi|hello|)$/i.test(name) || /^\+?\d[\d\s()-]+$/.test(name)) {   // no first name known: CrewDocket client, else thread, else number
      const cl = (await db.collection(`orgs/${org}/clients`).get()).docs.map((d) => d.data()).find((c) => last10(c.phone) && last10(c.phone) === last10(phone));
      if (cl?.name) name = String(cl.name).replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
    }
    if (/^(there|client|customer|hi|hello|)$/i.test(name)) {
      const t = thread ? (await db.doc(`orgs/${org}/ambientThreads/${thread}`).get()).get('title') : null;
      name = (t && !/^\+?\d+$/.test(t) ? t : null) || phone;
    }
    // A newer draft to the same person replaces the old one still waiting.
    const s = await (await hqRef()).collection('approvals').where('status', '==', 'waiting').get();
    await Promise.all(s.docs.filter((d) => d.get('kind') === 'text' && last10(d.get('text')?.phone) === last10(phone)).map((d) => d.ref.update({ status: 'replaced' })));
    // The last few messages, so Sam sees what he's answering without leaving the card.
    let context = [];
    try {
      let t = thread ? await db.doc(`orgs/${org}/ambientThreads/${thread}`).get() : null;
      if (!t || !t.exists) { const q = await db.collection(`orgs/${org}/ambientThreads`).get(); t = q.docs.find((d) => last10(d.get('phone')) === last10(phone)) || null; }
      if (t) context = (t.get('msgs') || []).slice(-4).map((m) => ({ me: !!m.me, text: String(m.text || '').slice(0, 400), ts: m.ts || null }));
    } catch {}
    return propose({ kind: 'text', org, why, group: group || null, batch: batch || null, title: `Text ${name}`, context, text: { phone: toHandle(phone), name, body, thread: thread || null }, jobId: job_id ?? null });
  });


// What a day looks like if this card goes through: booked jobs plus cards still
// waiting, minus the job being moved. Used to warn about clashes and full days.
const DAY_CAP = 1200;
async function dayCheck(org, date, time, jobId, total) {
  const rows = [];
  const s = await db.collection(`orgs/${org}/jobs`).where('date', '==', date).get();
  for (const d of s.docs) { const j = d.data(); if (String(j.id ?? d.id) === String(jobId) || j.status === 'cancelled') continue; rows.push({ id: j.id ?? d.id, time: j.time || '', client: j.clientName, total: Number(j.total) || 0 }); }
  const waiting = (await (await hqRef()).collection('approvals').where('status', '==', 'waiting').get()).docs.map((d) => d.data()).filter((c) => c.org === org);
  for (const c of waiting) {
    if (c.kind === 'job_change' && c.job && String(c.job.id) !== String(jobId)) {
      const i = rows.findIndex((r) => String(r.id) === String(c.job.id));
      if (i >= 0) rows.splice(i, 1);
      if ((c.job.after?.date || c.job.before?.date) === date && c.job.after?.status !== 'cancelled') rows.push({ id: c.job.id, time: c.job.after?.time || c.job.before?.time || '', client: c.job.client + ' (waiting card)', total: Number(c.job.total) || 0 });
    }
    if (c.kind === 'new_job' && c.newJob?.date === date) rows.push({ id: null, time: c.newJob.time, client: c.newJob.clientName + ' (waiting card)', total: Number(c.newJob.total) || 0 });
  }
  const sum = rows.reduce((a, r) => a + r.total, 0) + (Number(total) || 0);
  const warn = [];
  const clash = time ? rows.filter((r) => r.time === time) : [];
  if (clash.length) warn.push(`${time} is already taken by ${clash.map((r) => r.client).join(', ')}`);
  const cap = Number((await (await hqRef()).collection('state').doc('settings').get()).get('dayCap')) || DAY_CAP;
  if (sum > cap) warn.push(`that day would be $${sum}, over the $${cap} a crew can do`);
  return { warn: warn.join('; '), sum, day: rows.sort((a, b) => (a.time < b.time ? -1 : 1)).map((r) => `${r.time} ${r.client} $${r.total}`) };
}

server.tool('leads', 'Website and other quote requests in CrewDocket (leads), newest first. status: new, contacted, quoted, booked, lost. smsOptOut true means they texted STOP: never propose a text to them.',
  { org: z.string().optional(), status: z.string().optional(), days: z.number().default(30) },
  async ({ org, status, days }) => {
    const since = new Date(Date.now() - days * 864e5).toISOString();
    const out = [];
    for (const o of await orgsOr(org)) {
      const s = await db.collection(`orgs/${o}/leads`).get();
      for (const d of s.docs) {
        const l = d.data();
        const at = l.createdAt || l.dateReceived || '';
        if (at && at < since) continue;
        if (status && (l.status || 'new') !== status) continue;
        out.push({ org: o, id: l.id ?? d.id, at, name: l.name, phone: l.phone, email: l.email || '', address: l.address, service: l.service, message: l.message || l.notes || '',
          status: l.status || 'new', quote: l.quote ?? null, smsOptOut: !!l.smsOptOut, matchedClient: l.matchedClientName || null, history: String(l.hqNotes || '').slice(-300) });
      }
    }
    return ok(out.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 40));
  });

server.tool('propose_lead_update',
  'Move a lead along in CrewDocket (contacted, quoted with a price, booked, lost) and/or add a note. Sam taps Save. Pair it with the text to the customer using the same group.',
  { ...common, lead_id: z.number(), status: z.enum(['new', 'contacted', 'quoted', 'booked', 'lost']).optional(), quote: z.number().optional().describe('Quoted price before HST, only if Sam gave it or a past job for this address shows it'), note: z.string().optional() },
  async ({ org, why, group, batch, lead_id, status, quote, note }) => {
    const snap = await db.doc(`orgs/${org}/leads/${lead_id}`).get();
    if (!snap.exists) return ok(`Lead ${lead_id} not found in ${org}.`);
    const l = snap.data();
    if (!status && quote == null && !note) return ok('Nothing to change.');
    const old = await (await hqRef()).collection('approvals').where('status', '==', 'waiting').where('kind', '==', 'lead').get();
    for (const d of old.docs) if (String(d.get('lead.id')) === String(lead_id) && d.get('org') === org) await d.ref.update({ status: 'skipped', decidedAt: Date.now(), note: 'replaced by a newer card' });
    return propose({ kind: 'lead', org, why, group: group || null, batch: batch || null, title: `Update ${l.name || 'lead'} in CrewDocket`,
      lead: { id: lead_id, name: l.name || '', service: l.service || '', address: l.address || '', before: l.status || 'new', after: Object.fromEntries(Object.entries({ status, quote, note }).filter(([, v]) => v != null && v !== '')) } });
  });

server.tool('propose_job_change',
  'Move, confirm, cancel or reopen an existing CrewDocket job. Sam taps Confirm to apply it. Pair with the text that tells the client, using the same group.',
  { ...common, job_id: z.number(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD'), time: z.string().regex(/^\d{2}:\d{2}$/).optional().describe('Arrival time, HH:MM 24h. Pick a real time, e.g. 09:00 or 13:30, never a word like morning'), status: z.enum(['scheduled', 'confirmed', 'cancelled']).optional(), note: z.string().optional() },
  async ({ org, why, group, batch, job_id, date, time, status, note }) => {
    const snap = await db.doc(`orgs/${org}/jobs/${job_id}`).get();
    if (!snap.exists) return ok(`Job ${job_id} not found in ${org}.`);
    const j = snap.data();
    const after = Object.fromEntries(Object.entries({ date, time, status, note }).filter(([, v]) => v));
    if (!after.date && !after.time && !after.status) return ok('Nothing to change: give a new date, time or status.');
    // A newer plan for the same job replaces the older waiting card.
    const old = await (await hqRef()).collection('approvals').where('status', '==', 'waiting').where('kind', '==', 'job_change').get();
    for (const d of old.docs) if (String(d.get('job.id')) === String(job_id) && d.get('org') === org) await d.ref.update({ status: 'skipped', decidedAt: Date.now(), note: 'replaced by a newer card' });
    const verb = status === 'cancelled' ? 'Cancel' : date ? 'Move' : status === 'confirmed' ? 'Confirm' : time ? 'Retime' : 'Update';
    const chk = status === 'cancelled' ? { warn: '' } : await dayCheck(org, date || j.date, time || j.time, job_id, j.total);
    const res = await propose({ kind: 'job_change', org, why, group: group || null, batch: batch || null, title: `${verb} ${j.clientName}'s job`, warn: chk.warn || null,
      job: { id: job_id, client: j.clientName, service: j.service, total: j.total, before: { date: j.date, time: j.time, status: j.status || 'scheduled' }, after } });
    if (!chk.warn) return res;
    return ok(`Card made, but check it: ${chk.warn}. The day: ${chk.day.join(' | ')}. If that is wrong, propose again with a free time or the other day (the new card replaces this one, and fix the paired text too), or tell Sam why it is fine.`);
  });

server.tool('propose_new_job', 'Book a new CrewDocket job. Sam taps Book to create it.',
  { ...common, client_name: z.string(), client_id: z.number().optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), time: z.string().regex(/^\d{2}:\d{2}$/).default('09:00'), service: z.string(), total: z.number(), notes: z.string().optional() },
  async ({ org, why, group, batch, client_name, client_id, date, time, service, total, notes }) => {
    const chk = await dayCheck(org, date, time, null, total);
    const res = await propose({ kind: 'new_job', org, why, group: group || null, batch: batch || null, title: `Book ${client_name}`, warn: chk.warn || null, newJob: { clientName: client_name, clientId: client_id ?? null, date, time, service, total, notes: notes || '' } });
    return chk.warn ? ok(`Card made, but check it: ${chk.warn}. The day: ${chk.day.join(' | ')}. Propose again with a free time or another day if that is wrong, or tell Sam why it is fine.`) : res;
  });

server.tool('dismiss_pickup', 'Clear a listener card from CrewDocket\'s queue once HQ has handled it.', { org: z.string(), pickup_id: z.string() }, async ({ org, pickup_id }) => {
  await db.doc(`orgs/${org}/sidekickInbox/${pickup_id}`).update({ status: 'done', handledAt: new Date().toISOString() });
  return ok('Cleared.');
});

await server.connect(new StdioServerTransport());
