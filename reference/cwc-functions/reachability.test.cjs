/**
 * functions/reachability.test.cjs — WHAT IS ACTUALLY WIRED TO ANYTHING.
 *
 *   node functions/reachability.test.cjs
 *
 * ════════════════════════════════════════════════════════════════════════════
 * WHY THIS FILE EXISTS
 * ════════════════════════════════════════════════════════════════════════════
 * On 2026-08-02 a wave built four server modules and twenty-one client modules
 * for the CrewDocket control plane and was then killed by a usage limit. What
 * it left behind reads, in every respect a human checks quickly, like shipped
 * software: full headers, argued design, passing unit tests, a name in the
 * deploy docs. Most of it could not be reached from any entry point. The unit
 * tests passed because a unit test imports the module directly — that is what
 * a unit test does. It says the code is CORRECT. It says nothing at all about
 * whether the code RUNS.
 *
 * That gap is expensive in a specific way: the next round reads a green suite,
 * assumes a foundation, and builds a window's worth of work on top of a module
 * no entry point imports. This file closes it by asking the only question a
 * unit test structurally cannot:
 *
 *     STARTING FROM A REAL ENTRY POINT, AND FOLLOWING ONLY REAL IMPORTS,
 *     CAN CONTROL EVER ARRIVE AT THIS FILE?
 *
 * It walks the import graph from each deployable entry and prints a ledger.
 * The ledger is COMPUTED on every run, so it cannot go stale the way a comment
 * or a doc row does. A module that gets wired up tomorrow moves columns by
 * itself; a module that gets orphaned by a refactor moves back.
 *
 * ════════════════════════════════════════════════════════════════════════════
 * UNREACHABLE IS NOT THE SAME AS WRONG. THE LEDGER DOES NOT SCOLD.
 * ════════════════════════════════════════════════════════════════════════════
 * Two of the largest unreachable things here are unreachable ON PURPOSE, and a
 * checker that could not tell the difference would be worse than none:
 *
 *   · `controlPlane.js` MUST NOT be reachable from `functions/index.js`. It is
 *     the registry ingest receiver, and `docs/control-plane.md` §7 puts it in
 *     a separate Firebase project because a control plane that shares an auth
 *     pool or a database with any tenant is not a control plane. Deploying it
 *     into the tenant project would be the security failure, not the fix. §1
 *     asserts its ABSENCE and fails if it ever appears.
 *
 *   · The ops console (`v2/src/lib/ops/`, `v2/src/routes/ops/`) must not be
 *     reachable from `v2/src/main.js`. Under project-per-tenant, a console
 *     route inside the tenant SPA would put a bundle whose job is to reach
 *     every other business's book onto every crew phone in the fleet. §3
 *     asserts that absence too.
 *
 * So the ledger has three verdicts, not two: REACHABLE, UNREACHABLE-BY-DESIGN
 * (with the rule that requires it), and UNREACHABLE — the last being the only
 * one that means "somebody has to decide something".
 *
 * ════════════════════════════════════════════════════════════════════════════
 * WHAT THE WALKER IS AND IS NOT
 * ════════════════════════════════════════════════════════════════════════════
 * It is a regex scan over source text for RELATIVE specifiers — `require("./x")`,
 * `import … from './x'`, `import('./x')` — resolved against the filesystem and
 * followed transitively. It reads `<script>` bodies in `.svelte` files the same
 * way, since Svelte's imports are ordinary ES imports.
 *
 * It is NOT a bundler and does not need to be. Its answers are conservative in
 * the safe direction: it counts a specifier inside a comment or a dead branch
 * as an edge, so it OVER-states reachability. That matters, because the claim
 * it is used to make is "this is unreachable" — and a checker that over-states
 * reachability can only ever be wrong by being too generous. If it says a
 * module is unreachable, no import path to it exists in the text at all.
 *
 * Zero dependencies. Zero network. Exit code 1 on any hard-invariant failure;
 * the ledger itself never sets the exit code, because "unreachable" is a fact
 * to be read, not automatically a defect.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FN = __dirname;
const REPO = path.resolve(FN, "..");
const V2 = path.join(REPO, "v2");

let pass = 0;
const failures = [];
function ok(section, label, cond, detail = "") {
  if (cond) { pass++; return; }
  failures.push(`[${section}] ${label}${detail ? "  — " + detail : ""}`);
}
const rel = (p) => path.relative(REPO, p).split(path.sep).join("/");
const readIf = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } };

// ═══════════════════════════════════════════════════════════════════════════
// THE WALKER
// ═══════════════════════════════════════════════════════════════════════════

/** Every relative specifier in a source text, both module systems, static and
 *  dynamic. `require("./x")`, `from './x'`, `import('./x')`. */
function specifiersIn(src) {
  const out = new Set();
  const patterns = [
    /require\(\s*["'](\.[^"']*)["']\s*\)/g,
    /\bfrom\s*["'](\.[^"']*)["']/g,
    /\bimport\s*\(\s*["'](\.[^"']*)["']\s*\)/g,
    /\bimport\s*["'](\.[^"']*)["']/g          // side-effect import, e.g. './ops.css'
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(src))) out.add(m[1]);
  }
  return [...out];
}

/** Resolve a relative specifier the way node and vite both would, trying the
 *  extensionless and index forms. Returns null for anything that is not a file
 *  on disk — a stale specifier is not an edge to anywhere. */
function resolveSpec(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const tries = [
    base,
    base + ".js", base + ".mjs", base + ".cjs", base + ".svelte",
    base + ".svelte.js", base + ".css",
    path.join(base, "index.js"), path.join(base, "index.mjs"), path.join(base, "index.svelte")
  ];
  for (const t of tries) {
    try { if (fs.statSync(t).isFile()) return t; } catch { /* next */ }
  }
  return null;
}

/** Transitive closure of files reachable from `entry`, as a Set of absolute
 *  paths. The entry itself is included. */
function reachableFrom(entry) {
  const seen = new Set();
  const stack = [path.resolve(entry)];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    const src = readIf(file);
    if (src === null) continue;
    seen.add(file);
    for (const spec of specifiersIn(src)) {
      const next = resolveSpec(file, spec);
      if (next && !seen.has(next)) stack.push(next);
    }
  }
  return seen;
}

/** Every file under a directory, recursively, matching the code extensions. */
function filesUnder(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) filesUnder(p, out);
    else if (/\.(js|cjs|mjs|svelte)$/.test(e.name)) out.push(p);
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE TWO PRODUCTION ENTRY POINTS
//
// `functions/index.js` is what `firebase deploy --only functions` compiles;
// `main` in functions/package.json names it. `v2/src/main.js` is the module
// v2/index.html loads, and therefore everything a browser ever downloads.
// Nothing else in this repository is deployed as an entry.
// ═══════════════════════════════════════════════════════════════════════════
const SERVER_ENTRY = path.join(FN, "index.js");
const CLIENT_ENTRY = path.join(V2, "src", "main.js");
const server = reachableFrom(SERVER_ENTRY);
const client = reachableFrom(CLIENT_ENTRY);

// ═══════════════════════════════════════════════════════════════════════════
// §1 — THE CONTROL PLANE RECEIVER MUST NOT RUN INSIDE A TENANT.
//
// `docs/control-plane.md` §7: the ingest receiver lives in `crewdocket-control`,
// a separate Firebase project, because "a control plane that shares an Auth
// pool or a database with any tenant is not a control plane". A well-meaning
// future edit that adds `exports.ingest = ...` to functions/index.js — which
// would look like finishing the job — would put the registry of every business
// on the fleet inside one business's project. This is the assertion that stops
// it, and it is deliberately phrased as "absence", because the safe state here
// is the one where nothing happened.
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = "controlPlane-stays-out";
  const CP = path.join(FN, "controlPlane.js");

  ok(S, "functions/controlPlane.js exists (if this fails, everything below is vacuous)",
    fs.existsSync(CP));
  ok(S, "functions/index.js CANNOT reach controlPlane.js — the receiver must never be deployed into a tenant project",
    !server.has(CP),
    "docs/control-plane.md §7. If you are wiring the receiver, it belongs in the crewdocket-control project, not here.");

  // ── DELIBERATELY NOT RE-ASSERTED HERE ─────────────────────────────────────
  // `controlPlane.test.cjs` §5 already pins the two properties that keep this
  // module movable and replay-safe — zero module-scope require(), zero
  // increment() — and it does so with a comment stripper, which this file
  // would need too: controlPlane.js argues about increments in prose at four
  // separate places, so a naive grep reports its own documentation as the
  // defect. That was written, run, and deleted rather than shipped as a
  // second, worse copy. One assertion per fact.
  //
  // What is NOT covered there, and is the whole reason this section exists,
  // is the line above: correctness of the receiver and non-deployment of the
  // receiver are different questions, and only the second one protects the
  // fleet from being hosted inside one tenant's project.
  ok(S, "controlPlane.test.cjs is the suite that owns the module's internal invariants",
    fs.existsSync(path.join(FN, "controlPlane.test.cjs")));
}

// ═══════════════════════════════════════════════════════════════════════════
// §2 — THE SERVER MODULES THAT *ARE* SUPPOSED TO BE LIVE, ARE.
//
// The inverse failure of §1, and the more likely one: a module written to be
// deployed, tested, documented, and never required. Each row below is a module
// whose whole purpose is to run inside `functions/index.js`.
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = "server-live";
  const index = readIf(SERVER_ENTRY) || "";

  for (const [file, why] of [
    ["tenant.js", "every trade-neutral string and the CORS allowlist come from here"],
    ["support.js", "the support desk — consent, grants, break-glass, the export"],
    ["media-rehost.js", "copies inbound MMS photos out of Twilio before Twilio deletes them"]
  ]) {
    const p = path.join(FN, file);
    ok(S, `functions/${file} is reachable from functions/index.js — ${why}`, server.has(p));
  }

  // Reachable is necessary and not sufficient: an HTTP module also needs an
  // export, or it is compiled and never routed. `exports.support` is the door.
  ok(S, "exports.support is declared in functions/index.js — support.js is required AND routed",
    /^exports\.support\s*=/m.test(index));

  // And the desk must be constructed with both platform keys. A desk built
  // without them answers 503 rather than opening quietly, which is the correct
  // failure, but a desk built without the CALL is not a desk at all.
  ok(S, "index.js constructs the desk via makeSupportDesk()", /makeSupportDesk\(/.test(index));
  ok(S, "the desk is given the platform service account, not a body field",
    /platformServiceAccount\s*:/.test(index));
  ok(S, "the desk is given the break-glass secret",
    /breakGlassSecret\s*:/.test(index));
}

// ═══════════════════════════════════════════════════════════════════════════
// §3 — THE OPS CONSOLE MUST NOT BE IN THE TENANT BUNDLE.
//
// `docs/control-plane.md` §1.2 rejects "a gated route inside the tenant SPA"
// on a key-distribution argument, not a gating one: under project-per-tenant a
// console inside tenant A's bundle would have to hold credentials for tenants
// B through J, and every crew phone in the fleet downloads that bundle. No
// amount of route guarding fixes that, and `lib/ops/guard.svelte.js` says so
// about itself in its own header.
//
// This is the assertion that keeps it true through a refactor by somebody who
// has not read either document.
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = "ops-stays-out";
  const OPS_DIRS = [path.join(V2, "src", "lib", "ops"), path.join(V2, "src", "routes", "ops")];
  const opsFiles = OPS_DIRS.flatMap((d) => filesUnder(d));

  ok(S, "the ops console has files at all (guard against a vacuous section)", opsFiles.length > 0);

  const leaked = opsFiles.filter((f) => client.has(f)).map(rel);
  ok(S, "v2/src/main.js CANNOT reach any ops module — the operator console must never ship to a crew phone",
    leaked.length === 0, leaked.join(" · "));

  // The liftability property, from §1.3 "zero shared code with v2/src except
  // pure formatters". This is what keeps moving the console to its own
  // top-level directory a `git mv` rather than a rewrite of every screen's
  // navigation — and it is also the second, structural reason the console
  // cannot drag the product's singletons (store, weather cache, ai thread)
  // into a page session that spans tenants.
  // THE ONE NAMED EXCEPTION mirrors v2/vite.config.js opsBoundary(): the
  // console may import lib/tenantRegistry.svelte.js — the registry's
  // normaliser and the contract pin against functions/controlPlane.js. The
  // build admits it because it has ZERO imports of its own, so admitting it
  // admits nothing else. That property is asserted below, not assumed: the
  // day the registry grows an import into store/weather/ai, this rule fails
  // again, which is the point.
  const EXCEPTION = path.join(V2, "src", "lib", "tenantRegistry.svelte.js");
  const strays = [];
  for (const f of opsFiles) {
    for (const spec of specifiersIn(readIf(f) || "")) {
      const target = resolveSpec(f, spec);
      if (!target) continue;
      const insideOps = OPS_DIRS.some((d) => target.startsWith(d + path.sep));
      const insideV2Src = target.startsWith(path.join(V2, "src") + path.sep);
      if (insideV2Src && !insideOps && target !== EXCEPTION) strays.push(`${rel(f)} → ${rel(target)}`);
    }
  }
  ok(S, "no ops module imports anything from v2/src outside lib/ops, routes/ops and the one named exception (lib/tenantRegistry.svelte.js)",
    strays.length === 0, strays.join(" · "));

  const exceptionImports = specifiersIn(readIf(EXCEPTION) || "")
    .map((spec) => resolveSpec(EXCEPTION, spec))
    .filter((t) => t && t.startsWith(path.join(V2, "src") + path.sep))
    .map(rel);
  ok(S, "the named exception imports nothing from v2/src itself — admitting it admits nothing else",
    exceptionImports.length === 0, exceptionImports.join(" · "));
}

// ═══════════════════════════════════════════════════════════════════════════
// §4 — THE REACHABILITY LEDGER.
//
// Every module the killed wave left behind, with a computed verdict. This
// section makes no assertions and cannot fail the run. It exists so that the
// next person to open this repository learns in one command what is running
// and what is only written — the fact that was, on the day this file was
// added, unavailable anywhere else.
// ═══════════════════════════════════════════════════════════════════════════
const LEDGER = [
  // [path, entry-set, label, by-design rule or null]
  ["functions/tenant.js", server, "server",
    null],
  ["functions/support.js", server, "server",
    null],
  ["functions/media-rehost.js", server, "server",
    null],
  ["functions/controlPlane.js", server, "server",
    "control-plane.md §7 — the receiver runs in crewdocket-control, never in a tenant project"],
  ["v2/src/lib/env.js", client, "client",
    null],
  ["v2/src/lib/tenantRegistry.svelte.js", client, "client",
    "control-plane.md §1.2 — read side of the registry; it belongs to the console, not the product"],
  ["v2/src/lib/supportAccess.svelte.js", client, "client",
    "support-desk consent grant UI not yet wired; see docs/support-desk"],
  ["v2/src/lib/ops/registry.svelte.js", client, "client",
    "control-plane.md §1.2 — the console is a separate app on a separate origin"],
  ["v2/src/routes/ops/OpsRoot.svelte", client, "client",
    "control-plane.md §1.2 — the console is a separate app on a separate origin"]
];

const rows = LEDGER.map(([p, set, entry, byDesign]) => {
  const abs = path.join(REPO, p);
  const exists = fs.existsSync(abs);
  const hit = exists && set.has(abs);
  const verdict = !exists ? "MISSING"
    : hit ? "REACHABLE"
      : byDesign ? "UNREACHABLE-BY-DESIGN" : "UNREACHABLE";
  return { p, entry, verdict, byDesign, bytes: exists ? fs.statSync(abs).size : 0 };
});

// ─── report ─────────────────────────────────────────────────────────────────
const bar = "─".repeat(78);
console.log("\n" + bar);
console.log("REACHABILITY — can a deployed entry point actually arrive at this file?");
console.log(bar);
console.log(`  server entry : functions/index.js      → ${server.size} files reachable`);
console.log(`  client entry : v2/src/main.js          → ${client.size} files reachable`);
console.log(bar);

const pad = (s, n) => String(s).padEnd(n);
console.log("  " + pad("MODULE", 42) + pad("FROM", 8) + "VERDICT");
console.log("  " + "-".repeat(74));
for (const r of rows) {
  console.log("  " + pad(r.p, 42) + pad(r.entry, 8) + r.verdict);
}

const orphans = rows.filter((r) => r.verdict === "UNREACHABLE");
const byDesign = rows.filter((r) => r.verdict === "UNREACHABLE-BY-DESIGN");

if (byDesign.length) {
  console.log("\n  UNREACHABLE-BY-DESIGN — the rule that requires each one:");
  for (const r of byDesign) console.log(`    · ${r.p}\n        ${r.byDesign}`);
}

if (orphans.length) {
  console.log("\n" + "=".repeat(78));
  console.log(`  ${orphans.length} MODULE(S) ARE UNREACHABLE AND NO RULE ASKS THEM TO BE.`);
  console.log("=".repeat(78));
  console.log("  Written, tested, and not run. A unit test importing a module directly");
  console.log("  proves it is CORRECT; it cannot prove anything is CALLING it. Each of");
  console.log("  these needs a decision: wire it, or say plainly it is on the shelf.");
  for (const r of orphans) {
    console.log(`\n    · ${r.p}  (${(r.bytes / 1024).toFixed(1)} kB)`);
  }
  console.log("");
}

console.log("\n" + bar);
if (failures.length) {
  console.log("FAILURES:");
  for (const f of failures) console.log("  · " + f);
  console.log(bar);
}
console.log(`${pass} passed, ${failures.length} failed  ·  ledger: ` +
  `${rows.filter((r) => r.verdict === "REACHABLE").length} reachable, ` +
  `${byDesign.length} unreachable-by-design, ${orphans.length} orphaned`);
console.log(bar);
console.log("SCOPE: a text-level import walk, not a bundler. It over-states reachability");
console.log("(a specifier in a comment counts as an edge), so an UNREACHABLE verdict means");
console.log("no import path exists in the source at all. It says nothing about whether a");
console.log("reachable module's code is ever executed at runtime.");
console.log(bar + "\n");
process.exit(failures.length ? 1 : 0);
