// etransfer-match.test.mjs — the money in the mailbox, pinned.
//
// etransferMatch.js decides which invoice a deposit settles. A wrong decision
// is worse than no decision: mark the wrong invoice paid and the business
// chases somebody who already paid AND writes off somebody who did not. The
// module has always known that — every match carries a confidence and only
// `exact` is safe to apply without reading it — and until now NOTHING pinned
// which inputs produce which confidence, while the email hub grew a one-tap
// "mark paid" button on top of it.
//
// WHAT THIS SUITE EXISTS TO STOP
//   · a parser change that silently drops the sender's name, which downgrades
//     every real match from `exact` to `amount` and buries the button
//   · a name rule that loosens far enough for `exact` to mean "same surname"
//   · depositForEmail firing on mail that is not an Interac notification
//   · depositForEmail proposing an invoice that is already paid
//   · the AUTO_SAFE bucket widening past the one bucket the UI auto-applies
//
// Pure node, zero deps. Run: node v2/scripts/etransfer-match.test.mjs
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseDeposits, splitDeposits, matchDeposits, nameScore, AUTO_SAFE, depositForEmail
} from '../src/lib/etransferMatch.js';

// Resolved off this file, never off the shell's working directory: the repo
// runs suites from the root and npm runs them from v2/, and a cwd-relative
// path is green in one and a crash in the other.
const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..', 'src');

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(name, got, want) { ok(name, got === want, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }

// One open invoice, shaped the way matchDeposits wants it.
const inv = (id, amount, clientName, extra = {}) =>
  ({ id, num: id, date: '2026-08-01', clientId: id * 10, amount, clientName, ...extra });

// A real-shaped Interac notification.
const mail = (who, amount) =>
  `INTERAC e-Transfer: ${who} sent you money\n` +
  `Hi Sam,\n${who} sent you $${amount} (CAD).\n` +
  `The money has been automatically deposited into your account.`;

// ─── 1 · the parser reads who and how much ────────────────────────────────
{
  const [d] = parseDeposits(mail('Cathy Cranston', '316.40'));
  eq('parser reads the sender', d.name, 'Cathy Cranston');
  eq('parser reads the amount', d.amount, 316.4);

  const two = parseDeposits(mail('Sue Wright', '192.10') + '\n' + mail('Gary Wilson', '350.00'));
  eq('two notifications split into two deposits', two.length, 2);
  eq('second deposit keeps its own name', two[1].name, 'Gary Wilson');
  eq('second deposit keeps its own amount', two[1].amount, 350);

  // The body phrase that used to cut a deposit in half. One block, both facts.
  const wrapped = parseDeposits(
    'You have received money from Gary Wilson\n$3,400.00 has been deposited into your account.'
  );
  eq('a body-phrase notification stays one deposit', wrapped.length, 1);
  eq('  ...keeping the name', wrapped[0].name, 'Gary Wilson');
  eq('  ...and the amount', wrapped[0].amount, 3400);

  eq('an empty blob parses to nothing', splitDeposits('   ').length, 0);

  // Interac's current wording: no "sent you money", the name in capitals,
  // a greeting with the recipient's own name in front of it.
  const today = parseDeposits(
    'Interac e-Transfer: Your money has been deposited\nHi Dana Northfield,\n' +
    'HAL WHITMORE sent you $62.15 (CAD) and the money has been automatically deposited into your bank account.\n' +
    'Message: invoice 1002\nReference Number: CAkF8xQz'
  );
  eq('the current Interac wording reads the sender', today[0]?.name, 'HAL WHITMORE');
  eq('  ...not the greeting', /Dana/.test(today[0]?.name || ''), false);
  eq('  ...and the amount', today[0]?.amount, 62.15);
  const mixed = parseDeposits('Hi Sam, Nadia Osei sent you $120.00 (CAD).');
  eq('a mixed-case sender after a greeting is read', mixed[0]?.name, 'Nadia Osei');
}

// ─── 2 · the five buckets ─────────────────────────────────────────────────
// exact — amount to the cent AND the name agrees. The only auto-appliable one.
{
  const [r] = matchDeposits(parseDeposits(mail('Cathy Cranston', '316.40')), [
    inv(111, 316.4, 'Cathy Cranston'),
    inv(112, 259.9, 'Jennifer Day')
  ]);
  eq('exact: confidence', r.confidence, 'exact');
  eq('exact: the invoice', r.match.id, 111);
  ok('exact: states its reason', /316\.40/.test(r.why) && /#111/.test(r.why));
}

// amount — one invoice at the figure, but the sender is not the name on it.
{
  const [r] = matchDeposits(parseDeposits(mail('William Beattie', '180.80')), [
    inv(120, 180.8, 'Sue Phipps')
  ]);
  eq('amount-only: confidence', r.confidence, 'amount');
  eq('amount-only: still proposes the invoice', r.match.id, 120);
  ok('amount-only: names who it is actually billed to', /Sue Phipps/.test(r.why));
}

// name — the client is unmistakable, the figure is not. A part payment.
{
  const [r] = matchDeposits(parseDeposits(mail('Natalie Papia', '137.00')), [
    inv(130, 237.3, 'Natalie Papia')
  ]);
  eq('name-only: confidence', r.confidence, 'name');
  eq('name-only: proposes the invoice', r.match.id, 130);
  ok('name-only: says how short it is', /SHORT/.test(r.why));
}

// multiple — the sender has more than one open invoice and no amount decides.
{
  const [r] = matchDeposits(parseDeposits(mail('Jane Smith', '99.99')), [
    inv(140, 200, 'Jane Smith'),
    inv(141, 300, 'Jane Smith')
  ]);
  eq('multiple: confidence', r.confidence, 'multiple');
  eq('multiple: proposes nothing on its own', r.match, null);
  ok('multiple: hands the choice to a person', /Pick the right one/.test(r.why));
}

// none — nothing plausible is open.
{
  const [r] = matchDeposits(parseDeposits(mail('Someone Else', '77.77')), [
    inv(150, 200, 'Jane Smith')
  ]);
  eq('none: confidence', r.confidence, 'none');
  eq('none: proposes nothing', r.match, null);
}

// An invoice can only be claimed once, and agreement beats arrival.
{
  const blob = mail('Cameron Adams', '316.40') + '\n' + mail('Cathryn Cranston', '316.40');
  const rows = matchDeposits(parseDeposits(blob), [inv(111, 316.4, 'Cathy Cranston')]);
  const cranston = rows.find(r => /Cranston/i.test(r.name));
  const adams = rows.find(r => /Adams/i.test(r.name));
  ok('the closer name takes the contested invoice', cranston.match?.id === 111);
  ok('the stranger gets nothing', adams.match === null);
}

// A shared surname is not an identity.
{
  ok('one word of two is not a name match', nameScore('Rob Tennant', 'Deborah Tennant') < 0.75);
  ok('a legal name still matches a familiar one', nameScore('SUSAN Wright', 'Sue wright') >= 0.99);
}

eq('AUTO_SAFE is the exact bucket and nothing else', AUTO_SAFE, 'exact');

// ─── 3 · depositForEmail: one Interac email, read where it lands ──────────
const isPaid = (i) => !!i.paid;
// Store-shaped invoices: the figure comes off grand/total, the name off the
// book (the resolver the deck passes), never off a field invented here.
const row = (id, grand, clientId, extra = {}) =>
  ({ id, num: id, date: '2026-08-01', clientId, grand, total: grand, paid: false, ...extra });
const BOOK = { 7: 'Cathy Cranston', 8: 'Jennifer Day', 9: 'Jane Smith' };
const nameFor = (i) => BOOK[i.clientId] || '';

const interac = (who, amount) => ({
  id: 'em1',
  subject: `INTERAC e-Transfer: ${who} sent you money`,
  bodyText: mail(who, amount),
  snippet: `${who} sent you $${amount}`
});

{
  const d = depositForEmail(interac('Cathy Cranston', '316.40'),
    [row(111, 316.4, 7), row(112, 259.9, 8)], isPaid, nameFor);
  ok('an Interac email finds its invoice', !!d && d.match?.id === 111);
  eq('  ...at the auto-safe confidence', d.confidence, AUTO_SAFE);
}
{
  const d = depositForEmail(
    { id: 'em2', subject: 'Windows before the party?', bodyText: 'Any chance you could do the windows friday?' },
    [row(111, 316.4, 7)], isPaid, nameFor);
  eq('ordinary mail is not a deposit', d, null);
}
{
  const d = depositForEmail(interac('Cathy Cranston', '316.40'),
    [row(111, 316.4, 7, { paid: true })], isPaid, nameFor);
  eq('an invoice already paid is never proposed', d, null);
}
{
  const d = depositForEmail(interac('Cathy Cranston', '316.40'), [], isPaid, nameFor);
  eq('no open invoices means no proposal', d, null);
}
{
  const d = depositForEmail(interac('Nobody Here', '12.34'), [row(111, 316.4, 7)], isPaid, nameFor);
  eq('a deposit for uninvoiced work stays silent', d, null);
}
{
  const d = depositForEmail(interac('Jane Smith', '99.99'),
    [row(140, 200, 9), row(141, 300, 9)], isPaid, nameFor);
  ok('an ambiguous sender still surfaces, with no invoice claimed',
     !!d && d.confidence === 'multiple' && d.match === null);
}
{
  // Without the book resolver the row's own stamped name is all there is —
  // still a match, just one a human has to glance at.
  const d = depositForEmail(interac('Cathy Cranston', '316.40'), [row(111, 316.4, 7)], isPaid);
  eq('no resolver downgrades exact to amount', d?.confidence, 'amount');
}
eq('no email is no deposit', depositForEmail(null, [], isPaid), null);

// ─── 4 · the module is wired, not admired ─────────────────────────────────
{
  const deck = readFileSync(resolve(SRC, 'lib/comms/EmailDeck.svelte'), 'utf8');
  ok('the email hub imports depositForEmail', /depositForEmail/.test(deck));
  ok('the hub applies only the auto-safe bucket', /AUTO_SAFE/.test(deck));
  const invoices = readFileSync(resolve(SRC, 'routes/Invoices.svelte'), 'utf8');
  ok('the invoices sheet still drives the pasted-blob path', /matchDeposits/.test(invoices));
}

// ─── 5 · Interac's current subject wording ────────────────────────────────
{
  const blob = "Interac e-Transfer: You've received $587.60 from DEBORAH S TENNANT and it has been automatically deposited.\n\nInterac e-Transfer: You've received $248.60 from THE CANADIAN COMIC BIN INC. and it has been automatically deposited.";
  const ds = parseDeposits(blob);
  eq('current wording: two deposits', ds.length, 2);
  eq('current wording: name read', ds[0]?.name, 'DEBORAH S TENNANT');
  eq('current wording: amount read', ds[0]?.amount, 587.6);
  eq('current wording: company name read', ds[1]?.name, 'THE CANADIAN COMIC BIN INC');
}

if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  x ' + f);
}
console.log(`\netransfer match: ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
