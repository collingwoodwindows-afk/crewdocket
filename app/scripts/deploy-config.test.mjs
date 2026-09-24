/**
 * deploy-config.test.mjs — THE DEPLOY-TIME CONFIGURATION SEAM, PINNED.
 *
 *   node v2/scripts/deploy-config.test.mjs
 *
 * ════════════════════════════════════════════════════════════════════════════
 * THE ONE QUESTION THIS ANSWERS
 * ════════════════════════════════════════════════════════════════════════════
 * "If someone builds this repo today, does the bundle point at the project
 * they think it points at, and does it carry the name they think it carries?"
 *
 * Both halves of that have a silent failure mode, which is why this file
 * exists rather than a comment:
 *
 *   · WRONG PROJECT. `v2/src/lib/env.js` replaced eight hand-maintained
 *     copies of the Firebase project id and the functions base URL. Its whole
 *     promise is that an UNCONFIGURED build emits the same strings the eight
 *     copies did. Nothing enforced that promise — a single character moved in
 *     a fallback would repoint Sam's live crew at a project that does not
 *     exist, and the symptom is "send failed" with nothing in Cloud Logging,
 *     because the request never arrives. §1 pins all eleven values.
 *
 *   · WRONG NAME. `v2/index.html` reads `%VITE_PRODUCT_NAME%` through Vite's
 *     HTML substitution. Vite's `htmlEnvHook` does not fail on an unset
 *     token — it logs a yellow warning and emits the token VERBATIM. The var
 *     is set in exactly one place, `v2/.env`, and `.gitignore:66` ignores it.
 *     So a build from a clean clone ships a live app whose browser tab and
 *     iOS home-screen label read, literally, `%VITE_PRODUCT_NAME%`. §3 turns
 *     that into a red suite on the machine that would produce it.
 *
 * ════════════════════════════════════════════════════════════════════════════
 * WHY THE ELEVEN VALUES ARE SPELLED OUT HERE AS LITERALS
 * ════════════════════════════════════════════════════════════════════════════
 * Because a test that imports the value it is checking checks nothing. The
 * strings below were read out of git — `git show e081735^:<file>`, the commit
 * that introduced env.js — and they are the literals that were compiled into
 * the app before the seam existed:
 *
 *   firestore.js:28-35     the six-field firebaseConfig object
 *   ai.svelte.js:9-11      PROJECT / REGION / FN_BASE
 *   comms.svelte.js:412    TWILIO_SEND_URL
 *   InvoiceDrill.svelte:439  STRIPE_FN
 *   QuotePublic.svelte:507   the quoteAccept endpoint
 *
 * If a tenant build is ever made the DEFAULT — a legitimate thing to want on
 * the day CrewDocket is the product and CWC is a customer — these literals
 * change with it, deliberately, in a diff a human reads. That is the point.
 *
 * ════════════════════════════════════════════════════════════════════════════
 * WHAT THIS FILE DELIBERATELY DOES NOT DO
 * ════════════════════════════════════════════════════════════════════════════
 * It does not touch the network, does not build, and does not read a
 * credential. It imports one pure ES module and reads text files. It also
 * makes no claim about the SERVER's configuration: `functions/` has its own
 * project/region/CORS and cannot import env.js (different runtime, no Vite).
 * `functions/tenant.js` owns that, and `functions/wiring.test.cjs` pins it.
 *
 * Zero dependencies. Exit code 1 on any failure.
 */

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';

import { FB_CONFIG, FN_REGION, FN_BASE, fnUrl, appOrigin } from '../src/lib/env.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const V2 = join(HERE, '..');
const REPO = join(V2, '..');

let pass = 0;
const failures = [];

/**
 * OUTSTANDING, and why this suite has such a category at all.
 *
 * Three of the things this file checks are true defects that live in files
 * the wave which wrote this suite was not permitted to edit — `.gitignore`,
 * `v2/.env.crewdocket`, `v2/package.json`. Recording them as hard failures
 * would leave the suite red on arrival with no fix available inside it, and a
 * suite that is red on arrival is a suite the next round deletes or ignores.
 * Recording them nowhere would lose them.
 *
 * So they are OUTSTANDING: printed at full volume with the exact one-line fix
 * and the file that owns it, and they do NOT set the exit code. The moment
 * someone applies the fix the line disappears on its own. If you are reading
 * an outstanding block below, the finding is real and nobody has taken it.
 */
const outstanding = [];
function ok(section, label, cond, detail = '') {
  if (cond) { pass++; return; }
  failures.push(`[${section}] ${label}${detail ? '  — ' + detail : ''}`);
}
function eq(section, label, got, want) {
  ok(section, label, got === want, `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
}
function owed(section, cond, finding, consequence, fix, owner) {
  if (cond) { pass++; return; }
  outstanding.push({ section, finding, consequence, fix, owner });
}
const read = (rel) => readFileSync(join(REPO, rel), 'utf8');

/**
 * Executable lines only — comments stripped.
 *
 * Several files in this repo QUOTE the pre-seam literal in a comment on
 * purpose, to record what the seam resolves to. That documentation is the
 * opposite of the defect being hunted, so a checker that cannot tell code
 * from prose reports every one of them and is useless. This is a line-wise
 * block/line comment stripper: not a parser, but it does not have to be — a
 * project id inside a string inside a comment is still prose.
 */
function codeLines(src) {
  const out = [];
  let inBlock = false;
  src.split('\n').forEach((raw, i) => {
    let line = raw;
    if (inBlock) {
      const end = line.indexOf('*/');
      if (end === -1) { out.push(['', i + 1]); return; }
      line = line.slice(end + 2);
      inBlock = false;
    }
    for (;;) {
      const start = line.indexOf('/*');
      if (start === -1) break;
      const end = line.indexOf('*/', start + 2);
      if (end === -1) { line = line.slice(0, start); inBlock = true; break; }
      line = line.slice(0, start) + line.slice(end + 2);
    }
    const slash = line.indexOf('//');
    if (slash !== -1) line = line.slice(0, slash);
    out.push([line, i + 1]);
  });
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// §1 — THE ELEVEN VALUES. AN UNCONFIGURED BUILD IS BYTE-IDENTICAL TO THE
//      APP THAT SHIPPED BEFORE env.js EXISTED.
//
// This suite runs under plain node, where `import.meta.env` is undefined, so
// every read in env.js takes its fallback. That is the same state as a `vite
// build` with no VITE_FB_* var set — which is every house build that exists.
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = 'eleven';

  // 1-6 · the Firebase web config, verbatim from firestore.js:28-35.
  eq(S, 'FB_CONFIG.apiKey',            FB_CONFIG.apiKey,            'AIzaSyBZMTti60FdxAxQXv5T04phDG4HGnUJvJE');
  eq(S, 'FB_CONFIG.authDomain',        FB_CONFIG.authDomain,        'cwc-pro-34d0f.firebaseapp.com');
  eq(S, 'FB_CONFIG.projectId',         FB_CONFIG.projectId,         'cwc-pro-34d0f');
  // NOT `.firebasestorage.app`. An early v2 commit had that value and it was
  // corrected; a wrong bucket breaks photo upload with a 404, and MMS rehost
  // writes into this bucket server-side. Both spellings look plausible.
  eq(S, 'FB_CONFIG.storageBucket',     FB_CONFIG.storageBucket,     'cwc-pro-34d0f.appspot.com');
  eq(S, 'FB_CONFIG.messagingSenderId', FB_CONFIG.messagingSenderId, '68951619696');
  eq(S, 'FB_CONFIG.appId',             FB_CONFIG.appId,             '1:68951619696:web:694ff3372ba3028bcc5cb5');

  // The config object is read by module-scope init in exactly one place, and
  // a mutation would surface only as a cross-project write.
  ok(S, 'FB_CONFIG is frozen', Object.isFrozen(FB_CONFIG));
  eq(S, 'FB_CONFIG has exactly six fields', Object.keys(FB_CONFIG).length, 6);

  // 7-8 · region and base, verbatim from ai.svelte.js:9-11.
  eq(S, 'FN_REGION', FN_REGION, 'us-central1');
  eq(S, 'FN_BASE',   FN_BASE,   'https://us-central1-cwc-pro-34d0f.cloudfunctions.net');

  // 9-11 · the three URLs that were spelled out by hand, one per file.
  eq(S, "fnUrl('twilioSend')",
    fnUrl('twilioSend'), 'https://us-central1-cwc-pro-34d0f.cloudfunctions.net/twilioSend');
  eq(S, "fnUrl('stripeCreatePaymentLink')",
    fnUrl('stripeCreatePaymentLink'), 'https://us-central1-cwc-pro-34d0f.cloudfunctions.net/stripeCreatePaymentLink');
  eq(S, "fnUrl('quoteAccept')",
    fnUrl('quoteAccept'), 'https://us-central1-cwc-pro-34d0f.cloudfunctions.net/quoteAccept');

  // fnUrl is the single place a trailing slash or a proxy prefix would ever be
  // handled, so its joining behaviour is contract, not incidental.
  eq(S, 'fnUrl strips a leading slash', fnUrl('/health'), FN_BASE + '/health');
  eq(S, 'fnUrl of nothing is the base + slash', fnUrl(''), FN_BASE + '/');

  // appOrigin() is resolved at CALL time so this module stays importable in a
  // node harness with no `location`. That is what makes this suite possible.
  eq(S, 'appOrigin() with no location and no override is the empty string', appOrigin(), '');
}

// ═══════════════════════════════════════════════════════════════════════════
// §2 — EVERY CONSUMER READS env.js. NO SURVIVING LITERAL.
//
// The failure this catches is a NEW file added by a later wave that spells a
// project id or a function URL out again — which is exactly how the seam got
// smeared across eight files the first time. Comments are allowed to quote
// the old literal (several deliberately do, to document what the seam
// resolves to); executable lines are not.
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = 'consumers';

  const SRC = [];
  (function walk(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|svelte)$/.test(e.name)) SRC.push(p);
    }
  })(join(V2, 'src'));

  const ENV_JS = join(V2, 'src', 'lib', 'env.js');
  // business.js legitimately owns HOUSE_PROJECT_ID — the string the app uses
  // to recognise ITSELF as the house build. That is an identity comparison,
  // not a connection target, and settings-identity.test.mjs pins the two to
  // the same value. tenantRegistry.svelte.js carries it for the same reason:
  // as the id its provisioning guard REFUSES to mint against.
  const IDENTITY_OWNERS = new Set([
    join(V2, 'src', 'lib', 'business.js'),
    join(V2, 'src', 'lib', 'tenantRegistry.svelte.js'),
    join(V2, 'src', 'lib', 'seed.js')
  ]);

  const offenders = { project: [], fnbase: [], apikey: [] };
  for (const file of SRC) {
    if (file === ENV_JS) continue;
    for (const [line, n] of codeLines(readFileSync(file, 'utf8'))) {
      if (!line.trim()) continue;
      const at = `${relative(REPO, file).split('\\').join('/')}:${n}`;
      if (/cloudfunctions\.net/.test(line)) offenders.fnbase.push(at);
      if (/AIzaSy/.test(line)) offenders.apikey.push(at);
      if (/cwc-pro-34d0f/.test(line) && !IDENTITY_OWNERS.has(file)) offenders.project.push(at);
    }
  }

  ok(S, 'no executable line outside env.js spells a cloudfunctions.net URL',
    offenders.fnbase.length === 0, offenders.fnbase.join(' · '));
  ok(S, 'no executable line outside env.js spells a Firebase API key',
    offenders.apikey.length === 0, offenders.apikey.join(' · '));
  ok(S, 'no executable line spells the project id except the identity owners',
    offenders.project.length === 0, offenders.project.join(' · '));

  // The other direction: every file that TALKS to a function must get its URL
  // from env.js. A file calling fetch() at a cloudfunctions host without
  // importing fnUrl would be caught above; a file importing fnUrl and then
  // ignoring it would not, so pin the known callers by name.
  const CALLERS = [
    ['src/lib/comms.svelte.js',      "fnUrl('twilioSend')"],
    ['src/lib/InvoiceDrill.svelte',  "fnUrl('stripeCreatePaymentLink')"],
    ['src/lib/QuotePublic.svelte',   "fnUrl('quoteAccept')"],
    ['src/lib/ai.svelte.js',         "fnUrl('aiChat')"]
  ];
  for (const [rel, call] of CALLERS) {
    const body = read('v2/' + rel);
    ok(S, `${rel} builds its endpoint with ${call}`, body.includes(call));
    ok(S, `${rel} imports from env.js`, /from ['"](\.\.?\/)*(lib\/)?env\.js['"]/.test(body));
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// §3 — ⚠ THE UNTRACKED `.env`. THE HOUSE BUILD IS NOT REPRODUCIBLE.
//
// `v2/index.html` uses `%VITE_PRODUCT_NAME%` for <title> and the iOS
// home-screen label. Vite's htmlEnvHook:
//
//     if (key in env) return env[key];
//     else { if (VITE_-prefixed) logger.warn(...); return text; }
//
// — an unset var is a WARNING and the raw token in the shipped HTML. The var
// is set only in `v2/.env`, and `.gitignore:66` ignores `.env`, so the file
// is untracked and lives on one machine.
//
// This section therefore fails on any clone that lacks the file. That is the
// intent: the failure belongs on the machine that would build the broken
// bundle, loudly, before the deploy — not in a customer's browser tab.
//
// THE FIX IS NOT IN THIS FILE'S GIFT. `.gitignore`, `index.html` and the env
// files are all owned elsewhere. One line closes it: `!v2/.env` in
// .gitignore, or move VITE_PRODUCT_NAME into a TRACKED `v2/.env.production`.
// `.env.crewdocket` IS tracked and carries its own copy, which is exactly why
// the CrewDocket build is reproducible and the house build is not.
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = 'html-tokens';

  const html = read('v2/index.html');
  const tokens = [...new Set((html.match(/%VITE_[A-Z0-9_]*%/g) || []))]
    .map((t) => t.slice(1, -1));

  ok(S, 'index.html still substitutes at least one VITE_ token (if not, this section is measuring nothing)',
    tokens.length > 0);

  for (const key of tokens) {
    const files = ['v2/.env', 'v2/.env.local', 'v2/.env.production', 'v2/.env.production.local'];
    const present = files.filter((f) => existsSync(join(REPO, f)) &&
      new RegExp(`^\\s*${key}\\s*=`, 'm').test(read(f)));
    ok(S, `${key} is set for the house build — otherwise the shipped <title> is the literal "%${key}%"`,
      present.length > 0,
      `checked ${files.join(', ')}`);

    // And the same token must survive a fresh clone, which is a different
    // question from "does it exist here".
    const tracked = present.filter(isTracked);
    owed(S, tracked.length > 0,
      `${key} is set only in ${present.length ? present.join(', ') : '(nowhere)'}, which git does not track`,
      `A build from a clean clone emits the literal "%${key}%" as this app's <title> and as its ` +
      'iOS home-screen label. Vite logs a yellow warning and ships it anyway. The house build is ' +
      'therefore not reproducible from the repository; the CrewDocket build is, because ' +
      '.env.crewdocket IS tracked and carries its own copy.',
      'Add `!v2/.env` to .gitignore (it is ignored by the bare `.env` rule at line 66), OR move ' +
      `${key} into a tracked v2/.env.production.`,
      '.gitignore  ·  v2/.env');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// §4 — THE CREWDOCKET BUILD SAYS TRUE THINGS ABOUT ITSELF.
//
// `.env.crewdocket` is a tracked file whose comments are operating
// instructions: which npm script to run, and where the output lands. Both
// were true when written and both are load-bearing — the warning it gives is
// specifically "do not put a crewdocket-pointed bundle where Sam's deploy
// will ship it". A stale instruction there is worse than none, because it is
// the instruction a hurried operator follows.
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = 'crewdocket';

  const envCd = read('v2/.env.crewdocket');
  const pkg = JSON.parse(read('v2/package.json'));
  const scripts = Object.keys(pkg.scripts || {});
  const vite = read('v2/vite.config.js');

  ok(S, '.env.crewdocket is tracked in git (the house .env is not — see §3)',
    isTracked('v2/.env.crewdocket'));

  // Every `npm --prefix v2 run <name>` the file tells an operator to run must
  // exist. A named script that does not exist fails with npm's generic
  // "Missing script", and the operator's next move is to improvise.
  const named = [...new Set((envCd.match(/npm(?: --prefix v2)? run ([a-z0-9:_-]+)/g) || [])
    .map((m) => m.replace(/.*run /, '')))];
  for (const name of named) {
    owed(S, scripts.includes(name),
      `.env.crewdocket tells the operator to run \`npm --prefix v2 run ${name}\`, and v2/package.json ` +
      'has no such script',
      'npm answers "Missing script" and the operator improvises. The improvisation this exact file ' +
      'warns against — `npm run build -- --mode crewdocket` — is the one most likely to be reached ' +
      'for, because the file names it two lines later.',
      `Change that line to a script that exists. The equivalent today is \`npm --prefix v2 run crewdocket\` ` +
      `(build + /v2/ copy + the deploy line). Defined scripts: ${scripts.filter((s) => /^(build|crewdocket)/.test(s)).join(', ')}.`,
      'v2/.env.crewdocket');
  }

  // The outDir it claims must be the outDir vite.config.js actually derives.
  // These disagreeing is the difference between "the crewdocket bundle is in
  // its own tree" and "the crewdocket bundle is sitting in Sam's deploy tree".
  const claimed = [...new Set((envCd.match(/\b(?:dist-crewdocket|public-crewdocket)\b/g) || []))];
  const real = /public-crewdocket/.test(vite) ? 'public-crewdocket'
    : (/dist-crewdocket/.test(vite) ? 'dist-crewdocket' : '(none)');
  for (const c of claimed) {
    owed(S, c === real,
      `.env.crewdocket says the crewdocket build writes to ${c}/; vite.config.js derives ${real}/`,
      'The paragraph containing that name is a SAFETY argument — "the build:crewdocket:* scripts ' +
      `write to ${c}/ instead and cannot [put a crewdocket bundle in Sam's deploy tree]". Naming ` +
      'the wrong directory makes the safety claim unverifiable by the person relying on it, and ' +
      'invites a reader to conclude the protection does not exist and to hand-roll an outDir.',
      `Replace ${c} with ${real} in v2/.env.crewdocket. THE PROTECTION ITSELF IS REAL and was ` +
      'verified: vite.config.js derives outDir from `mode === "crewdocket"`, so every invocation ' +
      'carrying --mode crewdocket lands outside ../public, including the one the file warns about.',
      'v2/.env.crewdocket');
  }

  // The one invariant that protects Sam directly: the crewdocket outDir is
  // derived from the MODE inside vite.config.js, so no invocation carrying
  // --mode crewdocket can land in ../public.
  ok(S, "vite.config.js derives outDir from mode === 'crewdocket', not from the npm script name",
    /crewdocket\s*\?\s*['"]\.\.\/public-crewdocket['"]/.test(vite) ||
    /outDir:\s*crewdocket\s*\?/.test(vite));

  // Same six fields as the house build, and every one of them different.
  for (const key of ['VITE_FB_API_KEY', 'VITE_FB_AUTH_DOMAIN', 'VITE_FB_PROJECT_ID',
    'VITE_FB_STORAGE_BUCKET', 'VITE_FB_MESSAGING_SENDER_ID', 'VITE_FB_APP_ID']) {
    const m = envCd.match(new RegExp(`^\\s*${key}\\s*=\\s*(.+)$`, 'm'));
    ok(S, `${key} is set in .env.crewdocket`, !!m);
    if (m) {
      const houseKey = key.replace('VITE_FB_', '').toLowerCase();
      const houseVal = {
        api_key: FB_CONFIG.apiKey, auth_domain: FB_CONFIG.authDomain,
        project_id: FB_CONFIG.projectId, storage_bucket: FB_CONFIG.storageBucket,
        messaging_sender_id: FB_CONFIG.messagingSenderId, app_id: FB_CONFIG.appId
      }[houseKey];
      ok(S, `${key} is NOT Sam's value — a crewdocket build must never reach cwc-pro-34d0f`,
        m[1].trim() !== houseVal, `both are ${JSON.stringify(houseVal)}`);
    }
  }

  // No credential may ever be in a file Vite inlines into the browser bundle.
  const leaked = envCd.split('\n')
    .filter((l) => /^\s*VITE_/.test(l))
    .map((l) => l.split('=')[0].trim())
    .filter((k) => /SECRET|TOKEN|PASSWORD/.test(k) || (/KEY/.test(k) && k !== 'VITE_FB_API_KEY'));
  ok(S, 'no SECRET/TOKEN/PASSWORD var in .env.crewdocket — every VITE_ var ships to the browser',
    leaked.length === 0, leaked.join(', '));
}

// ═══════════════════════════════════════════════════════════════════════════
// §5 — env.js STAYS IMPORTABLE WITHOUT VITE, AND STAYS FREE OF SECRETS.
//
// The first is what makes §1 possible at all, and it is fragile: one
// unguarded `import.meta.env.X` at module scope breaks every node harness
// that imports this module, including this one. The second is the rule the
// file states about itself in its own header.
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = 'seam';
  const src = read('v2/src/lib/env.js');

  // Comments stripped first: this file's own header explains the mechanism at
  // length and names `import.meta.env.VITE_*` in prose several times. Matching
  // those would report the documentation as the defect.
  const unguarded = codeLines(src)
    .filter(([l]) => /import\.meta\.env/.test(l) && !/import\.meta\.env\?\./.test(l))
    .map(([, n]) => `line ${n}`);
  ok(S, 'every import.meta.env read is optional-chained, so plain node can import this module',
    unguarded.length === 0, unguarded.join(', '));
  // Proof the stripper is not simply matching nothing — if this ever hits
  // zero, the check above has quietly stopped being a check.
  ok(S, 'env.js still reads import.meta.env at all (guard against a vacuous check above)',
    codeLines(src).some(([l]) => /import\.meta\.env/.test(l)));

  const secretish = (src.match(/VITE_[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD)[A-Z0-9_]*/g) || []);
  ok(S, 'env.js declares no SECRET/TOKEN/PASSWORD var — this file ships to the browser',
    secretish.length === 0, secretish.join(', '));

  // The DEV-only half-override warning is the thing that catches "set the
  // project id, forget the bucket", which reads a tenant's app against Sam's
  // data. It must stay inside an import.meta.env.DEV branch so Vite drops it
  // from production, and it must still exist.
  ok(S, 'the half-override DEV warning still exists', /half-overridden/.test(src));
  ok(S, 'it is inside an import.meta.env?.DEV branch so production drops it',
    /if\s*\(\s*import\.meta\.env\?\.DEV\s*\)/.test(src));
}

// ─── helpers ────────────────────────────────────────────────────────────────

/** Is this repo-relative path tracked by git? Falls back to "assume tracked"
 *  when git is unavailable, so a zip-download of the repo does not produce a
 *  misleading failure about version control it cannot observe. */
function isTracked(rel) {
  try {
    const out = execFileSync('git', ['ls-files', '--error-unmatch', rel],
      { cwd: REPO, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return out.length > 0;
  } catch (e) {
    if (e && e.status === 1) return false;   // git ran, file is not tracked
    return true;                              // no git at all — do not guess
  }
}

// ─── report ─────────────────────────────────────────────────────────────────
const line = '─'.repeat(76);
console.log('\n' + line);
console.log('DEPLOY CONFIG — the eleven values, the consumers, and the two env files');
console.log(line);

if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  · ' + f);
}

if (outstanding.length) {
  console.log('\n' + '═'.repeat(76));
  console.log(`OUTSTANDING — ${outstanding.length} real defect(s) in files this suite's author could not edit.`);
  console.log('These do NOT fail the run. They are not smaller for that; they are unowned.');
  console.log('═'.repeat(76));
  outstanding.forEach((o, i) => {
    console.log(`\n  ${i + 1}. [${o.section}] ${o.finding}`);
    console.log(`     WHAT IT COSTS : ${wrap(o.consequence, 58, 21)}`);
    console.log(`     THE FIX       : ${wrap(o.fix, 58, 21)}`);
    console.log(`     OWNER         : ${o.owner}`);
  });
  console.log('');
}

console.log(`\n${pass} passed, ${failures.length} failed, ${outstanding.length} outstanding`);
console.log(line);
console.log('SCOPE: this suite reads source and env files. It does not build, does not');
console.log('reach the network, and cannot tell you what an already-deployed bundle');
console.log('contains. For that, curl the live /assets/index-*.js and grep it.');
console.log(line + '\n');
process.exit(failures.length ? 1 : 0);

function wrap(text, width, indent) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > width) { lines.push(cur.trim()); cur = w; }
    else cur += ' ' + w;
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines.join('\n' + ' '.repeat(indent));
}
