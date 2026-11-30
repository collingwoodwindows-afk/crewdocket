// ═══════════════════════════════════════════════════════════════════════════
// ONE NUMBER — what a client is worth, said once
// ═══════════════════════════════════════════════════════════════════════════
//
// THE BUG THIS SUITE EXISTS TO STOP COMING BACK
// ─────────────────────────────────────────────
// Two screens, one tap apart, printed the same word over different money.
//
//   ContextRail (Comms)   "Lifetime"  = every job, any status, cancelled
//                                       work included
//   ClientDrill           "lifetime"  = done jobs, marked paid — money that
//                                       actually arrived
//
// The button that opens the second one sits DIRECTLY UNDER the first, so the
// number changed when you tapped it and nothing in the app said why. The
// rail's figure was always the larger, by exactly the scheduled + unpaid +
// cancelled work. "Jobs" had the same split: all jobs on the rail, completed
// cleans in the drill.
//
// The codebase already had the answer to this class of bug: format.js's
// quoteValue(), written after ten surfaces disagreed about what a quote was
// worth. The fix is not to edit two expressions until they agree — they
// agreed on the day they were written last time too — it is to delete both
// and leave ONE, then have every surface call it.
//
// So: clientLedger() in format.js. This suite holds it, and holds the two
// screens to it.
//
// WHY THE TESTS ARE INJECTED, AND WHY THAT MATTERS HERE
// ─────────────────────────────────────────────────────
// isJobDone / isJobPaid are the tolerant truth-tests in pay.js (status OR
// completedAt; payStatus OR paid OR paidAt — legacy rows write all three
// shapes). format.js IMPORTS NOTHING, deliberately: pay.js imports format.js,
// and so does the public customer-document chunk, which must never pull the
// crew-pay tables in behind it. If clientLedger reached for pay.js it would
// invert that dependency and ship cleaner percentages to a customer's phone.
// The two rules therefore arrive as arguments — the same move campaignsForPhone
// makes with sidAt — and §5 below fails if anyone adds an import to format.js.
//
// WHAT IT DOES
// ────────────
//   PURE     — clientLedger driven with the REAL pay.js predicates over
//              fixtures shaped like Sam's book: legacy status strings, three
//              different paid shapes, cancelled work, undated rows, string
//              totals.
//   THE GAP  — the old rail expression and the old drill expression computed
//              against one fixture, so the contradiction is a number in the
//              output rather than a claim in a comment.
//   WIRING   — both component sources read off disk: each must CALL the
//              shared function and must not rebuild the reduce, and each must
//              SAY WHICH FIGURE IT IS SHOWING.
//   REACH    — the rail's Call/Text pair on a number the carrier refused.
//   CREDIT   — a reply after a blast is credited to ONE campaign.
//
// Pure node, zero deps. Run: node v2/scripts/one-number.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clientLedger } from '../src/lib/format.js';
import { isJobDone, isJobPaid } from '../src/lib/pay.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V2 = path.join(HERE, '..');
const src = (rel) => fs.readFileSync(path.join(V2, rel), 'utf8');

let pass = 0;
const failures = [];
const sections = [];
function section(label) { sections.push(label); }
// Returns the verdict, so a pass that cannot continue past a failed
// precondition can bail on it (`if (!ok(...)) return;`) instead of piling
// twenty confusing failures on top of one real one.
function ok(name, cond, detail = '') {
  if (cond) { pass++; return true; }
  failures.push(name + (detail ? ' — ' + detail : ''));
  return false;
}
function eq(name, got, want) {
  ok(name, got === want, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

// COMMENTS ARE NOT CODE. Both files are heavily commented and both comments
// NAME the expression that must no longer be executed ("this rail's Lifetime
// was ctxAllJobs.reduce(+j.total)"). A ban asserted against raw source would
// fire on its own explanation, so every ban below runs against a stripped
// view — and every "the file states the rule" check is explicit about which
// view it is reading.
function stripComments(s) {
  return s
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}
const count = (hay, needle) => hay.split(needle).length - 1;

// ═══════════════════════════════════════════════════════════════════════════
// 1 · THE LEDGER — every figure, named
// ═══════════════════════════════════════════════════════════════════════════
// The fixture is the shape of the contradiction: two visits done and paid,
// one still on the calendar, one cancelled after it was booked. The rail used
// to print $1,980 and the drill $580 for this client, on two screens one tap
// apart, both labelled "lifetime".
section('the ledger');

const BOOK = [
  { id: 1, date: '2026-03-04', total: 280, status: 'done',      payStatus: 'paid' },
  { id: 2, date: '2026-05-19', total: 300, status: 'completed', paid: true },
  { id: 3, date: '2026-09-02', total: 1000, status: 'scheduled', payStatus: 'unpaid' },
  { id: 4, date: '2026-06-11', total: 400, status: 'cancelled' }
];
const L = clientLedger(BOOK, isJobDone, isJobPaid);

eq('booked counts every job on the books, any status', L.booked, 1980);
eq('collected counts only done work that was paid for', L.collected, 580);
eq('the gap is exactly the scheduled + cancelled + unpaid work', L.gap, 1400);
eq('jobs counts every row', L.jobs, 4);
eq('cleans counts done work only', L.cleans, 2);
eq('paidJobs holds the rows that were summed', L.paidJobs.length, 2);
eq('...in the order they were given, so [0] is the newest when the caller sorts',
  L.paidJobs[0].id, 1);
eq('avg ticket over the ledger’s own rows equals the hero it came from',
  Math.round(L.collected / L.paidJobs.length) * L.paidJobs.length, 580);

// ═══════════════════════════════════════════════════════════════════════════
// 2 · THE TOLERANT SHAPES — this is Sam's real book, not a clean fixture
// ═══════════════════════════════════════════════════════════════════════════
// pay.js accepts three ways of saying "paid" and two of saying "done" because
// the data has all of them. The ledger must not quietly narrow that: a job
// marked done by `completedAt` alone, and paid by `paidAt` alone, is money in
// the bank and has to count.
section('legacy shapes');

eq('done by completedAt alone, paid by paidAt alone',
  clientLedger(
    [{ total: 150, completedAt: '2026-01-04T12:00:00Z', paidAt: '2026-01-06T12:00:00Z' }],
    isJobDone, isJobPaid
  ).collected, 150);
eq('done + paid:true',
  clientLedger([{ total: 90, status: 'done', paid: true }], isJobDone, isJobPaid).collected, 90);
eq('done + payStatus paid',
  clientLedger([{ total: 90, status: 'completed', payStatus: 'paid' }], isJobDone, isJobPaid).collected, 90);
eq('done but NOT paid is a clean, not money',
  clientLedger([{ total: 90, status: 'done' }], isJobDone, isJobPaid).cleans, 1);
eq('...and contributes nothing to collected',
  clientLedger([{ total: 90, status: 'done' }], isJobDone, isJobPaid).collected, 0);
eq('paid but not done is neither — deposits are not cleans',
  clientLedger([{ total: 90, paid: true }], isJobDone, isJobPaid).cleans, 0);
eq('...and not collected either',
  clientLedger([{ total: 90, paid: true }], isJobDone, isJobPaid).collected, 0);
eq('an undated done+paid job still counts — legacy imports have no date',
  clientLedger([{ total: 210, status: 'done', paid: true }], isJobDone, isJobPaid).cleans, 1);

// A done-and-paid job with no date is why the two screens could still have
// disagreed after the money was unified: the drill's clean COUNT used to
// require `j.date` and the rail's did not. cleans is the count both read now.
const UNDATED = [
  { total: 210, status: 'done', paid: true },
  { total: 190, date: '2026-02-01', status: 'done', paid: true }
];
eq('the clean count does not depend on a date being present',
  clientLedger(UNDATED, isJobDone, isJobPaid).cleans, 2);

section('junk in, no NaN out');
eq('a string total is money',      clientLedger([{ total: '280.50', status: 'done', paid: true }], isJobDone, isJobPaid).collected, 280.5);
eq('a missing total is zero, not NaN', clientLedger([{ status: 'done', paid: true }], isJobDone, isJobPaid).collected, 0);
eq('an unparseable total is zero',  clientLedger([{ total: 'later', status: 'done', paid: true }], isJobDone, isJobPaid).collected, 0);
eq('null rows are skipped, not counted', clientLedger([null, undefined, { total: 100, status: 'done', paid: true }], isJobDone, isJobPaid).jobs, 1);
eq('a non-array is an empty ledger', clientLedger(null, isJobDone, isJobPaid).booked, 0);
eq('...with every figure present',   clientLedger(undefined, isJobDone, isJobPaid).cleans, 0);
ok('no figure is ever NaN',
  Object.entries(clientLedger([{ total: 'x' }, null], isJobDone, isJobPaid))
    .every(([, v]) => Array.isArray(v) || Number.isFinite(v)));
// Called with the tests missing (a caller that forgot the second argument)
// the honest answer is "no work has been proven done", not a crash and not a
// silently inflated hero.
eq('missing predicates collect nothing rather than everything',
  clientLedger(BOOK).collected, 0);
eq('...while booked still reports what is on the books', clientLedger(BOOK).booked, 1980);

// ═══════════════════════════════════════════════════════════════════════════
// 3 · THE CONTRADICTION, AS A NUMBER
// ═══════════════════════════════════════════════════════════════════════════
// Both retired expressions, run against the fixture above, so the size of the
// disagreement is recorded rather than asserted. If a later wave reintroduces
// either expression on either screen, §4 fails and this section says what it
// would have cost.
section('the contradiction');

const OLD_RAIL_LIFETIME = BOOK.reduce((s, j) => s + (Number(j.total) || 0), 0);
const OLD_DRILL_LIFETIME = BOOK.filter(j => isJobDone(j) && isJobPaid(j))
  .reduce((s, j) => s + (Number(j.total) || 0), 0);
const OLD_RAIL_JOBS = BOOK.length;
const OLD_DRILL_CLEANS = BOOK.filter(j => isJobDone(j) && j.date).length;

eq('the old rail expression is the ledger’s BOOKED', OLD_RAIL_LIFETIME, L.booked);
eq('the old drill expression is the ledger’s COLLECTED', OLD_DRILL_LIFETIME, L.collected);
ok('and the two disagreed by $1,400 on a four-job client',
  OLD_RAIL_LIFETIME - OLD_DRILL_LIFETIME === 1400);
eq('the old rail count is the ledger’s JOBS', OLD_RAIL_JOBS, L.jobs);
eq('the old drill count is the ledger’s CLEANS', OLD_DRILL_CLEANS, L.cleans);
ok('both readings survive — the fix names them, it does not delete one',
  L.booked > L.collected && L.jobs > L.cleans);

// ═══════════════════════════════════════════════════════════════════════════
// 4 · WIRING — both screens call it, neither rebuilds it
// ═══════════════════════════════════════════════════════════════════════════
section('wiring');

const RAIL = src('src/lib/comms/ContextRail.svelte');
const DRILL = src('src/lib/ClientDrill.svelte');
const FORMAT = src('src/lib/format.js');
const railCode = stripComments(RAIL);
const drillCode = stripComments(DRILL);

ok('the rail imports the shared ledger', /clientLedger.*from '\.\.\/format\.js'/.test(railCode));
ok('the drill imports the shared ledger', /clientLedger.*from '\.\/format\.js'/.test(drillCode));
ok('the rail calls it with the two pay.js tests',
  railCode.includes('clientLedger(ctxAllJobs, isJobDone, isJobPaid)'));
ok('the drill calls it with the same two',
  drillCode.includes('clientLedger(clientJobs, isJobDone, isJobPaid)'));
ok('the rail’s money comes off the ledger', railCode.includes('const collected = $derived(ledger.collected)'));
ok('the drill’s hero comes off the ledger', drillCode.includes('const revenue = $derived(ledger.collected)'));
ok('the drill’s ticket average divides the SET the ledger summed',
  drillCode.includes('const paidCleans = $derived(ledger.paidJobs)'));

// THE BAN. Not "the two expressions agree" — there must not be two.
ok('the rail no longer filters done+paid itself',
  !railCode.includes('isJobDone(j) && isJobPaid(j)'),
  'found the retired expression in executable rail code');
ok('...and no longer reduces job totals for a hero',
  !/ctxAllJobs[\s\S]{0,80}\.reduce\(\(s, j\) => s \+ \(Number\(j\.total\)/.test(railCode));
ok('the drill states the rule at most once, for its row-level reads',
  count(drillCode, 'isJobDone(j) && isJobPaid(j)') <= 1,
  `found ${count(drillCode, 'isJobDone(j) && isJobPaid(j)')}`);
ok('...and never behind a reduce — the whole-client sum is the ledger’s',
  !/isJobDone\(j\) && isJobPaid\(j\)\)[\s\S]{0,40}\.reduce\(/.test(drillCode));
ok('the drill’s year buckets reuse the named rule instead of restating it',
  drillCode.includes('isCollectedJob(j)'));

// Both surfaces must SAY WHICH FIGURE THEY ARE SHOWING. Matching numbers with
// an ambiguous word is how this started; the words are half the fix.
section('each screen names its figure');
ok('the rail labels the money Collected', RAIL.includes('<span class="ctxs-l">Collected</span>'));
ok("the rail labels the count in the trade's own word", RAIL.includes('<span class="ctxs-l">{jobNoun({ plural: true, cap: true })}</span>'));
ok('...and the count it prints is the ledger’s', RAIL.includes('{ledger.cleans}'));
ok('the word that meant two things is gone from the rail’s labels',
  !/<span class="ctxs-l">(Lifetime|Jobs)<\/span>/.test(RAIL));
ok('the rail keeps the other reading in the cell title, where they can be compared',
  RAIL.includes('Booked across every job') && RAIL.includes('On the books in total'));
ok('the drill’s hero sub-line says collected, not "lifetime"',
  drillCode.includes('`collected · ${jobCount(ledger.cleans)}`'));
ok('...and its clean count is the same figure the rail prints',
  drillCode.includes('ledger.cleans > 0'));

// ═══════════════════════════════════════════════════════════════════════════
// 5 · THE DEPENDENCY THAT MAKES THE INJECTION NECESSARY
// ═══════════════════════════════════════════════════════════════════════════
// format.js imports nothing. pay.js imports format.js, and so does the public
// customer-document chunk. The day clientLedger reaches for isJobDone by
// import instead of by argument, the cycle inverts and the crew-pay tables
// start shipping inside a customer's invoice page.
section('format.js still imports nothing');
ok('no import statement anywhere in format.js', !/^\s*import\s/m.test(FORMAT));
ok('and no require either', !/require\(/.test(FORMAT));
ok('pay.js is the one that depends on format.js, not the reverse',
  src('src/lib/pay.js').includes("from './format.js'"));
ok('clientLedger is exported for both screens to share',
  /export function clientLedger\(jobs, isDone, isPaid\)/.test(FORMAT));
ok('and it is documented beside quoteValue, the precedent it follows',
  FORMAT.indexOf('export function quoteValue') < FORMAT.indexOf('export function clientLedger'));

// ═══════════════════════════════════════════════════════════════════════════
// 6 · A NUMBER THE CARRIER ALREADY REFUSED
// ═══════════════════════════════════════════════════════════════════════════
// smsUnreachable is the carrier's verdict on the NUMBER — 30006 landline,
// 30005 does not exist. It was written by campaigns.svelte.js and read by two
// files, neither of which is a screen an operator stands on. The rail's Reach
// row offered a Call glyph and a number with nothing to say that texting was
// already dead.
//
// AND THE CALL MUST SURVIVE. A landline is exactly the case where calling is
// the right move: the person is reachable, the channel is wrong. A fix that
// greys out the whole row would be worse than the bug.
section('reach — text dies, call lives');

ok('the rail derives whether texting is dead at all', railCode.includes('const textDead = $derived('));
ok('...from consent OR the carrier verdict, not consent alone',
  /const textDead = \$derived\(!!\(consent\.blocked \|\| consent\.unreachable\)\)/.test(railCode));
ok('there is ONE snippet for the verdict, rendered by both phone rows',
  count(RAIL, '{#snippet textState()}') === 1 && count(RAIL, '{@render textState()}') === 2);
ok('it names the reason, not a bare state',
  railCode.includes('Texts refused by carrier') && railCode.includes('Texts blocked'));
ok('...and carries the carrier code when there is one',
  railCode.includes('consent.unreachable.code'));
ok('the carrier’s own words reach the title', railCode.includes('consent.unreachable.why'));

ok('BOTH tel: links survive untouched', count(railCode, "href={'tel:' + toE164(") === 2);
ok('the call glyph is never disabled', !/class="reach"[^>]*disabled/.test(RAIL));
ok('and it says out loud that calling still works',
  railCode.includes('texting this number is blocked, calling is not')
  && railCode.includes('a call still connects'));
ok('the verdict is a stated fact, not a dead button',
  !/class="dd-flag"[^>]*onclick/.test(RAIL));

section('reach — CARBON');
const railStyle = RAIL.slice(RAIL.lastIndexOf('<style>'));
const flagCss = railStyle.slice(railStyle.indexOf('.dd-flag {'), railStyle.indexOf('.dd-flag {') + 600);
ok('the flag has no fill of its own — the rail’s ladder is the ground',
  !/background:/.test(flagCss) || /background: var\(--tone\)/.test(flagCss));
ok('no gradient', !/gradient/.test(flagCss));
ok('no glow', !/box-shadow/.test(flagCss));
ok('no uppercase', !/text-transform: uppercase/.test(flagCss));
ok('nothing moves under the cursor', !railStyle.includes('.dd-flag:hover'));
ok('tone is a dot, carried on --tone like every other tone in this file',
  railStyle.includes('.dd-flag[data-tone="red"]') && railStyle.includes('.dd-flag[data-tone="amber"]'));
ok('a long carrier reason ellipsises rather than widening a 290px rail',
  /\.dd-flag-t \{[^}]*text-overflow: ellipsis/s.test(railStyle));

// ═══════════════════════════════════════════════════════════════════════════
// 7 · ONE REPLY CREDITS ONE BLAST
// ═══════════════════════════════════════════════════════════════════════════
// The first pass marked "They replied" on every campaign older than the last
// inbound message — so a client who has been on four blasts read as four
// wins from one text. That is CampaignDrill's booking heuristic all over
// again: credit by "is it after?" rather than by evidence, and it always
// points up. The rail's evidence is the ordering — the reply followed the
// most recent send that actually reached them.
section('campaign credit');

ok('the rail resolves ONE campaign for the reply', railCode.includes('const repliedCampaign = $derived.by('));
ok('...walking newest-first and stopping at the first match',
  /for \(const c of railCampaigns\) \{[\s\S]{0,160}return c;/.test(railCode));
ok('...requiring the blast to have actually reached them',
  /c\.meta\.reached && c\.sentMs && c\.sentMs < lastInboundMs/.test(railCode));
ok('the row asks that one question, not "is anything older than this reply"',
  railCode.includes('repliedCampaign?.id === c.id'));
ok('the retired always-true comparison is gone',
  !railCode.includes('lastInboundMs > c.sentMs'));
ok('and the pill carries the gap, which is what makes it evidence',
  RAIL.includes('They replied · {gapLabel(lastInboundMs - c.sentMs)} after'));

// The mirror of the same rule, in fixture form: three blasts, one reply.
section('campaign credit — the rule, run');
const BLASTS = [
  { id: 'c3', name: 'Fall blast',   sentMs: 900, reached: true },
  { id: 'c2', name: 'Summer push',  sentMs: 500, reached: true },
  { id: 'c1', name: 'Spring blast', sentMs: 100, reached: true }
];
function creditedBy(lastInboundMs, list) {
  if (!lastInboundMs) return null;
  for (const c of list) if (c.reached && c.sentMs && c.sentMs < lastInboundMs) return c;
  return null;
}
eq('a reply at 1000 credits the Fall blast', creditedBy(1000, BLASTS)?.id, 'c3');
eq('...and not the two older ones that also predate it', creditedBy(1000, BLASTS)?.id !== 'c2', true);
eq('a reply at 600 credits the Summer push', creditedBy(600, BLASTS)?.id, 'c2');
eq('a reply BEFORE every blast credits nothing', creditedBy(50, BLASTS), null);
eq('no reply at all credits nothing', creditedBy(0, BLASTS), null);
eq('a blast that never reached them is skipped',
  creditedBy(1000, [{ id: 'x', sentMs: 900, reached: false }, ...BLASTS])?.id, 'c3');

// ═══════════════════════════════════════════════════════════════════════════
// 8 · RENDER — the two figures, printed, and the refused number in a real row
// ═══════════════════════════════════════════════════════════════════════════
// Source checks prove the rail CALLS the right function. They cannot prove
// the operator sees the right number, and this bug was only ever visible as
// two numbers on two screens. So the REAL ContextRail is server-rendered
// through the app's own module graph, with the firebase SDK stubbed, against
// a client whose book is the fixture in §1 and whose number the carrier has
// already refused.
//
// WHAT THIS PASS CANNOT SEE — say it, do not let it rot into a claim:
//   · No browser. $effect never runs, nothing is ever clicked.
//   · No CSS. Markup that is correct and invisible passes here.
//   · No phone. No viewport, no safe-area inset, no keyboard.
const FB_STUB_ID = '\0cwc-one-number:firebase-stub';
const FB_STUB_SRC = `
const noop = () => {};
export const initializeApp = () => ({ name: 'one-number-test' });
export const initializeFirestore = () => ({ type: 'stub-db' });
export const persistentLocalCache = () => ({});
export const persistentSingleTabManager = () => ({});
export const doc = (...a) => ({ path: a.slice(1).join('/') });
export const collection = (...a) => ({ path: a.slice(1).join('/') });
export const onSnapshot = () => noop;
export const setDoc = async () => {};
export const updateDoc = async () => {};
export const addDoc = async () => ({ id: 'stub' });
export const getDoc = async () => ({ exists: () => false, data: () => null });
export const getDocFromServer = getDoc;
export const getDocFromCache = getDoc;
export const runTransaction = async () => {};
export const deleteField = () => ({ _delete: true });
export const serverTimestamp = () => new Date().toISOString();
export const query = (...a) => a[0];
export const where = () => ({});
export const orderBy = () => ({});
export const limit = () => ({});
export const getAuth = () => ({ currentUser: null });
export const setPersistence = async () => {};
export const browserLocalPersistence = {};
export const signInWithEmailAndPassword = async () => { throw new Error('stub'); };
export const sendEmailVerification = async () => {};
export const signOut = async () => {};
export const onAuthStateChanged = () => noop;
export const onIdTokenChanged = () => noop;
export const getStorage = () => ({});
export const ref = () => ({});
export const uploadBytesResumable = () => ({ on: noop, snapshot: {} });
export const getDownloadURL = async () => '';
export const getMetadata = async () => ({});
export const deleteObject = async () => {};
export const listAll = async () => ({ items: [], prefixes: [] });
`;
const firebaseStub = {
  name: 'cwc-one-number-firebase-stub',
  enforce: 'pre',
  resolveId(id) { return /^firebase\/(app|firestore|auth|storage)$/.test(id) ? FB_STUB_ID : null; },
  load(id) { return id === FB_STUB_ID ? FB_STUB_SRC : null; }
};
function installMinimalGlobals() {
  const noop = () => {};
  if (!globalThis.location) {
    globalThis.location = {
      hash: '#/comms', pathname: '/', search: '', host: 'localhost',
      origin: 'http://localhost', href: 'http://localhost/'
    };
  }
  if (!globalThis.window) {
    globalThis.window = {
      addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
      innerHeight: 900,
      matchMedia: () => ({
        matches: false, media: '',
        addEventListener: noop, removeEventListener: noop,
        addListener: noop, removeListener: noop
      }),
      clearInterval: (id) => clearInterval(id),
      clearTimeout: (id) => clearTimeout(id),
      get location() { return globalThis.location; }
    };
  }
}
const stripTags = (h) => String(h).replace(/<[^>]*>/g, ' ').replace(/&#\d+;/g, "'")
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;/g, "'")
  .replace(/\s+/g, ' ').trim();

const DAY = 86400000;

async function renderPass() {
  section('render');
  const { createServer } = await import('vite');
  const { svelte } = await import('@sveltejs/vite-plugin-svelte');
  installMinimalGlobals();
  const server = await createServer({
    root: V2, configFile: false, logLevel: 'silent', appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    plugins: [firebaseStub, svelte()]
  });
  try {
    const { render } = await server.ssrLoadModule('svelte/server');
    const storeMod = await server.ssrLoadModule('/src/lib/store.svelte.js');
    const railMod = await server.ssrLoadModule('/src/lib/comms/ContextRail.svelte');

    storeMod.setCurrentUser({
      uid: 'one-number-owner', email: 'owner@example.com', displayName: 'Owner',
      role: 'owner', claims: { role: 'owner' }
    });
    storeMod.startSubscription();
    const deadline = Date.now() + 8000;
    while (storeMod.store.loadState !== 'ready' && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 20));
    }
    if (!ok('the store reached ready before rendering', storeMod.store.loadState === 'ready',
            `stuck at '${storeMod.store.loadState}'`)) return;

    const NOW = Date.now();
    const iso = (d) => new Date(NOW + d * DAY).toISOString().slice(0, 10);
    // A LANDLINE. Twilio 30006 — the carrier refused the blast copy, and
    // CampaignDrill stamped the verdict on the record. Every screen but that
    // drill has treated this number as perfectly good ever since.
    const RITA = {
      id: 77, name: 'Rita Vance', phone: '+17055559090',
      email: 'rita@example.com', address: '9 Hume St', service: 'Window Cleaning',
      smsUnreachable: true, smsUnreachableCode: 30006,
      smsUnreachableWhy: 'Landline or unreachable carrier',
      smsUnreachableAt: new Date(NOW - 9 * DAY).toISOString(),
      _createdAt: new Date(NOW - 700 * DAY).toISOString()
    };
    const JOBS = [
      { id: 700, clientId: 77, date: iso(-400), service: 'Window Cleaning', total: 280, status: 'done', payStatus: 'paid' },
      { id: 701, clientId: 77, date: iso(-90),  service: 'Window Cleaning', total: 300, status: 'completed', paid: true },
      { id: 702, clientId: 77, date: iso(7),    service: 'Window Cleaning', total: 1000, status: 'scheduled', payStatus: 'unpaid' },
      { id: 703, clientId: 77, date: iso(-30),  service: 'Window Cleaning', total: 400, status: 'cancelled' }
    ];
    storeMod.store.clients = [RITA];
    storeMod.store.leads = [];
    storeMod.store.jobs = JOBS;
    storeMod.store.invoices = [];
    storeMod.store.quotes = [];
    storeMod.store.recurringSeries = [];
    storeMod.store.campaigns = [];

    const THREAD = {
      id: 'th_rita', phone: '+17055559090',
      matchedKind: 'client', matchedId: 77, matchedName: 'Rita Vance'
    };
    let html = '';
    try {
      html = render(railMod.default, {
        props: {
          activeThread: THREAD, ctxClient: RITA, ctxLead: null,
          ctxAllJobs: JOBS, ctxJobs: JOBS.slice(0, 6), ctxUnpaidInvoices: [],
          // The route still hands down its own copy of the booked figure.
          // The rail must ignore it and read its own ledger — passing a wrong
          // one here is the point: if the rail ever prints 9999 the two
          // surfaces are back to disagreeing.
          ctxLifetime: 9999, ctxUnpaid: 0, ctxNextJob: JOBS[2]
        }
      }).body;
    } catch (e) {
      ok('ContextRail rendered a carrier-refused client without throwing', false, e.message);
      return;
    }
    const text = stripTags(html);
    if (process.argv.includes('--dump')) console.log('\n=== RAIL ===\n' + html + '\n');

    ok('the stat is labelled Collected', text.includes('Collected'));
    ok('and prints money that actually arrived, not what was booked',
      /\$580/.test(text), text.slice(0, 400));
    ok('the booked reading is NOT on the face of the strip', !/\$1,980/.test(text));
    ok('...it is in the title, where the two can be compared and not confused',
      html.includes('Booked across every job') && html.includes('$1,980'));
    ok('the route’s stale copy of the booked figure is ignored entirely',
      !html.includes('9,999') && !html.includes('9999'));
    ok('the count is labelled Cleans', text.includes('Cleans'));
    ok('the ambiguous words are gone from the strip',
      !/\bLifetime\b/.test(text));
    ok('and the clean count is the drill’s count, not the job count',
      / Cleans 2 /.test(' ' + text + ' '), text.slice(text.indexOf('Cleans') - 40, text.indexOf('Cleans') + 20));

    ok('THE CARRIER VERDICT IS ON THE ROW WITH THE NUMBER',
      text.includes('Texts refused by carrier'));
    ok('...naming the code the carrier gave', text.includes('30006'));
    ok('...and the reason in the title', html.includes('Landline or unreachable carrier'));
    ok('THE CALL LINK SURVIVES — a landline is exactly when you phone them',
      html.includes('href="tel:+17055559090"'));
    ok('...and says so', html.includes('a call still connects'));
    ok('nothing leaked into what the operator reads',
      !/undefined|NaN|\[object Object\]/.test(text));
  } finally {
    await server.close();
  }
}

await renderPass();

// ═══════════════════════════════════════════════════════════════════════════
console.log('');
console.log('─'.repeat(72));
if (failures.length) {
  console.log(`FAILED — ${pass} passed, ${failures.length} failed:`);
  for (const f of failures) console.log('  ✗ ' + f);
  console.log('─'.repeat(72));
  process.exit(1);
}
console.log(`PASSED — ${pass} assertions across ${sections.length} sections.`);
console.log('  "Lifetime" no longer means two things one tap apart: clientLedger()');
console.log('  is the one place that says what a client is worth, both screens');
console.log('  call it, and each one names the figure it is showing.');
console.log('  UNVERIFIED-ON-DEVICE: the rail’s Reach row and the new carrier');
console.log('  verdict are asserted as source and CSS, never on a real phone.');
console.log('─'.repeat(72));
