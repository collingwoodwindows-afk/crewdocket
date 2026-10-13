// Calendar sync end to end on the emulators.
//
//   node app/scripts/calendar.e2e.mjs      (emulators running; seed-day.mjs data helps)
//
// The owner's link shows every job; a crew member's only theirs; the same
// person gets the same link back; a reset kills the old one; junk gets 404.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const owners = require('../../.emulator-local/local-owners.json');
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const FN = 'http://127.0.0.1:5001/demo-crewdocket/us-central1';

let pass = 0, fail = 0;
const ok = (c, n, d = '') => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + (d ? ' — ' + d : '')); } };
async function callable(token, data) {
  const r = await fetch(`${FN}/calendarLink`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ data }) });
  const j = await r.json();
  return j.result !== undefined ? j.result : { error: j.error && j.error.message, status: j.error && j.error.status };
}
function crewToken(org, key, uid) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${b({ alg: 'none', typ: 'JWT' })}.${b({ iss: 'https://securetoken.google.com/demo-crewdocket', aud: 'demo-crewdocket', sub: uid, user_id: uid, iat: now, exp: now + 3600, auth_time: now, org, role: 'cleaner', key, firebase: { sign_in_provider: 'custom', identities: {} } })}.`;
}
const events = (ics) => (ics.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) || []);

const r0 = await fetch(`${AUTH}/accounts:signInWithPassword?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: owners[1].email, password: owners[1].password, returnSecureToken: true }) });
const me = await r0.json();
const org = JSON.parse(Buffer.from(me.idToken.split('.')[1], 'base64url').toString()).org;
console.log('calendar e2e');

const link = await callable(me.idToken, {});
ok(link.ok && /\/cal\/cal_[a-z0-9]{24}\.ics$/.test(link.url) && link.scope === 'all', 'the owner gets a link to every job', JSON.stringify(link));
ok(link.webcal && link.webcal.startsWith('webcal:'), 'and the webcal: form phones open straight into Calendar');
const again = await callable(me.idToken, {});
ok(again.url === link.url, 'asking again hands back the same link');

const res = await fetch(link.url);
const ics = await res.text();
ok(res.status === 200 && /text\/calendar/.test(res.headers.get('content-type') || ''), 'the link serves a calendar', res.status + ' ' + res.headers.get('content-type'));
ok(ics.startsWith('BEGIN:VCALENDAR') && /X-WR-CALNAME:.* — jobs/.test(ics), 'named for the business');
const all = events(ics);
ok(all.length >= 2, 'with the jobs on it', String(all.length));
ok(all.some((e) => /SUMMARY:.*Priya Nand/.test(e)) && all.some((e) => /LOCATION:22 Orchard Cres/.test(e)), 'who and where', all[0]);
ok(/DTSTART:\d{8}T\d{6}Z/.test(ics), 'timed jobs in UTC');

const crew = await callable(crewToken(org, 'jules', 'e2e-crew-jules'), {});
ok(crew.ok && crew.scope === 'crew' && crew.url !== link.url, 'a crew member gets their own link', JSON.stringify(crew));
const crewIcs = await (await fetch(crew.url)).text();
ok(/X-WR-CALNAME:.* — my jobs/.test(crewIcs), 'called "my jobs"');
const mine = events(crewIcs);
ok(mine.length > 0 && mine.every((e) => /Crew: Jules/i.test(e)), 'only the jobs they\'re on', String(mine.length));
const other = await callable(crewToken(org, 'nobody-here', 'e2e-crew-nobody'), {});
const otherIcs = await (await fetch(other.url)).text();
ok(events(otherIcs).length === 0, 'someone with no jobs gets an empty calendar, not the business\'s');

const reset = await callable(me.idToken, { reset: true });
ok(reset.url !== link.url, 'reset makes a new link');
ok((await fetch(link.url)).status === 404, '…and the old one stops working');
ok((await fetch(`${FN}/calendarFeed/cal/cal_${'x'.repeat(24)}.ics`)).status === 404, 'a made-up link: 404');
ok((await fetch(`${FN}/calendarFeed/cal/../../etc/passwd`)).status === 404, 'junk: 404');

console.log(`calendar: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
