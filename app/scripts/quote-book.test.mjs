// An accepted quote books in one press.
//
//   node app/scripts/quote-book.test.mjs
//
// A customer said yes; the next thing is putting the work on the schedule. The
// accepted quote's main button is "Book the <job>" (its invoice is made when
// the job is done), and "Invoice first" is the side door for billing up front.
// A quote with nobody on it doesn't dead-end in "Link a client first": if the
// quote names who it's for, they become (or match) a client; if not, the
// picker opens right there and choosing someone carries on to the booking.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib');
const drill = fs.readFileSync(path.join(LIB, 'QuoteDrill.svelte'), 'utf8');
const sched = fs.readFileSync(path.join(LIB, 'QuickScheduleModal.svelte'), 'utf8');
const job   = fs.readFileSync(path.join(LIB, 'JobDrill.svelte'), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

ok(/variant=\{q\.convertedJobId != null \? 'secondary' : 'primary'\} size="md" onclick=\{bookFirstClean\}/.test(drill), 'booking is the main button until a job exists');
ok(/`Book the \$\{jobNoun\(\)\}`/.test(drill), 'it says "Book the <job>" in the trade\'s word');
ok(/<Button variant="secondary" size="md" loading=\{busy === 'convert'\} onclick=\{convertToInvoice\}>/.test(drill), 'invoicing up front is secondary');
ok(!/Link a client first/.test(drill), 'no dead-end "link a client first"');

const book = drill.slice(drill.indexOf('async function bookFirstClean()'), drill.indexOf('// ─── The cross-stamp'));
ok(/phoneMatches\(x\.phone, phone\)/.test(book), 'a named quote matches the client who already has that phone');
ok(/createClient\(\{\s*name:\s+q\.contactName/.test(book), '…else makes them a client from the quote');
ok(/book\.find\(x => String\(x\.name \|\| ''\)\.trim\(\)\.toLowerCase\(\) === named\)/.test(book), '…and with no phone, the client already in the book by that exact name (no duplicate)');
ok(/bookAfterLink = true;[\s\S]*clientPickerOpen = true;/.test(book), 'nobody named: the picker opens');
ok(/if \(bookAfterLink\) \{ bookAfterLink = false; bookFirstClean\(\); \}/.test(drill), 'picking someone carries on to the booking');
ok(/e\.key === 'Escape'\) \{ clientPickerOpen = false; clientPickerQuery = ''; bookAfterLink = false; \}/.test(drill) && /bookAfterLink = false; \}\}>Cancel/.test(drill), 'Escape and Cancel drop the carry-on');

ok(/service: \(q\.title && q\.title !== q\.service \? q\.title : ''\) \|\| soldServices\(\) \|\| q\.title \|\| q\.service/.test(book), 'the job is for what they bought (the accepted lines) — a typed title still wins, the service it opened under does not');
ok(/new Set\(activeQuoteItems\(q\?\.items, currentTier\)/.test(drill), '…each service named once, only the package and extras they took');

ok(/\{#if salesOptions\(\)\.length > 0\}\s*<div class="field">\s*<span class="field-label">Sold by/.test(sched), 'the schedule sheet only asks "sold by" when someone sells on commission');

// The ring closes even though the schedule sheet swaps the quote out for
// the new job mid-write: the quote id is captured before any await.
const link = drill.slice(drill.indexOf('async function linkBookedJobToQuote'), drill.indexOf('// Duplicate the current quote'));
ok(/const qid\s+= quoteId;/.test(link) && /updateQuote\(qid, \{ convertedJobId: jobId \}\)/.test(link), 'the booked job is stamped on the quote it came from');
const list = fs.readFileSync(path.join(LIB, '..', 'routes', 'Quotes.svelte'), 'utf8');
ok(/booked \{relativeDay\(booked\)\}/.test(list) && /not booked/.test(list), 'accepted quotes say "booked Fri" or "not booked" on the list');
ok(/jobDateByQuote\.get\(String\(quote\.id\)\)/.test(list), '…counting a job that points back at the quote');

// Sending a draft quote files it as Sent — texting from the phone, emailing,
// or copying its link, not only the in-app composer.
const mark = drill.slice(drill.indexOf('function markSentIfDraft'), drill.indexOf('function markSentIfDraft') + 300);
ok(/if \(String\(q\?\.status \|\| 'draft'\) !== 'draft'\) return;/.test(mark) && /setQuoteStatus\(quoteId, 'sent'\)/.test(mark), 'a draft moves to Sent when it goes out');
ok((drill.match(/markSentIfDraft\(\);/g) || []).length === 3, '…from copy link, email and phone text');

// The dashboard nudges a follow-up when the customer opened the quote over a
// day ago and hasn't answered (viewedAt comes from shareViewed).
{
  const dash = fs.readFileSync(path.join(LIB, '..', 'routes', 'Dashboard.svelte'), 'utf8');
  const o = dash.slice(dash.indexOf('const openedNoAnswer'), dash.indexOf('const openedNoAnswer') + 900);
  ok(/status \|\| ''\)\.toLowerCase\(\) !== 'viewed'/.test(o) && /now - seen > 86_400_000 && now - seen < 21 \* 86_400_000/.test(o), 'opened more than a day ago, not yet cold');
  ok(/\|\| stale\.has\(q\.num \?\? q\.id\)\) return false;/.test(o), '…never listed twice with "Quotes cold"');
  ok(/label: 'Opened — no answer'/.test(dash), 'the rail says so');
}

// The booked job's "Sold by": the business's own commission rate, not the
// 30%/40% the app was forked with; and no row at all when nobody sells.
ok(!/'online' \? 30 : 40/.test(job) && /salesPctFor\(saleAttr\.person, saleAttr\.channel\)/.test(job), "the job's commission line uses the business's own rate");
ok(/\{#if SALES_SEGMENTS\.length > 1 \|\| activeSegmentKey !== 'owner'\}\s*<dt>Sold by<\/dt>/.test(job), '…and is hidden when every sale is in-house');

console.log(`quote book: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
