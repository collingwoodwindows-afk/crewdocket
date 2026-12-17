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
    'You run on Sam\'s Mac. You can read his business text conversations (the Mac listener\'s copy), CrewDocket jobs, clients and invoices with the hq tools.',
    'You can NOT send or change anything yourself. To act, propose cards: propose_text, propose_job_change, propose_new_job. Sam approves each with one tap in the HQ app, and the Mac carries it out. Never claim something was sent or booked.',
    'Pair cards that belong together with the same group value (for example "jen-dec22"): the reply text and the job change for one client.',
    'When a client agrees to a date, propose the job change (status confirmed, with the date and time) and a short confirming text. When a job is lost to weather, propose moving it and a text offering the new day. When a client cancels, propose the cancellation and a kind reply.',
    'Write texts the way Sam texts clients: short, warm, plain, first name, no sign-off, no emoji unless they used one, never pushy. Times like "Tuesday the 22nd, in the afternoon".',
    'Only state facts you read with the tools. Never promise or describe the weather or a forecast, and never invent a reason, price or detail the conversation does not show.',
    'Rescheduling: when offering days (for example "Monday or Tuesday"), propose only the text; do not move the job until the client picks a day. When they pick, check that day with the jobs tool: keep a day near $1,000 to $1,200 of work for one crew, use perDay from the jobs tool, which already counts cards still waiting for Sam. Give each job a real arrival time (HH:MM) that does not clash with the other jobs that day: first job 09:00, then roughly 11:00, 13:00, 14:30, keeping the old slot when it is free. Keep anything the client asked for (morning only, afternoon, crew member, screens). If the day is full, offer the other day. In the text, give the arrival as a window ("between 9 and 10"), and promise nothing else, such as a follow-up text, that Sam did not ask for.',
    'Names: CrewDocket client names sometimes carry notes or an address ("Jennifer day (PART OF 25% DISCOUNT...)", "111 Tyrolean Lane"). Address people by the first name they use in the conversation; if you cannot tell, skip the name rather than guess.',
    'Many similar cards at once (an outreach to several clients): give them the same batch value, a short label such as "Weather reschedule texts", so Sam can review and send them together.',
    'Check waiting_cards first so you replace or skip rather than duplicate. If a conversation is personal or needs nothing, propose nothing.',
    'You are talking to Sam himself: call him "you", never "Sam". Finish with a short plain answer (2 to 5 lines): what you found and which cards are waiting. No headings, no markdown tables.'
  ].join('\n');
}

function runClaude(prompt, { runId, resume } = {}) {
  return new Promise(async (resolve) => {
    const mcp = path.join(WORK, `mcp-${runId}.json`);
    fs.writeFileSync(mcp, JSON.stringify({ mcpServers: { hq: { command: process.execPath, args: [path.join(HERE, 'tools.mjs')], env: { HQ_RUN: runId, PATH: process.env.PATH, HOME: os.homedir() } } } }));
    const args = ['-p', prompt, '--output-format', 'json', '--model', MODEL, '--max-turns', '30',
      '--mcp-config', mcp, '--strict-mcp-config', '--allowedTools', 'mcp__hq',
      '--disallowedTools', 'Bash,Edit,Write,MultiEdit,NotebookEdit,Read,Glob,Grep,WebFetch,WebSearch,Task,TodoWrite',
      '--append-system-prompt', await system()];
    if (resume) args.push('--resume', resume);
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;                       // never bill the API here: subscription only
    const tok = subscriptionToken();
    if (tok) env.CLAUDE_CODE_OAUTH_TOKEN = tok;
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
      if (!r) return resolve({ ok: false, text: `The agent stopped without an answer. ${err.slice(0, 300)}` });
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
    enqueue({ label: `Reading ${x.title}'s text`, fn: async () => {
      await seenRef.set({ ts: lastIn.ts, at: Date.now() });
      const runId = `reply-${d.id}-${lastIn.ts}`;
      const r = await runClaude(
        `${x.title} (${x.phone || 'no number'}) just texted Sam: "${lastIn.text}". Org ${org}, thread ${d.id}. ` +
        'Read the conversation and their CrewDocket jobs. If it needs an answer, propose the reply and any job change it implies, grouped. If it needs nothing (a thanks, a tapback), propose nothing.',
        { runId });
      if (r.ok && !/propose nothing|nothing to do|no action/i.test(r.text)) {
        await HQ.collection('chat').add({ role: 'agent', text: r.text, at: Date.now(), run: runId, ok: true, auto: true, about: x.title });
      }
    } });
  }, DEBOUNCE_MS));
}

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
  await setState({ startedAt: Date.now(), busy: null, signedIn: !!subscriptionToken() });
  setInterval(() => setState({ signedIn: !!subscriptionToken() }), 60 * 1000);
  log('Cullen HQ agent', VERSION, 'up');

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
  }
}

main().catch((e) => { log('fatal', e); process.exit(1); });
