/**
 * functions/auth.js — ACCOUNTS, ROLES, AND THE END OF THE SHARED PASSWORD.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT THIS REPLACES, AND WHY
 * ═══════════════════════════════════════════════════════════════════════════
 * Until this file existed, every account in the business was minted by
 * `exports.bootstrapUsers` in index.js, which looped a six-name array compiled
 * into the source and called:
 *
 *     function passwordFor(role) { return "cwc-2026"; }
 *
 * The argument was ignored. Six people — including the ADMIN — shared one
 * constant string, and that string is in this repository's git history. Three
 * consequences were true of the live business at the moment this file was
 * written, and all three are properties of the design, not of anyone's
 * behaviour:
 *
 *   1. A cleaner who left still holds full write on the invoice book, the
 *      payment ledger and the pay-rate map, because the credential he was
 *      given is the credential everyone still uses.
 *   2. No single person can be removed. Changing the password to lock one
 *      person out changes it for all six, on a workday, on phones.
 *   3. The owner's account is protected by the string a seasonal crew member
 *      types on a driveway.
 *
 * And `bootstrapUsers` itself was a full account-takeover primitive: it could
 * reset the admin password, and it was gated on `CWC_APP_SECRET` — the SAME
 * secret `formspreeLead` and `emailInbound` accept as a `?key=` URL parameter,
 * which puts it in Cloud Run request logs, in Formspree's stored webhook
 * config, and in every proxy in between.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE FOUR LAWS OF THIS MODULE
 * ═══════════════════════════════════════════════════════════════════════════
 * 1. ONE PERSON AT A TIME. Every operation names a single target. There is no
 *    operation that touches all accounts at once except `repair`, which only
 *    ever re-writes a role claim to the value already recorded for that user —
 *    it cannot change a password and cannot invent a role.
 *
 * 2. NO ACCOUNT WITHOUT A CLAIM. `firestore.rules` is being changed so that
 *    `isStaff()` requires `request.auth.token.role`. An account with no claim
 *    is therefore an account that can sign in and see nothing — the worst
 *    possible failure on a driveway. `create()` stamps the claim in the same
 *    call, and if the claim write fails it DELETES the user it just made
 *    rather than leaving a claimless account behind.
 *
 * 3. NEVER STRAND THE BUSINESS. Disabling, deleting or demoting the last
 *    active admin is refused. Being too strict locks Sam out of his own
 *    company; that is a worse outcome than the hole this file closes.
 *
 * 4. THE SECRET DOES NOT MINT ACCOUNTS. Authority to create a user, set a
 *    password or change a role comes from a verified Firebase ID token
 *    carrying an admin role claim — never from a shared string. A separate
 *    break-glass secret exists (see index.js `CWC_PROVISION_SECRET`) and it
 *    unlocks exactly two non-destructive actions: `adopt` (record the claims
 *    that already exist) and `repair` (re-stamp them). Neither can escalate
 *    anyone, because both only ever write a value that was already true.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY DEPENDENCIES ARE INJECTED
 * ═══════════════════════════════════════════════════════════════════════════
 * `makeProvisioner({auth, db, logger})` takes its Firebase handles as
 * arguments. Nothing here calls `admin.auth()` or `admin.firestore()` at
 * module scope. That is not ceremony: it is the only way the guards above can
 * be exercised by a test harness with a stubbed Auth and a stubbed Firestore,
 * and the last-admin guard is precisely the kind of logic that must be proven
 * before it runs against a live business rather than after.
 */

const crypto = require("crypto");

// ═══════════════════════════════════════════════════════════════════════════
// PART 1 — IDENTITY SHAPE
// ═══════════════════════════════════════════════════════════════════════════

// Crew do not have work email addresses. They sign in with a username, which
// the client expands to `<username>@cwc-pro.local` before calling Firebase.
// This suffix is therefore part of the LOGIN CONTRACT with
// `v2/src/lib/LoginScreen.svelte:96-101`, not an internal detail — changing it
// signs every crew phone out. It is exported so the login screen and this file
// cannot drift.
const EMAIL_SUFFIX = "@cwc-pro.local";

// The role vocabulary the app already speaks.
//   admin   — Sam. Full money visibility and control.
//   owner   — synonym for admin as far as functions/ai.js is concerned; kept
//             because `requireRole()` below accepts it by default and an
//             account carrying it must not be rejected here as "unknown role".
//   sales   — Ian. `canManage()` in store.svelte.js:226 treats this as a full
//             operator today; that is a KNOWN and separately-tracked issue
//             (rollout doc §7). This file does not change it.
//   cleaner — crew.
const ROLES = Object.freeze(["admin", "owner", "sales", "cleaner"]);
const ADMIN_ROLES = Object.freeze(["admin", "owner"]);

// Where the durable record of "who exists and what role they hold" lives.
//
// The role CLAIM is the thing the rules engine reads, but a claim is not a
// record: it lives inside Firebase Auth, it cannot be listed by role, and if
// it is ever dropped there is nothing left to restore it from. This collection
// is that something.
//
// IT MUST STAY UNREADABLE FROM ANY CLIENT. It is written only through the
// Admin SDK, which bypasses `firestore.rules` entirely, so the correct rules
// posture is to add NO match block for it at all and let the default-deny
// catch-all take it. If a `match /staffAccounts/{uid}` block ever appears in
// firestore.rules granting client write, a cleaner can write themselves
// `role: 'admin'` into the record that `repair` re-stamps from.
const DIRECTORY_COLLECTION = "staffAccounts";

// Where a forgotten-password shout lands. Same rules posture as above:
// server-write only. See `recordResetRequest`.
const RESET_REQUEST_COLLECTION = "passwordResetRequests";

/** Lower-case, trim, strip a pasted suffix. `"Duk "` and `"duk@cwc-pro.local"`
 *  are the same person; a crew member typing on a phone will produce both. */
function normalizeUsername(raw) {
  let s = String(raw == null ? "" : raw).trim().toLowerCase();
  if (s.endsWith(EMAIL_SUFFIX)) s = s.slice(0, -EMAIL_SUFFIX.length);
  return s;
}

// Deliberately narrow. This string becomes the local part of an email address
// and the id a human reads back over the phone; `+` and quoting games in a
// local part are legal in RFC 5321 and have no business here.
const USERNAME_RE = /^[a-z][a-z0-9._-]{1,29}$/;

/** @returns {boolean} */
function isValidUsername(raw) {
  return USERNAME_RE.test(normalizeUsername(raw));
}

/** `"duk"` → `"duk@cwc-pro.local"`. Mirrors LoginScreen's `normalizeEmail`. */
function emailForUsername(raw) {
  const u = normalizeUsername(raw);
  return u ? u + EMAIL_SUFFIX : "";
}

/** Inverse, for accounts that live on the local suffix. A real deliverable
 *  address (a future operator signing up with their own email) has no
 *  username and returns "" — callers must fall back to the directory. */
function usernameFromEmail(email) {
  const s = String(email == null ? "" : email).trim().toLowerCase();
  return s.endsWith(EMAIL_SUFFIX) ? s.slice(0, -EMAIL_SUFFIX.length) : "";
}

/** @returns {boolean} */
function isValidRole(r) {
  return ROLES.includes(String(r == null ? "" : r).trim().toLowerCase());
}

/** @returns {boolean} */
function isAdminRole(r) {
  return ADMIN_ROLES.includes(String(r == null ? "" : r).trim().toLowerCase());
}

// A real address, loosely. Used only to decide whether an explicitly-supplied
// email is deliverable (and therefore whether Firebase's own reset email will
// ever arrive); never used to validate the generated local address.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

/** @returns {boolean} true when Firebase's own password-reset email can
 *  actually be delivered to this account. `@cwc-pro.local` never can. */
function isDeliverableEmail(email) {
  const s = String(email == null ? "" : email).trim().toLowerCase();
  return !!s && !s.endsWith(EMAIL_SUFFIX) && EMAIL_RE.test(s);
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 2 — PASSWORDS
// ═══════════════════════════════════════════════════════════════════════════

// No `0/O`, no `1/l/I`. This string is read aloud down a phone line to someone
// standing beside a ladder, then typed on a phone keyboard. Ambiguity here is
// not a cosmetic concern — it is a support call and a locked-out crew member.
const PASSWORD_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // 31 chars

/**
 * A one-time credential. 12 characters from a 31-symbol alphabet is ~59 bits,
 * grouped `xxxx-xxxx-xxxx` because a human has to say it and another human has
 * to type it. `crypto.randomInt` (not `Math.random`, not `% alphabet.length`)
 * so the distribution is uniform and unpredictable.
 *
 * Well above Firebase's 6-character minimum, which is the bar `passwordFor()`
 * was written to clear and the only bar it cleared.
 */
function generatePassword(groups = 3, size = 4) {
  const out = [];
  for (let g = 0; g < groups; g++) {
    let chunk = "";
    for (let i = 0; i < size; i++) {
      chunk += PASSWORD_ALPHABET[crypto.randomInt(0, PASSWORD_ALPHABET.length)];
    }
    out.push(chunk);
  }
  return out.join("-");
}

// Firebase Auth's floor is 6. An admin may supply their own password (Sam will
// want a real one from his password manager); anything shorter is refused here
// rather than at Firebase, so the error is legible.
const MIN_PASSWORD_LEN = 10;
const MAX_PASSWORD_LEN = 200;

// ═══════════════════════════════════════════════════════════════════════════
// PART 3 — REQUEST VALIDATION (pure — no Firebase, no I/O)
// ═══════════════════════════════════════════════════════════════════════════

// Actions an admin ID token unlocks.
const ADMIN_ACTIONS = Object.freeze([
  "list", "create", "setPassword", "setRole",
  "disable", "enable", "delete", "resetLink", "adopt", "repair",
]);

// Actions the break-glass secret unlocks. BOTH are non-destructive by
// construction: `adopt` copies claims that already exist into the directory,
// `repair` copies the directory back onto the claims. Neither creates an
// account, neither sets a password, neither invents a role. That is what makes
// it safe to hold this capability behind a shared string when holding
// `bootstrapUsers` behind one was not.
const BREAKGLASS_ACTIONS = Object.freeze(["adopt", "repair"]);

/**
 * Parse and validate the request body. Pure: returns a plain result, throws
 * nothing, touches nothing. Every branch here is directly testable.
 *
 * @returns {{ok:true, action:string, username:string, role:string,
 *             displayName:string, email:string, password:string,
 *             revokeSessions:boolean}
 *          | {ok:false, status:number, error:string}}
 */
function parseProvisionRequest(body) {
  const b = (body && typeof body === "object" && !Array.isArray(body)) ? body : {};
  const action = String(b.action == null ? "" : b.action).trim();

  if (!action) return {ok: false, status: 400, error: "action is required"};
  if (!ADMIN_ACTIONS.includes(action)) {
    return {ok: false, status: 400, error: "unknown action"};
  }

  // Actions that operate on the whole roster take no target.
  const NO_TARGET = ["list", "adopt", "repair"];
  const username = normalizeUsername(b.username);

  if (!NO_TARGET.includes(action)) {
    if (!username) return {ok: false, status: 400, error: "username is required"};
    if (!isValidUsername(username)) {
      return {ok: false, status: 400, error: "username must be 2-30 chars, start with a letter, and contain only a-z 0-9 . _ -"};
    }
  }

  const role = String(b.role == null ? "" : b.role).trim().toLowerCase();
  if (action === "create" || action === "setRole") {
    if (!role) return {ok: false, status: 400, error: "role is required"};
    if (!isValidRole(role)) {
      return {ok: false, status: 400, error: "role must be one of: " + ROLES.join(", ")};
    }
  }

  const password = b.password == null ? "" : String(b.password);
  if (password) {
    if (action !== "create" && action !== "setPassword") {
      return {ok: false, status: 400, error: "password is only accepted by create and setPassword"};
    }
    if (password.length < MIN_PASSWORD_LEN) {
      return {ok: false, status: 400, error: "password must be at least " + MIN_PASSWORD_LEN + " characters"};
    }
    if (password.length > MAX_PASSWORD_LEN) {
      return {ok: false, status: 400, error: "password is too long"};
    }
  }

  // An explicit deliverable email is how a FUTURE account gets a working
  // "forgot password" email from Firebase itself. Existing crew keep the local
  // suffix — changing their address would break username sign-in, which is a
  // client-side contract this file must not break unilaterally.
  const email = String(b.email == null ? "" : b.email).trim().toLowerCase();
  if (email) {
    if (action !== "create") {
      return {ok: false, status: 400, error: "email is only accepted by create"};
    }
    if (!EMAIL_RE.test(email)) {
      return {ok: false, status: 400, error: "email is not a valid address"};
    }
  }

  const displayName = String(b.displayName == null ? "" : b.displayName).trim().slice(0, 60);

  return {
    ok: true,
    action,
    username,
    role,
    displayName,
    email,
    password,
    // Opt-in, and OFF by default, because it is the one flag in this file that
    // can end a session mid-shift. See `setPassword` below.
    revokeSessions: b.revokeSessions === true || b.revokeSessions === "1",
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 4 — RATE LIMITING (per warm instance)
// ═══════════════════════════════════════════════════════════════════════════
//
// Honest about what it is: Cloud Run runs several instances, so this is a
// speed bump per instance, not a global quota. That is enough for its job —
// stopping an unauthenticated reset endpoint from being used as a write
// amplifier — and it costs nothing.

const _buckets = new Map();
const RESET_WINDOW_MS = 10 * 60 * 1000;
const RESET_MAX_PER_IP = 5;

/** @returns {boolean} true when the caller is OVER the limit. */
function overLimit(key, max, windowMs = RESET_WINDOW_MS, now = Date.now()) {
  const k = String(key || "unknown");
  const hits = _buckets.get(k) || [];
  while (hits.length && now - hits[0] > windowMs) hits.shift();
  if (hits.length >= max) { _buckets.set(k, hits); return true; }
  hits.push(now);
  _buckets.set(k, hits);
  // Opportunistic sweep so a long-lived instance cannot grow this map without
  // bound off a stream of unique source addresses.
  if (_buckets.size > 500) {
    for (const [kk, vv] of _buckets) {
      if (!vv.length || now - vv[vv.length - 1] > windowMs) _buckets.delete(kk);
    }
  }
  return false;
}

/** Test seam. */
function __resetLimiter() { _buckets.clear(); }

// ═══════════════════════════════════════════════════════════════════════════
// PART 5 — THE PROVISIONER
// ═══════════════════════════════════════════════════════════════════════════

/** Thrown by every operation below. `status` reaches the HTTP layer verbatim. */
class ProvisionError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "ProvisionError";
    this.status = status;
  }
}

/**
 * @param {{auth:object, db:object, logger?:object, now?:Function}} deps
 *   `auth` — an object shaped like `admin.auth()`.
 *   `db`   — an object shaped like `admin.firestore()`.
 * @returns {object} the operations, each `async` and each throwing
 *   ProvisionError on refusal.
 */
function makeProvisioner({auth, db, logger, now}) {
  const log = logger || {info() {}, warn() {}, error() {}};
  const clock = typeof now === "function" ? now : () => new Date().toISOString();

  // ── directory ──────────────────────────────────────────────────────────
  function dirRef(uid) { return db.collection(DIRECTORY_COLLECTION).doc(String(uid)); }

  async function writeDirectory(uid, patch) {
    // Best effort. The CLAIM is the security-relevant artefact and it is
    // already written by the time we get here; a directory failure must not
    // roll back a successful provision, it must be loud.
    try {
      await dirRef(uid).set({...patch, uid: String(uid), updatedAt: clock()}, {merge: true});
      return true;
    } catch (e) {
      log.error("provision: directory write failed", {uid, error: e && e.message});
      return false;
    }
  }

  async function readDirectory() {
    const snap = await db.collection(DIRECTORY_COLLECTION).get();
    const out = [];
    snap.forEach((d) => {
      const v = d.data() || {};
      out.push({...v, uid: v.uid || d.id});
    });
    return out;
  }

  // ── auth reads ─────────────────────────────────────────────────────────

  /** Every Firebase Auth user, paged. Six today; the loop is for correctness,
   *  not for scale. */
  async function listAllUsers() {
    const out = [];
    let pageToken;
    do {
      const page = await auth.listUsers(1000, pageToken);
      for (const u of (page.users || [])) out.push(u);
      pageToken = page.pageToken || undefined;
    } while (pageToken);
    return out;
  }

  function roleOf(user) {
    return String((user && user.customClaims && user.customClaims.role) || "").toLowerCase();
  }

  /**
   * LAW 3. How many accounts can still administer this business?
   *
   * Counted from Firebase Auth and the live claims — NOT from the directory —
   * because the claim is what the rules engine will actually consult. A
   * directory that says "Sam is admin" while the claim is missing must not be
   * allowed to authorise removing the one account that still works.
   */
  async function activeAdminUids() {
    const users = await listAllUsers();
    return users.filter((u) => !u.disabled && isAdminRole(roleOf(u))).map((u) => u.uid);
  }

  async function assertNotLastAdmin(targetUid, whatFor) {
    const admins = await activeAdminUids();
    if (!admins.includes(String(targetUid))) return;      // not an admin — nothing to protect
    if (admins.length > 1) return;                        // someone else can still get in
    throw new ProvisionError(
      409,
      "Refused: this is the only active admin account. " + whatFor +
      " it would leave the business with no way in. Promote another account to admin first."
    );
  }

  /** Resolve a username to a live Auth user, or throw 404. */
  async function getByUsername(username) {
    const email = emailForUsername(username);
    try {
      return await auth.getUserByEmail(email);
    } catch (e) {
      if (e && e.code === "auth/user-not-found") {
        // Fall back to the directory: an account created with a REAL
        // deliverable email still has a username, and it lives here.
        try {
          const rows = await readDirectory();
          const hit = rows.find((r) => normalizeUsername(r.username) === normalizeUsername(username));
          if (hit && hit.uid) return await auth.getUser(String(hit.uid));
        } catch (e2) { /* fall through to 404 */ }
        throw new ProvisionError(404, "No account for username '" + username + "'");
      }
      throw e;
    }
  }

  // ── operations ─────────────────────────────────────────────────────────

  /**
   * Who exists, what role each holds, and whether the claim and the directory
   * AGREE. The disagreement column is the point: a claim that has silently
   * dropped is invisible until someone signs in and sees an empty app, and
   * this is the only place it can be seen before that happens.
   *
   * Never returns a password. There is no operation in this file that can read
   * one back — Firebase does not store them recoverably and neither do we.
   */
  async function list() {
    const [users, dir] = await Promise.all([listAllUsers(), readDirectory().catch(() => [])]);
    const byUid = new Map(dir.map((r) => [String(r.uid), r]));
    const rows = users.map((u) => {
      const claimRole = roleOf(u);
      const rec = byUid.get(String(u.uid)) || null;
      const recordedRole = String((rec && rec.role) || "").toLowerCase();
      return {
        uid: u.uid,
        username: usernameFromEmail(u.email) || (rec && rec.username) || "",
        email: u.email || "",
        displayName: u.displayName || "",
        disabled: !!u.disabled,
        claimRole,
        recordedRole,
        // The three states worth acting on, named so a UI does not have to
        // re-derive them and get it subtly different.
        claimMissing: !claimRole,
        claimMismatch: !!(recordedRole && claimRole && recordedRole !== claimRole),
        undirected: !rec,
        canSelfResetByEmail: isDeliverableEmail(u.email),
        lastSignInAt: (u.metadata && (u.metadata.lastSignInTime || u.metadata.lastRefreshTime)) || "",
        createdAt: (u.metadata && u.metadata.creationTime) || "",
      };
    });
    rows.sort((a, b) => String(a.username || a.email).localeCompare(String(b.username || b.email)));
    return {users: rows, activeAdmins: rows.filter((r) => !r.disabled && isAdminRole(r.claimRole)).length};
  }

  /**
   * LAW 2 lives here. Create the account, stamp the claim, and if the claim
   * cannot be stamped, DELETE the account we just made.
   *
   * The alternative — leaving a user with no role claim — produces exactly the
   * failure this whole wave exists to prevent: someone signs in successfully
   * on a driveway and every read is denied, with no error a crew member can
   * act on and no trace an admin will notice.
   */
  async function create({username, role, displayName, email, password}, actor) {
    const addr = email || emailForUsername(username);
    // Refuse a duplicate explicitly rather than letting Firebase's
    // `auth/email-already-exists` surface as a 500.
    let exists = null;
    try { exists = await auth.getUserByEmail(addr); } catch (e) {
      if (!(e && e.code === "auth/user-not-found")) throw e;
    }
    if (exists) throw new ProvisionError(409, "An account already exists for " + addr);

    const pw = password || generatePassword();
    const created = await auth.createUser({
      email: addr,
      password: pw,
      displayName: displayName || username,
      // Local-suffix addresses are not deliverable, so there is nothing to
      // verify and a false `emailVerified` on a real address would be a lie.
      emailVerified: !isDeliverableEmail(addr),
    });

    try {
      await auth.setCustomUserClaims(created.uid, {role});
    } catch (e) {
      // ROLLBACK. Better no account than a claimless one.
      try { await auth.deleteUser(created.uid); } catch (e2) {
        log.error("provision: claim failed AND rollback failed — claimless account exists", {
          uid: created.uid, error: e2 && e2.message,
        });
        throw new ProvisionError(500,
          "Account was created but its role could not be set, and it could not be removed. " +
          "Delete uid " + created.uid + " in the Firebase console before anyone signs in with it.");
      }
      throw new ProvisionError(500, "Could not set the role claim; the account was rolled back. Nothing changed.");
    }

    await writeDirectory(created.uid, {
      username: normalizeUsername(username),
      email: addr,
      role,
      displayName: displayName || username,
      disabled: false,
      createdAt: clock(),
      provisionedBy: actor || "",
    });

    log.warn("provision: account created", {username, role, by: actor || ""});
    return {
      uid: created.uid,
      username: normalizeUsername(username),
      email: addr,
      role,
      // The ONLY moment this value is ever visible. It is not stored, not
      // logged, and cannot be read back.
      password: pw,
      passwordWasGenerated: !password,
      deliverEmailReset: isDeliverableEmail(addr),
    };
  }

  /**
   * Set one person's password. Everyone else's is untouched — which is the
   * entire point of this wave, and the thing `bootstrapUsers?rotate=1` could
   * never do.
   *
   * SESSION IMPACT, stated because it decides WHEN this may be run:
   * `revokeSessions` is OFF by default. With it off, a phone that is already
   * signed in keeps working on its current ID token, and Firebase will refuse
   * the next refresh — so the practical effect is "signed out within the hour,
   * not instantly". With it on, the phone is signed out at its next request.
   * Turn it on for a departure. Leave it off for a routine reset mid-shift.
   */
  async function setPassword({username, password, revokeSessions}, actor) {
    const user = await getByUsername(username);
    const pw = password || generatePassword();
    await auth.updateUser(user.uid, {password: pw});
    if (revokeSessions) await auth.revokeRefreshTokens(user.uid);
    await writeDirectory(user.uid, {
      username: normalizeUsername(username),
      passwordSetAt: clock(),
      passwordSetBy: actor || "",
    });
    log.warn("provision: password set", {username, revokeSessions: !!revokeSessions, by: actor || ""});
    return {
      uid: user.uid,
      username: normalizeUsername(username),
      password: pw,
      passwordWasGenerated: !password,
      revokedSessions: !!revokeSessions,
      // Honest about the timing, so a UI can say it rather than guess.
      sessionNote: revokeSessions
        ? "Signed out on their next request."
        : "Existing session keeps working until its token expires (up to 1 hour).",
    };
  }

  /**
   * Change one person's role. Never touches their password — a promotion is
   * not a reason to reissue a credential, and a reissued credential is a phone
   * call.
   */
  async function setRole({username, role}, actor) {
    const user = await getByUsername(username);
    const current = roleOf(user);
    if (isAdminRole(current) && !isAdminRole(role)) {
      await assertNotLastAdmin(user.uid, "Demoting");
    }
    await auth.setCustomUserClaims(user.uid, {role});
    await writeDirectory(user.uid, {username: normalizeUsername(username), role, roleSetBy: actor || ""});
    log.warn("provision: role changed", {username, from: current, to: role, by: actor || ""});
    return {
      uid: user.uid,
      username: normalizeUsername(username),
      role,
      previousRole: current,
      // The single most confusing property of custom claims, said out loud.
      claimNote: "The new role reaches firestore.rules when their ID token next refreshes — " +
                 "up to 1 hour, or immediately if they sign out and back in.",
    };
  }

  /**
   * Disable is the REMOVAL primitive. A departed cleaner is disabled, not
   * deleted: their `sentBy` stamps on message history, their payout records
   * and their job rows all reference a uid, and deleting the account orphans
   * every one of them. Disabled means the credential stops working today and
   * the history stays legible.
   */
  async function setEnabled({username, enabled}, actor) {
    const user = await getByUsername(username);
    if (!enabled) await assertNotLastAdmin(user.uid, "Disabling");
    await auth.updateUser(user.uid, {disabled: !enabled});
    // Disabling without revoking leaves a live ID token valid for up to an
    // hour. For a departure that hour is the whole risk, so this one revokes
    // unconditionally — unlike setPassword, nobody disables an account and
    // hopes the session survives.
    if (!enabled) await auth.revokeRefreshTokens(user.uid);
    await writeDirectory(user.uid, {
      username: normalizeUsername(username),
      disabled: !enabled,
      disabledAt: enabled ? "" : clock(),
      disabledBy: enabled ? "" : (actor || ""),
    });
    log.warn("provision: account " + (enabled ? "enabled" : "disabled"), {username, by: actor || ""});
    return {uid: user.uid, username: normalizeUsername(username), disabled: !enabled};
  }

  /** Hard delete. Guarded, and deliberately the least convenient path. */
  async function remove({username}, actor, actorUid) {
    const user = await getByUsername(username);
    if (actorUid && String(user.uid) === String(actorUid)) {
      throw new ProvisionError(409, "Refused: you cannot delete the account you are signed in with.");
    }
    await assertNotLastAdmin(user.uid, "Deleting");
    await auth.deleteUser(user.uid);
    try { await dirRef(user.uid).delete(); } catch (e) {
      log.error("provision: directory delete failed", {uid: user.uid, error: e && e.message});
    }
    log.warn("provision: account deleted", {username, by: actor || ""});
    return {uid: user.uid, username: normalizeUsername(username), deleted: true};
  }

  /**
   * THE FORGOT-PASSWORD PATH FOR AN ACCOUNT WITH NO REAL EMAIL.
   *
   * `sendPasswordResetEmail` appears in zero files in this repository, and for
   * five of the six live accounts it could never have worked anyway: their
   * addresses end in `@cwc-pro.local`, a domain that does not exist and cannot
   * receive mail. Any design that reaches for "we'll email you a link" is
   * therefore wrong for this crew.
   *
   * `generatePasswordResetLink` does not send anything. It returns a URL
   * carrying a one-time `oobCode`, which the admin delivers OUT OF BAND — a
   * text message, read aloud, whatever. The crew member opens it, sets their
   * own password, and the admin never learns it. That is strictly better than
   * the admin choosing one and saying it down the phone.
   *
   * No `ActionCodeSettings` is passed on purpose: the default link points at
   * the project's own `authDomain` handler, which needs no console
   * configuration and no authorized-domain entry. A custom `continueUrl` would
   * need both, and would fail silently in the field if either were missed.
   */
  async function resetLink({username}, actor) {
    const user = await getByUsername(username);
    const link = await auth.generatePasswordResetLink(user.email);
    log.warn("provision: reset link issued", {username, by: actor || ""});
    return {
      uid: user.uid,
      username: normalizeUsername(username),
      email: user.email,
      link,
      deliverable: isDeliverableEmail(user.email),
      note: isDeliverableEmail(user.email)
        ? "This address is real, so they can also use the app's own 'forgot password' link."
        : "This address cannot receive mail. Send this link to them directly — it expires (Firebase default 1 hour) and can be used once.",
    };
  }

  /**
   * MIGRATION STEP ONE. Record what already exists.
   *
   * Walks Firebase Auth and writes a directory row for every account that
   * already carries a role claim, mirroring that claim exactly. It CANNOT
   * change a claim and CANNOT invent one — an account with no claim is
   * reported and skipped, never guessed at. Running it twice does nothing the
   * first run did not.
   *
   * This is what makes `repair` safe to expose to the break-glass secret: the
   * directory it repairs from can only ever contain claims that were already
   * true.
   */
  async function adopt() {
    const users = await listAllUsers();
    const adopted = [];
    const skipped = [];
    for (const u of users) {
      const role = roleOf(u);
      if (!role || !isValidRole(role)) {
        skipped.push({uid: u.uid, email: u.email || "", reason: role ? "unrecognised role '" + role + "'" : "no role claim"});
        continue;
      }
      const username = usernameFromEmail(u.email) || normalizeUsername(String(u.email || "").split("@")[0]);
      const wrote = await writeDirectory(u.uid, {
        username,
        email: u.email || "",
        role,
        displayName: u.displayName || "",
        disabled: !!u.disabled,
        adoptedAt: clock(),
      });
      adopted.push({uid: u.uid, username, role, recorded: wrote});
    }
    log.warn("provision: adopt ran", {adopted: adopted.length, skipped: skipped.length});
    return {adopted, skipped};
  }

  /**
   * MIGRATION STEP TWO, and the break-glass lever.
   *
   * Re-stamps each account's role claim from the directory. It writes the
   * value that is already recorded and nothing else — so the worst a leaked
   * break-glass secret achieves is setting six claims to the six values they
   * already hold.
   *
   * This is the action to run BEFORE the rules army's `isStaff()` change goes
   * live. Rules read `request.auth.token.role`; an account whose claim has
   * silently dropped is locked out the moment those rules land, and the
   * symptom on a phone is an app that loads and shows nothing.
   */
  async function repair() {
    const [rows, users] = await Promise.all([readDirectory(), listAllUsers()]);
    const byUid = new Map(users.map((u) => [String(u.uid), u]));
    const repaired = [];
    const unchanged = [];
    const missing = [];
    for (const r of rows) {
      const uid = String(r.uid || "");
      const role = String(r.role || "").toLowerCase();
      if (!uid || !isValidRole(role)) {
        missing.push({uid, reason: "directory row has no usable role"});
        continue;
      }
      const u = byUid.get(uid);
      if (!u) { missing.push({uid, username: r.username || "", reason: "no such Auth user"}); continue; }
      if (roleOf(u) === role) { unchanged.push({uid, username: r.username || "", role}); continue; }
      await auth.setCustomUserClaims(uid, {role});
      repaired.push({uid, username: r.username || "", from: roleOf(u), to: role});
    }
    log.warn("provision: repair ran", {repaired: repaired.length, unchanged: unchanged.length, missing: missing.length});
    return {
      repaired, unchanged, missing,
      note: "Claims reach firestore.rules when each ID token next refreshes (up to 1 hour). " +
            "Sign out and back in to force it.",
    };
  }

  return {
    list, create, setPassword, setRole, setEnabled, remove, resetLink, adopt, repair,
    // exposed for tests and for callers that want the guard without the action
    _internals: {activeAdminUids, getByUsername, readDirectory, writeDirectory, roleOf},
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 6 — THE UNAUTHENTICATED HALF OF "I FORGOT MY PASSWORD"
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Record that someone is locked out, WITHOUT telling the caller anything.
 *
 * The whole design constraint is that this endpoint is unauthenticated, so it
 * must not become a username oracle. It therefore behaves identically for a
 * real account and a made-up one: same status, same body, same timing class.
 * The only difference is invisible to the caller — a request row is filed for
 * an account that exists, and nothing is filed for one that does not (which
 * also stops the endpoint being used to write junk into Firestore).
 *
 * It sends nothing. It cannot: the Admin SDK has no mail transport, and five
 * of six crew addresses are undeliverable anyway. What it does is put the
 * shout somewhere the admin can see it, so the crew member's next move is
 * "wait for Sam" instead of "there is no path at all", which is the state
 * today.
 */
async function recordResetRequest({db, auth, logger}, {username, ip, userAgent}) {
  const log = logger || {info() {}, warn() {}, error() {}};
  const u = normalizeUsername(username);
  if (!u || !isValidUsername(u)) return {filed: false};

  let uid = "";
  try {
    const user = await auth.getUserByEmail(emailForUsername(u));
    uid = user.uid;
  } catch (e) {
    // Includes auth/user-not-found. Nothing is filed and the caller cannot
    // tell — that is the point.
    return {filed: false};
  }

  try {
    await db.collection(RESET_REQUEST_COLLECTION).add({
      uid,
      username: u,
      requestedAt: new Date().toISOString(),
      ip: String(ip || "").slice(0, 60),
      userAgent: String(userAgent || "").slice(0, 200),
      resolved: false,
    });
    log.warn("passwordResetRequest filed", {username: u});
    return {filed: true};
  } catch (e) {
    log.error("passwordResetRequest: write failed", {error: e && e.message});
    return {filed: false};
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// requireRole — the ONE bearer-token gate for role-gated HTTP endpoints.
// ═══════════════════════════════════════════════════════════════════════════
// Grew up as `requireAdmin` inside functions/ai.js, which climbed the right
// ladder (custom claim first, then the users/<uid> doc for an account whose
// claim was never stamped) but was not exported and hard-coded admin/owner.
// stripeCreatePaymentLink meanwhile read `decoded.role` off the claim only,
// so a sales account with a stamped users doc and an empty claim could mint
// nothing on the money surface while aiChat let it in. One ladder, one place.
//
// Throws an Error carrying the wire facts the client's kindOf() reads:
//   status 401, code 'auth'        no bearer, or the token does not verify
//   status 403, code 'permission'  verified, but the role is not in `allowed`
// Anything else (a Firestore outage on the fallback read) is NOT swallowed
// into a 403: the fallback read failing is a service fault, and telling a
// valid admin "forbidden" for it would send them to the wrong fix.
//
// `deps` is a test seam only: {auth, db} stand in for the Admin SDK so the
// ladder is provable without a project. Production callers pass nothing.
const ROLE_FALLBACK_COLLECTION = "users";

function bearerOf(req) {
  const headers = (req && req.headers) || {};
  let raw = headers.authorization || headers.Authorization || "";
  if (!raw && req && typeof req.get === "function") raw = req.get("authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(String(raw).trim());
  return m ? m[1].trim() : "";
}

function authError(status, code, message) {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  return e;
}

async function requireRole(req, allowed = ["admin", "owner"], deps = null) {
  const sdk = () => require("firebase-admin");
  const auth = (deps && deps.auth) || sdk().auth();
  const db = (deps && deps.db) || sdk().firestore();
  const want = (Array.isArray(allowed) ? allowed : []).map((r) => String(r || "").toLowerCase());

  const token = bearerOf(req);
  if (!token) throw authError(401, "auth", "Missing Authorization header");
  let decoded;
  try {
    decoded = await auth.verifyIdToken(token);
  } catch (e) {
    throw authError(401, "auth", "Invalid auth token");
  }

  // The claim is the fast path and the one rules read. The directory doc is
  // the fallback for an account provisioned before claims were stamped.
  let role = String((decoded && (decoded.role || (decoded.claims && decoded.claims.role))) || "").toLowerCase();
  if (!role) {
    const snap = await db.collection(ROLE_FALLBACK_COLLECTION).doc(decoded.uid).get();
    const rec = snap && snap.exists ? (snap.data() || {}) : {};
    role = String(rec.role || "").toLowerCase();
  }
  if (!want.includes(role)) {
    throw authError(403, "permission", "Forbidden: needs " + want.join(" or ") + " role");
  }
  return {
    uid: decoded.uid,
    email: decoded.email || "",
    name: decoded.name || decoded.displayName || decoded.email || role,
    role,
  };
}

module.exports = {
  // identity
  EMAIL_SUFFIX,
  ROLES,
  ADMIN_ROLES,
  DIRECTORY_COLLECTION,
  RESET_REQUEST_COLLECTION,
  normalizeUsername,
  isValidUsername,
  emailForUsername,
  usernameFromEmail,
  isValidRole,
  isAdminRole,
  isDeliverableEmail,
  // passwords
  PASSWORD_ALPHABET,
  MIN_PASSWORD_LEN,
  generatePassword,
  // request handling
  ADMIN_ACTIONS,
  BREAKGLASS_ACTIONS,
  parseProvisionRequest,
  overLimit,
  RESET_MAX_PER_IP,
  RESET_WINDOW_MS,
  // operations
  ProvisionError,
  makeProvisioner,
  recordResetRequest,
  // the bearer-token role gate for HTTP endpoints
  requireRole,
  ROLE_FALLBACK_COLLECTION,
  // test seams
  __resetLimiter,
};
