// Ask CrewDocket — the tools, run in the owner's own app (tested in node).
//
// The model (functions/assistant-fns.js) asks for a tool; the app answers it
// here from the data it already holds, with the same helpers the screens use,
// so the assistant can never disagree with the dashboard about money. Write
// tools don't write: previewFor() checks the request and words it as a
// Confirm card; aiActions.js runs it when the owner taps Confirm.
//
// `ctx` = { clients, jobs, invoices, quotes, leads, expenses, series, book,
//           crew, today, weatherFor?, workdays?, perDay?, blocked? }

import { invoiceBalance, invoiceDue } from './format.js';
import { isInvoicePaid, isJobDone, isJobPaid } from './pay.js';

export const READ_TOOLS = ['search_clients', 'client_overview', 'schedule', 'money_owed', 'revenue', 'pipeline', 'open_days', 'price_book', 'crew_list', 'expenses_summary', 'payments'];
export const WRITE_TOOLS = ['book_job', 'move_jobs', 'create_client', 'create_quote', 'mark_invoice_paid', 'send_text', 'log_expense', 'mark_job_done', 'mark_job_paid', 'unmark_paid', 'set_cash_collector', 'update_job', 'cancel_job', 'update_client', 'record_crew_payout', 'adjust_crew_pay'];

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const day = (s) => String(s || '').slice(0, 10);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const digits = (s) => String(s || '').replace(/\D/g, '');
const off = (j) => /^(cancell?ed|skipped)$/i.test(String(j?.status || '')) || !!j?.deletedAt;
const invOff = (i) => !i || i.void === true || i.deleted === true || !!i.deletedAt || String(i.status || '').toLowerCase() === 'void';
const addDays = (iso, n) => { const t = new Date(iso + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const weekday = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-CA', { weekday: 'short', timeZone: 'UTC' });
const daysFrom = (a, b) => Math.round((Date.parse(day(b) + 'T12:00:00Z') - Date.parse(day(a) + 'T12:00:00Z')) / 86400000);
const money = (n) => '$' + r2(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const clock = (t) => { if (!/^\d{1,2}:\d{2}/.test(String(t || ''))) return ''; const [h, m] = String(t).split(':').map(Number); return (h % 12 || 12) + (m ? ':' + String(m).padStart(2, '0') : '') + (h >= 12 ? 'pm' : 'am'); };
const spoken = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const quoteAmount = (q) => r2(Number(q?.totalOverride) > 0 ? q.totalOverride : Number(q?.grand) > 0 ? q.grand : q?.total);

function clientMap(ctx) { return new Map((ctx.clients || []).map((c) => [String(c.id), c])); }
function clientName(ctx, id, fallback = '') { const c = clientMap(ctx).get(String(id)); return c?.name || fallback || 'Customer'; }
function owingFor(ctx, clientId) {
  return r2((ctx.invoices || []).filter((i) => !invOff(i) && String(i.clientId) === String(clientId) && !isInvoicePaid(i)).reduce((s, i) => s + invoiceBalance(i), 0));
}

// ── Read tools ─────────────────────────────────────────────────────────────

function searchClients({ query }, ctx) {
  const q = norm(query);
  const qd = digits(query);
  if (!q) return { error: 'Say who to look for.' };
  const scored = [];
  for (const c of ctx.clients || []) {
    if (!c || c.type === 'lead' || c.deletedAt) continue;
    const name = norm(c.name);
    let score = 0;
    if (name === q) score = 100;
    else if (name.startsWith(q)) score = 80;
    else if (name.split(' ').some((w) => w.startsWith(q))) score = 60;
    else if (name.includes(q)) score = 40;
    else if (qd.length >= 4 && digits(c.phone).includes(qd)) score = 70;
    else if (norm(c.email).includes(q) || norm(c.address).includes(q)) score = 30;
    if (score) scored.push([score, c]);
  }
  scored.sort((a, b) => b[0] - a[0] || norm(a[1].name).localeCompare(norm(b[1].name)));
  const jobs = ctx.jobs || [];
  const matches = scored.slice(0, 8).map(([, c]) => {
    const mine = jobs.filter((j) => String(j.clientId) === String(c.id) && !off(j));
    const last = mine.filter(isJobDone).map((j) => day(j.date)).sort().pop() || null;
    const next = mine.filter((j) => !isJobDone(j) && day(j.date) >= ctx.today).map((j) => day(j.date)).sort()[0] || null;
    return { id: c.id, name: c.name || '', phone: c.phone || '', email: c.email || '', address: c.address || '', owing: owingFor(ctx, c.id), last_visit: last, next_visit: next };
  });
  return matches.length ? { matches } : { matches: [], note: `No customer matches "${query}".` };
}

function clientOverview({ client_id }, ctx) {
  const c = clientMap(ctx).get(String(client_id));
  if (!c) return { error: `No customer with id ${client_id}.` };
  const jobs = (ctx.jobs || []).filter((j) => String(j.clientId) === String(c.id) && !off(j))
    .sort((a, b) => (day(a.date) + (a.time || '')).localeCompare(day(b.date) + (b.time || '')));
  const done = jobs.filter(isJobDone);
  const job = (j) => ({ id: j.id, date: day(j.date), time: j.time || '', service: j.service || '', price: r2(j.total), crew: j.cleaner || '', paid: !!(j.paid || j.payStatus === 'paid') });
  const unpaid = (ctx.invoices || []).filter((i) => !invOff(i) && String(i.clientId) === String(c.id) && !isInvoicePaid(i))
    .map((i) => ({ number: i.num ?? i.id, date: day(i.date), owing: invoiceBalance(i) }));
  const quotes = (ctx.quotes || []).filter((q) => String(q.clientId) === String(c.id) && !q.deletedAt && !['declined', 'expired'].includes(String(q.status || '').toLowerCase()) && q.convertedJobId == null)
    .map((q) => ({ number: q.num ?? q.id, status: q.status || 'draft', total: quoteAmount(q), service: q.service || q.title || '' }));
  const plan = (ctx.series || []).find((s) => String(s.clientId) === String(c.id) && s.active);
  return {
    id: c.id, name: c.name || '', phone: c.phone || '', email: c.email || '', address: c.address || '',
    notes: String(c.notes || '').slice(0, 600),
    access: Array.isArray(c.access) ? c.access.slice(0, 6) : [], pets: Array.isArray(c.pets) ? c.pets.slice(0, 4) : [],
    customer_since: day(c.createdAt) || null,
    lifetime_billed: r2(done.reduce((s, j) => s + (Number(j.total) || 0), 0)), jobs_done: done.length,
    recent_jobs: done.slice(-5).reverse().map(job),
    upcoming_jobs: jobs.filter((j) => !isJobDone(j) && day(j.date) >= ctx.today).slice(0, 5).map(job),
    unpaid_bills: unpaid, owing: r2(unpaid.reduce((s, i) => s + i.owing, 0)),
    open_quotes: quotes,
    standing_plan: plan ? { service: plan.service || '', price: r2(plan.total), every: plan.frequency || '', next: day(plan.nextDate) || null } : null,
    referral_credit: Number(c.referralCredit) > 0 ? r2(c.referralCredit) : 0
  };
}

function schedule({ from, to, crew }, ctx) {
  if (!isDay(from) || !isDay(to)) return { error: 'Give both days as YYYY-MM-DD.' };
  if (daysFrom(from, to) > 92) return { error: 'Ask for three months or less at a time.' };
  const who = norm(crew);
  const cm = clientMap(ctx);
  const list = (ctx.jobs || []).filter((j) => !off(j) && day(j.date) >= from && day(j.date) <= to && (!who || norm(j.cleaner) === who))
    .sort((a, b) => (day(a.date) + (a.time || '99')).localeCompare(day(b.date) + (b.time || '99')));
  const jobs = list.slice(0, 80).map((j) => ({
    id: j.id, date: day(j.date), weekday: weekday(day(j.date)), time: j.time || '', client: cm.get(String(j.clientId))?.name || j.clientName || '', client_id: j.clientId ?? null,
    service: j.service || '', crew: j.cleaner || '', price: r2(j.total), status: isJobDone(j) ? 'done' : (j.status || 'scheduled'),
    paid: !!(j.paid || j.payStatus === 'paid'), address: cm.get(String(j.clientId))?.address || ''
  }));
  return { from, to, ...(crew ? { crew } : {}), count: list.length, total: r2(list.reduce((s, j) => s + (Number(j.total) || 0), 0)), jobs, ...(list.length > 80 ? { note: `Showing the first 80 of ${list.length}.` } : {}) };
}

function moneyOwed({ older_than_days }, ctx) {
  const min = Math.max(0, Number(older_than_days) || 0);
  const cm = clientMap(ctx);
  const rows = (ctx.invoices || []).filter((i) => !invOff(i) && !isInvoicePaid(i))
    .map((i) => ({ i, owing: invoiceBalance(i), age: daysFrom(day(i.sentAt) || day(i.date) || ctx.today, ctx.today) }))
    .filter((r) => r.owing > 0 && r.age >= min)
    .sort((a, b) => b.age - a.age);
  return {
    count: rows.length,
    total: r2(rows.reduce((s, r) => s + r.owing, 0)),
    over_30_days: r2(rows.filter((r) => r.age > 30).reduce((s, r) => s + r.owing, 0)),
    over_60_days: r2(rows.filter((r) => r.age > 60).reduce((s, r) => s + r.owing, 0)),
    bills: rows.slice(0, 40).map((r) => ({ number: r.i.num ?? r.i.id, client: cm.get(String(r.i.clientId))?.name || r.i.clientName || r.i.billToName || '', client_id: r.i.clientId ?? null, owing: r.owing, days: r.age, sent: !!r.i.sentAt }))
  };
}

function revenue({ from, to, group_by = 'none' }, ctx) {
  if (!isDay(from) || !isDay(to)) return { error: 'Give both days as YYYY-MM-DD.' };
  const cm = clientMap(ctx);
  const done = (ctx.jobs || []).filter((j) => !off(j) && isJobDone(j) && day(j.date) >= from && day(j.date) <= to);
  const paid = (ctx.invoices || []).filter((i) => !invOff(i) && isInvoicePaid(i) && day(i.paidAt || i.date) >= from && day(i.paidAt || i.date) <= to);
  const out = {
    from, to, jobs_done: done.length,
    billed_before_tax: r2(done.reduce((s, j) => s + (Number(j.total) || 0), 0)),
    payments_received: r2(paid.reduce((s, i) => s + invoiceDue(i), 0)), payments: paid.length
  };
  const keyOf = { service: (j) => j.service || 'Other', crew: (j) => j.cleaner || 'Not assigned', month: (j) => day(j.date).slice(0, 7), client: (j) => cm.get(String(j.clientId))?.name || j.clientName || 'Customer' }[group_by];
  if (keyOf) {
    const m = new Map();
    for (const j of done) { const k = keyOf(j); const e = m.get(k) || { name: k, jobs: 0, billed: 0 }; e.jobs++; e.billed = r2(e.billed + (Number(j.total) || 0)); m.set(k, e); }
    out.by = [...m.values()].sort((a, b) => (group_by === 'month' ? a.name.localeCompare(b.name) : b.billed - a.billed)).slice(0, 24);
  }
  return out;
}

function pipeline(_, ctx) {
  const cm = clientMap(ctx);
  const leads = (ctx.leads || []).filter((l) => l && !l.deletedAt && !l._convertedTo && String(l.status || 'new').toLowerCase() === 'new')
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const quotes = (ctx.quotes || []).filter((q) => q && !q.deletedAt);
  const waiting = quotes.filter((q) => ['sent', 'viewed'].includes(String(q.status || '').toLowerCase()) && (!isDay(day(q.expires)) || day(q.expires) >= ctx.today));
  const won = quotes.filter((q) => String(q.status || '').toLowerCase() === 'accepted' && q.convertedJobId == null);
  const qrow = (q) => ({ number: q.num ?? q.id, client: cm.get(String(q.clientId))?.name || q.clientName || q.contactName || '', total: quoteAmount(q), status: q.status, sent: day(q.sentAt || q.date) || null, opened: day(q.lastViewedAt || q.viewedAt) || null, ...(q.requestedDate ? { day_they_picked: day(q.requestedDate) } : {}) });
  return {
    new_requests: leads.length,
    requests: leads.slice(0, 8).map((l) => ({ id: l.id, name: l.name || l.phone || '', service: l.service || '', received: day(l.createdAt), ...(l.estimate ? { estimate_shown: r2(l.estimate.total) } : {}), ...(l.referredBy ? { referred_by: l.referredBy.name } : {}) })),
    quotes_waiting: waiting.length, waiting_total: r2(waiting.reduce((s, q) => s + quoteAmount(q), 0)),
    quotes: waiting.slice(0, 10).map(qrow),
    accepted_to_book: won.map(qrow)
  };
}

function openDays({ from, count = 10 }, ctx) {
  const start = isDay(from) ? from : addDays(ctx.today, 1);
  const n = Math.max(1, Math.min(21, Math.round(Number(count) || 10)));
  const work = Array.isArray(ctx.workdays) && ctx.workdays.length ? ctx.workdays : [1, 2, 3, 4, 5, 6];
  const counts = {};
  for (const j of ctx.jobs || []) if (!off(j)) counts[day(j.date)] = (counts[day(j.date)] || 0) + 1;
  const out = [];
  for (let d = start, guard = 0; out.length < n && guard < 60; d = addDays(d, 1), guard++) {
    if (!work.includes(new Date(d + 'T12:00:00Z').getUTCDay())) continue;
    const wx = typeof ctx.weatherFor === 'function' ? ctx.weatherFor(d) : null;
    out.push({ date: d, weekday: weekday(d), jobs: counts[d] || 0, ...(wx ? { forecast: `${wx.label}, ${wx.why}` } : {}) });
  }
  return { days: out };
}

function priceBook(_, ctx) {
  return { services: (ctx.book || []).filter((s) => !s.hidden).map((s) => ({ key: s.key, service: s.label, price: s.priced === false ? null : r2(s.rate), unit: s.unit })) };
}

function crewList(_, ctx) {
  const weekEnd = addDays(ctx.today, 6);
  return {
    crew: (ctx.crew || []).map((p) => {
      const mine = (ctx.jobs || []).filter((j) => !off(j) && norm(j.cleaner) === norm(p.name));
      return { name: p.name, role: p.role || 'crew', jobs_today: mine.filter((j) => day(j.date) === ctx.today).length, jobs_next_7_days: mine.filter((j) => day(j.date) >= ctx.today && day(j.date) <= weekEnd).length };
    })
  };
}

function expensesSummary({ from, to }, ctx) {
  if (!isDay(from) || !isDay(to)) return { error: 'Give both days as YYYY-MM-DD.' };
  const list = (ctx.expenses || []).filter((e) => e && !e.deletedAt && day(e.date) >= from && day(e.date) <= to);
  const by = new Map();
  for (const e of list) by.set(e.category || 'other', r2((by.get(e.category || 'other') || 0) + (Number(e.amount) || 0)));
  return {
    from, to, total: r2(list.reduce((s, e) => s + (Number(e.amount) || 0), 0)), count: list.length,
    by_category: [...by.entries()].map(([category, total]) => ({ category, total })).sort((a, b) => b.total - a.total),
    largest: list.slice().sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0)).slice(0, 5).map((e) => ({ date: day(e.date), amount: r2(e.amount), category: e.category, note: e.note || '' }))
  };
}


// Who paid what, how, and who collected the cash — including what was marked
// recently, so a mis-tap can be found and undone.
function payments({ job_ids, invoice_numbers, client_id, changed_in_last_hours, cash_collector }, ctx) {
  const cm = clientMap(ctx);
  const since = Number(changed_in_last_hours) > 0 ? Date.now() - Number(changed_in_last_hours) * 3600000 : null;
  const t = (v) => { const n = Date.parse(v || ''); return Number.isNaN(n) ? 0 : n; };
  const jIds = new Set((job_ids || []).map(String));
  const nums = new Set((invoice_numbers || []).map(Number));
  const invByJob = new Map((ctx.invoices || []).filter((i) => !invOff(i) && i.jobId != null).map((i) => [String(i.jobId), i]));
  const jobs = (ctx.jobs || []).filter((j) => !off(j) && (
    jIds.has(String(j.id)) ||
    (client_id != null && String(j.clientId) === String(client_id)) ||
    (since && Math.max(t(j.paidAt), t(j.lastEditedAt)) >= since && (isJobPaid(j) || j.cashCollector)) ||
    (cash_collector && norm(j.cashCollector) === norm(cash_collector)) ||
    (nums.size && invByJob.get(String(j.id)) && nums.has(Number(invByJob.get(String(j.id)).num)))
  ));
  const rows = jobs.slice(0, 40).map((j) => {
    const inv = invByJob.get(String(j.id));
    return {
      job_id: j.id, date: day(j.date), client: cm.get(String(j.clientId))?.name || j.clientName || '', service: j.service || '', total: r2(j.total), crew: j.cleaner || '',
      paid: isJobPaid(j), method: j.payMethod || inv?.payMethod || '', paid_at: j.paidAt || inv?.paidAt || null, marked_by: inv?.paidBy || j.lastEditedBy || '',
      cash_collected_by: j.cashCollector || null, last_changed: j.lastEditedAt || null,
      ...(inv ? { bill_number: inv.num ?? inv.id, bill_paid: isInvoicePaid(inv) } : {})
    };
  });
  const loose = (ctx.invoices || []).filter((i) => !invOff(i) && i.jobId == null && (nums.has(Number(i.num)) || (since && t(i.paidAt) >= since)))
    .slice(0, 20).map((i) => ({ bill_number: i.num ?? i.id, client: cm.get(String(i.clientId))?.name || i.clientName || '', total: r2(i.grand ?? i.total), paid: isInvoicePaid(i), method: i.payMethod || '', paid_at: i.paidAt || null, marked_by: i.paidBy || '', cash_collected_by: i.cashCollector || null }));
  return { jobs: rows, bills_without_a_job: loose, ...(rows.length + loose.length === 0 ? { note: 'Nothing matched.' } : {}) };
}

const READERS = { payments, search_clients: searchClients, client_overview: clientOverview, schedule, money_owed: moneyOwed, revenue, pipeline, open_days: openDays, price_book: priceBook, crew_list: crewList, expenses_summary: expensesSummary };

/** Answer a read tool. Always returns a plain object (an `error` the model can act on, never a throw). */
export function runTool(name, input, ctx) {
  const fn = READERS[name];
  if (!fn) return { error: `Unknown tool ${name}.` };
  try { return fn(input && typeof input === 'object' ? input : {}, ctx); }
  catch (e) { return { error: 'That lookup failed: ' + String(e?.message || e).slice(0, 120) }; }
}

// ── Write tools: checked and worded, never run here ────────────────────────

const PAY_METHODS = { cash: 'cash', etransfer: 'e-transfer', cheque: 'cheque', card: 'card' };
const CATEGORIES = { materials: 'materials', fuel: 'fuel', disposal: 'dump fees', equipment: 'equipment', vehicle: 'vehicle', insurance: 'insurance', marketing: 'advertising', other: 'other' };
const fail = (error) => ({ ok: false, error });

function bookFor(ctx, service) {
  const s = norm(service);
  return (ctx.book || []).find((b) => !b.hidden && (norm(b.label) === s || norm(b.key) === s)) || null;
}

function previewBook(i, ctx) {
  const c = clientMap(ctx).get(String(i.client_id));
  if (!c) return fail(`No customer with id ${i.client_id} — search_clients first.`);
  if (!isDay(i.date)) return fail('Give the day as YYYY-MM-DD.');
  if (i.date < ctx.today) return fail('That day has passed — pick today or later.');
  if (i.time && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(i.time)) return fail('Give the time as HH:MM, 24-hour.');
  const service = String(i.service || '').trim().slice(0, 80);
  if (!service) return fail('Say what the job is.');
  const svc = bookFor(ctx, service);
  const price = i.price != null && Number(i.price) >= 0 ? r2(i.price) : (svc && svc.priced !== false && /^(flat|per (visit|job|season|month))$/.test(String(svc.unit || 'flat')) ? r2(svc.rate) : 0);
  const crew = i.crew ? (ctx.crew || []).find((p) => norm(p.name) === norm(i.crew)) : null;
  if (i.crew && !crew) return fail(`No one on the crew is called ${i.crew}. Crew: ${(ctx.crew || []).map((p) => p.name).join(', ') || 'none yet'}.`);
  const input = { clientId: c.id, clientName: c.name || '', date: i.date, ...(i.time ? { time: i.time.padStart(5, '0') } : {}), service: svc ? svc.label : service, total: price, cleaner: crew ? crew.name : '', ...(Number(i.hours) > 0 ? { dur: r2(i.hours) } : {}), notes: String(i.notes || '').slice(0, 500) };
  const when = `${spoken(i.date)}${i.time ? ' at ' + clock(i.time) : ''}`;
  return { ok: true, input, summary: `Book ${input.service} for ${input.clientName} — ${when}${price ? ' · ' + money(price) : ' · no price yet'}${input.cleaner ? ' · ' + input.cleaner : ''}` };
}

function previewMove(i, ctx) {
  const ids = Array.isArray(i.job_ids) ? [...new Set(i.job_ids.map(String))] : [];
  if (!ids.length) return fail('Which jobs? Give their ids from schedule.');
  if (!isDay(i.date)) return fail('Give the day as YYYY-MM-DD.');
  if (i.date < ctx.today) return fail('That day has passed — pick today or later.');
  if (i.time && (ids.length > 1 || !/^([01]?\d|2[0-3]):[0-5]\d$/.test(i.time))) return fail(ids.length > 1 ? 'A new time only works for one job at a time.' : 'Give the time as HH:MM, 24-hour.');
  const byId = new Map((ctx.jobs || []).map((j) => [String(j.id), j]));
  const jobs = [];
  for (const id of ids) {
    const j = byId.get(id);
    if (!j || off(j)) return fail(`No job with id ${id}.`);
    if (isJobDone(j)) return fail(`Job ${id} is already done.`);
    jobs.push(j);
  }
  const names = jobs.map((j) => clientName(ctx, j.clientId, j.clientName));
  return { ok: true, input: { jobIds: jobs.map((j) => j.id), date: i.date, ...(i.time ? { time: i.time.padStart(5, '0') } : {}) },
    summary: `Move ${jobs.length === 1 ? `${names[0]}'s ${jobs[0].service || 'job'} (${spoken(day(jobs[0].date))})` : `${jobs.length} jobs (${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''})`} to ${spoken(i.date)}${i.time ? ' at ' + clock(i.time) : ''}` };
}

function previewClient(i, ctx) {
  const name = String(i.name || '').trim().slice(0, 80);
  if (name.length < 2) return fail('Give the customer\'s name.');
  const p = digits(i.phone), e = norm(i.email);
  const dup = (ctx.clients || []).find((c) => c && c.type !== 'lead' && ((p.length >= 10 && digits(c.phone).endsWith(p.slice(-10))) || (e && norm(c.email) === e)));
  if (dup) return fail(`Already a customer: ${dup.name} (id ${dup.id}).`);
  const input = { name, phone: String(i.phone || '').trim().slice(0, 30), email: String(i.email || '').trim().slice(0, 120), address: String(i.address || '').trim().slice(0, 200), notes: String(i.notes || '').slice(0, 1000) };
  return { ok: true, input, summary: `Add ${name} as a customer${input.phone ? ' · ' + input.phone : ''}${input.address ? ' · ' + input.address : ''}` };
}

function previewQuote(i, ctx) {
  let c = null;
  if (i.client_id != null) { c = clientMap(ctx).get(String(i.client_id)); if (!c) return fail(`No customer with id ${i.client_id}.`); }
  const lines = Array.isArray(i.lines) ? i.lines.slice(0, 30) : [];
  if (!lines.length) return fail('A quote needs at least one line.');
  const byKey = new Map((ctx.book || []).map((b) => [b.key, b]));
  const items = [];
  for (const l of lines) {
    const qty = Number(l.qty) > 0 ? r2(l.qty) : 1;
    const svc = l.service_key ? byKey.get(String(l.service_key)) : null;
    if (l.service_key && !svc) return fail(`No price-book service with key ${l.service_key} — check price_book.`);
    const rate = svc ? (svc.priced === false ? 0 : r2(svc.rate)) : (Number(l.price) >= 0 ? r2(l.price) : 0);
    const description = String(l.description || svc?.label || '').trim().slice(0, 160);
    if (!description) return fail('Each line needs a description.');
    items.push({ kind: 'item', description, qty, rate, amount: r2(qty * rate), ...(svc ? { unit: svc.unit, serviceKey: svc.key } : {}) });
  }
  const sub = r2(items.reduce((s, x) => s + x.amount, 0));
  const unpriced = items.filter((x) => !x.rate).length;
  return { ok: true, input: { clientId: c ? c.id : null, clientName: c?.name || '', items, notes: String(i.note || '').slice(0, 1000) },
    summary: `Draft quote${c ? ' for ' + c.name : ''}: ${items.map((x) => `${x.description}${x.qty !== 1 ? ' ×' + x.qty : ''}`).join(', ')} — ${money(sub)} before tax${unpriced ? ` (${unpriced} line${unpriced === 1 ? '' : 's'} to price)` : ''}` };
}

function previewPaid(i, ctx) {
  const n = Number(i.invoice_number);
  const inv = (ctx.invoices || []).find((x) => !invOff(x) && Number(x.num ?? x.id) === n);
  if (!inv) return fail(`No bill #${i.invoice_number}.`);
  if (isInvoicePaid(inv)) return fail(`Bill #${n} is already paid.`);
  const method = PAY_METHODS[i.method];
  if (!method) return fail('How was it paid: cash, etransfer, cheque or card?');
  return { ok: true, input: { invoiceId: inv.id, num: n, method: i.method }, summary: `Mark bill #${n} (${clientName(ctx, inv.clientId, inv.clientName)}) paid — ${money(invoiceBalance(inv))} by ${method}` };
}

function previewText(i, ctx) {
  const c = clientMap(ctx).get(String(i.client_id));
  if (!c) return fail(`No customer with id ${i.client_id}.`);
  if (digits(c.phone).length < 10) return fail(`${c.name} has no mobile number on file.`);
  if (typeof ctx.blocked === 'function' && ctx.blocked(c)) return fail(`${c.name} has opted out of texts — call them instead.`);
  const body = String(i.message || '').trim();
  if (!body) return fail('What should the text say?');
  if (body.length > 600) return fail('Keep it under 600 characters.');
  return { ok: true, input: { clientId: c.id, phone: c.phone, body }, summary: `Text ${c.name}: “${body}”` };
}

function previewExpense(i, ctx) {
  const amount = r2(i.amount);
  if (!(amount > 0) || amount > 100000) return fail('Give what it cost, in dollars.');
  const category = CATEGORIES[i.category] ? i.category : null;
  if (!category) return fail('Which category: materials, fuel, disposal, equipment, vehicle, insurance, marketing or other?');
  const date = isDay(i.date) ? i.date : ctx.today;
  if (date > ctx.today) return fail('An expense can\'t be in the future.');
  const tax = Number(i.tax) > 0 && Number(i.tax) < amount ? r2(i.tax) : 0;
  return { ok: true, input: { amount, category, note: String(i.note || '').slice(0, 200), date, tax }, summary: `Log ${money(amount)} for ${CATEGORIES[category]}${i.note ? ' — ' + String(i.note).slice(0, 60) : ''} (${spoken(date)})${tax ? ` · ${money(tax)} tax` : ''}` };
}

function previewDone(i, ctx) {
  const j = (ctx.jobs || []).find((x) => String(x.id) === String(i.job_id));
  if (!j || off(j)) return fail(`No booked job with id ${i.job_id}.`);
  if (isJobDone(j)) return fail('That job is already marked done.');
  if (day(j.date) > ctx.today) return fail('That job is in the future — move it first if it was done early.');
  return { ok: true, input: { jobId: j.id }, summary: `Mark ${clientName(ctx, j.clientId, j.clientName)} done — ${j.service || 'job'} (${spoken(day(j.date))})${Number(j.total) > 0 ? ' · ' + money(j.total) : ''}` };
}


const crewNamed = (ctx, name) => (ctx.crew || []).find((p) => norm(p.name) === norm(name)) || null;
const jobById = (ctx, id) => (ctx.jobs || []).find((x) => String(x.id) === String(id) && !off(x)) || null;
const invFor = (ctx, job) => (ctx.invoices || []).find((i) => !invOff(i) && String(i.jobId) === String(job.id)) || null;

function previewJobPaid(i, ctx) {
  const j = jobById(ctx, i.job_id);
  if (!j) return fail(`No booked job with id ${i.job_id}.`);
  if (isJobPaid(j)) return fail('That job is already marked paid.');
  const method = PAY_METHODS[i.method];
  if (!method) return fail('How was it paid: cash, etransfer, cheque or card?');
  let collector = null;
  if (i.method === 'cash' && i.cash_collector) {
    const p = crewNamed(ctx, i.cash_collector);
    if (!p) return fail(`No one on the crew is called ${i.cash_collector}.`);
    collector = p.name;
  }
  return { ok: true, input: { jobId: j.id, method: i.method, cashCollector: collector }, summary: `Mark ${clientName(ctx, j.clientId, j.clientName)} paid — ${money(j.total)} by ${method}${collector ? ` · ${collector} collected the cash` : ''} (${spoken(day(j.date))})` };
}

function previewUnpaid(i, ctx) {
  if (i.job_id != null) {
    const j = jobById(ctx, i.job_id);
    if (!j) return fail(`No job with id ${i.job_id}.`);
    if (!isJobPaid(j)) return fail('That job is already unpaid.');
    return { ok: true, input: { jobId: j.id }, summary: `Mark ${clientName(ctx, j.clientId, j.clientName)} back to UNPAID — ${money(j.total)} (${spoken(day(j.date))}), and its bill` };
  }
  const n = Number(i.invoice_number);
  const inv = (ctx.invoices || []).find((x) => !invOff(x) && Number(x.num ?? x.id) === n);
  if (!inv) return fail('Give a job id or a bill number.');
  if (!isInvoicePaid(inv)) return fail(`Bill #${n} is already unpaid.`);
  return { ok: true, input: { invoiceId: inv.id, num: n }, summary: `Mark bill #${n} (${clientName(ctx, inv.clientId, inv.clientName)}) back to UNPAID` };
}

function previewCollector(i, ctx) {
  const j = jobById(ctx, i.job_id);
  if (!j) return fail(`No job with id ${i.job_id}.`);
  const name = String(i.collector || '').trim();
  let who = null;
  if (name) { const p = crewNamed(ctx, name); if (!p) return fail(`No one on the crew is called ${name}.`); who = p.name; }
  if (norm(j.cashCollector) === norm(who)) return fail(who ? `${who} is already the collector.` : 'No one is set as collector already.');
  return { ok: true, input: { jobId: j.id, collector: who }, summary: who ? `${clientName(ctx, j.clientId, j.clientName)} (${money(j.total)}): ${who} collected the cash` : `${clientName(ctx, j.clientId, j.clientName)} (${money(j.total)}): clear who collected the cash${j.cashCollector ? ` (was ${j.cashCollector})` : ''}` };
}

function previewUpdateJob(i, ctx) {
  const j = jobById(ctx, i.job_id);
  if (!j) return fail(`No job with id ${i.job_id}.`);
  const fields = {};
  const say = [];
  if (i.date != null) { if (!isDay(i.date)) return fail('Give the day as YYYY-MM-DD.'); fields.date = i.date; say.push(`to ${spoken(i.date)}`); }
  if (i.time != null && i.time !== '') { if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(i.time)) return fail('Give the time as HH:MM, 24-hour.'); fields.time = i.time.padStart(5, '0'); say.push(`at ${clock(fields.time)}`); }
  if (i.price != null) { if (!(Number(i.price) >= 0)) return fail('Give the price in dollars.'); fields.total = r2(i.price); say.push(`price ${money(fields.total)} (was ${money(j.total)})`); }
  if (i.service) { fields.service = String(i.service).slice(0, 80); say.push(`service “${fields.service}”`); }
  if (i.crew != null) { const nm = String(i.crew).trim(); if (nm) { const p = crewNamed(ctx, nm); if (!p) return fail(`No one on the crew is called ${nm}.`); fields.cleaner = p.name; say.push(`crew ${p.name}`); } else { fields.cleaner = ''; say.push('no crew assigned'); } }
  if (i.notes != null) { fields.notes = String(i.notes).slice(0, 1000); say.push('new notes'); }
  if (!say.length) return fail('What should change?');
  return { ok: true, input: { jobId: j.id, fields }, summary: `Change ${clientName(ctx, j.clientId, j.clientName)}'s ${j.service || 'job'} (${spoken(day(j.date))}): ${say.join(', ')}` };
}

function previewCancel(i, ctx) {
  const j = jobById(ctx, i.job_id);
  if (!j) return fail(`No booked job with id ${i.job_id}.`);
  if (isJobDone(j)) return fail('That job is done — it can\'t be cancelled.');
  return { ok: true, input: { jobId: j.id }, summary: `Cancel ${clientName(ctx, j.clientId, j.clientName)}'s ${j.service || 'job'} on ${spoken(day(j.date))}${Number(j.total) ? ' (' + money(j.total) + ')' : ''}` };
}

function previewUpdateClient(i, ctx) {
  const c = clientMap(ctx).get(String(i.client_id));
  if (!c) return fail(`No customer with id ${i.client_id}.`);
  const fields = {};
  for (const k of ['name', 'phone', 'email', 'address', 'notes']) if (i[k] != null && String(i[k]).trim() !== String(c[k] || '').trim()) fields[k] = String(i[k]).trim().slice(0, k === 'notes' ? 2000 : 200);
  if (!Object.keys(fields).length) return fail('Nothing would change.');
  return { ok: true, input: { clientId: c.id, fields }, summary: `Update ${c.name}: ${Object.entries(fields).map(([k, v]) => k === 'notes' ? 'notes' : `${k} → ${v}`).join(', ')}` };
}

function previewPayout(i, ctx) {
  const p = crewNamed(ctx, i.crew);
  if (!p) return fail(`No one on the crew is called ${i.crew}.`);
  const amount = r2(i.amount);
  if (!(amount > 0) || amount > 50000) return fail('Give the amount paid, in dollars.');
  const method = ['e-Transfer', 'cash', 'cheque'].includes(i.method) ? i.method : 'e-Transfer';
  const date = isDay(i.date) ? i.date : ctx.today;
  return { ok: true, input: { crewMember: p.name, amount, method, note: String(i.note || '').slice(0, 200), date }, summary: `Record ${money(amount)} paid to ${p.name} by ${method} (${spoken(date)})${i.note ? ' — ' + String(i.note).slice(0, 60) : ''}` };
}

function previewAdjust(i, ctx) {
  const p = crewNamed(ctx, i.crew);
  if (!p) return fail(`No one on the crew is called ${i.crew}.`);
  const amount = r2(Math.abs(Number(i.amount)));
  if (!(amount > 0) || amount > 20000) return fail('Give the amount in dollars.');
  const deduct = i.kind === 'deduction';
  const date = isDay(i.date) ? i.date : ctx.today;
  return { ok: true, input: { cleanerName: p.name, amount, type: deduct ? 'deduct' : 'extra', note: String(i.note || '').slice(0, 200), date }, summary: `${deduct ? 'Take' : 'Add'} ${money(amount)} ${deduct ? 'off' : 'to'} ${p.name}'s pay${i.note ? ' — ' + String(i.note).slice(0, 60) : ''}` };
}

const PREVIEWS = { mark_job_paid: previewJobPaid, unmark_paid: previewUnpaid, set_cash_collector: previewCollector, update_job: previewUpdateJob, cancel_job: previewCancel, update_client: previewUpdateClient, record_crew_payout: previewPayout, adjust_crew_pay: previewAdjust, mark_job_done: previewDone, book_job: previewBook, move_jobs: previewMove, create_client: previewClient, create_quote: previewQuote, mark_invoice_paid: previewPaid, send_text: previewText, log_expense: previewExpense };

/** Check a write tool's request and word it for a Confirm card: { ok, input, summary } or { ok: false, error }. */
export function previewFor(name, input, ctx) {
  const fn = PREVIEWS[name];
  if (!fn) return fail(`Unknown action ${name}.`);
  try { return fn(input && typeof input === 'object' ? input : {}, ctx); }
  catch (e) { return fail('Couldn\'t prepare that: ' + String(e?.message || e).slice(0, 120)); }
}

/** The first turn of a conversation: who the business is and what today is (written once; never edited). */
export function contextLine({ business, trade, today, timeZone, crew, role }) {
  const wd = new Date(today + 'T12:00:00Z').toLocaleDateString('en-CA', { weekday: 'long', timeZone: 'UTC' });
  return `[Context: ${business || 'The business'}${trade ? ' — ' + trade : ''}. Today is ${wd} ${today} (${timeZone || 'America/Toronto'}). I'm the ${role || 'owner'}.${crew && crew.length ? ' Crew: ' + crew.join(', ') + '.' : ''}]`;
}
