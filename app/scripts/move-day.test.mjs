// Move the day (the rain day): which jobs move, where the day is suggested
// to go, the text each customer gets, and the undo.
//
//   node scripts/move-day.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import * as M from '../src/lib/moveDay.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');
let pass = 0;
const failures = [];
const ok = (c, n, d = '') => { if (c) pass++; else failures.push(n + (d ? ' — ' + d : '')); };
const eq = (n, g, w) => ok(JSON.stringify(g) === JSON.stringify(w), n, `got ${JSON.stringify(g)}, want ${JSON.stringify(w)}`);

// Tue 2026-10-13 is the rained-out day; "today" is Mon the 12th.
const today = '2026-10-12';
const jobs = [
  { id: 1, date: '2026-10-13', time: '13:00', clientId: 'a', status: 'confirmed' },
  { id: 2, date: '2026-10-13', time: '09:00', clientId: 'b', status: 'scheduled', cleaner: 'Jules' },
  { id: 3, date: '2026-10-13', time: '08:00', clientId: 'c', status: 'done', completedAt: '2026-10-13T12:00:00Z' },
  { id: 4, date: '2026-10-13', clientId: 'd', status: 'cancelled' },
  { id: 5, date: '2026-10-13', clientId: 'e', status: 'scheduled', contractorId: 'x' },
  { id: 6, date: '2026-10-13', clientId: 'f', status: 'scheduled' },
  { id: 7, date: '2026-10-15', clientId: 'g', status: 'scheduled' },
  { id: 8, date: '2026-10-15', clientId: 'h', status: 'scheduled' },
  { id: 9, date: '2026-10-14', clientId: 'i', status: 'skipped' }
];

eq('what moves: not done, not cancelled, not a contractor\'s; earliest first, no time last', M.movableJobs(jobs, '2026-10-13').map((j) => j.id), [2, 1, 6]);

const wx = {
  '2026-10-12': { rating: 'fair', why: 'showers possible' },
  '2026-10-13': { rating: 'poor', why: 'rain likely', label: 'Rain' },
  '2026-10-14': { rating: 'poor', why: 'rain likely', label: 'Rain' },
  '2026-10-15': { rating: 'good', why: 'clear window' },
  '2026-10-16': { rating: 'good', why: 'clear window' }
};
const choices = M.dayChoices({ jobs, from: '2026-10-13', today, wxFor: (d) => wx[d] || null, workdays: [1, 2, 3, 4, 5] });
eq('choices: today on, the moved day left out, two weeks past it', [choices[0].date, choices.some((c) => c.date === '2026-10-13'), choices[choices.length - 1].date], ['2026-10-12', false, '2026-10-27']);
eq('each choice: its load (cancelled and skipped don\'t count) and forecast', choices.slice(0, 4).map((c) => [c.date, c.count, c.rating]), [['2026-10-12', 0, 'fair'], ['2026-10-14', 0, 'poor'], ['2026-10-15', 2, 'good'], ['2026-10-16', 0, 'good']]);
eq('the first clear working day after it is suggested — not the rainy Wednesday', M.bestDay(choices, '2026-10-13'), '2026-10-15');
eq('no forecast that far: the next working day', M.bestDay(M.dayChoices({ jobs, from: '2026-10-13', today, workdays: [1, 2, 3, 4, 5] }), '2026-10-13'), '2026-10-14');
eq('weekends are skipped by the suggestion (Fri → Mon)', M.bestDay(M.dayChoices({ jobs: [], from: '2026-10-16', today, workdays: [1, 2, 3, 4, 5] }), '2026-10-16'), '2026-10-19');
eq('working days come from Settings → Booking, Mon–Sat by default', [M.workdaysOf({}), M.workdaysOf({ booking: { days: [2, 4] } })], [[1, 2, 3, 4, 5, 6], [2, 4]]);

eq('the reason, from the forecast', [M.reasonFor(wx['2026-10-13']), M.reasonFor({ why: 'high wind' }), M.reasonFor({ why: 'freezing' }), M.reasonFor({ why: 'clear window' }), M.reasonFor(null)], ['rain', 'wind', 'cold', 'other', 'other']);

eq('the text: rain, the new day by name, the time', M.moveMessage({ name: 'Hal', from: '2026-10-13', to: '2026-10-15', time: '09:00', reason: 'rain', business: 'Greenline Lawn', today }),
  "Hi Hal, rain's in the forecast for tomorrow, so we've moved your visit to Thursday at 9am. If that doesn't suit, just reply and we'll find another day. - Greenline Lawn");
eq('no reason given: plain words', M.moveMessage({ name: 'Ann', from: '2026-10-20', to: '2026-10-27', reason: 'other', today }),
  "Hi Ann, we need to move your visit on Tue, Oct 20 - we've put you down for Tue, Oct 27 instead. If that doesn't suit, just reply and we'll find another day.");
const groups = M.textGroups([
  { id: 11, clientId: 'a', time: '15:30' }, { id: 12, clientId: 'b', time: '10:00' }, { id: 13, clientId: 'a', time: '08:30' },
  { id: 14, clientName: 'Walk-in', phone: '705-555-0100', time: '' }
], [{ id: 'a', name: 'Priya Nand' }, { id: 'b', name: 'Theo Brandt' }]);
eq('one text per customer, their visits in order', groups.map((g) => [g.key, g.jobs.map((j) => j.id), g.times]), [['ca', [13, 11], ['08:30', '15:30']], ['cb', [12], ['10:00']], ['p7055550100', [14], ['']]]);
eq('two visits, one text', M.moveMessage({ name: 'Priya', from: '2026-10-15', to: '2026-10-16', times: ['08:30', '15:30'], reason: 'rain', today }),
  "Hi Priya, rain's in the forecast for Thursday, so we've moved your visits to Friday at 8:30am and 3:30pm. If that doesn't suit, just reply and we'll find another day.");
ok(/moved your visit to Friday\./.test(M.moveMessage({ name: 'x', from: '2026-10-15', to: '2026-10-16', times: [''], reason: 'rain', today })), 'no time on the job: no time in the text');
ok(/too cold to work tomorrow/.test(M.moveMessage({ name: 'x', from: '2026-10-13', to: '2026-10-15', reason: 'cold', today })), 'cold reads naturally');

// ── The write and its undo ────────────────────────────────────────────────
const moves = M.planMoves(jobs, [1, 2, 3, 7], '2026-10-15').map((m) => ({ ...m, wasConfirmed: m.id === 1 }));
eq('planned: only jobs not already on that day', moves.map((m) => m.id), [1, 2, 3]);
const after = M.applyMoves(jobs, moves, { reason: 'rain', who: 'Dana', at: '2026-10-12T15:00:00Z' });
const byId = (arr, id) => arr.find((j) => j.id === id);
eq('moved: the new day, time and crew kept, the record kept', [byId(after, 2).date, byId(after, 2).time, byId(after, 2).cleaner, byId(after, 2).movedFrom, byId(after, 2).movedReason, byId(after, 2).lastEditedBy], ['2026-10-15', '09:00', 'Jules', '2026-10-13', 'rain', 'Dana']);
eq('a confirmed job goes back to scheduled — they said yes to the old day', byId(after, 1).status, 'scheduled');
ok(byId(after, 3) === byId(jobs, 3), 'a finished job never moves');
ok(byId(after, 6) === byId(jobs, 6), 'an unticked job stays');
const back = M.applyMoves(after, moves, { who: 'Dana', at: 'later', back: true });
eq('undo: back on the old day, confirmed again, the move record gone', [byId(back, 1).date, byId(back, 1).status, 'movedFrom' in byId(back, 1)], ['2026-10-13', 'confirmed', false]);
const draggedAgain = after.map((j) => (j.id === 2 ? { ...j, date: '2026-10-20' } : j));
eq('undo leaves alone a job that has been moved again since', byId(M.applyMoves(draggedAgain, moves, { back: true }), 2).date, '2026-10-20');

// ── Wiring ───────────────────────────────────────────────────────────────
const root = read('lib/AuthedRoot.svelte');
ok(/'moveday:open'/.test(root) && /import\('\.\/MoveDaySheet\.svelte'\)/.test(root) && !/import MoveDaySheet/.test(root), 'the sheet loads on first use, not at boot');
const sheet = read('lib/MoveDaySheet.svelte');
ok(/moveJobs\(/.test(sheet) && /toast\.undo\(/.test(sheet) && /unmoveJobs\(/.test(sheet), 'one move, one undo');
ok(/handoff: true/.test(sheet) && /reach\.blocked/.test(sheet), 'texts go one tap at a time; opted-out customers are never texted');
ok(!/store\.svelte\.js/.test(read('lib/moveDay.js')), 'the rules are pure');
ok(/moveday:open/.test(read('routes/Calendar.svelte')), 'the calendar day has Move day');
ok(/moveday:open/.test(read('lib/WeekStrip.svelte')) && /wxLine\?\.rate !== 'poor'/.test(read('lib/WeekStrip.svelte')), 'a bad-weather day on the dashboard offers to move its jobs');

console.log(`move day: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
