/**
 * functions/support.test.cjs — THE DESK, under a fake Firestore.
 *
 *   node functions/support.test.cjs
 *
 * `v2/scripts/support.test.mjs` pins the PROMISES — the pure policy, the
 * vocabulary mirror, the export's unconditionality. This file pins the
 * TRANSACTIONS, which is where those promises are actually kept or quietly
 * lost:
 *
 *   · a request that opens nothing, and stays opened-nothing while nobody
 *     answers it;
 *   · a grant only the OWNER can write, that cannot widen what was asked for
 *     and cannot outlive the clock it was given;
 *   · a broker that needs BOTH the platform identity AND a live grant, and
 *     that does not bake the grant into the token — because the moment it
 *     does, revocation stops meaning "now" and starts meaning "within the
 *     hour";
 *   · REVOCATION MID-SESSION, which is the single behaviour a tenant will
 *     test on purpose the first time they use this screen;
 *   · and the structural one: A BREAK-GLASS WHOSE NOTICE CANNOT BE WRITTEN
 *     DOES NOT HAPPEN. That is the difference between a break-glass and a
 *     backdoor, and it is only a real difference if it is enforced by the
 *     transaction rather than by remembering to call the notifier.
 *
 * THE FAKE. `runTransaction` here buffers every write and applies it only
 * after the callback resolves, exactly like the real one — which is what lets
 * `failOn` prove atomicity: make one write in the batch fail, and assert that
 * NOTHING landed. A fake that applied writes eagerly would pass these tests
 * while the real system lost the guarantee.
 *
 * No network, no credentials, no firebase-admin.
 */

const path = require("path");
const S = require(path.join(__dirname, "support.js"));

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail = "") {
  if (cond) { pass++; return true; }
  fail++; failures.push(name + (detail ? " — " + detail : "")); return false;
}
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  return ok(name, g === w, g === w ? "" : `got ${g}, want ${w}`);
}
function section(t) { console.log("\n" + t); }

async function throws(name, fn, matcher) {
  let e = null;
  try { await fn(); } catch (err) { e = err; }
  if (!e) return ok(name, false, "did not throw — THE ACTION WOULD HAVE SUCCEEDED");
  if (typeof matcher === "number") return ok(name, e.status === matcher, `status ${e.status}: ${e.message}`);
  if (matcher instanceof RegExp) return ok(name, matcher.test(e.message) || matcher.test(e.promise || ""), e.message);
  return ok(name, true);
}

// ═══════════════════════════════════════════════════════════════════════════
// THE FAKE FIRESTORE
// ═══════════════════════════════════════════════════════════════════════════

function makeFakeDb() {
  const data = new Map(); // "col/id" → object
  let failOn = null;      // (col, id, value) => boolean

  const snapOf = (key) => ({
    exists: data.has(key),
    id: key.split("/")[1],
    data: () => (data.has(key) ? JSON.parse(JSON.stringify(data.get(key))) : undefined),
  });

  function collection(name) {
    const filters = [];
    const api = {
      doc(id) {
        const key = name + "/" + id;
        return {id, _key: key, async get() { return snapOf(key); }};
      },
      where(field, op, value) { filters.push([field, op, value]); return api; },
      async get() {
        const docs = [];
        for (const [key, val] of data.entries()) {
          if (!key.startsWith(name + "/")) continue;
          const passes = filters.every(([f, op, v]) => {
            const got = f.split(".").reduce((a, k) => (a == null ? a : a[k]), val);
            // MATCHES FIRESTORE, NOT JAVASCRIPT: `where(f, "==", null)` matches
            // documents whose field IS null and NOT documents that are missing
            // the field. A fake that treated undefined as null would have let
            // `sweep()` ship with grants it could never see.
            if (op === "==") return got === v;
            if (op === ">=") return String(got) >= String(v);
            return false;
          });
          if (passes) docs.push(snapOf(key));
        }
        return {docs, empty: docs.length === 0};
      },
    };
    return api;
  }

  return {
    collection,
    async runTransaction(fn) {
      const ops = [];
      const tx = {
        async get(ref) { return snapOf(ref._key); },
        set(ref, value) { ops.push(["set", ref._key, value]); },
        update(ref, patch) { ops.push(["update", ref._key, patch]); },
      };
      await fn(tx);
      // Commit phase. A single refused write discards the whole batch, which
      // is the property the atomicity tests below depend on.
      for (const [, key, value] of ops) {
        const [col, id] = key.split("/");
        if (failOn && failOn(col, id, value)) {
          const e = new Error(`fake firestore refused a write to ${key}`);
          e.code = "fake-refusal";
          throw e;
        }
      }
      for (const [kind, key, value] of ops) {
        if (kind === "set") data.set(key, JSON.parse(JSON.stringify(value)));
        else data.set(key, Object.assign({}, data.get(key) || {}, JSON.parse(JSON.stringify(value))));
      }
    },
    // test helpers
    _all(col) {
      const out = [];
      for (const [key, val] of data.entries()) if (key.startsWith(col + "/")) out.push(Object.assign({_id: key.split("/")[1]}, val));
      return out;
    },
    _failOn(fn) { failOn = fn; },
    _size() { return data.size; },
  };
}

const PLATFORM_SA = "ops@crewdocket-control.iam.gserviceaccount.com";
const T0 = Date.parse("2026-08-02T12:00:00.000Z");

function makeDesk(over = {}) {
  const db = makeFakeDb();
  let t = T0;
  const tokens = [];
  const desk = S.makeSupportDesk({
    db,
    auth: {
      async createCustomToken(uid, claims) { tokens.push({uid, claims}); return "custom-token-" + uid; },
    },
    logger: {info() {}, warn() {}, error() {}},
    now: () => t,
    platformServiceAccount: PLATFORM_SA,
    breakGlassSecret: over.breakGlassSecret === undefined ? "the-offline-key" : over.breakGlassSecret,
  });
  return {desk, db, tokens, advance(ms) { t += ms; }, at() { return t; }};
}

const GOOD_REQUEST = {
  reason: "invoice 118 total disagrees with its own line items",
  scopes: ["read:records"],
  minutes: 120,
  requestedBy: "sam@crewdocket.com",
};

const hist = (db) => db._all(S.COLLECTIONS.history);
const notices = (db) => db._all(S.COLLECTIONS.notices);
const grants = (db) => db._all(S.COLLECTIONS.grants);

(async function main() {

// ═══════════════════════════════════════════════════════════════════════════
section("1 · (a) THE REQUEST — asking opens nothing");
// ═══════════════════════════════════════════════════════════════════════════
{
  const {desk, db} = makeDesk();
  const r = await desk.requestAccess(GOOD_REQUEST);
  ok("a request is filed", r.ok && !!r.requestId);
  eq("asking creates ZERO grants", grants(db).length, 0);
  eq("the request starts pending", db._all(S.COLLECTIONS.requests)[0].state, "pending");

  const h = hist(db);
  eq("the ask itself is a permanent history line", h.length, 1);
  eq("and it is the tenant's to read", h[0].tenantVisible, true);
  ok("the reason reaches the tenant verbatim", h[0].summary.includes(GOOD_REQUEST.reason));

  const n = notices(db);
  eq("the tenant is told, in the same transaction", n.length, 1);
  ok("the notice answers 'what if I ignore this' before they ask",
     /expires in 3 days/i.test(n[0].body) && /Nothing is open/i.test(n[0].body));
  ok("the notice uses plain words, not scope strings",
     n[0].body.includes("your client, job, invoice and quote records") && !n[0].body.includes("read:records"));

  await throws("a malformed request writes nothing at all", () => desk.requestAccess({reason: "x"}), 400);
  eq("…literally nothing", db._all(S.COLLECTIONS.requests).length, 1);
}

// ═══════════════════════════════════════════════════════════════════════════
section("2 · (b) THE GRANT — the owner's act, and only theirs");
// ═══════════════════════════════════════════════════════════════════════════
{
  const {desk, db} = makeDesk();
  const {requestId} = await desk.requestAccess(GOOD_REQUEST);

  await throws("a CLEANER cannot grant support access",
    () => desk.grant({requestId, grantedBy: "duk", role: "cleaner", minutes: 120}), 403);
  await throws("an ADMIN cannot either — consent is the owner's act, not a permission level",
    () => desk.grant({requestId, grantedBy: "jess", role: "admin", minutes: 120}), 403);
  eq("no grant exists after two refusals", grants(db).length, 0);

  const g = await desk.grant({requestId, grantedBy: "sam@cwc", role: "owner", minutes: 120});
  ok("the owner can grant", g.ok);
  eq("the grant carries the scope that was asked for", g.grant.scopes, ["read:records"]);
  eq("a read-only grant says so on the document", g.grant.readOnly, true);
  eq("the clock is the owner's choice, in the document", Date.parse(g.grant.expiresAt) - T0, 120 * 60000);
  eq("the request is closed out", db._all(S.COLLECTIONS.requests)[0].state, "granted");

  const h = hist(db).find((x) => x.kind === "granted");
  ok("the grant is recorded in the tenant's own words", /You granted/.test(h.summary));
  ok("the tenant is told how it ends", /or the moment you revoke it/.test(h.summary));
  eq("the tenant is notified that a session opened", notices(db).filter((n) => n.kind === "support-opened").length, 1);
}

// A grant may NARROW what was asked for. It may never widen it.
{
  const {desk, db} = makeDesk();
  const {requestId} = await desk.requestAccess({
    ...GOOD_REQUEST, scopes: ["read:records", "write:records"], minutes: 30,
  });
  const g = await desk.grant({requestId, grantedBy: "sam", role: "owner", minutes: 30, scopes: ["read:records"]});
  eq("the owner can grant less than was asked for", g.grant.scopes, ["read:records"]);
  eq("…and the result is read-only", g.grant.readOnly, true);

  const {desk: d2} = makeDesk();
  const r2 = await d2.requestAccess(GOOD_REQUEST); // read:records only
  const g2 = await d2.grant({requestId: r2.requestId, grantedBy: "sam", role: "owner", minutes: 120, scopes: ["read:records", "read:comms"]});
  eq("a scope that was never asked for cannot be granted into existence", g2.grant.scopes, ["read:records"]);
  ok("…and specifically, message access does not appear", !g2.grant.scopes.includes("read:comms"));

  const {desk: d3} = makeDesk();
  const r3 = await d3.requestAccess({...GOOD_REQUEST, minutes: 30});
  await throws("the owner cannot grant MORE time than was asked for",
    () => d3.grant({requestId: r3.requestId, grantedBy: "sam", role: "owner", minutes: 480}), 400);
  await throws("nor an off-menu duration",
    () => d3.grant({requestId: r3.requestId, grantedBy: "sam", role: "owner", minutes: 45}), 400);
}

// ═══════════════════════════════════════════════════════════════════════════
section("3 · SILENCE — the answer nobody designs for");
// ═══════════════════════════════════════════════════════════════════════════
{
  const {desk, db, advance} = makeDesk();
  const {requestId} = await desk.requestAccess(GOOD_REQUEST);

  advance(S.REQUEST_TTL_MS + 1000);
  await throws("a lapsed request cannot be granted — an old ask never wakes up",
    () => desk.grant({requestId, grantedBy: "sam", role: "owner", minutes: 120}), 409);

  const swept = await desk.sweep();
  eq("the sweep expires it", swept.expiredRequests, 1);
  const line = hist(db).find((x) => x.kind === "expired");
  ok("THE NON-EVENT IS RECORDED — 'we asked, you never answered, nothing opened'",
     !!line && /lapsed unanswered/i.test(line.summary) && /Nothing was opened/i.test(line.summary));
  eq("and still no grant exists", grants(db).length, 0);
}

// Declining is a first-class outcome with a permanent line.
{
  const {desk, db} = makeDesk();
  const {requestId} = await desk.requestAccess(GOOD_REQUEST);
  await desk.decline({requestId, declinedBy: "sam", note: "not this week"});
  const line = hist(db).find((x) => x.kind === "declined");
  ok("a decline is on the record forever", !!line && /Nothing was opened/i.test(line.summary));
  await throws("and it cannot then be granted", () => desk.grant({requestId, grantedBy: "sam", role: "owner", minutes: 120}), 409);
}

// ═══════════════════════════════════════════════════════════════════════════
section("4 · (c) THE SESSION — the broker needs both keys");
// ═══════════════════════════════════════════════════════════════════════════
{
  const {desk, db, tokens} = makeDesk();
  const {requestId} = await desk.requestAccess(GOOD_REQUEST);
  const {grantId} = await desk.grant({requestId, grantedBy: "sam", role: "owner", minutes: 120});

  await throws("a live grant alone is not enough — an unknown caller gets nothing",
    () => desk.mintSessionToken({callerEmail: "someone@else.com", grantId}), 403);
  await throws("…not even a plausible impostor",
    () => desk.mintSessionToken({callerEmail: "ops@crewdocket-control.iam.gserviceaccount.com.evil.com", grantId}), 403);
  await throws("the platform identity alone is not enough either — no grant, no token",
    () => desk.mintSessionToken({callerEmail: PLATFORM_SA, grantId: "g_invented"}), 403);
  eq("no token was minted by any of that", tokens.length, 0);

  const t = await desk.mintSessionToken({callerEmail: PLATFORM_SA, grantId});
  ok("both together mint a token", t.ok && typeof t.token === "string");
  const claims = tokens[0].claims;
  eq("the token carries the grant id so the rules can re-read it", claims.grantId, grantId);
  ok("the token does NOT carry the expiry — revocation must not degrade into expiry",
     !("expiresAt" in claims) && !("expires" in claims) && !("exp" in claims), JSON.stringify(claims));
  ok("the token does not carry the grant's reason or the granter",
     !("reason" in claims) && !("grantedBy" in claims));
  ok("the support principal is not a person in this business", tokens[0].uid.startsWith("support:"));
  ok("opening a session is on the tenant's record", hist(db).some((x) => x.kind === "opened"));

  await throws("a scope outside the grant is refused even to the right caller",
    () => desk.mintSessionToken({callerEmail: PLATFORM_SA, grantId, scopes: ["read:comms"]}), 403);
}

// With no platform identity configured, the broker is absent rather than open.
{
  const desk = S.makeSupportDesk({
    db: makeFakeDb(), auth: {async createCustomToken() { return "t"; }},
    now: () => T0, platformServiceAccount: "",
  });
  await throws("an unconfigured broker fails closed, not open",
    () => desk.mintSessionToken({callerEmail: "", grantId: "g"}), 503);
}

// ═══════════════════════════════════════════════════════════════════════════
section("5 · WHAT IS TOUCHED — recorded as counts, and as diffs");
// ═══════════════════════════════════════════════════════════════════════════
{
  const {desk, db} = makeDesk();
  const {requestId} = await desk.requestAccess(GOOD_REQUEST);
  const {grantId} = await desk.grant({requestId, grantedBy: "sam", role: "owner", minutes: 120});

  await desk.authorize({grantId, resource: "clients", op: "read", paths: ["clients/c1", "clients/c2"]});
  const read = hist(db).find((x) => x.kind === "read");
  eq("a read is recorded as a count", read.detail.counts, {clients: 2});
  ok("the record contains no customer identifier", !JSON.stringify(read).includes("c1"));
  ok("it is attributed to CrewDocket support, never to a person in the business",
     read.actor === "CrewDocket support");

  await throws("a write under a read-only grant is refused",
    () => desk.authorize({grantId, resource: "clients", op: "write", before: {}, after: {}}), 403);
  const denied = hist(db).find((x) => x.kind === "denied");
  ok("AND THE REFUSED ATTEMPT IS ON THE TENANT'S RECORD TOO", !!denied && /was refused/.test(denied.summary));
  eq("the refusal names the promise that stopped it", denied.detail.promise, S.PROMISES.READ_ONLY);
}

{
  const {desk, db} = makeDesk();
  const {requestId} = await desk.requestAccess({...GOOD_REQUEST, scopes: ["read:records", "write:records"], minutes: 30});
  const {grantId} = await desk.grant({requestId, grantedBy: "sam", role: "owner", minutes: 30});
  await desk.authorize({grantId, resource: "invoices", op: "write", before: {total: 240}, after: {total: 260}});
  const wrote = hist(db).find((x) => x.kind === "wrote");
  eq("a write is recorded with before and after", wrote.detail.changes, [{field: "total", from: "240", to: "260"}]);

  await throws("THE COVENANT holds through the desk, not just the policy",
    () => desk.authorize({grantId, resource: "campaigns", op: "write", before: {}, after: {}}),
    /covenant\.no-customer-contact/);
  await throws("and the money-identity path is closed at the desk",
    () => desk.authorize({grantId, resource: "settings.business", op: "write", before: {}, after: {}}),
    /money\.no-payment-identity-change/);
}

// ═══════════════════════════════════════════════════════════════════════════
section("6 · (e) REVOCATION MID-SESSION — the behaviour a tenant will test");
// ═══════════════════════════════════════════════════════════════════════════
{
  const {desk, db} = makeDesk();
  const {requestId} = await desk.requestAccess(GOOD_REQUEST);
  const {grantId} = await desk.grant({requestId, grantedBy: "sam", role: "owner", minutes: 120});
  await desk.mintSessionToken({callerEmail: PLATFORM_SA, grantId});
  await desk.authorize({grantId, resource: "clients", op: "read", paths: ["clients/c1"]});

  await desk.revoke({grantId, actor: "sam", via: "app"});

  await throws("the very next read fails — not at token expiry, now",
    () => desk.authorize({grantId, resource: "clients", op: "read", paths: ["clients/c2"]}), 403);
  await throws("and no fresh token can be minted",
    () => desk.mintSessionToken({callerEmail: PLATFORM_SA, grantId}), 403);

  const line = hist(db).find((x) => x.kind === "revoked");
  ok("the revocation is recorded with what was left on the clock",
     !!line && line.detail.hadRemainingMs > 0 && /stopped immediately/i.test(line.summary));
  ok("the platform is told it was cut off", notices(db).some((n) => n.kind === "support-revoked"));

  await desk.revoke({grantId, actor: "sam"});
  eq("a panicked double-tap is idempotent, not an error", hist(db).filter((x) => x.kind === "revoked").length, 1);
}

// Idle close and hard expiry both end the session and both say which.
{
  const {desk, db, advance} = makeDesk();
  const {requestId} = await desk.requestAccess(GOOD_REQUEST);
  const {grantId} = await desk.grant({requestId, grantedBy: "sam", role: "owner", minutes: 120});
  advance(S.IDLE_CLOSE_MS + 1000);
  await throws("15 quiet minutes closes the session by itself",
    () => desk.authorize({grantId, resource: "clients", op: "read", paths: []}), 403);
  await desk.sweep();
  const closed = hist(db).find((x) => x.kind === "closed");
  ok("and the tenant is told WHICH way it ended", !!closed && /closed itself after 15 minutes/i.test(closed.summary));
}

// ═══════════════════════════════════════════════════════════════════════════
section("7 · THE EMERGENCY PATH — more audited, never invisible");
// ═══════════════════════════════════════════════════════════════════════════
{
  const {desk: noKey} = makeDesk({breakGlassSecret: ""});
  await throws("with no key configured the path does not exist at all",
    () => noKey.breakGlass({key: "", callerEmail: PLATFORM_SA, class: "lockout", justification: "x".repeat(50), actor: "sam"}), 503);

  const {desk, db} = makeDesk();
  const good = {
    key: "the-offline-key", callerEmail: PLATFORM_SA, class: "lockout",
    justification: "owner locked out since 06:40 and cannot reach the grant screen to let us in",
    actor: "sam@crewdocket.com",
  };
  await throws("a wrong key is refused", () => desk.breakGlass({...good, key: "guess"}), 403);
  await throws("THE KEY ALONE IS NOT ENOUGH — a leaked key from another identity does nothing",
    () => desk.breakGlass({...good, callerEmail: "attacker@example.com"}), 403);
  await throws("'urgent' is not a justification", () => desk.breakGlass({...good, justification: "urgent"}), 400);
  eq("none of that opened anything", grants(db).length, 0);

  const bg = await desk.breakGlass(good);
  ok("a two-key, justified emergency opens", bg.ok);
  eq("it is capped at the class ceiling", bg.grant.minutes, 60);
  eq("and narrowed to the class scopes", bg.grant.scopes, ["read:diagnostics"]);
  eq("it is flagged as break-glass on the document itself", bg.grant.breakGlass, true);
  eq("it starts unacknowledged", bg.grant.acknowledgedAt, null);

  const line = hist(db).find((x) => x.kind === "breakglass");
  ok("the tenant's record shouts", /EMERGENCY ACCESS was opened without asking you first/.test(line.summary));
  ok("the justification is stored WORD FOR WORD, not summarised", line.detail.justification === good.justification);

  const n = notices(db).find((x) => x.kind === "break-glass");
  ok("the notice is immediate and sticky", n.urgency === "immediate" && n.sticky === true);
  ok("the notice quotes the reason to them", n.body.includes(good.justification));
  ok("the notice says it stays until acknowledged", /until you acknowledge it/i.test(n.body));

  // Reading customer records under a lockout break-glass is NOT open.
  await throws("a lockout emergency does not reach customer records",
    () => desk.authorize({grantId: bg.grantId, resource: "clients", op: "read", paths: []}), 403);
  await throws("and never reaches a customer's words",
    () => desk.authorize({grantId: bg.grantId, resource: "threads", op: "read", paths: []}),
    /breakglass\.never-reaches-a-third-party/);

  await throws("only the owner can acknowledge it",
    () => desk.acknowledgeBreakGlass({grantId: bg.grantId, actor: "duk", role: "cleaner"}), 403);
  await desk.acknowledgeBreakGlass({grantId: bg.grantId, actor: "sam", role: "owner"});
  ok("acknowledgement is itself a permanent line", hist(db).some((x) => x.kind === "acknowledged"));
}

// THE STRUCTURAL ONE. If the tenant cannot be told, the emergency does not happen.
{
  const {desk, db} = makeDesk();
  db._failOn((col) => col === S.COLLECTIONS.notices);
  let threw = false;
  try {
    await desk.breakGlass({
      key: "the-offline-key", callerEmail: PLATFORM_SA, class: "lockout",
      justification: "owner locked out since 06:40 and cannot reach the grant screen to let us in",
      actor: "sam",
    });
  } catch (_) { threw = true; }
  ok("breakglass.never-silent — a notice that cannot be written aborts the whole thing", threw);
  eq("breakglass.never-silent — and NO GRANT EXISTS afterwards", grants(db).length, 0);
  eq("breakglass.never-silent — the history was rolled back with it, not left dangling", hist(db).length, 0);
}

// The same discipline on the ordinary path: no grant without its record.
{
  const {desk, db} = makeDesk();
  const {requestId} = await desk.requestAccess(GOOD_REQUEST);
  db._failOn((col) => col === S.COLLECTIONS.history);
  let threw = false;
  try { await desk.grant({requestId, grantedBy: "sam", role: "owner", minutes: 120}); } catch (_) { threw = true; }
  ok("no action without its log line — a failed history write fails the grant", threw);
  eq("…and the grant is not there", grants(db).length, 0);
  eq("…and the request was not quietly marked granted", db._all(S.COLLECTIONS.requests)[0].state, "pending");
}

// A pattern is surfaced, never used to block an emergency.
{
  const {desk, advance} = makeDesk();
  const base = {
    key: "the-offline-key", callerEmail: PLATFORM_SA, class: "lockout",
    justification: "owner locked out again this morning and cannot reach the grant screen",
    actor: "sam",
  };
  const a = await desk.breakGlass(base); advance(60_000);
  const b = await desk.breakGlass(base); advance(60_000);
  const c = await desk.breakGlass(base);
  ok("the first two are unflagged", !a.patternFlag && !b.patternFlag);
  ok("the third in 30 days is FLAGGED", c.patternFlag === true);
  ok("but it is not refused — an emergency is never blocked for being a repeat", c.ok === true);
}

// ═══════════════════════════════════════════════════════════════════════════
section("8 · EXPORT — the trigger, and what it refuses to hand back");
// ═══════════════════════════════════════════════════════════════════════════
{
  const {desk, db} = makeDesk();
  await throws("a cleaner cannot export the whole book",
    () => desk.requestExport({membership: {uid: "u2", role: "cleaner"}}), 403);

  const x = await desk.requestExport({membership: {uid: "u1", role: "owner"}});
  ok("the owner can, in one call", x.ok && !!x.jobId);
  const job = db._all("exportJobs")[0];
  eq("delivery is to the owner's address on file", job.deliverTo, "owner-on-file");

  const redirected = await desk.requestExport({membership: {uid: "u1", role: "owner"}, deliverTo: "sam@crewdocket.com"});
  eq("a supplied destination is IGNORED — an archive of every customer cannot be redirected",
     db._all("exportJobs").find((j) => j._id === redirected.jobId).deliverTo, "owner-on-file");

  ok("the trigger returns no URL to anybody", !JSON.stringify(x).toLowerCase().includes("http"));
  ok("the export is on the tenant's own record", hist(db).some((h2) => h2.kind === "exported"));

  // Suspended, cancelled, past due — the desk cannot see any of it.
  const hostile = await desk.requestExport({
    membership: {uid: "u1", role: "owner", billing: {state: "cancelled"}, suspended: true},
  });
  ok("a cancelled, suspended, past-due account exports exactly the same", hostile.ok === true);
}

// ═══════════════════════════════════════════════════════════════════════════
console.log("\n" + "─".repeat(72));
if (failures.length) {
  console.log(`FAILED — ${failures.length} of ${pass + fail}:`);
  for (const f of failures) console.log("  ✗ " + f);
  console.log("─".repeat(72));
  process.exit(1);
}
console.log(`PASSED — ${pass} assertions across the support desk's transactions.`);
console.log("Atomicity is asserted by making a write fail and checking nothing landed.");
console.log("─".repeat(72));

})().catch((e) => { console.error(e); process.exit(1); });
