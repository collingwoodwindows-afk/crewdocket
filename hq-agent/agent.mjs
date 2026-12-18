// Cullen HQ's agent, running on Sam's Mac (launchd keeps it alive).
//
//  1. Talk: a message Sam writes in HQ is answered by Claude Code on his Claude
//     subscription, with HQ's tools (tools.mjs) for his texts and CrewDocket.
//  2. Replies: when a client texts and the listener has the conversation, the
//     agent drafts the reply (and the job change it implies) as cards.
//  3. Approve: a card Sam approves is carried out here, deterministically:
//     the text goes out through Messages, the job changes in CrewDocket.
//
// Nothing is ever sent or changed without a card Sam approved.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { db, uid, hqRef, businesses, rehearsal } from './lib/fire.mjs';
import { execute } from './lib/act.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = '0.1.0';
const CLAUDE = process.env.HQ_CLAUDE || path.join(os.homedir(), '.local/bin/claude');
const WORK = path.join(os.homedir(), '.cullen-hq');
const DEBOUNCE_MS = 75 * 1000;      // let a client finish a burst of texts
const MODEL = process.env.HQ_MODEL || 'sonnet';
const REPLY_MODEL = process.env.HQ_REPLY_MODEL || 'sonnet';  // haiku tried in rehearsal: double-booked a 9:00 and missed the day cap  // client replies; see .bench-replies.mjs
const API_CAP_DEFAULT = 10;          // US$ a month the API backup may spend, unless settings say otherwise
const RETRY_MS = 15 * 60 * 1000;     // while out of usage, try the oldest waiting item this often
const LIMIT_RX = /usage limit|limit reached|hit your limit|out of (extra )?usage|rate.?limit|resets? (at|in|on)|5-hour limit|weekly limit|credit balance/i;
fs.mkdirSync(WORK, { recursive: true });

const log = (...a) => console.log(new Date().toISOString(), ...a);
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const weekday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto', weekday: 'long' });

// One Claude conversation per day and per mode, so practice runs never leak into real work.
let MODE = 'live';
const sessionKey = () => `${today()}:${MODE}`;

function subscriptionToken() {
  try { return execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'cullen-hq-claude', '-w'], { encoding: 'utf8' }).trim(); }
  catch { return ''; }
}

let HQ, STATE;
function apiKey() {
  try { return execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'cullen-hq-api', '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return ''; }
}
const month = () => today().slice(0, 7);

async function setState(patch) { try { await STATE.set({ ...patch, beat: Date.now(), version: VERSION }, { merge: true }); } catch (e) { log('state', e.message); } }

// ── One Claude Code run, one at a time ────────────────────────────────────
const queue = [];
let running = false;
function enqueue(job) { queue.push(job); pump(); }
async function pump() {
  if (running) return;
  const job = queue.shift();
  if (!job) return;
  running = true;
  await setState({ busy: job.label });
  try { await job.fn(); } catch (e) { log('job failed', job.label, e.message); }
  running = false;
  await setState({ busy: null });
  pump();
}

async function system() {
  const biz = await businesses();
  const practice = await rehearsal();
  return [
    ...(practice ? ['REHEARSAL MODE: you are working on a practice copy. Behave exactly as you would for real; Sam is testing you. Texts you propose go to Sam\'s own phone, labelled.'] : []),
    `You are Cullen HQ, the operations agent for Sam Cullen's businesses in Barrie and Collingwood, Ontario. Today is ${weekday()}, ${today()} (America/Toronto).`,
    `Businesses (CrewDocket org ids): ${biz.map((b) => `${b.name} = ${b.org}`).join('; ')}. Collingwood Window Cleaning is the main one.`,
    `Services each business lists (its price book; prices are not stored, Sam prices each job): ${(await Promise.all(biz.map(async (b) => { const c = ((await db.doc(`orgs/${b.org}/meta/shared`).get()).get('settings.pricing.catalog')) || {}; return `${b.name}: ${Object.values(c).map((x) => x.label).join(', ') || 'none listed'}`; }))).join('; ')}. The website also offers carpet cleaning and Christmas lights.`,
    'You run on Sam\'s Mac. You can read his business text conversations (the Mac listener\'s copy), CrewDocket jobs, clients and invoices with the hq tools.',
    'You can NOT send or change anything yourself. To act, propose cards: propose_text, propose_job_change, propose_new_job. Sam approves each with one tap in the HQ app, and the Mac carries it out. Never claim something was sent or booked.',
    'Pair cards that belong together with the same group value (for example "smith-dec22"): the reply text and the job change for one client.',
    'When a client agrees to a date, propose the job change (status confirmed, with the date and time) and a short confirming text. When a job is lost to weather, propose moving it and a text offering the new day. When a client cancels, propose the cancellation and a kind reply.',
    'Write texts the way Sam texts clients: short, warm, plain, first name, no sign-off, no emoji unless they used one, never pushy. Times like "Tuesday the 22nd, in the afternoon".',
    'Only state facts you read with the tools. Never promise or describe the weather or a forecast, and never invent a reason, price or detail the conversation does not show.',
    'Rescheduling: when offering days (for example "Monday or Tuesday"), propose only the text; do not move the job until the client picks a day. When they pick, check that day with the jobs tool: keep a day near $1,000 to $1,200 of work for one crew, use perDay from the jobs tool, which already counts cards still waiting for Sam. Give each job a real arrival time (HH:MM) that does not clash with the other jobs that day: first job 09:00, then roughly 11:00, 13:00, 14:30, keeping the old slot when it is free. Keep anything the client asked for (morning only, afternoon, crew member, screens). If the day is full, offer the other day. In the text, give the arrival as a window ("between 9 and 10"), and promise nothing else, such as a follow-up text, that Sam did not ask for.',
    'Names: CrewDocket client names sometimes carry notes or an address (a discount note after the name, or a street address instead of a name). Address people by the first name they use in the conversation; if you cannot tell, skip the name rather than guess.',
    'Leads (quote requests from the website): use the leads tool. Sam answers new leads by text, usually within the hour, first confirming the house and what they want; the price comes after he has looked. Never text a number that texted STOP (smsOptOut). Use propose_lead_update to keep the lead status right (contacted, quoted with the price, booked, lost).',
    'Many similar cards at once (an outreach to several clients): give them the same batch value, a short label such as "Weather reschedule texts", so Sam can review and send them together.',
    'Check waiting_cards first so you replace or skip rather than duplicate. If a conversation is personal or needs nothing, propose nothing.',
    'You are talking to Sam himself: call him "you", never "Sam". Finish with a short plain answer (2 to 5 lines): what you found and which cards are waiting. No headings, no markdown tables.'
  ].join('\n');
}

function runClaude(prompt, { runId, resume, model = MODEL, billing = 'subscription' } = {}) {
  return new Promise(async (resolve) => {
    const mcp = path.join(WORK, `mcp-${runId}.json`);
    fs.writeFileSync(mcp, JSON.stringify({ mcpServers: { hq: { command: process.execPath, args: [path.join(HERE, 'tools.mjs')], env: { HQ_RUN: runId, PATH: process.env.PATH, HOME: os.homedir() } } } }));
    const args = ['-p', prompt, '--output-format', 'json', '--model', model, '--max-turns', '30',
      '--mcp-config', mcp, '--strict-mcp-config', '--allowedTools', 'mcp__hq',
      // Lean runs: none of Claude Code's own tools or coding instructions, only HQ's.
      // That cuts each run's overhead from ~30k tokens to the HQ prompt alone.
      '--tools', '', '--setting-sources', '',
      '--system-prompt', await system()];
    if (resume) args.push('--resume', resume);
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    if (billing === 'api') env.ANTHROPIC_API_KEY = apiKey();    // backup only, capped (see draftReply)
    else { const tok = subscriptionToken(); if (tok) env.CLAUDE_CODE_OAUTH_TOKEN = tok; }
    const child = spawn(CLAUDE, args, { cwd: WORK, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const kill = setTimeout(() => child.kill('SIGTERM'), 8 * 60 * 1000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', () => {
      clearTimeout(kill);
      try { fs.rmSync(mcp); } catch {}
      let r = null;
      try { r = JSON.parse(out.trim().split('\n').pop()); } catch {}
      if (!r) return resolve({ ok: false, limited: LIMIT_RX.test(err), text: `The agent stopped without an answer. ${err.slice(0, 300)}` });
      if ((r.is_error || r.subtype === 'error_during_execution') && LIMIT_RX.test(String(r.result || '') + err)) return resolve({ ok: false, limited: true, text: String(r.result || 'Out of Claude usage.') });
      if (r.is_error || /not logged in/i.test(r.result || '')) return resolve({ ok: false, text: /not logged in/i.test(r.result || '') ? 'The Mac agent isn\'t signed in to Claude yet. Run `claude setup-token` on the Mac and save it as HQ asked.' : String(r.result || 'Something went wrong.'), session: r.session_id });
      resolve({ ok: true, text: String(r.result || '').trim(), session: r.session_id, cost: r.total_cost_usd || 0, turns: r.num_turns });
    });
  });
}

// ── 1. Talk ───────────────────────────────────────────────────────────────
async function answer(doc) {
  const m = doc.data();
  const runId = doc.id;
  const st = (await STATE.get()).data() || {};
  const resume = st.sessionDay === sessionKey() ? st.session : undefined;
  let prompt = m.text;
  if (m.kind === 'pickup' && m.pickup) {
    const p = m.pickup;
    prompt = `The listener caught this deal in ${p.customer || p.title}'s texts (org ${p.org}, pickup ${p.id}, thread ${p.thread || '?'}): "${p.text}". ` +
      `Read the conversation, then propose what Sam needs to finish it: the CrewDocket change (book, move, confirm or cancel) and the reply text, as one group. Then dismiss the pickup with dismiss_pickup.`;
  }
  await doc.ref.update({ status: 'working', startedAt: Date.now() });
  const r = await runClaude(prompt, { runId, resume });
  if (r.limited) {                                     // keep it; it runs when usage is back
    await doc.ref.update({ status: 'waiting_usage' });
    await outOfUsage(r.text);
    return;
  }
  await usageBack();
  await HQ.collection('chat').add({ role: 'agent', text: r.text, at: Date.now(), run: runId, ok: r.ok, cost: r.cost || 0 });
  await doc.ref.update({ status: r.ok ? 'done' : 'error', doneAt: Date.now() });
  if (r.session) await setState({ session: r.session, sessionDay: sessionKey() });
}

// ── 2. Replies from clients ───────────────────────────────────────────────
const timers = new Map();
async function onThread(org, d) {
  const x = d.data();
  const msgs = x.msgs || [];
  const lastIn = [...msgs].reverse().find((m) => !m.me);
  if (!lastIn || !lastIn.ts) return;
  const last = msgs[msgs.length - 1];
  if (last && last.me) return;                                   // Sam already answered
  const seenRef = HQ.collection('seen').doc(d.id);
  const seen = (await seenRef.get()).get('ts') || 0;
  if (lastIn.ts <= seen) return;
  if (Date.now() - lastIn.ts > 6 * 3600 * 1000) return;          // only fresh texts, not history
  clearTimeout(timers.get(d.id));
  timers.set(d.id, setTimeout(() => {
    timers.delete(d.id);
    enqueue({ label: `Reading ${x.title}'s text`, fn: () => draftReply(org, d.id) });
  }, DEBOUNCE_MS));
}

// One client text → a drafted reply. On the subscription first; if that is out of
// usage, on the API within the monthly cap; if neither, it waits in hq/pending
// and is drafted as soon as usage is back. Nothing is dropped.
async function draftReply(org, threadId) {
  const d = await db.doc(`orgs/${org}/ambientThreads/${threadId}`).get();
  if (!d.exists) return;
  const x = d.data();
  const msgs = x.msgs || [];
  const lastIn = [...msgs].reverse().find((m) => !m.me);
  if (!lastIn) return;
  if (msgs[msgs.length - 1]?.me) { await HQ.collection('pending').doc(threadId).delete().catch(() => {}); return; }  // Sam answered meanwhile
  const runId = `reply-${threadId}-${lastIn.ts}`;
  const prompt = `${x.title} (${x.phone || 'no number'}) just texted Sam: "${lastIn.text}". Org ${org}, thread ${threadId}. ` +
    'Read the conversation and their CrewDocket jobs. If it needs an answer, propose the reply and any job change it implies, grouped. If it needs nothing (a thanks, a tapback), propose nothing. ' +
    'Before promising a day or time, call jobs for that day and read perDay; if cards for this client are already waiting, check them again the same way rather than trusting them. ' +
    'If the client asked a question before choosing, answer it and keep the original question going.';
  let r = await runClaude(prompt, { runId, model: REPLY_MODEL });
  let via = 'subscription';
  if (r.limited) {
    await outOfUsage(r.text);
    if (await apiRoom()) { r = await runClaude(prompt, { runId: runId + '-api', model: REPLY_MODEL, billing: 'api' }); via = 'api'; if (r.ok) await spent(r.cost); }
  } else if (r.ok) await usageBack();
  if (!r.ok) {
    await HQ.collection('pending').doc(threadId).set({ org, threadId, title: x.title, ts: lastIn.ts, at: Date.now(), why: r.limited ? 'usage' : 'error' });
    if (!r.limited) log('reply draft failed', x.title, r.text.slice(0, 200));
    return;
  }
  await HQ.collection('seen').doc(threadId).set({ ts: lastIn.ts, at: Date.now() });
  await HQ.collection('pending').doc(threadId).delete().catch(() => {});
  if (!/propose nothing|nothing to do|no action/i.test(r.text)) {
    await HQ.collection('chat').add({ role: 'agent', text: r.text + (via === 'api' ? '\n\n(Drafted on the API backup while your Claude usage is out.)' : ''), at: Date.now(), run: runId, ok: true, auto: true, about: x.title, via, cost: r.cost || 0 });
  }
}

// A new quote request → the first contact (and the lead's status), drafted as cards.
async function draftLead(org, leadId) {
  const seenRef = HQ.collection('seen').doc(`lead-${org}-${leadId}`);
  if ((await seenRef.get()).exists) return;
  const l = (await db.doc(`orgs/${org}/leads/${leadId}`).get()).data();
  if (!l) return;
  const runId = `lead-${leadId}`;
  const prompt = `A new quote request just came in: lead ${leadId} in org ${org}. ${JSON.stringify({ name: l.name, phone: l.phone, email: l.email, address: l.address, service: l.service, message: l.message || l.notes, smsOptOut: !!l.smsOptOut })}. ` +
    'Check clients and jobs for this phone, name or address first. Then propose what Sam would do next, grouped: usually the first text plus propose_lead_update to "contacted". ' +
    'If they are a past client, say so in why, and if a past job at this address shows the price for the same service, you may offer that price in the text and on the lead (quoted). If that client already had a job done or booked in the last 45 days, this request may be the one that led to it or a duplicate: do not offer to book again, flag it in why and propose only a lead update to the right status (booked) with a note. Otherwise never invent a price: confirm the address and what they need, the way Sam does ("Hi <first name>! We got your request for a quote on the gutters at <address>. Is that the right house?"). ' +
    'If the service is one the business does not list or seldom does, still reply politely; say what you are unsure about in why. If smsOptOut is true, do not propose a text: tell Sam, and suggest email if there is one.';
  let r = await runClaude(prompt, { runId, model: REPLY_MODEL });
  let via = 'subscription';
  if (r.limited) {
    await outOfUsage(r.text);
    if (await apiRoom()) { r = await runClaude(prompt, { runId: runId + '-api', model: REPLY_MODEL, billing: 'api' }); via = 'api'; if (r.ok) await spent(r.cost); }
  } else if (r.ok) await usageBack();
  if (!r.ok) {
    await HQ.collection('pending').doc(`lead-${leadId}`).set({ kind: 'lead', org, leadId, title: l.name || 'Lead', ts: Date.now(), at: Date.now(), why: r.limited ? 'usage' : 'error' });
    return;
  }
  await seenRef.set({ at: Date.now() });
  await HQ.collection('pending').doc(`lead-${leadId}`).delete().catch(() => {});
  await HQ.collection('chat').add({ role: 'agent', text: r.text + (via === 'api' ? '\n\n(Drafted on the API backup while your Claude usage is out.)' : ''), at: Date.now(), run: runId, ok: true, auto: true, about: `New lead: ${l.name || 'website'}`, via, cost: r.cost || 0 });
}

// ── Usage: out, back, and the API backup's monthly cap ─────────────────────
let limited = false;
async function outOfUsage(text) {
  if (limited) return;
  limited = true;
  const reset = (String(text).match(/resets?\s+(?:at\s+|on\s+|in\s+)?([^.\n]{2,40})/i) || [])[1] || null;
  log('out of usage', reset || '');
  await setState({ limited: { since: Date.now(), reset, note: String(text).slice(0, 200) } });
}
async function usageBack() {
  if (!limited) return;
  limited = false;
  log('usage back');
  await setState({ limited: null });
  setTimeout(catchUp, 1000);
}
async function apiRoom() {
  if (!apiKey()) return false;
  const st = (await STATE.get()).data() || {};
  const cap = Number(((await HQ.collection('state').doc('settings').get()).data() || {}).apiCapUsd ?? API_CAP_DEFAULT);
  const usedThisMonth = st.api?.month === month() ? Number(st.api.usd || 0) : 0;
  return usedThisMonth < cap;
}
async function spent(usd) {
  const st = (await STATE.get()).data() || {};
  const used = (st.api?.month === month() ? Number(st.api.usd || 0) : 0) + Number(usd || 0);
  await setState({ api: { month: month(), usd: Math.round(used * 10000) / 10000, replies: (st.api?.month === month() ? st.api.replies || 0 : 0) + 1 } });
}
// Work through everything that waited, oldest first: client replies, then your messages.
async function catchUp() {
  const pend = (await HQ.collection('pending').get()).docs.map((p) => p.data()).sort((a, b) => a.ts - b.ts);
  for (const p of pend) enqueue({ label: `Catching up: ${p.title}`, fn: () => (p.kind === 'lead' ? draftLead(p.org, p.leadId) : draftReply(p.org, p.threadId)) });
  const talk = (await HQ.collection('chat').where('status', '==', 'waiting_usage').get()).docs.sort((a, b) => a.get('at') - b.get('at'));
  for (const c of talk) { await c.ref.update({ status: 'new' }); }   // the chat watcher picks them up
}
// While out, retry one waiting item now and then; a success flips us back.
setInterval(() => { if (limited && queue.length === 0) catchUp().catch((e) => log('catch up', e.message)); }, RETRY_MS);

// ── 3. Carry out approved cards ───────────────────────────────────────────
async function carryOut(doc) {
  const claimed = await db.runTransaction(async (tx) => {
    const s = await tx.get(doc.ref);
    if (s.get('status') !== 'approved') return false;
    tx.update(doc.ref, { status: 'running', runAt: Date.now() });
    return true;
  });
  if (!claimed) return;
  const a = (await doc.ref.get()).data();
  try {
    const done = await execute(a);
    await doc.ref.update({ status: 'done', result: done, doneAt: Date.now() });
    log('done', a.kind, done);
  } catch (e) {
    await doc.ref.update({ status: 'failed', error: e.message.slice(0, 300), doneAt: Date.now() });
    log('failed', a.kind, e.message);
  }
}

// ── Start ─────────────────────────────────────────────────────────────────
async function main() {
  HQ = await hqRef();
  STATE = HQ.collection('state').doc('agent');
  await HQ.set({ owner: await uid(), updatedAt: Date.now() }, { merge: true });
  await setState({ startedAt: Date.now(), busy: null, limited: null, signedIn: !!subscriptionToken() });
  setInterval(() => setState({ signedIn: !!subscriptionToken() }), 60 * 1000);
  log('Cullen HQ agent', VERSION, 'up');
  setTimeout(() => catchUp().catch((e) => log('catch up', e.message)), 5000);

  HQ.collection('chat').where('status', '==', 'new').onSnapshot((s) => {
    s.docChanges().filter((c) => c.type === 'added').forEach((c) => {
      if (c.doc.get('role') !== 'user') return;
      enqueue({ label: 'Answering you', fn: () => answer(c.doc) });
    });
  }, (e) => log('chat watch', e.message));

  HQ.collection('approvals').where('status', '==', 'approved').onSnapshot((s) => {
    s.docChanges().filter((c) => c.type !== 'removed').forEach((c) => carryOut(c.doc));
  }, (e) => log('approvals watch', e.message));

  // Flipping rehearsal mode changes which businesses are watched: restart clean
  // (launchd brings the agent straight back).
  const practice = await rehearsal();
  MODE = practice ? 'rehearsal' : 'live';
  await setState({ rehearsal: practice });
  HQ.collection('state').doc('settings').onSnapshot((s) => {
    if ((s.get('rehearsal') === true) !== practice) { log('rehearsal switched, restarting'); setTimeout(() => process.exit(0), 500); }
  });

  const startedAt = Date.now() - 10 * 60 * 1000;
  for (const b of await businesses()) {
    db.collection(`orgs/${b.org}/ambientThreads`).where('updatedAt', '>', startedAt).onSnapshot((s) => {
      s.docChanges().filter((c) => c.type !== 'removed').forEach((c) => onThread(b.org, c.doc).catch((e) => log('thread', e.message)));
    }, (e) => log('threads watch', b.org, e.message));
    const since = new Date(startedAt).toISOString();
    db.collection(`orgs/${b.org}/leads`).where('createdAt', '>', since).onSnapshot((s) => {
      s.docChanges().filter((c) => c.type === 'added').forEach((c) => {
        if ((c.doc.get('status') || 'new') !== 'new') return;
        enqueue({ label: `New lead: ${c.doc.get('name') || 'website'}`, fn: () => draftLead(b.org, c.doc.id) });
      });
    }, (e) => log('leads watch', b.org, e.message));
  }
}

main().catch((e) => { log('fatal', e); process.exit(1); });
