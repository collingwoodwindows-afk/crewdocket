/**
 * wipe-guard.js — the server-side array/map loss guard, as a shared module.
 *
 * Semantics were copied VERBATIM from functions/index.js. As of 2026-08-02
 * index.js no longer carries its own inline copy: it requires this module,
 * and so does ai-tools.js. THIS FILE IS NOW THE ONLY SERVER COPY — the
 * "keep the two in sync" instruction that used to sit here is discharged,
 * and the ten live call sites (twilioInbound consent, formspreeLead,
 * stripeWebhook ×4, quoteAccept ×2, stripeMintLink) are covered by the
 * behaviour suite v2/scripts/wipeguard.test.mjs for the first time.
 * The reasoning comments travel with the code because they document a real
 * incident: the 2026-05-15 write that destroyed 27 leads.
 *
 * There is still a THIRD copy of the alias rule, deliberately: the client
 * guard in v2/src/lib/firestore.js, which cannot import a CommonJS server
 * module and runs a looser shrink policy on purpose. v2/scripts/aliasing.test.mjs
 * reads it off disk and pins it against this one.
 *
 * FOUR RULES, applied in this order, every one of them refusing rather than
 * repairing:
 *
 *   0. LEAD KEY  a patch that would MINT a top-level `leads` ARRAY on a
 *                document that does not already have one. The only rule here
 *                that is not about losing rows — see assertCanonicalLeadsKey.
 *                It runs first because the damage it stops is not measured in
 *                rows and the other three cannot see it at all.
 *   1. LENGTH    a patch shorter than what the document already holds.
 *   2. IDENTITY  a patch that drops a live row id. This is the case LENGTH
 *                cannot see: 50 stale rows written over 40 live ones scores
 *                as growth and commits, and the 10 rows that were only in the
 *                live copy are gone. Falls back to rule 1 alone whenever the
 *                rows are not identifiable — see lostRowIds.
 *   3. KEYS      a `settings` map with fewer keys than the document holds.
 *
 * WHICH FIELDS ARE GUARDED is DERIVED, not hand-maintained — see
 * guardedArrayFieldsFor. The roster below is a floor; every array the live
 * document actually carries is guarded on top of it, minus one explicit,
 * commented opt-out list. A field nobody remembered to add to a list is the
 * exact failure that already happened here once (2026-07-31: campaigns,
 * contractorBatches, crewRoster and recurringSeries had been undefended on
 * the server for their whole lives), so no list is allowed to be the only
 * thing standing between a business record and a merge:true.
 */

// Every array a patch may carry that represents business records. A patch
// whose version of one of these is SHORTER than what the doc already holds
// is refused — these paths only ever append or edit in place, so a shrink
// means the read shape was wrong. Length-zero-only checks are not enough:
// in the partial-loss case a length-zero check would sail straight past.
//
// THIS IS A FLOOR, NOT THE LIST. guardedArrayFieldsFor() adds every
// array-valued top-level key the live document actually carries. These names
// stay written down anyway for the two things derivation cannot do: they are
// guarded even when the document does not currently carry them (a first-ever
// write, a doc restored from a partial backup, the alias that is absent under
// its own name), and they are the readable statement of what counts as a
// business record. Nothing breaks if a new array is missing from here.
const GUARDED_ARRAY_FIELDS = [
  "clients", "jobs", "invoices", "formspreeLeads", "leads",
  "payments", "commercialJobs", "quotes", "templates",
  "cleanerExtras", "payoutRecords",
  "campaigns", "contractorBatches", "crewRoster", "recurringSeries",
];

// THE OPT-OUT LIST — the only way a top-level array of the live document
// escapes the guard. Every entry carries its reason. "Nothing writes it
// today" is NOT a reason: that is precisely the argument that left campaigns,
// contractorBatches, crewRoster and recurringSeries undefended.
const NEVER_GUARDED = new Set([
  // Not fields of the fat doc at all — these are Firestore COLLECTIONS.
  // `threads` + its `messages` subcollection are the SMS log (one doc per
  // thread, one per message); `publicShares` is one doc per share token. If a
  // top-level array ever appears under one of these names it is a cache or a
  // mirror of something that lives elsewhere, not the business record.
  "messages", "threads", "publicShares",
  // Photos are Cloud Storage objects (photos/{scope}/{ownerId}/… — see
  // v2/src/lib/photos.js); the document holds no photo rows, and deleting the
  // last photo off a job is an ordinary, deliberate, recoverable act.
  "photos",
  // Browser/OS notifications. Nothing is persisted to the document, and
  // "clear all" is a button a human presses on purpose.
  "notifications",
  // The settings audit trail is a CAPPED, ROTATING list — settings.svelte.js
  // keeps the newest SETTINGS_AUDIT_MAX entries and drops the rest — so
  // shrinking is its normal, designed behaviour. It also lives INSIDE
  // `settings` rather than at the top level. Named here so that stays a
  // decision rather than an oversight.
  "auditLog",
]);

// The guarded set for ONE call, derived from the document in front of us.
//
// The roster is the floor; on top of it goes every top-level key of the live
// document whose value is an array. That is what makes this list impossible
// to drift: a business array added to the app next year is guarded the first
// time a patch tries to replace it, with nobody having remembered anything.
// The cost of the default is bounded — a field is only ever measured when the
// patch itself carries an array for that same key, i.e. when the write is
// wholesale-REPLACING it, which is the only shape that can lose rows.
//
// `raw` shapes that are not plain objects (null, a string, an array — all of
// which the suites feed it) contribute nothing and never throw.
function guardedArrayFieldsFor(raw) {
  const fields = new Set(GUARDED_ARRAY_FIELDS);
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const k of Object.keys(raw)) {
      if (Array.isArray(raw[k])) fields.add(k);
    }
  }
  for (const k of NEVER_GUARDED) fields.delete(k);
  return fields;
}

// `settings` is the pay-rate map. Emptying it is destruction that looks like
// nothing on screen: every cleaner's cut silently reverts to the code default
// and the payout numbers stay plausible.
const GUARDED_MAP_FIELDS = ["settings"];

// Two names for one array. formspreeLead reads `data.formspreeLeads` and
// falls back to `data.leads`, so a patch keyed either way has to be measured
// against BOTH — otherwise the precise confusion that destroyed 27 leads on
// 2026-05-15 walks straight through this guard: a doc carrying an
// empty-but-present `formspreeLeads` next to a populated `leads` reads as
// prevLen 0, so replacing 27 real leads with 1 scores as "growth" and
// commits. Taking the max of both names is what the client already does
// (prevLengthOf in v2/src/lib/firestore.js).
const FIELD_ALIASES = { leads: "formspreeLeads", formspreeLeads: "leads" };

function prevLengthOf(raw, field) {
  const own = Array.isArray(raw?.[field]) ? raw[field].length : 0;
  const alias = FIELD_ALIASES[field];
  const aliased = alias && Array.isArray(raw?.[alias]) ? raw[alias].length : 0;
  return Math.max(own, aliased);
}

// The ROWS prevLengthOf just measured. Identical rule, returning the array
// instead of its length, so the identity check reads the same side of the
// alias the length check did — measuring ids against `leads` while measuring
// length against `formspreeLeads` would refuse honest writes all day.
// prevRowsOf(raw, f).length === prevLengthOf(raw, f), always. On a tie it
// returns the field's own name, which is what a doc written by today's code
// carries.
function prevRowsOf(raw, field) {
  const own = Array.isArray(raw?.[field]) ? raw[field] : [];
  const alias = FIELD_ALIASES[field];
  const aliased = alias && Array.isArray(raw?.[alias]) ? raw[alias] : [];
  return aliased.length > own.length ? aliased : own;
}

// The READ side of the same two-names problem. It lives here, next to
// FIELD_ALIASES, because it is the same rule pointed the other way: the guard
// asks "how many were there", this asks "which array IS the lead book".
// Previously defined identically in BOTH functions/index.js and
// functions/ai-tools.js — two copies of the rule whose divergence is the whole
// incident. `formspreeLeads` is canonical on the live doc: the v2 store aliases
// every client write onto it and the formspreeLead webhook appends to it, while
// `leads` is the legacy name a fossil copy may still sit under. Reading only
// `data.leads` scans the fossil — an inbound SMS from a real web lead matched
// nothing, the thread rendered as a bare number, matchedKind stayed "unknown",
// and the per-owner unread counter never got an ownerId to route to.
//
// Longer-wins, NOT max-of-lengths: this returns an array, so it must pick one
// of the two, and the longer one is the one that has the records. On a tie it
// returns the canonical field, which is what a doc written by today's code
// always has.
function leadsOf(raw) {
  const canonical = Array.isArray(raw?.formspreeLeads) ? raw.formspreeLeads : [];
  const legacy = Array.isArray(raw?.leads) ? raw.leads : [];
  return canonical.length >= legacy.length ? canonical : legacy;
}

// ── Rule 0: the canonical lead key ───────────────────────────────────────
// The other three rules all ask "did this write LOSE rows". This one asks a
// question no count and no id set can answer: did this write MINT the key that
// permanently disarms the alias every other rule depends on.
//
// `formspreeLeads` is the array on disk. `leads` is the logical name the v2
// store hands its builders — aliased in on the way in and back out on the way
// out (store.svelte.js aliasLeadsIn / aliasLeadsOut). That aliasing has exactly
// one precondition: the document must not already carry a top-level `leads`
// ARRAY. aliasLeadsIn fills `leads` only while `leads` is absent, so the
// instant such an array exists on cwc/data the aliasing switches itself off and
// every builder in the app reads that array instead — forever, with no undo.
// That is the 2026-05-15 wipe rebuilt out of parts: not one bad write, but a
// permanent misdirection that makes every write after it correct-looking and
// wrong. 27 real leads were destroyed by the first version of it.
//
// UNTIL NOW NOTHING REFUSED IT. ai-tools.js was fixed to return the canonical
// key (:883, :912) and index.js's webhook always wrote it — but that is
// CONVENTION, and this module forwards whatever key a patch builder hands it.
// The refusal therefore lives here, at the one function all ten server call
// sites and both ai-tools writers already pass through. A convention the next
// caller can break is not a fix; a refusal in the shared chokepoint is.
//
// TWO CARVE-OUTS, and no more. Each is narrow, each is here because a FALSE
// refusal on this path fails a customer's inbound text or a Stripe webhook, and
// this module's own header commits it to failing safe:
//
//   · A NON-ARRAY VALUE IS ALLOWED. Only an array disarms aliasLeadsIn
//     (`!Array.isArray(raw?.leads)`), so a FieldValue.delete() sentinel — the
//     only way anyone will ever REPAIR a document that already carries the
//     fossil — is not the hazard, and the rule that exists to prevent the
//     fossil must not be the thing that blocks its removal.
//   · A DOCUMENT THAT ALREADY CARRIES A `leads` ARRAY IS ALLOWED. The aliasing
//     is already off and refusing cannot un-mint the key, while refusing WOULD
//     break a live path: functions/index.js:585 stamps SMS consent across
//     ["clients", "formspreeLeads", "leads"] and writes `patch.leads` in place
//     on any document that has that array. Refusing there drops a real STOP
//     reply on the floor to guard against a key that already exists.
//     v2/scripts/aliasing.test.mjs:171 pins that exact shape as a write that
//     must PASS, which is what settles this as a rule rather than a preference.
//
// CREATION IS REFUSED OUTRIGHT — including on an empty document. `leads` is the
// one roster entry for which "the field appears for the first time" is never
// legitimate, and v2/scripts/wipeguard.test.mjs:88-93 is written to say so: it
// exempts `leads` from the generic "absent from the doc commits" case and
// asserts the refusal instead. A brand-new tenant's cwc/data is `{}`, and that
// is exactly the document where a first `leads` write is most dangerous — it
// establishes the fossil as the only lead book, and the next formspreeLead
// append (index.js:2139 reads `formspreeLeads`, falls back to `leads`, writes
// `formspreeLeads`) puts both arrays on the doc and disarms the alias forever.
// Nothing in this codebase needs to write that key, so nothing may.
//
// What is refused is therefore: an ARRAY under `leads` on any document that
// does not already have one. Loss under either name is still rules 1 and 2's
// job, and they still run.
const CANONICAL_LEADS_FIELD = "formspreeLeads";
const FOSSIL_LEADS_FIELD = "leads";

function wipeGuardLeadsKeyError(label) {
  const err = new Error(
    `[${label}] REFUSING write that would create a top-level ` +
    `"${FOSSIL_LEADS_FIELD}" array. The lead book is stored under ` +
    `"${CANONICAL_LEADS_FIELD}" — write that key instead. A second array under ` +
    `"${FOSSIL_LEADS_FIELD}" permanently disarms the alias every reader in the ` +
    `app resolves leads through: from that moment the app and the lead webhook ` +
    `append to different arrays and drift apart, and Firestore has no undo.`
  );
  err.code = "wipe-guard";
  err.guardKind = "leads-key";
  err.field = FOSSIL_LEADS_FIELD;
  err.canonicalField = CANONICAL_LEADS_FIELD;
  return err;
}

function assertCanonicalLeadsKey(raw, patch, label) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return;
  if (!Object.prototype.hasOwnProperty.call(patch, FOSSIL_LEADS_FIELD)) return;
  // Only an array disarms the alias. A sentinel or a scalar under this key is
  // not the hazard and must not be refused by the rule that guards against it.
  if (!Array.isArray(patch[FOSSIL_LEADS_FIELD])) return;
  // Already in the broken state. Refusing cannot un-mint the key and WOULD
  // break the in-place consent stamp at functions/index.js:585.
  if (Array.isArray(raw?.[FOSSIL_LEADS_FIELD])) return;
  // Everything left is CREATION, and creation is never legitimate here — not on
  // a populated document and not on an empty one.
  throw wipeGuardLeadsKeyError(label);
}

// ── Rule 2: identity ─────────────────────────────────────────────────────
// A length test cannot see a SWAP. Fifty stale rows written over forty live
// ones is a ten-row hole that scores as growth and commits; so is any
// same-length replacement where the patch was built from the wrong read. The
// rows carry ids, so the honest question is not "how many" but "is every row
// the document holds still in here".
//
// EVERY PART OF THIS FAILS SAFE. It runs inside a Firestore transaction on
// the hot SMS path, where a throw of the wrong kind fails a customer's
// inbound text, and a FALSE refusal loses a real lead or a real payment. So:
// a row with no usable id disqualifies its whole array from the check (rule 1
// still applies), ids are compared as trimmed strings so 7 and "7" are one
// row, and anything unexpected — a getter that throws, an exotic value — ends
// the check rather than the write.
const MAX_MISSING_IDS_IN_MESSAGE = 5;

function rowIdOf(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const v = row.id;
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : null;
  if (typeof v === "string") {
    const t = v.trim();
    return t === "" ? null : t;
  }
  return null;
}

// The id set of an array, or null meaning "not identifiable — fall back to
// the length rule". One unidentified row is enough to disqualify the array:
// a partial id set would make every id-less row look like a deletion.
function idSetOf(rows) {
  if (!Array.isArray(rows)) return null;
  const out = new Set();
  for (const row of rows) {
    const id = rowIdOf(row);
    if (id === null) return null;
    out.add(id);
  }
  return out;
}

// Ids present in the document that the patch does not carry. Empty means
// "nothing lost, or nothing checkable" — the two are deliberately the same
// answer, because both mean this rule has no opinion and rule 1 stands alone.
function lostRowIds(prevRows, nextRows) {
  try {
    if (!Array.isArray(prevRows) || prevRows.length === 0) return [];
    const prevIds = idSetOf(prevRows);
    if (!prevIds || prevIds.size === 0) return [];
    const nextIds = idSetOf(nextRows);
    if (!nextIds) return [];
    const lost = [];
    for (const id of prevIds) if (!nextIds.has(id)) lost.push(id);
    return lost;
  } catch (e) {
    // Unreadable rows are not evidence of loss. Rule 1 already ran.
    return [];
  }
}

function wipeGuardIdError(label, field, prevLen, nextLen, lost) {
  const shown = lost.slice(0, MAX_MISSING_IDS_IN_MESSAGE).join(", ");
  const more = lost.length > MAX_MISSING_IDS_IN_MESSAGE
    ? ` (+${lost.length - MAX_MISSING_IDS_IN_MESSAGE} more)` : "";
  const err = new Error(
    `[${label}] REFUSING write that drops ${lost.length} existing ` +
    `record(s) from "${field}" (doc had ${prevLen}, patch has ${nextLen}, ` +
    `so the length check could not see this). Missing ids: ${shown}${more}. ` +
    `This function only ever appends or edits in place, so a row that is in ` +
    `the document and not in the patch means the read shape was wrong.`
  );
  err.code = "wipe-guard";
  return err;
}

function wipeGuardError(label, field, prevLen, nextLen, unit) {
  const err = new Error(
    `[${label}] REFUSING write that shrinks "${field}" (had ${prevLen} ` +
    `${unit}, patch has ${nextLen}). This function only ever appends or ` +
    `edits in place, so a shrink means the read shape was wrong.`
  );
  err.code = "wipe-guard";
  return err;
}

function assertNoArrayLoss(raw, patch, label) {
  // Rule 0 first. A patch that mints the fossil lead key is refused before any
  // counting happens: the damage it does is not a number of rows, and a patch
  // that both mints the key AND shrinks something should report the mint,
  // because the mint is the one that cannot be undone.
  assertCanonicalLeadsKey(raw, patch, label);
  // Roster first, then whatever else the live doc turned out to be carrying —
  // Set iteration is insertion order, so a patch that breaks several fields
  // still reports the one nearest the top of the roster rather than an
  // arbitrary one.
  for (const f of guardedArrayFieldsFor(raw)) {
    const next = patch?.[f];
    // A patch value that is not an array is not a replacement of the array —
    // it is a FieldValue sentinel, a scalar, something else entirely. Skipped,
    // not guessed at.
    if (!Array.isArray(next)) continue;
    const prevLen = prevLengthOf(raw, f);
    if (next.length < prevLen) {
      throw wipeGuardError(label, f, prevLen, next.length, "records");
    }
    const lost = lostRowIds(prevRowsOf(raw, f), next);
    if (lost.length) {
      throw wipeGuardIdError(label, f, prevLen, next.length, lost);
    }
  }
  for (const f of GUARDED_MAP_FIELDS) {
    const next = patch?.[f];
    if (!next || typeof next !== "object" || Array.isArray(next)) continue;
    const prev = raw?.[f];
    const prevKeys = prev && typeof prev === "object" && !Array.isArray(prev)
      ? Object.keys(prev).length : 0;
    const nextKeys = Object.keys(next).length;
    if (nextKeys < prevKeys) {
      throw wipeGuardError(label, f, prevKeys, nextKeys, "keys");
    }
  }
}

module.exports = {
  GUARDED_ARRAY_FIELDS,
  GUARDED_MAP_FIELDS,
  NEVER_GUARDED,
  FIELD_ALIASES,
  CANONICAL_LEADS_FIELD,
  FOSSIL_LEADS_FIELD,
  assertCanonicalLeadsKey,
  guardedArrayFieldsFor,
  prevLengthOf,
  prevRowsOf,
  rowIdOf,
  lostRowIds,
  leadsOf,
  assertNoArrayLoss,
};
