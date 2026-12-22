<script>
  // CampaignDrill — the blast command center. Open any campaign (sent or
  // draft) and see the full roster with live outcome states: who got it,
  // who replied, who booked, who failed — and act on each person in one
  // tap (Book / Text / open client). The hero readout is booked revenue
  // attributed since the blast: campaigns are for making money, so the
  // drill leads with the money.

  import { untrack } from 'svelte';
  import { store } from './store.svelte.js';
  import { openClient, openLead, openCampaign, openJob, openInvoice } from './drills.svelte.js';
  import {
    comms, startThreadsSubscription, formatPhone, normalizePhone, threadIdForPhone
  } from './comms.svelte.js';
  import { threadInsight } from './comms/smartParse.js';
  import {
    audienceLabel, renderCampaignBody, campaignRun,
    runCampaign, deleteCampaign,
    // THE OUTCOME ALPHABET, read through its own accessor and never by
    // branching on the raw character. campaigns.svelte.js owns six characters
    // in `results.outcomes` — . o f s u d — and grew from four to six the day
    // delivery receipts started landing. Every reader that tested characters
    // by hand broke that day, silently, in the direction that matters most:
    // an undelivered person read as "we texted them and they ignored us".
    // outcomeMeta answers the four questions a screen actually asks — did we
    // try, did it land, is this person now unreachable, are we still waiting —
    // so the next character to join the alphabet arrives here already handled.
    outcomeMeta, countOutcomes,
    // The dead numbers, resolved against the live book with the carrier's
    // reason and the next move attached. 30006 means CALL THEM — no amount of
    // texting will ever reach a landline; 30005 means the digits are wrong and
    // the card needs fixing. A raw Twilio error string cannot tell those apart
    // and Sam would treat both as "try again later".
    campaignUnreachable, flagUnreachable, clearUnreachable,
    // DID THEY ACTUALLY COME BACK. campaigns.svelte.js owns this test and its
    // own docblock names this file as the caller that had to adopt it. The
    // drill used to answer it with "is the thread's newest message inbound",
    // which is not the same question: send ONE follow-up to the list — the
    // apology after the 9pm accident, say — and every recipient's newest
    // message becomes outbound, so all 200 read as "in conversation" and the
    // facts rail printed "Replied 200 · 100%" beside a What-came-back tab
    // counting nine. repliedAfter latches on `lastInboundAt`, so it is true
    // once they answer and stays true however many times we write back.
    repliedAfter,
    // THE ATTRIBUTION WALK, and it is not this file's. campaignJobsByClient
    // splits a campaign's bookings into RECORDED (job.campaignId stamped at
    // book time by quickScheduleJob) and INFERRED (no stamp, created after
    // sentAt, and only for people who were actually on the roster). This drill
    // used to answer the question itself with "any job created after the
    // blast", which had no roster fence and no stamp: two blasts three days
    // apart to overlapping audiences both claimed the same job and both drills
    // reported the revenue. campaignBookingSplit is the same walk summed, plus
    // the collected half — what the bookings actually BILLED AND BANKED.
    campaignJobsByClient, campaignBookingSplit
  } from './campaigns.svelte.js';
  // The runner's OPTIONAL controls are read off the module namespace, never
  // named-imported. A named import of something campaigns.svelte.js does not
  // export is a hard error under native ESM in dev and a rollup warning in the
  // build — so the drill would break the day it referenced a brake that has
  // not been built yet. Through the namespace an absent export is simply
  // `undefined`, and the live panel states what the real halt is instead of
  // painting a button that does nothing.
  import * as campaignsApi from './campaigns.svelte.js';
  import CampaignReplies from './CampaignReplies.svelte';
  import DraftsPanel from './DraftsPanel.svelte';
  import { draftsForCampaign, buildCampaignReplyDrafts } from './drafts.svelte.js';
  // ONE segment counter in this product, and this is not the place to write a
  // second one. sms-encoding.js knows the real GSM 03.38 tables (an em dash
  // drops a segment from 160 characters to 70) AND the real Canadian all-in
  // price — Twilio's $0.0083 sticker plus the carrier pass-through, measured
  // at $0.016–$0.018 a segment. Every cost figure on this screen comes from
  // there; none of them is ever computed from the sticker.
  import {
    smsParts, segmentCostCAD, formatSegmentCost,
    SEGMENT_COST_CAD, SEGMENT_COST_CAD_LOW
  } from './sms-encoding.js';
  import { money, clockTime } from './format.js';
  import Modal from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import DrillShell from './DrillShell.svelte';
  import QuickScheduleModal from './QuickScheduleModal.svelte';
  import ConfirmInline from './ConfirmInline.svelte';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';

  let { campaignId = $bindable(null) } = $props();

  const open = $derived(campaignId !== null);
  const campaign = $derived(campaignId !== null
    ? (store.campaigns || []).find(c => c.id === campaignId) || null
    : null);

  function close() { campaignId = null; }

  // Live threads power the reply states — subscribe when the drill opens
  // (idempotent; Comms may already have it running).
  $effect(() => { if (open) startThreadsSubscription(); });

  let tab = $state('roster');

  // Does this campaign ask for a keyword reply, and how many came back? Drives
  // whether the "What came back" tab exists at all — a blast that asked for
  // nothing should not grow an empty tally screen.
  //
  // GATED ON HAVING BEEN SENT, and that is a correctness fix, not tidiness:
  // replyTally falls back to `createdAt` when there is no `sentAt`, so a DRAFT
  // written on Monday and still unsent on Friday would count every unrelated
  // text those people sent in between and print it as a reply badge on a blast
  // nobody has received.
  const replyAsk   = $derived(campaign && !isDraft ? campaignsApi.askedKeywords?.(campaign.body) || [] : []);
  // Replies written but not sent. Lives beside the tally on purpose: reading
  // "9 want snow" and answering those nine are one job, and they were two
  // screens. See drafts.svelte.js.
  const draftRows  = $derived(campaign ? draftsForCampaign(campaign.id) : []);
  const replyCount = $derived(
    campaign && replyAsk.length && typeof campaignsApi.replyTally === 'function'
      ? (campaignsApi.replyTally(campaign)?.replies || 0)
      : 0
  );
  let rosterFilter = $state('all'); // all | replied | booked | failed | quiet
  let confirmDelete = $state(false);
  // A 200-person roster with six buckets and no way to find ONE person is a
  // list you scroll, not a list you use. "Did Ruth get this?" was a manual
  // scan of every filter.
  let q = $state('');

  // Reset per-campaign UI state when switching campaigns. `confirmReuse` is
  // in here for a reason: an armed "text all of them again" confirmation that
  // survived a switch to a DIFFERENT campaign would fire against a list the
  // person never looked at.
  //
  // WHICH TAB OPENS, and why it is not always the roster. When a blast asked a
  // question and answers came back, those answers ARE the campaign's result —
  // the roster is a delivery record, and landing on it meant the nine people
  // who said SNOW sat one unremarked tap away behind a tab most of the app's
  // drills don't have. So a finished campaign with answers opens on them.
  // Guarded on draft/interrupted, where the urgent question is still "who did
  // and did not get this", which only the roster answers.
  //
  // DRAFTS OUTRANK THE TALLY, and only because they are unfinished work. A
  // written-and-unsent reply is the one state in this whole flow where a real
  // person is waiting on an answer that already exists and just has not gone —
  // it is where the operator was when he put the phone down, so it is where he
  // comes back to. The tally is a number that keeps; twenty-six people waiting
  // on a text do not. Opening here is safe by construction: nothing is selected
  // on that tab and sending is two deliberate presses behind that.
  //
  // untrack, and it matters: an $effect tracks EVERY reactive read inside it,
  // so reading replyCount here unguarded would re-run this whole reset each
  // time a reply landed and yank the operator off the tab he was reading.
  $effect(() => {
    campaignId;
    untrack(() => {
      tab = (isDraft || isPartial) ? 'roster'
          : draftRows.length > 0 ? 'drafts'
          : (replyAsk.length && replyCount > 0) ? 'replies'
          : 'roster';
      rosterFilter = 'all'; confirmDelete = false; confirmReuse = false; confirmResume = false; q = '';
    });
  });

  // ── THE ONE GESTURE FROM "9 WANT SNOW" TO ANSWERING THOSE 9 ─────────────
  // The tally hands over the rows it has on screen; this writes a draft for
  // each and moves the tab to them. It WRITES ONLY — buildCampaignReplyDrafts
  // has no path to a carrier, and every one of those drafts still leaves this
  // app on a human press. That is not incidental to this button: a control
  // that turned a tally into twenty-six sent texts in one tap is exactly the
  // shape of the 9pm Friday accident, so the tap ends at a review screen with
  // nothing selected on it.
  //
  // The tab moves even when nothing new is written. If every one of those nine
  // already has a draft, the answer to "answer these nine" is still the Drafts
  // tab — a toast saying "they already have drafts" while leaving the operator
  // on the tally is the button refusing to do its job on a technicality.
  let writingDrafts = $state(false);
  async function writeDraftsFor(rows) {
    if (!campaign || writingDrafts) return;
    writingDrafts = true;
    try {
      const r = await buildCampaignReplyDrafts(campaign, { rows });
      tab = 'drafts';
      const bits = [];
      if (r.created) bits.push(`${r.created} written`);
      if (r.updated) bits.push(`${r.updated} refreshed`);
      if (r.kept) bits.push(`${r.kept} left alone (you edited them)`);
      if (r.answered.length) bits.push(`${r.answered.length} already answered`);
      if (r.blocked.length) bits.push(`${r.blocked.length} skipped - texts turned off`);
      toast.success(bits.length ? bits.join(', ') + ' - nothing has sent.' : 'These already have drafts.');
    } catch (e) {
      toast.error(actionFailed('write those drafts', e));
    } finally { writingDrafts = false; }
  }

  const sentAtMs = $derived(campaign?.sentAt ? new Date(campaign.sentAt).getTime() : null);

  // Three record states, not two. The runner writes 'sending' first and only
  // upgrades to 'sent' once every queued recipient was actually processed —
  // so a run killed by a closed tab or a mid-flight throw stays 'sending'
  // forever. The drill used to test `status === 'draft'` and treat everything
  // else as a completed send: an interrupted blast said "sent", hid the
  // roster filters, and gave no way to see who was never reached.
  const isDraft  = $derived(campaign?.status === 'draft');
  const isPartial = $derived(campaign?.status === 'sending');

  function tsMillis(v) { return v?.toMillis?.() ?? (typeof v === 'number' ? v : 0); }

  // ══════════════════════════════════════════════════════════════════════
  // THE NUMBERS THAT DID NOT REACH A PHONE
  // ══════════════════════════════════════════════════════════════════════
  // Derived by campaigns.svelte.js, not here: it owns the Twilio error table
  // (30003 handset unreachable, 30005 number does not exist, 30006 landline,
  // 30007 spam filter, 21610 they texted STOP) and the one thing that makes
  // that table worth having — what to DO about each. Two copies of a rule is
  // the shape that caused the lead wipe, so this screen asks rather than
  // knowing.
  const unreach = $derived(campaign
    ? campaignUnreachable(campaign)
    : { rows: [], count: 0, dead: 0, headline: '' });
  const unreachByIndex = $derived(new Map(unreach.rows.map(r => [r.index, r])));

  // ══════════════════════════════════════════════════════════════════════
  // WHAT THE BLAST BOOKED, AND HOW MUCH OF IT ARRIVED
  // ══════════════════════════════════════════════════════════════════════
  // `recorded` is a stamp on the job; `inferred` is a guess about a job
  // nobody stamped, fenced to people who were on this roster. Printing them
  // as one number is how a guess quietly becomes a fact. `collected` is the
  // paid half, so a campaign that booked eleven jobs and collected on four
  // stops reading like one that collected on eleven.
  const bookingSplit = $derived(campaign
    ? campaignBookingSplit(campaign)
    : { recorded: 0, inferred: 0, recordedTotal: 0, inferredTotal: 0, collected: 0, invoiceRows: [] });
  const bookingProvenance = $derived(
    bookingSplit.recorded + bookingSplit.inferred === 0
      ? ''
      : bookingSplit.inferred === 0
        ? bookingSplit.recorded + ' recorded'
        : bookingSplit.recorded === 0
          ? bookingSplit.inferred + ' inferred'
          : bookingSplit.recorded + ' recorded · ' + bookingSplit.inferred + ' inferred'
  );

  // ── The roster: every recipient resolved to a live client/lead + outcome ──
  const roster = $derived.by(() => {
    if (!campaign) return [];
    const failures = campaign.results?.failures || [];
    // Full failure coverage via last-10-digit phone list; the detailed
    // `failures` array is capped at 10 so it alone would under-report.
    const failedLast10 = new Set([
      ...(campaign.results?.failedPhones || []),
      ...failures.map(f => String(f.phone || '').replace(/\D/g, '').slice(-10))
    ].filter(Boolean));
    const refs = Array.isArray(campaign.recipientRefs) && campaign.recipientRefs.length
      ? campaign.recipientRefs
      : (Array.isArray(campaign.recipientIds) ? campaign.recipientIds.map(id => ({ id, kind: 'client' })) : []);
    // results.outcomes: ONE character per ref, index-aligned with
    // recipientRefs, and the single authoritative per-recipient record. Six
    // characters, each a different fact:
    //   .  never attempted   o  skipped (opted out mid-run)
    //   f  refused at send   s  accepted by Twilio, nothing yet says it landed
    //   u  accepted, then the carrier could not deliver it
    //   d  a handset acknowledged it
    // The runner writes . o f s; the delivery receipt writes u and d onto the
    // same string later, so THIS is where the answer to "did it actually
    // arrive" lives — there is no second string. The phone-matched failure
    // list below is the fallback for records written before outcomes existed:
    // it cannot tell two people sharing a number apart and has no way at all
    // to express "we never got to this person".
    const outcomes = typeof campaign.results?.outcomes === 'string' ? campaign.results.outcomes : '';
    // O(1) lookup maps, built once per recompute — a 200-person blast against
    // hundreds of threads/jobs was doing a full find/filter per recipient on
    // EVERY live thread snapshot.
    const clientById = new Map(store.clients.map(c => [c.id, c]));
    const leadById   = new Map(store.leads.map(l => [l.id, l]));
    const threadById = new Map(comms.threads.map(t => [t.id, t]));
    // ONE attribution rule, and it lives in campaigns.svelte.js. Slots are
    // { recorded: [], inferred: [] } — a stamped job belongs to exactly one
    // campaign, and a guess is only ever made about somebody who was on this
    // roster.
    const jobsByClient = campaignJobsByClient(campaign);
    // Which invoice each booked job produced, resolved once for the whole
    // roster through the one job→invoice rule rather than per row.
    const invByJob = new Map(
      (bookingSplit.invoiceRows || []).map(row => [row.jobId, row])
    );
    return refs.map((ref, i) => {
      const isLead = ref.kind === 'lead';
      const rec = isLead
        ? leadById.get(ref.id) || null
        : clientById.get(ref.id) || null;
      const phone = rec?.phone || '';
      const e164 = normalizePhone(phone);
      const last10 = e164.replace(/\D/g, '').slice(-10);
      const thread = e164 ? threadById.get(threadIdForPhone(e164)) || null : null;
      const lastMs = thread ? tsMillis(thread.lastMsgAt) : 0;
      const activity = !!(sentAtMs && thread && lastMs > sentAtMs);
      // THE ANSWER TO "did this person come back", and the only one any count
      // on this screen is allowed to use. Latched on lastInboundAt, so it
      // survives us writing back — see the import note.
      const heardBack = repliedAfter(thread, sentAtMs);
      // `replied` and `inConvo` describe WHO SPOKE LAST, which is a display
      // fact (whose words are in the quote below the name) and never a count.
      // `inConvo` in particular means only "an outbound landed after the blast
      // started" — that is exactly what the checkpoint-gap check below needs,
      // and exactly what a reply rate must not be built out of.
      const replied = heardBack && thread?.lastMsgDirection === 'in';
      const inConvo = activity && thread.lastMsgDirection === 'out';
      const out = outcomes[i] || '';
      // ONE accessor over the alphabet, never a character comparison. When
      // `u` and `d` joined the six, every hand-rolled `=== 'f'` in this file
      // went on working and every "did it arrive" question silently answered
      // no — which is exactly how a customer whose number is dead came to be
      // rendered as "Quiet", i.e. "got your text and ignored you".
      const m = outcomeMeta(out);
      const failed = out ? m.key === 'failed' : (last10 ? failedLast10.has(last10) : false);
      // Accepted by the line, then the carrier could not deliver it. Worse
      // than a refusal at the door: the run counted it as sent, the ledger
      // counted it as sent, and the customer got nothing.
      const undelivered = m.key === 'undelivered';
      const delivered = m.key === 'delivered';
      // Accepted, and no word back yet. Not good news and not bad news — an
      // unfinished sentence, and where nearly everybody sits for the first
      // minute after a blast. Printing it as either is the lie.
      const awaiting = m.awaiting;
      // Skipped = the live opt-out re-check tripped mid-run, so this person
      // was deliberately never texted. Pending = the run stopped before
      // reaching them. Both used to render as "Quiet", i.e. "got the message
      // and ignored you" — the opposite of the truth, and the difference
      // between chasing someone and re-texting someone who said STOP.
      const skipped = m.key === 'skipped';
      const pending = m.key === 'pending';
      // The carrier's own account of why this one did not land, with the next
      // move attached — 30006 is "call them, this is a landline and texting
      // will never work", 30005 is "the digits are wrong, fix the card".
      // Falls back to the raw Twilio error for records written before the
      // receipt loop existed.
      const lost = unreachByIndex.get(i) || null;
      const failReason = lost
        ? lost.reason.why
        : (failed ? (failures.find(f => String(f.phone || '').replace(/\D/g, '').slice(-10) === last10)?.error || '') : '');
      // Bookings attributed: clients — the stamped jobs first, then the
      // guessed ones; leads — their status moving to booked counts as the win.
      const slot = isLead ? null : jobsByClient.get(ref.id);
      const bookedJobs = slot ? [...slot.recorded, ...slot.inferred] : [];
      const bookedRecorded = slot ? slot.recorded.length : 0;
      const bookedTotal = bookedJobs.reduce((s, j) => s + (Number(j.total) || 0), 0);
      // The invoice the first booked job produced, and whether it is paid. A
      // roster row could say "$340 won" with no route to the bill, so the
      // campaign stopped one step short of the money it actually made.
      const invRow = bookedJobs.length ? invByJob.get(bookedJobs[0].id) || null : null;
      const bookedInvId = invRow?.invId ?? null;
      const bookedInvPaid = !!invRow?.paid;
      const leadBooked = isLead && String(rec?.status || '').toLowerCase() === 'booked';
      // Conversation intelligence on the reply: WHAT did they answer with?
      // "BOOK friday" → a chip + a pre-filled Book button on this row.
      const insight = replied ? threadInsight(thread) : null;
      // THE CHECKPOINT GAP. The runner writes the record every tenth send, so
      // a run killed by a closed tab loses the outcomes of everyone processed
      // since the last checkpoint — they come back as '.' (never attempted)
      // having actually been texted. An outbound message in their thread dated
      // AFTER the blast started is the evidence, and it is the difference
      // between "send the rest" and texting nine people the same thing twice.
      const maybeSent = pending && inConvo;
      return {
        id: ref.id, kind: isLead ? 'lead' : 'client',
        client: isLead ? null : rec, lead: isLead ? rec : null,
        phone, e164, thread, insight,
        failed, skipped, pending, failReason, replied, inConvo, maybeSent, heardBack,
        delivered, undelivered, awaiting,
        // What to DO about a dead number, and whether it is dead for good (a
        // landline, a disconnection) as opposed to a handset that happened to
        // be off. Only the former is worth changing a record over.
        todo: lost?.reason?.todo || '', deadNumber: !!lost?.reason?.dead,
        errorCode: lost?.reason?.code ?? null, flagged: !!(rec?.smsUnreachable),
        booked: bookedJobs.length > 0 || leadBooked, bookedJobs, bookedTotal,
        bookedRecorded, bookedInvId, bookedInvPaid,
        name: rec?.name || (isLead ? '(deleted lead)' : '(deleted client)')
      };
    });
  });

  // Quiet must mean "we texted them and heard nothing". Anyone skipped, never
  // attempted, or carrying a receipt that says the message never arrived is a
  // different problem entirely, so they get their own bucket instead of
  // padding the quiet count. A number the carrier could not deliver to sat in
  // "Quiet" until today — the single most misleading square on this screen,
  // because Quiet is read as "not interested" and this one means "you have
  // lost the ability to contact this customer".
  // `heardBack`, not `inConvo`: a person we sent a follow-up to and who has
  // still said nothing IS quiet, and calling them "in conversation" because we
  // spoke twice is the flattering version of the same silence.
  const isQuiet = (r) =>
    !r.heardBack && !r.booked &&
    !r.failed && !r.undelivered && !r.skipped && !r.pending;

  const stats = $derived.by(() => {
    const total = roster.length;
    const failed = roster.filter(r => r.failed).length;
    const skipped = roster.filter(r => r.skipped).length;
    const pending = roster.filter(r => r.pending).length;
    const undelivered = roster.filter(r => r.undelivered).length;
    const delivered = roster.filter(r => r.delivered).length;
    const awaiting = roster.filter(r => r.awaiting).length;
    // ONE definition of "replied" on this screen, shared with the tally that
    // fills the What-came-back tab, so the facts rail and that tab's badge can
    // never print two different answers to the same question.
    const replied = roster.filter(r => r.heardBack).length;
    const bookedRows = roster.filter(r => r.booked);
    const bookedRevenue = bookedRows.reduce((s, r) => s + r.bookedTotal, 0);
    // Reply rate over people who were actually REACHED — dividing by the full
    // roster made every skipped/failed/unattempted number look like someone
    // who ignored the blast, and quietly understated how well it landed.
    // `undelivered` comes out for the same reason and is the newest of them:
    // a message the carrier never delivered cannot be ignored by anybody.
    const reached = Math.max(0, total - failed - skipped - pending - undelivered);
    return {
      total,
      sent: campaign?.results?.sent ?? (isDraft ? 0 : reached),
      failed, skipped, pending, reached,
      undelivered, delivered, awaiting,
      replied,
      booked: bookedRows.length,
      bookedRevenue,
      // Clamped: someone can be tagged Failed and still have replied (a
      // Twilio error on a message that actually landed), which would
      // otherwise print a rate above 100%.
      replyRate: reached > 0 ? Math.min(100, Math.round(replied / reached * 100)) : 0
    };
  });

  // ── Excluded BEFORE the run ──
  // planCampaign drops opted-out records, duplicate numbers and unusable
  // numbers before the first text goes out, so those people never appear in
  // the roster at all. The runner records the counts; nothing displayed
  // them, which meant "I picked 60 and it says 52" had no explanation
  // anywhere on this screen.
  const preSkipped = $derived(campaign?.results?.skipped || null);
  const preSkippedTotal = $derived(preSkipped
    ? (preSkipped.optedOut || 0) + (preSkipped.duplicate || 0) + (preSkipped.noPhone || 0)
    : 0);
  const preSkippedParts = $derived.by(() => {
    if (!preSkipped) return [];
    const out = [];
    if (preSkipped.optedOut) out.push(preSkipped.optedOut + ' opted out');
    if (preSkipped.duplicate) out.push(preSkipped.duplicate + ' duplicate number' + (preSkipped.duplicate === 1 ? '' : 's'));
    if (preSkipped.noPhone) out.push(preSkipped.noPhone + ' unusable number' + (preSkipped.noPhone === 1 ? '' : 's'));
    return out;
  });

  // The most common Twilio error on this run — one line of "why", rather
  // than making the operator open ten rows to find the same string.
  const topFailReason = $derived.by(() => {
    const fails = campaign?.results?.failures || [];
    if (!fails.length) return '';
    const counts = new Map();
    for (const f of fails) {
      const e = String(f.error || '').trim().slice(0, 90);
      if (!e) continue;
      counts.set(e, (counts.get(e) || 0) + 1);
    }
    let best = '', n = 0;
    for (const [e, c] of counts) if (c > n) { best = e; n = c; }
    return best;
  });

  // ── The verdict ──
  // One plain sentence stating what this run actually did, plus the reasons
  // underneath it. A run that stopped halfway, or landed with a third of it
  // failing, must never be readable as "sent" — the whole point of keeping
  // a record is that it can be trusted the week after.
  const verdict = $derived.by(() => {
    if (!campaign || isDraft) return null;
    const { total, sent, failed, skipped, pending, undelivered } = stats;
    let tone = 'green';
    // "Sent to all 181 — nothing failed" is only true if nothing failed on the
    // CARRIER's side either. `sent` counts what Twilio accepted, so a blast
    // where twenty messages were accepted and never delivered would otherwise
    // print the cleanest sentence on the screen.
    let head = undelivered > 0
      ? `Sent to ${sent}, and ${undelivered} of them never arrived.`
      : `Sent to all ${sent} — nothing failed.`;
    if (sent === 0) {
      tone = 'red';
      head = total ? `Nothing was delivered — 0 of ${total}.` : 'Nothing was sent.';
    } else if (pending > 0 || isPartial) {
      tone = 'amber';
      head = `Partly sent — ${sent} of ${total} ${total === 1 ? 'person' : 'people'} got this.`;
    } else if (failed > 0) {
      tone = 'amber';
      // "Got this" is only claimable for the ones no receipt contradicts. With
      // undelivered on the record the accurate verb is "went out to", and the
      // two failure kinds get named separately — one died at our door, the
      // other died at the customer's.
      head = undelivered > 0
        ? `Sent with failures — ${sent} of ${total} went out, ${failed} never left, ${undelivered} never arrived.`
        : `Sent with failures — ${sent} of ${total} got this, ${failed} did not.`;
    } else if (undelivered > 0) {
      tone = 'amber';
    } else if (skipped > 0) {
      // A clean run with mid-run opt-outs did NOT reach "all" — saying so
      // here keeps the head from contradicting the roster underneath it.
      head = `Sent to ${sent} of ${total} — nothing failed, ${skipped} ${skipped === 1 ? 'was' : 'were'} skipped as opted out.`;
    }
    const lines = [];
    if (failed > 0) {
      lines.push(`${failed} failed to deliver${topFailReason ? ' — most common: ' + topFailReason : ''}.`);
    }
    if (skipped > 0) {
      lines.push(`${skipped} skipped: they had opted out by the time the run reached them, so they were deliberately not texted.`);
    }
    if (pending > 0) {
      lines.push(`${pending} were never reached — the run stopped before their turn. They can still be sent below.`);
    }
    // The gap between "Twilio took it" and "a phone lit up". Only stated when
    // the record actually carries receipts — silence here means unknown, and
    // unknown must never be printed as a number.
    if (delivery.known && delivery.undelivered > 0) {
      lines.push(`${delivery.undelivered} were accepted by Twilio and never arrived — wrong number, disconnected line, or a carrier block. Those ${delivery.undelivered === 1 ? 'is a customer' : 'are customers'} the business cannot text at all.`);
    }
    // Never let "Send the rest" quietly double-text somebody.
    // THE CHECKPOINT GAP, and it is no longer a claim this screen can make on
    // its own. The resume engine works off the record's outcome string and the
    // phone-level claim; it has no idea a thread carries an outbound message
    // dated after the blast started, which is the only evidence these people
    // were texted at all. So they ARE on the send list, and saying otherwise
    // here would be the screen lying about who is about to get a text — which
    // is the whole class of bug this wave exists to end. It is stated as what
    // it is, and the send asks before it goes.
    if (maybeSentRows.length > 0) {
      lines.push(`${maybeSentRows.length} of the never-reached already have a text from us dated after this campaign started — they were probably texted just before the run stopped and the record never caught up. The record says they got nothing, so sending the rest WOULD text them again. Open “Check first” and read those conversations before you send.`);
    }
    if (preSkippedTotal > 0) {
      lines.push(`${preSkippedTotal} excluded before the first text: ${preSkippedParts.join(', ')}.`);
    }
    if (campaign.abortedReason) {
      lines.push(`The run stopped early: ${campaign.abortedReason}`);
    }
    return { tone, head, lines };
  });

  // ══════════════════════════════════════════════════════════════════════
  // WATCHING IT GO OUT — the three minutes a 181-person blast is in flight
  // ══════════════════════════════════════════════════════════════════════
  // Sam watches this on a phone while it sends, so for those three minutes
  // this panel IS the product: how far in it is, what the line accepted,
  // what bounced at the door, how long is left — and the brake.
  //
  // The clock ticks ONLY while a run is live and is torn down the moment it
  // ends: a drill left open on a Tuesday afternoon must not re-render once a
  // second until the tab is closed.
  //
  // It also ticks while somebody ELSE holds the send lease, which the old
  // condition could not see: campaignRun.active is false on the device that
  // is only watching, so "started 40 seconds ago" would have frozen at the
  // number it happened to mount with — on the exact screen whose whole job is
  // to convince a second person to wait.
  let nowMs = $state(Date.now());
  $effect(() => {
    if (!campaignRun.active && !leaseRawHeld) return;
    const t = setInterval(() => { nowMs = Date.now(); }, 1000);
    return () => clearInterval(t);
  });

  // Pace is measured from WHEN THIS SCREEN STARTED WATCHING, never from a
  // start time it never saw — the composer closes itself and opens the drill
  // mid-run, and a rate computed against an invented origin is a lie that
  // reads like precision.
  let watch = $state({ id: null, at: 0, done: 0 });
  $effect(() => {
    const id = campaignRun.active ? campaignRun.campaignId : null;
    if (id === watch.id) return;
    watch = { id, at: Date.now(), done: campaignRun.done };
    // A brake pressed on the LAST run is not a brake pressed on this one.
    stopAskedAt = 0;
  });

  const live = $derived.by(() => {
    if (!campaignRun.active) return null;
    const total = campaignRun.total || 0;
    const done = campaignRun.done || 0;
    const failed = campaignRun.failed || 0;
    const skipped = campaignRun.skipped || 0;
    // The runner counts a mid-run opt-out as `done` — it was PROCESSED, not
    // attempted. Accepted is what survives removing the two things that were
    // never a delivery attempt.
    const accepted = Math.max(0, done - failed - skipped);
    const left = Math.max(0, total - done);
    const sinceDone = done - (watch.done || 0);
    const secs = (nowMs - (watch.at || nowMs)) / 1000;
    // Refuse to state a rate off two data points. "Measuring" is honest; "4
    // minutes left" extrapolated from 1.2 seconds of observation is not.
    const measurable = sinceDone >= 3 && secs >= 5;
    const perMin = measurable ? (sinceDone / secs) * 60 : 0;
    const etaSec = perMin > 0 ? (left / perMin) * 60 : 0;
    const dl = Number(campaignRun.delivered);
    // ── THE REASON A HUMAN PRESSES STOP ──
    // Nobody watches a progress figure for three minutes and decides. What
    // they can act on is a rate of failure that is not normal: a suspended
    // account, an unverified sender, a carrier blocking the whole line. Those
    // fail EVERY message, and at one send a second the difference between
    // noticing at 8 and noticing at 181 is the entire cost of the blast plus
    // a list of people who never heard from Sam. Three failures is enough to
    // stop being a coincidence; a third of the attempts is enough to stop
    // being a few bad numbers.
    const attempts = Math.max(0, done - skipped);
    const failShare = attempts > 0 ? failed / attempts : 0;
    const alarm = failed >= 3 && failShare >= 1 / 3;
    return {
      total, done, failed, skipped, accepted, left,
      attempts, alarm,
      failPct: Math.round(failShare * 100),
      pct: total ? Math.round(done / total * 100) : 0,
      perMin, etaSec, measurable,
      // Present only if the runner tracks receipts live. Absent ≠ zero.
      delivered: Number.isFinite(dl) ? dl : null,
      // WHOSE run this is. The old strip said "Sending 12/181" on whatever
      // record happened to be open, so opening an October blast during a
      // December send read as if October were going out again. A retry fired
      // from this drill is a NEW campaign id, so both cases are real.
      mine: campaignRun.campaignId === campaignId,
      name: campaignRun.name || 'Campaign'
    };
  });

  function etaText(sec, measurable) {
    if (!measurable || !(sec > 0)) return 'measuring';
    if (sec < 45) return 'under a minute';
    const m = Math.round(sec / 60);
    return 'about ' + m + ' min';
  }

  // A live region that updates once a second is not an instrument, it is
  // chatter — a screen reader would read four figures 181 times. This string
  // changes only when the run crosses a tenth, so the panel announces about
  // ten times across a blast, which is what a person actually wants to know.
  const liveAnnounce = $derived.by(() => {
    if (!live) return '';
    const step = Math.floor(live.pct / 10) * 10;
    return `Sending: ${step}% done, ${live.done} of ${live.total} attempted, ${live.failed} failed.`;
  });

  // ── THE BRAKE ──
  // A blast cannot be recalled, so stop is the only control on this screen
  // that can still prevent harm. It is therefore never behind a confirmation:
  // a confirm step on a brake values symmetry over the people still queued.
  //
  // The runner owns the loop; the drill can only ask. If campaigns.svelte.js
  // exposes no brake, NOTHING here pretends otherwise — the panel states the
  // only halt that actually exists and what it costs.
  // Looked up through a variable key, never `campaignsApi.stopCampaign`
  // written out: a literal property access on a module namespace is resolved
  // AT BUILD TIME, so rollup emits "stopCampaign is not exported by
  // campaigns.svelte.js" on every build until it exists — a standing warning
  // that trains people to ignore warnings. Indirection keeps the probe honest
  // and the build clean, and it picks the brake up the moment it lands.
  const BRAKE_EXPORTS = ['stopCampaign', 'abortCampaign', 'haltCampaign', 'cancelCampaign', 'requestStop'];
  const stopFn = $derived.by(() => {
    for (const key of BRAKE_EXPORTS) {
      const f = campaignsApi[key];
      if (typeof f === 'function') return f;
    }
    return null;
  });
  // The OTHER shape a runner is likely to ship, because campaignRun is already
  // module-level $state the loop can read between sends: a flag rather than a
  // function. THE KEY EXISTING IS THE CONTRACT — campaignRun is a hand-written
  // state literal in campaigns.svelte.js, so `stopRequested` is on it only if
  // somebody put it there, and the only reason to put it there is to check it
  // in the loop. Probed with `in` so a runner that has not shipped one leaves
  // this false and the panel keeps telling the truth about having no brake.
  const stopFlag = $derived(!stopFn && ('stopRequested' in campaignRun));
  const canStop = $derived(!!stopFn || stopFlag);
  let stopping = $state(false);
  // WHEN the brake was pressed, so the panel can call out a brake that did not
  // work. Both shapes above are a REQUEST to a loop this screen does not own,
  // and a request that is ignored looks exactly like a request that was never
  // made — except that the texts keep going out. Six seconds is five sends at
  // the runner's one-per-second throttle: long enough not to fire on the
  // in-flight message, short enough to matter.
  let stopAskedAt = $state(0);
  const STOP_GRACE_MS = 6000;
  const stopIgnored = $derived(
    !!live && stopAskedAt > 0 && (nowMs - stopAskedAt) > STOP_GRACE_MS
  );
  async function stopRun() {
    if (!canStop || stopping) return;
    stopping = true;
    stopAskedAt = Date.now();
    try {
      if (stopFn) await stopFn();
      else campaignRun.stopRequested = true;
      toast.warn('Stopping. Everyone already texted has it — that cannot be taken back. The rest show as never reached.');
    } catch (e) {
      toast.error(actionFailed('stop the run', e));
    } finally {
      stopping = false;
    }
  }

  // ══════════════════════════════════════════════════════════════════════
  // THE SEND LEASE — read-only here, and it FAILS CLOSED
  // ══════════════════════════════════════════════════════════════════════
  // `campaignRun.active` is module-local $state: ONE TAB'S MEMORY. Sam's
  // phone and the sales laptop each held a copy, both read false, and both
  // sent the whole list to 229 real people. `disabled={campaignRun.active}`
  // on the resume button below was therefore never a guard against a second
  // device — it only ever stopped a second click on the SAME screen.
  //
  // The shared claim belongs to campaigns.svelte.js. This screen reads it and
  // builds nothing: two locks disagreeing is the original bug with extra
  // steps. Probed through a VARIABLE key for the same reason the brake above
  // is — a literal namespace property read is resolved at build time and
  // would emit "not exported by" on every build until the lock lands.
  //
  // EVERY UNKNOWN BLOCKS. The wipe guard elsewhere in this app fails OPEN
  // because refusing a write takes a cleaner offline mid-shift. This one
  // fails CLOSED: a customer who never gets the blast costs one follow-up,
  // and a customer who gets it twice usually answers STOP.
  const LEASE_STATES = ['sendLease', 'campaignLease', 'campaignLock', 'sendLock', 'runLease'];
  // Read-only verbs ONLY — nothing on this list may ACQUIRE. A probe that
  // runs once a second must never be able to take the lock it is reading.
  const LEASE_READERS = ['readSendLease', 'sendLeaseState', 'campaignLeaseState', 'leaseState', 'describeLease'];
  const HELD_WORDS = new Set(['held', 'holding', 'locked', 'busy', 'sending', 'active', 'claimed', 'taken']);
  const FREE_WORDS = new Set(['free', 'idle', 'open', 'none', 'released', 'clear', 'available', 'unlocked']);
  // Longer than any legal run — 500 recipients at ~1.4s each is about twelve
  // minutes, so past this the claim is odd and the panel says so.
  const LEASE_ODD_SEC = 15 * 60;

  function leaseRaw() {
    for (const k of LEASE_STATES) {
      const v = campaignsApi[k];
      if (v && typeof v === 'object') return v;
    }
    for (const k of LEASE_READERS) {
      const f = campaignsApi[k];
      if (typeof f !== 'function') continue;
      try {
        const v = f();
        // An async reader cannot be consumed from a derived, and awaiting one
        // here would paint a stale answer. Absent is safer than stale.
        if (v && typeof v === 'object' && typeof v.then !== 'function') return v;
      } catch { return { status: 'unknown' }; }
    }
    for (const k of ['lease', 'lock']) {
      const v = campaignRun[k];
      if (v && typeof v === 'object') return v;
    }
    if ('leaseHolder' in campaignRun || 'leaseBy' in campaignRun || 'lockedBy' in campaignRun) return campaignRun;
    return null;
  }

  const firstOf = (o, keys) => {
    for (const k of keys) {
      const v = o[k];
      if (v !== undefined && v !== null && v !== '') return v;
    }
    return null;
  };

  function leaseMs(v) {
    if (v == null) return null;
    if (typeof v === 'number' && Number.isFinite(v)) return v < 1e11 ? v * 1000 : v;
    const t = Date.parse(String(v));
    return Number.isFinite(t) ? t : null;
  }

  // Held-ness alone, read straight off the source. The clock gates on this
  // and the `lease` derived consumes the clock, so routing the effect through
  // `lease` would close a loop.
  const leaseRawHeld = $derived.by(() => {
    const raw = leaseRaw();
    if (!raw) return false;
    const word = String(firstOf(raw, ['status', 'state']) ?? '').toLowerCase();
    if (HELD_WORDS.has(word)) return true;
    if (FREE_WORDS.has(word)) return false;
    const flag = firstOf(raw, ['held', 'locked', 'busy', 'claimed']);
    if (typeof flag === 'boolean') return flag;
    return !!firstOf(raw, ['holder', 'holderName', 'by', 'owner', 'lockedBy', 'leaseBy', 'leaseHolder']);
  });

  const lease = $derived.by(() => {
    const now = nowMs;   // tick, so the age below re-reads
    const raw = leaseRaw();
    // NO LOCK LAYER AT ALL. Not an error — this is the state the app shipped
    // in, and it is exactly the state that double-sent.
    if (!raw) return { layer: false, held: false, mine: false, unknown: false, holder: '', ageSec: 0, hasAge: false, campaignId: null, stale: false };

    const word = String(firstOf(raw, ['status', 'state']) ?? '').toLowerCase();
    const flag = firstOf(raw, ['held', 'locked', 'busy', 'claimed']);
    const holderRaw = firstOf(raw, ['holder', 'holderName', 'by', 'owner', 'ownerName', 'lockedBy', 'leaseBy', 'leaseHolder', 'user', 'userName', 'device', 'deviceName']);
    const holder = typeof holderRaw === 'string' ? holderRaw.trim() : '';
    const since = leaseMs(firstOf(raw, ['since', 'at', 'startedAt', 'acquiredAt', 'claimedAt', 'heartbeatAt', 'updatedAt', 'ts']));
    const cid = firstOf(raw, ['campaignId', 'id']) ?? null;
    // THE LOCK LAYER'S OWN SENTENCE. campaigns.svelte.js answers 'unknown' for
    // two states that are nothing alike, and it says which one it is:
    //
    //   "The account has not finished loading…"   nobody is sending. Wait a beat.
    //   "…a send lock this app cannot read."      NOBODY can send until an
    //                                             owner clears it in the console.
    //
    // Both used to be painted as "another device may be sending right now".
    // For the first that is a FALSE ALARM ABOUT A SECOND DEVICE — which is
    // precisely the thought that ends with a person picking up a second
    // device. So the layer's own words win whenever it has any.
    const why = String(firstOf(raw, ['why', 'reason', 'detail', 'message']) ?? '').trim();
    // When the claim lapses if the holder never speaks again. It is renewed
    // while a run is alive, so this is a floor on the wait, never a countdown
    // to a button — nothing on this screen unlocks when it passes.
    const until = leaseMs(firstOf(raw, ['expiresAt', 'until', 'expires', 'validUntil']));

    let held = null;
    if (word) {
      if (HELD_WORDS.has(word)) held = true;
      else if (FREE_WORDS.has(word)) held = false;
    }
    if (held === null && typeof flag === 'boolean') held = flag;
    if (held === null && holder) held = true;
    // A lock layer present but saying nothing readable. Unknown blocks:
    // reading a lock we do not understand as "free" is the exact failure that
    // texts people twice.
    const unknown = held === null;
    held = held === true;

    // Only an explicit self-flag, or a claim naming the campaign this tab is
    // actively running, counts as OURS. Everything else reads as somebody
    // else's, which blocks — and that costs nothing, because a tab that
    // really is sending is already blocked by campaignRun.active.
    const selfFlag = firstOf(raw, ['mine', 'isMine', 'self', 'isSelf', 'ours']);
    let mine = typeof selfFlag === 'boolean' ? selfFlag : false;
    if (!mine && campaignRun.active && cid != null && cid === campaignRun.campaignId) mine = true;

    const explicitStale = firstOf(raw, ['stale', 'expired', 'dead']);
    const ageSec = since ? Math.max(0, Math.round((now - since) / 1000)) : 0;
    return {
      layer: true, held, mine, unknown, holder, campaignId: cid, why,
      ageSec, hasAge: !!since,
      // How long before the claim lapses on its own if the holder never speaks
      // again. Zero when the layer does not say, and the sentence is simply
      // omitted rather than guessed at.
      clearsSec: until ? Math.max(0, Math.round((until - now) / 1000)) : 0,
      // NEVER a "break the lock" control. Deciding a claim is dead belongs to
      // the lock layer; a second person overruling it from a second screen is
      // the original bug with a confirmation bolted on.
      stale: typeof explicitStale === 'boolean' ? explicitStale : (!!since && ageSec > LEASE_ODD_SEC)
    };
  });

  /** "about 40 seconds" / "about 3 minutes" — a floor on a wait, never a
   *  countdown. Rounded up so it never under-promises. */
  function waitText(sec) {
    if (sec <= 0) return '';
    if (sec < 90) return 'about ' + Math.max(5, Math.ceil(sec / 5) * 5) + ' seconds';
    const m = Math.ceil(sec / 60);
    return 'about ' + m + ' minute' + (m === 1 ? '' : 's');
  }

  function agoText2(sec) {
    if (sec < 10) return 'just now';
    if (sec < 90) return sec + ' seconds ago';
    const m = Math.round(sec / 60);
    if (m < 60) return m + ' minute' + (m === 1 ? '' : 's') + ' ago';
    const h = Math.round(m / 60);
    return h + ' hour' + (h === 1 ? '' : 's') + ' ago';
  }

  // Somebody else is on the line — the state that had no screen.
  const foreignSend = $derived(lease.layer && (lease.unknown || (lease.held && !lease.mine)));
  const foreignLine = $derived.by(() => {
    if (!foreignSend) return '';
    // The lock layer distinguishes "this screen has not loaded yet" from
    // "there is a lock here nobody can read". Its wording is the accurate one;
    // ours is the last resort for a lock layer that says nothing at all.
    if (lease.unknown) return lease.why || 'Another device may be sending right now — this one cannot tell.';
    const who = lease.holder || 'Another device';
    const when = lease.hasAge ? ', started ' + agoText2(lease.ageSec) : '';
    return who + ' is sending this now' + when + '.';
  });

  // HOW THE WAIT ENDS, so it is a wait and not a dead end. The one question
  // after "who" and "when" is "how long, and do I have to do something" — and
  // "I have to do something" is how a person ends up on a second device. The
  // answer is always: nothing to press, it clears itself.
  const foreignClears = $derived.by(() => {
    if (!foreignSend || lease.unknown) return '';
    const w = waitText(lease.clearsSec);
    return w
      ? 'Nothing to press here. The claim renews itself while that run is alive; if that device has already dropped off it releases on its own in ' + w + '.'
      : 'Nothing to press here — the claim releases itself when that run finishes or that device goes quiet.';
  });

  // Why the resume button is dark, in one sentence, always. A disabled button
  // with no reason is what makes a person reach for a second device.
  const sendBlockedWhy = $derived.by(() => {
    if (foreignSend) return foreignLine;
    if (campaignRun.active) return 'This device is already sending a campaign.';
    return '';
  });
  const sendHeld = $derived(foreignSend || campaignRun.active);

  // ══════════════════════════════════════════════════════════════════════
  // ACCEPTED IS NOT DELIVERED
  // ══════════════════════════════════════════════════════════════════════
  // `sent` in a campaign record means one thing only: Twilio's API took the
  // message. Whether a phone ever lit up arrives LATER, on a delivery receipt
  // keyed to the message id (functions/index.js → /twilioStatus, which writes
  // threads/{id}/messages/{sid}.status). Whether a campaign record carries any
  // of that is campaigns.svelte.js's business, not this screen's — so this
  // reads whatever is there and INFERS NOTHING.
  //
  // THE RECEIPT LANDS ON `results.outcomes`, in place. There is no second
  // string: /twilioStatus resolves the sid to a roster slot and upgrades that
  // slot's character up a monotone ladder ( . < o=f < s < u < d ), which is
  // what makes an out-of-order or retried receipt harmless. So the tally is
  // countOutcomes over the same string every roster row is read from, and the
  // two can never disagree. This screen previously read a `results.delivery`
  // string that NOTHING has ever written — so it reported "not recorded" on
  // every blast, for good, while the answer sat in the record beside it.
  //
  // `awaiting` is the honest middle: accepted, no receipt yet. It is not
  // "delivered" and it is not "lost", and on a fresh blast it is where
  // everybody sits. Only the plain-count fallback has to derive it by
  // subtraction; the outcome string states it outright.
  //
  // With no record of any of it the readout says "not recorded" and explains
  // what sent does and does not mean. On a 181-person blast the difference is
  // an unknown number of customers who never got the message and never will —
  // reading "181 sent" as "181 people now know about snow clearing" is the
  // whole failure this instrument exists to prevent.
  const delivery = $derived.by(() => {
    const str = typeof campaign?.results?.outcomes === 'string' ? campaign.results.outcomes : '';
    if (str) {
      const c = countOutcomes(str);
      // A record can carry outcomes and still have heard nothing back: every
      // slot 's'. That is UNKNOWN, not "zero delivered" — the difference
      // between "nothing has come back yet" and "nothing arrived".
      const heard = c.delivered + c.undelivered;
      if (heard > 0) {
        return { known: true, delivered: c.delivered, undelivered: c.undelivered, awaiting: c.awaiting };
      }
      return { known: false, delivered: 0, undelivered: 0, awaiting: c.awaiting };
    }
    const d = Number(campaign?.results?.delivered);
    const u = Number(campaign?.results?.undelivered);
    if (Number.isFinite(d) || Number.isFinite(u)) {
      const dd = Number.isFinite(d) ? d : 0;
      const uu = Number.isFinite(u) ? u : 0;
      return { known: true, delivered: dd, undelivered: uu, awaiting: Math.max(0, stats.sent - dd - uu) };
    }
    return { known: false, delivered: 0, undelivered: 0, awaiting: 0 };
  });

  // WHEN the carrier last said anything. Without this, "0 never arrived" on a
  // blast sent ninety seconds ago reads as good news when it only means the
  // receipts have not landed yet — and a run where the callback is misrouted
  // (a wrong statusCallback URL, an unbound auth token) looks identical to a
  // run where every single message got through.
  const receiptsAt = $derived(campaign?.results?.receiptsAt || '');
  function agoText(iso) {
    if (!iso) return '';
    const ms = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(ms) || ms < 0) return '';
    const mins = Math.round(ms / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + ' min ago';
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return hrs + (hrs === 1 ? ' hour ago' : ' hours ago');
    const days = Math.round(hrs / 24);
    return days + (days === 1 ? ' day ago' : ' days ago');
  }

  // ══════════════════════════════════════════════════════════════════════
  // DID IT MAKE ME MONEY — the ledger
  // ══════════════════════════════════════════════════════════════════════
  // One figure a row, each with the share or rate that gives it meaning, and
  // it reads down to the money. No chart: a blast is six numbers and a
  // direction, and six numbers fit on a phone in a way a plotted line never
  // has. Every dollar here comes out of sms-encoding.js at the MEASURED
  // Canadian all-in rate, not the $0.0083 sticker — on 181 people at three
  // segments that is the difference between quoting $4.50 and the ~$9.77 the
  // bill actually comes to.
  // smsParts, not the module's own smsSegments: the regex counter charges one
  // septet for each of the ten GSM extension characters ({ } [ ] ~ \ | ^ €
  // and form feed) where a carrier charges two, so a body sitting near a
  // boundary is under-counted — and every dollar on this screen is that count
  // times a rate. ONE segment counter in this product, and it is the one that
  // knows the real tables. Declared here, above everything that prices from
  // it, rather than beside the message tab it used to serve.
  const seg = $derived(smsParts(campaign?.body || ''));
  const attemptedCount = $derived(stats.sent + stats.failed);
  const billedSegments = $derived(seg.segments * (isDraft ? roster.length : attemptedCount));
  const blastCost = $derived(segmentCostCAD(billedSegments));
  const returnPerDollar = $derived(
    blastCost > 0 && stats.bookedRevenue > 0 ? stats.bookedRevenue / blastCost : null
  );

  const ledger = $derived.by(() => {
    if (!campaign || isDraft) return [];
    const rows = [];
    const people = (n) => n === 1 ? 'person' : 'people';

    rows.push({
      key: 'texted',
      label: 'Texted',
      value: String(stats.sent),
      sub: stats.failed > 0
        ? `of ${stats.total} queued · ${stats.failed} never made it out of the door`
        : `of ${stats.total} queued`
    });

    // The row this whole scope exists for. "Texted" is the phone line taking
    // the message; THIS is a handset acknowledging it, and the gap between the
    // two is customers who will never hear about snow clearing. The number is
    // a dash — never a zero — until a receipt has actually come back, because
    // a zero here reads as "none of them arrived".
    const when = agoText(receiptsAt);
    rows.push({
      key: 'delivered',
      label: 'Delivered',
      value: delivery.known ? String(delivery.delivered) : '—',
      tone: delivery.known && delivery.undelivered > 0 ? 'red' : '',
      sub: delivery.known
        ? [
            `confirmed by the carrier${when ? ' · last receipt ' + when : ''}`,
            delivery.undelivered > 0 ? `${delivery.undelivered} accepted but never arrived` : '',
            delivery.awaiting > 0 ? `${delivery.awaiting} still to report` : ''
          ].filter(Boolean).join(' · ')
        // Two different silences, and they are not the same problem. One is
        // "give it a minute"; the other is "the receipts are not coming and
        // you cannot tell a delivered blast from a dead one".
        : delivery.awaiting > 0
          ? `no receipts back yet on ${delivery.awaiting} — “texted” means the phone line took it, not that a phone lit up`
          : 'not recorded — “texted” means the phone line took it, not that a phone lit up'
    });

    rows.push({
      key: 'replied',
      label: 'Replied',
      value: String(stats.replied),
      sub: stats.reached > 0
        ? `${stats.replyRate}% of the ${stats.reached} ${people(stats.reached)} who got it`
        : 'nobody was reached'
    });

    // Booked can exceed replied — somebody phones instead of texting back —
    // so the share is stated only when it is arithmetically a share.
    const bookedSub = stats.booked === 0
      ? 'nothing yet'
      : stats.replied > 0 && stats.booked <= stats.replied
        ? `${stats.booked} of the ${stats.replied} who replied went on to book`
        : `${stats.booked} ${stats.booked === 1 ? 'job' : 'jobs'} since it went out`;
    rows.push({ key: 'booked', label: 'Booked', value: String(stats.booked), sub: bookedSub });

    rows.push({
      key: 'cost',
      label: 'Cost',
      value: formatSegmentCost(billedSegments),
      sub: `${billedSegments} ${billedSegments === 1 ? 'text' : 'texts'} at $${SEGMENT_COST_CAD_LOW.toFixed(3)}–$${SEGMENT_COST_CAD.toFixed(3)} all-in — Twilio plus the Canadian carrier fee`
    });

    // MADE stays the booked figure. Swapping the answer to what was collected
    // would change what the word means on a screen an owner reads fast, and
    // the two are different questions: booked is what the blast produced,
    // collected is what has since been paid. So collected rides UNDER it, as
    // provenance, beside how much of the attribution is a stamp and how much
    // is a guess.
    const madeProv = [
      bookingProvenance,
      stats.booked > 0 ? `collected ${money(bookingSplit.collected)}` : ''
    ].filter(Boolean).join(' · ');
    rows.push({
      key: 'made',
      label: 'Made',
      value: money(stats.bookedRevenue),
      tone: stats.bookedRevenue > 0 ? 'green' : '',
      sub: returnPerDollar
        ? `${money(Math.round(returnPerDollar))} back for every $1 of texting`
        : (blastCost > 0 ? `nothing booked yet — it has cost ${formatSegmentCost(billedSegments)}` : 'nothing booked yet'),
      prov: madeProv
    });

    return rows;
  });

  // ══════════════════════════════════════════════════════════════════════
  // THE PEOPLE THIS BUSINESS CAN NO LONGER TEXT
  // ══════════════════════════════════════════════════════════════════════
  // The second most valuable output of a blast, and the one nothing else in
  // the app produces: a hand-off failure or a receipt that never came back is
  // a customer whose number is dead. Left in a roster filter it is a curio;
  // as a work list with the numbers on it, it is an afternoon of phone calls
  // that repairs the book.
  const unreachable = $derived(roster.filter(r => r.failed || r.undelivered));
  // Of those, the ones whose NUMBER is the problem rather than the moment: a
  // landline, a disconnection, a block. A handset that was switched off during
  // one blast is not a bad number and must not be treated as one — that is the
  // whole reason the carrier's error code is carried this far.
  const deadNumbers = $derived(unreachable.filter(r => r.deadNumber));
  const unflaggedDead = $derived(deadNumbers.filter(r => !r.flagged && (r.client || r.lead)));
  // results.failures is capped at ten entries by the runner, so on a big blast
  // the reasons run out before the people do. Say so rather than letting the
  // blanks read as "no reason". Carrier codes are NOT capped that way — they
  // ride on the record per slot — so this only bites the refused-at-send half.
  const failReasonsCapped = $derived(
    stats.failed > (campaign?.results?.failures?.length || 0)
  );
  // Tab-separated so it pastes into a spreadsheet as four columns and into a
  // text field as a readable list. The next move travels with the row: a list
  // of dead numbers with no instruction is a list somebody has to re-diagnose.
  const unreachableText = $derived(
    unreachable.map(r => [
      r.name,
      formatPhone(r.phone) || 'no number on file',
      r.failReason || 'the line refused it',
      r.todo || ''
    ].join('\t')).join('\n')
  );

  // ── Marking a number bad, by hand ──
  // What this DOES is warn: planCampaign counts flagged records and says so
  // before the next blast spends money. It never blocks a send and it never
  // happens automatically — an auto-flag would quietly shrink every future
  // audience on the strength of one bad afternoon.
  let flagBusy = $state(false);
  async function markDeadNumbers() {
    const rows = unflaggedDead;
    if (!rows.length || flagBusy) return;
    flagBusy = true;
    try {
      const n = await flagUnreachable(rows.map(r => ({
        id: r.id, kind: r.kind, reason: { code: r.errorCode, why: r.failReason }
      })));
      toast.success(
        n === 1
          ? 'Marked 1 number as bad — the next campaign will warn you about it.'
          : `Marked ${n} numbers as bad — the next campaign will warn you about them.`
      );
    } catch (e) { toast.error(actionFailed('mark those numbers as bad', e)); }
    finally { flagBusy = false; }
  }
  async function unmarkNumber(row) {
    try {
      await clearUnreachable({ id: row.id, kind: row.kind });
      toast.success('Unmarked — ' + (row.name || 'that number') + ' counts as reachable again.');
    } catch (e) { toast.error(actionFailed('unmark that number', e)); }
  }

  // Never-reached rows that already have an outbound text dated after the
  // blast started — see the checkpoint-gap note on the roster. These are the
  // ONE bucket that must be looked at by a human before anything is re-sent.
  const maybeSentRows = $derived(roster.filter(r => r.maybeSent));

  const bucketRoster = $derived.by(() => {
    if (rosterFilter === 'replied') return roster.filter(r => r.heardBack);
    if (rosterFilter === 'booked')  return roster.filter(r => r.booked);
    if (rosterFilter === 'failed')  return unreachable;
    if (rosterFilter === 'check')   return maybeSentRows;
    if (rosterFilter === 'notsent') return roster.filter(r => r.skipped || r.pending);
    if (rosterFilter === 'quiet')   return roster.filter(isQuiet);
    return roster;
  });
  // Search runs INSIDE the active bucket, so "Replied + ruth" is a question the
  // roster can answer. Digits-only queries match the phone (people search a
  // roster by the last four just as often as by name).
  const filteredRoster = $derived.by(() => {
    const term = q.trim().toLowerCase();
    if (!term) return bucketRoster;
    const digits = term.replace(/\D/g, '');
    return bucketRoster.filter(r =>
      String(r.name || '').toLowerCase().includes(term) ||
      String(r.client?.address || r.lead?.address || '').toLowerCase().includes(term) ||
      (digits.length >= 3 && String(r.phone || '').replace(/\D/g, '').includes(digits))
    );
  });

  const FILTERS = $derived([
    { key: 'all',     label: 'Everyone',    n: roster.length },
    { key: 'replied', label: 'Replied',     n: stats.replied },
    { key: 'booked',  label: 'Booked',      n: stats.booked },
    { key: 'quiet',   label: 'Quiet',       n: roster.filter(isQuiet).length },
    // "Failed" was the hand-off only. A message Twilio accepted and the
    // carrier never delivered belongs in the same bucket: from the business's
    // side both are a customer who did not get the text.
    { key: 'failed',  label: "Can't reach", n: unreachable.length },
    { key: 'check',   label: 'Check first', n: maybeSentRows.length },
    { key: 'notsent', label: 'Not sent',    n: stats.skipped + stats.pending }
  ].filter(f => f.key === 'all' || f.n > 0));

  // ── Quick booking (the money move) ──
  let qsOpen = $state(false);
  let qsClientId = $state(null);
  let qsSeed = $state({ total: 0, service: '', date: '', time: '' });

  function bookFor(row) {
    if (!row.client) { toast.error('Client record is gone'); return; }
    qsClientId = row.client.id;
    qsSeed = {
      total: Number(row.client.total) || 0,
      service: row.client.service || '',
      // A parsed date in their reply pre-fills the scheduler.
      date: row.insight?.cand?.dateISO || '',
      time: row.insight?.cand?.time || ''
    };
    qsOpen = true;
  }

  function textRow(row) {
    if (!row.e164) { toast.error('No phone on file'); return; }
    close();
    location.hash = '#/comms?t=' + encodeURIComponent(threadIdForPhone(row.e164));
  }

  // ══════════════════════════════════════════════════════════════════════
  // "RETRY" IS THE WORD THAT DOUBLE-SENT THE LIST
  // ══════════════════════════════════════════════════════════════════════
  // Two people looked at a screen that said the blast had failed and pressed
  // the only button on it. The button said RETRY, and retry means "do that
  // again" — which on a campaign means "text all 229 of them again".
  //
  // WHAT THIS USED TO DO, and why it is gone: it filtered the roster here
  // (`failed || pending`, minus opt-outs and maybeSent) and fired a WHOLE NEW
  // campaign record at those people. Three things wrong with it. It could not
  // see two roster slots sharing ONE PHONE — slot 3 delivered, slot 9 never
  // attempted, same number: sending slot 9 texts that person twice, and no
  // amount of per-row filtering here catches it. It never checked that the
  // outcome string still lines up with the roster, so one dropped ref and
  // every character after it describes the wrong person. And it left a second
  // record behind, so the original still read "stopped at 100 of 229" forever.
  //
  // campaigns.svelte.js now owns all of that: planResume() claims by PHONE,
  // refuses outright when the record does not line up with itself, and
  // resumeCampaign() writes back into the SAME record at the SAME indices
  // under the SAME lease. This screen does not get a second opinion — a count
  // shown from one reduction and a send performed from another is exactly how
  // a chip comes to lie about a blast.
  //
  // Read off the namespace rather than named-imported, the same rule the brake
  // and the lease follow: campaigns.svelte.js is another owner's file and a
  // named import of something it has not exported yet is a hard error in dev
  // and a rollup error in the build. Absent reads as `undefined`, and the
  // panel then states what is actually true instead of painting a button that
  // does nothing.
  const planResumeFn = $derived(typeof campaignsApi.planResume === 'function' ? campaignsApi.planResume : null);
  const resumeFn = $derived(typeof campaignsApi.resumeCampaign === 'function' ? campaignsApi.resumeCampaign : null);

  // WHAT A RESUME WOULD DO, BEFORE IT DOES IT. planResume is documented pure —
  // it reads the store, sends nothing and writes nothing — which is what makes
  // it safe to call from a derived and what makes the arithmetic on screen the
  // arithmetic that will actually run.
  //
  // FAILS CLOSED at every unknown. No engine, a record that does not line up,
  // a throw — all of them land on `ok: false`, which shows the reason and
  // offers no send button. A customer who never gets the blast costs one
  // follow-up; a customer who gets it twice usually answers STOP.
  const resumePlan = $derived.by(() => {
    if (!campaign || isDraft) return null;
    if (!planResumeFn) {
      return { ok: false, reason: 'This copy of the app cannot work out who already got this message, so it will not send to anybody. Nothing was sent.' };
    }
    try {
      const p = planResumeFn(campaign.id);
      return (p && typeof p === 'object') ? p : { ok: false, reason: 'This device could not read who already got this message, so it will not send. Nothing was sent.' };
    } catch (e) {
      return { ok: false, reason: 'This device could not work out who already got this message, so it will not send. Nothing was sent. (' + (e?.message || e) + ')' };
    }
  });
  // The head count, and the only one on this screen. Zero unless the engine
  // said ok — an unreadable plan is never a number.
  const resumeCount = $derived(resumePlan?.ok ? (resumePlan.send?.length || 0) : 0);
  const resumeCounts = $derived(resumePlan?.counts || null);
  const resumeHeld = $derived(resumePlan?.heldBack || null);
  const resumeLabel = $derived(`Send to the ${resumeCount} who never got it`);

  let resumeBusy = $state(false);
  // NAMED FOR WHAT IT DOES. This was `retryFailed`, and the word retry is the
  // reason there is an incident to fix: it means "do that again", and on a
  // campaign "that" is 229 people. The button above it has already been
  // renamed; the identifier gets renamed too, because a function still called
  // retryFailed is an invitation for the next person to hang a new button off
  // it under the old word.
  async function sendTheRest() {
    if (!campaign || resumeBusy) return;
    // FAILS CLOSED, and in the function rather than only on the button. A
    // disabled attribute is a UI state; this is the actual refusal, and it
    // catches the case where the lease turns over between the render that
    // enabled the button and the tap that fired it.
    if (sendHeld) { toast.error(sendBlockedWhy || 'Sending is held — another device may be sending.'); return; }
    if (!resumeFn) { toast.error('This copy of the app cannot resume a campaign. Nothing was sent.'); return; }
    const plan = resumePlan;
    if (!plan?.ok) { toast.error(plan?.reason || 'There is nobody left to send to on this campaign.'); return; }
    const n = plan.send.length;
    resumeBusy = true;
    try {
      // resumeCampaign re-plans from the record at send time and refuses on
      // everything planResume refuses on, so the store moving between this
      // render and this tap cannot widen the list.
      const record = await resumeFn(campaign.id);
      const sent = Number(record?.results?.sent);
      toast.success(
        `${Number.isFinite(sent) ? sent : n} of the ${n} who never got it have it now` +
        (record?.results?.failed ? ` · ${record.results.failed} still would not go` : '')
      );
      // The resume writes back into THIS record, so there is no new drill to
      // open — the roster and the verdict on screen update in place.
      if (record?.historySaveFailed) {
        toast.warn('Those texts went out — but the record didn\'t save. Do NOT send again.');
      }
    } catch (e) { toast.error(actionFailed('send the rest', e)); }
    finally { resumeBusy = false; }
  }

  // ══════════════════════════════════════════════════════════════════════
  // THE CONTROL THAT REALLY DOES TEXT ALL OF THEM AGAIN
  // ══════════════════════════════════════════════════════════════════════
  // "Reuse as new campaign" sat in the overflow menu one line above "Copy the
  // message", in the same weight, reading like a filing action. It rebuilds
  // the WHOLE audience — every person on this roster, the ones who already
  // have the text included — and drops it in the composer under a Send
  // button. On the day two people were hunting for a way to finish a stalled
  // blast, that is the single most dangerous word on this screen.
  //
  // It keeps existing, because writing next season's blast off last season's
  // is a real job. It is now named for what it does, marked as the dangerous
  // item, and asks first with the head count in the question — the count is
  // the whole point of asking.
  let confirmReuse = $state(false);
  // The acknowledgement gate on the resume — armed only when this screen knows
  // something the send engine does not (see `maybeSentRows`).
  let confirmResume = $state(false);
  // NOTE: capture fields BEFORE close() — closing nulls campaignId, which
  // nulls the `campaign` derived, so reads after close() explode.
  function reuse() {
    confirmReuse = false;
    if (!campaign) return;
    const detail = {
      template: campaign.body,
      name: campaign.name,
      audience: campaign.audienceKey === 'custom' ? 'all' : campaign.audienceKey
    };
    close();
    window.dispatchEvent(new CustomEvent('bulksms:open', { detail }));
  }

  function openDraftInComposer() {
    if (!campaign) return;
    const detail = { draftId: campaign.id };
    close();
    window.dispatchEvent(new CustomEvent('bulksms:open', { detail }));
  }

  async function doDelete() {
    try {
      await deleteCampaign(campaignId);
      toast.success('Campaign record deleted');
      close();
    } catch (e) { toast.error(actionFailed('delete this campaign record', e)); }
  }

  const sampleClient = $derived(roster.find(r => r.client)?.client || { name: 'Jane Doe' });

  function fmtWhen(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) +
      ' · ' + clockTime(d);
  }

  // ── Copy — the two things people retype off this screen ──
  // The template (to rebuild the blast somewhere else, or to hand to whoever
  // writes the next one) and the rendered message (to check it, to paste it
  // into a one-off text). Both were read-only on screen and hand-retyped.
  let copiedKey = $state(null);
  let copyTimer = null;
  async function copy(text, key, label) {
    const v = String(text || '').trim();
    if (!v) return;
    try {
      await navigator.clipboard.writeText(v);
      copiedKey = key;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { copiedKey = null; }, 1600);
      toast.success(label + ' copied');
    } catch { toast.error('Could not copy'); }
  }

  const menuItems = $derived([
    // Danger, and named for the outcome rather than the filing operation.
    // A draft has not gone to anybody, so there is nothing to say "again"
    // about — it reads as the plain copy it is.
    {
      key: 'reuse',
      label: isDraft
        ? 'Copy into a new campaign'
        : `Text this whole list again — all ${roster.length}…`,
      icon: 'send',
      danger: !isDraft,
      onclick: () => { if (isDraft) reuse(); else confirmReuse = true; }
    },
    { key: 'copy',   label: 'Copy the message', icon: 'copy', onclick: () => copy(campaign?.body, 'menu', 'Template') },
    { key: 'delete', label: 'Delete record', icon: 'trash', danger: true, onclick: () => confirmDelete = true }
  ]);

  // ── The quick-facts rail ──
  // Same four-cell rail every other drill carries, answering the campaign's
  // own question: who did this reach, and what came back. A draft has not
  // reached anybody yet, so it reports what it is ABOUT to do instead.
  const facts = $derived.by(() => {
    if (!campaign) return [];
    const aud = campaign.audienceLabel || audienceLabel(campaign.audienceKey);
    if (isDraft) {
      return [
        { label: 'Audience',  value: aud },
        { label: 'Queued',    value: String(roster.length) },
        // Segments are an engineering unit; what a draft owes an operator is
        // the bill. Priced at the all-in Canadian rate, so the number here is
        // the number on the statement.
        { label: 'Costs',     value: formatSegmentCost(seg.segments * roster.length) },
        { label: 'Created',   value: campaign.createdAt ? fmtWhen(campaign.createdAt) : '—' }
      ];
    }
    return [
      { label: 'Audience', value: aud },
      { label: 'Texted',   value: stats.sent + ' of ' + stats.total },
      { label: 'Replied',  value: stats.replied + ' · ' + stats.replyRate + '%' },
      { label: 'Booked',   value: stats.booked > 0 ? stats.booked + ' · ' + money(stats.bookedRevenue) : 'None yet' }
    ];
  });
</script>

<Modal bind:open={() => open, (v) => { if (!v) close(); }} title="" size="lg" onclose={close}>
  {#snippet children()}
    {#if campaign}
      <DrillShell
        eyebrow={isDraft
          ? 'Campaign · draft'
          : (isPartial ? 'Campaign · interrupted '
             : stats.sent === 0 ? 'Campaign · failed '
             : stats.failed > 0 ? 'Campaign · sent with failures '
             : 'Campaign · sent ') + fmtWhen(campaign.sentAt) + (campaign.sentBy ? ' · by ' + campaign.sentBy : '')}
        title={campaign.name}
        accent="indigo"
        amount={isDraft ? String(roster.length) : money(stats.bookedRevenue)}
        amountSub={isDraft ? 'recipients queued' : 'booked since it went out'}
        {menuItems}
        {facts}
        tabs={[
          { key: 'roster',  label: 'Roster',  count: roster.length },
          ...(replyAsk.length ? [{ key: 'replies', label: 'What came back', count: replyCount }] : []),
          // Gated on drafts EXISTING as well as on the campaign having asked a
          // question. A blast that asked nothing can still have replies worth
          // answering — somebody writes one by hand — and hiding the tab that
          // holds them would strand written-and-unsent work behind no door at
          // all, which is the worst thing this flow can do with a draft.
          ...((replyAsk.length || draftRows.length) ? [{ key: 'drafts', label: 'Drafts', count: draftRows.length }] : []),
          { key: 'message', label: 'Message' }
        ]}
        bind:active={tab}
      >
        {#snippet statusRow()}
          <!-- ONE pill vocabulary: flat, hairline-edged, sentence case. Tone
               is the 6px dot — the tinted capsules were the chip zoo. The
               audience moved to the facts rail; this row is state only. -->
          {#if isDraft}
            <span class="pill"><i class="pd"></i>Draft — not sent</span>
          {:else}
            {#if isPartial}
              <span class="pill" data-tone="amber"><i class="pd"></i>Stopped at {campaign.results?.attempted ?? stats.reached} of {stats.total}</span>
            {/if}
            <span class="pill" data-tone="green"><i class="pd"></i>{stats.sent} sent</span>
            {#if stats.failed > 0}<span class="pill" data-tone="red"><i class="pd"></i>{stats.failed} failed</span>{/if}
            {#if stats.skipped > 0}<span class="pill" data-tone="amber"><i class="pd"></i>{stats.skipped} skipped</span>{/if}
            {#if stats.pending > 0}<span class="pill" data-tone="amber"><i class="pd"></i>{stats.pending} never reached</span>{/if}
            {#if stats.booked > 0}<span class="pill" data-tone="green"><i class="pd"></i>{stats.booked} booked</span>{/if}
          {/if}
        {/snippet}

        {#snippet primary()}
          {#if isDraft}
            <Button variant="primary" size="md" onclick={openDraftInComposer}>
              {#snippet icon()}<Icon name="send" size={13} />{/snippet}
              {#snippet children()}Open in composer & send{/snippet}
            </Button>
          {:else if resumeCount > 0}
            <!-- THE PRIMARY ACTION AFTER A PARTIAL RUN IS NOT RETRY.
                 `disabled={campaignRun.active}` was never a guard against a
                 second device — campaignRun is one tab's memory, and the whole
                 double-send happened between two tabs that each read it false.
                 `sendHeld` is the shared claim, and it fails closed: unknown
                 blocks. The label carries the reason when it is dark, because
                 a title attribute on a disabled button shows nothing at all —
                 least of all on the phone this gets pressed from. -->
            {#if confirmResume}
              <!-- The ONE ambiguity the resume engine cannot see. It sends by
                   the record's outcome string; the evidence that these people
                   were already texted is an outbound message in their thread,
                   which is this screen's knowledge and nowhere else. So the
                   number goes in the question and a human answers it. -->
              <ConfirmInline
                open={true}
                label={`${maybeSentRows.length} of these ${maybeSentRows.length === 1 ? 'person may already have this text' : 'people may already have this text'} — the record never caught up, and the send goes by the record. Text all ${resumeCount}, including ${maybeSentRows.length === 1 ? 'that one' : 'those ' + maybeSentRows.length}?`}
                confirmLabel={`Text all ${resumeCount}`}
                onconfirm={() => { confirmResume = false; sendTheRest(); }}
                oncancel={() => confirmResume = false}
              />
            {:else}
              <Button variant="secondary" size="md" loading={resumeBusy}
                      onclick={() => { if (maybeSentRows.length > 0) confirmResume = true; else sendTheRest(); }}
                      disabled={sendHeld || resumeBusy}
                      title={sendBlockedWhy || `Texts only the ${resumeCount} who never got it. Nobody the record shows as already having it is on that list.`}>
                {#snippet icon()}<Icon name="send" size={13} />{/snippet}
                {#snippet children()}{sendHeld ? 'Held — someone else is sending' : resumeLabel}{/snippet}
              </Button>
            {/if}
          {/if}
          <!-- The count is the question. "Are you sure?" is not a
               confirmation for a control that texts 229 people. -->
          <ConfirmInline
            bind:open={confirmReuse}
            label={`Text all ${roster.length} of these people this message again?`}
            confirmLabel="Open the composer"
            onconfirm={reuse}
            oncancel={() => confirmReuse = false}
          />
          <ConfirmInline
            bind:open={confirmDelete}
            label="Delete this campaign record?"
            confirmLabel="Delete"
            onconfirm={doDelete}
          />
        {/snippet}

        <!-- ═══════ SOMEBODY ELSE IS ON THE LINE ═══════
             The screen that did not exist. Two people both wanted the blast
             to finish, both saw a stalled run and one button, and both pressed
             it. Neither did anything wrong — nothing on either screen
             mentioned the other person. So this names WHO and WHEN, in text,
             above the button it darkens: a disabled control with no reason is
             precisely what sends a person to a second device.
             Nothing here can break the lock. Deciding a claim is dead belongs
             to the layer that issued it; a second person overruling it from a
             second screen is the original bug with a confirmation on top. -->
        {#if foreignSend}
          <section class="cdh" role="status">
            <p class="cdh-head">
              <i class="pd" data-tone="amber" aria-hidden="true"></i>
              <span class="cdh-who">{foreignLine}</span>
            </p>
            <p class="cdh-sub">
              {#if lease.unknown}
                This device cannot prove nobody else is mid-send, so sending is held until it can. Nobody
                misses a text because of this — the cost of waiting is one follow-up; the cost of guessing
                wrong is a customer getting the same message twice, and usually answering STOP.
              {:else}
                Sending is held on this device until that run finishes. It is the same list going out from
                there — sending from here would text those people a second time.
                {#if foreignClears}<br />{foreignClears}{/if}
              {/if}
              {#if lease.stale && !lease.unknown}
                <br />That claim is older than any campaign takes to send. If it is genuinely dead the lock releases
                itself; nothing on this screen can or should overrule it from a second device.
              {/if}
            </p>
          </section>
        {/if}

        <!-- ═══════════ THE LIVE PANEL — three minutes on a phone ═══════════
             Every number here is read off campaignRun, which the runner
             updates per recipient. Four positions of ONE figure (how far in,
             what share, what pace, how long left), then the outcome split as
             four ink numbers with a tone dot each. No bar and no line: a bar
             says "some of it is done", which is the one thing the four
             numbers already say better and with the actual head count. -->
        {#if live}
          <section class="cdl" aria-label="Send in progress">
            <p class="sr-only" role="status">{liveAnnounce}</p>
            <header class="cdl-head">
              <span class="cdl-name">
                <span class="cdl-dot" aria-hidden="true"></span>
                Sending {live.mine ? 'this campaign' : '“' + live.name + '”'}
              </span>
              {#if canStop}
                <!-- No confirmation. A brake that asks "are you sure" is a
                     brake that costs the twenty people it was pressed for. -->
                <button class="cdl-stop" type="button" onclick={stopRun} disabled={stopping}>
                  <span class="cdl-stop-sq" aria-hidden="true"></span>
                  {stopping ? 'Stopping' : 'Stop this run'}
                </button>
              {/if}
            </header>

            <!-- ── THE ONE THING WORTH INTERRUPTING FOR ──
                 A suspended account or a blocked line fails every message, and
                 at one send a second the difference between noticing at 8 and
                 noticing at 181 is the whole cost of the blast plus a list of
                 people who never heard from Sam. Stated as two numbers and a
                 direction, in the panel, while it can still be acted on. -->
            {#if live.alarm}
              <p class="cdl-alarm" role="alert">
                <i class="pd" data-tone="red" aria-hidden="true"></i>
                <span class="cdl-alarm-t">
                  <span class="num">{live.failed}</span> of the first <span class="num">{live.attempts}</span> failed — <span class="num">{live.failPct}%</span>.
                  That is not a few bad numbers, it is the line: a suspended account, an unverified sender, or a carrier blocking us.
                  {#if canStop}Stop and read the reason before the other <span class="num">{live.left}</span> go out.{:else}Close this tab to halt it before the other <span class="num">{live.left}</span> go out.{/if}
                </span>
              </p>
            {/if}

            <div class="cdl-four">
              <div class="cdl-cell">
                <span class="cdl-k">Attempted</span>
                <span class="cdl-v"><span class="num">{live.done}</span> <span class="cdl-of">of {live.total}</span></span>
              </div>
              <div class="cdl-cell">
                <span class="cdl-k">Through</span>
                <span class="cdl-v num">{live.pct}%</span>
              </div>
              <div class="cdl-cell">
                <span class="cdl-k">Pace</span>
                <!-- "Measuring" until there is enough of a run to measure. A
                     rate extrapolated from two sends is a made-up number. -->
                <span class="cdl-v">{#if live.measurable}<span class="num">{Math.round(live.perMin)}</span> a minute{:else}measuring{/if}</span>
              </div>
              <div class="cdl-cell">
                <span class="cdl-k">Still to go</span>
                <span class="cdl-v"><span class="num">{live.left}</span> <span class="cdl-of">{etaText(live.etaSec, live.measurable)}</span></span>
              </div>
            </div>

            <ul class="cdl-split">
              <li><i class="pd" data-tone="green" aria-hidden="true"></i><span class="num">{live.accepted}</span> accepted by the line</li>
              <li>
                <i class="pd" data-tone={live.delivered == null ? '' : 'green'} aria-hidden="true"></i>
                {#if live.delivered == null}delivery confirmed later, not live{:else}<span class="num">{live.delivered}</span> confirmed delivered{/if}
              </li>
              <li><i class="pd" data-tone="red" aria-hidden="true"></i><span class="num">{live.failed}</span> failed</li>
              <li><i class="pd" data-tone="amber" aria-hidden="true"></i><span class="num">{live.skipped}</span> skipped — opted out</li>
            </ul>

            {#if campaignRun.current}
              <p class="cdl-cur">Texting {campaignRun.current} now</p>
            {/if}

            <!-- A brake this screen does not own is a REQUEST, and a request
                 that is ignored looks exactly like one that was never made —
                 except that the texts keep going out. Six seconds is five
                 sends at the runner's throttle: past that, say so and name the
                 halt that always works. -->
            {#if stopIgnored}
              <p class="cdl-note cdl-hard" role="alert">
                Stop was pressed and this run is still going. Close this tab or reload the page — that halt always works, and it is the only one left. Everything already sent has gone.
              </p>
            {/if}

            <p class="cdl-note">
              {#if canStop}
                Stop halts the run before the next person. Everyone already texted has it and that cannot be taken back; the rest come back as “never reached” and can be sent whenever you want.
              {:else}
                There is no stop button on this run yet. Closing this tab or reloading the page halts it at whatever text it has reached — that is the only brake there is. Whatever has gone out cannot be recalled, and the record only catches up every tenth send, so the last few may come back as “never reached” having actually got it. Anyone in that state is held out of the retry and listed under “Check first”.
              {/if}
            </p>
          </section>
        {/if}

        <!-- The verdict — on every tab, because it is the record. -->
        {#if verdict}
          <section class="cd-verdict" data-tone={verdict.tone}>
            <p class="cd-verdict-head">
              <span class="cd-verdict-dot" aria-hidden="true"></span>
              {verdict.head}
            </p>
            {#if verdict.lines.length}
              <ul class="cd-verdict-lines">
                {#each verdict.lines as l, i (i)}<li>{l}</li>{/each}
              </ul>
            {/if}
          </section>
        {/if}

        <!-- ═══════════ WHAT IS LEFT — the arithmetic before the tap ═══════════
             The screen the sales guy needed and did not have. He was looking
             at a run that said it had failed, and the only affordance on it
             said RETRY — a word that means "do that again", which on a
             campaign means all 229. So the arithmetic goes ABOVE the button,
             in plain numbers: how many never left, how many already arrived,
             how many can never arrive. Sam has to be able to SEE that sending
             again is safe, not be assured of it.

             ZERO CHARTS, per the design law and because a chart of six numbers
             is a worse instrument than six numbers. Each row is a count and a
             word; tone is the dot only. -->
        {#if resumePlan && (resumeCount > 0 || !resumePlan.ok)}
          <section class="cdz" aria-label="What is left to send">
            <h3 class="cdz-h">
              {#if resumeCount > 0}
                <span class="num">{resumeCount}</span>
                {resumeCount === 1 ? 'person on this list never got the text' : 'people on this list never got the text'}
              {:else}
                There is nothing here to send
              {/if}
            </h3>

            <!-- THE ENGINE REFUSED, AND THAT IS THE ANSWER.
                 planResume refuses when the record does not line up with
                 itself — a roster of 229 against 180 recorded outcomes, an
                 outcome character it does not recognise, a ref with no id.
                 Every one of those means it cannot tell who already got the
                 message, and the ONLY safe response to that is to send to
                 nobody. There is deliberately no override on this screen:
                 an operator who could overrule "I cannot tell" would be
                 pressing exactly the button that texted 229 people twice. -->
            {#if !resumePlan.ok}
              <p class="cdz-safe">{resumePlan.reason}</p>
            {/if}

            {#if resumeCounts}
              <ul class="cdz-rows">
                {#if resumeCount > 0}
                  <li class="cdz-row" data-tone="amber">
                    <span class="cdz-v num">{resumeCount}</span>
                    <span class="cdz-k">never left</span>
                    <span class="cdz-s">Nothing has ever gone out to {resumeCount === 1 ? 'this person' : 'these people'} from this campaign — the run stopped before their turn, or the line refused the hand-off.</span>
                  </li>
                {/if}
                <li class="cdz-row" data-tone="green">
                  <span class="cdz-v num">{resumeCounts.delivered + resumeCounts.awaiting}</span>
                  <span class="cdz-k">already have it</span>
                  <span class="cdz-s">
                    {resumeCounts.delivered} confirmed on a handset{resumeCounts.awaiting ? `, ${resumeCounts.awaiting} accepted and still waiting on a receipt` : ''}.
                    Not on the send list, and cannot be put on it from this screen.
                  </span>
                </li>
                <!-- ═══ UNDELIVERED IS NOT A FAILURE TO RETRY ═══
                     `u` means the carrier accepted the message and the handset
                     never got it: a landline, a disconnected line, a block.
                     Sending it again costs the same money and fails in exactly
                     the same way. This used to sit in a bucket called "Failed"
                     next to a button called "Retry", which is an invitation to
                     spend the money twice for the same nothing. -->
                {#if resumeCounts.undelivered > 0}
                  <li class="cdz-row" data-tone="red">
                    <span class="cdz-v num">{resumeCounts.undelivered}</span>
                    <span class="cdz-k">can never arrive</span>
                    <span class="cdz-s">
                      The carrier took {resumeCounts.undelivered === 1 ? 'it' : 'them'} and no handset ever did — a landline, a dead number, or a block.
                      Texting again costs the same and fails in exactly the same way, so {resumeCounts.undelivered === 1 ? 'it is' : 'they are'} left off the send list on purpose.
                      Phone them, or fix the number on the card.
                    </span>
                  </li>
                {/if}
                {#if resumeHeld?.duplicate?.length}
                  <li class="cdz-row" data-tone="amber">
                    <span class="cdz-v num">{resumeHeld.duplicate.length}</span>
                    <span class="cdz-k">same number as someone who has it</span>
                    <span class="cdz-s">Two cards, one phone. That handset already has this message, so sending the second slot would be the same person's second copy.</span>
                  </li>
                {/if}
                {#if resumeHeld?.optedOut?.length}
                  <li class="cdz-row" data-tone="amber">
                    <span class="cdz-v num">{resumeHeld.optedOut.length}</span>
                    <span class="cdz-k">said STOP</span>
                    <span class="cdz-s">Opted out since this campaign went out. Never texted again, by this button or any other.</span>
                  </li>
                {/if}
                {#if resumeHeld?.noPhone?.length}
                  <li class="cdz-row">
                    <span class="cdz-v num">{resumeHeld.noPhone.length}</span>
                    <span class="cdz-k">no usable number</span>
                    <span class="cdz-s">Nothing on the card to text. Fix the number and they come back onto this list.</span>
                  </li>
                {/if}
                {#if resumeHeld?.gone?.length}
                  <li class="cdz-row">
                    <span class="cdz-v num">{resumeHeld.gone.length}</span>
                    <span class="cdz-k">record deleted</span>
                    <span class="cdz-s">The client or lead card is no longer in the book, so there is nobody left to send to.</span>
                  </li>
                {/if}
                <!-- THE ONE BUCKET THAT IS NOT SAFE, AND IS ON THE LIST.
                     The resume engine reads the record's outcome string; the
                     evidence that these people were actually texted lives in
                     their conversation, which the engine cannot see. So this
                     row is a warning, not a reassurance, and it says so. -->
                {#if maybeSentRows.length > 0}
                  <li class="cdz-row" data-tone="red">
                    <span class="cdz-v num">{maybeSentRows.length}</span>
                    <span class="cdz-k">may already have it</span>
                    <span class="cdz-s">
                      Recorded as never reached, but we have a text to them dated after this campaign
                      started — the record only catches up every tenth send. The record is what the send goes by, so
                      {maybeSentRows.length === 1 ? ' this person is' : ' these people are'} ON the list above and sending would text them a second time.
                      <!-- THE INSTRUCTION HAS TO BE THE TAP. This row used to
                           end with "read those conversations under Check
                           first" — a sentence naming a filter three sections
                           down the sheet that the reader then had to go and
                           find. On a phone that is a scroll, a squint and a
                           second guess, and the control actually under the
                           thumb is the send. The only defensible reading of
                           the day this cost is that the easy tap must be the
                           safe one, so the check is a button and it is here. -->
                      <button class="cdz-go" type="button"
                              onclick={() => { tab = 'roster'; rosterFilter = 'check'; q = ''; }}>
                        Read {maybeSentRows.length === 1 ? 'that conversation' : `those ${maybeSentRows.length} conversations`} first
                      </button>
                    </span>
                  </li>
                {/if}
              </ul>
            {/if}

            {#if resumeCount > 0}
              <p class="cdz-safe">
                Sending goes to those <span class="num">{resumeCount}</span> and only those
                <span class="num">{resumeCount}</span>. Nobody who already has this text is on the list, nobody
                can be added to it from here, and it lands on this same record rather than starting a second one.
              </p>
            {:else if resumePlan.ok || resumePlan.nothingLeft}
              <p class="cdz-safe">{resumePlan.reason || 'Everybody on this campaign has already been texted.'}</p>
            {/if}

            <!-- THE REASON TRAVELS WITH THE DARK BUTTON. A phone shows no
                 tooltips at all, so a title attribute on a disabled control is
                 a reason nobody will ever read. -->
            {#if sendHeld && resumeCount > 0}
              <p class="cdz-held">
                <i class="pd" data-tone="amber" aria-hidden="true"></i>
                <span>{sendBlockedWhy} Sending is held here until it clears.</span>
              </p>
            {:else if resumeCount > 0 && !lease.layer}
              <!-- No shared claim visible at all. Not an error — it is the
                   state the app double-sent in — and the screen refuses to
                   imply a safety it does not have. -->
              <p class="cdz-held">
                <i class="pd" aria-hidden="true"></i>
                <span>
                  This device cannot see whether anyone else is sending. If a second person has this
                  campaign open, check with them first — the two screens do not know about each other.
                </span>
              </p>
            {/if}
          </section>
        {/if}

        {#if tab === 'drafts'}
          <!-- Written, not sent. Every send here is a press on a body a
               person has read. See DraftsPanel.svelte. -->
          <DraftsPanel campaign={campaign} onback={replyAsk.length ? () => tab = 'replies' : null} />
        {:else if tab === 'replies'}
          <!-- The answers to an interest check, counted by the keyword the
               message itself asked for. See CampaignReplies.svelte. -->
          <!-- Routing to Comms belongs to the drill, not the panel: the sheet
               has to CLOSE before the app navigates, or the modal is left
               floating over the inbox it just sent you to. Same textRow the
               roster's Text button uses, so both routes behave identically. -->
          <!-- WRITING belongs to the drill for the same reason routing does:
               the tab strip is this component's state, and answering a tally
               is only one gesture if the screen you land on is the answers. -->
          <CampaignReplies
            campaign={campaign}
            ontext={(r) => textRow({ e164: normalizePhone(r.phone) })}
            onwrite={writeDraftsFor}
          />
        {:else if tab === 'roster'}
          <!-- ═══════════ THE LEDGER — did it make me money ═══════════
               Six rows, one figure each, every figure carrying the share or
               rate that gives it meaning, reading down to the money. This is
               the answer to the only question a campaign record exists to
               answer, so it sits above the roster rather than under it. -->
          {#if ledger.length > 0}
            <section class="cdr" aria-label="What this campaign did">
              <ul class="cdr-rows">
                {#each ledger as row (row.key)}
                  <li class="cdr-row" data-tone={row.tone || ''}>
                    <span class="cdr-k">{row.label}</span>
                    <span class="cdr-v num">{row.value}</span>
                    <span class="cdr-s">
                      {row.sub}
                      <!-- HOW WE KNOW, in the quietest ink on the row. A
                           stamped booking is a fact and an inferred one is a
                           guess about a job nobody stamped; folding them into
                           one figure is how the guess stops being one. -->
                      {#if row.prov}<span class="cdr-p">{row.prov}</span>{/if}
                    </span>
                  </li>
                {/each}
              </ul>
            </section>
          {/if}

          <!-- ═══════════ THE DEAD NUMBERS ═══════════
               The second most valuable output of a blast. A number that
               failed or was accepted and never arrived is not a campaign
               statistic — it is a customer the business has quietly lost
               contact with, and every future reminder and invoice chase to
               them will fail the same silent way. So it is a work list with
               the numbers on it, not a filter you have to think to apply. -->
          {#if unreachable.length > 0}
            <section class="cdu">
              <header class="cdu-head">
                <h3 class="cdu-h">
                  <span class="num">{unreachable.length}</span>
                  {unreachable.length === 1 ? 'customer you can no longer text' : 'customers you can no longer text'}
                </h3>
                <button class="cd-copy" type="button" onclick={() => copy(unreachableText, 'unreach', 'The list')}>
                  <Icon name={copiedKey === 'unreach' ? 'check' : 'copy'} size={11} /> {copiedKey === 'unreach' ? 'Copied' : 'Copy the list'}
                </button>
              </header>
              <p class="cdu-why">
                {#if deadNumbers.length > 0}
                  <span class="num">{deadNumbers.length}</span> of these {deadNumbers.length === 1 ? 'is a number that will never take a text' : 'are numbers that will never take a text'} — a landline, a disconnection, or a block. Fix the number on the card or call them; until then every reminder, confirmation and invoice chase fails the same silent way.
                {:else}
                  Fix the number on the card or phone them — until then every reminder, confirmation and invoice chase fails the same silent way.
                {/if}
              </p>
              <!-- THE TAP THIS SCREEN USED TO INVITE. An undelivered message
                   was accepted, paid for, and went as far as it will ever go.
                   It sat in a bucket called "Failed" next to a button called
                   "Retry", which reads as "press this and they get it" — and
                   the second press costs the same money for the same nothing.
                   Say it here, where the row is, rather than only in the
                   arithmetic panel further up the screen. -->
              {#if stats.undelivered > 0}
                <p class="cdu-why">
                  <span class="num">{stats.undelivered}</span> of {stats.undelivered === 1 ? 'them was' : 'them were'} accepted by the carrier and never reached a
                  handset. Sending the same text again costs the same money and fails in exactly the same way,
                  so {stats.undelivered === 1 ? 'it is' : 'they are'} left off the send list on purpose. A phone call is the only thing that reaches
                  {stats.undelivered === 1 ? 'this customer' : 'these customers'} now.
                </p>
              {/if}
              <ul class="cdu-list">
                {#each unreachable as r (r.kind + ':' + r.id)}
                  <li>
                    <button class="cdu-name" type="button" onclick={() => r.kind === 'lead' ? openLead(r.id) : openClient(r.id)}>
                      {r.name}
                    </button>
                    <span class="cdu-phone mono">{formatPhone(r.phone) || 'no number on file'}</span>
                    <span class="cdu-reason">
                      {r.failReason || (r.undelivered ? 'accepted, then never arrived' : 'the line refused it')}
                    </span>
                    <!-- WHAT TO DO, in the same row as the diagnosis. "30006"
                         is not an instruction; "call them, this number can
                         never receive a text" is. -->
                    {#if r.todo}
                      <span class="cdu-todo">
                        {r.todo}
                        {#if r.flagged}
                          <button class="cdu-undo" type="button" onclick={() => unmarkNumber(r)} title="This number is marked bad — undo that">
                            marked bad · undo
                          </button>
                        {/if}
                      </span>
                    {/if}
                  </li>
                {/each}
              </ul>
              <!-- The one action that survives this screen being closed. It
                   does NOT block anything: planCampaign counts flagged records
                   and warns before the next blast spends money. Pressed by a
                   human, never automatic — a handset switched off during one
                   blast is not a bad number. -->
              {#if unflaggedDead.length > 0}
                <div class="cdu-act">
                  <button class="cd-copy" type="button" disabled={flagBusy} onclick={markDeadNumbers}>
                    <Icon name="flag" size={11} />
                    {flagBusy ? 'Marking' : `Mark ${unflaggedDead.length === 1 ? 'this number' : 'these ' + unflaggedDead.length + ' numbers'} bad`}
                  </button>
                  <span class="cdu-act-why">Warns you before the next campaign spends money texting them. Never blocks a send.</span>
                </div>
              {/if}
              {#if failReasonsCapped}
                <p class="cdu-cap">
                  The record keeps the reason for the first {campaign.results?.failures?.length || 0} failures only; the rest show the generic line.
                </p>
              {/if}
            </section>
          {/if}

          <div class="cd-tools">
            {#if !isDraft}
              <div class="fpills" role="group" aria-label="Filter roster">
                {#each FILTERS as f (f.key)}
                  <button class="fpill" class:on={rosterFilter === f.key} aria-pressed={rosterFilter === f.key} type="button" onclick={() => rosterFilter = f.key}>
                    {f.label} <span class="fpill-n num">{f.n}</span>
                  </button>
                {/each}
              </div>
            {/if}
            {#if roster.length > 6}
              <label class="cd-search">
                <Icon name="search" size={12} />
                <input
                  type="search" bind:value={q}
                  placeholder="Find someone — name, address or number"
                  aria-label="Search this campaign's roster"
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="none"
                  spellcheck="false"
                  enterkeyhint="search"
                />
                {#if q}
                  <button class="cd-search-x" type="button" aria-label="Clear search" onclick={() => q = ''}>
                    <Icon name="close" size={11} />
                  </button>
                {/if}
              </label>
            {/if}
          </div>

          <ul class="cd-roster">
            <li class="cd-row cd-head" aria-hidden="true">
              <span></span>
              <span>Recipient</span>
              <span class="right">Booked</span>
              <span></span>
            </li>
            <!-- Keyed by kind + id: client ids and lead ids are SEPARATE
                 sequences, so a roster holding both can carry two rows with
                 the same numeric id — and a bare (r.id) key makes Svelte
                 throw on duplicate keys and take the whole drill down. -->
            {#each filteredRoster as r (r.kind + ':' + r.id)}
              {@const state = r.failed || r.undelivered ? 'failed'
                : r.skipped || r.pending ? 'notsent'
                : r.booked ? 'booked'
                : r.replied ? 'replied'
                : r.heardBack ? 'convo'
                : isDraft ? 'queued' : 'quiet'}
              <li class="cd-row" data-state={state}>
                <!-- Tone is the dot. The outcome word beside it stays ink, so
                     a roster of 200 people is one column of text with one
                     column of colour beside it — not 200 tinted capsules. -->
                <span class="pd" aria-hidden="true"></span>
                <div class="cd-row-main">
                  <div class="cd-row-top">
                    <button
                      class="cd-name"
                      type="button"
                      onclick={() => r.kind === 'lead' ? (r.lead && openLead(r.id)) : (r.client && openClient(r.id))}
                      title={r.kind === 'lead' ? 'Open lead' : 'Open client'}
                    >
                      {r.name}
                    </button>
                    {#if r.kind === 'lead'}<span class="cd-tag">Lead{r.lead?.status ? ' · ' + r.lead.status : ''}</span>{/if}
                    {#if r.failed}<span class="cd-tag" title={r.failReason}>Failed</span>
                    {:else if r.undelivered}<span class="cd-tag" title={'Twilio accepted this message and the carrier never delivered it. ' + (r.failReason || '') + (r.todo ? ' ' + r.todo : '')}>Never arrived</span>
                    {:else if r.skipped}<span class="cd-tag" title="Opted out before we got to them — deliberately not texted">Skipped · opted out</span>
                    {:else if r.maybeSent}<span class="cd-tag" title="Recorded as never reached, but there is a text to this person dated after the campaign started — they were probably texted just before the run stopped. Left out of the retry until you check.">Check first · may already have it</span>
                    {:else if r.pending}<span class="cd-tag" title="The run stopped before reaching this person — they never got the message">Never reached</span>
                    {:else if r.booked}<span class="cd-tag">Booked</span>
                    {:else if r.replied}<span class="cd-tag">Replied{r.insight ? ' · ' + r.insight.label : ''}</span>
                    {:else if r.heardBack}<span class="cd-tag" title="They answered and you wrote back — the last word on the thread is yours">In convo</span>
                    <!-- We followed up and they have still said nothing. That
                         is not a conversation; calling it one turns a second
                         unanswered text into a warm lead on the screen. -->
                    {:else if r.inConvo}<span class="cd-tag" title="You have texted this person again since the campaign and nothing has come back">Quiet · you followed up</span>
                    <!-- Two different quiets. "A handset acknowledged this and
                         they said nothing" is a real silence worth a follow-up
                         call; "we have not heard from the carrier yet" is not
                         a silence at all. The tag has to tell them apart or a
                         chase list gets built out of receipts that are simply
                         late. -->
                    {:else if r.delivered}<span class="cd-tag" title="A handset acknowledged this one, and nothing came back">Quiet · it arrived</span>
                    {:else if !isDraft}<span class="cd-tag" title={r.awaiting ? 'Accepted by the phone line. No delivery receipt back yet, so whether it arrived is not known.' : ''}>Quiet</span>{/if}
                  </div>
                  <span class="cd-sub">{formatPhone(r.phone) || 'no phone'}{(r.client?.address || r.lead?.address) ? ' · ' + (r.client?.address || r.lead?.address) : ''}</span>
                  <!-- WHAT they actually said. The roster could tell you 42
                       people replied and never once tell you what came back —
                       so the only way to read a campaign's results was to open
                       42 conversations one at a time. -->
                  {#if (r.replied || r.inConvo) && r.thread?.lastMsgPreview}
                    <button class="cd-quote" type="button" onclick={() => textRow(r)} title="Open this conversation">
                      <span class="cd-q-dir">{r.replied ? '“' : '↩'}</span><span class="cd-q-t">{r.thread.lastMsgPreview}</span>{#if r.replied}<span class="cd-q-dir">”</span>{/if}
                    </button>
                  {/if}
                  <!-- The reason travels with the row, for the refused-at-send
                       half AND the accepted-then-never-arrived half. Only the
                       second one carries a carrier code, and only the second
                       one can tell you the number is a landline. -->
                  {#if (r.failed || r.undelivered) && r.failReason}
                    <span class="cd-fail">{r.failReason}{r.todo ? ' ' + r.todo : ''}</span>
                  {/if}
                </div>
                <!-- The money rail: every row's booked revenue on ONE right
                     edge, tabular, so the column reads down to the hero. The
                     figure is the WAY IN to the job it came from; the invoice
                     that job produced — where the booking either became money
                     or did not — is a chip in the action row beside Book and
                     Text, because a second link stacked under the figure would
                     have split one 44px target into two 22px ones. -->
                {#if r.bookedJobs.length > 0}
                  <button class="cd-amt cd-amt-b num" type="button"
                          onclick={() => { close(); openJob(r.bookedJobs[0].id); }}
                          title={r.bookedJobs.length === 1
                            ? (r.bookedRecorded > 0
                              ? 'Open the job this campaign booked'
                              : 'Open the job booked since this campaign went out — it wasn’t tagged to it, so this is a best guess')
                            : r.bookedJobs.length + ' jobs booked since this campaign went out — opens the first'}>
                    {money(r.bookedTotal)}{#if r.bookedJobs.length > 1}<span class="cd-amt-n">×{r.bookedJobs.length}</span>{/if}
                  </button>
                {:else}
                  <span class="cd-amt num" class:muted={!r.booked}>{r.booked ? 'Won' : '—'}</span>
                {/if}
                <div class="cd-row-actions">
                  {#if r.client}
                    <button
                      class="cd-act primary"
                      type="button"
                      onclick={() => bookFor(r)}
                      title={r.insight?.cand ? 'Book — pre-filled with ' + r.insight.cand.label + ' from their reply' : 'Book a job — two taps'}
                    >
                      <Icon name="jobs" size={12} /> <span class="cd-act-t">Book{r.insight?.cand ? ' ' + r.insight.cand.label : ''}</span>
                    </button>
                  {:else if r.lead}
                    <button class="cd-act primary" type="button" onclick={() => openLead(r.id)} title="Open lead — quote, convert, book">
                      <Icon name="leads" size={12} /> <span class="cd-act-t">Lead</span>
                    </button>
                  {/if}
                  {#if r.e164}
                    <button class="cd-act" type="button" onclick={() => textRow(r)} title="Open conversation in Comms">
                      <Icon name="messages" size={12} /> <span class="cd-act-t">Text</span>
                    </button>
                  {/if}
                  <!-- THE LAST STEP THE CAMPAIGN COULD NOT TAKE. A row could
                       say "$340 won" with no route to the bill, so the record
                       stopped one step short of the money it actually made.
                       Whether it is paid is a word, not a colour. -->
                  {#if r.bookedInvId != null}
                    <button
                      class="cd-act"
                      type="button"
                      onclick={() => { close(); openInvoice(r.bookedInvId); }}
                      title={r.bookedInvPaid
                        ? 'Open the invoice this booking produced — it is paid'
                        : 'Open the invoice this booking produced — still outstanding'}
                    >
                      <Icon name="invoices" size={12} />
                      <span class="cd-act-t">#{r.bookedInvId} {r.bookedInvPaid ? 'paid' : 'open'}</span>
                    </button>
                  {/if}
                </div>
              </li>
            {/each}
            {#if filteredRoster.length === 0}
              <li class="cd-empty">
                {#if q.trim()}
                  <p>Nobody here matches “{q.trim()}”{rosterFilter !== 'all' ? ' in this bucket' : ''}.</p>
                  <button class="cd-empty-link" type="button" onclick={() => { q = ''; rosterFilter = 'all'; }}>Clear search, show everyone ({roster.length}) →</button>
                {:else if rosterFilter !== 'all'}
                  <p>Nobody in this bucket.</p>
                  <button class="cd-empty-link" type="button" onclick={() => rosterFilter = 'all'}>Show everyone ({roster.length}) →</button>
                {:else if isDraft}
                  <p>This draft has no recipients queued yet.</p>
                  <button class="cd-empty-link" type="button" onclick={openDraftInComposer}>Pick an audience in the composer →</button>
                {:else}
                  <p>No recipients on this campaign.</p>
                {/if}
              </li>
            {/if}
          </ul>
        {:else}
          <div class="cd-message">
            <section class="cd-msg-block">
              <header class="cd-msg-head">
                <span class="micro">Template — placeholders as written</span>
                <button class="cd-copy" type="button" onclick={() => copy(campaign.body, 'raw', 'Template')}>
                  <Icon name={copiedKey === 'raw' ? 'check' : 'copy'} size={11} /> {copiedKey === 'raw' ? 'Copied' : 'Copy'}
                </button>
              </header>
              <p class="cd-msg-raw mono">{campaign.body}</p>
            </section>
            <section class="cd-msg-block">
              <header class="cd-msg-head">
                <span class="micro">What {sampleClient.name?.split(' ')[0] || 'a client'} received</span>
                <button class="cd-copy" type="button" onclick={() => copy(renderCampaignBody(campaign.body, sampleClient), 'rendered', 'Message')}>
                  <Icon name={copiedKey === 'rendered' ? 'check' : 'copy'} size={11} /> {copiedKey === 'rendered' ? 'Copied' : 'Copy'}
                </button>
              </header>
              <p class="cd-msg-bubble">{renderCampaignBody(campaign.body, sampleClient)}</p>
            </section>
            <dl class="cd-meta">
              <dt>Audience</dt><dd>{campaign.audienceLabel || audienceLabel(campaign.audienceKey)}</dd>
              <!-- Billed on what was ATTEMPTED, not on the roster: a run that
                   stopped at 40 of 200 did not cost 200 people's worth. And
                   priced at the MEASURED Canadian all-in rate — Twilio's
                   $0.0083 sticker plus the carrier pass-through — because
                   quoting the sticker understates a blast by half. -->
              <dt>Cost</dt>
              <dd>
                {formatSegmentCost(billedSegments)} —
                <span class="num">{seg.segments}</span> segment{seg.segments === 1 ? '' : 's'} each,
                {#if isDraft}
                  <span class="num">{billedSegments}</span> if you send it to all {roster.length}
                {:else}
                  <span class="num">{billedSegments}</span> across {attemptedCount} attempted
                {/if}
                · ${SEGMENT_COST_CAD_LOW.toFixed(3)}–${SEGMENT_COST_CAD.toFixed(3)} a text all-in
                {#if seg.encoding === 'UCS-2'}{' · '}unicode: {seg.offenders[0] ? '“' + seg.offenders[0].char + '” drops' : 'drops'} each text to {seg.perSegment} characters{/if}
              </dd>
              {#if preSkippedTotal > 0}
                <dt>Excluded</dt><dd>{preSkippedTotal} before the run — {preSkippedParts.join(', ')}</dd>
              {/if}
              <dt>Created</dt><dd>{fmtWhen(campaign.createdAt)}{campaign.createdBy ? ' · ' + campaign.createdBy : ''}</dd>
              {#if campaign.sentAt}<dt>Sent</dt><dd>{fmtWhen(campaign.sentAt)}{campaign.sentBy ? ' · ' + campaign.sentBy : ''}</dd>{/if}
            </dl>
          </div>
        {/if}
      </DrillShell>
    {:else if open}
      <div class="cd-gone">
        <Icon name="send" size={20} />
        <p>This campaign record no longer exists.</p>
        <Button variant="ghost" size="sm" onclick={close}>{#snippet children()}Close{/snippet}</Button>
      </div>
    {/if}
  {/snippet}
</Modal>

<!-- THE STAMP. quickScheduleJob has taken a campaignId since the attribution
     split was built, and no UI ever passed one — so every booking made from
     this drill landed unstamped and came back as a GUESS, indistinguishable
     from a job the customer would have booked anyway. A booking made from
     inside a campaign is the one case where the attribution is certain. -->
<QuickScheduleModal
  bind:open={qsOpen}
  clientId={qsClientId}
  campaignId={campaign?.id ?? null}
  suggestedTotal={qsSeed.total}
  suggestedService={qsSeed.service}
  suggestedDate={qsSeed.date}
  suggestedTime={qsSeed.time}
  title="Book from campaign"
  subtitle="The job lands on the calendar and counts toward what this campaign booked."
/>

<style>
  /* ONE pill vocabulary — flat, hairline-edged, sentence case. Tone lives in
     the 6px dot; the word beside it stays ink. Matches the quote / invoice
     drills exactly. */
  .pill {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--t-label); font-weight: 600;
    text-transform: none; letter-spacing: 0.01em;
    padding: 3px 0; border-radius: 0;
    color: var(--ink-1); background: transparent;
    border: none;
    white-space: nowrap;
  }
  .pd {
    display: inline-block; flex: none;
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-4);
  }
  .pill[data-tone="green"] .pd { background: var(--green); }
  .pill[data-tone="amber"] .pd { background: var(--amber); }
  .pill[data-tone="red"]   .pd { background: var(--negative); }

  /* ── THE LIVE PANEL ──
     The one moment this drill owns the accent: while a blast is in flight the
     cobalt edge + fill is the only tinted surface on screen, so the eye has
     exactly one place to be. It reverts to hairline ink the second the run
     ends. Four figure cells, then the outcome split — no bar, no line. */
  .cdl {
    display: flex; flex-direction: column; gap: var(--s-3);
    padding: var(--s-3);
    margin-bottom: var(--s-4);
    border: 1px solid var(--accent-edge);
    border-radius: var(--r-xl);
    background: var(--accent-fill);
  }
  .cdl-head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); flex-wrap: wrap; }
  .cdl-name {
    display: inline-flex; align-items: center; gap: 8px; min-width: 0;
    font-size: var(--t-sm); font-weight: 600; color: var(--ink-0);
  }
  .cdl-dot {
    width: 8px; height: 8px; border-radius: 50%; flex: none;
    background: var(--cwc-cobalt-2);
    animation: cdPulse 1.2s ease-in-out infinite;
  }
  @keyframes cdPulse { 0%,100% { opacity: 1; } 50% { opacity: 0.35; } }
  @media (prefers-reduced-motion: reduce) { .cdl-dot { animation: none; } }

  /* The brake. Hairline-edged in the negative tone rather than a solid red
     slab — white on --red measures 2.7:1 and the house has no alarm fills —
     but it is the ONLY control in a tinted live panel, which is what makes it
     findable in one glance. 44px tall everywhere, not just on a phone: this
     is pressed in a hurry. */
  .cdl-stop {
    appearance: none;
    display: inline-flex; align-items: center; gap: 8px;
    min-height: 44px; padding: 8px 16px;
    border: 1px solid color-mix(in srgb, var(--negative) 55%, transparent);
    border-radius: var(--r-lg);
    background: color-mix(in srgb, var(--negative) 12%, transparent);
    color: var(--ink-0);
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    cursor: pointer; white-space: nowrap; flex: none;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .cdl-stop:hover { background: color-mix(in srgb, var(--negative) 20%, transparent); border-color: var(--negative); }
  .cdl-stop:disabled { opacity: 0.6; cursor: default; }
  .cdl-stop-sq { width: 9px; height: 9px; border-radius: 2px; background: var(--negative); flex: none; }

  /* Four positions of one figure: level, share, rate, projection. Wraps to
     two columns on a phone rather than scrolling sideways. */
  .cdl-four {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: var(--s-3);
  }
  .cdl-cell { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .cdl-k { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); white-space: nowrap; }
  .cdl-v {
    font-size: var(--t-sm); font-weight: 600; color: var(--ink-0);
    font-variant-numeric: tabular-nums; font-feature-settings: "tnum";
    min-width: 0; overflow-wrap: anywhere;
  }
  .cdl-of { color: var(--ink-3); font-weight: 500; }

  /* The outcome split — ink words, tone in the 6px dot, same vocabulary as
     the status pills above. */
  .cdl-split {
    list-style: none; margin: 0; padding: 0;
    display: flex; flex-wrap: wrap; gap: 6px var(--s-4);
  }
  .cdl-split li {
    display: inline-flex; align-items: center; gap: 7px;
    font-size: var(--t-label); font-weight: 500; color: var(--ink-2);
  }
  .cdl-split .pd[data-tone="green"] { background: var(--green); }
  .cdl-split .pd[data-tone="amber"] { background: var(--amber); }
  .cdl-split .pd[data-tone="red"]   { background: var(--negative); }
  .cdl-cur { margin: 0; font-size: var(--t-label); color: var(--ink-2); font-weight: 600; overflow-wrap: anywhere; }
  .cdl-note {
    margin: 0; padding-top: var(--s-2);
    border-top: 1px solid var(--line);
    font-size: var(--t-label); line-height: 1.6; color: var(--ink-2);
  }
  /* The brake was pressed and the run did not stop. Ink at full weight, no
     second fill — the panel is already the one tinted surface on screen, and
     a red slab inside a cobalt one is two alarms competing. */
  .cdl-hard { color: var(--ink-0); font-weight: 600; }

  /* The failure alarm. Sits directly under the header so it is above the
     figures rather than buried under them — it is the one line in here that
     asks for a decision. Hairline-topped, dot-toned, no fill. */
  .cdl-alarm {
    margin: 0;
    display: flex; align-items: baseline; gap: 8px;
    font-size: var(--t-label); line-height: 1.6; color: var(--ink-0); font-weight: 500;
  }
  /* The tone dot needs its own rule here: the red-dot selectors above are
     scoped to .pill and .cdl-split, so this one would have rendered as the
     neutral ink grey — an alarm the colour of every other dot on the panel. */
  .cdl-alarm .pd { transform: translateY(-1px); }
  .cdl-alarm .pd[data-tone="red"] { background: var(--negative); }
  .cdl-alarm .num { font-weight: 600; }
  /* A flex item defaults to min-width:auto and will refuse to shrink below its
     content — which on a 375px sheet is how one long sentence pushes the panel
     sideways. */
  .cdl-alarm-t { min-width: 0; overflow-wrap: anywhere; }

  /* ── THE LEDGER ──
     One figure a row on a shared right rail, the share or rate that gives it
     meaning beside it. Hairline-divided, no box, no tint: the numbers are the
     design. Tone appears only as ink colour on the two rows where a colour
     means something (money made, delivery missed). */
  .cdr { margin-bottom: var(--s-4); }
  .cdr-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .cdr-row {
    display: grid;
    grid-template-columns: 84px minmax(64px, auto) minmax(0, 1fr);
    gap: var(--s-3);
    align-items: baseline;
    padding: 10px 2px;
    border-bottom: 1px solid var(--line);
  }
  .cdr-row:last-child { border-bottom: none; }
  .cdr-k { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); white-space: nowrap; }
  .cdr-v {
    font-size: var(--t-md); font-weight: 600; color: var(--ink-0);
    text-align: right; white-space: nowrap;
    letter-spacing: -.008em;
  }
  .cdr-row[data-tone="green"] .cdr-v { color: var(--ink-1); }
  .cdr-row[data-tone="red"]   .cdr-v { color: var(--ink-0); font-weight: 600; }
  .cdr-s { font-size: var(--t-label); line-height: 1.5; color: var(--ink-2); min-width: 0; overflow-wrap: anywhere; }
  /* Provenance: where the figure above came from. Its own line, the lowest
     ink role, tabular where it carries counts. */
  .cdr-p { display: block; font-size: var(--t-xs); color: var(--ink-3); font-variant-numeric: tabular-nums; }

  /* ── SOMEBODY ELSE IS ON THE LINE ──
     Cobalt is this view's one accent and it means "yours, moving". This panel
     means "not yours, do not press", so it sits on the fill ladder with a
     hairline and carries its tone as a single dot. Nothing pulses: a blinking
     panel on the screen of somebody who has just been told to wait is an
     invitation to keep hunting for the button. */
  .cdh {
    display: flex; flex-direction: column; gap: 6px;
    border: 1px solid var(--line);
    background: var(--bg-2);
    border-radius: var(--r-md);
    padding: var(--s-3);
    margin-bottom: var(--s-4);
  }
  .cdh-head { display: flex; align-items: flex-start; gap: 8px; margin: 0; }
  .cdh-head .pd { margin-top: 6px; }
  .cdh-head .pd[data-tone="amber"] { background: var(--amber); }
  /* The holder can be a device string somebody typed, not just "Sam" — an
     unbroken 40-character name is the classic way a status line pushes a
     375px sheet sideways. */
  .cdh-who { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); min-width: 0; overflow-wrap: anywhere; }
  .cdh-sub { margin: 0 0 0 14px; font-size: var(--t-label); line-height: 1.6; color: var(--ink-2); max-width: 68ch; }

  /* ── What is left — the arithmetic before the tap ──
     Figure first, then the word, then the sentence. Reading down the left
     edge gives the counts on their own; reading across gives the reason. No
     plot of any kind: this is six numbers, and six numbers fit on a phone in
     a way a chart never has. */
  .cdz {
    display: flex; flex-direction: column; gap: var(--s-2);
    padding: var(--s-3) 0;
    margin-bottom: var(--s-4);
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
  }
  .cdz-h { margin: 0; font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .cdz-h .num { font-weight: 600; }
  .cdz-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .cdz-row {
    display: grid;
    grid-template-columns: 3.5ch auto minmax(0, 1fr);
    gap: var(--s-2) var(--s-3);
    align-items: baseline;
    padding: 8px 2px;
    border-bottom: 1px solid var(--line);
  }
  .cdz-row:last-child { border-bottom: none; }
  /* Ink-first numbers. Tone lives on the dot everywhere else in this app; a
     count is one of the few places the design law lets it touch the figure,
     and only for the two states that change what a person does. */
  .cdz-v { font-size: var(--t-md); font-weight: 600; color: var(--ink-0); text-align: right; }
  .cdz-row[data-tone="red"] .cdz-v { color: var(--ink-0); font-weight: 600; }
  .cdz-row[data-tone="green"] .cdz-v { color: var(--ink-1); }
  .cdz-k { font-size: var(--t-xs); font-weight: 600; color: var(--ink-1); white-space: nowrap; }
  .cdz-s { font-size: var(--t-label); line-height: 1.55; color: var(--ink-2); min-width: 0; overflow-wrap: anywhere; }
  /* The one accent in this block, spent on the safe tap rather than the send.
     ONE cobalt accent per view: the rails and dots elsewhere on this screen
     are tone, not accent, so this does not compete with anything. */
  .cdz-go {
    display: inline-flex; align-items: center;
    /* An inline-flex box is atomic to the line it sits on, so it is capped at
       the track width and allowed to wrap inside itself. Without this a long
       label is an unbreakable box that pushes the sheet sideways on a phone. */
    max-width: 100%; text-align: left;
    margin-top: 4px;
    padding: 0; border: 0; background: none;
    font: inherit; font-weight: 600; color: var(--accent);
    text-decoration: underline; text-underline-offset: 2px;
    cursor: pointer;
  }
  .cdz-go:hover { color: var(--accent); text-decoration-thickness: 2px; }
  .cdz-safe {
    margin: 0; font-size: var(--t-label); line-height: 1.6; color: var(--ink-1); max-width: 68ch;
  }
  .cdz-safe .num { color: var(--ink-0); font-weight: 600; }
  .cdz-held {
    margin: 0;
    display: flex; align-items: flex-start; gap: 8px;
    border: 1px solid var(--line);
    background: var(--bg-1);
    border-radius: var(--r-md);
    padding: 10px var(--s-3);
    font-size: var(--t-label); line-height: 1.55; color: var(--ink-2);
  }
  .cdz-held .pd { margin-top: 5px; flex: none; }
  .cdz-held .pd[data-tone="amber"] { background: var(--amber); }

  /* ── The dead numbers ── */
  .cdu {
    display: flex; flex-direction: column; gap: var(--s-2);
    padding: var(--s-3) 0;
    margin-bottom: var(--s-4);
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
  }
  .cdu-head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); flex-wrap: wrap; }
  .cdu-h { margin: 0; font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .cdu-why { margin: 0; font-size: var(--t-label); line-height: 1.6; color: var(--ink-2); }
  .cdu-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .cdu-list li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    gap: var(--s-3); align-items: baseline;
    padding: 7px 2px;
    border-bottom: 1px solid var(--line);
  }
  .cdu-list li:last-child { border-bottom: none; }
  .cdu-name {
    appearance: none; background: none; border: none; padding: 0;
    font: inherit; font-size: var(--t-xs); font-weight: 600; color: var(--ink-0);
    text-align: left; cursor: pointer; min-width: 0;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .cdu-name:hover { color: var(--cwc-cobalt-2); text-decoration: underline; }
  .cdu-phone { font-size: var(--t-label); color: var(--ink-1); white-space: nowrap; }
  .cdu-reason { font-size: var(--t-xs); color: var(--ink-3); min-width: 0; text-align: right; overflow-wrap: anywhere; }
  .cdu-cap { margin: 0; font-size: var(--t-xs); color: var(--ink-3); }
  /* What to DO, on its own line under the diagnosis — the row above is three
     columns wide and an instruction squeezed into a 40px gutter is not read. */
  .cdu-todo {
    grid-column: 1 / -1;
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    font-size: var(--t-xs); line-height: 1.5; color: var(--ink-1);
  }
  .cdu-undo {
    appearance: none; background: transparent;
    border: 1px solid var(--line-2); border-radius: var(--r-md);
    color: var(--ink-3); font: inherit; font-size: var(--t-xs); font-weight: 600;
    padding: 2px 9px; cursor: pointer; white-space: nowrap;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .cdu-undo:hover { color: var(--ink-0); border-color: var(--line-3); }
  .cdu-act { display: flex; align-items: center; gap: var(--s-3); flex-wrap: wrap; }
  .cdu-act-why { font-size: var(--t-xs); line-height: 1.5; color: var(--ink-3); min-width: 0; }
  .cdu-act .cd-copy:disabled { opacity: 0.6; cursor: default; }

  /* ── The verdict ──
     Open, hairline-ruled, one semantic dot. Deliberately NOT a coloured
     card: the sentence is what carries the weight, and the 6px dot is the
     only colour it gets — a toned left rail was a second alarm. */
  .cd-verdict {
    display: flex; flex-direction: column; gap: 6px;
    padding: var(--s-3);
    margin-bottom: var(--s-4);
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
  }
  .cd-verdict-head {
    margin: 0;
    display: flex; align-items: baseline; gap: 8px;
    font-size: var(--t-sm); font-weight: 600; color: var(--ink-0);
    line-height: 1.5;
  }
  .cd-verdict-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-4); flex: none;
    transform: translateY(-1px);
  }
  .cd-verdict[data-tone="amber"] .cd-verdict-dot { background: var(--amber); }
  .cd-verdict[data-tone="red"]   .cd-verdict-dot { background: var(--negative); }
  .cd-verdict[data-tone="green"] .cd-verdict-dot { background: var(--green); }
  .cd-verdict-lines {
    list-style: none; margin: 0; padding: 0 0 0 14px;
    display: flex; flex-direction: column; gap: 4px;
  }
  .cd-verdict-lines li {
    font-size: var(--t-xs); line-height: 1.6; color: var(--ink-2);
  }

  /* Buckets on the left, search on the right; they wrap independently so a
     phone gets pills on one line and the field full-width underneath. */
  .cd-tools {
    display: flex; align-items: center; justify-content: space-between;
    gap: var(--s-3); flex-wrap: wrap; margin-bottom: var(--s-3);
  }
  .cd-search {
    display: inline-flex; align-items: center; gap: 7px;
    flex: 1 1 220px; min-width: 0; max-width: 320px;
    padding: 0 10px;
    border: 1px solid var(--line-2);
    border-radius: var(--r-lg);
    color: var(--ink-3);
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .cd-search:focus-within { border-color: var(--cwc-cobalt-2); }
  /* The input below carries `outline: none`, which ties app.css's
     `input:focus-visible` on specificity and beats it on source order — so
     the roster search, a field you reach by Tab in a modal, had no ring at
     all. A 1px border tint on the wrapper is not a ring, and it paints for a
     mouse click too. The real ring goes on the wrapper (a 2px outline around
     a transparent input floating in a pill reads as a box in a box) and is
     drawn inward, because the modal body scrolls and an outward offset gets
     clipped at the pane edge. */
  .cd-search:has(input:focus-visible) { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  .cd-search input {
    appearance: none; flex: 1; min-width: 0;
    background: none; border: none; outline: none;
    color: var(--ink-0); font: inherit; font-size: var(--t-xs); font-weight: 500;
    padding: 8px 0;
  }
  .cd-search input::-webkit-search-cancel-button { display: none; }
  .cd-search-x {
    appearance: none; background: none; border: none; padding: 2px;
    color: var(--ink-3); cursor: pointer; display: inline-flex; flex: none;
  }
  .cd-search-x:hover { color: var(--ink-0); }
  .cd-search-x:active { color: var(--ink-0); }
  /* An 11px glyph in 2px of padding — ~15px, and never bumped at any
     viewport. The painted × stays small (it lives inside the search pill and
     a 44px disc would swell it); the halo takes the real target to 44. */
  .cd-search-x { position: relative; }
  .cd-search-x::after {
    content: '';
    position: absolute;
    top: 50%; left: 50%;
    width: 44px; height: 44px;
    transform: translate(-50%, -50%);
  }

  /* Roster filter pills — flat hairline chips with the family's ONE
     selected treatment: raised neutral fill, no tinted active. */
  .fpills { display: flex; gap: 6px; flex-wrap: wrap; }
  .fpill {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line-2);
    color: var(--ink-2);
    padding: 5px 12px;
    border-radius: var(--r-lg);
    font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer;
    display: inline-flex; align-items: center; gap: 6px;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .fpill:hover { color: var(--ink-0); background: var(--bg-3); }
  .fpill.on { color: var(--ink-0); background: var(--bg-3); border-color: var(--line-3); }
  .fpill-n { font-size: var(--t-xs); background: transparent; padding: 1px 0; border-radius: 0; font-weight: 600; }

  /* CARBON: roster as an open, hairline-divided list — no boxed cards.
     Four rails: state dot · recipient · booked money · actions. Subgrid
     keeps the money column on ONE right edge across every row; the
     fallback is a per-row grid that still lays out correctly. */
  .cd-roster { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .cd-row {
    display: grid;
    grid-template-columns: 10px minmax(0, 1fr) auto auto;
    gap: var(--s-3);
    align-items: center;
    padding: var(--s-3) 2px;
    border-bottom: 1px solid var(--line);
    transition: background-color var(--d-fast) var(--ease-out);
  }
  @supports (grid-template-columns: subgrid) {
    .cd-roster { display: grid; grid-template-columns: 10px minmax(0, 1fr) auto auto; }
    .cd-row { grid-column: 1 / -1; grid-template-columns: subgrid; }
    .cd-empty { grid-column: 1 / -1; }
  }
  .cd-row:last-of-type { border-bottom: none; }
  .cd-row:hover { background: var(--bg-3); }
  /* An <li>, so it is in neither of app.css's press lists: the inner buttons
     got the global opacity dip and the row itself answered a finger with
     nothing. Same fill the hover paints, landing on contact. */
  .cd-row:active { transition-duration: 0s; background: var(--bg-3); }
  .cd-row > .pd { justify-self: center; }
  /* Tone is the dot: outcome per row, one column of colour beside one
     column of text — never 200 tinted capsules. */
  .cd-row[data-state="failed"]  > .pd { background: var(--negative); }
  .cd-row[data-state="notsent"] > .pd { background: var(--amber); }
  .cd-row[data-state="booked"]  > .pd { background: var(--green); }
  .cd-row[data-state="replied"] > .pd,
  .cd-row[data-state="convo"]   > .pd { background: var(--cwc-cobalt-2); }

  /* Column labels — decorative (aria-hidden), hidden on mobile. */
  .cd-head { padding: 2px 2px 6px; }
  .cd-head span { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); letter-spacing: 0; }
  .cd-head:hover { background: transparent; }
  .right { text-align: right; }

  /* The money rail — tabular, right-aligned, muted until it's real money. */
  .cd-amt { font-size: var(--t-xs); font-weight: 600; color: var(--ink-0); text-align: right; white-space: nowrap; }
  .cd-amt.muted { color: var(--ink-4); font-weight: 500; }
  /* The won figure is the way into the job it came from. */
  .cd-amt-b {
    appearance: none; background: none; border: none; padding: 0;
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    cursor: pointer; justify-self: end;
    text-decoration: underline; text-decoration-color: var(--line-3); text-underline-offset: 3px;
    transition: text-decoration-color var(--d-fast) var(--ease-out);
  }
  .cd-amt-b:hover { text-decoration-color: var(--cwc-cobalt-2); }
  .cd-amt-b:active { text-decoration-color: var(--cwc-cobalt-2); color: var(--ink-0); }
  /* The won figure is a link into the job it came from, and it was inline
     text with padding: 0 on every viewport — a ~15px target at the right-hand
     edge of a roster row, i.e. exactly where a thumb reaching across a phone
     lands. Halo, not padding: padding here would break the money column's
     right alignment. */
  .cd-amt-b { position: relative; }
  .cd-amt-b::after {
    content: '';
    position: absolute;
    left: -8px; right: -4px;
    top: 50%; height: 44px;
    transform: translateY(-50%);
  }
  .cd-amt-n { color: var(--ink-3); font-weight: 500; margin-left: 3px; }
  .cd-row-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .cd-row-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .cd-name {
    appearance: none; background: none; border: none; padding: 0;
    color: var(--ink-0); font: inherit; font-size: var(--t-sm); font-weight: 600;
    cursor: pointer; text-align: left;
  }
  .cd-name:hover { color: var(--cwc-cobalt-2); text-decoration: underline; }
  /* CARBON: outcome tags are short ink words — the row's dot carries tone. */
  .cd-tag { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); white-space: nowrap; }
  .cd-sub { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cd-fail { font-size: var(--t-xs); color: var(--negative); }

  /* Their words, on one truncation rail. Reads as a quotation, not a chip —
     the roster is a column of text, and this is more of the same text. */
  .cd-quote {
    appearance: none; background: none; border: none; padding: 0;
    display: flex; align-items: baseline; gap: 3px;
    min-width: 0; max-width: 100%;
    font: inherit; font-size: var(--t-xs); color: var(--ink-2);
    text-align: left; cursor: pointer;
    transition: color var(--d-fast) var(--ease-out);
  }
  .cd-quote:hover { color: var(--ink-0); }
  .cd-q-dir { color: var(--ink-4); flex: none; font-weight: 600; }
  .cd-q-t { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .cd-row-actions { display: flex; gap: 6px; flex-shrink: 0; }
  .cd-act {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    padding: 6px 12px;
    border-radius: var(--r-lg);
    font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer;
    display: inline-flex; align-items: center; gap: 5px;
    /* `transition: all` used to be here. `all` means EVERY animatable
       property, and this same selector changes min-height and padding at the
       phone breakpoint (see the touch block) — so rotating the device, or any
       reflow that re-evaluates the query, animated the box metrics of every
       Book/Text button in a 200-row roster at once. Naming the three
       properties that actually change on hover/press is the whole fix. */
    transition: background-color var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out);
  }
  .cd-act:hover { color: var(--ink-0); background: var(--bg-3); border-color: var(--line-3); }
  /* a11y: white on --cwc-cobalt measures 3.68:1. --accent-solid is the
     same hue one step deeper and clears AA — and the hover is a DEFINED
     lighter fill, not filter: brightness(), which drove it back under. */
  .cd-act.primary {
    color: white;
    background: var(--accent-solid);
    border-color: transparent;
  }
  .cd-act.primary:hover { background: var(--accent-solid-hover); border-color: transparent; }

  .cd-empty { padding: var(--s-5); text-align: center; color: var(--ink-3); font-size: var(--t-xs); list-style: none; display: flex; flex-direction: column; align-items: center; gap: var(--s-2); }
  .cd-empty p { margin: 0; }
  /* The way out of an empty bucket — was a completely unstyled native
     button. Same chip as every other drill's empty-state escape hatch. */
  .cd-empty-link {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 7px 14px;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .cd-empty-link:hover { color: var(--ink-0); background: var(--bg-3); border-color: var(--line-3); }

  .cd-message { display: flex; flex-direction: column; gap: var(--s-4); }
  .cd-msg-block { display: flex; flex-direction: column; gap: 6px; }
  .cd-msg-head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); }
  .cd-copy {
    appearance: none;
    display: inline-flex; align-items: center; gap: 5px;
    background: transparent; border: 1px solid var(--line-2);
    border-radius: var(--r-lg); color: var(--ink-2);
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    padding: 4px 10px; cursor: pointer; white-space: nowrap;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .cd-copy:hover { color: var(--ink-0); background: var(--bg-3); border-color: var(--line-3); }
  .micro { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); text-transform: none; letter-spacing: 0.01em; }
  .cd-msg-raw {
    margin: 0;
    font-size: var(--t-xs); line-height: 1.6; color: var(--ink-2);
    padding: var(--s-3);
    background: var(--bg-2);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    white-space: pre-wrap;
  }
  .cd-msg-bubble {
    margin: 0;
    font-size: var(--t-sm); line-height: 1.55; color: white;
    /* --accent-solid, not the brand cobalt: white on var(--accent) is 3.68:1. */
    background: var(--accent-solid);
    border-radius: var(--r-xl) var(--r-xl) var(--r-sm) var(--r-xl);
    padding: 10px 14px;
    width: fit-content; max-width: 100%;
    white-space: pre-wrap; word-break: break-word;
  }
  /* CARBON: open KV — hairline-divided rows, no box. */
  .cd-meta {
    display: grid;
    grid-template-columns: auto 1fr;
    column-gap: var(--s-4);
    row-gap: 0;
    margin: 0;
  }
  .cd-meta dt { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); letter-spacing: 0.01em; align-self: center; }
  .cd-meta dd { margin: 0; font-size: var(--t-xs); color: var(--ink-1); }
  .cd-meta dt, .cd-meta dd { padding: 7px 0; border-bottom: 1px solid var(--line); }
  .cd-meta dt:last-of-type, .cd-meta dd:last-of-type { border-bottom: none; }

  .cd-gone {
    display: flex; flex-direction: column; align-items: center; gap: var(--s-3);
    padding: var(--s-7); color: var(--ink-3); text-align: center;
  }
  .cd-gone p { margin: 0; font-size: var(--t-sm); }

  /* GATED ON THE POINTER TOO, NOT THE VIEWPORT ALONE. Every 44px floor in
     this block used to key off `max-width: 720px`, and the drill is a MODAL —
     on an iPad or any touchscreen laptop it opens at full desktop width with
     desktop sizing inside, so a 200-row roster's Book / Text buttons stayed
     29px, the filter pills 28px and the copy glyphs 25px, all of them under a
     thumb. Button.svelte and SegmentedTabs.svelte have asked the pointer
     question since they were written. The width clause stays so a narrow
     desktop window keeps the layout it already had. */
  @media (max-width: 720px), (hover: none), (any-pointer: coarse) {
    /* ── The phone build of the three new blocks ──
       375px is the target: nothing scrolls sideways, every figure keeps its
       own line, and the two tappable things in here (stop, a dead number's
       name) are 44px. UNVERIFIED ON A REAL DEVICE — measured in a resized
       desktop viewport only, which is exactly the instrument that has missed
       every mobile defect in this repo before. */
    .cdl-four { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s-3) var(--s-4); }
    .cdl-head { flex-direction: column; align-items: stretch; }
    .cdl-stop { justify-content: center; width: 100%; }
    /* Label left, figure right, the explanation on its own line underneath —
       three columns inside a 375px sheet would put the sub-line in a 40px
       gutter. */
    .cdr-row { grid-template-columns: minmax(0, 1fr) auto; row-gap: 2px; }
    .cdr-s { grid-column: 1 / -1; }
    .cdu-list li { grid-template-columns: minmax(0, 1fr) auto; row-gap: 2px; }
    .cdu-reason { grid-column: 1 / -1; text-align: left; }
    /* The arithmetic keeps its figure+word on one line and drops the sentence
       underneath. Three columns inside a 375px sheet would leave the reason
       — the part that makes the number safe to act on — in a 40px gutter. */
    .cdz-row { grid-template-columns: auto minmax(0, 1fr); row-gap: 3px; }
    .cdz-v { text-align: left; }
    .cdz-s { grid-column: 1 / -1; }
    /* The labels are nowrap on a desktop grid where they own a column. Here
       they share a 375px line with the figure, and the longest of them —
       "same number as someone who has it" — measures within a few pixels of
       the track. A no-wrap label that overshoots does not clip, it pushes the
       whole sheet sideways, so on a phone the label wraps rather than betting
       the page's horizontal scroll on a font metric. */
    .cdz-k { white-space: normal; overflow-wrap: anywhere; }
    /* The safe tap is a real tap target on the device this gets pressed from. */
    .cdz-go { min-height: 44px; padding: 8px 0; }
    .cdh-sub { margin-left: 0; }
    .cdu-name { min-height: 44px; display: inline-flex; align-items: center; }
    /* Undo is a real tap target, not a 16px word beside a sentence. */
    .cdu-undo { min-height: 44px; padding: 10px 14px; }
    /* The alarm keeps its dot on the first line rather than letting a wrapped
       sentence push it out of the row. */
    .cdl-alarm { align-items: flex-start; }

    /* Stack: dot · name/state · money on the top line, actions underneath.
       Flex on the list kills the subgrid so the row grid below wins. */
    .cd-roster { display: flex; flex-direction: column; }
    .cd-row { grid-template-columns: 10px minmax(0, 1fr) auto; row-gap: var(--s-2); }
    .cd-head { display: none; }
    .cd-row-actions { grid-column: 2 / -1; justify-content: flex-start; }
    /* Book / Text are the two actions that turn a blast into money — they
       do not get to be 28px tall on a phone. */
    .cd-act { min-height: 44px; padding: 10px 14px; }
    .fpill { min-height: 44px; padding: 8px 14px; }
    .cd-empty-link { min-height: 44px; }
    .cd-copy { min-height: 44px; padding: 10px 14px; }
    .cd-search { flex: 1 1 100%; max-width: none; }
    .cd-search input { padding: 12px 0; }
    .cd-quote { min-height: 28px; align-items: center; }
    /* Recipient names are tap targets too. */
    .cd-name { min-height: 44px; display: inline-flex; align-items: center; }
  }
</style>
