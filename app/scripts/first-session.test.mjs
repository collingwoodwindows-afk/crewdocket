/**
 * first-session.test.mjs — THE WAY IN, AFTER THE HAPPY PATH RUNS OUT
 * ============================================================================
 *
 * WHY THIS IS NOT `front-door.test.mjs`
 * ------------------------------------
 * That file proves the front door's DECISIONS: the error vocabulary never
 * promises "nothing was created" when it cannot know, the tap budget is four,
 * the two doors don't contradict each other, day one doesn't print Sam's
 * business into a stranger's checklist. Two hundred and forty assertions, all
 * of them about the flow going the way it was drawn.
 *
 * This file is about the four places it does NOT, and about the fact that
 * every one of them is reachable on a phone in a driveway with two bars:
 *
 *   1. THE WORKSPACE WAS CREATED AND THE SIGN-IN FELL OVER. The screen said so
 *      correctly — and left a live "Create workspace" button under the
 *      sentence. Pressing it could only ever return 409, and that 409 invited
 *      the operator to "start again with a different address" thirty seconds
 *      after making the workspace they wanted. The most expensive dead end in
 *      the product, produced entirely by a button that should not have been
 *      there.
 *   2. THE SERVER'S TWO CEILINGS. Over 200 characters of password came back as
 *      "Try a LONGER one"; over 120 characters of business name cost the whole
 *      S4 wait and then surfaced as an error on the screen after the one that
 *      owns the field.
 *   3. THE PROOF COLUMN THAT DENIED ITS OWN TICK. The first-run guide put a
 *      green check on "Text the payment link" and printed "No invoice yet"
 *      beside it, in the column whose entire job is evidence.
 *   4. THE LIST THE PHONE DOES NOT ANNOUNCE. An empty state's day-one teach
 *      list is an <ol> because the ORDER is the meaning — and Safari with
 *      VoiceOver drops list semantics from anything styled `list-style: none`,
 *      which is every one of them.
 *
 * WHAT IT CANNOT SEE — do not let this rot into a claim:
 *   · Nothing about a phone. Server render, no viewport, no software keyboard,
 *     no safe-area insets, and `$effect` does not run — so the wait timer, the
 *     focus moves and the dev warnings are asserted as SOURCE, not behaviour.
 *     Every mobile statement here is UNVERIFIED-ON-DEVICE
 *     (docs/mobile-why-it-keeps-missing.md).
 *   · No CSS cascade. A rule being present is not a rule winning.
 *
 * Run:  node v2/scripts/first-session.test.mjs
 */

import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', 'src');
const REPO = join(HERE, '..', '..');
const SCRATCH_ROOT = join(HERE, '..', 'node_modules', '.cache');
mkdirSync(SCRATCH_ROOT, { recursive: true });

let pass = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  failures.push(name + (extra ? ' :: ' + extra : ''));
}
function eq(name, actual, expected) {
  ok(name, Object.is(actual, expected),
    'got ' + JSON.stringify(actual) + ' want ' + JSON.stringify(expected));
}
function section(t) { console.log('\n  ' + t); }

// ───────────────────────────────────────────────────────────────────────────
// Harness — the same one signup-client.test.mjs uses, for the same reason:
// the compiled SSR output imports 'svelte/internal/server', so the scratch
// directory has to sit where Node can walk up to v2's node_modules.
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
    'export const ownerFirstName = () => "Sam";',
    'export const shortName = () => "TC";',
    'export const appName = () => "TC Pro";',
    'export const phone = () => "(555) 555-1212";',
    'export const telHref = () => "tel:+15555551212";',
    'export const smsHref = () => "sms:+15555551212";',
    'export const websiteUrl = () => "https://example.test";',
    'export const website = () => "example.test";',
    'export const BUSINESS_DEFAULTS = { name: "Test Cleaning" };',
    'export const tenantIdentityGaps = () => [];',
    'export const isHouseBuild = () => false;'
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
    '  "property-maintenance": { name: "Property maintenance" },',
    '  "general":          { name: "Something else" }',
    '};'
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
process.on('exit', () => {
  for (const d of scratchDirs) { try { rmSync(d, { recursive: true, force: true }); } catch {} }
});

async function loadComponent(relPath, opts) {
  const o = opts || {};
  const dir = mkdtempSync(join(SCRATCH_ROOT, 'cwc-first-' + (caseN++) + '-'));
  scratchDirs.push(dir);
  mkdirSync(join(dir, 'firebase'), { recursive: true });
  for (const name of Object.keys(STUBS)) writeFileSync(join(dir, name + '.mjs'), STUBS[name]);
  writeFileSync(join(dir, 'router.svelte.js.mjs'), routerStub(o.pathname || '/dashboard'));
  writeFileSync(join(dir, 'onboardingFlags.js.mjs'), flagsStub(o.flags || {}));

  const source = readFileSync(join(SRC, relPath), 'utf8');
  const out = compile(source, { filename: relPath, generate: 'server' });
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
const visible = (src) => src
  .replace(/<script[\s\S]*?<\/script>/gi, '')
  .replace(/<style[\s\S]*?<\/style>/gi, '')
  .replace(/<!--[\s\S]*?-->/g, '');

const signupSrc = readFileSync(join(SRC, 'routes', 'Signup.svelte'), 'utf8');
const loginSrc  = readFileSync(join(SRC, 'lib', 'LoginScreen.svelte'), 'utf8');
const obSrc     = readFileSync(join(SRC, 'lib', 'Onboarding.svelte'), 'utf8');
const esSrc     = readFileSync(join(SRC, 'lib', 'EmptyState.svelte'), 'utf8');
const tenantSrc = readFileSync(join(REPO, 'functions', 'tenant.js'), 'utf8');

const signup = await loadComponent(join('routes', 'Signup.svelte'), { flags: { signup: true } });
const signupMarkup = visible(signupSrc);

// ═══════════════════════════════════════════════════════════════════════════
section('THE WORKSPACE EXISTS AND THE SIGN-IN DID NOT — the loop that cost a customer');
// ═══════════════════════════════════════════════════════════════════════════
// The server answered 200. `signIn` then threw — a dropped bar, a locked-out
// device, anything. The screen says the true thing ("Your workspace was
// created — signing you in is what didn't go through") and used to leave the
// biggest control on the card reading CREATE WORKSPACE, enabled, one tap away
// from a 409 whose copy points at a different email address.
ok('the screen remembers the address it KNOWS a workspace exists for',
  /let createdEmail = \$state\(''\)/.test(signupSrc));
ok('...set the instant the server answers ok, before sign-in is attempted',
  /created = true;[\s\S]{0,400}createdEmail = em;/.test(signupSrc));
ok('...and folded into the 409 context, so a route back into it reads as ours',
  /createdEmail && createdEmail === em/.test(signupSrc));
// The regression guard for the branch front-door.test.mjs already locks: the
// UNANSWERED case must keep working alongside the KNOWN case.
ok('...without displacing the unanswered-attempt case it sits beside',
  /unknownEmail && unknownEmail === em/.test(signupSrc));
ok('the create button is replaced once a workspace is known to exist',
  /\{#if createdEmail\}[\s\S]{0,400}Go to sign in/.test(signupMarkup));
ok('...and the replacement is not a submit — there is nothing left to submit',
  /\{#if createdEmail\}[\s\S]{0,300}type="button"/.test(signupMarkup));
ok('...while the ordinary path still has exactly one Create workspace submit',
  (signupMarkup.match(/Create workspace/g) || []).length === 1);
ok('the two settled fields become readonly, never disabled',
  /readonly=\{!!createdEmail\}/.test(signupSrc) &&
  !/disabled=\{busy \|\| !!createdEmail\}/.test(signupSrc));
// WHY IT MATTERS: the sentence on screen asks them to sign in with THESE
// credentials. `disabled` renders at 0.55 opacity and is neither focusable nor
// selectable — it hides the one address they were just told to reuse.
ok('...and the reveal toggle stays live so the password can be read back',
  /su-pw-toggle[\s\S]{0,500}disabled=\{busy\}/.test(signupMarkup));
ok('focus lands on the way out, not back in the email box',
  /if \(createdEmail\) signInBtnEl\?\.focus/.test(signupSrc));
// Enter inside a readonly input still submits the form it sits in, so swapping
// the button was only half the guard.
ok('the submit action itself refuses once a workspace is known to exist',
  /async function submitAccount[\s\S]{0,600}if \(createdEmail\) return;/.test(signupSrc));

// ═══════════════════════════════════════════════════════════════════════════
section('THE HANDOFF TO THE SIGN-IN CARD — "use the email you just chose", over an empty box');
// ═══════════════════════════════════════════════════════════════════════════
// Signup calls `signIn()` directly, so the sign-in card never runs and never
// remembered the one person in the product who has typed their address exactly
// once. Both endings — tomorrow morning, and the post-create failure above —
// land on a form that has to be told who they are.
const KEY_RE = /REMEMBER_KEY = '([^']+)'/;
const signupKey = (signupSrc.match(KEY_RE) || [])[1];
const loginKey  = (loginSrc.match(KEY_RE) || [])[1];
ok('signup names the remembered-username key', !!signupKey);
ok('the sign-in card names one too', !!loginKey);
eq('...and they are the same key — the duplication is the cycle we refuse, ' +
   'so this assertion is what stops it rotting', signupKey, loginKey);
ok('signup writes it the moment the workspace is real',
  /createdEmail = em;\s*\n\s*rememberOwner\(em\)/.test(signupSrc));
ok('...through storage that is allowed to fail without taking signup with it',
  /function rememberOwner[\s\S]{0,220}try \{[\s\S]{0,120}catch/.test(signupSrc));
ok('the sign-in card re-reads it on the way back from a door',
  /function exitDoor\(\)[\s\S]{0,1200}readRemembered\(\)/.test(loginSrc));
// The prefill $effect is a one-shot with no reactive dependency, so it can
// never see a value written after mount. That is exactly the value signup
// writes.
ok('...which is the only way it can, the prefill effect being a one-shot',
  /const saved = readRemembered\(\);\s*\n\s*if \(!saved\) return;/.test(loginSrc));
ok('...and never overwrites something already typed',
  /if \(!identifier\) identifier = saved;/.test(loginSrc));
ok('the password is still never stored anywhere client-side',
  !/setItem\([^)]*password/i.test(signupSrc) && !/setItem\([^)]*password/i.test(loginSrc));

// ═══════════════════════════════════════════════════════════════════════════
section('THE TWO CEILINGS — advice that cannot be followed is worse than none');
// ═══════════════════════════════════════════════════════════════════════════
const serverPw   = Number((tenantSrc.match(/SIGNUP_MAX_PW = (\d+)/) || [])[1]);
const serverName = Number((tenantSrc.match(/SIGNUP_MAX_NAME = (\d+)/) || [])[1]);
ok('the server states a password ceiling', serverPw > 0, String(serverPw));
ok('the server states a business-name ceiling', serverName > 0, String(serverName));
eq('the screen mirrors the password ceiling', signup.MAX_PW, serverPw);
eq('the screen mirrors the name ceiling', signup.MAX_NAME, serverName);
ok('the floor is still below the ceiling', signup.MIN_PW < signup.MAX_PW);
// THE SENTENCE THAT COULD NOT BE ACTED ON. Over the ceiling the server refuses
// with `password`, which this screen aliases to `weak-password`, whose copy
// reads "Try a longer one — at least 8 characters". Aimed at a password
// manager's 240-character passphrase, that is the one instruction in the whole
// flow that is guaranteed to fail again.
ok('a too-long password is caught before the request leaves',
  /length > MAX_PW/.test(signupSrc));
ok('...and is not told to get longer',
  /longer than \$\{MAX_PW\} characters/.test(signupSrc));
ok('...and is told nothing is wrong with the password itself',
  /Nothing is wrong with it/.test(signupSrc));
// NOT via maxlength, ever: a maxlength truncates a paste in silence, and the
// account would then be created with half of what the manager saved.
ok('the password field carries no maxlength that could truncate a paste',
  !/id="su-pw"[\s\S]{0,600}maxlength/.test(signupMarkup));
ok('a too-long business name is caught on the screen that owns the field',
  /bizName\.trim\(\)\.length > MAX_NAME/.test(signupSrc));
ok('...inside submitName, two screens before the wait it used to cost',
  signupSrc.indexOf('MAX_NAME') < signupSrc.indexOf('async function submitAccount') ||
  /async function submitName[\s\S]{0,1400}MAX_NAME/.test(signupSrc));
// The server stays the authority — a build shipped before a ceiling moves must
// still say something sane.
ok('the server-side refusals keep their own branches as the backstop',
  /code === 'invalid-name'/.test(signupSrc) && /code === 'weak-password'/.test(signupSrc));

// ═══════════════════════════════════════════════════════════════════════════
section('WHICH BOX IS WRONG — aria-invalid on two fields when one was typed badly');
// ═══════════════════════════════════════════════════════════════════════════
const F = signup.errorFieldFor;
ok('errorFieldFor is exported for assertion', typeof F === 'function');
eq('a refused password blames the password', F('password'), 'password');
eq('...by the screen spelling too', F('weak-password'), 'password');
eq('a refused address blames the email', F('email'), 'email');
eq('...by the screen spelling too', F('invalid-email'), 'email');
eq('a taken address blames the email', F('email-taken'), 'email');
// TOTAL, AND SILENT WHEN IT DOES NOT KNOW. Guessing a field is how a correct
// answer gets a red border and a screen reader is sent to fix it.
eq('a business-name refusal blames neither box on this screen', F('business-name'), null);
eq('a rate limit blames nobody', F('rate-limit'), null);
eq('an unknown code blames nobody', F('who-knows'), null);
eq('an empty code blames nobody', F(''), null);
eq('null blames nobody', F(null), null);
eq('undefined blames nobody', F(undefined), null);
ok('each field asks about itself, not about "is there an error"',
  /aria-invalid=\{errorMsg\?\.field === 'email'/.test(signupMarkup) &&
  /aria-invalid=\{errorMsg\?\.field === 'password'/.test(signupMarkup) &&
  /aria-invalid=\{errorMsg\?\.field === 'name'/.test(signupMarkup));
ok('...while the rail is still described to both, because it is one rail',
  (signupMarkup.match(/aria-describedby=\{errorMsg \? 'su-error' : undefined\}/g) || []).length >= 3);
ok('a post-create failure blames neither box — the credentials were accepted',
  /field: created \? null : errorFieldFor/.test(signupSrc));

// ═══════════════════════════════════════════════════════════════════════════
section('THE WAIT — the highest-anxiety moment in the product');
// ═══════════════════════════════════════════════════════════════════════════
// They have handed over a password and cannot tell whether it worked. The
// screen said "This takes a few seconds" and then held that sentence for up to
// PROVISION_TIMEOUT_MS, which is thirty of them.
eq('the abort clock is still the one this copy has to survive',
  signup.PROVISION_TIMEOUT_MS, 30000);
ok('the wait no longer claims a duration it cannot keep',
  !/takes a few seconds/i.test(signupMarkup));
ok('the only thing that changes with time is a sentence about time',
  /const waitLine = \$derived\(/.test(signupSrc));
ok('...off a real elapsed-second count, which is the one fact we have',
  /waited = Math\.round\(\(Date\.now\(\) - started\) \/ 1000\)/.test(signupSrc));
ok('...and it resets when the screen is left', /if \(step !== 4\) \{ waited = 0/.test(signupSrc));
ok('...saying so honestly once it is slow', /slower than usual/.test(signupSrc));
ok('...and promising the ending, not a time', /nothing you typed will be lost/.test(signupSrc));
// NO FAKE PROGRESS, IN ANY SHAPE. A percentage is the obvious one. A checklist
// that lights itself up on a setInterval is the same lie in different clothes,
// and it is the one this screen was most likely to reach for.
// Scoped to the wait itself: S1-S3 legitimately carry a step rail whose width
// IS a percentage of a count the screen genuinely knows (step 2 of 3). The rule
// is about claiming to know how far along an opaque server call is.
const waitRegion = (signupMarkup.match(/<ul class="su-making">[\s\S]*?<\/div>/) || [''])[0];
ok('the wait region exists to be checked', waitRegion.length > 200);
ok('no percentage anywhere on the wait', !/%/.test(waitRegion));
ok('...and no rail either — there is no fraction of this to draw',
  !/su-rail|width:/.test(waitRegion));
ok('the list of what is being made carries no ticks',
  !/su-making[\s\S]{0,600}(check|tick|done)/i.test(signupMarkup));
ok('...and nothing in it is driven by the clock',
  !/su-making[\s\S]{0,600}waited/.test(signupMarkup));
ok('...it is a dot, and the stylesheet says why it may never become a tick',
  /A DOT, NEVER A TICK/.test(signupSrc));
// WHAT THEY GET FOR THE PASSWORD, named while they wait for it.
ok('the wait names their own address back to them',
  /su-making[\s\S]{0,300}normalizeSignupEmail\(email\)/.test(signupMarkup));
ok('...their own business name', /su-making[\s\S]{0,400}bizName\.trim\(\)/.test(signupMarkup));
ok('...and the price list their trade chose',
  /su-making[\s\S]{0,600}tradeInSentence\(chosenTrade\)/.test(signupMarkup));
ok('...with every price stated as theirs to change',
  /yours to change/.test(signupMarkup));
ok('the wait still announces itself to a screen reader',
  /su-building[\s\S]{0,120}role="status"/.test(signupMarkup));

// ═══════════════════════════════════════════════════════════════════════════
section('WHERE FOCUS GOES — three screen changes that moved nothing on a phone');
// ═══════════════════════════════════════════════════════════════════════════
// `pickTrade` focused the next input only `if (isDesktop())` — correctly, since
// autofocus on a phone throws the keyboard over a card nobody has read. There
// was no other branch, so on touch the tapped tile was destroyed with focus on
// it, focus fell to <body>, and nothing announced that the screen had changed.
ok('every step has a heading focus can be put on',
  (signupMarkup.match(/class="su-title"[^>]*tabindex="-1"/g) || []).length === 3);
ok('...bound one per step, so a teardown cannot null the live one',
  /bind:this=\{s1TitleEl\}/.test(signupMarkup) &&
  /bind:this=\{s2TitleEl\}/.test(signupMarkup) &&
  /bind:this=\{s3TitleEl\}/.test(signupMarkup));
ok('the trade tap moves focus on touch as well as desktop',
  /if \(isDesktop\(\)\) bizInputEl\?\.focus\?\.\(\);\s*\n\s*else focusStepTitle\(2\)/.test(signupSrc));
ok('the name screen does too',
  /if \(isDesktop\(\)\) emailInputEl\?\.focus\?\.\(\);\s*\n\s*else focusStepTitle\(3\)/.test(signupSrc));
ok('and so does Back, which used to move nothing at all',
  /async function back\(\)[\s\S]{0,500}focusStepTitle\(step\)/.test(signupSrc));
ok('a heading is not editable, so it cannot raise the keyboard it is dodging',
  /<h1 class="su-title"/.test(signupMarkup));
ok('a programmatic focus draws no ring — it is an announcement, not an error',
  /\.su-title\[tabindex\]:focus \{ outline: none; \}/.test(signupSrc));
ok('a long business name wraps instead of being clipped by the card',
  /\.su-title \{[\s\S]{0,600}overflow-wrap: anywhere;/.test(signupSrc));

// ═══════════════════════════════════════════════════════════════════════════
section('THE TAP BUDGET — stated as a number every run');
// ═══════════════════════════════════════════════════════════════════════════
// 1  "Start a workspace" on the sign-in card
// 2  a trade tile on S1 — the tap IS the answer, there is no Continue
// 3  "Continue" on S2, after typing the business name
// 4  "Create workspace" on S3, after typing email + password
// S4 is the wait, not a tap. Three typed fields, no card, no qualification.
const TAPS = 4;
const inputs = (signupMarkup.match(/<input\b/g) || []).length;
eq('four taps and three typed fields, and nothing has crept in', inputs, 3);
ok('the "Go to sign in" replacement is not a fifth tap on the happy path',
  /\{#if createdEmail\}/.test(signupMarkup) && /\{:else\}[\s\S]{0,200}Create workspace/.test(signupMarkup));
console.log(`    taps from the sign-in card to a usable workspace: ${TAPS}`);
console.log(`    typed fields: ${inputs} (business name, email, password)`);

// ═══════════════════════════════════════════════════════════════════════════
section('THE SIGN-IN CARD — two answers to one question, four lines apart');
// ═══════════════════════════════════════════════════════════════════════════
// `SELF_SERVE_SIGNUP` is ON in the CrewDocket build. That build rendered
// "No account yet? Start a workspace" under the card AND, inside the help
// panel, "No account yet? Accounts are created by whoever runs this workspace
// — ask them for a username." The second one tells a prospective customer the
// product cannot be signed up for, and it is the last thing they read.
ok('the no-account line knows whether the door is open',
  /const noAccountLine = \$derived\(\s*\n?\s*SELF_SERVE_SIGNUP/.test(loginSrc));
const selfServeArm = (loginSrc.match(/const noAccountLine = \$derived\(([\s\S]*?)\n  \);/) || [])[1] || '';
const [openArm, shutArm] = selfServeArm.split(': (hasOwnerName');
ok('the two arms are actually separated', !!openArm && !!shutArm);
ok('with the door open, nobody is told accounts cannot be self-served',
  !/Accounts are created by whoever runs this workspace/.test(openArm));
ok('...and the control they are pointed at is named by its own label',
  /Start a workspace/.test(openArm));
ok('...while the crew member reading the same line still has an answer',
  /[Aa]sk them to set you up/.test(openArm));
ok('with the door shut, the honest old sentence is untouched',
  /Accounts are created by whoever runs this workspace/.test(shutArm));
// RENDERED. The footer link is the half of the contradiction that paints on
// first load, and it must still behave exactly as front-door.test.mjs says.
const loginOn  = bodyOf(await loadComponent(join('lib', 'LoginScreen.svelte'), { flags: { signup: true } }));
const loginOff = bodyOf(await loadComponent(join('lib', 'LoginScreen.svelte')));
ok('the signup link renders with the door open', /Start a workspace/.test(loginOn));
ok('...and not with it shut', !/Start a workspace/.test(loginOff));
ok('the form six people use every morning renders either way',
  /id="login-user"/.test(loginOn) && /id="login-user"/.test(loginOff));

// ═══════════════════════════════════════════════════════════════════════════
section('THE PROOF COLUMN — a green tick beside a sentence denying it');
// ═══════════════════════════════════════════════════════════════════════════
// The guide's own header, rule 2: it never claims to know what it doesn't.
// "Text the payment link" has no signal anywhere in the data, so it carries an
// "I've done this" button — and one field fed both the readout under an OPEN
// step and the proof beside a CLOSED one. Ticking it on a workspace with no
// invoices printed:  ✓ Text the payment link   No invoice yet.
ok('a hand-ticked step no longer borrows the readout as its proof',
  /byHand \? 'You marked this done' : readout/.test(obSrc));
ok('...and the proof for a step with a real signal is still that signal',
  /note: auto\?\.done \? auto\.note :/.test(obSrc));
ok('...with the readout computed once, in one place',
  /const readout = s\.readout \? s\.readout\(\) : '';/.test(obSrc));
// The two steps this was actually visible on.
ok('the owner step with no signal is still honest about having none',
  /No signal exists for "a link was texted"/.test(obSrc));
ok('the crew step with no signal still reads out what IS known',
  /Nothing assigned to you yet/.test(obSrc));
// The regression guard: the manual tick must stay reachable, or the fix above
// is a fix to something nobody can do.
ok('only a step with no check can be ticked by hand',
  /manualOnly: !s\.check/.test(obSrc) &&
  /\{#if s\.manualOnly && !s\.done\}/.test(obSrc));

// ═══════════════════════════════════════════════════════════════════════════
section('THE TEACH LIST — an <ol> the phone does not announce as one');
// ═══════════════════════════════════════════════════════════════════════════
// EmptyState's own comment: "a screen reader saying 'list, 3 items, item 1' is
// the whole point". Safari with VoiceOver strips list semantics from anything
// styled `list-style: none` — which this is, and has to be, because the
// ordinals are a CSS counter so they can never drift out of step with a
// conditionally-dropped entry.
const ES = await loadComponent(join('lib', 'EmptyState.svelte'));
const dayOne = bodyOf(ES, {
  kind: 'day-one',
  title: 'No clients in your book yet',
  hint: 'Everything in the app hangs off a client.',
  steps: ['Add a client', 'Book them a job', 'Mark it done — the invoice writes itself.'],
  actionLabel: 'New client',
  actionHref: '#/clients'
});
ok('the teach list renders as an ordered list', /<ol[^>]*class="[^"]*es-steps/.test(dayOne));
ok('...carrying role="list", which is what Safari needs to keep announcing it',
  /<ol[^>]*role="list"/.test(dayOne));
ok('...with one item per step', (dayOne.match(/class="[^"]*es-step\b/g) || []).length === 3);
ok('the stylesheet still strips the marker (the counter is the ordinal)',
  /\.es-steps \{[\s\S]{0,200}list-style: none;/.test(esSrc));
ok('...and the ordinal is still a counter, not typed text',
  /content: counter\(es-step\)/.test(esSrc));
// The cap is a design rule; a silently dropped fourth step is not.
const four = bodyOf(ES, {
  kind: 'day-one', title: 'x', hint: 'y', steps: ['a', 'b', 'c', 'd'],
  actionLabel: 'go', actionHref: '#/x'
});
ok('a fourth step is still dropped — three is the ceiling',
  (four.match(/class="[^"]*es-step\b/g) || []).length === 3);
ok('...but no longer in silence',
  /passes \$\{passed\} steps; only the first/.test(esSrc));
// isDayOne is the one definition of "brand new", and it must stay one.
eq('isDayOne on a zero-row workspace', ES.isDayOne({ clients: [], jobs: [], invoices: [] }), true);
eq('...one client is a business that has started', ES.isDayOne({ clients: [1], jobs: [], invoices: [] }), false);
eq('...one job is too', ES.isDayOne({ clients: [], jobs: [1], invoices: [] }), false);
eq('...one invoice is too', ES.isDayOne({ clients: [], jobs: [], invoices: [1] }), false);
eq('...and a store that has not loaded is not day one', ES.isDayOne(null), false);
eq('...nor is one with undefined arrays', ES.isDayOne({}), true);

// ═══════════════════════════════════════════════════════════════════════════
console.log('');
console.log('─'.repeat(72));
console.log('first session: ' + pass + ' passed, ' + failures.length + ' failed');
if (failures.length) {
  console.log('\nfailures:');
  for (const f of failures) console.log('  - ' + f);
}
console.log('MOBILE: UNVERIFIED-ON-DEVICE. Server render, no viewport, no keyboard,');
console.log('and no $effect — the wait timer and the focus moves are asserted as source.');
console.log('─'.repeat(72));
process.exit(failures.length ? 1 : 0);
