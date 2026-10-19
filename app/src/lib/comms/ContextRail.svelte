<script>
  /* ContextRail — the right-hand mini-drill of the Comms deck.
   *
   * The job: make the person you're texting completely legible in one pass,
   * and put every action the store already knows how to do one tap away —
   * without leaving the thread. Reading order follows how a job actually
   * gets run:
   *
   *   who they are        → head (name, number, kind, tags)
   *   what they're worth  → lifetime / owed / job count
   *   their rhythm        → observed cadence + whether they're overdue
   *   their standing plan → recurring series, book or skip an occurrence
   *   the work            → next (or last) job + mark done / take payment
   *   the money out there → open quotes, outstanding invoices with amounts
   *   what the crew needs → access codes + pet warnings on the profile
   *   how to reach them   → call / text / email / map + campaign consent
   *   the history         → recent jobs
   *
   * Every group is an open hairline-ruled block — the Panel is the only box.
   * Data mutations go through the same store helpers the rest of the app uses;
   * nothing here writes a raw field twice.
   *
   * Props:
   *   activeThread — the open thread (null → empty rail).
   *   ctxClient / ctxLead — matched CRM records (route-derived).
   *   ctxAllJobs / ctxJobs / ctxUnpaidInvoices / ctxUnpaid / ctxNextJob —
   *   client context (route-derived, same shapes as before).
   *   onPrefillCompose(text) — pre-fill the composer (welcome SMS after
   *   onboarding a client).
   */
  import {
    store, patchData, markJobDone, markJobPaid, markInvoicePaid,
    updateClient, updateLead, bookSeriesOccurrence, skipSeriesOccurrence,
    addClientKnowledge, convertLeadToClient, setLeadStatus,
    // The three named creators. This file used to hand-roll a client row and a
    // lead row with `patchData` and an id read off the in-memory store — the
    // exact shape createClient/createLead exist to delete (see their doc
    // comments: the id MUST be allocated inside the transaction, and a lead
    // MUST land in `formspreeLeads`). createQuote is the new one: quoting was
    // the only next-step a conversation could not start.
    createClient, createLead, createQuote, cleanerOptions
  } from '../store.svelte.js';
  import { seriesStatus, freqLabel, effectiveSeries } from '../recurring.js';
  // The price book knows how long a service takes. `dur: 2` was a literal in
  // the one-tap booking below, so a gutter clean and a single storm window
  // both blocked two hours on the calendar.
  import { defaultJobHours, defaultService, serviceTitleLabel, jobNoun } from '../trades.js';
  import { nextId } from '../data/core.js';
  // `comms` for the email lane below — read-only, and no new subscription:
  // /comms starts the email feed and this rail only renders inside /comms.
  import { comms, formatPhone } from '../comms.svelte.js';
  import { openJob, openClient, openInvoice, openLead, openQuote, openCampaign } from '../drills.svelte.js';
  // The campaign layer, READ-ONLY. `outcomeMeta` is how a surface asks what a
  // ladder character means without branching on the letter; `sidAt` resolves a
  // roster slot's Twilio message id. Nothing here writes, runs or locks a
  // campaign — the send path belongs to another wave and is untouched.
  import { outcomeMeta, sidAt } from '../campaigns.svelte.js';
  // ─── The pure thread-context layer ───
  // These four are plain functions over plain objects — no runes, no store, no
  // DOM — and they live in ConversationPane's <script module> beside mediaOf(),
  // which is where this wave was allowed to put them. The rail and the
  // conversation MUST answer "can I text this person" and "were they on that
  // blast" with the same code: two expressions that happen to agree today is
  // the exact shape that produced the Lifetime disagreement below.
  // NEXT WAVE: lift them to lib/comms/threadContext.js and have both files
  // import from there. Nothing else about them changes.
  import {
    consentOf, consentSentence, campaignsForPhone, stampMs, gapLabel
  } from './ConversationPane.svelte';
  import { money, fmtTime, relativeDay, invoiceDue, daysSince, toE164, quoteValue, clientLedger, recentPaymentFor, greetName, shortDate, todayISO, payMethodLabel } from '../format.js';
  import { isJobDone, isJobPaid, isInvoicePaid } from '../pay.js';
  // Identity seam (lib/business.js, a leaf module — cycle-safe): the welcome
  // SMS signs with the owner's saved first name and trading name, and the
  // address placeholder examples the owner's own town. All three resolvers
  // fall back to today's compiled literals, so output is byte-identical for
  // the current business.
  import { ownerFirstName, businessName, city } from '../business.js';
  import { mapsUrl } from '../maps.js';
  import { STAGE_META } from '../leadStages.js';
  import { autofocus } from '../actions.js';
  import Panel from '../Panel.svelte';
  import Icon from '../Icon.svelte';
  import Button from '../Button.svelte';
  import InlineEdit from '../InlineEdit.svelte';
  import CashCollectorPicker from '../CashCollectorPicker.svelte';
  import OptOutChip from '../OptOutChip.svelte';
  import { toast } from '../toast.svelte.js';
  import { actionFailed } from '../firestore.js';
  import { initials } from './ui.js';

  let {
    activeThread = null,
    ctxClient = null,
    ctxLead = null,
    ctxAllJobs = [],
    ctxJobs = [],
    ctxUnpaidInvoices = [],
    ctxUnpaid = 0,
    ctxNextJob = null,
    onPrefillCompose
  } = $props();

  // The operator's calendar day (a UTC slice is tomorrow by evening).
  const todayIso = () => todayISO();

  // ═══════════════════════════════════════════════════════════════════════
  // CONSENT — one fact, three writes, and until now ONE partial read
  // ═══════════════════════════════════════════════════════════════════════
  // The server stamps a STOP in three places: the CRM row, the thread
  // document, and an append-only consentEvents ledger. This rail read exactly
  // one of them (the CRM row) and only inside a client or lead branch — so an
  // UNMATCHED number that replied STOP showed nothing at all, anywhere, while
  // the composer stayed live. consentOf() takes the thread first for that
  // reason, and reports the disagreement between the two when there is one.
  const consent = $derived(consentOf(activeThread, ctxClient || ctxLead));
  const consentRecord = $derived(ctxClient || ctxLead || null);
  const consentKind = $derived(ctxClient ? 'client' : (ctxLead ? 'lead' : ''));

  // ══════════════════════════════════════════════════════════════════════
  // ONE WRITE AT A TIME, AND YOU CAN SEE WHICH ONE
  // ══════════════════════════════════════════════════════════════════════
  // Every inline write in this rail — mark done, mark paid, book the next
  // recurring visit, move the lead's stage, turn campaigns off — used to fire
  // on click and then look IDENTICAL until a Firestore round trip came back
  // and re-derived the row. `setStage` was the plainest case: `aria-pressed`
  // and `.active` both read off `l.status`, so tapping a stage chip on LTE
  // produced literally nothing on screen for as long as the write took.
  //
  // A control that does not answer is a control people press again, and here
  // that is not cosmetic: `bookRecur` writes a job AND schedules a drill open
  // 120ms later, so a second tap inside that window books the same series
  // twice and somebody gets two crews.
  //
  // `acting` holds the key of the write in flight. The button that owns that
  // key HOLDS ITS PRESSED FILL (data-busy) instead of springing back — the
  // press is visibly still happening — and every other write control in the
  // rail goes disabled until it lands. So the rail always answers, and it
  // answers with which thing it is doing, not just "busy".
  //
  // Deliberately NOT a spinner: these buttons are 11px labels in a 44px pill
  // and swapping the label for a spinner reflows the row under the thumb that
  // just pressed it. Holding the fill costs zero layout.
  let acting = $state(null);
  async function inflight(key, fn) {
    if (acting) return;
    acting = key;
    try { await fn(); }
    finally { acting = null; }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // CAMPAIGNS — the direction that did not exist
  // ═══════════════════════════════════════════════════════════════════════
  // CampaignDrill reaches the client, the lead, the thread and the booked job.
  // NOTHING reached back: store.campaigns was read by five files and not one
  // of them was in lib/comms. "Have I blasted this person, when, did it land,
  // did they reply" was unanswerable from any surface an operator stands on.
  // This is a pure read of records already on disk — no new field, no scan.
  const railCampaigns = $derived.by(() => {
    if (!activeThread) return [];
    return campaignsForPhone({
      campaigns: store.campaigns,
      clients: store.clients,
      leads: store.leads,
      phone: activeThread.phone,
      kind: activeThread.matchedKind,
      id: activeThread.matchedId,
      sidAt
    }).map(c => ({ ...c, meta: outcomeMeta(c.outcome) }));
  });
  // Did anything come back after the newest blast that reached them? The
  // thread's own last inbound is the only evidence this surface needs: a reply
  // newer than the send, with the send being the last thing that went out.
  const lastInboundMs = $derived.by(() => {
    const list = comms.activeThreadId === activeThread?.id ? comms.activeMessages : [];
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]?.direction === 'in') return stampMs(list[i].ts);
    }
    return 0;
  });
  function campTone(c) {
    if (c.meta.lost) return 'red';
    if (c.meta.reached) return 'green';
    if (c.meta.awaiting) return 'amber';
    return 'muted';
  }

  // WHICH blast the reply answers — ONE of them, not all of them.
  //
  // The first pass marked "They replied" on every campaign older than the
  // last inbound message. On a client who has been on four blasts that reads
  // as four wins from one text: the spring blast, the summer blast and two
  // review pushes all claim a reply that came back an hour after the Fall
  // one. That is the same mistake CampaignDrill makes with bookings — credit
  // assigned by "is it after?" instead of by evidence — and it is worth less
  // than no number, because it always points up.
  //
  // The rail's evidence is the ordering: the reply followed the MOST RECENT
  // send that actually reached them. Anything older had its own chance and a
  // later text intervened. railCampaigns is newest-first, so the first match
  // walking down is that one. ConversationPane does the per-message version
  // properly with attributeThread(); this is the glance, and the glance is
  // allowed to be cheap — it is not allowed to be flattering.
  const repliedCampaign = $derived.by(() => {
    if (!lastInboundMs) return null;
    for (const c of railCampaigns) {
      if (c.meta.reached && c.sentMs && c.sentMs < lastInboundMs) return c;
    }
    return null;
  });

  // ═══════════════════════════════════════════════════════════════════════
  // MONEY THAT ARRIVED — the thread never learned a payment landed
  // ═══════════════════════════════════════════════════════════════════════
  // The operator chases an invoice in this thread for three weeks; the money
  // comes in; the conversation says nothing about it and the rail keeps
  // reading "Owed $285" until the next snapshot. This is the read half of that
  // — the newest invoice for this client marked paid in the last three weeks.
  // The walk is format.js's `recentPaymentFor` — the rail and the thread
  // header must never disagree about whether money landed, and two loops that
  // happen to agree today is the shape that produced the Lifetime split.
  const recentPayment = $derived(ctxClient
    ? recentPaymentFor(ctxClient.id, store.invoices, isInvoicePaid)
    : null);

  // ─── Cadence — the rhythm this client actually keeps ───
  // Median gap between past visits + how long it's been since the last one.
  // Median, not mean: one four-year-old first job would otherwise stretch the
  // whole read. "Overdue" is a soft judgement (35% past their own rhythm), so
  // it stays a tone dot and a phrase — never a red number.
  // HOW LONG they have been a customer rides on the same line, because "who is
  // this" is half tenure: a text from someone you have cleaned for four years
  // is a different message from the same words sent by last week's lead. Taken
  // from the record's own created stamp, falling back to their first job —
  // most of this book predates `_createdAt`, so the fallback is the common
  // path, not the edge case. Appended LAST in the sentence so it is the part
  // that truncates on a narrow rail.
  function tenureLabel(iso) {
    const d = daysSince(String(iso || '').slice(0, 10));
    if (!Number.isFinite(d) || d < 0) return '';
    if (d < 30)  return 'new customer';
    // "customer 3 months", "customer 4 years" — words, not "3 mo customer".
    if (d < 365) { const m = Math.max(1, Math.round(d / 30)); return 'customer ' + m + (m === 1 ? ' month' : ' months'); }
    const y = d / 365;
    return 'customer ' + (y < 1.9 ? '1 year' : Math.round(y) + ' years');
  }
  const cadence = $derived.by(() => {
    if (!ctxClient) return null;
    const today = todayIso();
    const dates = ctxAllJobs
      .map(j => j.date)
      .filter(d => d && d <= today)
      .sort();
    const tenure = tenureLabel(ctxClient._createdAt || ctxClient.createdAt || dates[0] || '');
    const base = { last: null, since: null, gap: null, overdue: false, tenure };
    if (dates.length === 0) return tenure ? base : null;
    const last = dates[dates.length - 1];
    const since = daysSince(last);
    if (dates.length < 2) return { ...base, last, since };
    const gaps = [];
    for (let i = 1; i < dates.length; i++) {
      const g = Math.round(
        (new Date(dates[i] + 'T12:00:00') - new Date(dates[i - 1] + 'T12:00:00')) / 86400000);
      if (g > 0) gaps.push(g);
    }
    if (gaps.length === 0) return { ...base, last, since };
    gaps.sort((a, b) => a - b);
    const gap = gaps[Math.floor(gaps.length / 2)];
    return { ...base, last, since, gap, overdue: Number.isFinite(since) && since > gap * 1.35 };
  });

  // ═══════════════════════════════════════════════════════════════════════
  // "LIFETIME" MEANT TWO THINGS, ONE TAP APART
  // ═══════════════════════════════════════════════════════════════════════
  // This rail's Lifetime was `ctxAllJobs.reduce(+j.total)` — EVERY job, any
  // status, cancelled work included. ClientDrill's, on the button sitting
  // directly under it, is `filter(isJobDone && isJobPaid)` — money actually
  // collected. Same word, same customer, two numbers, and the rail's was
  // always the larger. The drill's definition is the honest one, so the rail
  // adopts it and stops calling it "Lifetime": it is what was COLLECTED.
  // The booked figure is not thrown away — it rides in the cell's title, which
  // is also the only place the two numbers can now be seen to differ.
  //
  // AND NOW IT IS ONE FUNCTION, not two expressions that agree. The previous
  // pass wrote `isJobDone(j) && isJobPaid(j)` here to match the drill's copy
  // of the same rule and left a note saying it had to become one helper. This
  // is that: `clientLedger` (format.js, beside quoteValue, which exists for
  // exactly this reason) is the single place that says what a client is worth,
  // and ClientDrill.svelte calls the same function with the same two tests.
  // The rail can no longer drift from the drill, because there is nothing left
  // to drift — one-number.test.mjs fails if either file rebuilds the reduce.
  //
  // The rail reads its own ledger.
  const ledger = $derived(clientLedger(ctxAllJobs, isJobDone, isJobPaid));
  const collected = $derived(ledger.collected);

  // Plain-English interval. Deliberately fuzzy — this is an observation about
  // their history, not a schedule, and a precise "every 47 days" would read
  // like a promise the app never made.
  function everyLabel(d) {
    if (!d) return '';
    if (d <= 10)  return 'about weekly';
    if (d <= 18)  return 'every 2 weeks';
    if (d <= 24)  return 'every 3 weeks';
    if (d <= 45)  return 'about monthly';
    if (d <= 75)  return 'every 2 months';
    if (d <= 135) return 'about quarterly';
    if (d <= 250) return 'twice a year';
    return 'about yearly';
  }
  function agoLabel(d) {
    if (d == null || !Number.isFinite(d)) return '';
    if (d <= 0)  return 'today';
    if (d === 1) return 'yesterday';
    if (d < 21)  return d + ' days ago';
    if (d < 70)  return Math.round(d / 7) + ' weeks ago';
    return Math.round(d / 30) + ' months ago';
  }

  // ─── Standing plans (recurring series) ───
  // Every plan on this client, soonest-first; paused ones sink to the bottom.
  const clientSeries = $derived.by(() => {
    if (!ctxClient) return [];
    const today = todayIso();
    return (store.recurringSeries || [])
      .filter(s => s.clientId === ctxClient.id)
      .map(s => ({ s, st: seriesStatus(effectiveSeries(s, store.jobs || []), 14, today) }))
      .sort((a, b) => (a.st.days ?? 9999) - (b.st.days ?? 9999));
  });
  // Active plans due (or overdue) for the open client. Kept as its own
  // derivation: the head badge and the Book affordance both read it.
  const dueSeriesForClient = $derived.by(() => {
    if (!ctxClient) return [];
    const today = todayIso();
    return (store.recurringSeries || []).filter(s =>
      s.active && s.clientId === ctxClient.id && s.nextDate && s.nextDate <= today);
  });
  function planTone(st) {
    if (st.key === 'overdue') return 'red';
    if (st.key === 'due' || st.key === 'due-soon') return 'amber';
    if (st.key === 'paused') return 'muted';
    return 'green';
  }
  async function bookRecur(s) {
    try {
      const jobId = await bookSeriesOccurrence(s.id);
      toast.success('Recurring booked · ' + (s.nextDate || ''));
      if (jobId) setTimeout(() => openJob(jobId), 120);
    } catch (e) { toast.error(actionFailed('book the next visit', e)); }
  }
  async function skipRecur(s) {
    try {
      await skipSeriesOccurrence(s.id);
      toast.success('Skipped — plan moved to the next cycle');
    } catch (e) { toast.error(actionFailed('skip this cycle', e)); }
  }

  // ─── Open quotes — money on the table, not yet won or lost ───
  const openQuotes = $derived.by(() => {
    if (!ctxClient) return [];
    const cid = Number(ctxClient.id);
    return (store.quotes || [])
      .filter(q => Number(q.clientId) === cid)
      .filter(q => {
        const s = String(q.status || 'draft');
        return s !== 'accepted' && s !== 'won' && s !== 'declined' && s !== 'lost';
      })
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
      .slice(0, 3);
  });
  // format.quoteValue is THE precedence (override → stamped grand → computed
  // from the lines). The local `Number(q?.grand) || Number(q?.totalOverride)
  // || 0` this replaces read $0 for a quote with no stamped grand, so the
  // rail could tell the operator a live proposal was worth nothing while the
  // drill beside it showed the real number.
  const quoteAmt = (q) => quoteValue(q);
  const openQuotesTotal = $derived(openQuotes.reduce((s, q) => s + quoteAmt(q), 0));
  // What this row is allowed to CLAIM about a quote.
  //
  // Two of the three old branches were claims the app cannot support. Nothing
  // in the repo writes `status: 'viewed'` or a `viewedAt` — the public pages
  // perform no writes at all — so "Viewed" was a label that could only ever
  // arrive from a hand-edited document, and the row would have sworn a
  // customer had read a quote nobody has any evidence about. And "Draft" was
  // answering the wrong question: in this rail, mid-conversation, the question
  // is not "is it finished", it is "did they ever get it" — a finished quote
  // that was never marked sent said Draft, and one that was sent by hand from
  // a phone says Draft too.
  //
  // So: 'Sent' is the EVENT (`sentAt`), with the manual status kept as a
  // fallback for rows stamped before the field existed. 'Viewed' is gated on a
  // real `viewedAt` stamp, which nothing writes today — the branch is dark on
  // purpose and lights up for free the day the share-view ping lands. Anything
  // else says the true thing: no send was ever recorded.
  function quoteMeta(q) {
    const s = String(q?.status || 'draft');
    const expired = q?.expires && daysSince(q.expires) > 0;
    const sent = q?.sentAt || s === 'sent' || s === 'viewed';
    const when = relativeDay(q?.sentAt || q?.date);
    if (expired) return { label: 'Expired', tone: 'red', age: when, title: 'This quote is past its expiry date.' };
    if (q?.viewedAt) return { label: 'Viewed', tone: 'amber', age: relativeDay(q.viewedAt), title: 'They opened the share link.' };
    if (sent) return { label: 'Sent', tone: 'cobalt', age: when, title: 'Sent ' + (when || 'on ' + (q?.date || 'an unknown date')) + '. Whether they opened it is not something the app can see yet.' };
    return { label: 'Not sent', tone: 'muted', age: when,
      title: 'No send has ever been recorded for this quote. Marking it sent on the quote itself stamps the date the chase clock runs from.' };
  }

  // ─── Their email — the channel this rail has never mentioned ───
  // The Gmail bridge has been landing mail in /emails for weeks and nothing
  // outside the email folder has ever said a word about it: no badge, no
  // count, no line on the person it came from. This rail exists to make the
  // person you are texting completely legible in one pass, and it was showing
  // their money, their plans, their rhythm and their gate code while an email
  // saying "cancel tomorrow, we're away" sat one folder over, unmentioned.
  //
  // Match on the CRM link the bridge already stamps (matchedKind/matchedId),
  // then fall back to the address on the record — the same two-step the email
  // deck's own matching uses. Archived mail is filed, not news.
  const ctxEmails = $derived.by(() => {
    const list = comms.emails;
    if (!Array.isArray(list) || list.length === 0) return [];
    const cid = ctxClient ? ctxClient.id : null;
    const lid = ctxLead ? ctxLead.id : null;
    const addr = String(ctxClient?.email || ctxLead?.email || '').trim().toLowerCase();
    if (cid == null && lid == null && !addr) return [];
    return list
      .filter(e => {
        if (!e || e.archived) return false;
        if (cid != null && e.matchedKind === 'client' && e.matchedId === cid) return true;
        if (lid != null && e.matchedKind === 'lead' && e.matchedId === lid) return true;
        return !!addr && String(e.fromEmail || '').trim().toLowerCase() === addr;
      })
      .sort((a, b) => (Number(b.receivedAt) || 0) - (Number(a.receivedAt) || 0))
      .slice(0, 3);
  });
  const ctxEmailUnread = $derived(ctxEmails.reduce((n, e) => n + (e.read ? 0 : 1), 0));
  // receivedAt is an epoch, and relativeDay()'s converter returns '' for a
  // bare number. Local calendar day, not UTC: an 8pm email must not read as
  // tomorrow.
  function emailDay(ms) {
    const n = Number(ms) || 0;
    if (!n) return '';
    const d = new Date(n);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  // One destination: the email lane. A single email has no deep link of its
  // own (the deck owns its selection), so this opens the folder rather than
  // pretending to land on the message.
  function openEmailLane() {
    location.hash = '#/comms?f=email';
  }

  // ─── Crew knowledge on the profile: access instructions + pet warnings ───
  const knowAccess = $derived(Array.isArray(ctxClient?.access) ? ctxClient.access : []);
  const knowPets   = $derived(Array.isArray(ctxClient?.pets)   ? ctxClient.pets   : []);
  let kAddOpen = $state(false);
  let kKind = $state('access'); // 'access' | 'pets'
  let kText = $state('');
  let kBusy = $state(false);

  function startKnowAdd(kind) {
    kKind = kind;
    kText = '';
    kAddOpen = true;
  }
  async function saveKnow() {
    const c = ctxClient;
    if (!c || !kText.trim()) return;
    kBusy = true;
    try {
      const payload = kKind === 'pets' ? { pets: [kText.trim()] } : { access: [kText.trim()] };
      const n = await addClientKnowledge(c.id, payload);
      toast.success(n > 0 ? 'Saved to profile — the crew sees it on every job' : 'Already on file');
      kText = '';
      kAddOpen = false;
    } catch (e) { toast.error(actionFailed('save that to the profile', e)); }
    finally { kBusy = false; }
  }
  // One tap, no confirm step, and the note is gone from every future job the
  // crew runs. The gate code somebody read off a text six months ago is not
  // re-derivable, so the delete carries its own way back.
  async function removeKnow(kind, value) {
    const c = ctxClient;
    if (!c) return;
    try {
      const arr = Array.isArray(c[kind]) ? c[kind] : [];
      await updateClient(c.id, { [kind]: arr.filter(x => x !== value) });
      toast.undo('Removed from profile', () => updateClient(c.id, { [kind]: arr }),
        { undoVerb: 'put that back on the profile' });
    } catch (e) { toast.error(actionFailed('remove that from the profile', e)); }
  }

  // ─── Reach ───
  const mapHref = (addr) => mapsUrl(addr || '');
  async function copyText(text, label) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(String(text));
      toast.success(label + ' copied');
    } catch (e) { toast.error('Copy failed — select it manually'); }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // A NUMBER THE CARRIER ALREADY REFUSED, AT THE POINT OF CONTACT
  // ═══════════════════════════════════════════════════════════════════════
  // `smsUnreachable` (campaigns.svelte.js) is the carrier's verdict on the
  // NUMBER itself — 30006 landline, 30005 does not exist, 30003 handset
  // unreachable — stamped from CampaignDrill when a blast bounced. It was
  // written by one file and read by two: the audience builder, which quietly
  // drops the row, and CampaignDrill's own badge. Everywhere an operator
  // actually stands, a number Twilio has already refused looked perfectly
  // good. The Consent block above now states it — but that block sits at the
  // top of the rail and the decision gets made HERE, on the row with the
  // number and the glyph, so the fact belongs here too.
  //
  // THE ONE THING THAT MUST NOT HAPPEN IS HIDING THE PHONE. A landline is
  // precisely the case where calling is the right move: the person is
  // reachable, the channel is wrong. So Call is untouched — same href, same
  // glyph, same position — and only gains a title saying that texting is the
  // half that is dead. What goes visibly unavailable is TEXT.
  const textDead = $derived(!!(consent.blocked || consent.unreachable));
  function callTitle(who) {
    const base = 'Call ' + who;
    if (consent.blocked) return base + ' — texting this number is blocked, calling is not';
    if (consent.unreachable) return base + ' — the carrier refuses texts to this number; a call still connects';
    return base;
  }
  // Short enough to survive a 290px rail; the whole sentence is in the title.
  const textDeadLabel = $derived(
    consent.blocked
      ? 'Texts blocked' + (consent.keyword ? ' · ' + consent.keyword : '')
      : (consent.unreachable
          ? 'Texts refused by carrier' + (consent.unreachable.code ? ' · ' + consent.unreachable.code : '')
          : '')
  );
  const textDeadTitle = $derived(
    consent.blocked
      ? consentSentence(consent)
      : (consent.unreachable
          ? (consent.unreachable.why || 'The carrier refused the last text to this number.')
            + ' Calls and internal notes still work.'
          : '')
  );

  // ─── Inline "save as client/lead" onboarding form ───
  let onboardOpen = $state(false);
  let onboardKind = $state('client'); // 'client' | 'lead'
  let onboardName = $state('');
  let onboardAddress = $state('');
  let onboardService = $state(serviceTitleLabel());
  let onboardSendWelcome = $state(true);
  let onboardBusy = $state(false);

  function startOnboard(kind) {
    onboardKind = kind;
    onboardName = '';
    onboardAddress = '';
    onboardService = serviceTitleLabel();
    onboardSendWelcome = (kind === 'client');
    onboardOpen = true;
  }
  function cancelOnboard() { onboardOpen = false; }

  async function saveOnboard() {
    if (!activeThread?.phone) return;
    onboardBusy = true;
    try {
      const phone = activeThread.phone;
      const name = onboardName.trim();
      const address = onboardAddress.trim();
      const service = onboardService.trim();
      if (onboardKind === 'client') {
        // WAS: patchData with `id: max(store.clients) + 1`. The id came off the
        // in-memory snapshot, OUTSIDE the transaction, so a retry or a second
        // device creating a client at the same moment baked the same id twice.
        // createClient allocates from `raw` inside the patch builder, and it
        // refuses to append a second row for a phone or email already on the
        // book — which is precisely the case this branch renders in: the thread
        // did not match, but the digits might still be someone we know.
        const known = new Set((store.clients || []).map(x => Number(x.id)));
        const id = await createClient({
          name, phone, email: '', address,
          service: service || serviceTitleLabel(),
          total: 0,
          _createdBy: 'comms-onboard'
        });
        const merged = known.has(Number(id));
        toast.success(merged
          ? `${name || 'That number'} was already on the book — this thread is linked to them now`
          : (name ? `${name} saved as client` : 'Client saved'));
        // Only for a genuinely new contact. If createClient merged us onto an
        // existing customer, "thanks for reaching out, what's the address?" is
        // a text to someone whose address we already have.
        if (onboardSendWelcome && !merged) {
          // First text this person ever gets from the business. "I've saved
          // your info" is CRM internals — it reads like a data-collection
          // notice, not a hello. Say the thing that matters to them instead
          // and end on the question that moves the job forward.
          //
          // GSM-7. This body carried an em dash, which is not in the GSM-7
          // alphabet: one of them flips the whole message to UCS-2 and the
          // per-segment capacity drops 160 -> 70, so this ~140-character
          // hello was billing as three segments instead of one. ASCII hyphen.
          const welcome = `Hi ${greetName(name)}, thanks for reaching out. This is ${ownerFirstName()} at ${businessName()} - happy to help with ${(service || serviceTitleLabel()).toLowerCase()}. What's the address?`;
          onPrefillCompose?.(welcome);
        }
      } else {
        // WAS: a hand-rolled `patchData({ leads: [...] })` with the id taken
        // from the in-memory store, and THE ADDRESS STUFFED INTO `notes` as
        // the string "Address: 12 Foo St". Nothing reads that: LeadDrill's map
        // link, the Leads board's route column and startNewQuote() all read
        // `lead.address`, which stayed empty. An operator who typed the
        // address here — the one fact you cannot price snow without — had
        // written it somewhere only a human re-reading a notes field would
        // find. createLead() owns the real field, the formspreeLeads alias and
        // the in-transaction id.
        await createLead({ name, phone, email: '', address, service });
        toast.success(name ? `${name} saved as lead` : 'Lead saved');
      }
      onboardOpen = false;
    } catch (e) { toast.error(actionFailed('save this contact', e)); }
    finally { onboardBusy = false; }
  }

  // ─── Inline quick-add job form ───
  let qaOpen = $state(false);
  let qaDate = $state('');
  let qaTime = $state('09:00');
  let qaService = $state('');
  let qaTotal = $state('');
  let qaBusy = $state(false);

  function openQuickAdd() {
    const c = ctxClient;
    if (!c) return;
    qaService = c.service || serviceTitleLabel();
    qaTotal = c.total ? String(c.total) : '';
    qaDate = todayISO();
    qaTime = '09:00';
    qaOpen = true;
  }
  async function saveQuickAdd() {
    const c = ctxClient;
    if (!c) return;
    qaBusy = true;
    try {
      const service = qaService || c.service || defaultService();
      const job = {
        clientId: c.id,
        clientName: c.name || '',
        date: qaDate,
        time: qaTime,
        dur: defaultJobHours(service),
        cleaner: '',
        service,
        total: Number(qaTotal) || 0,
        status: 'scheduled',
        payStatus: 'unpaid',
        payMethod: '',
        notes: '',
        _createdAt: new Date().toISOString(),
        _createdBy: 'comms-quickadd'
      };
      await patchData((raw) => ({ jobs: [...(raw.jobs || []), { ...job, id: nextId(raw, 'jobs') }] }));
      // Said the way the rest of the app says a day: "Booked · Monday at 9am",
      // not "2026-10-19 09:00".
      toast.success(`Booked · ${relativeDay(qaDate)}${qaTime ? ' at ' + fmtTime(qaTime) : ''}`);
      qaOpen = false;
    } catch (e) { toast.error(actionFailed('schedule that job', e)); }
    finally { qaBusy = false; }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // A QUOTE, FROM THE CONVERSATION
  // ═══════════════════════════════════════════════════════════════════════
  // Booking has been one tap from this rail for a while. Quoting never was —
  // and a winter enquiry is almost never "book me", it is "how much for the
  // double driveway and the walkway", which is answered with a quote. The
  // operator had to leave Comms, find the client on another screen, and press
  // New quote there, which is the exact detour that made the rail feel like a
  // read-only card.
  //
  // Nothing new is invented here: it is the same createQuote() call, with the
  // same field mapping, that ClientDrill.addQuote and LeadDrill.startNewQuote
  // already make — clientId for a client, leadId for a lead. The deposit
  // percentage is deliberately NOT overridden, so a quote drafted from a
  // thread is byte-identical to one drafted from the FAB.
  //
  // openQuote() sets a drill param, not a route, so QuoteDrill opens ON TOP of
  // Comms — the thread is still there when they close it. That is why this
  // does not (and must not) close or navigate anything.
  let quoteBusy = $state(false);
  async function newQuote() {
    const rec = ctxClient || ctxLead;
    if (!rec || quoteBusy) return;
    quoteBusy = true;
    try {
      const addr  = rec.address || '';
      const phone = rec.phone || activeThread?.phone || '';
      const num = await createQuote({
        ...(ctxClient ? { clientId: rec.id } : { leadId: rec.id }),
        clientName:     rec.name || '',
        contactName:    rec.name || '',
        clientPhone:    phone,
        contactPhone:   phone,
        clientEmail:    rec.email || '',
        contactEmail:   rec.email || '',
        clientAddress:  addr,
        contactAddress: addr,
        service:        rec.service || '',
        status:         'draft'
      });
      toast.success('Quote #' + num + ' drafted for ' + (rec.name || 'them'));
      openQuote(num);
    } catch (e) { toast.error(actionFailed('draft the quote', e)); }
    finally { quoteBusy = false; }
  }

  // ─── Inline mark actions with optimistic feel ───
  // Cash payments route through the CashCollectorPicker — the legacy data
  // tracks cashCollector for crew payout reconciliation.
  let ccpOpen = $state(false);
  let ccpSuggested = $state('');
  let ccpPending = $state(null); // { kind: 'job'|'invoice', id, method }
  // The sheet asked "Who collected?" about no stated sum and nobody in
  // particular. On a day with three cash jobs that is a question you cannot
  // answer correctly, and the answer lands on crew payout reconciliation.
  // Both are optional props on the picker and both degrade to the old header.
  let ccpAmount = $state(0);
  let ccpClientName = $state('');

  async function inlineMarkDone(jobId) {
    try { await markJobDone(jobId); toast.success('Marked done'); }
    catch (e) { toast.error(actionFailed('mark the job done', e)); }
  }
  async function inlineMarkJobPaid(jobId, method) {
    if (method === 'cash') {
      const job = store.jobs.find(j => j.id === jobId);
      ccpSuggested = job?.cleaner || '';
      ccpAmount = Number(job?.total) || 0;
      ccpClientName = job?.clientName || ctxClient?.name || '';
      ccpPending = { kind: 'job', id: jobId, method };
      // No crew: nothing to reconcile, nobody to ask about (see JobDrill).
      if (cleanerOptions().length === 0) { await ccpResolve(null); return; }
      ccpOpen = true;
      return;
    }
    try { await markJobPaid(jobId, method); toast.success(`Paid · ${method}`); }
    catch (e) { toast.error(actionFailed('mark the job paid', e)); }
  }
  async function inlineMarkInvoicePaid(invId, method) {
    if (method === 'cash') {
      const inv = store.invoices.find(i => i.id === invId);
      const linkedJob = inv?.jobId ? store.jobs.find(j => j.id === inv.jobId) : null;
      ccpSuggested = linkedJob?.cleaner || '';
      ccpAmount = inv ? invoiceDue(inv) : 0;
      ccpClientName = inv?.clientName || ctxClient?.name || '';
      ccpPending = { kind: 'invoice', id: invId, method };
      if (cleanerOptions().length === 0) { await ccpResolve(null); return; }
      ccpOpen = true;
      return;
    }
    try { await markInvoicePaid(invId, method); toast.success(`Invoice paid · ${method}`); }
    catch (e) { toast.error(actionFailed('mark the invoice paid', e)); }
  }
  async function ccpResolve(collector) {
    const pending = ccpPending;
    ccpPending = null;
    if (!pending) return;
    try {
      if (pending.kind === 'job') {
        await markJobPaid(pending.id, 'cash', { cashCollector: collector || null });
      } else {
        await markInvoicePaid(pending.id, 'cash', { cashCollector: collector || null });
      }
      toast.success(collector ? `Paid · cash · ${collector} collected` : 'Paid · cash');
    } catch (e) { toast.error(actionFailed('record the cash payment', e)); }
  }

  // ─── Lead actions ───
  let convertBusy = $state(false);
  async function convertLead() {
    const l = ctxLead;
    if (!l) return;
    convertBusy = true;
    try {
      const id = await convertLeadToClient(l.id);
      toast.success((l.name || 'Lead') + ' is now a client');
      if (id != null) setTimeout(() => openClient(id), 120);
    } catch (e) { toast.error(actionFailed('convert this lead', e)); }
    finally { convertBusy = false; }
  }
  async function setStage(k) {
    const l = ctxLead;
    if (!l || l.status === k) return;
    try {
      await setLeadStatus(l.id, k, k === 'lost' ? (l.lostReason || null) : null);
      toast.success('Stage · ' + (STAGE_META.find(s => s.k === k)?.label || k));
    } catch (e) { toast.error(actionFailed('move the lead to that stage', e)); }
  }
</script>

<!-- The email lane, declared once and rendered on both the client and the
     lead branch — the two record kinds that can have an address on file. It
     sits high in each: an unanswered email is news, and news outranks the
     ledger blocks under it. -->
{#snippet emailLane()}
  {#if ctxEmails.length > 0}
    <section class="ctx-block">
      <header class="ctxb-head">
        <span class="ctxb-title">Email <span class="dim">· {ctxEmails.length}</span></span>
        {#if ctxEmailUnread > 0}
          <span class="ctxb-num"><span class="ctxb-num-dot amber" aria-hidden="true"></span>{ctxEmailUnread} unread</span>
        {/if}
      </header>
      <ul class="led-list">
        {#each ctxEmails as e (e.id)}
          <li class="led">
            <button
              class="led-row"
              type="button"
              onclick={openEmailLane}
              title="Open the email lane · {e.subject || '(no subject)'}"
            >
              <span class="em-dot" class:unread={!e.read} aria-hidden="true"></span>
              <span class="led-main em-subject" class:strong={!e.read}>{e.subject || '(no subject)'}</span>
              <span class="em-when">{relativeDay(emailDay(e.receivedAt))}</span>
            </button>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
{/snippet}

<!-- ───────── Consent — declared once, rendered on ALL THREE branches ─────────
     Including the unmatched one, which is the whole point. A cold number that
     replied STOP has no client row and no lead row, so the toggle that used to
     live at the bottom of Reach could never render for them — the app knew,
     the server had stamped it on the thread, and every surface stayed silent.
     Only the CONTROL needs a record; the FACT does not. -->
{#snippet consentBlock()}
  {#if consent.blocked || consent.unreachable || consentRecord}
    <section class="ctx-block">
      <header class="ctxb-head">
        <span class="ctxb-title">Consent</span>
        {#if consent.blocked}
          <span class="ctxb-num"><span class="ctxb-num-dot" aria-hidden="true"></span>Blocked</span>
        {/if}
      </header>
      <div class="consent-read">
        <p class="cr-line" data-tone={consent.blocked ? 'red' : 'green'}>
          <span class="cr-dot" aria-hidden="true"></span>
          <span class="cr-text">
            {#if consent.blocked}
              {#if consent.keyword}They replied {consent.keyword}{:else if consent.source === 'crm'}Marked opted out{:else}They opted out{/if}{#if consent.at}{' · '}{gapLabel(Date.now() - consent.at)} ago{/if}
            {:else}
              OK to text
            {/if}
          </span>
        </p>
        {#if consent.blocked}
          <p class="cr-sub">{consentSentence(consent)}</p>
        {/if}
        {#if consent.degraded === 'crm'}
          <!-- THE DEGRADE PATH. functions/index.js flags the thread, fails to
               flag the CRM row, and texts the owner "thread flagged; CRM row
               NOT flagged - check the app". Until now there was no app screen
               that could show him what to check — and the un-flagged row is
               exactly the one a campaign audience will pick up again. -->
          <p class="cr-sub cr-warn">
            Their {consentKind || 'record'} is not flagged, so a campaign could still text them.
            Flag it with the control below.
          </p>
        {:else if consent.degraded === 'thread'}
          <p class="cr-sub cr-warn">They have since asked to resume, but the record still says opted out.</p>
        {/if}
        {#if consent.unreachable}
          <p class="cr-line" data-tone="amber">
            <span class="cr-dot" aria-hidden="true"></span>
            <span class="cr-text">Carrier refused this number{#if consent.unreachable.code}{' · '}{consent.unreachable.code}{/if}</span>
          </p>
          {#if consent.unreachable.why}<p class="cr-sub">{consent.unreachable.why}</p>{/if}
        {/if}
        {#if consentRecord}
          <!-- The one control, on the one field the server, the campaign
               audience and the chase queue all read — and it is ONE component
               now, so the rail, the client drill and the lead drill cannot
               write the field three different ways. It writes the provenance
               (when, and by hand) beside the flag. -->
          <OptOutChip record={consentRecord} kind={consentKind || 'client'} />
        {:else}
          <p class="cr-sub">No CRM record on this number, so there is nothing to toggle — the block is stamped on the conversation itself.</p>
        {/if}
      </div>
    </section>
  {/if}
{/snippet}

<!-- ───────── Campaigns — the edge that ran one way ─────────
     CampaignDrill reaches the client, the lead, the thread and the booked job.
     Nothing reached back. This is the return leg: every blast this NUMBER was
     on, what the roster says happened to their copy, and one tap to the
     campaign. Newest three; the rest are in History. -->
{#snippet campaignBlock()}
  {#if railCampaigns.length > 0}
    <section class="ctx-block">
      <header class="ctxb-head">
        <span class="ctxb-title">Campaigns <span class="dim">· {railCampaigns.length}</span></span>
      </header>
      <ul class="led-list">
        {#each railCampaigns.slice(0, 3) as c (c.id)}
          {@const replied = repliedCampaign?.id === c.id}
          <li class="led">
            <button class="led-row two" type="button" onclick={() => openCampaign(c.id)} title="Open this campaign">
              <span class="led-main">{c.name}</span>
              <span class="led-age">{c.sentMs ? gapLabel(Date.now() - c.sentMs) + ' ago' : ''}</span>
            </button>
            <div class="led-meta">
              <span class="pill" data-tone={campTone(c)} title={'Their copy of this campaign: ' + (c.meta.label || 'no outcome recorded')}>{c.meta.label || 'No outcome recorded'}</span>
              {#if replied}
                <!-- A REPLY AFTER A BLAST IS A RESULT — and the gap is what
                     makes it evidence rather than a coincidence. Twenty
                     minutes is the blast working; five weeks is a customer
                     who would have texted anyway. The conversation marks the
                     exact message (attributeThread); this is the glance, and
                     it lands on ONE campaign — the most recent send that
                     reached them — never on every blast in their history. -->
                <span class="pill" data-tone="cobalt" title={'The last thing they sent arrived after this campaign, and after no later one.'}>They replied · {gapLabel(lastInboundMs - c.sentMs)} after</span>
              {/if}
            </div>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
{/snippet}

<!-- TEXT, VISIBLY UNAVAILABLE — sitting under the number, beside the Call
     glyph that stays live. Not a disabled button: a disabled control invites
     a click and then explains nothing. This is a stated fact with a tone dot
     and the carrier's own reason, in the row where the operator decides which
     channel to use. ONE snippet, rendered by both the client and the lead
     phone row, so the two cannot end up saying different things about the
     same number. Renders nothing at all when the number is fine. -->
{#snippet textState()}
  {#if textDead}
    <span class="dd-flag" data-tone={consent.blocked ? 'red' : 'amber'} title={textDeadTitle}>
      <span class="dd-flag-dot" aria-hidden="true"></span>
      <span class="dd-flag-t">{textDeadLabel}</span>
    </span>
  {/if}
{/snippet}

<Panel span={12} class="pane pane-context">
  {#if activeThread}
    <header class="ctx-head">
      <span class="ctx-avatar" data-kind={activeThread.matchedKind || 'unknown'}>
        {initials(activeThread.matchedName || activeThread.phone)}
      </span>
      <div class="ctx-headline">
        <h3 class="ctx-name">{activeThread.matchedName || formatPhone(activeThread.phone) || 'Unknown'}</h3>
        {#if activeThread.phone}<a class="ctx-phone num" href={'tel:' + activeThread.phone}>{formatPhone(activeThread.phone)}</a>{/if}
        {#if ctxClient || ctxLead}
          <!-- One chip cluster, not a chip-per-line stack: kind + tags flow
               together and wrap as a group with even gaps. -->
          <span class="ctx-chips">
            {#if ctxClient}<span class="k k-c">Client</span>{/if}
            {#if ctxLead}<span class="k k-l">Lead · {ctxLead.status || 'new'}</span>{/if}
            {#each (Array.isArray(ctxClient?.tags) ? ctxClient.tags : []).slice(0, 3) as tag (tag)}
              <span class="k k-tag">{tag}</span>
            {/each}
          </span>
        {/if}
      </div>
    </header>

    {#if ctxClient}
      {@const c = ctxClient}
      <!-- Quick stats — segmented instrument strip, kpi-strip vocabulary.
           Every cell here is a figure the client drill also prints, one tap
           below on the "Full drill" button. Each one now comes from the same
           function the drill calls, and each one SAYS WHICH FIGURE IT IS:
           Collected is not Booked, and Cleans is not Jobs. The other reading
           is never hidden — it rides in the title, which is the only place
           the pair can be compared. -->
      <div class="ctx-stats">
        <div
          class="ctxs"
          title={'Money actually collected — done jobs, marked paid. This is the same figure their client record shows.'
            + (ledger.booked > collected ? ' Booked across every job, including scheduled, unpaid and cancelled: ' + money(ledger.booked) + '.' : '')}
        >
          <span class="ctxs-l">Collected</span>
          <span class="ctxs-v">{money(collected)}</span>
        </div>
        <div class="ctxs" class:warn={ctxUnpaid > 0}>
          <span class="ctxs-l">
            {#if ctxUnpaid > 0}<span class="ctxs-dot" aria-hidden="true"></span>{/if}Owed
          </span>
          <span class="ctxs-v">{money(ctxUnpaid)}</span>
        </div>
        <!-- WAS "Jobs · every job on the books". The drill's headline count,
             on the button directly under this one, was "N cleans" — done work
             only. Two counts, one word apart, and the rail's was always the
             larger. Same fix as the money above: the drill's meaning wins,
             the label changes to match it, and the total stays in the title. -->
        <div
          class="ctxs"
          title={`${jobNoun({ plural: true, cap: true })} completed for this client.`
            + (ledger.jobs > ledger.cleans
              ? ' On the books in total, including scheduled and cancelled: ' + ledger.jobs + '.'
              : '')}
        >
          <span class="ctxs-l">{jobNoun({ plural: true, cap: true })}</span>
          <span class="ctxs-v">{ledger.cleans}</span>
        </div>
      </div>

      <!-- Rhythm — the cadence they actually keep, whether they've slipped
           past it, and how long they have been a customer. A sentence, not a
           metric: this is a judgement the app is offering, so it carries a
           tone dot and no big number. -->
      {#if cadence}
        <p class="ctx-rhythm" data-tone={cadence.overdue ? 'amber' : 'muted'}>
          <span class="rh-dot" aria-hidden="true"></span>
          <span class="rh-text">
            {#if cadence.gap}Visits {everyLabel(cadence.gap)} · last {agoLabel(cadence.since)}
            {:else if cadence.last}First visit {agoLabel(cadence.since)}
            {:else}No visits yet{/if}{#if cadence.tenure}{' · '}{cadence.tenure}{/if}
          </span>
          {#if cadence.overdue}<span class="rh-flag">due a visit</span>{/if}
        </p>
      {/if}

      <!-- Money that ARRIVED. The operator chases an invoice in this thread
           for three weeks and the conversation never learns the payment
           landed — so "just paid it, thanks" sits above a rail still reading
           Owed. This is the other half of the sentence. -->
      {#if recentPayment}
        <p class="ctx-rhythm" data-tone="green">
          <span class="rh-dot" aria-hidden="true"></span>
          <!-- invoiceDue() is the GRAND (the figure the customer actually
               pays), not a remaining balance — the same expression the
               Outstanding block below uses, so the two can never disagree. -->
          <span class="rh-text">Paid {money(invoiceDue(recentPayment.inv))} · {gapLabel(Date.now() - recentPayment.paidAt)} ago</span>
          <button class="rh-open" type="button" onclick={() => openInvoice(recentPayment.inv.id)}>#{recentPayment.inv.id}</button>
        </p>
      {/if}

      <!-- Consent outranks the ledger when something is wrong with it: you
           cannot act on anything below until you know whether you may text
           this person at all. When it is simply fine it renders low, under
           Reach, where the toggle used to live. -->
      {#if consent.blocked || consent.unreachable}
        {@render consentBlock()}
      {/if}

      {@render emailLane()}

      <!-- Standing plans. A due row is itself the button; upcoming rows read
           as facts with the same booking escape hatch. -->
      {#if clientSeries.length > 0}
        <section class="ctx-block">
          <header class="ctxb-head">
            <span class="ctxb-title">Plan <span class="dim">· {clientSeries.length}</span></span>
            {#if dueSeriesForClient.length > 0}
              <span class="ctxb-num"><span class="ctxb-num-dot amber" aria-hidden="true"></span>{dueSeriesForClient.length} due</span>
            {/if}
          </header>
          <ul class="plan-list">
            {#each clientSeries as row (row.s.id)}
              {@const st = row.st}
              <!-- "due" here means the same thing the header badge counts:
                   nextDate has arrived. Due-soon rows stay quiet rows. -->
              {@const due = st.key === 'overdue' || st.key === 'due'}
              <li class="plan-row" class:due>
                <div class="pl-top">
                  <span class="pl-dot" data-tone={planTone(st)} aria-hidden="true"></span>
                  <span class="pl-svc">{row.s.service || 'Recurring'}</span>
                  <span class="pl-status">{st.label}</span>
                </div>
                <div class="pl-bot">
                  <span class="pl-meta">{freqLabel(row.s.frequency)}{row.s.total ? ' · ' + money(row.s.total) : ''}{row.s.cleaner ? ' · ' + row.s.cleaner : ''}</span>
                  {#if row.s.active}
                    <span class="pl-acts">
                      <button class="qa-btn primary" type="button" data-busy={acting === 'book:' + row.s.id} disabled={!!acting} onclick={() => inflight('book:' + row.s.id, () => bookRecur(row.s))} title="Create the next job from this plan">
                        <Icon name="calendar" size={11} /> Book
                      </button>
                      {#if due}
                        <button class="qa-btn" type="button" data-busy={acting === 'skip:' + row.s.id} disabled={!!acting} onclick={() => inflight('skip:' + row.s.id, () => skipRecur(row.s))} title="Skip this cycle — no job, plan moves on">Skip</button>
                      {/if}
                    </span>
                  {/if}
                </div>
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      <!-- Next/latest job with quick actions -->
      {#if ctxNextJob}
        {@const j = ctxNextJob}
        {@const isDone = isJobDone(j)}
        {@const isPaid = isJobPaid(j)}
        {@const future = (j.date || '') >= todayISO()}
        <section class="ctx-block">
          <header class="ctxb-head">
            <span class="ctxb-title">{future ? 'Next job' : 'Last job'}</span>
            <button class="ctxb-open" type="button" onclick={() => openJob(j.id)}>Open <Icon name="arrow-right" size={10} /></button>
          </header>
          <div class="job-mini" data-status={isDone ? 'done' : 'sched'}>
            <div class="jm-top">
              <div>
                <div class="jm-date num">{relativeDay(j.date)}{j.time ? ' · ' + fmtTime(j.time) : ''}</div>
                <div class="jm-svc">{j.service || 'Job'}{j.cleaner ? ' · ' + j.cleaner : ''}</div>
              </div>
              <div class="jm-amt">{money(j.total)}</div>
            </div>
            <div class="jm-pills">
              <span class="pill" data-tone={isDone ? 'green' : 'amber'}>{isDone ? 'Done' : 'Scheduled'}</span>
              {#if isPaid}<span class="pill" data-tone="green">Paid{j.payMethod ? ' · ' + payMethodLabel(j.payMethod) : ''}{j.cashCollector ? ' · ' + j.cashCollector : ''}</span>{/if}
            </div>
            {#if !isDone || !isPaid}
              <div class="jm-actions">
                {#if !isDone}
                  <button class="qa-btn primary" type="button" data-busy={acting === 'done:' + j.id} disabled={!!acting} onclick={() => inflight('done:' + j.id, () => inlineMarkDone(j.id))}>
                    <Icon name="check" size={11} /> Mark done
                  </button>
                {/if}
                {#if !isPaid}
                  <button class="qa-btn" type="button" data-busy={acting === 'jp:cash:' + j.id} disabled={!!acting} onclick={() => inflight('jp:cash:' + j.id, () => inlineMarkJobPaid(j.id, 'cash'))}>Cash</button>
                  <button class="qa-btn" type="button" data-busy={acting === 'jp:etransfer:' + j.id} disabled={!!acting} onclick={() => inflight('jp:etransfer:' + j.id, () => inlineMarkJobPaid(j.id, 'etransfer'))}>E-transfer</button>
                  <button class="qa-btn" type="button" data-busy={acting === 'jp:card:' + j.id} disabled={!!acting} onclick={() => inflight('jp:card:' + j.id, () => inlineMarkJobPaid(j.id, 'card'))}>Card</button>
                {/if}
              </div>
            {/if}
          </div>
        </section>
      {/if}

      <!-- Open quotes — money still on the table -->
      {#if openQuotes.length > 0}
        <section class="ctx-block">
          <header class="ctxb-head">
            <span class="ctxb-title">Open quotes <span class="dim">· {openQuotes.length}</span></span>
            <span class="ctxb-num">{money(openQuotesTotal)}</span>
          </header>
          <ul class="led-list">
            {#each openQuotes as q (`q-${q.id ?? q.num}`)}
              {@const qm = quoteMeta(q)}
              <li class="led">
                <button class="led-row" type="button" onclick={() => openQuote(q.id ?? q.num)} title="Open quote">
                  <span class="led-num num">#{q.num ?? q.id ?? '—'}</span>
                  <span class="led-main">{q.title || q.service || 'Quote'}</span>
                  <span class="led-amt">{money(quoteAmt(q))}</span>
                </button>
                <div class="led-meta">
                  <span class="pill" data-tone={qm.tone} title={qm.title}>{qm.label}</span>
                  <!-- The clock runs from the SEND, not from the day the
                       document was written — an unsent quote has no age worth
                       quoting, and the label already says so. -->
                  {#if qm.age}<span class="led-age">{qm.age}</span>{/if}
                </div>
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      <!-- Outstanding invoices -->
      {#if ctxUnpaidInvoices.length > 0}
        <section class="ctx-block">
          <header class="ctxb-head">
            <span class="ctxb-title">Outstanding</span>
            <span class="ctxb-num"><span class="ctxb-num-dot" aria-hidden="true"></span>{money(ctxUnpaid)}</span>
          </header>
          <ul class="led-list">
            {#each ctxUnpaidInvoices.slice(0, 3) as inv (`im-${inv.id}`)}
              <li class="led">
                <button class="led-row" type="button" onclick={() => openInvoice(inv.id)}>
                  <span class="led-num num">#{inv.id || '—'}</span>
                  <span class="led-main">{shortDate(inv.date)}</span>
                  <span class="led-amt">{money(invoiceDue(inv))}</span>
                </button>
                <div class="led-acts">
                  <button class="qa-btn" type="button" data-busy={acting === 'ip:etransfer:' + inv.id} disabled={!!acting} onclick={() => inflight('ip:etransfer:' + inv.id, () => inlineMarkInvoicePaid(inv.id, 'etransfer'))}>Mark paid · e-transfer</button>
                  <button class="qa-btn" type="button" data-busy={acting === 'ip:cash:' + inv.id} disabled={!!acting} onclick={() => inflight('ip:cash:' + inv.id, () => inlineMarkInvoicePaid(inv.id, 'cash'))}>Cash</button>
                  <button class="qa-btn" type="button" data-busy={acting === 'ip:card:' + inv.id} disabled={!!acting} onclick={() => inflight('ip:card:' + inv.id, () => inlineMarkInvoicePaid(inv.id, 'card'))}>Card</button>
                </div>
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      {@render campaignBlock()}

      <!-- Access + pets — what the crew needs before they pull up. Written
           to the permanent profile (addClientKnowledge dedupes), so anything
           saved here shows on every future job, not just this thread. -->
      <section class="ctx-block">
        <header class="ctxb-head">
          <span class="ctxb-title">Access &amp; pets</span>
          {#if !kAddOpen}
            <button class="ctxb-open" type="button" onclick={() => startKnowAdd('access')}>
              <Icon name="plus" size={10} /> Add note
            </button>
          {/if}
        </header>
        {#if knowAccess.length > 0 || knowPets.length > 0}
          <div class="know-wrap">
            {#each knowAccess as a (`ka-${a}`)}
              <span class="know" data-t="access">
                <span class="know-ic" aria-hidden="true"><Icon name="pin" size={10} /></span>
                <span class="know-v">{a}</span>
                <button class="know-x" type="button" aria-label="Remove access note" title="Remove from profile" onclick={() => removeKnow('access', a)}>
                  <Icon name="close" size={9} />
                </button>
              </span>
            {/each}
            {#each knowPets as p (`kp-${p}`)}
              <span class="know" data-t="pet">
                <span class="know-ic" aria-hidden="true"><Icon name="flag" size={10} /></span>
                <span class="know-v">{p}</span>
                <button class="know-x" type="button" aria-label="Remove pet note" title="Remove from profile" onclick={() => removeKnow('pets', p)}>
                  <Icon name="close" size={9} />
                </button>
              </span>
            {/each}
          </div>
        {:else if !kAddOpen}
          <p class="know-none">Nothing on file — save a gate code or a dog warning and every future job carries it.</p>
        {/if}
        {#if kAddOpen}
          <div class="know-add">
            <div class="ka-kinds">
              {#each [{ k: 'access', l: 'Access' }, { k: 'pets', l: 'Pet' }] as t (t.k)}
                <button class="ka-kind" class:active={kKind === t.k} type="button" onclick={() => kKind = t.k}>{t.l}</button>
              {/each}
            </div>
            <input
              class="ka-input"
              type="text"
              bind:value={kText}
              use:autofocus
              placeholder={kKind === 'pets' ? 'Two dogs, friendly' : 'Gate code 4482, side gate'}
              onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveKnow(); } if (e.key === 'Escape') { kAddOpen = false; } }}
            />
            <div class="qa-cta">
              <Button variant="ghost" size="sm" onclick={() => { kAddOpen = false; kText = ''; }}>{#snippet children()}Cancel{/snippet}</Button>
              <!-- Says why it is off. The empty field above is the only cue
                   it used to have, and an empty field reads as "nothing typed
                   yet", not as "this button is waiting on you". -->
              <Button variant="primary" size="sm" loading={kBusy} disabled={!kText.trim()}
                      title={kText.trim() ? 'Save this to the permanent profile' : 'Type the note first — there is nothing to save yet.'}
                      onclick={saveKnow}>
                {#snippet icon()}<Icon name="check" size={12} />{/snippet}
                {#snippet children()}Save to profile{/snippet}
              </Button>
            </div>
          </div>
        {/if}
      </section>

      <!-- Contact block — every channel, each with its own one-tap reach. -->
      <section class="ctx-block">
        <header class="ctxb-head">
          <span class="ctxb-title">Reach</span>
          <button class="ctxb-open" type="button" onclick={() => openClient(c.id)}>Open client <Icon name="arrow-right" size={10} /></button>
        </header>
        <!-- Each <dt> is a glyph, and Icon renders aria-hidden — so every term
             in this list used to have an empty accessible name and a screen
             reader read four bare values with no idea which was the phone and
             which was the address. The .sr-only word restores the label. -->
        <dl class="ctx-kv">
          <dt><Icon name="phone" size={11} /><span class="sr-only">Phone</span></dt>
          <dd>
            <span class="dd-row">
              <span class="dd-val num">{formatPhone(c.phone) || '—'}</span>
              {#if c.phone}
                <a class="reach" href={'tel:' + toE164(c.phone)} title={callTitle(c.name || 'client')} aria-label="Call"><Icon name="phone" size={11} /></a>
                <button class="reach" type="button" title="Copy number" aria-label="Copy number" onclick={() => copyText(formatPhone(c.phone), 'Number')}><Icon name="copy" size={11} /></button>
              {/if}
            </span>
            {#if c.phone}{@render textState()}{/if}
          </dd>
          <dt><Icon name="mail" size={11} /><span class="sr-only">Email</span></dt>
          <dd>
            <span class="dd-row">
              <span class="dd-val"><InlineEdit bind:value={c.email} onsave={(v) => updateClient(c.id, { email: v })} placeholder="add email" /></span>
              {#if c.email}
                <a class="reach" href={'mailto:' + c.email} title="Email {c.name || 'client'}" aria-label="Email"><Icon name="send" size={11} /></a>
              {/if}
            </span>
          </dd>
          <dt><Icon name="map-pin" size={11} /><span class="sr-only">Address</span></dt>
          <dd>
            <span class="dd-row">
              <span class="dd-val"><InlineEdit bind:value={c.address} onsave={(v) => updateClient(c.id, { address: v })} placeholder="add address" /></span>
              {#if c.address}
                <a class="reach" href={mapHref(c.address)} target="_blank" rel="noopener noreferrer" title="Open in maps" aria-label="Open in maps"><Icon name="external" size={11} /></a>
              {/if}
            </span>
          </dd>
          <dt><Icon name="jobs" size={11} /><span class="sr-only">Service</span></dt>
          <dd>
            <span class="dd-row">
              <span class="dd-val"><InlineEdit bind:value={c.service} onsave={(v) => updateClient(c.id, { service: v })} placeholder="add service" /></span>
            </span>
          </dd>
        </dl>
        <!-- The consent toggle used to hang here, alone, with no evidence
             around it: no keyword, no date, no source, and nothing at all on a
             thread with no CRM record. It now lives in the Consent block with
             the thread's own stamp beside it — one control, one field, one
             place, and it renders for the unmatched case too. -->
      </section>

      {#if !(consent.blocked || consent.unreachable)}
        {@render consentBlock()}
      {/if}

      <!-- Recent jobs (collapsed) -->
      {#if ctxAllJobs.length > 1}
        <section class="ctx-block">
          <header class="ctxb-head">
            <span class="ctxb-title">Recent jobs <span class="dim">· {ctxAllJobs.length}</span></span>
          </header>
          <ul class="ctx-rows">
            {#each ctxJobs as j, i (`j-${j.id ?? i}`)}
              {@const dn = isJobDone(j)}
              <li>
                <button class="ctx-row" type="button" onclick={() => openJob(j.id)}>
                  <span class="ctx-row-date num">{shortDate(j.date)}</span>
                  <span class="ctx-row-main">{j.service || 'Job'}</span>
                  <span class="row-mini-dot" data-tone={dn ? 'green' : 'amber'} aria-hidden="true"></span>
                  <span class="ctx-row-amt">{money(j.total)}</span>
                </button>
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      <!-- Action footer -->
      <footer class="ctx-foot">
        {#if !qaOpen}
          <Button variant="primary" size="sm" onclick={openQuickAdd}>
            {#snippet icon()}<Icon name="plus" size={12} />{/snippet}
            {#snippet children()}Schedule a job{/snippet}
          </Button>
          <!-- The other half of "start the next thing". Booking assumes the
               price is settled; most winter texts are asking what it costs,
               and that answer is a quote. -->
          <Button variant="secondary" size="sm" loading={quoteBusy} onclick={newQuote}>
            {#snippet icon()}<Icon name="quote" size={12} />{/snippet}
            {#snippet children()}Quote{/snippet}
          </Button>
          <Button variant="secondary" size="sm" onclick={() => openClient(c.id)}>
            {#snippet icon()}<Icon name="external" size={12} />{/snippet}
            {#snippet children()}Open client{/snippet}
          </Button>
        {:else}
          <div class="quickadd">
            <div class="qa-head">
              <span class="qa-title">Schedule job for {c.name || 'client'}</span>
              <button class="qa-close" type="button" onclick={() => qaOpen = false} aria-label="Close"><Icon name="close" size={12} /></button>
            </div>
            <div class="qa-grid">
              <label class="qa-field"><span>Date</span><input type="date" bind:value={qaDate} /></label>
              <label class="qa-field"><span>Time</span><input type="time" bind:value={qaTime} /></label>
              <label class="qa-field qa-full"><span>Service</span><input type="text" bind:value={qaService} placeholder={serviceTitleLabel()} /></label>
              <label class="qa-field qa-full"><span>Total</span><input type="number" inputmode="decimal" bind:value={qaTotal} placeholder="0" /></label>
            </div>
            <div class="qa-cta">
              <Button variant="ghost" size="sm" onclick={() => qaOpen = false}>{#snippet children()}Cancel{/snippet}</Button>
              <!-- Four fields, none of them marked required, and Save went
                   dark on exactly one of them. Name it: a person who cleared
                   the pre-filled date has no other way to find out which. -->
              <Button variant="primary" size="sm" loading={qaBusy} disabled={!qaDate}
                      title={qaDate ? 'Schedule this job' : 'A job needs a date — fill in Date and this turns on.'}
                      onclick={saveQuickAdd}>
                {#snippet icon()}<Icon name="check" size={12} />{/snippet}
                {#snippet children()}Save job{/snippet}
              </Button>
            </div>
          </div>
        {/if}
      </footer>

    {:else if ctxLead}
      {@const l = ctxLead}
      <!-- CUT: the "Stage" stat cell. The head chip one line up already reads
           "Lead · quoted", and the Stage block two inches down renders the same
           fact as five buttons with aria-pressed on the live one. Three
           statements of one word, and the big-number cell was the one that
           could not be acted on. What is left is the only thing the strip was
           telling you that nothing else did — how long this enquiry has been
           sitting — and it is a judgement, not a metric, so it takes the
           rhythm line the client branch uses rather than a display-face
           number. Same `agoLabel` the client's "last 3w ago" reads from. -->
      {#if l.createdAt}
        {@const waited = agoLabel(daysSince(typeof l.createdAt === 'string' ? l.createdAt.slice(0, 10) : l.createdAt))}
        {#if waited}
          <p class="ctx-rhythm" data-tone="muted">
            <span class="rh-dot" aria-hidden="true"></span>
            <span class="rh-text">Enquiry came in {waited}</span>
          </p>
        {/if}
      {/if}

      {#if consent.blocked || consent.unreachable}
        {@render consentBlock()}
      {/if}

      {@render emailLane()}

      <!-- Stage — the pipeline move, one tap, without opening the drill. -->
      <section class="ctx-block">
        <header class="ctxb-head">
          <span class="ctxb-title">Stage</span>
        </header>
        <div class="stage-row" role="group" aria-label="Lead stage">
          {#each STAGE_META as s (s.k)}
            <!-- The current stage was marked by a class and a coloured dot
                 only, so the one-tap pipeline mover read out as five identical
                 buttons with no state. aria-pressed says which one is on. -->
            <button
              class="stage-chip"
              class:active={(l.status || 'new') === s.k}
              data-tone={s.tone}
              type="button"
              aria-pressed={(l.status || 'new') === s.k}
              data-busy={acting === 'stage:' + s.k}
              disabled={!!acting}
              onclick={() => inflight('stage:' + s.k, () => setStage(s.k))}
              title="Move to {s.label}"
            >
              <span class="sc-dot" aria-hidden="true"></span>{s.label}
            </button>
          {/each}
        </div>
      </section>

      <section class="ctx-block">
        <header class="ctxb-head">
          <span class="ctxb-title">Reach</span>
          <button class="ctxb-open" type="button" onclick={() => openLead(l.id)}>Open lead <Icon name="arrow-right" size={10} /></button>
        </header>
        <dl class="ctx-kv">
          <dt><Icon name="client" size={11} /><span class="sr-only">Name</span></dt>
          <dd>
            <span class="dd-row">
              <span class="dd-val"><InlineEdit bind:value={l.name} onsave={(v) => updateLead(l.id, { name: v })} placeholder="add name" /></span>
            </span>
          </dd>
          <dt><Icon name="phone" size={11} /><span class="sr-only">Phone</span></dt>
          <dd>
            <span class="dd-row">
              <span class="dd-val num">{formatPhone(l.phone || activeThread.phone) || '—'}</span>
              {#if l.phone || activeThread.phone}
                <a class="reach" href={'tel:' + toE164(l.phone || activeThread.phone)} title={callTitle('lead')} aria-label="Call"><Icon name="phone" size={11} /></a>
                <button class="reach" type="button" title="Copy number" aria-label="Copy number" onclick={() => copyText(formatPhone(l.phone || activeThread.phone), 'Number')}><Icon name="copy" size={11} /></button>
              {/if}
            </span>
            {#if l.phone || activeThread.phone}{@render textState()}{/if}
          </dd>
          <dt><Icon name="mail" size={11} /><span class="sr-only">Email</span></dt>
          <dd>
            <span class="dd-row">
              <span class="dd-val"><InlineEdit bind:value={l.email} onsave={(v) => updateLead(l.id, { email: v })} placeholder="add email" /></span>
              {#if l.email}
                <a class="reach" href={'mailto:' + l.email} title="Email lead" aria-label="Email"><Icon name="send" size={11} /></a>
              {/if}
            </span>
          </dd>
          <!-- THE ROW THAT WAS NOT HERE. A lead's Reach block listed name,
               phone, email and service — every channel, and not the one fact
               you cannot price a driveway or a roofline without. `address` is
               a real field on the lead (LeadDrill edits it, the Leads board
               prints it, startNewQuote copies it into the quote); this rail
               was the one surface that could neither show nor set it, so a
               winter enquiry had to be priced from a screen the operator was
               not on. Identical geometry and identical write path to the
               client branch above, map link included. -->
          <dt><Icon name="map-pin" size={11} /><span class="sr-only">Address</span></dt>
          <dd>
            <span class="dd-row">
              <span class="dd-val"><InlineEdit bind:value={l.address} onsave={(v) => updateLead(l.id, { address: v })} placeholder="add address" /></span>
              {#if l.address}
                <a class="reach" href={mapHref(l.address)} target="_blank" rel="noopener noreferrer" title="Open in maps" aria-label="Open in maps"><Icon name="external" size={11} /></a>
              {/if}
            </span>
          </dd>
          <dt><Icon name="jobs" size={11} /><span class="sr-only">Service</span></dt>
          <dd>
            <span class="dd-row">
              <span class="dd-val"><InlineEdit bind:value={l.service} onsave={(v) => updateLead(l.id, { service: v })} placeholder="add service" /></span>
            </span>
          </dd>
          {#if l.notes}<dt><Icon name="edit" size={11} /><span class="sr-only">Notes</span></dt><dd class="dd-notes">{l.notes}</dd>{/if}
        </dl>
        <!-- The lead's consent toggle moved into the Consent block below,
             beside the thread's own STOP stamp. Leads are blastable (quote
             follow-ups), so their opt-out was always visible here — what it
             never had was the evidence, or the disagreement warning. -->
      </section>

      {@render campaignBlock()}

      {#if !(consent.blocked || consent.unreachable)}
        {@render consentBlock()}
      {/if}

      <footer class="ctx-foot">
        <Button variant="primary" size="sm" loading={convertBusy} onclick={convertLead}>
          {#snippet icon()}<Icon name="check" size={12} />{/snippet}
          {#snippet children()}Convert to client{/snippet}
        </Button>
        <!-- Quoting a lead is the ordinary next move — it is what moves them
             to the "quoted" stage. Same createQuote call LeadDrill makes. -->
        <Button variant="secondary" size="sm" loading={quoteBusy} onclick={newQuote}>
          {#snippet icon()}<Icon name="quote" size={12} />{/snippet}
          {#snippet children()}Quote{/snippet}
        </Button>
        <Button variant="secondary" size="sm" onclick={() => openLead(l.id)}>
          {#snippet icon()}<Icon name="external" size={12} />{/snippet}
          {#snippet children()}Open lead{/snippet}
        </Button>
      </footer>
    {:else}
      <!-- ═══ THE DEAD END THIS SCOPE WAS OPENED FOR ═══
           An unmatched number that replied STOP. No client row, no lead row —
           so the consent toggle, which rendered only inside a client or lead
           branch, could not exist, and this pane showed "New contact · save
           them here" while the composer sat live over a number the server had
           already flagged. The block below reads the THREAD, which is where
           the server stamped it, so a cold list's opt-outs are visible for the
           first time. Above the onboarding pitch, because you should not be
           invited to add someone to the CRM without knowing they just asked to
           be left alone. -->
      {#if consent.blocked || consent.unreachable}
        {@render consentBlock()}
      {/if}
      {@render campaignBlock()}
      {#if !onboardOpen}
        <div class="ctx-empty">
          <div class="ctxe-icon" aria-hidden="true"><Icon name="messages" size={24} /></div>
          <p class="ctxe-title">New contact</p>
          <p class="dim">This number isn't in your CRM yet. Save them right here — the thread stays open.</p>
          {#if activeThread.phone}
            <div class="ctxe-actions">
              <Button variant="primary" size="sm" onclick={() => startOnboard('client')}>
                {#snippet icon()}<Icon name="plus" size={12} />{/snippet}
                {#snippet children()}Save as client{/snippet}
              </Button>
              <Button variant="secondary" size="sm" onclick={() => startOnboard('lead')}>
                {#snippet icon()}<Icon name="plus" size={12} />{/snippet}
                {#snippet children()}Save as lead{/snippet}
              </Button>
            </div>
          {/if}
        </div>
      {:else}
        <!-- Inline onboarding form -->
        <section class="onboard">
          <header class="onb-head">
            <div class="onb-title">
              <span class="onb-eyebrow">New {onboardKind}</span>
              <strong>{activeThread.phone ? formatPhone(activeThread.phone) : ''}</strong>
            </div>
            <button class="qa-close" type="button" onclick={cancelOnboard} aria-label="Cancel"><Icon name="close" size={12} /></button>
          </header>
          <div class="onb-kind-toggle">
            {#each [{ k: 'client', l: 'Client', i: 'client' }, { k: 'lead', l: 'Lead', i: 'leads' }] as t (t.k)}
              <button class="onb-kind-btn" class:active={onboardKind === t.k} onclick={() => onboardKind = t.k} type="button">
                <Icon name={t.i} size={12} /> {t.l}
              </button>
            {/each}
          </div>
          <label class="qa-field qa-full">
            <span>Name</span>
            <input type="text" bind:value={onboardName} placeholder="First Last" use:autofocus />
          </label>
          <label class="qa-field qa-full">
            <span>Address</span>
            <input type="text" bind:value={onboardAddress} placeholder={`123 Main St, ${city()}`} />
          </label>
          <label class="qa-field qa-full">
            <span>Service interested in</span>
            <input type="text" bind:value={onboardService} placeholder={serviceTitleLabel()} />
          </label>
          {#if onboardKind === 'client'}
            <label class="onb-welcome">
              <input type="checkbox" bind:checked={onboardSendWelcome} />
              <span>Pre-fill welcome SMS in composer</span>
            </label>
          {/if}
          <div class="qa-cta">
            <Button variant="ghost" size="sm" onclick={cancelOnboard}>{#snippet children()}Cancel{/snippet}</Button>
            <Button variant="primary" size="sm" loading={onboardBusy} onclick={saveOnboard}>
              {#snippet icon()}<Icon name="check" size={12} />{/snippet}
              {#snippet children()}Save {onboardKind}{/snippet}
            </Button>
          </div>
        </section>
      {/if}
    {/if}
  {:else}
    <div class="ctx-empty">
      <div class="ctxe-icon" aria-hidden="true"><Icon name="messages" size={24} /></div>
      <p class="ctxe-title">No conversation selected</p>
      <p class="dim">Pick one from the list to see details.</p>
    </div>
  {/if}
</Panel>

<CashCollectorPicker
  bind:open={ccpOpen}
  suggested={ccpSuggested}
  amount={ccpAmount}
  clientName={ccpClientName}
  onpick={ccpResolve}
  oncancel={() => { ccpPending = null; }}
/>

<style>
  /* Panel plumbing — the rail fills its track and scrolls as one column. */
  :global(.pane-context) { height: 100%; padding: var(--s-4) !important; }
  :global(.pane-context .panel-body) {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    gap: var(--s-3);
  }

  /* ───────── Identity head ───────── */
  .ctx-head {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  .ctx-avatar {
    width: 46px; height: 46px;
    border-radius: var(--r-md);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-weight: 600;
    font-size: var(--t-base);
    flex-shrink: 0;
    --kind: var(--ink-3);
    color: var(--kind);
    background: color-mix(in srgb, var(--kind) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--kind) 28%, transparent);
  }
  .ctx-avatar[data-kind="client"]  { --kind: var(--cwc-cobalt-2); }
  .ctx-avatar[data-kind="lead"]    { --kind: var(--amber); }
  .ctx-avatar[data-kind="unknown"] { --kind: var(--ink-2); }
  .ctx-headline { min-width: 0; display: flex; flex-direction: column; gap: 2px; align-items: flex-start; }
  /* Kind + tag chips as ONE wrapping cluster (they used to stack one per
     line down the headline column — orphan chips hugging nothing). */
  /* Boxless marks need real air between them or two dot+label units read as
     one phrase. 10px, matching the conversation header's own mark cluster. */
  .ctx-chips { display: inline-flex; flex-wrap: wrap; gap: 10px; max-width: 100%; margin-top: 3px; }
  .ctx-name {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
    margin: 0;
  }
  .ctx-phone {
    font-size: var(--t-xs);
    color: var(--ink-2);
    text-decoration: none;
  }
  .ctx-phone:hover { color: var(--cwc-cobalt-2); }

  /* Identity marks. ONE deck-wide rule decides the shape of a chip:
       a READ is a semantic dot + an ink label, no box (`.pill` here, `.brain`
         in the thread list, `.cv-mark` in the conversation header);
       a CONTROL is a hairline outline (`.qa-btn`, `.stage-chip`, `.ka-kind`).
     These are reads. They used to wear the outline, which meant "client"
     rendered as a boxed chip in this rail and as a bare dot+word in the
     conversation header two inches to the left — the same fact, twice, in two
     languages. Identical geometry to `.pill` now, on purpose. */
  .k {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-label);
    font-weight: 500;
    letter-spacing: 0;
    color: var(--ink-2);
    white-space: nowrap;
    --tone: var(--ink-3);
  }
  .k::before {
    content: '';
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--tone);
    flex: none;
  }
  .k-c   { --tone: var(--cwc-cobalt-2); }
  .k-l   { --tone: var(--amber); text-transform: capitalize; }
  .k-tag { color: var(--ink-2); }

  /* ───────── Stats strip — open 3-up row, hairline column rules only.
     No box: the Panel is the box. ───────── */
  .ctx-stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
  }
  .ctx-stats:has(> :nth-child(2):last-child) { grid-template-columns: 1fr 1fr; }
  .ctxs {
    min-width: 0;
    padding: var(--s-2) var(--s-3);
    border-left: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .ctxs:first-child { border-left: none; padding-left: 2px; }
  .ctxs-l {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-label);
    font-weight: 500;
    letter-spacing: 0;
    color: var(--ink-3);
    white-space: nowrap;
  }
  /* Money owed is normal business, not an error — the figure stays ink and
     the red lives in a dot on the label. */
  .ctxs-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--red);
    flex: none;
  }
  .ctxs-v {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* `.ctxs-v.cap` went with the lead branch's Stage cell — it existed only to
     capitalize that one data-driven word, and the stat strip is now money and
     counts on the client branch, nothing else. */

  /* ───────── Rhythm line — a sentence about their cadence. Sits directly
     under the stats with no rule of its own; the tone lives in one dot. */
  .ctx-rhythm {
    margin: 0;
    padding: 0 2px;
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    --tone: var(--ink-3);
  }
  .ctx-rhythm[data-tone="amber"] { --tone: var(--amber); }
  .rh-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--tone); flex: none; }
  .rh-text {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ctx-rhythm[data-tone="green"] { --tone: var(--green); }
  /* The dot carries the tone; the phrase stays ink so an overdue client
     never reads like an error state. */
  .rh-flag {
    flex: none;
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-2);
    white-space: nowrap;
  }
  /* The invoice behind a payment that just landed — the rhythm line's one
     escape hatch, in the .ctxb-open register so it is not a new control. */
  .rh-open {
    appearance: none;
    flex: none;
    background: transparent;
    border: none;
    padding: 2px 0;
    font: inherit;
    font-family: var(--font-mono);
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out);
  }
  .rh-open:hover { color: var(--cwc-cobalt-2); }
  .rh-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-sm); }

  /* ───────── Consent read ─────────
     A STATE, not a warning box. The block header already carries "Blocked" as
     the group's number; down here it is one tone dot, one ink line, and the
     sentences that say what it stops and what still works. No fill, no border,
     no uppercase — the same open-block grammar as every other group. */
  .consent-read {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 0 2px;
    min-width: 0;
  }
  .cr-line {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    --tone: var(--ink-3);
  }
  .cr-line[data-tone="red"]   { --tone: var(--red); }
  .cr-line[data-tone="green"] { --tone: var(--green); }
  .cr-line[data-tone="amber"] { --tone: var(--amber); }
  .cr-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--tone); flex: none; }
  .cr-text {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cr-sub {
    margin: 0;
    font-size: var(--t-label);
    font-weight: 500;
    line-height: 1.45;
    color: var(--ink-3);
  }
  /* The thread/record disagreement — the thing the owner is texted to check.
     Ink, not a second colour: the dot above already carries the judgement. */
  .cr-warn { color: var(--ink-2); }
  .consent-read .qa-btn { align-self: flex-start; }

  /* ───────── Blocks ───────── */
  .ctx-block {
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
  }
  /* Every group opens with a hairline-ruled header: sentence-case label left,
     the group's number or its escape hatch right. That rule is the only
     structure the rail needs — no boxes around the content beneath it. */
  .ctxb-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-2);
    padding-bottom: 6px;
    border-bottom: 1px solid var(--line);
  }
  .ctxb-title {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0;
    color: var(--ink-2);
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    white-space: nowrap;
  }
  .ctxb-open {
    appearance: none;
    background: transparent;
    border: none;
    color: var(--ink-3);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    letter-spacing: 0;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 0;
    white-space: nowrap;
    transition: color var(--d-fast) var(--ease-out);
  }
  .ctxb-open:hover { color: var(--cwc-cobalt-2); }
  /* Group aggregate — ink figure, semantic colour only as a dot beside it. */
  .ctxb-num {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .ctxb-num-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--red);
    flex: none;
  }
  .ctxb-num-dot.amber { background: var(--amber); }
  .dim { color: var(--ink-3); font-weight: 500; }

  /* Open dl under the section label — no box-in-box. */
  .ctx-kv {
    display: grid;
    grid-template-columns: 20px minmax(0, 1fr);
    gap: 6px var(--s-2);
    align-items: center;
    margin: 0;
    padding: 0 2px;
  }
  .ctx-kv dt {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ink-3);
    font-size: var(--t-xs);
    font-weight: 600;
  }
  .ctx-kv dd {
    margin: 0;
    min-width: 0;
    font-size: var(--t-sm);
    color: var(--ink-1);
    overflow: hidden;
    text-overflow: ellipsis;
    /* The ellipsis was declared but never fired (values wrapped to 3 lines
       instead) — contact atoms truncate on one line; the drill has the rest. */
    white-space: nowrap;
  }
  /* Value + its reach actions on one rail: the value yields, the buttons
     never move. */
  .dd-row { display: flex; align-items: center; gap: 4px; min-width: 0; }
  .dd-val { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* The channel verdict, under the number it is about. A stated fact — no
     fill, no border, no hover, nothing to click — so it cannot be mistaken
     for the live Call glyph sitting on the line above it. */
  .dd-flag {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    margin-top: 3px;
    --tone: var(--ink-3);
  }
  .dd-flag[data-tone="red"]   { --tone: var(--red); }
  .dd-flag[data-tone="amber"] { --tone: var(--amber); }
  .dd-flag-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--tone); flex: none; }
  .dd-flag-t {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* Notes are prose — they wrap; only the contact atoms truncate. */
  .ctx-kv dd.dd-notes { white-space: normal; overflow: visible; text-overflow: clip; }

  /* Reach affordances — quiet square ghosts that only colour on hover, so a
     row of them reads as one instrument cluster, not three buttons. */
  .reach {
    appearance: none;
    flex: none;
    width: 24px; height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    color: var(--ink-3);
    cursor: pointer;
    text-decoration: none;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .reach:hover {
    color: var(--cwc-cobalt-2);
    background: rgba(255,255,255,0.05);
    border-color: var(--line);
  }

  /* ───────── Standing plans ─────────
     Two lines so a 290px rail never wraps mid-phrase: what + when on top,
     terms + the actions underneath. A due plan carries a cobalt leading
     rail — the same "this one wants you" signal the rest of the app uses. */
  .plan-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .plan-row {
    padding: var(--s-2) 2px var(--s-2) 2px;
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
  }
  .plan-row + .plan-row { border-top: 1px solid var(--line); }
  /* A plan that is due carries its dot (.pl-dot); no cobalt edge as well. */
  .pl-top { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .pl-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-3);
    flex: none;
  }
  .pl-dot[data-tone="red"]   { background: var(--red); }
  .pl-dot[data-tone="amber"] { background: var(--amber); }
  .pl-dot[data-tone="green"] { background: var(--green); }
  .pl-svc {
    flex: 1;
    min-width: 0;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Status is a phrase, not a warning colour — the dot beside it already
     says overdue/due/upcoming. A due row also gains weight, not hue. */
  .pl-status {
    flex: none;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .plan-row.due .pl-status { color: var(--ink-1); font-weight: 600; }
  .pl-bot { display: flex; align-items: center; justify-content: space-between; gap: var(--s-2); min-width: 0; }
  .pl-meta {
    min-width: 0;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pl-acts { display: flex; gap: 4px; flex: none; }

  /* ───────── Next / last job ─────────
     Not a card — an open block under its section rule. State is a dot, the
     amount is an ink figure, and the actions share the rail's one control. */
  .job-mini {
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    padding: 2px 2px 0;
  }
  .jm-top { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--s-3); min-width: 0; }
  .jm-top > div:first-child { min-width: 0; }
  .jm-date { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; white-space: nowrap; }
  .jm-svc {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    margin-top: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .jm-amt {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    flex-shrink: 0;
    white-space: nowrap;
  }
  .jm-pills { display: flex; gap: var(--s-3); flex-wrap: wrap; }
  /* Status reads as a dot + a sentence-case word. No filled capsules. */
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-label);
    font-weight: 500;
    letter-spacing: 0;
    color: var(--ink-2);
    /* "Paid · etransfer · Duk" is one unit, never a two-line one. */
    white-space: nowrap;
    --tone: var(--ink-3);
  }
  .pill::before {
    content: '';
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--tone);
    flex: none;
  }
  .pill[data-tone="green"]  { --tone: var(--green); }
  .pill[data-tone="amber"]  { --tone: var(--amber); }
  .pill[data-tone="red"]    { --tone: var(--red); }
  .pill[data-tone="cobalt"] { --tone: var(--cwc-cobalt); }
  .jm-actions { display: flex; gap: 4px; flex-wrap: wrap; }

  /* The rail's one control shape — matches the composer chips exactly. */
  .qa-btn {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    padding: 5px 10px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .qa-btn:hover { background: rgba(255,255,255,0.05); border-color: var(--line-2); color: var(--ink-0); }
  .qa-btn.primary { color: var(--cwc-cobalt-2); border-color: var(--accent-edge); font-weight: 600; }
  .qa-btn.primary:hover { background: var(--accent-fill); border-color: var(--accent); color: var(--cwc-cobalt-2); }

  /* ───────── Money ledgers — quotes + invoices share one shape ─────────
     A hairline-separated ledger, not a stack of tinted cards. */
  .led-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
  }
  .led {
    padding: var(--s-2) 2px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .led + .led { border-top: 1px solid var(--line); }
  .led-row {
    appearance: none;
    background: transparent;
    border: none;
    padding: 0;
    font: inherit;
    color: inherit;
    cursor: pointer;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: var(--s-2);
    align-items: baseline;
    text-align: left;
    min-width: 0;
  }
  /* A two-column ledger row — no leading number to hang a column on. The
     campaign rows use it: name takes the slack, age parks on the right. */
  .led-row.two { grid-template-columns: minmax(0, 1fr) auto; }
  .led-num { font-size: var(--t-label); font-weight: 500; color: var(--ink-2); white-space: nowrap; }
  .led-main {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .led-amt {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .led-acts { display: flex; gap: 4px; flex-wrap: wrap; }

  /* Email rows ride the same ledger shape as quotes and invoices — the third
     channel this person reaches you on, in the vocabulary the other two
     already use. The unread mark holds its column at all times so a row
     turning read shifts nothing. */
  .em-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: transparent;
    flex: none;
    align-self: center;
  }
  .em-dot.unread { background: var(--cwc-cobalt); }
  .em-subject { color: var(--ink-2); }
  .em-subject.strong { color: var(--ink-0); font-weight: 600; }
  .em-when {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .led-meta { display: flex; align-items: center; gap: var(--s-3); flex-wrap: wrap; }
  .led-age { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); white-space: nowrap; }

  /* ───────── Access + pets ─────────
     Outlined chips with a semantic dot-equivalent (the leading glyph takes
     the tone). Each carries its own remove, revealed on hover/focus so the
     resting state stays a clean list of facts. */
  .know-wrap { display: flex; flex-wrap: wrap; gap: 5px; padding: 0 2px; }
  .know {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 100%;
    padding: 3px 4px 3px 8px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-1);
    --tone: var(--ink-3);
  }
  .know[data-t="access"] { --tone: var(--cwc-cobalt-2); }
  .know[data-t="pet"]    { --tone: var(--amber); }
  /* Only the leading glyph carries the tone — the remove × stays neutral so
     the chip never reads as two competing colours. */
  .know-ic { display: inline-flex; flex: none; color: var(--tone); }
  .know-v { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .know-x {
    appearance: none;
    flex: none;
    width: 18px; height: 18px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    border-radius: var(--r-sm);
    color: var(--ink-3);
    cursor: pointer;
    opacity: 0;
    transition: opacity var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .know:hover .know-x,
  .know-x:focus-visible { opacity: 1; }
  .know-x:hover { color: var(--red); }
  @media (hover: none), (any-pointer: coarse) {
    .know-x { opacity: 0.5; }
  }
  .know-none { margin: 0; padding: 0 2px; font-size: var(--t-label); font-weight: 500; color: var(--ink-3); line-height: 1.5; }

  .know-add { display: flex; flex-direction: column; gap: 6px; padding: 0 2px; }
  .ka-kinds { display: flex; gap: 4px; }
  .ka-kind {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-3);
    font: inherit; font-size: var(--t-label); font-weight: 500;
    padding: 4px 10px;
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .ka-kind:hover { color: var(--ink-1); border-color: var(--line-2); }
  .ka-kind.active { color: var(--cwc-cobalt-2); border-color: var(--accent-edge); font-weight: 600; }
  .ka-input {
    background: var(--bg-0);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-sm);
    padding: 8px 10px;
    min-width: 0;
    transition: border-color var(--d-fast) var(--ease-out), box-shadow var(--d-fast) var(--ease-out);
  }
  .ka-input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-fill); }
  /* A bare `outline: none` used to live in the block above. Same specificity
     as app.css's `input:focus-visible`, later in the cascade, so it won and
     the cobalt ring never drew — on the field where the crew types the gate
     code. The glow it left behind is a :focus glow, i.e. it also fires on a
     mouse click, so the field looked identical however you got there.
     Inset offset, not the app's outward 2px: the rail's panel-body is
     `overflow-y: auto`, and an outward ring on a full-width input is clipped
     flat on both sides by that scroller. */
  .ka-input:focus:not(:focus-visible) { outline: none; }
  .ka-input:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -1px; }

  /* ───────── Lead stage switch ─────────
     Five chips on one wrapping rail. The active one takes the stage tone as
     a dot plus ink weight — never a filled capsule. */
  .stage-row { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 2px; }
  .stage-chip {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-3);
    font: inherit; font-size: var(--t-label); font-weight: 500;
    padding: 4px 9px;
    cursor: pointer;
    white-space: nowrap;
    --tone: var(--ink-3);
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .stage-chip[data-tone="indigo"] { --tone: var(--cwc-cobalt-2); }
  .stage-chip[data-tone="violet"] { --tone: var(--violet); }
  .stage-chip[data-tone="amber"]  { --tone: var(--amber); }
  .stage-chip[data-tone="green"]  { --tone: var(--green); }
  .stage-chip[data-tone="red"]    { --tone: var(--red); }
  .sc-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-3);
    flex: none;
    transition: background var(--d-fast) var(--ease-out);
  }
  .stage-chip:hover { color: var(--ink-1); border-color: var(--line-2); background: rgba(255,255,255,0.04); }
  .stage-chip.active { color: var(--ink-0); font-weight: 600; border-color: var(--line-2); }
  .stage-chip.active .sc-dot { background: var(--tone); }

  /* ───────── Recent job rows ───────── */
  .ctx-rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .ctx-row {
    appearance: none;
    width: 100%;
    background: transparent;
    border: none;
    border-radius: var(--r-sm);
    padding: 6px var(--s-2);
    font: inherit;
    color: inherit;
    cursor: pointer;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto;
    gap: var(--s-2);
    align-items: center;
    text-align: left;
    transition: background var(--d-fast) var(--ease-out);
  }
  .ctx-row:hover { background: rgba(255,255,255,0.04); }
  .ctx-row-date { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; white-space: nowrap; }
  .ctx-row-main {
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .row-mini-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--amber); flex: none; }
  .row-mini-dot[data-tone="green"] { background: var(--green); }
  .ctx-row-amt {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }

  /* ───────── Footer / quick-add ───────── */
  .ctx-foot {
    margin-top: auto;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    display: flex;
    gap: var(--s-2);
    flex-wrap: wrap;
  }
  .quickadd { display: flex; flex-direction: column; gap: var(--s-2); width: 100%; }
  .qa-head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-2); }
  .qa-title { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  /* In-pane tool — the deck's middle icon-button size (24 / 28 / 32). */
  .qa-close {
    appearance: none;
    width: 28px; height: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    border-radius: var(--r-md);
    color: var(--ink-3);
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .qa-close:hover { color: var(--ink-0); background: rgba(255,255,255,0.05); }
  .qa-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--s-2);
  }
  .qa-field { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .qa-field.qa-full { grid-column: 1 / -1; }
  .qa-field span {
    font-size: var(--t-label);
    font-weight: 500;
    letter-spacing: 0;
    color: var(--ink-3);
  }
  .qa-field input {
    background: var(--bg-0);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-sm);
    padding: 8px 10px;
    min-width: 0;
    color-scheme: dark;
    transition: border-color var(--d-fast) var(--ease-out), box-shadow var(--d-fast) var(--ease-out);
  }
  .qa-field input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-fill); }
  /* Same fix as .ka-input above, same reason: the `outline: none` that used
     to sit in this block deleted the keyboard ring on the four fields of the
     quick-add job form — date, time, service, total — which is a form people
     tab straight through. Inset, because the rail body scrolls. */
  .qa-field input:focus:not(:focus-visible) { outline: none; }
  .qa-field input:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -1px; }
  .qa-cta { display: flex; justify-content: flex-end; gap: var(--s-2); }

  /* ───────── Onboard ───────── */
  .onboard { display: flex; flex-direction: column; gap: var(--s-2); }
  .onb-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--s-2); }
  .onb-title { display: flex; flex-direction: column; gap: 2px; }
  .onb-eyebrow {
    font-size: var(--t-label);
    font-weight: 500;
    letter-spacing: 0;
    color: var(--ink-3);
    text-transform: capitalize;
  }
  /* <strong> inherits the browser's 700 and nothing in app.css resets it —
     the deck's ceiling is 650. */
  .onb-title strong { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); font-family: var(--font-mono); }
  /* Kind switch — the same text-tab vocabulary as the folder bar. */
  .onb-kind-toggle {
    display: flex;
    gap: var(--s-1);
    box-shadow: inset 0 -1px 0 var(--line);
  }
  .onb-kind-btn {
    appearance: none;
    position: relative;
    background: transparent;
    border: none;
    border-radius: 0;
    color: var(--ink-3);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    padding: 5px 9px 7px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
    transition: color var(--d-fast) var(--ease-out);
  }
  .onb-kind-btn::after {
    content: '';
    position: absolute;
    left: 4px; right: 4px; bottom: 0;
    height: 2px;
    border-radius: 2px 2px 0 0;
    background: transparent;
    transition: background var(--d-fast) var(--ease-out);
  }
  .onb-kind-btn:hover { color: var(--ink-1); }
  .onb-kind-btn.active { color: var(--ink-0); font-weight: 600; }
  .onb-kind-btn.active::after { background: var(--cwc-cobalt); }
  .onb-welcome {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    font-size: var(--t-xs);
    color: var(--ink-1);
    cursor: pointer;
  }
  .onb-welcome input { accent-color: var(--accent); }

  /* ───────── Empty ───────── */
  .ctx-empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--s-2);
    text-align: center;
    padding: var(--s-7) var(--s-3);
    color: var(--ink-2);
  }
  .ctxe-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ink-3);
    opacity: 0.65;
  }
  /* PANE empty — the deck's shared middle step: 24px glyph · 16px/600 title ·
     12.5px/500 ink-3 body, clamped and led. Matches `.cv-none` exactly. */
  .ctxe-title { font-size: var(--t-md); font-weight: 600; color: var(--ink-0); margin: 0; }
  .ctx-empty .dim { font-size: var(--t-sm); font-weight: 500; line-height: 1.5; max-width: 240px; margin: 0; }
  .ctxe-actions { display: flex; gap: var(--s-2); flex-wrap: wrap; justify-content: center; margin-top: var(--s-2); }

  .mono { font-family: var(--font-mono); }

  /* ═══ THE PRESS ═══════════════════════════════════════════════════════
     This file shipped with ZERO :active rules. Every one of its inline write
     actions — mark done, mark paid, book the recurring visit, move the lead
     stage, turn campaigns off — is a control whose only press feedback was
     app.css's global `opacity: 0.85`, and whose only completion feedback is a
     toast that arrives after a Firestore round trip. On a phone in a driveway
     that is a button you press and nothing happens to, for as long as the
     signal takes. A rail full of those is what teaches an operator to press
     twice.
     The fix is the app's own grammar, applied here for the first time: the
     fill steps UP on contact (transition-duration: 0s, so it paints in the
     same frame as the touch, not eased in over --d-fast) and eases back out
     through each control's resting transition on release. Nothing moves —
     no transform, no scale — because a label rastered at a fractional scale
     is the thing that makes a web app feel like a web app.
     .led-row is in this list specifically: it is the shape used by the email
     lane, the campaign lane, open quotes and outstanding invoices — four of
     the most-tapped rows in the rail — and it is NOT in app.css's touch-dip
     selector list (.row/.invoice-row/.ctx-row/.audit-row/.insight-btn), so
     it was the one clickable row here with no response in any state. */
  .qa-btn, .stage-chip, .ka-kind, .ctxb-open, .rh-open,
  .onb-kind-btn, .led-row, .reach, .know-x {
    transition: background-color var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out);
  }
  .qa-btn:not(:disabled):active,
  .stage-chip:not(:disabled):active,
  .ka-kind:not(:disabled):active,
  .ctxb-open:active,
  .rh-open:active,
  .onb-kind-btn:active,
  .led-row:active,
  .ctx-row:active,
  .reach:active,
  .know-x:active {
    transition-duration: 0s;
    background-color: rgba(255,255,255,0.09);
    color: var(--ink-0);
  }
  /* A <label> is not a button and is not in app.css's :active opacity list,
     so tapping the words "Date" / "Time" / "Service" / "Total" — which DOES
     focus the field, that is what a label is for — acknowledged nothing at
     all. Same for the pre-fill welcome row on the onboard card. */
  .qa-field:active > span,
  .onb-welcome:active { color: var(--ink-0); transition-duration: 0s; }

  /* ═══ THE WRITE IN FLIGHT ═════════════════════════════════════════════
     Paired with `acting` / inflight() in the script. The button you pressed
     KEEPS its pressed fill and takes an accent edge until the write lands —
     the press is visibly still happening rather than having sprung back to
     rest with nothing to show for it. Every other write control in the rail
     is disabled meanwhile, and the [data-busy] override on :disabled is what
     stops the one you actually pressed from dimming out with them: the row
     reads "this one is going, the rest are held", which is the truth.
     No spinner and no label swap on purpose — these are 11px labels in a
     44px pill, and swapping the text reflows the row under the thumb that
     just pressed it. */
  .qa-btn:disabled, .stage-chip:disabled { opacity: 0.4; cursor: default; }
  .qa-btn[data-busy="true"], .stage-chip[data-busy="true"] {
    opacity: 1;
    cursor: progress;
    background-color: rgba(255,255,255,0.09);
    border-color: var(--accent-edge);
    color: var(--ink-0);
  }

  /* THE BREAKPOINT WAS THE WRONG QUESTION.
     Every 44px floor below used to be gated on `max-width: 720px` alone, but
     the rail stops being a docked column and becomes a FINGER-DRIVEN
     SLIDE-OVER SHEET at 1280px (see .cell-context in Comms.svelte). So an
     iPad — portrait 768, landscape 1024, and a Surface anywhere in between —
     got the sheet with the desktop sizing inside it: 24px Call/Copy/Map/Email
     glyphs, an 18px destructive knowledge-remove sitting five pixels from the
     text it deletes, 26px stage chips. Every one of those is a thumb target
     on those devices and none of them reached the floor.
     Asking about the POINTER instead of the viewport is the only question
     that actually predicts a finger; Button.svelte and SegmentedTabs.svelte
     already ask it this way. The width clause stays so a narrow desktop
     window keeps the phone layout it has always had. */
  @media (max-width: 720px), (hover: none), (any-pointer: coarse) {
    /* On touch the rail lives in the slide-over sheet — every inline
       action gets a 44px hit area; inputs reach a comfortable tap height. */
    .qa-btn { min-height: 44px; padding: 8px 12px; }
    .qa-close { width: 44px; height: 44px; }
    .ctxb-open { min-height: 44px; }
    .rh-open { min-height: 44px; padding: 0 6px; }
    .ctx-row { min-height: 44px; }
    .led-row { min-height: 44px; }
    .qa-field input { min-height: 44px; padding: 10px 12px; }
    .ka-input { min-height: 44px; padding: 10px 12px; }
    .ka-kind { min-height: 44px; padding: 8px 14px; }
    .stage-chip { min-height: 44px; padding: 8px 12px; }
    .onb-kind-btn { min-height: 44px; }
    .onb-welcome { min-height: 44px; }
    .onb-welcome input { width: 20px; height: 20px; }
    .ctx-phone { display: inline-flex; align-items: center; min-height: 32px; }
    /* Reach glyphs and chip removes are the smallest targets in the rail —
       on touch they grow to the full tap size and the remove stops hiding. */
    .reach { width: 44px; height: 44px; }
    .dd-row { gap: 2px; }
    .know { padding: 6px 4px 6px 10px; }
    /* 32px in a block where every other control gets 44 — and it is the
       destructive one, which is the worst kind of near-miss. The glyph stays
       small so the chip does not bloat; the invisible ::after halo takes the
       hit area to the full 44 (32 + 6 on each side), the same pattern Shell
       uses for its exit ×. */
    .know-x { width: 32px; height: 32px; opacity: 0.55; position: relative; }
    .know-x::after { content: ''; position: absolute; inset: -6px; }
    .plan-row { padding-top: var(--s-3); padding-bottom: var(--s-3); }
  }

  /* The rail was the one pane in the deck with no reduced-motion answer —
     the list and the conversation went still and this kept easing. Same
     suppression they use, so the three panes settle together. */
  @media (prefers-reduced-motion: reduce) {
    .ctxb-open,
    .reach,
    .rh-open,
    .qa-btn,
    .stage-chip,
    .sc-dot,
    .ka-kind,
    .ka-input,
    .know-x,
    .ctx-row,
    .qa-close,
    .qa-field input,
    .onb-kind-btn,
    .onb-kind-btn::after { transition: none; }
  }
</style>
