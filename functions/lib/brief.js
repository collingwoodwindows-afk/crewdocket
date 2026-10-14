'use strict';
// The Monday brief — last week and this week in a few lines, from the books.
// No AI and no guessing: every figure is a count or a sum of the business's
// own jobs, invoices and quotes, worked out the way the app works them out
// (pay.js isJobDone / isInvoicePaid, format.js invoiceDue). brief-fns.js reads
// the records and sends the push; functions/test/brief.test.cjs grades this.

const MONEY = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', maximumFractionDigits: 0 });
const money = (n) => MONEY.format(Math.round(Number(n) || 0)).replace('CA$', '$');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function addDays(isoDate, n) {
  const d = new Date(isoDate + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** The Monday of the week a calendar day falls in. */
function mondayOf(isoDate) {
  const dow = (new Date(isoDate + 'T00:00:00Z').getUTCDay() + 6) % 7;
  return addDays(isoDate, -dow);
}

/** A moment, as the calendar day and weekday and hour where the business is. */
function localParts(ms, tz) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  } catch (_) {
    return localParts(ms, 'America/Toronto');
  }
  const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, weekday: get('weekday'), hour: Number(get('hour')) % 24 };
}

/** Is it time for this business's brief: Monday, 7am or later, where they are. */
function briefDue(ms, tz) {
  const p = localParts(ms, tz);
  return { due: /^Mon/.test(p.weekday) && p.hour >= 7, week: mondayOf(p.date), today: p.date };
}

const isDone = (j) => !!j && (j.status === 'done' || j.status === 'completed' || !!j.completedAt);
const isOff = (j) => /^(cancell?ed|skipped)$/i.test(String((j && j.status) || ''));
const isPaid = (i) => !!i && (i.payStatus === 'paid' || i.paid === true || !!i.paidAt);
const isVoid = (i) => /^(void|voided|cancell?ed)$/i.test(String((i && i.status) || ''));
function invoiceDue(i) {
  const g = Number(i && i.grand);
  if (Number.isFinite(g) && g > 0) return g;
  const t = Number(i && i.total) || 0;
  if (i && i.includeHst === false) return t;
  const r = Number(i && i.hstRate);
  return Math.round(t * (1 + (Number.isFinite(r) && r >= 0 && r < 1 ? r : 0.13)) * 100) / 100;
}
const owing = (i) => Math.max(0, Math.round((invoiceDue(i) - (Number(i.amountPaid) || 0)) * 100) / 100);
const quoteValue = (q) => Number(q && (q.grand || q.total)) || 0;

/**
 * The brief for the week `today` falls in (business-local calendar day), or
 * null when there is nothing to say — a business with no work in or out.
 *   { week, title, lines[], body, numbers }
 */
function weekBrief({ jobs = [], invoices = [], quotes = [], today, tz = 'America/Toronto' }) {
  const thisMon = mondayOf(today);
  const lastMon = addDays(thisMon, -7);
  const lastSun = addDays(thisMon, -1);
  const thisSun = addDays(thisMon, 6);
  const inLast = (d) => d >= lastMon && d <= lastSun;

  const done = jobs.filter((j) => isDone(j) && !isOff(j) && inLast(String(j.date || '')));
  const notDone = jobs.filter((j) => !isDone(j) && !isOff(j) && inLast(String(j.date || '')));
  const doneValue = done.reduce((s, j) => s + (Number(j.total) || 0), 0);
  const paid = invoices.filter((i) => isPaid(i) && !isVoid(i) && i.paidAt && inLast(localParts(Date.parse(i.paidAt), tz).date));
  const cameIn = paid.reduce((s, i) => s + invoiceDue(i), 0);
  const booked = jobs.filter((j) => !isOff(j) && !isDone(j) && String(j.date || '') >= thisMon && String(j.date || '') <= thisSun);
  const bookedValue = booked.reduce((s, j) => s + (Number(j.total) || 0), 0);
  const unpaid = invoices.filter((i) => !isPaid(i) && !isVoid(i) && owing(i) > 0);
  const owed = unpaid.reduce((s, i) => s + owing(i), 0);
  const waiting = quotes.filter((q) => /^(sent|viewed)$/i.test(String(q.status || '')));
  const waitingValue = waiting.reduce((s, q) => s + quoteValue(q), 0);

  if (!done.length && !notDone.length && !paid.length && !booked.length && !unpaid.length && !waiting.length) return null;

  // The sentences the app can show, and the short form for a phone's shade.
  const lines = [];
  const short = [];
  if (done.length || paid.length) {
    const bits = [];
    if (done.length) bits.push(`${plural(done.length, 'job', 'jobs')} done`);
    if (paid.length) bits.push(`${money(cameIn)} came in`);
    lines.push(`Last week: ${bits.join(', ')}.`);
    short.push(`Last week ${[done.length ? `${done.length} done` : '', paid.length ? `${money(cameIn)} in` : ''].filter(Boolean).join(', ')}`);
  }
  if (notDone.length) {
    lines.push(`Not marked done: ${plural(notDone.length, 'job', 'jobs')} from last week.`);
    short.push(`${notDone.length} not marked done`);
  }
  if (booked.length) {
    lines.push(`This week: ${plural(booked.length, 'job', 'jobs')} booked${bookedValue > 0 ? `, ${money(bookedValue)}` : ''}.`);
    short.push(`This week ${booked.length} booked${bookedValue > 0 ? `, ${money(bookedValue)}` : ''}`);
  } else {
    lines.push('This week: nothing booked yet.');
    short.push('Nothing booked this week yet');
  }
  if (unpaid.length) {
    lines.push(`Owed to you: ${money(owed)} on ${plural(unpaid.length, 'invoice', 'invoices')}.`);
    short.push(`${money(owed)} owed`);
  }
  if (waiting.length) {
    lines.push(`${plural(waiting.length, 'quote', 'quotes')} waiting on an answer${waitingValue > 0 ? ` (${money(waitingValue)})` : ''}.`);
    short.push(`${plural(waiting.length, 'quote', 'quotes')} waiting`);
  }
  // A notification shows ~180 characters; drop the least urgent parts first.
  let body = short.join(' · ');
  while (body.length > 180 && short.length > 1) { short.pop(); body = short.join(' · '); }

  return {
    week: thisMon,
    title: 'Your week',
    lines,
    body,
    numbers: {
      done: done.length, doneValue: Math.round(doneValue * 100) / 100, notDone: notDone.length,
      paid: paid.length, cameIn: Math.round(cameIn * 100) / 100,
      booked: booked.length, bookedValue: Math.round(bookedValue * 100) / 100,
      unpaid: unpaid.length, owed: Math.round(owed * 100) / 100,
      waiting: waiting.length, waitingValue: Math.round(waitingValue * 100) / 100
    }
  };
}

module.exports = { weekBrief, briefDue, localParts, mondayOf, addDays, money };
