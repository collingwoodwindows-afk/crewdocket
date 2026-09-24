#!/usr/bin/env node
/**
 * orphans.mjs — THE ORPHAN MANIFEST
 *
 * Forty-odd agent waves have run against this repo. Each one built a good
 * module and, because exclusive file ownership means nobody owns the wire
 * BETWEEN two files, left it importing nothing and imported by nothing. Dead
 * code that looks shipped is the worst state this repo can be in: the next
 * wave reads a file list, believes the feature exists, and builds on nothing.
 *
 * This script is the instrument that makes that state impossible to hide. It
 * is deliberately NOT a grep: a grep for a symbol name finds the file's own
 * definition and every comment that mentions it, which is exactly how
 * "believed imported by nothing" turns into a wrong claim in a report. This
 * builds the real module graph:
 *
 *   1. Enumerate every module under v2/src/ and functions/.
 *   2. Strip comments and string-literal noise, then extract every specifier:
 *      static `import … from`, side-effect `import '…'`, re-export
 *      `export … from`, dynamic `import('…')`, CommonJS `require('…')`, and
 *      CSS `@import`.
 *   3. Resolve each specifier to a real file on disk (extensionless, .svelte,
 *      .svelte.js and /index.js all resolve the way Vite resolves them).
 *   4. Walk from the two REAL entry points — v2/src/main.js (the browser
 *      bundle) and functions/index.js (the deployed Cloud Functions) — and
 *      mark everything the walk touches.
 *
 * Then it answers the four questions the manifest needs:
 *
 *   • who imports it, and how (static / dynamic / require)
 *   • is there a path from an entry point to it
 *   • for a .svelte component: does anything actually RENDER it, or is it
 *     merely imported (an import with no `<Tag/>` is a wire to nowhere)
 *   • for a route: does the router know about it
 *
 * CLASSIFICATION
 *   REACHABLE   an entry point can reach it. It ships.
 *   TEST-ONLY   nothing but a .test file imports it. For shipped product code
 *               this is ORPHANED with a test as its only user — the test
 *               passes, the user never sees the feature.
 *   ORPHANED    no path from any entry point. Either wire it or delete it.
 *
 * An orphan imported only by other orphans is still ORPHANED, and is tagged
 * `via <file>` so a whole unplugged cluster reads as one decision rather than
 * five separate mysteries.
 *
 * USAGE
 *   node v2/scripts/orphans.mjs            human table
 *   node v2/scripts/orphans.mjs --json     machine-readable, for a future gate
 *   node v2/scripts/orphans.mjs --orphans  only the orphans
 *   node v2/scripts/orphans.mjs --strict   exit 1 if any orphan exists
 *
 * NOT A TEST. It is named .mjs and NOT *.test.mjs on purpose: the suite runner
 * globs v2/scripts/*.test.mjs, and a surveyor that fails the build the moment
 * a wave lands an unplugged file would block the wave that is about to plug
 * it in. `--strict` exists for the day the manifest is empty and someone wants
 * to keep it that way.
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/');
const abs = (r) => path.join(ROOT, r);

// ─── What counts as a module ──────────────────────────────────────────────
// v2/src is the browser app; functions/ is the deployed backend. Everything
// else in the tree (public/, site/, src/ — the legacy app — scripts/) is out
// of scope for this pass and is named here rather than left implicit.
const SCAN_DIRS = ['v2/src', 'functions'];

// Directories a walk must never descend into.
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage']);

// Extensions that carry imports we care about.
const MODULE_EXT = new Set(['.js', '.mjs', '.cjs', '.svelte', '.css']);

// The three real entry points. Nothing else boots.
//
// The third is the operator console's own composition root. It is built as a
// SEPARATE Vite app —
//
//     npm --prefix v2 run ops:build      # --mode ops → public-ops/
//
// — never as an input to the product's build, because `docs/control-plane.md`
// §1.2 kills a console route inside the tenant SPA twice and the second kill
// is that under project-per-tenant it would put every other business's
// credentials in every crew phone's bundle. Before this entry existed the
// manifest reported all twenty of the console's modules as ORPHANED, which
// was true of the graph and false of the tree: they were unreachable because
// the thing that reaches them had not been written, and this walker could not
// tell that apart from dead code. Now they are REACHABLE and the console has
// to keep earning it like everything else.
//
// IT NAMED THE WRONG FILE UNTIL 2026-09-09. This list held
// `v2/src/routes/ops/main.js`, which had been superseded on 2026-08-03: the
// console's entry moved to `v2/ops.html` → `v2/src/ops-main.js`, and the old
// file was reduced to a one-line graph anchor whose own header asked whoever
// owns this scanner to repoint ENTRIES and delete it. Walking from the anchor
// instead of the root produced a false positive at the top of the manifest —
// `v2/src/ops-main.js ORPHANED` — for the file that IS the console. The anchor
// is gone and the root is named.
//
// NOT A HOLE: the console has no build config of its own to scan. It is built
// by `v2/vite.config.js` under `--mode ops`, which swaps the entry and points
// outDir at `../public-ops` — and that file, like every Vite config, is loaded
// BY PATH rather than imported, so it would report ORPHANED if it were inside
// the scanned tree at all. It is not: only `v2/src` and `functions` are
// walked. (An earlier `v2/src/routes/ops/vite.config.js` is gone; this
// paragraph named it as a known orphan long after it stopped existing.)
const ENTRIES = ['v2/src/main.js', 'functions/index.js', 'v2/src/ops-main.js'];

// ─── Unreachable ON PURPOSE ──────────────────────────────────────────────
// A module that no entry can reach, where a RULE requires it. Not a way to
// silence a finding: each row names the rule and the test that keeps the file
// honest, and a row whose file has since become reachable is simply ignored
// (the status is computed first). `functions/reachability.test.cjs` carries the
// same idea under the name UNREACHABLE-BY-DESIGN, deliberately in the same
// vocabulary so the two instruments read alike.
const BY_DESIGN = new Map([
  ['functions/controlPlane.js', {
    why: 'control-plane.md §7 — the receiver runs in the crewdocket-control ' +
         'project, never in a tenant deployment, so functions/index.js must ' +
         'not require it (see its own header at :45-49)',
    test: 'functions/controlPlane.test.cjs'
  }]
]);

// Files that import product code but are not themselves product code. They
// keep a module from being invisible, but they cannot make it REACHABLE.
const IS_TEST = (r) => /\.test\.(mjs|cjs|js)$/.test(r);
const IS_TOOL = (r) => /^v2\/scripts\/|^scripts\/|^rules-test\//.test(r) && !IS_TEST(r);

// ─── Comment and string stripping ─────────────────────────────────────────
// This repo's comments are longer than its code and they quote import
// statements in prose — functions/index.js explains, in a comment, why a
// top-level `require("./ai.js")` was removed, directly above the line that
// requires it lazily. A naive regex reads both and cannot tell which one the
// runtime executes. So: walk the characters once, drop comments, and blank
// out string bodies EXCEPT the ones being consumed as specifiers (which are
// re-found afterwards on the stripped text, where every remaining quote is a
// real one).
function stripComments(src, { html = false } = {}) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];

    // HTML comment (Svelte markup)
    if (html && c === '<' && src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      i = end === -1 ? n : end + 3;
      out += ' ';
      continue;
    }

    // Block comment
    if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      out += ' ';
      continue;
    }

    // Line comment. Guarded against `https://` appearing outside a string
    // and against an escaped slash inside a regex literal (`/\/\//`).
    if (c === '/' && d === '/' && src[i - 1] !== ':' && src[i - 1] !== '\\') {
      const end = src.indexOf('\n', i);
      i = end === -1 ? n : end;
      continue;
    }

    // String / template literal: copied through verbatim, because the
    // specifier we are hunting for IS a string.
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === quote) break;
        // An unterminated single/double-quoted string ends at the newline —
        // that is a syntax error in real code, and treating it as running to
        // EOF would swallow the whole rest of the file.
        if (quote !== '`' && src[j] === '\n') break;
        j++;
      }
      out += src.slice(i, Math.min(j + 1, n));
      i = j + 1;
      continue;
    }

    out += c;
    i++;
  }
  return out;
}

// ─── Specifier extraction ─────────────────────────────────────────────────
const PATTERNS = [
  // import X from '…' / import {a,b} from '…' / import * as m from '…'
  [/\bimport\s+[^'"();]*?\bfrom\s*['"]([^'"]+)['"]/g, 'static'],
  // import '…'   (side effect: app.css, printStyles.css)
  [/\bimport\s*['"]([^'"]+)['"]/g, 'static'],
  // export … from '…'
  [/\bexport\s+[^'"();]*?\bfrom\s*['"]([^'"]+)['"]/g, 'static'],
  // import('…')
  [/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g, 'dynamic'],
  // require('…')
  [/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g, 'require'],
  // @import '…' / @import url('…')   (css)
  [/@import\s+(?:url\()?\s*['"]([^'"]+)['"]/g, 'static']
];

// ─── A quoted import inside an assertion is not an import ─────────────────
// This tree's suites assert on SOURCE TEXT: `has(name, SRC, "import { ts } from
// './ui.js'")`. The third argument is a needle, not a specifier — but it is a
// real string containing a real import statement, so the patterns below found
// it and resolved it relative to `v2/scripts/`, where no such file exists. That
// produced three permanent UNRESOLVED rows that were not defects and taught
// every reader to skim the section that is supposed to be empty.
//
// So: inside a TEST file, the argument list of `has(...)` / `lacks(...)` is
// blanked before the specifiers are read. Scoped to tests deliberately —
// product code calls `.has(` on Sets and Maps all day, and a blanket rule
// would eventually eat a real `import()` sitting inside one of those calls.
function blankAssertionArgs(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  const RE = /\b(?:has|lacks)\s*\(/g;
  while (i < n) {
    RE.lastIndex = i;
    const m = RE.exec(text);
    if (!m) { out += text.slice(i); break; }
    const openAt = m.index + m[0].length;      // just past the '('
    out += text.slice(i, openAt);
    // Walk to the matching ')'. String bodies are already intact here (the
    // comment stripper copies them through), so quotes have to be honoured or
    // a ')' inside an assertion message ends the scan early.
    let depth = 1;
    let j = openAt;
    while (j < n && depth > 0) {
      const c = text[j];
      if (c === '"' || c === "'" || c === '`') {
        const quote = c;
        j++;
        while (j < n) {
          if (text[j] === '\\') { j += 2; continue; }
          if (text[j] === quote) break;
          if (quote !== '`' && text[j] === '\n') break;
          j++;
        }
        j++;
        continue;
      }
      if (c === '(') depth++;
      else if (c === ')') depth--;
      j++;
    }
    // Replace the argument text with spaces of the same length so any line
    // numbers a future reader computes off this text stay honest.
    const body = text.slice(openAt, Math.min(j, n));
    out += body.replace(/[^\n]/g, ' ');
    i = Math.min(j, n);
  }
  return out;
}

function extractSpecifiers(file) {
  const ext = path.extname(file);
  let src;
  try { src = readFileSync(file, 'utf8'); } catch { return []; }
  let clean = stripComments(src, { html: ext === '.svelte' });
  if (IS_TEST(rel(file))) clean = blankAssertionArgs(clean);
  const found = new Map();               // spec -> kind (dynamic loses to static)
  for (const [re, kind] of PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(clean))) {
      const spec = m[1];
      const prev = found.get(spec);
      // A module imported both ways is statically bound — that is what
      // decides whether it lands in the entry chunk, so static wins.
      if (!prev || (prev === 'dynamic' && kind !== 'dynamic')) found.set(spec, kind);
    }
  }
  return [...found].map(([spec, kind]) => ({ spec, kind }));
}

// ─── Resolution ───────────────────────────────────────────────────────────
// Mirrors how Vite and node actually resolve the specifiers this tree uses.
// `./lib/store.svelte.js` is already exact; `./Shell.svelte` is exact;
// `./media-rehost` needs `.js`; `./comms/ui` would need `.js` too.
const RESOLVE_ORDER = ['', '.js', '.mjs', '.cjs', '.svelte', '.svelte.js', '.css', '.json',
  '/index.js', '/index.mjs', '/index.svelte.js'];

function resolveSpec(spec, fromFile) {
  if (!spec.startsWith('.') && !spec.startsWith('/')) return { external: true };
  // Vite aliases ($lib etc.) are not used in this tree; a '/'-rooted
  // specifier would be public-dir-relative, which is not a module.
  if (spec.startsWith('/')) return { external: true };
  const base = path.resolve(path.dirname(fromFile), spec.split('?')[0]);
  for (const suffix of RESOLVE_ORDER) {
    const cand = base + suffix;
    try {
      if (existsSync(cand) && statSync(cand).isFile()) return { file: cand };
    } catch { /* keep looking */ }
  }
  return { unresolved: true };
}

// ─── Walk the tree ────────────────────────────────────────────────────────
function walk(dir, acc = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, acc);
    else if (MODULE_EXT.has(path.extname(e.name))) acc.push(full);
  }
  return acc;
}

const moduleFiles = SCAN_DIRS.flatMap((d) => walk(abs(d))).sort();

// Importers that live outside the scanned dirs but pull product code in:
// the suites and the one-off maintenance scripts.
const externalImporters = [
  ...walk(abs('v2/scripts')),
  ...walk(abs('scripts')),
  ...walk(abs('rules-test'))
].filter((f) => !moduleFiles.includes(f) && f !== abs('v2/scripts/orphans.mjs'));

const allFiles = [...new Set([...moduleFiles, ...externalImporters])];

// ─── Build the graph ──────────────────────────────────────────────────────
/** rel -> { imports: [{to, kind, spec}], importedBy: [{from, kind}] } */
const graph = new Map();
const node = (r) => {
  if (!graph.has(r)) graph.set(r, { file: r, imports: [], importedBy: [] });
  return graph.get(r);
};
moduleFiles.forEach((f) => node(rel(f)));

const unresolved = [];

for (const file of allFiles) {
  const from = rel(file);
  const self = node(from);
  for (const { spec, kind } of extractSpecifiers(file)) {
    const res = resolveSpec(spec, file);
    if (res.external) continue;
    if (res.unresolved) { unresolved.push({ from, spec }); continue; }
    const to = rel(res.file);
    if (to === from) continue;                     // self-reference, ignore
    self.imports.push({ to, kind, spec });
    node(to).importedBy.push({ from, kind });
  }
}

// ─── Reachability from the entry points ───────────────────────────────────
const reachable = new Set();
const queue = ENTRIES.filter((e) => graph.has(e));
const missingEntries = ENTRIES.filter((e) => !graph.has(e));
while (queue.length) {
  const cur = queue.shift();
  if (reachable.has(cur)) continue;
  reachable.add(cur);
  for (const edge of node(cur).imports) if (!reachable.has(edge.to)) queue.push(edge.to);
}

// ─── Does anything RENDER this component? ─────────────────────────────────
// An import is not a wire. BackupPanel could be imported at the top of
// Settings.svelte and never placed in the markup, and the operator would
// still have no export button. So for every .svelte file, look in each
// importer for an actual instantiation: `<Name …>`, `<Name/>`, or a dynamic
// `<svelte:component this={Name}>` / a component held in a map.
const renderCache = new Map();
function textOf(r) {
  if (!renderCache.has(r)) {
    try { renderCache.set(r, stripComments(readFileSync(abs(r), 'utf8'), { html: r.endsWith('.svelte') })); }
    catch { renderCache.set(r, ''); }
  }
  return renderCache.get(r);
}

function localNameOf(importerText, targetRel) {
  // `import Foo from './lib/Foo.svelte'` — recover the LOCAL binding, which
  // is what the markup uses and is not always the filename.
  const bare = targetRel.split('/').pop();
  const re = new RegExp('import\\s+([A-Za-z_$][\\w$]*)\\s+from\\s*[\'"][^\'"]*' +
    bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\'"]');
  const m = importerText.match(re);
  return m ? m[1] : bare.replace(/\.svelte$/, '');
}

function renderersOf(r) {
  if (!r.endsWith('.svelte')) return null;
  const out = [];
  for (const { from, kind } of node(r).importedBy) {
    // A dynamically imported component has NO local binding to search the
    // markup for — App.svelte's route table and DrillsHost's drill table both
    // resolve the module at runtime and mount it through
    // `<svelte:component this={…}>` with a variable. Counting those as
    // "imported but never rendered" would flood the manifest with false
    // positives and bury the real ones, so a dynamic import counts as a mount
    // site by construction: the only reason to `import()` a component is to
    // mount it, and the mount is one variable away from the import.
    if (kind === 'dynamic') { out.push(from + ' (dynamic mount)'); continue; }
    const text = textOf(from);
    const name = localNameOf(text, r);
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rendered =
      new RegExp('<' + esc + '(?=[\\s/>])').test(text) ||                 // <Name …>
      new RegExp('this=\\{[^}]*\\b' + esc + '\\b').test(text) ||          // <svelte:component this={Name}>
      new RegExp('\\bcomponent\\s*[:=]\\s*' + esc + '\\b').test(text) ||  // a route/drill map entry
      new RegExp('[:,]\\s*' + esc + '\\s*[,}]').test(text) ||             // { '/x': Name }
      // Handed to a mount site as a VALUE. App.svelte's `Page()` returns
      // `Dashboard` or `NotFound` and the markup mounts the result as
      // `<PageComponent />` — the component is rendered, but its own name
      // never appears in a tag, and calling that "never rendered" would be
      // wrong about the two most-used screens in the app.
      new RegExp('\\breturn\\s+' + esc + '\\s*[;\\n]').test(text) ||
      new RegExp('=\\s*' + esc + '\\s*[;,)\\]]').test(text);
    if (rendered) out.push(from);
  }
  return out;
}

// ─── Does the router know about this route? ───────────────────────────────
// App.svelte holds `'/jobs': () => import('./routes/Jobs.svelte')`. A route
// component can also be reached from a non-router site (LoginScreen pulls
// Signup.svelte in directly), which is a legitimate wire but NOT a route —
// the distinction matters, because "reachable" and "has a URL" are different
// promises to the user.
function routeRegistration(r) {
  if (!/\/routes\//.test(r)) return null;
  const bare = r.split('/').pop().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hits = [];
  for (const { from } of node(r).importedBy) {
    const text = textOf(from);
    // `'/path': () => import('…/Name.svelte')`  — the lazy route table
    const lazy = new RegExp("['\"](/[^'\"]*)['\"]\\s*:\\s*\\(\\)\\s*=>\\s*import\\([^)]*" + bare);
    // `'/path': Name` — an eager table
    const name = localNameOf(text, r).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const eager = new RegExp("['\"](/[^'\"]*)['\"]\\s*:\\s*" + name + "\\b");
    // The hand-written branch. Dashboard is not in LAZY_ROUTES because it
    // ships in the entry chunk — its URL is decided by
    // `if (p === '/' || p === '/dashboard') return Dashboard;`. That IS a
    // route registration, and reporting it as NO-ROUTE would send a wave to
    // "fix" the front page.
    const branch = new RegExp("['\"](/[^'\"\\n]*)['\"][^\\n]*\\b" + name + "\\b");
    const m = text.match(lazy) || text.match(eager) || text.match(branch);
    if (m) hits.push({ from, path: m[1] });
  }
  return hits;
}

// ─── Which functions entry point exports it? ──────────────────────────────
// A Cloud Functions module that index.js never requires is not deployed, no
// matter how well tested it is. Report the exact require chain when there is
// one, so "it is wired" is checkable rather than asserted.
function functionsChain(r) {
  if (!r.startsWith('functions/')) return null;
  if (r === 'functions/index.js') return ['functions/index.js'];
  // BFS backwards to functions/index.js
  const seen = new Set([r]);
  const q = [[r]];
  while (q.length) {
    const trail = q.shift();
    const head = trail[trail.length - 1];
    for (const { from } of node(head).importedBy) {
      if (seen.has(from)) continue;
      seen.add(from);
      const next = [...trail, from];
      if (from === 'functions/index.js') return next.reverse();
      q.push(next);
    }
  }
  return null;
}

// ─── Classify ─────────────────────────────────────────────────────────────
const rows = [];
for (const f of moduleFiles) {
  const r = rel(f);
  if (IS_TEST(r)) continue;                       // a suite is not shipped code
  const n = node(r);
  const importers = n.importedBy;
  const productImporters = importers.filter((i) => !IS_TEST(i.from) && !IS_TOOL(i.from));
  const testImporters = importers.filter((i) => IS_TEST(i.from));
  const toolImporters = importers.filter((i) => IS_TOOL(i.from));

  let status;
  if (reachable.has(r)) status = 'REACHABLE';
  else if (BY_DESIGN.has(r)) status = 'BY-DESIGN';
  else if (productImporters.length === 0 && testImporters.length) status = 'TEST-ONLY';
  else status = 'ORPHANED';

  // An orphan whose only importers are themselves orphans: name the head of
  // the cluster so one decision covers the whole limb.
  const via = status === 'ORPHANED'
    ? productImporters.filter((i) => !reachable.has(i.from)).map((i) => i.from)
    : [];

  rows.push({
    file: r,
    status,
    isEntry: ENTRIES.includes(r),
    importers: importers.map((i) => `${i.from} (${i.kind})`),
    productImporters: productImporters.length,
    testImporters: testImporters.map((i) => i.from),
    toolImporters: toolImporters.map((i) => i.from),
    via,
    byDesign: BY_DESIGN.get(r) || null,
    renderedBy: renderersOf(r),
    routes: routeRegistration(r),
    functionsChain: functionsChain(r),
    imports: n.imports.length
  });
}

rows.sort((a, b) => a.file.localeCompare(b.file));

// ─── Report ───────────────────────────────────────────────────────────────
const argv = new Set(process.argv.slice(2));
// BY-DESIGN is a verdict, not a finding: a rule requires the file to be
// unreachable and a test keeps it honest. It is listed, never counted.
const orphans = rows.filter((r) => r.status !== 'REACHABLE' && r.status !== 'BY-DESIGN');
const byDesign = rows.filter((r) => r.status === 'BY-DESIGN');

if (argv.has('--json')) {
  console.log(JSON.stringify({
    root: rel(ROOT) || '.',
    entries: ENTRIES,
    missingEntries,
    counts: {
      modules: rows.length,
      reachable: rows.filter((r) => r.status === 'REACHABLE').length,
      orphaned: rows.filter((r) => r.status === 'ORPHANED').length,
      testOnly: rows.filter((r) => r.status === 'TEST-ONLY').length,
      byDesign: byDesign.length
    },
    unresolved,
    modules: rows
  }, null, 2));
} else {
  const show = argv.has('--orphans') ? orphans : rows;
  const pad = (s, w) => String(s).padEnd(w);
  const width = Math.min(52, Math.max(...show.map((r) => r.file.length), 10));

  console.log('\nORPHAN MANIFEST — ' + (rel(ROOT) || '.'));
  console.log('entries: ' + ENTRIES.join(', ') + (missingEntries.length ? '  [MISSING: ' + missingEntries.join(', ') + ']' : ''));
  console.log('─'.repeat(width + 60));

  for (const r of show) {
    const flags = [];
    if (r.isEntry) flags.push('entry');
    if (r.renderedBy && r.renderedBy.length === 0 && r.importers.length) flags.push('IMPORTED-BUT-NEVER-RENDERED');
    if (r.routes && r.routes.length) flags.push('route ' + r.routes.map((h) => h.path).join(','));
    else if (r.routes) flags.push('NO-ROUTE');
    if (r.functionsChain === null && r.file.startsWith('functions/')) flags.push('NOT-IN-FUNCTIONS-ENTRY');
    if (r.via.length) flags.push('via ' + r.via.join(','));
    if (r.byDesign) flags.push('BY DESIGN');
    console.log(pad(r.file, width) + '  ' + pad(r.status, 10) + '  ' +
      pad(r.importers.length + ' importer' + (r.importers.length === 1 ? '' : 's'), 13) +
      (flags.length ? '· ' + flags.join(' · ') : ''));
    if (r.status !== 'REACHABLE' && r.importers.length) {
      console.log(' '.repeat(width + 2) + '  ↳ ' + r.importers.join(', '));
    }
    if (r.byDesign) {
      console.log(' '.repeat(width + 2) + '  ↳ ' + r.byDesign.why);
      console.log(' '.repeat(width + 2) + '    kept honest by ' + r.byDesign.test);
    }
  }

  if (unresolved.length) {
    console.log('\nUNRESOLVED SPECIFIERS (an import that points at no file on disk):');
    for (const u of unresolved) console.log('  ' + u.from + ' → ' + u.spec);
  }

  console.log('\n' + rows.length + ' modules · ' +
    rows.filter((r) => r.status === 'REACHABLE').length + ' reachable · ' +
    rows.filter((r) => r.status === 'ORPHANED').length + ' orphaned · ' +
    rows.filter((r) => r.status === 'TEST-ONLY').length + ' test-only · ' +
    byDesign.length + ' by design\n');
}

if (argv.has('--strict') && orphans.length) process.exit(1);
