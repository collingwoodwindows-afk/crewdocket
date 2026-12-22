// Pure rules for Cullen HQ: dates in Ontario time, money, job and Mac state.
// No Firebase here, so every rule is tested (test/hq-logic.test.mjs).

export const TZ = 'America/Toronto';

/** 'YYYY-MM-DD' for a moment, in Ontario time. */
export function isoDay(ms = Date.now()) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}

export function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** Monday of the week holding iso. */
export function weekStart(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 Sun
  return addDays(iso, -((dow + 6) % 7));
}

const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function longDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}, ${MO[m - 1]} ${d}`;
}
export function shortDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()].slice(0, 3)} ${MO[m - 1]} ${d}`;
}
export const monthYear = (iso) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/** '10:00' → '10:00 am'; '14:30' → '2:30 pm'; words pass through. */
export function clock(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim());
  if (!m) return String(t || '').trim();
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'am' : 'pm'}`;
}
export function timeOfDay(ms) {
  return new Date(ms).toLocaleTimeString('en-CA', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).replace('a.m.', 'am').replace('p.m.', 'pm');
}

export function money(n, cents = false) {
  const v = Number(n) || 0;
  return (v < 0 ? '−$' : '$') + Math.abs(v).toLocaleString('en-CA', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
}

// ── Jobs ───────────────────────────────────────────────────────────────
export const isCancelled = (j) => /^cancel/i.test(String(j?.status || ''));
export const isDone = (j) => String(j?.status || '') === 'done' || !!j?.completedAt;

export function jobsOn(jobs, iso) {
  return (jobs || []).filter((j) => j.date === iso).sort((a, b) => minutes(a.time) - minutes(b.time));
}
function minutes(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || ''));
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  return { morning: 480, afternoon: 780, evening: 1080 }[String(t || '').toLowerCase()] ?? 1440;
}
export const bookedTotal = (jobs) => (jobs || []).filter((j) => !isCancelled(j)).reduce((s, j) => s + (Number(j.total) || 0), 0);

// ── Invoices ───────────────────────────────────────────────────────────
export const isVoid = (i) => /^(void|cancel)/i.test(String(i?.payStatus || i?.status || ''));
export const isPaid = (i) => i?.paid === true || String(i?.payStatus || '') === 'paid';
export const amountOf = (i) => Number(i?.grand ?? i?.total) || 0;
export function balanceOf(i) {
  if (isPaid(i) || isVoid(i)) return 0;
  // Same rule as CrewDocket's invoiceBalance: money in, or a deposit marked
  // paid. A stamped `balance` is the quote's after-deposit figure, not this.
  const due = amountOf(i), pct = Number(i.depositPct) || 0;
  const dep = i.depositPaid === true ? (Number(i.deposit) || (pct > 0 ? due * pct / 100 : 0)) : 0;
  return Math.max(0, Math.round((due - (Number(i.amountPaid) || dep)) * 100) / 100);
}

/** Unpaid invoices, oldest first, with how many days each has waited. */
export function unpaid(invoices, today) {
  return (invoices || [])
    .filter((i) => balanceOf(i) > 0)
    .map((i) => ({ ...i, owed: balanceOf(i), age: i.date ? daysBetween(i.date.slice(0, 10), today) : null }))
    .sort((a, b) => (b.age ?? -1) - (a.age ?? -1));
}
export const sumOwed = (rows) => rows.reduce((s, r) => s + r.owed, 0);

/** Money that came in from fromIso up to (not including) toIso, by paidAt in Ontario time. */
export function paidBetween(invoices, fromIso, toIso) {
  return (invoices || []).filter((i) => {
    if (!isPaid(i) || isVoid(i) || !i.paidAt) return false;
    const d = isoDay(Date.parse(i.paidAt));
    return d >= fromIso && d < toIso;
  }).reduce((s, i) => s + amountOf(i), 0);
}

/** HST charged on the year's invoices (what's owed to CRA before input credits). */
export function hstForYear(invoices, year) {
  return (invoices || []).filter((i) => !isVoid(i) && String(i.date || '').startsWith(String(year)))
    .reduce((s, i) => s + (Number(i.hst) || 0), 0);
}

export function daysBetween(a, b) {
  const t = (s) => Date.UTC(...s.split('-').map((x, k) => (k === 1 ? Number(x) - 1 : Number(x))));
  return Math.round((t(b) - t(a)) / 86400000);
}

// ── The Mac ────────────────────────────────────────────────────────────
/**
 * What the Today chip and the Agents card say about the Mac.
 * tone: 'ok' (agent blue) · 'warn' (amber) · 'off' (muted)
 */
export function macState(status, now = Date.now()) {
  const d = status?.devices?.find((x) => x.heartbeats) || status?.devices?.[0];
  if (!d) return { tone: 'off', short: 'No Mac connected', long: 'Pair the Mac listener to start.' };
  const quiet = now - (d.lastSeen || 0);
  if (d.access === false) return { tone: 'warn', short: 'Mac can’t read texts', long: 'Full Disk Access is blocked. Remove CrewDocket Listener and add it again.' };
  if (d.heartbeats && quiet > 35 * 60000) return { tone: 'warn', short: 'Mac asleep', long: `Last heard from at ${timeOfDay(d.lastSeen)}. Texts will catch up when it wakes.` };
  const ago = quiet < 90000 ? 'just now' : `${Math.round(quiet / 60000)} min ago`;
  return { tone: 'ok', short: status.live ? 'Mac listening' : 'Mac listening (test mode)', long: `Checked in ${ago}.`, label: d.label };
}

// ── Cards from the listener ────────────────────────────────────────────
export const VERB = { book: 'Book it', reschedule: 'Update the job', cancel: 'Cancel the job', quote: 'Quote it', lead: 'Add the lead', review: 'Take a look' };
export function cardTitle(c) {
  return String(c.text || c.title || 'A deal from your texts').trim();
}
export function cardFacts(c) {
  const f = [];
  if (c.date) f.push(['When', shortDate(c.date) + (c.time ? `, ${clock(c.time)}` : '')]);
  if (c.price != null && Number(c.price) > 0) f.push(['Price', money(c.price), true]);
  return f;
}
export function cardUrgent(c) {
  return c.stage === 'cancelled' || c.stage === 'changed';
}

// ── The agent on the Mac ───────────────────────────────────────────────
export function agentState(a, now = Date.now()) {
  if (!a || !a.beat) return { tone: 'off', short: 'HQ agent not running', long: 'The agent on the Mac hasn’t started yet.' };
  if (now - a.beat > 3 * 60000) return { tone: 'warn', short: 'HQ agent offline', long: `Last heard from at ${timeOfDay(a.beat)}. The Mac may be asleep.` };
  if (a.listening && now - a.listening > 6 * 60000) return { tone: 'warn', short: 'HQ agent not hearing', long: `The Mac agent hasn't heard new messages since ${timeOfDay(a.listening)}. It restarts itself; if this stays, check the Mac's Wi-Fi.` };
  if (a.signedIn === false) return { tone: 'warn', short: 'Needs Claude sign-in', long: 'Run claude setup-token on the Mac and save it, so the agent runs on your subscription.' };
  if (a.limited) return { tone: 'warn', short: 'Out of Claude usage', long: `Out of Claude usage${a.limited.reset ? ' until ' + a.limited.reset : ''}. Your messages wait and run when it’s back; client replies use the API backup within your monthly cap.`, limited: true, busy: !!a.busy };
  if (a.busy) return { tone: 'ok', short: a.busy, long: a.busy, busy: true };
  return { tone: 'ok', short: 'Ready', long: `Ready. Checked in ${now - a.beat < 90000 ? 'just now' : Math.round((now - a.beat) / 60000) + ' min ago'}.` };
}

/**
 * Waiting agent cards arranged for deciding: a batch (many similar cards, e.g.
 * an outreach) stays together with one "send all"; cards that share a group
 * (a reply and its job change) sit together with one "do both"; the rest alone.
 */
export function arrange(cards) {
  const waiting = (cards || []).filter((c) => c.status === 'waiting');
  const out = [];
  const byBatch = new Map();
  const byGroup = new Map();
  for (const c of waiting) {
    if (c.batch) {
      if (!byBatch.has(c.batch)) { const u = { type: 'batch', key: 'b:' + c.batch, label: c.batch, cards: [] }; byBatch.set(c.batch, u); out.push(u); }
      byBatch.get(c.batch).cards.push(c);
    } else if (c.group) {
      if (!byGroup.has(c.group)) { const u = { type: 'group', key: 'g:' + c.group, label: c.group, cards: [] }; byGroup.set(c.group, u); out.push(u); }
      byGroup.get(c.group).cards.push(c);
    } else out.push({ type: 'single', key: c.id, cards: [c] });
  }
  // A group of one is just a card. Inside a group, the job change goes last.
  return out.map((u) => (u.type === 'group' && u.cards.length === 1 ? { ...u, type: 'single' } : u))
    .map((u) => ({ ...u, cards: [...u.cards].sort((a, b) => (a.kind === 'text' ? 0 : 1) - (b.kind === 'text' ? 0 : 1)) }));
}

/** Cards finished in the last day, newest first, for the "Done" list. */
export function recentlyDone(cards, now = Date.now()) {
  return (cards || []).filter((c) => ['done', 'failed', 'running', 'approved'].includes(c.status) && now - (c.doneAt || c.decidedAt || c.createdAt) < 86400000)
    .sort((a, b) => (b.doneAt || b.decidedAt || 0) - (a.doneAt || a.decidedAt || 0));
}

const STATUS_WORD = { scheduled: 'Scheduled', confirmed: 'Confirmed', cancelled: 'Cancelled', done: 'Done' };
/** "Tue Dec 15, 9:00 am" → "Mon Dec 21, 9:00 am · Confirmed": the change on a job card. */
export function jobLine(j) {
  if (!j) return '';
  const when = (x) => [shortDate(x?.date), clock(x?.time)].filter(Boolean).join(', ');
  return { from: when(j.before), to: when({ date: j.after?.date || j.before?.date, time: j.after?.time || j.before?.time }), status: STATUS_WORD[j.after?.status] || '' };
}

// ── Names ──────────────────────────────────────────────────────────────
/** CrewDocket names carry notes: "Jennifer day (PART OF 25% DISCOUNT…)", "Karen Donahue 30%". */
export function cleanName(s) {
  return String(s || '').replace(/\s*\([^)]*\)?/g, '').replace(/\s+\d+\s*%.*$/, '').replace(/\s+/g, ' ').trim();
}
/** Card titles mention client names too: "Move Jennifer day (PART…)'s job". */
export const cleanTitle = (s) => String(s || '').replace(/\s*\([^)]*\)/g, '').replace(/\s+'s\b/g, "'s").replace(/\s+/g, ' ').trim();

// ── Context for a card: what it's about and whether it's already done ──
/** The conversation the listener quoted in a pickup's prompt, as bubbles. */
export function convoFromPrompt(prompt, max = 6) {
  const i = String(prompt || '').search(/conversation with[^:]*:\s*\n/i);
  if (i < 0) return [];
  const body = String(prompt).slice(i).replace(/^[^\n]*\n\s*/, '');
  const out = [];
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(Owner|Me|Sam|\+?[\d ()-]{7,}|[^:]{1,30}):\s?(.*)$/.exec(line);
    if (m) out.push({ me: /^(Owner|Me|Sam)$/i.test(m[1]), text: m[2] });
    else if (out.length) out[out.length - 1].text += ' ' + line;
  }
  return out.slice(-max);
}

/** Is a listener pickup already reflected in CrewDocket? */
export function pickupState(c, jobs) {
  const job = c.jobId != null ? (jobs || []).find((j) => String(j.id) === String(c.jobId)) : null;
  if (!job) return { job: null, done: false };
  if (c.stage === 'cancelled' || c.action === 'cancel') return { job, done: isCancelled(job) };
  const sameDay = c.date && job.date === c.date;
  return { job, done: !!sameDay && !isCancelled(job) };
}

/** What a pickup means, in one plain sentence. */
export function pickupMeaning(c, st) {
  const who = cleanName(c.customer || c.title) || 'This client';
  const when = [shortDate(c.date), c.time ? clock(c.time) : ''].filter(Boolean).join(', ');
  const was = st?.job ? `${shortDate(st.job.date)}${st.job.time ? ', ' + clock(st.job.time) : ''}` : '';
  if (c.stage === 'cancelled' || c.action === 'cancel') return `${who} cancelled${c.price ? ` (${money(c.price)})` : ''}. ${st?.done ? 'CrewDocket already has it cancelled.' : 'The job is still on in CrewDocket.'}`;
  if (c.action === 'reschedule' || c.stage === 'changed') return `${who} agreed to ${when || 'a new time'}. ${st?.job ? (st.done ? `CrewDocket already has the job on ${was}, so this is done.` : `CrewDocket still has the job on ${was}.`) : 'No matching job found in CrewDocket.'}`;
  if (c.action === 'book' || c.stage === 'agreed') return `${who} said yes to ${when || 'a job'}${c.price ? ` at ${money(c.price)}` : ''}. ${st?.job ? (st.done ? `Already booked for ${was}.` : `CrewDocket has their job on ${was}.`) : 'Not booked in CrewDocket yet.'}`;
  return `${who}: ${c.text || 'something in their texts may need you.'}`;
}

// ── Sending: a short undo window, and quiet hours for texts ─────────────
export const UNDO_MS = 8000;
function minutesInTZ(ms) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  return Number(p.find((x) => x.type === 'hour').value) * 60 + Number(p.find((x) => x.type === 'minute').value);
}
const hm = (s, d) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || d)); return m ? Number(m[1]) * 60 + Number(m[2]) : hm(d, '00:00'); };
/** When an approved card should go: now + undo, or for a text in quiet hours, the morning. */
export function sendAt(kind, settings = {}, now = Date.now()) {
  const soon = now + UNDO_MS;
  if (kind !== 'text' || settings.quietHours === false) return { at: soon, quiet: false };
  const start = hm(settings.quietStart, '20:30'), end = hm(settings.quietEnd, '08:00');
  const mins = minutesInTZ(now);
  const inQuiet = start > end ? (mins >= start || mins < end) : (mins >= start && mins < end);
  if (!inQuiet) return { at: soon, quiet: false };
  let wait = (end - mins + 1440) % 1440;
  return { at: now + wait * 60000 - (new Date(now).getSeconds() * 1000), quiet: true };
}

// ── The day plan ───────────────────────────────────────────────────────
/**
 * One day as Sam will work it: booked jobs plus moves and bookings still
 * waiting on a card (marked), in time order, with the total against the day's
 * capacity and any two jobs at the same time flagged.
 */
export function dayPlan(jobs, approvals, iso, cap = 1200) {
  const rows = (jobs || []).filter((j) => j.date === iso).map((j) => ({ id: String(j.id), time: j.time || '', client: cleanName(j.clientName) || 'Client', service: j.service || '', total: Number(j.total) || 0, crew: j.cleaner || '', status: j.status || 'scheduled', notes: j.notes || '', pending: null, off: isCancelled(j) }));
  for (const c of (approvals || []).filter((a) => a.status === 'waiting')) {
    if (c.kind === 'job_change' && c.job) {
      const i = rows.findIndex((r) => r.id === String(c.job.id));
      const to = c.job.after?.date || c.job.before?.date;
      const gone = c.job.after?.status === 'cancelled';
      if (i >= 0 && (to !== iso || gone)) rows[i].pending = gone ? 'cancel' : 'leaving';
      else if (i >= 0) { rows[i].pending = 'moving'; rows[i].time = c.job.after?.time || rows[i].time; }
      else if (to === iso && !gone) rows.push({ id: String(c.job.id), time: c.job.after?.time || c.job.before?.time || '', client: cleanName(c.job.client), service: c.job.service || '', total: Number(c.job.total) || 0, crew: '', status: c.job.after?.status || 'scheduled', notes: '', pending: 'arriving', off: false });
    }
    if (c.kind === 'new_job' && c.newJob?.date === iso) rows.push({ id: 'new-' + c.id, time: c.newJob.time || '', client: cleanName(c.newJob.clientName), service: c.newJob.service || '', total: Number(c.newJob.total) || 0, crew: '', status: 'new', notes: c.newJob.notes || '', pending: 'arriving', off: false });
  }
  rows.sort((a, b) => (a.time || '99') < (b.time || '99') ? -1 : 1);
  const live = rows.filter((r) => !r.off && r.pending !== 'leaving' && r.pending !== 'cancel');
  const times = new Map();
  for (const r of live) if (/^\d{1,2}:\d{2}$/.test(r.time)) times.set(r.time, (times.get(r.time) || 0) + 1);
  for (const r of rows) r.clash = !r.off && (times.get(r.time) || 0) > 1;
  const booked = live.filter((r) => !r.pending).reduce((s, r) => s + r.total, 0);
  const total = live.reduce((s, r) => s + r.total, 0);
  return { rows, total, booked, cap, over: total > cap, count: live.length };
}
