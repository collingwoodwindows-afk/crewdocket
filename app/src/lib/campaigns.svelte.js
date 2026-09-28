// Campaigns - templated mass-SMS system.
//
// A campaign = a named blast: template body + audience + send record.
// Everything here is STRICTLY user-initiated - there is no backend cron,
// no auto-fire. Drafts sit in cwc/data.campaigns until someone presses
// Send in the composer. (fireScheduledSends was deliberately removed
// 2026-05-27; that invariant holds.)
//
// ─────────────────────────────────────────────────────────────────────────
// SAFETY MODEL — this is the one feature in the app that cannot be undone.
// Seven rails, in the order they fire:
//
//   0. THE SEND LEASE       — a claim held on the SERVER, taken in a
//      transaction before the first text and renewed while sending, so two
//      devices cannot both believe they are the only one sending. This rail
//      was missing on 2026-08-22 and 229 real customers paid for it. Rails 1–5
//      all lived in ONE TAB'S MEMORY and were therefore no defence at all
//      against a second device. See THE SEND LEASE.
//   0b. THE PER-RECIPIENT CLAIM — before each individual text, the roster slot
//      is re-read from the live record and a slot that already LEFT is not
//      sent again. The lease can expire, a clock can skew, a partitioned
//      device can wake up mid-run; this is the rail that does not depend on
//      any of that being true. See LEFT THE BUILDING.
//   1. PLAN (planCampaign)  — before anything is sent, the selected list is
//      reduced to the people who will actually be texted: unsendable phones
//      dropped, opted-out dropped (by RECORD and by NUMBER, across clients
//      AND leads), and the same number never queued twice. The plan is a
//      pure function so a UI can show it verbatim before the click.
//   2. BODY GUARD           — a body still carrying an unresolved {token}
//      (the composer offers operational templates that use {total}/{service})
//      throws BEFORE the first send. Nobody receives "your invoice is {total}".
//   3. SIZE + THROTTLE      — MAX_RECIPIENTS_PER_RUN caps a mis-click; sends
//      are sequential at THROTTLE_MS, held under one message per second so a
//      single long code / toll-free number can't be throttled or filtered.
//   4. LIVE OPT-OUT         — a run can take minutes. Opt-out is re-checked
//      against the live store immediately before EVERY send, and a number
//      that trips Twilio's 21610 is flagged on every client AND lead holding
//      it, then skipped for the rest of the run.
//   5. HONEST RECORD        — the record is written BEFORE the first send
//      (status 'sending') and checkpointed as it goes, so a run killed by a
//      closed tab leaves "120 of 200 attempted, here is exactly who", not
//      silence. results.outcomes carries one character per queued recipient.
//
// ─────────────────────────────────────────────────────────────────────────
// THE DELIVERY LOOP — what `sent` is allowed to mean.
//
// Until 2026-08-19 this module threw away the one fact that makes the record
// worth keeping. functions/index.js twilioSend answers every send with
// `{ok, sid, status}`; runCampaign read `ok` and discarded `sid`. With no sid
// stored, Twilio's delivery receipts — which arrive at /twilioStatus seconds
// later carrying that exact sid — had nothing to match against, so they only
// ever updated one message bubble in Comms and never the campaign.
//
// The consequence was a blast that lied by a number nobody could see. `sent`
// meant TWILIO ACCEPTED IT, which is a statement about an API call, not about
// a phone. On 181 warm window-cleaning customers being offered snow clearing
// for the first time, the wrong numbers, the disconnected lines, the landlines
// somebody typed into the phone field years ago and the carrier spam blocks
// all read as "sent" — and the only way to discover them was silence six
// months later.
//
// So the roster now carries a THIRD index-aligned strip beside recipientRefs
// and results.outcomes: `results.sids`, the Twilio message id per head. The
// server folds receipts back onto it (see functions/index.js, the CAMPAIGN
// DELIVERY RECEIPTS region), and the outcome alphabet gained two characters:
//   d — reached the phone      u — did not reach the phone
// which are different facts from `s`, and both different from `f`.
//
// SIDS ARE NOT HISTORY, THEY ARE A ROUTING TABLE, and they are priced as one
// — see SID_RETENTION_HOURS below for the arithmetic and the sweep.
//
// ─────────────────────────────────────────────────────────────────────────
// BYTES — history lives in cwc/data.campaigns, one array inside the single
// fat doc that fails as a CLIFF at 1 MiB (every write in the app dies at
// once, with no warning). The array is hard-capped at MAX_CAMPAIGNS, so it
// is NOT unbounded: its footprint is (cap × record size). Record size is
// therefore the entire lever, and the roster is the heavy part of a record.
// It is written ONCE, in ONE shape, and anything derivable is derived at
// read time instead of stored:
//
//   * `recipientRefs` IS the roster, and the only roster. `kind` is omitted
//     when the recipient is a client — both readers test `kind === 'lead'`,
//     so an absent key reads back exactly as the explicit 'client' did.
//   * `recipientIds` — the id-only MIRROR of recipientRefs — is NO LONGER
//     WRITTEN, for any audience. Its two readers (CampaignDrill's roster,
//     CampaignComposer.loadCampaign) both prefer `recipientRefs` and only
//     reach for `recipientIds` when refs are absent or empty, which never
//     happens on a record this module writes. It was also strictly WORSE
//     than refs: carrying no `kind`, a hand-picked blast containing leads
//     read back as if every recipient were a client.
//   * `results.outcomes` is one character per queued recipient, index-aligned
//     to recipientRefs — complete per-recipient truth at ~1 byte a head.
//   * `results.failedPhones` — a last-ten-digit list of every failure — is NO
//     LONGER WRITTEN. It fed one Set in CampaignDrill that is consulted only
//     when a row has no character in `outcomes`, and outcomes is always
//     present and always exactly as long as the roster. The per-row failure
//     REASON comes from `results.failures`, which is untouched.
//   * `results.failures` is omitted on a clean run rather than written as an
//     empty array; both readers reach it through optional chaining.
//
// Nothing already on disk is touched, re-shaped or pruned. Old records keep
// every field they were written with, and both readers keep their fallbacks
// for exactly that reason. Retention is a REPORT the owner reads and acts on
// by hand — see campaignRetentionReport(); this module deletes nothing it was
// not explicitly asked to delete.

import { store, patchData, decideData, viewerName, findInvoiceForJob } from './store.svelte.js';
// THE LOCK LAYER's transport. decideDataPatchTx is an atomic read-decide-write
// against cwc/data that hands the decision back; refuseWrite is how a builder
// aborts its own write on purpose, with a sentence a human reads verbatim and
// no Retry button under it. See THE SEND LEASE below.
import { refuseWrite, isRefusal } from './firestore.js';
// DEMO is not a detail here. In the sandbox decideDataPatchTx reads nothing and
// writes nothing, so an unbranched caller would read "no lease on the document"
// as "the lock is free" when no document was consulted at all.
import { DEMO } from './demo.js';
import { sendSMS, threadForPhone } from './comms.svelte.js';
import { isInvoicePaid, isJobDone } from './pay.js';
import { invoiceDue, money } from './format.js';
import { ownerFirstName, businessName, shortName, reviewUrl } from './business.js';
// ONE segment counter in this app, and it is not this file's. sms-encoding.js
// knows the GSM 03.38 basic AND extension tables (an extension character costs
// TWO septets, which every naive regex counter gets wrong) and it carries the
// MEASURED Canadian all-in price rather than Twilio's $0.0083 sticker — Bell
// pass-through alone is about double it. smsSegments below is a thin adapter
// over smsParts, kept only because two components import it by that name.
import { smsParts, formatSegmentCost } from './sms-encoding.js';
// The one code table (see the re-export below). This module also CALLS
// undeliveredReason, so it needs the binding as well as the re-export.
import { undeliveredReason } from './smsReasons.js';
// The one reply test (re-exported below). replyTally calls it directly.
import { repliedAfter } from './comms/ui.js';

export const MAX_CAMPAIGNS = 40;

// A single mis-click on "All clients" must not be able to text the whole
// book. Above this the run refuses and tells the operator how to split it.
export const MAX_RECIPIENTS_PER_RUN = 500;

// ─────────────── Campaign template library ───────────────
// Marketing blasts, distinct from the operational SMS templates (comms
// getTemplates()). {first} = first name, {name} = full name. Custom
// libraries can be saved to data.campaignTemplates later; for now these
// ship with the app and the body is always editable before send.
//
// WHITE-LABEL: every body is a GETTER that fills operator identity through
// the business.js seam (ownerFirstName / businessName / shortName /
// reviewUrl) at READ time, not module-eval time. Three reasons it is a
// getter and not an identity token:
//   1. The campaign send path (renderCampaignBody → runCampaign) fills only
//      {first}/{name} — an {owner} or {business} token in a campaign body is
//      a BLOCKER at send time, by design (unresolvedPlaceholders).
//   2. `t.body` stays a plain string property, so every consumer — the
//      composer's template cards, its title tooltip, applyCampaignTemplate —
//      reads it unchanged, and the card previews show the real name, not a
//      raw token.
//   3. Resolvers read the owner's saved settings live, so a rename lands in
//      the library the moment it is saved. With no settings the fallbacks
//      reproduce today's compiled strings byte for byte.
export const CAMPAIGN_TEMPLATES = [
  {
    key: 'fall-clean', label: 'Fall cleaning', season: 'Sep–Nov', icon: 'sparkle',
    get body() { return `Hi {first}, it's ${ownerFirstName()} from ${businessName()}. Fall booking is open - windows, gutters and eaves cleared before the snow flies. Reply BOOK with a day that works and we'll lock you in. Reply STOP to opt out.`; }
  },
  {
    key: 'gutters', label: 'Gutter clean-out', season: 'Oct–Nov', icon: 'sparkle',
    get body() { return `Hi {first}, ${ownerFirstName()} from ${shortName()} here. Leaves are down - time to clear the gutters before freeze-up. We're routing your neighbourhood soon. Reply YES and we'll add you to the run. Reply STOP to opt out.`; }
  },
  {
    key: 'bins', label: 'Garbage bin cleaning', season: 'All year', icon: 'trash',
    // Sells the benefit, not the gross-out. The shipped library is what a
    // white-label buyer inherits verbatim; "no more maggots" is a direct-
    // response line an owner can add themselves, not a default we hand them.
    get body() { return `Hi {first}, it's ${ownerFirstName()} from ${shortName()}. New service: garbage bin cleaning - $35/bin one-time or $25/bin on a monthly plan, recycle bins $10. Fresh bins, no smell. Reply BINS and we'll clean them on your next pickup day. Reply STOP to opt out.`; }
  },
  {
    key: 'xmas-lights', label: 'Christmas lights', season: 'Nov–Dec', icon: 'sparkle',
    get body() { return `Hi {first}, ${ownerFirstName()} from ${shortName()}. We hang Christmas lights - supply, install, takedown in January included. Spots fill fast once the snow starts. Reply LIGHTS for a quick quote. Reply STOP to opt out.`; }
  },
  // ─── SNOW ─────────────────────────────────────────────────────────────
  // A different sale from every other template above it. Window cleaning is
  // planned and seasonal; snow is CONTRACTED then REACTIVE, so it needs four
  // messages at four different moments rather than one blast:
  //
  //   season-open  Sep-Oct   before anyone is thinking about it, when the
  //                          rate can still be locked and the route planned
  //   commercial   Sep-Nov   the property manager, who buys on liability and
  //                          reliability, not on price
  //   residential  Oct-Dec   the homeowner, who buys on not shovelling
  //   storm        Dec-Mar   REASSURANCE on the morning, not a sale
  //
  // Every body is GSM-7 SAFE: ASCII hyphens, straight quotes, no em dash. One
  // em dash flips the whole message to UCS-2 and drops the segment from 160
  // characters to 70, so a two-segment blast silently becomes four. On 181
  // heads at the real Ontario all-in rate that is the difference between about
  // $6 and about $12 for the same words.
  {
    // ── THE MAKE-GOOD, 2026-08-23 ────────────────────────────────────────
    // Written after a full-book blast went out by accident (no arm gate then;
    // there is one now). It leads with the apology because that is the honest
    // order — the offer is the second sentence, not the first — and it is the
    // one template in this library that references a previous send.
    //
    // Send this ONLY to the people who received the accidental blast. It makes
    // no sense to anyone else, and apologising to somebody for a text they
    // never got is its own small mess.
    //
    // IT IS AN INTEREST CHECK, NOT AN ANNOUNCEMENT. Neither service is
    // committed to yet — the go/no-go depends on how many people reply. So the
    // copy must never say "we're booking" or "we provide". It says we are
    // weighing it up, asks for a no-obligation yes, and states the ONE thing
    // that is unconditionally true: the Toolcat is in the area all winter.
    // Promising a service you may not run is the fastest way to burn a book
    // twice in one month.
    key: 'winter-makegood', label: 'Apology + winter interest check', season: 'Aug-Nov', icon: 'check-circle',
    get body() { return `Hi {first}, it's ${ownerFirstName()} from ${businessName()}. You got a text from us at 9pm on a Friday last week that was never meant to go out - we're setting up a new system here and it fired before I had it dialled in. Wrong message, worst possible time, and that's on me. It's sorted now, and sorry for barging in on your evening. What I'd actually been meaning to ask you about: we're looking at running snow clearing and Christmas lights this winter, and I'd rather ask than guess. Our Toolcat stays in town all season, so clearing and salting would be steady, not whenever someone gets around to driving over. Reply SNOW, LIGHTS or BOTH and I'll price your place, no obligation. If enough people are interested I'll come back with numbers in about a week. Reply STOP to opt out.`; }
  },
  {
    // Same winter offer WITHOUT the apology — for the rest of the book, and
    // for next year when the mistake is ancient history.
    key: 'winter-both', label: 'Snow + lights interest check', season: 'Sep-Nov', icon: 'sparkle',
    get body() { return `Hi {first}, it's ${ownerFirstName()} from ${businessName()}. Something I've been meaning to ask you about: we're looking at running snow clearing and Christmas lights this winter, and I'd rather ask than guess. Our Toolcat stays in town all season, so clearing and salting would be steady through every storm, not whenever someone gets around to driving over. Reply SNOW, LIGHTS or BOTH and I'll price your place, no obligation. If enough people are interested I'll follow up with numbers in about a week. Reply STOP to opt out.`; }
  },
  {
    key: 'snow-season-open', label: 'Snow signup open', season: 'Sep–Oct', icon: 'clock',
    get body() { return `Hi {first}, it's ${ownerFirstName()} from ${businessName()}. Snow signup is open for this winter. Book before the first storm and your rate is locked for the season - driveways, lots and salting. Reply SNOW for a price on your place. Reply STOP to opt out.`; }
  },
  {
    key: 'snow-commercial', label: 'Snow - commercial', season: 'Sep–Nov', icon: 'sparkle',
    get body() { return `Hi {first}, ${ownerFirstName()} from ${businessName()}. We're taking on snow contracts this winter - lots, sidewalks and salting, cleared before your doors open. Seasonal or per-storm, and we carry the liability. Reply SNOW and I'll price your property. Reply STOP to opt out.`; }
  },
  {
    key: 'snow-residential', label: 'Snow - driveways', season: 'Oct–Dec', icon: 'sparkle',
    get body() { return `Hi {first}, ${ownerFirstName()} from ${shortName()} here. Driveway clearing this winter - we're through before you leave in the morning. One seasonal rate, no per-visit surprises. Reply SNOW to get on the route. Reply STOP to opt out.`; }
  },
  {
    // NOT A SALE. This one goes out at 5am to people who have already paid,
    // and its whole job is to stop them phoning to ask whether you are coming.
    // Keep it short: it is read one-handed, in the dark, before coffee.
    key: 'snow-storm', label: 'Storm morning', season: 'Dec–Mar', icon: 'clock',
    get body() { return `Hi {first}, ${ownerFirstName()} here. We're out on the route this morning and you're on the list - no need to call. Reply if anything needs a second pass. Reply STOP to opt out.`; }
  },
  {
    // The only template in the library that ASKS FOR NOTHING, and it is here
    // on purpose. A December note with no offer in it is what makes the March
    // message land; a year of only invoices and sales texts is how a warm book
    // goes cold.
    key: 'xmas-greeting', label: 'Christmas thank-you', season: 'Dec', icon: 'check-circle',
    get body() { return `Hi {first}, ${ownerFirstName()} from ${businessName()}. No sales pitch - just a thank you for your business this year. It's been a good one because of customers like you. Merry Christmas, and we'll see you in the new year. Reply STOP to opt out.`; }
  },
  {
    key: 'spring-windows', label: 'Spring windows', season: 'Mar–May', icon: 'sparkle',
    get body() { return `Hi {first}, it's ${ownerFirstName()} from ${businessName()}. Spring booking is open - first cleans of the season get priority slots. Reply BOOK with a day that works. Reply STOP to opt out.`; }
  },
  {
    key: 'lawns', label: 'Lawn care', season: 'Apr–Oct', icon: 'sparkle',
    get body() { return `Hi {first}, ${ownerFirstName()} from ${shortName()}. We're adding lawn cutting to our routes this season - same crew you already trust. Reply LAWN and we'll price your property. Reply STOP to opt out.`; }
  },
  {
    key: 'reengage', label: 'Win-back (quiet 90d+)', season: 'Any', icon: 'clock',
    get body() { return `Hi {first}, it's been a while! Ready for another cleaning? Reply with a day that works and I'll get you on the calendar. - ${ownerFirstName()}, ${shortName()}. Reply STOP to opt out.`; }
  },
  {
    key: 'quote-chase', label: 'Quote follow-up', season: 'Any', icon: 'check-circle',
    get body() { return `Hi {first}, ${ownerFirstName()} from ${shortName()} - just making sure you got the quote we sent over. Any questions, I'm right here. Want me to lock in a date? Reply STOP to opt out.`; }
  },
  {
    key: 'review-push', label: 'Review request', season: 'Any', icon: 'check-circle',
    get body() { return `Hi {first}, thanks again for choosing ${businessName()}! If you were happy with the work, a quick Google review goes a long way: ${reviewUrl()} - ${ownerFirstName()}. Reply STOP to opt out.`; }
  }
];

// ─────────────── Rendering ───────────────
export function renderCampaignBody(body, client) {
  const full = (client?.name || '').trim();
  const first = full.split(/\s+/)[0] || 'there';
  return String(body || '')
    .replace(/\{first\}/g, first)
    .replace(/\{name\}/g, full || 'there');
}

// Placeholders campaigns can actually fill. Everything else is a trap: the
// composer's "SMS templates" shortcut pastes operational bodies carrying
// {service}/{total}/{date}/{time}, and renderCampaignBody leaves those
// untouched — so the customer receives a literal "your invoice is {total}".
const CAMPAIGN_PLACEHOLDERS = new Set(['first', 'name']);
const PLACEHOLDER_RE = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;

// Returns the unresolved tokens in a body, e.g. ['{total}']. Empty = safe.
// Deliberately only matches {word} so prices like "{50}" are never flagged.
export function unresolvedPlaceholders(body) {
  const out = [];
  const seen = new Set();
  for (const m of String(body || '').matchAll(PLACEHOLDER_RE)) {
    const token = m[1];
    if (CAMPAIGN_PLACEHOLDERS.has(token) || seen.has(token)) continue;
    seen.add(token);
    out.push('{' + token + '}');
  }
  return out;
}

// Marketing texts in Canada need a visible way out. Advisory only — this
// never blocks a send, it just lets a UI warn before the click.
export function bodyHasOptOutLine(body) {
  return /\b(stop|unsubscribe|opt\s?out)\b/i.test(String(body || ''));
}

// SMS segment count, in the shape the two campaign components already import.
//
// THE COUNTER MOVED. This used to be a private regex twin of sms-encoding.js
// and it was WRONG in the direction that costs money: its character class
// listed the GSM extension characters (^{}\[~]|€) as if they were ordinary,
// so a body full of them was counted at one septet each when the carrier
// bills TWO. A 150-character body with eleven of them is two segments and
// this function said one — on a 181-person blast that is 181 segments of
// unbudgeted spend. It also counted code points rather than UTF-16 code
// units on the UCS-2 side, so an emoji undercounted by half.
//
// smsParts() is the one implementation, it is unit-tested by
// sms-encoding.test.mjs, and it is what the day sheet and the composer's
// cost rail already use. The return shape here is unchanged so
// CampaignComposer and CampaignDrill keep reading `.chars/.segments/.unicode`.
export function smsSegments(text) {
  const p = smsParts(text);
  return { chars: p.chars, segments: p.segments, unicode: p.encoding === 'UCS-2' };
}

// ─────────────── Phone identity ───────────────
// ONE canonical key for a number across this whole module: its last ten
// digits. That is the same convention CampaignDrill already uses to match
// failures, and it makes "(705) 555-0331", "705-555-0331", "7055550331"
// and "+17055550331" the same person — which is what opt-out and duplicate
// suppression both depend on.
function digitsOf(raw) { return String(raw || '').replace(/\D/g, ''); }

// True only for something Twilio can actually deliver to. A seven-digit
// local number or a number with an extension glued on ("705-555-0331 x12")
// is not a phone number for our purposes — it is a guaranteed failure, and
// worse, its last ten digits belong to somebody else.
function isSendablePhone(raw) {
  const d = digitsOf(raw);
  if (d.length === 10) return true;
  if (d.length === 11 && d.startsWith('1')) return true;
  // Explicit international, e.g. +44…
  return String(raw || '').trim().startsWith('+') && d.length >= 11 && d.length <= 15;
}

// Empty string for anything unsendable, so a mangled value can never collide
// with a real customer's key.
function phoneKey(raw) {
  if (!isSendablePhone(raw)) return '';
  return digitsOf(raw).slice(-10);
}

// ONE rule for turning a recipient ref back into the live person behind it.
// The send loop needs it to re-check opt-out at the moment of sending, and
// the reply walk needs it for the name and the number. Both used to inline
// the same pair of Array.find calls — the reply walk once per recipient,
// over the whole client book, for every campaign on a list of forty. The
// index is built once per call and thrown away, so it is a lookup shape and
// never a cache: it cannot go stale against the store.
function recipientIndex() {
  const idx = { client: new Map(), lead: new Map() };
  for (const c of store.clients || []) idx.client.set(c.id, c);
  for (const l of store.leads || []) idx.lead.set(l.id, l);
  return idx;
}

// null, never undefined, so a caller can tell "no such record" from "the
// field is missing on the record I found".
function liveRecord(ref, idx) {
  if (!ref) return null;
  return (ref.kind === 'lead' ? idx.lead : idx.client).get(ref.id) ?? null;
}

// Every number that has opted out, from BOTH books. Opt-out belongs to the
// NUMBER, not the record: if a client texted STOP and the same number also
// sits on a lead card, blasting the lead texts a person who said stop.
function optedOutPhoneKeys() {
  const keys = new Set();
  for (const c of store.clients) {
    if (!c?.smsOptOut) continue;
    const k = phoneKey(c.phone);
    if (k) keys.add(k);
  }
  for (const l of store.leads) {
    if (!l?.smsOptOut) continue;
    const k = phoneKey(l.phone);
    if (k) keys.add(k);
  }
  return keys;
}

// ─────────────── Audiences ───────────────
function isoOffset(days = 0) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

export const AUDIENCES = [
  { key: 'all',         label: 'All clients' },
  { key: 'tomorrow',    label: "Tomorrow's jobs" },
  { key: 'today',       label: "Today's jobs" },
  { key: 'todayDone',   label: 'Done today' },
  { key: 'unpaid',      label: 'Unpaid invoices' },
  { key: 'stale',       label: 'Quiet 90d+' },
  { key: 'leadsQuoted', label: 'Quoted leads' },
  { key: 'leadsOpen',   label: 'Open leads' },
  { key: 'custom',      label: 'Hand-picked' }
];

export function audienceLabel(key) {
  if (typeof key === 'string' && key.startsWith('tag:')) return key.slice(4) + ' (tag)';
  if (typeof key === 'string' && key.startsWith('seg:')) return describeSegment(parseSegment(key));
  return AUDIENCES.find(a => a.key === key)?.label || key;
}

// ═══════════════════════════════════════════════════════════════════════════
// PROPERTY CLASS — commercial vs residential, out of the fields the book has
// ═══════════════════════════════════════════════════════════════════════════
// A new service line is sold to a distinction, and the distinction has to be
// one the DATA carries. So this was measured against the real book on disk
// (scripts/_recovery/current.json, 181 clients + 27 leads) before a line of it
// was written, rather than reasoned about:
//
//   clients[].type === 'commercial'        1 of 181
//   service matching /commercial/i         0 of 181 clients ·  2 of 27 leads
//   service matching /residential/i        7 of 181 clients · 17 of 27 leads
//   businessName present                   1 of 181
//   tags[]                                 0 of 181 — THE TAG AUDIENCE IS
//                                                     EMPTY against the real
//                                                     book; nobody tags
//
// Read that honestly and it says: exactly ONE customer in this book is marked
// as a commercial property, and a "commercial only" blast reaches one person.
// Everything else is a HOUSE-SHAPED DEFAULT — `type: 'recurring' | 'one-time'`
// is a billing rhythm, not a property class, and treating it as "residential"
// is an inference, not a fact.
//
// So classification returns THREE things, and the third is the one that keeps
// the count honest: `explicit` says whether the record actually said so or
// whether we inferred it. propertyCensus() below adds those up, so a UI can
// state "1 of 208 records is marked commercial" instead of quietly implying
// the book knows something it does not. NO NEW FIELD IS INVENTED HERE — a
// property-type field nobody fills in would read 0/181 forever and would be a
// worse lie than the inference.
const COMMERCIAL_RE  = /commercial/i;
const RESIDENTIAL_RE = /residential/i;

/**
 * @returns {{kind:'commercial'|'residential'|'unknown', why:string, explicit:boolean}}
 * `explicit: true` means the record itself says so. `false` means we inferred
 * it from the billing rhythm — true often enough to route a blast, never true
 * enough to state as a fact.
 */
export function propertyClassOf(rec) {
  if (!rec) return { kind: 'unknown', why: 'no record', explicit: false };
  const type = String(rec.type || '').toLowerCase();
  const service = String(rec.service || '');
  if (type === 'commercial') return { kind: 'commercial', why: 'marked commercial', explicit: true };
  if (COMMERCIAL_RE.test(service)) return { kind: 'commercial', why: 'commercial service on file', explicit: true };
  if (String(rec.businessName || '').trim()) return { kind: 'commercial', why: 'business name on file', explicit: true };
  if (RESIDENTIAL_RE.test(service)) return { kind: 'residential', why: 'residential service on file', explicit: true };
  if (type === 'recurring' || type === 'one-time' || type === 'onetime' || type === 'client') {
    return { kind: 'residential', why: 'nothing on the record says commercial', explicit: false };
  }
  return { kind: 'unknown', why: 'no property type on file', explicit: false };
}

/**
 * The census a UI shows BESIDE a commercial count so the count cannot mislead.
 * `marked` is how many records said their own property class out loud;
 * `inferred` is how many are being called residential because nothing on them
 * says otherwise.
 *
 * ─── ITS DENOMINATOR IS THE SEGMENT'S POPULATION, EXACTLY ───
 * This renders immediately under the property chips as "N of TOTAL records say
 * what kind of property they are". So it has to be counting the same book the
 * chip above it reaches, or the two lines contradict each other on one screen.
 *
 * It did not. The client book carries legacy enquiry rows — `type: 'lead'`,
 * five of them on the real book — and this loop skipped them outright while
 * segmentCandidates routes them to the leads side and counts them. The visible
 * result was "Property type not on file" reaching more people than the census
 * said had no property type, which is the same class of lie as an audience
 * chip that overstates a blast: a number an operator can check, that does not
 * check out.
 *
 * So the two walks are now the same walk, kind for kind. A legacy enquiry is
 * tallied as a CLIENT (not a lead) for the same reason segmentCandidates hands
 * it 'lead-client': its id belongs to the client sequence, and testing a client
 * id against the commercial-project set is only meaningful there.
 *
 * MEASURED on the live book (2026-08-20, 181 clients + 27 leads), before and
 * after, so the size of the correction is on the record rather than asserted:
 *
 *              total  commercial  residential  unknown  marked  inferred
 *   skipping     203       4          191         8       24      171
 *   counting     208       4          195         9       28      171
 *
 * Five records, four of them carrying a residential service line and one
 * carrying nothing — so the footnote understated its own denominator by five,
 * understated what the book knows by four, and told the operator eight records
 * had no property type while the chip beside it could reach nine.
 */
export function propertyCensus() {
  const out = { total: 0, commercial: 0, residential: 0, unknown: 0, marked: 0, inferred: 0 };
  const tally = (rec, kind) => {
    const p = propertyClassOf(rec);
    out.total++;
    out[p.kind]++;
    if (p.explicit) out.marked++;
    else if (p.kind !== 'unknown') out.inferred++;
  };
  for (const c of store.clients || []) tally(c, 'client');
  for (const l of store.leads || []) tally(l, 'lead');
  out.markedShare = out.total ? out.marked / out.total : 0;
  return out;
}

// ─── Area ───
// A snow route is geography before it is anything else — you cannot plow
// Wasaga and Thornbury on the same morning. There is no town field: addresses
// are one freeform string, and on the real book 130 of 181 carry a street and
// nothing else. So `area` is a plain case-insensitive match against the
// address text, and these are the words the book ACTUALLY contains, counted
// from the records themselves rather than from a hardcoded list of Georgian
// Bay towns (which would also be the wrong list for every other operator).
// Street names surface alongside town names on purpose: "everyone on Yellow
// Birch" is a real plow cluster.
const AREA_STOPWORDS = new Set(['on', 'ont', 'ontario', 'canada', 'unit', 'apt', 'suite']);
const AREA_SUFFIX_RE = /^(st|street|rd|road|ave|avenue|dr|drive|cres|crescent|blvd|boulevard|lane|ln|way|trail|tr|crt|court|ct|pl|place|hwy|highway|line|side|park|north|south|east|west)$/i;

export function addressAreas(min = 3) {
  const freq = new Map();
  const bump = (addr) => {
    const seen = new Set();
    for (const word of String(addr || '').split(/[\s,]+/)) {
      const clean = word.replace(/[^A-Za-z]/g, '');
      if (clean.length < 4) continue;
      const key = clean.toLowerCase();
      if (AREA_STOPWORDS.has(key) || AREA_SUFFIX_RE.test(clean)) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      freq.set(key, (freq.get(key) || 0) + 1);
    }
  };
  for (const c of store.clients || []) bump(c?.address);
  for (const l of store.leads || []) bump(l?.address);
  return [...freq.entries()]
    .filter(([, n]) => n >= min)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([token, n]) => ({ token, n }));
}

// ─── Blast fatigue ───
// A warm list goes cold by being texted too often, and nothing in this app
// remembered that a person had already been in last week's blast. This reads
// the campaign history — which is already on disk — and answers "whose phone
// have we hit in the last N days".
//
// Only recipients whose outcome byte is 's' (actually sent) count. A record
// with NO outcome string at all is legacy, and every ref on it is treated as
// texted: over-excluding shrinks a blast and is recoverable in one click,
// double-texting a customer is not.
//
// 's' is restated here rather than read off the runner's OUT_SENT so this
// audience code owns no reference into the send path. The two must agree —
// campaign-audience.test.mjs asserts the runner still writes 's' for a send.
const OUTCOME_SENT = 's';

// THE ALPHABET GREW UNDER THIS CHECK — see THE DELIVERY LOOP in the header.
// A recipient's byte no longer stays 's' forever: once Twilio's receipt lands,
// it becomes 'd' (reached the phone) or 'u' (never got there). A bare
// `!== 's'` test therefore reported every CONFIRMED delivery as "never
// texted", which is the one direction this check was written not to fail in —
// the cooldown would have cheerfully re-blasted the people most certainly
// tired of hearing from us.
//
// Fatigue is about phones that RECEIVED something. 's' (accepted, receipt
// still outstanding) and 'd' (confirmed) both count. 'u' does not: a message
// that never reached the handset cannot have worn anybody out, and that person
// is a lead to chase rather than a person to leave alone.
const TEXTED_OUTCOMES = new Set([OUTCOME_SENT, 'd']);

function recentlyMessagedPhoneKeys(days) {
  const keys = new Set();
  const n = Number(days) || 0;
  if (n <= 0) return keys;
  const cutoff = Date.now() - n * 86_400_000;
  const clientById = new Map((store.clients || []).map(c => [c.id, c]));
  const leadById = new Map((store.leads || []).map(l => [l.id, l]));
  for (const rec of store.campaigns || []) {
    if (!rec || rec.status === 'draft') continue;
    const t = new Date(rec.sentAt || rec.createdAt || 0).getTime();
    if (!Number.isFinite(t) || t < cutoff) continue;
    const refs = Array.isArray(rec.recipientRefs) ? rec.recipientRefs : [];
    const outcomes = String(rec.results?.outcomes || '');
    for (let i = 0; i < refs.length; i++) {
      if (outcomes && !TEXTED_OUTCOMES.has(outcomes[i])) continue;
      const ref = refs[i];
      if (!ref || ref.id == null) continue;
      const live = ref.kind === 'lead' ? leadById.get(ref.id) : clientById.get(ref.id);
      const k = phoneKey(live?.phone);
      if (k) keys.add(k);
    }
  }
  return keys;
}

/** Which of these recipients already got a campaign text in the last N days. */
export function messagedSince(recipients, days) {
  const keys = recentlyMessagedPhoneKeys(days);
  if (!keys.size) return [];
  return (recipients || []).filter(r => {
    const k = phoneKey(r?.phone);
    return !!(k && keys.has(k));
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// ATTRIBUTION — recorded, not inferred
// ═══════════════════════════════════════════════════════════════════════════
//
// THE ROSTER WALK ALREADY EXISTS THREE TIMES. Before adding a fourth, read
// these and pick one:
//
//   · recentlyMessagedPhoneKeys (above, :532) — blast fatigue. Walks every
//     record and discards everything except a phone key.
//   · campaignMembership (lib/comms/ui.js) — thread-row membership. Phone
//     only, 21-day window, NEWEST BLAST WINS, one member per phone.
//   · campaignsForPhone (lib/comms/ConversationPane.svelte, exported from its
//     module block and imported by ContextRail) — full history for one
//     person, newest first, phone-first then id. This is the §6.1 export the
//     connectivity survey asked for; it shipped, so nothing here re-adds it.
//
// Nothing below repeats that walk. What was still missing is the other half
// of the question — not "was this person in a blast" but "did the blast cause
// the booking", and "did they ever answer". Those were both being GUESSED
// from timestamps, and this is where the guessing stops.
//
// Every function here reads records already on disk. No new Firestore read,
// no new field on a campaign record, ZERO added bytes on cwc/data. The one
// field this wave writes to the fat doc is `job.campaignId` (store.svelte.js),
// and only on jobs a blast actually produced — about 33 bytes each. The
// arithmetic is in v2/scripts/campaign-attribution.test.mjs §5.

/** Firestore Timestamp, Date, epoch ms or ISO string → epoch ms (0 if unusable). */
function whenMs(v) {
  if (v == null) return 0;
  if (typeof v?.toMillis === 'function') return v.toMillis() || 0;
  if (v instanceof Date) return v.getTime() || 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : 0;
}

/** Epoch ms this campaign's send started — the attribution floor. */
export function campaignSentAtMs(rec) {
  return whenMs(rec?.sentAt || rec?.createdAt || 0);
}

/**
 * DID A REPLY EVER ARRIVE AFTER THIS MOMENT — the fix for a rate that fell
 * as the operator worked.
 *
 * The drill has always asked *"is the thread's LAST message inbound and newer
 * than sentAt"*. That answer flips to false the second Sam types back, so the
 * campaign's reply rate DROPPED WHILE HE ANSWERED HIS INBOX — one number at
 * 9am, a lower one at 5pm, from identical facts. A measurement that punishes
 * the operator for doing his job is worse than none, because he stops trusting
 * the whole screen rather than just that square.
 *
 * `thread.lastInboundAt` (functions/index.js, twilioInbound) only ever moves
 * forward and only ever on an inbound message, so "they replied" latches true
 * and stays true. Counted ONCE per recipient by construction: this is a
 * boolean about a thread, not a tally of messages.
 *
 * FALLBACK, and say plainly what it is: threads that predate `lastInboundAt`
 * have no such field, and for those this returns the OLD volatile answer.
 * That is not the truth, it is the best a record written before the field can
 * give — and it is never worse than what the drill shows today.
 *
 * AND IT NOW LIVES IN ONE PLACE, WHICH IS NOT THIS ONE. The two other callers
 * this docblock used to name — CampaignDrill's `replied` and lib/comms/ui.js's
 * `threadSignals.campaignReply`, both of which read the LAST message's
 * direction and therefore both of which fell as the inbox was worked — are
 * gone. The implementation moved to lib/comms/ui.js, beside threadSignals,
 * the surface that was getting it wrong; this module imports it, calls it,
 * and re-exports it under the name its callers already knew, so there is one
 * body of code and no caller had to change.
 */
export { repliedAfter } from './comms/ui.js';

/**
 * The jobs a campaign booked, grouped by clientId, SPLIT BY HOW WE KNOW.
 *
 *   recorded — `job.campaignId === campaign.id`. Stamped at book time by
 *              quickScheduleJob. This is the truth and it cannot be claimed
 *              by any other campaign.
 *   inferred — no stamp at all, and created after `sentAt`. A GUESS, kept
 *              ONLY for the ~40 historical records that predate the stamp.
 *              Do not let it drift into being called an attribution.
 *
 * The line that ends the double-count: a job carrying SOMEBODY ELSE'S
 * `campaignId` is never inferred into this one. Before the stamp existed, two
 * blasts three days apart to overlapping audiences both claimed the same job
 * and both drills reported the revenue; now the first campaign to be stamped
 * on a job owns it outright, and every later blast can only guess about jobs
 * nobody stamped.
 *
 * A drill should show the two counts apart. "12 booked (9 recorded, 3 inferred)"
 * is a truth this screen can afford to tell; folding them into one number is
 * how a guess becomes a fact nobody remembers doubting.
 */
export function campaignJobsByClient(campaign, { jobs = null } = {}) {
  const byClient = new Map();
  if (!campaign) return byClient;
  const cmpId = campaign.id ?? null;
  const sentAtMs = campaignSentAtMs(campaign);
  // The inferred lane may only ever look at people who were ON THE ROSTER.
  // Without this it would sweep up every job the business booked after the
  // blast, for customers who never got the text. The recorded lane needs no
  // such fence: a stamp names the campaign outright.
  const rosterClientIds = new Set(
    (Array.isArray(campaign.recipientRefs) ? campaign.recipientRefs : [])
      .filter(r => r && r.id != null && r.kind !== 'lead')
      .map(r => r.id)
  );
  for (const j of (jobs || store.jobs || [])) {
    if (!j) continue;
    const stamp = j.campaignId == null || j.campaignId === '' ? null : String(j.campaignId);
    let lane = null;
    if (stamp) {
      // Stamped. It belongs to exactly one campaign and this is or is not it.
      if (cmpId != null && stamp === String(cmpId)) lane = 'recorded';
    } else if (
      sentAtMs &&
      rosterClientIds.has(j.clientId) &&
      whenMs(j._createdAt || j.createdAt || 0) > sentAtMs
    ) {
      lane = 'inferred';
    }
    if (!lane) continue;
    const slot = byClient.get(j.clientId) || { recorded: [], inferred: [] };
    slot[lane].push(j);
    byClient.set(j.clientId, slot);
  }
  return byClient;
}

/**
 * Headline split for one campaign: how many bookings are recorded vs guessed,
 * AND how much of the booked money actually arrived.
 *
 * A campaign could reach the job it booked and stopped there. Booked revenue
 * is a promise — it is what the calendar says the work is worth on the day it
 * was scheduled — and a blast that books eleven jobs and collects on four is
 * a different campaign from one that collects on eleven, which was invisible
 * from every campaign surface in the app.
 *
 * `collected` is the paid half, resolved through store.svelte.js's
 * `findInvoiceForJob` (the one job→invoice rule; it walks the explicit
 * `invoice.jobId` link first and falls back to the client+date pairing) and
 * `isInvoicePaid`. It is deliberately NOT the answer any hero shows: what a
 * campaign MADE is what it booked, and what it collected is provenance under
 * it. Swapping those two changes what the word "made" means on a screen an
 * owner reads fast.
 *
 * `invoiceRows` is index-free and job-keyed so a roster row can offer the
 * invoice beside the job without a second walk.
 *
 * @param {object} campaign
 * @param {{jobs?: object[]|null, invoices?: object[]}} [opts]
 * @returns {{recorded:number, inferred:number, recordedTotal:number,
 *            inferredTotal:number, collected:number,
 *            invoiceRows:{jobId:*, invId:*, paid:boolean}[]}}
 */
export function campaignBookingSplit(campaign, { jobs = null, invoices = null } = {}) {
  const byClient = campaignJobsByClient(campaign, { jobs });
  const book = invoices || store.invoices || [];
  const sum = {
    recorded: 0, inferred: 0, recordedTotal: 0, inferredTotal: 0,
    collected: 0, invoiceRows: []
  };
  for (const slot of byClient.values()) {
    for (const lane of ['recorded', 'inferred']) {
      for (const j of slot[lane]) {
        sum[lane]++;
        sum[lane + 'Total'] += Number(j.total) || 0;
        const inv = findInvoiceForJob(book, j) || null;
        const paid = !!(inv && isInvoicePaid(inv));
        if (paid) sum.collected += Number(invoiceDue(inv)) || 0;
        sum.invoiceRows.push({ jobId: j.id, invId: inv?.id ?? null, paid });
      }
    }
  }
  sum.collected = Math.round(sum.collected * 100) / 100;
  return sum;
}

/**
 * ONE ROW ABOUT ONE CAMPAIGN, for every list that shows campaigns.
 *
 * The composer's History tab and the /campaigns route render the same six
 * facts, and before this they were an inline expression inside the composer's
 * markup: a status ladder (draft / interrupted / partly failed / sent), the
 * audience label with its own fallback, and a local date formatter. A second
 * list rebuilding that ladder is how "Interrupted" quietly stops meaning
 * interrupted on one of the two screens.
 *
 * `status` is the ladder key, not the raw record field: 'draft', 'sending'
 * (a run that never finished — NOT a send), 'partial' (finished, some
 * failed) or 'sent'.
 *
 * @param {object} c a campaign record
 * @returns {{name:string, status:string, sent:number, failed:number,
 *            attempted:number, total:number, audienceLabel:string,
 *            when:string, by:string, body:string}}
 */
export function campaignRowFacts(c) {
  const r = c?.results || {};
  const sent = Number(r.sent) || 0;
  const failed = Number(r.failed) || 0;
  const raw = String(c?.status || '');
  const status = raw === 'draft' ? 'draft'
    : raw === 'sending' ? 'sending'
    : failed > 0 ? 'partial'
    : 'sent';
  return {
    name: String(c?.name || 'Untitled campaign'),
    status,
    sent,
    failed,
    attempted: Number(r.attempted) || 0,
    total: Number(r.total) || 0,
    audienceLabel: c?.audienceLabel || audienceLabel(c?.audienceKey),
    when: rowWhen(c?.sentAt || c?.createdAt),
    by: String(c?.sentBy || c?.createdBy || ''),
    body: String(c?.body || '')
  };
}

/** Month, day and clock — the shape a campaign list has always shown. */
function rowWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' · ' +
         d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

// ═══════════════════════════════════════════════════════════════════════════
// SEGMENTS — combinable conditions, encoded in the audience key
// ═══════════════════════════════════════════════════════════════════════════
// The nine canned audiences answer nine questions. Selling a NEW service to an
// OLD book asks a question none of them do: "commercial, still active, not
// texted this month". So a segment is a set of conditions ANDed together, and
// it rides in the audience key the same way a tag audience already does
// (`tag:VIP`). That matters for one specific reason: `audienceKey` is what
// saveDraft and runCampaign persist on the record, and both of those live in
// the send path. Encoding the whole filter into the string means a segment
// blast is saved, re-opened and shown in History with ZERO change to how a
// campaign record is written.
//
//   seg:book=all;prop=commercial;seen=w365;cool=30
//
// Unknown keys and unknown values decay to "any" rather than throwing: an old
// record carrying a key this build no longer understands must still open.
export const SEGMENT_DEFAULTS = Object.freeze({
  book: 'clients',   // clients | leads | all      ('leads' = enquiries, from both books)
  prop: 'any',       // any | commercial | residential | unknown
  rhythm: 'any',     // any | recurring | onetime
  seen: 'any',       // any | w<days> | o<days> | never
  money: 'any',      // any | unpaid | clear
  area: '',          // case-insensitive substring of the address
  tag: '',           // one client tag
  cool: 0            // exclude anyone texted by a campaign in the last N days
});

const SEG_ENUMS = {
  book: ['clients', 'leads', 'all'],
  prop: ['any', 'commercial', 'residential', 'unknown'],
  rhythm: ['any', 'recurring', 'onetime'],
  money: ['any', 'unpaid', 'clear']
};

// `;` and `=` are the encoding, so they can never appear inside a value.
const cleanValue = (v) => String(v ?? '').replace(/[;=]/g, ' ').trim();

export function parseSegment(key) {
  const out = { ...SEGMENT_DEFAULTS };
  const body = typeof key === 'string' && key.startsWith('seg:') ? key.slice(4) : '';
  for (const pair of body.split(';')) {
    if (!pair) continue;
    const i = pair.indexOf('=');
    if (i < 0) continue;
    const k = pair.slice(0, i).trim();
    const v = pair.slice(i + 1).trim();
    if (!(k in SEGMENT_DEFAULTS)) continue;
    if (SEG_ENUMS[k]) { if (SEG_ENUMS[k].includes(v)) out[k] = v; continue; }
    if (k === 'seen') { if (v === 'never' || /^[wo]\d{1,5}$/.test(v)) out.seen = v; continue; }
    if (k === 'cool') { const n = Number(v); out.cool = Number.isFinite(n) && n > 0 ? Math.min(365, Math.round(n)) : 0; continue; }
    out[k] = cleanValue(v);
  }
  return out;
}

export function segmentKey(filter = {}) {
  const f = { ...SEGMENT_DEFAULTS, ...filter };
  const parts = [];
  for (const k of Object.keys(SEGMENT_DEFAULTS)) {
    const v = k === 'cool' ? Number(f[k]) || 0 : cleanValue(f[k]);
    if (String(v) === String(SEGMENT_DEFAULTS[k])) continue;
    parts.push(k + '=' + v);
  }
  return 'seg:' + parts.join(';');
}

export function isSegmentKey(key) { return typeof key === 'string' && key.startsWith('seg:'); }

// English, because this string is the History row, the confirmation line and
// the campaign name. "seg:prop=commercial;cool=30" tells an operator nothing.
export function describeSegment(filter) {
  const f = typeof filter === 'string' ? parseSegment(filter) : { ...SEGMENT_DEFAULTS, ...filter };
  const bits = [];
  if (f.prop === 'commercial') bits.push('Commercial');
  else if (f.prop === 'residential') bits.push('Residential');
  else if (f.prop === 'unknown') bits.push('Property unknown');
  if (f.rhythm === 'recurring') bits.push('regulars');
  else if (f.rhythm === 'onetime') bits.push('one-time');
  if (f.book === 'leads') bits.push('leads');
  else if (f.book === 'all' && !bits.length) bits.push('Everyone');
  else if (f.book === 'all') bits.push('+ leads');
  if (!bits.length) bits.push('All clients');
  if (f.area) bits.push('in ' + f.area);
  if (f.seen && f.seen !== 'any') {
    if (f.seen === 'never') bits.push('never served');
    else {
      const n = Number(f.seen.slice(1)) || 0;
      const span = n % 365 === 0 ? (n / 365) + 'y' : n + 'd';
      bits.push(f.seen[0] === 'w' ? 'served in ' + span : 'quiet ' + span + '+');
    }
  }
  if (f.money === 'unpaid') bits.push('owing');
  else if (f.money === 'clear') bits.push('paid up');
  if (f.tag) bits.push('tagged ' + f.tag);
  if (f.cool > 0) bits.push('not texted in ' + f.cool + 'd');
  return bits.join(' · ');
}

// ═══════════════════════════════════════════════════════════════════════════
// THE ONE REDUCTION — why the count on a chip cannot lie
// ═══════════════════════════════════════════════════════════════════════════
// Every audience, old and new, funnels through this. It is the ONLY place a
// candidate becomes a recipient, so `recipients.length` is by construction the
// number of people who will actually be texted — which is the whole point:
//
//   · unsendable numbers are dropped HERE, not later. The old builder only
//     tested `!c.phone`, so a seven-digit number or "705-445-1636 x12" was
//     counted as a recipient and then dropped by planCampaign at send time.
//     The chip said 41, the blast reached 39.
//   · a number appearing twice in the book is queued ONCE, HERE. Deduplication
//     used to happen only in planCampaign, so two family members sharing a
//     phone were counted twice and texted once.
//   · opt-out is checked by RECORD and by NUMBER across both books, as before.
//   · cooldown drops anyone a campaign already reached in the last N days.
//
// Everyone dropped comes back NAMED in `excluded`, because a silent exclusion
// is how an operator stops believing the number.
function reduceToRecipients(candidates, { cooldownDays = 0 } = {}) {
  const optedKeys = optedOutPhoneKeys();
  const messagedKeys = cooldownDays > 0 ? recentlyMessagedPhoneKeys(cooldownDays) : null;
  const recipients = [];
  const excluded = { optedOut: [], noPhone: [], duplicate: [], recentlyMessaged: [] };
  const seen = new Map();   // phoneKey -> the recipient already queued on it

  for (const cand of candidates) {
    const rec = cand?.rec;
    if (!rec || rec.id == null) continue;
    const row = {
      id: rec.id,
      kind: cand.kind === 'lead' ? 'lead' : 'client',
      name: rec.name || '',
      phone: rec.phone || '',
      hint: cand.hint || rec.name || ''
    };
    if (!isSendablePhone(rec.phone)) { excluded.noPhone.push(row); continue; }
    const key = phoneKey(rec.phone);
    if (rec.smsOptOut || optedKeys.has(key)) { excluded.optedOut.push(row); continue; }
    // DUPLICATE BEFORE COOLDOWN, and the number is claimed here even when the
    // row that claimed it is then held back. Otherwise one phone shared by two
    // client cards lands in the ledger TWICE — once as "texted recently", once
    // as "texted recently" again — and an exclusion count that counts records
    // instead of people is the same lie in a smaller font.
    const first = seen.get(key);
    if (first) { excluded.duplicate.push({ ...row, dupeOf: first.name || first.phone }); continue; }
    seen.set(key, row);
    if (messagedKeys && messagedKeys.has(key)) { excluded.recentlyMessaged.push(row); continue; }
    recipients.push(row);
  }

  return {
    recipients,
    excluded,
    // Flat counts — `optedOut` and `noPhone` keep the exact meaning and shape
    // the composer's opt-out rail has always read.
    optedOut: excluded.optedOut.length,
    noPhone: excluded.noPhone.length,
    duplicate: excluded.duplicate.length,
    recentlyMessaged: excluded.recentlyMessaged.length,
    excludedTotal: excluded.optedOut.length + excluded.noPhone.length +
                   excluded.duplicate.length + excluded.recentlyMessaged.length
  };
}

// Last day we DID work for a client: the newest job date, or the stamped
// lastServiceDate when it is older than anything in the job list (the real
// book's job history only reaches back to 2026-03-28, but 50 client records
// carry a service date from before the app existed).
function lastServedByClient() {
  const last = new Map();
  for (const j of store.jobs || []) {
    if (j?.clientId == null) continue;
    const d = j.date || '';
    const prev = last.get(j.clientId);
    if (!prev || d > prev) last.set(j.clientId, d);
  }
  for (const c of store.clients || []) {
    const d = String(c?.lastServiceDate || '');
    if (!d) continue;
    const prev = last.get(c.id);
    if (!prev || d > prev) last.set(c.id, d);
  }

  // RECENCY BELONGS TO THE PHONE, NOT THE CARD — the same reason opt-out does.
  // A book accumulates duplicate cards (one from the website form, one typed by
  // hand) and the history lands on only one of them. Judged per record, the
  // empty twin looks like a customer we have not seen in years, so a "quiet
  // 12 months" blast texts a number we were at last month with a message that
  // says we have not seen them. Roll every card on a number up to the newest
  // date any of them carries, and the audience is judged on the household.
  const byPhone = new Map();
  for (const c of store.clients || []) {
    const k = phoneKey(c?.phone);
    if (!k) continue;
    const d = last.get(c.id) || '';
    const prev = byPhone.get(k);
    if (!prev || d > prev) byPhone.set(k, d);
  }
  for (const c of store.clients || []) {
    const k = phoneKey(c?.phone);
    if (!k) continue;
    const d = byPhone.get(k) || '';
    if (d && d > (last.get(c.id) || '')) last.set(c.id, d);
  }
  return last;
}

function unpaidByClient() {
  const owed = new Map();
  for (const inv of store.invoices || []) {
    if (inv?.clientId == null || isInvoicePaid(inv)) continue;
    owed.set(inv.clientId, (owed.get(inv.clientId) || 0) + (Number(invoiceDue(inv)) || 0));
  }
  return owed;
}

// Candidates for a segment, in book order, each carrying the REASON it
// qualified so the recipient list can show its work instead of a bare name.
function segmentCandidates(f) {
  const lastServed = lastServedByClient();
  const owed = unpaidByClient();
  const area = String(f.area || '').trim().toLowerCase();
  const tag = String(f.tag || '').trim();
  const wantClients = f.book === 'clients' || f.book === 'all';
  const wantLeads = f.book === 'leads' || f.book === 'all';

  // seen=w365 → served within 365 days · o365 → last served over 365 days ago
  // OR never · never → no service on record at all.
  const seenMode = f.seen === 'any' ? null : (f.seen === 'never' ? 'never' : f.seen[0]);
  const seenCutoff = seenMode && seenMode !== 'never' ? isoOffset(-(Number(f.seen.slice(1)) || 0)) : '';

  const out = [];
  const consider = (rec, kind) => {
    const p = propertyClassOf(rec);
    if (f.prop !== 'any' && p.kind !== f.prop) return;

    const type = String(rec.type || '').toLowerCase();
    if (f.rhythm === 'recurring' && type !== 'recurring') return;
    if (f.rhythm === 'onetime' && type !== 'one-time' && type !== 'onetime') return;

    if (area && !String(rec.address || '').toLowerCase().includes(area)) return;
    if (tag && !(Array.isArray(rec.tags) ? rec.tags : []).some(t => t === tag)) return;

    const served = kind === 'lead' ? '' : (lastServed.get(rec.id) || '');
    if (seenMode === 'never' && served) return;
    if (seenMode === 'w' && !(served && served >= seenCutoff)) return;
    if (seenMode === 'o' && served && served >= seenCutoff) return;

    const due = kind === 'lead' ? 0 : (owed.get(rec.id) || 0);
    if (f.money === 'unpaid' && !(due > 0)) return;
    if (f.money === 'clear' && due > 0) return;

    // The hint is the operator's evidence: what this record actually said.
    const bits = [];
    if (p.kind === 'commercial') bits.push(p.explicit ? 'commercial · ' + p.why : 'commercial');
    else if (p.kind === 'unknown') bits.push('property unknown');
    else if (p.explicit) bits.push('residential');
    if (kind === 'lead') bits.push(rec.service || 'lead');
    if (served) bits.push('last ' + served);
    else if (kind !== 'lead') bits.push('no service on record');
    if (due > 0) bits.push(money(due) + ' owed');
    if (rec.address) bits.push(rec.address);
    out.push({ rec, kind, hint: bits.join(' · ') });
  };

  for (const c of store.clients || []) {
    const isEnquiry = String(c?.type || '') === 'lead';
    if (isEnquiry ? !wantLeads : !wantClients) continue;
    consider(c, isEnquiry ? 'lead-client' : 'client');
  }
  if (wantLeads) for (const l of store.leads || []) consider(l, 'lead');
  return out;
}

// The presets an operator actually reaches for when a new service line lands
// on an old book. Each one is a real segment key, so picking one and then
// changing a condition is the same object — there is no "preset mode".
export const SEGMENT_PRESETS = [
  {
    key: 'seg:book=all;prop=commercial',
    label: 'Commercial properties',
    why: 'Everything the book marks as commercial — lots, storefronts, property managers — clients and leads together.'
  },
  {
    key: 'seg:prop=residential;seen=w365',
    label: 'Houses served this year',
    why: 'Residential addresses with work on the books in the last twelve months. The warmest list there is.'
  },
  {
    key: 'seg:prop=residential;seen=o365',
    label: 'Houses gone quiet',
    why: 'Residential, nothing booked in over a year. A new service is a reason to be back in touch.'
  },
  {
    key: 'seg:book=all;prop=unknown',
    label: 'Property type not on file',
    why: 'Records that never said whether they are a house or a business. Ask them once and the book knows forever.'
  },
  {
    key: 'seg:book=all;cool=30',
    label: 'Everyone reachable',
    why: 'Clients and leads with a working number, minus anyone already texted in the last 30 days.'
  }
];

// Every tag used across the client book, with counts — powers the tag
// audience chips in the campaign composer.
//
// The count MUST equal buildAudience('tag:' + tag).recipients.length or the
// chip lies about who a blast reaches. It used to drift three ways (opted-out
// clients counted but never sent to; the same tag twice on one client counted
// twice; two clients sharing a phone counted twice and texted once), so it no
// longer counts anything itself: it collects the distinct tags and asks the
// builder. One counting path, no drift possible.
//
// (Worth knowing before relying on these chips: the real book carries tags on
// ZERO of 181 clients, so this list is empty against live data today.)
export function clientTagAudiences() {
  const tags = new Set();
  for (const c of store.clients || []) {
    for (const t of (Array.isArray(c?.tags) ? c.tags : [])) if (t) tags.add(t);
  }
  return [...tags]
    .map(tag => ({ tag, key: 'tag:' + tag, n: buildAudience('tag:' + tag).recipients.length }))
    .filter(t => t.n > 0)
    .sort((a, b) => b.n - a.n || String(a.tag).localeCompare(String(b.tag)));
}

// Returns { recipients, excluded, optedOut, noPhone, duplicate, recentlyMessaged }
// — recipients are clients OR leads with a SENDABLE phone that have not opted
// out, one per distinct number, and the counts say how many were dropped and
// why so the composer can name them. Every recipient carries `kind` so the
// send path stamps clientId vs leadId correctly and the drill resolves the
// right record (client ids and lead ids are separate sequences).
export function buildAudience(key) {
  const byId = new Map((store.clients || []).map(c => [c.id, c]));
  const cands = [];
  const add = (rec, hint) => { if (rec) cands.push({ rec, kind: 'client', hint: hint || rec.name || '' }); };
  const addLead = (rec, hint) => { if (rec) cands.push({ rec, kind: 'lead', hint: hint || rec.service || 'lead' }); };

  // Segment audience — combinable conditions. Carries its own cooldown.
  if (isSegmentKey(key)) {
    const f = parseSegment(key);
    return reduceToRecipients(segmentCandidates(f), { cooldownDays: f.cool });
  }

  // Tag audience — clients carrying a specific tag.
  if (typeof key === 'string' && key.startsWith('tag:')) {
    const tag = key.slice(4);
    for (const c of store.clients || []) {
      if ((Array.isArray(c.tags) ? c.tags : []).some(t => t === tag)) {
        add(c, (c.address || c.name || '') + ' · ' + tag);
      }
    }
    return reduceToRecipients(cands);
  }

  if (key === 'tomorrow' || key === 'today') {
    const day = isoOffset(key === 'tomorrow' ? 1 : 0);
    const seen = new Set();
    for (const j of store.jobs || []) {
      if (j.date !== day || seen.has(j.clientId)) continue;
      seen.add(j.clientId);
      add(byId.get(j.clientId), (byId.get(j.clientId)?.name || '') + ' · ' + (j.service || 'Job'));
    }
  } else if (key === 'todayDone') {
    const day = isoOffset(0);
    const seen = new Set();
    for (const j of store.jobs || []) {
      if (j.date !== day || !isJobDone(j) || seen.has(j.clientId)) continue;
      seen.add(j.clientId);
      add(byId.get(j.clientId), (byId.get(j.clientId)?.name || '') + ' · done today');
    }
  } else if (key === 'unpaid') {
    const seen = new Set();
    for (const inv of store.invoices || []) {
      if (isInvoicePaid(inv) || seen.has(inv.clientId)) continue;
      seen.add(inv.clientId);
      add(byId.get(inv.clientId), (byId.get(inv.clientId)?.name || '') + ' · ' + money(invoiceDue(inv)) + ' owed');
    }
  } else if (key === 'stale') {
    const cutoff = isoOffset(-90);
    const lastByClient = new Map();
    for (const j of store.jobs || []) {
      const prev = lastByClient.get(j.clientId);
      if (!prev || (j.date || '') > prev) lastByClient.set(j.clientId, j.date || '');
    }
    for (const [cid, lastDate] of lastByClient.entries()) {
      if (!lastDate || lastDate >= cutoff) continue;
      add(byId.get(cid), (byId.get(cid)?.name || '') + ' · last seen ' + lastDate);
    }
  } else if (key === 'leadsQuoted') {
    // The hottest blast: quoted leads that haven't answered — chase the money.
    for (const l of store.leads || []) {
      const s = String(l.status || 'new').toLowerCase();
      if (s === 'quoted' || s === 'sent') addLead(l, (l.service || 'quoted') + (l.address ? ' · ' + l.address : ''));
    }
  } else if (key === 'leadsOpen') {
    for (const l of store.leads || []) {
      const s = String(l.status || 'new').toLowerCase();
      if (s === 'new' || s === 'contacted') addLead(l, (l.service || 'lead') + (l.address ? ' · ' + l.address : ''));
    }
  } else { // 'all' and 'custom' start from the whole book
    for (const c of store.clients || []) add(c, c.address || c.name || '');
  }
  return reduceToRecipients(cands);
}

/**
 * THE number a chip is allowed to show. It is not a parallel calculation — it
 * IS the recipient list, measured. Any surface that counts an audience some
 * other way is a drift waiting to happen.
 */
export function audienceCount(key) {
  return buildAudience(key).recipients.length;
}

// ─────────────── The clock guard ───────────────
// WHAT TIME IS IT, AND SHOULD THIS GO OUT NOW.
//
// The accidental blast went out at 9pm on a Friday to ~200 people and ~20 of
// them answered STOP. The hour was half of what people resented — the same
// words at 10am are an offer, at 9pm they are an intrusion — so the composer
// has always stated the hour inside its arm gate.
//
// IT LIVES HERE NOW BECAUSE THERE ARE TWO SEND SURFACES. The composer fires a
// blast; the Drafts panel fires a run of individually-written replies, which
// on the winter list is twenty-six texts a second apart. That is the same
// buzzing phone at the same hour, and it shipped with no clock guard at all.
// A rule copied into a second file is the shape that cost this app 27 leads on
// 2026-05-15, so it is one function and both surfaces ask it.
//
// A WARNING, NOT A BLOCK, DELIBERATELY. There are legitimate off-hours sends —
// a storm-morning route note at 5am to paying customers is the whole point of
// that template — so this states the risk where it cannot be missed and leaves
// the judgement with the operator.
//
// TAKES THE CLOCK AS AN ARGUMENT so it is pure and testable, and so the caller
// owns the ticking. `new Date()` read inside a $derived has no reactive
// dependency: a composer opened at 19:50 and armed at 21:30 was told "evening
// sends draw more opt-outs" and never heard the 9pm sentence, because the
// value had been frozen since before 9. Callers pass a value that moves.
//
// HOUR AND DAY ARE SEPARATE FACTS about the same send and both are said. The
// branches were once exclusive with Sunday last, so a 9:30pm Sunday blast
// matched the late branch and never heard the word Sunday. Saturday joins it
// only outside 10am-6pm: Saturday at 11am is a perfectly good hour to text
// somebody about snow, and a warning that fires on ordinary sends is a warning
// people learn to click past.
export function sendTimeWarning(now = Date.now()) {
  const d = new Date(now);
  const h = d.getHours();
  const day = d.getDay();               // 0 Sun … 6 Sat
  const clock = d.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
  const dayName = d.toLocaleDateString('en-CA', { weekday: 'long' });
  const bits = [];
  // Worst hour first. 21:00 is the band the accident fell in and it says so:
  // a STOP reply is a carrier-level block that only the customer can lift,
  // which is the actual, permanent cost of a badly-timed send.
  if (h >= 21)      bits.push(`It is ${clock} — the same hour the accidental blast went out. A marketing text this late reads as an intrusion, and late sends are what draw STOP replies. A STOP is a carrier-level block: only the customer can lift it, by texting START.`);
  else if (h < 7)   bits.push(`It is ${clock}. This buzzes phones before people are up.`);
  else if (h >= 20) bits.push(`It is ${clock}. Past 8pm is outside the hours people expect a business text, and it draws more opt-outs than the same message tomorrow morning.`);
  else if (h < 9)   bits.push(`It is ${clock}. Before 9am is early for a marketing text - most people read it later anyway.`);
  if (day === 0)    bits.push('It is Sunday. A weekday morning usually gets a better response and fewer opt-outs.');
  else if (day === 6 && (h < 10 || h >= 18)) bits.push(`It is ${dayName}, outside the hours people treat as a working day - a weekday morning lands better.`);
  return bits.join(' ');
}

// ─────────────── The plan ───────────────
// Pure, inspectable reduction of "who I picked" to "who will be texted".
// runCampaign runs exactly this immediately before sending, so whatever a UI
// renders from planCampaign is the truth about the blast — including
// `confirmText`, which states the exact head count and the exact message and
// is meant to be shown verbatim in a confirmation.
export function planCampaign({ body = '', name = '', audienceKey = null, recipients = [] } = {}) {
  const list = Array.isArray(recipients) ? recipients : [];
  const optedKeys = optedOutPhoneKeys();
  const clientById = new Map(store.clients.map(c => [c.id, c]));
  const leadById = new Map(store.leads.map(l => [l.id, l]));

  const queued = [];
  const skipped = { optedOut: [], duplicate: [], noPhone: [] };
  const seen = new Set();

  for (const r of list) {
    if (!r || r.id == null) continue;
    if (!isSendablePhone(r.phone)) { skipped.noPhone.push(r); continue; }
    const key = phoneKey(r.phone);
    // Record-level opt-out (the row may be a stale snapshot of a card that
    // has since been flagged) OR number-level opt-out from either book.
    const live = r.kind === 'lead' ? leadById.get(r.id) : clientById.get(r.id);
    if (live?.smsOptOut || optedKeys.has(key)) { skipped.optedOut.push(r); continue; }
    if (seen.has(key)) { skipped.duplicate.push(r); continue; }
    seen.add(key);
    queued.push(r);
  }

  const seg = smsSegments(body);
  const unresolved = unresolvedPlaceholders(body);
  const excluded = skipped.optedOut.length + skipped.duplicate.length + skipped.noPhone.length;

  // Numbers a previous blast proved could not reach a phone, and that a human
  // has since flagged (flagUnreachable — never automatic). ADVISORY ONLY: they
  // stay in `queued` and they still get texted. The point is that the fact
  // reaches Sam BEFORE the money is spent rather than after, and that a
  // flagged number he believes he fixed is visibly still flagged.
  const unreachable = queued.filter((r) => {
    const live = r.kind === 'lead' ? leadById.get(r.id) : clientById.get(r.id);
    return !!live?.smsUnreachable;
  });

  const parts = [];
  if (skipped.optedOut.length) parts.push(skipped.optedOut.length + ' opted out');
  if (skipped.duplicate.length) parts.push(skipped.duplicate.length + ' duplicate number' + (skipped.duplicate.length === 1 ? '' : 's'));
  if (skipped.noPhone.length) parts.push(skipped.noPhone.length + ' unusable number' + (skipped.noPhone.length === 1 ? '' : 's'));

  const totalSegments = seg.segments * queued.length;
  const head = queued.length === 1 ? '1 person' : queued.length + ' people';
  const confirmText = [
    'Send “' + (name || 'this campaign') + '” to ' + head + ', one text at a time, from the business line.',
    '',
    'The exact message:',
    String(body || '').trim(),
    '',
    excluded ? 'Excluded automatically: ' + parts.join(', ') + '.' : 'Nobody was excluded.',
    // The MEASURED Canadian all-in rate, not Twilio's $0.0083 sticker — the
    // carrier pass-through roughly doubles it, and quoting the sticker to
    // somebody about to press this understates the bill by half.
    'Cost: about ' + totalSegments + ' SMS segment' + (totalSegments === 1 ? '' : 's') +
      ' — ' + formatSegmentCost(totalSegments) + ' all-in at Canadian carrier rates.',
    ...(unreachable.length
      ? [unreachable.length + ' of these ' + (unreachable.length === 1 ? 'number did' : 'numbers did') +
         ' not reach a phone last time and ' + (unreachable.length === 1 ? 'is' : 'are') +
         ' still flagged. They will be texted anyway.']
      : []),
    'This cannot be undone.'
  ].join('\n');

  return {
    queued,
    skipped,
    excluded,
    unreachable,
    segments: seg.segments,
    totalSegments,
    cost: formatSegmentCost(totalSegments),
    unicode: seg.unicode,
    unresolved,
    oversize: queued.length > MAX_RECIPIENTS_PER_RUN,
    audienceKey,
    confirmText
  };
}

// ─────────────── Run state (module-level so it survives modal close) ───────────────
export const campaignRun = $state({
  active: false,
  campaignId: null,
  name: '',
  total: 0,
  done: 0,
  failed: 0,
  skipped: 0,       // opted out mid-run — counted, never texted
  current: '',      // recipient name currently being sent
  failures: [],     // [{ name, phone, error }]
  // THE BRAKE. CampaignDrill probes for this key by name and sets it true when
  // an operator presses Stop; the loop reads it between sends. It exists
  // because the thing that actually stopped Sam's blast was running out of
  // Twilio credit, and until now the only way to stop a run in flight was to
  // kill the tab — which loses the record of who was already texted, which is
  // precisely how somebody ends up re-blasting a list. Everyone already texted
  // has it and that cannot be taken back; everyone after stays '.', and the
  // resume below sends to exactly those.
  stopRequested: false,
  // Sends where the per-recipient claim could not be checked because the
  // record was not in the local store (a pre-write that failed offline). Not
  // persisted — one number in memory so a surface can say so rather than
  // implying a check that did not happen.
  unverified: 0
});

// ═══════════════════════════════════════════════════════════════════════════
// THE SEND LEASE — the rail that was missing on 2026-08-22
// ═══════════════════════════════════════════════════════════════════════════
// WHAT HAPPENED. runCampaign opened with `if (campaignRun.active) throw`.
// `campaignRun` is a module-local $state object: it lives in ONE BROWSER TAB'S
// MEMORY. Sam's phone held one copy and the sales laptop held another, both
// read false, and both sent the whole list. 229 real customers, a share of
// them texted the same marketing message twice by a business they know.
//
// THE INVERSION, AND IT IS DELIBERATE. Every other guard in this codebase
// FAILS OPEN. The wipe guard commits when it cannot prove a deletion is
// wrong, because refusing takes a cleaner offline mid-shift and a lost write
// is recoverable. THIS GUARD FAILS CLOSED. The asymmetry is not close:
//
//     a customer who never receives the blast  →  one follow-up text
//     a customer who receives it twice         →  trust, and usually a STOP
//
// So every unknown resolves to DO NOT SEND. The lease cannot be read, the
// document cannot be reached, the lease is present but unreadable, the record
// does not line up with its roster — all of them refuse, and all of them say
// which one it was. Nothing here ever guesses and sends.
//
// THE COVENANT. A lease is NOT a scheduler and must never become one. It only
// ever says whether a human who is pressing send right now is the only one
// pressing it. Nothing in this file may acquire a lease on a timer, and
// nothing may send because a lease became free.
//
// WHERE IT LIVES, AND WHY NOT SOMEWHERE CHEAPER. `cwc/data.campaignLease`,
// inside the fat doc — a ~200-byte object on a document whose every write fans
// ~144 KB out to every connected listener. A dedicated tiny doc (`cwc/
// campaignLock`) would cost a fraction of that, and it is the wrong answer:
// firestore.rules `match /cwc/{doc}` grants write on any NEW named document to
// isOwner() only, so the sales guy — role 'sales', the second half of the
// incident — could read the lock and never claim it. He would be unable to
// send at all, which is a worse failure than the one being fixed, and fixing
// it properly needs a rules deploy, which is the one deploy in this repository
// that can take the whole crew offline. cwc/data is already staff-writable for
// exactly the people who send campaigns. The byte cost is paid deliberately
// and it is bounded by the renewal arithmetic below.
//
// THE ARITHMETIC. A maximum run is MAX_RECIPIENTS_PER_RUN = 500 recipients at
// THROTTLE_MS plus the awaited round-trip, about 1.4 s each — roughly twelve
// minutes, and up to ~45 minutes if every send hits the rate-limit backoff. A
// TTL that had to cover a whole run would therefore have to be an hour, and an
// hour-long lock on a crashed tab is a business that cannot send for an hour.
// So the TTL does NOT cover the run: the run RENEWS. TTL is three minutes,
// renewal is attempted every 45 seconds, and the renewal rides along on the
// checkpoint write the runner was making anyway (every 10 sends, ~14 s) so in
// the normal case it costs ZERO extra writes. Three minutes is four missed
// renewals — long enough to ride out a tunnel, short enough that a closed lid
// frees the campaign before Sam has finished making coffee.
export const LEASE_TTL_MS = 3 * 60_000;
export const LEASE_RENEW_MS = 45_000;
const LEASE_FIELD = 'campaignLease';

// This tab's identity for the length of its life. A page reload mints a new
// one on purpose: after a reload this tab is not the thing that was sending,
// and letting it inherit the old claim would let a refresh walk straight past
// a run that is still going on another device.
const DEVICE_TOKEN = 'ld-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);

// Enough for a human to recognise which of their own devices is holding it —
// "Sam (iPhone) is sending this now" is a sentence the second person can act
// on. Never used for identity, only for the sentence.
function deviceLabel() {
  const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'PC';
  return 'this browser';
}

/**
 * Read a lease object off a raw cwc/data document and say what it is, WITHOUT
 * deciding anything. Four answers, and the difference between the last two is
 * the whole safety property:
 *
 *   null          nothing there — free
 *   {live:true}   held, by someone, until `until`
 *   {live:false}  present but expired — free, and reclaimable
 *   {readable:false}  PRESENT AND UNREADABLE — not free. See below.
 *
 * An unreadable lease refuses forever, and that is chosen with eyes open. This
 * field is written by exactly one function in the world (claimSendLease), as a
 * plain object with a numeric `at`, so an unreadable one means the document has
 * been hand-edited or corrupted. Guessing "probably free" there is guessing
 * about whether a real person is mid-blast. Clearing it is a Firestore console
 * edit by the owner — deliberately OUTSIDE the app, because a "break the lock"
 * button inside the app is the original bug with a confirmation on top.
 */
function readLease(raw, now = Date.now()) {
  const cur = raw ? raw[LEASE_FIELD] : undefined;
  if (cur == null) return null;
  if (typeof cur !== 'object' || Array.isArray(cur)) return { readable: false };
  const at = Number(cur.at);
  if (!Number.isFinite(at) || at <= 0) return { readable: false };
  const ttl = Number.isFinite(Number(cur.ttl)) && Number(cur.ttl) > 0 ? Number(cur.ttl) : LEASE_TTL_MS;
  const until = at + ttl;
  return {
    readable: true,
    live: now < until,
    at, ttl, until,
    token: typeof cur.token === 'string' ? cur.token : '',
    by: typeof cur.by === 'string' ? cur.by : '',
    device: typeof cur.device === 'string' ? cur.device : '',
    campaignId: cur.campaignId ?? null,
    mine: typeof cur.token === 'string' && cur.token === DEVICE_TOKEN
  };
}

/** "Sam (iPhone)" — whatever of it we actually know. */
function leaseHolderName(l) {
  const who = (l?.by || '').trim();
  const dev = (l?.device || '').trim();
  if (who && dev) return who + ' (' + dev + ')';
  return who || (dev ? 'Another device (' + dev + ')' : 'Another device');
}

function agoPhrase(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 10) return 'just now';
  if (sec < 90) return sec + ' seconds ago';
  const m = Math.round(sec / 60);
  if (m < 60) return m + ' minute' + (m === 1 ? '' : 's') + ' ago';
  const h = Math.round(m / 60);
  return h + ' hour' + (h === 1 ? '' : 's') + ' ago';
}

/**
 * WHAT THE SECOND PERSON SEES — the read side of the lease, synchronous and
 * side-effect free. CampaignComposer and CampaignDrill both probe for a
 * function with this name and call it inside a `$derived`; it reads `store.raw`
 * ($state) at call time, so the banner tracks the snapshot with no polling and
 * no listener of its own.
 *
 * IT NEVER ACQUIRES ANYTHING. A read that could take a lock would be taken a
 * few times a second by a rendering surface.
 *
 * `status: 'unknown'` is a real answer and it BLOCKS at both call sites: the
 * document has not loaded, or the lease on it cannot be parsed. Reading either
 * as "free" is what texts people twice.
 */
export function readSendLease(now = Date.now()) {
  // No document yet — we cannot prove nobody is sending.
  if (!store.raw) {
    return { status: 'unknown', mine: false, why: 'The account has not finished loading — this device cannot tell whether anyone else is sending.' };
  }
  const l = readLease(store.raw, now);
  if (!l) return { status: 'free', mine: false };
  if (!l.readable) {
    return { status: 'unknown', mine: false, why: 'There is a send lock on this account that this app cannot read. Nobody can send until it is cleared.' };
  }
  if (!l.live) {
    // Expired. Free — and named, so a surface can say whose run died rather
    // than pretending nothing ever happened.
    return {
      status: 'free', mine: false, stale: true,
      holder: leaseHolderName(l), since: l.at, campaignId: l.campaignId
    };
  }
  return {
    status: 'held',
    holder: leaseHolderName(l),
    device: l.device,
    since: l.at,
    campaignId: l.campaignId,
    mine: l.mine,
    expiresAt: l.until
  };
}

/** The sentence the second person reads instead of a bare refusal. */
function heldSentence(l, now = Date.now()) {
  return leaseHolderName(l) + ' started sending ' + agoPhrase(now - l.at) +
    ' and is still going. Nothing was sent from this device. Wait for that run to finish, then reopen this campaign — anyone it missed can be sent to from the record itself.';
}

/**
 * TAKE THE CLAIM, IN A TRANSACTION. Two devices reading "free" in the same
 * instant is the entire bug, and a read-then-write cannot fix a race: both
 * reads answer "free" before either write lands. tx.get + tx.set inside
 * runTransaction is the only shape where the second one loses.
 *
 * Returns { ok: true, lease } — or throws. Every throw is a refusal to send.
 */
async function claimSendLease(campaignId, name) {
  const mine = () => ({
    token: DEVICE_TOKEN,
    by: viewerName() || 'Someone',
    device: deviceLabel(),
    at: Date.now(),
    ttl: LEASE_TTL_MS,
    campaignId,
    name: String(name || '').slice(0, 60)
  });

  let res;
  try {
    res = await decideData((raw) => {
      const now = Date.now();
      const cur = readLease(raw, now);
      if (cur && !cur.readable) {
        throw refuseWrite(
          'There is a send lock on this account that this app cannot read, so it cannot prove nobody else is sending. Nothing was sent.',
          { leaseUnreadable: true }
        );
      }
      if (cur && cur.live && !cur.mine) {
        throw refuseWrite(heldSentence(cur, now), { leaseHeld: true, holder: leaseHolderName(cur), since: cur.at });
      }
      // Free, expired, or already ours (a resume from the same tab). Taking an
      // EXPIRED claim is the point of a TTL — a closed lid must not lock a
      // campaign forever — and it is safe because the per-recipient claim below
      // does not trust this lease to be the only thing standing between a
      // customer and a second text.
      const lease = mine();
      return { patch: { [LEASE_FIELD]: lease }, value: lease };
    });
  } catch (e) {
    if (isRefusal(e)) throw e;
    // The write itself failed — offline, rules, a transaction that never
    // committed. We do not know whether anyone else is sending. FAIL CLOSED.
    throw new Error(
      'Could not confirm that nobody else is sending — the send lock could not be saved (' +
      String(e?.message || e).slice(0, 120) + '). Nothing was sent.'
    );
  }

  // DEMO: the builder never ran, nothing was read, nothing was written. No
  // real customer can be reached from the sandbox, so a local lease is the
  // honest object — but it must be MINTED here rather than inferred from an
  // empty answer, which is the trap decideDataPatchTx's `ran` flag exists for.
  if (!res.ran) return { ok: true, lease: mine(), demo: true };
  return { ok: true, lease: res.value || mine() };
}

/**
 * RENEW WHILE SENDING, so a slow legitimate run is never killed by its own
 * lease — and, just as important, so a run learns that it LOST the lease.
 *
 * Three answers, and the runner treats them differently:
 *   'ok'      still ours, clock pushed forward
 *   'lost'    somebody else holds it now (our TTL lapsed and they reclaimed).
 *             The run STOPS. Two senders on one list is the incident.
 *   'unknown' the write failed. Not proof of anything — a tunnel looks like
 *             this. The runner keeps going only until the last KNOWN-GOOD
 *             lease would have expired, then halts.
 */
async function renewSendLease(campaignId, name) {
  let res;
  try {
    res = await decideData((raw) => {
      const now = Date.now();
      const cur = readLease(raw, now);
      if (!cur || !cur.readable || !cur.mine || !cur.live) {
        throw refuseWrite('The send lock is no longer held by this device.', { leaseLost: true });
      }
      const lease = {
        token: DEVICE_TOKEN,
        by: viewerName() || 'Someone',
        device: deviceLabel(),
        at: now,
        ttl: LEASE_TTL_MS,
        campaignId,
        name: String(name || '').slice(0, 60)
      };
      return { patch: { [LEASE_FIELD]: lease }, value: lease };
    });
  } catch (e) {
    if (isRefusal(e) && e.leaseLost) return { state: 'lost' };
    return { state: 'unknown', error: String(e?.message || e) };
  }
  if (!res.ran) return { state: 'ok', until: Date.now() + LEASE_TTL_MS };   // DEMO
  return { state: 'ok', until: (Number(res.value?.at) || Date.now()) + LEASE_TTL_MS };
}

/**
 * Hand it back the moment the run ends. Never throws: the texts are already
 * gone by the time this is called, and a rejection here would reach the
 * composer as "Campaign failed" and invite a re-blast of a list that just
 * received the message. A release that fails simply leaves the lease to expire
 * on its TTL, which is what the TTL is for.
 */
async function releaseSendLease() {
  try {
    await decideData((raw) => {
      const cur = readLease(raw, Date.now());
      // Only ever release OUR OWN claim. Releasing a lease that has already
      // been reclaimed by another device would unlock a run that is in flight.
      if (!cur || !cur.readable || !cur.mine) return null;
      return { patch: { [LEASE_FIELD]: null }, value: true };
    });
  } catch (e) {
    console.warn('[campaigns] could not release the send lease (it will expire on its own)', e);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// LEFT THE BUILDING — the per-recipient claim, and the one that saves you
// ═══════════════════════════════════════════════════════════════════════════
// A lease can expire. A clock can skew. A device can wake up from a network
// partition still believing it holds something. So the guarantee cannot rest
// on the lease — before recipient N is texted, the run establishes that
// recipient N has not already been texted THIS campaign, from the record
// itself, index by index.
//
// THE DISTINCTION THAT DECIDES IT, and it is not obvious:
//
//   s  Twilio ACCEPTED it — it left the building, we are waiting on a receipt
//   d  a handset acknowledged it — it left the building and arrived
//   u  the carrier could not deliver it — IT STILL LEFT THE BUILDING. The
//      message went out, it was paid for, and an 'undelivered' after a queue
//      timeout can still land later.
//
//   f  Twilio REFUSED it — nothing left, no message id exists
//   o  skipped for an opt-out — nothing left
//   .  never attempted — nothing left
//
// RESENDING A `u` IS A DOUBLE SEND. It is the tempting mistake, because 'u'
// reads like a failure and a failure looks like something to retry — but the
// customer may yet get both. Resending an `f` is the CORRECT fix and is
// exactly what Sam needed today: an out-of-credit run refuses every send after
// the money runs out, and none of those ever reached the wire.
//
// (This is deliberately NOT the same set as TEXTED_OUTCOMES up in the cooldown
// rail, which counts only s and d. That set answers a different question —
// "was this person bothered by a blast recently" — and somebody the carrier
// could not reach was not bothered. Here the question is "would sending again
// be a second copy of THIS message", and for a 'u' it would be.)
//
// The three characters are written as literals, not read off `OUTCOME` — that
// object is declared further down the file, and a module-level Set built from
// it here would touch it inside its temporal dead zone and throw on import.
// campaign-lock.test.mjs asserts this set against OUTCOME so the two cannot
// drift apart in silence.
const LEFT_THE_BUILDING = Object.freeze(new Set(['s', 'u', 'd']));

/** True when this outcome character means a message reached the wire, and
 *  therefore that sending again would be a second copy. */
export function outcomeLeft(ch) {
  return LEFT_THE_BUILDING.has(ch);
}

/**
 * MAY WE TEXT ROSTER SLOT `i` OF THIS CAMPAIGN? Asked immediately before every
 * single send, answered from the live record rather than from this run's
 * memory — which is the point. The record is kept current by the runner's own
 * checkpoints AND by any other device's checkpoints arriving on the same
 * snapshot, so a second run that got in first is visible here within seconds.
 *
 * Four answers:
 *   'free'        nothing has left for this person — send
 *   'taken'       s / u / d — it already left. NEVER send. Carries the
 *                 character so the runner can adopt it rather than overwrite
 *                 a delivery with a fresh 's'.
 *   'misaligned'  the record's roster and this run's roster are not the same
 *                 list. Every index answer would be a guess. The run STOPS.
 *   'unverified'  there is no recorded outcome to check against — a record
 *                 whose pre-write never landed, or a draft that has never run.
 *                 Nothing can have left under a record that does not exist, so
 *                 this permits the send and is COUNTED (campaignRun.unverified)
 *                 rather than quietly treated as a check that happened.
 *
 * `trusted` is whether this run's own record is known to be on the document.
 * Without it, a stale record under the same id (an old blast re-sent from
 * History with a different audience) would read as misaligned and halt a
 * perfectly good run at recipient one.
 */
function claimRecipient(campaignId, queued, i, { trusted = true } = {}) {
  const rec = (store.campaigns || []).find(c => c && c.id === campaignId);
  if (!rec) return { state: 'unverified', detail: 'no record on this device' };
  const outcomes = typeof rec.results?.outcomes === 'string' ? rec.results.outcomes : '';
  // No outcome string at all: a draft, or a record that has never sent. There
  // is nothing recorded that could constitute a first send.
  if (!outcomes) return { state: 'unverified', detail: 'record carries no outcomes' };
  const refs = Array.isArray(rec.recipientRefs) ? rec.recipientRefs : [];
  if (refs.length !== queued.length || outcomes.length !== refs.length) {
    return trusted
      ? { state: 'misaligned', detail: refs.length + ' on the record, ' + queued.length + ' in this run, ' + outcomes.length + ' outcomes' }
      : { state: 'unverified', detail: 'a different roster is under this id and our own record never saved' };
  }
  const ref = refs[i];
  const r = queued[i];
  const sameKind = (ref?.kind === 'lead') === (r?.kind === 'lead');
  if (!ref || ref.id !== r?.id || !sameKind) {
    return trusted
      ? { state: 'misaligned', detail: 'slot ' + (i + 1) + ' names a different person than this run does' }
      : { state: 'unverified', detail: 'slot ' + (i + 1) + ' names a different person and our own record never saved' };
  }
  const ch = outcomes[i];
  if (outcomeLeft(ch)) return { state: 'taken', ch };
  return { state: 'free', ch };
}

// Twilio rejects sends to numbers that texted STOP with error 21610.
// When we see that, flag the client so every future audience skips them.
//
// THE ERROR NOW CARRIES ITS OWN NAME. sendSMS attaches `code` (the kind
// vocabulary) and `twilioCode` (the numeric receipt) to what it throws, so
// the first two tests read the fact instead of grepping a sentence. The
// regex stays as the third rung: an older queued failure, a rethrow from
// somewhere that has not been converted, and the offline path all still
// arrive here as prose.
function looksLikeOptOut(err) {
  if (err?.code === 'optout' || err?.twilioCode === 21610) return true;
  return /21610|blacklist|unsubscrib|opt[ -]?out/i.test(String(err?.message || err || ''));
}

// Twilio queues rather than rejects most bursts, but 429 / 20429 / 31206 all
// mean "you are going too fast". Back off for the rest of the run.
function looksRateLimited(err) {
  if (err?.code === 'service' && [20429, 31206].includes(Number(err?.twilioCode))) return true;
  if (Number(err?.status) === 429) return true;
  return /\b(429|20429|31206)\b|rate limit|too many requests/i.test(String(err?.message || err || ''));
}

// Flag opt-out on EVERY record holding this number, in both books, in one
// transaction. A STOP is about the phone, not the card it happens to sit on.
async function flagOptOut({ id = null, kind = 'client', phone = '' } = {}) {
  const key = phoneKey(phone);
  if (id == null && !key) return;
  const hit = (rec) => {
    if (!rec || rec.smsOptOut) return false;
    if (key && phoneKey(rec.phone) === key) return true;
    return false;
  };
  // Cheap local pre-check: when the same number appears on two cards, the
  // first 21610 flags both, and the second one has nothing left to write.
  // Skip the transaction rather than burning a no-op write on the fat doc.
  const needsWork =
    store.clients.some(c => hit(c) || (kind !== 'lead' && c.id === id && !c.smsOptOut)) ||
    store.leads.some(l => hit(l) || (kind === 'lead' && l.id === id && !l.smsOptOut));
  if (!needsWork) return;
  try {
    await patchData((raw) => {
      const patch = {};
      const clients = Array.isArray(raw.clients) ? raw.clients : [];
      const leads = Array.isArray(raw.leads) ? raw.leads : [];
      const matchClient = (c) => hit(c) || (kind !== 'lead' && c.id === id && !c.smsOptOut);
      const matchLead = (l) => hit(l) || (kind === 'lead' && l.id === id && !l.smsOptOut);
      if (clients.some(matchClient)) {
        patch.clients = clients.map(c => matchClient(c) ? { ...c, smsOptOut: true } : c);
      }
      if (leads.some(matchLead)) {
        patch.leads = leads.map(l => matchLead(l) ? { ...l, smsOptOut: true } : l);
      }
      return patch;
    });
  } catch (e) {
    console.warn('[campaigns] failed to flag opt-out for', kind, id, phone, e);
  }
}

// ─────────────── Persistence ───────────────
function newCampaignId() {
  return 'cmp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
}

// Compact roster encoding. `kind` is written ONLY for leads; CampaignDrill
// reads it as `ref.kind === 'lead'`, so an absent key reads back identically
// to the explicit 'client' this used to store — at about half the bytes.
function toRefs(recipients) {
  const out = [];
  for (const r of recipients || []) {
    if (!r || r.id == null) continue;
    out.push(r.kind === 'lead' ? { id: r.id, kind: 'lead' } : { id: r.id });
  }
  return out;
}

// THE ONE WRITE PATH for a campaign record, and now the one place three
// writers are reconciled. The runner checkpoints from memory every ten sends
// while the server is already folding delivery receipts onto the first ten, so
// a plain overwrite here would stamp confirmed deliveries back down to "sent"
// roughly every ten seconds for the length of a blast. reconcileCampaignRecord
// merges up the outcome ladder instead; the builder runs inside patchData's
// transaction against fresh server state, so what it merges against is what
// the document actually holds and not a stale local snapshot.
//
// The sid sweep rides along on the same write — see THE SID STRIP. It costs
// nothing extra because this array was being rewritten anyway.
async function saveCampaignRecord(record) {
  await patchData((raw) => {
    const existing = Array.isArray(raw.campaigns) ? raw.campaigns : [];
    const prior = existing.find(c => c && c.id === record.id) || null;
    const merged = reconcileCampaignRecord(record, prior);
    const others = existing.filter(c => c.id !== record.id);
    const next = sweepCampaignSids([merged, ...others].slice(0, MAX_CAMPAIGNS));
    return { campaigns: next };
  });
}

export async function saveDraft({ id = null, name, body, audienceKey, recipients = [] }) {
  const record = {
    id: id || newCampaignId(),
    name: name || 'Untitled campaign',
    body,
    audienceKey,
    audienceLabel: audienceLabel(audienceKey),
    status: 'draft',
    createdAt: new Date().toISOString(),
    createdBy: viewerName(),
    recipientRefs: toRefs(recipients),
    results: null
  };
  await saveCampaignRecord(record);
  return record.id;
}

export async function deleteCampaign(id) {
  await patchData((raw) => ({
    campaigns: (Array.isArray(raw.campaigns) ? raw.campaigns : []).filter(c => c.id !== id)
  }));
}

// ─────────────── Retention — a REPORT, never an action ───────────────
// The campaigns array is capped at MAX_CAMPAIGNS records, so it cannot run
// away — but forty blasts at a few KB each is still the largest single tenant
// of a 1 MiB document whose overflow takes every write in the app down at
// once. This is the instrument for deciding what to let go of.
//
// IT DELETES NOTHING, and nothing here runs on a timer. It reads the history,
// prices each record, and states what could go and exactly what would be lost
// with it. Acting on it is deleteCampaign(id), pressed by a human who has
// read the reason. That is deliberate: this is business history, not cache,
// and the owner is the only one who gets to decide it has stopped mattering.

const DAY_MS = 86_400_000;

export const RETENTION_POLICY = Object.freeze({
  // A blast's roster earns its bytes while attribution is live: the drill
  // credits jobs booked AFTER sentAt to the campaign that preceded them. Past
  // this, nobody opens "who exactly got the October text" — they read the
  // counts. So the roster, not the record, is what goes stale first.
  rosterStaleDays: 90,
  // A draft nobody sent in two months is a note-to-self, not history.
  draftStaleDays: 60,
  // How many records the array holds before the oldest rolls off on the next
  // send. Reaching this is not a problem to solve — it is the cap working.
  maxRecords: MAX_CAMPAIGNS
});

// UTF-8, not String.length: campaign bodies carry —, · and ’, and every one of
// those is two or three bytes on the wire. Same method store.svelte.js uses to
// measure the whole document, so the two numbers are comparable.
const _textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
function utf8Bytes(s) {
  const str = String(s ?? '');
  if (_textEncoder) return _textEncoder.encode(str).length;
  let n = 0;
  for (const ch of str) {
    const c = ch.codePointAt(0);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

// Serialized size of one record. An estimate of what it costs in the document,
// the same way the doc-size probe estimates the whole thing — read it as "how
// big is this", never as a number to do exact arithmetic against.
export function campaignRecordBytes(record) {
  try { return utf8Bytes(JSON.stringify(record ?? null)); }
  catch { return 0; }
}

// The roster-shaped part of a record: everything that scales with head count.
// Includes `recipientIds` and `failedPhones` because records written before
// this module stopped writing them still carry both, and on an old blast they
// are the single biggest thing there is to reclaim.
function rosterBytesOf(rec) {
  const parts = {};
  if (rec?.recipientRefs) parts.recipientRefs = rec.recipientRefs;
  if (rec?.recipientIds) parts.recipientIds = rec.recipientIds;
  const r = rec?.results;
  if (r && typeof r === 'object') {
    const sub = {};
    if (r.outcomes) sub.outcomes = r.outcomes;
    if (r.failures) sub.failures = r.failures;
    if (r.failedPhones) sub.failedPhones = r.failedPhones;
    if (Object.keys(sub).length) parts.results = sub;
  }
  if (!Object.keys(parts).length) return 0;
  return Math.max(0, campaignRecordBytes(parts) - 2); // less the enclosing {}
}

function ageDaysOf(rec, nowMs) {
  const iso = rec?.sentAt || rec?.createdAt || '';
  const t = iso ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((nowMs - t) / DAY_MS));
}

function kb(bytes) { return Math.round(bytes / 102.4) / 10; }

/**
 * What in the campaign history could go, and what it would cost to lose it.
 *
 * Returns `{ count, totalBytes, docShare, reclaimable, rows, summary }` where
 * each row is one record carrying a `verdict`:
 *
 *   'keep' — leave it alone; `why` says what it is still doing.
 *   'slim' — the blast is past the attribution window. Its roster could go
 *            (deleteCampaign + re-save without recipientRefs/outcomes), but
 *            the record itself is worth keeping.
 *   'drop' — a stale draft that was never sent. Nothing points at it.
 *
 * An interrupted run ('sending') is NEVER prunable at any age: its roster and
 * outcome string are precisely what make the drill's "Retry + finish" button
 * able to text the people the run never reached.
 *
 * @param {object} [opts]
 * @param {object[]} [opts.records] Records to price. Defaults to live history.
 * @param {number}   [opts.now]     Clock override, for tests.
 */
export function campaignRetentionReport({ records = null, now = Date.now() } = {}) {
  const list = Array.isArray(records) ? records : (store.campaigns || []);
  const rows = [];

  for (const rec of list) {
    if (!rec || rec.id == null) continue;
    const bytes = campaignRecordBytes(rec);
    const rosterBytes = rosterBytesOf(rec);
    const age = ageDaysOf(rec, now);
    const status = String(rec.status || '');
    const aged = age == null ? 'undated' : age + ' day' + (age === 1 ? '' : 's') + ' old';

    let verdict = 'keep';
    let reclaimable = 0;
    let why = '';
    let cost = '';

    if (status === 'sending') {
      // Held regardless of age — see the note above.
      why = 'Interrupted run, ' + aged + '. The roster and its outcome string are what let "Retry + finish" reach the people this run never got to.';
      cost = 'Nothing here can go without losing the list of who was never texted.';
    } else if (status === 'draft') {
      if (age != null && age >= RETENTION_POLICY.draftStaleDays) {
        verdict = 'drop';
        reclaimable = bytes;
        why = 'Draft, never sent, ' + aged + '.';
        cost = 'Deleting loses the saved message and the hand-picked list. Nothing else in the app points at a draft.';
      } else {
        why = 'Draft, ' + aged + ' — inside the ' + RETENTION_POLICY.draftStaleDays + '-day window.';
        cost = '';
      }
    } else if (age != null && age >= RETENTION_POLICY.rosterStaleDays && rosterBytes > 0) {
      verdict = 'slim';
      reclaimable = rosterBytes;
      why = 'Sent ' + aged + ' — past the ' + RETENTION_POLICY.rosterStaleDays + '-day attribution window.';
      cost = 'Dropping the roster keeps the message, the audience, the sent/failed counts and both dates. It loses the per-person list, the replied/booked/failed states and the "booked since blast" figure for THIS blast only.';
    } else if (age != null && age >= RETENTION_POLICY.rosterStaleDays) {
      why = 'Sent ' + aged + ' — already carrying no roster.';
    } else {
      why = 'Sent ' + aged + ' — attribution still live; jobs booked from now on are credited to it.';
    }

    rows.push({
      id: rec.id,
      name: rec.name || 'Untitled campaign',
      status: status || 'sent',
      when: rec.sentAt || rec.createdAt || '',
      ageDays: age,
      recipients: Array.isArray(rec.recipientRefs) ? rec.recipientRefs.length
        : (Array.isArray(rec.recipientIds) ? rec.recipientIds.length : 0),
      bytes,
      rosterBytes,
      verdict,
      reclaimable,
      why,
      cost
    });
  }

  // Biggest win first — the point of the list is where to start.
  rows.sort((a, b) => b.reclaimable - a.reclaimable || b.bytes - a.bytes);

  const totalBytes = rows.reduce((n, r) => n + r.bytes, 0);
  const dropBytes = rows.reduce((n, r) => n + (r.verdict === 'drop' ? r.reclaimable : 0), 0);
  const slimBytes = rows.reduce((n, r) => n + (r.verdict === 'slim' ? r.reclaimable : 0), 0);
  const summary = [];
  summary.push(
    rows.length + ' campaign record' + (rows.length === 1 ? '' : 's') + ' · ' + kb(totalBytes) + ' KB.'
  );
  if (rows.length >= RETENTION_POLICY.maxRecords) {
    summary.push('History is at its ' + RETENTION_POLICY.maxRecords + '-record cap: the oldest blast rolls off on the next send. That is the cap working, not a fault.');
  }
  if (dropBytes) {
    const n = rows.filter(r => r.verdict === 'drop').length;
    summary.push(n + ' stale draft' + (n === 1 ? '' : 's') + ' never sent — ' + kb(dropBytes) + ' KB, safe to delete outright.');
  }
  if (slimBytes) {
    const n = rows.filter(r => r.verdict === 'slim').length;
    summary.push(n + ' blast' + (n === 1 ? '' : 's') + ' past the attribution window still carrying a full roster — ' + kb(slimBytes) + ' KB, reclaimable only by giving up the per-person view of those blasts.');
  }
  if (!dropBytes && !slimBytes) {
    summary.push('Nothing is prunable: every record is either recent, interrupted, or already slim.');
  }
  summary.push('Nothing here happens on its own. Deleting a record is deleteCampaign(id), pressed by hand.');

  return {
    count: rows.length,
    totalBytes,
    docShare: null,
    limitShare: null,
    reclaimable: { drop: dropBytes, slim: slimBytes, total: dropBytes + slimBytes },
    policy: RETENTION_POLICY,
    rows,
    summary
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE OUTCOME ALPHABET
// ═══════════════════════════════════════════════════════════════════════════
// One character per queued recipient in `results.outcomes`, index-aligned to
// recipientRefs. Six characters, and each one is a DIFFERENT FACT:
//
//   .  never attempted     the run stopped before this person's turn
//   o  skipped             opted out by the time the run reached them
//   f  failed at send      Twilio REFUSED it — no message id exists
//   s  accepted            Twilio took it. Nothing yet says a phone got it.
//   u  did not reach       accepted, then the carrier could not deliver
//   d  delivered           a handset acknowledged it
//
// `f` and `u` are both failures and they are NOT the same failure. `f` is our
// side: a malformed number, a 21610, an outage — nothing left the building.
// `u` is the carrier's side: the message went out and there was nothing on the
// other end. Only `u` proves the NUMBER is the problem, which is why it is the
// one that becomes a lead (see THE UNREACHABLE below).
//
// `s` is an unfinished sentence, not a result. It is what every send starts as
// and what a send stays as until a receipt arrives — or forever, if Twilio
// never sends one. Reading `s` as "arrived" is the exact lie this whole
// delivery loop exists to end.
//
// ─── PRECEDENCE ───
// Delivery receipts arrive OUT OF ORDER and Twilio RETRIES them, so "apply the
// latest one" is wrong: a retried `sent` landing after `delivered` would walk
// a confirmed arrival backwards. Every write therefore goes through ONE
// monotone rank and only ever moves UP it:
//
//        .  <  o = f  <  s  <  u  <  d
//        0     1   1     2     3     4
//
// Which makes the four cases that actually happen fall out with no special
// casing at all:
//   · a late `sent` after `delivered`      2 > 4 is false — ignored
//   · a duplicate `delivered`              4 > 4 is false — ignored (idempotent)
//   · `undelivered` after `delivered`      3 > 4 is false — ignored
//   · `delivered` after `undelivered`      4 > 3 is true  — upgraded, and
//     correctly so: a number that DID arrive is not a dead number, and the
//     operator must not be sent chasing it.
//
// The same rank is what makes the runner's own checkpoints safe. A blast
// writes the record every ten sends while receipts are already landing on the
// first ten; without the rank, checkpoint #2 would rebuild `outcomes` from the
// runner's in-memory array — which knows nothing about receipts — and stamp a
// confirmed `d` back down to `s`. See reconcileCampaignRecord.
//
// The server enforces the SAME table in functions/index.js
// (outcomeMergeRank / RECEIPT_WRITABLE) because a Cloud Function cannot import
// a runes module. Two copies of one rule is the shape that caused the
// 2026-05-15 lead wipe, so campaign-delivery.test.mjs reads BOTH files off
// disk and fails if the two tables ever disagree.

export const OUTCOME = Object.freeze({
  PENDING:     '.',
  SKIPPED:     'o',
  FAILED:      'f',
  SENT:        's',
  UNDELIVERED: 'u',
  DELIVERED:   'd'
});

const OUTCOME_RANK = Object.freeze({
  '.': 0,
  'o': 1,
  'f': 1,
  's': 2,
  'u': 3,
  'd': 4
});

/** Where a character sits on the monotone ladder. Unknown reads as 0. */
export function outcomeRank(ch) {
  return OUTCOME_RANK[ch] ?? 0;
}

// The only slots a delivery receipt may touch. A receipt addresses a slot by
// MESSAGE ID, and a message id exists only where a send succeeded — so `.`,
// `o` and `f` are structurally unreachable from a receipt. Enforcing it
// anyway is the difference between "cannot happen" and "cannot happen, and if
// the read shape is ever wrong we refuse instead of overwriting an opt-out
// with a delivery confirmation".
export const RECEIPT_WRITABLE = Object.freeze(['s', 'u', 'd']);

const OUTCOME_META = Object.freeze({
  '.': { key: 'pending',     label: 'Never reached',   attempted: false, reached: false, lost: false, awaiting: false },
  'o': { key: 'skipped',     label: 'Skipped',         attempted: false, reached: false, lost: false, awaiting: false },
  'f': { key: 'failed',      label: 'Failed to send',  attempted: true,  reached: false, lost: true,  awaiting: false },
  's': { key: 'sent',        label: 'Sent',            attempted: true,  reached: false, lost: false, awaiting: true  },
  'u': { key: 'undelivered', label: 'Did not arrive',  attempted: true,  reached: false, lost: true,  awaiting: false },
  'd': { key: 'delivered',   label: 'Delivered',       attempted: true,  reached: true,  lost: false, awaiting: false }
});

const OUTCOME_UNKNOWN = Object.freeze({
  key: 'unknown', label: '', attempted: false, reached: false, lost: false, awaiting: false
});

/**
 * What one outcome character means, in the four questions a surface asks:
 * did we try (`attempted`), did it land (`reached`), is this person now
 * unreachable (`lost`), and are we still waiting to find out (`awaiting`).
 *
 * Any reader that branches on the raw character is a reader that breaks the
 * next time the alphabet grows — which has now happened once.
 */
export function outcomeMeta(ch) {
  return OUTCOME_META[ch] || OUTCOME_UNKNOWN;
}

/** Tally an outcome string. `accepted` is every send Twilio took, whatever
 *  happened afterwards — which is what `results.sent` has always meant. */
export function countOutcomes(outcomes) {
  const s = String(outcomes || '');
  const n = { pending: 0, skipped: 0, failed: 0, sent: 0, undelivered: 0, delivered: 0 };
  for (const ch of s) {
    const m = outcomeMeta(ch);
    if (m.key in n) n[m.key]++;
  }
  return {
    ...n,
    accepted: n.sent + n.undelivered + n.delivered,
    lost: n.failed + n.undelivered,
    awaiting: n.sent
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE SID STRIP — a routing table, priced as one
// ═══════════════════════════════════════════════════════════════════════════
// A Twilio message id is 34 characters: a two-letter prefix ("SM") and a
// 32-character hex body. Only the BODY is stored, and only the body is needed:
// 32 hex characters is 128 bits of identifier, so the prefix distinguishes
// nothing. Nothing ever reconstructs a full sid from this strip — the server
// matches by stripping the prefix off the INCOMING sid, never the other way.
//
// ─── THE ARITHMETIC, honestly ───
// Sam's book is 181 clients. One blast, three ways to store its message ids:
//
//   an array of full sids   181 × ("SM"+32 chars + 2 quotes + 1 comma = 37)
//                           = 6,697 B   ≈ 6.5 KB per campaign
//   a packed 32-wide string 181 × 32 + key + quotes
//                           = 5,802 B   ≈ 5.7 KB per campaign   ← chosen
//   base64 of the raw bytes 181 × 22 = 3,982 B ≈ 3.9 KB
//
// At MAX_CAMPAIGNS = 40 records held forever, those are 262 KB, 227 KB and
// 156 KB — i.e. 25%, 22% and 15% of a 1 MiB document that is already carrying
// ~144 KB of business records. ALL THREE ARE REFUSED. The document fails as a
// cliff, every write in the app dies at once, and spending a fifth of the
// ceiling on dead identifiers to buy nothing is not a trade.
//
// The packed string is chosen over base64 not for bytes but because it is the
// same SHAPE the roster already uses: one fixed-width strip, index-aligned to
// recipientRefs, exactly like results.outcomes at one byte a head. A reader
// that understands one understands the other, and there is no encode/decode
// step to get wrong on either side of the wire.
//
// ─── WHY NEITHER COMPACTION IS THE ANSWER ───
// Because the real answer is that a sid IS NOT HISTORY. Its entire job is to
// route a receipt to a row. Once receipts can no longer arrive it is a dead
// identifier, and nothing in this app — not the drill, not retention, not
// attribution — ever looks a campaign up by sid. So it is retained only while
// it can still do work, and swept after:
//
//   · Twilio's `validity_period` maxes out at FOUR HOURS, so no message can
//     still be in flight after that.
//   · Carrier delivery receipts land in seconds, with a documented tail of a
//     couple of hours on a congested carrier.
//   · 24 hours is six times the longest possible in-flight window, and it
//     covers the case that actually matters: a blast sent at 5pm and read the
//     next morning still has every receipt.
//
// ─── WHAT IT COSTS AFTER THE SWEEP ───
// Steady state is ONE campaign carrying a strip — 5.7 KB, 0.5% of the ceiling.
// A heavy day (three blasts and two retries) is five — 29 KB, 2.8%.
// And the bound is PROVEN rather than hoped for: MAX_SID_CAMPAIGNS caps how
// many records may carry a strip at all, so the absolute worst case is
// 6 × MAX_RECIPIENTS_PER_RUN × 32 = 96 KB, or 9.2% of 1 MiB, reachable only by
// sending 3,000 texts inside 24 hours at one per second.
//
// ─── THE SWEEP COSTS NO WRITES ───
// It runs inside saveCampaignRecord's patch builder, which already rewrites
// the whole campaigns array on every draft save, checkpoint, send and receipt
// fold. Expired strips fall off the next time anything touches the array;
// there is no timer, no cron, and nothing that fires on its own.

export const SID_BODY_LEN = 32;
export const SID_RETENTION_HOURS = 24;
export const MAX_SID_CAMPAIGNS = 6;

const SID_EMPTY = '-'.repeat(SID_BODY_LEN);
const SID_BODY_RE = /^[0-9a-f]{32}$/;

/** The 32-hex body of a Twilio message id, or '' for anything that is not one. */
export function sidBody(sid) {
  const s = String(sid || '').trim().toLowerCase();
  if (s.length < SID_BODY_LEN) return '';
  const body = s.slice(-SID_BODY_LEN);
  return SID_BODY_RE.test(body) ? body : '';
}

/** The sid body at roster index `i`, or '' when that slot never had one. */
export function sidAt(packed, i) {
  if (typeof packed !== 'string' || !(i >= 0)) return '';
  const body = packed.slice(i * SID_BODY_LEN, (i + 1) * SID_BODY_LEN);
  return SID_BODY_RE.test(body) ? body : '';
}

/** Fixed-width pack of a sparse per-index list. '' when nothing has a sid —
 *  an all-fill strip is 5.7 KB of nothing, so it is simply not written. */
export function packSids(bodies, length) {
  const n = Math.max(0, Number(length) || 0);
  let any = false;
  let out = '';
  for (let i = 0; i < n; i++) {
    const b = sidBody(bodies?.[i]);
    if (b) { any = true; out += b; } else out += SID_EMPTY;
  }
  return any ? out : '';
}

// Slot-by-slot union of two strips. Neither side is authoritative: the runner
// learns a sid at send time, the server never learns one at all, and a
// checkpoint written from memory can be missing a slot the previous write had.
// `a` (the incoming write) wins a genuine tie.
function mergeSidStrips(a, b, length) {
  const A = typeof a === 'string' ? a : '';
  const B = typeof b === 'string' ? b : '';
  if (!A) return B ? B.slice(0, length * SID_BODY_LEN) : '';
  if (!B) return A;
  const bodies = [];
  for (let i = 0; i < length; i++) bodies.push(sidAt(A, i) || sidAt(B, i));
  return packSids(bodies, length);
}

const SID_RETENTION_MS = SID_RETENTION_HOURS * 3_600_000;

/**
 * Drop `results.sids` from every record that can no longer receive a receipt,
 * and from every record past the strip cap. Returns a NEW array; records that
 * change are new objects, records that do not are the originals untouched.
 *
 * Everything else on a swept record is left exactly as it was — the roster,
 * the outcome string, the counts, and `undeliveredCodes`, which is a hundred
 * bytes of the most actionable data a blast produces and is not roster-shaped.
 */
export function sweepCampaignSids(records, now = Date.now()) {
  const list = Array.isArray(records) ? records : [];
  let kept = 0;
  return list.map((rec) => {
    const sids = rec?.results?.sids;
    if (typeof sids !== 'string' || !sids) return rec;
    const t = new Date(rec.sentAt || rec.createdAt || 0).getTime();
    const live = Number.isFinite(t) && (now - t) < SID_RETENTION_MS;
    if (live && kept < MAX_SID_CAMPAIGNS) { kept++; return rec; }
    const results = { ...rec.results };
    delete results.sids;
    return { ...rec, results };
  });
}

// ─── Folding a write onto what is already on disk ───
// Called with the record about to be written and whatever the document is
// already holding under the same id. It exists because THREE writers now share
// one record — the runner's checkpoints, the runner's final write, and the
// server's receipt fold — and the runner is the only one of the three that
// does not know about the other two.
export function reconcileCampaignRecord(incoming, existing) {
  const inc = incoming?.results;
  if (!inc || typeof inc.outcomes !== 'string' || !inc.outcomes.length) return incoming;
  const prev = existing?.results;
  const n = inc.outcomes.length;

  let outcomes = inc.outcomes;
  let sids = typeof inc.sids === 'string' ? inc.sids : '';
  let codes = (inc.undeliveredCodes && typeof inc.undeliveredCodes === 'object')
    ? { ...inc.undeliveredCodes } : null;

  // A length mismatch means the two are not the same roster — a retry that
  // reused an id, a hand-edited record. Merging index-by-index there would
  // attribute one person's delivery to another, so the incoming write stands
  // alone rather than guessing.
  if (prev && typeof prev.outcomes === 'string' && prev.outcomes.length === n) {
    let merged = '';
    for (let i = 0; i < n; i++) {
      const a = inc.outcomes[i];
      const b = prev.outcomes[i];
      merged += outcomeRank(b) > outcomeRank(a) ? b : a;
    }
    outcomes = merged;
    sids = mergeSidStrips(sids, prev.sids, n);
    if (prev.undeliveredCodes && typeof prev.undeliveredCodes === 'object') {
      codes = { ...prev.undeliveredCodes, ...(codes || {}) };
    }
  }

  // A code belongs to a slot that is still undelivered. If a later `delivered`
  // upgraded that slot, the reason it once failed is no longer true and
  // carrying it would send Sam to fix a number that works.
  if (codes) {
    for (const k of Object.keys(codes)) {
      if (outcomes[Number(k)] !== OUTCOME.UNDELIVERED) delete codes[k];
    }
    if (!Object.keys(codes).length) codes = null;
  }

  const count = countOutcomes(outcomes);
  const results = { ...inc, outcomes };
  // `sent` has always meant "Twilio accepted it" and it keeps meaning exactly
  // that — otherwise the headline count would DECAY as receipts arrived and
  // rewrote 's' bytes, and a blast would appear to un-send itself.
  results.sent = count.accepted;
  results.failed = count.failed;
  results.attempted = count.accepted + count.failed;
  if (count.delivered) results.delivered = count.delivered; else delete results.delivered;
  if (count.undelivered) results.undelivered = count.undelivered; else delete results.undelivered;
  if (sids) results.sids = sids; else delete results.sids;
  if (codes) results.undeliveredCodes = codes; else delete results.undeliveredCodes;

  return { ...incoming, results };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE UNREACHABLE — a lead, not a statistic
// ═══════════════════════════════════════════════════════════════════════════
// A number that hard-fails is not a line in a report. It is a customer the
// business has LOST THE ABILITY TO CONTACT and does not know it: the phone
// changed, the digits were typed wrong at the door three years ago, or the
// field holds a landline. Left as a statistic it is discovered by silence —
// six months of wondering why a job never came back.
//
// THE TABLE MOVED. A Twilio numeric code means the same thing on a campaign
// receipt, on a single bubble in the conversation and in the send path's
// error voice, so it is stated once in lib/smsReasons.js (runes-free, so the
// send path and the tests can import it without dragging the store in) and
// re-exported here for the callers that already know it by this name.
export { UNDELIVERED_CODES, undeliveredReason } from './smsReasons.js';

// What to DO about a send Twilio refused outright. That is a 'fix' verdict by
// definition — the number is not a working line — and the sentence for that
// verdict lives with the codes in smsReasons.js. Reading it back through the
// one function is what stops it becoming a second copy of the same advice.
const REFUSED_ADVICE = undeliveredReason(30005).todo;

/**
 * Everyone this blast could not reach, resolved against the live book, with
 * the reason and the next move. Computed on demand (a drill opening), never
 * stored — every field of it is derivable from the record plus the book.
 *
 * Includes `f` (refused at send) as well as `u` (never arrived): both mean
 * the message did not get there, and an operator does not care which side of
 * Twilio it died on until they read the reason.
 */
export function campaignUnreachable(campaign) {
  const refs = Array.isArray(campaign?.recipientRefs) ? campaign.recipientRefs : [];
  const outcomes = String(campaign?.results?.outcomes || '');
  const codes = campaign?.results?.undeliveredCodes || {};
  const failures = Array.isArray(campaign?.results?.failures) ? campaign.results.failures : [];
  const clientById = new Map((store.clients || []).map(c => [c.id, c]));
  const leadById = new Map((store.leads || []).map(l => [l.id, l]));

  const rows = [];
  for (let i = 0; i < refs.length; i++) {
    const ch = outcomes[i] || '';
    if (!outcomeMeta(ch).lost) continue;
    const ref = refs[i];
    if (!ref || ref.id == null) continue;
    const isLead = ref.kind === 'lead';
    const rec = isLead ? leadById.get(ref.id) : clientById.get(ref.id);
    const phone = rec?.phone || '';
    const last10 = phoneKey(phone);
    const reason = ch === OUTCOME.UNDELIVERED
      ? undeliveredReason(codes[i] ?? codes[String(i)])
      : {
          code: null,
          why: failures.find(f => phoneKey(f.phone) === last10)?.error || 'Twilio refused the send.',
          action: 'fix',
          todo: REFUSED_ADVICE,
          dead: true
        };
    rows.push({
      index: i,
      id: ref.id,
      kind: isLead ? 'lead' : 'client',
      name: rec?.name || (isLead ? '(deleted lead)' : '(deleted client)'),
      phone,
      exists: !!rec,
      state: outcomeMeta(ch).key,
      flagged: !!rec?.smsUnreachable,
      reason
    });
  }

  const dead = rows.filter(r => r.reason.dead).length;
  const total = refs.length;
  const headline = rows.length === 0
    ? ''
    : rows.length + ' of ' + total + ' never reached a phone' +
      (dead ? ' — ' + dead + ' of those ' + (dead === 1 ? 'number is' : 'numbers are') + ' no good for texting at all.' : '.');

  return { rows, count: rows.length, dead, headline };
}

/**
 * The same question asked of the whole book rather than one blast: which
 * numbers have failed to reach a phone lately, and how often. Two failures
 * across two different blasts is not bad luck, it is a wrong number.
 */
export function unreachableBook({ records = null, days = 120, now = Date.now() } = {}) {
  const list = Array.isArray(records) ? records : (store.campaigns || []);
  const cutoff = now - Math.max(1, Number(days) || 120) * DAY_MS;
  const byKey = new Map();
  for (const rec of list) {
    if (!rec || rec.status === 'draft') continue;
    const t = new Date(rec.sentAt || rec.createdAt || 0).getTime();
    if (!Number.isFinite(t) || t < cutoff) continue;
    for (const row of campaignUnreachable(rec).rows) {
      const key = phoneKey(row.phone) || (row.kind + ':' + row.id);
      const hit = byKey.get(key);
      if (hit) {
        hit.misses++;
        if (t > hit.lastAt) { hit.lastAt = t; hit.reason = row.reason; hit.state = row.state; }
      } else {
        byKey.set(key, { ...row, misses: 1, lastAt: t });
      }
    }
  }
  const rows = [...byKey.values()].sort((a, b) => b.misses - a.misses || b.lastAt - a.lastAt);
  const dead = rows.filter(r => r.reason.dead || r.misses > 1).length;
  return {
    rows,
    count: rows.length,
    dead,
    headline: rows.length
      ? rows.length + ' ' + (rows.length === 1 ? 'number' : 'numbers') + ' in the book could not be texted' +
        (dead ? ', and ' + dead + ' of them will not work again until the record is fixed.' : '.')
      : ''
  };
}

/**
 * Stamp `smsUnreachable` on the records behind these rows, in one transaction.
 *
 * PRESSED BY A HUMAN, never automatic — a handset that was off during one
 * blast is not a bad number, and auto-flagging would quietly shrink every
 * future audience on the strength of one bad afternoon. What the flag DOES is
 * warn: planCampaign counts it and says so before the money is spent.
 * It never blocks a send.
 */
export async function flagUnreachable(rows, { reason = '' } = {}) {
  const list = (Array.isArray(rows) ? rows : [rows]).filter(r => r && r.id != null);
  if (!list.length) return 0;
  const at = new Date().toISOString();
  const stampOf = (row) => ({
    smsUnreachable: true,
    smsUnreachableAt: at,
    smsUnreachableCode: row?.reason?.code ?? null,
    smsUnreachableWhy: String(reason || row?.reason?.why || '').slice(0, 160)
  });
  const clientRows = new Map(list.filter(r => r.kind !== 'lead').map(r => [r.id, r]));
  const leadRows = new Map(list.filter(r => r.kind === 'lead').map(r => [r.id, r]));
  let stamped = 0;
  await patchData((raw) => {
    const patch = {};
    const clients = Array.isArray(raw.clients) ? raw.clients : [];
    const leads = Array.isArray(raw.leads) ? raw.leads : [];
    if (clientRows.size && clients.some(c => clientRows.has(c.id))) {
      patch.clients = clients.map(c => clientRows.has(c.id) ? { ...c, ...stampOf(clientRows.get(c.id)) } : c);
    }
    if (leadRows.size && leads.some(l => leadRows.has(l.id))) {
      patch.leads = leads.map(l => leadRows.has(l.id) ? { ...l, ...stampOf(leadRows.get(l.id)) } : l);
    }
    stamped = (patch.clients ? clientRows.size : 0) + (patch.leads ? leadRows.size : 0);
    return patch;
  });
  return stamped;
}

/** Undo the flag — the number was fixed, or it was a bad afternoon after all. */
export async function clearUnreachable({ id = null, kind = 'client' } = {}) {
  if (id == null) return;
  const strip = (rec) => {
    const next = { ...rec };
    delete next.smsUnreachable;
    delete next.smsUnreachableAt;
    delete next.smsUnreachableCode;
    delete next.smsUnreachableWhy;
    return next;
  };
  await patchData((raw) => {
    const patch = {};
    const clients = Array.isArray(raw.clients) ? raw.clients : [];
    const leads = Array.isArray(raw.leads) ? raw.leads : [];
    if (kind !== 'lead' && clients.some(c => c.id === id && c.smsUnreachable)) {
      patch.clients = clients.map(c => c.id === id ? strip(c) : c);
    }
    if (kind === 'lead' && leads.some(l => l.id === id && l.smsUnreachable)) {
      patch.leads = leads.map(l => l.id === id ? strip(l) : l);
    }
    return patch;
  });
}

// ─────────────── The runner ───────────────
// Sequential sends with a hard throttle. Runs at module level so the blast
// keeps going if the modal is closed; campaignRun drives any UI.
//
// THROTTLE: a standard long code is rated at ONE message per second; toll-free
// is higher only once verified. Anything faster is queued by Twilio and, at
// volume, reads as a burst to carrier filters. One second between sends plus
// the awaited round-trip puts the real rate around 0.6–0.8/s — under the
// floor for every number type, with no reliance on which one is provisioned.
const THROTTLE_MS = 1000;
const MAX_BACKOFF_MS = 4000;
// Checkpoint the record every N sends so a killed tab leaves an honest,
// resumable row instead of nothing. ~10s apart at the throttle above.
const CHECKPOINT_EVERY = 10;
const FAIL_DETAIL_CAP = 10;     // detailed {name, phone, error} entries kept
const FAIL_ERROR_CHARS = 140;   // Twilio error strings can run long
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// The four characters the RUNNER is allowed to write, out of the six in the
// alphabet. `d` and `u` are receipt states and belong to the server: the
// runner has no way to know whether a phone got anything, and inventing an
// answer here is the bug this whole loop exists to end.
const OUT_SENT = OUTCOME.SENT;
const OUT_FAIL = OUTCOME.FAILED;
const OUT_SKIP = OUTCOME.SKIPPED;
const OUT_PENDING = OUTCOME.PENDING;

// ═══════════════════════════════════════════════════════════════════════════
// RESUME — what Sam actually needed today
// ═══════════════════════════════════════════════════════════════════════════
// A run stops part way: the Twilio credit runs out, a lid closes, a signal
// dies. What he needs next is to text ONLY the people who never got it,
// without hand-picking anybody and without a second record.
//
// THE SAME RECORD, NOT A SECOND ONE. CampaignDrill's existing "Retry failed"
// starts a NEW campaign, which is correct for a genuine re-run but wrong here:
// reply attribution, booking attribution and the reply-rate latch all hang off
// one record's roster and one `sentAt`. Split the blast across two records and
// the answer to "did that blast make money" is split with it. So a resume
// writes back into the SAME id, at the SAME indices, and leaves `sentAt`
// alone: a reply that lands after the resume is still a reply to the blast.
//
// WHAT IT REFUSES, BEFORE IT SENDS ANYTHING:
//   · the account has not loaded            — we cannot read the record
//   · the record is gone                    — nothing to resume
//   · outcomes is missing or the wrong
//     length for recipientRefs              — the index math is a coin flip,
//                                             and a coin flip decides whether
//                                             a customer is texted twice
//   · nothing is left to send               — said cleanly, not as an error
//
// AND WHAT IT HOLDS BACK EVEN THOUGH THE SLOT SAYS `.`:
//   · anyone who has opted out since        — an 'o', never a send
//   · a record that has been deleted        — no phone to send to
//   · a number that is unusable
//   · A SECOND SLOT ON A NUMBER THAT ALREADY GOT THIS MESSAGE. The roster is
//     de-duplicated by phone when it is built, but an old record, a hand-built
//     audience, or two cards sharing one number can still put the same phone in
//     two slots. If slot 3 is 'd' and slot 9 is '.' on the same number, sending
//     slot 9 texts that person twice. The claim is by PHONE, not just by index.

/** The roster as people: recipientRefs resolved against the live books.
 *  Index-aligned to refs — a deleted record leaves a hole, never a shift. */
function rosterFromRefs(refs) {
  const clientById = new Map((store.clients || []).map(c => [c.id, c]));
  const leadById = new Map((store.leads || []).map(l => [l.id, l]));
  return (Array.isArray(refs) ? refs : []).map((ref) => {
    if (!ref || ref.id == null) return null;
    const kind = ref.kind === 'lead' ? 'lead' : 'client';
    const live = kind === 'lead' ? leadById.get(ref.id) : clientById.get(ref.id);
    if (!live) return { id: ref.id, kind, name: '', phone: '', gone: true };
    return { id: ref.id, kind, name: live.name || '', phone: live.phone || '' };
  });
}

/**
 * WHAT A RESUME WOULD DO, before it does it. Pure — reads the store, sends
 * nothing, writes nothing, and is safe to call from a `$derived` to render the
 * confirmation. resumeCampaign() runs exactly this and refuses on the same
 * answers, so what a surface shows is what will happen.
 *
 * @returns {{ok:false, reason:string}} | {{ok:true, …}}
 */
export function planResume(id, { now = Date.now() } = {}) {
  if (!store.raw && !(store.campaigns || []).length) {
    return { ok: false, reason: 'The account has not finished loading, so this device cannot read who was already texted. Nothing was sent.' };
  }
  const campaign = (store.campaigns || []).find(c => c && c.id === id) || null;
  if (!campaign) {
    return { ok: false, reason: 'That campaign record is not on this device, so there is no way to tell who already got the message. Nothing was sent.' };
  }
  const refs = Array.isArray(campaign.recipientRefs) ? campaign.recipientRefs : [];
  const outcomes = typeof campaign.results?.outcomes === 'string' ? campaign.results.outcomes : '';
  if (!refs.length) {
    return { ok: false, reason: 'That campaign record has no roster on it, so there is no way to tell who already got the message. Nothing was sent.' };
  }
  // THE ALIGNMENT CHECK. Everything below is index arithmetic against this
  // string; one character out and a resume texts the wrong people.
  if (outcomes.length !== refs.length) {
    return {
      ok: false,
      reason: 'That campaign record does not line up with itself — ' + refs.length +
        ' people on the roster but ' + (outcomes.length || 'no') +
        ' recorded outcomes. This device will not guess who already got the message. Nothing was sent.'
    };
  }
  for (const ch of outcomes) {
    if (!(ch in OUTCOME_META)) {
      return {
        ok: false,
        reason: 'That campaign record carries an outcome this app does not recognise (“' + ch +
          '”), so it cannot tell who already got the message. Nothing was sent.'
      };
    }
  }
  // A ref with no id cannot be written back — toRefs drops it, the roster
  // written on the next checkpoint would be one shorter than the outcome
  // string, and from then on every character describes the wrong person. There
  // is no safe repair for that from here, so it refuses.
  if (refs.some(r => !r || r.id == null)) {
    return {
      ok: false,
      reason: 'That campaign record has a roster entry with no id on it, so its outcomes cannot be lined up with people. Nothing was sent.'
    };
  }

  const roster = rosterFromRefs(refs);
  const optedKeys = optedOutPhoneKeys();
  const counts = { delivered: 0, undelivered: 0, awaiting: 0, failed: 0, skipped: 0, pending: 0 };
  // Every number this campaign has already reached — the per-recipient claim,
  // taken by phone so a duplicate slot cannot slip through.
  const leftKeys = new Set();
  for (let i = 0; i < refs.length; i++) {
    if (!outcomeLeft(outcomes[i])) continue;
    const k = phoneKey(roster[i]?.phone);
    if (k) leftKeys.add(k);
  }

  const send = [];
  const attempt = new Array(refs.length).fill(false);
  const heldBack = { optedOut: [], gone: [], noPhone: [], duplicate: [] };
  const seen = new Set();
  const people = recipientIndex();

  for (let i = 0; i < refs.length; i++) {
    const ch = outcomes[i];
    const m = outcomeMeta(ch);
    if (m.key === 'delivered') counts.delivered++;
    else if (m.key === 'undelivered') counts.undelivered++;
    else if (m.key === 'sent') counts.awaiting++;
    else if (m.key === 'failed') counts.failed++;
    else if (m.key === 'skipped') counts.skipped++;
    else counts.pending++;

    if (outcomeLeft(ch)) continue;          // already left the building
    const r = roster[i];
    if (!r || r.gone) { heldBack.gone.push(i); continue; }
    if (!isSendablePhone(r.phone)) { heldBack.noPhone.push(r); continue; }
    const key = phoneKey(r.phone);
    const live = liveRecord(r, people);
    if (live?.smsOptOut || optedKeys.has(key)) { heldBack.optedOut.push(r); continue; }
    if (leftKeys.has(key) || seen.has(key)) { heldBack.duplicate.push(r); continue; }
    seen.add(key);
    attempt[i] = true;
    send.push(i);
  }

  const alreadyLeft = counts.delivered + counts.undelivered + counts.awaiting;
  if (!send.length) {
    const held = heldBack.optedOut.length + heldBack.gone.length + heldBack.noPhone.length + heldBack.duplicate.length;
    return {
      ok: false,
      nothingLeft: true,
      counts, campaign,
      reason: alreadyLeft >= refs.length
        ? 'Everybody on this campaign has already been texted. Nothing to resume.'
        : 'There is nobody left to send to on this campaign — ' + alreadyLeft + ' already went out' +
          (held ? ' and the ' + held + ' remaining ' + (held === 1 ? 'is' : 'are') +
                  ' opted out, deleted, or on a number that cannot be texted' : '') + '.'
    };
  }

  // The sentence a human reads before pressing anything, built only from
  // numbers that are actually on the record.
  const parts = [send.length + ' never left'];
  if (counts.delivered) parts.push(counts.delivered + ' already delivered');
  if (counts.awaiting) parts.push(counts.awaiting + ' sent and still waiting on a receipt');
  if (counts.undelivered) parts.push(counts.undelivered + ' could not be delivered');
  const heldParts = [];
  if (heldBack.optedOut.length) heldParts.push(heldBack.optedOut.length + ' opted out since');
  if (heldBack.duplicate.length) heldParts.push(heldBack.duplicate.length + ' on a number that already got it');
  if (heldBack.noPhone.length) heldParts.push(heldBack.noPhone.length + ' with no usable number');
  if (heldBack.gone.length) heldParts.push(heldBack.gone.length + ' whose record is gone');

  const confirmText = [
    parts.join(', ') + ' — send to the ' + send.length + '?',
    ...(heldParts.length ? ['Held back: ' + heldParts.join(', ') + '.'] : []),
    'The ' + counts.undelivered + ' the carrier could not deliver ' +
      (counts.undelivered === 1 ? 'is' : 'are') + ' NOT included: that message already went out and was paid for, and sending it again is a second copy.',
    'This goes onto the same campaign record. It cannot be undone.'
  ].filter(Boolean).join('\n');

  return {
    ok: true,
    campaign, refs, roster, outcomes, attempt, send,
    counts, heldBack,
    alreadyLeft,
    confirmText,
    now
  };
}

/**
 * SEND ONLY TO THE ONES WHO NEVER GOT IT. Same record, same indices, same
 * `sentAt`. Refuses on everything planResume refuses on, and takes the same
 * send lease as a fresh blast — a resume from a second device while the first
 * is still going is the same incident with a friendlier name.
 */
export async function resumeCampaign(id) {
  const plan = planResume(id);
  if (!plan.ok) throw new Error(plan.reason);
  const c = plan.campaign;
  if (!c.body || !String(c.body).trim()) {
    throw new Error('That campaign record has no message on it. Nothing was sent.');
  }
  return runCampaign({
    id: c.id,
    name: c.name,
    body: c.body,
    audienceKey: c.audienceKey,
    recipients: plan.roster,
    resumeOf: plan
  });
}

export async function runCampaign({ id = null, name, body, audienceKey, recipients, resumeOf = null }) {
  // Concurrency guard — must stay synchronous with the flag set below, or a
  // double-click gets two runs through the gate.
  if (campaignRun.active) throw new Error('A campaign is already sending');
  if (!recipients?.length) throw new Error('No recipients');
  if (!body?.trim()) throw new Error('Message body is empty');

  // RAIL 2 — a body still carrying {total}/{service}/{date} would be sent
  // literally. Refuse before anything leaves the building.
  const unresolved = unresolvedPlaceholders(body);
  if (unresolved.length) {
    throw new Error(
      'Message still contains ' + unresolved.join(', ') +
      ' — campaigns can only fill {first} and {name}. Edit the message before sending.'
    );
  }

  // RAIL 1 — reduce the selection to who will actually be texted.
  //
  // A RESUME DOES NOT RE-PLAN. planCampaign reorders and drops, and the whole
  // resume rests on index alignment with a roster that is already on disk —
  // one dropped head and every character after it describes the wrong person.
  // planResume did the equivalent reduction WITHOUT moving anybody: it marks
  // slots to attempt and leaves the rest exactly where they are.
  const isResume = !!resumeOf;
  const plan = isResume ? null : planCampaign({ body, name, audienceKey, recipients });
  const queued = isResume ? resumeOf.roster : plan.queued;
  // Which slots this run is allowed to touch. Everything else keeps whatever
  // character it already had.
  const attempt = isResume ? resumeOf.attempt : queued.map(() => true);
  const attemptCount = attempt.reduce((n, a) => n + (a ? 1 : 0), 0);
  if (!attemptCount) {
    throw new Error(
      isResume
        ? 'There is nobody left to send to on this campaign.'
        : (plan.excluded
            ? 'Nobody left to text — all ' + plan.excluded + ' selected are opted out, duplicates, or have no usable number.'
            : 'No recipients')
    );
  }
  // RAIL 3 — size cap. Measured on what will actually be TEXTED: a resume of
  // 14 people on a 229-person roster is a 14-person run.
  if (attemptCount > MAX_RECIPIENTS_PER_RUN) {
    throw new Error(
      'That is ' + attemptCount + ' people in one run. The cap is ' + MAX_RECIPIENTS_PER_RUN +
      ' — split it (by tag, or hand-picked) and send in batches.'
    );
  }

  const campaignId = isResume ? resumeOf.campaign.id : (id || newCampaignId());

  // ─── RAIL 0 — THE SEND LEASE ───────────────────────────────────────────
  // TWO GATES, and they are not redundant.
  //
  // The flag below is SYNCHRONOUS and stops a double-click on THIS screen —
  // it has to be set before the first `await` or two clicks both reach the
  // claim. It has never been a defence against a second device and never can
  // be: it is one tab's memory.
  //
  // The claim is the shared one. It is taken in a transaction, so two devices
  // reading "free" in the same instant cannot both win, and it is taken BEFORE
  // the record is written and before the first text.
  campaignRun.active = true;
  campaignRun.campaignId = campaignId;
  campaignRun.name = name || 'Campaign';
  campaignRun.total = attemptCount;
  campaignRun.done = 0;
  campaignRun.failed = 0;
  campaignRun.skipped = 0;
  campaignRun.current = '';
  campaignRun.failures = [];
  campaignRun.stopRequested = false;
  campaignRun.unverified = 0;

  let leaseUntil = 0;
  try {
    const claim = await claimSendLease(campaignId, name);
    leaseUntil = (Number(claim.lease?.at) || Date.now()) + LEASE_TTL_MS;
  } catch (e) {
    // FAIL CLOSED. Somebody else is sending, or we could not establish that
    // nobody is. Either way nothing has been texted and nothing will be. The
    // flag is released so this tab is not left looking busy.
    campaignRun.active = false;
    campaignRun.campaignId = null;
    campaignRun.total = 0;
    throw e;
  }

  // A resume keeps the original stamps. `sentAt` is the attribution floor for
  // every reply and every booking this blast produced; re-stamping it on a
  // resume would silently drop four days of replies out of the record's own
  // reporting. `createdBy` likewise belongs to whoever started it.
  const startedAt = isResume
    ? (resumeOf.campaign.sentAt || resumeOf.campaign.createdAt || new Date().toISOString())
    : new Date().toISOString();
  // A resume starts from what the record already holds, so every slot this run
  // does not touch keeps its own truth — including the 'd's the server folded
  // on from delivery receipts.
  const outcomes = isResume
    ? Array.from(resumeOf.outcomes)
    : new Array(queued.length).fill(OUT_PENDING);
  // THE ROUTING TABLE. twilioSend answers every accepted send with the Twilio
  // message id; this is where it stops being thrown away. Index-aligned to
  // `queued` — and therefore to recipientRefs and to `outcomes` — so a
  // delivery receipt carrying that id resolves to exactly one person with no
  // phone matching, no guessing, and no chance of crediting one customer's
  // delivery to another who happens to share a number.
  // A resume must NOT wipe the routing table. `results.sids` is what a
  // delivery receipt resolves against, and rebuilding it from this run's
  // memory would blank every slot the first run filled. It is left empty here
  // and reconcileCampaignRecord unions it slot-by-slot against what is already
  // on the document (mergeSidStrips), so the earlier ids survive untouched.
  const sids = new Array(queued.length).fill('');
  // Excluded by the plan, before the run began. Mid-run opt-outs are folded
  // into `optedOut` as they happen — same reason, later moment; the outcomes
  // string is what tells the two apart (a mid-run skip is an 'o' inside the
  // roster, a pre-run one was never queued at all).
  //
  // A RESUME CARRIES THE ORIGINAL COUNTS FORWARD rather than recomputing them.
  // They describe who was dropped BEFORE the first roster was built, which is
  // still true and cannot be re-derived from a roster they were never on.
  // Everyone this resume holds back is already visible as their own unchanged
  // character in the outcome string.
  const preSkips = isResume
    ? {
        optedOut: Number(resumeOf.campaign.results?.skipped?.optedOut) || 0,
        duplicate: Number(resumeOf.campaign.results?.skipped?.duplicate) || 0,
        noPhone: Number(resumeOf.campaign.results?.skipped?.noPhone) || 0
      }
    : {
        optedOut: plan.skipped.optedOut.length,
        duplicate: plan.skipped.duplicate.length,
        noPhone: plan.skipped.noPhone.length
      };

  // Failure reasons already on the record for people this run will not touch.
  // Matched by number because that is the only key `results.failures` carries.
  const priorFailures = (() => {
    if (!isResume) return [];
    const old = Array.isArray(resumeOf.campaign.results?.failures) ? resumeOf.campaign.results.failures : [];
    if (!old.length) return [];
    const retrying = new Set();
    for (let i = 0; i < queued.length; i++) {
      if (!attempt[i]) continue;
      const k = phoneKey(queued[i]?.phone);
      if (k) retrying.add(k);
    }
    return old.filter(f => !retrying.has(phoneKey(f?.phone)));
  })();

  // `sentAt` is stamped at the START of the run, not the end. It is the
  // attribution floor the drill uses for replies and bookings, and a reply
  // that lands while the blast is still going is a reply TO the blast.
  const buildRecord = (status) => {
    // Counted off the outcome string rather than off this run's counters, so a
    // resume reports the WHOLE record and not just its own slice. Identical on
    // a fresh run: the runner can only ever write s/f/o/., so `accepted` there
    // is exactly the old `o === OUT_SENT` tally.
    const tally = countOutcomes(outcomes.join(''));
    const sent = tally.accepted;
    const skipped = {
      optedOut: preSkips.optedOut + campaignRun.skipped,
      duplicate: preSkips.duplicate,
      noPhone: preSkips.noPhone
    };
    const rec = {
      id: campaignId,
      name: name || 'Untitled campaign',
      body,
      audienceKey,
      audienceLabel: audienceLabel(audienceKey),
      status,
      createdAt: isResume ? (resumeOf.campaign.createdAt || startedAt) : startedAt,
      sentAt: startedAt,
      sentBy: isResume ? (resumeOf.campaign.sentBy || viewerName()) : viewerName(),
      recipientRefs: toRefs(queued),
      results: {
        total: queued.length,
        // Genuinely tried to deliver — a skip is not an attempt.
        attempted: sent + tally.failed,
        sent,
        failed: tally.failed,
        // Complete per-recipient truth at one byte a head, index-aligned to
        // recipientRefs. This — not a phone list — is what the drill reads
        // for every row's state, failures included.
        outcomes: outcomes.join('')
      }
    };
    // The message ids, packed 32 wide and index-aligned like everything else
    // on this record. Omitted entirely when nothing has one (a DEMO run, a
    // run where every send was refused) rather than written as 5.7 KB of
    // fill. It is swept off the record 24 hours from now — see THE SID STRIP.
    const packed = packSids(sids, queued.length);
    if (packed) rec.results.sids = packed;
    // Detail for the rows that failed: the reason text under a roster row and
    // the "Failed: …" line in History both come from here. Capped, and left
    // OFF entirely on a clean run rather than written as an empty array —
    // both readers reach it through optional chaining.
    //
    // A resume keeps the reasons for the failures it is NOT retrying — a slot
    // still marked 'f' with its explanation deleted is a row the drill can no
    // longer explain. Anything this run is re-attempting has its old reason
    // dropped, because the new outcome supersedes it.
    const failures = isResume
      ? [...campaignRun.failures, ...priorFailures]
      : campaignRun.failures;
    if (failures.length) {
      rec.results.failures = failures.slice(0, FAIL_DETAIL_CAP);
    }
    if (skipped.optedOut + skipped.duplicate + skipped.noPhone > 0) rec.results.skipped = skipped;
    return rec;
  };

  // RAIL 5 — write the record BEFORE the first text. If this fails we still
  // send (the business comes first) and try again at the end; what we must
  // never do is send with no row at all when we could have had one.
  let recordWritten = false;
  try {
    await saveCampaignRecord(buildRecord('sending'));
    recordWritten = true;
  } catch (e) {
    console.warn('[campaigns] could not pre-write the campaign record', e);
  }

  const runOptOutKeys = new Set();   // numbers flagged during THIS run
  // Every number THIS record has already reached, seeded from the record's own
  // outcome string and added to as we go. See LEFT THE BUILDING.
  const leftKeys = new Set();
  for (let i = 0; i < queued.length; i++) {
    if (!outcomeLeft(outcomes[i])) continue;
    const k = phoneKey(queued[i]?.phone);
    if (k) leftKeys.add(k);
  }
  let backoff = 0;
  let aborted = null;
  let halt = null;                   // { stoppedAt, why, todo } — see the composer
  let lastRenewAt = Date.now();

  try {
    for (let i = 0; i < queued.length; i++) {
      const r = queued[i];
      // Slots this run was never allowed to touch keep the character they
      // already carry. A resume walks the WHOLE roster so the indices stay
      // true; it only sends where planResume said it may.
      if (!attempt[i] || !r) continue;
      campaignRun.current = r.name || r.phone;

      // ─── THE BRAKE ───────────────────────────────────────────────────────
      // Pressed by a human, read between sends. Everyone already texted has
      // it; everyone after this stays '.' and is exactly who a resume sends
      // to. This is what "out of Twilio credit" needed and did not have.
      if (campaignRun.stopRequested) {
        halt = {
          stoppedAt: i + 1,
          why: 'Stopped by ' + (viewerName() || 'an operator') + ' after ' + campaignRun.done + ' of ' + attemptCount + '.',
          todo: 'Everyone already texted has it and that cannot be taken back. Resume this campaign to send only to the ones who never got it.'
        };
        break;
      }

      // ─── RAIL 0b — THE PER-RECIPIENT CLAIM ───────────────────────────────
      // The lease says nobody else should be sending. This says nobody else
      // DID. It is the rail that does not depend on a clock, a TTL, or a
      // network partition healing correctly.
      const claim = claimRecipient(campaignId, queued, i, { trusted: recordWritten });
      if (claim.state === 'misaligned') {
        // The record on disk no longer describes this roster. Every index
        // decision from here is a coin flip about whether a real person gets a
        // second text. FAIL CLOSED — stop, and say exactly why.
        halt = {
          stoppedAt: i + 1,
          why: 'Stopped: the campaign record on the server no longer lines up with this roster (' + claim.detail + ').',
          todo: 'Nothing further was sent. Open the campaign record and check who has already been texted before sending anything else.'
        };
        break;
      }
      if (claim.state === 'taken') {
        // Somebody — another device, or an earlier run of this same record —
        // already put this message on the wire for this person. Never twice.
        outcomes[i] = outcomeRank(claim.ch) > outcomeRank(outcomes[i]) ? claim.ch : outcomes[i];
        const k = phoneKey(r.phone);
        if (k) leftKeys.add(k);
        campaignRun.done++;
        continue;
      }
      if (claim.state === 'unverified') campaignRun.unverified++;

      // A number this record has already texted, on a second card. The roster
      // is de-duplicated when it is built, so this is the old record, the
      // hand-built audience, and the two-cards-one-phone case.
      const key = phoneKey(r.phone);
      if (key && leftKeys.has(key)) {
        outcomes[i] = OUT_SKIP;
        campaignRun.skipped++;
        campaignRun.done++;
        continue;
      }

      // ─── RENEW WHILE SENDING ─────────────────────────────────────────────
      // A 500-person run outlives its own TTL by design; it stays alive by
      // renewing. Most renewals cost nothing extra because the checkpoint
      // write below is happening anyway — this fires only when the loop has
      // gone quiet for longer than LEASE_RENEW_MS.
      if (Date.now() - lastRenewAt >= LEASE_RENEW_MS) {
        const rn = await renewSendLease(campaignId, name);
        if (rn.state === 'ok') { lastRenewAt = Date.now(); leaseUntil = rn.until; }
        else if (rn.state === 'lost') {
          halt = {
            stoppedAt: i + 1,
            why: 'Stopped: another device now holds the send lock for this campaign.',
            todo: 'Do NOT send again until you know what that other device sent. Open the campaign record — it shows exactly who has been texted.'
          };
          break;
        } else if (Date.now() > leaseUntil) {
          // The renewal has been failing long enough that our claim has
          // certainly lapsed and somebody else could now hold it. Not proof
          // that they do — and that is exactly why we stop.
          halt = {
            stoppedAt: i + 1,
            why: 'Stopped: the send lock could not be renewed and has now expired, so this device can no longer prove it is the only one sending.',
            todo: 'Check the signal, then resume the campaign — it will send only to the people who never got it.'
          };
          break;
        }
      }

      // RAIL 4 — opt-out is re-read live, immediately before the send. A run
      // takes minutes; a STOP that arrives at minute two must be honoured for
      // the rest of it, and a number flagged by a 21610 above must not be
      // retried on a second card carrying the same number.
      const live = r.kind === 'lead'
        ? store.leads.find(l => l.id === r.id)
        : store.clients.find(c => c.id === r.id);
      if (live?.smsOptOut || (key && runOptOutKeys.has(key))) {
        outcomes[i] = OUT_SKIP;
        campaignRun.skipped++;
        campaignRun.done++;
        continue;
      }

      const rendered = renderCampaignBody(body, live || { name: r.name });
      try {
        const res = await sendSMS({
          toPhone: r.phone,
          body: rendered,
          clientId: r.kind === 'lead' ? null : r.id,
          leadId: r.kind === 'lead' ? r.id : null,
          sender: 'v2-campaign',
          // THE ONE FIELD THAT ENDS THE GUESSING. Until this line the send
          // path carried no record of which blast it belonged to, so a reply
          // in a thread was indistinguishable from a text Sam typed and the
          // drill had to attribute bookings by comparing clocks. It rides all
          // the way to the message doc (comms.svelte.js posts it,
          // functions/index.js writes it) and costs nothing on the fat doc —
          // the campaign record itself grows by zero bytes.
          campaignId
        });
        outcomes[i] = OUT_SENT;
        // IT HAS LEFT THE BUILDING. Claimed by number immediately, before the
        // throttle sleep, so a second slot on the same phone later in this same
        // roster can never be texted.
        if (key) leftKeys.add(key);
        // sendSMS hands back twilioSend's `{ok, sid, status}` verbatim. A
        // missing or unparseable sid is not an error — DEMO mode has none —
        // it just means this slot can never be updated by a receipt and will
        // stay 's' forever, which is exactly what it was before today.
        sids[i] = sidBody(res?.sid);
      } catch (e) {
        outcomes[i] = OUT_FAIL;
        campaignRun.failed++;
        campaignRun.failures.push({
          name: r.name,
          phone: r.phone,
          error: String(e?.message || e).slice(0, FAIL_ERROR_CHARS)
        });
        if (looksLikeOptOut(e)) {
          if (key) runOptOutKeys.add(key);
          await flagOptOut({ id: r.id, kind: r.kind || 'client', phone: r.phone });
        }
        // NEVER auto-retry: a thrown fetch can mean the request landed and
        // only the response was lost. Retrying would double-text.
        if (looksRateLimited(e)) backoff = Math.min(backoff + 1000, MAX_BACKOFF_MS);
      }
      campaignRun.done++;

      const last = i === queued.length - 1;
      if (!last) {
        if (recordWritten && campaignRun.done % CHECKPOINT_EVERY === 0) {
          try { await saveCampaignRecord(buildRecord('sending')); }
          catch (e) { console.warn('[campaigns] checkpoint write failed', e); }
          // THE RENEWAL RIDES THE CHECKPOINT. The document was just written
          // anyway, so a lease renewal here costs one more small write on a
          // path that is already paying the ~144 KB fan-out, and it keeps the
          // standalone renewal above from ever firing on a healthy run.
          const rn = await renewSendLease(campaignId, name);
          if (rn.state === 'ok') { lastRenewAt = Date.now(); leaseUntil = rn.until; }
          else if (rn.state === 'lost') {
            halt = {
              stoppedAt: i + 1,
              why: 'Stopped: another device now holds the send lock for this campaign.',
              todo: 'Do NOT send again until you know what that other device sent. Open the campaign record — it shows exactly who has been texted.'
            };
            break;
          }
        }
        await sleep(THROTTLE_MS + backoff);
      }
    }
  } catch (e) {
    // Something unexpected broke the loop. Texts have already gone out, so we
    // finalize an honest record rather than throwing and leaving the caller —
    // and Sam — unable to tell what happened.
    console.error('[campaigns] run aborted mid-flight', e);
    aborted = String(e?.message || e);
  } finally {
    campaignRun.active = false;
    campaignRun.current = '';
    campaignRun.stopRequested = false;
    // HAND THE CLAIM BACK. Not in a `catch` and not conditional on success —
    // a run that threw still has to release, or the next legitimate send waits
    // out the TTL. This never rejects; see releaseSendLease.
    await releaseSendLease();
  }

  // 'sending' is deliberate when a run did not finish: the row then reads as
  // "attempted N of M, here is who", which is resumable. 'sent' is only
  // claimed when nobody on the roster is still waiting to be attempted —
  // measured on the outcome string rather than on a counter, so a resume that
  // completes the record ends as 'sent' and one that halts stays resumable.
  const finalOutcomes = outcomes.join('');
  const finished = !aborted && !halt && !finalOutcomes.includes(OUT_PENDING);
  const record = buildRecord(finished ? 'sent' : 'sending');
  if (aborted) record.abortedReason = aborted;
  // The shape CampaignComposer's stop panel already reads. Written only when a
  // run actually stopped early, so a clean blast grows by zero bytes.
  if (halt) {
    record.halt = halt;
    record.abortedReason = record.abortedReason || halt.why;
  }

  // The texts have ALREADY gone out at this point — the history write is a
  // bookkeeping step. If it throws (offline, wipe-guard, rules) we must NOT
  // let the rejection reach the caller: the composer's catch reports
  // "Campaign failed", and Sam re-blasts a list that just received the
  // message. Log it, flag the record, hand the real send results back.
  try {
    await saveCampaignRecord(record);
  } catch (e) {
    console.error('[campaigns] send completed but history write failed', e);
    record.historySaveFailed = true;
    record.historySaveError = String(e?.message || e);
  }
  return record;
}

// ═══════════════════════════════════════════════════════════════════════════
// WHAT CAME BACK — reply tallying for interest checks
// ═══════════════════════════════════════════════════════════════════════════
// Built 2026-08-23, straight out of a real need: a campaign went out asking
// "Reply SNOW, LIGHTS or BOTH", and the whole POINT of it was counting the
// answers to decide whether to run either service. The app could say "47
// replied" and nothing more, which means reading 200 threads by hand to get
// the one number the decision needs.
//
// THE TRICK THAT MAKES THIS NEED NO CONFIGURATION: the campaign already
// states, in its own body, exactly what it asked people to send back. So we
// read the keywords out of the message rather than making the operator
// declare them twice and keep the two in step.
//
// WHERE THE REPLY TEXT COMES FROM, and the honest limit of it. Thread docs
// carry `lastMsgPreview` (90 chars) — loading every thread's full message
// subcollection to tally a blast would be hundreds of reads on a phone. A
// one-word answer like "SNOW" always fits in a preview, so the preview is
// enough. What it CANNOT see is an earlier reply that a later message has
// since replaced: someone who answered "BOTH" on Tuesday and "what time?" on
// Friday reads as unclassified. That is why unmatched replies are surfaced as
// their own bucket to be opened, never silently dropped or counted as a no.

// Consent words are never an answer to the question the campaign asked.
const CONSENT_WORDS = new Set([
  'STOP', 'STOPALL', 'UNSUBSCRIBE', 'UNSUB', 'CANCEL', 'QUIT', 'END',
  'START', 'UNSTOP', 'HELP', 'INFO'
]);

/**
 * The keywords a campaign asked people to reply with, read out of its own body.
 *
 * Matches ALL-CAPS tokens that appear after the word "Reply" — the shape every
 * template in this library uses ("Reply SNOW, LIGHTS or BOTH and I'll…").
 * Consent words are excluded: "Reply STOP to opt out" is present in every
 * message and is not a question being asked.
 *
 * @param {string} body
 * @returns {string[]} unique keywords, in the order the message asks for them
 */
export function askedKeywords(body) {
  const text = String(body || '');
  const out = [];
  const seen = new Set();
  // Each "Reply …" run, up to the end of that sentence.
  for (const m of text.matchAll(/\bReply\b([^.!?]*)/gi)) {
    for (const w of String(m[1] || '').matchAll(/\b([A-Z]{2,12})\b/g)) {
      const k = w[1];
      if (CONSENT_WORDS.has(k) || seen.has(k)) continue;
      seen.add(k);
      out.push(k);
    }
  }
  return out;
}

/**
 * Which of the asked keywords a reply contains.
 * Word-boundary matched so "SNOWED IN" does not read as "SNOW"… it does, and
 * that is correct: they said snow. But "no snow thanks" also matches, which is
 * why `replyTally` keeps the text on every row for the operator to read.
 *
 * @returns {string[]} every asked keyword present, in asked order
 */
export function matchedKeywords(replyText, asked) {
  const t = String(replyText || '').toUpperCase();
  if (!t) return [];
  // Tokenised rather than regex-built: splitting on non-letters gives exact
  // whole-word matching with no escaping to get wrong, and it means
  // "snowed in" does not read as SNOW while "snow and lights" correctly
  // reads as both.
  const words = new Set(t.split(/[^A-Z]+/).filter(Boolean));
  return (asked || []).filter(k => words.has(k));
}

/**
 * IS THIS REPLY A NO?
 *
 * Found the hard way on the 2026-08-25 winter check: the keyword tally counted
 * "Have someone for snow already" and "we are set, will keep you in mind" as
 * SNOW demand, because both contain the word. Fourteen became the number on
 * the screen; reading the texts, seven were real. A go/no-go decision on an
 * inflated figure is the worst possible output from this feature, so a decline
 * is detected and pulled OUT of demand.
 *
 * Deliberately conservative: these phrases are unambiguous rejections in a
 * reply to an offer. Anything softer ("maybe", "thinking about it") stays in
 * demand and is left for the operator to read.
 */
const DECLINE_CUES = [
  'have someone', 'have a guy', 'got someone', 'already have', 'already arranged',
  'already booked', 'already sorted', 'already set', 'we are set', "we're set",
  'not interested', 'no thanks', 'no thank you', 'all set', 'im good', "i'm good",
  'keep you in mind', 'not this year', 'no need', 'sorted already', 'covered already'
];
// iMessage tapbacks. When an iPhone user double-taps one of our messages the
// carrier delivers a whole SMS reading `Liked "…"` quoting our own text back.
// It is an inbound message with a real timestamp, so every "did they reply?"
// test says yes — and then the tally quotes OUR words as what THEY said, and a
// thumbs-up on a booking confirmation from last month counts as campaign
// demand. It is an acknowledgement, not an answer.
const TAPBACK = /^s*(liked|loved|laughed at|emphasi[sz]ed|disliked|questioned)s+[""']/i;

/** True when this "reply" is an iMessage reaction to something we sent. */
export function isTapback(text) {
  return TAPBACK.test(String(text || ''));
}

export function isDecline(text) {
  const t = String(text || '').toLowerCase();
  if (!t) return false;
  return DECLINE_CUES.some(c => t.includes(c));
}

/**
 * WHAT CAME BACK, tallied. Pure: reads the store, writes nothing.
 *
 * @param {object} campaign  a campaign record (needs body, sentAt, recipientRefs)
 * @returns {{
 *   asked: string[], sentMs: number, replies: number,
 *   buckets: Record<string, object[]>, counts: Record<string, number>,
 *   demand: Record<string, number>, rows: object[]
 * }}
 *  buckets keys are the asked keywords plus 'unclear' (replied, no keyword).
 *  `demand` folds a literal BOTH into each other keyword, because a person who
 *  answered BOTH is a yes for each thing — which is the figure a go/no-go
 *  decision actually turns on.
 */
export function replyTally(campaign) {
  const asked = askedKeywords(campaign?.body);
  const sentMs = whenMs(campaign?.sentAt) || whenMs(campaign?.createdAt) || 0;
  const buckets = {};
  for (const k of asked) buckets[k] = [];
  buckets.unclear = [];
  buckets.declined = [];
  const rows = [];

  const refs = Array.isArray(campaign?.recipientRefs) ? campaign.recipientRefs : [];
  const people = recipientIndex();
  for (const ref of refs) {
    const rec = liveRecord(ref, people);
    const phone = rec?.phone || ref?.phone || '';
    if (!phone) continue;
    const thread = threadForPhone(phone);
    if (!thread || !repliedAfter(thread, sentMs)) continue;

    // ═══ WHOSE WORDS ARE THESE ═══════════════════════════════════════
    // `lastMsgPreview` is the last message in the thread in EITHER direction,
    // while `lastInboundAt` is the last one FROM them. When we answered after
    // they wrote, those two describe different messages — and this used to
    // read the preview regardless, so the row rendered "they said" above a
    // sentence we had typed ourselves. Three of forty rows on the winter
    // blast were our own text quoted back, one of them a message that opens
    // "Hey Filomena! Sam is the Owner of a small town window cleaning".
    //
    // A quote we cannot attribute is worse than no quote: it gets answered.
    // So when the newest message is ours the row still exists — they did reply,
    // that is what lastInboundAt proves — and the panel shows the text under a
    // "you sent" label. What it does NOT do is scan it for keywords: a blast
    // body of ours ending "Reply SNOW, LIGHTS or BOTH" quoted back in the
    // preview would otherwise register as all three.
    // The text is KEPT either way — the panel renders it under a "↩ you sent"
    // label, which is more useful than hiding it. What changes is that it is
    // never READ for meaning when it is not theirs.
    const text = String(thread.lastMsgPreview || '');
    const ourWordsLast = thread.lastMsgDirection === 'out';
    const tapback = isTapback(text);
    // A tapback is an acknowledgement of something we sent, not an answer to
    // what we asked. It carries no keyword and must not be read for one.
    const hits = (ourWordsLast || tapback) ? [] : matchedKeywords(text, asked);
    const row = {
      id: ref.id ?? null,
      kind: ref.kind || 'client',
      name: rec?.name || 'Unknown',
      phone,
      threadId: thread.id,
      text,
      at: whenMs(thread.lastInboundAt) || whenMs(thread.lastMsgAt) || 0,
      hits,
      // Set when the newest message in the thread is ours, so the UI can say
      // "replied - open to read it" instead of quoting us to ourselves.
      ourWordsLast,
      tapback
    };
    row.declined = !ourWordsLast && !tapback && isDecline(text);
    rows.push(row);
    // A decline that happens to contain the keyword is NOT demand. It keeps
    // its own bucket so the operator can still see who said no and why.
    if (row.declined) buckets.declined.push(row);
    else if (hits.length === 0) buckets.unclear.push(row);
    else for (const k of hits) buckets[k].push(row);
  }

  const counts = {};
  for (const k of Object.keys(buckets)) counts[k] = buckets[k].length;

  // BOTH is a yes for each of the other things it was offered alongside.
  const demand = {};
  const both = asked.find(k => k === 'BOTH');
  for (const k of asked) {
    if (k === 'BOTH') continue;
    demand[k] = counts[k] + (both ? counts.BOTH : 0);
  }

  rows.sort((a, b) => b.at - a.at);
  return { asked, sentMs, replies: rows.length, buckets, counts, demand, rows };
}
