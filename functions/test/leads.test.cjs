// The request form's rules: what a submission may carry, bots, the same
// person asking twice, and the lead it becomes.
//
//   node functions/test/leads.test.cjs

'use strict';
const L = require('../lib/leads.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

const form = { services: ['Gutter clean', 'Downspout flush', 'Gutter guards'] };
const good = { name: '  Dana   Whitfield ', phone: '(705) 555-0142', email: 'Dana@Example.com ', address: '14 Birch Lane', services: ['Gutter clean', 'Roof replacement', 'Gutter clean'], message: 'Two storey, back is steep.', elapsedMs: 42000 };

// ─── validation ─────────────────────────────────────────────────────────
{
  const r = L.validateRequest(good, form);
  ok(!r.error && !r.spam, 'a real request is accepted', JSON.stringify(r));
  eq(r.value.name, 'Dana Whitfield', 'the name is trimmed and collapsed');
  eq(r.value.email, 'dana@example.com', 'the email is lower-cased');
  eq(r.value.services, ['Gutter clean'], 'only services the business offers, once each');
  eq(L.validateRequest({ ...good, name: 'D' }, form).error, 'name', 'a one-letter name is refused');
  eq(L.validateRequest({ ...good, phone: '', email: '' }, form).error, 'contact', 'no way to reach them is refused');
  ok(!L.validateRequest({ ...good, phone: '' }, form).error, 'email alone is enough');
  ok(!L.validateRequest({ ...good, email: '' }, form).error, 'phone alone is enough');
  eq(L.validateRequest({ ...good, phone: '555-0142' }, form).error, 'phone', 'a seven-digit phone is refused');
  eq(L.validateRequest({ ...good, email: 'dana@' }, form).error, 'email', 'a broken email is refused');
  eq(L.validateRequest({ ...good, message: 'x'.repeat(5000) }, form).value.message.length, L.LIMITS.message, 'a long message is clamped');
  eq(L.validateRequest({ ...good, name: 'Dana\u0000<script>' }, form).value.name, 'Dana<script>', 'control characters are stripped (the app escapes the rest)');
  eq(L.validateRequest({ ...good, services: 'Gutter clean' }, form).value.services, [], 'services must be a list');
  eq(L.validateRequest(null, form).error, 'name', 'an empty body is just missing a name');
}

// ─── bots ───────────────────────────────────────────────────────────────
ok(L.validateRequest({ ...good, website: 'http://spam.example' }, form).spam, 'a filled-in hidden field is a bot');
ok(L.validateRequest({ ...good, elapsedMs: 400 }, form).spam, 'a form filled in under a second and a half is a bot');
ok(!L.validateRequest({ ...good, elapsedMs: undefined }, form).spam, 'no timing (an old page) is not held against a person');

// ─── the same person asking again ───────────────────────────────────────
{
  const v = L.validateRequest(good, form).value;
  const leads = [
    { id: 3, name: 'Dana W', phone: '705-555-0142', _phone: '+17055550142', status: 'converted', createdAt: '2026-09-01' },
    { id: 7, name: 'Dana W', phone: '705 555 0142', _phone: '+17055550142', status: 'contacted', createdAt: '2026-09-20', notes: 'Called back Tue' },
    { id: 9, name: 'Someone else', email: 'dana@example.com', status: 'new', createdAt: '2026-09-25' }
  ];
  eq(L.findDuplicate(leads, v)?.id, 7, 'same phone, still open: the follow-up lands on that lead (not the converted one)');
  eq(L.findDuplicate(leads, { ...v, phone: '' })?.id, 9, 'no phone: matched on email');
  eq(L.findDuplicate(leads, { ...v, phone: '705-555-0199', email: 'new@example.com' }), null, 'a stranger is a new lead');
  const { patch, appended } = L.mergePatch(leads[1], v, '2026-09-28T15:00:00Z');
  ok(appended && patch.notes.startsWith('Called back Tue\nSep 28, 2026 — Asked about: Gutter clean.'), 'the new request is added to their notes', patch.notes);
  ok(!('name' in patch), "the name the office already has is kept");
  eq(patch.email, 'dana@example.com', 'a missing email is filled in');
  const again = L.mergePatch({ ...leads[1], notes: patch.notes }, v, '2026-09-28T15:00:00Z');
  ok(!again.appended && !('notes' in again.patch), 'the identical request twice adds nothing (and buzzes no one)');
}

// ─── the lead ───────────────────────────────────────────────────────────
{
  const v = L.validateRequest(good, form).value;
  const lead = L.newLead(12, v, '2026-09-28T15:00:00Z', 'abcdefghijkl');
  eq([lead.id, lead.status, lead.source, lead.webLead, lead._createdBy, lead._phone], [12, 'new', 'web', true, 'leadForm', '+17055550142'],
    "a new lead in the app's shape: numbered, new, from the web, findable by phone");
  eq(lead.service, 'Gutter clean', 'the service asked about');
  ok(lead.notes.includes('Two storey, back is steep.'), 'the message is in the notes');
  eq(L.phoneKey('705.555.0142'), '+17055550142', 'phone key matches the app (data/backends.js)');
  eq(L.phoneKey('1-705-555-0142'), '+17055550142', '…with a leading 1');
  eq(L.nextLeadId(4, () => false), 5, 'the next lead is after the counter');
  eq(L.nextLeadId(4, (n) => n === 5 || n === 6), 7, 'a number already taken is skipped');
}

// ─── what people read ───────────────────────────────────────────────────
eq(L.thanks('Ridgeline Gutters', 'Dana Whitfield'), 'Thanks, Dana! Ridgeline Gutters will be in touch.', 'the thank-you names the business');
eq(L.thanks('', ''), 'Thanks! We will be in touch.', '…and reads right with nothing set');
{
  const p = L.pushText(L.validateRequest(good, form).value);
  eq(p.title, 'New request: Dana Whitfield', 'the office push says who');
  ok(p.body.includes('Gutter clean') && p.body.includes('(705) 555-0142') && p.body.includes('14 Birch Lane'), '…what, how to reach them and where', p.body);
}
ok(L.FORM_ID_RE.test('abcdefghijkl2345') && !L.FORM_ID_RE.test('ABC') && !L.FORM_ID_RE.test('../x'), 'form ids are long lower-case tokens');

// ─── when they'd like it done ────────────────────────────────────────────
{
  const v = L.validateRequest({ ...good, timing: 'this-week' }, form).value;
  eq(v.timing, 'this-week', 'a timing from the list is kept');
  eq(L.validateRequest({ ...good, timing: 'tomorrow at 3' }, form).value.timing, '', 'anything else is dropped, never stored');
  eq(L.validateRequest({ ...good, timing: '__proto__' }, form).value.timing, '', 'prototype names are not timings');
  eq(L.validateRequest(good, form).value.timing, '', 'no answer is fine');
  const lead = L.newLead(9, v, '2026-10-08T12:00:00Z', 'f');
  eq(lead.timing, 'this-week', 'the lead carries it');
  ok(lead.notes.includes('When: This week.'), 'and says it in the notes', lead.notes);
  ok(!('timing' in L.newLead(9, L.validateRequest(good, form).value, '2026-10-08T12:00:00Z', 'f')), 'no answer, no field');
  ok(L.pushText(v).body.includes('This week'), 'the office push says when', L.pushText(v).body);
  ok(!L.pushText(L.validateRequest({ ...good, timing: 'pricing' }, form).value).body.includes('price'), '"just getting a price" is left out of the push');
  eq(L.mergePatch({ notes: '' }, L.validateRequest({ ...good, timing: 'asap' }, form).value, '2026-10-09T12:00:00Z').patch.timing, 'asap', 'asking again updates when');
}

console.log(`\nleads: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
