/**
 * auth.test.cjs — requireRole, the ONE bearer-token role gate.
 *
 * Pins the ladder every role-gated HTTP endpoint climbs (aiChat, aiConfirm,
 * stripeCreatePaymentLink): the custom claim first, then the users/<uid> doc
 * for an account whose claim was never stamped, then the allow-list. And the
 * wire facts the client's kindOf() classifies on: 401 + 'auth' for no or bad
 * token, 403 + 'permission' for a real account outside the list.
 *
 * Pure node, zero deps, no project: {auth, db} are injected through the test
 * seam. Run: node functions/auth.test.cjs
 */
"use strict";

const path = require("path");
const {requireRole, ROLE_FALLBACK_COLLECTION} = require(path.join(__dirname, "auth.js"));

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, detail = "") {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? " — " + detail : "")); }
}
function eq(name, got, want) {
  ok(name, Object.is(got, want) || JSON.stringify(got) === JSON.stringify(want),
    `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

// ── fakes ────────────────────────────────────────────────────────────────
// tokens: "tok:<uid>" verifies to the decoded record registered for uid;
// anything else is an invalid token.
function makeAuth(decodedByUid) {
  return {
    async verifyIdToken(token) {
      const m = /^tok:(.+)$/.exec(token);
      if (!m || !decodedByUid[m[1]]) throw new Error("bad token");
      return {uid: m[1], ...decodedByUid[m[1]]};
    },
  };
}
function makeDb(usersById, opts = {}) {
  const reads = [];
  return {
    reads,
    collection(name) {
      return {
        doc(id) {
          return {
            async get() {
              reads.push(name + "/" + id);
              if (opts.failReads) throw new Error("firestore unavailable");
              const rec = name === ROLE_FALLBACK_COLLECTION ? usersById[id] : undefined;
              return {exists: !!rec, data: () => (rec ? {...rec} : undefined)};
            },
          };
        },
      };
    },
  };
}
function req(authorization) {
  const headers = authorization == null ? {} : {authorization};
  return {headers, get: (k) => headers[String(k).toLowerCase()] || ""};
}
async function rejects(name, fn, status, code) {
  try {
    await fn();
    ok(name, false, "resolved instead of throwing");
  } catch (e) {
    eq(name + " · status", e && e.status, status);
    eq(name + " · code", e && e.code, code);
  }
}

(async () => {
  const auth = makeAuth({
    sam:   {role: "admin", email: "sam@cwc-pro.local", name: "Sam"},
    ian:   {role: "sales", email: "ian@cwc-pro.local"},
    duk:   {role: "cleaner", email: "duk@cwc-pro.local"},
    nested: {claims: {role: "owner"}, email: "nested@cwc-pro.local"},
    blank: {email: "blank@cwc-pro.local"},          // no claim at all
    ghost: {email: "ghost@cwc-pro.local"},          // no claim, no users doc
    loud:  {role: "ADMIN", email: "loud@cwc-pro.local"}, // case on the claim
  });
  const users = {
    blank: {role: "sales"},
    duk:   {role: "admin"},   // a users doc must NOT out-rank a stamped claim
  };

  // ── 1. the token ────────────────────────────────────────────────────────
  await rejects("no Authorization header is 401 auth",
    () => requireRole(req(null), ["admin"], {auth, db: makeDb(users)}), 401, "auth");
  await rejects("an empty bearer is 401 auth",
    () => requireRole(req("Bearer "), ["admin"], {auth, db: makeDb(users)}), 401, "auth");
  await rejects("a non-bearer scheme is 401 auth",
    () => requireRole(req("Basic abc"), ["admin"], {auth, db: makeDb(users)}), 401, "auth");
  await rejects("a token that does not verify is 401 auth",
    () => requireRole(req("Bearer tok:nobody"), ["admin"], {auth, db: makeDb(users)}), 401, "auth");
  {
    // Express lower-cases header names; a caller that only offers req.get
    // (ai.js's shape) is served too.
    const only = {get: (k) => (String(k).toLowerCase() === "authorization" ? "Bearer tok:sam" : "")};
    const u = await requireRole(only, ["admin"], {auth, db: makeDb(users)});
    eq("req.get-only request is read", u.uid, "sam");
    const u2 = await requireRole(req("bearer tok:sam"), ["admin"], {auth, db: makeDb(users)});
    eq("the scheme is case-insensitive", u2.uid, "sam");
  }

  // ── 2. the claim ────────────────────────────────────────────────────────
  {
    const db = makeDb(users);
    const u = await requireRole(req("Bearer tok:sam"), undefined, {auth, db});
    eq("admin claim passes the default list", u.role, "admin");
    eq("uid rides through", u.uid, "sam");
    eq("email rides through", u.email, "sam@cwc-pro.local");
    eq("name rides through", u.name, "Sam");
    eq("a stamped claim never reads the users doc", db.reads.length, 0);
  }
  {
    const u = await requireRole(req("Bearer tok:nested"), undefined, {auth, db: makeDb(users)});
    eq("a role nested under claims is read", u.role, "owner");
  }
  {
    const u = await requireRole(req("Bearer tok:loud"), ["admin"], {auth, db: makeDb(users)});
    eq("claim role is lower-cased before the check", u.role, "admin");
  }
  {
    const u = await requireRole(req("Bearer tok:ian"), ["Admin", "SALES"], {auth, db: makeDb(users)});
    eq("the allow-list is lower-cased too", u.role, "sales");
    eq("name falls back to email, then role", u.name, "ian@cwc-pro.local");
  }
  await rejects("sales is outside the default list (403 permission)",
    () => requireRole(req("Bearer tok:ian"), undefined, {auth, db: makeDb(users)}), 403, "permission");
  await rejects("a cleaner is outside the money list",
    () => requireRole(req("Bearer tok:duk"), ["admin", "owner", "sales"], {auth, db: makeDb(users)}), 403, "permission");
  {
    // The stamped claim wins over the directory doc. A users doc saying
    // 'admin' for an account whose claim says 'cleaner' is exactly the
    // record a cleaner would love to write, and it must count for nothing.
    const db = makeDb(users);
    await rejects("a users doc cannot out-rank a stamped claim",
      () => requireRole(req("Bearer tok:duk"), ["admin"], {auth, db}), 403, "permission");
    eq("...and it was never even read", db.reads.length, 0);
  }

  // ── 3. the users/<uid> fallback ─────────────────────────────────────────
  {
    const db = makeDb(users);
    const u = await requireRole(req("Bearer tok:blank"), ["admin", "owner", "sales"], {auth, db});
    eq("no claim: the users doc supplies the role", u.role, "sales");
    eq("the fallback read is users/<uid>", db.reads, [ROLE_FALLBACK_COLLECTION + "/blank"]);
  }
  await rejects("no claim and a users role outside the list is 403",
    () => requireRole(req("Bearer tok:blank"), ["admin", "owner"], {auth, db: makeDb(users)}), 403, "permission");
  await rejects("no claim and no users doc is 403, not 500",
    () => requireRole(req("Bearer tok:ghost"), ["admin", "owner", "sales"], {auth, db: makeDb(users)}), 403, "permission");
  {
    // A Firestore outage on the fallback read is a service fault. It must
    // not be swallowed into a 403 that sends a valid operator to the wrong
    // fix ("ask for access") when the fix is "wait a minute".
    let caught = null;
    try {
      await requireRole(req("Bearer tok:blank"), ["sales"], {auth, db: makeDb(users, {failReads: true})});
    } catch (e) { caught = e; }
    ok("a failed fallback read propagates", !!caught);
    ok("...as itself, not as a 401/403", caught && caught.status !== 401 && caught.status !== 403,
      `status ${caught && caught.status}`);
  }

  // ── 4. the message is a sentence with the list in it ────────────────────
  try {
    await requireRole(req("Bearer tok:duk"), ["admin", "owner", "sales"], {auth, db: makeDb(users)});
  } catch (e) {
    ok("403 names the roles it wanted", /admin or owner or sales/.test(e.message), e.message);
  }

  if (failures.length) {
    console.log("\nFAILURES:");
    for (const f of failures) console.log("  x " + f);
  }
  console.log(`\nauth requireRole: ${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
})();
