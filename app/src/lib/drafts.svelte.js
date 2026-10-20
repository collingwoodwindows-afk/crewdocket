// drafts.svelte.js — TEXTS WRITTEN BUT NOT SENT.
//
// WHY THIS EXISTS. A campaign went out and ~26 people replied. Every one of
// them is owed a real answer with real prices in it, and the honest way to do
// that is to write 26 messages and read each one before it leaves. Typing them
// into the thread one at a time means holding the price list in your head for
// an hour and getting the fourteenth one wrong.
//
// So: generate them all, review them all, send them one at a time or in a run.
// Nothing here sends by itself. A draft leaves this module only when a human
// presses send on it, which is the whole point — the last blast went out by
// accident and this is the opposite of that by construction.
//
// THREE RULES THIS MODULE ENFORCES, because they are the ones that bite:
//
//   1. NEVER draft to someone who opted out. Their number is blocked at the
//      carrier (Twilio 21610) so the send would fail anyway, but a row in a
//      review list is an invitation to try, and the try is what gets an A2P
//      registration flagged. They are excluded before they are ever generated.
//
//   2. GSM-7 OR NOTHING. One em dash or curly quote flips a message to UCS-2
//      and the segment size drops from 153 characters to 67 — the same text
//      silently costs more than twice as much to send and arrives split in
//      more pieces. Every generated body is normalized to GSM-7, and anything
//      typed by hand is measured honestly in the UI.
//
//   3. ONE DRAFT PER PERSON PER CAMPAIGN. Regenerating after a price change
//      updates the existing row instead of stacking a second message to the
//      same person, unless a human has edited it — an edited draft is somebody's
//      work and is never overwritten silently.
import { store, patchData } from './store.svelte.js';
import { sendSMS, threadForPhone, normalizePhone } from './comms.svelte.js';
import { replyTally } from './campaigns.svelte.js';
import { answerFor } from './serviceFacts.js';
import { greetName } from './format.js';

const nowISO = () => new Date().toISOString();
const rid = () => 'dft-' + Math.random().toString(36).slice(2, 10);
const digits = (p) => String(p || '').replace(/\D/g, '');
const last10 = (p) => digits(p).slice(-10);

// ─── GSM-7 ────────────────────────────────────────────────────────────────
// The characters a phone keyboard produces that a GSM-7 encoder cannot, and
// the plain equivalents. Curly quotes come from anywhere text is pasted; the
// em dash comes from us, because it is house style everywhere else in this
// app and it is exactly wrong here.
const GSM_SWAPS = [
  [/[‘’‛′]/g, "'"],
  [/[“”‟″]/g, '"'],
  [/[–—−]/g, '-'],
  [/…/g, '...'],
  [/ /g, ' '],
  [/[•·]/g, '-'],
  [/™/g, 'TM'],
  [/[½]/g, '1/2']
];

/** Plain-ASCII-ish text that a GSM-7 encoder will accept whole. */
export function gsmSafe(text) {
  let s = String(text || '');
  for (const [re, to] of GSM_SWAPS) s = s.replace(re, to);
  return s;
}

// The GSM-7 basic set plus the extension table (chars that cost two septets).
const GSM_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXT = '^{}\\[~]|€';

/**
 * How this body will actually be billed and delivered.
 * Returns { encoding, chars, segments, unicodeChars } — `unicodeChars` is the
 * list of offenders, so the UI can say WHICH character is costing the money
 * instead of just reporting that something is.
 */
export function measure(body) {
  const s = String(body || '');
  const bad = [];
  let septets = 0;
  for (const ch of s) {
    if (GSM_BASIC.includes(ch)) septets += 1;
    else if (GSM_EXT.includes(ch)) septets += 2;
    else if (!bad.includes(ch)) bad.push(ch);
  }
  if (bad.length) {
    const chars = [...s].length;
    return {
      encoding: 'UCS-2',
      chars,
      segments: chars <= 70 ? 1 : Math.ceil(chars / 67),
      unicodeChars: bad
    };
  }
  return {
    encoding: 'GSM-7',
    chars: septets,
    segments: septets <= 160 ? 1 : Math.ceil(septets / 153),
    unicodeChars: []
  };
}

/** How to greet this person — one rule app-wide, kept in format.js. */
export const firstName = greetName;

// ─── THE BODIES ───────────────────────────────────────────────────────────
// Written to be answers, not pitches. Everyone in this list already put their
// hand up; re-selling them the idea they already agreed to wastes the reply.
// Each one asks for the next concrete step, which is the only thing left to
// decide.

// WHAT AN INTERESTED REPLY GETS. A one-word answer to a campaign ("BOOK",
// "YES", "WASH") is a hand up, and the one thing left to settle is the day.
// It promises no price and no timeline — those are the business's to state,
// and this module has no business's terms in it. (It used to hold CWC Pro's
// snow and lights rates, and drafted them to every CrewDocket customer.)
function bodyInterested(n) {
  return `Hi ${n}, thanks for getting back to me! What day works best for you? I'll get you on the schedule.`;
}

// A NO, answered without arguing with it — and without inventing a history.
//
// The sign-off used to read "Thanks for the years of business." on EVERY
// declined row. `replyTally` rows carry `kind`, and roughly half of this
// audience are leads: people who have never bought anything, several of whom
// are on the list only because a 200-head blast went out by accident at 9pm.
// Telling one of them we are grateful for their years of custom is a
// fabricated relationship, which is the one thing serviceFacts.js exists to
// stop, and it lands as the SECOND wrong message we have sent them.
//
// A client has bought something, so gratitude is true — but "the years" still
// is not, for anyone added last month. So the client line thanks them for
// their business and claims no duration; a lead gets a clean close and no
// sign-off at all, because there is nothing honest to thank them for yet.
function bodyDeclined(n, kind) {
  const base = `Hi ${n}, no problem at all - thanks for letting me know. I'll leave you be.`;
  return kind === 'lead' ? base : `${base} Thanks for your business.`;
}

/**
 * A draft answering a specific question, when serviceFacts knows the answer.
 * Returns null when it does not, and null is the right output: the operator
 * gets an empty draft to write themselves rather than a confident guess.
 */
function bodyAnswer(n, said, scope) {
  const hit = answerFor(said, scope);
  // NOT CONFIDENT MEANS NOT SENT. answerFor returns the BEST match it has,
  // which is not the same as a good one — and this text goes to a customer
  // with prices in it. A real reply read "Thanks for including me in your
  // service texts. The Blue Water community has snow removal included in our
  // fees", a polite no, and it was answered "yes, salting is included in the
  // price". Returning null here puts a blank draft in the list for a human to
  // write, which is the correct output for a message we did not understand.
  if (!hit || !hit.confident) return null;
  const a = hit.answer;
  const joined = /^[A-Z][a-z]/.test(a) ? a[0].toLowerCase() + a.slice(1) : a;
  return `Hi ${n}, ${joined}`;
}

/** What we would say to this row, and why. */
export function composeFor(row, scope = null) {
  const n = firstName(row?.name);
  const hits = Array.isArray(row?.hits) ? row.hits : [];
  const said = String(row?.text || '');

  if (row?.declined) return { body: bodyDeclined(n, row?.kind), tag: 'declined' };

  // A keyword AND a question ("BOOK - is Tuesday ok?"): the question is the
  // part they care about. Answer it when the business has a stored answer;
  // otherwise it is a person's to write, not a canned line that ignores it.
  if (hits.length) {
    if (said.includes('?')) {
      const ans = bodyAnswer(n, said, scope);
      return ans ? { body: ans, tag: 'answered' } : { body: '', tag: 'needs-you' };
    }
    return { body: bodyInterested(n), tag: hits[0] };
  }

  // No keyword. If it is a question we hold the answer to, answer it.
  const ans = bodyAnswer(n, said, scope);
  if (ans) return { body: ans, tag: 'answered' };

  // A bare "yes" is a hand up without a keyword — same next step.
  if (/^\s*(yes|yep|yeah|yes please|sure|interested|im interested|i'm interested)[\s!.]*$/i.test(said)) {
    return { body: bodyInterested(n), tag: 'yes' };
  }
  return { body: '', tag: 'needs-you' };
}

// ─── STORAGE ──────────────────────────────────────────────────────────────

/** Every draft, newest first. */
export function allDrafts() {
  return [...(store.smsDrafts || [])].sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );
}

export function draftsForCampaign(campaignId) {
  return allDrafts().filter((d) => d.campaignId === campaignId);
}

export function draftCount() {
  return (store.smsDrafts || []).length;
}

export async function updateDraft(id, fields) {
  await patchData((d) => ({
    smsDrafts: (d.smsDrafts || []).map((x) =>
      x.id === id ? { ...x, ...fields, updatedAt: nowISO() } : x
    )
  }));
}

/** Editing the body marks the row as somebody's work — regeneration skips it. */
export async function editDraftBody(id, body) {
  await updateDraft(id, { body: gsmSafe(body), edited: true });
}

export async function deleteDraft(id) {
  await patchData((d) => ({ smsDrafts: (d.smsDrafts || []).filter((x) => x.id !== id) }));
}

export async function deleteDrafts(ids) {
  const kill = new Set(ids);
  await patchData((d) => ({ smsDrafts: (d.smsDrafts || []).filter((x) => !kill.has(x.id)) }));
}

/**
 * Send one draft, then remove it. Order matters: the row is only cleared once
 * the send has actually succeeded, so a failure leaves the draft sitting there
 * to retry rather than vanishing with the message never delivered.
 */
export async function sendDraft(id) {
  const d = (store.smsDrafts || []).find((x) => x.id === id);
  if (!d) throw new Error('That draft is gone.');
  const body = String(d.body || '').trim();
  if (!body) throw new Error('Nothing to send - the draft is empty.');
  if (isOptedOut(d.toPhone)) throw new Error(`${d.toName} has texts turned off. Call them instead.`);

  const r = await sendSMS({
    toPhone: d.toPhone,
    body,
    clientId: d.kind === 'client' ? d.recordId : null,
    leadId: d.kind === 'lead' ? d.recordId : null,
    campaignId: d.campaignId || null,
    sender: 'v2-drafts',
    handoff: true
  });
  await deleteDraft(id);
  return { ok: true, handedOff: r?.handedOff || null, toPhone: d.toPhone };
}

/**
 * Send a run of drafts one at a time, reporting after each.
 *
 * Deliberately SEQUENTIAL and paced. Twilio will happily accept a burst, but
 * a burst of near-identical bodies from one long code is the exact shape
 * carrier filters score as spam, and this account has already had one bad
 * week. A second between messages costs half a minute across the whole list
 * and keeps the traffic looking like what it is: a person replying to people.
 *
 * Stops on the first failure and reports it. Whatever has not gone yet is
 * still sitting in drafts, so resuming is pressing the button again.
 */
export async function sendDrafts(ids, onProgress = null) {
  const out = { sent: 0, failed: null };
  for (let i = 0; i < ids.length; i++) {
    try {
      await sendDraft(ids[i]);
      out.sent++;
      onProgress?.({ done: i + 1, total: ids.length, sent: out.sent });
    } catch (err) {
      const d = (store.smsDrafts || []).find((x) => x.id === ids[i]);
      out.failed = { id: ids[i], name: d?.toName || 'someone', message: err?.message || String(err) };
      break;
    }
    if (i < ids.length - 1) await new Promise((r) => setTimeout(r, 1000));
  }
  return out;
}

/** True when this number has replied STOP on either book. */
export function isOptedOut(phone) {
  const key = last10(phone);
  if (!key) return false;
  const hit = (r) => r?.smsOptOut && last10(r.phone) === key;
  return (store.clients || []).some(hit) || (store.leads || []).some(hit);
}

// ─── GENERATION ───────────────────────────────────────────────────────────

/**
 * WHO WOULD GET A DRAFT, WITHOUT WRITING ONE. Pure — reads the store, writes
 * nothing — which is what makes it safe to call from a $derived.
 *
 * WHY IT EXISTS AS ITS OWN FUNCTION. The "What came back" tab and the Drafts
 * tab describe the SAME twenty-six people, and until this function they each
 * counted them their own way: the tally counted replies, the drafts tab
 * counted rows in storage, and the button that bridged them counted nothing at
 * all — it just said "Rebuild from replies" and you found out afterwards. Two
 * screens, two reductions, one population is precisely how a chip comes to lie
 * about a blast, so both surfaces now partition through this and the build
 * below performs exactly the partition it returns.
 *
 * FOUR BUCKETS THAT ARE NOT "TO WRITE", and each is a real person:
 *
 *   blocked   they texted STOP. Blocked at the carrier (Twilio 21610), so the
 *             send fails anyway — but a row in a review list is an invitation
 *             to try, and the try is what gets an A2P registration flagged.
 *   tapbacks  an iPhone double-tap delivers a whole SMS reading `Liked "…"`
 *             quoting our own words back. It is an acknowledgement, not an
 *             answer, and drafting a priced reply to a thumbs-up is a robot.
 *   answered  the newest message on their thread is ONE WE SENT. This is the
 *             one that bites: send all twenty-six from the Drafts tab, come
 *             back, press Rebuild, and every one of those people is now
 *             "answered" — the old build generated an empty draft for each of
 *             them, so a finished run turned into twenty-six blank rows and
 *             the operator had no way to tell done from never-started.
 *   edited    somebody's work. Never overwritten silently (RULE 3).
 *
 * @param {object} campaign
 * @param {object[]|null} rows  a subset of the tally's rows — the nine who
 *   said SNOW, say. Null means everyone who replied.
 */
export function replyDraftPlan(campaign, rows = null) {
  const empty = { total: 0, write: [], refresh: [], edited: [], answered: [], tapbacks: [], blocked: [] };
  if (!campaign?.id) return empty;
  const source = Array.isArray(rows) ? rows : replyTally(campaign).rows;
  const existing = new Map(draftsForCampaign(campaign.id).map((d) => [last10(d.toPhone), d]));
  const out = { ...empty, total: source.length, write: [], refresh: [], edited: [], answered: [], tapbacks: [], blocked: [] };

  for (const row of source) {
    const phone = normalizePhone(row.phone) || row.phone;
    if (!phone) continue;
    if (isOptedOut(phone)) { out.blocked.push(row); continue; }
    if (row.tapback) { out.tapbacks.push(row); continue; }
    if (row.ourWordsLast) { out.answered.push(row); continue; }
    const prev = existing.get(last10(phone));
    if (prev?.edited) { out.edited.push(row); continue; }
    if (prev) { out.refresh.push(row); continue; }
    out.write.push(row);
  }
  return out;
}

/**
 * Build a draft reply for everyone who answered a campaign.
 *
 * Returns a report rather than throwing, because the interesting cases are
 * all partial: some people are opted out, some already have a draft, some
 * said something we have no answer for. The operator needs to see the shape
 * of that, not a success toast.
 *
 * SCOPED, OPTIONALLY, to a subset of the tally's rows. Reading "9 want snow"
 * and answering those nine was five gestures — switch tab, find a button
 * called Rebuild, press it, get twenty-six drafts, hunt the nine out of them.
 * Passing the rows that are on screen makes it one press against exactly the
 * list being looked at, which is the same doctrine the Copy-list button on
 * that tab already follows.
 */
export async function buildCampaignReplyDrafts(campaign, { rows = null } = {}) {
  if (!campaign?.id) throw new Error('No campaign to read replies from.');
  const scope = scopeForCampaign(campaign);
  // ONE partition, shared with every count the two tabs print. The build must
  // never decide for itself who is in scope — a plan shown from one reduction
  // and a write performed from another is how the numbers drift apart.
  const plan = replyDraftPlan(campaign, rows);
  const existing = new Map(draftsForCampaign(campaign.id).map((d) => [last10(d.toPhone), d]));

  const report = {
    created: 0, updated: 0,
    kept: plan.edited.length,
    blocked: plan.blocked.map((r) => r.name),
    answered: plan.answered.map((r) => r.name),
    tapbacks: plan.tapbacks.map((r) => r.name),
    blank: [],
    total: plan.total
  };
  const next = [...(store.smsDrafts || [])];

  for (const row of [...plan.write, ...plan.refresh]) {
    const phone = normalizePhone(row.phone) || row.phone;
    const { body, tag } = composeFor(row, scope);
    const clean = gsmSafe(body);
    if (!clean) report.blank.push(row.name);

    const prev = existing.get(last10(phone));
    if (prev) {
      const i = next.findIndex((x) => x.id === prev.id);
      if (i >= 0) {
        next[i] = { ...next[i], body: clean, tag, saidPreview: row.text, updatedAt: nowISO() };
        report.updated++;
      }
      continue;
    }

    next.push({
      id: rid(),
      campaignId: campaign.id,
      campaignName: campaign.name || '',
      recordId: row.id ?? null,
      kind: row.kind || 'client',
      threadId: row.threadId || null,
      toName: row.name || 'Unknown',
      toPhone: phone,
      saidPreview: row.text || '',
      tag,
      body: clean,
      edited: false,
      source: 'campaign-reply',
      createdAt: nowISO(),
      updatedAt: nowISO()
    });
    report.created++;
  }

  if (report.created || report.updated) await patchData(() => ({ smsDrafts: next }));
  return report;
}

/**
 * Which of the business's stored answers a campaign's replies are scored
 * against. None yet — serviceFacts ships empty — so every reply is scored
 * against everything the owner has written, which today is nothing.
 */
function scopeForCampaign() {
  return null;
}

/** A blank draft to a specific person, for the one-off case. */
export async function createDraft({ toName, toPhone, body = '', kind = 'client', recordId = null }) {
  const phone = normalizePhone(toPhone) || toPhone;
  if (!phone) throw new Error('Need a phone number.');
  if (isOptedOut(phone)) throw new Error(`${toName || 'That person'} has texts turned off.`);
  const thread = threadForPhone(phone);
  const draft = {
    id: rid(),
    campaignId: null,
    campaignName: '',
    recordId,
    kind,
    threadId: thread?.id || null,
    toName: toName || 'Unknown',
    toPhone: phone,
    saidPreview: '',
    tag: 'manual',
    body: gsmSafe(body),
    edited: true,
    source: 'manual',
    createdAt: nowISO(),
    updatedAt: nowISO()
  };
  await patchData((d) => ({ smsDrafts: [...(d.smsDrafts || []), draft] }));
  return draft;
}
