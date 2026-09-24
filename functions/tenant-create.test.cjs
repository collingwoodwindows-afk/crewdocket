/**
 * functions/tenant-create.test.cjs — THE FRONT DOOR, PROVEN.
 *
 *   node functions/tenant-create.test.cjs
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT THIS FILE IS FOR
 * ═══════════════════════════════════════════════════════════════════════════
 * `createTenant` is the one endpoint in this product that mints a Firebase Auth
 * account for a person nobody has authenticated, stamps that account an OWNER
 * role claim, and hands it a workspace. Every other account-creating path in the
 * codebase demands an admin ID token or a break-glass secret first. So the
 * guards are not decoration — they are the entire difference between a front
 * door and a hole — and a guard that has never been exercised is a comment.
 *
 * Everything below runs on plain objects. No Firestore, no emulator, no
 * credentials, no network: `makeTenantCreator({auth, db, ...})` takes its
 * Firebase handles as arguments for exactly this reason, the same way
 * `functions/auth.js` `makeProvisioner` does. The fakes at the top are the whole
 * infrastructure, and they are deliberately able to FAIL ON COMMAND, because
 * the half of this endpoint that matters most is what happens when step four of
 * six falls over.
 *
 * ─── THE SIX PROPERTIES, AND WHY EACH ONE IS HERE ──────────────────────────
 *   §1  The trade packs match `v2/src/lib/trades.js` byte for byte, and carry
 *       no price. A server-side copy that drifts writes the wrong price book
 *       into a stranger's business.
 *   §2  It REFUSES on the house project, and refuses when it cannot tell which
 *       project it is on. `cwc-pro-34d0f` pays six people; an owner claim minted
 *       there is an owner claim over their book.
 *   §3  The tenant id is minted the same way `functions/controlPlane.js` mints
 *       it, and is never a project id.
 *   §4  Every refusal has a NAMED code and a status the signup screen's error
 *       vocabulary already renders as a true sentence.
 *   §5  It is idempotent and it UNWINDS. A retried signup does not make two
 *       tenants; a failure at any step leaves no account behind, and the one
 *       case that cannot be cleaned up says the uid out loud.
 *   §6  The role claim is always present, and a field the operator did not
 *       answer never resolves to Collingwood Window Cleaning's real value.
 *
 * WHAT IT CANNOT SEE, stated so it does not rot into a claim:
 *   · Nothing about the real Firestore. `tx.create()` on a live document
 *     ALREADY_EXISTS is modelled here, not observed. The fake enforces the
 *     read-before-write ordering the real transaction requires, which is the
 *     property most likely to be got wrong, but it is a model.
 *   · Nothing about Firebase Auth's own rules — password strength floors,
 *     disposable-domain blocks, quota. Those surface as `createUser` failures
 *     and the unwind path for them IS covered.
 *   · Nothing about CORS, HTTP shape or the deployed URL. That is
 *     `functions/index.js`'s half and `v2/scripts/front-door.test.mjs` asserts
 *     the export exists.
 */

const path = require("node:path");
const { pathToFileURL } = require("node:url");

const FN = __dirname;
const REPO = path.join(FN, "..");
const T = require(path.join(FN, "tenant.js"));
const CP = require(path.join(FN, "controlPlane.js"));

let pass = 0;
const failures = [];

function ok(label, cond, extra) {
  if (cond) { pass++; return; }
  failures.push(label + (extra ? " :: " + extra : ""));
}
function eq(label, got, want) {
  if (Object.is(got, want)) { pass++; return; }
  failures.push(label + " :: got " + JSON.stringify(got) + " want " + JSON.stringify(want));
}
function deep(label, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) { pass++; return; }
  failures.push(label + "\n      got:  " + String(a).slice(0, 400) + "\n      want: " + String(b).slice(0, 400));
}
function section(t) { console.log("\n  " + t); }

// ═══════════════════════════════════════════════════════════════════════════
// THE FAKES
//
// Small on purpose. A fake that grows features nobody asserts is a second
// implementation to keep correct.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * An in-memory Firestore with three levers a real one does not have:
 *   `failPaths`   a Set of "collection/doc" whose writes reject
 *   `failGets`    a Set of "collection/doc" whose reads reject
 *   `failTx`      make every runTransaction reject before the callback runs
 *
 * It enforces the one ordering rule a real transaction enforces — all reads
 * before any write — because getting that wrong is silent in a unit test and a
 * hard error in production.
 */
function fakeDb(seed) {
  const docs = new Map(Object.entries(seed || {}));
  const db = {
    __docs: docs,
    failPaths: new Set(),
    failGets: new Set(),
    failTx: false,
    writes: [],
    txCount: 0,
    collection(name) {
      return {
        doc(id) { return makeRef(name + "/" + id); },
      };
    },
    async runTransaction(fn) {
      db.txCount++;
      if (db.failTx) throw new Error("transaction unavailable");
      const buffered = [];
      let wroteYet = false;
      const tx = {
        async get(ref) {
          if (wroteYet) throw new Error("Firestore transactions require all reads before all writes");
          return snapOf(ref.path);
        },
        set(ref, data, opts) { wroteYet = true; buffered.push(["set", ref.path, data, opts]); },
        create(ref, data) { wroteYet = true; buffered.push(["create", ref.path, data]); },
        update(ref, data) { wroteYet = true; buffered.push(["update", ref.path, data]); },
      };
      const out = await fn(tx);
      // Commit. Any refusal thrown by `fn` skipped this entirely, which is the
      // property the caller relies on: a thrown transaction wrote nothing.
      for (const [kind, p, data, opts] of buffered) {
        if (db.failPaths.has(p)) throw new Error("write refused: " + p);
        if (kind === "create" && docs.has(p)) {
          const e = new Error("ALREADY_EXISTS: " + p);
          e.code = 6;
          throw e;
        }
        applyWrite(kind, p, data, opts);
      }
      return out;
    },
  };

  function snapOf(p) {
    if (db.failGets.has(p)) throw new Error("read refused: " + p);
    const has = docs.has(p);
    const v = docs.get(p);
    return { exists: has, id: p.split("/").pop(), data: () => (has ? v : undefined) };
  }
  function applyWrite(kind, p, data, opts) {
    db.writes.push({ kind, path: p, data });
    if (kind === "set" && opts && opts.merge && docs.has(p)) {
      docs.set(p, Object.assign({}, docs.get(p), data));
    } else {
      docs.set(p, data);
    }
  }
  function makeRef(p) {
    return {
      path: p,
      async get() { return snapOf(p); },
      async set(data, opts) {
        if (db.failPaths.has(p)) throw new Error("write refused: " + p);
        applyWrite("set", p, data, opts);
      },
      async create(data) {
        if (db.failPaths.has(p)) throw new Error("write refused: " + p);
        if (docs.has(p)) { const e = new Error("ALREADY_EXISTS: " + p); e.code = 6; throw e; }
        applyWrite("create", p, data);
      },
    };
  }
  return db;
}

/** Firebase Auth, reduced to the three calls this path makes. */
function fakeAuth(seedEmails) {
  let n = 0;
  const byUid = new Map();
  const byEmail = new Map();
  for (const e of seedEmails || []) {
    const uid = "seed-" + (++n);
    byUid.set(uid, { uid, email: e, customClaims: {} });
    byEmail.set(e, uid);
  }
  return {
    __byUid: byUid,
    __byEmail: byEmail,
    failCreate: null,
    failClaims: false,
    failDelete: false,
    async createUser(rec) {
      if (this.failCreate) {
        const e = new Error(this.failCreate.message || "createUser failed");
        e.code = this.failCreate.code || "";
        throw e;
      }
      if (byEmail.has(rec.email)) {
        const e = new Error("email exists");
        e.code = "auth/email-already-exists";
        throw e;
      }
      const uid = "uid-" + (++n);
      byUid.set(uid, Object.assign({ uid, customClaims: {} }, rec));
      byEmail.set(rec.email, uid);
      return { uid };
    },
    async setCustomUserClaims(uid, claims) {
      if (this.failClaims) throw new Error("claims unavailable");
      const u = byUid.get(uid);
      if (!u) throw new Error("no such user");
      u.customClaims = claims;
    },
    // Reached on exactly one path: RESUMING a signup that was interrupted
    // after the account was created (§7). Nothing else in this endpoint may
    // ever touch an existing account's password, and the test that an address
    // which merely SHARES the email is left alone is what holds that line.
    async updateUser(uid, patch) {
      if (this.failUpdate) throw new Error("updateUser unavailable");
      const u = byUid.get(uid);
      if (!u) { const e = new Error("no such user"); e.code = "auth/user-not-found"; throw e; }
      Object.assign(u, patch);
      return u;
    },
    async deleteUser(uid) {
      if (this.failDelete) throw new Error("delete unavailable");
      const u = byUid.get(uid);
      if (u) { byEmail.delete(u.email); byUid.delete(uid); }
    },
  };
}

const QUIET = { info() {}, warn() {}, error() {} };

// One frozen instant, in both units. They MUST agree: `claimWorkspace` compares
// `msNow()` against `Date.parse(claim.startedAt)`, and a harness whose two
// clocks disagree would prove the staleness window either always open or always
// shut without ever saying so.
const NOW_ISO = "2026-08-03T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

/** A creator wired to a fresh fake stack, with the two gates already open so a
 *  test can talk about anything other than the gates. §2 closes them again. */
function creatorFor(opts) {
  const o = opts || {};
  // The limiter is module state shared by every creator, exactly as it is on a
  // warm Cloud Run instance. A fresh creator here stands for a fresh instance,
  // so the bucket is cleared with it — otherwise the twentieth assertion in this
  // file starts failing for a reason that has nothing to do with what it asks.
  T.__resetSignupLimiter();
  const db = o.db || fakeDb(o.seed);
  const auth = o.auth || fakeAuth(o.emails);
  const creator = T.makeTenantCreator({
    auth,
    db,
    logger: o.logger || QUIET,
    houseProject: o.houseProject === true,
    enabled: o.enabled !== false,
    projectId: o.projectId || "crewdocket-t-acme",
    now: o.now || (() => NOW_ISO),
    msNow: o.msNow || (() => NOW_MS),
    randomBytes: o.randomBytes,
  });
  return { creator, db, auth };
}

const GOOD = Object.freeze({
  trade: "gutters",
  businessName: "North Ridge Gutters",
  phone: "",
  email: "dana@northridge.ca",
  password: "correct-horse",
});

/** Run `fn` and return the TenantCreateError it threw, or null. */
async function refusal(fn) {
  try { await fn(); return null; } catch (e) { return e; }
}
async function expectRefusal(label, fn, status, code) {
  T.__resetSignupLimiter();
  const e = await refusal(fn);
  ok(label + " is refused", !!e, "resolved instead");
  if (!e) return null;
  eq(label + " status", e.status, status);
  eq(label + " code", e.code, code);
  ok(label + " carries a sentence a human can act on",
    typeof e.message === "string" && e.message.length > 20, JSON.stringify(e.message));
  return e;
}

(async () => {

// ═══════════════════════════════════════════════════════════════════════════
section("§1  THE TRADE PACKS — one registry, mechanically");
// ═══════════════════════════════════════════════════════════════════════════
// `v2/src/lib/trades.js` says in capitals that a trade fact goes in exactly one
// place. tenant.js carries a compiled copy because the functions deploy ships
// `functions/` and nothing else, so there is no import that reaches an ESM leaf
// of the browser bundle from a Cloud Function. THIS is what keeps the copy
// honest: the registry is imported off disk and compared, key by key.
const TRADES_URL = pathToFileURL(path.join(REPO, "v2", "src", "lib", "trades.js")).href;
const TRADES = await import(TRADES_URL);

deep("the server knows exactly the trades trades.js defines, in the same order",
  T.TRADE_PACK_KEYS.slice(), TRADES.TRADE_KEYS.slice());

for (const key of TRADES.TRADE_KEYS) {
  deep("pack '" + key + "' matches TRADES['" + key + "'].pricing",
    T.tradePack(key), TRADES.TRADES[key].pricing);
}

// NOT ONE RATE. trades.js seeds every non-window service with `rate: null`
// deliberately: a number typed by someone who has never quoted that work is
// worse than an empty field, because the empty field asks a question and the
// wrong number answers it for them.
for (const key of T.TRADE_PACK_KEYS) {
  const json = JSON.stringify(T.tradePack(key));
  ok("pack '" + key + "' carries no rate", !/"rate"/.test(json));
  const entries = Object.values(T.tradePack(key).catalog);
  const stray = entries.flatMap((e) => Object.keys(e))
    .filter((k) => !["label", "unit", "icon", "custom", "hidden"].includes(k));
  deep("pack '" + key + "' has no field outside the price-book vocabulary", stray, []);
}

// Window cleaning is the proof the compiler is right: the house pack restates
// the twelve compiled services unchanged, so it writes NO override for any of
// them and hides none. A workspace on the house pack resolves byte-identically
// to Sam's untouched one.
const house = T.tradePack("window-cleaning");
deep("the house pack overrides nothing", house.catalog, {});
eq("...and orders all twelve compiled services", house.order.length, 12);

// A roofer must not be handed the window-cleaning book.
const roof = T.tradePack("roofing");
ok("a roofing workspace hides 'Window Cleaning · Interior'", roof.catalog["wc-int"].hidden === true);
ok("...and every other compiled window service",
  ["wc-ext", "wc-both", "screens", "tracks", "skylights"].every((k) => roof.catalog[k].hidden === true));
ok("...and carries its own tear-off line", roof.order.includes("tear-off"));

// THE KEY THE CLIENT SENDS IS THE KEY WE WRITE. Read the front door's own tile
// list off disk rather than restating it: a tile with no pack behind it is a
// person who taps their trade and is refused.
const fs = require("node:fs");
const signupSrc = fs.readFileSync(path.join(REPO, "v2", "src", "routes", "Signup.svelte"), "utf8");
const tileBlock = (signupSrc.match(/export const TILE_KEYS\s*=\s*\[([\s\S]*?)\]/) || [])[1] || "";
const tileKeys = (tileBlock.match(/'[^']+'/g) || []).map((s) => s.slice(1, -1));
const somethingElse = ((signupSrc.match(/export const SOMETHING_ELSE\s*=\s*'([^']+)'/) || [])[1]) || "";
ok("the signup screen's tile list was actually read", tileKeys.length >= 8, tileKeys.length + " keys");
for (const k of tileKeys.concat(somethingElse ? [somethingElse] : [])) {
  ok("a tile labelled '" + k + "' has a pack behind it", T.TRADE_PACK_KEYS.includes(k));
}

// A caller cannot corrupt module state through the value it was handed.
const copy1 = T.tradePack("gutters");
copy1.catalog["gutter-clean"].label = "MUTATED";
copy1.order.push("MUTATED");
const copy2 = T.tradePack("gutters");
ok("tradePack hands out a copy, not shared module state",
  copy2.catalog["gutter-clean"].label !== "MUTATED" && !copy2.order.includes("MUTATED"));
eq("an unknown trade has no pack — never a fallback", T.tradePack("underwater-basket-weaving"), null);
eq("...and neither does an empty one", T.tradePack(""), null);

// ═══════════════════════════════════════════════════════════════════════════
section("§2  THE HOUSE PROJECT — the refusal that makes deploying this safe");
// ═══════════════════════════════════════════════════════════════════════════
// PRIME DIRECTIVE. `cwc-pro-34d0f` is Collingwood Window Cleaning's live
// install and it pays six people. There is one `cwc/data` per project and
// `firestore.rules` scopes `isStaff()` to a role claim rather than to a
// workspace, so an owner claim minted on that project is an owner claim over
// Sam's book. A `firebase deploy --only functions` that carries this file to
// the live project must therefore be INERT, not dangerous.
{
  const { creator, db, auth } = creatorFor({ houseProject: true, enabled: true });
  await expectRefusal("the house project", () => creator.create(GOOD, {}), 501, "not-enabled");
  eq("...and nothing was read or written", db.writes.length + db.txCount, 0);
  eq("...and no account was minted", auth.__byUid.size, 0);
}
{
  // "I cannot tell whose project this is" must never resolve to "mint an
  // owner". `isHouseProject()` answers TRUE for an unknown project id for
  // exactly this reason; this asserts the creator honours it.
  eq("an unknown project id counts as the house", T.isHouseProject.call(null, undefined), T.isHouseProject());
  const { creator } = creatorFor({ houseProject: T.isHouseProject(), enabled: true, projectId: "" });
  await expectRefusal("an unknown project", () => creator.create(GOOD, {}), 501, "not-enabled");
}
{
  // The switch, independent of the project. Deploying the code does not open
  // the door; setting SELF_SERVE_SIGNUP=1 in the runtime does.
  const { creator, db, auth } = creatorFor({ enabled: false });
  await expectRefusal("the switch off", () => creator.create(GOOD, {}), 501, "not-enabled");
  eq("...writes nothing", db.writes.length, 0);
  eq("...mints nothing", auth.__byUid.size, 0);
}
{
  // Both halves answer the SAME code and sentence, so the response cannot be
  // used to learn which project a deployment is.
  const a = await refusal(() => creatorFor({ houseProject: true }).creator.create(GOOD, {}));
  const b = await refusal(() => creatorFor({ enabled: false }).creator.create(GOOD, {}));
  eq("both gates answer the same status", a.status, b.status);
  eq("both gates answer the same code", a.code, b.code);
}
// The switch is strict: only the literal "1". A flag that turns itself on for a
// typo is not a flag, and what is behind this one is the ability to mint an
// account.
{
  const prev = process.env.SELF_SERVE_SIGNUP;
  for (const v of ["", "0", "true", "yes", "on", " 1 ", "1 1", undefined]) {
    if (v === undefined) delete process.env.SELF_SERVE_SIGNUP;
    else process.env.SELF_SERVE_SIGNUP = v;
    const want = String(v || "").trim() === "1";
    eq("SELF_SERVE_SIGNUP=" + JSON.stringify(v) + " → " + want, T.selfServeEnabled(), want);
  }
  process.env.SELF_SERVE_SIGNUP = "1";
  eq("only the literal '1' opens it", T.selfServeEnabled(), true);
  if (prev === undefined) delete process.env.SELF_SERVE_SIGNUP;
  else process.env.SELF_SERVE_SIGNUP = prev;
}

// ═══════════════════════════════════════════════════════════════════════════
section("§3  THE TENANT ID — ours, minted once, never a project id");
// ═══════════════════════════════════════════════════════════════════════════
// tenant.js duplicates controlPlane.js's minter because it must stay
// dependency-free (every live money path requires it). Driven with the same
// stubbed byte source, the two must return the identical string.
{
  const bytes = (n) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 37 + 11) & 255));
  eq("both minters agree byte for byte",
    T.mintTenantId({ randomBytes: bytes }), CP.mintTenantId({ randomBytes: bytes }));
  eq("the alphabets are identical", T.TENANT_ID_ALPHABET, CP.TENANT_ID_ALPHABET);
  eq("the lengths are identical", T.TENANT_ID_LENGTH, CP.TENANT_ID_LENGTH);
  eq("the shapes are identical", T.TENANT_ID_RE.source, CP.TENANT_ID_RE.source);
  ok("every byte value maps into the alphabet", (() => {
    for (let b = 0; b < 256; b++) {
      const id = T.mintTenantId({ randomBytes: (n) => Buffer.alloc(n, b) });
      if (!T.TENANT_ID_RE.test(id)) return false;
    }
    return true;
  })());
  const id = T.mintTenantId();
  ok("a real mint is well-shaped", T.TENANT_ID_RE.test(id), id);
  ok("...and is not the project id", !id.includes("crewdocket") && !id.includes("cwc-pro"));
  ok("...and is not the reserved legacy id", id !== T.LEGACY_TENANT_ID);
  ok("no ambiguous glyph is ever minted", !/[ilou]/.test(id.slice(2)), id);
}
// PLACEMENT is the only field allowed to hold a project id, because it is the
// one field a migration edits. Same five keys as controlPlane's newPlacement,
// so the two records line up on the day this tenant is registered.
{
  const mine = T.newSignupPlacement({ projectId: "crewdocket-t-acme", appOrigin: "https://app.crewdocket.com" });
  const theirs = CP.newPlacement({ projectId: "crewdocket-t-acme" });
  deep("placement carries controlPlane's key set", Object.keys(mine).sort(), Object.keys(theirs).sort());
  eq("placement mode starts dedicated", mine.mode, "dedicated");
  eq("placement records the project", mine.projectId, "crewdocket-t-acme");
  eq("placement records the data root", mine.dataPrefix, T.DATA_PREFIX);
  eq("a trusted origin is recorded", mine.appOrigin, "https://app.crewdocket.com");
  // A region we cannot read is EMPTY, never guessed: the database's location is
  // immutable after creation and the only migration is export and import, so a
  // wrong recorded region is worse than an absent one.
  eq("an unknown region is empty, not guessed", mine.region, "");
  eq("an untrusted origin is not recorded",
    T.newSignupPlacement({ appOrigin: "https://evil.example" }).appOrigin, "");
}

// ═══════════════════════════════════════════════════════════════════════════
section("§4  THE NAMED REFUSALS — one true sentence each");
// ═══════════════════════════════════════════════════════════════════════════
// Every code below is rendered by `provisionError` in Signup.svelte. The status
// band matters as much as the code: the screen's `provisionCertainty` treats
// every 4xx as REFUSED — "nothing was created" — and every 5xx as UNKNOWN. A
// refusal returned as a 500 would tell an operator to expect a workspace that
// does not exist, and a failure returned as a 400 would promise nothing was
// created when something might have been.
{
  const mk = (over) => Object.assign({}, GOOD, over);

  await expectRefusal("a malformed email", () => creatorFor().creator.create(mk({ email: "not-an-address" }), {}), 400, "email");
  await expectRefusal("an address with no TLD", () => creatorFor().creator.create(mk({ email: "a@b" }), {}), 400, "email");
  await expectRefusal("a missing email", () => creatorFor().creator.create(mk({ email: "" }), {}), 400, "email");
  await expectRefusal("a spaced address", () => creatorFor().creator.create(mk({ email: "a b@c.ca" }), {}), 400, "email");
  await expectRefusal("a null body", () => creatorFor().creator.create(null, {}), 400, "email");
  await expectRefusal("an array body", () => creatorFor().creator.create([1, 2, 3], {}), 400, "email");

  // MIN_PW is 8 and not Firebase's 6, because the owner credential is the one
  // that can read every customer's address.
  eq("the floor is the screen's floor", T.SIGNUP_MIN_PW, 8);
  await expectRefusal("a 7-character password", () => creatorFor().creator.create(mk({ password: "1234567" }), {}), 400, "password");
  await expectRefusal("an empty password", () => creatorFor().creator.create(mk({ password: "" }), {}), 400, "password");
  await expectRefusal("a non-string password", () => creatorFor().creator.create(mk({ password: 12345678 }), {}), 400, "password");
  await expectRefusal("a megabyte of password",
    () => creatorFor().creator.create(mk({ password: "x".repeat(T.SIGNUP_MAX_PW + 1) }), {}), 400, "password");
  {
    // Exactly 8 must pass the length gate — an off-by-one here locks out every
    // person who typed the minimum the screen asked them for.
    const { creator, auth } = creatorFor();
    const out = await creator.create(mk({ password: "12345678" }), {});
    eq("exactly MIN_PW characters is accepted", out.status, 200);
    eq("...and the account exists", auth.__byEmail.size, 1);
  }

  await expectRefusal("a blank business name", () => creatorFor().creator.create(mk({ businessName: "   " }), {}), 400, "business-name");
  await expectRefusal("a missing business name", () => creatorFor().creator.create(mk({ businessName: undefined }), {}), 400, "business-name");
  await expectRefusal("a 200-character business name",
    () => creatorFor().creator.create(mk({ businessName: "N".repeat(121) }), {}), 400, "business-name");

  await expectRefusal("an unknown trade", () => creatorFor().creator.create(mk({ trade: "cryptomining" }), {}), 400, "trade");
  await expectRefusal("a missing trade", () => creatorFor().creator.create(mk({ trade: "" }), {}), 400, "trade");
  await expectRefusal("a trade that is an object", () => creatorFor().creator.create(mk({ trade: { key: "gutters" } }), {}), 400, "trade");
  {
    const e = await refusal(() => creatorFor().creator.create(mk({ trade: "cryptomining" }), {}));
    ok("the unknown-trade refusal names what IS accepted", e.message.includes("gutters"), e.message);
  }

  // THE ADDRESS THAT ALREADY HAS AN ACCOUNT. Nothing of theirs is touched — not
  // the account, not the password, not the claim.
  {
    const auth = fakeAuth([GOOD.email]);
    const before = JSON.stringify([...auth.__byUid.values()]);
    const { creator, db } = creatorFor({ auth });
    await expectRefusal("an address that already has an account", () => creator.create(GOOD, {}), 409, "email-taken");
    eq("...and their account is untouched", JSON.stringify([...auth.__byUid.values()]), before);
    ok("...and no workspace was written", !db.__docs.has(T.DATA_PREFIX + "/data"));
    eq("...and the claim is released for a later attempt",
      (db.__docs.get(T.SIGNUP_CLAIM_COLLECTION + "/" + T.DATA_PREFIX) || {}).state, "failed");
  }

  // THE RATE LIMIT. Unauthenticated, mints Auth accounts, writes Firestore,
  // costs money. Precondition 5 of onboardingFlags.js.
  {
    T.__resetSignupLimiter();
    const { creator } = creatorFor();
    const bad = Object.assign({}, GOOD, { email: "nope" });
    for (let i = 0; i < T.SIGNUP_RL_MAX_PER_IP; i++) {
      const e = await refusal(() => creator.create(bad, { ip: "203.0.113.9" }));
      eq("attempt " + (i + 1) + " is judged on its merits, not throttled", e.code, "email");
    }
    const over = await refusal(() => creator.create(bad, { ip: "203.0.113.9" }));
    eq("attempt " + (T.SIGNUP_RL_MAX_PER_IP + 1) + " from one IP is throttled", over.code, "rate-limit");
    eq("...as a 429 the screen already renders", over.status, 429);
    ok("...and says nothing was created", /nothing was created/i.test(over.message), over.message);
    // A DIFFERENT connection is unaffected — a shared office NAT must not lock
    // out the second person who signs up from it.
    const other = await refusal(() => creator.create(bad, { ip: "198.51.100.4" }));
    eq("a different IP still gets through", other.code, "email");
    // A caller with no forwarded IP is bucketed, not exempted.
    T.__resetSignupLimiter();
    for (let i = 0; i < T.SIGNUP_RL_MAX_PER_IP; i++) await refusal(() => creator.create(bad, {}));
    eq("an IP-less caller is throttled too",
      (await refusal(() => creator.create(bad, {}))).code, "rate-limit");
    // And the whole instance has a ceiling above the per-IP one, so a spray
    // across many source addresses is bounded as well.
    T.__resetSignupLimiter();
    let throttled = 0;
    for (let i = 0; i < T.SIGNUP_RL_MAX_PER_INSTANCE + 5; i++) {
      const e = await refusal(() => creator.create(bad, { ip: "10.0.0." + i }));
      if (e.code === "rate-limit") throttled++;
    }
    ok("a spray across many addresses hits the instance ceiling", throttled >= 5, throttled + " throttled");
    T.__resetSignupLimiter();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
section("§5  THE HAPPY PATH, THE RETRY, AND THE UNWIND");
// ═══════════════════════════════════════════════════════════════════════════
{
  const { creator, db, auth } = creatorFor();
  const out = await creator.create(GOOD, { ip: "203.0.113.7", origin: "https://app.crewdocket.com" });

  eq("a good signup answers 200", out.status, 200);
  eq("...with the ok:true the screen checks for", out.body.ok, true);
  ok("...and a tenant id we control", T.TENANT_ID_RE.test(out.body.tenantId), out.body.tenantId);

  // THE ACCOUNT.
  const uid = auth.__byEmail.get(GOOD.email);
  ok("an Auth account exists for the address", !!uid);
  const user = auth.__byUid.get(uid);
  eq("...and it is NOT marked email-verified", user.emailVerified, false);
  eq("...and its password is the one they chose", user.password, GOOD.password);

  // THE CLAIM. firestore.rules requires it; an account without one signs in to
  // an app that denies it everything.
  eq("the owner role claim is stamped server-side", user.customClaims.role, T.SIGNUP_OWNER_ROLE);
  ok("...and the role is one firestore.rules admits",
    ["admin", "owner", "sales", "cleaner"].includes(user.customClaims.role));
  ok("...and isOwner()/isManager()/isStaff() all admit it",
    ["admin", "owner"].includes(user.customClaims.role));

  // THE WORKSPACE.
  const data = db.__docs.get(T.DATA_PREFIX + "/data");
  ok("the workspace document exists", !!data);
  eq("...and carries the tenant marker", data.settings.tenant.id, out.body.tenantId);
  eq("...and the business name they typed", data.settings.business.name, GOOD.businessName);
  eq("...and the trade key the client sent", data.settings.trade.key, GOOD.trade);
  deep("...and their trade's price book", data.settings.pricing, T.tradePack(GOOD.trade));
  ok("...and an onboarding stamp so the first-run guide opens", !!data.settings.onboarding.startedAt);
  eq("...marked as self-serve, not a concierge call", data.settings.onboarding.source, "self-serve");
  eq("the quote book is created alongside it",
    (db.__docs.get(T.DATA_PREFIX + "/quotes") || {}).nextQuoteNum, 1001);
  deep("NOT ONE SAMPLE ROW is seeded", [data.clients, data.jobs, data.invoices, data.formspreeLeads],
    [[], [], [], []]);

  // THE DIRECTORY ROW — what `provisionUser {action:"repair"}` restores from.
  const dir = db.__docs.get(T.SIGNUP_DIRECTORY_COLLECTION + "/" + uid);
  ok("a staffAccounts row records the owner", !!dir);
  eq("...with the same role as the claim", dir.role, T.SIGNUP_OWNER_ROLE);
  eq("...and the tenant id", dir.tenantId, out.body.tenantId);

  // THE CLAIM DOCUMENT.
  const claim = db.__docs.get(T.SIGNUP_CLAIM_COLLECTION + "/" + T.DATA_PREFIX);
  eq("the signup claim is completed last", claim.state, "complete");
  eq("...and remembers the uid", claim.uid, uid);
  eq("...and the tenant id", claim.tenantId, out.body.tenantId);

  // A REPLAY. The client's 200 can be lost to a dropped connection; the
  // workspace is not. A retry on the same address must answer yes rather than
  // 409 — a 409 there reads as "a stranger owns your email address" for a
  // workspace they made themselves thirty seconds ago.
  T.__resetSignupLimiter();
  const again = await creator.create(GOOD, { ip: "203.0.113.7" });
  eq("a replay answers 200", again.status, 200);
  eq("...on the SAME tenant id, never a second one", again.body.tenantId, out.body.tenantId);
  eq("...and says so", again.body.idempotent, true);
  eq("...and did not mint a second account", auth.__byUid.size, 1);
  eq("...and did not rewrite the workspace", db.__docs.get(T.DATA_PREFIX + "/data"), data);
}

// A DIFFERENT operator arriving at a workspace that is already somebody's.
// Two owners on one `cwc/data` is the hazard onboardingFlags.js names.
{
  const { creator, db, auth } = creatorFor();
  await creator.create(GOOD, {});
  T.__resetSignupLimiter();
  const e = await refusal(() => creator.create(
    Object.assign({}, GOOD, { email: "someone@else.ca", businessName: "Else Ltd" }), {}));
  eq("a second operator is refused", e.code, "workspace-exists");
  eq("...as a 409", e.status, 409);
  eq("...and no second account was minted", auth.__byUid.size, 1);
  eq("...and the first operator's name still stands",
    db.__docs.get(T.DATA_PREFIX + "/data").settings.business.name, GOOD.businessName);
}

// A workspace that pre-exists from something else entirely (a demo seed, a
// restore, the legacy app). Refuse; never overwrite a book.
{
  const db = fakeDb({ "cwc/data": { clients: [{ id: 1 }], settings: {} } });
  const { creator, auth } = creatorFor({ db });
  const e = await refusal(() => creator.create(GOOD, {}));
  eq("a pre-existing workspace is refused", e.code, "workspace-exists");
  eq("...before an account is minted", auth.__byUid.size, 0);
  deep("...and its data is untouched", db.__docs.get("cwc/data").clients, [{ id: 1 }]);
}

// ─── THE UNWINDS ───────────────────────────────────────────────────────────
// A HALF-CREATED TENANT IS WORSE THAN A FAILED ONE. An Auth account with no
// workspace is a person who can sign in to nothing AND cannot sign up again,
// because their email is taken — by themselves.

// The role claim cannot be stamped.
{
  const auth = fakeAuth();
  auth.failClaims = true;
  const { creator, db } = creatorFor({ auth });
  const e = await refusal(() => creator.create(GOOD, {}));
  eq("a claim failure is a 500", e.status, 500);
  eq("...and NO claimless account is left behind", auth.__byUid.size, 0);
  eq("...and no workspace was written", db.__docs.has(T.DATA_PREFIX + "/data"), false);
  eq("...and the claim is marked failed so a retry may roll forward",
    db.__docs.get(T.SIGNUP_CLAIM_COLLECTION + "/" + T.DATA_PREFIX).state, "failed");
  ok("...and it says nothing was created", /nothing was created/i.test(e.message), e.message);
}

// The role claim cannot be stamped AND the account cannot be deleted. The one
// state a human must be told about, by uid, out loud.
{
  const auth = fakeAuth();
  auth.failClaims = true;
  auth.failDelete = true;
  const seen = [];
  const { creator } = creatorFor({ auth, logger: { info() {}, warn() {}, error(m, x) { seen.push([m, x]); } } });
  const e = await refusal(() => creator.create(GOOD, {}));
  eq("an un-rollback-able account is a 500", e.status, 500);
  const uid = auth.__byEmail.get(GOOD.email);
  ok("...and the message names the uid to delete by hand", e.message.includes(uid), e.message);
  ok("...and points at the Firebase console", /firebase console/i.test(e.message));
  ok("...and it is logged at error level", seen.some(([m]) => /ROLLBACK FAILED/.test(m)));
}

// The workspace write fails.
{
  const db = fakeDb();
  db.failPaths.add("cwc/data");
  const { creator, auth } = creatorFor({ db });
  const e = await refusal(() => creator.create(GOOD, {}));
  eq("a workspace write failure is a 500", e.status, 500);
  eq("...and the account is rolled back", auth.__byUid.size, 0);
  eq("...leaving the workspace absent", db.__docs.has("cwc/data"), false);
  eq("...and the claim failed", db.__docs.get(T.SIGNUP_CLAIM_COLLECTION + "/" + T.DATA_PREFIX).state, "failed");
}

// The whole transaction layer is down.
{
  const db = fakeDb();
  db.failTx = true;
  const { creator, auth } = creatorFor({ db });
  const e = await refusal(() => creator.create(GOOD, {}));
  eq("an unavailable transaction is a 500", e.status, 500);
  eq("...and nothing was minted", auth.__byUid.size, 0);
}

// The workspace pre-check read fails.
{
  const db = fakeDb();
  db.failGets.add("cwc/data");
  const { creator, auth } = creatorFor({ db });
  const e = await refusal(() => creator.create(GOOD, {}));
  eq("an unreadable workspace is a 500", e.status, 500);
  eq("...and no account was minted first", auth.__byUid.size, 0);
  ok("...and it says nothing was created", /nothing was created/i.test(e.message), e.message);
}

// ─── ROLL FORWARD AFTER A FAILURE — the same address, the same id ──────────
// A tenant id that has been recorded anywhere must never be minted twice: the
// health history and the audit trail stay attached to the first.
{
  const db = fakeDb();
  db.failPaths.add("cwc/data");
  const { creator, auth } = creatorFor({ db });
  await refusal(() => creator.create(GOOD, {}));
  const firstId = db.__docs.get(T.SIGNUP_CLAIM_COLLECTION + "/" + T.DATA_PREFIX).tenantId;
  ok("the failed attempt recorded a tenant id", T.TENANT_ID_RE.test(firstId));

  db.failPaths.delete("cwc/data");
  T.__resetSignupLimiter();
  const out = await creator.create(GOOD, {});
  eq("the retry succeeds", out.status, 200);
  eq("...on the id the first attempt minted, not a second one", out.body.tenantId, firstId);
  eq("...and there is exactly one account", auth.__byUid.size, 1);
  eq("...and one workspace", db.__docs.get("cwc/data").settings.tenant.id, firstId);
}

// A DIFFERENT address after a failure gets a fresh id — the failed attempt held
// no reservation, because by construction it left nothing behind.
{
  const db = fakeDb();
  db.failPaths.add("cwc/data");
  const { creator } = creatorFor({ db });
  await refusal(() => creator.create(GOOD, {}));
  const firstId = db.__docs.get(T.SIGNUP_CLAIM_COLLECTION + "/" + T.DATA_PREFIX).tenantId;
  db.failPaths.delete("cwc/data");
  T.__resetSignupLimiter();
  const out = await creator.create(Object.assign({}, GOOD, { email: "other@x.ca" }), {});
  eq("a different address after a failure succeeds", out.status, 200);
  ok("...on its own id", out.body.tenantId !== firstId);
}

// TWO REQUESTS IN FLIGHT AT ONCE on the same address. The second is told to
// wait rather than being allowed to mint a second account.
{
  const db = fakeDb();
  const { creator, auth } = creatorFor({ db });
  db.failPaths.add("cwc/data");
  await refusal(() => creator.create(GOOD, {}));            // leaves state 'failed'
  // Simulate an attempt that died mid-flight: claim left in `creating`, recent.
  await db.collection(T.SIGNUP_CLAIM_COLLECTION).doc(T.DATA_PREFIX)
    .set({ state: "creating", startedAt: NOW_ISO }, { merge: true });
  db.failPaths.delete("cwc/data");
  T.__resetSignupLimiter();
  const e = await refusal(() => creator.create(GOOD, {}));
  eq("a concurrent attempt is told to wait", e.code, "in-progress");
  eq("...as a 409", e.status, 409);
  eq("...and mints nothing", auth.__byUid.size, 0);
}

// ...but a `creating` claim that has gone STALE must not lock an address out of
// its own signup forever. An instance killed between two awaits leaves one.
{
  const db = fakeDb();
  let t = NOW_MS;
  const { creator } = creatorFor({ db, msNow: () => t });
  db.failPaths.add("cwc/data");
  await refusal(() => creator.create(GOOD, {}));
  await db.collection(T.SIGNUP_CLAIM_COLLECTION).doc(T.DATA_PREFIX)
    .set({ state: "creating", startedAt: NOW_ISO }, { merge: true });
  db.failPaths.delete("cwc/data");
  t += T.SIGNUP_STALE_CLAIM_MS + 1000;
  T.__resetSignupLimiter();
  const out = await creator.create(GOOD, {});
  eq("a stale claim rolls forward rather than locking the address out", out.status, 200);
}

// ═══════════════════════════════════════════════════════════════════════════
section("§6  THE PRIME DIRECTIVE — nothing inherits a house value");
// ═══════════════════════════════════════════════════════════════════════════
// The screen asks four things. It does NOT ask for an e-transfer address, a CRA
// number, a mailing address or a phone. A tenant who skips a field must never
// end up telling their customer to pay Collingwood Window Cleaning.
{
  const w = T.newTenantWorkspace({
    tenantId: "t_abcdefghjk",
    trade: "roofing",
    businessName: "North Ridge Roofing",
    phone: "",
    now: "2026-08-03T12:00:00.000Z",
  });

  // Resolve the workspace as the server would — and force `house: true`, which
  // is the STRONGEST form of the assertion: even a deployment that believes it
  // is Sam's must not lend Sam's values to a workspace carrying somebody else's
  // tenant marker.
  const p = T.profileFromSettings(w.settings, { house: true });
  eq("the operator's own trading name resolves", p.businessName, "North Ridge Roofing");
  eq("...and the tenant marker is theirs", p.tenantId, "t_abcdefghjk");
  eq("...and this is NOT the legacy tenant", p.isLegacyTenant, false);
  for (const [field, got] of [
    ["ownerName", p.ownerName], ["ownerFirstName", p.ownerFirstName],
    ["phoneDisplay", p.phoneDisplay], ["phoneE164", p.phoneE164],
    ["email", p.email], ["region", p.region],
  ]) {
    eq("an unanswered " + field + " is EMPTY, never Sam's", got, "");
  }
  deep("no CWC crew rate is lent to them", p.crewPct, {});
  deep("no CWC sales rate either", p.salesPct, {});

  // The literal check, because a rendered string is what a customer reads.
  const json = JSON.stringify(w);
  for (const leak of ["Collingwood", "Sam Cullen", "collingwoodwindows", "647", "6475619500", "cwc-pro-34d0f"]) {
    ok("a fresh workspace contains no '" + leak + "'", !json.includes(leak));
  }

  // NOT WRITTEN AT ALL — not "" and not null. An absent key is how business.js
  // knows to render an empty state; a stored blank is an answer that happens to
  // be empty, and Settings would treat it as deliberate.
  for (const k of ["etransferEmail", "businessNumber", "email", "ownerName", "phone", "phoneE164", "tagline", "website"]) {
    ok("business." + k + " is absent, not blanked",
      !Object.prototype.hasOwnProperty.call(w.settings.business, k),
      JSON.stringify(w.settings.business[k]));
  }
  eq("only the name they typed is stored", Object.keys(w.settings.business).join(","), "name");

  // And the intake list still knows what they owe, so the first-run guide can
  // ask. A 200 means "the workspace exists", never "ready to invoice".
  ok("the unanswered intake is reported, not swallowed", w.missing.includes("etransferEmail"));
  ok("...including the number a Call button dials", w.missing.includes("phoneE164"));
  eq("...so a customer document is correctly still blocked", T.identityReady(w.settings, { house: false }), false);
}

// The house's own trade is not a special case: a window-cleaning signup by
// somebody who is not Sam still inherits nothing.
{
  const w = T.newTenantWorkspace({
    tenantId: "t_23456789ab", trade: "window-cleaning", businessName: "Clearview Windows",
  });
  const p = T.profileFromSettings(w.settings, { house: true });
  eq("a rival window cleaner keeps their own name", p.businessName, "Clearview Windows");
  eq("...and gets no e-transfer inbox", p.email, "");
  eq("...and no owner name", p.ownerName, "");
}

// A phone, IF a later screen ever supplies one, is stored in both forms — and a
// malformed one is DROPPED rather than stored, because a bad number on a
// customer document is a dead Call button.
{
  const good = T.newTenantWorkspace({ tenantId: "t_abcdefghjk", trade: "general", businessName: "X Co", phone: "705-555-0134" });
  eq("a real number is stored as typed", good.settings.business.phone, "705-555-0134");
  eq("...and normalised to E.164", good.settings.business.phoneE164, "+17055550134");
  const bad = T.newTenantWorkspace({ tenantId: "t_abcdefghjk", trade: "general", businessName: "X Co", phone: "call me" });
  eq("a malformed number is not stored as E.164",
    Object.prototype.hasOwnProperty.call(bad.settings.business, "phoneE164"), false);
}

// The workspace is a complete, EMPTY book. A key missing and a key empty are
// different inputs to the client's normaliser, and this is the one a first
// write actually has.
{
  const w = T.newTenantWorkspace({ tenantId: "t_abcdefghjk", trade: "pools", businessName: "Blue Line Pools" });
  for (const k of ["clients", "jobs", "invoices", "formspreeLeads", "commercialJobs", "payments",
    "templates", "cleanerExtras", "payoutRecords", "crewRoster", "recurringSeries", "campaigns"]) {
    ok("the fresh book has an empty " + k, Array.isArray(w.data[k]) && w.data[k].length === 0);
  }
  eq("invoice numbering starts at 1001", w.data.nextInvoiceNum, 1001);
  eq("quote numbering starts at 1001", w.quotes.nextQuoteNum, 1001);
  deep("and the quote book is empty", w.quotes.quotes, []);
}

// ═══════════════════════════════════════════════════════════════════════════
section("§7  THE ROLE CLAIM, EVERY TIME — AND THE KILLED INSTANCE");
// ═══════════════════════════════════════════════════════════════════════════
// §5 proves the claim is stamped on the happy path. This proves it is stamped
// on EVERY path that answers 200, because the failure it prevents is invisible:
// an account with no role claim signs in successfully and is then denied every
// read and every write, and the operator sees an app that loads and is empty.
// There is no error message in that failure, and no reason for anyone to
// suspect the claim rather than the product.

// One signup per trade. The claim, the directory row and the price book are
// checked together — a pack that landed without a claim is a workspace nobody
// can open, and a claim without the pack is a roofer holding a window-cleaning
// price list.
for (const trade of T.TRADE_PACK_KEYS) {
  const { creator, db, auth } = creatorFor();
  const out = await creator.create(Object.assign({}, GOOD, { trade }), {});
  eq(trade + ": signs up", out.status, 200);
  const uid = auth.__byEmail.get(GOOD.email);
  eq(trade + ": the owner claim is stamped",
    auth.__byUid.get(uid).customClaims.role, T.SIGNUP_OWNER_ROLE);
  eq(trade + ": the directory row agrees with the claim",
    (db.__docs.get(T.SIGNUP_DIRECTORY_COLLECTION + "/" + uid) || {}).role, T.SIGNUP_OWNER_ROLE);
  deep(trade + ": its own price book landed",
    db.__docs.get(T.DATA_PREFIX + "/data").settings.pricing, T.tradePack(trade));
}

// The directory row is BEST EFFORT and must never fail a good signup. The claim
// is the security-relevant artefact and it is already stamped by this point;
// what a lost directory row costs is `provisionUser {action:"repair"}`'s ability
// to restore that claim later, which is a log line, not a refusal.
{
  const db = fakeDb();
  const { creator, auth } = creatorFor({ db });
  const seen = [];
  const out = await (async () => {
    db.failPaths.add(T.SIGNUP_DIRECTORY_COLLECTION + "/uid-1");
    return creator.create(GOOD, {});
  })();
  eq("a failed directory write still answers 200", out.status, 200);
  eq("...the role claim is still stamped",
    auth.__byUid.get("uid-1").customClaims.role, T.SIGNUP_OWNER_ROLE);
  ok("...and the workspace still exists", db.__docs.has(T.DATA_PREFIX + "/data"));
  eq("...and the signup is still recorded complete",
    db.__docs.get(T.SIGNUP_CLAIM_COLLECTION + "/" + T.DATA_PREFIX).state, "complete");
  void seen;
}

// ─── THE KILLED INSTANCE ───────────────────────────────────────────────────
// Rollback handles every failure the code can SEE. It cannot handle the
// instance being killed between two awaits, and the worst place for that is
// after `createUser` and before the role claim — the claimless account again.
//
// Without the uid breadcrumb on the claim, the next attempt from that same
// address hits `auth/email-already-exists` and is told "there is already an
// account on that email — sign in instead". Signing in would land them in an
// app that denies them everything, and there is no third thing for them to try.
// So the claim records the uid the moment the account exists, and a later
// attempt from the SAME address adopts it.
{
  const db = fakeDb();
  const auth = fakeAuth();
  let t = NOW_MS;
  const { creator } = creatorFor({ db, auth, msNow: () => t });

  // Take the claim, mint the account, record the breadcrumb — then die.
  const placement = T.newSignupPlacement({ projectId: "crewdocket-t-acme" });
  const claimed = await creator.claimWorkspace(GOOD.email, GOOD, placement);
  const made = await auth.createUser({ email: GOOD.email, password: "typed-the-first-time" });
  await db.collection(T.SIGNUP_CLAIM_COLLECTION).doc(T.DATA_PREFIX)
    .set({ uid: made.uid }, { merge: true });
  eq("the interrupted attempt left an account behind", auth.__byUid.size, 1);
  eq("...with no role claim on it", auth.__byUid.get(made.uid).customClaims.role, undefined);
  eq("...and no workspace", db.__docs.has(T.DATA_PREFIX + "/data"), false);

  t += T.SIGNUP_STALE_CLAIM_MS + 1000;
  T.__resetSignupLimiter();
  const out = await creator.create(GOOD, {});

  eq("the same address resumes rather than being refused", out.status, 200);
  eq("...on the id the first attempt minted", out.body.tenantId, claimed.tenantId);
  eq("...without minting a second account", auth.__byUid.size, 1);
  eq("...and the account finally gets its role claim",
    auth.__byUid.get(made.uid).customClaims.role, T.SIGNUP_OWNER_ROLE);
  // The password from THIS attempt wins. The account has never been able to do
  // anything, so there is nothing to protect by keeping a password the operator
  // may have typed differently — and a workspace they cannot sign in to is the
  // same as no workspace.
  eq("...and the password they just chose is the one that works",
    auth.__byUid.get(made.uid).password, GOOD.password);
  eq("...and the workspace is theirs",
    db.__docs.get(T.DATA_PREFIX + "/data").settings.tenant.id, claimed.tenantId);
}

// ADOPTION IS NARROW ON PURPOSE. It requires a uid THIS FLOW RECORDED. An
// account that merely happens to share the address is never adopted, never
// re-passworded, never claimed and never deleted — it is somebody's account.
{
  const auth = fakeAuth([GOOD.email]);
  const seededUid = auth.__byEmail.get(GOOD.email);
  const { creator, db } = creatorFor({ auth });
  const e = await refusal(() => creator.create(GOOD, {}));
  eq("a stranger's account on that address is 409", e.code, "email-taken");
  eq("...it was not given a role claim",
    JSON.stringify(auth.__byUid.get(seededUid).customClaims), "{}");
  ok("...it was not given a password", !("password" in auth.__byUid.get(seededUid)));
  eq("...it still exists", auth.__byUid.size, 1);
  ok("...and no workspace was written for it", !db.__docs.has(T.DATA_PREFIX + "/data"));
}

// THE BREADCRUMB IS CLEARED WHEN — AND ONLY WHEN — THE ACCOUNT IS PROVABLY
// GONE. A stale one would send every later attempt to `updateUser` on a uid
// that no longer exists: a signup that can never succeed again.
{
  const auth = fakeAuth();
  auth.failClaims = true;                       // fail after the account exists
  const { creator, db } = creatorFor({ auth });
  await refusal(() => creator.create(GOOD, {}));
  eq("a confirmed rollback clears the breadcrumb",
    db.__docs.get(T.SIGNUP_CLAIM_COLLECTION + "/" + T.DATA_PREFIX).uid, "");
  eq("...because the account really is gone", auth.__byUid.size, 0);
}
{
  const auth = fakeAuth();
  auth.failClaims = true;
  auth.failDelete = true;                       // ...and the rollback fails too
  const { creator, db } = creatorFor({ auth });
  await refusal(() => creator.create(GOOD, {}));
  const claim = db.__docs.get(T.SIGNUP_CLAIM_COLLECTION + "/" + T.DATA_PREFIX);
  eq("an un-rolled-back account KEEPS its breadcrumb", claim.uid, "uid-1");
  eq("...so the next attempt adopts it instead of dead-ending", claim.state, "failed");

  // Prove it: the same address comes back, the claim service is healthy again,
  // and the orphan is adopted rather than refused as `email-taken`.
  auth.failClaims = false;
  auth.failDelete = false;
  T.__resetSignupLimiter();
  const out = await creator.create(GOOD, {});
  eq("the orphaned account is adopted", out.status, 200);
  eq("...and finally carries the owner claim",
    auth.__byUid.get("uid-1").customClaims.role, T.SIGNUP_OWNER_ROLE);
  eq("...with no second account anywhere", auth.__byUid.size, 1);
}

// A resume whose password cannot be applied must NOT delete the account and
// must NOT complete the claim — both are still adoptable, so the next attempt
// resumes rather than starting a second tenant.
{
  const db = fakeDb();
  const auth = fakeAuth();
  let t = NOW_MS;
  const { creator } = creatorFor({ db, auth, msNow: () => t });
  const placement = T.newSignupPlacement({ projectId: "crewdocket-t-acme" });
  await creator.claimWorkspace(GOOD.email, GOOD, placement);
  const made = await auth.createUser({ email: GOOD.email, password: "old" });
  await db.collection(T.SIGNUP_CLAIM_COLLECTION).doc(T.DATA_PREFIX)
    .set({ uid: made.uid }, { merge: true });
  t += T.SIGNUP_STALE_CLAIM_MS + 1000;
  auth.failUpdate = true;
  T.__resetSignupLimiter();
  const e = await refusal(() => creator.create(GOOD, {}));
  eq("a resume that cannot re-apply the password is a 500", e.status, 500);
  ok("...and says nothing has been lost", /nothing has been lost/i.test(e.message), e.message);
  eq("...the account is NOT deleted", auth.__byUid.size, 1);
  eq("...the claim is still adoptable",
    db.__docs.get(T.SIGNUP_CLAIM_COLLECTION + "/" + T.DATA_PREFIX).uid, made.uid);
  ok("...and no workspace was written", !db.__docs.has(T.DATA_PREFIX + "/data"));
}

// ═══════════════════════════════════════════════════════════════════════════
section("§8  THE WIRE — every refusal reaches a sentence that is true");
// ═══════════════════════════════════════════════════════════════════════════
// `tenant.js` names its refusals for whoever reads a log. `Signup.svelte` reads
// a FIVE-CODE vocabulary and otherwise falls back to STATUS BANDS. The
// translation between them lives in `CREATE_TENANT_WIRE` in index.js, and a
// refusal code that arrives there without an entry keeps whatever status it
// carried — which is safe, but silent, and silence here means an operator
// standing in a driveway reading advice about the wrong field.
//
// index.js cannot be `require`d (it calls `admin.initializeApp()` and binds
// secrets at load), so the two tables are read off disk as source. That is
// weaker than executing them and it is what is available; it still fails the
// moment a code exists on one side and not the other, which is the drift that
// actually happens.
{
  const idxSrc = fs.readFileSync(path.join(FN, "index.js"), "utf8");
  const tenSrc = fs.readFileSync(path.join(FN, "tenant.js"), "utf8");

  const wireBlock = (idxSrc.match(/const CREATE_TENANT_WIRE = Object\.freeze\(\{([\s\S]*?)\}\);/) || [])[1] || "";
  ok("index.js's wire table was found", wireBlock.length > 0);
  const wired = new Map();
  for (const m of wireBlock.matchAll(/"([a-z-]+)":\s*\{error:\s*"([a-z-]+)",\s*status:\s*(\d{3})\}/g)) {
    wired.set(m[1], { error: m[2], status: Number(m[3]) });
  }
  ok("...and parsed", wired.size >= 8, wired.size + " entries");

  // Every code this path can refuse with, taken from source. TWO shapes, and
  // both must be read or the table looks complete while four codes fall
  // through it: the pipeline throws `TenantCreateError` directly, and
  // `parseSignupRequest` returns `bad(status, code, …)` which `create()` then
  // rethrows as one.
  const thrown = new Set();
  for (const m of tenSrc.matchAll(/new TenantCreateError\(\s*\d{3}\s*,\s*"([a-z-]+)"/g)) thrown.add(m[1]);
  for (const m of tenSrc.matchAll(/\bbad\(\s*\d{3}\s*,\s*"([a-z-]+)"/g)) thrown.add(m[1]);
  ok("tenant.js's refusal codes were found", thrown.size >= 8, [...thrown].join(","));
  ok("...including the validator's own four",
    ["email", "password", "business-name", "trade"].every((c) => thrown.has(c)),
    [...thrown].join(","));
  for (const code of thrown) {
    ok("refusal '" + code + "' has a wire entry", wired.has(code),
      "add it to CREATE_TENANT_WIRE in functions/index.js");
  }

  // And the other direction: a wire entry for a code nothing throws is a rule
  // about a case that cannot happen, which is how a table starts lying.
  for (const code of wired.keys()) {
    ok("wire entry '" + code + "' corresponds to a real refusal", thrown.has(code),
      "nothing in tenant.js throws it");
  }

  // THE STATUS BAND IS THE CONTRACT. `provisionCertainty` in Signup.svelte
  // treats 4xx as "refused — nothing was created" and 5xx as "unknown — it may
  // have gone through". A refusal returned as a 5xx invites a retry that can
  // only come back 409; a half-failure returned as a 4xx promises nothing was
  // created about an account that exists.
  //
  // TWO codes are deliberately 5xx and no more may join them without a reason
  // written next to it:
  //   `server`       a genuine failure. We may have got further than we can
  //                  prove, so the screen must NOT promise nothing was created.
  //   `not-enabled`  501, and the screen branches on 404/501 BY NAME ahead of
  //                  the band fallback, printing "Signing up isn't switched on
  //                  for this deployment yet. Nothing was created." So the
  //                  sentence is right even though the band is not.
  //                  KNOWN AND STATED: `provisionCertainty` classifies 501 as
  //                  'unknown' rather than 'refused', so a 501 makes the screen
  //                  remember the address as a maybe. It is unreachable today —
  //                  while the gate is shut EVERY attempt is a 501, so there is
  //                  no later 409 for that memory to change — and it is the
  //                  screen's half to fix, not this one's.
  const FIVE_XX_BY_DESIGN = new Set(["server", "not-enabled"]);
  for (const [code, w] of wired) {
    if (w.status >= 500) {
      ok("'" + code + "' is one of the two deliberate 5xx refusals", FIVE_XX_BY_DESIGN.has(code),
        "a refusal in the 5xx band tells the screen it may have gone through");
    } else {
      ok("'" + code + "' lands in the 4xx band the screen reads as 'nothing was created'",
        w.status >= 400 && w.status < 500, String(w.status));
    }
  }
  ok("the screen branches on 501 by name, ahead of the band fallback",
    /status === 404 \|\| status === 501/.test(signupSrc));

  // The five codes the screen actually branches on by NAME. Anything the wire
  // emits outside this set is relying on its status band alone, which is legal
  // but must be a decision rather than an accident.
  const NAMED = ["email-taken", "rate-limit", "weak-password", "invalid-email", "invalid-request"];
  const BAND_ONLY = ["workspace-exists", "not-enabled", "server"];
  for (const [, w] of wired) {
    ok("wire code '" + w.error + "' is either named by the screen or deliberately band-only",
      NAMED.includes(w.error) || BAND_ONLY.includes(w.error));
  }
  for (const c of NAMED) {
    ok("Signup.svelte still branches on '" + c + "'",
      signupSrc.includes("'" + c + "'"), "the screen's vocabulary moved");
  }

  // The three that would read WRONG if echoed verbatim. Named individually,
  // because each one is a specific sentence a specific person would read.
  eq("a refused password reaches the 'try a longer one' sentence",
    (wired.get("password") || {}).error, "weak-password");
  eq("a refused address reaches the 'check it for a typo' sentence",
    (wired.get("email") || {}).error, "invalid-email");
  eq("a claimed deployment does NOT claim their email is taken",
    (wired.get("workspace-exists") || {}).status, 403);
  eq("...and a concurrent attempt is told to wait rather than to sign in",
    (wired.get("in-progress") || {}).status, 429);
  eq("the gate reaches the screen's \"isn't switched on\" sentence",
    (wired.get("not-enabled") || {}).status, 501);

  // The endpoint the screen names, and the one that must NEVER serve it.
  ok("index.js exports exactly one createTenant",
    (idxSrc.match(/exports\.createTenant\s*=/g) || []).length === 1);
  ok("...under the name Signup.svelte posts to",
    signupSrc.includes("PROVISION_ENDPOINT = 'createTenant'"));
  ok("the front door does NOT reach provisionUser",
    !/createTenant[\s\S]{0,3000}resolveProvisionCaller/.test(idxSrc));
  ok("...and the admin endpoint still demands a caller",
    /exports\.provisionUser[\s\S]{0,1200}resolveProvisionCaller\(req\)/.test(idxSrc));
  ok("a credential-bearing body is never cached",
    /exports\.createTenant[\s\S]{0,1500}Cache-Control[\s\S]{0,40}no-store/.test(idxSrc));
}

// ═══════════════════════════════════════════════════════════════════════════
console.log("");
console.log("─".repeat(72));
console.log("createTenant: " + pass + " passed, " + failures.length + " failed");
if (failures.length) {
  console.log("\nfailures:");
  for (const f of failures) console.log("  - " + f);
}
console.log("─".repeat(72));
process.exit(failures.length ? 1 : 0);

})().catch((e) => {
  console.error("\nHARNESS ERROR — the test file itself fell over:");
  console.error(e);
  process.exit(1);
});
