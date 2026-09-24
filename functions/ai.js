/**
 * CWC Pro AI Assistant — Anthropic-powered chat agent.
 *
 * Endpoints
 *   POST /aiChat          — chat turn (text + optional images). Streams via SSE
 *                            when client requests it; otherwise returns a single
 *                            JSON response with the assistant's reply and any
 *                            tool-call previews the user needs to confirm.
 *   POST /aiConfirm       — execute a previously-proposed write action after the
 *                            user taps Confirm in the chat panel. Consumed by
 *                            PROPOSAL ID (one-shot, 30-minute expiry): the
 *                            server executes the input it recorded when the
 *                            card was proposed, so a double-tap is a no-op and
 *                            an edited request body cannot commit.
 *
 * Auth
 *   Both endpoints require a Firebase ID token in the Authorization header
 *   (`Bearer <token>`). Only callers with `role: 'admin'` or `'owner'` custom
 *   claims can hit these endpoints. The API key never leaves the function.
 *
 * Secrets
 *   ANTHROPIC_API_KEY — required. Set via:
 *     firebase functions:secrets:set ANTHROPIC_API_KEY
 *
 * Cost model
 *   We use prompt caching (1-hour breakpoints) on the system prompt + tool
 *   schemas. The cached portion costs ~10% on subsequent turns within the
 *   same hour. Realistic burn: $30–60/month for normal use.
 */

const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const Anthropic = require("@anthropic-ai/sdk").default;

const { TOOL_SCHEMAS, runTool, commitProposal } = require("./ai-tools.js");
// One reader for who this deployment is — the SAME one the Stripe descriptors
// in index.js use. Two readers drift, and the drift lands on a customer
// document or in a pay-rate disclosure months later.
const { isAllowedOrigin, tenantProfile } = require("./tenant.js");

const ANTHROPIC_API_KEY = defineSecret("ANTHROPIC_API_KEY");
// Optional model override — defaults to Sonnet for solid reasoning + vision.
// Override to "claude-haiku-4-5" (cheaper, faster, for simple tasks) by:
//   firebase functions:secrets:set ANTHROPIC_MODEL claude-haiku-4-5
const ANTHROPIC_MODEL = defineSecret("ANTHROPIC_MODEL");

const MODEL_DEFAULT = "claude-sonnet-4-5";
const MAX_TOOL_TURNS = 8;     // safety cap on agentic loops
const MAX_OUTPUT_TOKENS = 4096;

// ──────────────────────────────────────────────────────────────────────────
// Auth — the bearer-token role gate lives in auth.js (requireRole) so the
// claim-then-users/<uid> ladder is one function shared with the money
// surface in index.js. Default allow-list: admin/owner.
// ──────────────────────────────────────────────────────────────────────────
const { requireRole } = require("./auth.js");

// ──────────────────────────────────────────────────────────────────────────
// CORS
// ──────────────────────────────────────────────────────────────────────────
// The allowlist was a THIRD copy of the same set — index.js had two more, and
// all three had already drifted apart (this one carried 127.0.0.1:5173 and no
// vite-preview port; quoteAccept's carried the preview port and no 127.0.0.1).
// It now comes from functions/tenant.js, which is env-derived via APP_ORIGINS
// and carries both the CWC and the CrewDocket hosts. Semantics here are
// UNCHANGED: an unrecognised origin still gets no ACAO header at all, which is
// what this endpoint has always done.
function applyCORS(req, res) {
  const origin = req.get("origin") || "";
  if (isAllowedOrigin(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
  }
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.set("Access-Control-Max-Age", "600");
}

// ──────────────────────────────────────────────────────────────────────────
// System prompt — defines Claude's role + behavior. Cached for 1 hour to
// drop per-turn cost ~80%. Keep it stable across turns to maximize cache hits.
// ──────────────────────────────────────────────────────────────────────────

// ── ITEM 7 — this prompt was a pay-rate disclosure ────────────────────────
//
// The text below used to hard-code "Sam Cullen, owner of Collingwood Window
// Cleaning", the FULL CREW ROSTER WITH EVERY COMMISSION PERCENTAGE, and
// "HST in Ontario is 13%". Every one of those is a resolvable setting.
//
// Why this is a correctness and confidentiality bug rather than cosmetics:
// under a second operator, that operator's own crew — who reach this endpoint
// with an admin/owner claim — would be told another company's pay structure,
// name by name and percentage by percentage. In the other direction the
// operator's real rates would be missing, so the assistant would confidently
// compute payouts from a stranger's numbers.
//
// EVERY FALLBACK IS TODAY'S LITERAL. With no settings written (which is CWC's
// state right now) this renders the same sentences it always has. The three
// deliberate wording changes are `he`→`they` in two places, so the prompt does
// not misgender a second operator.
//
// THE LEGACY GATE is in functions/tenant.js: CWC's compiled roster is used
// ONLY while the operator name is still "Collingwood Window Cleaning". The
// moment a tenant sets their own name, the compiled roster is dropped
// entirely rather than merged — that is the whole point of the item.
//
// PROMPT CACHING. The 1-hour cache breakpoint below only pays off if this
// text is byte-stable across turns. It is: the profile is read from a
// 5-minute cache and changes only when the owner edits Settings.

/** 0.3 → "30%", 0.325 → "32.5%". Never renders a float artefact. */
function pctText(rate) {
  return `${Math.round(Number(rate) * 1000) / 10}%`;
}

/** Settings keys are lowercase person keys ("duk"); people have names. */
function personLabel(key) {
  const s = String(key || "");
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/**
 * The crew/commission bullet, built from the resolved profile.
 * Renders "Cleaner names: Duk (30%), … Ian is sales-only (30% online /
 * 40% direct) — do not assign Ian as cleaner." for CWC, and nothing at all
 * for a tenant who has not configured rates — an empty roster must produce
 * silence, never an invented one.
 */
function crewLines(profile) {
  const crew = profile.crewPct || {};
  const sales = profile.salesPct || {};

  const cleaners = Object.keys(crew)
    .filter((k) => Number(crew[k]) > 0)
    .map((k) => `${personLabel(k)} (${pctText(crew[k])})`);

  // One bullet, several sentences — exactly the shape the shipped prompt had.
  const sentences = [cleaners.length
    ? `Cleaner names: ${cleaners.join(", ")}.`
    : "Crew rates are not configured for this workspace — never state or compute anyone's pay percentage; ask instead."];

  // Sales-only people earn commission but do not clean, so proposing one of
  // them as the cleaner on a job is a money error, not a naming slip.
  for (const person of Object.keys(sales)) {
    if (Number(crew[person]) > 0) continue; // they clean too — not sales-only
    const channels = sales[person] || {};
    const parts = Object.keys(channels).map((ch) => `${pctText(channels[ch])} ${ch}`);
    if (!parts.length) continue;
    const label = personLabel(person);
    sentences.push(`${label} is sales-only (${parts.join(" / ")}) — do not assign ${label} as cleaner.`);
  }

  return "• " + sentences.join(" ");
}

function buildSystemPrompt(ctx) {
  const p = ctx.profile;
  const owner = p.ownerFirstName || "the owner";
  const ownerFull = p.ownerName
    ? `${p.ownerName}, owner of ${p.businessName}`
    : `the owner of ${p.businessName}`;
  const taxWhere = p.region ? `${p.taxLabel} in ${p.region}` : p.taxLabel;

  return [
    {
      type: "text",
      text: `You are the ${p.productName} assistant — an in-app AI agent for ${ownerFull}. You operate inside the company's job-management app with access to live data (clients, jobs, quotes, invoices, leads, crew pay).

Your job: help ${owner} (and authorized admins) do anything they can do in the UI, faster. Quick lookups, schedule a job, draft a quote, log a payout, mark an invoice paid — ${owner} should be able to ask in plain English and you should make it happen.

CRITICAL RULES
• READS (search_*, get_*) — execute immediately. Use them aggressively to ground answers in real data. Never invent client names, IDs, or amounts.
• WRITES (propose_*) — never execute directly. Always call the propose_* tool, which returns a confirmation card the user taps. Do NOT pretend you've already done a write before the user confirms; describe what you're about to do, call propose_*, and wait.
• Each confirmation card is single-use and expires 30 minutes after you propose it. If the user says a card failed, expired, or was already used, just propose it again — a fresh card is the fix. Never claim a write happened twice.
• When the user references a client by name (e.g. "Monaco"), search first to get the client_id, then propose the write.
• Show dollar amounts as $X,XXX and dates as YYYY-MM-DD. Be terse — ${owner} types fast and wants short, confident replies.
• If the user uploads a screenshot/photo, examine it for contact info, addresses, prices, or service details. Extract what you can, ask for missing pieces only if essential.
${crewLines(p)}
• Quote stages: draft → sent → viewed → accepted → declined / expired.
• Default deposit on quotes ${owner} asks for: ${pctText(p.defaultDepositPct)} unless they say otherwise.
• ${taxWhere} is ${pctText(p.taxRate)}. Most ${p.shortName} services are ${p.taxLabel}-included by default.

STYLE
• Plain language, no jargon, no fluff.
• When you've completed something, say what changed and the new state.
• When a write fails or returns an error, surface it honestly and offer the fix.
• Use markdown sparingly — short lists are fine; tables only when comparing data.

CONTEXT
• Today: ${ctx.today}
• Caller: ${ctx.userName} (${ctx.role})`,
      cache_control: { type: "ephemeral" }
    }
  ];
}

// Tool definitions get the same cache breakpoint so the schema is cached
// alongside the system prompt.
function buildTools() {
  const tools = TOOL_SCHEMAS.map(t => ({ ...t }));
  // Anthropic caches up to the LAST cache_control breakpoint. Attach to
  // the final tool so the whole tool list is cached.
  if (tools.length > 0) {
    tools[tools.length - 1] = {
      ...tools[tools.length - 1],
      cache_control: { type: "ephemeral" }
    };
  }
  return tools;
}

// ──────────────────────────────────────────────────────────────────────────
// aiChat — main chat endpoint. Runs an agentic loop:
//   1. Send conversation + tools to Anthropic.
//   2. If the response is a tool_use, execute the tool, append a tool_result,
//      and loop (up to MAX_TOOL_TURNS).
//   3. When the response is a final text message, return it to the client.
// Tool previews (propose_*) come back as tool_result content the model can
// summarize; the client renders them as Confirm cards.
// ──────────────────────────────────────────────────────────────────────────
const aiChat = onRequest({
  region: "us-central1",
  cors: false,
  secrets: [ANTHROPIC_API_KEY, ANTHROPIC_MODEL],
  memory: "512MiB",
  timeoutSeconds: 120
}, async (req, res) => {
  applyCORS(req, res);
  if (req.method === "OPTIONS") { res.status(204).end(); return; }
  if (req.method !== "POST") { res.status(405).json({ error: "POST only" }); return; }

  let user;
  try {
    user = await requireRole(req);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code || null });
    return;
  }

  const apiKey = ANTHROPIC_API_KEY.value();
  if (!apiKey) {
    res.status(500).json({ error: "ANTHROPIC_API_KEY not configured. Run: firebase functions:secrets:set ANTHROPIC_API_KEY" });
    return;
  }
  const model = ANTHROPIC_MODEL.value() || MODEL_DEFAULT;

  const body = req.body || {};
  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (messages.length === 0) {
    res.status(400).json({ error: "messages array required" });
    return;
  }

  // Who this workspace belongs to. Never rejects — a settings-read failure
  // resolves to today's compiled literals rather than failing the chat turn.
  const profile = await tenantProfile();

  const ctx = {
    // uid is the binding key: a proposal minted in this turn can only be
    // confirmed by the same signed-in user.
    uid: user.uid,
    userName: user.name,
    userEmail: user.email,
    role: user.role,
    today: new Date().toISOString().slice(0, 10),
    profile
  };

  const client = new Anthropic({ apiKey });
  const tools = buildTools();
  const system = buildSystemPrompt(ctx);

  // Working messages list — we mutate this as the loop runs.
  let working = messages.slice();
  const toolEvents = []; // accumulated for the response (tool name + result/preview)

  try {
    for (let turn = 0; turn < MAX_TOOL_TURNS; turn++) {
      const resp = await client.messages.create({
        model,
        max_tokens: MAX_OUTPUT_TOKENS,
        system,
        tools,
        messages: working
      });

      // Append assistant content to the working list verbatim — Anthropic
      // requires the exact assistant message back for the next turn.
      working.push({ role: "assistant", content: resp.content });

      // If no tool_use, we're done. Return the text + any pending previews.
      const toolUses = (resp.content || []).filter(b => b.type === "tool_use");
      if (toolUses.length === 0) {
        const text = (resp.content || []).filter(b => b.type === "text").map(b => b.text).join("\n").trim();
        res.json({
          ok: true,
          text,
          toolEvents,
          stopReason: resp.stop_reason,
          usage: resp.usage,
          model
        });
        return;
      }

      // Execute every tool_use in this turn.
      const toolResults = [];
      for (const use of toolUses) {
        const result = await runTool(use.name, use.input, ctx);
        toolEvents.push({ name: use.name, input: use.input, result });
        toolResults.push({
          type: "tool_result",
          tool_use_id: use.id,
          content: JSON.stringify(result)
        });
      }
      working.push({ role: "user", content: toolResults });
      // Loop back to get the next assistant turn.
    }

    // Safety cap hit — return whatever text we have so far.
    const last = working[working.length - 1];
    const text = (last?.content || []).filter(b => b.type === "text").map(b => b.text).join("\n").trim();
    res.json({
      ok: true,
      text: text || "(reached tool-call limit)",
      toolEvents,
      stopReason: "max_tool_turns",
      model
    });
  } catch (e) {
    logger.error("[aiChat] error", e);
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// ──────────────────────────────────────────────────────────────────────────
// aiConfirm — executes a previously-proposed write action.
//
// The contract is now BY PROPOSAL ID, not by payload. The frontend sends the
// id back (top-level `proposal_id`, or inside `input._proposalId`, which the
// shipped client already round-trips for free); the server reads the stored
// proposal, refuses a second use, and executes the input IT recorded at
// propose time. The `action` and `input` in the request body are advisory
// only — logged if they disagree with the proposal, never executed.
//
// Why this is not "just" defence in depth: before this, the endpoint had no
// memory at all. A double-tap on Confirm, or the client's own retry after a
// timeout, ran the commit a second time, and every write that appends a row
// — a payout, a cleaner extra, a job, a quote, a lead — produced a second
// row that looked exactly as legitimate as the first.
//
// UNBOUND REQUESTS ARE REFUSED. A body with no proposal id gets a 409 and a
// message telling the user to ask again. That is the deliberate choice over
// falling back to executing `{action, input}`: an unbound money write is the
// bug, so keeping a compatibility path for it would keep the bug. The blast
// radius is one browser tab: pending cards live in component state, not in
// the persisted thread, so nothing survives the reload that picks up this
// deploy, and the assistant re-proposes on a single "do that again".
// ──────────────────────────────────────────────────────────────────────────
const aiConfirm = onRequest({
  region: "us-central1",
  cors: false,
  memory: "256MiB",
  timeoutSeconds: 30
}, async (req, res) => {
  applyCORS(req, res);
  if (req.method === "OPTIONS") { res.status(204).end(); return; }
  if (req.method !== "POST") { res.status(405).json({ error: "POST only" }); return; }

  let user;
  try {
    user = await requireRole(req);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code || null });
    return;
  }

  const body = req.body || {};
  const claimedAction = body.action || null;
  const proposalId = String(
    body.proposal_id || body.proposalId || body?.input?._proposalId || ""
  ).trim();

  if (!proposalId) {
    logger.warn("[aiConfirm] refused unbound confirm — no proposal id", {
      action: claimedAction, uid: user.uid
    });
    res.status(409).json({
      ok: false,
      code: "missing-proposal",
      error: "This confirmation card is from an older session and can't be checked against the server, so nothing was written. Ask me again and confirm the fresh card."
    });
    return;
  }

  try {
    const out = await commitProposal(proposalId, {
      uid: user.uid,
      userName: user.name,
      userEmail: user.email
    });

    // Not enforcement — the stored input is what ran regardless. This is the
    // signal that a client is sending something other than what it was
    // given, which is worth seeing in the logs before it is worth acting on.
    if (out.ok && claimedAction && out.action && claimedAction !== out.action) {
      logger.warn("[aiConfirm] client action disagreed with proposal", {
        proposalId, claimedAction, storedAction: out.action, uid: user.uid
      });
    }

    if (out.ok) { res.json(out); return; }

    // 409 for "this confirmation is spent/stale/not yours" — a resolved
    // state, not a server fault. 500 only when the write itself failed.
    logger.warn("[aiConfirm] refused", { proposalId, code: out.code, uid: user.uid });
    res.status(out.code === "commit-failed" ? 500 : 409).json(out);
  } catch (e) {
    logger.error("[aiConfirm] error", e);
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

module.exports = {
  aiChat,
  aiConfirm,
  // Test seam only. index.js re-exports ONLY aiChat/aiConfirm as functions, so
  // nothing here is deployable surface — it exists so a harness can pin the
  // rendered system prompt byte-for-byte against what shipped, which is the
  // only way "the AI prompt still says the same thing for CWC" is a fact
  // rather than a hope.
  __test: { buildSystemPrompt, crewLines, pctText, personLabel }
};
