// Invoice pairing + quote undo — the two places where the store loses real
// money, and the one place where it lies about having lost it.
//
// Companion suites:
//   money.test.mjs      — the pure math (what a customer is charged, what a
//                         cleaner is paid). It cannot see either bug here:
//                         both live in store.svelte.js, which no node process
//                         can import.
//   aliasing.test.mjs   — the leads/formspreeLeads array-name rule.
//   guard-idset.test.mjs — the extractor convention this file reuses.
//
// WHAT THIS SUITE EXISTS TO STOP
// ------------------------------
// 1 · A SECOND CLEAN THAT IS NEVER BILLED.
//     findInvoiceForJob resolves a job to its invoice down three rungs:
//       1. i.jobId === job.id                        exact link
//       2. shared quoteId, invoice unclaimed         exact key
//       3. clientId + date + total, invoice unclaimed  triangulation
//     Rung 3 shipped WITHOUT the "unclaimed" half. Its three keys are
//     identical for two same-day, same-price cleans on one client — a
//     recurring customer with two properties, a duplex, a house plus its
//     garage suite. Job A mints invoice #118; job B triangulates INTO #118
//     and ensureInvoiceForJob restamps `jobId` onto it. One bill, two cleans,
//     and the second clean's money is gone. Every surface agrees it is fine:
//     the job says done, AR shows one invoice, nothing is flagged. Only a
//     hand-count of the month finds it.
//
// 2 · A DELETED QUOTE THAT THE TOAST SAYS IS BACK.
//     QuoteDrill's delete-undo wrote the snapshot into `cwc/data` via
//     patchData. Quotes live in `cwc/quotes`, reachable only through
//     patchQuotes. So the quote stayed deleted while the toast said
//     "Quote restored" — and the orphan write grew a phantom `quotes` array
//     on the fat doc, the one document with a 1 MiB ceiling that every write
//     in the business shares. The wipe guard could not see it either: it
//     measures `quotes` against cwc/data, where the array is absent, so
//     prevLen is 0 and a wipe scores as growth.
//
// HOW THIS IS TESTED, HONESTLY
// ----------------------------
// store.svelte.js is a runes module that imports firestore.js (which calls
// initializeApp at module eval) — importing it stands up a real Firebase app
// and then dies on `$state`. So §0 lifts the specific top-level declarations
// under test OUT of the source text and runs them in a `new Function` sandbox
// with their collaborators injected. That is not a re-implementation: the
// bytes executed below are the bytes on disk. The injected collaborators are
// the REAL ones wherever they are importable (invoiceTotals, documentHstRate)
// and fakes only where the dependency is Firestore itself.
//
// The fake patchQuotes deliberately runs each builder TWICE — once against a
// throwaway copy, once against the live doc — because the real one does
// exactly that (optimistic paint, then the transaction, which Firestore may
// itself re-run on contention). A builder that is not re-entrant passes a
// single-run harness and corrupts production.
//
// Pure node, zero deps. Run: node v2/scripts/invoice-pairing.test.mjs
import { readFileSync } from 'node:fs';
import { nextId } from '../src/lib/data/core.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { invoiceTotals } from '../src/lib/format.js';
import { documentHstRate, newDocumentTax } from '../src/lib/pay.js';

const HERE = dirname(fileURLToPath(import.meta.url));       // v2/scripts
const REPO = join(HERE, '..', '..');
const STORE_PATH = join(REPO, 'app', 'src', 'lib', 'store.svelte.js');
const DRILL_PATH = join(REPO, 'app', 'src', 'lib', 'QuoteDrill.svelte');

const storeSrc = readFileSync(STORE_PATH, 'utf8');
const drillSrc = readFileSync(DRILL_PATH, 'utf8');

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

// ═══════════════════════════════════════════════════════════════════════════
// 0 · THE EXTRACTOR
// ═══════════════════════════════════════════════════════════════════════════
// Same convention aliasing.test.mjs and guard-idset.test.mjs already rely on:
// every top-level function in store.svelte.js closes with `}` in column 0.
// Consts are read by balancing brackets from the `=` to the first `;` at
// depth zero.

function declOf(src, name) {
  const re = new RegExp(`^(?:export\\s+)?(?:async\\s+)?(function|const)\\s+${name}\\b`, 'm');
  const m = re.exec(src);
  if (!m) return null;
  const start = m.index;
  if (m[1] === 'function') {
    const end = src.indexOf('\n}', start);
    if (end < 0) return null;
    return { start, text: src.slice(start, end + 2).replace(/^export\s+/, '') };
  }
  let depth = 0;
  for (let i = src.indexOf('=', start); i >= 0 && i < src.length; i++) {
    const c = src[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ';' && depth === 0) return { start, text: src.slice(start, i + 1).replace(/^export\s+/, '') };
  }
  return null;
}

// Build a live module out of the named declarations, with `deps` in scope.
function sandbox(names, extra = {}) {
  const deps = { nextId, ...extra };
  const parts = [];
  for (const n of names) {
    const d = declOf(storeSrc, n);
    if (!d) throw new Error(`invoice-pairing.test: could not extract \`${n}\` from store.svelte.js`);
    parts.push(d.text);
  }
  const keys = Object.keys(deps);
  const body = `${parts.join('\n\n')}\nreturn { ${names.join(', ')} };`;
  return new Function(...keys, body)(...keys.map((k) => deps[k]));
}

section('extractor');
ok('findInvoiceForJob was found',   !!declOf(storeSrc, 'findInvoiceForJob'));
ok('invoiceIsUnclaimed was found',  !!declOf(storeSrc, 'invoiceIsUnclaimed'),
   'the one-to-one rule has no single home — the two fallback rungs can drift again');
ok('ensureInvoiceForJob was found', !!declOf(storeSrc, 'ensureInvoiceForJob'));
ok('deleteQuote was found',         !!declOf(storeSrc, 'deleteQuote'));
ok('restoreQuote was found',        !!declOf(storeSrc, 'restoreQuote'),
   'there is no undo path at all — QuoteDrill has nothing honest to call');

// ═══════════════════════════════════════════════════════════════════════════
// 1 · invoiceIsUnclaimed — the one-to-one rule
// ═══════════════════════════════════════════════════════════════════════════
// An invoice→job link is one-to-one. Rung 1 matches it exactly; rungs 2 and 3
// GUESS from weaker keys, and a guess may only ever adopt an invoice no job
// has claimed. Otherwise the guess does not find a bill — it steals one.

section('invoiceIsUnclaimed');
{
  const { invoiceIsUnclaimed } = sandbox(['invoiceIsUnclaimed']);
  eq('absent jobId is unclaimed',        invoiceIsUnclaimed({ id: 1 }), true);
  eq('null jobId is unclaimed',          invoiceIsUnclaimed({ jobId: null }), true);
  eq('undefined jobId is unclaimed',     invoiceIsUnclaimed({ jobId: undefined }), true);
  // Legacy rows wrote '' where v2 omits the field. Reading that as "claimed by
  // job number-nothing" would mint a needless second bill for exactly the rows
  // rung 3 exists to adopt.
  eq('empty-string jobId is unclaimed',  invoiceIsUnclaimed({ jobId: '' }), true);
  eq('a numeric jobId is CLAIMED',       invoiceIsUnclaimed({ jobId: 7 }), false);
  eq('a string jobId is CLAIMED',        invoiceIsUnclaimed({ jobId: '7' }), false);
  // Job 0 is not a real id in this app, but `== null` must not swallow it and
  // a falsy check would.
  eq('jobId 0 is CLAIMED, not falsy-unclaimed', invoiceIsUnclaimed({ jobId: 0 }), false);
  eq('a null invoice does not throw',    invoiceIsUnclaimed(null), true);
}

// ═══════════════════════════════════════════════════════════════════════════
// 2 · findInvoiceForJob — three rungs, one rule
// ═══════════════════════════════════════════════════════════════════════════

section('findInvoiceForJob');
{
  const { findInvoiceForJob } = sandbox(['invoiceIsUnclaimed', 'findInvoiceForJob']);

  // ── Rung 1: the exact link always wins, claimed or not. ────────────────
  {
    const invoices = [
      { id: 100, jobId: 9, clientId: 4, date: '2026-08-02', total: 375 },
      { id: 101, jobId: null, clientId: 4, date: '2026-08-02', total: 375 }
    ];
    const hit = findInvoiceForJob(invoices, { id: 9, clientId: 4, date: '2026-08-02', total: 375 });
    eq('rung 1 returns the linked invoice', hit?.id, 100);
  }

  // ── Rung 2: shared quote, only if the invoice is free. ─────────────────
  {
    const invoices = [{ id: 200, quoteId: 1013, jobId: null, clientId: 4, date: '2026-07-01', total: 960.5 }];
    const a = findInvoiceForJob(invoices, { id: 11, quoteId: 1013, clientId: 4, date: '2026-08-02', total: 500 });
    eq('rung 2 pairs a job with its quote-mate invoice', a?.id, 200);
  }
  {
    // A quote sells a recurring plan: two jobs descend from quote 1013 and the
    // invoice is already job 11's. Job 12 must NOT be handed it.
    const invoices = [{ id: 200, quoteId: 1013, jobId: 11, clientId: 4, date: '2026-07-01', total: 960.5 }];
    const b = findInvoiceForJob(invoices, { id: 12, quoteId: 1013, clientId: 4, date: '2026-08-09', total: 960.5 });
    eq('rung 2 refuses an invoice another job already owns', b, undefined);
  }

  // ── Rung 3: THE DEFECT. Legacy triangulation, unclaimed only. ──────────
  {
    const invoices = [{ id: 300, jobId: null, clientId: 4, date: '2026-08-02', total: 375 }];
    const hit = findInvoiceForJob(invoices, { id: 21, clientId: 4, date: '2026-08-02', total: 375 });
    eq('rung 3 still adopts a pre-link legacy invoice', hit?.id, 300,
       'the rung has been over-tightened — legacy jobs will mint duplicate bills');
  }
  {
    // The everyday shape: two properties for one client, same day, same price.
    // Job A already owns invoice #300. Job B triangulates identically.
    const invoices = [{ id: 300, jobId: 21, clientId: 4, date: '2026-08-02', total: 375 }];
    const hit = findInvoiceForJob(invoices, { id: 22, clientId: 4, date: '2026-08-02', total: 375 });
    eq('rung 3 refuses an invoice another job already owns', hit, undefined,
       'THE MONEY BUG: the second clean adopts the first clean\'s bill and is never billed');
  }
  {
    // Same, with a legacy '' jobId on the claimed invoice's neighbour — the
    // free one must still be found so real legacy data keeps working.
    const invoices = [
      { id: 300, jobId: 21, clientId: 4, date: '2026-08-02', total: 375 },
      { id: 301, jobId: '', clientId: 4, date: '2026-08-02', total: 375 }
    ];
    const hit = findInvoiceForJob(invoices, { id: 22, clientId: 4, date: '2026-08-02', total: 375 });
    eq('rung 3 skips the claimed row and takes the free one', hit?.id, 301);
  }
  {
    // Different client, same day and price — never a match on any rung.
    const invoices = [{ id: 300, jobId: null, clientId: 4, date: '2026-08-02', total: 375 }];
    const hit = findInvoiceForJob(invoices, { id: 23, clientId: 5, date: '2026-08-02', total: 375 });
    eq('rung 3 does not cross clients', hit, undefined);
  }
  eq('an empty invoice list is not an error',
     sandbox(['invoiceIsUnclaimed', 'findInvoiceForJob']).findInvoiceForJob(undefined, { id: 1, clientId: 1, date: 'x', total: 0 }),
     undefined);
}

// ═══════════════════════════════════════════════════════════════════════════
// 3 · ensureInvoiceForJob — TWO CLEANS MUST PRODUCE TWO BILLS
// ═══════════════════════════════════════════════════════════════════════════
// The end-to-end claim, run through the real function with the real tax math.

section('ensureInvoiceForJob (two same-day same-total jobs)');
{
  const env = sandbox(
    ['invoiceIsUnclaimed', 'findInvoiceForJob', 'nextInvoiceId', 'jobLine', 'ensureInvoiceForJob'],
    {
      computeInvoiceTotals: invoiceTotals,       // the REAL 13% ladder
      documentHstRate,                           // the REAL clamped resolver
      newDocumentTax,                            // the REAL new-document tax (no settings installed: 13%)
      defaultService: () => 'Window Cleaning',
      viewerName: () => 'test',
      todayISO: () => '2026-08-02'
    }
  );
  const { ensureInvoiceForJob } = env;

  // One client, one day, two properties, same price. This is a recurring
  // customer with a house and a rental — the everyday shape.
  const jobA = { id: 21, clientId: 4, date: '2026-08-02', total: 375, service: 'Exterior — house' };
  const jobB = { id: 22, clientId: 4, date: '2026-08-02', total: 375, service: 'Exterior — rental' };

  const raw = { invoices: [] };
  raw.invoices = ensureInvoiceForJob(raw, jobA, { paid: false });
  eq('first clean mints one invoice', raw.invoices.length, 1);
  eq('…linked to job A', raw.invoices[0].jobId, 21);

  raw.invoices = ensureInvoiceForJob(raw, jobB, { paid: false });
  eq('SECOND CLEAN IS BILLED — two jobs, two invoices', raw.invoices.length, 2,
     'the second clean adopted the first clean\'s invoice: $375 + HST never billed');

  const [invA, invB] = raw.invoices;
  eq('job A keeps its own invoice', invA.jobId, 21,
     'the second clean STOLE the first clean\'s bill by restamping jobId');
  eq('job B gets its own invoice',  invB.jobId, 22);
  ok('the two invoices have distinct ids', invA.id !== invB.id, `both ${invA.id}`);
  eq('job B is billed the full price', invB.total, 375);
  eq('…with its own HST',             invB.hst, 48.75);
  eq('…and its own grand',            invB.grand, 423.75);
  eq('job B\'s line item names ITS service', invB.items?.[0]?.description, 'Exterior — rental');
  // The money that used to vanish, stated as a sum.
  const billed = raw.invoices.reduce((s, i) => s + Number(i.grand), 0);
  eq('the day bills 2 × $423.75', Math.round(billed * 100) / 100, 847.5);

  // Idempotence: re-marking job A done must not mint a third invoice — the
  // exact link (rung 1) still resolves.
  raw.invoices = ensureInvoiceForJob(raw, jobA, { paid: true, payMethod: 'cash', cashCollector: 'Ben' });
  eq('re-running job A does not mint a third invoice', raw.invoices.length, 2);
  eq('…it marks job A\'s own invoice paid', raw.invoices.find(i => i.jobId === 21).paid, true);
  eq('…and job B\'s invoice is untouched',  raw.invoices.find(i => i.jobId === 22).paid, false,
     'marking one clean paid marked the other paid too');

  // An already-claimed invoice is never re-paired: a THIRD identical job on
  // the same day gets a third bill, not a hijack of either.
  const jobC = { id: 23, clientId: 4, date: '2026-08-02', total: 375, service: 'Exterior — garage' };
  raw.invoices = ensureInvoiceForJob(raw, jobC, { paid: false });
  eq('a third identical clean gets a third bill', raw.invoices.length, 3);
  eq('…and job A is still on its own invoice', raw.invoices.filter(i => i.jobId === 21).length, 1);
  eq('…and no invoice is shared', new Set(raw.invoices.map(i => i.jobId)).size, 3);

  // The rung-3 adoption path still works: a pre-link legacy invoice with no
  // jobId is claimed rather than duplicated.
  {
    const legacy = { invoices: [{ id: 500, clientId: 9, date: '2026-06-01', total: 200, hst: 26, grand: 226 }] };
    const jobL = { id: 30, clientId: 9, date: '2026-06-01', total: 200, service: 'Legacy' };
    legacy.invoices = ensureInvoiceForJob(legacy, jobL, { paid: false });
    eq('a legacy unlinked invoice is adopted, not duplicated', legacy.invoices.length, 1);
    eq('…and gains the job link', legacy.invoices[0].jobId, 30);
  }

  // A phantom commercial day-block must still never spawn a bill.
  {
    const comm = { invoices: [] };
    const out = ensureInvoiceForJob(comm, { id: '_comm_7_0_0', clientId: 4, date: '2026-08-02', total: 836 }, {});
    eq('a _comm_ phantom still mints nothing', out.length, 0);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 4 · deleteQuote / restoreQuote — THE UNDO MUST ACTUALLY RESTORE
// ═══════════════════════════════════════════════════════════════════════════
// Both run against a fake `patchQuotes` that owns an in-memory cwc/quotes doc
// and mirrors the real one's contract: the builder is run TWICE (optimistic
// paint, then the transaction), an empty patch commits nothing, and the patch
// is merged onto the doc.
//
// A cwc/data doc sits alongside it. Nothing in this section may touch it —
// that is the whole bug.

section('deleteQuote + restoreQuote');
{
  let dataDoc, quotesDoc, minted, builderRuns;

  function reset() {
    quotesDoc = {
      quotes: [
        { num: 1013, id: 1013, clientName: 'Blair', grand: 960.5, status: 'sent', shareId: 'quote_1013_k3n8', lines: [{ qty: 1, desc: 'Rooms', price: 850 }] },
        { num: 1014, id: 1014, clientName: 'Moretti', grand: 11470, status: 'draft' }
      ],
      nextQuoteNum: 1015
    };
    dataDoc = { jobs: [], invoices: [], clients: [] };
    minted = [];
    builderRuns = 0;
  }

  // The real patchQuotes runs the builder against the local raw doc first and
  // then again inside the transaction. Anything a builder captures must
  // survive that, and a second run must not double-apply.
  async function patchQuotes(makePatch) {
    builderRuns = 0;
    makePatch(JSON.parse(JSON.stringify(quotesDoc)));           // optimistic paint
    builderRuns++;
    const patch = makePatch(quotesDoc) || {};                   // the transaction
    builderRuns++;
    if (Object.keys(patch).length === 0) return;                // no-op: no commit
    quotesDoc = { ...quotesDoc, ...patch };
  }
  // patchData is the door this code must NEVER go through. If anything below
  // reaches for it, the suite fails loudly instead of silently passing.
  async function patchData() {
    throw new Error('patchData was called from a QUOTE write — that is the bug this suite exists to stop');
  }
  const mintQuoteShare = async (num) => { minted.push(num); };

  const { deleteQuote, restoreQuote } = sandbox(
    ['deleteQuote', 'restoreQuote'],
    { patchQuotes, patchData, mintQuoteShare, console: { warn() {} } }
  );

  // ── Delete returns the row it actually removed ─────────────────────────
  reset();
  const snap = await deleteQuote(1013);
  eq('the quote is gone from cwc/quotes', quotesDoc.quotes.length, 1);
  eq('…the surviving quote is the other one', quotesDoc.quotes[0].num, 1014);
  ok('delete returns the removed row', !!snap, 'nothing to hand an Undo — the button would be a lie again');
  eq('…and it is the right row', snap?.num, 1013);
  eq('…captured through both builder runs', builderRuns, 2);
  ok('…carrying its share token', snap?.shareId === 'quote_1013_k3n8',
     'a restore would orphan the link already in the customer\'s inbox');
  eq('the fat doc is untouched by the delete', 'quotes' in dataDoc, false);

  // ── Undo actually restores it, to cwc/quotes ──────────────────────────
  await restoreQuote(snap);
  eq('THE QUOTE IS BACK in cwc/quotes', quotesDoc.quotes.length, 2,
     'the toast said "Quote restored" and the quote is still gone');
  const back = quotesDoc.quotes.find(q => (q.id ?? q.num) === 1013);
  ok('…and it is findable by id-or-num', !!back);
  eq('…with its number intact',      back?.num, 1013);
  eq('…its status intact',           back?.status, 'sent');
  eq('…its money intact',            back?.grand, 960.5);
  eq('…its share token intact',      back?.shareId, 'quote_1013_k3n8',
     'the customer\'s existing link now resolves to a different doc');
  eq('…its legacy lines intact',     back?.lines?.[0]?.desc, 'Rooms');
  eq('the fat doc NEVER grew a quotes array', 'quotes' in dataDoc, false,
     'the phantom array on the 1 MiB-capped doc is back');
  eq('the customer share was re-minted', minted[0], 1013);

  // ── Idempotent: a double-tap must not mint a twin on the same number ──
  await restoreQuote(snap);
  eq('a second Undo writes nothing', quotesDoc.quotes.length, 2,
     'two quotes now share number 1013 — two customers, one number');

  // ── A snapshot for a row that came back on another device ────────────
  reset();
  const snap2 = await deleteQuote(1014);
  quotesDoc = { ...quotesDoc, quotes: [...quotesDoc.quotes, snap2] };   // another device restored it
  await restoreQuote(snap2);
  eq('a raced restore does not duplicate', quotesDoc.quotes.filter(q => (q.id ?? q.num) === 1014).length, 1);

  // ── Deleting something that isn't there returns null, not a fake undo ─
  reset();
  const none = await deleteQuote(9999);
  eq('an unknown id removes nothing', quotesDoc.quotes.length, 2);
  eq('…and offers no snapshot',       none, null,
     'QuoteDrill would show an Undo button with nothing behind it');

  // ── A junk snapshot throws instead of writing a junk row ─────────────
  reset();
  let threw = null;
  try { await restoreQuote(null); } catch (e) { threw = e; }
  ok('restoreQuote(null) throws', !!threw);
  eq('…and wrote nothing', quotesDoc.quotes.length, 2);
  threw = null;
  try { await restoreQuote({ clientName: 'no id' }); } catch (e) { threw = e; }
  ok('an idless snapshot throws', !!threw,
     'a row with no num would land in cwc/quotes unreachable by every reader');
  eq('…and wrote nothing', quotesDoc.quotes.length, 2);
}

// ═══════════════════════════════════════════════════════════════════════════
// 5 · SOURCE PINS — the wiring no node process can execute
// ═══════════════════════════════════════════════════════════════════════════
// QuoteDrill.svelte is a Svelte component; §4 graded the store functions it
// calls, not the call itself. These are SOURCE checks and are labelled as
// such: they catch the silent-regression class of edit, not behaviour.

section('source pins (QuoteDrill wiring)');
{
  const restoreSrc = declOf(storeSrc, 'restoreQuote')?.text || '';
  ok('restoreQuote goes through patchQuotes', /patchQuotes\(/.test(restoreSrc));
  ok('restoreQuote never touches patchData',  !/patchData\(/.test(restoreSrc),
     'the restore is writing to cwc/data again — the quote will not come back');

  const doDelete = /async function doDelete\(\)[\s\S]*?\n  \}/.exec(drillSrc)?.[0] || '';
  ok('QuoteDrill doDelete was found', doDelete.length > 0);
  ok('…it keeps the snapshot deleteQuote returns', /=\s*await deleteQuote\(/.test(doDelete),
     'nothing is captured, so there is nothing to restore');
  ok('…and its Undo calls restoreQuote',  /restoreQuote\(snapshot\)/.test(doDelete),
     'the Undo is not wired to the only path that can actually restore a quote');
  ok('…never patchData',                  !/patchData\(/.test(doDelete),
     'THE LYING UNDO IS BACK: this writes quotes into cwc/data');
  ok('…and offers the Undo as a toast action', /toast\.undo\(/.test(doDelete),
     'the delete no longer goes through the one Undo primitive, so its window, label and tone are its own again');
  ok('restoreQuote is imported into QuoteDrill',
     /import \{[^}]*\brestoreQuote\b[^}]*\} from '\.\/store\.svelte\.js'/.test(drillSrc));
  // The Undo must not claim success before the write resolves. Toaster awaits
  // the action and dismisses only on resolve, so the success toast has to sit
  // AFTER the await, and a failure has to be spoken rather than swallowed.
  const undoBody = /toast\.undo\([\s\S]*?\n      \}, \{ undoVerb/.exec(doDelete)?.[0] || '';
  ok('the Undo awaits the restore before saying "restored"',
     undoBody.indexOf('await restoreQuote') >= 0 &&
     undoBody.indexOf('await restoreQuote') < undoBody.indexOf("'Quote restored'"),
     'the toast congratulates the operator before the write has landed');
  ok('a failed Undo is spoken, not just logged',
     /actionFailed\('put the quote back', e\)/.test(undoBody) && /e\.toasted = true/.test(undoBody),
     'the restore failure is swallowed, or Toaster is left to say it a second time');
}

// ═══════════════════════════════════════════════════════════════════════════
// REPORT
// ═══════════════════════════════════════════════════════════════════════════
console.log(`\ninvoice-pairing.test.mjs — ${sections.length} sections`);
for (const s of sections) console.log(`  · ${s}`);
if (fail) {
  console.log(`\n${fail} FAILED:`);
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
