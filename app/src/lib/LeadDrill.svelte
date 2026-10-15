<script>
  import { salesOptions, ownerName, keyOf } from './people.js';
  import { jobNoun } from './trades.js';
  import { store, updateLead, updateClient, setLeadStatus, convertLeadToClient, createQuote, patchData } from './store.svelte.js';
  import { mapsUrl } from './maps.js';
  import { openQuote, openCampaign } from './drills.svelte.js';
  import { formatPhone, normalizePhone, threadForLead, threadForPhone, startThreadsSubscription, inAppTexting } from './comms.svelte.js';
  import { gmailCompose } from './emailTemplates.js';
  // THE DELIVERY LADDER, read through its own reader — never by branching on
  // the raw outcome character.
  import { outcomeMeta, sidAt, undeliveredReason } from './campaigns.svelte.js';
  // THE ONE ROSTER WALK, in the conversation pane's module block. This drill
  // used to carry a private copy that probed a `campaignsForRecipient` export
  // campaigns.svelte.js has never shipped.
  import { campaignsForPhone } from './comms/ConversationPane.svelte';
  // CONSENT, FROM THE ONE LEAF — lib/consent.js, driven directly by
  // v2/scripts/consent.test.mjs and read by every surface that shows a person.
  import { reachOf, reachAt } from './consent.js';
  import OptOutChip from './OptOutChip.svelte';
  // quoteValue is THE precedence for what a proposal is worth (override →
  // stamped grand → computed from the lines). The lead's own `total` is a
  // hand-typed asking price and drifts from the quote the customer was
  // actually sent the moment anybody edits a line.
  import { relativeDay, money, initials, colorFor, quoteValue, toDateString, whoLabel, greetName } from './format.js';
  import { STAGE_META } from './leadStages.js';
  import ThreadIntel from './ThreadIntel.svelte';
  import Modal, { isSheetViewport, watchSheetViewport } from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import DrillShell from './DrillShell.svelte';
  import InlineEdit from './InlineEdit.svelte';
  import ActivityFeed from './ActivityFeed.svelte';
  // THE AUDIT TRAIL. One reconstruction of a record's life, shared with the
  // job, invoice and client drills, so the same stamp reads the same way on
  // every screen that shows it.
  import { auditForLead, summarize } from './audit.js';
  import ConfirmInline from './ConfirmInline.svelte';
  import SendComposer from './SendComposer.svelte';
  import QuickScheduleModal from './QuickScheduleModal.svelte';
  import { toast } from './toast.svelte.js';
  import { timingShort } from './leadTiming.js';
  import { estimateItems } from './leadEstimate.js';
  import ReferralBlock from './ReferralBlock.svelte';
  import LeadReply from './LeadReply.svelte';
  import { newDocumentTax } from './pay.js';
  import { invoiceTotals, moneyCents } from './format.js';
  // ONE ERROR VOICE. firestore.js turns whatever was thrown into one sentence
  // naming the action and the reason; nothing here prints raw exception text.
  //
  // AND ONE SENTENCE PER FAILURE. Every catch below is guarded on `toasted`
  // (firestore.js:547): the store's own classifier sets that flag only when it
  // has already put a sentence on screen, so an unguarded `toast.error` here
  // would stack a second one for the same write. The guard is not `cwc` —
  // that is stamped on every classified error including the silent ones, whose
  // sentence this drill still owes.
  import { actionFailed } from './firestore.js';

  // A lead assigned to a salesperson is their sale when it converts: web
  // leads on their online rate, everything else on their direct rate.
  function assignedSoldBy(lead) {
    if (!lead?.assignedTo) return null;
    const person = keyOf(lead.assignedTo);
    const want = lead.webLead ? 'online' : 'direct';
    const opts = salesOptions().filter((o) => o.person === person);
    return (opts.find((o) => o.channel === want) || opts[0])?.soldBy || null;
  }

  // Post-conversion quick-schedule state. After Ian converts a quoted lead
  // to a client, we open this modal pre-filled with the lead's price/service/
  // soldBy so they can book the first clean in two taps.
  let quickScheduleOpen = $state(false);
  let quickScheduleClientId = $state(null);
  let quickScheduleSeed = $state({ total: 0, service: '', soldBy: null });

  let { leadId = $bindable(null), onClient = null } = $props();

  const open = $derived(leadId !== null);
  const lead = $derived(leadId !== null ? store.leads.find(l => l.id === leadId) : null);

  // Existing quote linked to this lead (by leadId, or by name match for
  // legacy quotes that pre-date the link field).
  const linkedQuote = $derived.by(() => {
    if (!lead) return null;
    const byId = store.quotes.find(q => q.leadId === lead.id);
    if (byId) return byId;
    if (lead.name) {
      const byName = store.quotes.find(q =>
        (q.contactName || q.clientName || '').toLowerCase().trim() === String(lead.name).toLowerCase().trim()
      );
      if (byName) return byName;
    }
    return null;
  });
  // What that proposal is actually worth, through the ONE precedence every
  // other money surface in the app uses. The drill showed the quote's number
  // and never its value: a lead whose quote had been edited up read the old
  // asking price on this screen and the new grand everywhere else.
  const linkedQuoteValue = $derived(linkedQuote ? quoteValue(linkedQuote) : 0);
  // The lead's hand-typed price against the quote that was really sent. When
  // they disagree, the QUOTE is the truth — it is the document the customer
  // holds — and this drill says so instead of quietly showing two numbers on
  // two screens.
  const quoteDrift = $derived(
    linkedQuote && linkedQuoteValue > 0 && Number(lead?.total) > 0 &&
    Math.abs(linkedQuoteValue - Number(lead.total)) >= 1
  );
  // THE HERO NUMBER, FROM THE DOCUMENT THAT EXISTS. When a quote is linked,
  // its quoteValue is what the customer was actually sent and what every
  // other money surface reports; the lead's typed `total` is an asking price
  // that stops being true the moment a line is edited. Same number here as in
  // QuoteDrill, the chase queue and the pipeline — one fact, one value.
  const heroMoney = $derived.by(() => {
    if (linkedQuoteValue > 0) {
      return { amount: money(linkedQuoteValue), sub: 'quote #' + (linkedQuote.num ?? linkedQuote.id) };
    }
    if (Number(lead?.total) > 0) return { amount: money(lead.total), sub: 'asking price · no quote yet' };
    return { amount: null, sub: null };
  });

  // THE CONVERSATION THAT CREATED THIS LEAD. `threadForLead` matches on the
  // server-stamped `matchedKind`/`matchedId` pair, which only exists when the
  // matcher resolved an inbound text to a lead that was already on the books.
  // A lead CREATED by that text — the ordinary case for anything that came in
  // by SMS — has no such stamp, so the record sat one field away from its own
  // conversation and the drill said nothing. A lead with no path back to its
  // own conversation is the most common dead end in the product; the number
  // closes it.
  const leadThread = $derived(
    lead ? (threadForLead(lead.id) || (lead.phone ? threadForPhone(lead.phone) : null)) : null
  );
  // Consent rides on the thread doc, so the cache has to be live on every
  // tab — not only the one where ThreadIntel happens to be mounted.
  $effect(() => { if (open) startThreadsSubscription(); });

  // ═══════════════════════════════════════════════════════════════════════
  // REACH — MAY WE TEXT THIS PERSON, AND IF NOT, WHO SAID SO
  // ═══════════════════════════════════════════════════════════════════════
  // This drill had ZERO references to `smsOptOut`, `smsUnreachable` or any
  // consent field, while the composer at the bottom of it was fully live. A
  // lead who texted STOP could be texted from here, and the only screen in
  // the app that would have told you was the context rail in Comms.
  //
  // Consent is written in four places — the lead row, the client row, ANY
  // other card carrying the same number, and the THREAD doc the server stamps
  // on an inbound STOP (functions/index.js:653-657). The fourth matters most
  // here: leads are exactly the people a cold blast reaches, and the degrade
  // path where the thread takes the flag and the record does not is the case
  // the owner is texted about.
  //
  // ONE RULE, ONE PLACE. The rule is lib/consent.js — driven directly by
  // v2/scripts/consent.test.mjs, keyed on the same last ten digits the
  // campaign audience builder uses. This file used to carry a verbatim copy.

  // ═══════════════════════════════════════════════════════════════════════
  // CAMPAIGN MEMBERSHIP — "have I blasted this person, and did it land"
  // ═══════════════════════════════════════════════════════════════════════
  // ONE ROSTER WALK, in the conversation pane's module block: index-align
  // `recipientRefs` against `results.outcomes`, phone first and id second,
  // because that is the rule flagOptOut uses and the only one that survives
  // two cards sharing a number. `sidAt` is handed in so a row can name the
  // message it produced without this file unpacking the packed sid string.
  const campaignsFor = (arg) => campaignsForPhone({
    campaigns: store.campaigns || [],
    clients: store.clients || [],
    leads: store.leads || [],
    sidAt,
    ...arg
  });

  const reach = $derived(lead
    ? reachOf({ record: lead, kind: 'lead', phone: lead.phone, thread: leadThread, clients: store.clients, leads: store.leads })
    : null);

  // Thread and record stamps arrive in two shapes (Firestore Timestamp vs ISO
  // string); reachAt flattens both to ms so one formatter serves either, in
  // the app's own local-day language.
  function reachDay(ms) {
    if (!Number.isFinite(ms)) return '';
    const iso = toDateString(new Date(ms));
    return iso ? relativeDay(iso) : '';
  }

  const leadCampaigns = $derived(lead ? campaignsFor({ id: lead.id, kind: 'lead', phone: lead.phone }) : []);
  const campaignRead = $derived.by(() => {
    const list = leadCampaigns.map(c => ({ ...c, ms: reachAt(c.sentAt), meta: outcomeMeta(c.outcome) }));
    const latest = list[0] || null;
    // Only what the thread can prove: their most recent message is inbound and
    // newer than that blast. Not a causal claim, and it goes quiet the moment
    // somebody answers them — sticky attribution is how a campaign's reply
    // rate ends up disagreeing with itself at 9am and 5pm.
    const lastInboundMs = leadThread?.lastMsgDirection === 'in' ? reachAt(leadThread.lastMsgAt) : null;
    const repliedAfter = !!(latest && lastInboundMs && latest.ms && lastInboundMs > latest.ms);
    // WHY IT NEVER ARRIVED. The roster files the carrier's own code for this
    // person's slot; nothing outside the campaign screens had ever read it, so
    // a lead could read "Never arrived" and not say why or what to do about
    // it. The newest lost run answers for the set — one sentence, no chrome.
    const lostRow = list.find(c => c.meta.lost) || null;
    return {
      list,
      latest,
      repliedAfter,
      lostVerdict: lostRow ? { name: lostRow.name, ...undeliveredReason(lostRow.undeliveredCode) } : null,
      reached: list.filter(c => c.meta.reached).length,
      lost: list.filter(c => c.meta.lost).length
    };
  });

  // The two consent controls the degrade path has always needed and never
  // had. A HUMAN presses each one; nothing here writes on its own.
  let consentBusy = $state(false);
  async function adoptThreadStop() {
    if (!lead || consentBusy) return;
    consentBusy = true;
    try {
      await updateLead(lead.id, {
        smsOptOut: true,
        smsOptOutAt: new Date().toISOString(),
        smsOptOutVia: 'thread-adopt'
      });
      toast.success('Opt-out recorded on ' + (lead.name || 'this lead') + ' — campaigns will skip them');
    } catch (e) { if (!e?.toasted) toast.error(actionFailed('record the opt-out on this lead', e)); }
    finally { consentBusy = false; }
  }
  async function clearStaleStop() {
    if (!lead || consentBusy) return;
    consentBusy = true;
    try {
      await updateLead(lead.id, {
        smsOptOut: false,
        smsOptInAt: new Date().toISOString(),
        smsOptOutVia: 'thread-resume'
      });
      toast.success('Opt-out cleared — ' + (lead.name || 'they') + ' can receive campaigns again');
    } catch (e) { if (!e?.toasted) toast.error(actionFailed('clear the opt-out on this lead', e)); }
    finally { consentBusy = false; }
  }

  // Into the conversation, from the record — the same `#/comms?t=` deep link
  // ThreadIntel and CampaignDrill use. One route, one param.
  function openConversation() {
    if (!leadThread?.id) return;
    close();
    location.hash = '#/comms?t=' + encodeURIComponent(leadThread.id);
  }

  // Draft a quote off this lead. The menu row and the rail button both reach
  // it, and two taps used to mint two quotes for one lead with nothing to say
  // they were the same ask. The guard is re-entry into THIS write: `busy` is
  // the drill's in-flight label, and the rail button reads it back so the row
  // dims instead of answering a second time.
  async function startNewQuote() {
    if (!lead || busy) return;
    busy = 'quote';
    try {
      // An instant estimate from the request form starts the quote: the
      // lines the customer saw, totals worked out at this business's tax.
      const items = estimateItems(lead.estimate);
      let priced = {};
      if (items.length) {
        const tax = newDocumentTax();
        const sub = Math.round(items.reduce((s, it) => s + (Number(it.amount) || 0), 0) * 100) / 100;
        const t = invoiceTotals(sub, tax.includeHst, tax.hstRate);
        priced = { items, subtotal: sub, hst: t.hst, grand: t.grand, balance: t.grand, ...tax };
      }
      const newNum = await createQuote({
        ...priced,
        leadId: lead.id,
        clientName: lead.name || '',
        contactName: lead.name || '',
        clientPhone: lead.phone || '',
        contactPhone: lead.phone || '',
        clientEmail: lead.email || '',
        contactEmail: lead.email || '',
        clientAddress: lead.address || '',
        contactAddress: lead.address || '',
        service: lead.service || ''
      });
      // HAND OFF, DO NOT CLOSE FIRST. openDrill swaps the slot atomically
      // (drills.svelte.js registry contract) — closing this drill first only
      // flashes the bare screen in between.
      // No toast: the quote opening is the answer, and a toast sat over the
      // sheet's first lines.
      openQuote(newNum);
    } catch (e) {
      if (!e?.toasted) toast.error(actionFailed('draft a quote from this lead', e));
    } finally { busy = null; }
  }

  // Shared with the Leads board via leadStages.js — one color/label language
  // (contacted = violet, quoted = amber, booked reads "Won") on both surfaces.
  const STAGES = STAGE_META;
  const currentStage = $derived(lead?.status || 'new');

  let tab = $state('overview');
  let busy = $state(null);
  let confirmDelete = $state(false);

  function close() { leadId = null; }

  async function changeStage(stage) {
    if (!lead) return;
    busy = 'stage';
    try {
      await setLeadStatus(lead.id, stage, stage === 'lost' ? (lead.lostReason || null) : null);
      toast.success('Moved to ' + stage);
    } catch (e) {
      // STAGE_META is an ARRAY of {k,label}; indexing it by the stage key
      // returns undefined and the sentence loses the only word that matters.
      if (!e?.toasted) toast.error(actionFailed('move the lead to ' + (STAGES.find(s => s.k === stage)?.label || stage).toLowerCase(), e));
    }
    finally { busy = null; }
  }
  // The client this lead became. `convertLeadToClient` stamps `_convertedTo`
  // on the lead (both when it mints a new client AND when it merges into an
  // existing one), and `_convertedFromLead` on freshly-minted clients — so a
  // lead that has already crossed the line can always be walked forward to
  // its client, even years later. Nothing in the drill surfaced that link
  // before: the record went quiet and the conversion was unprovable from
  // this side.
  const convertedClient = $derived.by(() => {
    if (!lead) return null;
    const clients = store.clients || [];
    if (lead._convertedTo != null) {
      const byStamp = clients.find(c => c.id === lead._convertedTo);
      if (byStamp) return byStamp;
    }
    return clients.find(c => c._convertedFromLead === lead.id) || null;
  });
  const isConverted = $derived(!!convertedClient);
  function openConvertedClient() {
    if (!convertedClient) return;
    const id = convertedClient.id;
    close();
    onClient?.(id);
  }

  async function doConvert() {
    if (!lead) return;
    // Already a client — never mint a second one, just walk forward. (The
    // store is idempotent too; this keeps the UI honest about it.)
    if (isConverted) { openConvertedClient(); return; }
    busy = 'convert';
    try {
      const newId = await convertLeadToClient(lead.id);
      // The store has two outcomes and they are NOT the same event: a brand
      // new client, or a merge into somebody already on the books (a repeat
      // customer who filled the form again). Only the freshly-minted client
      // carries `_convertedFromLead === this lead`.
      const landed = (store.clients || []).find(c => c.id === newId) || null;
      const merged = !!landed && landed._convertedFromLead !== lead.id;
      // Carry the acquisition facts the conversion itself does not copy.
      // `source` is how this relationship was won, and the client record needs
      // it to answer that on its own even if the lead is later deleted. NEVER
      // written on a merge — overwriting a long-standing client's origin with
      // today's form submission would rewrite their history. Best-effort: a
      // failure here must not read as a failed conversion; the client exists.
      if (!merged) {
        try {
          const captured = lead.createdAt || lead._importedAt || lead._createdAt || null;
          const patch = { source: lead.source || (lead.webLead ? 'web' : 'direct') };
          if (captured) patch._leadCapturedAt = captured;
          if (Number(lead.total) > 0) patch._leadQuotedTotal = Number(lead.total);
          await updateClient(newId, patch);
        } catch (_) { /* provenance is a bonus, not the transaction */ }
      }
      toast.success(merged
        ? `Merged into existing client ${landed?.name || ''}`.trim() + ' · book them in?'
        : `Converted · schedule the first ${jobNoun()}?`);
      // Seed the quick-schedule modal with everything the lead already knows
      // about pricing/service/sales attribution. Admin can immediately submit
      // or tweak. Skipping is fine — they can always schedule later.
      quickScheduleSeed = {
        total:   Number(lead.total) || 0,
        service: String(lead.service || ''),
        soldBy:  lead.soldBy || assignedSoldBy(lead)
      };
      quickScheduleClientId = newId;
      quickScheduleOpen = true;
    } catch (e) { if (!e?.toasted) toast.error(actionFailed('convert this lead to a client', e)); }
    finally { busy = null; }
  }
  function afterScheduled() {
    quickScheduleOpen = false;
    // Drill is now redundant — the new job drill auto-opens.
    close();
    if (quickScheduleClientId != null) onClient?.(quickScheduleClientId);
  }
  function skipSchedule() {
    quickScheduleOpen = false;
    close();
    if (quickScheduleClientId != null) onClient?.(quickScheduleClientId);
  }
  async function doDelete() {
    busy = 'delete';
    const snapshot = lead ? { ...lead } : null;
    try {
      await patchData((raw) => ({ leads: (raw.leads || []).filter(l => l.id !== leadId) }));
      close();
      // ONE undo window for the whole app, and an honest one: Toaster runs the
      // restore, and when it fails it says so in the app's own voice and keeps
      // the row up with Undo re-enabled instead of dismissing the way back.
      if (snapshot) {
        toast.undo(
          'Lead deleted' + (snapshot.name ? ' · ' + snapshot.name : ''),
          async () => { await patchData((raw) => ({ leads: [...(raw.leads || []), snapshot] })); },
          { undoVerb: 'put the lead back' }
        );
      } else {
        toast.success('Lead deleted');
      }
    } catch (e) { if (!e?.toasted) toast.error(actionFailed('delete this lead', e)); }
    finally { busy = null; }
  }

  // Inline savers
  const saveName    = (v) => updateLead(leadId, { name: v });
  const savePhone   = (v) => updateLead(leadId, { phone: v });
  const saveEmail   = (v) => updateLead(leadId, { email: v });
  const saveAddress = (v) => updateLead(leadId, { address: v });
  const saveService = (v) => updateLead(leadId, { service: v });
  const saveNotes   = (v) => updateLead(leadId, { notes: v });
  const saveLost    = (v) => updateLead(leadId, { lostReason: v });
  const saveTotal   = (v) => updateLead(leadId, { total: Number(v) || 0 });
  const saveSoldBy  = (v) => updateLead(leadId, { soldBy: v });

  // Tags — same segmentation as clients; carried onto the client on convert.
  const LEAD_SUGGESTED_TAGS = ['Hot', 'Commercial', 'Referral', 'Priority', 'Follow up'];
  const leadTags = $derived(Array.isArray(lead?.tags) ? lead.tags : []);
  let tagInput = $state('');
  async function addTag(raw) {
    const tag = String(raw || tagInput).trim();
    if (!tag) return;
    if (leadTags.some(t => t.toLowerCase() === tag.toLowerCase())) { tagInput = ''; return; }
    try { await updateLead(leadId, { tags: [...leadTags, tag] }); tagInput = ''; }
    catch (e) { if (!e?.toasted) toast.error(actionFailed('add that tag', e)); }
  }
  async function removeTag(tag) {
    try { await updateLead(leadId, { tags: leadTags.filter(t => t !== tag) }); }
    catch (e) { if (!e?.toasted) toast.error(actionFailed('remove that tag', e)); }
  }
  const saveSource  = (v) => updateLead(leadId, { source: v });

  async function stampTouch() {
    if (!lead) return;
    try { await updateLead(lead.id, { lastContacted: new Date().toISOString() }); }
    catch (_) { /* silent */ }
  }

  function timeSince(iso) {
    if (!iso) return '';
    const t = Date.parse(String(iso));
    if (Number.isNaN(t)) return '';
    const diff = Date.now() - t;
    const m = Math.round(diff / 60000);
    if (m < 1)   return 'just now';
    if (m < 60)  return m + 'm ago';
    const h = Math.round(m / 60);
    if (h < 24)  return h + 'h ago';
    const d = Math.round(h / 24);
    if (d < 7)   return d + 'd ago';
    if (d < 30)  return Math.round(d / 7) + 'w ago';
    return Math.round(d / 30) + 'mo ago';
  }

  // Static tab list — no reactive machinery needed.
  const TABS = [
    { key: 'overview', label: 'Overview' },
    { key: 'pipeline', label: 'Pipeline' },
    { key: 'message',  label: 'Text' },
    { key: 'activity', label: 'Activity' }
  ];

  const stageMeta = $derived(STAGES.find(s => s.k === currentStage) || STAGES[0]);
  const accentForStage = $derived(stageMeta.tone);

  // How long this lead has been sitting. The single most useful number on a
  // pipeline record and it had no surface anywhere in the drill.
  const leadAge = $derived.by(() => {
    const captured = lead?.createdAt || lead?._importedAt || lead?._createdAt;
    return captured ? (timeSince(captured) || '—') : '—';
  });

  // Days this lead has waited with nobody answering it. Same rule the board
  // uses for its red dot, so a lead reads identically in both places.
  const waitingDays = $derived.by(() => {
    if (!lead || lead.lastContacted) return null;
    const captured = lead.createdAt || lead._importedAt || lead._createdAt;
    if (!captured) return null;
    const t = Date.parse(String(captured));
    if (Number.isNaN(t)) return null;
    return Math.max(0, Math.floor((Date.now() - t) / 86_400_000));
  });
  // The day it came in, in words ("Wed, Oct 7").
  const capturedDay = $derived.by(() => {
    const captured = lead?.createdAt || lead?._importedAt || lead?._createdAt;
    return captured ? relativeDay(captured) : '';
  });
  // The first-reply card is showing (LeadReply's own rule) — its Text and
  // Email are the ones to use, so the reach row doesn't repeat them.
  const replyWaiting = $derived(!!lead && !lead.lastContacted && !lead._convertedTo && !['booked', 'won', 'lost'].includes(String(lead.status || 'new').toLowerCase()) && !!(lead.phone || lead.email));
  // Tag suggestions show while the tag field has focus.
  let tagFocus = $state(false);
  // Older notes start "[2026-10-07] " — shown as "Oct 7, 2026 — ".
  const NOTE_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const noteWords = (v) => String(v).replace(/\[(\d{4})-(\d{2})-(\d{2})\]\s*/g, (_, y, m, d) => `${NOTE_MONTHS[Number(m) - 1] || m} ${Number(d)}, ${y} — `);

  const isUnanswered = $derived(
    !!lead && !lead.lastContacted && currentStage !== 'booked' && currentStage !== 'lost'
  );
  const lastTouchFact = $derived.by(() => {
    if (!lead) return '—';
    if (lead.lastContacted) return timeSince(lead.lastContacted);
    // "Never · today" read as a contradiction. Nobody has reached them yet;
    // past the first day, say how long they've been waiting.
    if (waitingDays == null || waitingDays === 0) return 'Not yet';
    return `Not yet · waiting ${waitingDays} day${waitingDays === 1 ? '' : 's'}`;
  });

  // Human label for the acquisition channel, for the quick-facts rail. Same
  // fallback order the Source <select> uses so the two never disagree.
  const sourceLabel = $derived.by(() => {
    const raw = String(lead?.source || (lead?.webLead ? 'web' : 'direct')).toLowerCase();
    if (raw === 'web')      return 'Website';
    if (raw === 'referral') return 'Referral';
    if (raw === 'direct')   return 'Call / text';
    return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : '—';
  });

  // ─── THE TRAIL, FROM THE ONE RECONSTRUCTION ────────────────────────────
  // audit.js rebuilds a lead's life from stamps that already exist — captured,
  // assigned, touched, quoted, won/lost, converted — and it is the SAME
  // reconstruction the job, invoice and client drills run, so a conversion can
  // never tell one story here and another on the client it became. The
  // conversion stamp lives on the CLIENT (`_convertedAt`), never on the lead,
  // so the client is handed in; without it the most important event in the
  // record's life cannot appear in its own timeline. This drill used to
  // hand-build seven rows with no actor, no gap detection and no edit event.
  const trail = $derived(lead ? auditForLead(lead, { client: convertedClient }) : []);
  const trailStats = $derived(summarize(trail));

  // ─── THE COMMIT BAR IS ONE ROW, NOT A TOOLBAR ──────────────────────────
  // Under 720px Modal hoists `primary` into the fixed footer strip and gives
  // every direct child `flex: 1 1 0; min-width: 0` — an equal share of ONE
  // row, content ignored. This hero can hold six: convert, four contact
  // links and log-touch. At 42px a contact link is an icon with its phone
  // number cut off — a chase surface you cannot chase from. So the pipeline
  // decision commits; the ways to reach them become a readable row in the
  // body. Same signal DrillShell hoists on.
  let sheetPhone = $state(false);
  $effect(() => {
    sheetPhone = isSheetViewport();
    return watchSheetViewport((v) => { sheetPhone = v; });
  });
</script>

<!-- Declared once, rendered in ONE place at a time — hero on desktop, body
     row on a phone. Two copies would be two ways to stamp the same touch. -->
{#snippet leadReach()}
  <!-- On a phone the number in the facts rail dials, and while the first
       reply is waiting below, its own Text and Email are the ones to use —
       this row had Call · Text · Email over a card saying "Text Priya ·
       Email", over an empty conversation offering "Start a conversation". -->
  {#if lead?.phone}
    {#if !sheetPhone}<a class="contact" href={'tel:' + normalizePhone(lead.phone)} onclick={stampTouch}><Icon name="phone" size={12} /> <span class="contact-txt">{formatPhone(lead.phone)}</span></a>{/if}
    {#if !(sheetPhone && replyWaiting)}<a class="contact" href={'sms:' + normalizePhone(lead.phone)} onclick={stampTouch} title="Text"><Icon name="messages" size={12} /> Text</a>{/if}
  {/if}
  {#if lead?.email && !(sheetPhone && replyWaiting)}
    <a class="contact" href={'mailto:' + lead.email} onclick={stampTouch}><Icon name="mail" size={12} /> <span class="contact-txt">{sheetPhone ? 'Email' : lead.email}</span></a>
  {/if}
  {#if lead?.address}
    <a class="contact" href={mapsUrl(lead.address)} target="_blank" rel="noopener noreferrer"><Icon name="map-pin" size={12} /> Map</a>
  {/if}
  <Button variant="secondary" size="md" onclick={stampTouch} title="Stamp lastContacted to now">
    {#snippet icon()}<Icon name="check-circle" size={14} />{/snippet}
    {#snippet children()}Log touch{/snippet}
  </Button>
{/snippet}

<Modal bind:open={() => open, (v) => { if (!v) close(); }} title="" size="lg" onclose={close}>
  {#snippet children()}
    {#if lead}
      <DrillShell
        accent={accentForStage}
        avatarText={lead.name ? initials(lead.name) : '#'}
        avatarColor={colorFor(whoLabel(lead))}
        eyebrow={(lead.webLead ? 'Web lead' : 'Lead')}
        title={whoLabel(lead)}
        amount={heroMoney.amount}
        amountSub={heroMoney.sub}
        bind:active={tab}
        tabs={TABS}
        facts={[
          // Reference, not alarms — deliberately shares nothing with the
          // hero. The price is already the 36px number up top; these are the
          // four answers that decide whether to chase this lead today. "Last
          // touch" speaks the same language as the board: an unanswered lead
          // says how long it has been waiting, not just "Never".
          // "Age · 1w ago" beside "Last touch · Not yet · waiting 7 days"
          // under a "Never contacted · 7d" pill was one fact three ways. Now:
          // where from, the day it came in, and the number (it dials, and
          // stamps the touch like the Call button did). Last touch once
          // there is one; until then the red pill says it.
          { label: 'From',    value: sourceLabel + (timingShort(lead.timing) ? ' · ' + timingShort(lead.timing) : '') },
          { label: 'Came in', value: capturedDay || leadAge },
          ...(lead.phone ? [{ label: 'Phone', value: formatPhone(lead.phone), href: 'tel:' + normalizePhone(lead.phone), onclick: stampTouch }] : []),
          ...(lead.lastContacted
            ? [{ label: 'Last touch', value: lastTouchFact }]
            : lead.email ? [{ label: 'Email', value: lead.email, wrap: true }] : [])
        ]}
        menuItems={[
          ...(isConverted
            ? [{ key: 'open-client', label: 'Open client · ' + (convertedClient.name || '#' + convertedClient.id), icon: 'clients', onclick: openConvertedClient }]
            : []),
          { key: 'call',  label: 'Call lead',  icon: 'phone',  onclick: () => { if (lead.phone) location.href = 'tel:' + lead.phone; } },
          { key: 'email', label: 'Email lead', icon: 'mail',   onclick: () => { if (lead.email) gmailCompose({ to: lead.email, subject: '', body: 'Hi ' + greetName(lead.name) + ',\n\n' }); } },
          ...(linkedQuote
            ? [{ key: 'open-quote', label: 'Open quote · #' + (linkedQuote.num ?? linkedQuote.id), icon: 'quote', onclick: () => openQuote(linkedQuote.num ?? linkedQuote.id) }]
            : [{ key: 'new-quote',  label: 'Build a quote',  icon: 'quote', onclick: startNewQuote }]),
          { key: 'delete', label: 'Delete lead', icon: 'trash', danger: true, onclick: () => { confirmDelete = true; tab = 'pipeline'; } }
        ]}
      >
        {#snippet statusRow()}
          <!-- ONE pill vocabulary: flat, hairline-edged, sentence case. Stage
               tone is the 6px dot — five tinted capsules was the chip zoo. -->
          {#each STAGES as s (s.k)}
            {#if s.k === currentStage}
              <span class="pill" data-tone={s.tone}><i class="pd"></i>{s.label}</span>
            {/if}
          {/each}
          {#if lead.service}<span class="pill">{lead.service}</span>{/if}
          {#if isUnanswered}
            <!-- The board's loudest state, said the same way here: an
                 unanswered enquiry names the wait, it does not just say
                 "never". Red, because doing nothing is what loses it. -->
            <span class="pill" data-tone="red">
              <i class="pd"></i>{waitingDays == null || waitingDays === 0 ? 'Never contacted' : `Never contacted · ${waitingDays} day${waitingDays === 1 ? '' : 's'}`}
            </span>
          {/if}
          {#if isConverted}
            <span class="pill" data-tone="green"><i class="pd"></i>Converted</span>
          {/if}
          <!-- CONSENT TRAVELS WITH THE PERSON. Rendered only when it is not
               the ordinary case — "OK to text" is not news, an opt-out is. -->
          {#if reach?.blocked}<span class="pill" data-tone="red"><i class="pd"></i>Opted out{reach.stop?.at ? ' · ' + reachDay(reach.stop.at) : ''}</span>
          {:else if reach?.stale}<span class="pill" data-tone="amber"><i class="pd"></i>Resumed by text · record still opted out</span>
          {:else if reach?.dead}<span class="pill" data-tone="amber"><i class="pd"></i>Number unreachable</span>{/if}
          <!-- THE CONTROL, NOT THE NEWS. The pills above REPORT consent; this
               is the one place a human sets it on THIS record by hand, with
               the provenance written beside it. A lead is exactly who a cold
               blast reaches, so the exclusion has to be one tap from the
               record, not only from a conversation that may not exist yet.
               44px, no hover reveal. UNVERIFIED-ON-DEVICE. -->
          {#if inAppTexting() || lead?.smsOptOut}
            <OptOutChip record={lead} kind="lead" />
          {/if}
        {/snippet}

        {#snippet primary()}
          <!-- The primary action follows the record forward: chase → convert →
               open the client it became. It used to vanish entirely once the
               stage read "booked", which left a converted lead with no route
               to the relationship it created. -->
          {#if isConverted}
            <Button variant="primary" size="md" onclick={openConvertedClient}>
              {#snippet icon()}<Icon name="clients" size={14} />{/snippet}
              {#snippet children()}Open {convertedClient.name || 'client'}{/snippet}
            </Button>
          {:else if currentStage !== 'booked'}
            <Button variant="primary" size="md" loading={busy === 'convert'} onclick={doConvert}>
              {#snippet icon()}<Icon name="check" size={14} />{/snippet}
              {#snippet children()}Convert to client{/snippet}
            </Button>
          {/if}
          <!-- Under 720px the ways to reach them move into the body. -->
          {#if !sheetPhone}{@render leadReach()}{/if}
        {/snippet}

        {#snippet children()}
          <!-- The ways to reach them, on a phone. Full width and a 44px
               target, directly under the hero, on every tab — this is the
               screen you open to phone somebody, so the number has to be
               readable, not a 42px icon in the strip downstairs. -->
          {#if sheetPhone}
            <div class="sheet-reach">{@render leadReach()}</div>
          {/if}

          {#if tab === 'overview'}
            <!-- The brain, pipeline-aware: their last text parsed — "thursday
                 at 9" on a lead is a convert-and-book signal. -->
            <ThreadIntel leadId={lead.id} context="general" phone={lead.phone} quietWhenEmpty={true} />

            <!-- Speed to lead: the first reply, written before they opened it. -->
            <LeadReply {lead} />

            <!-- Sent by a customer's referral link: who, and the thank-you. -->
            <ReferralBlock {lead} onclient={(id) => { close(); onClient?.(id); }} />

            {#if isConverted}
              <!-- The end of the funnel, stated once, at the top, with the
                   way through. A converted lead is a historical record —
                   everything below it is the story of how the client was
                   won, and this rail is the door to who they became. -->
              <button class="conv-rail" type="button" onclick={openConvertedClient}>
                <i class="pd conv-dot"></i>
                <span class="conv-text">
                  <strong>Converted to {convertedClient.name || 'a client'}</strong>
                  <span class="conv-sub">
                    This record is now history — edits here no longer follow the client.
                  </span>
                </span>
                <span class="conv-go">Open client →</span>
              </button>
            {/if}

            <!-- REACH — consent, reachability and blast history, which are
                 one story about one number. Silent on the ordinary case: a
                 textable lead who has never been in a campaign gets no
                 chrome here at all. -->
            {#if reach && (reach.blocked || reach.stale || reach.dead || !reach.sendable || campaignRead.list.length > 0)}
              <section class="block reach">
                <div class="reach-head">
                  <h4>Reach</h4>
                  {#if leadThread}
                    <button class="reach-open" type="button" onclick={openConversation}>
                      Open conversation{#if leadThread.unread?.any > 0}{' · '}<span class="num">{leadThread.unread.any}</span> unread{/if} →
                    </button>
                  {:else if lead.phone}
                    <span class="reach-num mono">{formatPhone(lead.phone)}</span>
                  {/if}
                </div>

                <p class="reach-state">
                  <i class="pd" data-tone={reach.tone}></i>
                  <span class="reach-txt">
                    {reach.label}{#if reach.stop?.at}<span class="reach-when">{' · '}{reachDay(reach.stop.at)}</span>{/if}{#if reach.stop?.via}<span class="reach-when">{' · '}“{reach.stop.via}”</span>{/if}
                  </span>
                </p>

                {#if reach.stop?.source === 'book' && reach.stop.who}
                  <p class="reach-sub">
                    Recorded on {reach.stop.who}’s card — the same number. An opt-out belongs to the
                    number, not the card it sits on, so every blast skips both.
                  </p>
                {/if}

                {#if reach.degraded}
                  <div class="reach-fix">
                    <p class="reach-sub">
                      They texted STOP and the conversation carries it, but this lead row does not —
                      so campaign audiences still count them. Nothing was sent, and nothing will be
                      until somebody presses this.
                    </p>
                    <button class="reach-btn" type="button" disabled={consentBusy} onclick={adoptThreadStop}>
                      {consentBusy ? 'Saving…' : 'Record the opt-out on this lead'}
                    </button>
                  </div>
                {:else if reach.stale}
                  <div class="reach-fix">
                    <p class="reach-sub">
                      Their conversation shows a resume keyword newer than this record’s opt-out.
                      Campaigns still skip them until the record agrees.
                    </p>
                    <button class="reach-btn" type="button" disabled={consentBusy} onclick={clearStaleStop}>
                      {consentBusy ? 'Saving…' : 'Clear the opt-out on this lead'}
                    </button>
                  </div>
                {:else if reach.dead}
                  <p class="reach-sub">
                    {reach.dead.why || 'The carrier refused the last campaign text to this number.'}{#if reach.dead.code}{' · '}code <span class="num">{reach.dead.code}</span>{/if}{#if reach.dead.at}{' · '}{reachDay(reach.dead.at)}{/if}
                    {' '}Campaigns skip it; a one-off text will still be attempted.
                  </p>
                {/if}

                {#if campaignRead.list.length > 0}
                  <!-- WHICH BLAST BROUGHT THEM IN. A lead that arrived after a
                       campaign text is the only evidence the campaign made
                       money, and it lived on one screen the lead could not
                       reach. Each row opens the campaign that sent it. -->
                  <ul class="reach-camps">
                    {#each campaignRead.list.slice(0, 4) as c, ix (String(c.id ?? ix))}
                      <li>
                        <button class="reach-camp" type="button" onclick={() => openCampaign(c.id)}>
                          <span class="rc-when mono">{c.ms ? reachDay(c.ms) : '—'}</span>
                          <span class="rc-name">{c.name}</span>
                          <span class="rc-state" title={c.meta.label || 'Not sent'} data-tone={c.meta.reached ? 'green' : c.meta.lost ? 'red' : c.meta.awaiting ? 'amber' : 'gray'}>
                            <i class="pd"></i><span class="rc-label">{c.meta.label || 'Not sent'}</span>
                          </span>
                          <span class="rc-go" aria-hidden="true">→</span>
                        </button>
                      </li>
                    {/each}
                  </ul>
                  <p class="reach-sub">
                    <span class="num">{campaignRead.list.length}</span> blast{campaignRead.list.length === 1 ? '' : 's'}
                    · <span class="num">{campaignRead.reached}</span> landed{#if campaignRead.lost > 0}{' · '}<span class="num">{campaignRead.lost}</span> never arrived{/if}{#if campaignRead.list.length > 4}{' · '}showing the last 4{/if}
                  </p>
                  {#if campaignRead.lostVerdict}
                    <p class="reach-sub">
                      “{campaignRead.lostVerdict.name}” never arrived: {campaignRead.lostVerdict.why}{#if campaignRead.lostVerdict.code}{' · '}code <span class="num">{campaignRead.lostVerdict.code}</span>{/if} {campaignRead.lostVerdict.todo}
                    </p>
                  {/if}
                  {#if campaignRead.repliedAfter}
                    <p class="reach-reply">
                      <i class="pd" data-tone="cobalt"></i>
                      Their last message came in after “{campaignRead.latest.name}”{#if leadThread?.lastMsgPreview} — “{leadThread.lastMsgPreview}”{/if}
                    </p>
                  {/if}
                {/if}
              </section>
            {/if}

            <div class="grid-2">
              <section class="block">
                <h4>Profile</h4>
                <dl class="kv">
                  <dt>Name</dt>
                  <dd><InlineEdit value={lead.name} onsave={saveName} /></dd>
                  <dt>Phone</dt>
                  <dd><InlineEdit type="tel"   value={lead.phone} onsave={savePhone} format={(v) => v ? formatPhone(v) : '—'} /></dd>
                  <dt>Email</dt>
                  <dd><InlineEdit type="email" value={lead.email} onsave={saveEmail} placeholder="(none)" /></dd>
                  <dt>Address</dt>
                  <dd><InlineEdit value={lead.address} onsave={saveAddress} placeholder="(none)" /></dd>
                  <dt>Service</dt>
                  <dd><InlineEdit value={lead.service} onsave={saveService} placeholder="(none)" /></dd>
                  {#if lead.estimate && Array.isArray(lead.estimate.lines) && lead.estimate.lines.length}
                    <!-- What the request form showed them (server-computed). -->
                    <dt>Estimate shown</dt>
                    <dd>
                      <span class="est-total">{moneyCents(lead.estimate.total)}</span>
                      <span class="dim"> before {lead.estimate.taxLabel || 'tax'}{lead.estimate.minimumApplied ? ' · minimum charge' : ''}</span>
                      {#each lead.estimate.lines as l (l.key)}
                        <span class="est-line">{l.service}{l.variant ? ' · ' + l.variant : ''}{l.qty !== 1 ? ' · ' + l.qty + ' × ' + moneyCents(l.rate) : ''} — {moneyCents(l.amount)}</span>
                      {/each}
                    </dd>
                  {/if}
                  {#if lead.lastContacted}
                    <dt>Last touch</dt>
                    <dd class="dim">{timeSince(lead.lastContacted)} · {relativeDay(lead.lastContacted)}</dd>
                  {/if}
                  {#if lead.assignedTo}
                    <dt>Assigned</dt>
                    <dd>→ {lead.assignedTo}{lead.assignedAt ? ' · ' + relativeDay(lead.assignedAt) : ''}</dd>
                  {/if}
                </dl>

                <h4 class="mt">Tags</h4>
                <div class="ld-tags">
                  {#each leadTags as tag (tag)}
                    <span class="ld-tag">{tag}<button class="ld-tagx" type="button" onclick={() => removeTag(tag)} aria-label="Remove"><Icon name="close" size={9} /></button></span>
                  {/each}
                  <input class="ld-taginput" type="text" aria-label="Add a tag" bind:value={tagInput} placeholder={leadTags.length ? '+ tag' : 'Add a tag…'}
                    onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } }}
                    onfocus={() => (tagFocus = true)}
                    onblur={() => setTimeout(() => (tagFocus = false), 120)} />
                </div>
                <!-- Suggestions while adding a tag, not five permanent buttons. -->
                {#if tagFocus && LEAD_SUGGESTED_TAGS.some(t => !leadTags.some(lt => lt.toLowerCase() === t.toLowerCase()))}
                  <div class="ld-tagsugg">
                    {#each LEAD_SUGGESTED_TAGS.filter(t => !leadTags.some(lt => lt.toLowerCase() === t.toLowerCase())) as t (t)}
                      <button class="ld-sugg" type="button" onpointerdown={(e) => e.preventDefault()} onclick={() => addTag(t)}>+ {t}</button>
                    {/each}
                  </div>
                {/if}
              </section>
              <section class="block">
                <h4>Quote</h4>
                <!-- One-tap quote access — the linked quote (or the build
                     action) lives here where Sam looks for pricing, not
                     buried in the overflow menu. -->
                {#if linkedQuote}
                  <button class="quote-link" type="button" onclick={() => openQuote(linkedQuote.num ?? linkedQuote.id)}>
                    <Icon name="quote" size={12} />
                    <span class="ql-main">Quote #{linkedQuote.num ?? linkedQuote.id}{linkedQuote.status ? ' · ' + linkedQuote.status : ''}</span>
                    <!-- WHAT THE PROPOSAL IS WORTH, through format.quoteValue —
                         the one precedence (override → stamped grand →
                         computed from the lines) every other money surface in
                         the app reads. The row named the quote and never
                         priced it. -->
                    {#if linkedQuoteValue > 0}<span class="ql-amt mono num">{money(linkedQuoteValue)}</span>{/if}
                    <span class="ql-go">Open →</span>
                  </button>
                  {#if quoteDrift}
                    <p class="ql-drift">
                      The quote is <span class="num">{money(linkedQuoteValue)}</span>; the price typed on this lead is
                      <span class="num">{money(Number(lead.total))}</span>. The quote is the document they hold — it wins.
                    </p>
                  {/if}
                {:else}
                  <button class="quote-link" type="button" disabled={busy === 'quote'} onclick={startNewQuote}>
                    <Icon name="quote" size={12} />
                    <span class="ql-main">No quote yet</span>
                    <span class="ql-go">Build one →</span>
                  </button>
                {/if}
                <dl class="kv">
                  <dt>Price</dt>
                  <dd>
                    <InlineEdit
                      type="number"
                      value={lead.total}
                      onsave={saveTotal}
                      format={(v) => v ? money(v) : 'Add a price'}
                    />
                  </dd>
                  <dt>Source</dt>
                  <dd>
                    <select
                      class="src-select"
                      value={lead.source || (lead.webLead ? 'web' : 'direct')}
                      onchange={(e) => saveSource(e.currentTarget.value)}
                    >
                      <option value="web">Web (online)</option>
                      <option value="direct">Direct (call/text)</option>
                      <option value="referral">Referral</option>
                    </select>
                  </dd>
                  <!-- Only with someone on commission to credit (or a credit
                       already on the lead): with nobody but the owner, a
                       one-choice dropdown is a question nobody asked. -->
                  {#if salesOptions().length > 0 || lead.soldBy}
                  <dt>Sold by</dt>
                  <dd>
                    <select
                      class="src-select"
                      value={lead.soldBy || ''}
                      onchange={(e) => saveSoldBy(e.currentTarget.value)}
                    >
                      <option value="">{ownerName() || 'Owner'} (in-house)</option>
                      {#each salesOptions() as o (o.soldBy)}
                        <option value={o.soldBy}>{o.label} ({Math.round(o.pct * 100)}%)</option>
                      {/each}
                    </select>
                  </dd>
                  {/if}
                </dl>
                <p class="dim quote-hint">
                  Quote price is what you told the lead. Once they accept,
                  it becomes the job total when you convert.
                </p>
              </section>
              <section class="block grid-span-2">
                <h4>Notes</h4>
                <InlineEdit type="textarea" value={lead.notes} onsave={saveNotes} placeholder="Add notes" format={(v) => (v ? noteWords(v) : 'Add notes')} />
                {#if currentStage === 'lost'}
                  <h4 class="mt">Lost reason</h4>
                  <InlineEdit value={lead.lostReason} onsave={saveLost} placeholder="(none)" />
                {/if}
              </section>
            </div>
          {/if}

          {#if tab === 'pipeline'}
            <section class="block">
              <h4>Move to stage</h4>
              <div class="stage-bar">
                {#each STAGES as s, i (s.k)}
                  <button
                    type="button"
                    class="stage"
                    class:active={currentStage === s.k}
                    class:past={STAGES.findIndex(x => x.k === currentStage) > i}
                    data-tone={s.tone}
                    disabled={busy === 'stage'}
                    onclick={() => changeStage(s.k)}
                  >
                    <span class="stage-num">{i + 1}</span>
                    <span class="stage-label">{s.label}</span>
                  </button>
                {/each}
              </div>

              {#if currentStage === 'lost'}
                <h4 class="mt">Why lost?</h4>
                <InlineEdit value={lead.lostReason} onsave={saveLost} placeholder="e.g. price, didn't respond, family member…" />
              {/if}

              <h4 class="mt">Convert</h4>
              {#if isConverted}
                <!-- Converting twice is impossible by design (the store returns
                     the existing client), and the UI now says so instead of
                     offering a button that silently does nothing. -->
                <p class="dim">
                  Already a client — <strong>{convertedClient.name || 'the client record'}</strong> carries the
                  relationship from here. The lead stays on file as the acquisition record.
                </p>
                <Button variant="secondary" size="md" onclick={openConvertedClient}>
                  {#snippet icon()}<Icon name="clients" size={14} />{/snippet}
                  {#snippet children()}Open the client{/snippet}
                </Button>
              {:else}
                <p class="dim">Promote this lead to a client. Their info copies over; status becomes <strong>booked</strong>.</p>
                <Button variant="primary" size="md" loading={busy === 'convert'} onclick={doConvert}>
                  {#snippet icon()}<Icon name="check" size={14} />{/snippet}
                  {#snippet children()}Convert to client{/snippet}
                </Button>
              {/if}

              <h4 class="mt">Danger</h4>
              {#if isConverted}
                <!-- Deleting a converted lead erases the only record of where
                     the client came from — the client drill reads its
                     acquisition story straight off this document. -->
                <p class="dim">
                  This lead is the acquisition record for <strong>{convertedClient.name || 'a client'}</strong>.
                  Deleting it erases where they came from.
                </p>
              {/if}
              {#if confirmDelete}
                <ConfirmInline
                  bind:open={confirmDelete}
                  label={isConverted
                    ? 'Delete the acquisition record for ' + (convertedClient.name || 'this client') + '?'
                    : 'Delete this lead permanently?'}
                  confirmLabel="Delete"
                  onconfirm={doDelete}
                  danger={true}
                />
              {:else}
                <Button variant="danger" size="md" onclick={() => confirmDelete = true}>
                  {#snippet children()}Delete lead{/snippet}
                </Button>
              {/if}
            </section>
          {/if}

          {#if tab === 'message'}
            {#if lead.phone && reach?.blocked}
              <!-- A LIVE COMPOSER INTO A BLOCKED NUMBER IS THE WORST
                   AFFORDANCE THIS APP HAS. Twilio hard-rejects a send to an
                   opted-out number with 21610 and hands back a raw error
                   string; the operator types, presses send, and learns
                   nothing. Refuse here, in English, with the way back. -->
              <div class="empty">
                <p><i class="pd" data-tone="red"></i> {reach.label}{reach.stop?.at ? ' · ' + reachDay(reach.stop.at) : ''}.</p>
                <p class="reach-sub">
                  The carrier rejects every send to this number until they text back to resume.
                </p>
                <button class="empty-link" type="button" onclick={() => tab = 'overview'}>See Reach on the overview →</button>
              </div>
            {:else if lead.phone}
              <!-- Sending the text IS the touch. Without this the board kept
                   shouting "never contacted" at a lead that had just been
                   texted from this very tab, and a signal that lies gets
                   ignored. A STAGED reminder is not a touch: nothing has left
                   the building yet, and stamping lastContacted for it would
                   silence the chase for a message a human has not sent. -->
              {#if reach?.dead}
                <p class="reach-refuse"><i class="pd" data-tone="amber"></i> {reach.label}{reach.dead.code ? ' · code ' + reach.dead.code : ''}. Campaigns skip it — this send will still be attempted.</p>
              {/if}
              <SendComposer
                toPhone={lead.phone}
                toName={lead.name}
                context={{ name: greetName(lead.name), service: lead.service || '' }}
                leadId={lead.id}
                onSent={(info) => { if (!info?.scheduled) stampTouch(); }}
              />
            {:else}
              <div class="empty">
                <p>No phone on file.</p>
                <button class="empty-link" type="button" onclick={() => tab = 'overview'}>Add one in the profile →</button>
              </div>
            {/if}
          {/if}

          {#if tab === 'activity'}
            <section class="block">
              <div class="trail-head">
                <h4>The record</h4>
                <!-- A trail that counts its own holes is the only kind worth
                     reading: a stamp with no author, or a conversion with no
                     date, is stated rather than smoothed over. -->
                {#if trailStats.gaps > 0}
                  <span class="trail-gaps"><i class="pd" data-tone="amber"></i>{trailStats.gaps} hole{trailStats.gaps === 1 ? '' : 's'} in the record</span>
                {/if}
              </div>
              <ActivityFeed events={trail} emptyLabel="Nothing logged yet — capture, touches, quotes and the win/loss all stamp here." />
            </section>
          {/if}
        {/snippet}
      </DrillShell>
    {/if}
  {/snippet}
</Modal>

<QuickScheduleModal
  bind:open={quickScheduleOpen}
  clientId={quickScheduleClientId}
  suggestedTotal={quickScheduleSeed.total}
  suggestedService={quickScheduleSeed.service}
  suggestedSoldBy={quickScheduleSeed.soldBy}
  title={`Book the first ${jobNoun()}`}
  subtitle={lead ? 'Lead ' + (lead.name || 'unnamed') + ' just converted — schedule now to lock the deal' : ''}
  onscheduled={afterScheduled}
  oncancel={skipSchedule}
/>

<style>
  /* ── Editorial sections ──────────────────────────────────────────────
     Same ruled page as ClientDrill / JobDrill / QuoteDrill: open bands, a
     vertical hairline between the two-up columns, the modal frame as the
     only box. This drill used to float two gapped columns with no rule.

     The two-up track and the band grammar are DrillShell's
     `:global(.dshell :where(.grid-2))` / `:where(.block)`, so the family
     reads as one document from one rule. Only the divider stays local:
     DrillShell states its own copy BEFORE the `border`/`padding` shorthands
     in the block rule, and at :where()'s zero specificity those shorthands
     win, so the vertical rule has to outrank them from here. */
  .grid-2 > .block + .block { border-left: 1px solid var(--line); padding-left: var(--s-6); }
  /* A full-width band never inherits the column rule. */
  .grid-2 > .grid-span-2 { grid-column: 1 / -1; border-left: none; padding-left: 0; }

  /* ── One dot vocabulary. Tone is a 6px dot — never a filled capsule. ── */
  .pd {
    display: inline-block; flex: none;
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-3);
  }
  /* Tone on a bare dot — the Reach block states consent outside a pill, and
     the dot IS the tone. Same five colours the pill vocabulary uses below. */
  .pd[data-tone="green"]  { background: var(--green); }
  .pd[data-tone="red"]    { background: var(--negative); }
  .pd[data-tone="amber"]  { background: var(--amber); }
  .pd[data-tone="cobalt"] { background: var(--cwc-cobalt-2); }

  .src-select {
    appearance: none;
    background: var(--bg-2);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-sm);
    padding: 8px 28px 8px 10px;
    cursor: pointer;
    min-height: 36px;
    width: 100%;
    background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'><path d='M1 1l4 4 4-4' stroke='%23a3a3b0' stroke-width='1.5' fill='none' stroke-linecap='round'/></svg>");
    background-repeat: no-repeat;
    background-position: right 10px center;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .src-select:hover { border-color: var(--line-3); }
  .src-select:focus {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 4px var(--accent-fill);
  }
  .quote-hint {
    margin: var(--s-3) 0 0;
    font-size: var(--t-label);
    color: var(--ink-3);
    line-height: 1.45;
  }
  /* Open sections, not cards. The band grammar — s-5/s-4 padding, the hairline
     above it, the 12px h4 and the ruled sub-header — is DrillShell's
     `:global(.dshell :where(.block))`, so the whole drill family reads as one
     document from one rule. The two-up divider above stays local: DrillShell
     states its own copy BEFORE the `border`/`padding` shorthands in the block
     rule, and at :where()'s zero specificity those shorthands win, so the
     vertical rule has to outrank them from here. */

  /* The trail's headline — the gap count rides the section head, tone in the
     dot. Same band ClientDrill's "Recent activity" uses. */
  .trail-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
  }
  .trail-gaps {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-2);
  }

  /* Converted rail — the door forward to the client this lead became. Same
     flat panel fill + hairline as the quote rail below it (one rail shape in
     this drill, not two), with the green dot doing the state-telling. */
  .conv-rail {
    appearance: none;
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    text-align: left;
    padding: 11px 12px;
    background: var(--panel-fill);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-1);
    font: inherit;
    cursor: pointer;
    min-width: 0;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .conv-rail:hover { background: var(--bg-3); border-color: var(--line-2); }
  .conv-rail:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .conv-dot { background: var(--green); }
  .conv-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
  .conv-text strong {
    font-size: var(--t-sm); font-weight: 600; color: var(--ink-0);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .conv-sub { font-size: var(--t-label); color: var(--ink-3); font-weight: 500; }
  .conv-go { flex: none; font-size: var(--t-xs); font-weight: 600; color: var(--cwc-cobalt-2); white-space: nowrap; }

  /* Linked-quote rail — one tap from the lead to its quote (or to build
     one). Flat panel fill, hairline edge, cobalt on the action word only. */
  .quote-link {
    appearance: none;
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    text-align: left;
    padding: 9px 12px;
    background: var(--panel-fill);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .quote-link:hover:not(:disabled) { background: var(--bg-3); border-color: var(--line-2); }
  /* In flight. Stillness: the row dims and stops answering, it does not spin. */
  .quote-link:disabled { cursor: default; color: var(--ink-3); }
  .quote-link:disabled .ql-go { color: var(--ink-3); }
  .ql-main { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* Ink-first number, tabular, never coloured — the money is the fact, the
     tone lives in dots elsewhere. */
  .ql-amt { flex: none; color: var(--ink-0); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .ql-go { flex: none; font-size: var(--t-xs); font-weight: 600; color: var(--cwc-cobalt-2); white-space: nowrap; }
  .ql-drift {
    margin: var(--s-2) 0 0;
    font-size: var(--t-xs);
    line-height: 1.5;
    color: var(--ink-3);
  }

  /* ── Reach ────────────────────────────────────────────────────────────
     Consent, reachability and blast history. Same vocabulary as ClientDrill's
     Reach block — a lead and a client are the same human two weeks apart and
     the two screens must not look like two products. Fill ladder, hairline,
     tone in the 6px dot only, ONE cobalt accent for the way out. */
  .reach-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
  }
  .reach-num {
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  /* The affordance moves inside a still header; the header does not move. */
  .reach-open {
    appearance: none;
    background: transparent;
    border: none;
    padding: 0;
    font: inherit;
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    cursor: pointer;
    white-space: nowrap;
  }
  .reach-open:hover { color: var(--accent); text-decoration: underline; }
  .reach-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-sm); }

  .reach-state {
    display: flex;
    align-items: flex-start;
    gap: var(--s-2);
    margin: var(--s-2) 0 0;
    font-size: var(--t-sm);
    color: var(--ink-0);
  }
  .reach-state .pd { margin-top: 6px; }
  .reach-txt { min-width: 0; }
  .reach-when { color: var(--ink-3); font-variant-numeric: tabular-nums; }

  .reach-sub {
    margin: var(--s-2) 0 0;
    font-size: var(--t-xs);
    line-height: 1.5;
    color: var(--ink-3);
  }

  .reach-fix {
    margin-top: var(--s-3);
    padding: var(--s-3);
    background: var(--bg-2);
    border: 1px solid var(--line);
    border-radius: var(--r-sm);
  }
  .reach-fix .reach-sub { margin-top: 0; }
  .reach-btn {
    margin-top: var(--s-3);
    appearance: none;
    display: inline-flex;
    align-items: center;
    min-height: 32px;
    padding: 0 12px;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-0);
    background: transparent;
    border: 1px solid var(--line-2);
    border-radius: var(--r-sm);
    cursor: pointer;
  }
  .reach-btn:hover:not(:disabled) { background: var(--bg-3); border-color: var(--accent); }
  .reach-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .reach-btn:disabled { opacity: 0.55; cursor: default; }

  .reach-camps { list-style: none; margin: var(--s-3) 0 0; padding: 0; }
  .reach-camp {
    appearance: none;
    display: flex;
    align-items: center;
    gap: var(--s-2);
    width: 100%;
    text-align: left;
    padding: 8px 10px;
    background: transparent;
    border: none;
    border-top: 1px solid var(--line);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-xs);
    cursor: pointer;
    min-width: 0;
  }
  .reach-camps li:first-child .reach-camp { border-top: none; }
  .reach-camp:hover { background: var(--bg-3); }
  .reach-camp:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .rc-when { flex: none; width: 92px; color: var(--ink-3); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rc-name { flex: 1; min-width: 0; color: var(--ink-0); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rc-state { flex: none; display: inline-flex; align-items: center; gap: 6px; color: var(--ink-2); white-space: nowrap; }
  .rc-state[data-tone="green"] .pd { background: var(--green); }
  .rc-state[data-tone="red"]   .pd { background: var(--negative); }
  .rc-state[data-tone="amber"] .pd { background: var(--amber); }
  /* Reserved slot — always present, so nothing reflows when it lights up. */
  .rc-go { flex: none; width: 14px; text-align: right; color: var(--ink-3); opacity: 0; transition: opacity var(--d-fast) var(--ease-out); }
  .reach-camp:hover .rc-go, .reach-camp:focus-visible .rc-go { opacity: 1; }

  .reach-reply {
    display: flex;
    align-items: flex-start;
    gap: var(--s-2);
    margin: var(--s-2) 0 0;
    font-size: var(--t-xs);
    line-height: 1.5;
    color: var(--ink-2);
  }
  .reach-reply .pd { margin-top: 5px; }

  .reach-refuse {
    display: flex;
    align-items: flex-start;
    gap: var(--s-2);
    margin: 0 0 var(--s-3);
    font-size: var(--t-xs);
    line-height: 1.5;
    color: var(--ink-2);
  }
  .reach-refuse .pd { margin-top: 5px; }

  @media (max-width: 720px) {
    .reach-head { gap: 2px; }
    .reach-btn { width: 100%; justify-content: center; min-height: 44px; }
    .reach-camp { min-height: 44px; }
    /* At 375px the campaign state chip drops below the name rather than
       squeezing both onto one line — a HANDOFF, not a hole: the same three
       facts, stacked. */
    .rc-when { width: 74px; }
    /* At 375px the delivery WORD goes and the dot stays — tone as dots is the
       law anyway, and the word is still there for a screen reader and under a
       long-press tooltip. Hiding the whole chip would lose the only delivery
       fact on the row, which is a hole; this is a handoff. */
    .rc-label {
      position: absolute;
      width: 1px; height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  }
  @media (hover: none), (any-pointer: coarse) {
    /* No hover on a phone, so the chevron cannot be a hover reveal. */
    .rc-go { opacity: 1; }
  }

  /* Tags — the SAME chip vocabulary as ClientDrill: flat, hairline, ink.
     A cobalt-filled capsule here and a flat one there made the two drills
     look like different products. */
  .ld-tags { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .ld-tag {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: var(--t-label); font-weight: 600;
    padding: 3px 6px 3px 10px;
    border-radius: var(--r-sm);
    color: var(--ink-1);
    background: transparent;
    border: 1px solid var(--line-2);
    white-space: nowrap; max-width: 100%;
  }
  .ld-tagx { appearance: none; background: none; border: none; padding: 2px; color: currentColor; opacity: 0.6; cursor: pointer; display: inline-flex; border-radius: 50%; transition: opacity var(--d-fast) var(--ease-out); }
  .ld-tagx:hover { opacity: 1; }
  .ld-taginput { appearance: none; background: none; border: none; outline: none; color: var(--ink-0); font: inherit; font-size: var(--t-xs); padding: 3px 4px; min-width: 80px; flex: 1; }
  .ld-taginput::placeholder { color: var(--ink-3); }
  .ld-tagsugg { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
  .ld-sugg {
    appearance: none; background: transparent;
    border: 1px solid var(--line); color: var(--ink-3);
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    padding: 3px 9px; border-radius: var(--r-md); cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .ld-sugg:hover { color: var(--ink-0); border-color: var(--line-2); }
  .dim { color: var(--ink-3); font-size: var(--t-sm); }
  .est-total { font-weight: 650; color: var(--ink-0); font-variant-numeric: tabular-nums; }
  .est-line { display: block; font-size: var(--t-xs); color: var(--ink-2); margin-top: 2px; }
  .dim strong { color: var(--ink-0); font-weight: 600; }

  /* ONE pill vocabulary — flat, hairline-edged, sentence case. Tone is the
     leading dot; the five tinted stage capsules are gone. */
  .pill {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--t-label); font-weight: 600; text-transform: none; letter-spacing: 0.01em;
    padding: 3px 0; border-radius: 0;
    color: var(--ink-1);
    background: transparent;
    border: none;
    white-space: nowrap; /* pills are atomic — wrap between them, never inside */
  }
  /* Stage tones come from the shared STAGE_META. 'new' (indigo) and
     'contacted' (violet) both resolve to the one cobalt — no second blue and
     no purple in a room that holds a single accent. */
  .pill[data-tone="indigo"] .pd { background: var(--cwc-cobalt-2); }
  .pill[data-tone="violet"] .pd { background: var(--cwc-cobalt-2); }
  .pill[data-tone="amber"]  .pd { background: var(--amber); }
  .pill[data-tone="green"]  .pd { background: var(--green); }
  .pill[data-tone="red"]    .pd { background: var(--negative); }

  /* The ways to reach them as a body row — phones only (the block that
     renders it is gated on the same sheet signal). Open, hairline-ruled. */
  /* Equal house buttons in rows of three — Call · Text · Email, then Map ·
     Log touch — instead of a ragged wrap where the phone number (already in
     the facts rail above) and a full email address set the widths. */
  .sheet-reach {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    align-items: stretch;
    gap: var(--s-2);
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  .sheet-reach :global(button) { min-height: 44px; }
  .sheet-reach .contact { min-height: 44px; justify-content: center; border-radius: var(--r-md); background: var(--bg-2); }
  .sheet-reach :global(.btn) { width: 100%; justify-content: center; }

  .contact {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 6px 12px; border-radius: var(--r-pill);
    background: transparent; border: 1px solid var(--line-2);
    color: var(--ink-1); text-decoration: none;
    font-size: var(--t-xs); font-weight: 600;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
    /* Long emails clip inside the chip, never push the sheet sideways. */
    max-width: 100%; min-width: 0;
  }
  .contact-txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .contact:hover { color: var(--ink-0); background: var(--bg-3); }

  /* ── KV ledger rows — label left ink-3, value right ink-0 tabular, one
     hairline between pairs. Was a gapped 80px form grid with left-aligned
     values; now it reads like the statement every other drill shows. ── */
  .kv { display: grid; grid-template-columns: minmax(72px, auto) minmax(0, 1fr); column-gap: 0; row-gap: 0; margin: 0; }
  /* One hairline per row — label and value stretch to one height. */
  .kv dt, .kv dd { padding: 9px 0; border-top: 1px solid var(--line); align-self: stretch; min-width: 0; display: flex; align-items: center; }
  .kv dt { padding-right: var(--s-4); }
  .kv dt:nth-of-type(1), .kv dd:nth-of-type(1) { border-top: none; padding-top: 0; }
  .kv dt { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); text-transform: none; letter-spacing: 0.01em; white-space: nowrap; }
  .kv dd {
    margin: 0; font-size: var(--t-sm); color: var(--ink-0); font-weight: 500;
    text-align: right; justify-self: stretch; justify-content: flex-end; flex-wrap: wrap; gap: 2px 6px; max-width: 100%;
    overflow-wrap: anywhere; font-variant-numeric: tabular-nums;
  }
  /* The two <select> rows are controls, not figures — they take the whole
     track and stay left-aligned, same rule as JobDrill's .kv-wide. */
  .kv dd:has(.src-select) { justify-self: stretch; justify-content: flex-start; text-align: left; }

  /* ── Stage bar — horizontal stepper ──────────────────────────────────
     Flat, hairline-edged steps. ONE selected treatment (raised neutral fill
     + solid cobalt step number) instead of five tinted variants — the label
     under the number is what names the stage, and "past" reads as a filled
     step number without a second background family. */
  .stage-bar { display: grid; grid-template-columns: repeat(5, 1fr); gap: 4px; }
  .stage {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line-2);
    color: var(--ink-2);
    padding: 10px 8px;
    border-radius: var(--r-md);
    font: inherit;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
    position: relative;
    min-width: 0;
  }
  .stage:hover  { background: var(--bg-3); border-color: var(--line-3); color: var(--ink-0); }
  .stage.past   { color: var(--ink-2); }
  .stage.active { color: var(--ink-0); background: var(--bg-3); border-color: var(--line-3); }
  .stage-num {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    background: transparent;
    border: 1px solid var(--line-2);
    width: 22px; height: 22px;
    border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    font-variant-numeric: tabular-nums;
    flex: none;
  }
  .stage.past .stage-num { color: var(--ink-1); border-color: var(--line-3); }
  /* Solid fill under a white label → --accent-solid (AA-safe cobalt). */
  .stage.active .stage-num { background: var(--accent-solid); border-color: var(--accent-solid); color: white; }
  .stage-label { font-size: var(--t-label); font-weight: 600; letter-spacing: 0.01em; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .empty { padding: var(--s-7); text-align: center; color: var(--ink-3); display: flex; flex-direction: column; align-items: center; gap: var(--s-3); }
  .empty p { margin: 0; }
  .empty-link {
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
  .empty-link:hover { color: var(--ink-0); background: var(--bg-3); border-color: var(--line-3); }

  @media (max-width: 720px) {
    /* One column on a phone is DrillShell's rule; only the local divider
       above needs undoing here, because only it outranks DrillShell. */
    .grid-2 > .block + .block { border-left: none; padding-left: 0; }
    /* Stage changes happen in the field — a 5-across grid clips labels and
       shrinks tap targets on phones. Scroll the row instead, with a right-
       edge fade so the scroll affordance is visible. */
    .stage-bar {
      display: flex;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-x: contain;
      padding-bottom: 2px;
      mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
      -webkit-mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
    }
    .stage { flex: 0 0 auto; min-width: 96px; min-height: 44px; }
    /* Thumb targets — contact chips, tag controls, selects reach 44px. */
    .contact { min-height: 44px; padding: 8px 14px; }
    .src-select { min-height: 44px; }
    .quote-link { min-height: 44px; }
    .conv-rail { min-height: 44px; }
    .ld-taginput { min-height: 44px; }
    .ld-sugg { min-height: 44px; padding: 8px 14px; font-size: var(--t-xs); display: inline-flex; align-items: center; }
    .empty-link { min-height: 44px; }
    /* Tag remove × — 44px hit area; negative margins keep the chip's
       visual size (same pattern as ClientDrill). */
    .ld-tagx {
      width: 44px; height: 44px;
      margin: -14px -18px -14px -8px;
      align-items: center; justify-content: center;
    }
  }
</style>
