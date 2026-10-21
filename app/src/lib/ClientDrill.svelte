<script>
  import { store, updateClient, patchData, createQuote, createInvoice, canManage, viewerName, cleanerOptions } from './store.svelte.js';
  import { gmailCompose } from './emailTemplates.js';
  // Identity seam (lib/business.js, a leaf module — cycle-safe): the client
  // statement export is a customer-facing document and must name the operator.
  import { businessName, taxLabel } from './business.js';
  import { mapsUrl } from './maps.js';
  import { openQuote, openInvoice, openCampaign } from './drills.svelte.js';
  import { comms, threadForClient, threadForPhone, formatPhone, startThreadsSubscription, inAppTexting } from './comms.svelte.js';
  // THE DELIVERY LADDER, read through its own reader. Six characters, each a
  // different fact; branching on the raw character is what breaks the next
  // time the alphabet grows.
  import { outcomeMeta, sidAt, undeliveredReason } from './campaigns.svelte.js';
  // THE ONE ROSTER WALK. `campaignsForPhone` lives in the conversation pane's
  // module block and is the only index-aligned walk of `recipientRefs` in the
  // app (campaign-attribution.test.mjs pins that there is exactly one). This
  // drill used to carry a private copy that probed a `campaignsForRecipient`
  // export campaigns.svelte.js has never shipped.
  import { campaignsForPhone } from './comms/ConversationPane.svelte';
  // CONSENT, FROM THE ONE LEAF. lib/consent.js answers "may we text this
  // person" for the chase queue, both record drills, the composer, the pane
  // and the inbox; the books are parameters, so nothing here re-implements
  // the last-ten-digits rule the campaign audience builder applies.
  import { reachOf, reachAt } from './consent.js';
  import OptOutChip from './OptOutChip.svelte';
  import ThreadIntel from './ThreadIntel.svelte';
  import RecurringPanel from './RecurringPanel.svelte';
  import { seriesStatus, effectiveSeries, freqDays, freqLabel } from './recurring.js';
  import { money, moneyExact, relativeDay, fmtTime, todayISO, daysSince, invoiceDue, initials, colorFor, toDateString, displayCleaner, quoteValue, clientLedger, daysAgo, inDays, greetClient } from './format.js';
  import { isInvoicePaid, isJobPaid, isJobDone, isJobCash, avgGapDays, isClientOverdue, salesAttribution } from './pay.js';
  import { displayName } from './people.js';
  // THE AUDIT TRAIL. audit.js reconstructs the relationship arc from stamps
  // that already exist — the client's own (added, converted from a lead) plus
  // a rolled-up window of the jobs, invoices and quotes hanging off it. It is
  // the SAME reconstruction the job and invoice drills run, so a payment can
  // never tell one story here and another in its own drill.
  import { auditForClient, mergeEvents, summarize, toMs } from './audit.js';
  import CashBadge from './CashBadge.svelte';
  // ↑ ALL legacy status/payStatus checks below were converted to call the
  // tolerant helpers (isJobDone / isJobPaid / isInvoicePaid). Earlier the
  // drill ran `j.status === 'done'` literals which missed jobs whose
  // `completedAt` was stamped without a status flip (legacy admin path).
  import Modal, { isSheetViewport, watchSheetViewport } from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import DrillShell from './DrillShell.svelte';
  import InlineEdit from './InlineEdit.svelte';
  import ConfirmInline from './ConfirmInline.svelte';
  import ActivityFeed from './ActivityFeed.svelte';
  import SendComposer from './SendComposer.svelte';
  import PhotoStrip from './PhotoStrip.svelte';
  import QuickScheduleModal from './QuickScheduleModal.svelte';
  import { toast } from './toast.svelte.js';
  // ONE ERROR VOICE. firestore.js turns whatever was thrown into one sentence
  // that names the action and the reason; no surface in this drill prints raw
  // exception text at a person any more.
  //
  // AND ONE SENTENCE PER FAILURE. Every catch below is guarded on `toasted`
  // (firestore.js:547): the store's own classifier sets that flag only when it
  // has already put a sentence on screen, so an unguarded `toast.error` here
  // would stack a second one for the same write. The guard is not `cwc` —
  // that is stamped on every classified error including the silent ones, whose
  // sentence this drill still owes.
  import { actionFailed } from './firestore.js';
  // The bundle link, minted and delivered by the one function that knows how
  // a link reaches a device: share sheet on touch, clipboard on desktop, an
  // on-screen Copy action when the clipboard refuses.
  import { copyBundleLink, shareClientPage, stopClientPage } from './share.js';
  import { serviceTitleLabel, serviceLineLabel, jobNoun, jobCount, jobNounWithArticle } from './trades.js';

  let quickScheduleOpen = $state(false);
  let confirmDelete    = $state(false);
  let busy             = $state(null); // 'delete' | null
  let bundleBusy       = $state(false); // mint + copy in-flight
  let pageBusy         = $state(false); // customer page link in-flight

  // The customer's own page: visits, bills and quotes on one link that the
  // server keeps current (functions/hub-fns.js). Same link every time.
  async function sharePage() {
    if (!client || pageBusy) return;
    pageBusy = true;
    try { await shareClientPage(client.id); }
    catch (e) { if (!e?.toasted) toast.error(actionFailed('make their page link', e)); }
    finally { pageBusy = false; }
  }
  async function stopPage() {
    if (!client || pageBusy) return;
    pageBusy = true;
    try { await stopClientPage(client.id); }
    catch (e) { if (!e?.toasted) toast.error(actionFailed('switch their page off', e)); }
    finally { pageBusy = false; }
  }

  // Generate (or refresh) a bundle share link that contains EVERY active
  // proposal for this client and get it onto this device. Customer opens the
  // link → BundlePublic renders a single-page experience with all proposals +
  // a combined header total. Re-running this re-mints the same
  // `bundle_<clientId>` token, so the URL stays stable and any recent quote
  // edit gets picked up — no need to resend a different link.
  //
  // The delivery is share.js's job, not this drill's: the share sheet on a
  // phone, the clipboard on a desktop, and an on-screen Copy action when the
  // clipboard refuses. The old fallback was a `window.prompt`, which on a
  // phone is a blocking system dialog you cannot select text out of.
  async function sendBundle() {
    if (!client || bundleBusy) return;
    bundleBusy = true;
    try {
      await copyBundleLink(client.id, activeQuotes.length);
    } catch (e) {
      if (!e?.toasted) toast.error(actionFailed('build that bundle link', e));
    } finally {
      bundleBusy = false;
    }
  }

  // Delete this client. Refuses if there's a linked job, invoice, or quote
  // (those would become orphans). Owner can clean those up first, then come
  // back. Soft refusal — not a destructive cascade — because losing AR or
  // job-history by accident is much worse than the extra step.
  async function doDelete() {
    if (!client) return;
    const linkedCount =
      clientJobs.length +
      clientInvoices.length +
      clientQuotes.length;
    if (linkedCount > 0) {
      toast.error(
        'Client has ' + linkedCount + ' linked records. Delete or reassign them first.'
      );
      confirmDelete = false;
      return;
    }
    busy = 'delete';
    const snapshot = { ...client };
    try {
      const id = client.id;
      await patchData((raw) => ({
        clients: (raw.clients || []).filter(c => c.id !== id)
      }));
      close();
      // ONE undo window for the whole app, and an honest one: Toaster runs the
      // restore, and if it fails it says so in the app's own voice and leaves
      // the row up with Undo re-enabled. A site-level catch here would have
      // dismissed the only way back.
      toast.undo(
        'Client deleted' + (snapshot.name ? ' · ' + snapshot.name : ''),
        async () => { await patchData((raw) => ({ clients: [...(raw.clients || []), snapshot] })); },
        { undoVerb: 'put the client back' }
      );
    } catch (e) {
      if (!e?.toasted) toast.error(actionFailed('delete this client', e));
    } finally {
      busy = null;
    }
  }

  // ─── New quote pre-linked to this client ───
  // The legacy /quotes → New flow drops you into a quote with no clientId,
  // which is what created the original dispatch-assistant blocker. From
  // the client surface we already know which client to link, so create the
  // draft + open the QuoteDrill in one shot.
  let quoteBusy = $state(false);
  async function addQuote() {
    if (!client || quoteBusy) return;
    quoteBusy = true;
    try {
      const num = await createQuote({
        clientId:       client.id,
        clientName:     client.name    || '',
        clientPhone:    client.phone   || '',
        clientEmail:    client.email   || '',
        clientAddress:  client.address || '',
        contactName:    client.name    || '',
        contactPhone:   client.phone   || '',
        contactEmail:   client.email   || '',
        contactAddress: client.address || '',
        service:        client.service || '',
        title:          '',
        items:          [],
        status:         'draft',
        depositPct:     0
      });
      // HAND OFF, DO NOT CLOSE-AND-WAIT. openDrill swaps the slot atomically,
      // so calling the opener directly replaces this drill with the quote in
      // one frame; close() plus a timer flashed the bare screen in between and
      // lost the handoff entirely if anything opened during the wait.
      // The name is read BEFORE the hand-off: openQuote swaps this sheet out,
      // `client` goes null, and `client.name` threw into the catch below —
      // a "Couldn't draft a quote" error over a quote that had just opened.
      const who = client.name || 'client';
      openQuote(num);
      toast.success('Quote #' + num + ' drafted for ' + who);
    } catch (e) {
      if (!e?.toasted) toast.error(actionFailed('draft a quote for this client', e));
    } finally {
      quoteBusy = false;
    }
  }

  // ─── New invoice pre-billed to this client ───
  // The ad-hoc billing path (no job, no quote). Creates the draft with the
  // client + billTo already stamped and opens the invoice builder on top.
  let invoiceBusy = $state(false);
  async function addInvoice() {
    if (!client || invoiceBusy) return;
    invoiceBusy = true;
    try {
      const id = await createInvoice({
        clientId:      client.id,
        billToName:    client.name    || '',
        billToPhone:   client.phone   || '',
        billToEmail:   client.email   || '',
        billToAddress: client.address || '',
        service:       client.service || ''
      });
      // Same atomic handoff as addQuote — the opener swaps the slot itself.
      const who = client.name || 'client';   // before the hand-off, as above
      openInvoice(id);
      toast.success('Invoice #' + id + ' drafted for ' + who);
    } catch (e) {
      if (!e?.toasted) toast.error(actionFailed('draft an invoice for this client', e));
    } finally {
      invoiceBusy = false;
    }
  }

  let {
    clientId = $bindable(null),
    onJob = null,
    onInvoice = null,
    onQuote = null
  } = $props();

  const open    = $derived(clientId !== null);
  const client  = $derived(clientId !== null ? store.clients.find(c => c.id === Number(clientId)) : null);

  const clientJobs       = $derived(client ? store.jobs.filter(j => j.clientId === client.id).sort((a, b) => (b.date || '').localeCompare(a.date || '')) : []);
  const clientInvoices   = $derived(client ? store.invoices.filter(i => i.clientId === client.id).sort((a, b) => (b.date || '').localeCompare(a.date || '')) : []);
  // Quotes live in cwc/quotes (separate doc) — match by clientId.
  const clientQuotes     = $derived(client ? store.quotes.filter(q => q.clientId === client.id).sort((a, b) => (b.date || '').localeCompare(a.date || '')) : []);
  // Active quotes (not declined / not expired) — used to gate the
  // "Send proposals as one link" CTA. Sam only sees that button when
  // a client has 2+ active proposals (e.g. Monaco with Underground +
  // Surface), otherwise the existing individual share link is enough.
  const activeQuotes = $derived(clientQuotes.filter(q => {
    const s = String(q.status || 'draft');
    // An empty $0 draft is not a proposal to bundle into one link.
    if (s === 'draft' && !quoteValue(q)) return false;
    return s !== 'declined' && s !== 'expired';
  }));
  // THE CONVERSATION, FOUND TWO WAYS. `threadForClient` matches on the
  // server-written `matchedKind`/`matchedId` pair — which is only ever
  // stamped when an INBOUND text arrived while this client was already on the
  // books. A client added after they first texted, or one whose number the
  // matcher never resolved, owns a thread this drill could not see: the
  // record sat one field away from its own conversation and said "no texts
  // yet". Falling back to the number closes that, and costs one array scan.
  const thread           = $derived(
    client ? (threadForClient(client.id) || (client.phone ? threadForPhone(client.phone) : null)) : null
  );
  // The thread cache is what carries consent, so it has to be live on EVERY
  // tab, not only the one where ThreadIntel happens to be mounted. Idempotent.
  $effect(() => { if (open) startThreadsSubscription(); });

  // ═══════════════════════════════════════════════════════════════════════
  // REACH — MAY WE TEXT THIS PERSON, AND IF NOT, WHO SAID SO
  // ═══════════════════════════════════════════════════════════════════════
  // Consent is written in FOUR places and, before this, read in one.
  //   · the client row            functions/index.js:571
  //   · the lead row              same write, both leads arrays
  //   · ANY other card on the same number — a STOP is about the phone, not
  //     the card it happens to sit on (campaigns.svelte.js flagOptOut)
  //   · the THREAD doc            functions/index.js:653-657 — plus keyword,
  //     timestamp and source.
  //
  // The fourth one is the whole point. functions/index.js has an explicit
  // degrade path where the thread takes the flag and the CRM row does not,
  // and it tells the owner by SMS to "check the app" — an app with no screen
  // that could show him. This drill is that screen.
  //
  // ONE RULE, ONE PLACE. The rule is lib/consent.js — driven directly by
  // v2/scripts/consent.test.mjs, keyed on the same last ten digits the
  // campaign audience builder uses, and read by every surface that shows a
  // person. This file used to carry a verbatim copy of it.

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

  const reach = $derived(client
    ? reachOf({ record: client, kind: 'client', phone: client.phone, thread, clients: store.clients, leads: store.leads })
    : null);

  // When the stop was recorded, in this app's own day language. Thread stamps
  // are Firestore Timestamps and record stamps are ISO strings — reachAt
  // flattens both to ms so one formatter can serve either.
  function reachDay(ms) {
    if (!Number.isFinite(ms)) return '';
    const iso = toDateString(new Date(ms));
    return iso ? relativeDay(iso) : '';
  }

  // The blast history for this person, plus the two things it is asked for:
  // did the last one land, and did they answer it.
  const clientCampaigns = $derived(client ? campaignsFor({ id: client.id, kind: 'client', phone: client.phone }) : []);
  const campaignRead = $derived.by(() => {
    const list = clientCampaigns.map(c => ({ ...c, ms: reachAt(c.sentAt), meta: outcomeMeta(c.outcome) }));
    const latest = list[0] || null;
    // The thread only carries its LAST message — the same fact CampaignDrill
    // scores "replied" on. So this says exactly what it can prove: their most
    // recent message is inbound and it is newer than that blast. It does not
    // claim the blast caused it, and it goes quiet the moment somebody
    // answers them, which is honest rather than sticky.
    const lastInboundMs = thread?.lastMsgDirection === 'in' ? reachAt(thread.lastMsgAt) : null;
    const repliedAfter = !!(latest && lastInboundMs && latest.ms && lastInboundMs > latest.ms);
    // WHY IT NEVER ARRIVED. The roster has always filed the carrier's own
    // code for this person's slot (handleCampaignReceipt indexes every bounce
    // by position); nothing outside the campaign screens had ever read it, so
    // a record could say "Never arrived" and not say why or what to do. The
    // newest lost run answers for the set — one sentence, no chrome.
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

  // Adopt the flag the conversation already carries. This is the control the
  // owner's "thread flagged; CRM row NOT flagged - check the app" SMS has been
  // pointing at since the degrade path shipped — the app could not show it,
  // let alone fix it. A HUMAN presses this; nothing here writes on its own.
  let consentBusy = $state(false);
  async function adoptThreadStop() {
    if (!client || consentBusy) return;
    consentBusy = true;
    try {
      await updateClient(client.id, {
        smsOptOut: true,
        smsOptOutAt: new Date().toISOString(),
        smsOptOutVia: 'thread-adopt'
      });
      toast.success('Opt-out recorded on ' + (client.name || 'the client') + ' — campaigns will skip them');
    } catch (e) { if (!e?.toasted) toast.error(actionFailed('record the opt-out on this client', e)); }
    finally { consentBusy = false; }
  }
  async function clearStaleStop() {
    if (!client || consentBusy) return;
    consentBusy = true;
    try {
      await updateClient(client.id, {
        smsOptOut: false,
        smsOptInAt: new Date().toISOString(),
        smsOptOutVia: 'thread-resume'
      });
      toast.success('Opt-out cleared — ' + (client.name || 'they') + ' can receive campaigns again');
    } catch (e) { if (!e?.toasted) toast.error(actionFailed('clear the opt-out on this client', e)); }
    finally { consentBusy = false; }
  }

  // Into the conversation, from the record. Same `#/comms?t=` deep link
  // ThreadIntel and CampaignDrill already use — one route, one param.
  function openConversation() {
    if (!thread?.id) return;
    close();
    location.hash = '#/comms?t=' + encodeURIComponent(thread.id);
  }

  // WHAT THIS CLIENT IS WORTH — one function, shared with the Comms rail.
  //
  // Revenue is money ACTUALLY collected, not the gross sum of every booking
  // past + future: only done + paid jobs count, and unpaid / scheduled stay
  // separate via the `unpaid` derivation below. That definition was right
  // here and WRONG one tap away — ContextRail printed the same word,
  // "Lifetime", over `reduce(+j.total)` across every job including cancelled,
  // with the button that opens this drill sitting directly underneath it. The
  // rail's figure was always the larger, and nothing in the app said why.
  //
  // Both screens now call clientLedger() in format.js — the quoteValue
  // precedent, where ten surfaces once disagreed about what a quote was
  // worth. The two tolerant tests are handed in because format.js imports
  // nothing (pay.js imports IT, and so does the public customer document
  // chunk). Don't rebuild this reduce here or there; one-number.test.mjs
  // fails if either file does.
  // The pair, named once for the row-level reads further down (the per-year
  // buckets in the Jobs tab). clientLedger() applies exactly this rule —
  // isJobDone(j) && isJobPaid(j) — when it sums the hero, so the name and the
  // function are two doors onto one definition, not two definitions.
  const isCollectedJob = (j) => isJobDone(j) && isJobPaid(j);
  const ledger  = $derived(clientLedger(clientJobs, isJobDone, isJobPaid));
  const revenue = $derived(ledger.collected);
  const unpaid  = $derived(clientInvoices.filter(i => !isInvoicePaid(i)).reduce((s, i) => s + invoiceDue(i), 0));
  // The last CLEAN: the newest completed job dated today or earlier. This was
  // clientJobs[0] — the newest job of any kind — so a client with a visit
  // booked for next month read "Last clean -25d ago", and the overdue test
  // below measured the rhythm from a day that has not happened.
  const lastJob = $derived.by(() => {
    const t = todayISO();
    return clientJobs.find(j => j.date && j.date <= t && isJobDone(j))?.date || null;
  });
  // SOONEST FIRST. clientJobs is newest-first for history, and `upcoming`
  // inherited that order — so the list on Overview put the visit furthest in
  // the future at the TOP and the very next one at the BOTTOM, and every
  // "next visit" read had to reach for [length - 1]. Invisible on a window
  // client with one booking; a daily lie on a snow account with a dozen
  // pre-booked visits, where the only row that matters is the next one.
  const upcoming= $derived(
    clientJobs
      .filter(j => (j.date || '') >= todayISO() && !isJobDone(j))
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''))
  );
  const nextVisit = $derived(upcoming[0] || null);

  // ─── Cadence & re-booking radar ───
  // Compute the typical gap between this client's past cleans and how many
  // days have passed since the last one. If they're past their usual cadence
  // and have nothing scheduled, surface a "Re-book now" CTA. All thresholds
  // come from pay.js so Dashboard's overdue radar agrees with this drill.
  const doneClientJobs = $derived(clientJobs.filter(j => isJobDone(j) && j.date));
  // A rhythm needs at least two gaps. From two visits (one gap) the card
  // read "~3d cadence" and "About weekly · due in 2d" for a client who had
  // simply been out twice in one week.
  // A rhythm needs three different visit DAYS (two gaps): two jobs on one day
  // and a third four days later read "About every 4 days · due in 4 days".
  const avgCadenceDays = $derived(new Set(doneClientJobs.map(j => j.date).filter(Boolean)).size >= 3 ? avgGapDays(doneClientJobs.map(j => j.date)) : null);
  // null (not Infinity) when there's no clean history — isClientOverdue and
  // overdueBy below depend on that sentinel. Day math goes through the shared
  // format.js daysSince so it matches every other "days since" in the app.
  const daysSinceLastClean = $derived(lastJob ? daysSince(lastJob) : null);
  const cadenceFromField = $derived(Number(client?.cadence) || null);
  // A RECURRING PLAN IS THE RHYTHM. The header read "About every 2 days" (a
  // guess from three visits) over a Weekly plan the owner set, and the plan
  // panel said "1 day overdue" while the read said "due now". With a plan,
  // its frequency and its own due state speak for this client.
  const activePlan = $derived(client ? (store.recurringSeries || []).find((s) => s.clientId === client.id && s.active) || null : null);
  const planStatus = $derived(activePlan ? seriesStatus(effectiveSeries(activePlan, store.jobs || []), 14) : null);
  // Effective cadence: manual field, then the plan, then the observed average.
  const effectiveCadence = $derived(cadenceFromField || (activePlan ? freqDays(activePlan.frequency) : null) || avgCadenceDays);
  // With a plan, its panel carries the re-book (Book · Skip) — no second
  // "Overdue for re-book" banner computed by a different rule.
  const isOverdue = $derived(
    !activePlan && upcoming.length === 0 && isClientOverdue(daysSinceLastClean, effectiveCadence)
  );
  const overdueBy = $derived(
    isOverdue && effectiveCadence ? Math.max(0, (daysSinceLastClean || 0) - effectiveCadence) : 0
  );

  // Tag suggestions show while the tag field has focus.
  let tagFocus = $state(false);

  const saveCadence = (v) => updateClient(clientId, { cadence: Number(v) || null });

  // Nothing has ever been put on the calendar for this client — not done, not
  // booked, not even a cancelled visit. When they came in through the pipeline
  // that is a won deal nobody finished: it leaves the leads board (archived as
  // "booked") and then sits here forever with no signal on it.
  const neverBooked = $derived(!!client && clientJobs.length === 0);
  // Added in the last two weeks and not booked yet: that's a new client, not
  // a dropped one. The red "Never booked" alarm waits until it means something.
  const freshClient = $derived.by(() => {
    const at = Date.parse(client?._createdAt || client?.createdAt || client?._convertedAt || client?._importedAt || '');
    return Number.isFinite(at) && Date.now() - at < 14 * 86400e3;
  });

  // ─── THE JOBS TAB, WHEN THERE ARE THIRTY OF THEM ───────────────────────
  // A window client has four visits a year. A snow account has one per storm
  // — twenty, thirty, forty in a single winter — and the tab was a flat list
  // of raw ISO dates with a 40-row lid: a wall you cannot read a season out
  // of. Bucketing by calendar year and stating that year's visits and what
  // it collected turns the wall into a ledger. Two numbers and a period, no
  // chart. Undated rows (legacy imports) fall into their own bucket last
  // instead of silently claiming a year they never had.
  const JOB_ROW_CAP = 60;
  const jobYears = $derived.by(() => {
    const map = new Map();
    for (const j of clientJobs) {
      const y = String(j.date || '').slice(0, 4).trim() || 'Undated';
      let g = map.get(y);
      if (!g) { g = { year: y, jobs: [], done: 0, collected: 0 }; map.set(y, g); }
      g.jobs.push(j);
      if (isJobDone(j)) g.done += 1;
      // THE HERO'S RULE, ONE ROW AT A TIME. The whole-client figures come off
      // clientLedger(); a year bucket asks the same question at a smaller
      // scale, and it asks it through the same named test rather than
      // restating the pair a third time. A year's "collected" line and the
      // figure at the top of the drill are now one rule read at two scales.
      if (isCollectedJob(j)) g.collected += Number(j.total) || 0;
    }
    // clientJobs is newest-first, so insertion order is already newest year
    // first and the undated bucket lands last.
    return [...map.values()];
  });
  // The lid is spent across the groups rather than chopping the list at a
  // year boundary — so the cap can never hide a whole season without saying
  // how many rows it swallowed.
  const jobGroupsShown = $derived.by(() => {
    let left = JOB_ROW_CAP;
    const out = [];
    for (const g of jobYears) {
      if (left <= 0) break;
      out.push({ ...g, rows: g.jobs.slice(0, left) });
      left -= Math.min(left, g.jobs.length);
    }
    return out;
  });
  const jobRowsShown = $derived(jobGroupsShown.reduce((s, g) => s + g.rows.length, 0));

  // ─── THE READ ────────────────────────────────────────────────────────────
  // Everything below is a PURE read of records the app already holds (jobs,
  // invoices, quotes, leads, the client doc). No new fields, no writes, no
  // backend. Names are all new so none of the money/cadence derivations above
  // (revenue, unpaid, upcoming, isOverdue, effectiveCadence…) change meaning.

  // Whole calendar days between two date-ish values, noon-anchored the same
  // way format.js daysSince is, so "paid in 6 days" counts like every other
  // day-count in the app. Returns null when either end is unusable.
  function daysBetween(fromVal, toVal) {
    const a = toDateString(fromVal), b = toDateString(toVal);
    if (!a || !b) return null;
    const ta = Date.parse(a + 'T12:00:00'), tb = Date.parse(b + 'T12:00:00');
    if (!Number.isFinite(ta) || !Number.isFinite(tb)) return null;
    return Math.round((tb - ta) / 86_400_000);
  }
  function monthYear(val) {
    const d = toDateString(val);
    if (!d) return '';
    const dt = new Date(d + 'T12:00:00');
    if (isNaN(dt.getTime())) return '';
    return dt.toLocaleDateString('en-CA', { month: 'short', year: 'numeric' });
  }

  // Ticket size — what one visit is worth. Averaged over CLEANS THEY PAID
  // FOR, matching the `revenue` numerator above, so avg × count === lifetime.
  // It is the LEDGER'S OWN set of rows, not a third copy of the filter that
  // built the numerator: sum and count now come from one walk, so avg × count
  // cannot stop equalling the hero the way it would the first time somebody
  // edited one filter and not the other.
  const paidCleans = $derived(ledger.paidJobs);
  const avgTicket  = $derived(paidCleans.length ? Math.round(revenue / paidCleans.length) : 0);
  const lastTicket = $derived(Number(doneClientJobs[0]?.total) || 0);

  // ─── Direction ───
  // The hero already carries lifetime revenue. Repeating it as the first cell
  // of the read was the loudest duplicate in this drill — same money, same
  // sub-line, 200px apart. What a relationship actually needs next is
  // DIRECTION: what they spent in the last twelve months against the twelve
  // before it. Same numerator as `revenue` (cleans done AND paid), so the two
  // windows and the lifetime figure are all measuring the same thing.
  function daysAgoISO(n) {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() - n);
    return toDateString(d);
  }
  const revWindow = $derived.by(() => {
    const y1 = daysAgoISO(365), y2 = daysAgoISO(730);
    let cur = 0, prev = 0, curN = 0;
    for (const j of paidCleans) {
      const d = toDateString(j.date);
      if (!d) continue;
      if (d >= y1)      { cur  += Number(j.total) || 0; curN++; }
      else if (d >= y2) { prev += Number(j.total) || 0; }
    }
    return { cur, prev, curN };
  });
  const recentCell = $derived.by(() => {
    const { cur, prev, curN } = revWindow;
    if (cur > 0) {
      return {
        val: money(cur),
        sub: prev > 0
          ? money(prev) + ' the year before'
          : jobCount(curN) + ' this year'
      };
    }
    if (paidCleans.length) return { val: '—', sub: 'nothing in the last year' };
    // Done but not paid: the visit happened ("Last wash · Today" sits right
    // above) — it's the money that hasn't come in.
    if (doneClientJobs.length) return { val: '—', sub: 'nothing collected yet' };
    return { val: '—', sub: 'no completed visit yet' };
  });

  // Tenure. clientJobs is sorted newest-first and undated rows sort last, so
  // scan for the true minimum instead of reading the tail.
  const firstJobDate = $derived.by(() => {
    let min = null;
    for (const j of clientJobs) {
      const d = String(j.date || '');
      if (d && (!min || d < min)) min = d;
    }
    return min;
  });
  const sinceDate  = $derived(firstJobDate || toDateString(client?._createdAt || client?.createdAt || client?._convertedAt || client?._importedAt) || '');
  const sinceLabel = $derived(monthYear(sinceDate));
  const tenureLabel = $derived.by(() => {
    const d = sinceDate ? daysSince(sinceDate) : Infinity;
    if (!Number.isFinite(d) || d < 45) return '';
    if (d < 365) return Math.round(d / 30) + ' months';
    const yrs = Math.round((d / 365) * 10) / 10;
    return (Number.isInteger(yrs) ? yrs : yrs.toFixed(1)) + (yrs === 1 ? ' year' : ' years');
  });

  // What the cadence number MEANS right now — booked / overdue / due soon.
  // Reuses the existing isOverdue + effectiveCadence derivations verbatim.
  const cadenceRead = $derived.by(() => {
    if (nextVisit) return { tone: 'green', text: 'booked ' + relativeDay(nextVisit.date) };
    if (planStatus) {
      const t = planStatus.label.charAt(0).toLowerCase() + planStatus.label.slice(1);
      return { tone: planStatus.key === 'overdue' ? 'red' : planStatus.key === 'due' ? 'amber' : 'green', text: t };
    }
    if (isOverdue) return { tone: 'red', text: overdueBy > 0 ? inDays(overdueBy) + ' past due' : 'due now' };
    if (effectiveCadence && daysSinceLastClean != null) {
      const left = effectiveCadence - daysSinceLastClean;
      return left <= 0 ? { tone: 'amber', text: 'due now' } : { tone: 'green', text: 'due in ' + inDays(left) };
    }
    if (daysSinceLastClean != null) return { tone: 'gray', text: daysSinceLastClean === 0 ? `last ${jobNoun()} today` : daysSinceLastClean === 1 ? `last ${jobNoun()} yesterday` : `${inDays(daysSinceLastClean)} since the last ${jobNoun()}` };
    return { tone: 'gray', text: `no ${jobNoun({ plural: true })} yet` };
  });

  // What they buy — service mix across their whole history, most-bought first.
  const serviceMix = $derived.by(() => {
    const m = new Map();
    for (const j of clientJobs) {
      // A job booked off a quote is named "House wash + Driveway"; each part
      // is a service they bought, not a third service of its own. Only those:
      // a service the owner NAMED "Window + gutter package" is one service,
      // and read as "Window (1) · gutter package (1)" when split.
      const parts = j.quoteId != null ? String(j.service || '').split(' + ') : [String(j.service || '')];
      for (const part of parts) {
        const s = part.trim();
        if (!s || /^\d+ more$/.test(s)) continue;
        m.set(s, (m.get(s) || 0) + 1);
      }
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([label, n]) => ({ label, n }));
  });
  const serviceLabel = $derived(serviceMix.slice(0, 3)
    .map(s => s.label + (serviceMix.length > 1 || s.n > 1 ? ` (${s.n})` : ''))
    .join(' · '));

  // Who usually cleans them — the crew relationship, not just the money one.
  const usualCrew = $derived.by(() => {
    // No crew: every visit was the owner's — "Crew · Dana Northfield" said nothing.
    if (cleanerOptions().length === 0) return '';
    const m = new Map();
    for (const j of doneClientJobs) {
      const c = String(j.cleaner || '').trim();
      if (!c) continue;
      const k = c.toLowerCase();
      const e = m.get(k) || { label: c, n: 0 };
      e.n += 1;
      m.set(k, e);
    }
    const top = [...m.values()].sort((a, b) => b.n - a.n);
    if (!top.length) return '';
    return top.slice(0, 2).map(t => displayCleaner(t.label) + (top.length > 1 ? ` (${t.n})` : '')).join(' · ');
  });

  // "No number on file" used to end there; the number's field sat further
  // down the sheet. This takes you to it, already open for typing.
  function addPhone() {
    const el = typeof document !== 'undefined' ? document.getElementById('cd-phone-edit') : null;
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.querySelector('button')?.click();
  }

  // How they pay. Invoices carry the truthful method once one exists; jobs are
  // the fallback for the cash-at-the-door history that never got invoiced.
  function payLabel(k) {
    const s = String(k || '').toLowerCase();
    if (s === 'cash') return 'Cash';
    if (s === 'card' || s === 'credit' || s === 'stripe') return 'Card';
    if (s === 'cheque' || s === 'check') return 'Cheque';
    if (s.replace(/[^a-z]/g, '') === 'etransfer') return 'E-transfer';
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
  }
  const payMix = $derived.by(() => {
    const tally = (rows, isPaid) => {
      const m = new Map();
      for (const r of rows) {
        if (!isPaid(r)) continue;
        const k = String(r.payMethod || '').trim().toLowerCase();
        if (k) m.set(k, (m.get(k) || 0) + 1);
      }
      return m;
    };
    let m = tally(clientInvoices, isInvoicePaid);
    if (m.size === 0) m = tally(clientJobs, isJobPaid);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ label: payLabel(k), n }));
  });
  // How FAST they pay — mean days from invoice date to the paid stamp.
  const avgPayDays = $derived.by(() => {
    const gaps = [];
    for (const i of clientInvoices) {
      if (!isInvoicePaid(i)) continue;
      const g = daysBetween(i.date, i.paidAt);
      if (g != null && g >= 0 && g < 400) gaps.push(g);
    }
    if (!gaps.length) return null;
    return Math.round(gaps.reduce((s, x) => s + x, 0) / gaps.length);
  });
  // One strip cell: how fast over how they pay. Speed leads when there's an
  // invoice history to measure; otherwise the method carries the cell.
  const payCell = $derived.by(() => {
    const method = payMix.slice(0, 2).map(p => p.label + (payMix.length > 1 ? ` (${p.n})` : '')).join(' · ');
    if (avgPayDays != null) {
      const v = avgPayDays <= 0 ? 'Same day' : avgPayDays === 1 ? '1 day' : avgPayDays + ' days';
      return { val: v, sub: method || 'on invoice' };
    }
    if (method) return { val: payMix[0].label, sub: payMix[0].n + ' payment' + (payMix[0].n === 1 ? '' : 's') + ' on file' };
    return { val: '—', sub: 'no payments on file' };
  });

  // Their rhythm in words. The quick-facts strip above already carries the raw
  // cadence number — this line says what it MEANS, so the two never repeat.
  function cadencePhrase(d) {
    if (!d) return '';
    // "About weekly" for a 2-day gap contradicted the header's "About every
    // 2 days" on the same screen.
    if (d <= 1)   return 'about daily';
    if (d <= 4)   return 'about every ' + d + ' days';
    if (d <= 10)  return 'about weekly';
    if (d <= 18)  return 'about every 2 weeks';
    if (d <= 45)  return 'about monthly';
    if (d <= 80)  return 'about every 2 months';
    if (d <= 130) return 'about quarterly';
    if (d <= 250) return 'about twice a year';
    return 'about once a year';
  }
  const rhythmLabel = $derived.by(() => {
    const p = activePlan ? freqLabel(activePlan.frequency).toLowerCase() + ' plan' : effectiveCadence ? cadencePhrase(effectiveCadence) : '';
    const head = p ? p.charAt(0).toUpperCase() + p.slice(1) : '';
    const s = cadenceRead.text;
    return head && s ? head + ' · ' + s : (head || s);
  });

  // How they were acquired. The lead record survives conversion (via
  // _convertedFromLead / _convertedTo), so the original channel is still on
  // file even years later; sales attribution on their jobs is the fallback.
  const sourceLead = $derived.by(() => {
    if (!client) return null;
    const leads = store.leads || [];
    if (client._convertedFromLead != null) {
      const l = leads.find(x => x.id === client._convertedFromLead);
      if (l) return l;
    }
    return leads.find(x => x._convertedTo === client.id) || null;
  });
  const acquisition = $derived.by(() => {
    if (!client) return '';
    const l = sourceLead;
    const raw = String(l?.source || client.source || '').toLowerCase();
    if (raw === 'referral') return 'a referral';
    if (raw === 'web' || l?.webLead || l?.sourceForm || client.webLead || client.sourceForm) return 'the website';
    if (raw === 'direct') return 'direct contact';
    for (const j of clientJobs) {
      const a = salesAttribution(j.soldBy);
      if (a) return a.channel === 'online' ? `a web lead, closed by ${displayName(a.person)}` : `${displayName(a.person)}, ${a.channel}`;
    }
    if (l) return 'an enquiry';
    // "added by you" to the person who added them, not your own full name.
    if (!client.createdBy) return '';
    return 'added by ' + (String(client.createdBy).trim().toLowerCase() === String(viewerName() || '').trim().toLowerCase() ? 'you' : client.createdBy);
  });
  // WHEN they came in. The lead's capture date survives on the lead record;
  // `_leadCapturedAt` is the copy stamped onto the client at conversion so the
  // date outlives the lead itself. Falls back to nothing rather than guessing.
  const acquiredOn = $derived(monthYear(
    sourceLead?.createdAt || sourceLead?._importedAt || client?._leadCapturedAt || ''
  ));
  const acquisitionLine = $derived(
    acquisition ? acquisition + (acquiredOn ? ' · ' + acquiredOn : '') : ''
  );
  // WHAT they originally asked for, in their own words. Years later this is
  // the difference between "a client" and "the people who called about the
  // sunroom after the storm" — and it costs nothing, the lead still holds it.
  const firstAsk = $derived.by(() => {
    const l = sourceLead;
    if (!l) return '';
    const parts = [];
    if (l.service) parts.push(String(l.service).trim());
    const note = String(l.notes || '').replace(/\s+/g, ' ').trim();
    if (note) parts.push(note);
    if (!parts.length && Number(l.total) > 0) parts.push('quoted ' + moneyExact(l.total));
    return parts.join(' · ');
  });

  // ─── Open with them ───
  // Every live thread of business in one place: money owed, proposals still
  // waiting on an answer, and the next visit on the books. The tabs hold the
  // full history; this is only what is still OPEN.
  const openInvoices = $derived(clientInvoices.filter(i => !isInvoicePaid(i)));
  // An empty draft (no lines, $0) isn't anything open between you — it sat
  // in this client's "Open" list as "Quote #1002 · Awaiting · $0".
  const openQuotes   = $derived(clientQuotes.filter(q => {
    const s = String(q.status || 'draft').toLowerCase();
    if (s === 'draft' && !quoteValue(q)) return false;
    return s !== 'declined' && s !== 'lost' && s !== 'expired' && s !== 'accepted' && s !== 'won';
  }));
  // format.quoteValue is THE precedence (override → stamped grand → computed
  // from the lines). All three quote-money reads in this file went through
  // the hand-rolled `Number(q.grand) || Number(q.totalOverride) || 0`, which
  // shows $0 for a quote whose grand was never stamped — so an open proposal
  // could sit in this client's "open" total at zero.
  const openQuoteValue = $derived(openQuotes.reduce((s, q) => s + quoteValue(q), 0));
  const openTotal = $derived(unpaid + openQuoteValue);
  const openSummary = $derived.by(() => {
    const parts = [];
    if (openInvoices.length) parts.push(openInvoices.length + ' invoice' + (openInvoices.length === 1 ? '' : 's'));
    if (openQuotes.length)   parts.push(openQuotes.length + ' quote' + (openQuotes.length === 1 ? '' : 's'));
    if (upcoming.length)     parts.push(upcoming.length + ' booked');
    // Two units max — the cell rides a truncation rail, and a third clause
    // would just clip. The list beneath spells out the rest anyway.
    return parts.length ? parts.slice(0, 2).join(' · ') : 'nothing outstanding';
  });
  const openItems = $derived.by(() => {
    const out = [];
    for (const i of openInvoices) {
      out.push({ k: 'inv', id: i.id, date: i.date || '', label: 'Invoice #' + (i.id ?? '—'),
                 sub: i.service || i.notes || 'Balance due', amt: invoiceDue(i), age: daysSince(i.date) });
    }
    for (const q of openQuotes) {
      out.push({ k: 'quote', id: q.id ?? q.num, date: q.date || '', label: 'Quote #' + (q.num ?? q.id ?? '—'),
                 draft: String(q.status || 'draft').toLowerCase() === 'draft',
                 sub: q.service || q.title || 'Awaiting an answer', amt: quoteValue(q), age: daysSince(q.date) });
    }
    for (const j of upcoming) {
      out.push({ k: 'job', id: j.id, date: j.date || '', label: relativeDay(j.date) || 'Booked',
                 sub: j.service || jobNoun({ cap: true }), amt: Number(j.total) || 0, age: null });
    }
    // Money first (collectible today), then proposals going cold, then the
    // next visit. Within a class: oldest first — that's the one to chase.
    const rank = { inv: 0, quote: 1, job: 2 };
    return out.sort((a, b) => (rank[a.k] - rank[b.k]) || String(a.date).localeCompare(String(b.date)));
  });

  // ─── On site — the crew's knowledge of the property ───
  // `access` + `pets` are written by the conversation brain (ThreadIntel's
  // "Save to profile") and, from here, by hand. They had no read surface
  // anywhere in the app until now.
  const clientAccess = $derived(Array.isArray(client?.access) ? client.access : []);
  const clientPets   = $derived(Array.isArray(client?.pets)   ? client.pets   : []);
  let knowInput = $state('');
  let knowKind  = $state('access'); // 'access' | 'pet'
  async function addKnowledge() {
    const v = knowInput.trim();
    if (!v || clientId == null) return;
    const key = knowKind === 'pet' ? 'pets' : 'access';
    const cur = knowKind === 'pet' ? clientPets : clientAccess;
    if (cur.some(x => String(x).trim().toLowerCase() === v.toLowerCase())) { knowInput = ''; return; }
    try { await updateClient(clientId, { [key]: [...cur, v] }); knowInput = ''; }
    catch (e) { if (!e?.toasted) toast.error(actionFailed(knowKind === 'pet' ? 'save that pet note' : 'save that access note', e)); }
  }
  async function removeKnowledge(kind, val) {
    const key = kind === 'pet' ? 'pets' : 'access';
    const cur = kind === 'pet' ? clientPets : clientAccess;
    try { await updateClient(clientId, { [key]: cur.filter(x => x !== val) }); }
    catch (e) { if (!e?.toasted) toast.error(actionFailed('remove that note', e)); }
  }

  // ─── Client statement (CSV) ───
  // The year-end document a commercial client asks for: every job and every
  // invoice, dated, with amounts, plus a reconciled summary. Built entirely
  // from records already on screen — no export service, no backend.
  let statementYear = $state('all');
  const statementYears = $derived.by(() => {
    const set = new Set();
    for (const j of clientJobs)     { const y = String(j.date || '').slice(0, 4); if (/^\d{4}$/.test(y)) set.add(y); }
    for (const i of clientInvoices) { const y = String(i.date || '').slice(0, 4); if (/^\d{4}$/.test(y)) set.add(y); }
    return [...set].sort((a, b) => b.localeCompare(a));
  });
  // Guarded: a year chosen for one client may not exist for the next one the
  // drill opens, so an out-of-range selection quietly falls back to all time.
  const activeStatementYear = $derived(statementYears.includes(statementYear) ? statementYear : 'all');
  const inStatement = (d) => activeStatementYear === 'all' || String(d || '').slice(0, 4) === activeStatementYear;
  const statementJobs = $derived(clientJobs.filter(j => inStatement(j.date)));
  const statementInvoices = $derived(clientInvoices.filter(i => inStatement(i.date)));
  const statementInvoiced = $derived(statementInvoices.reduce((s, i) => s + invoiceDue(i), 0));
  const statementOutstanding = $derived(statementInvoices.filter(i => !isInvoicePaid(i)).reduce((s, i) => s + invoiceDue(i), 0));
  const statementLines = $derived(statementJobs.length + statementInvoices.length);

  // Mirrors the CSV writer in ReportsDrill (quote-escape every cell, join on
  // commas) with a UTF-8 BOM in front so Excel opens accented names cleanly.
  function downloadCSV(rows, name) {
    const csv = rows.map(r => r.map(c => '"' + String(c ?? '').replace(/"/g, '""') + '"').join(',')).join('\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name + '.csv';
    a.click();
    URL.revokeObjectURL(url);
  }
  function exportStatement() {
    if (!client) return;
    if (statementLines === 0) {
      toast.error('Nothing to export for ' + (activeStatementYear === 'all' ? 'this client' : activeStatementYear));
      return;
    }
    const period = activeStatementYear === 'all' ? 'All time' : activeStatementYear;
    const rows = [
      ['Client statement', client.name || 'Unnamed'],
      ['Period', period],
      ['Address', client.address || ''],
      ['Phone', client.phone ? formatPhone(client.phone) : ''],
      ['Email', client.email || ''],
      ['Generated', todayISO()],
      // CLASS O — this CSV goes to the client. It names the crew who did the
      // work, never the software. Resolved so a second operator's statement
      // does not credit somebody else's company for their year of jobs.
      ['Prepared by', businessName()],
      [],
      ['Date', 'Type', 'Ref', 'Description', 'Crew', 'Status', 'Amount (CAD)']
    ];
    const lines = [];
    for (const j of statementJobs) {
      const done = isJobDone(j);
      const paid = isJobPaid(j);
      lines.push({
        d: String(j.date || ''),
        row: [
          j.date || '', 'Job', j.id != null ? '#' + j.id : '',
          j.service || serviceTitleLabel(),
          j.cleaner ? displayCleaner(j.cleaner) : '',
          (done ? 'Completed' : (j.status === 'confirmed' ? 'Confirmed' : 'Scheduled')) + (paid ? ' · paid' : ''),
          (Number(j.total) || 0).toFixed(2)
        ]
      });
    }
    for (const i of statementInvoices) {
      const paid = isInvoicePaid(i);
      const paidOn = toDateString(i.paidAt);
      lines.push({
        d: String(i.date || ''),
        row: [
          i.date || '', 'Invoice', i.id != null ? '#' + i.id : '',
          i.service || i.notes || serviceLineLabel(),
          '',
          paid ? ('Paid' + (paidOn ? ' ' + paidOn : '') + (i.payMethod ? ' · ' + payLabel(i.payMethod) : '')) : 'Outstanding',
          invoiceDue(i).toFixed(2)
        ]
      });
    }
    lines.sort((a, b) => a.d.localeCompare(b.d));
    for (const l of lines) rows.push(l.row);

    // Jobs and invoices are two views of the same work, so they are summarised
    // separately rather than added together — a reader must never mistake the
    // column for a running balance.
    const doneJobs = statementJobs.filter(isJobDone);
    rows.push([]);
    rows.push(['Summary', period]);
    rows.push([jobNoun({ plural: true, cap: true }) + ' completed', String(doneJobs.length)]);
    rows.push(['Work performed (pre-tax)', doneJobs.reduce((s, j) => s + (Number(j.total) || 0), 0).toFixed(2)]);
    rows.push([`Invoiced (${taxLabel() || 'tax'} included)`, statementInvoiced.toFixed(2)]);
    rows.push(['Paid', (statementInvoiced - statementOutstanding).toFixed(2)]);
    rows.push(['Balance outstanding', statementOutstanding.toFixed(2)]);

    const slug = String(client.name || 'client').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'client';
    downloadCSV(rows, 'cwc-statement-' + slug + '-' + (activeStatementYear === 'all' ? 'all-time' : activeStatementYear));
    toast.success('Statement exported · ' + statementLines + ' line' + (statementLines === 1 ? '' : 's') + ' · ' + period);
  }

  let tab = $state('overview');

  function close() { clientId = null; }

  // Inline savers
  const saveName    = (v) => updateClient(clientId, { name: v });
  const savePhone   = (v) => updateClient(clientId, { phone: v });
  const saveEmail   = (v) => updateClient(clientId, { email: v });
  const saveAddress = (v) => updateClient(clientId, { address: v });
  const saveService = (v) => updateClient(clientId, { service: v });
  const saveNotes   = (v) => updateClient(clientId, { notes: v });

  // ─── Tags — manual segmentation (VIP, Commercial, Seasonal…) that feeds
  // the Clients filter and the campaign "Tagged" audience. ───
  const SUGGESTED_TAGS = ['VIP', 'Commercial', 'Seasonal', 'Priority', 'Referral', 'Do not disturb'];
  const clientTags = $derived(Array.isArray(client?.tags) ? client.tags : []);
  let tagInput = $state('');
  async function addTag(raw) {
    const tag = String(raw || tagInput).trim();
    if (!tag) return;
    if (clientTags.some(t => t.toLowerCase() === tag.toLowerCase())) { tagInput = ''; return; }
    try { await updateClient(clientId, { tags: [...clientTags, tag] }); tagInput = ''; }
    catch (e) { if (!e?.toasted) toast.error(actionFailed('add that tag', e)); }
  }
  async function removeTag(tag) {
    try { await updateClient(clientId, { tags: clientTags.filter(t => t !== tag) }); }
    catch (e) { if (!e?.toasted) toast.error(actionFailed('remove that tag', e)); }
  }

  const tabsDef = $derived.by(() => {
    const tabs = [
      { key: 'overview',  label: 'Overview' },
      // A count only when there is one: "Jobs 0 · Quotes 0 · Invoices 0".
      { key: 'jobs',      label: 'Jobs',     count: clientJobs.length || null },
      { key: 'quotes',    label: 'Quotes',   count: clientQuotes.length || null },
      { key: 'invoices',  label: 'Invoices', count: clientInvoices.length || null }
    ];
    tabs.push({ key: 'message', label: 'Text' });
    return tabs;
  });

  // ─── THE TRAIL — the relationship arc, reconstructed by audit.js ────────
  // auditForClient reads the client's own stamps (added, converted from a
  // lead — with an honest gap note when a legacy row carries no date) and
  // rolls up the recent jobs, invoices and quotes hanging off the record:
  // every paid row carries method + collector and who marked it, and rows the
  // record can't attribute say "unknown" instead of rendering blank.
  //
  // The conversation's last text is appended LOCALLY because audit.js reads
  // no comms store; it is built in the same event shape ActivityFeed renders.
  const trail = $derived.by(() => {
    if (!client) return [];
    const base = auditForClient(client, {
      jobs: store.jobs,
      invoices: store.invoices,
      quotes: store.quotes,
      limits: { jobs: 6, invoices: 4, quotes: 4 }
    });
    const extra = [];
    // The conversation — the last text joins the story so the timeline reads
    // as one thread of the whole relationship, not just money + jobs.
    // Reuse the `thread` derived — re-calling threadForClient here ran the
    // comms-store scan twice on every store mutation.
    const th = thread;
    if (th?.lastMsgAt && th.lastMsgPreview) {
      const inbound = th.lastMsgDirection === 'in';
      const atIso = th.lastMsgAt?.toDate ? th.lastMsgAt.toDate().toISOString() : null;
      if (atIso) extra.push({
        id: 'sms:' + atIso,
        kind: 'sms',
        at: atIso, atMs: toMs(atIso),
        label: inbound ? 'They texted' : 'You texted',
        detail: th.lastMsgPreview,
        // An inbound text has a knowable author — the client. Outbound texts
        // carry no sender stamp in the thread summary, so they stay unknown
        // rather than guessing which operator pressed send.
        ...(inbound ? { actor: client.name || 'the client', actorKnown: true } : {}),
        tone: inbound ? 'cobalt' : 'dim'
      });
    }
    return mergeEvents(base, extra);
  });
  const trailStats = $derived(summarize(trail));
  // No feed adapter. audit.js stamps `amount: null` on non-money rows and this
  // drill used to strip the key so ActivityFeed's Number() would not turn it
  // into a quiet "$0"; the null guard now lives in ActivityFeed itself, where
  // the three drills that carried the same one-liner all get it.

  // ─── THE COMMIT BAR IS ONE ROW, NOT A TOOLBAR ──────────────────────────
  // Under 720px Modal hoists `primary` into the fixed footer strip and gives
  // every direct child `flex: 1 1 0; min-width: 0` — an equal share of ONE
  // row, content ignored. This hero can hold six children at once, and two
  // of them are contact links whose whole content is a phone number or an
  // email address: at 42px they render as an icon and nothing else. So the
  // booking commits; the rest becomes a readable row in the body. Same
  // signal DrillShell hoists on, so the two can never disagree.
  let sheetPhone = $state(false);
  $effect(() => {
    sheetPhone = isSheetViewport();
    return watchSheetViewport((v) => { sheetPhone = v; });
  });
</script>

<!-- Declared once, rendered in ONE place at a time — hero on desktop, body
     row on a phone. Two copies would be two "New quote" buttons. -->
{#snippet clientPeers()}
  <Button variant="secondary" size="md" loading={quoteBusy} onclick={addQuote} title="Draft a new quote already linked to {client?.name || 'this client'}">
    {#snippet icon()}<Icon name="plus" size={14} />{/snippet}
    {#snippet children()}New quote{/snippet}
  </Button>
  {#if activeQuotes.length >= 2}
    <!-- Its own full row on a phone: in a third of the width its label ran
         across the New quote button beside it. -->
    <Button variant="secondary" size="md" loading={bundleBusy} onclick={sendBundle} data-wide="1" title="Copy a single share link that shows all {activeQuotes.length} active proposals on one page">
      {#snippet icon()}<Icon name="invoices" size={14} />{/snippet}
      {#snippet children()}{sheetPhone ? `Send ${activeQuotes.length === 2 ? 'both quotes' : `all ${activeQuotes.length} quotes`} as one link` : `Send ${activeQuotes.length} proposals as one link`}{/snippet}
    </Button>
  {/if}
  <Button variant="secondary" size="md" loading={pageBusy} onclick={sharePage} title="One link for {client?.name || 'this client'}: their visits, bills and quotes, kept up to date">
    {#snippet icon()}<Icon name="link" size={14} />{/snippet}
    {#snippet children()}Their page{/snippet}
  </Button>
  {#if client?.phone && !sheetPhone}
    <!-- On a phone the number in the facts rail dials (tap it), so a Call
         button here was a fourth way to reach the same number. -->
    <a class="contact" href={'tel:' + client.phone} aria-label="Call {formatPhone(client.phone)}"><Icon name="phone" size={12} /> <span class="contact-txt">{formatPhone(client.phone)}</span></a>
  {/if}
  {#if client?.email && !sheetPhone}
    <a class="contact" href={'mailto:' + client.email} aria-label="Email {client.email}"><Icon name="mail" size={12} /> <span class="contact-txt">{sheetPhone ? 'Email' : client.email}</span></a>
  {/if}
{/snippet}

<Modal bind:open={() => open, (v) => { if (!v) close(); }} title="" size="xl" onclose={close}>
  {#snippet children()}
    {#if client}
      <!-- SAY WHICH NUMBER THE HERO IS. It is money COLLECTED, and the word
           under it used to be "lifetime" — the same word the Comms rail
           printed over a BIGGER figure that counted scheduled and cancelled
           work, on the screen one tap above this one. Naming the figure is
           half the fix; the other half is that the count beside it is the
           ledger's clean count, so the rail reads the same two numbers
           because it calls the same function. -->
      <DrillShell
        accent="indigo"
        avatarText={initials(client.name || 'Unnamed')}
        avatarColor={colorFor(client.name || 'Unnamed')}
        eyebrow={client.address ? client.address : 'Client'}
        title={client.name || 'Unnamed'}
        amount={revenue > 0 || clientJobs.length > 0 || clientInvoices.length > 0 ? money(revenue) : null}
        amountSub={ledger.cleans > 0 ? `collected · ${jobCount(ledger.cleans)}` : 'collected'}
        bind:active={tab}
        tabs={tabsDef}
        facts={[
          // "Balance" restated the "$124 owed" pill above it; "Next · —" was
          // a dash for the one question with an answer ("nothing booked").
          // A client added a minute ago: no "$0 collected" and no "Last · Never"
          // — "New client" under the name has said it.
          ...(daysSinceLastClean != null || clientJobs.length > 0
            ? [{ label: 'Last ' + jobNoun(), value: daysSinceLastClean != null ? daysAgo(daysSinceLastClean) : 'Never' }]
            : []),
          nextVisit
            ? { label: 'Next', value: relativeDay(nextVisit.date), onclick: () => { const to = nextVisit.id; close(); onJob?.(to); } }
            : { label: 'Next', value: 'Nothing booked' },
          ...(client.phone ? [{ label: 'Phone', value: formatPhone(client.phone), href: 'tel:' + String(client.phone).replace(/[^\d+]/g, '') }] : []),
          ...(client.email ? [{ label: 'Email', value: client.email, wrap: true }] : [])
        ]}
        menuItems={[
          { key: 'call',   label: 'Call client',  icon: 'phone',   onclick: () => { if (client.phone) location.href = 'tel:' + client.phone; } },
          { key: 'email',  label: 'Email client', icon: 'mail',    onclick: () => { if (client.email) gmailCompose({ to: client.email, subject: '', body: 'Hi ' + greetClient(client) + ',\n\n' }); } },
          { key: 'map',    label: 'View on map',  icon: 'map-pin', onclick: () => { if (client.address) window.open(mapsUrl(client.address), '_blank', 'noopener'); } },
          { key: 'stmt',   label: 'Export statement', icon: 'external', onclick: exportStatement },
          ...(client.hubShareId ? [{ key: 'hub-off', label: 'Switch off their page', icon: 'link', onclick: stopPage }] : []),
          { key: 'delete', label: 'Delete client', icon: 'trash',  danger: true, onclick: () => { confirmDelete = true; tab = 'overview'; } }
        ]}
      >
        {#snippet statusRow()}
          <!-- Max three signals: money owed, schedule state, one tag. The
               tab badges below already carry the jobs/quotes/etc. counts.
               ONE pill vocabulary: flat, hairline-edged, sentence case — tone
               lives in the 6px dot, never in a filled capsule. -->
          {#if unpaid > 0}<span class="pill"><i class="pd" data-tone="gold"></i>{money(unpaid)} owed</span>{/if}
          {#if isOverdue}<span class="pill"><i class="pd" data-tone="red"></i>Overdue · {inDays(daysSinceLastClean)} since the last {jobNoun()}</span>
          {:else if nextVisit}<span class="pill"><i class="pd" data-tone="green"></i>Next · {relativeDay(nextVisit.date)}{upcoming.length > 1 ? ' · +' + (upcoming.length - 1) + ' booked' : ''}</span>
          {:else if neverBooked && freshClient}<span class="pill"><i class="pd" data-tone="cobalt"></i>New client</span>
          {:else if neverBooked}<span class="pill"><i class="pd" data-tone="red"></i>Never booked</span>
          {:else if activePlan}<span class="pill"><i class="pd" data-tone={cadenceRead.tone}></i>{freqLabel(activePlan.frequency)} plan</span>
          {:else if effectiveCadence}<span class="pill">About every {effectiveCadence === 1 ? 'day' : inDays(effectiveCadence)}</span>{/if}
          {#if clientTags.length > 0}<span class="pill">{clientTags[0]}</span>{/if}
          <!-- CONSENT TRAVELS WITH THE PERSON. Every surface that shows this
               human has to show it, or two screens disagree about whether the
               product is allowed to speak to them. Only rendered when it is
               not the ordinary case — "OK to text" is not news. -->
          {#if reach?.blocked}<span class="pill"><i class="pd" data-tone="red"></i>Opted out{reach.stop?.at ? ' · ' + reachDay(reach.stop.at) : ''}</span>
          {:else if reach?.stale}<span class="pill"><i class="pd" data-tone="amber"></i>Resumed by text · record still opted out</span>
          {:else if reach?.dead}<span class="pill"><i class="pd" data-tone="amber"></i>Number unreachable</span>{/if}
          <!-- THE CONTROL, NOT THE NEWS. The pills above REPORT what the
               conversation and the other cards on this number say. This is the
               one place a human flips `smsOptOut` on THIS record by hand, and
               it writes the provenance (when, and via 'crm') beside it so the
               chase queue and the campaign audience can say how it got there.
               Rendered always — a control that only appears once something is
               already wrong is a control nobody can find. It was previously
               reachable only from the Comms context rail, which means only for
               a person who had already texted. 44px, no hover reveal.
               UNVERIFIED-ON-DEVICE. -->
          <!-- Shown once campaigns can actually go out (a business number),
               or whenever the person has opted out — that still stops every
               text button, so it must never be hidden. -->
          {#if inAppTexting() || client?.smsOptOut}
            <OptOutChip record={client} kind="client" />
          {/if}
        {/snippet}

        {#snippet primary()}
          <Button variant="primary" size="md" onclick={() => quickScheduleOpen = true}>
            {#snippet icon()}<Icon name="calendar" size={14} />{/snippet}
            {#snippet children()}{isOverdue ? 'Re-book now' : 'Schedule ' + jobNounWithArticle()}{/snippet}
          </Button>
          {#if client.phone}
            <Button variant="secondary" size="md" onclick={() => tab = 'message'}>
              {#snippet icon()}<Icon name="messages" size={14} />{/snippet}
              {#snippet children()}Text{/snippet}
            </Button>
          {/if}
          <!-- Under 720px the rest moves into the body — see clientPeers. -->
          {#if !sheetPhone}{@render clientPeers()}{/if}
        {/snippet}

        {#snippet children()}
          <!-- The booking's peers, on a phone. Full width and a 44px target,
               directly under the hero, on every tab — the same reach the hero
               row gives them on desktop, instead of a 42px sliver downstairs
               where a phone number renders as an icon and nothing else. -->
          {#if sheetPhone}
            <div class="sheet-peers">{@render clientPeers()}</div>
          {/if}

          {#if tab === 'overview'}
            <!-- The brain: their last text, parsed, with the one action it
                 calls for (book the slot they mentioned, open the thread). -->
            <ThreadIntel clientId={client.id} context="general" quietWhenEmpty={true} />

            <!-- REACH — consent, reachability and blast history in one place,
                 because they are one story. Silent on the ordinary case: a
                 textable client who has never been in a campaign has nothing
                 to say here and gets no chrome. -->
            {#if reach && (reach.blocked || reach.stale || reach.dead || !reach.sendable || campaignRead.list.length > 0)}
              <section class="block reach">
                <div class="reach-head">
                  <h4>Reach</h4>
                  {#if client.phone}<span class="reach-num mono">{formatPhone(client.phone)}</span>{/if}
                </div>

                <!-- The state, said once, with whoever said it. -->
                <p class="reach-state">
                  <i class="pd" data-tone={reach.tone}></i>
                  <span class="reach-txt">
                    {reach.label}{#if !client.phone}{' · '}<button class="reach-add" type="button" onclick={addPhone}>Add their number</button>{/if}{#if reach.stop?.at}<span class="reach-when">{' · '}{reachDay(reach.stop.at)}</span>{/if}{#if reach.stop?.via}<span class="reach-when">{' · '}“{reach.stop.via}”</span>{/if}
                  </span>
                </p>

                {#if reach.stop?.source === 'book' && reach.stop.who}
                  <p class="reach-sub">
                    Recorded on {reach.stop.who}’s card — the same number. Opt-out belongs to the
                    number, not the card it sits on, so every campaign skips both.
                  </p>
                {/if}

                {#if reach.degraded}
                  <!-- THE DEGRADE PATH, GIVEN A SCREEN. functions/index.js
                       flags the conversation and texts the owner "thread
                       flagged; CRM row NOT flagged - check the app". This is
                       the check, and the fix. A human presses it. -->
                  <div class="reach-fix">
                    <p class="reach-sub">
                      They texted STOP and the conversation carries it, but this client row does not —
                      so campaign audiences still count them. Nothing was sent, and nothing will be
                      until somebody presses this.
                    </p>
                    <button class="reach-btn" type="button" disabled={consentBusy} onclick={adoptThreadStop}>
                      {consentBusy ? 'Saving…' : 'Record the opt-out on this client'}
                    </button>
                  </div>
                {:else if reach.stale}
                  <div class="reach-fix">
                    <p class="reach-sub">
                      Their conversation shows a resume keyword newer than this record’s opt-out.
                      Campaigns still skip them until the record agrees.
                    </p>
                    <button class="reach-btn" type="button" disabled={consentBusy} onclick={clearStaleStop}>
                      {consentBusy ? 'Saving…' : 'Clear the opt-out on this client'}
                    </button>
                  </div>
                {:else if reach.dead}
                  <p class="reach-sub">
                    {reach.dead.why || 'The carrier refused the last campaign text to this number.'}{#if reach.dead.code}{' · '}code <span class="num">{reach.dead.code}</span>{/if}{#if reach.dead.at}{' · '}{reachDay(reach.dead.at)}{/if}
                    {' '}Campaigns skip it; a one-off text will still be attempted.
                  </p>
                {/if}

                {#if campaignRead.list.length > 0}
                  <!-- BLAST HISTORY. The campaign has always been able to
                       reach the client; this is the arrow back. Each row
                       opens the campaign that sent it. -->
                  <ul class="rows reach-camps">
                    {#each campaignRead.list.slice(0, 4) as c, ix (String(c.id ?? ix))}
                      <li>
                        <button class="row" type="button" onclick={() => openCampaign(c.id)}>
                          <span class="row-date">{c.ms ? reachDay(c.ms) : '—'}</span>
                          <span class="row-main">{c.name}</span>
                          <span class="row-status" data-tone={c.meta.reached ? 'green' : c.meta.lost ? 'red' : c.meta.awaiting ? 'amber' : 'gray'}>
                            <i class="pd"></i>{c.meta.label || 'Not sent'}
                          </span>
                          <span class="row-go" aria-hidden="true"><Icon name="chevron-right" size={12} /></span>
                        </button>
                      </li>
                    {/each}
                  </ul>
                  <p class="rows-more">
                    <span class="num">{campaignRead.list.length}</span> campaign{campaignRead.list.length === 1 ? '' : 's'}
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
                      Their last message came in after “{campaignRead.latest.name}”{#if thread?.lastMsgPreview}{' — '}“{thread.lastMsgPreview}”{/if}
                    </p>
                  {/if}
                {/if}
              </section>
            {/if}

            <!-- The read — the whole relationship in one section: what they
                 are worth, how often they buy, what they buy, how they pay,
                 where they came from, and what is still open between you.
                 Every value is derived from records already on file. -->
            <section class="block read">
              <div class="read-head">
                <h4>The read</h4>
                {#if sinceLabel}
                  <span class="read-since">Client since {sinceLabel}{tenureLabel ? ' · ' + tenureLabel : ''}</span>
                {/if}
              </div>

              <!-- Four dashes on a client added a minute ago is a table of
                   nothing; the numbers arrive with the first job, quote or
                   invoice. -->
              {#if clientJobs.length > 0 || openItems.length > 0 || openTotal > 0}
              <div class="read-strip">
                <div class="rs">
                  <span class="rs-label">Last 12 months</span>
                  <span class="rs-val">{recentCell.val}</span>
                  <span class="rs-sub">{recentCell.sub}</span>
                </div>
                <div class="rs">
                  <span class="rs-label">Average ticket</span>
                  <span class="rs-val">{avgTicket > 0 ? money(avgTicket) : '—'}</span>
                  <span class="rs-sub">{lastTicket > 0 ? 'last visit ' + money(lastTicket) : 'no completed visit yet'}</span>
                </div>
                <div class="rs">
                  <span class="rs-label">Pays</span>
                  <span class="rs-val">{payCell.val}</span>
                  <span class="rs-sub">{payCell.sub}</span>
                </div>
                <div class="rs">
                  <span class="rs-label">Open</span>
                  <span class="rs-val">{openTotal > 0 ? money(openTotal) : '—'}</span>
                  <span class="rs-sub">{openSummary}</span>
                </div>
              </div>
              {/if}

              {#if (rhythmLabel && (clientJobs.length > 0 || activePlan)) || acquisitionLine || firstAsk || serviceLabel || usualCrew}
                <dl class="read-kv">
                  {#if rhythmLabel && (clientJobs.length > 0 || activePlan)}
                    <dt>Rhythm</dt>
                    <dd><i class="pd" data-tone={cadenceRead.tone}></i>{rhythmLabel}</dd>
                  {/if}
                  {#if acquisitionLine}<dt>From</dt><dd title={acquisitionLine}>{acquisitionLine}</dd>{/if}
                  <!-- The original enquiry, kept readable years later. The
                       row rides the same truncation rail as every other; the
                       full text is on hover. -->
                  {#if firstAsk}<dt>First ask</dt><dd title={firstAsk}>{firstAsk}</dd>{/if}
                  {#if serviceLabel}<dt>Buys</dt><dd>{serviceLabel}</dd>{/if}
                  {#if usualCrew}<dt>Crew</dt><dd>{usualCrew}</dd>{/if}
                </dl>
              {/if}

              {#if openItems.length > 0}
                <ul class="rows read-open">
                  {#each openItems.slice(0, 4) as it, ix (it.k + '|' + (it.id ?? ix))}
                    <li>
                      <button
                        class="row"
                        type="button"
                        onclick={() => {
                          close();
                          if (it.k === 'inv')        onInvoice?.(it.id);
                          else if (it.k === 'quote') onQuote?.(it.id);
                          else                       onJob?.(it.id);
                        }}
                      >
                        <span class="row-date">{it.label}</span>
                        <span class="row-main">{it.sub}{Number.isFinite(it.age) && it.age > 0 ? ' · ' + inDays(it.age) + ' old' : ''}</span>
                        <span class="row-status" data-tone={it.k === 'inv' ? 'amber' : it.k === 'quote' ? 'cobalt' : 'green'}>
                          <i class="pd"></i>{it.k === 'inv' ? 'Unpaid' : it.k === 'quote' ? (it.draft ? 'Not sent' : 'Awaiting') : 'Booked'}
                        </span>
                        <span class="row-amt num">{money(it.amt)}</span>
                        <span class="row-go" aria-hidden="true"><Icon name="chevron-right" size={12} /></span>
                      </button>
                    </li>
                  {/each}
                </ul>
                {#if openItems.length > 4}
                  <p class="rows-more">+{openItems.length - 4} more open — see the tabs above</p>
                {/if}
              {/if}
            </section>

            <div class="grid-2">
              <section class="block">
                <h4>Profile</h4>
                <dl class="kv">
                  <dt>Name</dt>
                  <dd><InlineEdit value={client.name || ''} onsave={saveName} /></dd>
                  <dt>Phone</dt>
                  <dd id="cd-phone-edit"><InlineEdit type="tel"     value={client.phone || ''} onsave={savePhone} format={(v) => v ? formatPhone(v) : ''} placeholder="Add a phone" /></dd>
                  <dt>Email</dt>
                  <dd><InlineEdit type="email"   value={client.email || ''} onsave={saveEmail} placeholder="Add an email" /></dd>
                  <dt>Address</dt>
                  <dd><InlineEdit value={client.address || ''} onsave={saveAddress} placeholder="Add an address" /></dd>
                  <dt>Service</dt>
                  <dd><InlineEdit value={client.service || ''} onsave={saveService} placeholder="Their usual service" /></dd>
                  <dt>Cadence</dt>
                  <dd>
                    <InlineEdit
                      type="number"
                      value={client.cadence ?? ''}
                      onsave={saveCadence}
                      format={(v) => v ? `${v} days between ${jobNoun({ plural: true })}` : activePlan ? `${freqLabel(activePlan.frequency)} plan` : (avgCadenceDays ? `About every ${avgCadenceDays === 1 ? 'day' : avgCadenceDays + ' days'}, so far` : '')}
                      placeholder="auto"
                    />
                  </dd>
                  {#if daysSinceLastClean != null}
                    <dt>Last {jobNoun()}</dt>
                    <!-- "0d till due" read as a bug when they were already past
                         cadence — flip the phrasing once the gap goes negative. -->
                    <!-- When, and the same due words the Rhythm line uses. This
                         had its own rule ("3 days overdue") beside Rhythm's
                         "due now" — two answers on one screen. -->
                    <dd>{daysAgo(daysSinceLastClean)}{effectiveCadence && !nextVisit ? ' · ' + cadenceRead.text : ''}</dd>
                  {/if}
                </dl>

                <h4 class="mt">Tags</h4>
                <div class="tags-row">
                  {#each clientTags as tag (tag)}
                    <span class="tag-chip">
                      {tag}
                      <button class="tag-x" type="button" onclick={() => removeTag(tag)} aria-label="Remove {tag}"><Icon name="close" size={9} /></button>
                    </span>
                  {/each}
                  <input
                    class="tag-input"
                    type="text"
                    aria-label="Add a tag"
                    bind:value={tagInput}
                    placeholder={clientTags.length ? '+ tag' : 'Add a tag…'}
                    onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } }}
                    onfocus={() => (tagFocus = true)}
                    onblur={() => setTimeout(() => (tagFocus = false), 120)}
                  />
                </div>
                <!-- Suggestions while adding — six permanent "+ VIP" buttons
                     under every client were the tallest thing in Profile. -->
                {#if tagFocus && SUGGESTED_TAGS.some(t => !clientTags.some(ct => ct.toLowerCase() === t.toLowerCase()))}
                  <div class="tag-suggest">
                    {#each SUGGESTED_TAGS.filter(t => !clientTags.some(ct => ct.toLowerCase() === t.toLowerCase())) as t (t)}
                      <button class="tag-sugg" type="button" onpointerdown={(e) => e.preventDefault()} onclick={() => addTag(t)}>+ {t}</button>
                    {/each}
                  </div>
                {/if}

                <h4 class="mt">Notes</h4>
                <InlineEdit type="textarea" value={client.notes || ''} onsave={saveNotes} placeholder="Add notes" />
              </section>

              <section class="block">
                {#if isOverdue}
                  <div class="overdue-banner">
                    <div>
                      <span class="overdue-tag"><i class="pd" data-tone="red"></i>Overdue for re-book</span>
                      <p class="overdue-msg">
                        Last {jobNoun()} <strong>{inDays(daysSinceLastClean)}</strong> ago.
                        {#if effectiveCadence}They usually book every <strong>{inDays(effectiveCadence)}</strong> — <strong>{inDays(overdueBy)}</strong> late.{/if}
                      </p>
                    </div>
                    <Button variant="primary" size="sm" onclick={() => quickScheduleOpen = true}>
                      {#snippet icon()}<Icon name="calendar" size={12} />{/snippet}
                      {#snippet children()}Re-book now{/snippet}
                    </Button>
                  </div>
                {:else if neverBooked && !freshClient}
                  <!-- The dropped conversion. The lead board calls this deal
                       won and archives it; without this banner the client sits
                       here with no clean, no date and nothing saying so. -->
                  <div class="overdue-banner">
                    <div>
                      <span class="overdue-tag"><i class="pd" data-tone="red"></i>Never booked</span>
                      <p class="overdue-msg">
                        {#if sourceLead || client._convertedAt || client._leadCapturedAt}
                          Won from {acquisition || 'an enquiry'}{acquiredOn ? ' in ' + acquiredOn : ''} — and nothing has ever been scheduled.
                        {:else}
                          Nothing has ever been scheduled for them.
                        {/if}
                      </p>
                    </div>
                    <Button variant="primary" size="sm" onclick={() => quickScheduleOpen = true}>
                      {#snippet icon()}<Icon name="calendar" size={12} />{/snippet}
                      {#snippet children()}Book the first {jobNoun()}{/snippet}
                    </Button>
                  </div>
                {/if}
                <!-- On site — the property knowledge the crew needs before
                     they pull up. The conversation brain writes `access` and
                     `pets` here from customer texts (ThreadIntel → "Save to
                     profile"); anything can also be typed in by hand. -->
                <h4>On site</h4>
                <div class="know-row">
                  {#each clientAccess as a, ai (a + '|' + ai)}
                    <span class="know-chip" data-t="access">
                      <i class="pd" data-tone="cobalt"></i><b>Access</b> <span class="know-txt">{a}</span>
                      <button class="know-x" type="button" onclick={() => removeKnowledge('access', a)} aria-label="Remove access note"><Icon name="close" size={9} /></button>
                    </span>
                  {/each}
                  {#each clientPets as p, pi (p + '|' + pi)}
                    <span class="know-chip" data-t="pet">
                      <i class="pd" data-tone="amber"></i><b>Pet</b> <span class="know-txt">{p}</span>
                      <button class="know-x" type="button" onclick={() => removeKnowledge('pet', p)} aria-label="Remove pet note"><Icon name="close" size={9} /></button>
                    </span>
                  {/each}
                  {#if clientAccess.length === 0 && clientPets.length === 0}
                    <span class="know-empty">No gate codes, keys or pets on file.</span>
                  {/if}
                </div>
                <div class="know-add">
                  <div class="know-kind" role="group" aria-label="Note type">
                    <button class="know-k" class:on={knowKind === 'access'} type="button" onclick={() => knowKind = 'access'}>Access</button>
                    <button class="know-k" class:on={knowKind === 'pet'}    type="button" onclick={() => knowKind = 'pet'}>Pet</button>
                  </div>
                  <input
                    class="know-input"
                    type="text"
                    bind:value={knowInput}
                    placeholder={knowKind === 'pet' ? 'e.g. two dogs, friendly' : 'e.g. side gate code 4482'}
                    aria-label="Add an on-site note"
                    onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addKnowledge(); } }}
                  />
                  <button class="know-save" type="button" onclick={addKnowledge} disabled={!knowInput.trim()}>Add</button>
                </div>

                <!-- THE PROPERTY, PHOTOGRAPHED. Storage already accepted any
                     scope (storage.rules /photos/{scope}/{ownerId}/{file}) and
                     photos.js already listed `clients` in PHOTO_SCOPES; the
                     only surface that had ever mounted the strip was JobDrill,
                     so a gate, a skylight or a damaged sill could be shot on a
                     visit and never found again from the record it belongs to.
                     The strip owns its own camera, queue, viewer and delete. -->
                <PhotoStrip
                  scope="clients"
                  recordId={client.id}
                  title="Property photos"
                  canDelete={canManage()}
                  emptyHint="The gate, the tricky spots, damage that was already there — whoever comes next sees it before they arrive."
                />

                <!-- Only when something is booked: "Nothing booked" is in the
                     facts rail and Schedule is the button at the bottom. -->
                {#if upcoming.length > 0}
                  <h4 class="mt">Upcoming</h4>
                  <!-- Soonest first, and never more than five. A snow account
                       carries a dozen pre-booked visits; the panel's job is to
                       answer "when are we next there", not to reprint the
                       season. The rest are one tap away on the Jobs tab. -->
                  <ul class="rows">
                    {#each upcoming.slice(0, 5) as j, i (j.id ?? 'j' + i)}
                      <li>
                        <button class="row" type="button" onclick={() => { close(); onJob?.(j.id); }}>
                          <span class="row-date">{relativeDay(j.date)}</span>
                          <span class="row-main">{[fmtTime(j.time), j.service || 'Job'].filter(Boolean).join(' · ')}</span>
                          {#if isJobCash(j)}<CashBadge job={j} variant="inline" showAmount={false} showCollector={true} />{/if}
                          <!-- Same three-zone anatomy as every other ledger in
                               this drill — without the status column these
                               amounts sat 104px right of the ones in "The
                               read" directly above them. -->
                          <span class="row-status" data-tone={j.status === 'confirmed' ? 'cobalt' : 'amber'}>
                            <i class="pd"></i>{j.status === 'confirmed' ? 'Confirmed' : 'Scheduled'}
                          </span>
                          <span class="row-amt num">{moneyExact(j.total)}</span>
                          <span class="row-go" aria-hidden="true"><Icon name="chevron-right" size={12} /></span>
                        </button>
                      </li>
                    {/each}
                  </ul>
                  {#if upcoming.length > 5}
                    <p class="rows-more">
                      +{upcoming.length - 5} more booked ·
                      <button class="link" type="button" onclick={() => tab = 'jobs'}>see all {clientJobs.length} jobs</button>
                    </p>
                  {/if}
                {/if}
              </section>
            </div>

            <!-- Recurring revenue: standing plans for this client. The
                 next occurrence is one tap onto the calendar. -->
            <section class="block">
              <RecurringPanel clientId={client.id} />
            </section>

            <section class="block">
              <div class="trail-head">
                <h4>Recent activity</h4>
                {#if trailStats.gaps > 0}
                  <span class="nw trail-gaps"><i class="pd" data-tone="amber"></i>{trailStats.gaps} {trailStats.gaps === 1 ? 'entry' : 'entries'} missing details</span>
                {/if}
              </div>
              <ActivityFeed events={trail} limit={14} emptyLabel="No history yet — this client is brand new." />
            </section>

            <!-- Danger zone — delete the client record. Refuses if there's
                 linked work (jobs / invoices / quotes). Owner
                 must clean those up first to avoid orphaning AR data. -->
            <section class="block danger-block">
              <h4 class="mt">Danger</h4>
              {#if confirmDelete}
                <ConfirmInline
                  bind:open={confirmDelete}
                  label={(clientJobs.length + clientInvoices.length + clientQuotes.length) > 0
                    ? 'Cannot delete — ' + (clientJobs.length + clientInvoices.length + clientQuotes.length) + ' linked records. Remove them first.'
                    : 'Delete this client permanently?'}
                  confirmLabel="Delete"
                  cancelLabel="Cancel"
                  onconfirm={doDelete}
                  danger={true}
                />
              {:else}
                <div class="danger-row">
                  <p class="danger-hint">
                    {#if (clientJobs.length + clientInvoices.length + clientQuotes.length) > 0}
                      {clientJobs.length} job{clientJobs.length === 1 ? '' : 's'} · {clientInvoices.length} invoice{clientInvoices.length === 1 ? '' : 's'} · {clientQuotes.length} quote{clientQuotes.length === 1 ? '' : 's'} linked. Delete those first to remove the client.
                    {:else}
                      No linked records. Safe to remove.
                    {/if}
                  </p>
                  <Button variant="danger" size="md" onclick={() => confirmDelete = true} disabled={busy === 'delete'}>
                    {#snippet children()}Delete client{/snippet}
                  </Button>
                </div>
              {/if}
            </section>
          {/if}

          {#if tab === 'jobs'}
            <!-- Same head bar as Quotes and Invoices: count on the left, the
                 tab's one action on the right. Jobs was the only ledger tab
                 that dropped straight into rows with no header and no way to
                 add — three tabs, three different openings. -->
            <div class="quotes-head">
              <h4 class="qh-title">{clientJobs.length === 0 ? 'No jobs yet' : clientJobs.length + ' job' + (clientJobs.length === 1 ? '' : 's')}</h4>
              <Button variant="primary" size="sm" onclick={() => quickScheduleOpen = true}>
                {#snippet icon()}<Icon name="calendar" size={12} />{/snippet}
                {#snippet children()}Schedule {jobNounWithArticle()}{/snippet}
              </Button>
            </div>
            {#if clientJobs.length === 0}
              <div class="empty">
                <p>Nothing booked or completed for {client.name || 'this client'} yet — every {jobNoun()} they have will list here.</p>
              </div>
            {:else}
              <!-- One ledger, ruled by year. The header carries the only two
                   numbers that make a long relationship readable: how many
                   visits that year, and what it actually collected. -->
              {#each jobGroupsShown as g (g.year)}
                <div class="yr-head">
                  <h5 class="yr-year">{g.year}</h5>
                  <span class="yr-sum">
                    <span class="nw">{g.jobs.length} visit{g.jobs.length === 1 ? '' : 's'}</span>
                    {#if g.collected > 0}<span class="nw yr-money mono num">{money(g.collected)} collected</span>{/if}
                    {#if g.jobs.length > g.done}<span class="nw">{g.jobs.length - g.done} open</span>{/if}
                  </span>
                </div>
                <ul class="rows">
                  {#each g.rows as j, i (j.id ?? g.year + '-j' + i)}
                    {@const dn = isJobDone(j)}
                    {@const isCash = isJobCash(j)}
                    <li>
                      <button class="row" type="button" onclick={() => { close(); onJob?.(j.id); }}>
                        <!-- The year is the header's job; the row says the day.
                             A raw "2026-01-14" in a 96px cell is a string to
                             decode, not a date to read. -->
                        <span class="row-date">{relativeDay(j.date) || j.date || '—'}</span>
                        <span class="row-main">{j.service || '—'}</span>
                        {#if isCash}<CashBadge job={j} variant="inline" showAmount={false} showCollector={true} />{/if}
                        <span class="row-status" data-tone={dn ? 'green' : j.status === 'confirmed' ? 'cobalt' : 'amber'}>
                          <i class="pd"></i>{dn ? 'Done' : j.status === 'confirmed' ? 'Confirmed' : 'Scheduled'}
                        </span>
                        <span class="row-amt num">{moneyExact(j.total)}</span>
                        <span class="row-go" aria-hidden="true"><Icon name="chevron-right" size={12} /></span>
                      </button>
                    </li>
                  {/each}
                </ul>
                {#if g.rows.length < g.jobs.length}
                  <p class="rows-more">+{g.jobs.length - g.rows.length} more in {g.year}</p>
                {/if}
              {/each}
              {#if jobRowsShown < clientJobs.length}
                <p class="rows-more">Showing the {jobRowsShown} most recent of {clientJobs.length} jobs</p>
              {/if}
            {/if}
          {/if}

          {#if tab === 'quotes'}
            <div class="quotes-head">
              <h4 class="qh-title">{clientQuotes.length === 0 ? 'No quotes yet' : clientQuotes.length + ' quote' + (clientQuotes.length === 1 ? '' : 's')}</h4>
              <Button variant="primary" size="sm" loading={quoteBusy} onclick={addQuote}>
                {#snippet icon()}<Icon name="plus" size={12} />{/snippet}
                {#snippet children()}New quote{/snippet}
              </Button>
            </div>
            {#if clientQuotes.length === 0}
              <div class="empty">
                <p>Draft a quote pre-linked to {client.name || 'this client'} — no extra steps to attach it.</p>
              </div>
            {:else}
              <ul class="rows">
                {#each clientQuotes as q, i (q.id ?? q.num ?? 'q' + i)}
                  {@const accepted = q.status === 'accepted' || q.status === 'won'}
                  {@const declined = q.status === 'declined' || q.status === 'lost'}
                  <li>
                    <button class="row" type="button" onclick={() => { close(); onQuote?.(q.id ?? q.num); }}>
                      <span class="row-date">#{q.num ?? q.id ?? '—'}</span>
                      <!-- What it's for and when, in words: it read "— · 2026-10-06". -->
                      <span class="row-main">{q.service || q.title || (Array.isArray(q.items) && q.items.find((it) => it?.description)?.description) || 'Quote'}{q.date ? ' · ' + relativeDay(q.date) : ''}</span>
                      <span class="row-status" data-tone={accepted ? 'green' : declined ? 'red' : 'amber'}>
                        <i class="pd"></i>{accepted ? 'Accepted' : declined ? 'Declined' : (q.status ? q.status[0].toUpperCase() + q.status.slice(1) : 'Draft')}
                      </span>
                      <span class="row-amt num">{moneyExact(quoteValue(q))}</span>
                      <span class="row-go" aria-hidden="true"><Icon name="chevron-right" size={12} /></span>
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}
          {/if}

          {#if tab === 'invoices'}
            <div class="quotes-head">
              <h4 class="qh-title">{clientInvoices.length === 0 ? 'No invoices yet' : clientInvoices.length + ' invoice' + (clientInvoices.length === 1 ? '' : 's')}</h4>
              <Button variant="primary" size="sm" loading={invoiceBusy} onclick={addInvoice} title="Bill {client.name || 'this client'} without completing a job">
                {#snippet icon()}<Icon name="plus" size={12} />{/snippet}
                {#snippet children()}New invoice{/snippet}
              </Button>
            </div>
            <!-- Statement — the year-end document a commercial client asks
                 for. Every job and invoice in the chosen period with dates,
                 amounts and a reconciled summary, straight to CSV. -->
            <div class="stmt-bar">
              <span class="stmt-label">Statement</span>
              {#if statementYears.length > 1}
                <div class="stmt-years" role="group" aria-label="Statement period">
                  <button class="stmt-y" class:on={activeStatementYear === 'all'} type="button" onclick={() => statementYear = 'all'}>All time</button>
                  {#each statementYears as y (y)}
                    <button class="stmt-y" class:on={activeStatementYear === y} type="button" onclick={() => statementYear = y}>{y}</button>
                  {/each}
                </div>
              {/if}
              <span class="stmt-sum">
                <span class="nw">{statementLines} line{statementLines === 1 ? '' : 's'}</span>
                <span class="nw">{money(statementInvoiced)} invoiced</span>
                {#if statementOutstanding > 0}<span class="nw stmt-owed"><i class="pd" data-tone="gold"></i>{money(statementOutstanding)} outstanding</span>{/if}
              </span>
              <Button variant="secondary" size="sm" onclick={exportStatement} title="Download every job and invoice for this period as a CSV">
                {#snippet icon()}<Icon name="external" size={12} />{/snippet}
                {#snippet children()}Export CSV{/snippet}
              </Button>
            </div>

            {#if clientInvoices.length === 0}
              <div class="empty"><p>Draft an invoice pre-billed to {client.name || 'this client'} — opens straight in the builder.</p></div>
            {:else}
              <ul class="rows">
                {#each clientInvoices as inv, i (inv.id ?? 'inv' + i)}
                  {@const paid = isInvoicePaid(inv)}
                  <li>
                    <button class="row" type="button" onclick={() => { close(); onInvoice?.(inv.id); }}>
                      <span class="row-date">#{inv.id || '—'}</span>
                      <span class="row-main">{relativeDay(inv.date)}{inv.notes ? ' · ' + inv.notes : ''}</span>
                      <span class="row-status" data-tone={paid ? 'green' : 'amber'}><i class="pd"></i>{paid ? 'Paid' : 'Open'}</span>
                      <span class="row-amt num">{moneyExact(invoiceDue(inv))}</span>
                      <span class="row-go" aria-hidden="true"><Icon name="chevron-right" size={12} /></span>
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}
          {/if}

          {#if tab === 'message'}
            {#if client.phone}
              {#if thread}
                <section class="block">
                  <div class="reach-head">
                    <h4>Latest in thread</h4>
                    <!-- A preview with no way into the conversation is a dead
                         end on the one screen whose entire subject is the
                         conversation. Same deep link ThreadIntel uses. -->
                    <button class="reach-open" type="button" onclick={() => openConversation()}>Open conversation →</button>
                  </div>
                  <p class="thread-preview">{thread.lastMsgDirection === 'out' ? '↗ ' : ''}{thread.lastMsgPreview || '(no preview)'}</p>
                  {#if thread.unread?.any > 0}
                    <p class="reach-sub"><span class="num">{thread.unread.any}</span> unread in this conversation.</p>
                  {/if}
                </section>
              {/if}
              {#if reach?.blocked}
                <div class="empty">
                  <p><i class="pd" data-tone="red"></i> {reach.label}{reach.stop?.at ? ' · ' + reachDay(reach.stop.at) : ''}.</p>
                  <p class="dim">
                    The carrier rejects every send to this number until they text back to resume.
                    Overview → Reach carries the record and the way back.
                  </p>
                </div>
              {:else}
                {#if reach?.dead}
                  <p class="reach-refuse"><i class="pd" data-tone="amber"></i> {reach.label}{reach.dead.code ? ' · code ' + reach.dead.code : ''}. Campaigns skip it — this send will still be attempted.</p>
                {/if}
                <SendComposer
                  toPhone={client.phone}
                  toName={client.name}
                  context={{ name: greetClient(client), service: client.service || '' }}
                  clientId={client.id}
                />
              {/if}
            {:else}
              <div class="empty"><p>No phone number on file — add one in Overview to enable SMS.</p></div>
            {/if}
          {/if}
        {/snippet}
      </DrillShell>
    {/if}
  {/snippet}
</Modal>

<QuickScheduleModal
  bind:open={quickScheduleOpen}
  clientId={clientId}
  suggestedTotal={Number(clientJobs[0]?.total) || 0}
  suggestedService={client?.service || ''}
  title={isOverdue ? 'Re-book ' + (client?.name || 'client') : `Schedule ${jobNounWithArticle()}`}
  subtitle={effectiveCadence ? `They usually book every ${inDays(effectiveCadence)}` : ''}
/>

<style>
  /* ── Editorial sections ──────────────────────────────────────────────
     Every group is an open, hairline-ruled band — the modal frame is the
     only box in this drill. Two-up spreads carry a vertical rule so the
     columns read as one ruled page instead of two floating cards.

     The band itself — padding, the hairline rule above it, the h4 grammar —
     and the two-up track are DrillShell's `:global(.dshell :where(.block))`
     and `:where(.grid-2)`, one page grammar for every drill in the family;
     this file used to spell its own copy of all of it. ONE line stays local,
     with its phone reset below it: DrillShell states the two-up divider
     BEFORE the `border`/`padding` shorthands in the block rule, and at
     :where()'s zero specificity those shorthands win, so the vertical rule
     has to be stated here where it outranks them. */
  .grid-2 > .block + .block { border-left: 1px solid var(--line); padding-left: var(--s-6); }

  /* ── The trail's headline — the gap count rides the section head, tone in
     the dot. A trail that counts its own holes is the only kind worth
     reading. ── */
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
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-2);
  }

  /* Quick facts (last clean / next / balance / phone) live in DrillShell —
     one rail shared by every drill. */

  /* ── One dot vocabulary. Tone is a 6px dot — never a filled capsule. ── */
  .pd {
    display: inline-block; flex: none;
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-3);
  }
  .pd[data-tone="green"]  { background: var(--green); }
  .pd[data-tone="red"]    { background: var(--negative); }
  .pd[data-tone="amber"]  { background: var(--amber); }
  .pd[data-tone="gold"]   { background: var(--cwc-gold); }
  .pd[data-tone="cobalt"] { background: var(--cwc-cobalt-2); }

  /* Wrap hygiene — atomic units ("3 lines", "$1,240 outstanding") never break
     mid-phrase; their container wraps between units instead. */
  .nw { white-space: nowrap; }

  /* ── The read ────────────────────────────────────────────────────────
     The relationship, not the day. Four ink-first economics divided by
     verticals, then the qualitative facts as a ruled list, then whatever is
     still open. Deliberately shares NO number with the quick-facts strip
     above it — that one answers "today", this one answers "who is this". */
  .read-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
  }
  .read-since {
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .read-strip {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .rs {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
    padding: 2px var(--s-3);
    border-left: 1px solid var(--line);
  }
  .rs:first-child { border-left: none; padding-left: 0; }
  .rs-label {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    line-height: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rs-val {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1.05;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    /* A number never breaks mid-digit — the cell truncates instead. */
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Every part of the cell rides the same truncation rail — a sub line clips
     with an ellipsis rather than wrapping a count away from its noun. */
  .rs-sub {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    line-height: 1.3;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* The qualitative half — narrow label column, hairline rows. */
  .read-kv {
    display: grid;
    grid-template-columns: 58px 1fr;
    column-gap: 0;
    row-gap: 0;
    margin: 0;
  }
  /* Label and value stretch to one height so each row has ONE rule under it
     — they were two short rules with a gap between, at two heights. */
  .read-kv dt, .read-kv dd { padding: 7px 0; border-bottom: 1px solid var(--line); align-self: stretch; }
  .read-kv dt { display: flex; align-items: center; padding-right: var(--s-4); }
  .read-kv dt:nth-of-type(1), .read-kv dd:nth-of-type(1) { padding-top: 0; }
  .read-kv dt:nth-last-of-type(1), .read-kv dd:nth-last-of-type(1) { border-bottom: none; padding-bottom: 0; }
  .read-kv dt { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); }
  .read-kv dd {
    display: flex;
    align-items: center;
    gap: 7px;
    margin: 0;
    font-size: var(--t-sm);
    color: var(--ink-1);
    font-weight: 500;
    min-width: 0;
  }
  /* One truncation rail — the value clips, the dot never does. */
  .read-kv dd { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .read-open { margin-top: 2px; }

  /* ── On site ─────────────────────────────────────────────────────────
     Access + pet knowledge. ONE chip vocabulary — flat, hairline-edged,
     ink text — and the kind is a 6px dot plus its own word. Two tinted
     capsule families (cobalt-on-cobalt, amber-on-amber) sat in the same row
     as the flat tag chips six lines above and read as a different app. */
  .know-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .know-chip {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--t-label); font-weight: 600;
    padding: 3px 6px 3px 10px;
    border-radius: var(--r-sm);
    color: var(--ink-1);
    background: transparent;
    border: 1px solid var(--line-2);
    max-width: 100%;
    min-width: 0;
  }
  .know-chip b { font-weight: 600; font-size: var(--t-xs); letter-spacing: 0.01em; color: var(--ink-3); flex: none; }
  /* A gate code is the one thing crew reads at the door — it clips inside
     the chip rather than wrapping the chip onto two lines. */
  .know-txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .know-x {
    appearance: none; background: none; border: none; padding: 2px;
    color: currentColor; opacity: 0.6; cursor: pointer; display: inline-flex;
    border-radius: 50%; transition: opacity var(--d-fast) var(--ease-out);
  }
  .know-x:hover { opacity: 1; }
  .know-empty { font-size: var(--t-xs); color: var(--ink-3); font-style: italic; }
  .know-add { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .know-kind { display: inline-flex; gap: 2px; padding: 2px; border: 1px solid var(--line); border-radius: var(--r-sm); flex: none; }
  .know-k {
    appearance: none; background: transparent; border: none; cursor: pointer;
    font: inherit; font-size: var(--t-label); font-weight: 600; color: var(--ink-3);
    padding: 5px 10px; border-radius: 7px; white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .know-k:hover { color: var(--ink-1); }
  /* One selected treatment for every segmented control in the drills — a
     raised neutral fill (matches JobDrill's sold-by switcher). */
  .know-k.on { background: var(--bg-3); color: var(--ink-0); }
  .know-input {
    appearance: none; background: var(--bg-2);
    border: 1px solid var(--line); border-radius: var(--r-sm);
    outline: none; color: var(--ink-0); font: inherit; font-size: var(--t-xs);
    padding: 7px 10px; min-width: 110px; flex: 1;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .know-input:focus { border-color: var(--accent-edge); }
  .know-input::placeholder { color: var(--ink-3); }
  .know-save {
    appearance: none; cursor: pointer; flex: none;
    background: transparent; border: 1px solid var(--line-2);
    color: var(--ink-1); font: inherit; font-size: var(--t-label); font-weight: 600;
    padding: 7px 13px; border-radius: var(--r-sm);
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .know-save:hover:not(:disabled) { color: var(--ink-0); background: var(--bg-3); border-color: var(--line-3); }
  .know-save:disabled { opacity: 0.4; cursor: default; }

  /* ── Statement bar ───────────────────────────────────────────────────
     One line above the invoice list: period, what it covers, export. */
  .stmt-bar {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    flex-wrap: wrap;
    padding: 8px 0 12px;
    border-bottom: 1px solid var(--line);
    margin-bottom: 8px;
  }
  .stmt-label { font-size: var(--t-label); font-weight: 600; color: var(--ink-2); flex: none; }
  .stmt-years { display: inline-flex; gap: 2px; padding: 2px; border: 1px solid var(--line); border-radius: var(--r-sm); }
  .stmt-y {
    appearance: none; background: transparent; border: none; cursor: pointer;
    font: inherit; font-size: var(--t-label); font-weight: 600; color: var(--ink-3);
    padding: 5px 10px; border-radius: 7px; white-space: nowrap;
    font-variant-numeric: tabular-nums;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .stmt-y:hover { color: var(--ink-1); }
  .stmt-y.on { background: var(--bg-3); color: var(--ink-0); }
  .stmt-sum {
    display: inline-flex; align-items: center; flex-wrap: wrap; gap: 3px 10px;
    font-size: var(--t-label); font-weight: 600; color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    margin-left: auto;
    min-width: 0;
  }
  /* Ink-first money — the brass lives in the dot, not in the figure. */
  .stmt-owed { display: inline-flex; align-items: center; gap: 6px; color: var(--ink-1); }

  /* Tags — same chip vocabulary as the hero pills: flat, hairline, ink. */
  .tags-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .tag-chip {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: var(--t-label); font-weight: 600;
    padding: 3px 6px 3px 10px;
    border-radius: var(--r-sm);
    color: var(--ink-1);
    background: transparent;
    border: 1px solid var(--line-2);
    white-space: nowrap;
  }
  .tag-x {
    appearance: none; background: none; border: none; padding: 2px;
    color: currentColor; opacity: 0.6; cursor: pointer; display: inline-flex;
    border-radius: 50%; transition: opacity var(--d-fast) var(--ease-out);
  }
  .tag-x:hover { opacity: 1; }
  .tag-input {
    appearance: none; background: none; border: none; outline: none;
    color: var(--ink-0); font: inherit; font-size: var(--t-xs);
    padding: 3px 4px; min-width: 80px; flex: 1;
  }
  .tag-input::placeholder { color: var(--ink-3); }
  .tag-suggest { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
  .tag-sugg {
    appearance: none; background: transparent;
    border: 1px solid var(--line); color: var(--ink-3);
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    padding: 3px 9px; border-radius: var(--r-md); cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .tag-sugg:hover { color: var(--ink-0); border-color: var(--line-2); }
  .dim { color: var(--ink-3); font-size: var(--t-sm); }

  /* Danger zone — delete client row */
  .danger-block { padding-top: var(--s-4); }
  .danger-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-4);
    flex-wrap: wrap;
  }
  .danger-hint {
    margin: 0;
    font-size: var(--t-xs);
    color: var(--ink-3);
    flex: 1;
    min-width: 200px;
  }

  /* ONE pill vocabulary — flat, hairline-edged, sentence case. Tone is the
     leading dot; no green/amber/red capsules competing with the numbers. */
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-label);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    padding: 3px 0;
    border-radius: 0;
    color: var(--ink-1);
    background: transparent;
    border: none;
    /* Atomic units — "$450 owed", "Overdue · 32d since clean" never break. */
    white-space: nowrap;
  }

  /* Re-book callout — a true floating object (it carries its own action), so
     it keeps a card. Flat panel fill + hairline; the red lives in the dot. */
  .overdue-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    padding: var(--s-3) var(--s-4);
    margin-bottom: var(--s-2);
    border-radius: var(--r-xl);
    background: var(--panel-fill);
    border: 1px solid var(--line);
  }
  .overdue-tag {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-label);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .overdue-msg { margin: 4px 0 0; font-size: var(--t-sm); color: var(--ink-1); }
  .overdue-msg strong { color: var(--ink-0); font-weight: 600; white-space: nowrap; }
  @media (max-width: 720px) {
    .overdue-banner { flex-direction: column; align-items: stretch; }
  }

  /* The booking's peers as a body row — phones only (the block that renders
     it is gated on the same sheet signal). Open, hairline-ruled, no fill. */
  /* Equal house buttons on one row — New quote, Call, Email — instead of a
     ragged wrap of a button, a phone-number capsule and an email capsule. */
  .sheet-peers {
    display: grid;
    /* 120px: "New quote" with its icon fits whole; at 96px a phone made three
       columns and clipped it to "New quo". Dense, so a full-width button
       below never strands Call on a row of its own. */
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
    grid-auto-flow: dense;
    align-items: stretch;
    gap: var(--s-2);
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  .sheet-peers :global(button) { min-height: 44px; }
  .sheet-peers .contact { min-height: 44px; justify-content: center; border-radius: var(--r-md); background: var(--bg-2); }
  .sheet-peers :global(.btn) { width: 100%; justify-content: center; min-width: 0; }
  .sheet-peers :global(.btn[data-wide]) { grid-column: 1 / -1; order: 1; }
  .sheet-peers :global(.btn-label) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .contact {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 6px 12px;
    border-radius: var(--r-pill);
    background: transparent;
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    text-decoration: none;
    font-size: var(--t-xs);
    font-weight: 600;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
    /* Long emails must clip inside the chip, never push the sheet sideways. */
    max-width: 100%;
    min-width: 0;
  }
  .contact-txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .contact:hover { color: var(--ink-0); background: var(--bg-3); }

  /* ── KV ledger rows — label left ink-3, value right ink-0 tabular, one
     hairline between pairs. Reads like a statement, not a form. ── */
  .kv { display: grid; grid-template-columns: minmax(72px, auto) minmax(0, 1fr); column-gap: 0; row-gap: 0; margin: 0; }
  /* One hairline per row: label and value stretch to one height, so the rule
     under "Email" and the rule under its value are the same line (they were
     two short rules at two heights). */
  .kv dt, .kv dd { padding: 9px 0; border-top: 1px solid var(--line); align-self: stretch; min-width: 0; display: flex; align-items: center; }
  .kv dt { padding-right: var(--s-4); }
  .kv dt:nth-of-type(1), .kv dd:nth-of-type(1) { border-top: none; padding-top: 0; }
  .kv dt { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); text-transform: none; letter-spacing: 0.01em; white-space: nowrap; }
  .kv dd {
    margin: 0; font-size: var(--t-sm); color: var(--ink-0); font-weight: 500;
    text-align: right; justify-self: stretch; justify-content: flex-end; flex-wrap: wrap; gap: 2px 6px; max-width: 100%;
    overflow-wrap: anywhere; font-variant-numeric: tabular-nums;
  }

  /* ── Three-zone rows: leading identity (fixed) · facts (flex, truncates
     first) · trailing number + reserved 20px action slot. Hairlines only —
     no per-row card border, fill, or radius. ── */
  .rows { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .rows li + li > .row { border-top: 1px solid var(--line); }
  .row {
    appearance: none;
    width: 100%;
    background: transparent;
    border: none;
    border-radius: 0;
    color: inherit;
    text-align: left;
    cursor: pointer;
    display: flex;
    gap: var(--s-3);
    align-items: center;
    min-height: 44px;
    padding: 6px;
    font: inherit;
    transition: background var(--d-fast) var(--ease-out);
  }
  .row:hover { background: var(--fill-hover); }
  .row:hover .row-go { opacity: 1; }
  .row-date { flex: none; width: 96px; font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row-main { flex: 1; min-width: 0; font-size: var(--t-sm); color: var(--ink-1); font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* Status = tone dot + one sentence-case word in a fixed column, so the
     amounts to its right stack on a clean rail. Never a filled capsule. */
  .row-status {
    flex: none;
    width: 92px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    /* Sentence case even for raw stage strings ('planning' → 'Planning').
       Every value in this column is one word, so capitalize is exact. */
    text-transform: capitalize;
    letter-spacing: 0.01em;
    white-space: nowrap;
  }
  .row-status[data-tone="green"]  .pd { background: var(--green); }
  .row-status[data-tone="cobalt"] .pd { background: var(--cwc-cobalt-2); }
  .row-status[data-tone="red"]    .pd { background: var(--negative); }
  .row-status[data-tone="amber"]  .pd { background: var(--amber); }
  .row-amt { flex: none; font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); font-variant-numeric: tabular-nums; min-width: 72px; text-align: right; white-space: nowrap; }
  /* Reserved slot — always present so nothing reflows when it lights up. */
  .row-go {
    flex: none; width: 20px;
    display: inline-flex; align-items: center; justify-content: flex-end;
    color: var(--ink-3); opacity: 0;
    transition: opacity var(--d-fast) var(--ease-out);
  }
  .rows-more { margin: 8px 2px 0; font-size: var(--t-xs); color: var(--ink-3); }

  /* ── Year band on the Jobs ledger ────────────────────────────────────
     A rule with a period on it. The year is ink; the counts are muted and
     sit on the far side of the same line, so thirty rows read as three
     seasons instead of one wall. Sentence case, no fill, no chip. */
  .yr-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
    margin-top: var(--s-4);
    padding-bottom: 6px;
    border-bottom: 1px solid var(--line);
  }
  .yr-head:first-of-type { margin-top: var(--s-2); }
  .yr-year {
    margin: 0;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
  }
  .yr-sum {
    display: flex;
    align-items: baseline;
    gap: var(--s-3);
    font-size: var(--t-xs);
    color: var(--ink-3);
    min-width: 0;
  }
  /* The one figure in the band that is ink — what the year was worth. */
  .yr-money { color: var(--ink-1); font-weight: 600; }

  .link { appearance: none; background: transparent; border: none; color: var(--cwc-cobalt-2); cursor: pointer; font: inherit; padding: 0; }
  .link:hover { color: var(--accent); text-decoration: underline; }

  .thread-preview { margin: 0; color: var(--ink-1); font-size: var(--t-sm); }

  /* ── Reach ────────────────────────────────────────────────────────────
     Consent, reachability and blast history. No new vocabulary: the fill
     ladder and the hairline the rest of the drill uses, tone in the 6px dot
     only, and the campaign list rides the SAME .rows/.row grid the open-work
     list above it does — so a campaign row and an invoice row read as two
     entries in one book rather than two designs. */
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
  /* The open-conversation affordance moves INSIDE a still header — the row
     itself never shifts under the cursor. */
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

  /* The one control on this surface. A raised step above the panel it sits
     on, so its hover fill (--bg-3) can never equal its container's. */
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

  .reach-camps { margin-top: var(--s-3); }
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
    margin: 0;
    font-size: var(--t-xs);
    line-height: 1.5;
    color: var(--ink-2);
  }
  .reach-refuse .pd { margin-top: 5px; }

  @media (max-width: 720px) {
    /* At 375px the header pair stacks rather than crushing the number into
       an ellipsis beside its own heading. */
    .reach-head { gap: 2px; }
    .reach-btn { width: 100%; justify-content: center; min-height: 44px; }
  }

  .empty {
    padding: var(--s-7);
    text-align: center;
    color: var(--ink-3);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--s-3);
  }

  /* Section head with a right-aligned action — same rhythm as .block h4. */
  .quotes-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    padding: 0 0 10px;
    border-bottom: 1px solid var(--line);
    margin-bottom: 4px;
  }
  .qh-title {
    font-size: var(--t-label);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    margin: 0;
  }

  @media (max-width: 720px) {
    /* One column on a phone is DrillShell's rule; only the local divider
       above needs undoing here, because only it outranks DrillShell. */
    .grid-2 > .block + .block { border-left: none; padding-left: 0; }
    /* Tag remove × — 44px thumb target; negative margins keep the chip's
       visual size while the hit area grows. */
    .tag-x {
      width: 44px; height: 44px;
      margin: -14px -18px -14px -8px;
      align-items: center; justify-content: center;
    }
    /* Quote/job/invoice row collapse — identity + status on line 1, body +
       amount on line 2. (Desktop is flex; re-grid here for the stack.) */
    .row {
      display: grid;
      grid-template-columns: 1fr auto;
      grid-template-rows: auto auto;
      column-gap: var(--s-3);
      row-gap: 4px;
      padding: 10px 4px;
      min-height: 56px;
      align-items: center;
    }
    .row > .row-date  { grid-column: 1; grid-row: 1; width: auto; }
    .row > .row-status { grid-column: 2; grid-row: 1; justify-self: end; width: auto; }
    .row > .row-main  { grid-column: 1; grid-row: 2; }
    .row > .row-amt   { grid-column: 2; grid-row: 2; min-width: 0; }
    /* The chevron is a hover accelerator — the whole row is the tap target
       on touch, so the slot collapses instead of eating 20px of rail. */
    .row > .row-go    { display: none; }
    /* Cash badge (auto-placed grid child) gets its own third line so it
       never overlaps the explicit date/status/main/amt placements. */
    .row > :global(.cb-inline) { grid-column: 1 / -1; grid-row: 3; justify-self: start; }
    .danger-row { flex-direction: column; align-items: stretch; }
    /* Thumb targets — contact chips + tag suggestions reach 44px tall. */
    .contact { min-height: 44px; padding: 8px 14px; }
    .tag-sugg { min-height: 44px; padding: 8px 14px; font-size: var(--t-xs); display: inline-flex; align-items: center; }
    .tag-input { min-height: 44px; }

    /* The read — 4 economics become a 2×2 block; the vertical rule survives
       between the pair, a hairline separates the rows. */
    .read-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .rs:nth-child(odd) { border-left: none; padding-left: 0; }
    .rs:nth-child(n+3) { padding-top: var(--s-3); margin-top: var(--s-3); border-top: 1px solid var(--line); }
    .read-kv { grid-template-columns: 52px 1fr; }
    /* Statement bar stacks: chips + count on their own lines, export last. */
    .stmt-sum { margin-left: 0; width: 100%; }
    .stmt-y { min-height: 44px; }
    /* On-site controls reach a thumb. The × keeps its chip size visually and
       grows its hit area with negative margins, same trick as .tag-x. */
    .know-x {
      width: 44px; height: 44px;
      margin: -14px -18px -14px -8px;
      align-items: center; justify-content: center;
    }
    .know-k, .know-input, .know-save { min-height: 44px; }
  }
  .reach-add {
    appearance: none; background: none; border: 0; padding: 0; font: inherit;
    color: var(--cwc-cobalt-2); font-weight: 600; cursor: pointer;
    line-height: inherit; vertical-align: baseline;
    /* A 44px tap area without a 44px line: padding gives the finger room,
       the negative margin keeps the sentence on one baseline. */
    min-height: 0; padding: 13px 0; margin: -13px 0;
  }
  @media (hover: hover) { .reach-add:hover { text-decoration: underline; text-underline-offset: 3px; } }
</style>
