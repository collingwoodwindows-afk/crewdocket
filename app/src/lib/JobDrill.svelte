<script>
  import {
    store, markJobDone, markJobPaid, unmarkJobPaid, reassignJob, rescheduleJob,
    updateJob, patchData, viewerName, deleteJob, isAdminView,
    arriveAtJob, startJob, omwJob, mintInvoiceShare, canManage, bookSeriesOccurrence, shareIdForInvoice,
    findInvoiceForJob, cleanerOptions, markInvoiceSent
  } from './store.svelte.js';
  import { openInvoice, openJob } from './drills.svelte.js';
  import { jobCut, pctForCleaner, hourlyRateFor, jobHours, salesAttribution, salesPctFor, salesCut, isJobDone, isJobPaid, isJobCash, isInvoicePaid, isOwner } from './pay.js';
  import { salesOptions, ownerName, displayName } from './people.js';
  // What the business KEPT on this job. jobcost.js already computed it for
  // every rollup in Reports; the job it was computed about never said it.
  import { jobEconomics } from './jobcost.js';
  import { jobExpenses, sumExpenses, expenseAmount, categoryLabel } from './expenses.js';
  import { money, moneyExact, moneyCents, fmtTime, relativeDay, dayInSentence, todayISO, displayCleaner, payMethodLabel, clockTime, dayLabel, greetName, greetClient, initials, colorFor } from './format.js';
  // WHITE-LABEL SEAM. Every customer-bound identity fact — the trading name,
  // where the money goes — resolves through business.js (owner's saved
  // settings, today's compiled literals as fallback). No operator identity
  // may be spelled out in a body below. business.js is a leaf module
  // (imports only format.js), so this edge is cycle-safe.
  import { businessName, paymentLine, taxLabel } from './business.js';
  import { hstRate, includeHstByDefault } from './settings.svelte.js';
  import { nextId } from './data/core.js';
  import { directionsUrl, mapsUrl } from './maps.js';
  // THE AUDIT TRAIL. audit.js reconstructs this job's history from stamps that
  // already exist on the record — it writes nothing. Using it here instead of a
  // hand-rolled events array is what stops this drill telling one story while
  // the dashboard and the client's history tell another.
  import { auditForJob, sortEvents, summarize, actorOf, sameWrite, UNKNOWN_ACTOR } from './audit.js';
  import { formatPhone, normalizePhone, renderTemplate, getTemplates, threadForPhone, inAppTexting, signAs } from './comms.svelte.js';
  // CONSENT, BEFORE THE TAP. consent.js is the one reader of the STOP state
  // (thread flag and record flag reconciled). The in-app composer already
  // refuses a blocked number; the native sms: routes leave the app and can
  // no longer be stopped, so they have to refuse it here.
  import { consentOf, consentSentence } from './consent.js';
  import ThreadIntel from './ThreadIntel.svelte';
  import Modal, { isSheetViewport, watchSheetViewport } from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import { haptic, HAPTIC } from './haptics.js';
  import DrillShell from './DrillShell.svelte';
  import PhotoStrip from './PhotoStrip.svelte';
  import JobChecklist from './JobChecklist.svelte';
  import DayAsk from './DayAsk.svelte';
  import SpottedWork from './SpottedWork.svelte';
  import SignOff from './SignOff.svelte';
  import InlineEdit from './InlineEdit.svelte';
  import AnimatedNumber from './AnimatedNumber.svelte';
  import ConfirmInline from './ConfirmInline.svelte';
  import ActivityFeed from './ActivityFeed.svelte';
  import SendComposer from './SendComposer.svelte';
  import CashCollectorPicker from './CashCollectorPicker.svelte';
  import { repeatDefaults, jobNoun } from './trades.js';
  import CashBadge from './CashBadge.svelte';
  import { appOrigin, shareLink } from './env.js';
  import { toast } from './toast.svelte.js';
  // ONE failure voice. actionFailed names the action then the reason in plain
  // English; classifyError hands back the reason on its own for the banner
  // that already names the step. Neither ever prints raw exception text.
  import { actionFailed, classifyError } from './firestore.js';

  let { jobId = $bindable(null), onClient = null } = $props();

  const open = $derived(jobId !== null);
  const job  = $derived(store.jobs.find(j => j.id === jobId) || null);
  const c    = $derived(job ? store.clients.find(x => x.id === job.clientId) : null);

  // Navigate — the job's service address (client address, or an override on
  // the job). Opens the platform maps app in DIRECTIONS mode (not search).
  const jobAddress = $derived((job?.address || c?.address || '').trim());
  function openDirections() {
    if (!jobAddress) return;
    window.open(directionsUrl(jobAddress), '_blank', 'noopener');
  }

  // relativeDay never prints a year: a job from January 2025 renders as
  // "Wed, Jan 15", which on the hero — the ONE place this record says when it
  // happened — reads as this January. Harmless in a list sitting under a year
  // header; a straight misread here. Unparseable dates fall back to the raw
  // string rather than blanking the title.
  function dayWithYear(iso) {
    const s = relativeDay(iso);
    if (!s) return String(iso || '') || '—';
    const y = String(iso || '').slice(0, 4);
    return (y && y !== String(new Date().getFullYear())) ? s + ', ' + y : s;
  }

  // ─── THE COMMIT BAR IS ONE ROW, NOT A TOOLBAR ──────────────────────────
  // Under 720px Modal hoists this drill's `primary` snippet into the fixed
  // footer strip and gives every direct child `flex: 1 1 0; min-width: 0` —
  // an equal share of ONE row, content ignored. This drill's primary can
  // hold seven children at once (ladder step, Navigate, Mark done, the
  // re-text chip, Confirm, the three-button pay row, the two-button invoice
  // text). On a 375px phone that is 42px each: every label clipped, the pay
  // row unusable, and the crew standing outdoors with one hand.
  //
  // So the ladder commits and everything else becomes a normal, readable
  // row at the top of the body. Same signal DrillShell hoists on, so the
  // two can never disagree about which side of 720px we are on.
  let sheetPhone = $state(false);
  $effect(() => {
    sheetPhone = isSheetViewport();
    return watchSheetViewport((v) => { sheetPhone = v; });
  });

  // One consent verdict, read by both native sms: routes and by the buttons
  // that fire them. Same rule as SendComposer and the conversation pane.
  const consent    = $derived(c?.phone ? consentOf(threadForPhone(c.phone), c) : null);
  const smsBlocked = $derived(consent?.blocked === true);

  // Tolerant truth-tests via the pay.js helpers — accept any done-signal
  // (status, completedAt) and any paid-signal (payStatus, paid, paidAt).
  // Legacy writes from the old admin tool only set one of these and the
  // drill used to render them as not-done; now they all surface uniformly.
  const isDone = $derived(isJobDone(job));
  const isConf = $derived(job?.status === 'confirmed');
  const isPaid = $derived(isJobPaid(job));

  // Linked invoice (auto-created on markJobDone). Used to surface a quick
  // "Text invoice" action from the job — most useful flow on mobile is:
  // mark done → text the link → ask client for e-transfer, without having
  // to drill into the invoice.
  // THREE rungs, not one: the explicit jobId link, then the shared quote,
  // then clientId + date + total for pre-link legacy rows. The local
  // `find(i => i.jobId === job.id)` only walked rung one, so a job billed
  // through its quote read as "no invoice" here and offered to raise a
  // second one for work that was already invoiced. findInvoiceForJob is the
  // same walk the store itself writes against.
  const linkedInvoice = $derived(job ? (findInvoiceForJob(store.invoices, job) || null) : null);
  const methodWord = payMethodLabel;
  // What the customer actually owes: the invoice (tax included) once there is
  // one, the job's own total before that.
  const headlineAmount = $derived(
    linkedInvoice ? (Number(linkedInvoice.grand) || Number(linkedInvoice.total) || Number(job?.total) || 0)
                  : (Number(job?.total) || 0)
  );
  // Takes the INVOICE (not its number): the customer token is no longer
  // derivable — new shares carry a random suffix — so it must come from
  // shareIdForInvoice, or the crew texts a dead link right after marking done.
  function invShareUrl(inv) {
    const id = inv ? shareIdForInvoice(inv) : '';
    // appOrigin() — location.origin unless VITE_APP_ORIGIN is set.
    return id ? shareLink(id) : '';
  }
  const invoiceSmsBody = $derived.by(() => {
    if (!linkedInvoice || !c) return '';
    const firstName = greetClient(c);
    const grand = Number(linkedInvoice.grand) || Number(linkedInvoice.total) || 0;
    const url = invShareUrl(linkedInvoice);
    return [
      `Hi ${firstName}, here's your invoice from ${businessName()} for ${moneyExact(grand)}:`,
      url,
      ``,
      // paymentLine() is THE payment instruction — one sentence, one address,
      // the same wording InvoiceDrill's smsBody and the comms 'invoice'
      // template send, so the two drills can't text two different payment
      // stories about one invoice. The address resolves through
      // etransferEmail() (owner's setting, else the compiled literal), so
      // this body can never tell a customer to pay the wrong operator.
      // GSM-7 ONLY, same rule as InvoiceDrill's body: one em dash forces the
      // whole message to UCS-2 and halves the per-segment budget, so a body
      // that fits in one segment starts billing two. A hyphen reads the same.
      `${paymentLine()} Reply with any questions - thanks!`
    ].join('\n');
  });
  async function textInvoiceNative() {
    if (!linkedInvoice || !c?.phone) { toast.error(!c?.phone ? 'Add a phone number for this customer first.' : 'There’s no invoice for this job yet.'); return; }
    // The button is disabled when they have opted out; this is the second
    // lock, because a keyboard activation or a stale render must not put a
    // text in front of someone who said STOP.
    if (smsBlocked) { toast.error(consentSentence(consent)); return; }
    try { await mintInvoiceShare(linkedInvoice.num ?? linkedInvoice.id); } catch (e) { console.warn('[job] invoice share mint failed — customer link may be stale', e); }
    const phone = String(c.phone).replace(/[^\d+]/g, '');
    if (!isInvoicePaid(linkedInvoice)) markInvoiceSent(linkedInvoice.id, 'text').catch((e) => console.warn('[job] sent stamp failed', e));
    location.href = `sms:${phone}?body=${encodeURIComponent(invoiceSmsBody)}`;
  }
  async function textInvoiceInApp() {
    if (!linkedInvoice) return;
    try { await mintInvoiceShare(linkedInvoice.num ?? linkedInvoice.id); } catch (e) { console.warn('[job] invoice share mint failed — customer link may be stale', e); }
    tab = 'message';
  }

  // Cleaners get a stripped-down view of the drill. They can mark done, log
  // cash collection, write completion notes, and rate the job — nothing else.
  // No reschedule, no reassign, no total edit, no delete. Admin-only fields
  // render as plain text for them so they still see the numbers.
  //
  // Sales (Ian) is a full operator — same edit affordances as admin, since
  // they sold the job and need to manage it through to completion.
  const canEdit = $derived(canManage());
  // Their own cut (so cleaners can see what they'll earn on this job without
  // having to do mental math). Honors j.cleanerPayout override.
  const myCut = $derived(job ? jobCut(job) : 0);
  const myPct = $derived(job ? Math.round(pctForCleaner(job.cleaner) * 100) : 0);

  // "3 hours", "1.5 hours", "1 hour" — the facts rail read "3h".
  const hoursWord = (h) => { const n = Number(h); return n === 1 ? '1 hour' : n + ' hours'; };
  let tab = $state('overview');
  // Set by "Ask them to confirm": the Text tab opens on the Confirm wording.
  let askConfirm = $state(false);
  $effect(() => { void jobId; askConfirm = false; });
  const confirmSmsBody = $derived.by(() => {
    if (!askConfirm || !job || !c) return '';
    const tpl = (getTemplates() || []).find(t => t.key === 'confirm');
    return tpl ? renderTemplate(tpl.body, {
      name:    greetClient(c, job.clientName),
      date:    relativeDay(job.date),
      time:    fmtTime(job.time) || '',
      service: job.service || c?.service || '',
      total:   moneyExact(job.total)
    }) : '';
  });
  let confirmDelete = $state(false);
  let confirmReopen = $state(false);
  let doneConfirm   = $state(false);
  let busy = $state(null);
  let editCleaner = $state('');
  // Write-landing state — see the runStep block below.
  let failed   = $state(null);   // { step, label, message, at, retry }
  let slowStep = $state(null);   // { step, label } — in flight > 6s
  let retrying = $state(false);

  // Sync the crew picker only when the drill opens on a DIFFERENT job —
  // re-syncing on every job mutation could clobber an in-flight crew
  // selection before doReassign lands.
  let lastCleanerSyncId = null;
  $effect(() => {
    if (!job) { lastCleanerSyncId = null; return; }
    if (job.id === lastCleanerSyncId) return;
    lastCleanerSyncId = job.id;
    editCleaner = job.cleaner || '';
    // Per-job UI state must not bleed across drills — a failed write banner
    // or a half-answered confirm belongs to the job that raised it.
    failed = null;
    slowStep = null;
    doneConfirm = false;
    confirmReopen = false;
    confirmDelete = false;
  });

  function close() { jobId = null; }

  // ═══ WRITE-LANDING HONESTY ═══════════════════════════════════════════════
  // patchData applies an OPTIMISTIC local patch and THEN awaits the Firestore
  // transaction. When that transaction fails — the everyday case on rural cell
  // signal — the screen keeps showing the new state while the server has
  // nothing, and a toast that fades in four seconds is not an honest account
  // of that. So every lifecycle write funnels through runStep(), which:
  //
  //   • refuses to start while another one is in flight (Button renders
  //     `loading` but does NOT set `disabled`, so a spinner is still clickable
  //     — a double-tapped "Mark done" would re-stamp completedAt and re-snapshot
  //     the payout pct against a payout that jobCut already froze);
  //   • flags the write as SLOW after 6s, because a transaction with no signal
  //     does not fail fast, it just sits there;
  //   • parks a failure in a persistent banner with a retry, instead of a
  //     toast the crew has already scrolled past.
  async function runStep(step, label, fn, okMsg) {
    if (busy) return false;
    busy = step;
    // The tick lands at the tap, inside the gesture that made it — a native
    // button ticks when pressed, not when the server answers (and on an
    // iPhone a tick outside the gesture window plays nothing at all).
    haptic(HAPTIC.commit);
    slowStep = null;
    const slowTimer = setTimeout(() => { if (busy === step) slowStep = { step, label }; }, 6000);
    try {
      await fn();
      if (failed?.step === step) failed = null;
      if (okMsg) toast.success(okMsg);
      return true;
    } catch (e) {
      // classifyError writes the reason in the app's voice ("you're offline.
      // Try again when you have signal."). The raw Firebase text used to go
      // straight into the banner and the toast, where it read as a crash
      // report to a crew standing on a driveway.
      const message = classifyError(e, 'write').message;
      failed = { step, label, message, at: Date.now(), retry: fn };
      toast.error(label + " didn't save · " + message);
      return false;
    } finally {
      clearTimeout(slowTimer);
      slowStep = null;
      busy = null;
    }
  }

  async function retryFailed() {
    const f = failed;
    if (!f || retrying) return;
    retrying = true;
    try {
      await f.retry();
      failed = null;
      toast.success(f.label + ' saved');
    } catch (e) {
      const message = classifyError(e, 'write').message;
      failed = { ...f, at: Date.now(), message };
      toast.error('Still not saving · ' + message);
    } finally {
      retrying = false;
    }
  }

  // ─── Time-on-site tracking ───
  // The field ladder: "On my way" → "I'm here" → "Start" → "Mark done". Every
  // stamp is idempotent in the store, so re-taps never shift a recorded time.
  const hasOmw     = $derived(!!job?.omwAt);
  const hasArrived = $derived(!!job?.arrivedAt);
  const hasStarted = $derived(!!job?.startedAt);
  async function doArrive() {
    if (hasArrived) return;  // idempotent — skip the tx round-trip
    await runStep('arrive', "I'm here", () => arriveAtJob(jobId), "Logged 'I'm here'");
  }
  async function doStart() {
    if (hasStarted) return;
    await runStep('start', 'Start', () => startJob(jobId), 'Job started');
  }

  // Timeline stamp — time of day when it happened today, date + time when it
  // didn't. A bare "2:14 pm" on a job completed last Thursday is a lie by
  // omission; a full date on every row of today's job is noise.
  function stampOf(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const t = clockTime(d);
    return d.toDateString() === new Date().toDateString()
      ? t
      : d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }) + ' · ' + t;
  }

  // Time-on-site display: arrivedAt → done (or now), clipped to >=0.
  function fmtMinutes(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '—';
    const m = Math.round(ms / 60000);
    if (m < 60) return m + 'm';
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  }
  // Live clock for the on-site readouts — Date.now() inside a $derived is
  // not reactive, so without this tick "On site so far" froze at whatever
  // it was when the drill opened. Ticks every 30s only while an in-progress
  // job is open.
  let now = $state(Date.now());
  $effect(() => {
    if (!(job?.arrivedAt || job?.startedAt) || job?.completedAt) return;
    now = Date.now();
    const t = setInterval(() => { now = Date.now(); }, 30000);
    return () => clearInterval(t);
  });
  const timeOnSite = $derived.by(() => {
    if (!job?.arrivedAt) return null;
    const end = job.completedAt ? Date.parse(job.completedAt) : now;
    const start = Date.parse(job.arrivedAt);
    if (!Number.isFinite(start)) return null;
    return Math.max(0, end - start);
  });
  const elapsedSinceStart = $derived.by(() => {
    if (!job?.startedAt) return null;
    const end = job.completedAt ? Date.parse(job.completedAt) : now;
    const start = Date.parse(job.startedAt);
    if (!Number.isFinite(start)) return null;
    return Math.max(0, end - start);
  });

  // ─── "On my way" ───
  // ONE canonical stamp. This used to write `omwSentAt`, a field nothing in
  // the app ever reads — while the Day Sheet's run ladder, its stage line and
  // this drill's timeline all read `omwAt`/`omwBy`/`omwEta`, which only
  // omwJob() writes. A crew member who left from the job drill was therefore
  // invisible on the sheet dispatching them. Same stamp from both surfaces now.
  //
  // The stamp is fired but NOT awaited before the composer opens: on a bad
  // signal the transaction can sit for many seconds, and the crew should be
  // looking at a text box, not a spinner. A failure still surfaces — runStep
  // parks it in the banner with a retry.
  function doOmw() {
    if (!job) return;
    if (!hasOmw) runStep('omw', 'On my way', () => omwJob(jobId, ''), 'Marked on my way');
    if (!c?.phone) return;
    // The stamp above is internal and still lands — the crew IS on the way.
    // The text is the part that reaches an opted-out number, so only it is
    // refused.
    if (smsBlocked) { toast.error(consentSentence(consent)); return; }
    const tpl = (getTemplates() || []).find(t => t.key === 'omw');
    // Crew sign their own on-my-way: it goes out from their phone.
    const tplBody = tpl ? (canManage() ? tpl.body : signAs(tpl.body, greetName(viewerName()))) : '';
    const body = tpl ? renderTemplate(tplBody, {
      name:    greetClient(c, job.clientName),
      date:    relativeDay(job.date),
      time:    fmtTime(job.time) || '',
      service: job.service || c?.service || '',
      total:   moneyExact(job.total)
    }) : '';
    // iOS prefers ?body=, Android also supports ?body= and &body=.
    window.location.href = 'sms:' + normalizePhone(c.phone) + (body ? '?body=' + encodeURIComponent(body) : '');
  }

  // ─── Actions ───
  // The recurring series this job belongs to (if any) — powers the "book
  // next" flywheel prompt after completion.
  const jobSeries = $derived(job?.recurringSeriesId
    ? (store.recurringSeries || []).find(s => s.id === job.recurringSeriesId) || null
    : null);
  let showBookNext = $state(false);
  let bookNextBusy = $state(false);

  // ─── The one step with consequences ───────────────────────────────────
  // Mark done snapshots the crew payout + sales commission, auto-creates the
  // invoice and closes the job. Two ways a thumb gets it wrong, both silent
  // today, both now a second tap:
  //
  //   FUTURE-DATED — the board is chronological, and next Tuesday's row sits
  //   one thumb-width from today's. completedAt would stamp NOW on a job that
  //   has not happened.
  //
  //   NO CREW — orphanJobs() exists precisely because this happened: a job
  //   completed with a blank `cleaner` snapshots a payout nobody owns, is
  //   filtered out of the Crew roster and every per-cleaner rollup, and the
  //   work simply disappears from payday. That is the Windfall bug.
  // (A business with no crew at all is exempt: the owner did it, and
  // markJobDone stamps it as the owner's own work.)
  const noCrew = $derived(!String(job?.cleaner || '').trim() && cleaners.length > 0);
  const isFutureDated = $derived(!!job?.date && job.date > todayISO());
  // Both reasons can be true at once, and the confirm has to say both — a
  // strip that names only the date, on a job that also has nobody on it, gets
  // waved through and takes the payout bug with it.
  const doneGuard = $derived.by(() => {
    if (!job || isDone) return null;
    const heads = [];
    const subs  = [];
    if (isFutureDated) {
      heads.push("It's dated " + dayInSentence(job.date) + ', not today.');
      // Done today is done today: it moves to today's date with it, rather
      // than reading "Tomorrow · Done" on the sheet and the calendar.
      subs.push('Marking it done moves it to today and creates its invoice.');
    }
    if (noCrew) {
      heads.push('Nobody is assigned to it.');
      subs.push('The payout snapshot would have no owner, so the work never reaches anyone’s pay page.');
    }
    if (heads.length === 0) return null;
    if (!isFutureDated) subs.push('Marking it done also creates its invoice.');
    return { head: heads.join(' '), sub: subs.join(' ') };
  });

  function requestMarkDone() {
    if (isDone || busy) return;
    if (doneGuard && !doneConfirm) { doneConfirm = true; return; }
    doneConfirm = false;
    doMarkDone();
  }

  async function doMarkDone() {
    // markJobDone is NOT idempotent — a second run re-stamps completedAt and
    // re-snapshots cleanerPctApplied at the LIVE rate while jobCut hands back
    // the already-frozen cleanerPayout, manufacturing a rate mismatch out of
    // nothing. Never let a done job through here.
    if (isDone) { toast.info('Already marked done'); return; }
    const early = isFutureDated;
    const ok = await runStep('done', 'Mark done',
      () => (early ? updateJob(jobId, { date: todayISO() }) : Promise.resolve()).then(() => markJobDone(jobId)),
      early ? 'Marked done today' : 'Marked done');
    // Recurring flywheel: the moment a standing-plan job is done, offer to
    // book the next occurrence — no trip back to the client drill.
    if (ok && jobSeries && jobSeries.active) showBookNext = true;
  }

  // ─── Reopen ───────────────────────────────────────────────────────────
  // The missing inverse. Before this, a mis-tapped "Mark done" was permanent:
  // the only way back was deleting the job, which destroys the record and the
  // invoice with it. Reopening clears the completion stamps AND the done-time
  // money snapshots, so re-completing later freezes the rate in force THEN —
  // leaving a stale cleanerPayout behind is how a reopened job keeps paying
  // last month's number forever.
  //
  // Blocked while paid: money has already moved, and on a cash job the
  // collector offset is keyed to isJobDone(). Unmark paid first.
  async function doReopen() {
    if (!job || !isDone) return;
    if (isPaid) { toast.error("Unmark paid first — a paid job can't be reopened"); return; }
    const ok = await runStep('reopen', 'Reopen job', () => updateJob(jobId, {
      status: job.confirmedAt ? 'confirmed' : 'scheduled',
      completedAt: null,
      completedBy: null,
      cleanerPctApplied: null,
      cleanerPayout: null,
      salesCommissionApplied: null
    }), 'Reopened · completion stamps cleared');
    if (ok) confirmReopen = false;
  }
  async function doBookNext() {
    if (!jobSeries || bookNextBusy) return;
    bookNextBusy = true;
    try {
      const newId = await bookSeriesOccurrence(jobSeries.id);
      showBookNext = false;
      toast.success('Next visit booked · ' + (jobSeries.nextDate ? relativeDay(jobSeries.nextDate) : ''));
      // Straight handoff. openDrill already closes every other drill before it
      // sets its slot, so close()+setTimeout only bought a blank frame and a
      // second exit animation between two records the operator reads as one.
      if (newId) openJob(newId);
    } catch (e) { toast.error(actionFailed('book the next visit', e)); }
    finally { bookNextBusy = false; }
  }
  let ccpOpen = $state(false);
  let pendingPayMethod = $state(null);

  async function doMarkPaid(method) {
    if (busy) return;
    if (method === 'cash') {
      // Cash payments must capture cashCollector for crew payout reconciliation.
      // With no crew there is nothing to reconcile and one possible answer —
      // the owner — so don't ask.
      if (cleaners.length === 0) { pendingPayMethod = 'cash'; await onCashCollected(null); return; }
      pendingPayMethod = 'cash';
      ccpOpen = true;
      return;
    }
    await runStep('paid', 'Mark paid', () => markJobPaid(jobId, method), `Paid · ${methodWord(method)}`);
  }
  async function onCashCollected(collector) {
    const method = pendingPayMethod || 'cash';
    pendingPayMethod = null;
    await runStep(
      'paid', 'Mark paid',
      () => markJobPaid(jobId, method, { cashCollector: collector || null }),
      collector ? `Paid · cash · ${collector} collected` : 'Paid · cash'
    );
  }
  // Hours on a job someone is paid by the hour for — corrected by the office
  // when the taps were wrong (forgot to press Done until the drive home).
  // updateJob re-prices a finished job at the rate it was frozen with.
  let hoursDraft = $state('');
  let hoursEditing = $state(false);
  function editHours() {
    hoursDraft = String(Number(job?.cleanerHoursApplied) || jobHours(job) || '');
    hoursEditing = true;
  }
  async function saveHours() {
    const n = Number(String(hoursDraft).replace(/[^\d.]/g, ''));
    if (!(n > 0 && n <= 24)) { toast.error('Enter the hours worked, between 0.25 and 24.'); return; }
    const h = Math.round(n * 4) / 4;
    await runStep('hours', 'Save hours', () => updateJob(jobId, { hoursWorked: h }), `${h} h saved`);
    hoursEditing = false;
  }
  async function doUnmarkPaid() {
    await runStep('unpaid', 'Unmark paid', () => unmarkJobPaid(jobId), 'Marked unpaid — invoice updated too');
  }
  // Re-snapshot cleanerPayout + cleanerPctApplied using the cleaner's
  // current pct. Fixes legacy jobs where the rate was stamped wrong at
  // done-time (Windfall paid Duk a non-30% snapshot). Doesn't touch any
  // other fields — just the payout snapshot pair.
  async function doRefreshPayout() {
    if (!job?.cleaner) return;
    const total = Number(job.total) || 0;
    const pct   = pctForCleaner(job.cleaner);
    const payout = Math.round(total * pct * 100) / 100;
    await runStep(
      'refresh-pct', 'Refresh payout',
      () => updateJob(jobId, { cleanerPctApplied: pct, cleanerPayout: payout }),
      `Refreshed payout to ${Math.round(pct * 100)}% · ${moneyExact(payout)}`
    );
  }
  // Confirm now leaves a STAMP, not just a status. The Activity timeline has
  // always rendered `job.confirmedAt` — and nothing in the app ever wrote it,
  // so "Confirmed" could never appear on a job's own history. It does now,
  // and unconfirming clears it rather than leaving a ghost.
  //
  // Guarded on isDone: `status` is 'done' on a completed job, so the old
  // toggle read it as "not confirmed" and would happily write status:
  // 'confirmed' over a finished job.
  async function doToggleConfirm() {
    if (isDone || busy) return;
    const turningOn = !isConf;
    const nowIso = new Date().toISOString();
    await runStep(
      'confirm', turningOn ? 'Confirm' : 'Unconfirm',
      () => updateJob(jobId, turningOn
        ? { status: 'confirmed', confirmedAt: nowIso, confirmedBy: viewerName() }
        : { status: 'scheduled', confirmedAt: null, confirmedBy: null }),
      turningOn ? 'Confirmed' : 'Unconfirmed'
    );
  }
  async function doDelete() {
    if (busy) return;
    busy = 'delete';
    // Snapshot the record so the delete is reversible from the toast.
    const snapshot = job ? { ...job } : null;
    try {
      await patchData((raw) => ({
        jobs: (raw.jobs || []).filter(j => j.id !== jobId)
      }));
      close();
      // toast.undo owns the window, the label and the failure sentence: if the
      // restore throws, Toaster says so in the app's voice ("Couldn't put the
      // job back — ...") and leaves the row up with Undo still armed. A catch
      // here would swallow that and report success by silence.
      toast.undo('Job deleted', snapshot ? async () => {
        await patchData((raw) => ({ jobs: [...(raw.jobs || []), snapshot] }));
        toast.success('Job restored');
      } : null, { undoVerb: 'put the job back' });
    } catch (e) { toast.error(actionFailed('delete this job', e)); }
    finally { busy = null; }
  }
  async function doReassign() {
    const target = editCleaner;
    await runStep(
      'reassign', target ? 'Assign ' + target : 'Unassign',
      () => reassignJob(jobId, target),
      target ? 'Assigned ' + target : 'Unassigned'
    );
  }

  // Inline-edit savers
  const saveTotal   = (v) => updateJob(jobId, { total: Number(v) || 0 });
  const saveDate    = (v) => rescheduleJob(jobId, { date: v });
  const saveTime    = (v) => rescheduleJob(jobId, { time: v });
  const saveService = (v) => updateJob(jobId, { service: v });
  const saveNotes   = (v) => updateJob(jobId, { notes: v });
  const saveCompletionNotes = (v) => updateJob(jobId, { completionNotes: v });
  const saveSoldBy  = (v) => updateJob(jobId, { soldBy: v });
  const saveRating  = (v) => updateJob(jobId, { rating: Number(v) || 0 });
  const saveDur     = (v) => updateJob(jobId, { dur: Number(v) || 0 });

  // Sales attribution — pro segmented switcher model.
  //
  // For each job we render three segments:
  //   [ Sam (no commission) ] [ Ian · Online · 30% ] [ Ian · Direct · 40% ]
  //
  // The active one is highlighted. Tapping any segment writes the canonical
  // soldBy value, so the green "Ian · Direct 40% · $132" pill below updates
  // immediately. If the job has a legacy bare 'ian' value (no -channel),
  // none of the three segments is active and an amber "needs pick" hint
  // appears — same intent as before, just inline with the switcher.
  //
  // One segment for the business itself, then one per salesperson × channel
  // from the owner's commission settings.
  const SALES_SEGMENTS = $derived([
    { key: 'owner', label: `${ownerName() || 'Owner'} (in-house)`, soldBy: null, person: null, channel: null, pct: 0 },
    ...salesOptions().map((o) => ({ key: o.soldBy, label: o.label, soldBy: o.soldBy, person: o.person, channel: o.channel, pct: o.pct }))
  ]);
  const saleAttr = $derived(salesAttribution(job?.soldBy));
  const saleCutDollars = $derived(salesCut(job));
  const soldByRaw = $derived(String(job?.soldBy || '').toLowerCase().trim());
  const activeSegmentKey = $derived.by(() => {
    if (saleAttr) return `${saleAttr.person}-${saleAttr.channel}`;
    // Anything that is not a salesperson attribution is an in-house sale —
    // except a bare salesperson name with no channel, which needs a pick.
    const bare = SALES_SEGMENTS.some((seg) => seg.person && seg.person === soldByRaw);
    return bare ? null : 'owner';
  });
  const needsPick = $derived(activeSegmentKey === null);
  function chooseSegment(seg) {
    saveSoldBy(seg.soldBy);
  }

  // Recurring: scheduleNextN copies this job forward at the chosen interval
  let recurOpen = $state(false);
  // Opens on the trade's rhythm (a lawn weekly, gutters twice a year).
  let recurInterval = $state(repeatDefaults().days); // days
  let recurCount    = $state(repeatDefaults().count);
  const REPEAT_PRESETS = [
    { days: 7, label: 'Weekly' },
    { days: 14, label: 'Every 2 weeks' },
    { days: 28, label: 'Every 4 weeks' },
    { days: 91, label: 'Every 3 months' },
    { days: 182, label: 'Twice a year' },
    { days: 365, label: 'Yearly' }
  ];
  let recurBusy     = $state(false);

  function isoOffsetDays(iso, days) {
    if (!iso) return iso;
    const d = new Date(iso + 'T12:00:00');
    d.setDate(d.getDate() + days);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  async function scheduleRecurring() {
    if (!job) return;
    recurBusy = true;
    try {
      const interval = Math.max(1, Number(recurInterval) || 14);
      const count    = Math.max(1, Math.min(52, Number(recurCount) || 4));
      const nowIso = new Date().toISOString();
      const who = viewerName();
      const newJobs = [];
      // Strip audit + outcome fields from the source job so each child starts
      // fresh — otherwise every child inherits the source's lastEditedBy etc.
      const {
        lastEditedBy: _x1, lastEditedAt: _x2,
        completedBy: _x3, completedAt: _x4,
        paidAt: _x5, cashCollector: _x6, completionNotes: _x7, rating: _x8,
        ...sourceClean
      } = job;
      for (let i = 1; i <= count; i++) {
        newJobs.push({
          ...sourceClean,
          date: isoOffsetDays(job.date, interval * i),
          status: 'scheduled',
          payStatus: 'unpaid',
          paid: false,
          payMethod: '',
          recurringFrom: job.id,
          createdAt: nowIso, createdBy: who,
          lastEditedAt: nowIso, lastEditedBy: who,
          _createdAt: nowIso, _createdBy: 'v2-recurring'
        });
      }
      await patchData((raw) => {
        const first = nextId(raw, 'jobs');
        return { jobs: [...(raw.jobs || []), ...newJobs.map((j, i) => ({ ...j, id: first + i }))] };
      });
      await updateJob(jobId, { recurring: { interval, count, createdAt: nowIso, createdBy: who } });
      toast.success(`Scheduled ${count} recurring jobs · every ${interval} days`);
      recurOpen = false;
    } catch (e) { toast.error(actionFailed('schedule those recurring jobs', e)); }
    finally { recurBusy = false; }
  }

  // Cleaners — picker for assigning who'll do this job. Pulls existing
  // cleaner names from jobs (so historical spellings still work) and
  // pre-seeds the known active crew so Kevin shows up even when he has no
  // current assignments. Sam + Ian are excluded — Sam is admin (his old
  // cleaning jobs are legacy data, going forward he doesn't clean), Ian
  // sells, never cleans.
  const cleaners = $derived.by(() => {
    // Collect canonical title-cased crew names. Legacy data has 'duk'/'DUK'/
    // 'Duk' interchangeably — collapse to the canonical 'Duk' so the
    // assign-pill row doesn't show 'duk' alongside 'Duk'.
    // Everyone on the roster plus anyone ever assigned work, minus the owner
    // and salespeople (cleanerOptions() already applies both rules).
    return cleanerOptions().map(displayName).sort((a, b) => a.localeCompare(b));
  });

  // Tabs. Cleaners see Overview / Send SMS / Activity — the Actions tab is
  // admin-only (it holds reschedule, recurring schedule, payment method
  // overrides, delete). Cleaners do their job from the Overview's primary
  // action row + completion notes / rating.
  const tabsDef = $derived.by(() => canEdit ? [
    { key: 'overview', label: 'Overview' },
    { key: 'actions',  label: 'Actions' },
    { key: 'message',  label: 'Text' },
    { key: 'activity', label: 'Activity' }
  ] : [
    { key: 'overview', label: 'Overview' },
    { key: 'message',  label: 'Text' },
    { key: 'activity', label: 'Activity' }
  ]);

  // If a cleaner somehow lands on the Actions tab (e.g. via a stale URL or
  // back/forward), bounce them back to Overview.
  $effect(() => {
    if (!canEdit && tab === 'actions') tab = 'overview';
  });

  // ─── Who took the money ───
  // The store never stamps a `paidBy`. markJobPaid writes `paidAt` and
  // `lastEditedBy` in the SAME patch, so the person who took the payment is
  // provable exactly while that pairing survives. The moment anything else
  // edits the job, `lastEditedBy` is the last EDITOR — naming them on a money
  // row would be a confident lie. Identical rule to audit.js, so the rail and
  // the trail below can never name two different people for one payment.
  const paidActor = $derived.by(() => {
    if (!job?.paidAt) return { actor: null, actorKnown: false };
    if (job.paidBy) return actorOf(job.paidBy);
    return sameWrite(job.lastEditedAt, job.paidAt)
      ? actorOf(job.lastEditedBy)
      : { actor: null, actorKnown: false };
  });

  // ═══ THE LIFECYCLE ═══════════════════════════════════════════════════════
  // scheduled → confirmed → on my way → arrived → started → done → invoiced →
  // paid. Every node reads a stamp that ALREADY exists on the record; nothing
  // here writes anything.
  //
  // FOUR states, and the last two are the ones that earn their keep:
  //
  //   hit       it happened and the record proves when.
  //   pending   it hasn't happened yet.
  //   skipped   a LATER rung overtook it with nothing ever recorded here. That
  //             is how you find the job marked done from the truck with nobody
  //             ever on site.
  //   unstamped it happened — the status says so — but no timestamp was ever
  //             written. Every job completed through the old admin tool is
  //             this. Printing "—" beside those rungs let a legacy hole read
  //             as an ordinary blank; they say "not recorded" now, and the
  //             note under the rail names them.
  const lifecycle = $derived.by(() => {
    if (!job) return [];
    const inv = linkedInvoice;
    // needsActor: rungs a PERSON stands on. A blank name there is a hole worth
    // reporting. 'Invoiced' and 'Paid' carry no by-stamp by design, so they are
    // left out of that test rather than shouting "unknown" on every paid job.
    const steps = [
      { key: 'scheduled', label: 'Scheduled', at: job._createdAt || job.createdAt || null, by: job.createdBy || '', hit: true, needsActor: true },
      { key: 'confirmed', label: 'Confirmed', at: job.confirmedAt || null, by: job.confirmedBy || '', hit: !!job.confirmedAt || isConf, needsActor: true, optional: true },
      { key: 'omw',       label: 'On my way', at: job.omwAt || null,       by: job.omwBy || '',       hit: !!job.omwAt, needsActor: true, optional: !c?.phone || !String(job.cleaner || '').trim() || isOwner(job.cleaner),
        sub: job.omwEta && job.omwEta !== 'now' ? 'ETA ' + job.omwEta : '' },
      // Arrived proves the crew was on site — unless the owner is the crew
      // (nobody assigned, or the owner assigned themselves): whoever did it and
      // marked it done has no one to answer to.
      { key: 'arrived',   label: 'Arrived',   at: job.arrivedAt || null,   by: job.arrivedBy || '',   hit: !!job.arrivedAt, needsActor: true, optional: !String(job.cleaner || '').trim() || isOwner(job.cleaner) },
      { key: 'started',   label: 'Started',   at: job.startedAt || null,   by: job.startedBy || '',   hit: !!job.startedAt, needsActor: true, optional: true },
      { key: 'done',      label: 'Done',      at: job.completedAt || null, by: job.completedBy || '', hit: isDone, needsActor: true },
      { key: 'invoiced',  label: inv ? 'Invoiced #' + (inv.num ?? inv.id) : 'Invoiced',
        at: inv?._createdAt || inv?.createdAt || null, by: '', hit: !!inv },
      { key: 'paid',      label: 'Paid',      at: job.paidAt || null,      by: paidActor.actor || '', hit: isPaid,
        sub: [methodWord(job.payMethod), job.cashCollector ? job.cashCollector + ' kept the cash' : ''].filter(Boolean).join(' · ') }
    ];
    let last = -1;
    steps.forEach((s, i) => { if (s.hit) last = i; });
    return steps.map((s, i) => ({
      ...s,
      state: s.hit ? (s.at ? 'hit' : 'unstamped') : (i < last ? 'skipped' : 'pending'),
      // The rung the crew is standing on right now.
      live: !s.hit && i === last + 1 && !isDone,
      // The name on the rung. A rung somebody had to physically stand on, with
      // no name against it, says so — it does not quietly render blank.
      who: s.by ? displayCleaner(s.by) : (s.hit && s.needsActor ? UNKNOWN_ACTOR : '')
    }))
    // OPTIONAL RUNGS THAT WERE PASSED ARE NOT HOLES. Client confirmation is
    // an office courtesy, "Start" is a finer tap after "I'm here", and On my
    // way needs a phone number to text. Stepping past one is how a normal job
    // runs — but they rendered as an amber "never", so a crew member who did
    // On my way → I'm here → Mark done saw their finished job flagged twice.
    // Once passed, they leave the story; Arrived (the rung that proves
    // somebody was on site) still flags.
    .filter((s) => !(s.optional && s.state === 'skipped'));
  });
  // ─── THE KEPT FIGURE ───────────────────────────────────────────────
  // The ladder ends at "Paid", which answers whether the money arrived —
  // not what was left of it. jobEconomics (jobcost.js) is the ONE place
  // that answers that, and it has been answering it for the Reports
  // rollups while the job itself stayed silent. Owner-side only: a crew
  // member sees their own cut on the payout line, never the margin.
  // Done jobs only — gross profit on a scheduled job is a forecast.
  // This job's own spends — materials bought for it, the dump fee after it
  // (expenses.js). They come off what the job kept.
  const jobCosts = $derived(job && canManage() ? jobExpenses(store.expenses, job.id) : []);
  const jobCostTotal = $derived(sumExpenses(jobCosts));
  const econ = $derived(job && canManage() && isJobDone(job) ? jobEconomics(job, jobCostTotal) : null);

  const skipped   = $derived(lifecycle.filter(s => s.state === 'skipped'));
  const unstamped = $derived(lifecycle.filter(s => s.state === 'unstamped'));
  const unnamed   = $derived(lifecycle.filter(s => s.hit && s.needsActor && !s.by));

  // THE NEXT THING TO DO, as one button. The old hero made "Mark Done" the
  // primary on every open job and demoted arrival to a secondary — which is
  // precisely how a job ends up marked done from the truck. The primary is
  // the next rung of the ladder now; Done stays a peer, one tap away.
  const nextStep = $derived.by(() => {
    if (!job || isDone) return null;
    // A job days out isn't "On my way" yet. Its next thing is asking the
    // customer to confirm — the Text tab, the Confirm wording already in.
    // Confirmed (or nobody to ask), there is no rung to climb until the day.
    if (isFutureDated && !hasOmw && !hasArrived && !hasStarted) {
      // On the Text tab the composer's own send is the action.
      return !isConf && c?.phone && canEdit && tab !== 'message'
        ? { key: 'ask', label: 'Ask them to confirm', icon: 'messages', run: () => { askConfirm = true; tab = 'message'; } }
        : null;
    }
    if (!hasOmw && !hasArrived && !hasStarted && c?.phone) return { key: 'omw',    label: 'On my way', icon: 'send',    run: doOmw };
    if (!hasArrived)                                        return { key: 'arrive', label: "I'm here",  icon: 'map-pin', run: doArrive };
    if (!hasStarted)                                        return { key: 'start',  label: 'Start',     icon: 'clock',   run: doStart };
    return { key: 'done', label: 'Mark done', icon: 'check', run: requestMarkDone };
  });

  // ─── What this job does to the books ───
  // total → crew cut → sales commission → what the business keeps. Same
  // helpers the Crew and Profit pages run on, so the three can't disagree.
  // Nobody on the job, nobody to pay: an unassigned job's split used to show
  // a projected 30% "crew" cut and a business share net of it — on a
  // one-person business, a crew that doesn't exist.
  // (The owner's own work is profit, not a crew cost — same as Profit.)
  const crewPaid = $derived(!!job?.cleaner && !isOwner(job.cleaner));
  const crewShare = $derived(crewPaid ? myCut : 0);
  const businessKeeps = $derived(
    Math.round(((Number(job?.total) || 0) - crewShare - saleCutDollars - jobCostTotal) * 100) / 100
  );
  // The split row has to add up to the total on the line above it. Whole
  // dollars rounded $16.50 + $38.50 to $17 + $39 on a $55 job — so the moment
  // any part has cents, every part shows them.
  const splitCents = $derived([crewShare, saleCutDollars, jobCostTotal, businessKeeps].some((v) => Math.round(v * 100) % 100 !== 0));
  const splitMoney = (v) => (splitCents ? moneyCents(v) : money(v));
  // A completed job with no invoice is a hole in the money trail: markJobDone
  // creates one, so its absence means that write half-landed (or the job was
  // completed by the legacy tool). Nothing else in the app says so.
  const missingInvoice = $derived(isDone && !linkedInvoice);

  // ─── THE TRAIL ───
  // The same eight rungs, expanded to every stamp on the record with the name
  // attached — plus the ones the rail has no room for (the invoice's own
  // provenance, the crew cut frozen at completion, the last edit). Built by
  // audit.js so this drill, the client's history and the dashboard cannot
  // disagree about what happened to this job or who did it.
  //
  // Rows the record can't attribute are NOT dropped. They appear with the
  // actor reading "unknown" and, where it matters, a one-line note saying what
  // is missing. A trail that quietly omits what it can't prove is worse than
  // no trail, because the hole is invisible.
  const trail = $derived(job ? sortEvents(auditForJob(job, { invoice: linkedInvoice })) : []);
  const trailStats = $derived(summarize(trail));
</script>

<!-- ── The peers of the ladder ────────────────────────────────────────────
     Declared once, rendered in ONE place at a time: inline in the hero on
     desktop, as a body row on a phone. Two copies of these controls would
     be two ways to mark the same job paid. -->
{#snippet jobPeers()}
  {#if !isDone}
    <!-- Done stays reachable at every rung — a cleaner who forgot to tap
         arrive still has to be able to finish the job. -->
    {#if nextStep && nextStep.key !== 'done'}
      <Button variant="secondary" size="md" loading={busy === 'done'} disabled={!!busy && busy !== 'done'} onclick={requestMarkDone}>
        {#snippet icon()}<Icon name="check" size={14} />{/snippet}
        {#snippet children()}Mark done{/snippet}
      </Button>
    {/if}
    <!-- The client nudge, still one tap even once the ladder has moved past
         it (crews re-text when they get held up). -->
    {#if c?.phone && hasOmw}
      <span class="quick-omw">
        <button
          class="omw-btn"
          type="button"
          disabled={smsBlocked}
          title={smsBlocked ? consentSentence(consent) : "Pre-fill 'on my way' SMS again"}
          onclick={doOmw}
        >
          <Icon name="messages" size={12} /> Text again
        </button>
      </span>
      <!-- A disabled button explains itself on a pointer through its title and
           nowhere at all on a thumb. The reason is the whole point of the
           refusal, so it is on the page — a sibling of the control, not inside
           its shrink-to-fit wrapper, so it takes its own line in the actions
           row instead of stretching it. -->
      {#if smsBlocked}<span class="sms-blocked">{consentSentence(consent)}</span>{/if}
    {/if}
    {#if canEdit}
      <!-- On a phone a confirmed job keeps this off the quick row: "Unconfirm"
           wrapped onto a line of its own under Mark done · Text again, a
           lone ghost button nobody reaches for on a driveway. The Actions tab
           still has the toggle. "Confirm" (an unconfirmed job) stays. -->
      <span class="quick-conf" class:is-unconfirm={isConf}>
        <!-- "Confirm" beside "Ask them to confirm" read as the same thing.
             This one records that they already said yes. -->
        <Button variant="ghost" size="md" disabled={!!busy} onclick={doToggleConfirm}>
          {#snippet children()}{isConf ? 'Unconfirm' : 'Mark confirmed'}{/snippet}
        </Button>
      </span>
    {/if}
  {/if}
{/snippet}

<!-- Payment. The crew only sees it once they are actually ON SITE: a "Cash
     collected?" button on a job that has not started invites a paid-but-
     never-done record, which auto-creates a PAID invoice for work nobody has
     performed. Admin keeps the full row — they take deposits ahead of the
     visit on purpose. -->
{#snippet jobPay()}
  <!-- Not on a visit that hasn't come yet: three payment buttons on next
       Friday's booking are noise on every look at it. A deposit taken ahead
       of the visit is still one tap away on the Actions tab. -->
  {#if !isPaid && (canEdit || isDone || hasArrived) && (isDone || hasArrived || !isFutureDated)}
    <span class="quick-pay" aria-label="Quick pay">
      <span class="qp-label">{canEdit ? 'Mark paid' : 'Cash collected?'}</span>
      <button class="qp-btn" type="button" disabled={!!busy} onclick={() => doMarkPaid('cash')}>Cash</button>
      {#if canEdit}
        <button class="qp-btn" type="button" disabled={!!busy} onclick={() => doMarkPaid('etransfer')}>E-transfer</button>
        <button class="qp-btn" type="button" disabled={!!busy} onclick={() => doMarkPaid('card')}>Card</button>
      {/if}
    </span>
  {/if}
{/snippet}

{#snippet jobTextInvoice()}
  <!-- Not on the Text tab: its composer is the send, and "Text invoice"
       above it only reopened the tab you were on. -->
  {#if isDone && !isPaid && linkedInvoice && c?.phone && canEdit && tab !== 'message'}
    <span class="quick-text-inv" aria-label="Text invoice link">
      <!-- With a business number the invoice goes from it — written in the
           Text tab, logged on the thread — and the phone hand-off is the
           quiet second choice. Without one there is only the phone. -->
      {#if inAppTexting()}
        <Button variant="secondary" size="md" onclick={textInvoiceInApp} disabled={smsBlocked}
          title={smsBlocked ? consentSentence(consent) : 'Write it here and send from your business number'}>
          {#snippet icon()}<Icon name="messages" size={14} />{/snippet}
          {#snippet children()}Text invoice{/snippet}
        </Button>
        <Button variant={sheetPhone ? 'secondary' : 'ghost'} size="md" onclick={textInvoiceNative} disabled={smsBlocked}
          title="Open your phone's Messages with the invoice link written in">
          {#snippet icon()}<Icon name="phone" size={14} />{/snippet}
          {#snippet children()}From my phone{/snippet}
        </Button>
      {:else}
        <Button
          variant="secondary"
          size="md"
          onclick={textInvoiceNative}
          disabled={smsBlocked}
          title={smsBlocked ? consentSentence(consent) : "Open phone's SMS app with invoice link pre-filled"}
        >
          {#snippet icon()}<Icon name="messages" size={14} />{/snippet}
          {#snippet children()}Text invoice{/snippet}
        </Button>
      {/if}
    </span>
    <!-- Same reason as the on-my-way row: the refusal has to be readable
         without a mouse. The business-number button stays live because SendComposer says it
         again and offers the opt-out control a dead button cannot. -->
    {#if smsBlocked}<span class="sms-blocked">{consentSentence(consent)}</span>{/if}
  {:else if isDone && !isPaid && linkedInvoice && !c?.phone && canEdit && tab !== 'message'}
    <!-- No number on file: done, invoiced, and nothing on the sheet said how
         the invoice gets to them. Its own sheet has Email and Copy link. -->
    <span class="quick-text-inv">
      <Button variant="secondary" size="md" onclick={() => { const to = linkedInvoice.id; close(); openInvoice(to); }}>
        {#snippet icon()}<Icon name="invoices" size={14} />{/snippet}
        {#snippet children()}Send invoice #{linkedInvoice.num ?? linkedInvoice.id}{/snippet}
      </Button>
    </span>
  {/if}
{/snippet}

<Modal bind:open={() => open, (v) => { if (!v) close(); }} title="" size="lg" onclose={close}>
  {#snippet children()}
    {#if job}
      <DrillShell
        accent={isDone ? 'green' : isConf ? 'indigo' : 'amber'}
        eyebrow={dayWithYear(job.date) + (job.time ? ' · ' + fmtTime(job.time) : '')}
        title={c ? c.name : (job.service || 'Job')}
        avatarText={c ? initials(c.name) : null}
        avatarColor={c ? colorFor(c.name) : null}
        amount={moneyExact(canEdit ? headlineAmount : myCut)}
        amountSub={!canEdit ? 'your pay' : headlineAmount === 0 ? 'no charge' : (isPaid ? 'paid' : (linkedInvoice ? 'owing · invoice #' + (linkedInvoice.num ?? linkedInvoice.id) : (isDone ? 'unpaid' : (hstRate() > 0 && includeHstByDefault() ? 'before ' + (taxLabel() || 'tax') : 'not invoiced yet'))))}
        bind:active={tab}
        tabs={tabsDef}
        facts={[
          // WHO is the title and WHEN the eyebrow — the same identity block the
          // quote and invoice sheets open with. Phone and address are not facts
          // here any more: the reach strip under the hero makes them things you
          // tap (call, text, directions) instead of a fourth copy to read.
          { label: 'Service',  value: job.service || '—', wrap: true },
          { label: 'Crew',     value: (cleaners.length === 0 && (!job.cleaner || isOwner(job.cleaner))) ? 'Just you' : job.cleaner ? displayCleaner(job.cleaner) : 'Unassigned' },
          { label: 'Duration', value: job.dur ? hoursWord(job.dur) : '—' }
        ]}
        menuItems={canEdit ? [
          { key: 'open-client', label: 'Open client',    icon: 'client', onclick: () => { if (c) { const to = c.id; close(); onClient?.(to); } } },
          ...(linkedInvoice ? [{ key: 'open-invoice', label: 'Open linked invoice', icon: 'invoices', onclick: () => { const to = linkedInvoice.id; close(); openInvoice(to); } }] : []),
          { key: 'duplicate',   label: 'Duplicate job',  icon: 'copy',   onclick: async () => {
              try {
                const nowIso = new Date().toISOString();
                const who = viewerName();
                const {
                  lastEditedBy: _x1, lastEditedAt: _x2,
                  completedBy: _x3, completedAt: _x4,
                  paidAt: _x5, cashCollector: _x6, completionNotes: _x7, rating: _x8,
                  ...clean
                } = job;
                const copy = {
                  ...clean,
                  status: 'scheduled', payStatus: 'unpaid', paid: false, payMethod: '',
                  createdAt: nowIso, createdBy: who,
                  lastEditedAt: nowIso, lastEditedBy: who,
                  _createdAt: nowIso, _createdBy: 'v2-duplicate'
                };
                await patchData((raw) => ({ jobs: [...(raw.jobs || []), { ...copy, id: nextId(raw, 'jobs') }] }));
                toast.success('Duplicated · new draft created');
              } catch (e) { toast.error(actionFailed('duplicate this job', e)); }
            } },
          { key: 'delete', label: 'Delete job', icon: 'trash', danger: true, onclick: () => { confirmDelete = true; tab = 'actions'; } }
        ] : []}
      >
        {#snippet statusRow()}
          <!-- ONE pill vocabulary: flat, hairline-edged, sentence case. State
               is a 6px dot — no filled green/amber capsules in the hero.
               A job IN FLIGHT says where it is, not what it was booked as:
               "Scheduled" on a crew that is already on site is a lie the hero
               used to tell for the whole length of a clean. -->
          {#if !isDone && (hasStarted || hasArrived || hasOmw)}
            <span class="pill pill-live" data-tone="cobalt">
              <i class="pd pd-live"></i>{hasStarted ? 'Working' : hasArrived ? 'On site' : 'On the way'}
            </span>
          {:else}
            <span class="pill" data-tone={isDone ? 'green' : isConf ? 'cobalt' : 'neutral'}>
              <i class="pd"></i>{#if isDone}Done{:else if isConf}Confirmed{:else}Scheduled{/if}
            </span>
          {/if}
          {#if isPaid && isJobCash(job)}
            <CashBadge job={job} variant="chip" showAmount={true} showCollector={true} />
          {:else if isPaid}
            <span class="pill" data-tone="green"><i class="pd"></i>Paid{job.payMethod ? ' · ' + methodWord(job.payMethod) : ''}</span>
          {/if}
          <!-- Crew and duration are NOT repeated here — the facts rail 40px
               below carries both. The hero states only what the rail can't:
               lifecycle, payment, and whether this visit came off a plan. -->
          {#if job.recurringSeriesId}<span class="pill" data-tone="cobalt" title="Booked from a recurring plan"><i class="pd"></i>Recurring</span>{/if}
        {/snippet}

        {#snippet primary()}
          {#if !isDone}
            <!-- ONE primary: the NEXT RUNG. On my way → I'm here → Start →
                 Mark done. Everything else in this row is a peer. The old hero
                 made "Mark Done" the cobalt button on every open job and put
                 arrival in secondary grey — which is exactly how a job gets
                 closed from the truck with no time-on-site ever recorded. -->
            {#if nextStep}
              <Button
                variant="primary" size="md"
                loading={busy === nextStep.key}
                disabled={!!busy && busy !== nextStep.key}
                onclick={nextStep.run}
              >
                {#snippet icon()}<Icon name={nextStep.icon} size={14} />{/snippet}
                {#snippet children()}{nextStep.label}{/snippet}
              </Button>
            {/if}
            <!-- Navigate — turn-by-turn directions to the job. The one thing
                 crew does before every clean; deep-links the phone's maps app. -->
            {#if jobAddress}
              <Button variant="secondary" size="md" onclick={openDirections}>
                {#snippet icon()}<Icon name="map-pin" size={14} />{/snippet}
                {#snippet children()}Navigate{/snippet}
              </Button>
            {/if}
          {/if}
          <!-- On a phone the two rungs above ARE the commit bar; everything
               below is a peer and reads as a normal row in the body instead
               of a 42px sliver. On desktop nothing moves. -->
          {#if !sheetPhone}
            {@render jobPeers()}
            {@render jobPay()}
            {@render jobTextInvoice()}
          {:else if isDone}
            <!-- A finished job is waiting on exactly one thing: the money. -->
            {@render jobPay()}
          {/if}
        {/snippet}

        {#snippet children()}
          <!-- ═══ DID IT LAND? ═══════════════════════════════════════════
               patchData patches local state first and awaits Firestore
               second, so a failed write leaves this screen showing a state
               the server has never heard of. On rural cell signal that is
               the ordinary case, not the edge case. Neither of these is
               dismissable by time — they hold until the write lands. -->
          {#if failed}
            <div class="wire" data-tone="bad" role="alert">
              <i class="pd wire-dot"></i>
              <div class="wire-text">
                <strong>"{failed.label}" didn't reach the server.</strong>
                <span class="wire-sub">This screen is showing it locally — nobody else can see it yet. {failed.message}</span>
              </div>
              <button class="wire-act" type="button" disabled={retrying} onclick={retryFailed}>
                {retrying ? 'Retrying…' : 'Retry'}
              </button>
              <button class="wire-x" type="button" title="Dismiss" aria-label="Dismiss" onclick={() => failed = null}>
                <Icon name="close" size={12} />
              </button>
            </div>
          {:else if slowStep}
            <div class="wire" data-tone="wait" role="status">
              <i class="pd wire-dot"></i>
              <div class="wire-text">
                <strong>Still saving "{slowStep.label}"…</strong>
                <span class="wire-sub">Weak signal. Keep this open until it lands.</span>
              </div>
            </div>
          {/if}

          <!-- The second tap on the one step with consequences. -->
          {#if doneConfirm && doneGuard}
            <div class="wire" data-tone="ask" role="alertdialog" aria-label="Confirm mark done">
              <i class="pd wire-dot"></i>
              <div class="wire-text">
                <strong>{doneGuard.head}</strong>
                <span class="wire-sub">{doneGuard.sub}</span>
              </div>
              <button class="wire-act" type="button" disabled={busy === 'done'} onclick={doMarkDone}>
                {busy === 'done' ? 'Marking…' : isFutureDated ? 'Mark done today' : 'Mark done anyway'}
              </button>
              <button class="wire-x" type="button" title="Cancel" aria-label="Cancel" onclick={() => doneConfirm = false}>
                <Icon name="close" size={12} />
              </button>
            </div>
          {/if}

          <!-- Standing advisories: real holes in the record, not confirms.
               Gated to today-or-earlier — a job booked three weeks out with no
               crew yet is ordinary dispatch, and shouting about it on every
               future row is how a warning stops being read. -->
          {#if !isDone && noCrew && canEdit && !isFutureDated}
            <div class="wire" data-tone="ask" role="status">
              <i class="pd wire-dot"></i>
              <div class="wire-text">
                <strong>No crew assigned.</strong>
                <span class="wire-sub">Assign someone below — a job completed with nobody on it snapshots a payout with no owner and never reaches anyone's pay page.</span>
              </div>
            </div>
          {/if}
          {#if missingInvoice && canEdit}
            <div class="wire" data-tone="ask" role="status">
              <i class="pd wire-dot"></i>
              <div class="wire-text">
                <strong>Done, but no invoice exists.</strong>
                <span class="wire-sub">Completing a job creates one — this trail is broken, so nothing is billing the client for {moneyExact(job.total)}.</span>
              </div>
            </div>
          {/if}

          {#if showBookNext && jobSeries}
            <!-- Recurring flywheel: just completed a standing-plan visit —
                 book the next one right here, no trip back to the client. -->
            <div class="booknext" role="status">
              <i class="pd booknext-eye" data-tone="cobalt"></i>
              <span class="booknext-text">
                Recurring · <strong>{jobSeries.service}</strong>. Book the next visit for
                <strong>{jobSeries.nextDate ? relativeDay(jobSeries.nextDate) : 'next cycle'}</strong>?
              </span>
              <button class="booknext-act primary" type="button" disabled={bookNextBusy} onclick={doBookNext}>
                <Icon name="calendar" size={12} /> Book next
              </button>
              <button class="booknext-x" type="button" title="Not now" onclick={() => showBookNext = false}>
                <Icon name="close" size={12} />
              </button>
            </div>
          {/if}

          <!-- ═══ WHO AND WHERE, ONCE ════════════════════════════════════
               The address you tap for directions and the three ways to reach
               them, right under the hero. It replaces four copies of the
               phone number and three of the address that were spread down
               the sheet (facts rail, conversation panel, contact chips). -->
          {#if tab === 'overview' && (jobAddress || c?.phone || (c?.email && canEdit))}
            <div class="reach">
              {#if jobAddress}
                <a class="reach-addr" href={mapsUrl(jobAddress)} target="_blank" rel="noopener">
                  <Icon name="map-pin" size={15} />
                  <span class="reach-addr-text">{jobAddress}</span>
                  <Icon name="chevron-right" size={14} />
                </a>
              {/if}
              {#if c?.phone || (c?.email && canEdit)}
                <div class="reach-acts">
                  {#if c?.phone}
                    <a class="reach-btn reach-call" href={'tel:' + c.phone}><Icon name="phone" size={15} /><span>{formatPhone(c.phone)}</span></a>
                    <a class="reach-btn" href={'sms:' + c.phone}><Icon name="messages" size={15} /><span>Text</span></a>
                  {/if}
                  {#if c?.email && canEdit}
                    <a class="reach-btn" href={'mailto:' + c.email} title={c.email}><Icon name="mail" size={15} /><span>Email</span></a>
                  {/if}
                </div>
              {/if}
            </div>
          {/if}

          <!-- The ladder's peers, on a phone. The commit bar downstairs is one
               row of equal shares, so a seventh control there is a 42px sliver
               with its label cut off. Here they get full width and a 44px
               target, directly under the hero, on every tab — the same reach
               the hero row gives them on desktop. -->
          <!-- Not on the Actions tab: it has the full Status and Payment rows,
               and the quick row above them put every button on the screen
               twice. -->
          {#if sheetPhone && tab !== 'actions' && (!isDone || (!isPaid && linkedInvoice && canEdit))}
            <div class="sheet-peers">
              {@render jobPeers()}
              {#if !isDone}{@render jobPay()}{/if}
              {@render jobTextInvoice()}
            </div>
          {/if}

          {#if tab === 'overview'}
            <!-- The customer asked for another day from their page. -->
            <DayAsk {job} client={c} />
            <!-- The brain, job-aware: "sounds like a yes" → Confirm this job;
                 "can we do friday instead" → Move job to Fri, one tap. Quiet
                 when there's no conversation yet — the reach strip above is
                 the way to start one. -->
            {#if c}
              <ThreadIntel clientId={c.id} context="job" {job} quietWhenEmpty={true} />
            {/if}

            <!-- THE WORK FIRST. What "done" means, what else was seen, the
                 customer's signature and the photos are what a crew opens this
                 for on site; the record of how the job went sits under them. -->
            <JobChecklist {job} />
            {#if hasArrived || hasStarted || isDone || canEdit || job.spotted}
              <SpottedWork {job} client={c} />
            {/if}
            {#if hasStarted || isDone || job.signoff}
              <SignOff {job} client={c} />
            {/if}
            {#if hasArrived || hasStarted || isDone}
              <PhotoStrip jobId={job.id} canDelete={canEdit} />
            {/if}

            <!-- ═══ THE STORY ═══════════════════════════════════════════════
                 Eight rungs, read straight off stamps that already exist. A
                 filled dot happened; a hollow one hasn't yet; an amber one was
                 stepped over. Nothing here writes — this is the record telling
                 you what became of this job and who did it. -->
            <section class="story" aria-label="Job lifecycle">
              <ol class="lc">
                {#each lifecycle as s (s.key)}
                  <li class="lc-step" data-state={s.state} class:is-live={s.live}>
                    <span class="lc-dot" aria-hidden="true"></span>
                    <span class="lc-label">{s.label}</span>
                    <span class="lc-when">
                      {#if s.at}{stampOf(s.at)}
                      {:else if s.state === 'unstamped'}not recorded
                      {:else if s.state === 'skipped'}never
                      {:else if s.live}next
                      {:else}—{/if}
                    </span>
                    {#if s.who || s.sub}
                      <span class="lc-who" class:is-unknown={!s.by && !!s.who}>{[s.who, s.sub].filter(Boolean).join(' · ')}</span>
                    {/if}
                  </li>
                {/each}
              </ol>
              <!-- WHAT THE RECORD CANNOT TELL YOU. Three different holes, three
                   different sentences — collapsing them into one "incomplete"
                   badge is how a real gap stops being read. Each names the
                   rungs it is talking about, so the line is checkable. -->
              <!-- (With no crew, going straight to Done is how a one-person
                   business works — not a hole in anyone's record.) -->
              {#if skipped.length > 0 && cleaners.length > 0 && canEdit}
                <p class="lc-note">
                  <i class="pd" data-tone="amber"></i>The job moved past
                  <strong>{skipped.map(s => s.label.toLowerCase()).join(', ')}</strong>
                  without ever recording {skipped.length === 1 ? 'it' : 'them'}.
                </p>
              {/if}
              {#if unstamped.length > 0 && canEdit}
                <p class="lc-note">
                  <i class="pd" data-tone="amber"></i>The record says
                  <strong>{unstamped.map(s => s.label.toLowerCase()).join(', ')}</strong>
                  happened, but never says when — no time was written down.
                </p>
              {/if}
              {#if unnamed.length > 0 && canEdit}
                <p class="lc-note">
                  <i class="pd" data-tone="amber"></i>Nobody is stamped on
                  <strong>{unnamed.map(s => s.label.toLowerCase()).join(', ')}</strong>.
                  {#if job.cleaner}{displayCleaner(job.cleaner)} is assigned to this job — that is who it was probably, not who the record proves it was.{:else}No crew is assigned to this job either.{/if}
                </p>
              {/if}
              <!-- One hairline row, no chart: the ladder says the money
                   arrived, this says what was left after the crew cut and
                   the sales cut. Ink-first figure, provenance beside it. -->
              {#if econ}
                <p class="kept">
                  <span class="kept-label">Kept</span>
                  <span class="kept-figure num">{moneyExact(econ.grossProfit)}</span>
                  {#if econ.margin != null}<span class="kept-sub">· {Math.round(econ.margin * 100)}%</span>{/if}
                  {#if econ.ownerRun}<span class="kept-sub">· you ran it</span>{/if}
                </p>
              {/if}
            </section>

            <div class="grid-2">
              <section class="block">
                <!-- For the crew, the hero and facts already say who, when, how
                     long and what; their block is the money. The office keeps
                     the editable schedule. -->
                <h4>{canEdit ? 'Schedule' : 'Your pay'}</h4>
                <dl class="kv">
                  {#if canEdit}
                  <dt>Client</dt>
                  <dd>
                    {#if c}
                      {#if canEdit}
                        <button class="link" type="button" onclick={() => { const to = c.id; close(); onClient?.(to); }}>{c.name} →</button>
                      {:else}
                        <span>{c.name}</span>
                      {/if}
                      {#each (Array.isArray(c.tags) ? c.tags : []).slice(0, 3) as tag (tag)}
                        <span class="jd-tag">{tag}</span>
                      {/each}
                    {:else}<span class="dim">(unlinked)</span>{/if}
                  </dd>
                  <dt>Date</dt>
                  <dd>
                    {#if canEdit}
                      <InlineEdit type="date" value={job.date} onsave={saveDate} format={(v) => v ? dayLabel(v) : '—'} />
                    {:else}
                      <span>{relativeDay(job.date)}</span>
                    {/if}
                  </dd>
                  <dt>Time</dt>
                  <dd>
                    {#if canEdit}
                      <InlineEdit type="time" value={job.time} onsave={saveTime} format={(v) => v ? fmtTime(v) : '—'} />
                    {:else}
                      <span class="mono">{fmtTime(job.time) || '—'}</span>
                    {/if}
                  </dd>
                  <dt>Duration</dt>
                  <dd>
                    {#if canEdit}
                      <InlineEdit type="number" value={job.dur} onsave={saveDur} format={(v) => v ? hoursWord(v) : '—'} />
                    {:else}
                      <span>{job.dur ? hoursWord(job.dur) : '—'}</span>
                    {/if}
                  </dd>
                  <dt>Service</dt>
                  <dd>
                    {#if canEdit}
                      <InlineEdit value={job.service} onsave={saveService} placeholder="(none)" />
                    {:else}
                      <span>{job.service || '—'}</span>
                    {/if}
                  </dd>
                  {/if}
                  <dt>Total</dt>
                  <dd>
                    {#if canEdit}
                      <InlineEdit type="number" value={job.total} onsave={saveTotal} format={(v) => moneyExact(v)} />
                    {:else}
                      <span class="num">{moneyExact(job.total)}</span>
                    {/if}
                  </dd>
                  {#if !canEdit && myPct > 0}
                    <dt>My pay</dt>
                    <dd class="num"><span class="my-pay">{moneyCents(myCut)}</span> <span class="dim nowrap">· {myPct}% of the total</span></dd>
                  {/if}
                  {#if canEdit && (Number(job.total) || 0) > 0 && (crewPaid || saleCutDollars > 0 || jobCostTotal > 0)}
                    <!-- What this job actually DOES. The gross is the least
                         interesting number on the record; the split is the one
                         that gets read. Runs on the same jobCut / salesCut
                         helpers as the Crew and Profit pages, so the three
                         surfaces cannot drift apart. -->
                    <dt>Splits</dt>
                    <dd class="kv-wide">
                      <span class="split">
                        {#if crewPaid}
                        <span class="split-part">
                          <span class="split-k">crew · {displayCleaner(job.cleaner)}</span>
                          <span class="split-v num">{splitMoney(myCut)}</span>
                        </span>
                        {/if}
                        {#if saleCutDollars > 0}
                          <span class="split-part">
                            <span class="split-k">sales</span>
                            <span class="split-v num">{splitMoney(saleCutDollars)}</span>
                          </span>
                        {/if}
                        {#if jobCostTotal > 0}
                          <span class="split-part">
                            <span class="split-k">costs</span>
                            <span class="split-v num">{splitMoney(jobCostTotal)}</span>
                          </span>
                        {/if}
                        <span class="split-part split-keep">
                          <span class="split-k">business keeps</span>
                          <span class="split-v num">{splitMoney(businessKeeps)}</span>
                        </span>
                      </span>
                    </dd>
                  {/if}
                  {#if canEdit}
                    <!-- What this job cost beyond the crew: materials, the dump
                         fee. One tap to add one, from the driveway. -->
                    <dt>Costs</dt>
                    <dd class="kv-wide">
                      {#if jobCosts.length > 0}
                        <ul class="jc-list">
                          {#each jobCosts as e (e.id)}
                            <li class="jc-row"><span class="jc-what">{e.note || categoryLabel(e.category)}</span><span class="jc-amt num">{moneyExact(expenseAmount(e))}</span></li>
                          {/each}
                        </ul>
                      {/if}
                      <button class="link jc-add" type="button" onclick={() => window.dispatchEvent(new CustomEvent('quickadd:expense', { detail: { jobId: job.id } }))}>+ Add a cost</button>
                    </dd>
                  {/if}
                  {#if canEdit}
                    <!-- The linked invoice, one tap away — before this the only
                         path was the overflow menu, and its paid state was
                         invisible from the job. The empty states matter as
                         much as the link: an invoice that never got created is
                         a client who never got billed. -->
                    <dt>Invoice</dt>
                    <dd>
                      {#if linkedInvoice}
                        <button class="link" type="button" onclick={() => { const to = linkedInvoice.id; close(); openInvoice(to); }}>
                          #{linkedInvoice.num ?? linkedInvoice.id} · {moneyExact(Number(linkedInvoice.grand) || Number(linkedInvoice.total) || 0)} · {isInvoicePaid(linkedInvoice) ? 'paid' : 'open'} →
                        </button>
                      {:else if isDone}
                        <span class="dim">none — nothing is billing this client</span>
                      {:else}
                        <span class="dim">created when the job is marked done</span>
                      {/if}
                    </dd>
                  {/if}
                  <!-- Arrived and Started are NOT repeated here. The lifecycle
                       rail above already states both, through stampOf (which
                       dates a stamp that isn't from today) and displayCleaner
                       (which prints a person, not a raw `arrivedBy` string).
                       Two readouts of one fact, one of them worse, is how the
                       rail and the facts list start disagreeing. Time on site
                       stays: it is the one fact the rail does not state. -->
                  {#if timeOnSite != null}
                    <dt>{isDone ? 'On site' : 'On site so far'}</dt>
                    <dd class="mono num"><span class="time-on-site">{fmtMinutes(timeOnSite)}</span>{job.startedAt && !isDone ? ' · working ' + fmtMinutes(elapsedSinceStart) : ''}</dd>
                  {/if}
                </dl>
              </section>

              <section class="block">
                {#if canEdit}
                  <h4>Crew</h4>
                  {#if cleaners.length === 0 && (!job.cleaner || isOwner(job.cleaner))}
                    <!-- One "— unassign" chip on an unassigned job is not a
                         choice. Say how to get one. -->
                    <p class="crew-none">Just you for now. <a href="#/crew" onclick={() => close()}>Add your crew</a> to put someone on it.</p>
                  {:else}
                  <div class="cleaner-pills">
                    {#each cleaners as cn (cn)}
                      <button
                        class="cn-pill"
                        class:active={String(editCleaner || '').toLowerCase() === cn.toLowerCase()}
                        disabled={busy === 'reassign'}
                        onclick={async () => { editCleaner = cn; await doReassign(); }}
                        type="button"
                      >{cn}</button>
                    {/each}
                    <button
                      class="cn-pill"
                      class:active={!editCleaner}
                      disabled={busy === 'reassign'}
                      onclick={async () => { editCleaner = ''; await doReassign(); }}
                      type="button"
                    >Unassign</button>
                  </div>
                  {/if}
                {/if}

                <h4 class:mt={canEdit}>{canEdit ? 'Notes' : 'Job notes'}</h4>
                {#if canEdit}
                  <InlineEdit type="textarea" value={job.notes} onsave={saveNotes} placeholder="Add notes" />
                {:else if job.notes}
                  <p class="cleaner-notes">{job.notes}</p>
                {:else}
                  <p class="dim">No notes.</p>
                {/if}

                {#if isDone}
                  <h4 class="mt">Completion notes</h4>
                  <InlineEdit type="textarea" value={job.completionNotes} onsave={saveCompletionNotes} placeholder="What happened on this job?" />

                  <h4 class="mt">Rating</h4>
                  <div class="star-row">
                    {#each [1,2,3,4,5] as star}
                      <button type="button" class="star-btn" class:on={(Number(job.rating) || 0) >= star} onclick={() => saveRating(star)} aria-label={'Rate ' + star}>
                        <Icon name={(Number(job.rating) || 0) >= star ? 'star-fill' : 'star'} size={14} />
                      </button>
                    {/each}
                    {#if Number(job.rating) > 0}
                      <button type="button" class="star-clear" onclick={() => saveRating(0)}>clear</button>
                    {/if}
                  </div>
                {/if}

                {#if canEdit}
                  <h4 class="mt">Pay &amp; record</h4>
                  <dl class="kv">
                    <!-- Only when there is someone to credit: with no salespeople
                         on commission every job is in-house, and one chip that
                         says so is a question nobody asked. -->
                    {#if SALES_SEGMENTS.length > 1 || activeSegmentKey !== 'owner'}
                    <dt>Sold by</dt>
                    <dd class="kv-wide">
                      <div class="sb-switcher" role="radiogroup" aria-label="Sold by">
                        {#each SALES_SEGMENTS as seg (seg.key)}
                          <button
                            type="button"
                            class="sb-seg"
                            class:active={activeSegmentKey === seg.key}
                            data-tone={seg.key === 'owner' ? 'neutral' : seg.channel === 'online' ? 'cobalt' : 'amber'}
                            role="radio"
                            aria-checked={activeSegmentKey === seg.key}
                            onclick={() => chooseSegment(seg)}
                          >
                            <span class="sb-label">{seg.label}</span>
                            {#if seg.pct > 0}<span class="sb-pct mono num">{Math.round(seg.pct * 100)}%</span>{/if}
                          </button>
                        {/each}
                      </div>
                      {#if needsPick}
                        <p class="sb-warn"><i class="pd" data-tone="amber"></i>Legacy value <code>{soldByRaw}</code> isn't paying commission — pick a channel above.</p>
                      {:else if saleAttr}
                        {@const pct = Math.round(salesPctFor(saleAttr.person, saleAttr.channel) * 100)}
                        <p class="sb-confirm">Commission: <strong>{moneyExact(saleCutDollars)}</strong> ({pct}% of {moneyExact(Number(job.total) || 0)})</p>
                      {:else}
                        <p class="sb-confirm sb-confirm-neutral">No commission · in-house sale</p>
                      {/if}
                    </dd>
                    {/if}
                    {#if isDone}
                      <dt>Completed by</dt>
                      <dd>{job.completedBy || '—'}{job.completedAt ? ' · ' + relativeDay(job.completedAt) : ''}</dd>
                    {/if}
                    {#if job.cleanerPctApplied || job.cleanerPayout || (job.cleaner && job.total)}
                      {@const currentPct = pctForCleaner(job.cleaner)}
                      {@const snapshotPct = Number(job.cleanerPctApplied) || null}
                      {@const computedCut = (Number(job.total) || 0) * currentPct}
                      {@const hourly = job.cleanerPayBasis === 'hourly' ? (Number(job.cleanerRateApplied) || 0) : (!isDone ? hourlyRateFor(job.cleaner) : 0)}
                      {@const mismatch = !hourly && snapshotPct != null && Math.abs(snapshotPct - currentPct) > 0.001}
                      <dt>Crew payout</dt>
                      <dd class="kv-wide">
                        <div class="payout-row">
                          <span class="num">
                            {#if hourly > 0}
                              {moneyCents(jobCut(job))}
                              <span class="dim">{' · '}{Number(job.cleanerHoursApplied) || jobHours(job)} h × {moneyExact(hourly)}/h{isDone ? '' : ' as booked'}</span>
                              {#if isDone && canEdit && !hoursEditing}
                                <button class="hours-link" type="button" onclick={editHours}>Change hours</button>
                              {/if}
                            {:else}
                              {moneyCents(job.cleanerPayout || (Number(job.total) * (Number(job.cleanerPctApplied) || currentPct)))}
                              {#if job.cleanerPctApplied}
                                <span class="dim">{' · '}{Math.round(Number(job.cleanerPctApplied) * 100)}%, set when done</span>
                              {:else}
                                <span class="dim">{' · '}{Math.round(currentPct * 100)}% of the total</span>
                              {/if}
                            {/if}
                          </span>
                        </div>
                        {#if hoursEditing}
                          <div class="hours-edit">
                            <label for="jd-hours" class="dim">Hours worked</label>
                            <input id="jd-hours" class="hours-in" type="text" inputmode="decimal" bind:value={hoursDraft} />
                            <Button variant="secondary" size="sm" loading={busy === 'hours'} onclick={saveHours}>
                              {#snippet children()}Save{/snippet}
                            </Button>
                            <button class="hours-link" type="button" onclick={() => { hoursEditing = false; }}>Cancel</button>
                          </div>
                        {/if}
                        {#if mismatch && canEdit}
                          <!-- Snapshot/current pct mismatch — common when the
                               legacy admin app stamped the wrong rate at
                               done-time (the Windfall jobs that paid Duk
                               the wrong %). One-click fix re-snapshots
                               using the current pctForCleaner. -->
                          <div class="payout-fix">
                            <div class="pf-text">
                              <i class="pd" data-tone="amber"></i>
                              <strong>Rate mismatch:</strong>
                              snapshot was <code>{Math.round(snapshotPct * 100)}%</code>
                              but {job.cleaner}'s current rate is <code>{Math.round(currentPct * 100)}%</code>.
                              Refreshing pays {moneyExact(computedCut)} (Δ {moneyExact(computedCut - (Number(job.cleanerPayout) || 0))}).
                            </div>
                            <Button variant="secondary" size="sm" loading={busy === 'refresh-pct'} onclick={doRefreshPayout}>
                              {#snippet icon()}<Icon name="check" size={12} />{/snippet}
                              {#snippet children()}Refresh to {Math.round(currentPct * 100)}%{/snippet}
                            </Button>
                          </div>
                        {/if}
                      </dd>
                    {/if}
                    {#if job.lastEditedBy}
                      <dt>Last edit</dt>
                      <dd class="dim">{job.lastEditedBy}{job.lastEditedAt ? ' · ' + relativeDay(job.lastEditedAt) : ''}</dd>
                    {/if}
                  </dl>
                {/if}
              </section>
            </div>
          {/if}

          {#if tab === 'actions' && canEdit}
            <section class="block">
              <h4>Status</h4>
              {#if isDone}
                <!-- REOPEN — the inverse that never existed. A mis-tapped
                     "Mark done" used to be permanent: the only way back was
                     deleting the job, which takes the record and the invoice
                     with it. Clearing the done-time money snapshots is the
                     load-bearing half — leaving a stale cleanerPayout behind
                     is how a reopened job keeps paying last month's rate. -->
                <p class="dim">
                  Completed{job.completedAt ? ' ' + relativeDay(job.completedAt) : ''}{job.completedBy ? ' by ' + job.completedBy : ''}.
                </p>
                {#if isPaid}
                  <p class="dim">Paid, so it can't be reopened — unmark paid below first.</p>
                {:else if confirmReopen}
                  <ConfirmInline
                    bind:open={confirmReopen}
                    label={'Reopen this job? Completion time, crew payout snapshot and sales commission snapshot are cleared'
                      + (linkedInvoice ? '. Invoice #' + (linkedInvoice.num ?? linkedInvoice.id) + ' stays — close it from the invoice itself.' : '.')}
                    confirmLabel="Reopen"
                    cancelLabel="Cancel"
                    onconfirm={doReopen}
                  />
                {:else}
                  <div class="action-row">
                    <Button variant="secondary" size="md" loading={busy === 'reopen'} disabled={!!busy} onclick={() => confirmReopen = true}>
                      {#snippet icon()}<Icon name="arrow-left" size={14} />{/snippet}
                      {#snippet children()}Reopen job{/snippet}
                    </Button>
                  </div>
                {/if}
              {:else}
                <div class="action-row">
                  <Button variant="primary" size="md" loading={busy === 'done'} disabled={!!busy && busy !== 'done'} onclick={requestMarkDone}>
                    {#snippet children()}Mark done{/snippet}
                  </Button>
                  <Button variant="secondary" size="md" disabled={!!busy} onclick={doToggleConfirm}>
                    {#snippet children()}{isConf ? 'Unconfirm' : 'Mark confirmed'}{/snippet}
                  </Button>
                </div>
              {/if}

              <h4 class="mt">Payment</h4>
              {#if isPaid}
                <p class="dim">
                  Paid{job.paidAt ? ' · ' + relativeDay(job.paidAt) : ''}{job.payMethod ? ' via ' + methodWord(job.payMethod) : ''}.
                </p>
                <!-- (The owner holding their own customer's cash is not money
                     the business owes back — no banner for that, and none on a
                     business with no crew to hold it.) -->
                {#if String(job.payMethod || '').toLowerCase() === 'cash' && cleaners.length > 0 && !isOwner(job.cashCollector)}
                  <!-- Cash collected banner — the most important piece of audit
                       data on a cash job. Sam needs to see at a glance WHO
                       pocketed the money so it offsets what we owe back to
                       them. Without this prominence the cash-collector
                       attribution was getting lost in a dim sentence. -->
                  <div class="cash-banner" data-tone={job.cashCollector ? 'ok' : 'warn'}>
                    <i class="pd cash-banner-dot"></i>
                    <div class="cash-banner-text">
                      {#if job.cashCollector}
                        <strong>{displayCleaner(job.cashCollector)} kept {moneyExact(job.total)} cash</strong>
                        <span class="cash-banner-sub">Offsets what we owe back · open their page to see the running ledger</span>
                      {:else}
                        <strong>Cash collected · no collector recorded</strong>
                        <span class="cash-banner-sub">Pick who pocketed it so it offsets their next payout</span>
                      {/if}
                    </div>
                  </div>
                {/if}
                <div class="action-row">
                  {#if !(job.payMethod === 'cash' && cleaners.length === 0)}
                  <Button variant="secondary" size="sm" disabled={!!busy} onclick={() => doMarkPaid('cash')}>
                    {#snippet icon()}<Icon name="edit" size={12} />{/snippet}
                    {#snippet children()}{job.payMethod === 'cash' ? 'Change collector' : 'Switch to cash'}{/snippet}
                  </Button>
                  {/if}
                  {#if job.payMethod !== 'etransfer'}
                    <Button variant="ghost" size="sm" disabled={!!busy} onclick={() => doMarkPaid('etransfer')}>{#snippet children()}Switch to E-transfer{/snippet}</Button>
                  {/if}
                  {#if job.payMethod !== 'cheque'}
                    <Button variant="ghost" size="sm" disabled={!!busy} onclick={() => doMarkPaid('cheque')}>{#snippet children()}Switch to Cheque{/snippet}</Button>
                  {/if}
                  {#if job.payMethod !== 'card'}
                    <Button variant="ghost" size="sm" disabled={!!busy} onclick={() => doMarkPaid('card')}>{#snippet children()}Switch to Card{/snippet}</Button>
                  {/if}
                  <Button variant="danger" size="sm" loading={busy === 'unpaid'} disabled={!!busy && busy !== 'unpaid'} onclick={doUnmarkPaid}>
                    {#snippet icon()}<Icon name="close" size={12} />{/snippet}
                    {#snippet children()}Unmark paid{/snippet}
                  </Button>
                </div>
              {:else}
                <!-- Four peers, not four primaries. A row of identical cobalt
                     buttons says "all of these are THE action"; they're one
                     choice with four answers, and the hero already carries
                     this drill's single primary CTA. -->
                <div class="action-row">
                  <Button variant="secondary" size="md" loading={busy === 'paid'} disabled={!!busy && busy !== 'paid'} onclick={() => doMarkPaid('cash')}>{#snippet children()}Cash{/snippet}</Button>
                  <Button variant="secondary" size="md" loading={busy === 'paid'} disabled={!!busy && busy !== 'paid'} onclick={() => doMarkPaid('etransfer')}>{#snippet children()}E-transfer{/snippet}</Button>
                  <Button variant="secondary" size="md" loading={busy === 'paid'} disabled={!!busy && busy !== 'paid'} onclick={() => doMarkPaid('cheque')}>{#snippet children()}Cheque{/snippet}</Button>
                  <Button variant="secondary" size="md" loading={busy === 'paid'} disabled={!!busy && busy !== 'paid'} onclick={() => doMarkPaid('card')}>{#snippet children()}Card{/snippet}</Button>
                </div>
              {/if}

              <h4 class="mt">Recurring schedule</h4>
              {#if job.recurring}
                <p class="dim">This job is the template for a recurring series · every {job.recurring.interval} days · created {relativeDay(job.recurring.createdAt)}</p>
              {/if}
              {#if !recurOpen}
                <Button variant="secondary" size="md" onclick={() => recurOpen = true}>
                  {#snippet icon()}<Icon name="calendar" size={14} />{/snippet}
                  {#snippet children()}{job.recurring ? 'Schedule more' : 'Make this recurring'}{/snippet}
                </Button>
              {:else}
                <div class="recur-form">
                  <p class="dim">Copies this job forward N times at the chosen interval. Same client, time, service, total.</p>
                  <div class="recur-presets" role="group" aria-label="How often">
                    {#each REPEAT_PRESETS as p (p.days)}
                      <button type="button" class="recur-preset" class:on={Number(recurInterval) === p.days} aria-pressed={Number(recurInterval) === p.days} onclick={() => recurInterval = p.days}>{p.label}</button>
                    {/each}
                  </div>
                  <div class="recur-grid">
                    <label>
                      <span>Every</span>
                      <input type="number" inputmode="numeric" enterkeyhint="done" bind:value={recurInterval} min="1" max="365" step="1" />
                      <span class="dim">days</span>
                    </label>
                    <label>
                      <span>How many</span>
                      <input type="number" inputmode="numeric" enterkeyhint="done" bind:value={recurCount} min="1" max="52" step="1" />
                      <span class="dim">{jobNoun({ plural: true })}</span>
                    </label>
                  </div>
                  <div class="recur-preview">
                    <span class="dim">Next:</span>
                    {#each [1, 2, 3].slice(0, Math.min(3, recurCount)) as n}
                      <span class="recur-chip">{isoOffsetDays(job.date, recurInterval * n) || '—'}</span>
                    {/each}
                    {#if recurCount > 3}<span class="dim">… +{recurCount - 3} more</span>{/if}
                  </div>
                  <div class="action-row">
                    <Button variant="ghost" size="sm" onclick={() => recurOpen = false}>{#snippet children()}Cancel{/snippet}</Button>
                    <Button variant="primary" size="sm" loading={recurBusy} onclick={scheduleRecurring}>
                      {#snippet icon()}<Icon name="check" size={12} />{/snippet}
                      {#snippet children()}Schedule {recurCount} {jobNoun({ plural: Number(recurCount) !== 1 })}{/snippet}
                    </Button>
                  </div>
                </div>
              {/if}

              <h4 class="mt">Danger</h4>
              {#if confirmDelete}
                <ConfirmInline
                  bind:open={confirmDelete}
                  label="Delete this job permanently?"
                  confirmLabel="Delete"
                  cancelLabel="Cancel"
                  onconfirm={doDelete}
                  danger={true}
                />
              {:else}
                <Button variant="danger" size="md" onclick={() => confirmDelete = true}>
                  {#snippet children()}Delete job{/snippet}
                </Button>
              {/if}
            </section>
          {/if}

          {#if tab === 'message'}
            {#if c?.phone}
              <SendComposer
                toPhone={c.phone}
                toName={c.name}
                context={{
                  name: greetClient(c),
                  date: job.date ? relativeDay(job.date) : '',
                  time: fmtTime(job.time) || '',
                  service: job.service || c.service || '',
                  total: moneyExact(job.total || 0)
                }}
                clientId={c.id}
                jobId={job.id}
                initialBody={linkedInvoice && isDone ? invoiceSmsBody : confirmSmsBody}
              />
            {:else}
              <!-- Not a dead end: name the missing field and hand over the
                   one screen that can fix it. -->
              <div class="empty">
                <p>No phone on file for this client — nothing to text yet.</p>
                {#if c && canEdit}
                  <Button variant="secondary" size="md" onclick={() => { const to = c.id; close(); onClient?.(to); }}>
                    {#snippet icon()}<Icon name="client" size={14} />{/snippet}
                    {#snippet children()}Open client to add a number{/snippet}
                  </Button>
                {/if}
              </div>
            {/if}
          {/if}

          {#if tab === 'activity'}
            <!-- THE TRAIL, rendered. `trail` is auditForJob (audit.js) — the
                 same reconstruction the client history and dashboard read, so
                 no two surfaces can tell different stories about this job.
                 The headline says up front how much of the story is provable:
                 a trail that counts its own holes is the only kind worth
                 reading. -->
            {#if trail.length > 0}
              <p class="trail-sum">
                <span class="nowrap">{trailStats.total} event{trailStats.total === 1 ? '' : 's'}</span>
                {#if trailStats.moneyRows > 0}
                  <span class="nowrap">{trailStats.moneyRows} moved money</span>
                {/if}
                {#if trailStats.gaps > 0}
                  <span class="nowrap trail-gaps"><i class="pd" data-tone="amber"></i>{trailStats.gaps} hole{trailStats.gaps === 1 ? '' : 's'} in the record</span>
                {/if}
              </p>
            {/if}
            <ActivityFeed events={trail} emptyLabel="Nothing stamped yet — confirming, arriving, finishing and getting paid all land here." />
          {/if}
        {/snippet}
      </DrillShell>
    {/if}
  {/snippet}

  <!-- No footer snippet. Modal's contract: a drill footer holds actions that
       COMMIT and nothing else. Dismissal already has three doors — the × in
       the header, the swipe down and hardware Back — so a ghost "Close" spent
       a whole row of thumb zone on a fourth, and on a phone it sat where the
       commit bar belongs. -->
</Modal>

<!-- amount + clientName are the picker's context line: "who is holding
     $340 of Blair's money" is the question it exists to answer, and a
     picker that shows neither made the crew guess which job it meant. -->
<CashCollectorPicker
  bind:open={ccpOpen}
  suggested={job?.cleaner || ''}
  amount={headlineAmount}
  clientName={c?.name || job?.clientName || ''}
  onpick={onCashCollected}
  oncancel={() => { pendingPayMethod = null; }}
/>

<style>
  .crew-none { margin: 0; font-size: var(--t-sm); color: var(--ink-3); }
  .recur-presets { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 10px; }
  .recur-preset {
    appearance: none; font: inherit; font-size: var(--t-xs); font-weight: 600;
    color: var(--ink-2); background: transparent; border: 1px solid var(--line-2);
    border-radius: 999px; padding: 5px 11px; min-height: 30px; cursor: pointer;
  }
  .recur-preset.on { color: var(--cwc-cobalt-2); border-color: var(--accent-edge); background: var(--accent-fill); }
  .crew-none a { color: var(--cwc-cobalt-2); }
  /* Editorial sections (.grid-2 / .block / .block h4) live in DrillShell —
     one grammar, one place, shared by every drill inside the shell. */
  .dim { color: var(--ink-3); font-size: var(--t-sm); }
  .nowrap { white-space: nowrap; }

  /* Quick facts live in DrillShell now — one rail, one set of cell widths,
     shared by every drill. */

  /* ── One dot vocabulary. Tone is a 6px dot — never a filled capsule. ── */
  .pd {
    display: inline-block; flex: none;
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-3);
  }
  .pd[data-tone="amber"]  { background: var(--amber); }
  .pd[data-tone="cobalt"] { background: var(--cwc-cobalt-2); }

  /* ── THE STORY — lifecycle rail ───────────────────────────────────────
     Eight rungs on one hairline. Each cell draws the segment leading AWAY
     from its own dot, so the rail stays continuous when the grid wraps to
     four- or two-up on a phone. Traversed segments carry the single cobalt;
     everything else is the same hairline the rest of the drill rules with. */
  .story {
    padding: var(--s-5) 0 var(--s-4);
    border-top: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    min-width: 0;
  }
  .lc {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(8, minmax(0, 1fr));
    gap: var(--s-4) var(--s-2);
    min-width: 0;
  }
  .lc-step {
    position: relative;
    padding-top: 18px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  /* NO RAIL. The rungs used to hang off a connecting hairline whose walked
     segments were painted cobalt — a progress bar by another name, which G3
     bans "including a 1px one". The rungs are a grid of facts now; each one
     leads with a mark saying what happened to it:
       recorded    a filled ink dot
       not yet     a hollow ring
       skipped     the amber dot (the one exception on the ladder)
       next        the accent dot — where this job is standing
     The live ring's halo goes too: a halo is a glow. */
  .lc-dot {
    position: absolute;
    top: 3px;
    left: 0;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: transparent;
    border: 1.5px solid var(--line-3);
    box-sizing: border-box;
  }
  .lc-step[data-state="hit"] .lc-dot     { background: var(--ink-2); border-color: var(--ink-2); }
  .lc-step[data-state="skipped"] .lc-dot { background: var(--amber); border-color: var(--amber); }
  .lc-step.is-live .lc-dot { background: var(--accent); border-color: var(--accent); }
  .lc-label {
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-1);
    letter-spacing: 0.01em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .lc-step[data-state="pending"] .lc-label { color: var(--ink-3); font-weight: 500; }
  .lc-step[data-state="skipped"] .lc-label { color: var(--ink-2); }
  .lc-when {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lc-step[data-state="pending"] .lc-when { color: var(--ink-4); }
  .lc-step[data-state="skipped"] .lc-when { color: var(--ink-1); }
  .lc-who {
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .lc-note { margin: 0; font-size: var(--t-label); color: var(--ink-2); line-height: 1.45; }
  .lc-note .pd { margin-right: 6px; vertical-align: 1px; }
  .lc-note strong { color: var(--ink-0); font-weight: 600; }

  /* The trail's headline (.trail-sum / .trail-gaps) lives in DrillShell —
     three drills render that line, so it is spelled once. */

  /* ── What the job KEPT. One hairline row under the ladder: the label
     names the figure, the figure is ink, everything after it is
     provenance. No bar, no chart — a single job has one number. ── */
  .kept {
    margin: var(--s-3) 0 0;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    display: flex;
    align-items: baseline;
    gap: 8px;
    flex-wrap: wrap;
    font-size: var(--t-sm);
  }
  .kept-label { color: var(--ink-2); font-weight: 600; }
  .kept-figure { color: var(--ink-0); font-weight: 600; }
  .kept-sub { color: var(--ink-3); }

  /* ── DID IT LAND? — write-state + guard strips ────────────────────────
     One shape for "the app is telling you something about this record right
     now". Flat panel fill + hairline; the tone is the 6px dot, never a wash. */
  .wire {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto;
    align-items: start;
    gap: 10px;
    padding: 10px 14px;
    margin-bottom: var(--s-4);
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
    background: var(--panel-fill);
  }
  .wire-dot { margin-top: 6px; flex: none; }
  .wire[data-tone="bad"]  .wire-dot { background: var(--negative); }
  .wire[data-tone="wait"] .wire-dot { background: var(--cwc-cobalt-2); }
  .wire[data-tone="ask"]  .wire-dot { background: var(--amber); }
  .wire-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .wire-text strong { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .wire-sub { font-size: var(--t-label); color: var(--ink-3); font-weight: 500; line-height: 1.45; }
  .wire-act {
    appearance: none; flex: none;
    background: transparent;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit; font-size: var(--t-label); font-weight: 600;
    padding: 7px 14px;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .wire-act:hover:not(:disabled) { background: var(--bg-3); border-color: var(--line-3); }
  .wire-act:disabled { opacity: 0.55; cursor: default; }
  .wire-x {
    appearance: none; flex: none;
    background: none; border: none; padding: 4px;
    color: var(--ink-3); cursor: pointer; display: inline-flex;
    transition: color var(--d-fast) var(--ease-out);
  }
  .wire-x:hover { color: var(--ink-0); }

  /* ── Money split — one line, three parts, all tabular ── */
  .split { display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: baseline; }
  .split-part { display: inline-flex; align-items: baseline; gap: 6px; white-space: nowrap; }
  .split-k { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); letter-spacing: 0.01em; }
  .split-v { font-size: var(--t-sm); font-weight: 600; color: var(--ink-2); }
  .split-keep .split-v { color: var(--ink-0); font-size: var(--t-md); }

  /* ── KV ledger rows — label left ink-3, value right ink-0 tabular, one
     hairline between pairs. Reads like a statement, not a form. ── */
  .kv { display: grid; grid-template-columns: minmax(78px, auto) minmax(0, 1fr); column-gap: var(--s-4); row-gap: 0; margin: 0; }
  /* One hairline per row: label and value stretch to the same height and
     the value cell runs to the edge, so the rule under "Date" and the rule
     under "Fri, Oct 16" are the same line (they used to sit at two heights,
     each only as wide as its own text). */
  .kv { column-gap: 0; }
  .kv dt, .kv dd { padding: 9px 0; border-top: 1px solid var(--line); align-self: stretch; min-width: 0; display: flex; align-items: center; }
  .kv dt { padding-right: var(--s-4); }
  .kv dt:nth-of-type(1), .kv dd:nth-of-type(1) { border-top: none; padding-top: 0; }
  .kv dt { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); text-transform: none; letter-spacing: 0.01em; white-space: nowrap; }
  .kv dd {
    margin: 0; font-size: var(--t-sm); color: var(--ink-0); font-weight: 500;
    text-align: right; justify-self: stretch; justify-content: flex-end; flex-wrap: wrap; gap: 4px 6px; max-width: 100%;
    overflow-wrap: anywhere; font-variant-numeric: tabular-nums;
  }
  /* Rows whose value is a control block (segmented switcher, payout repair
     card) take the full track and stay left-aligned — right-aligning a
     multi-line control is how ledgers stop reading like ledgers. */
  .kv dd.kv-wide { justify-self: stretch; text-align: left; display: block; }
  /* Ink-first numbers — the dt labels these; no tinted display figures. */
  .my-pay {
    color: var(--ink-0);
    font-weight: 600;
    font-size: var(--t-md);
    white-space: nowrap;
  }
  .time-on-site {
    color: var(--ink-0);
    font-weight: 600;
    font-size: var(--t-md);
    white-space: nowrap;
  }
  .quick-conf { display: contents; }
  @media (max-width: 720px) {
    .quick-conf.is-unconfirm { display: none; }
  }
  .quick-omw {
    display: inline-flex;
    align-items: center;
  }
  /* A secondary control, not a second accent — the primary cobalt button
     sits inches away, so this one reads as flat chrome. */
  .omw-btn {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-1);
    padding: 8px 14px;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .omw-btn:hover:not(:disabled) { background: var(--bg-3); color: var(--ink-0); }
  /* Disabled when they have opted out. The title says why on a pointer; the
     refusal toast says why on a thumb. */
  .omw-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  /* The refusal, in provenance ink: it explains a control, it is not one.
     Full-basis so it takes its own line in the wrapping actions row rather
     than squeezing the send buttons beside it. */
  .sms-blocked { flex-basis: 100%; min-width: 0; font-size: var(--t-xs); color: var(--ink-3); }
  .cleaner-notes {
    margin: 0;
    padding: var(--s-3);
    background: var(--panel-fill);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-1);
    white-space: pre-wrap;
    font-size: var(--t-sm);
    line-height: 1.5;
  }
  .link {
    appearance: none; background: transparent; border: none; color: var(--cwc-cobalt-2); cursor: pointer; font: inherit; padding: 0;
    text-decoration: none;
  }
  .link:hover { color: var(--accent); text-decoration: underline; }

  /* ONE pill vocabulary — flat, hairline-edged, sentence case. Tone is the
     leading dot; no filled semantic capsules competing with the hero money. */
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
    /* Atomic units — "Paid · cash", "Duk", "2h" never break mid-pill. */
    white-space: nowrap;
  }
  .pill[data-tone="green"]  .pd { background: var(--green); }
  .pill[data-tone="cobalt"] .pd { background: var(--cwc-cobalt-2); }
  /* No amber pill tone here any more — "Scheduled" is neutral (a booked job
     is not a warning), and the two states that DO earn a colour are green
     (done/paid) and cobalt (confirmed / in flight). */
  /* A job in flight. The ring is static — a job left open on a phone all
     afternoon must not be a pulsing beacon, and reduced-motion users get the
     identical treatment rather than a stripped-back one. */
  .pill-live .pd-live { background: var(--cwc-cobalt-2); box-shadow: 0 0 0 3px var(--accent-fill); }
  .jd-tag { display: inline-block; margin-left: 5px; font-size: var(--t-xs); font-weight: 600; padding: 1px 7px; border-radius: var(--r-sm); color: var(--ink-2); background: transparent; border: 1px solid var(--line-2); vertical-align: 1px; white-space: nowrap; }

  /* Recurring flywheel prompt — a true floating object (it carries its own
     action), so it keeps a card: flat panel fill, hairline, cobalt dot. */
  .booknext {
    display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
    padding: 10px 14px;
    margin-bottom: var(--s-4);
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
    background: var(--panel-fill);
    animation: bnIn 240ms var(--ease-out);
  }
  @keyframes bnIn { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: translateY(0); } }
  .booknext-eye { flex: none; }
  .booknext-text { font-size: var(--t-sm); color: var(--ink-1); flex: 1; min-width: 200px; }
  /* Service name + date are atomic — wrap between them, never inside. */
  .booknext-text strong { white-space: nowrap; }
  .booknext-act {
    appearance: none; display: inline-flex; align-items: center; gap: 6px;
    color: white; background: var(--accent-solid);
    border: none; padding: 7px 14px; border-radius: var(--r-md);
    font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  .booknext-act:hover { background: var(--accent-solid-hover); }
  .booknext-act:disabled { opacity: 0.6; cursor: default; }
  .booknext-x {
    appearance: none; background: none; border: none; padding: 4px;
    color: var(--ink-3); cursor: pointer; display: inline-flex;
    transition: color var(--d-fast) var(--ease-out);
  }
  .booknext-x:hover { color: var(--ink-0); }

  /* The ladder's peers as a body row — phones only (the block that renders
     it is gated on the same sheet signal). Open and hairline-ruled like
     every other band in this drill; no fill, no box. */
  .sheet-peers {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s-2);
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  .sheet-peers :global(button) { min-height: 44px; }
  /* The pay row leads its own line here — it is not hanging off a button
     row any more, so the divider rule that separated them is noise. */
  .sheet-peers .quick-pay {
    flex-basis: 100%;
    margin-left: 0;
    padding-left: 0;
    border-left: none;
    flex-wrap: wrap;
  }

  .quick-pay {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 var(--s-2);
    margin-left: var(--s-2);
    border-left: 1px solid var(--line);
  }
  .qp-label { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); text-transform: none; letter-spacing: 0.01em; margin-right: 2px; white-space: nowrap; }
  .qp-btn {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    padding: 4px 10px;
    border-radius: var(--r-md);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 600;
    cursor: pointer;
    transition: all var(--d-fast) var(--ease-out);
  }
  /* Solid fill under a white label → --accent-solid (AA); --cwc-cobalt is
     for rails, dots and text only. */
  .qp-btn:hover:not(:disabled) {
    color: white;
    background: var(--accent-solid);
    border-color: var(--accent-solid);
  }
  .qp-btn:disabled { opacity: 0.5; cursor: not-allowed; }

  .action-row { display: flex; gap: var(--s-2); flex-wrap: wrap; }

  /* Recurring composer — a true floating object (its own form + commit), so
     it keeps a card. Flat panel fill, hairline edge, no cobalt wash. */
  .recur-form {
    padding: var(--s-4);
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
    background: var(--panel-fill);
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    margin-top: var(--s-2);
  }
  .recur-grid { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-3); }
  .recur-grid label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-3);
    text-transform: none;
    letter-spacing: 0.01em;
  }
  .recur-grid input {
    appearance: none;
    background: var(--bg-0);
    border: 1px solid var(--line-2);
    border-radius: var(--r-sm);
    color: var(--ink-0);
    font: inherit;
    /* Fill the grid track — a number input's intrinsic width (~180px)
       otherwise overflows the 2-up grid on a 375px sheet. */
    width: 100%;
    min-width: 0;
    font-size: var(--t-md);
    font-weight: 600;
    padding: 8px 12px;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .recur-grid input:focus { outline: none; border-color: var(--accent-edge); }
  .recur-preview { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; font-size: var(--t-xs); }
  .recur-chip {
    font-size: var(--t-xs);
    background: transparent;
    border: 1px solid var(--line-2);
    padding: 3px 8px;
    border-radius: var(--r-sm);
    color: var(--ink-1);
    font-weight: 600;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  .cleaner-pills { display: flex; gap: 4px; flex-wrap: wrap; }

  .star-row { display: inline-flex; align-items: center; gap: 4px; }
  .star-btn {
    appearance: none;
    background: transparent;
    border: none;
    color: var(--ink-3);
    cursor: pointer;
    padding: 2px 4px;
    border-radius: 4px;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .star-btn:hover { background: var(--fill-hover); }
  .star-btn.on { color: var(--amber); }
  .star-clear {
    appearance: none;
    background: transparent;
    border: none;
    color: var(--ink-3);
    cursor: pointer;
    font: inherit;
    font-size: var(--t-xs);
    text-decoration: underline;
    margin-left: 6px;
  }
  .star-clear:hover { color: var(--ink-1); }
  .cn-pill {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    padding: 4px 12px;
    border-radius: var(--r-md);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .cn-pill:hover  { background: var(--bg-3); color: var(--ink-0); }
  /* Selected crew: the selected-control grammar (accent wash + edge). A
     solid cobalt button here was a second primary inside a sheet whose one
     primary is in the commit bar. */
  .cn-pill.active {
    color: var(--ink-0);
    background: var(--accent-fill);
    border-color: var(--accent-edge);
  }

  /* The reach strip: the address you tap for directions, then call / text /
     email as equal buttons — one row, thumb-sized, nothing to read twice. */
  .reach { display: flex; flex-direction: column; gap: var(--s-2); margin: var(--s-3) 0 var(--s-4); }
  .reach-addr {
    display: flex; align-items: center; gap: 10px;
    min-height: 48px; padding: 10px 14px;
    border: 1px solid var(--line-2); border-radius: var(--r-md);
    background: var(--bg-1); color: var(--ink-0); text-decoration: none;
    font-size: var(--t-sm); font-weight: 500; line-height: 1.35;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .reach-addr :global(svg:first-child) { color: var(--cwc-cobalt-2); flex: none; }
  .reach-addr :global(svg:last-child) { color: var(--ink-3); flex: none; margin-left: auto; }
  .reach-addr-text { min-width: 0; overflow-wrap: anywhere; }
  .reach-addr:hover { background: var(--bg-2, var(--bg-1)); border-color: var(--ink-4, var(--line-2)); }
  .reach-acts { display: flex; gap: var(--s-2); }
  .reach-btn {
    flex: 1 1 0; min-width: 0;
    display: inline-flex; align-items: center; justify-content: center; gap: 8px;
    min-height: 44px; padding: 0 12px;
    border: 1px solid var(--line-2); border-radius: var(--r-md);
    background: transparent; color: var(--ink-1); text-decoration: none;
    font-size: var(--t-sm); font-weight: 600; white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .reach-btn span { overflow: hidden; text-overflow: ellipsis; }
  .reach-call { flex-grow: 1.7; }
  .reach-btn:hover { background: var(--bg-1); color: var(--ink-0); }
  .reach-addr:focus-visible, .reach-btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .quick-text-inv { display: inline-flex; align-items: center; gap: var(--s-2); flex-wrap: wrap; }

  .empty {
    padding: var(--s-7); text-align: center; color: var(--ink-3);
    display: flex; flex-direction: column; align-items: center; gap: var(--s-3);
  }
  .empty p { margin: 0; }

  /* Cash collected banner — surfaces who's holding the cash on a cash-paid
     job. Flat panel fill + hairline; the two states (collector recorded vs
     missing) read from the dot alone — brass for logged, amber for "pick
     someone", no tinted wash behind the sentence. */
  .cash-banner {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
    gap: var(--s-3);
    padding: 12px var(--s-4);
    border-radius: var(--r-xl);
    border: 1px solid var(--line);
    background: var(--panel-fill);
    margin-top: 8px;
  }
  .cash-banner-dot { margin-top: 6px; }
  .cash-banner[data-tone="ok"]   .cash-banner-dot { background: var(--cwc-gold); }
  .cash-banner[data-tone="warn"] .cash-banner-dot { background: var(--amber); }
  .cash-banner-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .cash-banner-text strong {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    /* Sentence case — capitalize was title-casing the whole sentence
       ("Duk Kept $120 Cash"). */
    letter-spacing: -0.005em;
  }
  .cash-banner-sub {
    font-size: var(--t-label);
    color: var(--ink-3);
    font-weight: 500;
  }

  /* Sold-by segmented switcher — 3 segments (Sam / Ian Online / Ian Direct).
     Visually mirrors the SegmentedTabs control used in DrillShell so the
     vocabulary is consistent. Active segment is tinted by tone (cobalt for
     online, amber for direct). Below the switcher: a one-line commission
     summary so Sam sees the $ math without scrolling. */
  .sb-switcher {
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    background: var(--bg-2);
    border: 1px solid var(--line);
    /* A segmented control is a rounded rectangle, like every other control
       in the sheet — not a capsule. */
    border-radius: var(--r-md);
    flex-wrap: wrap;
  }
  .sb-seg {
    appearance: none;
    background: transparent;
    border: none;
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 600;
    padding: 5px 12px;
    border-radius: calc(var(--r-md) - 2px);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .sb-seg:hover { color: var(--ink-0); background: var(--fill-hover); }
  /* One selected treatment for all three segments — a raised neutral fill.
     Tinting the active segment per channel was a chip zoo; the commission
     line underneath already says which channel is live. */
  .sb-seg.active { color: var(--ink-0); background: var(--bg-3); }
  .sb-label { letter-spacing: -0.005em; white-space: nowrap; }
  .sb-pct {
    font-size: var(--t-xs);
    font-weight: 600;
    /* The rate as a quiet figure beside its label, not a ringed capsule
       inside a capsule. */
    padding: 1px 0;
    border-radius: 0;
    background: transparent;
    border: none;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
  }
  .sb-seg.active .sb-pct { color: var(--ink-1); }

  /* Crew payout rate-mismatch fix UI — shows under the Crew payout line
     when snapshot pct disagrees with current pct. Click "Refresh to X%"
     and the snapshot updates to the current cleaner rate. Sam uses this
     to repair legacy Windfall jobs that paid Duk the wrong percentage. */
  .payout-row { display: flex; align-items: baseline; gap: var(--s-2); flex-wrap: wrap; }
  /* The figure is mono; the words after it are a sentence, not a readout. */
  .payout-row .dim { font-family: var(--font-sans); }
  .hours-link { appearance: none; background: none; border: 0; padding: 2px 4px; margin-left: 6px; font: inherit; font-family: var(--font-sans); font-size: var(--t-xs, 12px); color: var(--ink-2); text-decoration: underline; cursor: pointer; }
  .hours-link:hover { color: var(--ink-0); }
  .hours-edit { display: flex; align-items: center; gap: var(--s-2); flex-wrap: wrap; margin-top: var(--s-2); }
  .hours-in { font: inherit; font-size: 16px; width: 6ch; min-height: 36px; padding: 4px 8px; color: var(--ink-0); background: rgba(15, 23, 42, 0.036); border: 1px solid var(--line-2); border-radius: var(--r-md); }
  /* Repair card — flat fill + hairline; the amber lives in the dot, not in
     a tinted wash and a 3px bar. */
  .payout-fix {
    margin-top: 8px;
    padding: 12px var(--s-4);
    border: 1px solid var(--line);
    background: var(--panel-fill);
    border-radius: var(--r-xl);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .pf-text {
    font-size: var(--t-label);
    color: var(--ink-2);
    line-height: 1.45;
  }
  .pf-text .pd { margin-right: 6px; vertical-align: 1px; }
  .pf-text strong { color: var(--ink-0); font-weight: 600; }
  .pf-text code {
    font-family: var(--font-mono);
    font-size: var(--t-xs);
    background: var(--bg-3);
    padding: 1px 5px;
    border-radius: 4px;
    color: var(--ink-1);
    font-weight: 600;
  }

  .sb-warn,
  .sb-confirm {
    margin: 6px 0 0;
    font-size: var(--t-label);
    color: var(--ink-2);
  }
  /* Ink sentence, amber DOT — a whole line of amber text was the loudest
     thing in a panel whose job is to show money calmly. */
  .sb-warn {
    color: var(--ink-2);
    font-weight: 500;
  }
  .sb-warn .pd { margin-right: 6px; vertical-align: 1px; }
  .sb-warn code {
    font-family: var(--font-mono);
    background: var(--bg-3);
    padding: 1px 6px;
    border-radius: 4px;
    border: 1px solid var(--line-2);
    color: var(--ink-1);
  }
  .sb-confirm strong { color: var(--ink-0); font-weight: 600; font-variant-numeric: tabular-nums; }
  .sb-confirm-neutral { color: var(--ink-3); }

  @media (max-width: 720px) {
    /* Eight rungs across a phone would be eight columns of ellipsis. Four-up
       keeps every label whole; the rail stays continuous per row because each
       cell draws its own segment. */
    .lc { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    /* The strip's action must still be a thumb target, so on a narrow sheet it
       drops to its own full-width row rather than squeezing the sentence into
       a two-word column. */
    .wire {
      grid-template-columns: auto minmax(0, 1fr) auto;
      grid-template-areas: "dot text x" "act act act";
    }
    .wire-dot  { grid-area: dot; }
    .wire-text { grid-area: text; }
    .wire-act  { grid-area: act; min-height: 44px; }
    .wire-x    { grid-area: x; min-width: 44px; min-height: 44px; align-items: center; justify-content: center; padding: 0; }
    /* Stepper / pay strip on phones — separator becomes a top divider and the
       buttons grow to 44px so they're thumb-friendly when checking in on the
       jobsite. */
    .quick-pay {
      border-left: none;
      border-top: 1px solid var(--line);
      margin-left: 0;
      padding: var(--s-2) 0 0;
      width: 100%;
      flex-wrap: wrap;
      gap: 6px;
    }
    .qp-label { flex-basis: 100%; }
    .qp-btn { padding: 8px 14px; font-size: var(--t-label); min-height: 44px; }
    .cn-pill { padding: 7px 14px; min-height: 44px; }
    /* Thumb targets — every small tap surface in this drill reaches 44px. */
    .omw-btn { min-height: 44px; }
    .sb-switcher { display: flex; width: 100%; }
    .sb-seg { min-height: 44px; flex: 1 1 auto; justify-content: center; }
    .star-btn { min-width: 44px; min-height: 44px; display: inline-flex; align-items: center; justify-content: center; padding: 0; }
    .booknext-act { min-height: 44px; }
    .booknext-x { min-width: 44px; min-height: 44px; align-items: center; justify-content: center; padding: 0; }
  }
  @media (max-width: 480px) {
    /* Stack the label column — 78px of dead label width is a quarter of a
       375px sheet; stacked pairs give the sold-by switcher / payout-fix the
       whole row to breathe. Values return to the left edge here: a value
       right-aligned under its own label reads as a typo, not a ledger. */
    /* A ledger at every width: label left, value right, one hairline row
       each — stacking every pair made Date, Time, Duration and Service four
       tall cards. Only a row whose value is a control block (the sold-by
       switcher, the payout card, the costs list) takes the full width, with
       its label on the line above. */
    .kv { grid-template-columns: auto minmax(0, 1fr); }
    .kv dt:has(+ dd.kv-wide) { grid-column: 1 / -1; padding-bottom: 2px; }
    .kv dd.kv-wide { grid-column: 1 / -1; border-top: none; padding-top: 2px; }
    /* 375px: two rungs per row is the point where "On my way" and a timestamp
       both survive intact. Four rows of two beats eight columns of ellipsis. */
    /* A phone reads the ladder as a LIST: one rung per hairline row — mark,
       name, and when on the right — the way an order's status history reads,
       instead of a 2×4 grid of stamps to decode. */
    .lc { grid-template-columns: 1fr; gap: 0; }
    .lc-step {
      padding: 9px 0 9px 17px;
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      column-gap: var(--s-3);
      row-gap: 1px;
      border-top: 1px solid var(--line);
    }
    .lc-step:first-child { border-top: none; }
    .lc-dot { top: 14px; }
    .lc-label { grid-column: 1; font-size: var(--t-sm); }
    .lc-when { grid-column: 2; grid-row: 1; text-align: right; font-size: var(--t-xs); }
    .lc-who { grid-column: 1 / -1; font-size: var(--t-xs); }
  }
  /* Job costs */
  .jc-list { list-style: none; margin: 0 0 4px; padding: 0; display: flex; flex-direction: column; gap: 4px; }
  .jc-row { display: flex; justify-content: space-between; gap: var(--s-3); font-size: var(--t-sm); }
  .jc-what { color: var(--ink-1); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .jc-amt { color: var(--ink-0); font-weight: 600; font-variant-numeric: tabular-nums; }
  .jc-add { min-height: 32px; }
</style>
