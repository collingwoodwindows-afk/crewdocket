// format.js edges — the boundaries money.test.mjs does not walk.
//
// money.test.mjs owns the totals LADDER (invoiceTotals · subtotalOf ·
// invoiceDue · the pay chain) and discount.test.mjs owns the discount rule.
// Neither touches the coercion layer, and that layer is where the compliance
// exposure is: coerceUrl guards a value that ends up in an href AND in an
// outbound SMS body, coerceText guards what gets written into a customer-
// facing document, and toE164 decides what number Twilio actually dials.
//
// WHAT THIS SUITE EXISTS TO STOP
//   · a `javascript:` / `data:` URL surviving settings validation and being
//     texted to a customer as "leave us a review"
//   · a phone number that formats fine on screen and dials nothing
//   · the 56-of-109 invoices that carry no items array printing an itemised
//     bill that contradicts the amount they are told they owe
//   · a Firestore Timestamp reaching a `.slice(0, 10)` and tearing down the
//     drill that is rendering (the documented reason toDateString exists)
//
// Pure node, zero deps. Run: node v2/scripts/format-edges.test.mjs
import {
  coerceText, coerceUrl, formatPhone, toE164, invoiceDue, invoiceTotals, subtotalOf, normalizeInvoiceItems, invoiceFallbackLine, toDateString, daysSince, isoOffsetDays, relativeDay, todayISO, fmtTime, timeAgo, compactNum, HST_RATE, initials
} from '../src/lib/format.js';

let pass = 0, fail = 0;
const failures = [];
const sections = [];
function section(label) { sections.push(label); }

function ok(name, cond, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(name, got, want) {
  ok(name, got === want, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}
function near(name, got, want) {
  ok(name, Math.abs(Number(got) - Number(want)) < 0.005, `want ${want}, got ${got}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// 1 · coerceUrl — a protocol ALLOW-LIST, because this value gets texted
// ═══════════════════════════════════════════════════════════════════════════
// The review link lands in an href and in an SMS body. A blocklist would be a
// guessing game; the function keeps two protocols and refuses everything else.

section('coerceUrl');
eq('https survives',            coerceUrl('https://collingwoodwindowcleaning.ca'), 'https://collingwoodwindowcleaning.ca/');
eq('http survives',             coerceUrl('http://example.com/a'), 'http://example.com/a');
eq('a share.google review link round-trips', coerceUrl('https://share.google/AbCdEf123'), 'https://share.google/AbCdEf123');
eq('query and hash survive',    coerceUrl('https://a.com/b?x=1&y=2#z'), 'https://a.com/b?x=1&y=2#z');
eq('surrounding whitespace is trimmed', coerceUrl('  https://a.com/b  '), 'https://a.com/b');
eq('scheme case is normalised', coerceUrl('HTTPS://X.COM'), 'https://x.com/');
// The refusals. Each of these is a value that would otherwise be sent to a
// customer's phone as a tappable link.
eq('javascript: is refused',    coerceUrl('javascript:alert(1)'), null);
eq('javascript: with padding',  coerceUrl('  javascript:alert(1)  '), null);
eq('JAVASCRIPT: uppercased',    coerceUrl('JAVASCRIPT:alert(1)'), null);
eq('data: is refused',          coerceUrl('data:text/html,<script>x</script>'), null);
eq('file: is refused',          coerceUrl('file:///c:/windows'), null);
eq('ftp: is refused',           coerceUrl('ftp://example.com'), null);
eq('mailto: is refused',        coerceUrl('mailto:sam@example.com'), null);
eq('tel: is refused',           coerceUrl('tel:+17055550331'), null);
eq('a bare hostname is refused',      coerceUrl('example.com'), null);
eq('a protocol-relative URL is refused', coerceUrl('//example.com'), null);
eq('free text is refused',      coerceUrl('please leave us a review'), null);
eq('empty string is refused',   coerceUrl(''), null);
eq('whitespace only is refused', coerceUrl('   '), null);
eq('null is refused',           coerceUrl(null), null);
eq('undefined is refused',      coerceUrl(undefined), null);
eq('an object is refused',      coerceUrl({ href: 'https://a.com' }), null);
eq('an array is refused',       coerceUrl(['https://a.com']), null);
// Length ceiling — measured on the RAW trimmed string, before normalisation.
{
  const at500 = 'https://x.com/' + 'a'.repeat(486);
  const at501 = 'https://x.com/' + 'a'.repeat(487);
  eq('500 chars is the boundary', at500.length, 500);
  ok('500 chars survives', coerceUrl(at500) !== null);
  eq('501 chars is refused', coerceUrl(at501), null);
  eq('501 chars of padding still trims to a pass', coerceUrl('  ' + at500 + '  '), at500);
}

// ═══════════════════════════════════════════════════════════════════════════
// 2 · coerceText — single-line, trimmed, ≤ 200, or nothing
// ═══════════════════════════════════════════════════════════════════════════

section('coerceText');
eq('a normal string',           coerceText('Silverbrook Window Cleaning'), 'Silverbrook Window Cleaning');
eq('outer whitespace is trimmed', coerceText('   Sam   '), 'Sam');
eq('newlines collapse to a space', coerceText('line one\nline two'), 'line one line two');
eq('CRLF collapses to ONE space', coerceText('a\r\nb'), 'a b');
eq('a tab run collapses to one space', coerceText('a\t\t\tb'), 'a b');
eq('mixed whitespace runs collapse', coerceText('a\n\t\r\nb'), 'a b');
eq('leading newline is trimmed away', coerceText('\n\nSam\n\n'), 'Sam');
// Interior spaces are NOT collapsed — only \r \n \t are. Pinned because a
// caller reading "single-line" as "normalised" would be wrong.
eq('interior double spaces survive', coerceText('a  b'), 'a  b');
eq('empty string is nothing',   coerceText(''), null);
eq('whitespace only is nothing', coerceText('   '), null);
eq('newlines only are nothing', coerceText('\n\n'), null);
eq('null is nothing',           coerceText(null), null);
eq('undefined is nothing',      coerceText(undefined), null);
eq('an object is nothing',      coerceText({ toString: () => 'sneaky' }), null);
eq('an array is nothing',       coerceText(['a']), null);
// Non-object primitives are stringified rather than refused, so a numeric
// setting typed into a text field survives as its own text.
eq('a number becomes its text', coerceText(42), '42');
eq('zero becomes "0", not null', coerceText(0), '0');
eq('false becomes "false", not null', coerceText(false), 'false');
eq('true becomes "true"',       coerceText(true), 'true');
// Length ceiling, applied AFTER the collapse and trim.
eq('200 chars survives',        coerceText('a'.repeat(200))?.length, 200);
eq('201 chars is nothing',      coerceText('a'.repeat(201)), null);
eq('202 chars that trim to 200 survive', coerceText(' ' + 'a'.repeat(200) + ' ')?.length, 200);
eq('201 chars that trim to 201 are nothing', coerceText(' ' + 'a'.repeat(201) + ' '), null);

// ═══════════════════════════════════════════════════════════════════════════
// 3 · PHONE NUMBERS — what dials, and what only LOOKS right
// ═══════════════════════════════════════════════════════════════════════════
// toE164 is what Twilio receives. formatPhone is what a human reads. They
// tolerate different junk, and the gap between them is where a number that
// renders perfectly fails to send.

section('formatPhone');
eq('bare 10 digits',            formatPhone('7055550331'), '(705) 555-0331');
eq('already formatted',         formatPhone('(705) 555-0331'), '(705) 555-0331');
eq('dashed',                    formatPhone('705-555-0331'), '(705) 555-0331');
eq('dotted',                    formatPhone('705.555.0331'), '(705) 555-0331');
eq('spaced',                    formatPhone('705 555 0331'), '(705) 555-0331');
eq('E.164 in',                  formatPhone('+17055550331'), '(705) 555-0331');
eq('leading 1, no plus',        formatPhone('17055550331'), '(705) 555-0331');
eq('a Number, not a string',    formatPhone(7055550331), '(705) 555-0331');
eq('empty is empty',            formatPhone(''), '');
eq('null is empty',             formatPhone(null), '');
eq('undefined is empty',        formatPhone(undefined), '');
eq('zero is empty (falsy)',     formatPhone(0), '');
// Anything it cannot parse is returned VERBATIM rather than mangled — the
// crew sees what is actually stored, which is the only useful thing to show.
eq('an extension passes through', formatPhone('705 555 0331 ext 2'), '705 555 0331 ext 2');
eq('11 digits not starting with 1 pass through', formatPhone('27055550331'), '27055550331');
eq('too short passes through',  formatPhone('12345'), '12345');
eq('free text passes through',  formatPhone('no phone on file'), 'no phone on file');

section('toE164');
eq('bare 10 digits get +1',     toE164('7055550331'), '+17055550331');
eq('formatted 10 digits',       toE164('(705) 555-0331'), '+17055550331');
eq('11 digits leading 1',       toE164('17055550331'), '+17055550331');
eq('already E.164',             toE164('+1 705 555 0331'), '+17055550331');
eq('a Number, not a string',    toE164(7055550331), '+17055550331');
eq('empty is empty',            toE164(''), '');
eq('null is empty',             toE164(null), '');
eq('undefined is empty',        toE164(undefined), '');
eq('letters alone are empty',   toE164('no phone on file'), '');
// DOCUMENTED PASS-THROUGH, pinned because it is the sharp edge: anything that
// is not 10 digits or 11-with-a-1 gets a bare `+` and is handed to the sender
// as if it were valid. An extension typed into the phone field becomes an
// 11-digit number that is not a phone number.
eq('an extension silently becomes 11 digits', toE164('705 555 0331 ext 2'), '+70555503312');
eq('a UK number passes through', toE164('441234567890'), '+441234567890');
eq('three digits pass through', toE164('123'), '+123');
// The pair must agree on every number the app can actually dial.
{
  const dialable = ['7055550331', '(705) 555-0331', '705-555-0331', '+17055550331', '17055550331'];
  for (const p of dialable) {
    eq(`round trip: ${p}`, formatPhone(toE164(p)), formatPhone(p));
    eq(`E.164 is stable: ${p}`, toE164(toE164(p)), toE164(p));
  }
  // …and where they disagree, the display side is the honest one.
  ok('formatPhone refuses what toE164 accepts (the extension case)',
     formatPhone('705 555 0331 ext 2') === '705 555 0331 ext 2' && toE164('705 555 0331 ext 2') === '+70555503312');
}

// ═══════════════════════════════════════════════════════════════════════════
// 4 · THE 56 LEGACY INVOICES — no items array, just `service` + `total`
// ═══════════════════════════════════════════════════════════════════════════
// 56 of 109 real invoices are this shape. The customer sees a line-item table
// built from invoiceFallbackLine and a headline built from invoiceDue; if the
// two disagree the bill fails its own arithmetic, which is the "where did that
// number come from?" call Sam has to field.

section('legacy invoice rows');
{
  const legacy = { num: 118, service: 'Window cleaning — exterior', total: 452.5, status: 'sent' };
  eq('no items array at all',      normalizeInvoiceItems(legacy), null);
  eq('no items, no lines, no lineItems', normalizeInvoiceItems({ total: 100 }), null);
  eq('an EMPTY items array is also nothing', normalizeInvoiceItems({ items: [], total: 100 }), null);
  const fb = invoiceFallbackLine(legacy);
  eq('the fallback is one line',   fb.length, 1);
  eq('the fallback reads `service` first', fb[0].description, 'Window cleaning — exterior');
  near('the fallback carries the whole total', subtotalOf(fb), 452.5);
  // The description ladder: service, then notes, then a generic.
  eq('notes fill in when service is missing',
     invoiceFallbackLine({ notes: 'Gutter clear-out', total: 300 })[0].description, 'Gutter clear-out');
  eq('service beats notes',
     invoiceFallbackLine({ service: 'Windows', notes: 'Gutters', total: 300 })[0].description, 'Windows');
  eq('a bare invoice still gets a name',
     invoiceFallbackLine({ total: 300 })[0].description, 'Service');
  near('a $0 invoice falls back to a $0 line', subtotalOf(invoiceFallbackLine({ total: 0 })), 0);
  near('a missing total is $0', subtotalOf(invoiceFallbackLine({})), 0);

  // KNOWN SEAM, pinned rather than asserted away. invoiceDue grosses a legacy
  // total up in ONE multiplication (total × 1.13); invoiceTotals rounds the
  // tax to cents FIRST and then adds. On ~14% of quarter-dollar totals those
  // two land a penny apart. $452.50 is one of them.
  near('read side: invoiceDue grosses up in one step', invoiceDue(legacy), 511.32);
  near('write side: invoiceTotals rounds tax first',  invoiceTotals(452.5).grand, 511.33);
  // The invariant that must hold no matter which way that is resolved: the two
  // sides may round differently, they may never DISAGREE about the money.
  {
    let worst = 0, worstAt = null;
    for (let cents = 0; cents <= 500000; cents += 25) {
      const total = cents / 100;
      const d = Math.abs(invoiceDue({ total }) - invoiceTotals(total).grand);
      if (d > worst) { worst = d; worstAt = total; }
    }
    ok('read and write sides never differ by more than a cent, $0 → $5,000',
       worst <= 0.0100001, `worst ${worst} at $${worstAt}`);
  }
  // A stamped invoice has no seam at all — this is why the write side stamps.
  {
    const t = invoiceTotals(452.5);
    near('a stamped row reads back its own grand', invoiceDue({ ...t }), t.grand);
    near('…and is immune to a changed rate', invoiceDue({ ...t }, 0.05), t.grand);
  }
}

section('invoiceDue coercion');
eq('a missing invoice is $0',       invoiceDue(undefined), 0);
near('a string total still grosses up', invoiceDue({ total: '400' }), 452);
near('a string grand is honoured',  invoiceDue({ grand: '423.75' }), 423.75);
near('a negative grand falls through to total', invoiceDue({ total: 400, grand: -5 }), 452);
near('a NaN grand falls through',   invoiceDue({ total: 400, grand: 'n/a' }), 452);
near('a NaN total is $0',           invoiceDue({ total: 'n/a' }), 0);
near('a NaN rate falls back to 13%', invoiceDue({ total: 400 }, NaN), 452);
near('a string rate is honoured',   invoiceDue({ total: 400 }, '0.05'), 420);
near('rate 0 means no tax',         invoiceDue({ total: 400 }, 0), 400);
// SHARP EDGE, pinned. `Number(null)` is 0 and 0 is finite, so a caller that
// passes an unresolved settings value — `invoiceDue(inv, settings?.hstRate)`
// where the setting is null — silently bills the customer with NO tax rather
// than falling back to the compiled 13%. undefined is safe (it takes the
// default parameter); null is not.
near('undefined rate takes the compiled default', invoiceDue({ total: 400 }, undefined), 452);
near('a NULL rate silently zeroes the tax',       invoiceDue({ total: 400 }, null), 400);
near('HST_RATE is still 13%',       HST_RATE, 0.13);

// ═══════════════════════════════════════════════════════════════════════════
// 5 · normalizeInvoiceItems — the row SHAPE contract
// ═══════════════════════════════════════════════════════════════════════════
// money.test.mjs proves the normalizer does not change the money. This proves
// it does not change the SHAPE either: mintInvoiceShare spreads these rows
// straight into the world-readable customer document, so a stray key is a
// stray key on a public page.

section('normalizeInvoiceItems shape');
{
  const [row] = normalizeInvoiceItems({ items: [{ description: 'Exterior', qty: 1, rate: 400, amount: 400 }] });
  eq('a normal row has exactly five keys', Object.keys(row).join(','), 'description,qty,rate,amount,kind');
  eq('kind defaults to item', row.kind, 'item');
  ok('no percent key on a non-discount row', !('percent' in row));
}
{
  // A 10%-off row. `percent` is the flag that stops it being read as $10 flat;
  // the normalizer carries it and NOTHING else changes.
  const [row] = normalizeInvoiceItems({ items: [{ kind: 'discount', description: '10% off', percent: true, rate: 10, amount: 0 }] });
  eq('a percent discount keeps its flag', row.percent, true);
  eq('a percent discount keeps its kind', row.kind, 'discount');
  eq('percent is the last key',  Object.keys(row).join(','), 'description,qty,rate,amount,kind,percent');
  // Why it matters, demonstrated rather than asserted: strip the flag and the
  // same rows undercharge the discount by the difference between 10% and $10.
  const gross = [{ description: 'Deep clean', qty: 1, rate: 1200, amount: 1200 }];
  const { percent, ...stripped } = row;
  near('with the flag: 10% off $1,200', subtotalOf([...gross, row]), 1080);
  near('without it: read as $10 off',   subtotalOf([...gross, stripped]), 1190);
}
{
  // Source precedence: items, then lines, then lineItems. An empty array does
  // not win — the legacy `lines` behind it does.
  const fromLines = normalizeInvoiceItems({ items: [], lines: [{ desc: 'Legacy', qty: 2, price: 7.5 }] });
  eq('an empty items array falls through to lines', fromLines[0].description, 'Legacy');
  near('legacy price becomes rate', fromLines[0].rate, 7.5);
  near('legacy qty × price becomes amount', fromLines[0].amount, 15);
  const fromLineItems = normalizeInvoiceItems({ lineItems: [{ name: 'Third shape', qty: 1, unit: 30 }] });
  eq('lineItems is read as a last resort', fromLineItems[0].description, 'Third shape');
  near('`unit` is a rate spelling too', fromLineItems[0].rate, 30);
  eq('items beats lines',
     normalizeInvoiceItems({ items: [{ desc: 'A', qty: 1, price: 1 }], lines: [{ desc: 'B', qty: 1, price: 1 }] })[0].description, 'A');
}
{
  // The description ladder and the blank-row filter.
  eq('label fills in',  normalizeInvoiceItems({ items: [{ label: 'L', qty: 1, rate: 5 }] })[0].description, 'L');
  eq('name fills in',   normalizeInvoiceItems({ items: [{ name: 'N', qty: 1, rate: 5 }] })[0].description, 'N');
  eq('desc beats label', normalizeInvoiceItems({ items: [{ desc: 'D', label: 'L', qty: 1, rate: 5 }] })[0].description, 'D');
  eq('a row with no text and no money is dropped', normalizeInvoiceItems({ items: [{ qty: 1, rate: 0, amount: 0 }] }), null);
  eq('a $0 row WITH text survives (commercial scope notes)',
     normalizeInvoiceItems({ items: [{ description: 'Scope: 3 storeys, no ladders', qty: 1, rate: 0 }] }).length, 1);
  eq('one blank row among real ones is dropped',
     normalizeInvoiceItems({ items: [{ description: 'Real', qty: 1, rate: 100 }, { qty: 1, rate: 0 }] }).length, 1);
}
{
  // Derived fields. A row with an amount but no rate gets a rate back, and it
  // is rounded to cents — the amount, which is the money, is not re-derived.
  const [row] = normalizeInvoiceItems({ items: [{ desc: 'Split three ways', qty: 3, amount: 100 }] });
  near('rate is back-derived from amount ÷ qty', row.rate, 33.33);
  near('amount is preserved exactly', row.amount, 100);
  near('the money is unchanged by normalisation', subtotalOf([{ desc: 'Split three ways', qty: 3, amount: 100 }]), subtotalOf([row]));
  // …and the reverse: qty × rate when only a rate is stamped.
  const [r2] = normalizeInvoiceItems({ items: [{ description: 'Screens', qty: 10, rate: 8 }] });
  near('amount is derived from qty × rate', r2.amount, 80);
  // qty defaults to 1, never to 0 — a 0 would erase the line.
  eq('a missing qty defaults to 1', normalizeInvoiceItems({ items: [{ description: 'x', rate: 40 }] })[0].qty, 1);
  eq('qty 0 is coerced to 1',       normalizeInvoiceItems({ items: [{ description: 'x', qty: 0, rate: 40 }] })[0].qty, 1);
}
eq('a null invoice normalizes to null', normalizeInvoiceItems(null), null);
eq('undefined normalizes to null',      normalizeInvoiceItems(undefined), null);

// ═══════════════════════════════════════════════════════════════════════════
// 6 · DATE COERCION — the shapes that used to tear down a rendering drill
// ═══════════════════════════════════════════════════════════════════════════
// Legacy data stores paidAt / lastEditedAt as either a string or a Firestore
// Timestamp. `.slice(0, 10)` on a Timestamp throws a TypeError, which is why
// toDateString exists. Every one of these shapes is in the real doc.
// UTC-noon anchors keep the assertions timezone-independent.

section('toDateString');
eq('an ISO date',               toDateString('2026-08-02'), '2026-08-02');
eq('a full ISO timestamp',      toDateString('2026-08-02T23:59:59Z'), '2026-08-02');
eq('a Date',                    toDateString(new Date(Date.UTC(2026, 7, 2, 12))), '2026-08-02');
eq('a Timestamp with toDate()', toDateString({ toDate: () => new Date(Date.UTC(2026, 7, 2, 12)) }), '2026-08-02');
eq('a Timestamp with toMillis()', toDateString({ toMillis: () => Date.UTC(2026, 7, 2, 12) }), '2026-08-02');
eq('a Timestamp with .seconds', toDateString({ seconds: Date.UTC(2026, 7, 2, 12) / 1000 }), '2026-08-02');
eq('toDate() wins over seconds',
   toDateString({ toDate: () => new Date(Date.UTC(2026, 7, 2, 12)), seconds: 0 }), '2026-08-02');
eq('empty string is empty',     toDateString(''), '');
eq('null is empty',             toDateString(null), '');
eq('undefined is empty',        toDateString(undefined), '');
eq('a number is empty',         toDateString(1754140800), '');
eq('an unrecognised object is empty', toDateString({ when: 'yesterday' }), '');
eq('today round-trips',         toDateString(todayISO()), todayISO());

section('daysSince');
// Aging and expiry both count in CALENDAR days, so these are anchored off
// today rather than off a literal — the answer must be the same at 9am and at
// 11pm, and the same in July as in January.
eq('today is 0',                daysSince(todayISO()), 0);
eq('yesterday is 1',            daysSince(isoOffsetDays(todayISO(), -1)), 1);
eq('a week ago is 7',           daysSince(isoOffsetDays(todayISO(), -7)), 7);
eq('90 days ago is 90',         daysSince(isoOffsetDays(todayISO(), -90)), 90);
eq('a year ago is 365',         daysSince(isoOffsetDays(todayISO(), -365)), 365);
eq('the future is negative (quote expiry)', daysSince(isoOffsetDays(todayISO(), 14)), -14);
// Infinity, not null, is the no-history sentinel — call sites compare with
// `age >= 7` and a null would read as 0, i.e. "touched today".
eq('missing input is Infinity',   daysSince(null), Infinity);
eq('empty string is Infinity',    daysSince(''), Infinity);
eq('undefined is Infinity',       daysSince(undefined), Infinity);
eq('unparseable is Infinity',     daysSince('not a date'), Infinity);
eq('an unrecognised object is Infinity', daysSince({ when: 'ages ago' }), Infinity);
ok('a stale-lead threshold reads correctly on no history', daysSince(null) >= 7);
eq('a Date works',              daysSince(new Date(Date.now() - 3 * 86400000)), 3);
eq('a Timestamp with toMillis works', daysSince({ toMillis: () => Date.now() - 3 * 86400000 }), 3);
eq('a Timestamp with .seconds works', daysSince({ seconds: (Date.now() - 3 * 86400000) / 1000 }), 3);

section('isoOffsetDays');
// Noon-anchored, so a DST boundary cannot shave or add a day.
eq('spring-forward boundary',   isoOffsetDays('2026-03-07', 1), '2026-03-08');
eq('fall-back boundary',        isoOffsetDays('2026-10-31', 1), '2026-11-01');
eq('year rollover',             isoOffsetDays('2026-12-31', 1), '2027-01-01');
eq('year rollback',             isoOffsetDays('2026-01-01', -1), '2025-12-31');
eq('leap day',                  isoOffsetDays('2024-02-28', 1), '2024-02-29');
eq('non-leap February',         isoOffsetDays('2026-02-28', 1), '2026-03-01');
eq('zero offset is identity',   isoOffsetDays('2026-08-02', 0), '2026-08-02');
eq('a full ISO timestamp is truncated first', isoOffsetDays('2026-08-02T23:59:59Z', 1), '2026-08-03');
eq('a missing offset is zero',  isoOffsetDays('2026-08-02'), '2026-08-02');
eq('a missing date means today', isoOffsetDays(null, 0), todayISO());
eq('+30 then -30 is a round trip', isoOffsetDays(isoOffsetDays('2026-08-02', 30), -30), '2026-08-02');
eq('a 365-day quote-expiry walk lands right', isoOffsetDays('2026-08-02', 365), '2027-08-02');

section('relativeDay');
eq('today',                     relativeDay(todayISO()), 'Today');
eq('tomorrow',                  relativeDay(isoOffsetDays(todayISO(), 1)), 'Tomorrow');
eq('yesterday',                 relativeDay(isoOffsetDays(todayISO(), -1)), 'Yesterday');
eq('nothing is empty',          relativeDay(null), '');
eq('unparseable is empty',      relativeDay('not a date'), '');
ok('2–6 days out is a bare weekday',
   /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/.test(relativeDay(isoOffsetDays(todayISO(), 3))),
   relativeDay(isoOffsetDays(todayISO(), 3)));
ok('a week out carries a date',
   /\d/.test(relativeDay(isoOffsetDays(todayISO(), 10))), relativeDay(isoOffsetDays(todayISO(), 10)));
ok('the past never says "Tomorrow"',
   relativeDay(isoOffsetDays(todayISO(), -3)) !== 'Tomorrow');
ok('a date in another year names its year',
   relativeDay(isoOffsetDays(todayISO(), -400)).includes(String(new Date().getFullYear() - 1)) ||
   relativeDay(isoOffsetDays(todayISO(), -400)).includes(String(new Date().getFullYear() - 2)),
   relativeDay(isoOffsetDays(todayISO(), -400)));
{
  // A date earlier this year, far enough back to skip the near-day words.
  const y = new Date().getFullYear();
  const early = new Date().getMonth() >= 2 ? `${y}-01-15` : `${y}-12-20`;
  ok("this year's dates stay short", !/\d{4}/.test(relativeDay(early)), relativeDay(early));
}

section('fmtTime');
eq('morning',                   fmtTime('09:00'), '9am');
eq('morning with minutes',      fmtTime('09:30'), '9:30am');
eq('noon',                      fmtTime('12:00'), '12pm');
eq('afternoon',                 fmtTime('13:30'), '1:30pm');
eq('evening',                   fmtTime('18:00'), '6pm');
eq('midnight',                  fmtTime('00:15'), '12:15am');
eq('an hour with no minutes',   fmtTime('9'), '9am');
eq('empty is empty',            fmtTime(''), '');
eq('null is empty',             fmtTime(null), '');

section('timeAgo');
eq('seconds ago',               timeAgo(new Date(Date.now() - 10_000).toISOString()), 'just now');
// The ladder rounds rather than floors, so "just now" ends at 30 seconds.
eq('30 seconds is already a minute', timeAgo(new Date(Date.now() - 30_000).toISOString()), '1 min ago');
eq('minutes ago',               timeAgo(new Date(Date.now() - 5 * 60_000).toISOString()), '5 min ago');
eq('hours ago',                 timeAgo(new Date(Date.now() - 3 * 3_600_000).toISOString()), '3 hours ago');
eq('an hour ago',               timeAgo(new Date(Date.now() - 3_600_000).toISOString()), 'an hour ago');
eq('days ago',                  timeAgo(new Date(Date.now() - 2 * 86_400_000).toISOString()), '2 days ago');
eq('yesterday',                 timeAgo(new Date(Date.now() - 86_400_000).toISOString()), 'yesterday');
eq('weeks ago',                 timeAgo(new Date(Date.now() - 10 * 86_400_000).toISOString()), 'a week ago');
eq('months ago',                timeAgo(new Date(Date.now() - 45 * 86_400_000).toISOString()), '2 months ago');
eq('a Date works',              timeAgo(new Date(Date.now() - 5 * 60_000)), '5 min ago');
eq('a ticking clock',           timeAgo(1_000_000, 1_000_000 + 2 * 3_600_000), '2 hours ago');
eq('a Timestamp works',         timeAgo({ toMillis: () => Date.now() - 5 * 60_000 }), '5 min ago');
eq('nothing is empty',          timeAgo(null), '');
eq('unparseable is empty',      timeAgo('never'), '');

// ═══════════════════════════════════════════════════════════════════════════
// 7 · compactNum — money on a dashboard tile
// ═══════════════════════════════════════════════════════════════════════════
// Under $1,000 it prints in full; at and above it switches to thousands, and
// the decimal is dropped only once the figure reaches five digits.

section('compactNum');
eq('under a thousand is exact',  compactNum(999), '999');
eq('a thousand exactly',         compactNum(1000), '1.0k');
eq('one decimal below 10k',      compactNum(1500), '1.5k');
eq('rounding up at the boundary', compactNum(9999), '10.0k');
eq('no decimal at 10k',          compactNum(10000), '10k');
eq('six figures',                compactNum(112340), '112k');
eq('millions get an M',          compactNum(6301260), '6.3M');
eq('no decimal at 10M',          compactNum(12500000), '13M');
eq('999,999 rounds up to 1.0M, not 1000k', compactNum(999999), '1.0M');
eq('zero',                       compactNum(0), '0');
eq('a string number',            compactNum('1500'), '1.5k');
eq('junk is zero',               compactNum('n/a'), '0');
eq('null is zero',               compactNum(null), '0');
eq('undefined is zero',          compactNum(undefined), '0');
// Negative figures — a refund column, an owner draw. The magnitude decides the
// unit; the sign is carried through.
eq('a negative thousand',        compactNum(-2500), '-2.5k');
eq('a small negative is exact',  compactNum(-250), '-250');
// KNOWN ASYMMETRY, pinned: the ≥10k decimal drop tests the SIGNED value, not
// the magnitude, so -50,000 keeps a decimal where +50,000 does not.
eq('positive 50k drops the decimal', compactNum(50000), '50k');
eq('negative 50k keeps it',          compactNum(-50000), '-50.0k');

section('initials');
eq('two words',                   initials('Ann Field'), 'AF');
eq('one word',                    initials('Priya'), 'P');
eq('empty is ?',                  initials(''), '?');
// An emoji first letter is one code point but two UTF-16 units; half of it is
// a lone surrogate that renders broken and breaks encodeURIComponent().
eq('an emoji name keeps the whole emoji', initials('🌲 Pine Ridge'), '🌲P');
ok('an emoji initial can be URL-encoded', (() => { try { encodeURIComponent(initials('🏠 Home')); return true; } catch { return false; } })());

// ─── report ────────────────────────────────────────────────────────────────
if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\nformat edges: ${pass} passed, ${fail} failed  (${sections.length} sections)\n`);
process.exit(fail ? 1 : 0);
