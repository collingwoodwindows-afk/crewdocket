/**
 * functions/metering.js — WHAT A TENANT COSTS, COUNTED WHERE THE MONEY LEAVES.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY THIS FILE EXISTS
 * ═══════════════════════════════════════════════════════════════════════════
 * `docs/DONE.md` gate 7.4: "Per-tenant usage and cost are metered — RED."
 *
 * Today a grep for `usage|meter|quota` across `functions/` returns exactly one
 * hit: `functions/ai.js:337` hands `resp.usage` to the browser, and
 * `v2/src/lib/ai.svelte.js:95` drops it on the floor. Nothing in this codebase
 * records what a tenant consumed. Every allowance in `docs/unit-economics.md`
 * §3 — 200 assistant questions, 1,500 campaign segments, the $25 overage
 * ceiling — is unenforceable, and the pricing page's promise ("your bill is
 * $89, it can never be more than $114") is a sentence with no mechanism.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE THREE CONSTRAINTS, AND HOW EACH ONE IS MET MECHANICALLY
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * 1. NO CUSTOMER PII, EVER. Every value this module produces is a number, a
 *    date key, or a member of a closed enum declared in this file. There is no
 *    phone number, no name, no message body, no error string, and no free text
 *    of any kind in a counter, a key, or a document path. `regionOf()` reduces
 *    an E.164 number to one of four values before it is allowed anywhere near
 *    a counter, and the number itself is never returned or stored. A tenant's
 *    whole usage record is safe to read aloud on a support call — which is the
 *    actual test, because `docs/control-plane.md` §4 says a support session is
 *    consent-gated and a usage lookup must not be.
 *
 * 2. CHEAP, BY AGGREGATING RATHER THAN STREAMING. There is no Firestore
 *    trigger here and there must never be one: a function invocation on every
 *    mutation costs more than the mutation it measures, in a product whose
 *    entire Google bill is $0.30–$4.20/tenant/month (`docs/unit-economics.md`
 *    §2.3). Instead every metered path builds a PLAN — a flat map of counter
 *    deltas — the request merges its plans, and the request writes ONE
 *    document at the end. One `set(merge:true)` on `usage/{tenant}/days/{day}`
 *    costs ~$0.0000018 against an SMS segment costing $0.0163: the meter is
 *    0.011% of the thing it meters. The AI loop can run eight model calls and
 *    still write once.
 *
 * 3. HONEST WHEN IT DOES NOT KNOW. This is the constraint that decides whether
 *    the meter is worth having. An unmetered path reported as zero is how a
 *    business discovers its margin is negative a year late, so:
 *      · Every cost class is declared in WRITE_POINTS with a `status`, and
 *        `verifyWiring()` reads the real source files and reports DRIFT when a
 *        declaration disagrees with the tree. The test fails on drift in both
 *        directions — a hook that landed without flipping the flag, and a flag
 *        flipped without a hook.
 *      · A class whose write point is not wired reports `null`, never `0`.
 *        `functions/controlPlane.js` `coerce()` passes `null` through
 *        untouched, so an unknown crosses the wire as an unknown and the
 *        console renders a blank, not a reassuring zero.
 *      · `costOfCounters()` returns a BAND (low/high), not a point, because
 *        the two sourced Canadian carrier tables disagree (see DISPUTES) and
 *        because Twilio does not tell you the recipient's carrier at send time
 *        — so a per-carrier point estimate is not merely imprecise, it is
 *        unknowable. It also returns `unknown[]`, and anything it could not
 *        price is in that array with a stated magnitude.
 *      · Currencies are never silently added. Twilio bills the tenant in the
 *        account's currency, Anthropic bills Sam in USD. Totals come back
 *        keyed BY CURRENCY, and `grandTotal` is `null` unless the caller
 *        supplies an FX rate it is willing to defend.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * LEAF. REQUIRES NOTHING.
 * ═══════════════════════════════════════════════════════════════════════════
 * No firebase-admin, no twilio, no @anthropic-ai/sdk. Firestore is reached
 * only through `applyPlan(ref, plan, FieldValue)` with both injected by the
 * caller, exactly as `functions/controlPlane.js` splits `planReportWrites`
 * from `executePlan`. That is what lets `node functions/metering.test.cjs` run
 * with no credentials, no emulator and no network — the same property that
 * makes `functions/tenant.test.cjs` able to pin Sam's live identity strings.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT THIS IS NOT
 * ═══════════════════════════════════════════════════════════════════════════
 * Not a billing system. It counts and it prices; it does not charge anyone.
 * Not a rate limiter — `decide()` classifies and refuses, but the throttle
 * itself belongs at the call site. Not the control plane: `usageBlock()`
 * produces exactly the `usage` block of `TenantReport@1` and not one field
 * more, because `docs/control-plane.md` §2.3 says the receiver DROPS unknown
 * keys. This module fits that envelope; it does not compete with it.
 */
"use strict";

// ═══════════════════════════════════════════════════════════════════════════
// PART 1 · THE RATE TABLE — ONE PLACE, SO A RATE CHANGE IS ONE EDIT
// ═══════════════════════════════════════════════════════════════════════════
// Nothing below PART 1 contains a price. If a number that costs money appears
// anywhere else in this file, that is a bug: the whole point of this section
// is that Twilio raising Canadian pass-through, or Anthropic re-pricing
// Sonnet, is a diff confined to these ~120 lines.
//
// Every entry carries `asOf` and `source`. A rate with no source is a guess
// wearing a number's clothes, and this product has already been burned by one
// (`docs/unit-economics.md` §0 kills three of them).

/** The date every rate on this page was read. Stamp it into every rollup. */
const RATES_ASOF = "2026-08-02";

/**
 * THE DISPUTES. Two sources were given to this module and they do not agree.
 * Both are recorded, both are used, and the disagreement is expressed as the
 * width of the band rather than resolved by picking a favourite.
 *
 * This array is exported and `docs/METERING.md` prints it. A dispute that is
 * not visible in the artefact is a dispute that gets forgotten and then gets
 * re-litigated by the next agent from scratch.
 */
const DISPUTES = [
  {
    id: "carrier-passthrough-ca",
    what: "Canadian carrier pass-through, per outbound segment, by recipient carrier.",
    a: { source: "docs/unit-economics.md §2.1, quoting twilio.com/en-us/sms/pricing/ca read 2026-08-02",
         values: "Bell/Virgin 0.0087 · Rogers/Fido 0.0084 · Telus 0.0073 · Freedom 0.0067 · other 0.0064" },
    b: { source: "scope brief 2026-08-02 (reseller-style table)",
         values: "Bell/Virgin 0.0160 · Rogers/Fido 0.0087 · Telus 0.0064 · Freedom 0.0066" },
    resolution:
      "NOT RESOLVED, AND IT DOES NOT NEED TO BE. Blended at Canadian subscriber share the two " +
      "tables land at $0.0163 and $0.0175 all-in — a 7.6% spread, and both sit inside the " +
      "$0.016–$0.018 band the brief itself quotes. More importantly the dispute is unusable " +
      "either way: Twilio does not report the RECIPIENT's carrier at send time, so no meter can " +
      "apply a per-carrier rate to a live segment. Both blends are computed below and become the " +
      "low and high edges of the band.",
    consequence: "A cost rollup is a range. Anyone quoting a single Canadian SMS cost to two " +
      "decimal places is quoting a carrier mix they did not measure.",
  },
  {
    id: "twilio-currency",
    what: "Whether Twilio's Canada page prices are CAD or USD.",
    a: { source: "docs/unit-economics.md §0", values: "CAD — the page states 'All pricing in CAD'." },
    b: { source: "scope brief 2026-08-02", values: "USD." },
    resolution:
      "THE ARITHMETIC IS UNAFFECTED — both readings carry the same numerals ($0.0083/segment), so " +
      "only the unit LABEL is in dispute, not the count. The label still matters, because a Twilio " +
      "account opened with USD billing bills in USD, and adding a USD line to a CAD line is how a " +
      "P&L quietly gains 38%. Resolution: the table declares its currency once, every cost line " +
      "carries the currency it was priced in, and totals are grouped by currency and NEVER summed " +
      "across currencies without an explicit FX rate from the caller.",
    consequence: "Sam must confirm the tenant's Twilio account currency during provisioning and " +
      "set SMS_CURRENCY accordingly. It is an onboarding checklist line, not a code change.",
  },
  {
    id: "us-cheaper-than-ontario",
    what: "US all-in per outbound segment (~$0.0118–$0.0133) is BELOW Ontario all-in (~$0.0163–$0.0175).",
    a: { source: "scope brief 2026-08-02", values: "US all-in 0.0118–0.0133" },
    b: { source: "n/a — not disputed, recorded because it inverts the usual intuition", values: "" },
    resolution: "Recorded as a rate, not a dispute. It matters to pricing: a Canadian tenant is " +
      "the EXPENSIVE case, so any 'we tested this in the US' cost claim under-states Ontario by " +
      "roughly a third.",
    consequence: "The region split in the counter namespace is not decoration; CA and US segments " +
      "are materially different money and must not be pooled.",
  },
];

/**
 * Canadian carrier pass-through, per OUTBOUND segment, from the two sources.
 * Kept as tables rather than pre-blended constants so the blend below is
 * visible working rather than a magic number someone has to re-derive.
 */
const CA_PASSTHROUGH_OUT = {
  twilioPage: { bell: 0.0087, rogers: 0.0084, telus: 0.0073, other: 0.0064 },
  resellerTable: { bell: 0.0160, rogers: 0.0087, telus: 0.0064, other: 0.0066 },
};

/**
 * Canadian carrier pass-through, per INBOUND segment. Only one source carries
 * these, and they are the most surprising numbers in the whole model: Bell's
 * inbound fee is $0.0323, nearly FOUR TIMES its outbound fee. In Canada an
 * inbound segment costs ~1.75× an outbound one, which makes every "inbound is
 * free" assumption in the roadmap wrong and makes the owner-forward path (an
 * inbound text that triggers an outbound notification to NOTIFY_PHONES) the
 * second most expensive habit in the product.
 */
const CA_PASSTHROUGH_IN = {
  twilioPage: { bell: 0.0323, rogers: 0.0170, telus: 0.0146, other: 0.0079 },
  // The brief quotes an inbound sticker rate and no inbound pass-through at
  // all. Treated as the floor of the band rather than as a contradiction:
  // "no pass-through observed" is a legitimate low edge.
  resellerTable: null,
};

/**
 * Canadian subscriber share, used to blend the per-carrier tables into a
 * single number a meter can actually apply.
 *
 * THIS IS AN ASSUMPTION, NOT A SOURCE. It is the largest un-sourced input in
 * the model and it is deliberately isolated here so it can be replaced with
 * measured data the day the fleet has any. At ten tenants' worth of delivery
 * receipts it becomes measurable; until then it is a guess with a name.
 */
const CA_SUBSCRIBER_SHARE = { rogers: 0.32, bell: 0.30, telus: 0.30, other: 0.08 };
const CA_SHARE_BASIS = "assumption — approximate Canadian subscriber share, unmeasured";

function blend(table, share) {
  if (!table) return null;
  let sum = 0;
  for (const carrier of Object.keys(share)) sum += share[carrier] * table[carrier];
  // 6dp: pass-through is quoted to 4dp and the blend introduces two more.
  return Math.round(sum * 1e6) / 1e6;
}

/**
 * Sorted [low, high] from a set of candidate values, nulls dropped, rounded to
 * 6dp. The rounding is not cosmetic: 0.0083 + 0.008 is 0.016300000000000002 in
 * IEEE-754, and a rate table that prints seventeen significant figures reads as
 * a precision claim nobody made.
 */
function band(...values) {
  const v = values
    .filter((x) => typeof x === "number" && Number.isFinite(x))
    .map((x) => Math.round(x * 1e6) / 1e6)
    .sort((a, b) => a - b);
  if (v.length === 0) return null;
  return { low: v[0], high: v[v.length - 1] };
}

const SMS_STICKER_CA = 0.0083; // outbound AND inbound; both sources agree on the numeral.

const CA_OUT_ALLIN = band(
  SMS_STICKER_CA + blend(CA_PASSTHROUGH_OUT.twilioPage, CA_SUBSCRIBER_SHARE),
  SMS_STICKER_CA + blend(CA_PASSTHROUGH_OUT.resellerTable, CA_SUBSCRIBER_SHARE),
);
const CA_IN_ALLIN = band(
  SMS_STICKER_CA, // low edge: sticker only, per the brief
  SMS_STICKER_CA + blend(CA_PASSTHROUGH_IN.twilioPage, CA_SUBSCRIBER_SHARE),
);

/**
 * THE RATE TABLE.
 *
 * `null` means UNPRICED, and unpriced is a first-class state: every unit
 * counted against a null rate lands in `unknown[]` on the rollup with its
 * volume, so the gap is loud. It never prices at zero.
 */
const RATES = {
  asOf: RATES_ASOF,

  sms: {
    // Twilio bills the TENANT under project-per-tenant, so this currency is
    // the tenant's Twilio account currency. See DISPUTES: twilio-currency.
    currency: "CAD",
    currencyDisputed: true,
    out: {
      CA: { ...CA_OUT_ALLIN, basis: "sticker + blended carrier pass-through",
            source: "twilio.com/en-us/sms/pricing/ca (2026-08-02) + scope brief table; blended at CA_SUBSCRIBER_SHARE" },
      // The brief's US all-in band, used verbatim. Note it is BELOW Ontario.
      US: { low: 0.0118, high: 0.0133, basis: "all-in, sourced as a band",
            source: "scope brief 2026-08-02" },
      intl: null,
      unknown: null,
    },
    in: {
      CA: { ...CA_IN_ALLIN, basis: "sticker (low) to sticker + blended inbound pass-through (high)",
            source: "twilio.com/en-us/sms/pricing/ca (2026-08-02); brief quotes sticker only" },
      // Deliberately unpriced. No dated source for US inbound was supplied,
      // and inventing one is precisely the failure mode `docs/unit-economics.md`
      // §0 killed three times. A US inbound segment therefore shows up as a
      // counted volume with an unknown cost, which is the honest answer.
      US: null,
      intl: null,
      unknown: null,
    },
    // The product sends NO outbound MMS: the only `messages.create` calls in
    // the tree pass from/to/body/statusCallback and nothing else. There is no
    // outbound MMS rate here ON PURPOSE — if one is ever needed, the day
    // someone adds `mediaUrl` at a send site, this table's silence forces the
    // question rather than pricing it at zero. `metering.test.cjs` greps for
    // that parameter so the claim cannot rot.
    outboundMmsSupported: false,
    mmsIn: {
      CA: { low: 0.0165, high: 0.02, basis: "long code (low) to toll-free (high)",
            source: "twilio.com/en-us/sms/pricing/ca (2026-08-02)" },
      US: null, intl: null, unknown: null,
    },
  },

  numbers: {
    currency: "CAD",
    localLongCodeMonthly: { low: 1.15, high: 1.15, source: "twilio.com/en-us/sms/pricing/ca (2026-08-02)" },
    tollFreeMonthly: { low: 2.15, high: 2.15, source: "same" },
    // Brief: ~$4 brand + ~$15 campaign vetting, one-time. unit-economics §2.1:
    // $25–75 one-time and $2–10/month recurring (reseller fees and TCR moved
    // twice in the last year). Band spans both; RE-VERIFY IN THE CONSOLE
    // before this number reaches a customer-facing page.
    a2pOneTime: { low: 19, high: 75, source: "scope brief (4+15) and docs/unit-economics.md §2.1 (25–75)" },
    a2pMonthly: { low: 0, high: 10, source: "docs/unit-economics.md §2.1" },
    a2pQueueWeeks: { low: 1, high: 4, note: "carrier queue, 5–15 business days; not a cost, a calendar" },
  },

  ai: {
    // Anthropic bills SAM, in USD, in EVERY tenancy model — the tenant does
    // not have a key. This is the only usage-elastic line on Sam's own P&L
    // and therefore the only one that can make a tenant margin-negative
    // without SMS ever entering the picture.
    currency: "USD",
    // Per TOKEN, derived from per-MTok list prices. Kept per-token so the
    // arithmetic in aiCostMicros() has no unit conversion in it.
    models: {
      "claude-sonnet-4-5": { in: 3 / 1e6, out: 15 / 1e6, minCachePrefixTokens: 1024,
                             source: "Anthropic API reference, current 2026-08-02" },
      "claude-haiku-4-5":  { in: 1 / 1e6, out: 5 / 1e6, minCachePrefixTokens: 4096,
                             source: "same" },
    },
    // Multipliers on the INPUT rate.
    cacheWriteMultiplier: { "5m": 1.25, "1h": 2 },
    cacheReadMultiplier: 0.1,
    // `functions/ai.js` sets `cache_control: {type:"ephemeral"}` with no `ttl`
    // at both breakpoints, which is the 5-minute default — despite the comment
    // at ai.js:26-28 claiming 1-hour. The meter prices what the code does, not
    // what the comment says. metering.test.cjs asserts this still matches.
    defaultCacheTtl: "5m",
  },

  google: {
    currency: "USD",
    // UNVERIFIED, and flagged as such on every line it touches. The live
    // Firestore pricing page redirects to Google Cloud pricing and did not
    // render the per-unit table (docs/unit-economics.md §2.1). These are the
    // widely published rates. It changes no conclusion — both modelled crews
    // sit entirely inside the free tier — but a rollup must say so rather
    // than imply a precision it does not have.
    verified: false,
    firestoreRead: 0.06 / 1e5,
    firestoreWrite: 0.18 / 1e5,
    firestoreStoredGiBMonth: 0.026,
    storageGiBMonth: 0.026,
    freeTier: { readsPerDay: 50000, writesPerDay: 20000, storedGiB: 1, egressGiBPerMonth: 10 },
    source: "widely published Firestore/Storage rates; page did not render, see docs/unit-economics.md §2.1",
  },

  // Not infrastructure — but it is 88% of Sam's cost per tenant, so leaving it
  // out of "the one place" would mean the break-even lives in a spreadsheet
  // nobody updates. `breakEven()` below is the reason this belongs here.
  labour: {
    currency: "CAD",
    supportHour: 50,
    provisioningHour: 45,
    provisioningHoursPerTenant: 10,
    amortizeMonths: 24,
    source: "docs/unit-economics.md §2.3 (ratified), §7.2",
  },

  plan: {
    currency: "CAD",
    baseMonthly: 89,
    shopMonthly: 189,
    holdMonthly: 19,
    annual: 890,
    overageCeiling: 25,
    assistantQuestionsIncluded: 200,
    assistantOveragePer100: 9,
    campaignSegmentsIncluded: 1500,
    campaignOveragePerSegment: 0.03,
    source: "docs/unit-economics.md §3",
  },
};

// ═══════════════════════════════════════════════════════════════════════════
// PART 2 · SEGMENTS — because a message is not a unit of cost
// ═══════════════════════════════════════════════════════════════════════════
// A carrier bills by SEGMENT. A segment holds 160 characters in GSM 03.38 and
// 70 in UCS-2, and ONE out-of-alphabet character forces the whole body to
// UCS-2. The em dash (U+2014) is in neither the GSM basic table nor its
// extension table, and `v2/src/lib/comms.svelte.js` contains 57 of them,
// `DaySheet.svelte` 121. Metering messages instead of segments under-counts
// this product's real traffic by roughly 40%.
//
// ── WHY THIS IS A SECOND COPY ─────────────────────────────────────────────
// `v2/src/lib/sms-encoding.js` already holds these tables, and this is
// deliberately a twin rather than an import. `functions/` is a separate deploy
// bundle with its own package.json and no build step; it cannot reach into the
// Svelte app's ESM source at runtime. The duplication is bounded (two string
// literals and three integers) and `metering.test.cjs` EVALUATES both files'
// table expressions and asserts they are character-identical, so the twin
// cannot silently drift. That test is the reason this copy is acceptable.
//
// PREFER THE PROVIDER'S NUMBER. Twilio returns `numSegments` on the message
// resource and `NumSegments` on the inbound webhook. When it is present it is
// authoritative and this counter is not consulted — the counter exists for the
// paths where it is absent, and for pre-send estimation.

const GSM7_BASIC_TABLE =
  '@£$¥èéùìòÇ\nØø\rÅå' +
  'Δ_ΦΓΛΩΠΨΣΘΞÆæßÉ' +
  ' !"#¤%&\'()*+,-./' +
  '0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNO' +
  'PQRSTUVWXYZÄÖÑÜ§' +
  '¿abcdefghijklmno' +
  'pqrstuvwxyzäöñüà';

const GSM7_EXTENDED_TABLE = '\f^{}\\[~]|€';

const GSM7_BASIC = new Set(GSM7_BASIC_TABLE);
const GSM7_EXTENDED = new Set(GSM7_EXTENDED_TABLE);

const GSM7_SINGLE = 160;
const GSM7_MULTI = 153;
const UCS2_SINGLE = 70;
const UCS2_MULTI = 67;

/** The server's own body ceiling, mirrored from functions/index.js twilioSend. */
const SERVER_BODY_LIMIT = 1600;

/** True when every character of `text` is billable as GSM-7. Empty is true. */
function isGsm7(text) {
  const s = String(text == null ? "" : text);
  for (const ch of s) if (!GSM7_BASIC.has(ch) && !GSM7_EXTENDED.has(ch)) return false;
  return true;
}

function septetsOf(s) {
  let n = 0;
  for (const ch of s) n += GSM7_EXTENDED.has(ch) ? 2 : 1;
  return n;
}

function segmentsFor(units, single, multi) {
  if (units <= 0) return 0;
  return units <= single ? 1 : Math.ceil(units / multi);
}

/**
 * What a body costs, counted the way a carrier counts.
 * @returns {{encoding:'GSM-7'|'UCS-2', chars:number, units:number,
 *            segments:number, perSegment:number, overServerLimit:boolean}}
 */
function smsSegments(text) {
  const s = String(text == null ? "" : text);
  const gsm = isGsm7(s);
  const units = gsm ? septetsOf(s) : [...s].reduce((n, ch) => n + (ch.codePointAt(0) > 0xffff ? 2 : 1), 0);
  const single = gsm ? GSM7_SINGLE : UCS2_SINGLE;
  const multi = gsm ? GSM7_MULTI : UCS2_MULTI;
  const segments = segmentsFor(units, single, multi);
  return {
    encoding: gsm ? "GSM-7" : "UCS-2",
    chars: [...s].length,
    units,
    segments,
    perSegment: segments > 1 ? multi : single,
    overServerLimit: s.length > SERVER_BODY_LIMIT,
  };
}

/**
 * Segments for a send, preferring the provider's own count.
 * `reported` is Twilio's `numSegments` / `NumSegments`, which arrives as a
 * STRING and has been observed absent on error paths.
 * @returns {{segments:number, basis:'provider'|'counted'}}
 */
function segmentsOf(reported, body) {
  const n = Number(reported);
  if (Number.isFinite(n) && n > 0) return { segments: Math.round(n), basis: "provider" };
  return { segments: smsSegments(body).segments, basis: "counted" };
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 3 · REGION — the only thing a phone number is allowed to become
// ═══════════════════════════════════════════════════════════════════════════
// A phone number is customer PII. A four-value enum derived from it is not.
// `regionOf()` is the ONLY door between the two, it is one-way, and nothing
// downstream of it ever sees the number. That is constraint 1, expressed as a
// function rather than as a promise.

const REGIONS = ["CA", "US", "intl", "unknown"];

/**
 * Canadian NPAs (area codes). NANP splits +1 between Canada and the US, and
 * the split decides whether a segment costs $0.0163–$0.0175 or $0.0118–$0.0133
 * — a 40% difference, so it is worth a table.
 *
 * asOf 2026-08-02. New NPAs are added to the plan years before they go live;
 * a missing one degrades a Canadian number to "US" and under-states its cost
 * by ~30%, which is why `NPA_TABLE_ASOF` is exported and stamped on rollups.
 */
const CA_AREA_CODES = new Set([
  "204", "226", "236", "249", "250", "263", "289",
  "306", "343", "354", "365", "367", "368", "382", "387",
  "403", "416", "418", "428", "431", "437", "438", "450", "468", "474",
  "506", "514", "519", "548", "579", "581", "584", "587",
  "604", "613", "639", "647", "672", "683",
  "705", "709", "742", "753", "778", "780", "782",
  "807", "819", "825", "867", "873", "879",
  "902", "905",
]);
const NPA_TABLE_ASOF = "2026-08-02";

/**
 * E.164 → closed enum. Never returns, logs or stores the number.
 * @param {string} e164
 * @returns {'CA'|'US'|'intl'|'unknown'}
 */
function regionOf(e164) {
  const s = String(e164 == null ? "" : e164).trim();
  if (!/^\+[1-9]\d{6,15}$/.test(s)) return "unknown";
  if (s[1] !== "1") return "intl";
  const npa = s.slice(2, 5);
  if (npa.length !== 3) return "unknown";
  return CA_AREA_CODES.has(npa) ? "CA" : "US";
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 4 · THE COUNTER NAMESPACE — closed, flat, and readable aloud
// ═══════════════════════════════════════════════════════════════════════════
// Keys are built by functions, never by string concatenation at a call site,
// so a typo is a crash at build time rather than a counter nobody ever reads.
// The separator is `/` and not `.` on purpose: Firestore treats a dotted key
// in update() as a field PATH, and a plan that accidentally became a path
// would write into the wrong shape. Plans are flat; `nest()` converts to the
// nested map Firestore merges.

/** Send classes, from docs/unit-economics.md §4.5. The ONLY three. */
const SEND_CLASSES = ["ops", "bulk", "ai"];

/**
 * `ops`  — on-the-way, running late, live thread reply, day sheet.
 *          NEVER blocked at any counter value, at any dollar figure. The
 *          product's covenant is that the software never stops a crew telling
 *          a customer they are late.
 * `bulk` — campaigns. The only class that hard-stops, and it stops BEFORE the
 *          first send of a run: a half-sent blast is worse than a refused one.
 * `ai`   — assistant-initiated. Stops at a dollar ceiling; an AI turn is never
 *          urgent.
 */
const SEND_CLASS_POLICY = {
  ops: { blockable: false, why: "operational — a late crew must always be able to say so" },
  bulk: { blockable: true, why: "campaign — refuse the whole run, never half of it" },
  ai: { blockable: true, why: "assistant — never urgent" },
};

const K = {
  smsOutMsg: (r) => `sms/out/${r}/msg`,
  smsOutSeg: (r) => `sms/out/${r}/seg`,
  smsOutClassSeg: (r, c) => `sms/out/${r}/class/${c}/seg`,
  smsOutDelivered: (r) => `sms/out/${r}/delivered/msg`,
  smsOutFailed: (r) => `sms/out/${r}/failed/msg`,
  // The A2P silent-failure trap: carrier-filtered messages that the app shows
  // as "sent". Separate from `failed` because the remedy is different.
  smsOutBlocked: (r) => `sms/out/${r}/blocked/msg`,
  smsInMsg: (r) => `sms/in/${r}/msg`,
  smsInSeg: (r) => `sms/in/${r}/seg`,
  smsInMediaMsg: (r) => `sms/in/${r}/mediaMsg`,

  aiCalls: "ai/calls",
  aiTurns: "ai/turns",
  aiTokIn: "ai/tok/in",
  aiTokOut: "ai/tok/out",
  aiTokCacheWrite: "ai/tok/cacheWrite",
  aiTokCacheRead: "ai/tok/cacheRead",
  aiCostMicros: "ai/costMicros",
  // HONESTY COUNTERS. `ai.js:337` returns usage only on the no-tool-use exit;
  // the MAX_TOOL_TURNS exhaustion path (:361-367) returns none at all — so the
  // most expensive questions are exactly the ones a naive meter misses. These
  // two make that visible instead of invisible.
  aiUsageMissing: "ai/usageMissing",
  aiTurnsCapped: "ai/turnsCapped",
  aiModelUnpriced: "ai/modelUnpriced",

  storeBytes: "store/bytes",
  storeObjects: "store/objects",

  metaEvents: "meta/events",
  metaUnknown: (kind) => `meta/unknown/${kind}`,
};

/** Every counter prefix this module will ever write. Anything else is a bug. */
const COUNTER_PREFIXES = ["sms/", "ai/", "store/", "meta/"];

// ═══════════════════════════════════════════════════════════════════════════
// PART 5 · WRITE POINTS AND THE HONESTY MECHANISM
// ═══════════════════════════════════════════════════════════════════════════
// Constraint 3 in mechanical form. Each entry says where money leaves the
// building, what it emits, and whether the hook is actually installed.
// `verifyWiring()` reads the real files and reports drift. Nothing in this
// module trusts a status flag on its own.
//
// ── WHY EACH ENTRY CARRIES ITS OWN MARKER (2026-08-03) ────────────────────
// `verifyWiring()` used to ask two questions of the source file: does it
// require this module, and does it name this entry's `call`. That was not a
// test, it was a coincidence detector. Three of the seven entries below name
// `planSmsOut`, so the moment ONE of them was wired the other two flipped to
// "wired" too — the file requires metering.js and the string `planSmsOut`
// appears in it, which is all the check ever asked. A honesty mechanism that
// reports two unwired hooks as wired is worse than no honesty mechanism,
// because it is believed.
//
// So each entry now declares a MARKER that must appear verbatim in the file:
// a `METER — <id>` comment written at the call site itself. It cannot be
// satisfied from somewhere else in the file by accident, it is greppable, and
// it puts the write point's own id next to the line that does the work.
const MARKER_PREFIX = "METER — ";

/** The exact comment text a wired call site must carry. */
function markerFor(id) { return MARKER_PREFIX + "`" + id + "`"; }

const WIRE_STATUS = ["planned", "wired"];

const WRITE_POINTS = [
  {
    id: "sms.out.twilioSend",
    file: "functions/index.js",
    anchor: "tw.messages.create in twilioSend",
    emits: ["sms/out/*"],
    call: "planSmsOut",
    status: "wired",              // 2026-08-03 — functions/index.js meterEvent("out", …)
    units: "sent.numSegments — NOT body.length, NOT the client's estimate",
    idempotency:
      "None needed. A client retry of twilioSend produces a NEW MessageSid and a genuinely " +
      "second charge, so counting each accepted create is correct.",
    note:
      "Count HERE and never in twilioStatus. The status callback fires on every transition " +
      "(queued → sent → delivered), so one outbound SMS produces 3–5 webhook deliveries and " +
      "incrementing there multiplies the bill 3–5×.",
  },
  {
    id: "sms.out.inboundForward",
    file: "functions/index.js",
    anchor: "owner forward inside twilioInbound",
    emits: ["sms/out/*"],
    call: "planSmsOut",
    status: "wired",              // 2026-08-03 — inside the forward's own try, after create
    units: "one event per NOTIFY_PHONES recipient",
    idempotency: "Sits inside the inbound handler, AFTER the `if (!isFreshInbound) return` " +
      "early exit, so a Twilio retry never reaches it — the forward's own dedupe is the " +
      "meter's dedupe, and there is exactly one guard rather than two that can disagree.",
    note: "In Canada an inbound segment already costs ~1.75× an outbound one; forwarding it to " +
      "the owner adds an outbound on top. This is the second most expensive habit in the product.",
  },
  {
    id: "sms.out.notifyOwner",
    file: "functions/index.js",
    anchor: "notifyOwnerSMS",
    emits: ["sms/out/*"],
    call: "planSmsOut",
    status: "wired",              // 2026-08-03 — one hook in notifyOwnerSMS covers all twelve
    units: "one event per NOTIFY_PHONES recipient, per call site",
    idempotency: "None; each create is a real charge.",
    note:
      "TWELVE call sites, no statusCallback, and it slices the body to 320 characters — which in " +
      "UCS-2 is FIVE segments. This is the single largest unmetered outbound surface in the tree " +
      "and it is invisible to the operator because nothing renders it.",
  },
  {
    id: "sms.in",
    file: "functions/index.js",
    anchor: "inbound message transaction (threadRef.collection('messages').doc(sid))",
    emits: ["sms/in/*"],
    call: "planSmsIn",
    status: "wired",              // 2026-08-03 — after the commit, behind isFreshInbound
    units: "req.body.NumSegments — read at the meter call site; the handler's own logic still " +
      "only needs NumMedia",
    idempotency:
      "The MessageSid dedupe, borrowed rather than duplicated — but from OUTSIDE the " +
      "transaction, which is a deliberate change from what this entry used to prescribe. It " +
      "said to put the increment inside the inbound transaction, where it would inherit " +
      "exactly-once for free. It is written after the commit instead, behind the same " +
      "`isFreshInbound` flag, because inside the transaction a failed counter write ABORTS THE " +
      "TRANSACTION THAT WAS SAVING A CUSTOMER'S TEXT, and twilioInbound answers a webhook under " +
      "a 15-second deadline. What is given up is the instance dying between commit and counter: " +
      "one uncounted message, no lost message. That is the right way round.",
    note: "Inbound is the expensive direction in Canada. Metering it is not optional.",
  },
  {
    id: "sms.outcome",
    file: "functions/index.js",
    anchor: "twilioStatus",
    emits: ["sms/out/*/delivered|failed|blocked"],
    call: "planSmsOutcome",
    status: "planned",
    units: "OUTCOMES ONLY — never segments",
    idempotency: "Outcome counters are incremented once per terminal status; non-terminal " +
      "transitions must be ignored or the 3–5 callbacks per message inflate the count.",
    note:
      "Also persist req.body.ErrorCode here. Today the handler writes only {status}, so error " +
      "30034 (unregistered A2P sender) — the exact failure a new tenant hits for their first two " +
      "weeks — is discarded, and the app shows 'undelivered' with no reason anywhere in the " +
      "product or in Cloud Logging.",
  },
  {
    id: "ai.turn",
    file: "functions/ai.js",
    anchor: "inside the messages.create loop in aiChat",
    emits: ["ai/*"],
    call: "planAiTurn",
    status: "planned",
    units: "resp.usage per LOOP ITERATION, not per question",
    idempotency: "None. A retried POST re-runs the whole loop at full cost, and that cost is real.",
    note:
      "Accumulate across the loop and write ONCE at the end of the request — eight model calls, " +
      "one Firestore write. Both exits must be covered: the no-tool-use exit returns usage, the " +
      "MAX_TOOL_TURNS exhaustion exit returns none, and that second one is the expensive shape.",
  },
  {
    id: "storage.mms",
    file: "functions/media-rehost.js",
    anchor: "bucket.file(path).save(buf)",
    emits: ["store/bytes", "store/objects"],
    call: "planStorage",
    status: "planned",
    units: "buf.length",
    idempotency: "The object path is deterministic per (sid, index), so a retry overwrites rather " +
      "than adds. Counting on every save over-counts a retry; acceptable, and small.",
    note: "This is the ONLY storage path with a function in it.",
  },
];

/**
 * COST PATHS WITH NO METER, DECLARED. This array is the difference between a
 * meter and a lie. Anything here is reported as `null` by `usageBlock()` and
 * appears in `unknown[]` on every rollup, with its magnitude, forever, until
 * somebody either wires it or writes down why it can never be wired.
 */
const UNMETERED = [
  {
    id: "firestore.reads",
    why:
      "There is no server hook. The Svelte app reads Firestore directly through the client SDK; " +
      "no Cloud Function is in the path, and a Firestore trigger per read does not exist as a " +
      "concept. The only true source is the GCP billing export.",
    basis: "modelled",
    magnitude: "immaterial — both modelled crews sit inside the 50,000 reads/day free tier " +
      "(a 12-seat crew reaches ~74% of it, which is a ceiling to watch, not a bill)",
    fix: "Model it, or read it from the billing export monthly. Do not instrument it.",
  },
  {
    id: "firestore.writes",
    why: "Same — patchData writes come from the browser, not from a function.",
    basis: "modelled",
    magnitude: "immaterial — ~1,500/mo small crew, ~5,000/mo large, against 20,000/day free",
    fix: "Same as reads.",
  },
  {
    id: "storage.browserUploads",
    why:
      "v2/src/lib/photos.js calls uploadBytesResumable straight from the browser, so no function " +
      "sees the bytes. A Cloud Storage object.finalize trigger WOULD see them and is the one " +
      "place a trigger is defensible, because photo uploads are rare relative to mutations.",
    basis: "modelled",
    magnitude: "small — ~$0.10/mo small crew, ~$0.57/mo large, growing to 3.7–22 GB by year 3",
    fix: "Either an object.finalize trigger on photos/**, or a nightly bucket-size read. The " +
      "nightly read is one number a day and is the cheaper honest answer.",
  },
  {
    id: "fn.invocations",
    why: "A Cloud Functions platform metric. The app cannot see its own invocation count without " +
      "counting invocations, which is itself an invocation.",
    basis: "unknown",
    magnitude: "immaterial — 2M invocations/month free tier, nowhere near reached",
    fix: "Cloud Monitoring, if it ever matters. It does not yet.",
  },
  {
    id: "sms.carrierAttribution",
    why:
      "Twilio does not report the RECIPIENT's carrier at send time, and the two sourced " +
      "pass-through tables disagree by up to 84% on Bell. A per-carrier cost cannot be computed " +
      "from anything this code can see.",
    basis: "band",
    magnitude: "material — the band is 12% wide on the Canadian outbound blend ($0.0163 to " +
      "$0.018332) and 3.4x wide on inbound ($0.0083 to $0.028442)",
    fix:
      "The only real fix is a nightly reconcile against Twilio's Usage Records, matching on " +
      "MessageSid. The sid ledger already exists: every outbound message doc stores twilioSid. " +
      "Until that runs, `providerCost` is a band and must be printed as one.",
  },
  {
    id: "sms.providerCost",
    why:
      "Twilio populates `price` only AFTER the send completes and never carries it on the status " +
      "callback either, so no synchronous code path can know what a message actually cost.",
    basis: "two-phase",
    magnitude: "material — segments × sticker rate under-states the real Canadian bill by ~96% " +
      "outbound and ~240% inbound, because pass-through nearly doubles (outbound) or more than " +
      "triples (inbound) the base rate",
    fix: "Phase one counts segments at send time (this module). Phase two backfills real cost " +
      "from a nightly Usage Records reconcile. Anyone who ships phase one and calls the result " +
      "dollars will be wrong by roughly 2×.",
  },
  {
    id: "support.minutes",
    why:
      "Not a tenant-side fact at all. Support time is Sam's, and it is 88% of his cost per " +
      "tenant. It is derived in the control plane from support-session durations plus manually " +
      "logged calls — this module only supplies the rate so the break-even math has one home.",
    basis: "control-plane",
    magnitude: "DOMINANT — $50/hr against $89/mo revenue. Every other line on this page is " +
      "smaller than the error bar on this one.",
    fix: "docs/control-plane.md §2.6. Nothing to do here.",
  },
];

/**
 * Does the tree agree with the declarations?
 *
 * @param {Record<string,string>} sources  { "functions/index.js": "<file text>", ... }
 * @returns {{wired:string[], unwired:string[], drifted:Array<{id,declared,observed}>,
 *            missingSource:string[]}}
 *
 * "Observed" means the file both requires this module AND names the plan
 * builder. That is deliberately a weak check — it proves a hook exists, not
 * that it is correct — because a strong check would need the emulator and
 * would therefore not run, and a test that does not run is a comment.
 */
function verifyWiring(sources) {
  const src = sources || {};
  const wired = [];
  const unwired = [];
  const drifted = [];
  const missingSource = [];
  for (const wp of WRITE_POINTS) {
    const text = src[wp.file];
    if (typeof text !== "string") { missingSource.push(wp.file); continue; }
    // THREE conditions, ANDed, and the third is the one that makes this a
    // test rather than a coincidence detector: the call site must carry this
    // write point's OWN marker. Without it, every entry sharing a `call` with
    // a wired sibling reports itself wired. See the note above WIRE_STATUS.
    const requiresModule = /require\(["'`]\.\/metering(\.js)?["'`]\)/.test(text);
    const namesCall = new RegExp("\\b" + wp.call + "\\b").test(text);
    const hasMarker = text.indexOf(markerFor(wp.id)) !== -1;
    const observed = requiresModule && namesCall && hasMarker ? "wired" : "planned";
    (observed === "wired" ? wired : unwired).push(wp.id);
    if (observed !== wp.status) drifted.push({ id: wp.id, declared: wp.status, observed });
  }
  return { wired, unwired, drifted, missingSource };
}

/** The set of counter prefixes that currently have a live hook behind them. */
function meteredPrefixes() {
  const out = new Set();
  for (const wp of WRITE_POINTS) if (wp.status === "wired") for (const e of wp.emits) out.add(e.split("*")[0]);
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 6 · PLANS — build deltas, merge them, write once
// ═══════════════════════════════════════════════════════════════════════════

function emptyPlan() { return Object.create(null); }

function bump(plan, key, delta) {
  if (!Number.isFinite(delta) || delta === 0) return plan;
  plan[key] = (plan[key] || 0) + delta;
  return plan;
}

/** Merge any number of plans left to right. Pure; inputs untouched. */
function mergePlans(...plans) {
  const out = emptyPlan();
  for (const p of plans) {
    if (!p) continue;
    for (const k of Object.keys(p)) bump(out, k, p[k]);
  }
  return out;
}

/**
 * ONE OUTBOUND SMS.
 * @param {{toE164?:string, region?:string, reportedSegments?:*, body?:string,
 *          sendClass?:'ops'|'bulk'|'ai'}} ev
 */
function planSmsOut(ev) {
  const e = ev || {};
  const region = e.region && REGIONS.includes(e.region) ? e.region : regionOf(e.toE164);
  const cls = SEND_CLASSES.includes(e.sendClass) ? e.sendClass : "ops";
  const { segments } = segmentsOf(e.reportedSegments, e.body);
  const plan = emptyPlan();
  bump(plan, K.smsOutMsg(region), 1);
  bump(plan, K.smsOutSeg(region), segments);
  bump(plan, K.smsOutClassSeg(region, cls), segments);
  bump(plan, K.metaEvents, 1);
  // A segment we counted ourselves against a body we could not see is a
  // segment we do not actually know. Say so.
  if (segments === 0) bump(plan, K.metaUnknown("sms.out.segments"), 1);
  return plan;
}

/**
 * ONE INBOUND SMS/MMS. Call INSIDE the existing dedupe transaction.
 * @param {{fromE164?:string, region?:string, reportedSegments?:*, body?:string, numMedia?:*}} ev
 */
function planSmsIn(ev) {
  const e = ev || {};
  const region = e.region && REGIONS.includes(e.region) ? e.region : regionOf(e.fromE164);
  const { segments } = segmentsOf(e.reportedSegments, e.body);
  const media = Math.max(0, Math.round(Number(e.numMedia) || 0));
  const plan = emptyPlan();
  bump(plan, K.smsInMsg(region), 1);
  bump(plan, K.smsInSeg(region), segments);
  if (media > 0) bump(plan, K.smsInMediaMsg(region), 1);
  bump(plan, K.metaEvents, 1);
  if (segments === 0) bump(plan, K.metaUnknown("sms.in.segments"), 1);
  return plan;
}

/**
 * Twilio error codes that mean CARRIER FILTERED, not "network hiccup". These
 * are the A2P silent-failure trap: the API returned 200, the app rendered
 * "sent", and the message died at the carrier.
 *   30034 — unregistered A2P 10DLC sender
 *   30032 — toll-free number not verified
 *   30007 — carrier filtered (spam heuristics)
 *   30003/30005 — unreachable / unknown destination handset
 *   21610 — recipient has opted out (the one code this codebase already knows,
 *           matched by a regex in campaigns.svelte.js)
 */
const BLOCKED_ERROR_CODES = new Set(["30034", "30032", "30007", "21610"]);
const TERMINAL_STATUSES = new Set(["delivered", "undelivered", "failed"]);

/**
 * A TERMINAL delivery outcome. OUTCOMES ONLY — this never touches a segment
 * counter, because twilioStatus fires 3–5 times per message.
 * @param {{status?:string, errorCode?:*, toE164?:string, region?:string}} ev
 */
function planSmsOutcome(ev) {
  const e = ev || {};
  const status = String(e.status || "").toLowerCase();
  if (!TERMINAL_STATUSES.has(status)) return emptyPlan();
  const region = e.region && REGIONS.includes(e.region) ? e.region : regionOf(e.toE164);
  const code = e.errorCode == null ? "" : String(e.errorCode);
  const plan = emptyPlan();
  if (status === "delivered") bump(plan, K.smsOutDelivered(region), 1);
  else if (BLOCKED_ERROR_CODES.has(code)) bump(plan, K.smsOutBlocked(region), 1);
  else bump(plan, K.smsOutFailed(region), 1);
  return plan;
}

/**
 * The dollar cost of one Anthropic response, in MICROS of RATES.ai.currency.
 *
 * @param {*} usage  the `usage` object off the API response
 * @param {string} model
 * @param {string} [cacheTtl]
 * @returns {{micros:number|null, priced:boolean, reason?:string}}
 *
 * `micros: null` when the model is not in the rate table. It does NOT return
 * zero: an unpriced model that meters as free is exactly how a model migration
 * turns into a silent margin event.
 */
function aiCostMicros(usage, model, cacheTtl) {
  const rate = RATES.ai.models[model];
  if (!rate) return { micros: null, priced: false, reason: "model-unpriced" };
  if (!usage || typeof usage !== "object") return { micros: null, priced: false, reason: "usage-missing" };
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const inTok = num(usage.input_tokens);
  const outTok = num(usage.output_tokens);
  const cw = num(usage.cache_creation_input_tokens);
  const cr = num(usage.cache_read_input_tokens);
  const ttl = RATES.ai.cacheWriteMultiplier[cacheTtl] ? cacheTtl : RATES.ai.defaultCacheTtl;
  const dollars =
    inTok * rate.in +
    outTok * rate.out +
    cw * rate.in * RATES.ai.cacheWriteMultiplier[ttl] +
    cr * rate.in * RATES.ai.cacheReadMultiplier;
  return { micros: Math.round(dollars * 1e6), priced: true };
}

/**
 * ONE ITERATION of the aiChat loop.
 * @param {{usage?:*, model?:string, cacheTtl?:string, capped?:boolean, firstOfRequest?:boolean}} ev
 */
function planAiTurn(ev) {
  const e = ev || {};
  const plan = emptyPlan();
  if (e.firstOfRequest) bump(plan, K.aiCalls, 1);
  bump(plan, K.aiTurns, 1);
  bump(plan, K.metaEvents, 1);
  if (e.capped) bump(plan, K.aiTurnsCapped, 1);

  const u = e.usage;
  if (!u || typeof u !== "object") {
    // The MAX_TOOL_TURNS exit. Tokens were spent and we do not know how many.
    bump(plan, K.aiUsageMissing, 1);
    bump(plan, K.metaUnknown("ai.usage"), 1);
    return plan;
  }
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  bump(plan, K.aiTokIn, num(u.input_tokens));
  bump(plan, K.aiTokOut, num(u.output_tokens));
  bump(plan, K.aiTokCacheWrite, num(u.cache_creation_input_tokens));
  bump(plan, K.aiTokCacheRead, num(u.cache_read_input_tokens));

  const cost = aiCostMicros(u, e.model, e.cacheTtl);
  if (cost.priced) bump(plan, K.aiCostMicros, cost.micros);
  else { bump(plan, K.aiModelUnpriced, 1); bump(plan, K.metaUnknown("ai.model"), 1); }
  return plan;
}

/** Bytes written to Cloud Storage by a function. */
function planStorage(ev) {
  const e = ev || {};
  const bytes = Math.max(0, Math.round(Number(e.bytes) || 0));
  const plan = emptyPlan();
  if (bytes > 0) { bump(plan, K.storeBytes, bytes); bump(plan, K.storeObjects, 1); }
  bump(plan, K.metaEvents, 1);
  return plan;
}

// ── Day keys ───────────────────────────────────────────────────────────────
// A usage day is a BILLING day, and billing days belong to the operator, not
// to UTC. `docs/DONE.md` gate 1.1 is a live bug of exactly this shape — an
// evening payout stamped in UTC lands on tomorrow's ledger and underpays a
// crew member a full day. The meter refuses to repeat it: the timezone is a
// required argument, and when the caller has none it is recorded as UTC AND
// flagged, rather than silently defaulted to America/Toronto (gate 3.8: an
// operator can set their own timezone, and three places hardcode Toronto).

const METER_TZ_FALLBACK = "UTC";

/**
 * @param {number|Date} at
 * @param {string} [timeZone] IANA zone, e.g. "America/Toronto"
 * @returns {{day:string, month:string, timeZone:string, tzAssumed:boolean}}
 */
function periodKeys(at, timeZone) {
  const d = at instanceof Date ? at : new Date(Number(at) || 0);
  const tzAssumed = !timeZone;
  const zone = timeZone || METER_TZ_FALLBACK;
  let day;
  try {
    // en-CA renders ISO-shaped YYYY-MM-DD, which is the only locale that does
    // so without post-processing.
    day = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    }).format(d);
  } catch (_e) {
    // An invalid zone must not take down a send. Fall back and say so.
    day = new Intl.DateTimeFormat("en-CA", {
      timeZone: METER_TZ_FALLBACK, year: "numeric", month: "2-digit", day: "2-digit",
    }).format(d);
    return { day, month: day.slice(0, 7), timeZone: METER_TZ_FALLBACK, tzAssumed: true };
  }
  return { day, month: day.slice(0, 7), timeZone: zone, tzAssumed };
}

/**
 * Document paths. Written with an explicit tenantId even under
 * project-per-tenant, where the project IS the tenant and the id is
 * redundant — because `docs/control-plane.md` §2.4 is emphatic that the shape
 * which survives the shared-infrastructure migration is the one that already
 * carries the tenant, and retrofitting a path prefix later is the difference
 * between an afternoon and a quarter.
 */
function dayDocPath(tenantId, dayKey) { return `usage/${tenantId}/days/${dayKey}`; }
function monthDocPath(tenantId, monthKey) { return `usage/${tenantId}/months/${monthKey}`; }

/** Flat `a/b/c` keys → the nested map Firestore merges. */
function nest(plan) {
  const out = {};
  for (const key of Object.keys(plan || {})) {
    const parts = key.split("/");
    let node = out;
    for (let i = 0; i < parts.length - 1; i++) {
      if (typeof node[parts[i]] !== "object" || node[parts[i]] === null) node[parts[i]] = {};
      node = node[parts[i]];
    }
    node[parts[parts.length - 1]] = plan[key];
  }
  return out;
}

/** The inverse. Used to read a day document back into a flat counter map. */
function flatten(obj, prefix, into) {
  const out = into || Object.create(null);
  for (const key of Object.keys(obj || {})) {
    const v = obj[key];
    const path = prefix ? prefix + "/" + key : key;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, path, out);
    else if (typeof v === "number" && Number.isFinite(v)) out[path] = v;
  }
  return out;
}

/**
 * Turn a plan into the ONE Firestore write.
 *
 * @param {*} ref        a DocumentReference (or a transaction-bound writer)
 * @param {*} plan       flat counter deltas
 * @param {*} FieldValue admin.firestore.FieldValue, injected
 * @param {{stamp?:object, tx?:*}} [opts]
 * @returns {boolean} whether a write was issued
 *
 * FAIL OPEN is the caller's job and it is not optional: `functions/tenant.js`
 * already writes the rule down — "a settings read that fails must never take
 * down a payment link". A meter write that throws must never take down a text.
 * Wrap every call site in try/catch and log; never `await` it in a way that
 * can reject into the response path.
 */
function applyPlan(ref, plan, FieldValue, opts) {
  const keys = Object.keys(plan || {});
  if (keys.length === 0) return false;
  const payload = {};
  for (const k of keys) payload[k] = FieldValue.increment(plan[k]);
  const doc = nest(payload);
  const stamp = (opts && opts.stamp) || {};
  const body = Object.assign(doc, stamp);
  if (opts && opts.tx) opts.tx.set(ref, body, { merge: true });
  else ref.set(body, { merge: true });
  return true;
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 7 · THE ROLLUP AND THE COST
// ═══════════════════════════════════════════════════════════════════════════

/** Sum a list of day documents (nested or already-flat) into one flat map. */
function sumDays(days) {
  const out = Object.create(null);
  for (const d of days || []) {
    const flat = d && typeof d === "object" ? flatten(d) : null;
    if (!flat) continue;
    for (const k of Object.keys(flat)) {
      if (!COUNTER_PREFIXES.some((p) => k.startsWith(p))) continue; // ignore stamps
      out[k] = (out[k] || 0) + flat[k];
    }
  }
  return out;
}

function get(flat, key) { return Number(flat && flat[key]) || 0; }

/**
 * WHAT THIS PERIOD COST.
 *
 * @param {Record<string,number>} flat  counters, from sumDays()
 * @param {{fx?:Record<string,number>, days?:number, storageBytesLevel?:number|null,
 *          firestoreReads?:number|null, firestoreWrites?:number|null}} [opts]
 * @returns {{
 *   asOf:string, currencies:Record<string,{low:number,high:number}>,
 *   grandTotal:{low:number,high:number,currency:string}|null,
 *   lines:Array<object>, unknown:Array<object>, coverage:object
 * }}
 *
 * Every number is in currency UNITS (dollars), rounded to 6dp, because a
 * segment costs $0.0163 and rounding to cents would render the entire SMS line
 * as zero.
 */
function costOfCounters(flat, opts) {
  const o = opts || {};
  const counters = flat || {};
  const lines = [];
  const unknown = [];
  const totals = {};

  const addLine = (line) => {
    lines.push(line);
    if (line.cost) {
      const c = (totals[line.currency] = totals[line.currency] || { low: 0, high: 0 });
      c.low += line.cost.low;
      c.high += line.cost.high;
    }
  };
  const addUnknown = (u) => unknown.push(u);

  // ── SMS ──────────────────────────────────────────────────────────────────
  for (const dir of ["out", "in"]) {
    for (const region of REGIONS) {
      const key = dir === "out" ? K.smsOutSeg(region) : K.smsInSeg(region);
      const segs = get(counters, key);
      if (segs === 0) continue;
      const rate = RATES.sms[dir][region];
      if (!rate) {
        addUnknown({
          line: `sms.${dir}.${region}`, units: segs, unitType: "segment",
          reason: "no dated rate for this direction and region", magnitude: "material",
        });
        continue;
      }
      addLine({
        line: `sms.${dir}.${region}`, units: segs, unitType: "segment",
        unitCost: { low: rate.low, high: rate.high },
        cost: { low: round6(segs * rate.low), high: round6(segs * rate.high) },
        currency: RATES.sms.currency, currencyDisputed: RATES.sms.currencyDisputed,
        basis: "band — carrier attribution is unknowable at send time",
        payer: "tenant (own Twilio account under project-per-tenant)",
        source: rate.source,
      });
    }
  }

  // Inbound MMS — the product receives them (media-rehost) and sends none.
  for (const region of REGIONS) {
    const n = get(counters, K.smsInMediaMsg(region));
    if (n === 0) continue;
    const rate = RATES.sms.mmsIn[region];
    if (!rate) { addUnknown({ line: `mms.in.${region}`, units: n, unitType: "message", reason: "no dated rate", magnitude: "small" }); continue; }
    addLine({
      line: `mms.in.${region}`, units: n, unitType: "message",
      unitCost: { low: rate.low, high: rate.high },
      cost: { low: round6(n * rate.low), high: round6(n * rate.high) },
      currency: RATES.sms.currency, basis: "long code (low) to toll-free (high)",
      payer: "tenant", source: rate.source,
    });
  }

  // ── AI ───────────────────────────────────────────────────────────────────
  const aiMicros = get(counters, K.aiCostMicros);
  const aiTurns = get(counters, K.aiTurns);
  if (aiMicros > 0 || aiTurns > 0) {
    addLine({
      line: "ai.tokens", units: aiTurns, unitType: "model call",
      cost: { low: round6(aiMicros / 1e6), high: round6(aiMicros / 1e6) },
      currency: RATES.ai.currency,
      basis: "measured — priced from the provider's own usage object",
      payer: "SAM (his Anthropic key, in every tenancy model)",
      source: RATES.ai.models["claude-sonnet-4-5"].source,
    });
  }
  const missing = get(counters, K.aiUsageMissing);
  if (missing > 0) {
    addUnknown({
      line: "ai.usageMissing", units: missing, unitType: "model call",
      reason: "the MAX_TOOL_TURNS exit returns no usage object — tokens were spent and the " +
        "amount is not recoverable from the response",
      magnitude: "material — these are the LONGEST questions, so the miss is biased expensive",
    });
  }
  const unpriced = get(counters, K.aiModelUnpriced);
  if (unpriced > 0) {
    addUnknown({
      line: "ai.modelUnpriced", units: unpriced, unitType: "model call",
      reason: "the model id is not in RATES.ai.models — a migration happened without a rate",
      magnitude: "unbounded",
    });
  }

  // ── Storage ──────────────────────────────────────────────────────────────
  const level = o.storageBytesLevel;
  if (Number.isFinite(level) && level > 0) {
    const giB = level / (1024 ** 3);
    const c = round6(giB * RATES.google.storageGiBMonth);
    addLine({
      line: "storage.atRest", units: Math.round(level), unitType: "byte-month",
      cost: { low: c, high: c }, currency: RATES.google.currency,
      basis: "UNVERIFIED RATE — see RATES.google.verified",
      payer: "tenant project (Sam's COGS today)", source: RATES.google.source,
    });
  } else {
    const added = get(counters, K.storeBytes);
    addUnknown({
      line: "storage.atRest", units: added, unitType: "bytes added this period",
      reason: "storage is billed on the LEVEL, not the delta; no bucket-size reading was supplied " +
        "and browser uploads bypass every function",
      magnitude: "small — $0.10–$0.57/month at modelled volumes, but cumulative",
    });
  }

  // ── Firestore ────────────────────────────────────────────────────────────
  for (const [name, count, rate] of [
    ["firestore.reads", o.firestoreReads, RATES.google.firestoreRead],
    ["firestore.writes", o.firestoreWrites, RATES.google.firestoreWrite],
  ]) {
    if (Number.isFinite(count)) {
      const c = round6(count * rate);
      addLine({
        line: name, units: count, unitType: "operation", cost: { low: c, high: c },
        currency: RATES.google.currency, basis: "modelled input, UNVERIFIED rate",
        payer: "tenant project (Sam's COGS today)", source: RATES.google.source,
      });
    } else {
      addUnknown({
        line: name, units: null, unitType: "operation",
        reason: "no server hook exists — the client SDK talks to Firestore directly",
        magnitude: "immaterial — both modelled crews sit inside the free tier",
      });
    }
  }

  // ── The declared unmetered set, always echoed ────────────────────────────
  const wiring = new Set(WRITE_POINTS.filter((w) => w.status !== "wired").map((w) => w.id));
  for (const wp of WRITE_POINTS) {
    if (wp.status === "wired") continue;
    addUnknown({
      line: wp.id, units: null, unitType: "event",
      reason: "WRITE POINT NOT WIRED — " + wp.anchor + " in " + wp.file + " does not call " + wp.call,
      magnitude: "this class reports null, not zero",
    });
  }

  // ── Currency handling: never silently add USD to CAD ─────────────────────
  const currencies = {};
  for (const cur of Object.keys(totals)) {
    currencies[cur] = { low: round6(totals[cur].low), high: round6(totals[cur].high) };
  }
  let grandTotal = null;
  const curList = Object.keys(currencies);
  if (curList.length === 1) {
    grandTotal = { ...currencies[curList[0]], currency: curList[0] };
  } else if (curList.length > 1) {
    const fx = o.fx || null;
    const target = (fx && fx.target) || null;
    if (fx && target && curList.every((c) => c === target || Number.isFinite(fx[c]))) {
      let low = 0, high = 0;
      for (const c of curList) {
        const m = c === target ? 1 : fx[c];
        low += currencies[c].low * m;
        high += currencies[c].high * m;
      }
      grandTotal = { low: round6(low), high: round6(high), currency: target, fxApplied: true };
    } else {
      addUnknown({
        line: "total", units: null, unitType: "currency",
        reason: "costs are in " + curList.join(" and ") + " and no FX rate was supplied; adding " +
          "them would invent a number",
        magnitude: "the per-currency totals above are exact — only their SUM is unknown",
      });
    }
  }

  return {
    asOf: RATES.asOf,
    npaTableAsOf: NPA_TABLE_ASOF,
    shareBasis: CA_SHARE_BASIS,
    days: Number.isFinite(o.days) ? o.days : null,
    currencies,
    grandTotal,
    lines,
    unknown,
    coverage: {
      wiredWritePoints: WRITE_POINTS.filter((w) => w.status === "wired").map((w) => w.id),
      unwiredWritePoints: [...wiring],
      permanentlyUnmetered: UNMETERED.map((u) => u.id),
      complete: wiring.size === 0,
    },
  };
}

function round6(n) { return Math.round(n * 1e6) / 1e6; }

// ═══════════════════════════════════════════════════════════════════════════
// PART 8 · THE CONTROL-PLANE ENVELOPE ADAPTER
// ═══════════════════════════════════════════════════════════════════════════
// `docs/control-plane.md` §2.3: the receiver DROPS unknown keys, so producing
// a field this envelope does not name is silent data loss, and producing a
// zero where the truth is unknown is worse than dropping it. Every field the
// meter cannot fill is `null`, which `functions/controlPlane.js` `coerce()`
// passes through untouched — an unknown crosses the wire as an unknown and the
// console renders a blank rather than a reassuring zero.

/** The exact key list of TenantReport@1's `usage` block. Pinned by the test. */
const USAGE_BLOCK_KEYS = [
  "smsOut30d", "smsIn30d", "smsBlocked30d",
  "aiCalls30d", "aiInputTokens30d", "aiOutputTokens30d", "aiCostMicros30d",
  "storageBytes", "fnInvocations30d", "invoicesIssued30d", "activeClients30d",
  "meterCoverage",
];

/** The meta field. Everything else in the block is a measurement; this one is
 *  a measurement OF the measurements, and it is excluded from its own maths. */
const USAGE_META_KEYS = ["meterCoverage"];

/**
 * HOW MUCH OF THIS BLOCK IS REAL, 0–100.
 *
 * Defined over the block that was actually produced rather than over
 * `WRITE_POINTS`, and that is the whole design. A figure derived from the
 * wiring table says what the code BELIEVES is instrumented; a figure derived
 * from the block says what ARRIVED. Those differ exactly when a hook is
 * installed and silently returning nothing, which is the failure that a
 * coverage number exists to catch and the one a wiring-table reading would
 * report as 100%.
 *
 * The receiving console needs this because on its side of the wire a `null` is
 * ambiguous four ways — not metered, not sent, dropped by an old emitter, or
 * genuinely nothing happened. One integer next to the block collapses that: at
 * 100 a null is a real zero-activity answer; below it, every blank on the
 * screen has to be captioned "not measured" and no total may be presented as a
 * total.
 */
function meterCoverage(block) {
  const b = block || {};
  const measured = USAGE_BLOCK_KEYS.filter((k) => !USAGE_META_KEYS.includes(k));
  if (!measured.length) return 0;
  const known = measured.filter((k) => Number.isFinite(b[k])).length;
  return Math.round((known / measured.length) * 100);
}

/**
 * WHY EACH BLANK IS BLANK — the sentence behind every null in the block.
 *
 * `usageBlock()` is the honest number; this is the honest reason, and they are
 * separate because the envelope is numbers-only and a reason is prose. This
 * runs tenant-side: it goes in the emitter's log line and into `breakEven()`'s
 * caveats, so an operator reading Cloud Logging or a cost sheet is told which
 * lines are missing and how big they are, rather than reading a total that
 * quietly excludes them.
 *
 * Every entry comes from a DECLARATION — `WRITE_POINTS[].status` or the
 * `UNMETERED` table — never from an inference, so a field that goes dark
 * without either declaring it is reported as `unexplained`, which is itself the
 * finding.
 *
 * @param {object} block  the output of `usageBlock()`
 * @returns {Array<{field:string, reason:string, basis:string, magnitude:string, fix:string}>}
 */
function usageUnknowns(block) {
  const b = block || {};
  const byId = Object.create(null);
  for (const u of UNMETERED) byId[u.id] = u;
  const unwiredIds = new Set(WRITE_POINTS.filter((w) => w.status !== "wired").map((w) => w.id));

  // field → the declaration that explains its absence, in priority order.
  const EXPLAINS = {
    smsOut30d: ["sms.out.twilioSend", "sms.out.notifyOwner", "sms.out.inboundForward"],
    smsIn30d: ["sms.in"],
    smsBlocked30d: ["sms.outcome"],
    aiCalls30d: ["ai.turn"],
    aiInputTokens30d: ["ai.turn"],
    aiOutputTokens30d: ["ai.turn"],
    aiCostMicros30d: ["ai.turn"],
    storageBytes: ["storage.mms", "storage.browserUploads"],
    fnInvocations30d: ["fn.invocations"],
    invoicesIssued30d: [],
    activeClients30d: [],
  };

  const out = [];
  for (const field of USAGE_BLOCK_KEYS) {
    if (USAGE_META_KEYS.includes(field)) continue;
    if (Number.isFinite(b[field])) continue;
    const ids = EXPLAINS[field] || [];
    const declared = byId[ids.find((id) => byId[id])];
    const unwired = ids.filter((id) => unwiredIds.has(id));
    if (declared) {
      out.push({
        field, reason: declared.why, basis: declared.basis,
        magnitude: declared.magnitude, fix: declared.fix,
      });
    } else if (unwired.length) {
      const wp = WRITE_POINTS.find((w) => w.id === unwired[0]);
      out.push({
        field,
        reason: "the write point `" + unwired.join("`, `") + "` is declared but not installed" +
          (wp ? " — " + wp.file + ", " + wp.anchor : ""),
        basis: "unwired",
        magnitude: "unknown until the hook exists",
        fix: "install the hook and add its `" + MARKER_PREFIX.trim() + "` marker at the call site",
      });
    } else {
      // NOT a shrug. A null with no declaration behind it means the caller was
      // supposed to supply a level (`invoicesIssued30d`, `activeClients30d`)
      // and did not, and nothing in this module can tell whether that is a
      // wiring gap or a genuinely idle tenant. Saying so is the answer.
      out.push({
        field,
        reason: "no hook and no declaration — this field is supplied by the caller of " +
          "usageBlock() and none was passed",
        basis: "unexplained",
        magnitude: "unknown",
        fix: "pass it in `extras`, or add it to UNMETERED with a reason",
      });
    }
  }
  return out;
}

/**
 * @param {Record<string,number>} flat30d
 * @param {{storageBytesLevel?:number|null, fnInvocations30d?:number|null,
 *          invoicesIssued30d?:number|null, activeClients30d?:number|null}} [extras]
 */
function usageBlock(flat30d, extras) {
  const c = flat30d || {};
  const x = extras || {};
  const wired = new Set(WRITE_POINTS.filter((w) => w.status === "wired").map((w) => w.id));

  // A counter that no hook feeds is UNKNOWN, not zero. This is the single
  // most important line in the file.
  const smsOutKnown = wired.has("sms.out.twilioSend") || wired.has("sms.out.notifyOwner") ||
                      wired.has("sms.out.inboundForward");
  const smsInKnown = wired.has("sms.in");
  const outcomeKnown = wired.has("sms.outcome");
  const aiKnown = wired.has("ai.turn");

  const sumRegions = (keyFn) => REGIONS.reduce((n, r) => n + get(c, keyFn(r)), 0);
  const orNull = (known, value) => (known ? value : null);
  const num = (v) => (Number.isFinite(v) ? Math.round(v) : null);

  const block = {
    smsOut30d: orNull(smsOutKnown, sumRegions(K.smsOutSeg)),
    smsIn30d: orNull(smsInKnown, sumRegions(K.smsInSeg)),
    smsBlocked30d: orNull(outcomeKnown, sumRegions(K.smsOutBlocked)),
    aiCalls30d: orNull(aiKnown, get(c, K.aiCalls)),
    aiInputTokens30d: orNull(aiKnown, get(c, K.aiTokIn) + get(c, K.aiTokCacheWrite) + get(c, K.aiTokCacheRead)),
    aiOutputTokens30d: orNull(aiKnown, get(c, K.aiTokOut)),
    aiCostMicros30d: orNull(aiKnown, get(c, K.aiCostMicros)),
    // A LEVEL, not a delta — and one no function can see, so it arrives from
    // the caller or it arrives as null.
    storageBytes: num(x.storageBytesLevel),
    fnInvocations30d: num(x.fnInvocations30d),
    invoicesIssued30d: num(x.invoicesIssued30d),
    activeClients30d: num(x.activeClients30d),
    // Filled below, from the finished block — see meterCoverage().
    meterCoverage: 0,
  };
  block.meterCoverage = meterCoverage(block);
  return block;
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 9 · ENFORCEMENT — classify at the send site, never block a crew mid-job
// ═══════════════════════════════════════════════════════════════════════════
// This is an ethics decision wearing a function signature. The difference
// between "the software saved me from a surprise bill" and "the software
// stopped my crew telling a customer they were late" is entirely in this
// switch, and it is the reason `sendClass` must be validated on the SERVER and
// never taken from the client's word.

/**
 * @param {{sendClass?:string, monthCounters?:object, plan?:object,
 *          overageDollars?:number, resumed?:boolean}} req
 * @returns {{allow:boolean, reason:string, rung:string}}
 *
 * FAILS OPEN, ALWAYS. Every unexpected shape resolves to allow. A meter read
 * that throws is a Firestore blip, not an attacker — and `functions/tenant.js`
 * already writes the precedent down. Contrast the deliberately fail-CLOSED
 * paths (refusing to send without CWC_APP_SECRET, refusing an unverifiable
 * status callback): those guard against a person. This one guards against a
 * number, and a number is never worth a silent outage.
 */
function decide(req) {
  const r = req || {};
  const cls = SEND_CLASSES.includes(r.sendClass) ? r.sendClass : "ops";
  const policy = SEND_CLASS_POLICY[cls];
  if (!policy.blockable) return { allow: true, reason: "operational traffic is never blocked", rung: "none" };
  if (r.resumed === true) return { allow: true, reason: "operator replied GO this month", rung: "resumed" };

  const planRates = (r.plan && typeof r.plan === "object") ? r.plan : RATES.plan;
  const ceiling = Number(planRates.overageCeiling);
  const overage = Number(r.overageDollars);
  if (Number.isFinite(ceiling) && Number.isFinite(overage) && overage >= ceiling) {
    return {
      allow: false,
      reason: "overage reached $" + ceiling + " — " + cls + " paused. Inbound, the STOP keyword " +
        "path, and all operational sending are untouched.",
      rung: "hard-stop",
    };
  }
  return { allow: true, reason: "under ceiling", rung: "ok" };
}

/**
 * The soft-limit ladder. Returns which rung a usage level is on, and who — if
 * anyone — is told. 50% is deliberately silent: silence is a feature.
 */
function ladderRung(used, allowance) {
  const u = Number(used), a = Number(allowance);
  if (!Number.isFinite(u) || !Number.isFinite(a) || a <= 0) return { rung: "unknown", tell: "nobody" };
  const pct = (u / a) * 100;
  if (pct >= 150) return { rung: "150", tell: "sam", pct };
  if (pct >= 100) return { rung: "100", tell: "operator-sms", pct };
  if (pct >= 80) return { rung: "80", tell: "operator-inapp", pct };
  return { rung: "under", tell: "nobody", pct };
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 10 · BREAK-EVEN — the question the whole module exists to answer
// ═══════════════════════════════════════════════════════════════════════════
// "At what usage does a tenant stop being profitable?" It lives in code rather
// than in a spreadsheet so that `docs/METERING.md` can quote a computed number
// and `metering.test.cjs` can pin it — which means the day someone edits the
// rate table, the doc's numbers are provably still the doc's numbers or the
// test goes red.

/**
 * @param {{priceMonthly?:number, supportHours?:number, googleMonthly?:number,
 *          aiCostPerQuestionLow?:number, aiCostPerQuestionHigh?:number,
 *          provisioningAmortized?:boolean, segmentsPerJob?:number}} [assume]
 */
function breakEven(assume) {
  const a = assume || {};
  const price = num(a.priceMonthly, RATES.plan.baseMonthly);
  const supportRate = RATES.labour.supportHour;
  const supportHours = num(a.supportHours, 1);
  const google = num(a.googleMonthly, 1.5);
  const provisioning = a.provisioningAmortized
    ? round6((RATES.labour.provisioningHour * RATES.labour.provisioningHoursPerTenant) / RATES.labour.amortizeMonths)
    : 0;

  const fixed = round6(supportRate * supportHours + google + provisioning);
  const headroom = round6(price - fixed);

  // AI is the only usage-elastic line on SAM'S side under project-per-tenant.
  const aiLow = num(a.aiCostPerQuestionLow, 0.02);
  const aiHigh = num(a.aiCostPerQuestionHigh, 0.06);
  const aiQuestions = headroom <= 0
    ? { low: 0, high: 0 }
    : { low: Math.floor(headroom / aiHigh), high: Math.floor(headroom / aiLow) };

  // Support hours to zero, holding a median AI month.
  const aiMedian = round6(220 * ((aiLow + aiHigh) / 2));
  const supportHoursToZero = round6((price - google - provisioning - aiMedian) / supportRate);

  // If SMS ever becomes Sam's bill (shared infrastructure), how many outbound
  // segments does the subscription cover?
  const segRate = RATES.sms.out.CA;
  const segments = headroom <= 0
    ? { low: 0, high: 0 }
    : { low: Math.floor(headroom / segRate.high), high: Math.floor(headroom / segRate.low) };
  const segPerJob = num(a.segmentsPerJob, 11); // as shipped; 6 after the ASCII-dash fix
  const jobs = { low: Math.floor(segments.low / segPerJob), high: Math.floor(segments.high / segPerJob) };

  return {
    assumptions: {
      priceMonthly: price, supportRate, supportHours, googleMonthly: google,
      provisioningAmortized: provisioning, aiCostPerQuestion: { low: aiLow, high: aiHigh },
      segmentsPerJob: segPerJob, currencyNote: "AI is USD, everything else CAD; see DISPUTES",
    },
    fixedMonthly: fixed,
    contributionBeforeUsage: headroom,
    // "Margin hits zero at this many assistant questions per month."
    aiQuestionsToZero: aiQuestions,
    aiQuestionsPerWorkdayToZero: { low: Math.floor(aiQuestions.low / 22), high: Math.floor(aiQuestions.high / 22) },
    supportHoursToZero,
    // Only meaningful the day SMS becomes Sam's cost. Under project-per-tenant
    // it is the TENANT's bill and does not touch this margin at all.
    bundledSegmentsToZero: segments,
    bundledJobsToZero: jobs,
  };

  function num(v, d) { return Number.isFinite(Number(v)) ? Number(v) : d; }
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 11 · WHY A SEND REFUSED — the distinction the Fall blast did not make
// ═══════════════════════════════════════════════════════════════════════════
// WHAT HAPPENED. 229 recipients. Twilio ran out of credit partway through and
// began answering every `messages.create` with the same refusal — Twilio's
// 20003, whose `message` field is the single word "Authenticate". The campaign
// runner caught it per-recipient, counted a failure, slept its throttle, and
// asked again. And again. Fourteen people never got the message, the run
// carried on to the end looking busy, and the operator found out from a report
// days later.
//
// THE ONE DISTINCTION THAT MATTERS, and the reason this table exists:
//
//   ACCOUNT-LEVEL  every remaining send will fail identically. The credential
//                  is wrong, the balance is gone, the account is suspended,
//                  the From number cannot send, the body is refused. Trying
//                  the next 200 recipients cannot produce a different answer.
//                  → HALT. Record where. A resume knows where to start.
//
//   PER-RECIPIENT  this number is bad and the next one may be fine. A
//                  landline, a typo, a STOP. → KEEP GOING. Halting here
//                  throws away a blast because one number was wrong, which is
//                  the opposite failure and just as expensive.
//
//   THROTTLE       going too fast. Neither fatal nor the recipient's fault.
//                  → KEEP GOING, back off. This class already exists in
//                  campaigns.svelte.js as looksRateLimited(); it is named here
//                  so the three classes are exhaustive rather than two plus a
//                  gap.
//
// GETTING IT WRONG COSTS IN BOTH DIRECTIONS, so the classes are declared as
// explicit code lists and nothing is inferred from the shape of a string. A
// code that is in no list is `unknown`, `unknown` does NOT halt on its own —
// and the streak guard below is what catches the account-level failure that
// arrives wearing a code nobody has seen before.
//
// ── WHY THIS LIVES HERE AND HAS A TWIN ────────────────────────────────────
// The same reason the GSM tables above do. The runner that must act on this is
// `v2/src/lib/campaigns.svelte.js`, in the browser; `functions/` is a separate
// deploy bundle with no build step and cannot be imported from the Svelte app.
// So the tables are declared twice — here and in `v2/src/lib/sms-encoding.js`
// — and `v2/scripts/credit-meter.test.mjs` reads BOTH FILES OFF DISK and fails
// if a single code or pattern differs. That test is the reason a second copy
// is acceptable, exactly as `metering.test.cjs` is for the alphabet tables.

/** The four classes. Exhaustive; `unknown` is the honest fourth, not a gap. */
const SEND_FAILURE_CLASSES = ["account", "throttle", "recipient", "unknown"];

/**
 * TWILIO ERROR CODES BY CLASS, at the moment of `messages.create`.
 *
 * SEND-TIME ONLY. The 300xx family below appears here because Twilio can
 * surface a few of them synchronously, but the A2P registration codes 30034
 * and 30032 are deliberately ABSENT: those arrive on the delivery receipt,
 * asynchronously, minutes later, and halting a run on a receipt would halt it
 * long after the sends it describes already left. `BLOCKED_ERROR_CODES` above
 * is the receipt-side table and is a different question.
 */
const SEND_FAILURE_CODES = {
  // Every remaining send fails identically. STOP THE RUN.
  account: [
    "20003", // Authenticate / Permission Denied. Bad credentials, suspended
             // account, OR INSUFFICIENT FUNDS — Twilio does not separate them
             // and this is the code the Fall blast actually received.
    "20005", // Account not active — suspended or closed.
    "20008", // Test credentials used against the live endpoint.
    "21408", // Permission to send to this region is not enabled on the account.
    "21606", // The From number is not a valid, SMS-capable number on this account.
  ],
  // Going too fast. Back off; do not halt.
  throttle: [
    "20429", // Too Many Requests.
    "21611", // This From number has exceeded its queued-message maximum.
    "31206", // Rate exceeded.
  ],
  // This number. The next one may be fine. Do not halt.
  recipient: [
    "21211", // Invalid 'To' number.
    "21214", // 'To' number cannot be reached.
    "21217", // 'To' number does not appear to be valid.
    "21610", // They texted STOP.
    "21612", // Not currently reachable via SMS.
    "21614", // Not a valid mobile number.
    "30003", "30004", "30005", "30006", "30007", "30008",
  ],
};

/** HTTP status, when a code did not survive the trip. 402 is the money one. */
const SEND_FAILURE_HTTP = {
  account: [401, 402, 403],
  throttle: [429],
};

/**
 * ACCOUNT-LEVEL FAILURES THAT CARRY NO CODE AT ALL.
 *
 * This is the half the code lists cannot cover, and it is not an edge case:
 * until 2026-09 `functions/index.js` twilioSend answered `{ok:false, error:
 * err.message}` and NOTHING ELSE — no `code`, no `status` — so a Twilio 20003
 * reached the browser as the bare seven-letter string "Authenticate" with the
 * number stripped off. The response now carries both (see SEND_FAILURE_WIRING
 * below); the message patterns stay as the classification for any older build
 * still in a phone's cache, and for the account faults that carry no code.
 *
 * Every pattern is anchored on wording that CANNOT occur in a per-recipient
 * refusal. A false positive here abandons a good blast; a false negative
 * repeats the Fall blast. The list is short on purpose.
 */
const ACCOUNT_FATAL_PATTERNS = [
  /\bauthenticat(e|ion)\b/i,                        // Twilio 20003, verbatim ("Authenticate")
  /\b(20003|20005|20008|21408|21606)\b/,            // the code, if it survived
  /permission\s+denied/i,
  /insufficient\s+funds/i,
  /not\s+enough\s+(funds|credit|balance)/i,
  /\baccount\s+(is\s+)?(suspended|not\s+active|closed|inactive)/i,
  /twilio\s+credentials\s+not\s+configured/i,       // index.js 503
  /send\s+auth\s+not\s+configured/i,                // index.js 503
  /sms\s+backend\s+(not\s+deployed|offline)/i,      // comms.svelte.js
  /\bnot\s+signed\s+in\b/i,                         // comms.svelte.js
  /\bno\s+signal\b/i,                               // the phone, not the account
  /\bunauthorized\b/i,
  /\binvalid\s+token\b/i,
  /body\s+too\s+long/i,                             // one body, every recipient
];

/** Operator English per code. `todo` is the next move, not a restatement. */
const SEND_FAILURE_REASONS = {
  20003: { why: "Twilio refused the account — the credentials are wrong, the account is suspended, or THE BALANCE IS GONE. Twilio answers all three with the same word.",
           todo: "Check the Twilio balance and the account status before resuming." },
  20005: { why: "The Twilio account is not active — suspended or closed.", todo: "Open the Twilio console. Nothing sends until the account is live." },
  20008: { why: "Test credentials were used against the live sending endpoint.", todo: "The live Account SID and Auth Token need to be set on the function." },
  21408: { why: "This account is not permitted to send to that region.", todo: "Enable the region in Twilio's Messaging Geo Permissions." },
  21606: { why: "The business number cannot send texts — wrong number, or not SMS-capable.", todo: "Check the From number in the Twilio console." },
  20429: { why: "Twilio is rate-limiting the run.", todo: "Nothing. The run slows itself down and keeps going." },
  21611: { why: "The business number has too many texts already queued.", todo: "Nothing. The run slows itself down and keeps going." },
  31206: { why: "Twilio is rate-limiting the run.", todo: "Nothing. The run slows itself down and keeps going." },
  30410: { why: "The carrier never answered Twilio in time — the message expired in the queue. Common on a congested network, and it says nothing about the number itself.",
           todo: "Give it one more try. If the same number times out repeatedly, call them instead." },
  21211: { why: "That number is not a valid phone number.", todo: "Fix the number on the record." },
  21214: { why: "That number cannot be reached.", todo: "Call them, or get a new number." },
  21217: { why: "That number does not look valid.", todo: "Fix the number on the record." },
  21610: { why: "That number texted STOP.", todo: "Leave it. They opted out." },
  21612: { why: "That number cannot receive texts right now.", todo: "Call them instead." },
  21614: { why: "That is not a mobile number.", todo: "Call them instead. It will never receive a text." },
  30003: { why: "The handset was unreachable.", todo: "Worth one more try, or a phone call." },
  30004: { why: "That number blocked messages from this line.", todo: "Call them instead." },
  30005: { why: "The number does not exist.", todo: "Get the right number." },
  30006: { why: "That is a landline.", todo: "Call them instead. It will never receive a text." },
  30007: { why: "The carrier filtered it as spam.", todo: "Worth one more try." },
  30008: { why: "The carrier gave no reason.", todo: "Worth one more try." },
};

/**
 * PER-RECIPIENT FAILURES THAT CARRY NO CODE EITHER — and why this list is not
 * optional.
 *
 * Twilio's 21610 message is "The message From/To pair violates a blacklist
 * rule." — the word STOP does not appear in it and neither does the number
 * 21610. With `code` stripped by twilioSend, that refusal reaches the runner as
 * a bare sentence matching nothing. It would classify as `unknown`, and five
 * opted-out numbers in a row on a cold list would then trip the streak guard
 * and abandon a perfectly healthy blast.
 *
 * So the recipient side gets patterns too, and the streak guard never
 * accumulates on them. Matched AFTER the account patterns, so an account
 * failure can never be demoted by a coincidental word.
 */
const RECIPIENT_PATTERNS = [
  /blacklist/i,                        // 21610, verbatim from Twilio
  /unsubscrib/i,
  /\bopt[ -]?out\b/i,
  /is not a valid phone number/i,      // 21211
  /not a mobile number/i,              // 21614
  /cannot receive (sms|text)/i,
  /\blandline\b/i,
  /missing\s+tophone/i,                // index.js 400 — a record with no number
];

/**
 * HOW MANY IDENTICAL, UNCLASSIFIED FAILURES IN A ROW MEAN "STOP".
 *
 * The code tables cover the failures that have been seen. This covers the one
 * that has not. Five consecutive failures carrying the SAME message, with no
 * success in between, is not five unlucky numbers — it is one condition
 * repeating, and the sixth attempt will produce a sixth copy of it.
 *
 * Only `unknown` and `account` failures count toward the streak. A run of bad
 * numbers on a cold list is entirely plausible and classifies as `recipient`,
 * which never accumulates — so this rule cannot abandon a blast over its
 * audience. Five wasted sends out of 229 is the price of not abandoning one.
 */
const SEND_STREAK_HALT = 5;

function firstMatch(patterns, text) {
  for (const re of patterns) if (re.test(text)) return re;
  return null;
}

/**
 * WHAT KIND OF FAILURE IS THIS, AND DOES THE RUN STOP?
 *
 * @param {*} err  an Error, a string, or {code, status, message}
 * @returns {{class:string, halt:boolean, code:number|null, status:number|null,
 *            why:string, todo:string, matched:string, message:string}}
 *
 * Never throws. An unreadable error classifies as `unknown` and does not halt
 * on its own — the streak guard is what stops a run of those.
 */
function classifySendFailure(err) {
  const message = String((err && err.message) || err || "").trim();
  const raw = err && typeof err === "object" ? err : {};
  const codeIn = raw.code != null ? raw.code : raw.errorCode;
  let code = Number(codeIn);
  if (!Number.isFinite(code) || code <= 0) {
    // The code did not survive twilioSend's `{error: err.message}`. Scrape it.
    const m = /\b([23]\d{4})\b/.exec(message);
    code = m ? Number(m[1]) : NaN;
  }
  const statusIn = raw.status != null ? raw.status : raw.statusCode;
  const status = Number.isFinite(Number(statusIn)) ? Number(statusIn) : null;
  const codeKey = Number.isFinite(code) && code > 0 ? String(code) : "";

  const reason = SEND_FAILURE_REASONS[codeKey];
  const out = (cls, why, todo, matched) => ({
    class: cls,
    halt: cls === "account",
    code: codeKey ? Number(codeKey) : null,
    status,
    why: why || "Twilio refused this send and gave no reason.",
    todo: todo || "",
    matched,
    message,
  });

  for (const cls of ["account", "throttle", "recipient"]) {
    if (SEND_FAILURE_CODES[cls].includes(codeKey)) {
      return out(cls, reason && reason.why, reason && reason.todo, "code:" + codeKey);
    }
  }
  for (const cls of ["account", "throttle"]) {
    if (status != null && SEND_FAILURE_HTTP[cls].includes(status)) {
      return out(
        cls,
        cls === "account"
          ? "Twilio refused the account itself (HTTP " + status + ")" +
            (status === 402 ? " — that status means the balance is gone." : ".")
          : "Twilio is rate-limiting the run.",
        cls === "account" ? "Check the Twilio balance and account status before resuming." : "",
        "http:" + status,
      );
    }
  }
  const hit = message ? firstMatch(ACCOUNT_FATAL_PATTERNS, message) : null;
  if (hit) {
    return out(
      "account",
      "Every send is being refused the same way: " + JSON.stringify(message.slice(0, 120)) + ".",
      "This is not one bad number. Fix the account or the connection, then resume.",
      "pattern:" + hit.source,
    );
  }
  const rec = message ? firstMatch(RECIPIENT_PATTERNS, message) : null;
  if (rec) {
    return out("recipient", "That number refused this text.", "Check the number on the record.",
               "pattern:" + rec.source);
  }
  return out("unknown", "", "", "none");
}

/**
 * THE STREAK GUARD — a run's memory of how the last few sends went.
 *
 * Pure and tiny on purpose: the runner owns the loop, this owns the verdict,
 * and the verdict is testable without a network. Feed it every outcome in
 * order; it answers `halt` exactly once, on the send that proves the pattern.
 */
function newSendGuard() {
  return { streak: 0, lastKey: "", sent: 0, failed: 0, halted: null };
}

/** A send that Twilio accepted. Clears the streak — the line is working. */
function guardSendOk(guard) {
  const g = guard || newSendGuard();
  g.sent += 1;
  g.streak = 0;
  g.lastKey = "";
  return g;
}

/**
 * A send that failed.
 * @param {*} guard  from newSendGuard()
 * @param {*} err
 * @param {number} index  0-based position in the recipient list
 * @returns {{class:string, halt:boolean, why:string, todo:string, code:number|null,
 *            streak:number, stoppedAt:number|null, reason:string}}
 *
 * `stoppedAt` is a 1-BASED recipient number, because it is read by a person:
 * "ran out of credit at recipient 187", and recipient 187 is the 187th row on
 * the roster, not the 188th.
 */
function guardSendFailed(guard, err, index) {
  const g = guard || newSendGuard();
  const c = classifySendFailure(err);
  g.failed += 1;

  const key = c.class + "|" + (c.code || "") + "|" + c.message.slice(0, 80);
  if (c.class === "recipient" || c.class === "throttle") {
    g.streak = 0;
    g.lastKey = "";
  } else {
    g.streak = key === g.lastKey ? g.streak + 1 : 1;
    g.lastKey = key;
  }

  const at = Number.isFinite(Number(index)) ? Math.max(0, Math.round(Number(index))) + 1 : null;
  let halt = c.halt;
  let why = c.why;
  let todo = c.todo;
  if (!halt && c.class === "unknown" && g.streak >= SEND_STREAK_HALT) {
    halt = true;
    why = SEND_STREAK_HALT + " sends in a row failed the same way" +
      (c.message ? ": " + JSON.stringify(c.message.slice(0, 120)) : "") +
      ". That is one condition repeating, not a run of bad numbers.";
    todo = "Check the Twilio account and the connection, then resume from here.";
  }

  const verdict = {
    class: c.class, halt, why, todo, code: c.code, streak: g.streak,
    stoppedAt: halt ? at : null,
    reason: halt && at ? "Stopped at recipient " + at + ". " + why : why,
  };
  if (halt && !g.halted) g.halted = verdict;
  return verdict;
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 12 · THE BALANCE — declared unreadable, rather than shown as blank
// ═══════════════════════════════════════════════════════════════════════════
// The composer can now say what a blast COSTS. It cannot say what is
// AVAILABLE, and the difference between those two sentences is the whole Fall
// blast. This declaration is the honest form of that: an operator-facing
// surface reads it and prints the reason, rather than printing nothing and
// letting a blank read as "fine".
//
// The same rule as UNMETERED above — a cost path with no meter is DECLARED,
// never omitted.

const BALANCE_READ = {
  id: "twilio.balance",
  readable: false,
  why:
    "Nothing in this product has ever asked Twilio for the account balance. " +
    "Twilio exposes it at GET /v1/Balance on the api.twilio.com Accounts " +
    "resource, but that call needs the Account SID and Auth Token, both of " +
    "which are function secrets and neither of which may reach a browser. So " +
    "the read has to be a Cloud Function, and no such function exists.",
  fix:
    "Add a `twilioBalance` callable to functions/index.js beside twilioSend: " +
    "same Bearer-token auth, `twilio(sid, token).balance.fetch()`, answer " +
    "`{ok, balance, currency, asOf}` and NOTHING else — no account sid, no " +
    "token, no phone numbers. Cache it for a minute; a blast asks once.",
  operatorLine:
    "Twilio balance can't be read from here — the app has never had a way to ask.",
  consequence:
    "An operator can see what a blast costs and cannot see whether it will " +
    "clear. That is exactly the gap the Fall blast fell through.",
};

/**
 * WHAT twilioSend SENDS BACK so the client can classify precisely.
 *
 * Declared here first, while `functions/index.js` belonged to another owner,
 * as the exact line it needed. LANDED 2026-09: the catch at the end of
 * twilioSend now emits `wanted` verbatim, so `code` (Twilio's own numeric
 * error code) and `twilioStatus` (its HTTP status) ride to the client and
 * classification is a lookup. `before` is kept as the record of what the
 * message patterns above were written against.
 */
const SEND_FAILURE_WIRING = {
  file: "functions/index.js",
  anchor: "the catch at the end of twilioSend",
  landed: true,
  before: 'return res.status(500).json({ok: false, error: err.message});',
  wanted:
    'return res.status(Number(err && err.status) || 500).json({ok: false, ' +
    'error: err.message, code: (err && err.code) || null, ' +
    'twilioStatus: (err && err.status) || null});',
  why:
    "err.code is Twilio's own numeric error code and err.status is its HTTP " +
    "status. Both are on the RestException the SDK throws and both are dropped " +
    "on this line. Passing them through turns classifySendFailure() from a " +
    "string match into a lookup, and makes a 402 (out of funds) legible as " +
    "itself. It leaks nothing: a code is a member of a published enum.",
  clientPickup:
    "v2/src/lib/comms.svelte.js sendSMS builds its Error from `json.error` " +
    "only — it would need to carry json.code / json.twilioStatus onto the " +
    "thrown Error for the runner to see them.",
  safeToDeferBecause:
    "ACCOUNT_FATAL_PATTERNS classifies the message string, which is what " +
    "arrives today. The wiring makes it exact; nothing waits on it.",
};

// ═══════════════════════════════════════════════════════════════════════════

module.exports = {
  // rates — the one place
  RATES, RATES_ASOF, DISPUTES,
  CA_PASSTHROUGH_OUT, CA_PASSTHROUGH_IN, CA_SUBSCRIBER_SHARE, CA_SHARE_BASIS,
  blend, band,
  // segments
  GSM7_BASIC, GSM7_EXTENDED, GSM7_BASIC_TABLE, GSM7_EXTENDED_TABLE,
  GSM7_SINGLE, GSM7_MULTI, UCS2_SINGLE, UCS2_MULTI, SERVER_BODY_LIMIT,
  isGsm7, smsSegments, segmentsOf,
  // regions
  REGIONS, CA_AREA_CODES, NPA_TABLE_ASOF, regionOf,
  // namespace
  K, COUNTER_PREFIXES, SEND_CLASSES, SEND_CLASS_POLICY,
  BLOCKED_ERROR_CODES, TERMINAL_STATUSES,
  // honesty
  WRITE_POINTS, WIRE_STATUS, UNMETERED, verifyWiring, meteredPrefixes,
  // plans
  emptyPlan, mergePlans, planSmsOut, planSmsIn, planSmsOutcome,
  planAiTurn, planStorage, aiCostMicros,
  periodKeys, METER_TZ_FALLBACK, dayDocPath, monthDocPath,
  nest, flatten, applyPlan,
  // rollup
  sumDays, costOfCounters,
  // envelope
  USAGE_BLOCK_KEYS, USAGE_META_KEYS, usageBlock, meterCoverage, usageUnknowns,
  // enforcement
  decide, ladderRung,
  // send-failure classification — the halt/continue distinction
  SEND_FAILURE_CLASSES, SEND_FAILURE_CODES, SEND_FAILURE_HTTP,
  ACCOUNT_FATAL_PATTERNS, RECIPIENT_PATTERNS, SEND_FAILURE_REASONS, SEND_STREAK_HALT,
  classifySendFailure, newSendGuard, guardSendOk, guardSendFailed,
  // the balance, declared unreadable
  BALANCE_READ, SEND_FAILURE_WIRING,
  // the answer
  breakEven,
};
