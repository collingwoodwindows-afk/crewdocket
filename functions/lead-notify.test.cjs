/**
 * functions/lead-notify.test.cjs — THE PHONE RINGS, ONCE, OR THE LEAD IS LOST.
 *
 *   node functions/lead-notify.test.cjs
 *
 * ════════════════════════════════════════════════════════════════════════════
 * WHY THIS FILE EXISTS
 * ════════════════════════════════════════════════════════════════════════════
 * `formspreeLead` is the endpoint a stranger with money in their hand arrives
 * on. For most of its life it wrote the lead into `cwc/data` and told nobody:
 * every other consequential event on this server — an opt-out, a failed bank
 * payment, a chargeback, a cleared deposit — pinged the owner's cell, and the
 * ONE event that is a new customer did not. In a trade where the first caller
 * back wins the job, an enquiry that waits for the next dashboard glance is a
 * job the next company books.
 *
 * The alert is wired now. This suite is what stops it from being quietly
 * unwired again, and — more importantly — what pins the THREE properties that
 * make the difference between an alert Sam trusts and one he learns to ignore:
 *
 *   1. A LEAD NOTIFIES EXACTLY ONCE.  One arriving customer, one text.
 *   2. A DUPLICATE WEBHOOK DOES NOT DOUBLE-NOTIFY.  Formspree retries whenever
 *      it does not get a clean 200, and this endpoint answers 200 on paths
 *      that did no work. Two texts for one customer is how an owner starts
 *      ignoring the channel, and an ignored alert is worth less than none.
 *   3. A NOTIFY FAILURE NEVER LOSES THE LEAD.  Twilio is a third party on the
 *      hot path of the money endpoint. If a Twilio outage can turn a SAVED
 *      lead into a 500, Formspree retries a submission we already hold and the
 *      customer's enquiry is corrupted by the thing meant to announce it. The
 *      alert must be strictly subordinate to the write.
 *
 * ════════════════════════════════════════════════════════════════════════════
 * HOW IT TESTS: THE REAL SOURCE, EXECUTED — NOT A COPY
 * ════════════════════════════════════════════════════════════════════════════
 * `functions/index.js` cannot be `require`d: it calls `admin.initializeApp()`
 * and binds secrets at load. `tenant-create.test.cjs` hit the same wall and
 * reads index.js as text.
 *
 * This file goes one step further. Rather than assert on regexes over source —
 * which certifies the SHAPE of code and never runs it — it lifts the two pure
 * functions out of index.js BY TEXT and evaluates them in a sandbox with their
 * handful of dependencies injected. `leadNotifyText` and `notifyOwnerSMS` below
 * are therefore the bytes that ship, executed. If someone edits the decision
 * table in index.js, these tests run the edit.
 *
 * The remaining half — the Firestore transaction, the submission-id claim, the
 * ordering of the notify against the commit — cannot be executed without an
 * emulator this repo does not configure. That half is pinned STRUCTURALLY, and
 * every such assertion is marked `[source]` so nobody mistakes it for a
 * behavioural one.
 *
 * ════════════════════════════════════════════════════════════════════════════
 * WHAT THIS SUITE CANNOT SEE — stated so it does not rot into a claim
 * ════════════════════════════════════════════════════════════════════════════
 *   · Nothing about the real Firestore. That `claimRef.create()` on an existing
 *     doc throws gRPC 6, and that the transaction re-runs its callback, are
 *     MODELLED here from Firestore's documented contract, not observed.
 *   · Nothing about Twilio's real API, carrier delivery, or whether a text
 *     that was queued ever arrived.
 *   · Nothing about CORS, auth, or the deployed URL.
 *   · It does not prove the owner's number is configured in production. A
 *     missing NOTIFY_PHONES is a silent no-op BY DESIGN (§3.1) and only the
 *     deployed secret can settle it.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const FN = __dirname;
const SRC = fs.readFileSync(path.join(FN, "index.js"), "utf8");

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
function section(t) { console.log("\n  " + t); }

// ═══════════════════════════════════════════════════════════════════════════
// LIFTING THE REAL CODE OUT OF index.js
//
// Every function taken here is top-level and closes its brace in column 0,
// which is what `\n}\n` keys on. If any of these extractions returns null the
// suite FAILS LOUDLY rather than skipping — a lifter that silently matches
// nothing is a suite that certifies nothing, which is the exact failure mode
// this file exists to prevent.
// ═══════════════════════════════════════════════════════════════════════════
function lift(signature) {
  const i = SRC.indexOf(signature);
  if (i < 0) return null;
  const j = SRC.indexOf("\n}\n", i);
  return j < 0 ? null : SRC.slice(i, j + 2);
}

const srcLeadNotifyText = lift("function leadNotifyText(");
const srcNotifyOwnerSMS = lift("async function notifyOwnerSMS(");
const srcNormalizePhone = lift("function normalizePhone(");
const srcPhoneTail      = lift("function phoneTail(");
const maxMatch          = /const LEAD_NOTIFY_MAX = (\d+);/.exec(SRC);

section("§0  The real source was found and lifted");
ok("leadNotifyText lifted from index.js", Boolean(srcLeadNotifyText));
ok("notifyOwnerSMS lifted from index.js", Boolean(srcNotifyOwnerSMS));
ok("normalizePhone lifted from index.js", Boolean(srcNormalizePhone));
ok("phoneTail lifted from index.js", Boolean(srcPhoneTail));
ok("LEAD_NOTIFY_MAX found", Boolean(maxMatch));

if (!srcLeadNotifyText || !srcNotifyOwnerSMS || !srcNormalizePhone || !srcPhoneTail || !maxMatch) {
  console.error("\n  FATAL: could not lift the code under test out of index.js.");
  console.error("  The functions were renamed or reformatted. Fix the lifters above —");
  console.error("  do NOT delete these tests, they are the only cover the lead alert has.\n");
  for (const f of failures) console.error("   ✗ " + f);
  process.exit(1);
}

const LEAD_NOTIFY_MAX = Number(maxMatch[1]);

// The pure decision function, compiled from index.js's own bytes.
const leadNotifyText = new Function(
  "LEAD_NOTIFY_MAX",
  srcLeadNotifyText + "\nreturn leadNotifyText;"
)(LEAD_NOTIFY_MAX);

// The sender, likewise. Its dependencies are injected: the four secret handles,
// two lifted helpers, the logger, the Twilio client factory and the meter.
function compileNotifyOwnerSMS(deps) {
  const val = (v) => ({ value: () => v });
  const body =
    srcNormalizePhone + "\n" +
    srcPhoneTail + "\n" +
    srcNotifyOwnerSMS + "\nreturn notifyOwnerSMS;";
  return new Function(
    "NOTIFY_PHONES", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER",
    "logger", "twilio", "meterEvent",
    body
  )(
    val(deps.notifyPhones ?? ""),
    val(deps.sid ?? ""),
    val(deps.token ?? ""),
    val(deps.from ?? ""),
    deps.logger ?? { info() {}, warn() {}, error() {} },
    deps.twilio ?? (() => ({ messages: { create: async () => ({ sid: "SM0", numSegments: "1" }) } })),
    deps.meterEvent ?? (async () => {})
  );
}

// Async assertions are collected here and awaited by the runner at the bottom,
// so the whole file reads top-to-bottom in the order the properties are argued
// rather than nesting six levels of callback.
const deferred = [];
const later = (fn) => { deferred.push(fn); };

/** A Twilio double that records every send and can fail on command. */
function twilioSpy(opts = {}) {
  const sent = [];
  const factory = () => ({
    messages: {
      create: async (m) => {
        sent.push(m);
        if (opts.reject) throw new Error(opts.reject);
        if (opts.hang) return new Promise(() => {}); // never settles, never rejects
        return { sid: "SM" + sent.length, numSegments: "1" };
      }
    }
  });
  factory.sent = sent;
  return factory;
}

// The one sample lead every test speaks about, so a wording change cannot make
// two assertions describe two different customers.
const LEAD = {
  name: "Dana Whitfield",
  phone: "705-444-1188",
  email: "dana@example.com",
  service: "Eaves + windows",
  message: "Two-storey, front of house is bad. Can you come this week?"
};

// ═══════════════════════════════════════════════════════════════════════════
// §1  A LEAD NOTIFIES EXACTLY ONCE
//
// "Once" has two halves and both are tested: the DECISION (this outcome is
// news, so produce a text) and the SEND (one call, one message per configured
// owner number, no retry loop of its own).
// ═══════════════════════════════════════════════════════════════════════════
section("§1  A lead notifies exactly once");

{
  const t = leadNotifyText({ action: "created", id: 42 }, LEAD);
  ok("1.1  a created lead produces a text", typeof t === "string" && t.length > 0);
  ok("1.2  ...naming the customer", t.includes("Dana Whitfield"), t);
  // The number is the entire point of the alert: this text is what he calls
  // back FROM, one tap, without opening the app.
  ok("1.3  ...carrying the callback number", t.includes("705-444-1188"), t);
  ok("1.4  ...naming the job", t.includes("Eaves + windows"), t);
  ok("1.5  ...quoting what they said", t.includes("Two-storey"), t);
  ok("1.6  ...and saying where it landed", /Leads/.test(t), t);
}

{
  // ONE call to the sender, and one message per configured owner phone. The
  // per-recipient fan-out is intentional (Sam + whoever else is on the rail);
  // what must never happen is two calls for one arriving customer.
  const spy = twilioSpy();
  const notify = compileNotifyOwnerSMS({
    notifyPhones: "705-555-0101", sid: "AC1", token: "tok", from: "+17055550000", twilio: spy
  });
  const text = leadNotifyText({ action: "created", id: 42 }, LEAD);
  later(async () => {
    if (text) await notify(text);
    eq("1.7  one arriving lead → exactly one message", spy.sent.length, 1);
    eq("1.8  ...addressed to the owner rail, not the customer", spy.sent[0].to, "+17055550101");
    ok("1.9  ...and the customer's number is only ever CONTENT, never a recipient",
      spy.sent.every((m) => m.to !== "+17054441188"), JSON.stringify(spy.sent.map((m) => m.to)));
  });
}

{
  const spy = twilioSpy();
  const notify = compileNotifyOwnerSMS({
    notifyPhones: "705-555-0101, 705-555-0202", sid: "AC1", token: "tok", from: "+17055550000", twilio: spy
  });
  later(async () => {
    await notify(leadNotifyText({ action: "created", id: 1 }, LEAD));
    eq("1.10 two owner numbers → one message each (documented fan-out)", spy.sent.length, 2);
  });
}

// ── THE COVENANT ──────────────────────────────────────────────────────────
// Nothing here contacts a customer. This whole path is the owner-only rail,
// and the only outbound message it can produce goes to NOTIFY_PHONES. Pinned
// because "notify on a new lead" is one careless edit away from becoming
// "auto-reply to the new lead", which would be an automated first contact with
// a member of the public that no human pressed send on.
{
  const handler = formspreeLeadSource();
  ok("1.11 [source] the lead path never sends to the CUSTOMER — no twilioSend, no auto-reply",
    !/twilioSend|sendToCustomer|autoReply/i.test(handler),
    "an outbound-to-customer call appeared inside formspreeLead");
  ok("1.12 [source] the only sender it calls is the owner rail",
    (handler.match(/notifyOwnerSMS\(/g) || []).length > 0 &&
    !/tw\.messages\.create|client\.messages\.create/.test(handler));

  // ── THE REGRESSION GUARD FOR THE ORIGINAL DEFECT ────────────────────────
  // For most of this endpoint's life these two lines did not exist: the lead
  // was written and NOBODY WAS TOLD, while `notifyOwnerSMS` was called from
  // four other places in the same file. Everything else in this suite tests
  // how the alert behaves; THIS is the one that tests that it is there at all.
  // If it goes red, a web lead is once again landing in silence.
  ok("1.13 [source] the SAVED-lead path actually calls notifyOwnerSMS",
    /const notifyText = leadNotifyText\(outcome, notifyLead\);[\s\S]{0,120}?notifyOwnerSMS\(notifyText\)/.test(handler),
    "formspreeLead no longer texts on a saved lead — this is the original defect returning");

  // Exactly two call sites, and they are the two documented ones. A third is
  // either a duplicate text or an untested path; zero is the defect above.
  eq("1.14 [source] exactly two notify call sites — quarantined, and saved",
    (handler.match(/await notifyOwnerSMS\(/g) || []).length, 2);
}

// ═══════════════════════════════════════════════════════════════════════════
// §2  A DUPLICATE WEBHOOK DOES NOT DOUBLE-NOTIFY
//
// Formspree retries whenever it does not get a clean 200 — and this endpoint
// deliberately answers 200 on several paths that did no work, so retries are
// not an edge case, they are routine. There are TWO defences and a redelivery
// hits whichever applies:
//
//   A. The submission carries a Formspree id → the `leadSubmissions` claim
//      returns `deduped` BEFORE the transaction and before any notify.
//   B. The submission carries no id (hand-run curl, older payload shape) → the
//      transaction recognises the byte-identical stamped note line, appends
//      nothing, and reports `appended:false`, which is SILENT.
//
// B is executable here. A needs Firestore, so it is pinned by source ORDER —
// the property that matters is that the dedupe return sits above every notify.
// ═══════════════════════════════════════════════════════════════════════════
section("§2  A duplicate webhook does not double-notify");

{
  // ── B, executed. This is the retry case in one line.
  eq("2.1  a redelivery that appended nothing is SILENT",
    leadNotifyText({ action: "merged", id: 7, appended: false }, LEAD), null);

  // ...and the same shape WITH new words is not silent, or the rule would just
  // be "never text on a merge" and a real follow-up would vanish.
  const t = leadNotifyText({ action: "merged", id: 7, appended: true }, LEAD);
  ok("2.2  a genuine follow-up from an existing lead DOES text", typeof t === "string" && t.length > 0);
  ok("2.3  ...and reads as a follow-up, not a new customer",
    /FOLLOW-UP/.test(t) && !/^NEW LEAD/.test(t), t);

  // A merge is the ONLY outcome whose silence depends on a second field. Pin
  // that the field must be present and true — `undefined` (an older caller, a
  // future edit that forgets to pass it) must fall SILENT, never text.
  eq("2.4  a merge with no `appended` verdict at all stays silent",
    leadNotifyText({ action: "merged", id: 7 }, LEAD), null);
}

{
  // The producer of `appended`. §2.1 pins the consumer; this pins the line that
  // feeds it, because the two together are the whole defence and a regression
  // in either half looks fine from the other side.
  const handler = formspreeLeadSource();
  ok("2.5  [source] a redelivered note line is detected before it is appended",
    /const alreadySaid\s*=\s*Boolean\(stampedMsg\)\s*&&\s*String\(prev\.notes\s*\|\|\s*""\)\.includes\(stampedMsg\)/.test(handler),
    "the byte-identical-note check is gone — an id-less retry will now text twice");
  ok("2.6  [source] ...and that detection is what sets `appended`",
    /appended:\s*Boolean\(stampedMsg\)\s*&&\s*!alreadySaid/.test(handler),
    "`appended` no longer derives from alreadySaid");
}

{
  // ── A, pinned by order. The id claim must short-circuit ABOVE the notifies.
  const handler = formspreeLeadSource();
  const dedupeAt = handler.indexOf('deduped: "submission-id"');
  const txAt = handler.indexOf("await db.runTransaction(");
  const firstNotifyAt = handler.indexOf("notifyOwnerSMS(");
  ok("2.7  [source] the submission-id dedupe exists", dedupeAt > -1);
  ok("2.8  [source] ...and returns BEFORE the transaction runs", dedupeAt < txAt,
    "dedupe@" + dedupeAt + " tx@" + txAt);
  ok("2.9  [source] ...and BEFORE anything can text", dedupeAt < firstNotifyAt,
    "dedupe@" + dedupeAt + " notify@" + firstNotifyAt);
  // The claim is created before the transaction, or two simultaneous
  // deliveries both do the work and both text.
  ok("2.10 [source] the claim is staked with create(), which is atomic",
    /claimRef\.create\(/.test(handler),
    "a set() here would overwrite instead of failing — redelivery stops deduping");
}

{
  // The flood paths. A leaked ?key= being sprayed, or an upstream loop, must
  // not turn into a stream of texts — that is how the alert channel dies.
  eq("2.11 the rate-limit path is silent", leadNotifyText({ action: "rate-limit" }, LEAD), null);
  eq("2.12 the open-lead ceiling is silent", leadNotifyText({ action: "ceiling", open: 400 }, LEAD), null);
  eq("2.13 an unknown outcome is silent (default-deny)",
    leadNotifyText({ action: "something-new-someone-added" }, LEAD), null);
  eq("2.14 a null outcome is silent, not a crash", leadNotifyText(null, LEAD), null);
  eq("2.15 an outcome with no action is silent", leadNotifyText({}, LEAD), null);
}

// ═══════════════════════════════════════════════════════════════════════════
// §3  A NOTIFY FAILURE NEVER LOSES THE LEAD
//
// This is the property the money rests on. The lead is committed to `cwc/data`
// BEFORE any of this runs, so the only way the alert can cost us the enquiry
// is by throwing — a rejection propagates to the handler's catch, which
// answers 500, which makes Formspree retry a submission we already hold.
//
// `notifyOwnerSMS` must therefore absorb everything: a rejecting Twilio, a
// hung Twilio, a missing config, a failing meter. Executed, not asserted.
// ═══════════════════════════════════════════════════════════════════════════
section("§3  A notify failure never loses the lead");

later(async () => {
  // 3.1  Not configured at all — the deploy where NOTIFY_PHONES was never set.
  //      Silent, and above all: does not throw.
  const notify = compileNotifyOwnerSMS({ notifyPhones: "", sid: "", token: "", from: "" });
  let threw = null;
  try { await notify("NEW LEAD: Dana"); } catch (e) { threw = e; }
  ok("3.1  unconfigured Twilio/NOTIFY_PHONES resolves quietly, never throws",
    threw === null, threw && threw.message);
});

later(async () => {
  // 3.2  Twilio rejects — an outage, a bad credential, a suspended account.
  const spy = twilioSpy({ reject: "Twilio 500: service unavailable" });
  const notify = compileNotifyOwnerSMS({
    notifyPhones: "705-555-0101", sid: "AC1", token: "tok", from: "+17055550000", twilio: spy
  });
  let threw = null;
  try { await notify("NEW LEAD: Dana"); } catch (e) { threw = e; }
  ok("3.2  a rejecting Twilio is swallowed — the saved lead cannot become a 500",
    threw === null, threw && threw.message);
  eq("3.3  ...and it was genuinely attempted, not skipped", spy.sent.length, 1);
});

later(async () => {
  // 3.4  One owner number fails, the other works. A partial outage must not
  //      cost the recipients who ARE reachable.
  let n = 0;
  const sent = [];
  const factory = () => ({
    messages: {
      create: async (m) => {
        sent.push(m);
        if (++n === 1) throw new Error("carrier rejected");
        return { sid: "SM", numSegments: "1" };
      }
    }
  });
  const notify = compileNotifyOwnerSMS({
    notifyPhones: "705-555-0101, 705-555-0202", sid: "AC1", token: "tok", from: "+17055550000", twilio: factory
  });
  let threw = null;
  try { await notify("NEW LEAD: Dana"); } catch (e) { threw = e; }
  ok("3.4  one dead recipient does not cost the other", threw === null && sent.length === 2,
    "threw=" + (threw && threw.message) + " sent=" + sent.length);
});

later(async () => {
  // 3.5  Twilio HANGS. The nastiest case: no error to catch, just a promise
  //      that never settles. Without the budget race this pins the Cloud Run
  //      instance until the platform kills it mid-request.
  const spy = twilioSpy({ hang: true });
  const notify = compileNotifyOwnerSMS({
    notifyPhones: "705-555-0101", sid: "AC1", token: "tok", from: "+17055550000", twilio: spy
  });
  const t0 = Date.now();
  let threw = null;
  try { await notify("NEW LEAD: Dana", 40); } catch (e) { threw = e; }
  const ms = Date.now() - t0;
  ok("3.5  a hung Twilio is abandoned at the budget, not waited on",
    threw === null && ms < 2000, "threw=" + (threw && threw.message) + " ms=" + ms);
});

later(async () => {
  // 3.6  The METER throws. It is awaited inside the same try, and it is billing
  //      code — the least important thing on this path. It must never be able
  //      to cost a customer.
  const spy = twilioSpy();
  const notify = compileNotifyOwnerSMS({
    notifyPhones: "705-555-0101", sid: "AC1", token: "tok", from: "+17055550000", twilio: spy,
    meterEvent: async () => { throw new Error("metering backend down"); }
  });
  let threw = null;
  try { await notify("NEW LEAD: Dana"); } catch (e) { threw = e; }
  ok("3.6  a failing meter never fails the notify", threw === null, threw && threw.message);
});

{
  // The ordering that makes all of the above matter. If the notify were awaited
  // BEFORE the commit, none of §3's swallowing would save the lead — it would
  // simply not be written yet.
  const handler = formspreeLeadSource();
  const txAt = handler.indexOf("await db.runTransaction(");
  const savedNotifyAt = handler.indexOf("const notifyText = leadNotifyText(");
  ok("3.7  [source] the owner is texted AFTER the lead is committed, never before",
    txAt > -1 && savedNotifyAt > txAt, "tx@" + txAt + " notify@" + savedNotifyAt);

  // Awaited, not fire-and-forget: Gen 2 can freeze the instance the instant the
  // response flushes, and a detached send dies mid-flight often enough to be
  // untrustworthy — which is worse than no alert, because Sam stops believing it.
  ok("3.8  [source] the send is awaited, so the instance cannot freeze mid-send",
    /if \(notifyText\) await notifyOwnerSMS\(notifyText\);/.test(handler),
    "the notify is no longer awaited");

  // The response must not be conditional on the text having worked.
  const respAt = handler.indexOf("return res.json({ok: true, ...outcome});");
  ok("3.9  [source] the success response does not depend on the text landing",
    respAt > savedNotifyAt && !/notifyText\s*\?\s*res\./.test(handler));

  // The secrets must be bound to the function or every call is the §3.1 no-op.
  const decl = SRC.slice(SRC.indexOf("exports.formspreeLead = onRequest("), txAt > -1 ? SRC.indexOf("exports.formspreeLead = onRequest(") + 1200 : -1);
  for (const s of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "NOTIFY_PHONES"]) {
    ok("3.10 [source] formspreeLead binds " + s + " — unbound means silently no-op",
      decl.includes(s), "add it to the onRequest secrets array");
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// §4  THE QUARANTINE CASE — the one silence that would be unforgivable
//
// When the wipe guard trips or the lead ceiling is hit, the customer exists in
// Firestore and NOWHERE in the app. No screen will ever render them. The log
// line is the only other trace and nobody reads logs. This is the single case
// where a missed text means the customer is simply never called back.
// ═══════════════════════════════════════════════════════════════════════════
section("§4  A lead that could NOT be saved still rings the phone");

{
  const t = leadNotifyText({ action: "quarantined" }, LEAD);
  ok("4.1  a quarantined lead texts", typeof t === "string" && t.length > 0);
  ok("4.2  ...and says plainly that it is NOT in the app",
    /NOT in the app/.test(t), t);
  ok("4.3  ...and still carries the number to call", t.includes("705-444-1188"), t);
  ok("4.4  ...and names where it is parked, for recovery",
    /leadQuarantine/.test(t), t);

  const handler = formspreeLeadSource();
  const guardAt = handler.indexOf("if (guardTrip) {");
  const heldAt = handler.indexOf('const heldText = leadNotifyText({action: "quarantined"}');
  ok("4.5  [source] the wipe-guard path texts before it answers",
    guardAt > -1 && heldAt > guardAt);
  ok("4.6  [source] ...and the row is parked before the text is composed",
    handler.indexOf("await parkInQuarantine(guardTrip.message)") < heldAt);
  // Quarantine returns; it must not fall through and text a second time.
  const afterHeld = handler.slice(heldAt, heldAt + 400);
  ok("4.7  [source] the quarantine path RETURNS — it cannot also hit the saved notify",
    /return res\.status\(200\)/.test(afterHeld));
}

// ═══════════════════════════════════════════════════════════════════════════
// §5  THE TEXT ITSELF MUST ARRIVE
//
// Carrier filters kill emoji, URLs and branded prefixes on A2P traffic. A text
// that is filtered is worth exactly nothing, and it fails invisibly — Twilio
// reports it queued. These are cheap to assert and impossible to notice.
// ═══════════════════════════════════════════════════════════════════════════
section("§5  The text is shaped to actually get delivered");

{
  const all = [
    leadNotifyText({ action: "created", id: 1 }, LEAD),
    leadNotifyText({ action: "merged", id: 1, appended: true }, LEAD),
    leadNotifyText({ action: "quarantined" }, LEAD)
  ];
  for (const t of all) {
    ok("5.1  no URL (carrier filters kill links)", !/https?:\/\//.test(t), t);
    // eslint-disable-next-line no-control-regex
    ok("5.2  plain ASCII only, no emoji", !/[^\x00-\x7F]/.test(t), t);
    ok("5.3  within the 320 cap notifyOwnerSMS enforces", t.length <= LEAD_NOTIFY_MAX,
      t.length + " chars");
  }
}

{
  // A hostile or merely chatty submission must not blow the cap. Every field is
  // attacker-controlled: this endpoint takes arbitrary strings off the public
  // internet.
  const huge = {
    name: "N".repeat(500),
    phone: "7".repeat(300),
    email: "e".repeat(500) + "@example.com",
    service: "S".repeat(500),
    message: "M".repeat(5000)
  };
  for (const action of ["created", "quarantined"]) {
    const t = leadNotifyText({ action, id: 1, appended: true }, huge);
    ok("5.4  a " + action + " lead with 5k of junk still fits the cap",
      t.length <= LEAD_NOTIFY_MAX, t.length + " chars");
  }
  const merged = leadNotifyText({ action: "merged", id: 1, appended: true }, huge);
  ok("5.5  a merged lead with 5k of junk still fits the cap",
    merged.length <= LEAD_NOTIFY_MAX, merged.length + " chars");
}

{
  // Missing fields. A form can post a name and nothing else; the text must
  // still be a sentence, and must never render "undefined" at Sam.
  const bare = leadNotifyText({ action: "created", id: 1 }, { name: "Dana" });
  ok("5.6  a name-only lead still produces a clean sentence",
    bare.includes("Dana") && !/undefined|null|NaN/.test(bare), bare);

  const anon = leadNotifyText({ action: "created", id: 1 }, {});
  ok("5.7  a lead with no identifying field at all does not print 'undefined'",
    typeof anon === "string" && !/undefined|null|NaN/.test(anon), anon);

  const emailOnly = leadNotifyText({ action: "created", id: 1 }, { email: "dana@example.com" });
  ok("5.8  an email-only lead carries the email as the callback route",
    emailOnly.includes("dana@example.com"), emailOnly);

  // No lead object at all — a future caller that forgets the argument must get
  // a harmless string, not a TypeError inside the money endpoint's try block.
  let threw = null;
  let t = null;
  try { t = leadNotifyText({ action: "created", id: 1 }, null); } catch (e) { threw = e; }
  ok("5.9  a missing lead object does not throw inside the handler",
    threw === null && typeof t === "string", threw && threw.message);
}

// ═══════════════════════════════════════════════════════════════════════════
// Helper: the body of the formspreeLead handler, as text.
// Bounded at the next top-level export so a match cannot drift into a
// neighbouring function and quietly pass on the wrong code.
// ═══════════════════════════════════════════════════════════════════════════
function formspreeLeadSource() {
  const start = SRC.indexOf("exports.formspreeLead = onRequest(");
  if (start < 0) return "";
  const next = SRC.indexOf("\nexports.", start + 10);
  return SRC.slice(start, next < 0 ? SRC.length : next);
}

// ═══════════════════════════════════════════════════════════════════════════
// RUN
// ═══════════════════════════════════════════════════════════════════════════
(async () => {
  for (const fn of deferred) {
    try { await fn(); } catch (e) { failures.push("deferred block threw :: " + (e && e.message)); }
  }

  console.log("");
  if (failures.length) {
    console.error("  ✗ " + failures.length + " FAILED, " + pass + " passed\n");
    for (const f of failures) console.error("   ✗ " + f);
    console.error("");
    process.exit(1);
  }
  console.log("  ✓ lead-notify: " + pass + " assertions passed");
  console.log("    A lead rings the phone once, a retry stays quiet, and a");
  console.log("    Twilio outage cannot cost Sam the customer.\n");
})();
