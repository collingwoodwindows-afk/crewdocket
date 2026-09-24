/**
 * front-door.test.mjs — CAN A STRANGER BECOME A CUSTOMER?
 * ============================================================================
 *
 * WHY THIS EXISTS AND WHY IT IS NOT `signup-client.test.mjs`
 * ---------------------------------------------------------
 * That file proves the signup MODULE behaves. It passes eighty assertions and
 * it has never once answered the only question that matters about a front
 * door: whether a human being can walk through it.
 *
 * They cannot. Three separate things are true at once and each of them alone
 * is fatal:
 *
 *   1. `SELF_SERVE_SIGNUP` compiles to false in every build in this
 *      repository, so `#/signup` is not a route. Someone who types it lands
 *      on the sign-in card. That is CORRECT — `onboardingFlags.js` lists the
 *      five tenancy conditions that must land first — but it means every
 *      "signup works" claim is a claim about code nothing can reach.
 *   2. The endpoint the screen posts to does not exist. `PROVISION_ENDPOINT`
 *      names `createTenant`; `functions/` exports no such function. Turning
 *      the flag on today produces a 404 and a truthful apology, not a
 *      workspace.
 *   3. Even with both fixed, the operator lands on a first-run guide that
 *      used to tick "Make it yours" green and print SAM'S BUSINESS NAME as
 *      the proof, because the resolver behind it has a compiled fallback.
 *
 * So this file asserts the two things a passing unit test cannot: that the
 * flow's decisions are PROVABLE (they are pure and exported now), and that
 * the gaps between "built" and "reachable" are REPORTED every single run
 * rather than rediscovered by the next person.
 *
 * THE REPORTING CONTRACT — the same one `fresh-workspace.test.mjs` uses
 * -------------------------------------------------------------------
 *   HARD        real regressions. Always fail the run.
 *   OUTSTANDING real defects owned by a scope that cannot be edited from
 *               here (the Cloud Function, the tenancy rules). Printed loudly
 *               every run; fail the run only under `--strict`. Flip to
 *               strict in CI the day the endpoint ships.
 *
 * WHAT IT CANNOT SEE — do not let this rot into a claim:
 *   · Nothing about a phone. Server render, no viewport, no software
 *     keyboard, no safe-area insets. Every mobile statement here is
 *     UNVERIFIED-ON-DEVICE (docs/mobile-why-it-keeps-missing.md).
 *   · No CSS and no effects. `$effect` does not run under SSR, so this sees
 *     first paint and pure logic — nothing else.
 *
 * Run:  node v2/scripts/front-door.test.mjs [--strict]
 */

import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const V2_SRC = join(HERE, '..', 'src');
const REPO = join(HERE, '..', '..');
const FUNCTIONS = join(REPO, 'functions');
const STRICT = process.argv.slice(2).includes('--strict');

// Same reason signup-client.test.mjs puts its scratch here: the compiled SSR
// output imports 'svelte/internal/server', so the directory has to sit
// somewhere Node's resolver can walk up to v2's node_modules from.
const SCRATCH_ROOT = join(HERE, '..', 'node_modules', '.cache');
mkdirSync(SCRATCH_ROOT, { recursive: true });

let pass = 0;
const failures = [];
const outstanding = [];
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  failures.push(name + (extra ? ' :: ' + extra : ''));
}
function eq(name, actual, expected) {
  ok(name, Object.is(actual, expected),
    'got ' + JSON.stringify(actual) + ' want ' + JSON.stringify(expected));
}
function section(t) { console.log('\n  ' + t); }
function open(what) { outstanding.push(what); }

// ───────────────────────────────────────────────────────────────────────────
// Harness — compile a .svelte to SSR and load it with stubbed dependencies.
// ───────────────────────────────────────────────────────────────────────────
const STUBS = {
  'Icon.svelte': 'export default function Icon() {}\n',
  'toast.svelte.js': 'export const toast = { success(){}, error(){}, info(){} };\n',
  'firestore.js': 'export async function signIn(){}\nexport const auth = {};\nexport const db = {};\n',
  'env.js':
    'export function fnUrl(n){ return "https://fn.test/" + n; }\n' +
    'export const FN_BASE = "https://fn.test";\n' +
    'export function appOrigin(){ return "https://app.test"; }\n',
  'business.js': [
    'export const businessName = () => "Test Cleaning";',
    'export const tenantIdentityGaps = () => [];',
    'export const BUSINESS_DEFAULTS = { name: "House Cleaning Co" };',
    'export const ownerFirstName = () => "Sam";',
    'export const shortName = () => "TC";',
    'export const appName = () => "TC Pro";',
    'export const phone = () => "(555) 555-1212";',
    'export const telHref = () => "tel:+15555551212";',
    'export const smsHref = () => "sms:+15555551212";',
    'export const websiteUrl = () => "https://example.test";',
    'export const website = () => "example.test";'
  ].join('\n') + '\n',
  'trades.js': [
    'export const TRADES = {',
    '  "window-cleaning":  { name: "Window cleaning" },',
    '  "pressure-washing": { name: "Pressure washing" },',
    '  "gutters":          { name: "Gutters" },',
    '  "landscaping":      { name: "Landscaping" },',
    '  "painting":         { name: "Painting" },',
    '  "hvac":             { name: "HVAC" },',
    '  "roofing":          { name: "Roofing" },',
    '  "pools":            { name: "Pools" },',
    '  "general":          { name: "Something else" }',
    '};'
  ].join('\n') + '\n',
  'pay.js': 'export const isJobDone = () => false;\nexport const isInvoicePaid = () => false;\n',
  'store.svelte.js': [
    'export const store = { clients: [], jobs: [], invoices: [], payments: [],',
    '  currentUser: null, loadState: "ready", settings: {} };',
    'export const canManage = () => true;',
    'export const scopedJobs = () => [];'
  ].join('\n') + '\n',
  'firebase/auth':
    'export async function sendPasswordResetEmail(){}\n' +
    'export async function signInWithCustomToken(){}\n'
};

function routerStub(pathname) {
  return 'export const route = ' + JSON.stringify({
    hash: pathname, pathname, segments: pathname.split('/').filter(Boolean), query: {}
  }) + ';\nexport function navigate(){}\nexport function isActive(){ return false; }\n';
}

function flagsStub(opts) {
  const o = opts || {};
  return [
    'export const SELF_SERVE_SIGNUP = ' + !!o.signup + ';',
    'export const CREW_INVITE_JOIN = ' + !!o.join + ';',
    'export function preAuthDoorFor(p, f) {',
    '  f = f || {};',
    '  const s = String(p == null ? "" : p);',
    '  if (f.signup && s === "/signup") return "/signup";',
    '  if (f.join && s === "/join") return "/join";',
    '  return null;',
    '}',
    'export function preAuthDoor(p) {',
    '  return preAuthDoorFor(p, { signup: SELF_SERVE_SIGNUP, join: CREW_INVITE_JOIN });',
    '}'
  ].join('\n') + '\n';
}

let caseN = 0;
const scratchDirs = [];
process.on('exit', () => {
  for (const d of scratchDirs) { try { rmSync(d, { recursive: true, force: true }); } catch {} }
});

async function loadComponent(relPath, opts) {
  const o = opts || {};
  const dir = mkdtempSync(join(SCRATCH_ROOT, 'cwc-frontdoor-' + (caseN++) + '-'));
  scratchDirs.push(dir);
  mkdirSync(join(dir, 'firebase'), { recursive: true });
  for (const name of Object.keys(STUBS)) writeFileSync(join(dir, name + '.mjs'), STUBS[name]);
  writeFileSync(join(dir, 'router.svelte.js.mjs'), routerStub(o.pathname || '/dashboard'));
  writeFileSync(join(dir, 'onboardingFlags.js.mjs'), flagsStub(o.flags || {}));

  const source = readFileSync(join(V2_SRC, relPath), 'utf8');
  const out = compile(source, { filename: relPath, generate: 'server' });
  // Anything unmapped is rewritten to a deliberately unresolvable specifier
  // rather than silently resolving, so a NEW dependency shows up here as a
  // loud failure instead of a quietly passing lie.
  const code = out.js.code.replace(
    /(from\s*|import\s*\()(['"])([^'"]+)\2/g,
    (m, kw, q, spec) => {
      if (spec.indexOf('svelte') === 0) return m;
      const base = spec === 'firebase/auth' ? 'firebase/auth' : spec.split('/').pop();
      const known = Object.prototype.hasOwnProperty.call(STUBS, base) ||
                    base === 'router.svelte.js' || base === 'onboardingFlags.js';
      if (!known) return kw + q + 'UNSTUBBED_' + base + q;
      return kw + q + './' + base + '.mjs' + q;
    }
  );
  const file = join(dir, 'component.mjs');
  writeFileSync(file, code);
  return await import(pathToFileURL(file).href);
}

const bodyOf = (mod, props) => render(mod.default, { props: props || {} }).body;

// ═══════════════════════════════════════════════════════════════════════════
section('IS THE DOOR REACHABLE? — the question a unit test cannot ask');
// ═══════════════════════════════════════════════════════════════════════════
const flags = await import(pathToFileURL(join(V2_SRC, 'lib', 'onboardingFlags.js')).href);

// ── WHAT THESE FOUR ACTUALLY PROVED, WHICH WAS NOT WHAT THEY SAID ──────────
// They read `flags.SELF_SERVE_SIGNUP` and asserted false, under the heading
// "signup is compiled OFF in this build". But this harness is plain node:
// `import.meta.env` is undefined here, `on(undefined)` is false, and the value
// is false NO MATTER WHAT ANY ENV FILE SAYS. The assertion could not fail. It
// would have gone on passing, green and reassuring, with
// VITE_SELF_SERVE_SIGNUP=1 sitting in `v2/.env` — the one line that would put
// a public signup form on the app running a live company.
//
// The comment above them claimed "the flag going true must never be a side
// effect of someone's .env" — which is precisely the thing they did not check.
// A test that guards the wrong artifact is worse than no test, because it is
// the reason nobody writes the right one.
//
// Kept, renamed to what they are: the harness's own defaults, which matter
// because every render below inherits them.
eq('the harness compiles both flags off by default', flags.SELF_SERVE_SIGNUP, false);
eq('...join too', flags.CREW_INVITE_JOIN, false);
eq('...so an unflagged build does not route #/signup', flags.preAuthDoor('/signup'), null);
eq('...and does not route #/join', flags.preAuthDoor('/join'), null);
// The mapping is total: nothing but these two paths is ever a pre-auth route,
// however the flags are set.
eq('nothing else is a pre-auth route, flags on or off',
  ['/dashboard', '/jobs', '/', '/signup/', '/SIGNUP', '/join?c=1']
    .map((p) => flags.preAuthDoorFor(p, { signup: true, join: true }))
    .filter((r) => r !== null).length, 0);

// ═══ THE FLAG, WHERE IT IS ACTUALLY SET ═══════════════════════════════════
// Vite reads `.env*` from the directory holding vite.config.js and layers them
// `.env` → `.env.local` → `.env.<mode>` → `.env.<mode>.local`, later winning.
// So the question "is signup on for Sam's crew tomorrow morning" is answered
// by these files on disk and by nothing in the module graph above.
//
// THE LAW, and it is HARD: exactly one file may enable signup, and it is the
// one that is only read with `--mode crewdocket`. `.env`, `.env.local` and
// `.env.production*` all load for `npm --prefix v2 run build` — the command
// that produces what six people install — and a 1 in any of them reaches the
// live workspace on the next deploy.
const V2 = join(HERE, '..');
const envFiles = readdirSync(V2).filter((f) => f === '.env' || f.startsWith('.env.'));
const envOn = (file, key) => {
  const src = readFileSync(join(V2, file), 'utf8');
  // Last assignment wins within one file, and commented lines are not settings.
  const hits = src.split(/\r?\n/)
    .filter((l) => !/^\s*#/.test(l))
    .map((l) => l.match(new RegExp('^\\s*' + key + '\\s*=\\s*(.*?)\\s*$')))
    .filter(Boolean);
  return hits.length ? hits[hits.length - 1][1] === '1' : null;   // null = unset
};

ok('the env seam was actually read', envFiles.length >= 2, envFiles.join(' '));
eq('the CrewDocket build turns signup ON', envOn('.env.crewdocket', 'VITE_SELF_SERVE_SIGNUP'), true);
eq('the house build turns signup OFF, explicitly rather than by omission',
  envOn('.env', 'VITE_SELF_SERVE_SIGNUP'), false);
// THE ONE THAT MATTERS. Every file Sam's production build loads, checked by
// name — including a git-ignored `.env.local` somebody left on a laptop.
const housePathFiles = envFiles.filter((f) => f !== '.env.crewdocket' && !f.startsWith('.env.crewdocket.'));
for (const f of housePathFiles) {
  ok('SAM\'S BUILD: ' + f + ' does not open the front door',
    envOn(f, 'VITE_SELF_SERVE_SIGNUP') !== true,
    'VITE_SELF_SERVE_SIGNUP=1 in ' + f + ' ships public signup to a live company');
}
// Join stays shut everywhere until `redeemInvite` exists — including on
// CrewDocket. See the asymmetry note in Join.svelte's header.
for (const f of envFiles) {
  ok('the crew door stays shut in ' + f, envOn(f, 'VITE_CREW_INVITE_JOIN') !== true);
}

// The door being OPEN on CrewDocket changes what the missing endpoint costs,
// so that report is raised in the endpoint section below rather than here —
// one fact, one place.

// ═══════════════════════════════════════════════════════════════════════════
section('DOES THE SERVER EXIST? — the endpoint the screen posts to');
// ═══════════════════════════════════════════════════════════════════════════
const signupMod = await loadComponent(join('routes', 'Signup.svelte'));

eq('the screen names exactly one provisioning endpoint', signupMod.PROVISION_ENDPOINT, 'createTenant');

// Read every function source in functions/ (never node_modules) and look for
// an export of that name. This is the join between the client's contract and
// the server's reality, and nothing else in the repo checks it.
const fnFiles = readdirSync(FUNCTIONS).filter((f) => f.endsWith('.js'));
const fnSrc = fnFiles.map((f) => readFileSync(join(FUNCTIONS, f), 'utf8')).join('\n');
const endpointRe = new RegExp('exports\\.' + signupMod.PROVISION_ENDPOINT + '\\s*=');
const endpointExists = endpointRe.test(fnSrc);

ok('functions/ was actually read', fnFiles.length > 0, fnFiles.length + ' files');
if (!endpointExists) {
  open('NO SERVER BEHIND THE OPEN DOOR. Signup posts to "' + signupMod.PROVISION_ENDPOINT +
       '"; no file in functions/ exports it (' + fnFiles.length + ' scanned). The door is ' +
       'now REACHABLE on the CrewDocket build (v2/.env.crewdocket), so this is no longer ' +
       'a gap behind a wall — it is the ending a stranger actually reaches: provisionError\'s ' +
       '404 branch, "Signing up isn\'t switched on for this deployment yet. Nothing was ' +
       'created, and this one is on us rather than on you." Honest, and still not a workspace. ' +
       'THE LAST THING between this screen and a paying customer.');
} else {
  pass++;
}

// The client half of the contract, checked against the server module that
// already exists. `functions/tenant.js` owns the pure provisioning layer the
// endpoint will be built on, so the two can be held to one shape today even
// though the HTTP wrapper is not written. If these drift, the endpoint lands
// and silently drops the business name.
const tenantSrc = readFileSync(join(FUNCTIONS, 'tenant.js'), 'utf8');
ok('the server module that will back the endpoint is present',
  /newWorkspaceSettings/.test(tenantSrc));
ok('...and the trade key the client sends is a field it writes',
  /settings\.trade\s*=\s*\{\s*key:/.test(tenantSrc));
ok('...and the business name the client sends is an intake field over there',
  /ask\("name",\s*"brand"/.test(tenantSrc));

// Whatever else changes, the client must never mint accounts itself. This is
// the hole that was found ENABLED in the console on 2026-08-02 and switched
// off by hand; the screen not calling it is what keeps that switch enforceable.
const signupSrc = readFileSync(join(V2_SRC, 'routes', 'Signup.svelte'), 'utf8');
ok('signup never calls the client account-minting API',
  !/createUserWithEmailAndPassword\s*\(/.test(signupSrc));
ok('signup never imports it either',
  !/import[\s\S]{0,300}createUserWithEmailAndPassword/.test(signupSrc));
ok('the password is posted to our own function, not to Firebase',
  /fetch\(\s*fnUrl\(PROVISION_ENDPOINT\)/.test(signupSrc));
ok('the client sends exactly the five keys its contract names, in that order',
  /trade,[\s\S]{0,600}businessName:[\s\S]{0,600}phone:[\s\S]{0,300}email:[\s\S]{0,120}password/
    .test(signupSrc));

// ═══════════════════════════════════════════════════════════════════════════
section('THE ERROR VOCABULARY — "nothing was created" must never be a lie');
// ═══════════════════════════════════════════════════════════════════════════
// Every one of these was unreachable to any test until the decisions were
// hoisted into Signup's module block. The error copy IS the product on the
// only screen where failure is common and the user has no support channel.
const P = signupMod.provisionError;
const S = signupMod.signInAfterCreateError;

ok('409 is an already-taken email', /already an account/i.test(P({ status: 409 }).text));
ok('...by code as well as status', /already an account/i.test(P({ code: 'email-taken' }).text));
ok('429 is a throttle', /too many/i.test(P({ status: 429 }).text));
ok('...by code as well as status', /too many/i.test(P({ code: 'rate-limit' }).text));
ok('404 says the deployment is unfinished', /isn’t switched on/i.test(P({ status: 404 }).text));
ok('501 says the same', /isn’t switched on/i.test(P({ status: 501 }).text));
ok('...and does not leave them standing there', /sign in/i.test(P({ status: 404 }).hint));
ok('...and does not blame them for it', /on us/i.test(P({ status: 404 }).hint));
ok('500 is a server failure', /couldn’t finish/i.test(P({ status: 500 }).text));
ok('503 is a server failure', /couldn’t finish/i.test(P({ status: 503 }).text));
ok('a fetch failure names the signal', /signal/i.test(P(new TypeError('failed to fetch')).text));
ok('an unknown failure still gets a sentence', P({}).text.length > 0);
ok('an unknown failure still gets a way forward', P({}).hint.length > 0);
ok('no raw Firebase code ever reaches the user',
  !Object.values(P({ code: 'auth/internal-error' })).join(' ').includes('auth/'));

// ── THE FOUR FAILURES A STRANGER ACTUALLY HITS, each with its own copy ─────
// A generic tail on any of these is a lost customer, because signup is the one
// screen where the person has no account, no history and no support channel.
ok('a weak password is its own message, not the generic tail',
  /password was refused/i.test(P({ code: 'weak-password' }).text));
ok('...and says what a better one looks like',
  /\b8\b[\s\S]*characters/i.test(P({ code: 'weak-password' }).hint));
ok('a refused email address is its own message',
  /email address was refused/i.test(P({ code: 'invalid-email' }).text));
ok('...and says what to do about it', /typo|different/i.test(P({ code: 'invalid-email' }).hint));
ok('a 400 we did not name still owns the fault rather than the user',
  /wouldn’t accept/i.test(P({ status: 400 }).text));
ok('a 200 with an unreadable body is not flattened into the generic tail',
  /couldn’t read/i.test(P({ status: 200 }).text));
ok('a timeout says the server was slow, not that the user was wrong',
  /too long/i.test(P({ code: 'timeout' }).text));
ok('an AbortError is the same failure by another name',
  /too long/i.test(P(Object.assign(new Error('x'), { name: 'AbortError' })).text));

// ── THE INVARIANT, REBUILT ON CERTAINTY RATHER THAN ON TIMING ─────────────
// The old version asserted that every pre-200 failure promises "nothing was
// created". That was true of the code and FALSE OF THE WORLD. A dropped
// connection, a 30-second timeout and a 500 all happen AFTER the request left
// the phone, and the server may well have finished the job before the wire
// went quiet. Telling that person "nothing was created" is a guess printed as
// a fact — and the retry it invites can only ever come back 409, which the old
// copy then read to them as "a stranger owns your email address".
//
// So the promise is now tied to what we KNOW, and `provisionCertainty` is the
// exported answer to that question:
//   'refused'  the server answered no        → MUST say nothing was created
//   'unknown'  we never got a usable answer  → MUST NOT say it
//   'created'  we have since learned it is real
const C = signupMod.provisionCertainty;
eq('a 409 is a refusal', C({ status: 409 }), 'refused');
eq('a 429 is a refusal', C({ status: 429 }), 'refused');
eq('a 404 is a refusal', C({ status: 404 }), 'refused');
eq('a 400 is a refusal', C({ status: 400 }), 'refused');
eq('a named validation code is a refusal', C({ code: 'weak-password' }), 'refused');
eq('A 500 IS NOT A REFUSAL — the server took the request and fell over inside it',
  C({ status: 500 }), 'unknown');
eq('a 502 is the same', C({ status: 502 }), 'unknown');
eq('a dropped connection is unknown', C(new TypeError('failed to fetch')), 'unknown');
eq('a timeout is unknown', C({ code: 'timeout' }), 'unknown');
eq('an unreadable 200 is unknown', C({ status: 200 }), 'unknown');
eq('a failure with nothing on it at all is unknown', C({}), 'unknown');

const REFUSED = [{ status: 409 }, { status: 429 }, { status: 404 }, { status: 400 },
                 { code: 'weak-password' }, { code: 'invalid-email' }];
for (const e of REFUSED) {
  const r = P(e);
  const msg = r.text + ' ' + (r.hint || '');
  const label = 'refused ' + (e.status || e.code);
  eq(label + ' is tagged as a refusal', r.certainty, 'refused');
  ok(label + ' never claims a workspace exists', !/workspace was created|workspace already exists/i.test(msg));
  // 409 is the one refusal where an account genuinely does exist — someone
  // else's — so it is exempt from the promise rather than lying about it.
  if (e.status !== 409) {
    ok(label + ' promises nothing was created', /nothing was created/i.test(msg));
  }
}
const UNKNOWN = [{ status: 500 }, { status: 502 }, { status: 200 }, { code: 'timeout' },
                 new TypeError('failed to fetch'), {}];
for (const e of UNKNOWN) {
  const r = P(e);
  const msg = r.text + ' ' + (r.hint || '');
  const label = 'unknown ' + (e.status || e.code || e.name || 'bare');
  eq(label + ' is tagged unknown', r.certainty, 'unknown');
  // THE LIE THIS CATCHES, and it is the whole point of the rewrite.
  ok(label + ' NEVER promises nothing was created', !/nothing was created/i.test(msg));
  ok(label + ' does not claim one exists either', !/workspace was created/i.test(msg));
  ok(label + ' tells them their typing survived', /still here/i.test(msg));
  // Warns them IN ADVANCE that a retry may say "already taken", so that when
  // it does it reads as the good news it is rather than as a wall.
  ok(label + ' warns that the retry may say "already taken"', /sign in instead/i.test(msg));
}

// ── THE THREE 409s. One status, three facts, and two of them used to be a trap.
// `createTenant` throws 409 as `email-taken`, `workspace-exists` AND
// `in-progress`. This screen matched `status === 409` first, so all three read
// "There is already an account on that email — start again with a different
// address." On `workspace-exists` that instruction can never succeed: the
// deployment holds one workspace and it is somebody else's, so the copy sent
// people to burn addresses on a door with no key. On `in-progress` it told
// them to abandon a signup that was at that moment succeeding.
const wsExists = P({ status: 409, code: 'workspace-exists' });
ok('a taken deployment is not reported as a taken email',
  !/already an account on that email/i.test(wsExists.text));
ok('...it says the workspace belongs to a business', /belongs to a business/i.test(wsExists.text));
ok('...and kills the retry loop outright, which is the whole point',
  /different email won’t help/i.test(wsExists.hint));
ok('...while still naming the two people who could be reading it',
  /work for them/i.test(wsExists.hint) && /one of your own/i.test(wsExists.hint));

const inFlight = P({ status: 409, code: 'in-progress' });
ok('a signup already running is not reported as a taken email',
  !/already an account on that email/i.test(inFlight.text));
ok('...it says the one they are waiting on is still going',
  /already going through/i.test(inFlight.text));
ok('...and tells them NOT to start a second one', /Don’t start again/i.test(inFlight.hint));
ok('...and never promises nothing was created — it is running right now',
  !/nothing was created/i.test(inFlight.text + inFlight.hint));
eq('...so it is not classified as a refusal',
  signupMod.provisionCertainty({ code: 'in-progress' }), 'unknown');

// A bare 409 with no code is an older server build; the email reading is the
// right default for it and must survive all of the above.
ok('a bare 409 still reads as a taken email', /already an account/i.test(P({ status: 409 }).text));

// The server's own switch, which is off on every deployment today.
ok('501 not-enabled reads as the door being shut, not as an outage',
  /isn’t switched on/i.test(P({ status: 501, code: 'not-enabled' }).text));
ok('...and by code alone, so it cannot fall through to the 5xx branch',
  /isn’t switched on/i.test(P({ code: 'not-enabled' }).text));

// ── THE RETRY AFTER A DROPPED CONNECTION ──────────────────────────────────
// Same 409, opposite meaning, and the difference decides whether this person
// becomes a customer. Without the context it is "a stranger owns your email";
// with it, it is "you already have this, go and sign in".
const stranger = P({ status: 409 });
const ourOwn   = P({ status: 409 }, { maybeCreated: true });
ok('a plain 409 reads as somebody else\'s account', /already an account/i.test(stranger.text));
ok('...and points at the sign-in link by name', /Already have an account/i.test(stranger.hint));
eq('a 409 after an unanswered attempt is tagged created', ourOwn.certainty, 'created');
ok('...and says the last try got further than it looked',
  /got further than it looked/i.test(ourOwn.text));
// IT MUST NOT PROMISE A WORKSPACE. The server's own comments name the state
// this branch exists for — killed between minting the account and recording
// the breadcrumb that would let the next attempt adopt it, leaving "an account
// exists with no workspace". An account is all we know about; saying
// "your workspace already exists" would be the same class of lie the certainty
// tiers were built to stop, just one layer further in.
ok('...claiming only an account, which is all we actually know',
  /already an account/i.test(ourOwn.text) && !/workspace already exists/i.test(ourOwn.text));
ok('...and carries the fallback for when signing in lands nowhere',
  /different address/i.test(ourOwn.hint));
ok('...and never tells them nothing was created', !/nothing was created/i.test(ourOwn.text + ourOwn.hint));
ok('the context only ever changes the 409',
  P({ status: 500 }, { maybeCreated: true }).text === P({ status: 500 }).text &&
  P({ status: 429 }, { maybeCreated: true }).text === P({ status: 429 }).text);
// And the screen has to actually remember it, or the branch above is theatre.
ok('the screen remembers an unanswered attempt by address, not by a boolean',
  /unknownEmail\s*=\s*em/.test(signupSrc) && /unknownEmail === em/.test(signupSrc));
ok('...and only where the certainty was unknown',
  /certainty === 'unknown'\s*\)\s*unknownEmail = em/.test(signupSrc));
ok('...and hands it to the error vocabulary',
  /provisionError\(err,\s*\{\s*maybeCreated\s*\}\)/.test(signupSrc));
const POST = [{ code: 'auth/network-request-failed' }, { code: 'auth/too-many-requests' },
              { code: 'auth/invalid-credential' }, {}];
for (const e of POST) {
  const r = S(e);
  const msg = r.text + ' ' + (r.hint || '');
  ok('post-create ' + (e.code || 'unknown') + ' NEVER says nothing was created',
    !/nothing was created/i.test(msg));
  ok('post-create ' + (e.code || 'unknown') + ' says the workspace is real',
    /workspace was created/i.test(r.text));
  ok('post-create ' + (e.code || 'unknown') + ' tells them what to do next',
    /sign in|signal/i.test(msg));
}
// The regression guard for the bug this file was written after: the catch used
// to route Firebase auth errors through provisionError, whose generic tail
// told an operator "Nothing was created" about a workspace that had just been
// created — and invited a retry that could only ever return 409.
ok('the catch forks on whether provisioning succeeded',
  /created\s*\?\s*signInAfterCreateError\(err\)\s*:\s*provisionError\(err,/.test(signupSrc));
ok('...and `created` flips only after the server answered ok',
  /body\?\.ok[\s\S]{0,400}created = true/.test(signupSrc));

// ═══════════════════════════════════════════════════════════════════════════
section('THE TAP BUDGET — every screen must earn itself');
// ═══════════════════════════════════════════════════════════════════════════
eq('the password floor is stated once', signupMod.MIN_PW, 8);
ok('...and is at or above Firebase own floor of 6', signupMod.MIN_PW >= 6);

// ── THE TILE COUNT. The test was wrong; the screen was right. ──────────────
// This asserted `TILE_KEYS.length === 8` and failed on 9. Eight was never a
// design budget — it was the number of trades `trades.js` happened to define
// when the line was written, frozen into an assertion as though it were a
// rule. `property-maintenance` was added over there WITH ITS OWN PRICED PACK
// (Property inspection, General repairs, Unit turnover …), and this assertion
// was the only thing arguing it should stay unreachable. A price book that
// exists and cannot be chosen is a price book that does not exist.
//
// SO IT IS NOT A NUMBER ANY MORE. A hardcoded count can only ever be right
// until the next trade lands, and the failure mode is silent: whoever adds one
// sees a red line saying "eight, no more" and takes the path of least
// resistance, which is to leave their trade out of the picker. The rule that
// actually matters is TOTALITY — every trade in the registry is choosable, one
// way or another — so that is what is asserted, against the registry itself.
const tradesMod = await import(pathToFileURL(join(V2_SRC, 'lib', 'trades.js')).href);
const registryKeys = [...tradesMod.TRADE_KEYS];
const offered = [...signupMod.TILE_KEYS, signupMod.SOMETHING_ELSE];
eq('every trade in the registry can be chosen on S1',
  registryKeys.filter((k) => !offered.includes(k)).join(',') || '(none unreachable)',
  '(none unreachable)');
eq('...and S1 offers nothing the registry does not define',
  offered.filter((k) => !registryKeys.includes(k)).join(',') || '(none invented)',
  '(none invented)');
eq('...with no key offered twice', new Set(offered).size, offered.length);
eq('the generic pack is the quiet link, never a tile', signupMod.SOMETHING_ELSE, 'general');
ok('...and is not also in the tile grid',
  !signupMod.TILE_KEYS.includes(signupMod.SOMETHING_ELSE));
ok('every tile has a compiled fallback name so a rename cannot blank one',
  signupMod.TILE_KEYS.every((k) => !!signupMod.FALLBACK_NAMES[k]));
// The tiles are a RECOGNITION task. Past a certain count a grid stops being
// scanned and starts being read, which is the thing S1 is built to avoid — so
// there IS a ceiling, it is just far enough above today's count to be a real
// signal rather than a tripwire. Twelve is where two phone columns stop
// fitting above the fold at 375px.
ok('the tile grid stays scannable rather than becoming a list',
  signupMod.TILE_KEYS.length <= 12, signupMod.TILE_KEYS.length + ' tiles');

eq('an address with no TLD is rejected', signupMod.isValidSignupEmail('a@b'), false);
eq('an empty address is rejected', signupMod.isValidSignupEmail(''), false);
eq('null is rejected', signupMod.isValidSignupEmail(null), false);
eq('a spaced address is rejected', signupMod.isValidSignupEmail('a b@c.ca'), false);
eq('a real address is accepted', signupMod.isValidSignupEmail('sam@example.ca'), true);
eq('...with surrounding space', signupMod.isValidSignupEmail('  sam@example.ca '), true);
eq('the server is sent a lower-cased address',
  signupMod.normalizeSignupEmail('  SAM@Example.CA '), 'sam@example.ca');

const markup = signupSrc
  .replace(/<script[\s\S]*?<\/script>/gi, '')
  .replace(/<style[\s\S]*?<\/style>/gi, '')
  .replace(/<!--[\s\S]*?-->/g, '');
const inputCount = (markup.match(/<input\b/g) || []).length;
const submitCount = (markup.match(/type="submit"/g) || []).length;

// ── THE FIELD COUNT. The test was wrong; the screen was right. ─────────────
// This asserted four typed fields and failed on three. The fourth was S2's
// optional mobile number, and it was cut — correctly — by the rule this whole
// section is named after: a field whose own helper text admitted "Nothing
// texts anyone" is a field that can be filled in later, and a field that can
// be filled in later does not belong on the first screen. It is asked by name
// in the first-run guide's opening step instead, in Settings, where it can be
// checked against what actually prints on an invoice. That is a HANDOFF, and
// the assertion below is what proves it did not become a hole.
//
// Bending this back to 4 would have been the worst available outcome: an
// assertion demanding the return of a field the product deliberately removed.
eq('exactly three typed fields in the whole flow', inputCount, 3);
eq('...and they are business name, email, password',
  (markup.match(/id="su-(biz|email|pw)"/g) || []).sort().join(' '),
  'id="su-biz" id="su-email" id="su-pw"');
// The specific regression: the cut field trying to come back.
ok('the mobile number has not crept back onto the first screen',
  !/type="tel"|autocomplete="tel"|inputmode="tel"/.test(markup));
eq('exactly two Continue-shaped submits (S1 is a tap, not a form)', submitCount, 2);

// ── THE OPTIONAL MARKER. The test was stale, but its LAW was right. ────────
// `class="su-optional"` was the marker on that mobile field's label, so this
// assertion could only ever pass while the field existed — it was an assertion
// about one element, wearing the clothes of a rule. The rule underneath it is
// worth keeping and outlives any particular field: NOTHING ON THIS FLOW IS
// OPTIONAL, and if that ever stops being true the field says so out loud
// rather than letting someone guess whether they can skip it. Written as an
// implication so it holds in both worlds.
const claimsOptional = /\boptional\b/i.test(markup);
ok('no field is optional — and if one ever is, it is marked as such',
  !claimsOptional || /class="su-optional"/.test(markup));

// ── THE TAP BUDGET, as a number. ──────────────────────────────────────────
// FOUR taps from the sign-in card to a workspace, with three typed fields:
//   1  "Start a workspace" on the sign-in card (LoginScreen)
//   2  a trade tile on S1            — no Continue button, the tap IS the answer
//   3  "Continue" on S2              — after typing the business name
//   4  "Create workspace" on S3      — after typing email + password
// S4 is not a tap; it is the wait. Counted off the markup so a fourth screen
// or a stray confirm step cannot arrive unnoticed.
eq('three screens ask something, and the fourth only waits',
  (markup.match(/step === \d/g) || []).length, 3);
ok('S1 costs one tap — it has no submit of its own',
  /su-tiles[\s\S]{0,600}?su-tile[\s\S]{0,400}?pickTrade/.test(markup) &&
  !/step === 1[\s\S]*?type="submit"[\s\S]*?step === 2/.test(markup));
ok('S1 asks the one question that configures everything', /What do you do/.test(markup));
ok('the step count is a literal, not a ring', /Step \{step\} of 3/.test(markup));

// The anti-patterns this screen is defined against (spec §8).
ok('no revenue question', !/revenue/i.test(markup));
ok('no attribution question', !/how did you hear/i.test(markup));
ok('no upsell interstitial', !/limited.time|upgrade now|trial ends|save \d+%/i.test(markup));
ok('no credit card', !/card number|cvv|billing/i.test(markup));
ok('the covenant is on the first screen', /until you press send/.test(markup));

// Mobile law. UNVERIFIED-ON-DEVICE — this is source, not a phone.
ok('safe-area insets on all four edges', /safe-area-inset-top[\s\S]{0,200}safe-area-inset-left/.test(signupSrc));
ok('16px inputs clear the iOS zoom floor', /font-size:\s*16px/.test(signupSrc));
ok('44px tap targets are declared', /min-height:\s*44px/.test(signupSrc));
ok('a short viewport scrolls rather than clipping the submit', /overflow-y:\s*auto/.test(signupSrc));
ok('reduced motion is respected', /prefers-reduced-motion/.test(signupSrc));

// ── THE BREAKPOINTS. The test was wrong; the screen was right. ────────────
// This demanded `max-width: 359px` — a third breakpoint, on a screen whose
// house design law names exactly two (960 and 720) plus `hover: none`. It was
// asserting a violation. The stop was removed deliberately and the reasoning
// is in the stylesheet: `minmax(0, 1fr)` columns cannot overflow their track,
// so the two-column grid holds all the way down to 320px with a label wrapping
// onto a second line, which the 60px tile min-height already has room for.
//
// Arithmetic at 375px, which is the width this wave was held to: 375 − 40
// (shell) − 40 (card) − 2 (border) = 293px of content; two columns at an 8px
// gap = 142px each; less 28px of tile padding = 114px for the label. The
// longest two-column label, "Pressure washing", wraps to two lines at 12.5px —
// 2 × 16.9 + 24 = 58px, inside the 60px floor. "Property maintenance" is the
// ninth tile and takes the full row on its own, so it never sees 114px.
// UNVERIFIED-ON-DEVICE: this is arithmetic on a stylesheet, not a phone.
//
// So the assertion is inverted into the law itself. A third stop reappearing
// is the regression; its absence is the correct state.
const widthStops = [...signupSrc.matchAll(/max-width:\s*(\d+)px/g)]
  .map((m) => m[1]).filter((w) => w !== '420');   // 420 is the card's own cap
eq('the only width breakpoint on this screen is the law\'s 720',
  [...new Set(widthStops)].sort().join(','), '720');
ok('...and the tile grid needs no stop of its own — its columns cannot overflow',
  /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(signupSrc));
ok('hover is neutralised at the pointer, not at a width', /@media\s*\(hover:\s*none\)/.test(signupSrc));
// The regression that shipped once already: a press that takes the fill of the
// surface behind it, so the tile vanishes under the thumb at the moment of
// feedback. `--bg-2` IS `--panel-2-fill`, the card these sit on.
ok('a pressed tile never takes its own container\'s fill',
  !/\.su-tile:active\s*\{[^}]*background:\s*var\(--bg-2\)/.test(signupSrc));

// ═══════════════════════════════════════════════════════════════════════════
section('THE TWO DOORS — they must not contradict each other');
// ═══════════════════════════════════════════════════════════════════════════
// THE ADJUDICATION: Signup mints a WORKSPACE, Join mints a MEMBER of one.
// They are not alternatives and they never merge. The danger runs one way —
// a crew member who lands on Signup gets a complete, working, entirely WRONG
// workspace of their own, and nobody finds out until a payday; a boss who
// lands on Join has no code, is told so, and leaves. Signup SUCCEEDS at the
// wrong thing; Join FAILS at the wrong thing. So the rescue link runs one way.
const joinSrc = readFileSync(join(V2_SRC, 'routes', 'Join.svelte'), 'utf8');
const joinMarkup = joinSrc
  .replace(/<script[\s\S]*?<\/script>/gi, '')
  .replace(/<style[\s\S]*?<\/style>/gi, '')
  .replace(/<!--[\s\S]*?-->/g, '');

ok('signup offers the crew member the other door before the first tap',
  /su-crossroad[\s\S]{0,400}navigate\('\/join'\)/.test(markup));
ok('...using the words their boss used, not ours',
  /code your boss gave you/i.test(markup));
ok('...on S1, where the wrong workspace has not been started yet',
  markup.indexOf('su-crossroad') < markup.indexOf('step === 2'));
ok('...and only while the crew door is actually open',
  /\{#if CREW_INVITE_JOIN\}[\s\S]{0,600}su-crossroad/.test(markup));
ok('join does NOT link back — a screen that says what is wrong needs no rescue',
  !/navigate\('\/signup'\)/.test(joinSrc));

// RENDERED, not just present in the source. `CREW_INVITE_JOIN` is false in
// every build that exists, so this element has never once been on a screen —
// which is exactly the condition under which a regex-only assertion goes on
// passing over markup that would throw the moment the flag flipped. S1 is the
// default step, so a plain render is the whole test.
const s1Off = bodyOf(await loadComponent(join('routes', 'Signup.svelte'), { flags: { signup: true } }));
const s1On  = bodyOf(await loadComponent(join('routes', 'Signup.svelte'),
  { flags: { signup: true, join: true } }));
ok('S1 renders at all', /What do you do/.test(s1Off) && /su-tile/.test(s1Off));
ok('the crossroad is ABSENT while the crew door is shut', !/su-crossroad/.test(s1Off));
ok('...and PRESENT the moment it opens', /su-crossroad/.test(s1On));
ok('...carrying the sentence a crew member would recognise',
  /code your boss gave you/.test(s1On));
ok('...as a real button, not a dead span',
  /<button[^>]*su-crossroad-link/.test(s1On));
// Purely additive: the trade tiles and the "Something else" skip are the same
// bytes either way. Svelte's SSR wraps an `{#if}` in its own hydration comment
// markers, so those are stripped from BOTH sides before comparing — otherwise
// this measures the compiler rather than the screen.
const stripped = (s) => s.replace(/<p class="su-crossroad[\s\S]*?<\/p>/, '')
                         .replace(/<!--[\s\S]*?-->/g, '')
                         .replace(/\s+/g, ' ').trim();
eq('opening the crew door changes nothing else on S1', stripped(s1On), stripped(s1Off));
ok('both doors leave by the same exit', /onclick=\{onexit\}/.test(markup) &&
  /onclick=\{onexit\}/.test(joinMarkup));
ok('neither door asks a crew member for a password',
  !/type="password"/.test(joinMarkup));
ok('the crew door never receives one from the server either',
  /never contains a password/i.test(joinSrc));

// THE 404 COLLISION. `no-such-code` and "the function was never deployed" both
// arrive as 404, and `redeemError` matched the bad-code branch first — so on
// today's deployment, where `redeemInvite` does not exist, every crew member
// would be told their code was mistyped and sent to re-read six correct digits
// while their boss insisted the code was good. They are told apart by the
// BODY: our endpoint sends `error:'no-such-code'`, a missing one sends HTML
// that never parses, leaving the code empty.
const J = await loadComponent(join('routes', 'Join.svelte'));
ok('join exposes nothing it should not', typeof J === 'object');
ok('a bare 404 says the feature is off, not that the code is wrong',
  /switched on/i.test(joinSrc.match(/if \(!c && \(status === 404[\s\S]{0,220}/)?.[0] || ''));
ok('...and clears the crew member of blame outright',
  /your code is fine/i.test(joinSrc));
ok('...while a real no-such-code still blames the digits',
  /no-such-code'[\s\S]{0,200}doesn’t match anything/.test(joinSrc));
ok('the endpoint-missing branch is checked BEFORE the bad-code branch',
  joinSrc.indexOf('!c && (status === 404') < joinSrc.indexOf("c === 'no-such-code'"));

// ═══════════════════════════════════════════════════════════════════════════
section('DAY ONE — what the new operator is told about their own identity');
// ═══════════════════════════════════════════════════════════════════════════
const onboarding = await import(pathToFileURL(join(V2_SRC, 'lib', 'Onboarding.svelte')).href)
  .catch(() => null);
// Onboarding's module block is only reachable through the compiler, same as
// the others — a raw import of a .svelte file is not valid ESM.
const ob = await loadComponent(join('lib', 'Onboarding.svelte'));
const I = ob.identityStepState;

ok('identityStepState is exported for assertion', typeof I === 'function');

// THE REGRESSION THIS LOCKS. A brand-new tenant has answered nothing, so
// `name` is a gap — and the step must NOT close. The old check asked
// `!!businessName()`, which is true forever because the resolver falls back
// to the live business's real trading name.
const FRESH = [
  { key: 'name', severity: 'brand' },
  { key: 'tagline', severity: 'brand' },
  { key: 'phone', severity: 'contact' },
  { key: 'etransferEmail', severity: 'money' },
  { key: 'shortName', severity: 'internal' }
];
const fresh = I(FRESH, 'Collingwood Window Cleaning');
eq('a brand-new tenant does NOT get a green tick on "Make it yours"', fresh.done, false);
ok('...and is told what a customer would see', fresh.readout.length > 0);
ok('...naming the document the name prints on', /invoice/i.test(fresh.readout));
ok('...and warned that the money would go to someone else', /e-transfer/i.test(fresh.readout));
ok('...without printing the live business into a stranger workspace',
  !/Collingwood/i.test(fresh.readout + fresh.note));

// THE PRIME DIRECTIVE, as a day-one sentence. An operator who named their
// business but left the payment address on its compiled default is telling
// their customer to pay Sam. The step closes — they did the thing it asks —
// but it must say so out loud.
const paidToSam = I([{ key: 'etransferEmail', severity: 'money' }], 'North Ridge Gutters');
eq('a named operator closes the step', paidToSam.done, true);
ok('...and is signed off as themselves', /North Ridge Gutters/.test(paidToSam.note));
ok('...but the unset payment address is surfaced, not swallowed',
  /payment details still default/.test(paidToSam.note));
ok('...in the plainest possible terms',
  /send the money to someone else/i.test(paidToSam.readout));

// Legal-tier residue is real but quieter: the letterhead, not the money.
const legalOnly = I([{ key: 'businessNumber', severity: 'legal' }], 'North Ridge Gutters');
eq('a legal-only residue still closes the step', legalOnly.done, true);
ok('...and is named as tax detail, not payment', /tax details/.test(legalOnly.note));
ok('...describing the letterhead', /letterhead/i.test(legalOnly.readout));

// Cosmetic residue must NOT nag. Twenty unanswered fields on day one is
// mostly latitude and region code; a step that counts them is a step people
// learn to ignore.
const cosmetic = I([
  { key: 'tagline', severity: 'brand' },
  { key: 'latitude', severity: 'internal' },
  { key: 'serviceArea', severity: 'internal' }
], 'North Ridge Gutters');
eq('cosmetic gaps do not block the step', cosmetic.done, true);
eq('...and do not nag on the proof line', cosmetic.note, 'Signing off as North Ridge Gutters');
eq('...and produce nothing to read out', cosmetic.readout, '');

const done = I([], 'North Ridge Gutters');
eq('a fully configured operator closes it clean', done.done, true);
eq('...with no residue', done.note, 'Signing off as North Ridge Gutters');
eq('...and nothing left to read out', done.readout, '');

// THE HOUSE IS THE DEFAULT. Every compiled fallback is Sam's real, current
// identity — so an operator who answered the trading name WITH the house name
// is the house, and the unset money and legal fields are correctly his. He
// must not be told his customers would pay a stranger.
const HOUSE = 'Collingwood Window Cleaning';
const houseGaps = [
  { key: 'etransferEmail', severity: 'money' },
  { key: 'legalName', severity: 'legal' },
  { key: 'businessNumber', severity: 'legal' }
];
const house = I(houseGaps, HOUSE, HOUSE);
eq('the house closes the step', house.done, true);
eq('...with no false alarm on its own compiled values', house.note, `Signing off as ${HOUSE}`);
eq('...and nothing to read out', house.readout, '');
ok('...and is never told its customers would pay someone else',
  !/someone else/i.test(house.readout + house.note));
ok('...case and spacing do not defeat the match',
  I(houseGaps, '  collingwood window cleaning ', HOUSE).readout === '');

// The same gaps for anyone who is NOT the house are the real danger.
const tenant = I(houseGaps, 'North Ridge Gutters', HOUSE);
eq('a different operator with the same gaps is warned', tenant.done, true);
ok('...that the money would go to someone else',
  /send the money to someone else/i.test(tenant.readout));

// No house name supplied (an older caller, or a build with no default):
// fall back to warning. Silence is the wrong default when money is involved.
ok('an unknown house name still warns rather than going quiet',
  /someone else/i.test(I(houseGaps, HOUSE, undefined).readout));

// Degrading, not crashing. The guide renders over the dashboard; a throw here
// would take the whole authed app down with it.
eq('a missing gap list degrades to done', I(null, 'X').done, true);
eq('a garbage gap list degrades to done', I('nonsense', 'X').done, true);
ok('a nameless workspace still produces a sentence', typeof I([], '').note === 'string');

const obSrc = readFileSync(join(V2_SRC, 'lib', 'Onboarding.svelte'), 'utf8');
ok('the step reads the gap function, not the resolver',
  /tenantIdentityGaps\(\)/.test(obSrc));
ok('...and the live read is wrapped so the guide cannot crash the app',
  /try\s*\{[\s\S]{0,200}identityStepState\(tenantIdentityGaps\(\)/.test(obSrc));
ok('the paid step no longer prints "0 invoices paid" on a payment-only workspace',
  /payments logged/.test(obSrc));
ok('the guide still never blocks: no backdrop, no scroll lock, no focus trap',
  !/scroll-lock|focus-trap|role="dialog"/.test(obSrc));

// ═══════════════════════════════════════════════════════════════════════════
section('THE SIX HUMANS — the form they use every morning is untouched');
// ═══════════════════════════════════════════════════════════════════════════
const loginSrc = readFileSync(join(V2_SRC, 'lib', 'LoginScreen.svelte'), 'utf8');
const loginOff = bodyOf(await loadComponent(join('lib', 'LoginScreen.svelte')));

ok('the sign-in form renders with every flag off',
  /id="login-user"/.test(loginOff) && /id="login-pw"/.test(loginOff));
ok('no signup link is rendered while the flag is off', !/Start a workspace/.test(loginOff));
ok('a hand-typed /signup falls back to the sign-in form',
  /id="login-user"/.test(bodyOf(await loadComponent(join('lib', 'LoginScreen.svelte'), { pathname: '/signup' }))));
ok('the signup link appears the moment the flag is on',
  /Start a workspace/.test(bodyOf(await loadComponent(join('lib', 'LoginScreen.svelte'), { flags: { signup: true } }))));

// THE SHARED PASSWORD. Six people share one credential. Signup cannot make
// that worse — it mints a NEW workspace whose owner picks their own — and the
// two recovery paths are what let it stop. Guard all three.
ok('the shared password is not written in the login screen', !/cwc-2026/.test(loginSrc));
ok('the shared password is not written in the signup screen', !/cwc-2026/.test(signupSrc));
ok('the silent short-password expansion stays deleted', !/normalizePassword/.test(loginSrc));
ok('a real reset path exists for a real mailbox', /sendPasswordResetEmail/.test(loginSrc));
ok('the crew path files the request with the owner instead', /passwordResetRequest/.test(loginSrc));
ok('signup lets the new owner choose their own password',
  /autocomplete="new-password"/.test(signupSrc));

// ═══════════════════════════════════════════════════════════════════════════
console.log('');
console.log('─'.repeat(72));
if (outstanding.length) {
  console.log('OUTSTANDING — ' + outstanding.length + ' thing' +
    (outstanding.length === 1 ? '' : 's') + ' between this screen and a real customer:');
  for (const o of outstanding) console.log('  · ' + o);
  console.log('');
  console.log('  Owned by a scope this file cannot edit (the Cloud Function).');
  console.log('  Run with --strict the day the endpoint is deployed.');
  console.log('');
}
console.log('front door: ' + pass + ' passed, ' + failures.length + ' failed' +
  (outstanding.length ? ', ' + outstanding.length + ' outstanding' : ''));
if (failures.length) {
  console.log('\nfailures:');
  for (const f of failures) console.log('  - ' + f);
}
console.log('MOBILE: UNVERIFIED-ON-DEVICE. Server render, no viewport, no keyboard.');
console.log('─'.repeat(72));

const bad = failures.length + (STRICT ? outstanding.length : 0);
process.exit(bad ? 1 : 0);
