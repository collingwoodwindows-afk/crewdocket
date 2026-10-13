// Calendar feeds: times in the business's zone (DST both ways), escaping,
// line folding, who sees which jobs, the events themselves.
//
//   node functions/test/ics.test.cjs
'use strict';
const I = require('../lib/ics.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } }
function eq(got, want, name) { ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }
const iso = (ms) => new Date(ms).toISOString();

// ── Wall clock → UTC ───────────────────────────────────────────────────────
eq(iso(I.zonedToUtc('2026-10-16', '08:30', 'America/Toronto')), '2026-10-16T12:30:00.000Z', 'Toronto in October is UTC−4');
eq(iso(I.zonedToUtc('2026-12-16', '08:30', 'America/Toronto')), '2026-12-16T13:30:00.000Z', 'and UTC−5 in December');
eq(iso(I.zonedToUtc('2026-11-01', '09:00', 'America/Toronto')), '2026-11-01T14:00:00.000Z', 'the morning the clocks go back');
eq(iso(I.zonedToUtc('2026-03-08', '09:00', 'America/Toronto')), '2026-03-08T13:00:00.000Z', 'the morning the clocks go forward');
eq(iso(I.zonedToUtc('2026-07-01', '07:00', 'America/Regina')), '2026-07-01T13:00:00.000Z', 'Saskatchewan never changes');
eq(iso(I.zonedToUtc('2026-07-01', '07:00', 'America/St_Johns')), '2026-07-01T09:30:00.000Z', 'Newfoundland\'s half hour');

// ── Text ───────────────────────────────────────────────────────────────────
eq(I.esc('Gate code 1234; dog, "Rex"\nback yard \\ side'), 'Gate code 1234\\; dog\\, "Rex"\\nback yard \\\\ side', 'escaping');
const folded = I.fold(['DESCRIPTION:' + 'é'.repeat(60)]);
ok(folded.split('\r\n').filter(Boolean).every((l) => Buffer.byteLength(l, 'utf8') <= 75), 'long lines fold at 75 bytes, never mid-character');
ok(folded.split('\r\n')[1].startsWith(' '), 'continuations start with a space');
ok(folded.endsWith('\r\n'), 'CRLF line ends');

// ── Which jobs ─────────────────────────────────────────────────────────────
const jobs = [
  { id: 1, date: '2026-10-16', cleaner: 'Jules', status: 'scheduled' },
  { id: 2, date: '2026-10-16', cleaner: 'Marcus', status: 'confirmed' },
  { id: 3, date: '2026-10-17', cleaner: 'jules ', status: 'cancelled' },
  { id: 4, date: '2025-01-01', cleaner: 'Jules' },
  { id: 5, date: '2026-10-18', cleaner: 'Jules', contractorId: 'x' },
  { id: 6, date: 'soon', cleaner: 'Jules' },
  { id: 7, date: '2026-10-19', cleaner: 'JULES', status: 'done', completedAt: 'x' }
];
const w = I.feedWindow('2026-10-13');
eq([w.from, w.to], ['2026-09-29', '2027-02-10'], 'two weeks back, four months ahead');
eq(I.feedJobs(jobs, { scope: 'all', ...w }).map((j) => j.id), [1, 2, 7], 'the office: every job in the window, not cancelled, not a contractor\'s');
eq(I.feedJobs(jobs, { scope: 'crew', key: 'jules', ...w }).map((j) => j.id), [1, 7], 'a crew member: only theirs (any capitalisation)');
eq(I.feedJobs(jobs, { scope: 'crew', key: '', ...w }), [], 'a crew feed with no name shows nothing');

// ── The event ──────────────────────────────────────────────────────────────
const ev = I.eventLines({ id: 5, date: '2026-10-16', time: '08:30', dur: 1.5, service: 'Mow · standard lot', cleaner: 'Jules', status: 'confirmed', notes: 'Gate code 1234' },
  { org: 'OrgX', tz: 'America/Toronto', appOrigin: 'https://app.crewdocket.com', client: { name: 'Priya Nand', address: '22 Orchard Cres', phone: '(705) 555-0181' }, nowMs: Date.UTC(2026, 9, 13, 12) });
eq(ev.filter((l) => /^(UID|DTSTART|DTEND|SUMMARY|LOCATION|STATUS):/.test(l)), [
  'UID:job-5@OrgX.crewdocket.com', 'DTSTART:20261016T123000Z', 'DTEND:20261016T140000Z',
  'SUMMARY:Mow · standard lot — Priya Nand', 'LOCATION:22 Orchard Cres', 'STATUS:CONFIRMED'
], 'a timed job: UTC times, its length, who and where');
const desc = ev.find((l) => l.startsWith('DESCRIPTION:'));
ok(/Crew: Jules\\nPhone: \(705\) 555-0181\\nNotes: Gate code 1234\\nOpen in CrewDocket: https:\/\/app\.crewdocket\.com\/#\/jobs\?id=5/.test(desc), 'the crew, phone, notes and a link back', desc);
const allDay = I.eventLines({ id: 9, date: '2026-10-31', service: 'Gutters', clientName: 'Hal' }, { org: 'O', tz: 'America/Toronto', nowMs: 0 });
ok(allDay.includes('DTSTART;VALUE=DATE:20261031') && allDay.includes('DTEND;VALUE=DATE:20261101') && allDay.includes('STATUS:TENTATIVE'), 'no time: an all-day event, tentative until confirmed');
ok(I.eventLines({ id: 7, date: '2026-10-19', time: '9:00', status: 'done', service: 'Mow', clientName: 'A' }, { org: 'O', tz: 'America/Toronto', nowMs: 0 }).some((l) => l.startsWith('SUMMARY:✓ Mow')), 'a finished job is ticked');

const cal = I.calendarText({ name: 'Northfield; Lawn', tz: 'Mars/Base', events: [ev] });
ok(cal.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n') && cal.trimEnd().endsWith('END:VCALENDAR'), 'a well-formed calendar');
ok(cal.includes('X-WR-CALNAME:Northfield\\; Lawn') && cal.includes('X-WR-TIMEZONE:America/Toronto'), 'its name, and a sane zone when the setting isn\'t one');
ok(/^cal_[a-z0-9]{24}$/.test(I.newToken(require('crypto').randomBytes)), 'tokens');

console.log(`ics: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
