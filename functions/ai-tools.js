/**
 * AI tool catalog — schemas + handlers.
 *
 * Each tool maps a Claude function-call to a server-side action against
 * Firestore (admin SDK). Reads are safe and execute immediately. Writes
 * return a "preview" object that the frontend shows the user with a Confirm
 * button — and, since 2026-08-02, ALSO mint a one-shot proposal document in
 * `aiProposals` that binds that preview to the write. aiConfirm consumes the
 * proposal by id and executes the server's stored input, so a confirm cannot
 * be replayed and a confirm body cannot be tampered with. See the "Proposal
 * ledger" block below.
 *
 * THE COVENANT is unchanged: no write reaches Firestore until a human taps
 * Confirm. This file hardens that step; it never bypasses it.
 *
 * Adding a new write tool:
 *   1. Add an entry to TOOL_SCHEMAS with JSONSchema input.
 *   2. Add a propose_* handler in PROPOSE returning previewWrite(...).
 *      runTool mints the proposal for you — do not mint one by hand.
 *   3. Add the matching COMMIT handler. If it APPENDS a row, stamp
 *      `_proposalId: ctx.proposalId` on it and skip via alreadyAppended()
 *      when that stamp is already present.
 */

const admin = require("firebase-admin");
const db = admin.firestore();
const { assertNoArrayLoss, leadsOf } = require("./wipe-guard.js");

// Constants pulled from the v2 store. Mirror these manually here so the
// function doesn't need a build step against the v2 source.
const CLEANER_PCT = {
  duk:   0.30,
  kevin: 0.30,
  sam:   0.35,
  chris: 0.30,
  shiro: 0.25,
  ian:   0
};
const SALES_PCT = {
  ian: { online: 0.30, direct: 0.40 }
};
const CWC_DATA_PATH = "cwc/data";       // main collection doc
const CWC_QUOTES_PATH = "cwc/quotes";   // separate quotes doc
const PUBLIC_SHARES = "publicShares";

// One-shot proposal ledger. A propose_* tool call mints a doc here carrying
// the SERVER's validated input; aiConfirm consumes it by id inside a
// transaction and executes what the server stored, never what the client
// posts back. See the "Proposal ledger" block below for the full rationale.
const AI_PROPOSALS = "aiProposals";
// 30 minutes. Long enough that Sam can read a card, get pulled onto a roof,
// and come back to it; short enough that a stale tab left open overnight
// cannot commit a payout against numbers that have since moved.
const PROPOSAL_TTL_MS = 30 * 60 * 1000;
// Matches NOTES_MAX in index.js — the merge branch appends on every repeat,
// and everything lands in the one 1 MiB doc the whole app depends on.
const NOTES_MAX = 8000;

// ──────────────────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────────────────

async function readData() {
  const snap = await db.doc(CWC_DATA_PATH).get();
  return snap.exists ? (snap.data() || {}) : {};
}
async function readQuotes() {
  const snap = await db.doc(CWC_QUOTES_PATH).get();
  return snap.exists ? (snap.data() || {}) : {};
}
// Both writers are TRANSACTIONAL and WIPE-GUARDED — the previous
// read-then-set shape here was byte-for-byte the pattern that destroyed 27
// leads on 2026-05-15 (a stale read racing a concurrent write, no guard).
// The builder runs against the transaction's fresh snapshot; a patch that
// would shrink any guarded business array is refused before it can commit.
// Every handler below only appends or edits in place, so the guard can
// never block a legitimate write.
async function writeDataPatch(makePatch, label = "ai-tools") {
  const ref = db.doc(CWC_DATA_PATH);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const raw = snap.exists ? (snap.data() || {}) : {};
    const patch = await Promise.resolve(makePatch(raw));
    if (!patch || Object.keys(patch).length === 0) return;
    assertNoArrayLoss(raw, patch, label);
    tx.set(ref, patch, { merge: true });
  });
}
async function writeQuotesPatch(makePatch, label = "ai-tools-quotes") {
  const ref = db.doc(CWC_QUOTES_PATH);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const raw = snap.exists ? (snap.data() || {}) : {};
    const patch = await Promise.resolve(makePatch(raw));
    if (!patch || Object.keys(patch).length === 0) return;
    assertNoArrayLoss(raw, patch, label);
    tx.set(ref, patch, { merge: true });
  });
}

// `leadsOf` is imported from ./wipe-guard.js at the top of this file. It used
// to be defined here AND identically in functions/index.js — two copies of the
// rule whose divergence destroyed 27 leads on 2026-05-15. It now lives beside
// FIELD_ALIASES, which is the same rule pointed the other way. Reading only
// `raw.leads` — what this file did until 2026-08-02 — meant assistant-created
// leads went to a key the app never reads, and searches ran over the fossil.
// READ the longer of the two names; WRITE the canonical key (`formspreeLeads`).

// A lead in one of these states is still being worked, so a second contact
// from the same number is the SAME lead, not a new one. Verbatim from the
// formspreeLead webhook's dedupe set — the assistant must not be able to
// create the duplicate that the webhook refuses to create.
const OPEN_LEAD_STATUSES = new Set(["new", "contacted", "quoted", "sent"]);
function openLeadIndexByPhone(arr, phone) {
  const digits = last10(phone);
  if (!digits) return -1;
  return (arr || []).findIndex((l) => {
    const ld = last10(l?.phone);
    return ld && ld === digits && OPEN_LEAD_STATUSES.has(String(l?.status || "new").toLowerCase());
  });
}
async function findOpenLeadByPhone(phone) {
  if (!last10(phone)) return null;
  try {
    const raw = await readData();
    const arr = leadsOf(raw);
    const i = openLeadIndexByPhone(arr, phone);
    return i >= 0 ? arr[i] : null;
  } catch (e) { return null; } // preview hint only — never block a proposal
}

function nowIso() { return new Date().toISOString(); }
function todayISO() { return new Date().toISOString().slice(0, 10); }
function normCleaner(s) {
  const k = String(s || "").toLowerCase().trim();
  if (k === "me (owner)" || k === "me" || k === "owner") return "sam";
  return k;
}
function pctForCleaner(name) {
  const k = normCleaner(name);
  return CLEANER_PCT[k] != null ? CLEANER_PCT[k] : 0.30;
}
function jobCutFor(j) {
  const total = Number(j?.total) || 0;
  const pct = j?.cleanerPctApplied != null ? Number(j.cleanerPctApplied) : pctForCleaner(j?.cleaner);
  return Math.round(total * pct * 100) / 100;
}
function isJobDone(j) {
  const s = String(j?.status || "").toLowerCase();
  return s === "done" || s === "completed" || !!j?.completedAt;
}
function isJobPaid(j) {
  return j?.payStatus === "paid" || j?.paid === true || !!j?.paidAt;
}
function isInvoicePaid(inv) {
  return inv?.payStatus === "paid" || inv?.paid === true || !!inv?.paidAt;
}
function maxIdIn(arr, fallback = 0) {
  return (arr || []).reduce((m, x) => Math.max(m, Number(x?.id) || 0), fallback);
}
function replaceById(arr, id, fn) {
  return (arr || []).map(x => x?.id === id ? fn(x) : x);
}
// Phone identity across every format Sam's sources use: "(705) 444-1234",
// "+17054441234", "705-444-1234" all reduce to the same ten digits. Same
// rule the formspreeLead webhook and the SMS router already match on.
function last10(p) {
  return String(p || "").replace(/\D/g, "").slice(-10);
}
function clampTail(s, max = NOTES_MAX) {
  const str = String(s == null ? "" : s);
  return str.length > max ? "…[older notes truncated]\n" + str.slice(-max) : str;
}
// Firestore rejects a write containing `undefined` anywhere in the payload,
// and the propose_* handlers hand us objects built by destructuring optional
// fields — `{ name, phone, email }` with two of them absent is three keys,
// two of them undefined. Strip them before the proposal doc is written, or
// minting throws and a perfectly good preview turns into an error card.
function stripUndefined(v) {
  if (Array.isArray(v)) return v.map(stripUndefined).filter(x => x !== undefined);
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const out = {};
    for (const k of Object.keys(v)) {
      if (v[k] === undefined) continue;
      out[k] = stripUndefined(v[k]);
    }
    return out;
  }
  return v;
}

// ──────────────────────────────────────────────────────────────────────────
// Read tools (safe — execute immediately, no confirm)
// ──────────────────────────────────────────────────────────────────────────

async function searchClients({ query = "", limit = 10 } = {}) {
  const raw = await readData();
  const term = String(query || "").toLowerCase().trim();
  let arr = (raw.clients || []);
  if (term) {
    arr = arr.filter(c => {
      const hay = [c.name, c.phone, c.email, c.address].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(term);
    });
  }
  return arr.slice(0, limit).map(c => ({
    id: c.id, name: c.name, phone: c.phone, email: c.email,
    address: c.address, service: c.service, notes: c.notes
  }));
}

async function searchJobs({ query = "", limit = 10, status, cleaner, from_date, to_date } = {}) {
  const raw = await readData();
  let arr = (raw.jobs || []);
  if (status === "done") arr = arr.filter(isJobDone);
  else if (status === "scheduled") arr = arr.filter(j => !isJobDone(j));
  else if (status === "unpaid") arr = arr.filter(j => isJobDone(j) && !isJobPaid(j));
  if (cleaner) arr = arr.filter(j => normCleaner(j.cleaner) === normCleaner(cleaner));
  if (from_date) arr = arr.filter(j => (j.date || "") >= from_date);
  if (to_date) arr = arr.filter(j => (j.date || "") <= to_date);
  const term = String(query || "").toLowerCase().trim();
  if (term) {
    const clients = raw.clients || [];
    arr = arr.filter(j => {
      const c = clients.find(x => x.id === j.clientId);
      const hay = [c?.name, j.service, j.notes].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(term);
    });
  }
  const clientById = new Map((raw.clients || []).map(c => [c.id, c]));
  return arr.slice(0, limit).map(j => ({
    id: j.id, date: j.date, time: j.time, dur: j.dur,
    client: clientById.get(j.clientId)?.name || j.clientName || "Unknown",
    clientId: j.clientId,
    cleaner: j.cleaner,
    service: j.service,
    total: j.total,
    status: j.status,
    paid: isJobPaid(j),
    soldBy: j.soldBy,
    cashCollector: j.cashCollector
  }));
}

async function searchQuotes({ query = "", limit = 10, status } = {}) {
  const qDoc = await readQuotes();
  const raw = await readData();
  let arr = (qDoc.quotes || []);
  if (status) arr = arr.filter(q => String(q.status || "draft").toLowerCase() === String(status).toLowerCase());
  const term = String(query || "").toLowerCase().trim();
  if (term) {
    arr = arr.filter(q => {
      const hay = [q.clientName, q.title, q.service, q.notes, "#" + (q.num || q.id)].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(term);
    });
  }
  arr = arr.slice().sort((a, b) => Number(b.num || b.id) - Number(a.num || a.id));
  return arr.slice(0, limit).map(q => ({
    num: q.num || q.id,
    id: q.id,
    clientId: q.clientId,
    clientName: q.clientName,
    title: q.title,
    service: q.service,
    status: q.status,
    grand: q.grand,
    deposit: q.deposit,
    depositPct: q.depositPct,
    date: q.date,
    expires: q.expires
  }));
}

async function searchInvoices({ query = "", limit = 10, status } = {}) {
  const raw = await readData();
  let arr = (raw.invoices || []);
  if (status === "unpaid") arr = arr.filter(i => !isInvoicePaid(i));
  else if (status === "paid") arr = arr.filter(isInvoicePaid);
  const term = String(query || "").toLowerCase().trim();
  if (term) {
    arr = arr.filter(i => {
      const c = (raw.clients || []).find(x => x.id === i.clientId);
      const hay = [c?.name, i.clientName, i.notes, "#" + i.id].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(term);
    });
  }
  arr = arr.slice().sort((a, b) => Number(b.num || b.id) - Number(a.num || a.id));
  const clientById = new Map((raw.clients || []).map(c => [c.id, c]));
  return arr.slice(0, limit).map(i => ({
    id: i.id,
    num: i.num,
    client: clientById.get(i.clientId)?.name || i.clientName || "Unknown",
    clientId: i.clientId,
    date: i.date,
    total: i.total,
    grand: i.grand,
    paid: isInvoicePaid(i),
    payMethod: i.payMethod,
    notes: i.notes,
    quoteId: i.quoteId
  }));
}

async function searchLeads({ query = "", limit = 10, status } = {}) {
  const raw = await readData();
  let arr = leadsOf(raw);
  if (status) arr = arr.filter(l => String(l.status || "new").toLowerCase() === String(status).toLowerCase());
  const term = String(query || "").toLowerCase().trim();
  if (term) {
    arr = arr.filter(l => {
      const hay = [l.name, l.phone, l.email, l.service, l.notes].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(term);
    });
  }
  arr = arr.slice().sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return arr.slice(0, limit).map(l => ({
    id: l.id, name: l.name, phone: l.phone, email: l.email,
    service: l.service, status: l.status, source: l.sourceForm,
    notes: l.notes, createdAt: l.createdAt, total: l.total
  }));
}

async function getClient({ id }) {
  const raw = await readData();
  const c = (raw.clients || []).find(x => x.id === Number(id));
  if (!c) return { error: "client not found: " + id };
  const jobs = (raw.jobs || []).filter(j => j.clientId === c.id);
  const invoices = (raw.invoices || []).filter(i => i.clientId === c.id);
  const qDoc = await readQuotes();
  const quotes = (qDoc.quotes || []).filter(q => q.clientId === c.id);
  return {
    ...c,
    summary: {
      jobs:     jobs.length,
      done:     jobs.filter(isJobDone).length,
      quotes:   quotes.length,
      invoices: invoices.length,
      unpaid:   invoices.filter(i => !isInvoicePaid(i)).length,
      lifetimeRevenue: jobs.reduce((s, j) => s + (Number(j.total) || 0), 0)
    },
    recentJobs:     jobs.slice(-3).map(j => ({ date: j.date, service: j.service, total: j.total, status: j.status })),
    activeQuotes:   quotes.filter(q => !["declined", "expired"].includes(String(q.status || "").toLowerCase()))
                       .map(q => ({ num: q.num || q.id, title: q.title, grand: q.grand, status: q.status })),
    openInvoices:   invoices.filter(i => !isInvoicePaid(i)).map(i => ({ num: i.num || i.id, grand: i.grand, date: i.date }))
  };
}

async function getQuote({ num }) {
  const qDoc = await readQuotes();
  const q = (qDoc.quotes || []).find(x => Number(x.num || x.id) === Number(num));
  if (!q) return { error: "quote not found: " + num };
  return q;
}
async function getInvoice({ num }) {
  const raw = await readData();
  const inv = (raw.invoices || []).find(x => Number(x.num || x.id) === Number(num));
  if (!inv) return { error: "invoice not found: " + num };
  return inv;
}
async function getJob({ id }) {
  const raw = await readData();
  const j = (raw.jobs || []).find(x => Number(x.id) === Number(id));
  if (!j) return { error: "job not found: " + id };
  return j;
}

async function getDashboardSnapshot() {
  const raw = await readData();
  const qDoc = await readQuotes();
  const today = todayISO();
  const jobs = raw.jobs || [];
  const invoices = raw.invoices || [];
  const quotes = qDoc.quotes || [];
  const leads = leadsOf(raw);
  const todayJobs = jobs.filter(j => j.date === today);
  const doneToday = todayJobs.filter(isJobDone).length;
  const unpaidInvoices = invoices.filter(i => !isInvoicePaid(i));
  const unpaidTotal = unpaidInvoices.reduce((s, i) => s + (Number(i.grand || i.total) || 0), 0);
  const activeQuotes = quotes.filter(q => {
    const s = String(q.status || "draft").toLowerCase();
    return s !== "declined" && s !== "expired";
  });
  return {
    today,
    todayJobsCount: todayJobs.length,
    todayDoneCount: doneToday,
    unpaidInvoiceCount: unpaidInvoices.length,
    unpaidTotal,
    activeQuoteCount: activeQuotes.length,
    activeQuotePipeline: activeQuotes.reduce((s, q) => s + (Number(q.grand) || 0), 0),
    leadsCount: leads.length,
    newLeadsCount: leads.filter(l => String(l.status || "new").toLowerCase() === "new").length,
    clientCount: (raw.clients || []).length,
    cleaners: Object.keys(CLEANER_PCT).filter(k => k !== "ian" && k !== "sam")
  };
}

// ──────────────────────────────────────────────────────────────────────────
// Write tools (return a "preview" — frontend gets a Confirm card)
//
// The pattern: each write tool returns `{ preview: true, action: 'name',
// input: {...} }`. The frontend renders a confirmation card. When the user
// taps Confirm, the frontend calls `confirmAction` which routes back to
// the corresponding commit function below. No commits happen without a
// fresh confirm — even if Claude tries to call commit_* directly, the
// server validates the action came through the confirm path.
// ──────────────────────────────────────────────────────────────────────────

function previewWrite(action, input, summary) {
  return {
    preview: true,
    action,
    input,
    summary,
    requires_confirmation: true
  };
}

// ──────────────────────────────────────────────────────────────────────────
// Proposal ledger — the binding between "what the user was shown" and
// "what commits".
//
// Until 2026-08-02 the preview travelled to the browser and came straight
// back as `{action, input}`, and aiConfirm executed it verbatim. Two things
// followed from that, both live:
//
//   • REPLAY. Nothing on the server remembered that a confirm had already
//     run. A double-tap on Confirm, or any client retry after a timeout,
//     executed the commit twice. Every duplicate landed on a blind append:
//     a second payoutRecords row (the crew looks paid twice on the books),
//     a second cleanerExtras row, a second job, a second quote burning a
//     second number, a second lead. Only the in-place edits — mark_job_done,
//     mark_invoice_paid, update_client — survived a replay unharmed, and
//     that was luck, not design.
//   • UNBOUND INPUT. The confirm body was the only source of truth for what
//     to write, so the amount the user approved on the card and the amount
//     that hit Firestore were connected by nothing but the client's good
//     behaviour.
//
// The fix is one document. propose_* mints aiProposals/{id} holding the
// action, the SERVER's validated input, the creator, and an expiry.
// aiConfirm consumes strictly BY ID inside a transaction: read, refuse if
// missing / expired / already-consumed / created by someone else, mark
// consumed, then execute the STORED input. A replay is a clean no-op with
// an honest message, and a tampered input cannot commit — the client's
// `input` is never read on the confirm path at all.
//
// The id rides back to the browser inside `input._proposalId` as well as
// top-level `proposal_id`. That is deliberate: the shipped client copies
// `result.input` verbatim into the confirm body, so the binding works
// against the client that is deployed RIGHT NOW with no frontend change,
// while a future client can send `proposal_id` top-level instead.
// ──────────────────────────────────────────────────────────────────────────

async function mintProposal(preview, ctx) {
  const ref = db.collection(AI_PROPOSALS).doc();
  const createdMs = Date.now();
  const expiresMs = createdMs + PROPOSAL_TTL_MS;
  await ref.set({
    action:  preview.action,
    // The canonical copy. Stored WITHOUT _proposalId so the commit handler
    // sees exactly the input the propose handler validated.
    input:   stripUndefined(preview.input || {}),
    summary: preview.summary || "",
    createdAt:    new Date(createdMs).toISOString(),
    createdAtMs:  createdMs,
    expiresAtMs:  expiresMs,
    // Timestamp twin so a Firestore TTL policy on `expiresAt` can sweep the
    // collection. Nothing depends on the policy existing — expiry is decided
    // from expiresAtMs at consume time.
    expiresAt: admin.firestore.Timestamp.fromMillis(expiresMs),
    createdByUid:   ctx?.uid || null,
    createdByName:  ctx?.userName || "",
    createdByEmail: ctx?.userEmail || "",
    consumed: false
  });
  return {
    ...preview,
    proposal_id: ref.id,
    expires_at: new Date(expiresMs).toISOString(),
    input: { ...(preview.input || {}), _proposalId: ref.id }
  };
}

// Consume a proposal by id and run it. Returns a result envelope rather than
// throwing, so the HTTP layer can map every outcome to an honest message.
async function commitProposal(proposalId, ctx) {
  const id = String(proposalId || "").trim();
  if (!id) {
    return {
      ok: false, code: "missing-proposal",
      error: "That confirmation could not be verified against the server, so nothing was written. Ask me again and confirm the fresh card."
    };
  }
  const ref = db.collection(AI_PROPOSALS).doc(id);

  // Claim-then-execute. The claim is its own transaction, so two taps
  // racing each other cannot both win it: the loser reads consumed=true.
  let claim = null;
  await db.runTransaction(async (tx) => {
    claim = null; // reset — Firestore re-runs this callback on contention
    const snap = await tx.get(ref);
    if (!snap.exists) { claim = { code: "not-found" }; return; }
    const p = snap.data() || {};
    if (p.consumed === true) { claim = { code: "replay", proposal: p }; return; }
    // Fail CLOSED: a proposal with no readable expiry is treated as expired
    // rather than as eternal.
    if ((Number(p.expiresAtMs) || 0) <= Date.now()) { claim = { code: "expired", proposal: p }; return; }
    if (p.createdByUid && ctx?.uid && p.createdByUid !== ctx.uid) {
      claim = { code: "wrong-user", proposal: p }; return;
    }
    tx.update(ref, {
      consumed: true,
      consumedAt: nowIso(),
      consumedAtMs: Date.now(),
      consumedByUid: ctx?.uid || null,
      consumedByName: ctx?.userName || ""
    });
    claim = { code: "claimed", proposal: p };
  });

  if (!claim || claim.code === "not-found") {
    return {
      ok: false, code: "not-found",
      error: "That confirmation is no longer on file — nothing was written. Ask me again and confirm the fresh card."
    };
  }
  if (claim.code === "expired") {
    return {
      ok: false, code: "expired",
      error: "That confirmation expired (30-minute limit), so nothing was written. Ask me again and I'll put up a fresh card."
    };
  }
  if (claim.code === "wrong-user") {
    return {
      ok: false, code: "wrong-user",
      error: "That confirmation was created by a different signed-in user, so nothing was written. Ask me again from this account."
    };
  }
  if (claim.code === "replay") {
    const p = claim.proposal || {};
    if (p.failed === true) {
      return {
        ok: false, code: "replay-failed",
        error: "That confirmation was already used and it did not complete, so nothing was written. Ask me again to retry."
      };
    }
    // The honest, idempotent answer to a double-tap: it already happened
    // once, exactly once, and here is what it did. Same semantics as the
    // Stripe webhook's "already reconciled" 200.
    return {
      ok: true, replay: true, action: p.action || null, summary: p.summary || "",
      result: p.result != null ? p.result : null,
      message: "Already done — this confirmation had already been used, so nothing was written twice."
    };
  }

  const p = claim.proposal || {};
  try {
    const result = await commitAction(p.action, p.input || {}, { ...(ctx || {}), proposalId: id });
    // Best-effort receipt. A failure to stamp the receipt must not turn a
    // committed write into a reported error.
    try { await ref.update({ result: stripUndefined(result) ?? null, succeededAt: nowIso() }); } catch (e) { /* ignore */ }
    return { ok: true, action: p.action, summary: p.summary || "", result };
  } catch (e) {
    const msg = String(e?.message || e);
    // The proposal stays consumed. Every commit handler writes inside a
    // single transaction, so a throw means nothing landed — but re-opening
    // the proposal would hand the replay window back, and a burned card
    // costs one re-ask while a double payout costs real money.
    try { await ref.update({ failed: true, error: msg, failedAt: nowIso() }); } catch (e2) { /* ignore */ }
    return {
      ok: false, code: "commit-failed",
      error: msg + " — nothing was written. Ask me again to retry."
    };
  }
}

const PROPOSE = {
  async create_client(input) {
    const { name, phone, email, address, service, notes } = input || {};
    if (!name) return { error: "name is required" };
    return previewWrite("create_client", { name, phone, email, address, service, notes },
      `Create client "${name}"${address ? ` at ${address}` : ""}.`);
  },
  async update_client(input) {
    const { id, ...fields } = input || {};
    if (!id) return { error: "id is required" };
    return previewWrite("update_client", input,
      `Update client #${id}: ${Object.keys(fields).join(", ")}.`);
  },
  async create_job(input) {
    const { client_id, date, time, dur, cleaner, total, service, soldBy, notes } = input || {};
    if (!client_id) return { error: "client_id is required" };
    if (!date) return { error: "date is required" };
    return previewWrite("create_job", input,
      `Schedule a ${service || "job"} on ${date}${time ? " at " + time : ""}${cleaner ? " · " + cleaner : ""} · ${total ? "$" + total : "no total"}.`);
  },
  async mark_job_done(input) {
    const { id, payMethod, cashCollector } = input || {};
    if (!id) return { error: "id is required" };
    return previewWrite("mark_job_done", input,
      `Mark job #${id} as done${payMethod ? ` (${payMethod}${cashCollector ? " · " + cashCollector : ""})` : ""}.`);
  },
  async mark_invoice_paid(input) {
    const { num, payMethod, cashCollector } = input || {};
    if (!num) return { error: "num is required" };
    return previewWrite("mark_invoice_paid", input,
      `Mark invoice #${num} as paid${payMethod ? ` (${payMethod}${cashCollector ? " · " + cashCollector : ""})` : ""}.`);
  },
  async create_quote(input) {
    const { client_id, lines, deposit_pct, title, service, notes } = input || {};
    if (!client_id) return { error: "client_id is required" };
    const items = (lines || []).map(l => ({ qty: Number(l.qty) || 1, description: l.description || l.desc || "", rate: Number(l.rate ?? l.price) || 0 }));
    const subtotal = items.reduce((s, it) => s + (it.qty * it.rate), 0);
    return previewWrite("create_quote", { ...input, items, subtotal },
      `Draft a ${items.length}-line quote for client #${client_id}${title ? ` · ${title}` : ""}${deposit_pct ? ` · ${deposit_pct}% deposit` : ""} · subtotal $${subtotal.toFixed(0)}.`);
  },
  async set_quote_status(input) {
    const { num, status } = input || {};
    if (!num || !status) return { error: "num + status required" };
    return previewWrite("set_quote_status", input, `Move quote #${num} → ${status}.`);
  },
  async create_lead(input) {
    const { name, phone, email, service, notes, source } = input || {};
    if (!name && !phone) return { error: "name or phone required" };
    // Tell the truth on the card: if this phone already has an open lead the
    // commit merges into it rather than spawning a second row. Advisory only
    // — the commit re-checks inside its own transaction.
    const dup = await findOpenLeadByPhone(phone);
    const summary = dup
      ? `Add this to existing open lead #${dup.id}${dup.name ? ` (${dup.name})` : ""} — same phone, so no duplicate row.`
      : `Create lead "${name || phone}"${service ? ` · ${service}` : ""}.`;
    return previewWrite("create_lead", input, summary);
  },
  async add_cleaner_extra(input) {
    const { cleaner, amount, type, note, date } = input || {};
    if (!cleaner || !amount) return { error: "cleaner + amount required" };
    return previewWrite("add_cleaner_extra", input,
      `Log a ${type === "deduct" ? "deduction" : "bonus"} of $${amount} for ${cleaner}${note ? ` — ${note}` : ""}.`);
  },
  async record_payout(input) {
    const { crew_member, amount, method, note, date } = input || {};
    if (!crew_member || !amount) return { error: "crew_member + amount required" };
    return previewWrite("record_payout", input,
      `Record a $${amount} ${method || "e-Transfer"} payout to ${crew_member}.`);
  }
};

// ──────────────────────────────────────────────────────────────────────────
// Commit handlers — the ACTUAL writes. Only called when the frontend
// re-sends the action with a confirmed flag. Claude doesn't call these
// directly; they're invoked by aiChat's confirmAction endpoint.
// ──────────────────────────────────────────────────────────────────────────

// Second line of defence, one layer below the proposal ledger. Every blind
// append stamps the proposal id it came from, and re-checks for that stamp
// inside the SAME transaction that does the append. The ledger already makes
// a double-commit impossible; this makes the append itself idempotent, so
// even a claim that somehow ran twice cannot produce two rows.
function alreadyAppended(arr, pid) {
  if (!pid) return null;
  return (arr || []).find(x => x && x._proposalId === pid) || null;
}

const COMMIT = {
  async create_client(input, ctx) {
    const { name, phone = "", email = "", address = "", service = "", notes = "" } = input || {};
    if (!name) throw new Error("name required");
    const who = ctx?.userName || "ai";
    const pid = ctx?.proposalId || null;
    let newId;
    await writeDataPatch((raw) => {
      const arr = raw.clients || [];
      const prior = alreadyAppended(arr, pid);
      if (prior) { newId = prior.id; return {}; }
      // Dedupe by phone/email like store.createClient does.
      const normP = (p) => String(p || "").replace(/\D/g, "");
      const normE = (e) => String(e || "").trim().toLowerCase();
      const dup = arr.find(c => {
        if (c?.type === "lead") return false;
        if (phone && normP(c.phone) === normP(phone)) return true;
        if (email && normE(c.email) === normE(email)) return true;
        return false;
      });
      if (dup) { newId = dup.id; return {}; }
      newId = maxIdIn(arr) + 1;
      const newClient = {
        id: newId, name, phone, email, address, service, notes,
        type: "client",
        createdAt: nowIso(), createdBy: who,
        lastEditedAt: nowIso(), lastEditedBy: who,
        ...(pid ? { _proposalId: pid } : {})
      };
      return { clients: [...arr, newClient] };
    });
    return { ok: true, client_id: newId };
  },
  async update_client(input, ctx) {
    const { id, ...fields } = input || {};
    if (!id) throw new Error("id required");
    const who = ctx?.userName || "ai";
    await writeDataPatch((raw) => ({
      clients: replaceById(raw.clients, Number(id), (c) => ({ ...c, ...fields, lastEditedAt: nowIso(), lastEditedBy: who }))
    }));
    return { ok: true, client_id: Number(id) };
  },
  async create_job(input, ctx) {
    const { client_id, date, time = "09:00", dur = 2, cleaner = "", total = 0, service = "", soldBy = null, notes = "" } = input || {};
    if (!client_id) throw new Error("client_id required");
    if (!date) throw new Error("date required");
    const who = ctx?.userName || "ai";
    const pid = ctx?.proposalId || null;
    let newId;
    await writeDataPatch((raw) => {
      const arr = raw.jobs || [];
      const prior = alreadyAppended(arr, pid);
      if (prior) { newId = prior.id; return {}; }
      newId = maxIdIn(arr) + 1;
      const newJob = {
        id: newId, clientId: Number(client_id),
        date, time, dur: Number(dur) || 2,
        cleaner, total: Number(total) || 0, service, soldBy, notes,
        status: "scheduled",
        _createdAt: nowIso(), _createdBy: who,
        ...(pid ? { _proposalId: pid } : {})
      };
      return { jobs: [...arr, newJob] };
    });
    return { ok: true, job_id: newId };
  },
  async mark_job_done(input, ctx) {
    const { id, payMethod = null, cashCollector = null } = input || {};
    if (!id) throw new Error("id required");
    const who = ctx?.userName || "ai";
    await writeDataPatch((raw) => {
      const jobs = raw.jobs || [];
      const job = jobs.find(j => Number(j.id) === Number(id));
      if (!job) throw new Error("job not found: " + id);
      const pctApplied = pctForCleaner(job.cleaner);
      const payout = jobCutFor(job);
      const resolvedCollector = (payMethod === "cash" || payMethod === "Cash")
        ? (cashCollector || job.cleaner || null) : null;
      return {
        jobs: replaceById(jobs, Number(id), (j) => ({
          ...j,
          status: "done",
          completedAt: nowIso(), completedBy: who,
          lastEditedAt: nowIso(), lastEditedBy: who,
          cleanerPctApplied: pctApplied, cleanerPayout: payout,
          ...(payMethod ? { payMethod, payStatus: "paid", paid: true, paidAt: nowIso() } : {}),
          ...(resolvedCollector ? { cashCollector: resolvedCollector } : {})
        }))
      };
    });
    return { ok: true };
  },
  async mark_invoice_paid(input, ctx) {
    const { num, payMethod = "e-Transfer", cashCollector = null } = input || {};
    if (!num) throw new Error("num required");
    const who = ctx?.userName || "ai";
    await writeDataPatch((raw) => {
      const arr = raw.invoices || [];
      const target = arr.find(i => Number(i.num || i.id) === Number(num));
      if (!target) throw new Error("invoice not found: " + num);
      return {
        invoices: arr.map(i => Number(i.num || i.id) === Number(num) ? ({
          ...i, payStatus: "paid", paid: true, payMethod,
          paidAt: nowIso(), lastEditedAt: nowIso(), lastEditedBy: who,
          ...(cashCollector ? { cashCollector } : {})
        }) : i)
      };
    });
    return { ok: true };
  },
  async create_quote(input, ctx) {
    const { client_id, items = [], title = "", service = "", notes = "", terms = "", deposit_pct = 0, bullets = [], bulletsTitle = null, includeHst = true } = input || {};
    if (!client_id) throw new Error("client_id required");
    const subtotal = (items || []).reduce((s, it) => s + ((Number(it.qty) || 1) * (Number(it.rate ?? it.price) || 0)), 0);
    const hst = includeHst ? Math.round(subtotal * 0.13 * 100) / 100 : 0;
    const grand = Math.round((subtotal + hst) * 100) / 100;
    const deposit = deposit_pct ? Math.round(grand * (Number(deposit_pct) / 100) * 100) / 100 : 0;
    const balance = grand - deposit;
    const who = ctx?.userName || "ai";
    const pid = ctx?.proposalId || null;
    let newNum;
    await writeQuotesPatch((raw) => {
      const arr = raw.quotes || [];
      // A replayed create_quote burns a second quote number as well as
      // writing a second document — the number sequence never gives it back.
      const prior = alreadyAppended(arr, pid);
      if (prior) { newNum = prior.num || prior.id; return {}; }
      const maxNum = arr.reduce((m, q) => Math.max(m, Number(q.num) || Number(q.id) || 0), 0);
      newNum = Math.max(maxNum + 1, Number(raw.nextQuoteNum) || 1001);
      const newQ = {
        num: newNum, id: newNum,
        clientId: Number(client_id),
        clientName: "", clientPhone: "", clientEmail: "", clientAddress: "",
        title, service,
        items, lines: items.map(it => ({ qty: it.qty, desc: it.description || it.desc || "", price: it.rate ?? it.price })),
        subtotal, hst, grand,
        deposit, depositPct: Number(deposit_pct) || 0, balance,
        includeHst, date: todayISO(), expires: "",
        notes, terms,
        bullets: Array.isArray(bullets) ? bullets : [],
        bulletsTitle,
        status: "draft",
        createdAt: Date.now(), updatedAt: Date.now(),
        createdBy: who,
        ...(pid ? { _proposalId: pid } : {})
      };
      return { quotes: [...arr, newQ], nextQuoteNum: newNum + 1 };
    });
    return { ok: true, quote_num: newNum };
  },
  async set_quote_status(input, ctx) {
    const { num, status } = input || {};
    if (!num || !status) throw new Error("num + status required");
    await writeQuotesPatch((raw) => {
      const arr = raw.quotes || [];
      return {
        quotes: arr.map(q => Number(q.num || q.id) === Number(num) ? ({
          ...q, status,
          [`${status}At`]: nowIso(),
          updatedAt: Date.now()
        }) : q)
      };
    });
    return { ok: true };
  },
  async create_lead(input, ctx) {
    const who = ctx?.userName || "ai";
    const pid = ctx?.proposalId || null;
    let newId = null;
    let merged = false;
    await writeDataPatch((raw) => {
      // Reset per attempt — Firestore re-runs this builder on contention.
      newId = null; merged = false;
      const arr = leadsOf(raw);

      // Idempotency, both shapes: a proposal that already created a row, and
      // a proposal that already merged into one.
      const prior = (arr || []).find(l => l && (
        l._proposalId === pid ||
        (Array.isArray(l._mergedProposalIds) && l._mergedProposalIds.includes(pid))
      ));
      if (pid && prior) {
        newId = prior.id ?? null;
        merged = Array.isArray(prior._mergedProposalIds) && prior._mergedProposalIds.includes(pid);
        return {};
      }

      // PHONE DEDUPE — the same rule the formspreeLead webhook enforces. Two
      // rows for one caller split the history: half the conversation on one,
      // half on the other, and whichever Sam opens looks like the whole story.
      // The webhook has refused to create that since it was written; until
      // 2026-08-02 the assistant could still create it by hand.
      const dupIdx = openLeadIndexByPhone(arr, input.phone);
      if (dupIdx >= 0) {
        const prev = arr[dupIdx];
        merged = true;
        newId = prev.id ?? null;
        const stamped = input.notes ? `[${todayISO()}] ${input.notes}` : "";
        const next = arr.slice();
        next[dupIdx] = {
          ...prev,
          // Fill blanks only — never overwrite what is already on the lead
          // with what the assistant inferred from a chat message.
          name:    prev.name    || input.name    || "",
          email:   prev.email   || input.email   || "",
          address: prev.address || input.address || "",
          service: prev.service || input.service || "",
          notes:   clampTail([prev.notes, stamped].filter(Boolean).join("\n")),
          lastEditedAt: nowIso(),
          lastEditedBy: who,
          ...(pid ? {
            _mergedProposalIds: [
              ...(Array.isArray(prev._mergedProposalIds) ? prev._mergedProposalIds : []),
              pid
            ]
          } : {})
        };
        return { formspreeLeads: next };
      }

      // Allocate the id across BOTH names — a fossil `leads` array can hold
      // higher ids than the canonical one, and a collision would make two
      // leads look like one everywhere the app keys by id.
      newId = Math.max(
        maxIdIn(Array.isArray(raw.leads) ? raw.leads : []),
        maxIdIn(Array.isArray(raw.formspreeLeads) ? raw.formspreeLeads : [])
      ) + 1;
      const lead = {
        id: newId,
        name:  input.name  || "",
        phone: input.phone || "",
        email: input.email || "",
        address: input.address || "",
        service: input.service || "",
        total:   Number(input.total) || 0,
        notes:   input.notes || "",
        source:  input.source || null,
        sourceForm: input.source || null,
        status:  "new",
        createdAt: nowIso(),
        createdBy: who,
        ...(pid ? { _proposalId: pid } : {})
      };
      // Canonical key. Writing `leads` here — as this file did until
      // 2026-08-02 — sent assistant-created leads to a key the app never
      // reads: they were invisible in /leads forever.
      return { formspreeLeads: [...arr, lead] };
    });
    return merged
      ? { ok: true, lead_id: newId, deduped: true, merged_into: newId }
      : { ok: true, lead_id: newId };
  },
  async add_cleaner_extra(input, ctx) {
    const { cleaner, amount, type = "extra", note = "", date = null } = input || {};
    if (!cleaner || !amount) throw new Error("cleaner + amount required");
    const who = ctx?.userName || "ai";
    const pid = ctx?.proposalId || null;
    let extraId = null;
    await writeDataPatch((raw) => {
      extraId = null; // reset per attempt
      const arr = raw.cleanerExtras || [];
      const prior = alreadyAppended(arr, pid);
      if (prior) { extraId = prior.id; return {}; }
      const rec = {
        id:          (Date.now() * 100) + Math.floor(Math.random() * 100),
        cleanerName: cleaner,
        cleaner,
        amount:      Math.abs(Number(amount)),
        type:        type === "deduct" ? "deduct" : "add",
        note,
        label:       note || "",
        date:        date || todayISO(),
        createdAt:   nowIso(),
        createdBy:   who,
        ...(pid ? { _proposalId: pid } : {})
      };
      extraId = rec.id;
      return { cleanerExtras: [...arr, rec] };
    });
    return { ok: true, extra_id: extraId };
  },
  async record_payout(input, ctx) {
    const { crew_member, amount, method = "e-Transfer", note = "", date = null } = input || {};
    if (!crew_member || !amount) throw new Error("crew_member + amount required");
    const who = ctx?.userName || "ai";
    const pid = ctx?.proposalId || null;
    let payoutId = null;
    await writeDataPatch((raw) => {
      payoutId = null; // reset per attempt
      const arr = raw.payoutRecords || [];
      // The sharpest edge in this file: a duplicate payoutRecords row makes
      // the books say the crew member was paid twice, and the row looks as
      // legitimate as the real one.
      const prior = alreadyAppended(arr, pid);
      if (prior) { payoutId = prior.id; return {}; }
      const rec = {
        id:          (Date.now() * 100) + Math.floor(Math.random() * 100),
        crewMember:  crew_member,
        cleaner:     crew_member,
        amount:      Math.abs(Number(amount)),
        method,
        note,
        date:        date || todayISO(),
        createdAt:   nowIso(),
        createdBy:   who,
        ...(pid ? { _proposalId: pid } : {})
      };
      payoutId = rec.id;
      return { payoutRecords: [...arr, rec] };
    });
    return { ok: true, payout_id: payoutId };
  }
};

// ──────────────────────────────────────────────────────────────────────────
// Tool schemas — what Claude sees + what arguments it can pass.
// ──────────────────────────────────────────────────────────────────────────

const TOOL_SCHEMAS = [
  // Reads
  {
    name: "search_clients",
    description: "Search the client list by name, phone, email, or address. Returns up to N matching clients.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search term (name, phone, email, or address)" },
        limit: { type: "number", description: "Max results (default 10)" }
      }
    }
  },
  {
    name: "search_jobs",
    description: "Search jobs. Filter by status (scheduled|done|unpaid), cleaner, date range, or free-text.",
    input_schema: {
      type: "object",
      properties: {
        query:  { type: "string" },
        status: { type: "string", enum: ["scheduled", "done", "unpaid"] },
        cleaner:{ type: "string" },
        from_date: { type: "string", description: "ISO YYYY-MM-DD" },
        to_date:   { type: "string", description: "ISO YYYY-MM-DD" },
        limit:  { type: "number" }
      }
    }
  },
  {
    name: "search_quotes",
    description: "Search quotes. Filter by status (draft|sent|viewed|accepted|declined|expired) and free-text.",
    input_schema: {
      type: "object",
      properties: {
        query:  { type: "string" },
        status: { type: "string" },
        limit:  { type: "number" }
      }
    }
  },
  {
    name: "search_invoices",
    description: "Search invoices. Filter status (paid|unpaid) and free-text.",
    input_schema: {
      type: "object",
      properties: {
        query:  { type: "string" },
        status: { type: "string", enum: ["paid", "unpaid"] },
        limit:  { type: "number" }
      }
    }
  },
  {
    name: "search_leads",
    description: "Search leads. Filter by status.",
    input_schema: {
      type: "object",
      properties: {
        query:  { type: "string" },
        status: { type: "string" },
        limit:  { type: "number" }
      }
    }
  },
  {
    name: "get_client",
    description: "Get a single client by ID, plus a summary of their jobs/quotes/invoices.",
    input_schema: { type: "object", properties: { id: { type: "number" } }, required: ["id"] }
  },
  {
    name: "get_quote",
    description: "Get a single quote by number, with full line items + scope.",
    input_schema: { type: "object", properties: { num: { type: "number" } }, required: ["num"] }
  },
  {
    name: "get_invoice",
    description: "Get a single invoice by number.",
    input_schema: { type: "object", properties: { num: { type: "number" } }, required: ["num"] }
  },
  {
    name: "get_job",
    description: "Get a single job by ID.",
    input_schema: { type: "object", properties: { id: { type: "number" } }, required: ["id"] }
  },
  {
    name: "get_dashboard_snapshot",
    description: "Get high-level KPIs: today's jobs, unpaid totals, pipeline, lead counts.",
    input_schema: { type: "object", properties: {} }
  },

  // Writes (propose only — actual commit is two-step via confirm_action)
  {
    name: "propose_create_client",
    description: "Propose creating a new client. Returns a preview; the user confirms before the write happens.",
    input_schema: {
      type: "object",
      properties: {
        name:    { type: "string" },
        phone:   { type: "string" },
        email:   { type: "string" },
        address: { type: "string" },
        service: { type: "string" },
        notes:   { type: "string" }
      },
      required: ["name"]
    }
  },
  {
    name: "propose_update_client",
    description: "Propose updating client fields. Provide the client id + any fields to change.",
    input_schema: {
      type: "object",
      properties: {
        id:      { type: "number" },
        name:    { type: "string" },
        phone:   { type: "string" },
        email:   { type: "string" },
        address: { type: "string" },
        service: { type: "string" },
        notes:   { type: "string" }
      },
      required: ["id"]
    }
  },
  {
    name: "propose_create_job",
    description: "Propose scheduling a job for a client. cleaner is optional. Default duration 2 hours.",
    input_schema: {
      type: "object",
      properties: {
        client_id: { type: "number" },
        date:      { type: "string", description: "YYYY-MM-DD" },
        time:      { type: "string", description: "HH:MM (24h)" },
        dur:       { type: "number", description: "Duration in hours" },
        cleaner:   { type: "string", description: "Cleaner name (Duk, Kevin, Chris, Shiro)" },
        total:     { type: "number", description: "Job price (pre-tax)" },
        service:   { type: "string" },
        soldBy:    { type: "string", description: "sam | ian-online | ian-direct | null" },
        notes:     { type: "string" }
      },
      required: ["client_id", "date"]
    }
  },
  {
    name: "propose_mark_job_done",
    description: "Propose marking a job as done. Optionally set payment method + cash collector.",
    input_schema: {
      type: "object",
      properties: {
        id:            { type: "number" },
        payMethod:     { type: "string", description: "cash | e-Transfer | Card | null" },
        cashCollector: { type: "string", description: "Cleaner name if cash" }
      },
      required: ["id"]
    }
  },
  {
    name: "propose_mark_invoice_paid",
    description: "Propose marking an invoice as paid.",
    input_schema: {
      type: "object",
      properties: {
        num:           { type: "number" },
        payMethod:     { type: "string" },
        cashCollector: { type: "string" }
      },
      required: ["num"]
    }
  },
  {
    name: "propose_create_quote",
    description: "Propose creating a new draft quote. Provide lines = [{qty, description, rate}]. deposit_pct optional (e.g. 15).",
    input_schema: {
      type: "object",
      properties: {
        client_id:   { type: "number" },
        title:       { type: "string" },
        service:     { type: "string" },
        lines:       {
          type: "array",
          items: {
            type: "object",
            properties: {
              qty:         { type: "number" },
              description: { type: "string" },
              rate:        { type: "number" }
            },
            required: ["description", "rate"]
          }
        },
        deposit_pct: { type: "number", description: "0–100" },
        notes:       { type: "string" },
        terms:       { type: "string" },
        bullets:     { type: "array", items: { type: "string" } },
        bulletsTitle:{ type: "string" },
        includeHst:  { type: "boolean", description: "default true" }
      },
      required: ["client_id", "lines"]
    }
  },
  {
    name: "propose_set_quote_status",
    description: "Propose moving a quote between stages (draft|sent|viewed|accepted|declined|expired).",
    input_schema: {
      type: "object",
      properties: { num: { type: "number" }, status: { type: "string" } },
      required: ["num", "status"]
    }
  },
  {
    name: "propose_create_lead",
    description: "Propose creating a new lead. At minimum, provide a name or phone.",
    input_schema: {
      type: "object",
      properties: {
        name:    { type: "string" },
        phone:   { type: "string" },
        email:   { type: "string" },
        address: { type: "string" },
        service: { type: "string" },
        total:   { type: "number" },
        notes:   { type: "string" },
        source:  { type: "string" }
      }
    }
  },
  {
    name: "propose_add_cleaner_extra",
    description: "Propose logging a bonus or deduction against a cleaner. type = extra | deduct.",
    input_schema: {
      type: "object",
      properties: {
        cleaner: { type: "string" },
        amount:  { type: "number" },
        type:    { type: "string", enum: ["extra", "deduct"] },
        note:    { type: "string" },
        date:    { type: "string", description: "YYYY-MM-DD; defaults to today" }
      },
      required: ["cleaner", "amount"]
    }
  },
  {
    name: "propose_record_payout",
    description: "Propose recording a payout to a crew member.",
    input_schema: {
      type: "object",
      properties: {
        crew_member: { type: "string" },
        amount:      { type: "number" },
        method:      { type: "string" },
        note:        { type: "string" },
        date:        { type: "string" }
      },
      required: ["crew_member", "amount"]
    }
  }
];

// Map tool name → handler
const READ_HANDLERS = {
  search_clients: searchClients,
  search_jobs: searchJobs,
  search_quotes: searchQuotes,
  search_invoices: searchInvoices,
  search_leads: searchLeads,
  get_client: getClient,
  get_quote: getQuote,
  get_invoice: getInvoice,
  get_job: getJob,
  get_dashboard_snapshot: getDashboardSnapshot
};

// Tool name → propose-handler (returns preview)
const PROPOSE_HANDLERS = {
  propose_create_client:      PROPOSE.create_client,
  propose_update_client:      PROPOSE.update_client,
  propose_create_job:         PROPOSE.create_job,
  propose_mark_job_done:      PROPOSE.mark_job_done,
  propose_mark_invoice_paid:  PROPOSE.mark_invoice_paid,
  propose_create_quote:       PROPOSE.create_quote,
  propose_set_quote_status:   PROPOSE.set_quote_status,
  propose_create_lead:        PROPOSE.create_lead,
  propose_add_cleaner_extra:  PROPOSE.add_cleaner_extra,
  propose_record_payout:      PROPOSE.record_payout
};

// action name (from preview) → commit handler. Frontend uses these.
const COMMIT_HANDLERS = COMMIT;

async function runTool(name, input, ctx) {
  if (READ_HANDLERS[name]) {
    try { return await READ_HANDLERS[name](input || {}); }
    catch (e) { return { error: String(e?.message || e) }; }
  }
  if (PROPOSE_HANDLERS[name]) {
    try {
      const out = await PROPOSE_HANDLERS[name](input || {});
      // Validation failures never mint a proposal.
      if (!out || out.error || out.preview !== true) return out;
      // Minting centrally — rather than inside each propose handler — is
      // what makes it impossible for a new write tool to ship with no
      // replay protection: an unbound preview cannot leave this function.
      return await mintProposal(out, ctx || {});
    } catch (e) {
      // A proposal that could not be recorded must not come back as a
      // confirmable card: aiConfirm would refuse it anyway, and this is the
      // honest place to say so. Nothing is written either way.
      return { error: String(e?.message || e) };
    }
  }
  return { error: "unknown tool: " + name };
}

// INTERNAL. Executes an action against whatever input it is handed, with no
// binding to anything the user was shown. Reachable from the HTTP layer only
// via commitProposal, which supplies the SERVER-STORED input. Do not wire
// this back to a request body.
async function commitAction(action, input, ctx) {
  const h = COMMIT_HANDLERS[action];
  if (!h) throw new Error("unknown action: " + action);
  return await h(input || {}, ctx || {});
}

module.exports = {
  TOOL_SCHEMAS,
  runTool,
  commitAction,
  commitProposal,
  AI_PROPOSALS,
  PROPOSAL_TTL_MS,
  // exported for the smoke test
  stripUndefined,
  openLeadIndexByPhone,
  READ_HANDLERS,
  PROPOSE_HANDLERS,
  COMMIT_HANDLERS
};
