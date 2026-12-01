#!/usr/bin/env node
// mobile-standard.test.mjs — THE RATCHET that holds the mobile bar.
//
// Sam's mandate 2026-08-21: iMessage/Linear-level mobile quality across the
// WHOLE app, and "mobile has been fucked since the start" ends here. Prose
// bars rot; this suite is the bar as code. It counts every occurrence of a
// known mobile-hostile pattern and FAILS THE BUILD (and therefore the deploy
// gate in scripts/deploy.sh) if any class GROWS past its committed baseline.
// Shrinking a count prints a nudge to lower the baseline — the ratchet only
// ever tightens.
//
// WHY RATCHET, NOT ZERO: a mature codebase has grandfathered instances that
// are individually defensible; banning outright would either force a big-bang
// rewrite or (worse) teach people to silence the suite. Growth is the thing
// that must be impossible.
//
// WHAT CANNOT LIVE HERE: keyboard physics, scroll jank, gesture feel — those
// need a real device (docs/mobile-why-it-keeps-missing.md). This suite holds
// the statically-checkable floor so device time is spent on behavior, not on
// re-finding 9px text.
//
// Baseline: app/scripts/mobile-standard.baseline.json (committed). To tighten:
// fix instances, run this suite, copy the printed counts into the baseline.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const SRC = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'src');
const BASELINE_PATH = join(fileURLToPath(new URL('.', import.meta.url)), 'mobile-standard.baseline.json');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(svelte|css|js)$/.test(name)) out.push(p);
  }
  return out;
}
const files = walk(SRC).map(p => ({ path: relative(SRC, p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') }));

// A line that is only a comment (JS line/block comment, JSDoc star, HTML
// comment). Used by the copy checks so that a sentence quoted in a rationale
// does not count as a sentence that ships.
function isCommentLine(line) {
  return /^\s*(\/\/|\/\*|\*|<!--)/.test(line);
}

// The FIRST argument of a call whose '(' sits at `open` -- the message a human
// reads. Parentheses, brackets and braces are balanced and quoted text is
// skipped, so a ')' inside a sentence, an apostrophe or a placeholder cannot
// end the argument early. The scan stops at the first top-level comma, so an
// options object (`{ action: () => retry(e) }`) is never read as the sentence.
function firstArg(text, open) {
  let depth = 0, quote = null, i = open;
  for (; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { if (--depth === 0) break; }
    else if (c === ',' && depth === 1) break;
  }
  return text.slice(open + 1, i);
}

// Every <input …> tag in a Svelte file, whole. A plain /<input[^>]*>/ stops
// at the first '>', which in Svelte is usually the '=>' of an inline handler
// (`oninput={(e) => …}`), so attributes written after the handler would go
// unseen and a fix landed there would never lower the count. This walks to
// the '>' that closes the tag, skipping anything inside {…} braces.
function inputTags(text) {
  const out = [];
  const re = /<input\b/g;
  let m;
  while ((m = re.exec(text))) {
    let depth = 0, i = m.index;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === '{') depth++;
      else if (c === '}') depth = Math.max(0, depth - 1);
      else if (c === '>' && depth === 0) break;
    }
    out.push(text.slice(m.index, i + 1));
    re.lastIndex = i + 1;
  }
  return out;
}

// ── the checks ─────────────────────────────────────────────────────────────
// Each returns [{file, detail}] — one entry per violation instance.

const CHECKS = {
  // Type below the legibility floor. Was 99 instances once; fixed 2026-07-07.
  // This one is a hard zero, not a ratchet — nothing new may ever ship at 9px.
  'micro-type-below-10px': () => {
    const out = [];
    for (const f of files) {
      for (const m of f.text.matchAll(/font-size:\s*[0-8](?:\.\d+)?px/g)) {
        out.push({ file: f.path, detail: m[0] });
      }
    }
    return out;
  },

  // A vh unit that is not immediately followed (within the same rule, next
  // 2 lines) by its dvh twin freezes at the URL-bar-visible height and
  // misplaces bottom-anchored UI mid-scroll on every phone.
  'vh-without-dvh-pair': () => {
    const out = [];
    for (const f of files) {
      const lines = f.text.split('\n');
      lines.forEach((line, i) => {
        const m = line.match(/(min-height|max-height|height):\s*(calc\([^)]*\b100vh\b[^)]*\)|100vh)/);
        if (!m) return;
        const windowText = lines.slice(i, i + 3).join('\n');
        if (!/dvh/.test(windowText)) out.push({ file: f.path, detail: `${i + 1}: ${line.trim().slice(0, 60)}` });
      });
    }
    return out;
  },

  // position:fixed pinned to the bottom in a file that never mentions the
  // home-indicator inset = controls under the iPhone bar.
  'fixed-bottom-no-safe-area': () => {
    const out = [];
    for (const f of files) {
      if (!/position:\s*fixed/.test(f.text)) continue;
      if (!/bottom:\s*[^;]*;/.test(f.text)) continue;
      if (/safe-area-inset-bottom/.test(f.text)) continue;
      // inset: 0 overlays are full-screen scrims, not bottom-pinned controls.
      const pinned = /position:\s*fixed;[^}]{0,400}bottom:\s*(0|\d)/s.test(f.text) && !/position:\s*fixed;\s*inset:\s*0/.test(f.text);
      if (pinned) out.push({ file: f.path, detail: 'fixed+bottom without env(safe-area-inset-bottom)' });
    }
    return out;
  },

  // An <input> with no type= defaults to text: wrong keyboard for phones,
  // amounts, emails — the "typing a phone number on a letters keyboard" bug.
  'input-without-type': () => {
    const out = [];
    for (const f of files) {
      if (!f.path.endsWith('.svelte')) continue;
      for (const m of f.text.matchAll(/<input(?![^>]*\btype=)[^>]*>/gs)) {
        out.push({ file: f.path, detail: m[0].replace(/\s+/g, ' ').slice(0, 70) });
      }
    }
    return out;
  },

  // A text input visibly bound to a phone value gets the letters keyboard.
  'phone-field-not-tel': () => {
    const out = [];
    for (const f of files) {
      if (!f.path.endsWith('.svelte')) continue;
      for (const m of f.text.matchAll(/<input[^>]*type="text"[^>]*(?:bind:value=\{[^}]*[Pp]hone[^}]*\}|placeholder="[^"]*\(\d{3}\)[^"]*")[^>]*>/gs)) {
        out.push({ file: f.path, detail: m[0].replace(/\s+/g, ' ').slice(0, 70) });
      }
    }
    return out;
  },

  // Raw exception text shown to a human. e.message from Firebase reads like
  // "FirebaseError: [code=permission-denied]: Missing or insufficient…".
  // Ratchet down by translating through actionFailed() in firestore.js.
  //
  // Widened 2026-09-08. The old regex only caught a 'Failed'/'Error' prefix
  // concatenated with e -- 42 sites -- and let the rest through unseen:
  // `'Could not undo: ' + e.message`, bare `toast.error(e.message)`, and
  // template literals `${e.message}`. Now the toast's FIRST argument, the
  // sentence a human reads, is extracted whole (firstArg above) and any
  // concatenation or interpolation of e/err/error -- with or without
  // .message, and through String() -- is an instance. Reading the whole
  // argument instead of matching a prefix is what catches the sites whose
  // sentence also calls a function ("... " + formatPhone(row.phone) + " -- "
  // + e.message): a regex that forbade ')' in the prefix stopped at that call
  // and missed them. Wrapped calls -- toast.error(actionFailed('save that', e))
  // -- do not match: the error is an argument to the translator, never glued
  // into the sentence. Nor does an options object, which is past the comma.
  'raw-error-to-toast': () => {
    const out = [];
    const CALL = /\btoast(?:\.(?:error|warn|info|success|blocking))?\(/g;
    const GLUED = /(?:\+\s*|\$\{\s*)[(!\s]*(?:String\(\s*)?(?:e|err|error)\b/;
    const BARE  = /^\s*\(?\s*(?:e|err|error)\??\.message\b/;
    for (const f of files) {
      for (const m of f.text.matchAll(CALL)) {
        const arg = firstArg(f.text, m.index + m[0].length - 1);
        if (!GLUED.test(arg) && !BARE.test(arg)) continue;
        const line = f.text.slice(0, m.index).split('\n').length;
        out.push({ file: f.path, detail: `${line}: ${(m[0] + arg).replace(/\s+/g, ' ').slice(0, 70)}` });
      }
    }
    return out;
  },

  // The house owner's first name, hard-coded into copy a white-label buyer's
  // crew would read ("Ask Sam."). Comments are skipped: this counts what
  // ships. The name is composed at call time by business.js askOwner() /
  // tellOwner(), which know when the build is not the house's. Destined for
  // zero: the remaining instances are photos.js's, held back only by the
  // photo-tombstone harness (see the baseline comment).
  'owner-name-hardcoded': () => {
    const out = [];
    for (const f of files) {
      if (f.path.endsWith('.css')) continue;
      f.text.split('\n').forEach((line, i) => {
        if (isCommentLine(line)) return;
        if (/\b(Ask|Tell|ask|tell) Sam\b/.test(line)) out.push({ file: f.path, detail: `${i + 1}: ${line.trim().slice(0, 70)}` });
      });
    }
    return out;
  },

  // An error sentence that tells a cleaner on a driveway to "run firebase
  // deploy". That is a hint for the developer console, not a toast; the
  // human sentence is the 'service' kind in firestore.js and the hint rides
  // on e.detail for console.error. Comments are skipped. Destined for zero.
  'deploy-hint-in-copy': () => {
    const out = [];
    for (const f of files) {
      if (f.path.endsWith('.css')) continue;
      f.text.split('\n').forEach((line, i) => {
        if (isCommentLine(line)) return;
        if (/firebase deploy/.test(line)) out.push({ file: f.path, detail: `${i + 1}: ${line.trim().slice(0, 70)}` });
      });
    }
    return out;
  },

  // A search field without the five attributes that keep iOS from
  // autocapitalising the first letter, autocorrecting a customer's surname,
  // underlining it in red, offering the wrong autofill, and labelling the
  // return key "go". The population is every <input> that reads as a search
  // box: type="search", role="searchbox", inputmode="search", a class /
  // placeholder / aria-label that says search, or the palette's bind:value={q}.
  'search-input-missing-keyboard-attrs': () => {
    const out = [];
    const REQUIRED = [
      /\bautocomplete="off"/, /\bautocorrect="off"/, /\bautocapitalize="none"/,
      /\bspellcheck="false"/, /\benterkeyhint="search"/
    ];
    const SEARCHY = /\btype="search"|\brole="searchbox"|\binputmode="search"|\b(?:class|placeholder|aria-label)="[^"]*[Ss]earch|bind:value=\{q\}/;
    for (const f of files) {
      if (!f.path.endsWith('.svelte')) continue;
      for (const tag of inputTags(f.text)) {
        if (!SEARCHY.test(tag)) continue;
        const missing = REQUIRED.filter((re) => !re.test(tag)).length;
        if (missing) out.push({ file: f.path, detail: `${missing} missing: ${tag.replace(/\s+/g, ' ').slice(0, 60)}` });
      }
    }
    return out;
  },

  // Hover-only reveal with no touch fallback: the control simply does not
  // exist on a phone. A file is COMPLIANT if it has any touch-aware
  // mechanism: an (hover: none) block/matchMedia (CSS fallback or JS
  // long-press gate, ThreadList:318 style), a class-based reveal
  // (.picking/.selected — the mode toggle IS the touch path), or a reveal
  // that only exists inside an (hover: hover) query — a phone never gets
  // the opacity:0 in the first place.
  'hover-reveal-no-touch-fallback': () => {
    const out = [];
    for (const f of files) {
      if (!f.path.endsWith('.svelte')) continue;
      const hasReveal = /opacity:\s*0\s*;[^}]*\}[^{]*:hover[^{]*\{[^}]*opacity:\s*(0\.[1-9]|1)/s.test(f.text);
      if (!hasReveal) continue;
      const touchAware = /hover:\s*none/.test(f.text)
        || /\.(picking|selected)[^{]{0,120}\{[^}]*opacity:\s*1/s.test(f.text)
        || /@media[^{]*\(hover:\s*hover\)[^{]*\{[^@]*opacity:\s*0\s*;/s.test(f.text);
      if (!touchAware) {
        out.push({ file: f.path, detail: 'opacity-0→hover reveal with no (hover:none) block and no class-based reveal' });
      }
    }
    return out;
  }
};

// ── run + compare against baseline ─────────────────────────────────────────
let baseline = {};
try { baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')); }
catch { console.error('mobile-standard: BASELINE MISSING at ' + BASELINE_PATH); process.exit(1); }

let failed = 0;
let tightenable = 0;
const counts = {};
for (const [name, run] of Object.entries(CHECKS)) {
  const hits = run();
  counts[name] = hits.length;
  const allowed = baseline[name] ?? 0;
  if (hits.length > allowed) {
    failed++;
    console.error(`✗ ${name}: ${hits.length} (baseline ${allowed}) — NEW mobile-hostile code:`);
    for (const h of hits.slice(0, 12)) console.error(`    ${h.file} — ${h.detail}`);
  } else if (hits.length < allowed) {
    tightenable++;
    console.log(`✓ ${name}: ${hits.length} (baseline ${allowed} — you fixed some! lower the baseline)`);
  } else {
    console.log(`✓ ${name}: ${hits.length}`);
  }
}

console.log('\ncurrent counts (paste into baseline to tighten):');
console.log(JSON.stringify(counts, null, 2));

// ── THE BOOT BUDGET ────────────────────────────────────────────────────────
// Everything above counts source patterns. This counts BYTES, because the
// worst mobile defect this app has ever shipped was not a 9px label: measured
// 2026-09-09 on the deployed build at 375x812, first paint and first
// contentful paint were both 2484 ms — the screen blank for two and a half
// seconds on desktop broadband — with 47 JavaScript files and 629 KB
// transferred before anyone had signed in. Nothing in the repo asserted a
// boot-transfer budget, which is how that shipped with a green build log.
//
// THE SET, defined so it is reproducible rather than curated: every asset the
// emitted document's own tags name, plus every entry in the entry chunk's
// `__vite__mapDeps` table, minus the `?share=` customer branch (PublicApp,
// QuotePublic, InvoicePublic — a crew session never renders those, and both
// vite.config.js and public/sw.js exclude them by the same three names). That
// is exactly what the browser is made to fetch before the auth boundary.
//
// It reads the BUILT tree, so a fresh clone with no build simply skips it —
// and every href in the document is checked to resolve, because a preload tag
// pointing at a hash that is not in public/assets is a 404 on every launch.
//
// THE CEILING IS A MEASUREMENT, NOT AN ASPIRATION: 480,976 B gzipped, taken
// from this tree on 2026-09-09, pre-fix. (The program's headline figure,
// 436,581 B gz, is the same measurement over the eight largest files only.)
// It passes today and can only ever come down. When the measured number lands
// materially below it this prints a nudge — the number is lowered in the same
// commit as the build that earned it.
// Moved deliberately, never to make a red suite green. Each move names what
// grew and why it belongs at boot:
//   319527  2026-09-10  after the first-paint shell and the auth-boundary split
//   319563  2026-09-13  +36 B gz: NET_DAYS + daysPastDue() in format.js. The
//                       invoice drill and the Dashboard printed days since
//                       ISSUE after the word "overdue" (90 where the customer's
//                       own invoice said 76). One shared rule fixed it, and
//                       format.js is where the rule belongs, so it rides boot.
//   289217  2026-09-15  −30346 B gz: the console-only campaignRetentionReport
//                       reached the campaigns module with a dynamic import
//                       from main.js, and the boot-graph plugin preloads every
//                       dynamic import of the entry chunk — 19 KB gz of
//                       campaign code (and its graph) in front of the sign-in
//                       screen. It now goes through consoleExtras.js, a hop
//                       the plugin does not follow past. Measured after the
//                       type-ramp tokenization (+~500 B) in the same tree.
//   289281  2026-09-15  +64 B: NOT growth — a hash-noise allowance. Every
//                       build renames its chunks, and the import paths those
//                       names appear in gzip a few bytes differently each
//                       time (289217 → 289222 with no source change on the
//                       boot path). A ceiling pinned to the exact reading
//                       fails on churn alone; 64 B is well under any real
//                       change and well over the churn seen.
//   289159  2026-09-15  −122 B: the maps helper (Apple Maps on an iPhone) went
//                       to lib/maps.js instead of business.js, and took the
//                       Google-only mapsUrl that was already riding boot with
//                       it. Measured 289095 + the 64 B allowance.
//   289494  2026-09-15  +335 B gz: Toaster.svelte. Toasts were painting UNDER
//                       every open sheet (the app root is a z-1 stacking
//                       context; sheets portal to <body> at z 1000), and
//                       behind the iPhone keyboard. The toaster now portals
//                       to <body> and lifts by the visual-viewport inset.
//                       Toaster rides boot because sign-in errors are
//                       toasts; the fix belongs with it. Measured 289430.
//   272294  2026-11-30  +47 B net: the /tell route (Tell CrewDocket). A new
//                       lazy route costs its chunk names in App's preload
//                       table (+92 B). Paid down by giving the aliased routes
//                       (/ and /dashboard, /comms and /messages, /admin and
//                       /profit) ONE loader each, so their preload lists ship
//                       once instead of twice (−45 B). Measured 272294.
//   272358  2026-11-30  +64 B: the hash-noise allowance again. 272294 was a
//                       bare reading with none; the next build with no
//                       boot-path source change read 272309.
//   277040  2026-12-01  v0 redesign (light v2 theme, shell, Today) landed at
//                       275980 with no ceiling change; +995 B for the money
//                       confirm guard in store.svelte.js (every paid/unpaid/
//                       payout/crew-cash write asks first). Measured 276975.
//   277200  2026-12-01  +160 B: a fresh service worker takes over a stale
//                       page in its first seconds (main.js), so a deploy
//                       reaches everyone at once. Measured 277091.
//   278454  2026-12-01  money confirms + every-device update + v2 wiring
//   278576  2026-12-01  phones resumed from the background take a waiting update (main.js)
//                       (store / main / shared chunks). Measured 278390.
const BOOT_BUDGET_GZ = 278576;
const BOOT_BUDGET_DATE = '2026-12-01, money confirms + SW takeover + v2 wiring (+64 B allowance)';
const BOOT_BUDGET_SLACK = 0.95;
const CUSTOMER_BRANCH = ['PublicApp', 'QuotePublic', 'InvoicePublic'];
const BUILT = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'dist');
const BOOT_TAG_RE = /(?:<script[^>]+src="([^"]+)"|<link[^>]+href="([^"]+)"[^>]*rel="(?:modulepreload|stylesheet)"|<link[^>]+rel="(?:modulepreload|stylesheet)"[^>]*href="([^"]+)")/gi;

// The same table parser public/sw.js:depTableFrom() runs at install time, kept
// deliberately identical in shape: first '[' after the marker, first ']' after
// that, JSON, and every failure answers with nothing rather than throwing.
function depTable(js) {
  const at = js.indexOf('__vite__mapDeps');
  if (at < 0) return [];
  const open = js.indexOf('[', at);
  if (open < 0) return [];
  const close = js.indexOf(']', open);
  if (close < 0) return [];
  try {
    const rows = JSON.parse(js.slice(open, close + 1));
    return Array.isArray(rows) ? rows.filter((r) => typeof r === 'string' && r) : [];
  } catch { return []; }
}

function isCustomerBranch(file) {
  const base = file.split('/').pop();
  return CUSTOMER_BRANCH.some((n) => base === n || base.startsWith(n + '-') || base.startsWith(n + '.'));
}

let budgetFailed = false;
const indexPath = join(BUILT, 'index.html');
if (!existsSync(indexPath)) {
  console.log('\nboot-budget: skipped — no built app/dist/index.html in this tree (run the build first).');
} else {
  const html = readFileSync(indexPath, 'utf8');
  const tagged = new Set();
  const missing = [];
  let m;
  BOOT_TAG_RE.lastIndex = 0;
  while ((m = BOOT_TAG_RE.exec(html))) {
    const raw = m[1] || m[2] || m[3];
    if (!raw || !raw.startsWith('/')) continue;
    const file = raw.replace(/^\//, '').split('?')[0];
    if (!existsSync(join(BUILT, file))) { missing.push(raw); continue; }
    if (file.startsWith('assets/')) tagged.add(file);
  }

  // THE BUDGET IS WHAT THE DOCUMENT NAMES, and nothing else.
  //
  // This walked every tagged chunk's __vite__mapDeps table and counted the
  // result. That table is the map vite uses for DYNAMIC imports — it lists
  // every lazily-loaded route and drill in the product (Comms, Settings, every
  // drill), which are precisely the chunks boot does NOT fetch. Counting them
  // charged the boot budget for the entire application: 874,194 B gz across 125
  // files, against a ceiling of 480,976 measured on the eight-file blocking set.
  // Two different quantities compared to each other, so the check failed on a
  // tree that had just made boot dramatically lighter.
  //
  // What is actually paid before a password is typed is what index.html names:
  // its module script, its modulepreload hints and its stylesheets. That is the
  // set below, and it is the same basis the ceiling was measured on.
  //
  // sw.js:depTableFrom() still reads that table and SHOULD — it precaches the
  // lazy graph for offline use. Precaching after paint and blocking before it
  // are different things; only the second one belongs in this budget.
  const reachable = new Set(tagged);
  for (const file of tagged) {
    if (!file.endsWith('.js')) continue;
    for (const dep of depTable(readFileSync(join(BUILT, file), 'utf8'))) {
      const rel = dep.replace(/^\//, '');
      if (isCustomerBranch(rel)) continue;
      // Counted as a reference that must resolve, never as boot weight.
      if (!existsSync(join(BUILT, rel))) missing.push('/' + rel);
    }
  }

  let gz = 0;
  for (const file of reachable) gz += gzipSync(readFileSync(join(BUILT, file)), { level: 9 }).length;

  // Said out loud rather than only counted, because the boot-graph plugin in
  // v2/vite.config.js degrades SILENTLY: if the build ever hands its
  // transformIndexHtml hook no bundle, it emits the stripped document with no
  // preload tags at all and every suite here still passes. The byte total would
  // not move either — the same files are still fetched, just a round trip later,
  // which is the entire defect. One tag before the build, eleven after it on the
  // graph measured 2026-09-09; a build that prints 1 again means the plugin
  // no-opped. It is a number to READ, never a failure: a tree with no build and
  // the tree right after one legitimately differ.
  const preloadTags = (html.match(/rel="modulepreload"/g) || []).length;
  const sheetTags = (html.match(/rel="stylesheet"/g) || []).length;

  if (missing.length) {
    budgetFailed = true;
    console.error(`\n✗ boot-budget: ${missing.length} reference(s) in app/dist/index.html resolve to nothing in app/dist/:`);
    for (const href of missing.slice(0, 12)) console.error(`    ${href}`);
    console.error('    A preload tag whose hash is not on disk is a 404 on every launch.');
  }

  if (gz > BOOT_BUDGET_GZ) {
    budgetFailed = true;
    console.error(`\n✗ boot-budget: ${gz} B gz across ${reachable.size} files before the auth boundary`);
    console.error(`    ceiling ${BOOT_BUDGET_GZ} B gz, measured ${BOOT_BUDGET_DATE} on the pre-fix tree.`);
    console.error('    The screen was already blank for 2484 ms at that number. It does not grow.');
  } else if (gz < BOOT_BUDGET_GZ * BOOT_BUDGET_SLACK) {
    console.log(`\n✓ boot-budget: ${gz} B gz across ${reachable.size} files (ceiling ${BOOT_BUDGET_GZ}, measured ${BOOT_BUDGET_DATE} — you cut ${BOOT_BUDGET_GZ - gz} B; lower the ceiling to ${gz})`);
  } else {
    console.log(`\n✓ boot-budget: ${gz} B gz across ${reachable.size} files (ceiling ${BOOT_BUDGET_GZ}, measured ${BOOT_BUDGET_DATE})`);
  }
  console.log(`    the document names ${preloadTags} modulepreload and ${sheetTags} stylesheet tag(s) — read this after a build; 1 preload means the boot-graph plugin no-opped.`);
}

if (failed || budgetFailed) {
  if (failed) {
    console.error(`\nmobile-standard: ${failed} check(s) grew past baseline. The bar only ratchets DOWN.`);
  }
  if (budgetFailed) {
    console.error('\nmobile-standard: the boot budget was exceeded. The bar only ratchets DOWN.');
  }
  process.exit(1);
}
console.log(`\nmobile-standard: PASS${tightenable ? ` (${tightenable} check(s) can be tightened)` : ''}`);
