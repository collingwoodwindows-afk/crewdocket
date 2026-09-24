/**
 * functions/metering.test.cjs — the meter, pinned.
 *
 *   node functions/metering.test.cjs
 *
 * THE ONE QUESTION THIS ANSWERS: does the meter tell the truth, including
 * about itself?
 *
 * Three classes of assertion, in ascending order of how much they matter.
 *
 * 1. ARITHMETIC. Segments, blends, token costs, break-even. Ordinary tests.
 *
 * 2. NO PII. Machine-checked, not promised: every key a plan can emit is
 *    matched against a closed grammar, and a phone number pushed through the
 *    plan builders must not survive anywhere in the output. §3.
 *
 * 3. HONESTY. The part that makes this file worth running. `verifyWiring()`
 *    reads the REAL functions/*.js off disk and compares what the tree does to
 *    what WRITE_POINTS claims — so a hook that lands without flipping its flag
 *    fails, and a flag flipped without a hook fails. Plus four claims about
 *    the tree that this module's rate table depends on, each re-checked
 *    against source text rather than trusted: no outbound MMS, the 5-minute
 *    cache TTL, the 1,600-char body ceiling, and the GSM-7 tables matching
 *    their twin in v2/src/lib/sms-encoding.js. §5–§6.
 *
 * It reads no network, no Firestore and no credentials, exactly like
 * functions/tenant.test.cjs — which is why it can run in a hook.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const M = require(path.join(__dirname, "metering.js"));
const CP = require(path.join(__dirname, "controlPlane.js"));

let pass = 0, fail = 0;
const failures = [];
function eq(label, got, want) {
  if (got === want) { pass++; return; }
  fail++; failures.push(label);
  console.log("FAIL " + label);
  console.log("  got:  " + JSON.stringify(got));
  console.log("  want: " + JSON.stringify(want));
}
function ok(label, cond, detail) {
  if (cond) { pass++; return; }
  fail++; failures.push(label);
  console.log("FAIL " + label + (detail ? "\n  " + detail : ""));
}
function near(label, got, want, tol) {
  if (Math.abs(got - want) <= tol) { pass++; return; }
  fail++; failures.push(label);
  console.log("FAIL " + label + "\n  got: " + got + "  want: " + want + " ±" + tol);
}
function section(n) { console.log("\n── " + n + " " + "─".repeat(Math.max(0, 66 - n.length))); }

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// ═══════════════════════════════════════════════════════════════════════════
// §1 · SEGMENTS — a message is not a unit of cost
// ═══════════════════════════════════════════════════════════════════════════
section("§1 segments");
{
  eq("empty body is 0 segments", M.smsSegments("").segments, 0);
  eq("plain ASCII is GSM-7", M.smsSegments("On my way").encoding, "GSM-7");
  eq("160 GSM-7 chars is 1 segment", M.smsSegments("a".repeat(160)).segments, 1);
  eq("161 GSM-7 chars is 2 segments", M.smsSegments("a".repeat(161)).segments, 2);
  eq("306 GSM-7 chars is 2 segments (153×2)", M.smsSegments("a".repeat(306)).segments, 2);
  eq("307 GSM-7 chars is 3 segments", M.smsSegments("a".repeat(307)).segments, 3);

  // THE BUG THE WHOLE PRODUCT PAYS FOR. One em dash flips 160 → 70.
  const emdash = "a".repeat(100) + "—";
  eq("one em dash forces UCS-2", M.smsSegments(emdash).encoding, "UCS-2");
  eq("101 chars with an em dash is 2 segments", M.smsSegments(emdash).segments, 2);
  eq("the same 101 chars in ASCII is 1 segment", M.smsSegments("a".repeat(101)).segments, 1);

  // The three other characters this app's own templates are full of.
  eq("middot is not GSM-7", M.isGsm7("·"), false);   // DaySheet access-note separator
  eq("degree sign is not GSM-7", M.isGsm7("°"), false); // weather line
  eq("curly apostrophe is not GSM-7", M.isGsm7("’"), false);
  eq("ASCII hyphen IS GSM-7", M.isGsm7("-"), true);

  // Extension-table characters cost TWO septets — the detail a naive counter
  // drops, and the difference between one segment and two on a 160-char body.
  eq("euro sign is GSM-7", M.isGsm7("€"), true);
  eq("80 euro signs is 160 septets = 1 segment", M.smsSegments("€".repeat(80)).segments, 1);
  eq("81 euro signs is 162 septets = 2 segments", M.smsSegments("€".repeat(81)).segments, 2);

  // A surrogate pair is TWO UTF-16 code units and the carrier bills both.
  const emoji = "\u{1F600}";
  eq("emoji chars counts 1 code point", M.smsSegments(emoji).chars, 1);
  eq("emoji units counts 2 UTF-16 units", M.smsSegments(emoji).units, 2);
  eq("35 emoji is 70 units = 1 segment", M.smsSegments(emoji.repeat(35)).segments, 1);
  eq("36 emoji is 72 units = 2 segments", M.smsSegments(emoji.repeat(36)).segments, 2);

  // The provider's number wins whenever it is present.
  eq("provider count preferred", M.segmentsOf("3", "short").segments, 3);
  eq("provider count basis", M.segmentsOf("3", "short").basis, "provider");
  eq("absent provider count falls back", M.segmentsOf(undefined, "a".repeat(200)).basis, "counted");
  eq("absent provider count is right", M.segmentsOf(undefined, "a".repeat(200)).segments, 2);
  eq("zero provider count falls back", M.segmentsOf("0", "a".repeat(200)).basis, "counted");

  // notifyOwnerSMS slices to 320 characters. In UCS-2 that is FIVE segments,
  // times twelve call sites, times every NOTIFY_PHONES recipient, unmetered.
  eq("a 320-char UCS-2 owner ping is 5 segments",
    M.smsSegments("—" + "a".repeat(319)).segments, 5);

  eq("server body limit mirrors twilioSend", M.SERVER_BODY_LIMIT, 1600);
  eq("1601 chars is over the server limit", M.smsSegments("a".repeat(1601)).overServerLimit, true);
}

// ═══════════════════════════════════════════════════════════════════════════
// §2 · THE RATE TABLE — the blends, the band, and the disagreement
// ═══════════════════════════════════════════════════════════════════════════
section("§2 rates");
{
  eq("rate table is dated", M.RATES.asOf, "2026-08-02");

  const shareSum = Object.values(M.CA_SUBSCRIBER_SHARE).reduce((a, b) => a + b, 0);
  near("subscriber share sums to 1", shareSum, 1, 1e-9);

  // Source A (Twilio CA page, per docs/unit-economics.md §2.1)
  near("twilio-page outbound blend is $0.0080",
    M.blend(M.CA_PASSTHROUGH_OUT.twilioPage, M.CA_SUBSCRIBER_SHARE), 0.0080, 1e-6);
  // Source B (the brief's reseller-style table)
  near("brief outbound blend is $0.010032",
    M.blend(M.CA_PASSTHROUGH_OUT.resellerTable, M.CA_SUBSCRIBER_SHARE), 0.010032, 1e-6);

  eq("CA outbound band low", M.RATES.sms.out.CA.low, 0.0163);
  eq("CA outbound band high", M.RATES.sms.out.CA.high, 0.018332);
  ok("CA outbound is ROUGHLY DOUBLE the $0.0083 sticker",
    M.RATES.sms.out.CA.low / 0.0083 > 1.9 && M.RATES.sms.out.CA.high / 0.0083 < 2.3,
    "anyone metering on the sticker rate is metering at half cost");

  // The counter-intuitive one: inbound is the expensive direction in Canada.
  ok("CA inbound high exceeds CA outbound high",
    M.RATES.sms.in.CA.high > M.RATES.sms.out.CA.high,
    "Bell's inbound pass-through alone is $0.0323, ~4x its outbound fee");
  near("CA inbound high is ~1.55x CA outbound high",
    M.RATES.sms.in.CA.high / M.RATES.sms.out.CA.high, 1.55, 0.06);

  // The other counter-intuitive one: the US is CHEAPER than Ontario.
  ok("US outbound is cheaper than CA outbound",
    M.RATES.sms.out.US.high < M.RATES.sms.out.CA.low,
    "a 'we tested it in the US' cost claim under-states Ontario by ~a third");

  // Unpriced is a state, not a zero.
  eq("US inbound is deliberately unpriced", M.RATES.sms.in.US, null);
  eq("intl outbound is unpriced", M.RATES.sms.out.intl, null);
  eq("the product declares no outbound MMS rate", M.RATES.sms.outboundMmsSupported, false);

  eq("Firestore rates are flagged unverified", M.RATES.google.verified, false);
  eq("local long code is $1.15/mo", M.RATES.numbers.localLongCodeMonthly.low, 1.15);
  eq("toll-free is $2.15/mo", M.RATES.numbers.tollFreeMonthly.high, 2.15);

  // Every disputed input is recorded with both readings and a resolution.
  ok("three disputes are recorded", M.DISPUTES.length === 3);
  for (const d of M.DISPUTES) {
    ok("dispute " + d.id + " names a source for reading A", !!(d.a && d.a.source));
    ok("dispute " + d.id + " states a resolution", typeof d.resolution === "string" && d.resolution.length > 40);
    ok("dispute " + d.id + " states a consequence", typeof d.consequence === "string" && d.consequence.length > 20);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// §3 · NO PII — machine-checked, not promised
// ═══════════════════════════════════════════════════════════════════════════
section("§3 no PII");
{
  const PHONE = "+16475550142";
  const BODY = "Hi Marjorie, we are on our way to 14 Balsam St — Sam";

  const plans = [
    M.planSmsOut({ toE164: PHONE, body: BODY, sendClass: "ops" }),
    M.planSmsIn({ fromE164: PHONE, body: BODY, reportedSegments: "2", numMedia: "1" }),
    M.planSmsOutcome({ toE164: PHONE, status: "undelivered", errorCode: "30034" }),
    M.planAiTurn({ usage: { input_tokens: 10, output_tokens: 5 }, model: "claude-sonnet-4-5", firstOfRequest: true }),
    M.planStorage({ bytes: 204800 }),
  ];
  const merged = M.mergePlans(...plans);
  const serialized = JSON.stringify(M.nest(merged)) + "|" + Object.keys(merged).join("|");

  ok("no phone number survives into a plan", !serialized.includes("6475550142") && !serialized.includes("+1647"));
  ok("no customer name survives into a plan", !serialized.toLowerCase().includes("marjorie"));
  ok("no address survives into a plan", !serialized.toLowerCase().includes("balsam"));
  ok("no message body survives into a plan", !serialized.includes("on our way"));

  // The stronger form: every key matches a closed grammar, and every value is
  // a finite number. Anything else is a leak by construction.
  const KEY_GRAMMAR = new RegExp(
    "^(" +
    "sms/(out|in)/(CA|US|intl|unknown)/(msg|seg|mediaMsg)" +
    "|sms/out/(CA|US|intl|unknown)/class/(ops|bulk|ai)/seg" +
    "|sms/out/(CA|US|intl|unknown)/(delivered|failed|blocked)/msg" +
    "|ai/(calls|turns|costMicros|usageMissing|turnsCapped|modelUnpriced)" +
    "|ai/tok/(in|out|cacheWrite|cacheRead)" +
    "|store/(bytes|objects)" +
    "|meta/events" +
    "|meta/unknown/[a-zA-Z.]+" +
    ")$");
  for (const k of Object.keys(merged)) {
    ok("counter key '" + k + "' matches the closed grammar", KEY_GRAMMAR.test(k));
    ok("counter '" + k + "' is a finite number", Number.isFinite(merged[k]));
  }

  // regionOf is the ONE door between a phone number and a counter, and it is
  // one-way: four values out, nothing else, ever.
  eq("Toronto NPA 647 is CA", M.regionOf("+16475550142"), "CA");
  eq("Collingwood NPA 705 is CA", M.regionOf("+17055550142"), "CA");
  eq("Manhattan NPA 212 is US", M.regionOf("+12125550142"), "US");
  eq("UK is intl", M.regionOf("+447700900000"), "intl");
  eq("garbage is unknown", M.regionOf("not a number"), "unknown");
  eq("empty is unknown", M.regionOf(""), "unknown");
  eq("null is unknown", M.regionOf(null), "unknown");
  eq("un-normalized 10-digit is unknown", M.regionOf("6475550142"), "unknown");
  for (const input of ["+16475550142", "+12125550142", "+447700900000", "", null, "x"]) {
    ok("regionOf returns a closed-enum value for " + JSON.stringify(input),
      M.REGIONS.includes(M.regionOf(input)));
  }

  // Document paths carry a tenant id and a date key. Nothing else.
  const p = M.dayDocPath("t_abc123", "2026-08-02");
  eq("day doc path shape", p, "usage/t_abc123/days/2026-08-02");
  ok("day doc path has no phone-shaped run of digits", !/\d{7,}/.test(p));
}

// ═══════════════════════════════════════════════════════════════════════════
// §4 · PLANS, IDEMPOTENCY, AND THE STATUS-CALLBACK DOUBLE-COUNT TRAP
// ═══════════════════════════════════════════════════════════════════════════
section("§4 plans");
{
  const out = M.planSmsOut({ toE164: "+16475550142", reportedSegments: "3", sendClass: "bulk" });
  eq("outbound counts one message", out[M.K.smsOutMsg("CA")], 1);
  eq("outbound counts three segments", out[M.K.smsOutSeg("CA")], 3);
  eq("outbound counts the send class", out[M.K.smsOutClassSeg("CA", "bulk")], 3);

  // An unvalidated sendClass must NOT become a counter key.
  const spoofed = M.planSmsOut({ toE164: "+16475550142", body: "hi", sendClass: "'; DROP --" });
  ok("an invalid sendClass falls back to ops, never to a new key",
    spoofed[M.K.smsOutClassSeg("CA", "ops")] === 1 &&
    Object.keys(spoofed).every((k) => !k.includes("DROP")));

  const inb = M.planSmsIn({ fromE164: "+12125550142", reportedSegments: "2", numMedia: "1" });
  eq("inbound region is US", inb[M.K.smsInMsg("US")], 1);
  eq("inbound segments", inb[M.K.smsInSeg("US")], 2);
  eq("inbound media message counted once", inb[M.K.smsInMediaMsg("US")], 1);

  // THE TRAP: twilioStatus fires 3–5 times per message. If the outcome plan
  // ever touched a segment counter, one SMS would bill as three to five.
  const queued = M.planSmsOutcome({ toE164: "+16475550142", status: "queued" });
  const sentS  = M.planSmsOutcome({ toE164: "+16475550142", status: "sent" });
  eq("a non-terminal status writes nothing at all", Object.keys(queued).length, 0);
  eq("'sent' is non-terminal and writes nothing", Object.keys(sentS).length, 0);
  const delivered = M.planSmsOutcome({ toE164: "+16475550142", status: "delivered" });
  ok("a terminal status never touches a segment counter",
    Object.keys(delivered).every((k) => !k.endsWith("/seg")));
  eq("delivered counts delivered", delivered[M.K.smsOutDelivered("CA")], 1);

  // The A2P silent-failure trap gets its own counter, because the remedy for
  // "carrier filtered you" is not the remedy for "handset was off".
  const blocked = M.planSmsOutcome({ toE164: "+16475550142", status: "undelivered", errorCode: "30034" });
  eq("error 30034 counts as BLOCKED not failed", blocked[M.K.smsOutBlocked("CA")], 1);
  eq("error 30034 does not count as failed", blocked[M.K.smsOutFailed("CA")], undefined);
  const failed = M.planSmsOutcome({ toE164: "+16475550142", status: "failed", errorCode: "30001" });
  eq("an unknown error code counts as failed", failed[M.K.smsOutFailed("CA")], 1);
  const optedOut = M.planSmsOutcome({ toE164: "+16475550142", status: "undelivered", errorCode: 21610 });
  eq("numeric 21610 is recognised as blocked", optedOut[M.K.smsOutBlocked("CA")], 1);

  // Merge is additive and does not mutate its inputs.
  const a = M.planSmsOut({ toE164: "+16475550142", reportedSegments: 1 });
  const b = M.planSmsOut({ toE164: "+16475550142", reportedSegments: 2 });
  const m = M.mergePlans(a, b);
  eq("merged segments add", m[M.K.smsOutSeg("CA")], 3);
  eq("merge did not mutate the left input", a[M.K.smsOutSeg("CA")], 1);

  // nest/flatten round-trip — the shape Firestore actually merges.
  const round = M.flatten(M.nest(m));
  eq("nest/flatten round-trips", JSON.stringify(round), JSON.stringify({ ...m }));

  // applyPlan issues ONE write for an arbitrary number of events. This is
  // constraint 2 in a single assertion: eight AI turns, one document write.
  let writes = 0; let lastBody = null;
  const fakeRef = { set(body) { writes++; lastBody = body; } };
  const FieldValue = { increment: (n) => ({ __inc: n }) };
  const eightTurns = M.mergePlans(...Array.from({ length: 8 }, (_, i) =>
    M.planAiTurn({ usage: { input_tokens: 100, output_tokens: 50 }, model: "claude-sonnet-4-5", firstOfRequest: i === 0 })));
  M.applyPlan(fakeRef, eightTurns, FieldValue, { stamp: { tz: "America/Toronto" } });
  eq("eight model calls cost ONE firestore write", writes, 1);
  eq("the write records 8 turns", lastBody.ai.turns.__inc, 8);
  eq("the write records 1 call", lastBody.ai.calls.__inc, 1);
  eq("the stamp rides along", lastBody.tz, "America/Toronto");
  eq("an empty plan issues no write at all", M.applyPlan(fakeRef, {}, FieldValue), false);
  eq("still one write", writes, 1);
}

// ═══════════════════════════════════════════════════════════════════════════
// §5 · AI COST — including the shapes a naive meter misses
// ═══════════════════════════════════════════════════════════════════════════
section("§5 ai cost");
{
  // Sonnet: $3/MTok in, $15/MTok out. 1,000,000 in = $3.00 = 3,000,000 micros.
  eq("1M sonnet input tokens is $3",
    M.aiCostMicros({ input_tokens: 1e6 }, "claude-sonnet-4-5").micros, 3e6);
  eq("1M sonnet output tokens is $15",
    M.aiCostMicros({ output_tokens: 1e6 }, "claude-sonnet-4-5").micros, 15e6);
  // Cache read is 0.1x the input rate.
  eq("1M cache-read tokens is $0.30",
    M.aiCostMicros({ cache_read_input_tokens: 1e6 }, "claude-sonnet-4-5").micros, 0.3e6);
  // Cache WRITE at the 5-minute TTL is 1.25x; at 1h it is 2x.
  eq("1M cache-write tokens at 5m is $3.75",
    M.aiCostMicros({ cache_creation_input_tokens: 1e6 }, "claude-sonnet-4-5", "5m").micros, 3.75e6);
  eq("1M cache-write tokens at 1h is $6.00",
    M.aiCostMicros({ cache_creation_input_tokens: 1e6 }, "claude-sonnet-4-5", "1h").micros, 6e6);
  eq("the default TTL is the 5m the code actually sets",
    M.aiCostMicros({ cache_creation_input_tokens: 1e6 }, "claude-sonnet-4-5").micros, 3.75e6);

  // THE WORST-CASE QUESTION: 8 turns x 4,096 output tokens.
  const worstOut = 8 * 4096;
  const worst = M.aiCostMicros({ output_tokens: worstOut }, "claude-sonnet-4-5").micros / 1e6;
  near("8 x 4096 output tokens is ~$0.49", worst, 0.49, 0.01);

  // AN UNPRICED MODEL MUST NOT METER AS FREE.
  const unpriced = M.aiCostMicros({ input_tokens: 1e6 }, "claude-next-9");
  eq("an unknown model prices as null, not zero", unpriced.micros, null);
  eq("an unknown model says why", unpriced.reason, "model-unpriced");
  const p = M.planAiTurn({ usage: { input_tokens: 1e6 }, model: "claude-next-9" });
  eq("an unpriced model raises a counter", p[M.K.aiModelUnpriced], 1);
  eq("an unpriced model raises an explicit unknown", p[M.K.metaUnknown("ai.model")], 1);
  eq("an unpriced model adds NO cost", p[M.K.aiCostMicros], undefined);

  // THE MAX_TOOL_TURNS EXIT. ai.js returns no usage there, and those are the
  // longest, most expensive questions — so a naive meter's blind spot is
  // biased expensive. It must be counted as unknown, never as zero.
  const capped = M.planAiTurn({ usage: undefined, model: "claude-sonnet-4-5", capped: true });
  eq("a usage-less turn is still counted as a turn", capped[M.K.aiTurns], 1);
  eq("a usage-less turn raises usageMissing", capped[M.K.aiUsageMissing], 1);
  eq("a usage-less turn raises an explicit unknown", capped[M.K.metaUnknown("ai.usage")], 1);
  eq("a usage-less turn adds no tokens", capped[M.K.aiTokIn], undefined);
  eq("a usage-less turn adds no cost", capped[M.K.aiCostMicros], undefined);

  // firstOfRequest separates QUESTIONS (what an operator is sold) from TURNS
  // (what the API bills). One question can be eight turns.
  const q = M.mergePlans(
    M.planAiTurn({ usage: { input_tokens: 1 }, model: "claude-sonnet-4-5", firstOfRequest: true }),
    M.planAiTurn({ usage: { input_tokens: 1 }, model: "claude-sonnet-4-5" }),
    M.planAiTurn({ usage: { input_tokens: 1 }, model: "claude-sonnet-4-5" }));
  eq("three turns is one question", q[M.K.aiCalls], 1);
  eq("three turns is three turns", q[M.K.aiTurns], 3);
}

// ═══════════════════════════════════════════════════════════════════════════
// §6 · THE HONESTY MECHANISM — the tree is read, not trusted
// ═══════════════════════════════════════════════════════════════════════════
section("§6 honesty");
{
  const sources = {
    "functions/index.js": read("functions/index.js"),
    "functions/ai.js": read("functions/ai.js"),
    "functions/media-rehost.js": read("functions/media-rehost.js"),
  };
  const w = M.verifyWiring(sources);

  eq("every declared write point's file was found", w.missingSource.length, 0);

  // THE DRIFT TEST. This is the whole point of the file. It fails in BOTH
  // directions: a hook that landed without flipping the flag, and a flag
  // flipped without a hook. When a wave wires functions/index.js it must flip
  // WRITE_POINTS[].status in the same commit or this goes red.
  if (w.drifted.length) {
    for (const d of w.drifted) {
      console.log("  DRIFT: " + d.id + " declared '" + d.declared + "' but the tree says '" + d.observed + "'");
    }
  }
  eq("WRITE_POINTS declarations match the actual tree", w.drifted.length, 0);
  eq("wired + unwired accounts for every write point",
    w.wired.length + w.unwired.length, M.WRITE_POINTS.length);

  for (const wp of M.WRITE_POINTS) {
    ok(wp.id + " declares a legal status", M.WIRE_STATUS.includes(wp.status));
    ok(wp.id + " names a file, an anchor and a call", !!(wp.file && wp.anchor && wp.call));
    ok(wp.id + " states its idempotency", typeof wp.idempotency === "string" && wp.idempotency.length > 10);
    ok(wp.id + " exports a plan builder called " + wp.call, typeof M[wp.call] === "function");
  }
  for (const u of M.UNMETERED) {
    ok("unmetered " + u.id + " states why", typeof u.why === "string" && u.why.length > 20);
    ok("unmetered " + u.id + " states a magnitude", typeof u.magnitude === "string" && u.magnitude.length > 5);
    ok("unmetered " + u.id + " names the fix", typeof u.fix === "string" && u.fix.length > 5);
  }

  // ── Four claims the rate table rests on, re-read from source ─────────────

  // (a) THE PRODUCT SENDS NO OUTBOUND MMS. The rate table has no outbound MMS
  //     rate because of this. The day a `mediaUrl` appears at a send site,
  //     that silence becomes a hole and this test says so.
  const idx = sources["functions/index.js"];
  const createCalls = idx.match(/messages\.create\(\{[\s\S]{0,400}?\}\)/g) || [];
  ok("at least two messages.create call sites were found", createCalls.length >= 2,
    "found " + createCalls.length);
  for (let i = 0; i < createCalls.length; i++) {
    ok("messages.create site #" + (i + 1) + " sends no mediaUrl",
      !/mediaUrl/i.test(createCalls[i]),
      "an outbound MMS would be billed at a rate this table does not carry");
  }

  // (b) THE CACHE TTL IS THE 5-MINUTE DEFAULT. ai.js's own comment claims 1
  //     hour; the code sets `{type:"ephemeral"}` with no ttl. The meter prices
  //     what the code does. If someone lands `ttl: "1h"`, the write multiplier
  //     doubles and RATES.ai.defaultCacheTtl must move with it.
  const aiSrc = sources["functions/ai.js"];
  const cacheControls = aiSrc.match(/cache_control:\s*\{[^}]*\}/g) || [];
  ok("ai.js has cache breakpoints", cacheControls.length >= 2, "found " + cacheControls.length);
  const anyTtl = cacheControls.some((c) => /ttl/.test(c));
  eq("RATES.ai.defaultCacheTtl matches what ai.js actually sets",
    M.RATES.ai.defaultCacheTtl, anyTtl ? "1h" : "5m");

  // (c) THE SERVER BODY CEILING. A day sheet at 12 stops is ~1,697 chars and
  //     fails outright against this; the meter mirrors the number so a
  //     pre-send estimate and the server agree on what is sendable.
  const limitMatch = idx.match(/text\.length\s*>\s*(\d+)/);
  ok("twilioSend's body ceiling was found in source", !!limitMatch);
  if (limitMatch) eq("SERVER_BODY_LIMIT mirrors twilioSend", M.SERVER_BODY_LIMIT, Number(limitMatch[1]));

  // (d) THE GSM-7 TWIN CANNOT DRIFT. functions/ is a separate deploy bundle
  //     and cannot import the Svelte app's ESM, so the tables are duplicated.
  //     That is only acceptable while this assertion holds.
  const clientSrc = read("v2/src/lib/sms-encoding.js");
  const serverSrc = read("functions/metering.js");
  const grab = (src, name) => {
    const i = src.indexOf("const " + name + " =");
    if (i < 0) return null;
    // Terminate on a semicolon at END OF LINE, not the first semicolon: the
    // GSM-7 basic table literally contains ';' (row 0x3B), and naive scanning
    // truncates the table mid-string.
    const tail = src.slice(i);
    const end = tail.search(/;\r?\n/);
    if (end < 0) return null;
    const expr = tail.slice(tail.indexOf("=") + 1, end);
    // A pure string-literal concatenation; evaluated so that formatting
    // differences between the two files cannot produce a false failure.
    return Function("return (" + expr + ")")();
  };
  for (const name of ["GSM7_BASIC_TABLE", "GSM7_EXTENDED_TABLE"]) {
    const c = grab(clientSrc, name), s = grab(serverSrc, name);
    ok(name + " was found in both files", c !== null && s !== null);
    eq(name + " is identical in the server twin and v2/src/lib/sms-encoding.js", s, c);
  }
  for (const [name, val] of [["GSM7_SINGLE", M.GSM7_SINGLE], ["GSM7_MULTI", M.GSM7_MULTI],
                             ["UCS2_SINGLE", M.UCS2_SINGLE], ["UCS2_MULTI", M.UCS2_MULTI]]) {
    const m2 = clientSrc.match(new RegExp("export const " + name + "\\s*=\\s*(\\d+)"));
    ok(name + " was found in the client module", !!m2);
    if (m2) eq(name + " matches the client module", val, Number(m2[1]));
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// §7 · THE COST ROLLUP — a band, and an explicit list of what it does not know
// ═══════════════════════════════════════════════════════════════════════════
section("§7 cost rollup");
{
  const month = M.sumDays([
    M.nest(M.mergePlans(
      ...Array.from({ length: 100 }, () => M.planSmsOut({ toE164: "+16475550142", reportedSegments: 2 })),
      ...Array.from({ length: 20 }, () => M.planSmsIn({ fromE164: "+16475550142", reportedSegments: 1 })),
    )),
    M.nest(M.planAiTurn({ usage: { input_tokens: 100000, output_tokens: 20000 }, model: "claude-sonnet-4-5", firstOfRequest: true })),
  ]);
  eq("200 outbound segments rolled up", month[M.K.smsOutSeg("CA")], 200);
  eq("20 inbound segments rolled up", month[M.K.smsInSeg("CA")], 20);

  const cost = M.costOfCounters(month, { days: 30 });
  eq("cost is stamped with the rate date", cost.asOf, "2026-08-02");

  const smsOutLine = cost.lines.find((l) => l.line === "sms.out.CA");
  ok("the outbound SMS line exists", !!smsOutLine);
  near("200 segments cost $3.26 at the low edge", smsOutLine.cost.low, 3.26, 0.001);
  near("200 segments cost $3.67 at the high edge", smsOutLine.cost.high, 3.6664, 0.001);
  ok("the outbound line is a BAND, not a point", smsOutLine.cost.high > smsOutLine.cost.low);
  eq("the outbound line names who pays", smsOutLine.payer.startsWith("tenant"), true);

  const aiLine = cost.lines.find((l) => l.line === "ai.tokens");
  ok("the AI line exists", !!aiLine);
  near("100k in + 20k out on sonnet is $0.60", aiLine.cost.low, 0.60, 0.001);
  eq("the AI line names SAM as the payer", aiLine.payer.startsWith("SAM"), true);

  // CURRENCIES ARE NEVER SILENTLY ADDED.
  ok("both CAD and USD totals are present", !!cost.currencies.CAD && !!cost.currencies.USD);
  eq("no FX supplied means no grand total", cost.grandTotal, null);
  ok("and the refusal to sum is stated as an unknown",
    cost.unknown.some((u) => u.line === "total" && /FX/i.test(u.reason)));

  const withFx = M.costOfCounters(month, { fx: { target: "CAD", USD: 1.37 } });
  ok("an explicit FX rate produces a grand total", !!withFx.grandTotal);
  eq("the grand total names its currency", withFx.grandTotal.currency, "CAD");
  eq("the grand total records that FX was applied", withFx.grandTotal.fxApplied, true);

  // COVERAGE. While the hooks are unwired, `complete` must be false and every
  // unwired write point must be named. A rollup that looked complete today
  // would be the exact lie this module exists to prevent.
  eq("coverage.complete is false while hooks are unwired",
    cost.coverage.complete, M.WRITE_POINTS.every((w) => w.status === "wired"));
  for (const wp of M.WRITE_POINTS) {
    if (wp.status === "wired") continue;
    ok("unwired write point " + wp.id + " is named in unknown[]",
      cost.unknown.some((u) => u.line === wp.id));
  }
  ok("firestore reads are declared unknown, not zero",
    cost.unknown.some((u) => u.line === "firestore.reads"));
  ok("storage at rest is declared unknown without a bucket reading",
    cost.unknown.some((u) => u.line === "storage.atRest"));
  ok("no cost line was priced at exactly zero",
    cost.lines.every((l) => !l.cost || l.cost.high > 0),
    "a zero-cost line is indistinguishable from an unmetered one");

  // An unpriced region counts its volume and refuses to price it.
  const intl = M.sumDays([M.nest(M.planSmsOut({ toE164: "+447700900000", reportedSegments: 4 }))]);
  const intlCost = M.costOfCounters(intl);
  ok("an intl segment is counted", intl[M.K.smsOutSeg("intl")] === 4);
  ok("an intl segment is NOT priced", !intlCost.lines.some((l) => l.line === "sms.out.intl"));
  const iu = intlCost.unknown.find((u) => u.line === "sms.out.intl");
  ok("an intl segment appears in unknown[] with its volume", !!iu && iu.units === 4);

  // A US inbound segment: counted, deliberately unpriced.
  const usIn = M.sumDays([M.nest(M.planSmsIn({ fromE164: "+12125550142", reportedSegments: 3 }))]);
  const usCost = M.costOfCounters(usIn);
  const uu = usCost.unknown.find((u) => u.line === "sms.in.US");
  ok("US inbound is counted but unpriced", !!uu && uu.units === 3);

  // An empty period must not produce a confident $0.00.
  const empty = M.costOfCounters({});
  eq("an empty period has no cost lines", empty.lines.length, 0);
  ok("an empty period still declares its unknowns", empty.unknown.length > 0);
  eq("an empty period has no grand total", empty.grandTotal, null);
}

// ═══════════════════════════════════════════════════════════════════════════
// §8 · THE CONTROL-PLANE ENVELOPE — it fits, it does not compete
// ═══════════════════════════════════════════════════════════════════════════
section("§8 envelope");
{
  // The receiver DROPS unknown keys, so an extra field is silent data loss and
  // a missing field is a permanent blank. Key-set equality, both directions.
  const schemaKeys = Object.keys(CP.REPORT_SCHEMA.usage).sort();
  eq("USAGE_BLOCK_KEYS matches TenantReport@1 exactly",
    M.USAGE_BLOCK_KEYS.slice().sort().join(","), schemaKeys.join(","));

  const block = M.usageBlock({}, {});
  eq("usageBlock emits exactly the schema keys",
    Object.keys(block).sort().join(","), schemaKeys.join(","));

  // UNKNOWN IS NULL, NEVER ZERO — and controlPlane.coerce() passes null
  // through untouched, so an unknown crosses the wire as an unknown.
  const wiredIds = new Set(M.WRITE_POINTS.filter((w) => w.status === "wired").map((w) => w.id));
  if (!wiredIds.has("sms.out.twilioSend")) {
    eq("smsOut30d is null while its hook is unwired", block.smsOut30d, null);
    eq("aiCalls30d is null while its hook is unwired", block.aiCalls30d, null);
  }
  eq("storageBytes with no bucket reading is null", block.storageBytes, null);
  eq("fnInvocations30d is null — no app-visible source", block.fnInvocations30d, null);
  for (const k of M.USAGE_BLOCK_KEYS) {
    ok(k + " is null or a finite number, never a string",
      block[k] === null || Number.isFinite(block[k]));
  }

  // The envelope validator accepts a null block without refusing the payload.
  const now = Date.now();
  const res = CP.validateReport({
    body: { v: 1, tenantId: "t_meter01", sentAt: now, usage: block },
    tenantId: "t_meter01", now,
  });
  eq("controlPlane accepts a usage block full of nulls", res.ok, true);
  eq("and drops nothing from it", res.dropped.filter((d) => d.startsWith("usage.")).length, 0);
  eq("and clamps nothing in it", res.clamped.filter((d) => d.startsWith("usage.")).length, 0);
  // The same guard as the block at `wiredIds` above — extended here, which is
  // where it was missed. `smsOut30d` demonstrates "unknown crosses the wire as
  // unknown" only while its hook is unwired; once functions/index.js meters
  // twilioSend, an empty counter map means a measured zero and 0 is the right
  // answer. `aiCalls30d` carries the demonstration in the wired era because
  // `ai.turn` is still planned. (2026-08-03, the day sms.out.twilioSend landed.)
  const unknownKey = wiredIds.has("sms.out.twilioSend") ? "aiCalls30d" : "smsOut30d";
  eq("an unknown survives validation as null, not 0", res.report.usage[unknownKey], null);
  if (wiredIds.has("sms.out.twilioSend")) {
    eq("and a MEASURED zero survives as 0, not null", res.report.usage.smsOut30d, 0);
  }

  // Levels supplied by the caller do come through.
  const filled = M.usageBlock({}, { storageBytesLevel: 3.7e9, invoicesIssued30d: 41, activeClients30d: 87 });
  eq("a supplied storage level is used", filled.storageBytes, 3700000000);
  eq("a supplied invoice count is used", filled.invoicesIssued30d, 41);
  const res2 = CP.validateReport({
    body: { v: 1, tenantId: "t_meter01", sentAt: now, usage: filled },
    tenantId: "t_meter01", now,
  });
  eq("a filled usage block validates too", res2.ok, true);
}

// ═══════════════════════════════════════════════════════════════════════════
// §9 · ENFORCEMENT — operational traffic is never blocked, and reads fail open
// ═══════════════════════════════════════════════════════════════════════════
section("§9 enforcement");
{
  const broke = { overageDollars: 9999 };
  eq("ops is allowed at ANY overage", M.decide({ ...broke, sendClass: "ops" }).allow, true);
  eq("bulk is refused past the ceiling", M.decide({ ...broke, sendClass: "bulk" }).allow, false);
  eq("ai is refused past the ceiling", M.decide({ ...broke, sendClass: "ai" }).allow, false);
  eq("bulk under the ceiling is allowed",
    M.decide({ sendClass: "bulk", overageDollars: 5 }).allow, true);
  eq("GO resumes the month", M.decide({ ...broke, sendClass: "bulk", resumed: true }).allow, true);

  // FAIL OPEN, in every degenerate shape. A Firestore blip is not an attacker,
  // and blocking a crew's text over one is the outcome this design prevents.
  for (const bad of [undefined, null, {}, { sendClass: "bulk" },
                     { sendClass: "bulk", overageDollars: NaN },
                     { sendClass: "bulk", overageDollars: undefined },
                     { sendClass: "bulk", overageDollars: "lots" },
                     { sendClass: "bulk", plan: null, overageDollars: 5 }]) {
    eq("fails OPEN for " + JSON.stringify(bad), M.decide(bad).allow, true);
  }
  // An unrecognised class is treated as ops — the safe direction is "send it".
  eq("an unknown sendClass is treated as ops",
    M.decide({ sendClass: "whatever", overageDollars: 9999 }).allow, true);
  eq("ops is declared unblockable", M.SEND_CLASS_POLICY.ops.blockable, false);

  // The ladder. 50% is silent on purpose.
  eq("40% tells nobody", M.ladderRung(80, 200).tell, "nobody");
  eq("50% tells nobody", M.ladderRung(100, 200).tell, "nobody");
  eq("80% is in-app only", M.ladderRung(160, 200).tell, "operator-inapp");
  eq("100% texts the operator", M.ladderRung(200, 200).tell, "operator-sms");
  eq("150% escalates to Sam", M.ladderRung(300, 200).tell, "sam");
  eq("a zero allowance is unknown, not 0%", M.ladderRung(5, 0).rung, "unknown");
}

// ═══════════════════════════════════════════════════════════════════════════
// §10 · DAY KEYS — a billing day belongs to the operator, not to UTC
// ═══════════════════════════════════════════════════════════════════════════
section("§10 day keys");
{
  // 2026-08-03T02:30:00Z is still 2026-08-02 in Toronto (UTC-4). Metering it
  // as the 3rd is the same class of bug as DONE.md gate 1.1, where an evening
  // payout stamped in UTC lands on tomorrow's ledger.
  const evening = Date.parse("2026-08-03T02:30:00Z");
  eq("a Toronto evening stays on the operator's day",
    M.periodKeys(evening, "America/Toronto").day, "2026-08-02");
  eq("the same instant is the 3rd in UTC",
    M.periodKeys(evening, "UTC").day, "2026-08-03");
  eq("and the month follows the day",
    M.periodKeys(Date.parse("2026-09-01T02:30:00Z"), "America/Toronto").month, "2026-08");

  // No timezone is a FLAG, not a silent default — and specifically NOT a
  // silent default to America/Toronto, which is gate 3.8's whole complaint.
  const noTz = M.periodKeys(evening);
  eq("a missing timezone falls back to UTC", noTz.timeZone, "UTC");
  eq("and says it assumed", noTz.tzAssumed, true);
  eq("a supplied timezone is not flagged as assumed",
    M.periodKeys(evening, "America/Vancouver").tzAssumed, false);
  eq("Vancouver sees the previous day too",
    M.periodKeys(evening, "America/Vancouver").day, "2026-08-02");
  // An invalid zone must not throw into a send path.
  const bogus = M.periodKeys(evening, "Mars/Olympus_Mons");
  eq("a bogus timezone falls back rather than throwing", bogus.timeZone, "UTC");
  eq("and flags the assumption", bogus.tzAssumed, true);
}

// ═══════════════════════════════════════════════════════════════════════════
// §11 · BREAK-EVEN — the answer, pinned so the doc cannot go stale
// ═══════════════════════════════════════════════════════════════════════════
section("§11 break-even");
{
  const b = M.breakEven();
  eq("steady-state fixed cost is $51.50/mo", b.fixedMonthly, 51.5);
  eq("contribution before usage is $37.50", b.contributionBeforeUsage, 37.5);
  eq("margin hits zero at 625 assistant questions (pessimistic)", b.aiQuestionsToZero.low, 625);
  eq("...or 1,875 (optimistic)", b.aiQuestionsToZero.high, 1875);
  eq("which is 28 questions per workday at the pessimistic rate",
    b.aiQuestionsPerWorkdayToZero.low, 28);
  near("support hours to zero is ~1.57", b.supportHoursToZero, 1.574, 0.001);

  // THE HEAVY TENANT: docs/unit-economics.md §6.2 puts a heavy operator at
  // 880 questions/month. At the pessimistic per-question cost that is already
  // past break-even — the margin-negative shape is not exotic.
  ok("a heavy operator (880 q/mo) is already margin-negative at the high rate",
    880 > b.aiQuestionsToZero.low,
    "880 q/mo x $0.06 = $52.80 against $37.50 of headroom");

  // Year one, with provisioning amortized, goes negative sooner.
  const y1 = M.breakEven({ provisioningAmortized: true });
  near("year-one provisioning is $18.75/mo", y1.assumptions.provisioningAmortized, 18.75, 0.01);
  ok("year one has less headroom than steady state",
    y1.contributionBeforeUsage < b.contributionBeforeUsage);
  ok("year one goes negative at fewer support hours",
    y1.supportHoursToZero < b.supportHoursToZero);

  // Two support hours is negative, at any AI usage.
  const twoHrs = M.breakEven({ supportHours: 2 });
  ok("two support hours is already negative before a single token",
    twoHrs.contributionBeforeUsage < 0,
    "$89 - $100 - $1.50 = -$12.50");
  eq("and therefore allows zero assistant questions", twoHrs.aiQuestionsToZero.low, 0);

  // THE BUNDLING TEST. Under project-per-tenant, SMS is the tenant's bill. The
  // day shared infrastructure lands it becomes Sam's, and this is the number
  // that decides whether the subscription can absorb it.
  ok("a bundled tenant goes negative at ~2,000-2,300 outbound segments",
    b.bundledSegmentsToZero.low >= 2000 && b.bundledSegmentsToZero.low <= 2300);
  ok("which is under 200 jobs a month at 11 segments/job as shipped",
    b.bundledJobsToZero.low < 200,
    "the em-dash fix roughly doubles that, and it is still not enough");
  const fixed = M.breakEven({ segmentsPerJob: 6 });
  ok("after the ASCII-dash fix it is still under 400 jobs/month",
    fixed.bundledJobsToZero.low < 400);
  ok("a 12-seat crew's 14,872 shipped segments is far past it",
    14872 > b.bundledSegmentsToZero.high * 3,
    "14,872 segments x $0.0163-0.0183 = $242-272 against an $89 subscription");
}

// ═══════════════════════════════════════════════════════════════════════════
console.log("\n" + "═".repeat(70));
if (fail) {
  console.log("FAILURES:");
  for (const f of failures) console.log("  · " + f);
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
