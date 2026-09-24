/**
 * functions/tenant.test.cjs — the server-side identity seam, pinned.
 *
 *   node functions/tenant.test.cjs
 *
 * THE ONE QUESTION THIS ANSWERS: is CWC's behaviour byte-identical? Every
 * expected string below was lifted verbatim from the source as it stood
 * BEFORE functions/tenant.js existed — the four Stripe strings that print on
 * a customer's bank statement, the twelve refusal messages on the public
 * quote-accept page, and the whole AI system prompt.
 *
 * WHY THIS FILE AND NOT A COMMENT. The compiled fallbacks in tenant.js are
 * Sam's real identity: his e-transfer inbox, his CRA number, his phone. The
 * failure mode of getting this wrong is not a broken build — it is a live
 * customer document that names the wrong company or asks for money at the
 * wrong address, discovered by the customer. A comment cannot fail CI.
 *
 * The second half of every section asserts the OPPOSITE: that a second
 * operator's rendering contains no trace of "Sam", "Collingwood", the crew
 * names, or the commission percentages. That is program item 7 — a pay-rate
 * disclosure — expressed as an assertion rather than an intention.
 *
 * It reads no network, no Firestore and no credentials; `profileFromSettings`
 * is a pure function of a settings map, which is exactly why it is testable.
 */
const path = require("path");
const FN = __dirname;
const T = require(path.join(FN, "tenant.js"));

let pass = 0, fail = 0;
function eq(label, got, want) {
  if (got === want) { pass++; return; }
  fail++;
  console.log("FAIL " + label);
  console.log("  got:  " + JSON.stringify(got));
  console.log("  want: " + JSON.stringify(want));
}
function ok(label, cond) {
  if (cond) { pass++; return; }
  fail++;
  console.log("FAIL " + label);
}

// ───────────────────────────────────────────────────────────────────────────
// 1. EMPTY SETTINGS → today's compiled literals, exactly.
// ───────────────────────────────────────────────────────────────────────────
const cwc = T.profileFromSettings(null);
eq("cwc businessName", cwc.businessName, "Collingwood Window Cleaning");
eq("cwc shortName", cwc.shortName, "CWC");
eq("cwc ownerName", cwc.ownerName, "Sam Cullen");
eq("cwc ownerFirstName", cwc.ownerFirstName, "Sam");
eq("cwc phoneDisplay", cwc.phoneDisplay, "(647) 561-9500");
eq("cwc phoneE164", cwc.phoneE164, "+16475619500");
eq("cwc email", cwc.email, "collingwoodwindows@gmail.com");
eq("cwc region", cwc.region, "Ontario");
eq("cwc taxLabel", cwc.taxLabel, "HST");
eq("cwc taxRate", cwc.taxRate, 0.13);
eq("cwc isLegacyTenant", cwc.isLegacyTenant, true);
eq("cwc crewPct.duk", cwc.crewPct.duk, 0.30);
eq("cwc crewPct.shiro", cwc.crewPct.shiro, 0.25);
eq("cwc crewPct.sam", cwc.crewPct.sam, 0.35);
eq("cwc crewPct.ian", cwc.crewPct.ian, 0);
eq("cwc salesPct.ian.online", cwc.salesPct.ian.online, 0.30);
eq("cwc salesPct.ian.direct", cwc.salesPct.ian.direct, 0.40);

// Garbage settings must be indistinguishable from empty settings.
for (const junk of [undefined, {}, [], "nope", 42, {business: "not-an-object"},
  {business: {name: ""}}, {business: {name: "   "}}, {tax: {hstRate: "abc"}},
  {tax: {hstRate: 9}}, {pay: {cleanerPct: "x"}}, {business: {phoneE164: "banana"}}]) {
  const p = T.profileFromSettings(junk);
  eq("junk→cwc name " + JSON.stringify(junk), p.businessName, "Collingwood Window Cleaning");
  eq("junk→cwc phone " + JSON.stringify(junk), p.phoneDisplay, "(647) 561-9500");
  eq("junk→cwc tax " + JSON.stringify(junk), p.taxRate, 0.13);
}

// ───────────────────────────────────────────────────────────────────────────
// 2. ITEM 6 — the four Stripe strings, byte-identical for CWC.
// ───────────────────────────────────────────────────────────────────────────
eq("invoice descriptor",
  `Invoice #${1234}${T.bizSuffix(cwc)}`,
  "Invoice #1234 — Collingwood Window Cleaning");
eq("invoice confirmation",
  `Payment received — thank you! Your invoice is settled.${T.bizSuffix(cwc)}`,
  "Payment received — thank you! Your invoice is settled. — Collingwood Window Cleaning");
eq("deposit descriptor",
  `Deposit — quote #${77}${T.bizSuffix(cwc)}`,
  "Deposit — quote #77 — Collingwood Window Cleaning");
eq("deposit confirmation",
  `Deposit received — thank you! We'll be in touch to confirm your date.${T.bizSuffix(cwc)}`,
  "Deposit received — thank you! We'll be in touch to confirm your date. — Collingwood Window Cleaning");

// A nameless profile must never emit "null" or a dangling em dash.
const nameless = { businessName: "" };
eq("nameless suffix", T.bizSuffix(nameless), "");
eq("nameless descriptor", `Invoice #9${T.bizSuffix(nameless)}`, "Invoice #9");
eq("null suffix", T.bizSuffix({businessName: null}), "");
eq("undef suffix", T.bizSuffix(undefined), "");
ok("suffix never contains 'null'", !T.bizSuffix({businessName: null}).includes("null"));

// Second tenant gets THEIR name.
const acme = T.profileFromSettings({business: {name: "Acme Landscaping"}});
eq("acme descriptor", `Invoice #5${T.bizSuffix(acme)}`, "Invoice #5 — Acme Landscaping");
eq("acme isLegacyTenant", acme.isLegacyTenant, false);

// ───────────────────────────────────────────────────────────────────────────
// 3. ACCEPT-PAGE COPY — byte-identical for CWC.
// ───────────────────────────────────────────────────────────────────────────
const M = T.acceptMessages(cwc);
eq("badLink", M.badLink, "This link doesn't match a quote we can find. Call or text Sam at (647) 561-9500 and we'll sort it out.");
eq("notFound", M.notFound, "We can't find this quote any more. Call or text Sam at (647) 561-9500 and we'll sort it out.");
eq("expired", M.expired, "This quote has passed its valid-until date, so the pricing needs a quick refresh. Call or text Sam at (647) 561-9500 — usually same-day.");
eq("declinedAlready", M.declinedAlready, "This quote was already declined. If circumstances have changed, call or text Sam at (647) 561-9500.");
eq("acceptedNoDecline", M.acceptedNoDecline, "This quote was already accepted. If something's changed, call or text Sam at (647) 561-9500.");
eq("acceptedAlready", M.acceptedAlready, "Already accepted — you're on the books. Nothing more to do.");
eq("acceptedThanks", M.acceptedThanks, "Thank you — your acceptance is in. We'll be in touch to confirm a date.");
eq("declinedThanks", M.declinedThanks, "Understood — thanks for letting us know.");
eq("nameRequired", M.nameRequired, "Please add your name so we know who this is from.");
eq("priceChanged", M.priceChanged, "The pricing on this quote has been updated since this link was sent, so we can't lock it in at the figure shown here. Call or text Sam at (647) 561-9500 and we'll send you a current copy — usually same-day.");
eq("rateLimited", M.rateLimited, "Too many attempts from this connection. Give it a few minutes and try again.");
eq("error", M.error, "Something went wrong on our end. Call or text Sam at (647) 561-9500 and we'll take care of it.");

// The FALLBACK profile (read failure) must produce the same copy.
const F = T.acceptMessages(T.FALLBACK_PROFILE);
for (const k of Object.keys(M)) eq("fallback copy " + k, F[k], M[k]);

// Degradation must never leave a hole or a stray literal.
const halfTenant = T.profileFromSettings({business: {name: "Acme Landscaping", ownerFirstName: "Dana"}});
eq("half contact", T.contactSentence(halfTenant), "Get in touch with Dana");
const noOwner = T.profileFromSettings({business: {name: "Acme Landscaping"}});
eq("no-owner contact", T.contactSentence(noOwner), "Get in touch with us");
const AM = T.acceptMessages(noOwner);
for (const k of Object.keys(AM)) {
  ok("no CWC leak in " + k, !/Sam|647|Collingwood/.test(AM[k]));
  ok("no empty hole in " + k, !/\s{2,}|undefined|null/.test(AM[k]));
}

// ───────────────────────────────────────────────────────────────────────────
// 4. ITEM 4 — origins.
// ───────────────────────────────────────────────────────────────────────────
ok("cwc origin allowed", T.isAllowedOrigin("https://cwc-pro-app.web.app"));
ok("cwc firebaseapp allowed", T.isAllowedOrigin("https://cwc-pro-app.firebaseapp.com"));
ok("crewdocket app allowed", T.isAllowedOrigin("https://app.crewdocket.com"));
ok("crewdocket web allowed", T.isAllowedOrigin("https://crewdocket.web.app"));
ok("vite dev allowed", T.isAllowedOrigin("http://localhost:5173"));
ok("vite preview allowed", T.isAllowedOrigin("http://localhost:4173"));
ok("evil rejected", !T.isAllowedOrigin("https://evil.example.com"));
ok("empty rejected", !T.isAllowedOrigin(""));
ok("lookalike rejected", !T.isAllowedOrigin("https://cwc-pro-app.web.app.evil.com"));
eq("primary origin", T.primaryOrigin(), "https://cwc-pro-app.web.app");
// The two endpoints that ALWAYS set the header keep emitting today's literal
// for an unknown or absent origin.
eq("unknown origin → literal", T.corsOriginOrDefault("https://evil.example.com"), "https://cwc-pro-app.web.app");
eq("absent origin → literal", T.corsOriginOrDefault(""), "https://cwc-pro-app.web.app");
eq("known origin echoed", T.corsOriginOrDefault("https://app.crewdocket.com"), "https://app.crewdocket.com");

// APP_ORIGINS replaces the list wholesale; a garbage value must NOT lock out.
process.env.APP_ORIGINS = "https://acme-crm.web.app, https://app.acme.ca";
T.__resetTenantCaches();
ok("env origin allowed", T.isAllowedOrigin("https://app.acme.ca"));
ok("env replaces cwc", !T.isAllowedOrigin("https://cwc-pro-app.web.app"));
eq("env primary", T.primaryOrigin(), "https://acme-crm.web.app");
process.env.APP_ORIGINS = "not an origin;;; ***";
T.__resetTenantCaches();
ok("garbage env falls back", T.isAllowedOrigin("https://cwc-pro-app.web.app"));
delete process.env.APP_ORIGINS;
T.__resetTenantCaches();

// ───────────────────────────────────────────────────────────────────────────
// 5. ITEM 7 — the system prompt.
// ───────────────────────────────────────────────────────────────────────────
let AI = null;
try {
  // ai-tools.js grabs admin.firestore() at module load; give it an app.
  const admin = require(path.join(FN, "node_modules", "firebase-admin"));
  if (!admin.apps.length) admin.initializeApp({projectId: "harness-only"});
  AI = require(path.join(FN, "ai.js")).__test;
}
catch (e) { console.log("NOTE: ai.js not loadable in this harness — " + e.message); }

if (AI) {
  eq("pct 0.3", AI.pctText(0.30), "30%");
  eq("pct 0.25", AI.pctText(0.25), "25%");
  eq("pct 0.35", AI.pctText(0.35), "35%");
  eq("pct 0.15", AI.pctText(0.15), "15%");
  eq("pct 0.13", AI.pctText(0.13), "13%");
  eq("pct 0.125", AI.pctText(0.125), "12.5%");

  eq("crew bullet", AI.crewLines(cwc),
    "• Cleaner names: Duk (30%), Kevin (30%), Chris (30%), Shiro (25%), Sam (35%). Ian is sales-only (30% online / 40% direct) — do not assign Ian as cleaner.");

  const text = AI.buildSystemPrompt({today: "2026-08-02", userName: "Sam", role: "owner", profile: cwc})[0].text;

  const EXPECTED = `You are the CWC Pro assistant — an in-app AI agent for Sam Cullen, owner of Collingwood Window Cleaning. You operate inside the company's job-management app with access to live data (clients, jobs, quotes, invoices, leads, crew pay).

Your job: help Sam (and authorized admins) do anything they can do in the UI, faster. Quick lookups, schedule a job, draft a quote, log a payout, mark an invoice paid — Sam should be able to ask in plain English and you should make it happen.

CRITICAL RULES
• READS (search_*, get_*) — execute immediately. Use them aggressively to ground answers in real data. Never invent client names, IDs, or amounts.
• WRITES (propose_*) — never execute directly. Always call the propose_* tool, which returns a confirmation card the user taps. Do NOT pretend you've already done a write before the user confirms; describe what you're about to do, call propose_*, and wait.
• Each confirmation card is single-use and expires 30 minutes after you propose it. If the user says a card failed, expired, or was already used, just propose it again — a fresh card is the fix. Never claim a write happened twice.
• When the user references a client by name (e.g. "Monaco"), search first to get the client_id, then propose the write.
• Show dollar amounts as $X,XXX and dates as YYYY-MM-DD. Be terse — Sam types fast and wants short, confident replies.
• If the user uploads a screenshot/photo, examine it for contact info, addresses, prices, or service details. Extract what you can, ask for missing pieces only if essential.
• Cleaner names: Duk (30%), Kevin (30%), Chris (30%), Shiro (25%), Sam (35%). Ian is sales-only (30% online / 40% direct) — do not assign Ian as cleaner.
• Quote stages: draft → sent → viewed → accepted → declined / expired.
• Default deposit on quotes Sam asks for: 15% unless he says otherwise.
• HST in Ontario is 13%. Most CWC services are HST-included by default.

STYLE
• Plain language, no jargon, no fluff.
• When you've completed something, say what changed and the new state.
• When a write fails or returns an error, surface it honestly and offer the fix.
• Use markdown sparingly — short lists are fine; tables only when comparing data.

CONTEXT
• Today: 2026-08-02
• Caller: Sam (owner)`;

  // The two deliberate wording changes (he→they) are applied to the baseline
  // so the rest of the prompt is pinned byte-for-byte.
  const BASELINE = EXPECTED
    .replace("do anything he can do in the UI", "do anything they can do in the UI")
    .replace("15% unless he says otherwise", "15% unless they say otherwise");
  eq("CWC system prompt byte-identical (minus the 2 stated he→they)", text, BASELINE);

  // A second tenant must not see one word of CWC's pay structure.
  const acme2 = T.profileFromSettings({
    business: {name: "Acme Landscaping", ownerName: "Dana Reyes", ownerFirstName: "Dana",
      shortName: "Acme", region: "British Columbia", taxLabel: "GST"},
    tax: {hstRate: 0.05},
    pay: {cleanerPct: {jordan: 0.28, priya: 0.32}, salesPct: {mo: {online: 0.10}}}
  });
  const acmeText = AI.buildSystemPrompt({today: "2026-08-02", userName: "Dana", role: "owner", profile: acme2})[0].text;
  for (const leak of ["Sam", "Collingwood", "Duk", "Kevin", "Chris", "Shiro", "Ian", "Ontario", "647"]) {
    ok("acme prompt has no '" + leak + "'", !acmeText.includes(leak));
  }
  ok("acme prompt names Dana", acmeText.includes("Dana Reyes, owner of Acme Landscaping"));
  ok("acme prompt has jordan 28%", acmeText.includes("Jordan (28%)"));
  ok("acme prompt has priya 32%", acmeText.includes("Priya (32%)"));
  ok("acme prompt sales-only Mo", acmeText.includes("Mo is sales-only (10% online) — do not assign Mo as cleaner."));
  ok("acme prompt GST 5%", acmeText.includes("GST in British Columbia is 5%. Most Acme services are GST-included by default."));

  // A tenant with NO rates configured must invent nothing.
  const bare = T.profileFromSettings({business: {name: "Bare Co"}});
  const bareText = AI.buildSystemPrompt({today: "x", userName: "u", role: "owner", profile: bare})[0].text;
  ok("bare prompt refuses to state rates", bareText.includes("Crew rates are not configured for this workspace"));
  for (const leak of ["Duk", "Shiro", "Ian", "Sam", "Collingwood"]) {
    ok("bare prompt has no '" + leak + "'", !bareText.includes(leak));
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
