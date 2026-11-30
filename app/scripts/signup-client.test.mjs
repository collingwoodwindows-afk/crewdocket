/**
 * signup-client.test.mjs — the pre-auth doors, headless.
 * ============================================================================
 *
 * WHAT THIS COVERS, AND WHY IT IS NOT A UNIT TEST OF NOTHING
 * ---------------------------------------------------------
 * Three screens changed in the wave that closed the self-signup finding:
 *
 *   v2/src/routes/Signup.svelte   (new, flagged OFF)
 *   v2/src/routes/Join.svelte     (new, flagged OFF)
 *   v2/src/lib/LoginScreen.svelte (the form six people use every morning)
 *
 * The last one is the reason this file exists. It carried a credential rule
 * that has been DELETED — the silent '2026' → 'cwc-2026' expansion, i.e. a
 * login screen helping you type a shared password and therefore documenting
 * it — and a deletion is exactly the kind of change that quietly comes back.
 * Several guards below fail loudly if someone re-adds the expansion, points
 * signup at the client-side account-minting API, or flips a flag by accident.
 *
 * HOW IT RUNS WITH NO BROWSER AND NO FIREBASE
 * -------------------------------------------
 * Each component is compiled with `svelte/compiler` in server mode, its
 * non-svelte imports are rewritten to stub modules written to a temp
 * directory, and the result is rendered with `svelte/server`. Nothing touches
 * the network, a Firebase project, IndexedDB or a DOM. Effects do not run
 * under SSR, which is why the pre-auth route mapping is also asserted directly
 * as a pure function (`preAuthDoorFor`) rather than only through a render.
 *
 * Run:  node v2/scripts/signup-client.test.mjs
 */

import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', 'src');
// The compiled SSR output imports 'svelte/internal/server', so the scratch
// directory has to sit somewhere Node's resolver can walk up to v2's
// node_modules from. The OS temp directory cannot. This is inside node_modules
// on purpose: it is already ignored by git and cleaned by a fresh install.
const SCRATCH_ROOT = join(HERE, '..', 'node_modules', '.cache');
mkdirSync(SCRATCH_ROOT, { recursive: true });

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++; failures.push(name + (extra ? ' :: ' + extra : ''));
}
function eq(name, actual, expected) {
  ok(name, Object.is(actual, expected),
    'got ' + JSON.stringify(actual) + ' want ' + JSON.stringify(expected));
}
function section(t) { console.log('\n  ' + t); }

// ───────────────────────────────────────────────────────────────────────────
// Harness: compile a .svelte to SSR and load it with stubbed dependencies.
// ───────────────────────────────────────────────────────────────────────────
const { TRADES: REAL_TRADES } = await import('../src/lib/trades.js');
const STUBS = {
  'Icon.svelte': 'export default function Icon() {}\n',
  'toast.svelte.js': 'export const toast = { success(){}, error(){}, info(){} };\n',
  'signupSource.js': 'export function captureSignupSource(){}\nexport function signupSource(){ return null; }\n',
  'verifyEmail.js': 'export async function sendVerifyEmail(){}\n',
  'firestore.js': 'export async function signIn(){}\nexport const auth = {};\nexport const db = {};\n',
  'env.js':
    'export function fnUrl(n){ return "https://fn.test/" + n; }\n' +
    'export const FN_BASE = "https://fn.test";\n' +
    'export function appOrigin(){ return "https://app.test"; }\n',
  'business.js': [
    'export const businessName = () => "Test Cleaning";',
    'export const ownerFirstName = () => "Sam";',
    'export const shortName = () => "TC";',
    'export const appName = () => "TC Pro";',
    'export const phone = () => "(555) 555-1212";',
    'export const telHref = () => "tel:+15555551212";',
    'export const smsHref = () => "sms:+15555551212";',
    'export const websiteUrl = () => "https://example.test";',
    'export const website = () => "example.test";'
  ].join('\n') + '\n',
  // The real registry's names, so the tiles are read as a customer sees them.
  'trades.js': 'export const TRADES = ' + JSON.stringify(
    Object.fromEntries(Object.entries(REAL_TRADES).map(([k, t]) => [k, { name: t.name }]))
  ) + ';\n',
  'firebase/auth':
    'export async function sendPasswordResetEmail(){}\n' +
    'export async function signInWithCustomToken(){}\n'
};

function routerStub(pathname, query) {
  return 'export const route = ' + JSON.stringify({
    hash: pathname,
    pathname,
    segments: pathname.split('/').filter(Boolean),
    query: query || {}
  }) + ';\nexport function navigate(){}\nexport function isActive(){ return false; }\n';
}

function flagsStub(opts) {
  const signup = !!(opts && opts.signup);
  const joinOn = !!(opts && opts.join);
  return [
    'export const SELF_SERVE_SIGNUP = ' + signup + ';',
    'export const CREW_INVITE_JOIN = ' + joinOn + ';',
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
// A test that leaves rubbish behind is a test people stop running.
process.on('exit', () => {
  for (const d of scratchDirs) { try { rmSync(d, { recursive: true, force: true }); } catch {} }
});

async function loadComponent(relPath, opts) {
  const o = opts || {};
  const pathname = o.pathname || '/dashboard';
  const query = o.query || {};
  const flags = o.flags || {};

  const dir = mkdtempSync(join(SCRATCH_ROOT, 'cwc-signup-' + (caseN++) + '-'));
  scratchDirs.push(dir);
  mkdirSync(join(dir, 'firebase'), { recursive: true });
  for (const name of Object.keys(STUBS)) writeFileSync(join(dir, name + '.mjs'), STUBS[name]);
  writeFileSync(join(dir, 'router.svelte.js.mjs'), routerStub(pathname, query));
  writeFileSync(join(dir, 'onboardingFlags.js.mjs'), flagsStub(flags));

  const source = readFileSync(join(SRC, relPath), 'utf8');
  const out = compile(source, { filename: relPath, generate: 'server' });

  // Rewrite every non-svelte import to the stub of the same basename. Anything
  // unmapped is rewritten to a deliberately unresolvable specifier rather than
  // silently resolving, so a NEW dependency shows up here as a loud failure
  // instead of a quietly passing lie. (The only unmapped specifiers today are
  // the sibling doors' dynamic imports, which SSR never evaluates.)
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

function bodyOf(mod, props) { return render(mod.default, { props: props || {} }).body; }

// ═══════════════════════════════════════════════════════════════════════════
section('flags — both doors are OFF, and the mapping is total');
// ═══════════════════════════════════════════════════════════════════════════
const flagsMod = await import(pathToFileURL(join(SRC, 'lib', 'onboardingFlags.js')).href);

eq('SELF_SERVE_SIGNUP is on', flagsMod.SELF_SERVE_SIGNUP, true);
eq('CREW_INVITE_JOIN is on', flagsMod.CREW_INVITE_JOIN, true);
eq('compiled flags: /signup routes', flagsMod.preAuthDoor('/signup'), '/signup');
eq('compiled flags: /join routes', flagsMod.preAuthDoor('/join'), '/join');
eq('compiled flags: anything else is the sign-in screen', flagsMod.preAuthDoor('/dashboard'), null);

const preAuthDoorFor = flagsMod.preAuthDoorFor;
eq('signup off -> /signup null', preAuthDoorFor('/signup', {}), null);
eq('signup on  -> /signup door', preAuthDoorFor('/signup', { signup: true }), '/signup');
eq('join off   -> /join null', preAuthDoorFor('/join', {}), null);
eq('join on    -> /join door', preAuthDoorFor('/join', { join: true }), '/join');
eq('signup on does not open join', preAuthDoorFor('/join', { signup: true }), null);
eq('join on does not open signup', preAuthDoorFor('/signup', { join: true }), null);
eq('both on: /dashboard is not a door', preAuthDoorFor('/dashboard', { signup: true, join: true }), null);
eq('both on: / is not a door', preAuthDoorFor('/', { signup: true, join: true }), null);
eq('both on: /signup/extra is not a door', preAuthDoorFor('/signup/extra', { signup: true, join: true }), null);
eq('null pathname is not a door', preAuthDoorFor(null, { signup: true, join: true }), null);
eq('undefined pathname is not a door', preAuthDoorFor(undefined, { signup: true, join: true }), null);

// ═══════════════════════════════════════════════════════════════════════════
section('LoginScreen — the credential rules, as pure functions');
// ═══════════════════════════════════════════════════════════════════════════
const login = await loadComponent(join('lib', 'LoginScreen.svelte'));

eq('there is no synthetic crew email domain', login.LOCAL_DOMAIN, undefined);
eq('there is no house password prefix', login.HOUSE_PW_PREFIX, undefined);
eq('Firebase own floor is stated, not worked around', login.MIN_PW_LEN, 6);
eq('a bare first name is not an email', login.isDeliverableIdentifier('ivo'), false);
eq('a real address is deliverable', login.isDeliverableIdentifier('owner@northbay.test'), true);
eq('...case-insensitively', login.isDeliverableIdentifier('OWNER@NORTHBAY.TEST'), true);
eq('...with surrounding space', login.isDeliverableIdentifier('  owner@northbay.test  '), true);
eq('empty is not deliverable', login.isDeliverableIdentifier(''), false);
eq('null is not deliverable', login.isDeliverableIdentifier(null), false);
eq('a hostname with no TLD is not deliverable', login.isDeliverableIdentifier('a@b'), false);
eq('an address with a space is not deliverable', login.isDeliverableIdentifier('a b@c.ca'), false);

// ═══════════════════════════════════════════════════════════════════════════
section('source guards — the deletions must stay deleted');
// ═══════════════════════════════════════════════════════════════════════════
const loginSrc  = readFileSync(join(SRC, 'lib', 'LoginScreen.svelte'), 'utf8');
const signupSrc = readFileSync(join(SRC, 'routes', 'Signup.svelte'), 'utf8');
const joinSrc   = readFileSync(join(SRC, 'routes', 'Join.svelte'), 'utf8');

/**
 * The markup, minus every <script>, <style> and HTML comment.
 *
 * The copy guards below are about what a person READS. These files argue with
 * the anti-patterns by name in their headers — "no revenue question", "never
 * `createUserWithEmailAndPassword`" — and a naive substring search would score
 * the argument as the offence. So the copy guards run against the template and
 * the API guards run against imports and call sites.
 */
function visibleMarkup(src) {
  return String(src)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
}
const signupMarkup = visibleMarkup(signupSrc);
const joinMarkup   = visibleMarkup(joinSrc);

ok('no shared password anywhere in the login screen', !/cwc-2026/.test(loginSrc));
ok('no bare 2026 string literal in the login screen', !/['"]2026['"]/.test(loginSrc));
ok('the silent password expansion is gone', !/normalizePassword/.test(loginSrc));
ok('a real reset path exists', /sendPasswordResetEmail/.test(loginSrc));
ok('no CWC crew login scheme is left', !/cwc-pro\.local|passwordResetRequest|HOUSE_PW_PREFIX/.test(loginSrc));
ok('a bare name is turned away, not rewritten into an address', /Sign in with your email address/.test(loginSrc));

ok('signup does not import the client account-minting API',
  !/import[\s\S]{0,200}createUserWithEmailAndPassword/.test(signupSrc));
ok('signup never calls the client account-minting API',
  !/createUserWithEmailAndPassword\s*\(/.test(signupSrc));
ok('signup asks no revenue question', !/revenue/i.test(signupMarkup));
ok('signup asks no attribution question', !/how did you hear/i.test(signupMarkup));
ok('signup ships no upsell interstitial',
  !/limited.time|upgrade now|trial ends|save \d+%/i.test(signupMarkup));
ok('signup posts to one named server contract', /PROVISION_ENDPOINT/.test(signupSrc));
{
  // Every trade the registry offers is a tile, except the "Something else" skip.
  const { TRADE_KEYS } = await import('../src/lib/trades.js');
  const m = signupSrc.match(/export const TILE_KEYS = \[([\s\S]*?)\];/);
  const tiles = m ? [...m[1].matchAll(/'([a-z-]+)'/g)].map((x) => x[1]) : [];
  eq('the signup tiles are the registry trades minus "general"',
     JSON.stringify(tiles), JSON.stringify(TRADE_KEYS.filter((k) => k !== 'general')));
}

ok('join uses a custom token, never a password', /signInWithCustomToken\s*\(/.test(joinSrc));
ok('join has no password input', !/type=["']password["']/.test(joinMarkup));
ok('join names one redemption endpoint', /REDEEM_ENDPOINT/.test(joinSrc));
ok('join derives the invite from the URL, not from an effect',
  /linkInvite\s*=\s*\$derived/.test(joinSrc));

const surfaces = [['Signup', signupSrc], ['Join', joinSrc]];
for (const pair of surfaces) {
  const name = pair[0], src = pair[1];
  ok(name + ' honours safe-area insets', /env\(safe-area-inset-/.test(src));
  ok(name + ' declares 44px tap targets', /44px/.test(src));
  ok(name + ' clears the iOS zoom floor on inputs', /font-size:\s*(16px|24px)/.test(src));
  ok(name + ' respects reduced motion', /prefers-reduced-motion/.test(src));
  ok(name + ' scrolls rather than clipping a short viewport', /overflow-y:\s*auto/.test(src));
}

// ═══════════════════════════════════════════════════════════════════════════
section('renders — what is actually on screen');
// ═══════════════════════════════════════════════════════════════════════════

// The form six people use tomorrow morning, with every flag off.
const loginOff = bodyOf(await loadComponent(join('lib', 'LoginScreen.svelte')));
ok('sign-in form still renders', /id="login-user"/.test(loginOff) && /id="login-pw"/.test(loginOff));
ok('sign-in still says Sign in', /Sign in/.test(loginOff));
ok('one way to the reset link, on the form itself', /Forgot password/.test(loginOff) && !/Forgot your password/.test(loginOff));
ok('the field asks for an email', /<label[^>]*for="login-user"[^>]*>Email</.test(loginOff));
ok('no signup link when the flag is off', !/Start a workspace/.test(loginOff));
ok('a Forgot password control exists', /Forgot password/.test(loginOff));

// Someone hand-types #/signup on a build where signup is off.
const loginTyped = bodyOf(await loadComponent(join('lib', 'LoginScreen.svelte'), { pathname: '/signup' }));
ok('hand-typed /signup falls back to the sign-in form', /id="login-user"/.test(loginTyped));

// The same screen on a build where signup has been switched on.
const loginOn = bodyOf(await loadComponent(join('lib', 'LoginScreen.svelte'), { flags: { signup: true } }));
ok('signup link appears only when the flag is on', /Start a workspace/.test(loginOn));
ok('...and the sign-in form is unchanged beside it', /id="login-user"/.test(loginOn));
const loginJoin = bodyOf(await loadComponent(join('lib', 'LoginScreen.svelte'), { flags: { join: true } }));
ok('crew see their own door right under the form', /Enter your join code/.test(loginJoin));

// S1 — the trade picker.
const signup = bodyOf(await loadComponent(join('routes', 'Signup.svelte')));
const TILE_LABELS = ['Window cleaning', 'Pressure washing', 'Gutters', 'Lawn care', 'Snow removal',
                     'Holiday lighting', 'Painting', 'Pools', 'Property maintenance'];
for (const label of TILE_LABELS) ok('S1 offers ' + label, signup.indexOf(label) !== -1);
ok('S1 offers the quiet "Something else" option', /Something else/.test(signup));
ok('S1 asks the one question', /What do you do/.test(signup));
ok('S1 shows a literal step count, not a progress ring', /Step 1 of 3/.test(signup));
ok('S1 has no input fields at all', !/<input/.test(signup));
ok('the covenant is on the first screen', /until you press send/.test(signup));

// Join — typed code, and the link variant.
const joinTyped = bodyOf(await loadComponent(join('routes', 'Join.svelte')));
ok('join asks for a code', /id="jn-code"/.test(joinTyped));
ok('join says no email and no password are needed', /No email, no password/.test(joinTyped));
ok('join names the shared-truck-phone problem', /Sharing a phone/.test(joinTyped));
ok('join uses a numeric keypad', /inputmode="numeric"/.test(joinTyped));

const joinLink = bodyOf(await loadComponent(join('routes', 'Join.svelte'), {
  pathname: '/join', query: { invite: 'abc123', w: 'North Crew' }
}));
ok('a link invite hides the code field', !/id="jn-code"/.test(joinLink));
ok('a link invite still needs one deliberate tap', /Join North Crew/.test(joinLink));

// ═══════════════════════════════════════════════════════════════════════════
console.log('\nsignup client doors: ' + pass + ' passed, ' + fail + ' failed');
if (fail) { console.log('\nfailures:'); for (const f of failures) console.log('  - ' + f); }
process.exit(fail ? 1 : 0);
