/**
 * functions/scheduled-backup.test.cjs — DONE.md gate 2.2, graded.
 *
 *   node functions/scheduled-backup.test.cjs
 *
 * THE ONE QUESTION THIS ANSWERS: if the nightly off-site backup breaks, does
 * Sam find out? Every other property below is in service of that one.
 *
 * WHY A TEST AND NOT A COMMENT. This is the code that stands between a real
 * business and total data loss, and its entire failure surface is invisible:
 * it runs at 03:15 when nobody is watching, it writes to a bucket nobody
 * opens, and when it goes wrong it goes wrong SILENTLY. A backup nobody has
 * ever restored is a rumour; a backup whose alarm has never fired is a second
 * rumour stacked on the first. So this file fires the alarm on purpose, in
 * every shape the alarm has, against fakes.
 *
 * NO NETWORK. NO CREDENTIALS. NO CLOUD RESOURCE CREATED. NOTHING DEPLOYED.
 * runBackup() takes its whole world as a `deps` object precisely so this file
 * can hand it a world where the export fails, or writes nothing, or shrinks by
 * 85 percent, or never finishes.
 *
 * Non-ASCII appears only as \u escapes on purpose: this repo has a standing
 * OneDrive sync-truncation hazard, and the encoding assertions in section 8
 * would quietly stop testing anything if their literals rotted.
 */
const fs = require("fs");
const path = require("path");

const FN = __dirname;
const ROOT = path.join(FN, "..");
const B = require(path.join(FN, "scheduled-backup.js"));

let pass = 0;
let fail = 0;
const failures = [];

function ok(label, cond) {
  if (cond) { pass++; return; }
  fail++; failures.push(label);
  console.log("FAIL " + label);
}
function eq(label, got, want) {
  if (got === want) { pass++; return; }
  fail++; failures.push(label);
  console.log("FAIL " + label);
  console.log("  got:  " + JSON.stringify(got));
  console.log("  want: " + JSON.stringify(want));
}
function section(n) { console.log("\n── " + n); }

const HOUR = 3600000;
const DAY = 24 * HOUR;

/** A realistic Firestore export layout, as gsutil would list it. */
function exportObjects(runId, opts) {
  const o = opts || {};
  const kinds = o.kinds || ["cwc", "threads", "publicShares"];
  const dataBytes = o.dataBytes == null ? 900000 : o.dataBytes;
  const p = "firestore/" + runId + "/";
  const out = [];
  if (o.manifest !== false) {
    out.push({name: p + runId + ".overall_export_metadata", size: 412});
  }
  for (const k of kinds) {
    const kp = p + "all_namespaces/kind_" + k + "/";
    out.push({name: kp + "all_namespaces_kind_" + k + ".export_metadata", size: 208});
    if (o.outputs !== false) {
      out.push({name: kp + "output-0", size: Math.round(dataBytes / kinds.length)});
    }
  }
  return out;
}

/**
 * A fake world. `store` is a flat object map keyed by name, exactly like a
 * bucket, and listObjects does a real prefix filter over it.
 */
function makeWorld(opts) {
  const o = opts || {};
  let clock = o.now == null ? Date.parse("2026-08-03T03:15:00Z") : o.now;
  const calls = {
    started: [], notified: [], receipts: [], receiptObjects: [],
    ledgerWrites: [], logs: [], checks: 0, lists: [],
  };
  let store = (o.objects || []).slice();
  let ledger = o.ledger === undefined ? null : o.ledger;
  let checksLeft = o.notDoneFor == null ? 0 : o.notDoneFor;
  let landed = false;

  const deps = {
    cfg: B.resolveConfig(Object.assign({BACKUP_BUCKET: "off-site"}, o.env || {})),
    now: () => clock,
    sleep: (ms) => { clock += ms; return Promise.resolve(); },
    log: {
      info: (m, x) => calls.logs.push({level: "info", m, d: x}),
      warn: (m, x) => calls.logs.push({level: "warn", m, d: x}),
      error: (m, x) => calls.logs.push({level: "error", m, d: x}),
    },
    async readLedger() {
      if (o.readLedgerThrows) throw new Error("firestore unavailable");
      return ledger;
    },
    async writeLedger(next) {
      if (o.writeLedgerThrows) throw new Error("firestore read-only");
      calls.ledgerWrites.push(next); ledger = next;
    },
    async writeReceipt(runId, r) {
      if (o.writeReceiptThrows) throw new Error("firestore read-only");
      calls.receipts.push({runId, r});
    },
    async writeReceiptObject(name, body) {
      if (o.writeReceiptObjectThrows) throw new Error("403 forbidden");
      calls.receiptObjects.push({name, body});
    },
    async startExport(req) {
      calls.started.push(req);
      if (o.startThrows) throw new Error(o.startThrows);
      return {operationName: "projects/p/databases/(default)/operations/op-1"};
    },
    async checkExport() {
      calls.checks++;
      if (o.checkThrows) throw new Error("could not read operation");
      if (checksLeft > 0) { checksLeft--; return {done: false, error: ""}; }
      if (o.operationError) return {done: true, error: o.operationError};
      // The export "lands" its bytes the moment it reports done - once, so a
      // run that checks twice does not double the archive.
      if (!o.writesNothing && o.landsObjects && !landed) {
        store = store.concat(o.landsObjects); landed = true;
      }
      return {done: true, error: ""};
    },
    async listObjects(prefix) {
      calls.lists.push(prefix);
      if (o.listThrows) throw new Error("bucket not found");
      if (o.listThrowsOnRoot && !/T\d{4}Z\/$/.test(prefix)) {
        throw new Error("bucket not found");
      }
      return store.filter((f) => String(f.name).startsWith(prefix));
    },
    async notify(text) {
      if (o.notifyThrows) throw new Error("twilio 500");
      calls.notified.push(text);
    },
  };
  return {deps, calls, get ledger() { return ledger; }};
}

function runIdsBack(now, days) {
  return days.map((d) => B.runIdFor(new Date(now - d * DAY)));
}

async function main() {

// ═══════════════════════════════════════════════════════════════════════════
// 1. CONFIG — an unconfigured backup must be a well-behaved state, not a crash
// ═══════════════════════════════════════════════════════════════════════════
section("1. config resolution");

{
  const c = B.resolveConfig({});
  eq("empty env -> not enabled", c.enabled, false);
  eq("empty env -> no bucket", c.bucket, "");
  ok("empty env -> reason names the env var", /BACKUP_BUCKET/.test(c.reason));
  eq("empty env -> default prefix", c.prefix, "firestore");
  eq("empty env -> default database", c.databaseId, "(default)");
  eq("empty env -> default retention", c.retentionDays, 90);
  eq("empty env -> falls back to the live project", c.projectId, "cwc-pro-34d0f");

  for (const junk of [undefined, null, {}, [], {BACKUP_BUCKET: null},
    {BACKUP_BUCKET: "   "}, {BACKUP_BUCKET: 42}, {BACKUP_RETENTION_DAYS: "abc"},
    {BACKUP_RETENTION_DAYS: "-5"}, {BACKUP_PREFIX: "///"}]) {
    let threw = false;
    let cfg = null;
    try { cfg = B.resolveConfig(junk); } catch (e) { threw = true; }
    ok("junk env does not throw: " + JSON.stringify(junk), !threw);
    ok("junk env still yields a prefix: " + JSON.stringify(junk),
      Boolean(cfg && cfg.prefix));
  }
  eq("garbage retention falls back to 90",
    B.resolveConfig({BACKUP_RETENTION_DAYS: "abc"}).retentionDays, 90);
  eq("negative retention falls back to 90",
    B.resolveConfig({BACKUP_RETENTION_DAYS: "-5"}).retentionDays, 90);
}

{
  // Sam will paste a gs:// URI with a trailing slash and a path. He must not
  // spend a night texting about it.
  eq("bare name", B.normalizeBucket("my-backups"), "my-backups");
  eq("gs:// stripped", B.normalizeBucket("gs://my-backups"), "my-backups");
  eq("trailing slash stripped", B.normalizeBucket("gs://my-backups/"), "my-backups");
  eq("pasted path stripped", B.normalizeBucket("gs://my-backups/firestore/"), "my-backups");
  eq("uppercase folded", B.normalizeBucket("GS://My-Backups"), "my-backups");
  eq("whitespace trimmed", B.normalizeBucket("  my-backups  "), "my-backups");
  eq("empty stays empty", B.normalizeBucket(""), "");
  eq("null stays empty", B.normalizeBucket(null), "");

  eq("prefix leading slash", B.normalizePrefix("/firestore", "x"), "firestore");
  eq("prefix trailing slash", B.normalizePrefix("firestore/", "x"), "firestore");
  eq("prefix nested kept", B.normalizePrefix("a/b/c", "x"), "a/b/c");
  eq("prefix empty -> fallback", B.normalizePrefix("", "firestore"), "firestore");
}

{
  const on = B.resolveConfig({BACKUP_BUCKET: "gs://off-site/"});
  eq("configured -> enabled", on.enabled, true);
  eq("configured -> bucket", on.bucket, "off-site");
  eq("configured -> receipts prefix", on.receiptsPrefix, "firestore/_receipts");

  // The kill switch has to work without a redeploy, and "0"/"false" must NOT
  // count as "disabled" or the switch is a trap.
  eq("BACKUP_DISABLED=1 disables",
    B.resolveConfig({BACKUP_BUCKET: "b", BACKUP_DISABLED: "1"}).enabled, false);
  eq("BACKUP_DISABLED=0 does NOT disable",
    B.resolveConfig({BACKUP_BUCKET: "b", BACKUP_DISABLED: "0"}).enabled, true);
  eq("BACKUP_DISABLED=false does NOT disable",
    B.resolveConfig({BACKUP_BUCKET: "b", BACKUP_DISABLED: "false"}).enabled, true);
  eq("BACKUP_DISABLED empty does NOT disable",
    B.resolveConfig({BACKUP_BUCKET: "b", BACKUP_DISABLED: ""}).enabled, true);
  ok("disabled reason is explicit",
    /BACKUP_DISABLED/.test(B.resolveConfig({BACKUP_BUCKET: "b", BACKUP_DISABLED: "1"}).reason));

  eq("named database threads through",
    B.databaseNameFor(B.resolveConfig({BACKUP_BUCKET: "b", BACKUP_DATABASE: "second"})),
    "projects/cwc-pro-34d0f/databases/second");
  eq("default database name",
    B.databaseNameFor(B.resolveConfig({BACKUP_BUCKET: "b"})),
    "projects/cwc-pro-34d0f/databases/(default)");
  eq("project id from the runtime env",
    B.resolveConfig({BACKUP_BUCKET: "b", GCLOUD_PROJECT: "crewdocket"}).projectId,
    "crewdocket");
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. RUN IDENTITY — the folder name is the archive's sort key AND its clock
// ═══════════════════════════════════════════════════════════════════════════
section("2. run identity");

{
  eq("runId shape",
    B.runIdFor(new Date("2026-08-03T03:15:07.123Z")), "2026-08-03T0315Z");
  eq("runId round-trips",
    new Date(B.parseRunId("2026-08-03T0315Z")).toISOString(),
    "2026-08-03T03:15:00.000Z");
  eq("garbage runId parses to 0", B.parseRunId("not-a-run"), 0);
  eq("empty runId parses to 0", B.parseRunId(""), 0);
  eq("null runId parses to 0", B.parseRunId(null), 0);
  eq("bad date -> epoch, never a crash", B.runIdFor(new Date("nope")), "1970-01-01T0000Z");

  // THE DST TRAP. 03:15 America/Toronto happens twice on the November
  // fall-back night. Two folders with the same name would silently overwrite
  // one night of backup with another. UTC cannot collide.
  ok("DST fall-back produces two distinct folder names",
    B.runIdFor(new Date("2026-11-01T05:15:00Z")) !==
    B.runIdFor(new Date("2026-11-01T06:15:00Z")));

  // Lexicographic order must equal chronological order, or "newest last" in
  // gsutil ls is a lie and the restorer picks the wrong night.
  const ids = ["2026-12-31T2359Z", "2026-01-01T0000Z", "2026-08-03T0315Z",
    "2027-01-01T0000Z"];
  eq("lexicographic order == chronological order",
    ids.slice().sort().join(","),
    ids.slice().sort((a, b) => B.parseRunId(a) - B.parseRunId(b)).join(","));

  const cfg = B.resolveConfig({BACKUP_BUCKET: "off-site"});
  eq("export uri", B.exportUriFor(cfg, "2026-08-03T0315Z"),
    "gs://off-site/firestore/2026-08-03T0315Z");
  eq("object prefix", B.objectPrefixFor(cfg, "2026-08-03T0315Z"),
    "firestore/2026-08-03T0315Z/");
  ok("object prefix ends in a slash so it cannot match a sibling folder",
    B.objectPrefixFor(cfg, "2026-08-03T0315Z").endsWith("/"));
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. LOOKING AT WHAT WAS WRITTEN — the difference between a backup and a 200
// ═══════════════════════════════════════════════════════════════════════════
section("3. object inspection");

{
  const s = B.summarizeObjects(exportObjects("2026-08-03T0315Z"));
  eq("counts every object", s.count, 7);
  eq("finds the manifest", s.manifests, 1);
  eq("finds the output files", s.outputs, 3);
  eq("finds the per-kind metadata", s.kindMetadata, 3);
  eq("sums the bytes", s.bytes, 412 + 3 * 208 + 3 * 300000);
  eq("names the collections", s.kinds.join(","), "cwc,publicShares,threads");
  eq("hasManifest", s.hasManifest, true);
  eq("hasOutput", s.hasOutput, true);

  const empty = B.summarizeObjects([]);
  eq("empty listing counts zero", empty.count, 0);
  eq("empty listing has no manifest", empty.hasManifest, false);
  eq("empty listing sums zero bytes", empty.bytes, 0);

  // GCS hands back size as a STRING. Reading it as a number and getting NaN
  // would fail the byte floor on a perfectly good export.
  eq("string sizes are summed as numbers", B.summarizeObjects([
    {name: "firestore/x/x.overall_export_metadata", size: "412"},
    {name: "firestore/x/all_namespaces/kind_cwc/output-0", size: "900000"},
  ]).bytes, 900412);

  eq("undefined sizes count as zero, never NaN",
    B.summarizeObjects([{name: "a"}, {name: "b", size: null}]).bytes, 0);
  ok("garbage listing does not throw",
    B.summarizeObjects(null).count === 0 && B.summarizeObjects("nope").count === 0);
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. THE VERDICT — every way an export "succeeds" and is still not a backup
// ═══════════════════════════════════════════════════════════════════════════
section("4. verifyExport");

{
  const good = B.verifyExport({objects: exportObjects("r1")});
  eq("healthy export is ok", good.severity, "ok");
  eq("healthy export has no reasons", good.reasons.length, 0);
  eq("healthy export reports ok", good.ok, true);
}
{
  // THE FAILURE THAT LOOKS LIKE SUCCESS: the operation returned, the folder
  // exists, and there is nothing in it. This is what a missing grant on the
  // Firestore service agent (owner action 4b) produces.
  const v = B.verifyExport({objects: []});
  eq("empty bucket folder is a failure", v.severity, "fail");
  ok("empty bucket folder says so plainly", v.reasons.some((r) => /no objects/.test(r)));
}
{
  const v = B.verifyExport({objects: exportObjects("r1", {manifest: false})});
  eq("missing manifest is a failure", v.severity, "fail");
  ok("missing manifest is named",
    v.reasons.some((r) => /overall_export_metadata/.test(r)));
}
{
  const v = B.verifyExport({objects: exportObjects("r1", {outputs: false})});
  eq("metadata with no data is a failure", v.severity, "fail");
  ok("metadata-only is named", v.reasons.some((r) => /output files/.test(r)));
}
{
  const v = B.verifyExport({objects: [
    {name: "firestore/r1/r1.overall_export_metadata", size: 12},
    {name: "firestore/r1/all_namespaces/kind_cwc/output-0", size: 30},
  ]});
  eq("a few bytes is a failure", v.severity, "fail");
  ok("byte floor is named", v.reasons.some((r) => /byte floor/.test(r)));
  ok("object floor is named", v.reasons.some((r) => /objects written/.test(r)));
}
{
  const v = B.verifyExport({
    objects: exportObjects("r1"),
    operationError: "PERMISSION_DENIED: service agent lacks storage.objects.create",
  });
  eq("an operation error is a failure even when files exist", v.severity, "fail");
  ok("the operation error text survives into the reason",
    v.reasons.some((r) => /PERMISSION_DENIED/.test(r)));
}

{
  // ── THE WIPE DETECTOR ──
  // This is the check that makes gate 2.2 do work for gate 2.3 as well: a
  // backup that suddenly halves is either a broken export or a database that
  // lost rows, and both are emergencies.
  const prev = B.summarizeObjects(exportObjects("r0", {dataBytes: 1000000})).bytes;
  const at = (bytes) => B.verifyExport({
    objects: exportObjects("r1", {dataBytes: bytes}), previousBytes: prev,
  });

  eq("same size is ok", at(1000000).severity, "ok");
  eq("growth is always ok", at(1400000).severity, "ok");
  eq("5 percent drift is ok", at(950000).severity, "ok");
  eq("a 22 percent drop is a warning", at(780000).severity, "warn");

  const wipe = at(200000);
  eq("an 80 percent drop is a failure", wipe.severity, "fail");
  ok("the wipe reason says both numbers",
    wipe.reasons.some((r) => /percent/.test(r) && /bytes/.test(r)));
  ok("the wipe reason names both possible causes",
    wipe.reasons.some((r) => /export broke/.test(r) && /lost rows/.test(r)));

  eq("no baseline -> no shrink alarm",
    B.verifyExport({objects: exportObjects("r1"), previousBytes: 0}).severity, "ok");
}
{
  // Metadata files alone can clear the byte floor. A backup of no collections
  // is still a backup of nothing.
  const v = B.verifyExport({objects: [
    {name: "firestore/r1/r1.overall_export_metadata", size: 4000},
    {name: "firestore/r1/output-0", size: 4000},
    {name: "firestore/r1/extra", size: 4000},
  ]});
  eq("an export with no collection kinds warns", v.severity, "warn");
  ok("no-kinds is named", v.reasons.some((r) => /collection kinds/.test(r)));
}
ok("verifyExport survives garbage", (() => {
  try { B.verifyExport(); B.verifyExport(null); B.verifyExport({objects: "x"}); return true; }
  catch (e) { return false; }
})());

// ═══════════════════════════════════════════════════════════════════════════
// 5. STALENESS — "there was a backup once" is not "there is one"
// ═══════════════════════════════════════════════════════════════════════════
section("5. staleness");

{
  const now = Date.parse("2026-08-03T03:15:00Z");
  eq("fresh backup is not stale",
    B.stalenessVerdict({now, lastVerifiedAt: now - 20 * HOUR}).stale, false);
  eq("39h is still inside the window (one skipped night is forgiven)",
    B.stalenessVerdict({now, lastVerifiedAt: now - 39 * HOUR}).stale, false);

  const two = B.stalenessVerdict({now, lastVerifiedAt: now - 50 * HOUR});
  eq("50h is stale", two.stale, true);
  eq("50h is a failure", two.severity, "fail");
  ok("stale reason carries the age", /50h/.test(two.reason));

  const never = B.stalenessVerdict({now, lastVerifiedAt: 0});
  eq("never verified is stale", never.stale, true);
  eq("never verified is a failure", never.severity, "fail");

  // DAY ONE. An export started minutes ago that has not finished is honest to
  // record and wrong to text: it would send FAILED then RECOVERED on a healthy
  // install, and two texts on a working system is how a channel gets muted.
  const dayOne = B.stalenessVerdict({now, lastVerifiedAt: 0, pendingStartedAt: now});
  eq("first export in flight is recorded", dayOne.stale, true);
  eq("first export in flight does NOT raise severity", dayOne.severity, "ok");
  ok("first export in flight says why", /still running/.test(dayOne.reason));

  // DAY THREE. Still nothing verified and the pending is ancient -> loud.
  eq("a pending older than the window is a failure",
    B.stalenessVerdict({now, lastVerifiedAt: 0, pendingStartedAt: now - 60 * HOUR})
      .severity, "fail");
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. RETENTION — watch the lifecycle rule's EFFECT, not the console setting
// ═══════════════════════════════════════════════════════════════════════════
section("6. retention");

{
  const now = Date.parse("2026-08-03T03:15:00Z");

  const young = B.retentionVerdict({now, runIds: runIdsBack(now, [0, 1, 2])});
  eq("a young archive is not judged", young.checked, false);
  eq("a young archive raises nothing", young.severity, "ok");

  const healthy = B.retentionVerdict({
    now, runIds: runIdsBack(now, [90, 60, 30, 1, 0]), firstSeenAt: now - 200 * DAY,
  });
  eq("a healthy archive is checked", healthy.checked, true);
  eq("a healthy archive is ok", healthy.severity, "ok");
  eq("a healthy archive counts its folders", healthy.folders, 5);

  // Someone set the lifecycle rule to 7 days. The archive is a week deep and
  // claims to be a quarter deep. That is the wipe-nobody-noticed scenario.
  const shallow = B.retentionVerdict({
    now, runIds: runIdsBack(now, [6, 3, 1, 0]), firstSeenAt: now - 200 * DAY,
  });
  eq("an archive shallower than its promise fails", shallow.severity, "fail");
  ok("the shallow reason names the lifecycle rule",
    /lifecycle rule is deleting early/.test(shallow.reason));

  // No lifecycle rule at all: the bucket grows forever. A bill, not a data
  // risk, so a warning.
  const forever = B.retentionVerdict({
    now, runIds: runIdsBack(now, [400, 200, 90, 1, 0]), firstSeenAt: now - 400 * DAY,
  });
  eq("an archive past its rule warns", forever.severity, "warn");
  ok("the forever reason names the growth", /rule may be missing/.test(forever.reason));

  eq("no folders -> nothing to judge",
    B.retentionVerdict({now, runIds: []}).checked, false);
  eq("unparseable folder names -> nothing to judge",
    B.retentionVerdict({now, runIds: ["junk", "also-junk"]}).checked, false);
  ok("retentionVerdict survives garbage", (() => {
    try { B.retentionVerdict(); B.retentionVerdict(null); return true; }
    catch (e) { return false; }
  })());

  const custom = B.retentionVerdict({
    now, runIds: runIdsBack(now, [6, 1, 0]), firstSeenAt: now - 90 * DAY,
    retentionDays: 30,
  });
  eq("a 30d promise with a 6d archive fails", custom.severity, "fail");
  ok("the custom reason quotes the custom number", /30d/.test(custom.reason));
}

{
  const cfg = B.resolveConfig({BACKUP_BUCKET: "off-site"});
  const ids = B.runIdsFromObjects([]
    .concat(exportObjects("2026-08-01T0315Z"))
    .concat(exportObjects("2026-08-02T0315Z"))
    .concat([{name: "firestore/_receipts/2026-08-02T0315Z.json", size: 900}])
    .concat([{name: "somethingelse/stray", size: 5}]), cfg);
  eq("run folders are derived from a flat listing",
    ids.join(","), "2026-08-01T0315Z,2026-08-02T0315Z");
  ok("the receipts folder is not mistaken for a run", !ids.includes("_receipts"));
  ok("objects outside the prefix are ignored", ids.length === 2);
}

// ═══════════════════════════════════════════════════════════════════════════
// 7. THE ALARM STATE MACHINE — "will this text Sam?" as a table
// ═══════════════════════════════════════════════════════════════════════════
section("7. alarm decision");

{
  const now = Date.parse("2026-08-03T03:15:00Z");
  const D = (o) => B.decideAlarm(Object.assign({now}, o));

  // Steady green is silence. Silence is the reward.
  eq("ok after ok -> silent", D({severity: "ok", previousSeverity: "ok"}).send, false);

  // Anything getting worse texts IMMEDIATELY, cooldown or not.
  eq("ok -> fail texts", D({severity: "fail", previousSeverity: "ok"}).send, true);
  eq("ok -> fail is an escalation",
    D({severity: "fail", previousSeverity: "ok"}).kind, "escalation");
  eq("ok -> warn texts", D({severity: "warn", previousSeverity: "ok"}).send, true);
  eq("warn -> fail texts", D({severity: "fail", previousSeverity: "warn"}).send, true);
  eq("escalation ignores a fresh cooldown",
    D({severity: "fail", previousSeverity: "warn", lastAlarmAt: now - 60000}).send, true);

  // Recovery texts once. Without it the last thing Sam heard is that his
  // backup is broken, and he has no way to learn otherwise.
  const rec = D({severity: "ok", previousSeverity: "fail", lastAlarmAt: now - 60000});
  eq("fail -> ok texts", rec.send, true);
  eq("fail -> ok is a recovery", rec.kind, "recovered");
  eq("recovery then steady green goes quiet",
    D({severity: "ok", previousSeverity: "ok", lastAlarmAt: now - 60000}).send, false);

  // A CONTINUING failure re-texts once a night, never twice.
  eq("continuing failure inside the cooldown is suppressed",
    D({severity: "fail", previousSeverity: "fail", lastAlarmAt: now - 4 * HOUR}).send,
    false);
  eq("continuing failure after 21h texts again",
    D({severity: "fail", previousSeverity: "fail", lastAlarmAt: now - 21 * HOUR}).send,
    true);
  eq("a repeat is labelled a reminder",
    D({severity: "fail", previousSeverity: "fail", lastAlarmAt: now - 21 * HOUR,
      consecutiveFailures: 4}).kind, "reminder");

  // Unconfigured is the most severe state AND the one most likely to be a
  // setup task. Nightly nagging is how alarms get muted.
  const un = D({severity: "unconfigured", previousSeverity: "ok"});
  eq("unconfigured texts on the first run", un.send, true);
  eq("unconfigured uses the weekly cooldown", un.cooldownMs, B.UNCONFIGURED_COOLDOWN_MS);
  eq("unconfigured does not re-text after one night",
    D({severity: "unconfigured", previousSeverity: "unconfigured",
      lastAlarmAt: now - 26 * HOUR}).send, false);
  eq("unconfigured re-texts after a week",
    D({severity: "unconfigured", previousSeverity: "unconfigured",
      lastAlarmAt: now - 8 * DAY}).send, true);

  // Improving-but-still-bad must not go silent forever.
  eq("fail -> warn stays on the cooldown",
    D({severity: "warn", previousSeverity: "fail", lastAlarmAt: now - 2 * HOUR}).send,
    false);
  eq("fail -> warn texts once the cooldown elapses",
    D({severity: "warn", previousSeverity: "fail", lastAlarmAt: now - 30 * HOUR}).send,
    true);
  eq("a first-ever failure with no alarm history texts",
    D({severity: "fail", previousSeverity: "fail", lastAlarmAt: 0}).send, true);

  eq("worstSeverity picks the worst", B.worstSeverity(["ok", "warn", "fail"]), "fail");
  eq("worstSeverity of nothing is ok", B.worstSeverity([]), "ok");
  eq("unconfigured outranks fail", B.worstSeverity(["fail", "unconfigured"]), "unconfigured");
}

// ═══════════════════════════════════════════════════════════════════════════
// 8. THE MESSAGE ITSELF — gate 4.2 applied to the one text that must arrive
// ═══════════════════════════════════════════════════════════════════════════
section("8. alarm SMS is GSM-7 and short");

{
  eq("em dash becomes a hyphen", B.gsmSafe("a — b"), "a - b");
  eq("en dash becomes a hyphen", B.gsmSafe("a – b"), "a - b");
  eq("curly apostrophe becomes straight", B.gsmSafe("don’t"), "don't");
  eq("curly quotes become straight", B.gsmSafe("“hi”"), '"hi"');
  eq("ellipsis is spelled out", B.gsmSafe("wait…"), "wait...");
  eq("non-breaking space becomes a space", B.gsmSafe("a b"), "a b");
  eq("arrow is spelled out", B.gsmSafe("a → b"), "a -> b");
  eq("emoji are dropped, not encoded", B.gsmSafe("ok 🔥 done"), "ok  done");
  eq("backtick is folded", B.gsmSafe("a`b"), "a-b");
  eq("brace and bracket are folded", B.gsmSafe("a{b}c[d]"), "a(b(c(d(");
  ok("everything gsmSafe emits is GSM-7 basic",
    B.isSmsSafe(B.gsmSafe("—–…“”’ →€[]{}|~^\\`")));

  // THE POINT of all of the above, stated as an assertion: an em dash in an
  // alarm body drops the single-segment ceiling from 160 characters to 70 and
  // bills 2-3x. See v2/src/lib/sms-encoding.js and DONE.md gate 4.2.
  ok("gsmSafe strips the character gate 4.2 is about",
    B.gsmSafe("backup — failed").indexOf("—") === -1);

  eq("gsmSafe never throws on garbage",
    [undefined, null, 42, {}].every((x) => typeof B.gsmSafe(x) === "string"), true);
  ok("gsmSafe respects the length ceiling",
    B.gsmSafe("x".repeat(5000)).length === B.SMS_MAX);
}

{
  // EVERY body this file can produce, checked. If a new alarm shape is added
  // without folding its text, this fails.
  const stats = B.summarizeObjects(exportObjects("r1"));
  const bodies = [];
  for (const severity of ["fail", "warn", "unconfigured"]) {
    for (const kind of ["first", "reminder", "escalation", "recovered"]) {
      for (const reasons of [
        [],
        ["no objects were written to the backup bucket"],
        ["export shrank 81 percent vs the last good one (200000 vs 1000000 bytes) - " +
         "either the export broke or the database lost rows"],
        ["BACKUP_BUCKET is not set in functions/.env"],
        ["last verified backup is 73h old", "could not list the backup archive"],
        // A reason arriving from upstream carrying the exact characters that
        // would turn the whole body into UCS-2 and triple the bill.
        ["export operation failed: PERMISSION_DENIED — the agent can’t write…"],
      ]) {
        bodies.push(B.formatAlarmSMS({severity, kind, reasons,
          consecutiveFailures: 3, stats}));
      }
    }
  }
  eq("every alarm shape produced a body", bodies.length, 72);
  ok("every alarm body is non-empty", bodies.every((b) => b.length > 0));
  ok("every alarm body is GSM-7 billable", bodies.every((b) => B.isSmsSafe(b)));
  ok("every alarm body fits two segments", bodies.every((b) => b.length <= B.SMS_MAX));
  ok("no alarm body carries a URL (carrier filters kill them)",
    bodies.every((b) => !/https?:|www\./i.test(b)));
  ok("every alarm body names the product so it is not mistaken for spam",
    bodies.every((b) => /CrewDocket/.test(b)));

  const failBody = B.formatAlarmSMS({
    severity: "fail", kind: "first",
    reasons: ["no objects were written to the backup bucket"],
    consecutiveFailures: 1,
  });
  ok("a failure says FAILED", /FAILED/.test(failBody));
  ok("a failure states the consequence in plain words",
    /no verified off-site copy/.test(failBody));

  ok("a repeat failure counts the nights", /5 nights/.test(B.formatAlarmSMS({
    severity: "fail", kind: "reminder", reasons: ["still broken"],
    consecutiveFailures: 5,
  })));

  const unBody = B.formatAlarmSMS({
    severity: "unconfigured", kind: "escalation",
    reasons: ["BACKUP_BUCKET is not set in functions/.env"],
  });
  ok("unconfigured says NOT RUNNING", /NOT RUNNING/.test(unBody));
  ok("unconfigured explains the stakes", /no copy/.test(unBody));
  ok("unconfigured points at the file with the runbook",
    /scheduled-backup\.js/.test(unBody));

  const recBody = B.formatAlarmSMS({severity: "ok", kind: "recovered", stats});
  ok("recovery says OK again", /OK again/.test(recBody));
  ok("recovery clears the previous alarm in words", /cleared/.test(recBody));

  eq("bytes are formatted without unicode", B.humanBytes(900412), "879.3KB");
  eq("zero bytes", B.humanBytes(0), "0B");
  eq("garbage bytes", B.humanBytes("nope"), "0B");
  ok("humanBytes output is GSM-7",
    [0, 900, 90000, 900412, 9004120000].every((n) => B.isSmsSafe(B.humanBytes(n))));
}

{
  // The notify rail reuses NOTIFY_PHONES, a comma-separated list a human
  // typed. Every shape in it has to normalize or be dropped, never guessed.
  eq("10 digits", B.normalizePhone("6475619500"), "+16475619500");
  eq("formatted", B.normalizePhone("(647) 561-9500"), "+16475619500");
  eq("11 digits with 1", B.normalizePhone("16475619500"), "+16475619500");
  eq("already E.164", B.normalizePhone("+16475619500"), "+16475619500");
  eq("garbage is dropped, not guessed", B.normalizePhone("banana"), "");
  eq("empty is dropped", B.normalizePhone(""), "");
  eq("null is dropped", B.normalizePhone(null), "");
  eq("too short is dropped", B.normalizePhone("5619500"), "");
}

// ═══════════════════════════════════════════════════════════════════════════
// 9. THE LEDGER — what one run hands the next
// ═══════════════════════════════════════════════════════════════════════════
section("9. ledger");

{
  const empty = B.emptyLedger();
  ok("an empty ledger has every field the code reads",
    ["pending", "lastVerifiedAt", "lastVerifiedRunId", "lastVerifiedBytes",
      "lastSeverity", "lastAlarmAt", "consecutiveFailures", "firstSeenAt", "runs"]
      .every((k) => k in empty));

  for (const junk of [undefined, null, "nope", 42, [], {pending: "x"},
    {pending: {}}, {lastVerifiedAt: "abc"}, {lastSeverity: "banana"}]) {
    const L = B.normalizeLedger(junk);
    ok("junk ledger yields numbers: " + JSON.stringify(junk),
      Number.isFinite(L.lastVerifiedAt) && Number.isFinite(L.lastVerifiedBytes));
    ok("junk ledger yields a known severity: " + JSON.stringify(junk),
      ["ok", "warn", "fail", "unconfigured"].includes(L.lastSeverity));
  }

  // The shrink baseline must NEVER ride on `pending`, or a hand-edited ledger
  // could smuggle in a baseline that was never verified and mute the wipe
  // detector for good.
  const L = B.normalizeLedger({
    pending: {runId: "2026-08-03T0315Z", uri: "gs://b/x", operationName: "op/1",
      startedAt: 123, baselineBytes: 999999},
  });
  eq("pending keeps the fields the next run needs", L.pending.runId, "2026-08-03T0315Z");
  ok("pending does NOT persist a shrink baseline", L.pending.baselineBytes === undefined);

  const after = B.applyLedger(B.emptyLedger(),
    {severity: "fail", alarm: {send: true}}, 5000);
  eq("a failure increments the streak", after.consecutiveFailures, 1);
  eq("a sent alarm stamps the cooldown clock", after.lastAlarmAt, 5000);
  eq("runs is counted", after.runs, 1);

  const cleared = B.applyLedger(
    Object.assign(B.emptyLedger(), {consecutiveFailures: 6}),
    {severity: "ok", alarm: {send: false}}, 6000);
  eq("success clears the streak", cleared.consecutiveFailures, 0);
  eq("no alarm leaves the cooldown clock alone", cleared.lastAlarmAt, 0);
  eq("applyLedger never stamps firstSeenAt", cleared.firstSeenAt, 0);
}

// ═══════════════════════════════════════════════════════════════════════════
// 10. runBackup — THE WHOLE NIGHT, driven against fakes
// ═══════════════════════════════════════════════════════════════════════════
section("10. runBackup end to end");

// ── 10a. NOT CONFIGURED ────────────────────────────────────────────────────
{
  const w = makeWorld({});
  w.deps.cfg = B.resolveConfig({});
  const r = await B.runBackup(w.deps);
  eq("unconfigured -> severity", r.severity, "unconfigured");
  eq("unconfigured -> no export is attempted", w.calls.started.length, 0);
  eq("unconfigured -> texts Sam", w.calls.notified.length, 1);
  ok("unconfigured -> the text says NOT RUNNING", /NOT RUNNING/.test(w.calls.notified[0]));
  ok("unconfigured -> the text is GSM-7", B.isSmsSafe(w.calls.notified[0]));
  const errs = w.calls.logs.filter((l) => l.level === "error");
  ok("unconfigured -> logs at error level", errs.length >= 1);
  ok("unconfigured -> carries the alert field a Monitoring policy latches onto",
    errs.some((l) => l.d && l.d.alert === "BACKUP_FAILED"));
  eq("unconfigured -> still writes the ledger", w.calls.ledgerWrites.length, 1);
}

// ── 10b. THE HAPPY PATH ────────────────────────────────────────────────────
{
  const w = makeWorld({
    landsObjects: exportObjects("2026-08-03T0315Z", {dataBytes: 900000}),
  });
  const r = await B.runBackup(w.deps);

  eq("happy -> severity ok", r.severity, "ok");
  eq("happy -> no reasons", r.reasons.length, 0);
  eq("happy -> one export started", w.calls.started.length, 1);
  eq("happy -> exports the WHOLE database, not a hand-written list",
    w.calls.started[0].collectionIds.length, 0);
  eq("happy -> exports to the off-site bucket",
    w.calls.started[0].outputUriPrefix, "gs://off-site/firestore/2026-08-03T0315Z");
  eq("happy -> names the database explicitly",
    w.calls.started[0].name, "projects/cwc-pro-34d0f/databases/(default)");

  eq("happy -> SILENT. no text on a working night", w.calls.notified.length, 0);
  eq("happy -> verified inside the same run", r.verified.severity, "ok");
  ok("happy -> counted real bytes", r.verified.stats.bytes > 100000);
  eq("happy -> found the collections",
    r.verified.stats.kinds.join(","), "cwc,publicShares,threads");

  eq("happy -> one Firestore receipt", w.calls.receipts.length, 1);
  eq("happy -> one receipt written INTO the backup bucket",
    w.calls.receiptObjects.length, 1);
  eq("happy -> the bucket receipt sits beside the data",
    w.calls.receiptObjects[0].name, "firestore/_receipts/2026-08-03T0315Z.json");

  const receipt = JSON.parse(w.calls.receiptObjects[0].body);
  eq("the receipt names the run", receipt.runId, "2026-08-03T0315Z");
  eq("the receipt carries the verdict", receipt.severity, "ok");
  ok("the receipt states what is NOT in the archive",
    /photos/i.test(receipt.note) && /Auth/.test(receipt.note) &&
    /Secret Manager/.test(receipt.note));

  const L = w.ledger;
  eq("happy -> ledger records the verified run", L.lastVerifiedRunId, "2026-08-03T0315Z");
  ok("happy -> ledger records the shrink baseline", L.lastVerifiedBytes > 100000);
  eq("happy -> ledger has no pending work", L.pending, null);
  eq("happy -> streak is zero", L.consecutiveFailures, 0);
  ok("happy -> archive start is stamped from the bucket", L.firstSeenAt > 0);
}

// ── 10c. THE EXPORT WILL NOT START ─────────────────────────────────────────
{
  const w = makeWorld({startThrows: "FAILED_PRECONDITION: export already running"});
  const r = await B.runBackup(w.deps);
  eq("start failure -> severity fail", r.severity, "fail");
  eq("start failure -> texts Sam", w.calls.notified.length, 1);
  ok("start failure -> the reason survives into the text",
    /FAILED_PRECONDITION/.test(w.calls.notified[0]));
  ok("start failure -> the text is GSM-7", B.isSmsSafe(w.calls.notified[0]));
  ok("start failure -> logged with the alert field",
    w.calls.logs.some((l) => l.level === "error" && l.d && l.d.alert === "BACKUP_FAILED"));
}

// ── 10d. THE EXPORT "SUCCEEDS" AND WRITES NOTHING ──────────────────────────
// This is the exact shape of a missing grant on the Firestore service agent
// (owner action 4b), and it is the failure a status-code check sails past.
{
  const w = makeWorld({writesNothing: true, landsObjects: []});
  const r = await B.runBackup(w.deps);
  eq("empty export -> severity fail", r.severity, "fail");
  ok("empty export -> says no objects were written",
    r.reasons.some((x) => /no objects/.test(x)));
  eq("empty export -> texts Sam", w.calls.notified.length, 1);
  eq("empty export -> the ledger records no verified run", w.ledger.lastVerifiedRunId, "");
  eq("empty export -> the streak starts", w.ledger.consecutiveFailures, 1);
}

// ── 10e. THE OPERATION ITSELF FAILED ───────────────────────────────────────
{
  const w = makeWorld({operationError: "PERMISSION_DENIED writing to gs://off-site"});
  const r = await B.runBackup(w.deps);
  eq("operation error -> severity fail", r.severity, "fail");
  ok("operation error -> named in the reasons",
    r.reasons.some((x) => /PERMISSION_DENIED/.test(x)));
  eq("operation error -> texts Sam", w.calls.notified.length, 1);
}

// ── 10f. THE WIPE. Tonight's export is a seventh of last night's. ─────────
{
  const prevBytes = B.summarizeObjects(
    exportObjects("2026-08-02T0315Z", {dataBytes: 1000000})).bytes;
  const w = makeWorld({
    ledger: Object.assign(B.emptyLedger(), {
      lastVerifiedAt: Date.parse("2026-08-02T03:15:00Z"),
      lastVerifiedRunId: "2026-08-02T0315Z",
      lastVerifiedBytes: prevBytes,
      lastSeverity: "ok",
    }),
    landsObjects: exportObjects("2026-08-03T0315Z", {dataBytes: 150000}),
  });
  const r = await B.runBackup(w.deps);
  eq("a shrunken export is a failure", r.severity, "fail");
  ok("the shrink is named as a percentage",
    r.reasons.some((x) => /shrank \d+ percent/.test(x)));
  eq("a shrunken export texts Sam", w.calls.notified.length, 1);
  ok("the text carries the shrink", /shrank/.test(w.calls.notified[0]));
  eq("the shrunken export does NOT become the new baseline",
    w.ledger.lastVerifiedBytes, prevBytes);
}

// ── 10g. THE EXPORT IS STILL RUNNING WHEN THE FUNCTION ENDS ────────────────
{
  const w = makeWorld({notDoneFor: 1000, landsObjects: exportObjects("2026-08-03T0315Z")});
  const r = await B.runBackup(w.deps);
  eq("day one, still running -> does NOT text", w.calls.notified.length, 0);
  eq("day one, still running -> not a failure", r.severity, "ok");
  ok("day one, still running -> the situation is recorded",
    /still running/.test(r.staleness.reason));
  ok("day one, still running -> the export is left pending for tomorrow",
    Boolean(w.ledger.pending) && w.ledger.pending.runId === "2026-08-03T0315Z");
  ok("day one, still running -> the operation name is kept so it can be checked",
    Boolean(w.ledger.pending.operationName));
  ok("the poll loop terminates rather than eating the whole invocation",
    w.calls.checks > 1 && w.calls.checks < 40);
}

// ── 10h. TOMORROW VERIFIES YESTERDAY ───────────────────────────────────────
{
  const w = makeWorld({
    objects: exportObjects("2026-08-02T0315Z", {dataBytes: 900000}),
    ledger: Object.assign(B.emptyLedger(), {
      pending: {
        runId: "2026-08-02T0315Z", uri: "gs://off-site/firestore/2026-08-02T0315Z",
        operationName: "op/1", startedAt: Date.parse("2026-08-02T03:15:00Z"),
      },
      lastSeverity: "ok",
    }),
    landsObjects: exportObjects("2026-08-03T0315Z", {dataBytes: 900000}),
  });
  const r = await B.runBackup(w.deps);
  eq("a deferred export is picked up and verified the next night", r.severity, "ok");
  ok("yesterday's verdict is kept separately from tonight's",
    Boolean(r.verifiedPrevious) && r.verifiedPrevious.runId === "2026-08-02T0315Z");
  eq("no text on a night that resolves cleanly", w.calls.notified.length, 0);
  eq("the pending is cleared", w.ledger.pending, null);
}

// ── 10i. YESTERDAY'S EXPORT IS *STILL* NOT FINISHED. Day two. Loud. ───────
{
  const w = makeWorld({
    notDoneFor: 1000,
    ledger: Object.assign(B.emptyLedger(), {
      pending: {
        runId: "2026-08-02T0315Z", uri: "gs://off-site/firestore/2026-08-02T0315Z",
        operationName: "op/1", startedAt: Date.parse("2026-08-02T03:15:00Z"),
      },
      lastSeverity: "ok",
    }),
  });
  const r = await B.runBackup(w.deps);
  eq("an export unfinished after a day is a failure", r.severity, "fail");
  ok("the stuck export is named", r.reasons.some((x) => /still not finished/.test(x)));
  eq("the stuck export texts Sam", w.calls.notified.length, 1);
}

// ── 10j. NOTHING HAS BEEN VERIFIED IN THREE DAYS ───────────────────────────
{
  const w = makeWorld({
    ledger: Object.assign(B.emptyLedger(), {
      lastVerifiedAt: Date.parse("2026-07-31T03:15:00Z"),
      lastVerifiedRunId: "2026-07-31T0315Z",
      lastVerifiedBytes: 900000,
      lastSeverity: "ok",
    }),
    notDoneFor: 1000,   // tonight's does not finish either
  });
  const r = await B.runBackup(w.deps);
  eq("a three-day-old backup is a failure", r.severity, "fail");
  ok("the age is stated in hours",
    r.reasons.some((x) => /last verified backup is \d+h old/.test(x)));
  eq("staleness texts Sam", w.calls.notified.length, 1);
}

// ── 10k. THE COOLDOWN. Four broken nights must be four texts, not forty. ──
{
  let ledger = B.emptyLedger();
  const texts = [];
  for (let night = 0; night < 4; night++) {
    const w = makeWorld({
      now: Date.parse("2026-08-03T03:15:00Z") + night * DAY,
      ledger, writesNothing: true, landsObjects: [],
    });
    await B.runBackup(w.deps);
    for (const t of w.calls.notified) texts.push(t);
    ledger = w.ledger;
  }
  eq("four broken nights -> exactly four texts", texts.length, 4);
  eq("the streak is counted", ledger.consecutiveFailures, 4);
  ok("a later text counts the nights", /nights running/.test(texts[3]));
  ok("every repeated text is still GSM-7", texts.every((t) => B.isSmsSafe(t)));
}

// ── 10l. TWO BROKEN NIGHTS THEN A GOOD ONE -> exactly one recovery text ───
{
  let ledger = B.emptyLedger();
  const texts = [];
  for (let night = 0; night < 2; night++) {
    const w = makeWorld({
      now: Date.parse("2026-08-03T03:15:00Z") + night * DAY,
      ledger, writesNothing: true, landsObjects: [],
    });
    await B.runBackup(w.deps);
    for (const t of w.calls.notified) texts.push(t);
    ledger = w.ledger;
  }
  eq("two broken nights -> two texts", texts.length, 2);

  const now = Date.parse("2026-08-03T03:15:00Z") + 2 * DAY;
  const good = makeWorld({
    now, ledger, landsObjects: exportObjects(B.runIdFor(new Date(now))),
  });
  const r = await B.runBackup(good.deps);
  eq("the good night is ok", r.severity, "ok");
  eq("the good night texts exactly once", good.calls.notified.length, 1);
  ok("and it says the backup recovered", /OK again/.test(good.calls.notified[0]));
  eq("the streak resets", good.ledger.consecutiveFailures, 0);

  const now2 = now + DAY;
  const quiet = makeWorld({
    now: now2, ledger: good.ledger,
    landsObjects: exportObjects(B.runIdFor(new Date(now2))),
  });
  await B.runBackup(quiet.deps);
  eq("a steady green night is silent", quiet.calls.notified.length, 0);
}

// ── 10m. DEGRADED DEPENDENCIES must not turn a good backup red, and must
//         never be swallowed silently either.
{
  // The receipt written INTO the bucket is a convenience for the restorer.
  // Failing the whole run over it would turn a good backup red.
  const w = makeWorld({
    landsObjects: exportObjects("2026-08-03T0315Z"), writeReceiptObjectThrows: true,
  });
  const r = await B.runBackup(w.deps);
  eq("a failed bucket receipt does not fail the backup", r.severity, "ok");
  ok("but it is recorded", r.errors.some((e) => /writeReceiptObject/.test(e)));
  eq("and it does not text", w.calls.notified.length, 0);
}
{
  const w = makeWorld({
    landsObjects: exportObjects("2026-08-03T0315Z"), readLedgerThrows: true,
  });
  const r = await B.runBackup(w.deps);
  eq("an unreadable ledger still runs the backup", w.calls.started.length, 1);
  eq("an unreadable ledger is a warning, not a failure", r.severity, "warn");
  ok("the lost shrink baseline is named", r.reasons.some((x) => /backup ledger/.test(x)));
}
{
  const w = makeWorld({
    landsObjects: exportObjects("2026-08-03T0315Z"), listThrowsOnRoot: true,
  });
  const r = await B.runBackup(w.deps);
  eq("a failed archive listing is a warning, not a failure", r.severity, "warn");
  ok("it is named", r.reasons.some((x) => /list the backup archive/.test(x)));
}
{
  const w = makeWorld({listThrows: true, landsObjects: []});
  const r = await B.runBackup(w.deps);
  eq("a bucket we cannot list at all is a failure", r.severity, "fail");
  eq("and it texts", w.calls.notified.length, 1);
}
{
  // THE ALARM CHANNEL ITSELF FAILING. This is the deepest silence there is,
  // and it must still reach the log-based Monitoring policy.
  const w = makeWorld({writesNothing: true, landsObjects: [], notifyThrows: true});
  const r = await B.runBackup(w.deps);
  eq("a failed backup with a failed SMS is still a failure", r.severity, "fail");
  ok("the SMS failure is recorded", r.errors.some((e) => /notify/.test(e)));
  ok("and it is logged with the alert field so Monitoring still fires",
    w.calls.logs.some((l) => l.level === "error" && l.d && l.d.alert === "BACKUP_FAILED"));
}
{
  const w = makeWorld({
    landsObjects: exportObjects("2026-08-03T0315Z"), writeLedgerThrows: true,
  });
  let threw = false;
  let r = null;
  try { r = await B.runBackup(w.deps); } catch (e) { threw = true; }
  ok("a failed ledger write does not throw", !threw);
  ok("and it is recorded", Boolean(r) && r.errors.some((e) => /writeLedger/.test(e)));
}
{
  // A scheduled function that throws is a scheduled function whose failure
  // looks like a platform hiccup. runBackup must always return a verdict.
  const hostile = {
    cfg: B.resolveConfig({BACKUP_BUCKET: "off-site"}),
    now: () => Date.parse("2026-08-03T03:15:00Z"),
    sleep: () => Promise.resolve(),
    log: {info() {}, warn() {}, error() {}},
    readLedger: () => Promise.reject(new Error("x")),
    writeLedger: () => Promise.reject(new Error("x")),
    writeReceipt: () => Promise.reject(new Error("x")),
    writeReceiptObject: () => Promise.reject(new Error("x")),
    startExport: () => Promise.reject(new Error("x")),
    checkExport: () => Promise.reject(new Error("x")),
    listObjects: () => Promise.reject(new Error("x")),
    notify: () => Promise.reject(new Error("x")),
  };
  let threw = false;
  let r = null;
  try { r = await B.runBackup(hostile); } catch (e) { threw = true; }
  ok("runBackup never throws, even when every dependency does", !threw);
  eq("and it still returns a failing verdict", Boolean(r) && r.severity, "fail");
}

// ═══════════════════════════════════════════════════════════════════════════
// 11. THE TRIGGER — the schedule is a promise; pin it
// ═══════════════════════════════════════════════════════════════════════════
section("11. the deployable trigger");

{
  const ep = B.scheduledBackup && B.scheduledBackup.__endpoint;
  ok("scheduledBackup is a deployable trigger", Boolean(ep && ep.scheduleTrigger));
  eq("it runs nightly", ep.scheduleTrigger.schedule, "15 3 * * *");
  eq("in the operator's timezone, not UTC", ep.scheduleTrigger.timeZone, "America/Toronto");
  eq("with retries OFF so a retry cannot start a second concurrent export",
    ep.scheduleTrigger.retryConfig.retryCount, 0);
  eq("one instance at a time", ep.maxInstances, 1);
  ok("it has room to poll its own export", ep.timeoutSeconds >= 540);
  const secrets = (ep.secretEnvironmentVariables || []).map((s) => s.key);
  ok("it binds NOTIFY_PHONES so the alarm rail actually works",
    secrets.includes("NOTIFY_PHONES"));
  ok("and the three Twilio secrets with it",
    ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"]
      .every((s) => secrets.includes(s)));
}

// ═══════════════════════════════════════════════════════════════════════════
// 12. THE FILE ITSELF — the runbook is part of the deliverable
// ═══════════════════════════════════════════════════════════════════════════
section("12. the runbook and the honesty of the header");

const SRC = fs.readFileSync(path.join(FN, "scheduled-backup.js"), "utf8");

{
  // A runbook that lives in a wiki is a runbook that is gone on the day the
  // wiki is behind the same login as the data.
  ok("the runbook is in the file", /THE RUNBOOK/.test(SRC));
  ok("the runbook's first rule is DO NOT IMPORT INTO THE LIVE DATABASE",
    /DO NOT IMPORT INTO THE LIVE DATABASE/.test(SRC));
  ok("it explains WHY an import is a wipe", /REPLACES the live cwc\/data/.test(SRC));
  ok("it says the wipe guard cannot save you from an import",
    /wipe-guard\.js runs inside the app's own write paths/.test(SRC));
  ok("it gives the scratch-database command", /gcloud firestore databases create/.test(SRC));
  ok("it gives the import command", /gcloud firestore import/.test(SRC));
  ok("it names the principal that needs bucket access for a restore",
    /gcp-sa-firestore\.iam\.gserviceaccount\.com/.test(SRC));
  ok("it names the restore role", /datastore\.importExportAdmin/.test(SRC));
  ok("it warns about the leads alias, the silent restore failure",
    /formspreeLeads/.test(SRC) && /THE LEAD ALIAS/.test(SRC));
  ok("it tells the restorer to take a copy off Google first", /gsutil -m cp -r/.test(SRC));
  ok("it describes merging by row id rather than replacing",
    /union them BY ROW ID/.test(SRC));

  // What is NOT in the backup has to be as loud as what is.
  ok("the header states photos are NOT covered",
    /NOT COVERED/.test(SRC) && /CLOUD STORAGE OBJECTS/.test(SRC));
  ok("it states Firebase Auth users are not covered", /FIREBASE AUTH USERS/.test(SRC));
  ok("it states secrets are not covered", /SECRETS\./.test(SRC));
  ok("it prices object versioning rather than hand-waving",
    /WHAT IT COSTS/.test(SRC) && /GB-month/.test(SRC));
  ok("it gives the versioning command", /--versioning/.test(SRC));
  ok("it gives the soft-delete command", /--soft-delete-duration/.test(SRC));
  ok("it names the off-project photo copy as a separate job",
    /Storage Transfer Service/.test(SRC));

  // The owner actions are the part a person has to do.
  ok("owner actions are enumerated", /OWNER ACTIONS/.test(SRC));
  ok("it says a second project under the SAME account is not enough",
    /DOES NOT SURVIVE FAILURE MODE 3/.test(SRC));
  ok("it demands a second identity", /SECOND identity/.test(SRC));
  ok("it demands a separate billing account", /OWN billing account/.test(SRC));
  ok("it gives the bucket-creation command", /gcloud storage buckets create/.test(SRC));
  ok("it gives the lifecycle rule", /lifecycle-file/.test(SRC));
  ok("it names BOTH principals that need the write grant",
    /-compute@developer\.gserviceaccount\.com/.test(SRC) &&
    /service-<PROJECT_NUMBER>@gcp-sa-firestore/.test(SRC));
  ok("it flags the grant people miss", /THIS IS THE ONE THAT GETS MISSED/.test(SRC));

  // The deadman is the hole this file cannot close. Naming it is the honesty.
  ok("the deadman limitation is named, not glossed",
    /A DEADMAN/.test(SRC) && /THE HOLE THIS FILE CANNOT CLOSE/.test(SRC));
  ok("and the exact Monitoring metric is written down",
    /function\/execution_count/.test(SRC));
  ok("and the log-based alert field matches what the code writes",
    /jsonPayload\.alert = "BACKUP_FAILED"/.test(SRC));
  ok("the code really does write that field",
    /alert: "BACKUP_FAILED"/.test(SRC));

  // The one line someone else has to add, spelled out so it cannot be guessed
  // wrong. This file does not deploy until index.js re-exports it.
  ok("the index.js wiring line is written down verbatim",
    SRC.indexOf(
      'exports.scheduledBackup = require("./scheduled-backup.js").scheduledBackup;',
    ) !== -1);
  ok("and it says plainly that it will not deploy without it", /IT WILL NOT DEPLOY/.test(SRC));

  // Nothing in this file may create a cloud resource or deploy anything.
  ok("the file says it creates no cloud resource", /creates NO cloud resource/.test(SRC));
  ok("no bucket-creation call in the code",
    !/\.createBucket\s*\(/.test(SRC) && !/buckets\.insert/.test(SRC));
  ok("no shelling out, so it cannot run gcloud or firebase deploy",
    !/child_process/.test(SRC) && !/execSync/.test(SRC));
  // A second initializeApp() in the same codebase THROWS, which would take
  // every other function down with it. The header says so; this checks the
  // code rather than the prose.
  ok("it never calls admin.initializeApp (index.js already did)",
    !/^\s*(?:admin\.)?initializeApp\s*\(/m.test(SRC));
}

// ═══════════════════════════════════════════════════════════════════════════
// 13. COMPLEMENTARY, NOT DUPLICATE — the sibling at gate 2.1
// ═══════════════════════════════════════════════════════════════════════════
section("13. complementarity with v2/src/lib/backup.js");

{
  const clientPath = path.join(ROOT, "v2", "src", "lib", "backup.js");
  ok("the client-side backup module exists", fs.existsSync(clientPath));
  const CLIENT = fs.readFileSync(clientPath, "utf8");

  // They must not become two copies of one thing.
  ok("the server module does not re-implement the client's file download",
    !/downloadBackup|BACKUP_FORMAT|createObjectURL/.test(SRC));
  ok("the client module does not schedule or export anything server-side",
    !/onSchedule|exportDocuments/.test(CLIENT));
  ok("the server module never imports the client module",
    !/require\([^)]*lib\/backup/.test(SRC) && !/from\s+['"][^'"]*lib\/backup/.test(SRC));

  // They must agree on the one fact that silently breaks a restore.
  ok("the client module knows the lead alias", /formspreeLeads/.test(CLIENT));
  ok("the server module's runbook knows the same alias", /formspreeLeads/.test(SRC));

  // And the relationship has to be written down, or the next agent builds a
  // third one.
  ok("the server module explains how the two differ",
    /HOW THIS RELATES TO v2\/src\/lib\/backup\.js/.test(SRC));
  ok("it states the client copy is manual and this one is not",
    /Sam taps a button/.test(SRC));
  ok("the client module already named the missing scheduled export as the gap",
    /scheduled-export function/.test(CLIENT) ||
    /firebase\.json declares no backup/.test(CLIENT));
}

// ═══════════════════════════════════════════════════════════════════════════
// 14. firebase.json — it must stay a deployable file
// ═══════════════════════════════════════════════════════════════════════════
section("14. firebase.json");

{
  const raw = fs.readFileSync(path.join(ROOT, "firebase.json"), "utf8");
  let cfg = null;
  let threw = false;
  try { cfg = JSON.parse(raw); } catch (e) { threw = true; }
  ok("firebase.json is valid JSON", !threw);

  // The CLI validates this file and there is no backup schema in it. An
  // invented top-level key would break Sam's deploy, which is exactly why
  // this gate is closed by a FUNCTION and not by config.
  const allowed = new Set(["functions", "firestore", "hosting", "storage",
    "database", "emulators", "remoteconfig", "extensions", "dataconnect", "apphosting"]);
  ok("no invented top-level keys", Object.keys(cfg).every((k) => allowed.has(k)));

  ok("the functions codebase is untouched",
    Array.isArray(cfg.functions) && cfg.functions[0].source === "functions");
  eq("still on node 22", cfg.functions[0].runtime, "nodejs22");
  eq("hosting target untouched", cfg.hosting.target, "app");
  eq("hosting public dir untouched", cfg.hosting.public, "public");
  ok("firestore rules still declared",
    Boolean(cfg.firestore) && cfg.firestore.rules === "firestore.rules");
  ok("storage rules still declared",
    Boolean(cfg.storage) && cfg.storage.rules === "storage.rules");
  ok("the v2 rewrite the crew app depends on is intact",
    cfg.hosting.rewrites.some((r) => r.source === "/v2/**"));
  ok("the legacy rewrite that still serves customer share links is intact",
    cfg.hosting.rewrites.some((r) => r.source === "/legacy/**"));

  // The one thing this gate legitimately changes here: the test files sitting
  // beside the functions must not be uploaded into production.
  const ignore = cfg.functions[0].ignore || [];
  ok("node_modules still ignored", ignore.includes("node_modules"));
  ok("test files are not shipped to production", ignore.includes("*.test.cjs"));
}

}

main().then(() => {
  console.log("\n" + "=".repeat(62));
  console.log(pass + " passed, " + fail + " failed");
  if (fail) {
    console.log("\nFAILURES:");
    for (const f of failures) console.log("  - " + f);
  }
  console.log("=".repeat(62));
  process.exit(fail ? 1 : 0);
}, (err) => {
  console.log("\nSUITE CRASHED: " + (err && err.stack ? err.stack : err));
  process.exit(1);
});
