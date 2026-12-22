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
import { startPush, startReminders } from './lib/extras.mjs';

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
  const cap = Number((await HQ.collection('state').doc('settings').get()).get('dayCap')) || 1200;
  return [
    `Crew day cap: $${cap} of work per crew per day (Sam sets this in HQ).`,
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
    'Rescheduling: when offering days (for example "Monday or Tuesday"), propose only the text; do not move the job until the client picks a day. When they pick, check that day with the jobs tool: keep a day within the crew day cap below, use perDay from the jobs tool, which already counts cards still waiting for Sam. Give each job a real arrival time (HH:MM) that does not clash with the other jobs that day: first job 09:00, then roughly 11:00, 13:00, 14:30, keeping the old slot when it is free. Keep anything the client asked for (morning only, afternoon, crew member, screens). If the day is full, offer the other day. In the text, give the arrival as a window ("between 9 and 10"), and promise nothing else, such as a follow-up text, that Sam did not ask for.',
    'Names: CrewDocket client names sometimes carry notes or an address (a discount note after the name, or a street address instead of a name). Address people by the first name they use in the conversation; if you cannot tell, skip the name rather than guess.',
    'Leads (quote requests from the website): use the leads tool. Sam answers new leads by text, usually within the hour, first confirming the house and what they want; the price comes after he has looked. Never text a number that texted STOP (smsOptOut). Use propose_lead_update to keep the lead status right (contacted, quoted with the price, booked, lost).',
    'Many similar cards at once (an outreach to several clients): give them the same batch value, a short label such as "Weather reschedule texts", so Sam can review and send them together.',
    'Things change between messages (Sam taps cards, clients text): before answering, look again with the tools; never answer from earlier results in this conversation.',
    'Check waiting_cards first so you replace or skip rather than duplicate. If a conversation is personal or needs nothing, propose nothing.',
    'You are talking to Sam himself: call him "you", never "Sam". Finish with a short plain answer (2 to 5 lines): what you found and which cards are waiting. Plain text only: no headings, no bold or ** marks, no tables; short lines or a simple dash list are fine.'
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
  const resume = st.sessionDay === sessionKey() && Date.now() - (st.sessionAt || 0) < 30 * 60 * 1000 ? st.session : undefined;  // a fresh start after a quiet half hour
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
  const made = r.ok ? await cardsMade(runId) : 0;
  await HQ.collection('chat').add({ role: 'agent', text: r.ok ? checked(r.text, made) : r.text, at: Date.now(), run: runId, ok: r.ok, cost: r.cost || 0, cards: made });
  await doc.ref.update({ status: r.ok ? 'done' : 'error', doneAt: Date.now() });
  if (r.session) await setState({ session: r.session, sessionDay: sessionKey(), sessionAt: Date.now() });
}

// ── 2. Replies from clients ───────────────────────────────────────────────
const timers = new Map();

// Free filters before any Claude run, so usage only goes on business texts that
// may need something: (1) the number must be a CrewDocket client or lead, so
// personal texts, friends and promos are never read by Claude; (2) a reply that
// is only a thanks, ok or tapback is marked done without a run.
const known = { at: 0, phones: new Set() };
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
async function isBusiness(org, x) {
  if (x.clientId != null) return true;
  // A new number: the booking listener has already sorted this thread (cheaply,
  // on the API). Anything it saw as a possible job, quote or booking counts.
  const deal = x.deal || {};
  if (x.pickup || (deal.stage && deal.stage !== 'none') || (deal.action && deal.action !== 'none') || deal.price || deal.job) return true;
  if (BIZ.test((x.msgs || []).filter((m) => !m.me).slice(-5).map((m) => m.text).join(' '))) return true;
  if (Date.now() - known.at > 10 * 60 * 1000) {
    known.phones = new Set(); known.at = Date.now();
    for (const b of await businesses()) {
      for (const c of ['clients', 'leads']) (await db.collection(`orgs/${b.org}/${c}`).get()).docs.forEach((d) => { const p = last10(d.get('phone')); if (p.length === 10) known.phones.add(p); });
    }
  }
  return known.phones.has(last10(x.phone));
}
const BIZ = /\b(window|windows|gutter|gutters|eaves|eavestrough|quote|estimate|price|cost|clean|cleaning|pressure ?wash|power ?wash|soft ?wash|screens|christmas lights|book|booking|availability|available|come by|how much)\b/i;
const ACK = /^(ok(ay)?|k|kk|thanks?|thank you|thx|ty|sounds good|perfect|great|awesome|cool|good|yes thanks|ok thanks|okay thanks|will do|see you then|👍|🙏|😊|🙂|❤️|\s)+[.!]*$/i;
const TAPBACK = /^(Liked|Loved|Laughed at|Emphasized|Questioned|Disliked|Reacted .+ to) [“"]/;
function onlyAcks(msgs) {
  const fresh = [];
  for (let i = msgs.length - 1; i >= 0 && !msgs[i].me; i--) fresh.push(String(msgs[i].text || '').trim());
  return fresh.length > 0 && fresh.every((t) => TAPBACK.test(t) || ACK.test(t));
}

async function onThread(org, d) {
  const x = d.data();
  const msgs = x.msgs || [];
  const lastIn = [...msgs].reverse().find((m) => !m.me);
  const skip = (why) => { if (lastIn && Date.now() - (lastIn.ts || 0) < 3600e3) log('thread skip', x.title, why); };
  if (!lastIn || !lastIn.ts) return;
  const last = msgs[msgs.length - 1];
  if (last && last.me) return skip('you answered last');
  const seenRef = HQ.collection('seen').doc(d.id);
  const seen = (await seenRef.get()).get('ts') || 0;
  if (lastIn.ts <= seen) return skip('already drafted');
  if (Date.now() - lastIn.ts > 6 * 3600 * 1000) return;          // only fresh texts, not history
  if (onlyAcks(msgs)) { await seenRef.set({ ts: lastIn.ts, at: Date.now(), ack: true }); return skip('just a thanks or tapback'); }
  if (timers.has(d.id) && timers.get(d.id).lastTs === lastIn.ts) return;   // already waiting on this one
  log('client text', x.title, 'drafting in', DEBOUNCE_MS / 1000, 's');
  clearTimeout(timers.get(d.id));
  const t = setTimeout(() => {
    timers.delete(d.id);
    enqueue({ label: `Reading ${x.title}'s text`, fn: () => draftReply(org, d.id) });
  }, DEBOUNCE_MS);
  t.lastTs = lastIn.ts;
  timers.set(d.id, t);
}


// Trust, but verify: count the cards a run really saved. If the model says it
// made cards and none exist, say so plainly instead of passing the claim on.
async function cardsMade(...runIds) {
  let n = 0;
  for (const id of runIds) n += (await HQ.collection('approvals').where('run', '==', id).get()).size;
  return n;
}
function checked(text, n) {
  if (n === 0 && /\b(I('ve| have)|I'm|I am|I)\s+(just\s+)?(proposed|proposing|drafted|drafting|queued|made|added|put)\b|cards? (are|is) now waiting/i.test(text)) { log('claimed cards but saved none'); return text + '\n\nHeads up: HQ said it made a card, but none was saved. Ask again in Talk, or handle this one yourself.'; }
  return text;
}


// The model sometimes writes "card waiting" without calling the tool. One nudge,
// in the same conversation, usually fixes it; checked() still flags a miss.
async function makeGood(r, runId, opts = {}) {
  if (!r.ok || !r.session || !/\b(I('ve| have)|I'm|I am|I)\s+(just\s+)?(proposed|proposing|drafted|drafting|queued|made|added|put)\b|cards? (are|is) now waiting/i.test(r.text)) return r;
  if ((await cardsMade(runId, runId + '-api', runId + '-fix')) > 0) return r;
  log('no cards saved, nudging', runId);
  const again = await runClaude('You wrote that cards are waiting, but no propose_ tool was called, so nothing was saved. Call the propose tools now for exactly what you described, then give the same short answer.',
    { runId: runId + '-fix', resume: r.session, model: opts.model || MODEL, billing: opts.billing });
  return again.ok ? again : r;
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
  if (!(await isBusiness(org, x))) { log('not a business text, skipped', x.title); return; }   // personal texts never reach Claude
  if (onlyAcks(msgs)) { await HQ.collection('seen').doc(threadId).set({ ts: lastIn.ts, at: Date.now(), ack: true }); return; }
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
  if (r.ok) r = await makeGood(r, via === 'api' ? runId + '-api' : runId, { model: REPLY_MODEL, billing: via === 'api' ? 'api' : undefined });
  if (!r.ok) {
    await HQ.collection('pending').doc(threadId).set({ org, threadId, title: x.title, ts: lastIn.ts, at: Date.now(), why: r.limited ? 'usage' : 'error' });
    if (!r.limited) log('reply draft failed', x.title, r.text.slice(0, 200));
    return;
  }
  await HQ.collection('seen').doc(threadId).set({ ts: lastIn.ts, at: Date.now() });
  await HQ.collection('pending').doc(threadId).delete().catch(() => {});
  if (!/propose nothing|nothing to do|no action/i.test(r.text)) {
    const made = await cardsMade(runId, runId + '-api', runId + '-fix', runId + '-api-fix');
    await HQ.collection('chat').add({ role: 'agent', text: checked(r.text, made) + (via === 'api' ? '\n\n(Drafted on the API backup while your Claude usage is out.)' : ''), at: Date.now(), run: runId, ok: true, auto: true, about: x.title, via, cost: r.cost || 0, cards: made });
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
  if (r.ok) r = await makeGood(r, via === 'api' ? runId + '-api' : runId, { model: REPLY_MODEL, billing: via === 'api' ? 'api' : undefined });
  if (!r.ok) {
    await HQ.collection('pending').doc(`lead-${leadId}`).set({ kind: 'lead', org, leadId, title: l.name || 'Lead', ts: Date.now(), at: Date.now(), why: r.limited ? 'usage' : 'error' });
    return;
  }
  await seenRef.set({ at: Date.now() });
  await HQ.collection('pending').doc(`lead-${leadId}`).delete().catch(() => {});
  const made = await cardsMade(runId, runId + '-api', runId + '-fix', runId + '-api-fix');
  await HQ.collection('chat').add({ role: 'agent', text: checked(r.text, made) + (via === 'api' ? '\n\n(Drafted on the API backup while your Claude usage is out.)' : ''), at: Date.now(), run: runId, ok: true, auto: true, about: `New lead: ${l.name || 'website'}`, via, cost: r.cost || 0, cards: made });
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
// An approved card waits for its sendAt: a few seconds so Sam can undo, or the
// morning for a text approved in quiet hours. At that moment it must still be
// approved (not undone) and still due (not pushed later), or nothing happens.
const holds = new Map();
async function carryOut(doc) {
  const due = Number(doc.get('sendAt')) || 0;
  if (due > Date.now() + 250) {
    clearTimeout(holds.get(doc.id));
    holds.set(doc.id, setTimeout(() => { holds.delete(doc.id); doc.ref.get().then((d) => d.exists && carryOut(d)).catch((e) => log('hold', e.message)); }, Math.min(due - Date.now(), 2 ** 31 - 1)));
    return;
  }
  const claimed = await db.runTransaction(async (tx) => {
    const s = await tx.get(doc.ref);
    if (s.get('status') !== 'approved') return false;
    if ((Number(s.get('sendAt')) || 0) > Date.now() + 250) return false;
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


// A Firestore watch can die or silently stall after the Mac's network drops
// (seen Dec 18: deaf for three days while still looking "Ready"). Two guards:
// any watch error restarts the agent, and a canary doc is written every two
// minutes and must come back through a watch; if it doesn't, restart.
function die(what, org, e) {
  if (e === undefined) { e = org; org = ''; }
  log('watch failed, restarting:', what, org || '', e?.message || e);
  setTimeout(() => process.exit(1), 1000);
}
let canarySeen = Date.now();
function startCanary() {
  const ref = HQ.collection('state').doc('canary');
  ref.onSnapshot((d) => { const at = d.get('at'); if (at) { canarySeen = Date.now(); setState({ listening: Date.now() }); } }, (e) => die('canary watch', e));
  setInterval(async () => {
    try { await ref.set({ at: Date.now() }); } catch (e) { log('canary write', e.message); }
    setTimeout(() => { if (Date.now() - canarySeen > 4 * 60 * 1000) die('canary', 'no echo for 4 minutes'); }, 60 * 1000);
  }, 2 * 60 * 1000);
}

// ── Start ─────────────────────────────────────────────────────────────────
async function main() {
  HQ = await hqRef();
  STATE = HQ.collection('state').doc('agent');
  await HQ.set({ owner: await uid(), updatedAt: Date.now() }, { merge: true });
  await setState({ startedAt: Date.now(), busy: null, limited: null, signedIn: !!subscriptionToken() });
  setInterval(() => setState({ signedIn: !!subscriptionToken() }), 60 * 1000);
  log('Cullen HQ agent', VERSION, 'up');
  setInterval(async () => {
    try {
      for (const b of await businesses()) {
        const q = await db.collection(`orgs/${b.org}/ambientThreads`).where('updatedAt', '>', Date.now() - 45 * 60 * 1000).get();
        for (const d of q.docs) await onThread(b.org, d);
      }
    } catch (e) { log('sweep', e.message); }
  }, 3 * 60 * 1000);
  startCanary();
  startPush(HQ).catch((e) => log('push', e.message));
  startReminders(HQ);
  setTimeout(() => catchUp().catch((e) => log('catch up', e.message)), 5000);

  HQ.collection('chat').where('status', '==', 'new').onSnapshot((s) => {
    s.docChanges().filter((c) => c.type === 'added').forEach((c) => {
      if (c.doc.get('role') !== 'user') return;
      enqueue({ label: 'Answering you', fn: () => answer(c.doc) });
    });
  }, (e) => die('chat watch', e));

  HQ.collection('approvals').where('status', '==', 'approved').onSnapshot((s) => {
    s.docChanges().filter((c) => c.type !== 'removed').forEach((c) => carryOut(c.doc));
  }, (e) => die('approvals watch', e));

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
      s.docChanges().filter((c) => c.type !== 'removed').forEach((c) => { onThread(b.org, c.doc).catch((e) => log('thread', e.message)); });
    }, (e) => die('threads watch', b.org, e));
    const since = new Date(startedAt).toISOString();
    db.collection(`orgs/${b.org}/leads`).where('createdAt', '>', since).onSnapshot((s) => {
      s.docChanges().filter((c) => c.type === 'added').forEach((c) => {
        if ((c.doc.get('status') || 'new') !== 'new') return;
        enqueue({ label: `New lead: ${c.doc.get('name') || 'website'}`, fn: () => draftLead(b.org, c.doc.id) });
      });
    }, (e) => die('leads watch', b.org, e));
  }
}

main().catch((e) => { log('fatal', e); process.exit(1); });
