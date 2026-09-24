<script>
  // ─── Commercial project record ──────────────────────────────────────────
  // Commercial projects are the highest-value rows in the book: multi-day,
  // multi-crew, four figures and up, billed once for the whole job. The drill
  // used to answer only "what is it worth and has it been paid" — the five
  // questions a project actually generates were nowhere:
  //
  //   1. SCHEDULE VS ACTUAL. A booked window is a promise; the day blocks are
  //      what happened. They drift, and the drift is the thing you call the
  //      client about.
  //   2. INVOICED VS COLLECTED. The project record carries its own contract /
  //      deposit / received fields; the INVOICE lives in the invoices
  //      collection under a synthetic `_comm_<id>_…` jobId. Either can move
  //      without the other, and only one of them is what the customer owes.
  //   3. DEPOSIT STATE. `payStatus: 'deposit'` is a real value in this data
  //      and nothing here tested for it, so a project with $3,000 in the door
  //      rendered a red "Unpaid" badge over a reduced Remaining figure — two
  //      contradictory statements about the same money, side by side.
  //   4. WHO IS ON SITE. Both the declared roster (`assignedCleaners`/`crew`)
  //      and who actually showed up (the day blocks' `cleaner`).
  //   5. WHAT IS LEFT. Days, blocks and dollars, in one sentence.
  //
  // The day blocks are real rows in the jobs collection, written by the legacy
  // admin as `_comm_<projectId>_<dayIdx>_<crewIdx>` — the same prefix match
  // MyPay, OwnerDrill, Invoices and Calendar already use. Nothing here writes
  // to them; this is a read of work that already exists.
  //
  // Every dollar figure below is derived, never restated: `remainingDue` keeps
  // the exact formula the Commercial board uses (an explicit `paymentReceived`
  // wins, else a paid project counts its whole value, else the deposit), so
  // the board and this drill cannot quote different balances.
  // ────────────────────────────────────────────────────────────────────────

  import {
    store, updateCommercialJob, deleteCommercialJob, restoreCommercialJob,
    setCommercialStatus, markCommercialPaid
  } from './store.svelte.js';
  import { actionFailed } from './firestore.js';
  import { mapsUrl } from './maps.js';
  import { money, relativeDay, todayISO, invoiceDue, displayCleaner, colorFor } from './format.js';
  import { formatPhone } from './comms.svelte.js';
  // Same tolerant truth-tests as invoices: paid means payStatus='paid' OR
  // paid===true OR paidAt timestamp set. Used here so a commercial job that
  // had paid=true stamped (no payStatus flip) still reads as paid.
  // documentHstRate resolves an invoice's OWN issued rate — the one definition
  // in the app, so this drill's AR agrees with the customer's share link.
  import { isInvoicePaid, isJobDone, normCleaner, documentHstRate } from './pay.js';
  // Reconciles the project RECORD against the jobs ledger that every money
  // cockpit actually sums. See lib/commercialLedger.js for why a commercial
  // project is only sometimes invisible to Revenue.
  import {
    commercialLedgerRows, commercialStage, commercialStageMeta, COMMERCIAL_STAGES,
    commPrefix
  } from './commercialLedger.js';
  import { openJob, openInvoice } from './drills.svelte.js';
  import ThreadIntel from './ThreadIntel.svelte';
  import Modal, { isSheetViewport, watchSheetViewport } from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import DrillShell from './DrillShell.svelte';
  import InlineEdit from './InlineEdit.svelte';
  import ConfirmInline from './ConfirmInline.svelte';
  import ActivityFeed from './ActivityFeed.svelte';
  import { toast } from './toast.svelte.js';

  let { commercialId = $bindable(null), onClient = null } = $props();

  const open = $derived(commercialId !== null);
  const cj   = $derived(commercialId !== null ? store.commercialJobs.find(x => x.id === commercialId) : null);
  const c    = $derived(cj?.clientId ? store.clients.find(x => x.id === cj.clientId) : null);

  let tab = $state('overview');
  let busy = $state(null);
  let confirmDelete = $state(false);

  const today = $derived(todayISO());

  function close() { commercialId = null; }

  // Days-spanning helper for the project schedule.
  function daySpan(start, end) {
    if (!start) return 0;
    const s = new Date(start + 'T12:00:00');
    const e = new Date((end || start) + 'T12:00:00');
    const n = Math.round((e - s) / 86_400_000) + 1;
    return Number.isFinite(n) ? n : 0;
  }
  // Signed day delta, b − a. Used for "3 days over" / "starts in 4 days".
  function dayDelta(a, b) {
    if (!a || !b) return 0;
    const x = new Date(a + 'T12:00:00').getTime();
    const y = new Date(b + 'T12:00:00').getTime();
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    return Math.round((y - x) / 86_400_000);
  }

  const totalDays    = $derived(cj ? daySpan(cj.scheduleStart, cj.scheduleEnd) : 0);
  // Use the tolerant helper so any of (payStatus='paid' | paid===true |
  // paidAt set) all read as paid. Earlier the drill missed jobs where the
  // admin path stamped `paid: true` without flipping payStatus.
  const isPaid       = $derived(isInvoicePaid(cj));
  // Read the value from whichever field the record actually stores. The
  // legacy admin tool writes `priceTotal` / `contractAmount` / `invoiceTotal`
  // — newer records use `totalValue`. Read all so the drill always shows a
  // dollar amount when the project has one (the Windfall $4,251 was
  // disappearing because we only read `totalValue`).
  const projectTotal = $derived.by(() => {
    if (!cj) return 0;
    return Number(cj.invoiceTotal)
      || Number(cj.contractAmount)
      || Number(cj.priceTotal)
      || Number(cj.totalValue)
      || 0;
  });
  const depositAmt      = $derived(Number(cj?.deposit) || 0);
  const receivedField   = $derived(Number(cj?.paymentReceived) || 0);
  // The ONE received figure, in the ONE formula the Commercial board also
  // uses. Do not inline a variant of this anywhere — a project quoting two
  // balances on two screens is the exact defect that formula was unified to
  // close. `remainingDue` below is total − this, floored at zero.
  const receivedTotal   = $derived(receivedField || (isPaid ? projectTotal : depositAmt));
  const remainingDue    = $derived(cj ? Math.max(0, projectTotal - receivedTotal) : 0);
  // `paymentReceived` SUPERSEDES the deposit rather than adding to it — so
  // when both are set, the deposit is understood to be inside the received
  // figure. That is load-bearing and invisible, so the Money block says it.
  const depositInsideReceived = $derived(receivedField > 0 && depositAmt > 0);
  const depositPct = $derived(projectTotal > 0 ? Math.round((depositAmt / projectTotal) * 100) : 0);
  // 'deposit' is a real payStatus in this data and used to fall straight
  // through to "Unpaid", so a project with money in the door showed a red
  // badge over a reduced Remaining. Any of: an explicit partial/deposit
  // status, a recorded payment, or a deposit — none of which mean paid.
  const isPartial = $derived(
    !isPaid && (
      cj?.payStatus === 'partial' ||
      cj?.payStatus === 'deposit' ||
      receivedTotal > 0
    )
  );
  // Normalize stage: data field is `stage` (lead/planning/scheduled/active/
  // invoiced/done/cancelled). Older records used `status`. Read both.
  const stageVal = $derived(commercialStage(cj));

  // ═══ ON SITE — the work, not the record ═══════════════════════════════
  // Day blocks the legacy admin spawns per crew member per day, keyed
  // `_comm_<projectId>_<dayIdx>_<crewIdx>` in the regular jobs collection.
  // Same prefix match MyPay / OwnerDrill / Invoices / Calendar already use.
  const siteJobs = $derived.by(() => {
    if (!cj) return [];
    const pre = commPrefix(cj.id);
    return (store.jobs || [])
      .filter(j => typeof j?.id === 'string' && j.id.startsWith(pre))
      .slice()
      .sort((a, b) =>
        String(a.date || '').localeCompare(String(b.date || '')) ||
        String(a.time || '').localeCompare(String(b.time || '')));
  });

  // One row per DAY that has blocks on it: who was booked, how many finished,
  // and the blocks themselves. The rail advertised "tap a day to open its
  // jobs" and was a plain <li> with no handler anywhere on it — a written
  // promise the surface could not keep. Each day now carries its own blocks
  // and unrolls them in place, which also retires the separate flat
  // "Crew-day blocks" list that repeated the same rows out of day order.
  const dayRail = $derived.by(() => {
    const m = new Map();
    for (const j of siteJobs) {
      const d = j.date || '';
      if (!d) continue;
      let row = m.get(d);
      if (!row) { row = { date: d, blocks: 0, done: 0, crew: [], jobs: [] }; m.set(d, row); }
      row.blocks += 1;
      row.jobs.push(j);
      if (isJobDone(j)) row.done += 1;
      const who = String(j.cleaner || '').trim();
      if (who && !row.crew.some(x => normCleaner(x) === normCleaner(who))) row.crew.push(who);
    }
    return Array.from(m.values()).sort((a, b) => a.date.localeCompare(b.date));
  });
  // Which day is unrolled. One at a time; a fourteen-day project should not be
  // able to print sixty crew blocks into one scroll.
  let openDay = $state(null);
  function toggleDay(d) { openDay = openDay === d ? null : d; }
  // Any day in the past still holding unfinished blocks — the thing that keeps
  // a finished project out of "done" and its crew pay unaccrued.
  const loosePastDays = $derived(dayRail.filter(d => d.date < today && d.done < d.blocks));

  // Booked window vs what the day blocks actually say.
  const schedule = $derived.by(() => {
    const bookedStart = cj?.scheduleStart || '';
    const bookedEnd   = cj?.scheduleEnd || bookedStart;
    const bookedDays  = daySpan(bookedStart, bookedEnd);
    const actualStart = dayRail[0]?.date || '';
    const actualEnd   = dayRail.length ? dayRail[dayRail.length - 1].date : '';
    const daysOnSite  = dayRail.length;
    const daysDone    = dayRail.filter(d => d.blocks > 0 && d.done === d.blocks).length;
    const blocks      = siteJobs.length;
    const blocksDone  = siteJobs.filter(isJobDone).length;
    // Where today sits inside the booked window, 1-based and clamped.
    const started     = !!bookedStart && bookedStart <= today;
    const finished    = !!bookedEnd && bookedEnd < today;
    const dayNow      = (started && !finished && bookedDays > 0)
      ? Math.min(Math.max(dayDelta(bookedStart, today) + 1, 1), bookedDays)
      : 0;
    const daysLeft    = (started && !finished) ? Math.max(0, dayDelta(today, bookedEnd)) : 0;
    const startsIn    = (!started && bookedStart) ? dayDelta(today, bookedStart) : 0;
    // Drift is measured against the booked END — the date the client was told.
    const overrun     = (actualEnd && bookedEnd) ? dayDelta(bookedEnd, actualEnd) : 0;
    return {
      bookedStart, bookedEnd, bookedDays,
      actualStart, actualEnd, daysOnSite, daysDone,
      blocks, blocksDone,
      started, finished, dayNow, daysLeft, startsIn, overrun,
      hasBlocks: blocks > 0
    };
  });

  // Crew: the declared roster AND who actually has blocks. A name in one and
  // not the other is exactly the discrepancy worth seeing on a job this size.
  const crewRows = $derived.by(() => {
    const m = new Map();
    const rowFor = (raw) => {
      const key = normCleaner(raw);
      if (!key) return null;
      let r = m.get(key);
      if (!r) {
        r = { key, label: String(raw).trim(), declared: false, days: 0, blocks: 0, done: 0, onToday: false, last: '' };
        m.set(key, r);
      }
      return r;
    };
    for (const raw of [...(cj?.assignedCleaners || []), ...(cj?.crew || [])]) {
      const r = rowFor(raw);
      if (r) r.declared = true;
    }
    const seenDays = new Map();
    for (const j of siteJobs) {
      const r = rowFor(j.cleaner);
      if (!r) continue;
      r.blocks += 1;
      if (isJobDone(j)) r.done += 1;
      if (j.date) {
        const set = seenDays.get(r.key) || new Set();
        if (!set.has(j.date)) { set.add(j.date); seenDays.set(r.key, set); r.days += 1; }
        if (j.date > r.last) r.last = j.date;
        if (j.date === today) r.onToday = true;
      }
    }
    return Array.from(m.values()).sort((a, b) => b.blocks - a.blocks || a.label.localeCompare(b.label));
  });
  const onSiteToday = $derived(crewRows.filter(r => r.onToday));

  // ═══ BILLING — the invoice side, which is not the record side ═══════════
  // Commercial projects are billed ONCE for the whole job; the invoice sits
  // in the invoices collection under a `_comm_<id>_…` jobId (or is linked by
  // the record's own `invoiceNum`). `invoiceDue` + `documentHstRate` are the
  // shared definitions — this AR figure and the customer's share link agree
  // to the cent by construction.
  const projectInvoices = $derived.by(() => {
    if (!cj) return [];
    const pre = commPrefix(cj.id);
    const num = Number(cj.invoiceNum);
    return (store.invoices || [])
      .filter(i =>
        (i?.jobId != null && String(i.jobId).startsWith(pre)) ||
        (Number.isFinite(num) && num > 0 && Number(i?.num) === num))
      .slice()
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  });
  const billing = $derived.by(() => {
    let invoiced = 0, subtotal = 0, collected = 0, open = 0, openCount = 0;
    for (const i of projectInvoices) {
      const due = invoiceDue(i, documentHstRate(i));
      invoiced += due;
      subtotal += Number(i?.total) || 0;
      if (isInvoicePaid(i)) collected += due;
      else { open += due; openCount += 1; }
    }
    const r2 = (n) => Math.round(n * 100) / 100;
    // MISMATCH, CAREFULLY. The record's `totalValue`/`contractAmount` are
    // pre-tax on some rows and tax-included on others (`invoiceTotal` is the
    // grand), so a naive compare against the grand would flag every pre-tax
    // record as broken by exactly the HST. Only shout when the bill matches
    // the record on NEITHER footing. Two cents absorbs the round-to-cents.
    const grand = r2(invoiced);
    const sub   = r2(subtotal);
    return {
      count: projectInvoices.length,
      invoiced: grand, subtotal: sub,
      taxed: Math.abs(grand - sub) > 0.02,
      collected: r2(collected),
      open: r2(open), openCount,
      mismatch: projectInvoices.length > 0 && projectTotal > 0 &&
        Math.abs(grand - projectTotal) > 0.02 &&
        Math.abs(sub - projectTotal) > 0.02
    };
  });

  // ═══ REVENUE REACH — does this project's money get counted anywhere? ═══
  // Admin, OwnerDrill and ReportsDrill all derive revenue from `store.jobs`.
  // A commercial project reaches them ONLY through its `_comm_*` day blocks,
  // which the legacy admin writes and `createCommercialJob` does not. So a
  // project decomposed into day blocks is fully counted, and a project without
  // them contributes $0 to Revenue, Net profit and Top clients while its
  // invoice still pays HST into "HST owed to CRA" on the same screen.
  // This block states which of the two this project is. Read-only.
  const reach = $derived(cj
    ? commercialLedgerRows([cj], store.jobs || [])[0]
    : null);
  const reachDrift = $derived(reach ? Math.abs(reach.delta) > 0.02 : false);

  // ═══ WHAT'S LEFT — the one sentence ════════════════════════════════════
  const standing = $derived.by(() => {
    if (!cj) return { line: '', sub: '', tone: 'neutral' };
    const s = schedule;
    if (stageVal === 'cancelled') return { line: 'Cancelled', sub: 'no work outstanding', tone: 'red' };
    if (isPaid && (stageVal === 'done' || stageVal === 'invoiced')) {
      return { line: 'Closed out', sub: money(projectTotal) + ' collected in full', tone: 'green' };
    }
    if (stageVal === 'done' || stageVal === 'invoiced' || (s.hasBlocks && s.blocksDone === s.blocks && s.blocks > 0)) {
      return {
        line: remainingDue > 0 ? money(remainingDue) + ' still to collect' : 'Work finished',
        sub: billing.openCount > 0
          ? billing.openCount + ' open invoice' + (billing.openCount === 1 ? '' : 's') + ' · ' + money(billing.open) + ' outstanding'
          : (remainingDue > 0 ? 'work finished, nothing invoiced yet' : 'nothing outstanding'),
        tone: remainingDue > 0 ? 'amber' : 'green'
      };
    }
    if (s.started && !s.finished && s.bookedDays > 0) {
      return {
        line: 'Day ' + s.dayNow + ' of ' + s.bookedDays,
        sub: (onSiteToday.length > 0
              ? onSiteToday.map(r => displayCleaner(r.label)).join(', ') + ' on site today'
              : 'nobody booked on site today')
             + ' · ' + s.daysLeft + ' day' + (s.daysLeft === 1 ? '' : 's') + ' left in the window',
        tone: 'cobalt'
      };
    }
    if (!s.started && s.bookedStart) {
      return {
        line: s.startsIn === 0 ? 'Starts today' : 'Starts in ' + s.startsIn + ' day' + (s.startsIn === 1 ? '' : 's'),
        sub: s.bookedDays + ' day' + (s.bookedDays === 1 ? '' : 's') + ' booked'
             + (crewRows.length ? ' · ' + crewRows.length + ' on the crew' : ' · no crew assigned yet'),
        tone: 'cobalt'
      };
    }
    return { line: 'Not scheduled yet', sub: 'set a start and end date to put it on the board', tone: 'amber' };
  });

  // ─── Inline savers ───
  const saveName        = (v) => updateCommercialJob(commercialId, { projectName: v });
  const saveCompany     = (v) => updateCommercialJob(commercialId, { contactCompany: v });
  const saveContact     = (v) => updateCommercialJob(commercialId, { contactName: v });
  const savePhone       = (v) => updateCommercialJob(commercialId, { contactPhone: v });
  const saveEmail       = (v) => updateCommercialJob(commercialId, { contactEmail: v });
  const saveAddress     = (v) => updateCommercialJob(commercialId, { siteAddress: v });
  const saveStart       = (v) => updateCommercialJob(commercialId, { scheduleStart: v });
  const saveEnd         = (v) => updateCommercialJob(commercialId, { scheduleEnd: v });
  // Total value has to be written back to the SAME field projectTotal reads
  // it from. It always wrote `totalValue`, which is dead last in that
  // precedence chain — so on any legacy record carrying invoiceTotal /
  // contractAmount / priceTotal (the Windfall job, every record the old admin
  // tool made), editing the amount saved successfully and the number on
  // screen never moved. Silent no-op edit.
  const saveTotal = (v) => {
    const n = Number(v) || 0;
    const field = Number(cj?.invoiceTotal)   ? 'invoiceTotal'
                : Number(cj?.contractAmount) ? 'contractAmount'
                : Number(cj?.priceTotal)     ? 'priceTotal'
                : 'totalValue';
    return updateCommercialJob(commercialId, { [field]: n });
  };
  const saveDeposit     = (v) => updateCommercialJob(commercialId, { deposit: Number(v) || 0 });
  const saveReceived    = (v) => updateCommercialJob(commercialId, { paymentReceived: Number(v) || 0 });
  const saveHours       = (v) => updateCommercialJob(commercialId, { estimatedHours: Number(v) || 0 });
  const saveNotes       = (v) => updateCommercialJob(commercialId, { notes: v });

  // ─── Copy — the facts that get retyped off this record ───
  // A commercial site address goes into a crew text, a maps search and a
  // day-sheet line; the contact email goes into an invoice email. Both were
  // read-only text on this screen and hand-retyped every time. The project
  // brief is the whole record as one pasteable block — it is what gets sent
  // to a site super or pasted into a quote, and it staged nothing before.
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
    } catch (e) { toast.error(actionFailed('copy ' + String(label || 'that').toLowerCase(), e)); }
  }
  function briefText() {
    if (!cj) return '';
    const s = schedule;
    const lines = [
      (cj.projectName || 'Commercial project') + (cj.contactCompany ? ' — ' + cj.contactCompany : ''),
      cj.siteAddress ? 'Site: ' + cj.siteAddress : '',
      s.bookedStart ? 'Window: ' + fmtRange(s.bookedStart, s.bookedEnd) + ' (' + s.bookedDays + ' day' + (s.bookedDays === 1 ? '' : 's') + ')' : 'Window: not scheduled',
      crewRows.length ? 'Crew: ' + crewRows.map(r => displayCleaner(r.label)).join(', ') : 'Crew: nobody assigned',
      cj.contactName || cj.contactPhone
        ? 'Contact: ' + [cj.contactName, cj.contactPhone ? formatPhone(cj.contactPhone) : '', cj.contactEmail].filter(Boolean).join(' · ')
        : '',
      'Value: ' + money(projectTotal) + (remainingDue > 0 ? ' · ' + money(remainingDue) + ' outstanding' : ' · settled'),
      cj.estimatedHours ? 'Estimated: ' + cj.estimatedHours + 'h' : '',
      String(cj.notes || '').trim() ? 'Notes: ' + String(cj.notes).trim() : ''
    ];
    return lines.filter(Boolean).join('\n');
  }

  // ─── Actions ───
  async function setStatus(newStatus) {
    busy = 'status';
    try { await setCommercialStatus(commercialId, newStatus); toast.success('Status updated'); }
    catch (e) { toast.error(actionFailed('move the project to ' + newStatus, e)); }
    finally { busy = null; }
  }
  async function markPaid(payStatus) {
    busy = 'paid';
    try {
      await markCommercialPaid(commercialId, { payStatus });
      toast.success(payStatus === 'paid' ? 'Marked paid' : payStatus === 'partial' ? 'Marked partial' : 'Marked unpaid');
    } catch (e) {
      toast.error(actionFailed(
        payStatus === 'paid' ? 'mark the project paid'
          : payStatus === 'partial' ? 'mark the project partly paid'
          : 'mark the project unpaid',
        e));
    }
    finally { busy = null; }
  }
  async function doDelete() {
    busy = 'delete';
    // Snapshotted BEFORE the write: a confirm is not a safety net, it is a
    // speed bump. The whole project row rides in the toast so a mis-tap on a
    // five-figure contract is eight seconds from being undone.
    const snapshot = cj ? { ...cj } : null;
    try {
      await deleteCommercialJob(commercialId);
      toast.undo('Project deleted', () => restoreCommercialJob(snapshot),
        { undoVerb: 'put the project back' });
      close();
    }
    catch (e) { toast.error(actionFailed('delete this project', e)); }
    finally { busy = null; }
  }

  // ─── Status & badge meta ───
  // The stage vocabulary is commercialLedger's — the board, this drill and the
  // day sheet all print it, and they used to each keep their own copy.
  const statusMeta = $derived(commercialStageMeta(stageVal));

  const tabsDef = $derived.by(() => [
    { key: 'overview', label: 'Overview' },
    { key: 'schedule', label: 'On site', count: schedule.hasBlocks ? schedule.daysOnSite : null },
    { key: 'money',    label: 'Money',   count: billing.openCount || null },
    { key: 'actions',  label: 'Actions' },
    { key: 'activity', label: 'Activity' }
  ]);

  // The four answers that follow you onto every tab. Schedule, crew, money in,
  // money out — the whole project in one rail.
  const facts = $derived.by(() => {
    if (!cj) return [];
    const s = schedule;
    return [
      {
        label: 'Schedule',
        value: !s.bookedStart ? 'Not set'
          : s.started && !s.finished && s.bookedDays > 0 ? 'Day ' + s.dayNow + ' of ' + s.bookedDays
          : s.finished ? s.bookedDays + ' day' + (s.bookedDays === 1 ? '' : 's') + ' · ended ' + relativeDay(s.bookedEnd)
          : relativeDay(s.bookedStart) + ' · ' + s.bookedDays + 'd'
      },
      {
        label: 'On site',
        value: onSiteToday.length > 0
          ? onSiteToday.map(r => displayCleaner(r.label)).join(', ') + ' today'
          : crewRows.length > 0
            ? crewRows.length + ' on the crew'
            : 'Nobody assigned'
      },
      { label: 'Received',  value: money(receivedTotal) },
      { label: 'Remaining', value: remainingDue > 0 ? money(remainingDue) : 'Nothing owing' }
    ];
  });

  const events = $derived.by(() => {
    if (!cj) return [];
    const out = [];
    if (cj._createdAt || cj.createdAt) out.push({ at: cj._createdAt || cj.createdAt, label: 'Project created', tone: 'violet' });
    if (cj.scheduledAt) out.push({ at: cj.scheduledAt, label: 'Scheduled', tone: 'violet' });
    if (cj.activeAt)    out.push({ at: cj.activeAt, label: 'Started', tone: 'amber' });
    // What the day blocks say actually happened, alongside what the record
    // claims — on a multi-day job those are two different stories.
    if (schedule.actualStart) out.push({ at: schedule.actualStart, label: 'First day on site', tone: 'violet' });
    if (schedule.actualEnd && schedule.actualEnd !== schedule.actualStart) {
      out.push({ at: schedule.actualEnd, label: 'Last day on site', tone: 'violet' });
    }
    if (cj.invoicedAt)  out.push({ at: cj.invoicedAt, label: 'Invoiced', tone: 'amber' });
    if (cj.doneAt || cj.completedAt) out.push({ at: cj.doneAt || cj.completedAt, label: 'Completed', tone: 'green' });
    if (cj.paidAt)      out.push({ at: cj.paidAt, label: 'Paid in full', tone: 'green' });
    return out;
  });

  // "May 11 – May 25", or a single date when the window is one day.
  function fmtDay(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    } catch { return iso; }
  }
  function fmtRange(a, b) {
    if (!a) return '—';
    if (!b || b === a) return fmtDay(a);
    return fmtDay(a) + ' – ' + fmtDay(b);
  }

  // The sheet signal DrillShell hoists the primary row on. On a phone that row
  // becomes the footer, where every child gets an equal share of one line —
  // so only commits ride it; the rest renders in the body.
  let sheetPhone = $state(false);
  $effect(() => {
    sheetPhone = isSheetViewport();
    return watchSheetViewport((v) => { sheetPhone = v; });
  });
</script>

<Modal bind:open={() => open, (v) => { if (!v) close(); }} title="" size="lg" onclose={close}>
  {#snippet children()}
    {#if cj}
      <DrillShell
        accent={statusMeta.accent}
        eyebrow={(cj.contactCompany || c?.name || 'Commercial Project') + ' · ' + (statusMeta.label)}
        title={cj.projectName || 'Untitled Project'}
        amount={money(projectTotal)}
        amountSub={projectTotal === 0 ? 'value not set' : isPaid ? 'paid in full' : isPartial ? `${money(remainingDue)} remaining` : `${money(remainingDue)} unpaid`}
        bind:active={tab}
        tabs={tabsDef}
        {facts}
        menuItems={[
          { key: 'open-client', label: 'Open client', icon: 'client', onclick: () => { if (c) { close(); onClient?.(c.id); } }, disabled: !c },
          { key: 'copy-brief',  label: 'Copy project brief', icon: 'copy', onclick: () => copy(briefText(), 'brief', 'Project brief') },
          { key: 'delete',      label: 'Delete project', icon: 'trash', danger: true, onclick: () => { confirmDelete = true; tab = 'actions'; } }
        ]}
      >
        {#snippet statusRow()}
          <div class="status-row">
            <span class="status-badge" data-tone={statusMeta.tone}>{statusMeta.label}</span>
            {#if isPaid}<span class="status-badge" data-tone="green">Paid</span>{/if}
            {#if isPartial}
              <span
                class="status-badge" data-tone="amber"
                title={depositInsideReceived
                  ? `${money(receivedTotal)} recorded as received; the ${money(depositAmt)} deposit is counted inside it, not on top.`
                  : `${money(receivedTotal)} in, ${money(remainingDue)} still owing.`}
              >{money(receivedTotal)} in · {money(remainingDue)} owing</span>
            {/if}
            {#if totalDays > 1}<span class="status-badge" data-tone="indigo">{totalDays}-day project</span>{/if}
            {#if schedule.overrun > 0}
              <span
                class="status-badge" data-tone="amber"
                title="The last day booked on site is {fmtDay(schedule.actualEnd)}; the client was given {fmtDay(schedule.bookedEnd)}."
              >{schedule.overrun} day{schedule.overrun === 1 ? '' : 's'} past the booked end</span>
            {/if}
          </div>
        {/snippet}

        {#snippet primary()}
          {#if stageVal === 'lead' || stageVal === 'planning'}
            <Button variant="primary" size="md" loading={busy === 'status'} onclick={() => setStatus('scheduled')}>
              {#snippet icon()}<Icon name="calendar" size={14} />{/snippet}
              {#snippet children()}Schedule project{/snippet}
            </Button>
          {:else if stageVal === 'scheduled'}
            <Button variant="primary" size="md" loading={busy === 'status'} onclick={() => setStatus('active')}>
              {#snippet icon()}<Icon name="check-circle" size={14} />{/snippet}
              {#snippet children()}Start project{/snippet}
            </Button>
          {:else if stageVal === 'active'}
            <Button variant="primary" size="md" loading={busy === 'status'} onclick={() => setStatus('done')}>
              {#snippet icon()}<Icon name="check" size={14} />{/snippet}
              {#snippet children()}Mark done{/snippet}
            </Button>
          {:else if stageVal === 'done' || stageVal === 'invoiced'}
            {#if !isPaid}
              <Button variant="primary" size="md" loading={busy === 'paid'} onclick={() => markPaid('paid')}>
                {#snippet icon()}<Icon name="dollar" size={14} />{/snippet}
                {#snippet children()}Mark paid in full{/snippet}
              </Button>
            {/if}
          {:else if stageVal === 'cancelled'}
            <!-- Cancelled was a one-way door on this row: the whole action slot
                 went blank and the only route back was hunting the Actions tab.
                 A commercial project gets cancelled and un-cancelled — the
                 builder moves the date, the scope comes back. -->
            <Button variant="secondary" size="md" loading={busy === 'status'} onclick={() => setStatus('planning')}>
              {#snippet icon()}<Icon name="check-circle" size={14} />{/snippet}
              {#snippet children()}Reopen to planning{/snippet}
            </Button>
          {/if}
          {#if !sheetPhone}{@render projContacts()}{/if}
        {/snippet}

        {#snippet projContacts()}
          {#if cj.contactPhone}
            <a class="contact-pill" href={'tel:' + cj.contactPhone}><Icon name="phone" size={12} /> <span class="cp-txt">{sheetPhone ? 'Call' : formatPhone(cj.contactPhone)}</span></a>
          {/if}
          {#if cj.contactEmail}
            <a class="contact-pill" href={'mailto:' + cj.contactEmail}><Icon name="mail" size={12} /> <span class="cp-txt">{sheetPhone ? 'Email' : cj.contactEmail}</span></a>
          {/if}
          {#if cj.siteAddress}
            <a class="contact-pill" href={mapsUrl(cj.siteAddress)} target="_blank" rel="noopener"><Icon name="map-pin" size={12} /> Map</a>
            <!-- The address itself, not just a maps link — it gets pasted into
                 a crew text and onto a day sheet far more often than it gets
                 navigated to from this screen. -->
            <button class="contact-pill" type="button" title="Copy the site address" onclick={() => copy(cj.siteAddress, 'addr', 'Site address')}>
              <Icon name={copiedKey === 'addr' ? 'check' : 'copy'} size={12} /> <span class="cp-txt">{copiedKey === 'addr' ? 'Copied' : 'Copy address'}</span>
            </button>
          {/if}
        {/snippet}

        {#snippet children()}
          <!-- On a phone the stage commit keeps the footer to itself; four
               contact pills beside it were 60px icons with their words cut. -->
          {#if sheetPhone}<div class="sheet-contacts">{@render projContacts()}</div>{/if}
          {#if tab === 'overview'}
            <!-- ─── Where it stands — the one sentence a project owes you ─── -->
            <section class="block standing">
              <p class="st-eyebrow"><span class="st-dot" data-tone={standing.tone} aria-hidden="true"></span>Where it stands</p>
              <p class="st-line">{standing.line}</p>
              <p class="st-sub">{standing.sub}</p>
            </section>

            {#if cj.contactPhone}
              <ThreadIntel phone={cj.contactPhone} context="general" />
            {/if}
            <section class="block">
              <h4>Project</h4>
              <dl class="kv">
                <dt>Project name</dt>
                <dd><InlineEdit value={cj.projectName || ''} onsave={saveName} placeholder="e.g. Windfall Phase 6 SPEC" /></dd>
                <dt>Company</dt>
                <dd><InlineEdit value={cj.contactCompany || ''} onsave={saveCompany} placeholder="Builder / property mgmt co" /></dd>
                <dt>Site address</dt>
                <dd><InlineEdit value={cj.siteAddress || ''} onsave={saveAddress} placeholder="Where the work happens" /></dd>
                <dt>Schedule</dt>
                <dd>
                  <span class="sched-block">
                    <InlineEdit type="date" value={cj.scheduleStart || ''} onsave={saveStart} />
                    <span class="dim">→</span>
                    <InlineEdit type="date" value={cj.scheduleEnd || ''} onsave={saveEnd} />
                    {#if totalDays}<span class="dim">· {totalDays} day{totalDays === 1 ? '' : 's'}</span>{/if}
                  </span>
                </dd>
              </dl>
            </section>

            <section class="block">
              <h4>Contact</h4>
              <dl class="kv">
                <dt>Contact name</dt>
                <dd><InlineEdit value={cj.contactName || ''} onsave={saveContact} placeholder="Site contact" /></dd>
                <!-- ONE surface per value: the editor. The tappable tel/
                     mailto links live in the action row as contact chips —
                     printing an anchor AND an editor side by side showed
                     every phone number twice. -->
                <dt>Phone</dt>
                <dd><InlineEdit type="tel" value={cj.contactPhone || ''} onsave={savePhone} format={(v) => v ? formatPhone(v) : '—'} placeholder="—" /></dd>
                <dt>Email</dt>
                <dd><InlineEdit type="email" value={cj.contactEmail || ''} onsave={saveEmail} placeholder="—" /></dd>
              </dl>
            </section>

            <!-- Unconditional. This was gated on `cj.notes !== undefined`, so a
                 project record created without a notes field — every record the
                 legacy admin tool wrote — had no way to ever get one. The scope
                 notes on a four-figure job are not an optional section. -->
            <section class="block">
              <h4>Notes</h4>
              <InlineEdit type="textarea" value={cj.notes || ''} onsave={saveNotes} placeholder="Scope details, change orders, access, gotchas…" />
            </section>

          {:else if tab === 'schedule'}
            <!-- ─── Booked vs actual ────────────────────────────────────────
                 The window is what the client was promised; the day blocks are
                 what got booked in. They drift, and the drift is the thing you
                 call about — so both are on screen, side by side. -->
            <section class="block">
              <h4>Booked vs actual</h4>
              <dl class="kv">
                <dt>Booked window</dt>
                <dd>
                  {fmtRange(schedule.bookedStart, schedule.bookedEnd)}
                  {#if schedule.bookedDays}<span class="dim">{' · '}{schedule.bookedDays} day{schedule.bookedDays === 1 ? '' : 's'}</span>{/if}
                </dd>
                <dt>Days on site</dt>
                <dd>
                  {#if schedule.hasBlocks}
                    {fmtRange(schedule.actualStart, schedule.actualEnd)}
                    <span class="dim">{' · '}{schedule.daysOnSite} day{schedule.daysOnSite === 1 ? '' : 's'} scheduled</span>
                  {:else}
                    <span class="dim">no day blocks on the calendar for this project yet</span>
                  {/if}
                </dd>
                {#if schedule.overrun !== 0 && schedule.hasBlocks}
                  <dt>Drift</dt>
                  <dd>
                    <span class="drift" data-dir={schedule.overrun > 0 ? 'over' : 'under'}>
                      {Math.abs(schedule.overrun)} day{Math.abs(schedule.overrun) === 1 ? '' : 's'}
                      {schedule.overrun > 0 ? 'past' : 'inside'} the booked end
                    </span>
                  </dd>
                {/if}
                <dt>Progress</dt>
                <dd>
                  {#if schedule.hasBlocks}
                    <span class="mono num">{schedule.blocksDone}/{schedule.blocks}</span>
                    <span class="dim"> crew-day blocks marked done</span>
                  {:else}
                    <span class="dim">—</span>
                  {/if}
                </dd>
                <dt>Est. hours</dt>
                <dd><InlineEdit type="number" value={cj.estimatedHours ?? 0} onsave={saveHours} format={(v) => v ? v + 'h' : '—'} /></dd>
              </dl>
            </section>

            {#if dayRail.length > 0}
              <section class="block">
                <header class="sec-head">
                  <h4>Day by day · {dayRail.length}</h4>
                  <span class="dim">tap a day to open its crew blocks</span>
                </header>
                <ul class="day-rail">
                  {#each dayRail as d (d.date)}
                    {@const state = d.blocks > 0 && d.done === d.blocks ? 'done'
                      : d.date === today ? 'today'
                      : d.date < today ? 'missed' : 'ahead'}
                    <li class="day-item" data-state={state}>
                      <button
                        type="button" class="day-row"
                        aria-expanded={openDay === d.date}
                        onclick={() => toggleDay(d.date)}
                        title="{d.blocks} crew block{d.blocks === 1 ? '' : 's'} on {fmtDay(d.date)}"
                      >
                        <span class="dr-dot" aria-hidden="true"></span>
                        <span class="dr-date">
                          {fmtDay(d.date)}
                          {#if d.date === today}<em class="dr-now">today</em>{/if}
                        </span>
                        <span class="dr-crew">
                          {#if d.crew.length > 0}
                            {#each d.crew as w (w)}
                              <span class="dr-w">
                                <span class="dr-wd" style="background: {colorFor(w)}" aria-hidden="true"></span>{displayCleaner(w)}
                              </span>
                            {/each}
                          {:else}
                            <span class="dim">nobody assigned</span>
                          {/if}
                        </span>
                        <span class="dr-prog mono num">{d.done}/{d.blocks}</span>
                      </button>
                      {#if openDay === d.date}
                        <ul class="block-list day-blocks">
                          {#each d.jobs as j (j.id)}
                            <li>
                              <button type="button" class="bl-row" onclick={() => { close(); openJob(j.id); }}>
                                <span class="bl-date mono">{j.time ? j.time : '—'}</span>
                                <span class="bl-who">{j.cleaner ? displayCleaner(j.cleaner) : 'Unassigned'}</span>
                                <span class="bl-st" data-done={isJobDone(j) ? 'true' : 'false'}>{isJobDone(j) ? 'Done' : 'Open'}</span>
                              </button>
                            </li>
                          {/each}
                        </ul>
                      {/if}
                    </li>
                  {/each}
                </ul>
                {#if loosePastDays.length > 0}
                  <p class="dim note">
                    <strong class="num">{loosePastDays.length}</strong> past day{loosePastDays.length === 1 ? '' : 's'}
                    still {loosePastDays.length === 1 ? 'holds' : 'hold'} unfinished blocks —
                    crew days nobody closed off. They keep this project out of "done" and its pay unaccrued.
                    Earliest is <button type="button" class="lnk" onclick={() => toggleDay(loosePastDays[0].date)}>{fmtDay(loosePastDays[0].date)}</button>.
                  </p>
                {/if}
              </section>
            {/if}

            <section class="block">
              <header class="sec-head">
                <h4>Who's on site</h4>
                {#if onSiteToday.length > 0}
                  <span class="dim">{onSiteToday.length} on site today</span>
                {/if}
              </header>
              {#if crewRows.length === 0}
                <p class="dim">Nobody assigned to this project yet.</p>
              {:else}
                <ul class="crew-rail">
                  {#each crewRows as r (r.key)}
                    <li class="cr-row">
                      <span class="cr-who">
                        <span class="cr-dot" style="background: {colorFor(r.label)}" aria-hidden="true"></span>
                        {displayCleaner(r.label)}
                        {#if r.onToday}<em class="cr-tag cr-now">on site today</em>{/if}
                        {#if !r.declared && r.blocks > 0}<em class="cr-tag">not on the roster</em>{/if}
                      </span>
                      <span class="cr-meta">
                        {#if r.blocks > 0}
                          {r.days} day{r.days === 1 ? '' : 's'} · {r.done}/{r.blocks} done{#if r.last}{' · '}last {fmtDay(r.last)}{/if}
                        {:else}
                          on the roster, no days booked
                        {/if}
                      </span>
                    </li>
                  {/each}
                </ul>
              {/if}
            </section>

            <!-- The flat "Crew-day blocks" list that used to sit here printed
                 the same rows a second time, out of day order and with no
                 relation to the rail above it. Every block now lives under the
                 day it belongs to. -->

          {:else if tab === 'money'}
            <section class="block">
              <h4>The project record</h4>
              <dl class="kv">
                <dt>Total value</dt>
                <dd><InlineEdit type="number" value={projectTotal} onsave={saveTotal} format={(v) => money(v || 0)} /></dd>
                {#if Number(cj.contractAmount) > 0 && Number(cj.invoiceTotal) > 0 && cj.contractAmount !== cj.invoiceTotal}
                  <dt>Contract</dt>
                  <dd class="mono num dim">{money(cj.contractAmount)}</dd>
                  <dt>Invoice (w/ HST)</dt>
                  <dd class="mono num">{money(cj.invoiceTotal)}</dd>
                {/if}
                <dt>Deposit</dt>
                <dd>
                  <InlineEdit type="number" value={cj.deposit ?? 0} onsave={saveDeposit} format={(v) => money(v || 0)} />
                  {#if depositAmt > 0}
                    <span class="dim">
                      {depositPct}% of the job{#if depositInsideReceived}{' · '}counted inside Received, not on top{/if}
                    </span>
                  {/if}
                </dd>
                <!-- `paymentReceived` already drove Remaining but was invisible
                     and uneditable, so a project could read "$4,251 unpaid"
                     with $2,000 recorded against it and nowhere to see why. -->
                <dt>Received</dt>
                <dd><InlineEdit type="number" value={cj.paymentReceived ?? 0} onsave={saveReceived} format={(v) => v ? money(v) : '—'} /></dd>
                {#if Number(cj.holdbackAmount) > 0}
                  <dt>Holdback</dt>
                  <dd class="mono num dim">{money(cj.holdbackAmount)} · released on sign-off</dd>
                {/if}
                <dt>Remaining</dt>
                <dd><span class="amount-due">{money(remainingDue)}</span></dd>
                <dt>Pay status</dt>
                <dd><span class="status-badge" data-tone={isPaid ? 'green' : isPartial ? 'amber' : 'red'}>
                  {isPaid ? 'Paid in full' : isPartial ? money(receivedTotal) + ' received' : 'Nothing received'}
                </span></dd>
              </dl>
            </section>

            <!-- ─── The bill ────────────────────────────────────────────────
                 The project record and the invoice are two different documents
                 and either can move without the other. This is the customer-
                 facing side: what was actually billed and what actually
                 landed, grossed the same way the share link does. -->
            <section class="block">
              <header class="sec-head">
                <h4>Invoiced vs collected</h4>
                {#if billing.count > 0}
                  <span class="dim">{billing.count} invoice{billing.count === 1 ? '' : 's'} on this project</span>
                {/if}
              </header>

              {#if billing.count === 0}
                <p class="dim">
                  No invoice raised against this project yet.
                  {#if remainingDue > 0}
                    The record says {money(remainingDue)} is still owing — that balance is being tracked here, not billed.
                  {/if}
                </p>
              {:else}
                <div class="bill-strip">
                  <div class="bs-cell">
                    <span class="bs-label">Invoiced</span>
                    <span class="bs-val mono num">{money(billing.invoiced)}</span>
                    {#if billing.taxed}<span class="bs-sub">{money(billing.subtotal)} + HST</span>{/if}
                  </div>
                  <div class="bs-cell">
                    <span class="bs-label">Collected</span>
                    <span class="bs-val mono num">{money(billing.collected)}</span>
                    <span class="bs-sub">{billing.count - billing.openCount} of {billing.count} settled</span>
                  </div>
                  <div class="bs-cell">
                    <span class="bs-label">Outstanding</span>
                    <span class="bs-val mono num" data-open={billing.open > 0 ? 'true' : 'false'}>{money(billing.open)}</span>
                    <span class="bs-sub">{billing.openCount === 0 ? 'nothing open' : billing.openCount + ' open'}</span>
                  </div>
                </div>

                {#if billing.mismatch}
                  <p class="note-warn">
                    <span class="nw-dot" aria-hidden="true"></span>
                    The bill and the record disagree: {money(billing.invoiced)} invoiced
                    ({money(billing.subtotal)} before HST) against a {money(projectTotal)} project
                    value. What the customer owes is the invoice.
                  </p>
                {/if}

                <ul class="inv-list">
                  {#each projectInvoices as i (i.id)}
                    {@const due = invoiceDue(i, documentHstRate(i))}
                    {@const paid = isInvoicePaid(i)}
                    <li>
                      <button type="button" class="iv-row" onclick={() => { close(); openInvoice(i.id); }}>
                        <span class="iv-num">#{i.num ?? i.id}</span>
                        <span class="iv-date mono">{i.date ? fmtDay(i.date) : '—'}</span>
                        <span class="iv-amt mono num">{money(due)}</span>
                        <span class="iv-st" data-paid={paid ? 'true' : 'false'}>{paid ? 'Paid' : 'Open'}</span>
                      </button>
                    </li>
                  {/each}
                </ul>
              {/if}
            </section>

            <!-- ─── Revenue reach ───
                 The question no commercial surface answered: does this
                 project's money appear where the owner reads revenue? It
                 reaches the Profit page only via its day blocks, so a project
                 without them is billed, taxed and invisible at the same time. -->
            {#if reach}
              <section class="block">
                <header class="sec-head">
                  <h4>In the revenue figures</h4>
                </header>
                {#if reach.counted === 'jobs'}
                  <p class="dim">
                    Counted. {reach.blocks} crew-day block{reach.blocks === 1 ? '' : 's'} put
                    <strong>{money(reach.blockTotal)}</strong> into Revenue and Net profit on the Profit page.
                    {#if reachDrift}
                      That is {money(Math.abs(reach.delta))}
                      {reach.delta > 0 ? 'more' : 'less'} than the {money(reach.basis)} this
                      project was billed at — a holdback, a change order or a stale block
                      total all look the same from here, so nothing is adjusted automatically.
                    {/if}
                  </p>
                {:else if reach.counted === 'adapter'}
                  <p class="note-warn">
                    <span class="nw-dot" aria-hidden="true"></span>
                    Not counted. This project has no crew-day blocks, and every revenue
                    figure on the Profit page rolls over jobs — so its {money(reach.basis)}
                    contributes nothing to Revenue, Net profit or Top clients while its
                    invoice's HST is still counted on the same screen.
                  </p>
                {:else}
                  <p class="dim">No contract value recorded yet, so there is nothing to count.</p>
                {/if}
              </section>
            {/if}

          {:else if tab === 'actions'}
            <section class="block">
              <h4>Status</h4>
              <div class="action-row">
                {#each COMMERCIAL_STAGES as s}
                  <Button
                    variant={stageVal === s ? 'primary' : 'secondary'}
                    size="sm"
                    loading={busy === 'status' && stageVal !== s}
                    onclick={() => setStatus(s)}
                  >
                    {#snippet children()}{commercialStageMeta(s).label}{/snippet}
                  </Button>
                {/each}
              </div>

              <h4 class="mt">Payment</h4>
              {#if isPaid}
                <p class="dim">Paid in full {cj.paidAt ? '· ' + relativeDay(cj.paidAt) : ''}.</p>
                <Button variant="ghost" size="sm" loading={busy === 'paid'} onclick={() => markPaid('unpaid')}>
                  {#snippet children()}Unmark paid{/snippet}
                </Button>
              {:else}
                <div class="action-row">
                  <Button variant="primary" size="md" loading={busy === 'paid'} onclick={() => markPaid('paid')}>
                    {#snippet icon()}<Icon name="check-circle" size={14} />{/snippet}
                    {#snippet children()}Mark paid in full{/snippet}
                  </Button>
                  {#if !isPartial}
                    <Button variant="secondary" size="md" loading={busy === 'paid'} onclick={() => markPaid('partial')}>
                      {#snippet children()}Mark deposit received{/snippet}
                    </Button>
                  {/if}
                </div>
              {/if}

              <h4 class="mt">Danger zone</h4>
              {#if !confirmDelete}
                <Button variant="danger" size="sm" onclick={() => confirmDelete = true}>
                  {#snippet icon()}<Icon name="trash" size={12} />{/snippet}
                  {#snippet children()}Delete project{/snippet}
                </Button>
              {:else}
                <ConfirmInline
                  bind:open={confirmDelete}
                  label="Delete this project permanently? This can't be undone."
                  confirmLabel="Yes, delete"
                  onconfirm={doDelete}
                  danger={true}
                />
              {/if}
            </section>
          {:else if tab === 'activity'}
            <ActivityFeed events={events} />
          {/if}
        {/snippet}
      </DrillShell>
    {/if}
  {/snippet}
</Modal>

<style>
  /* CARBON: open sections — no card box, hairline-ruled headers, sections
     separated by hairlines. The grammar is DrillShell's (.dshell .block), so
     this drill reads the same as the other three instead of keeping a copy
     that drifted a half-pixel away from them. */

  /* KV as hairline-divided stat rows, not a boxed grid. */
  .kv {
    display: grid;
    grid-template-columns: max-content 1fr;
    column-gap: var(--s-4);
    row-gap: 0;
    margin: 0;
  }
  .kv dt {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.01em;
    align-self: center;
  }
  .kv dd {
    margin: 0;
    color: var(--ink-1);
    font-size: var(--t-sm);
    min-width: 0;
  }
  .kv dt, .kv dd { padding: 7px 0; border-bottom: 1px solid var(--line); }
  .kv dt:last-of-type, .kv dd:last-of-type { border-bottom: none; }
  .kv dd a { color: var(--cwc-cobalt-2); text-decoration: none; }
  .kv dd a:hover { text-decoration: underline; }

  .sched-block { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .dim { color: var(--ink-3); }

  .status-row { display: flex; gap: 6px; flex-wrap: wrap; }
  /* ONE pill vocabulary — same metrics as the quote / lead / cleaner drills:
     11.5px, hairline --line-2, ink-1, 6px tone dot. */
  .status-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    white-space: nowrap;
    padding: 3px 0;
    border-radius: 0;
    border: none;
    color: var(--ink-1);
  }
  .status-badge::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--ink-4); flex: none; }
  .status-badge[data-tone="green"]::before { background: var(--green); }
  .status-badge[data-tone="amber"]::before { background: var(--amber); }
  .status-badge[data-tone="red"]::before   { background: var(--negative); }
  .status-badge[data-tone="violet"]::before,
  .status-badge[data-tone="teal"]::before,
  .status-badge[data-tone="indigo"]::before { background: var(--cwc-cobalt-2); }

  /* Ink-first money — the pay-status pill's dot two rows down carries the
     tone; an amber figure was a second alarm for the same fact. */
  .amount-due {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
  }

  /* ─── Where it stands — the lede, open on the canvas ─────────────────── */
  .standing { padding-top: var(--s-2); }
  .st-eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    margin: 0 0 6px;
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
  }
  .st-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ink-4); flex: none; }
  .st-dot[data-tone="green"]  { background: var(--green); }
  .st-dot[data-tone="amber"]  { background: var(--amber); }
  .st-dot[data-tone="red"]    { background: var(--negative); }
  .st-dot[data-tone="cobalt"] { background: var(--cwc-cobalt-2); }
  .st-line {
    margin: 0;
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -0.02em;
    line-height: 1.15;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
  }
  .st-sub { margin: 4px 0 0; font-size: var(--t-sm); color: var(--ink-3); line-height: 1.45; }

  /* Section head with a trailing note — same hairline rule .block h4 draws. */
  .sec-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
    margin: 0 0 var(--s-3);
    padding-bottom: var(--s-2);
    border-bottom: 1px solid var(--line);
  }
  .sec-head h4 { margin: 0; padding: 0; border-bottom: none; }
  .note { margin: var(--s-2) 0 0; line-height: 1.45; font-size: var(--t-xs); }

  /* Drift — the tone is a dot beside the sentence, the words stay ink. */
  .drift { display: inline-flex; align-items: center; gap: 7px; font-weight: 600; color: var(--ink-1); }
  .drift[data-dir="over"] { color: var(--ink-0); }
  .drift[data-dir="over"]::before {
    content: ''; width: 6px; height: 6px; border-radius: 50%;
    background: var(--amber); flex: none;
  }

  /* (The blocks-done progress rail is gone — "3/8 crew-day blocks marked
     done" is the reading, and the rail restated it as a width.) */

  /* ─── Day rail — one hairline row per booked day ─────────────────────── */
  .day-rail, .crew-rail, .block-list, .inv-list {
    list-style: none; padding: 0; margin: 0;
    display: flex; flex-direction: column;
  }
  .day-item { border-bottom: 1px solid var(--line); }
  .day-item:last-child { border-bottom: none; }
  .day-row {
    appearance: none; width: 100%; background: none; border: none;
    font: inherit; text-align: left; cursor: pointer;
    display: grid;
    grid-template-columns: 8px 96px minmax(0, 1fr) 52px;
    align-items: center;
    gap: var(--s-3);
    padding: 9px 0;
    color: inherit;
    transition: color var(--d-fast) var(--ease-out);
  }
  .day-row:hover .dr-date { color: var(--ink-0); }
  .day-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-sm); }
  .dr-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ink-4); }
  .day-item[data-state="done"]   .dr-dot { background: var(--green); }
  .day-item[data-state="today"]  .dr-dot { background: var(--cwc-cobalt-2); }
  .day-item[data-state="missed"] .dr-dot { background: var(--amber); }
  /* The day's own blocks, indented under it — the affordance the header
     advertised, finally real. */
  .day-blocks { padding: 0 0 8px 24px; border-left: 1px solid var(--line); margin-left: 3px; }
  .day-blocks .bl-row { grid-template-columns: 64px minmax(0, 1fr) 56px; padding: 7px 0; }

  /* Inline text link — same vocabulary as the drill family. */
  .lnk {
    appearance: none; background: none; border: 0; padding: 0;
    font: inherit; font-size: inherit; font-weight: 600;
    color: var(--cwc-cobalt-2); cursor: pointer; white-space: nowrap;
  }
  .lnk:hover { text-decoration: underline; }
  .note .num { color: var(--ink-1); font-weight: 600; }
  .dr-date {
    font-size: var(--t-sm); font-weight: 600; color: var(--ink-1);
    font-variant-numeric: tabular-nums; white-space: nowrap;
  }
  .dr-now { font-style: normal; font-size: var(--t-xs); font-weight: 600; color: var(--cwc-cobalt-2); margin-left: 6px; }
  .dr-crew { display: flex; flex-wrap: wrap; gap: 4px 10px; min-width: 0; }
  .dr-w {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--t-xs); font-weight: 500; color: var(--ink-2); white-space: nowrap;
  }
  .dr-wd { width: 6px; height: 6px; border-radius: 50%; flex: none; }
  .dr-prog {
    text-align: right; font-size: var(--t-xs); font-weight: 600; color: var(--ink-3);
    font-variant-numeric: tabular-nums; white-space: nowrap;
  }
  .day-item[data-state="done"] .dr-prog { color: var(--ink-1); }

  /* ─── Crew rail ──────────────────────────────────────────────────────── */
  .cr-row {
    display: flex; align-items: baseline; justify-content: space-between;
    gap: var(--s-3); flex-wrap: wrap;
    padding: 9px 0; border-bottom: 1px solid var(--line);
  }
  .cr-row:last-child { border-bottom: none; }
  .cr-who {
    display: inline-flex; align-items: center; gap: 7px;
    font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); min-width: 0;
  }
  .cr-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
  .cr-tag {
    font-style: normal; font-size: var(--t-xs); font-weight: 600; letter-spacing: 0.01em;
    color: var(--ink-3); border: none;
    border-radius: 0; padding: 2px 0; white-space: nowrap;
  }
  .cr-tag.cr-now { color: var(--ink-1); }
  .cr-meta { font-size: var(--t-xs); color: var(--ink-3); font-variant-numeric: tabular-nums; }

  /* ─── Crew-day blocks + invoice rows — full-width hairline buttons ───── */
  .bl-row, .iv-row {
    appearance: none; width: 100%;
    display: grid; align-items: center; gap: var(--s-3);
    background: none; border: none; border-bottom: 1px solid var(--line);
    padding: 9px 0; font: inherit; text-align: left; cursor: pointer;
    color: var(--ink-1);
    transition: color var(--d-fast) var(--ease-out);
  }
  .bl-row { grid-template-columns: 96px minmax(0, 1fr) 56px; }
  .iv-row { grid-template-columns: 72px 96px minmax(0, 1fr) 56px; }
  .bl-row:hover, .iv-row:hover { color: var(--ink-0); }
  .bl-row:focus-visible, .iv-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-sm); }
  .block-list li:last-child .bl-row, .inv-list li:last-child .iv-row { border-bottom: none; }
  .bl-date, .iv-date { font-size: var(--t-sm); font-weight: 600; color: var(--ink-2); font-variant-numeric: tabular-nums; }
  .bl-who { font-size: var(--t-sm); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .iv-num { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .iv-amt { text-align: right; font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  /* State words stay ink; the tone is the 5px dot (amber open, green done)
     — same rule as every pill in the family. */
  .bl-st, .iv-st {
    display: inline-flex; align-items: center; justify-content: flex-end; gap: 6px;
    text-align: right; font-size: var(--t-xs); font-weight: 600; letter-spacing: 0.01em;
    color: var(--ink-2); white-space: nowrap;
  }
  .bl-st::before, .iv-st::before {
    content: ''; width: 5px; height: 5px; border-radius: 50%;
    background: var(--amber); flex: none;
  }
  .bl-st[data-done="true"]::before, .iv-st[data-paid="true"]::before { background: var(--green); }

  /* ─── Invoiced vs collected strip ────────────────────────────────────── */
  .bill-strip {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
    margin-bottom: var(--s-3);
  }
  .bs-cell {
    display: flex; flex-direction: column; gap: 4px; min-width: 0;
    padding: 0 var(--s-4); border-left: 1px solid var(--line);
  }
  .bs-cell:first-child { border-left: none; padding-left: 0; }
  .bs-label { font-size: var(--t-label); font-weight: 600; letter-spacing: 0.01em; color: var(--ink-3); }
  /* Ink-first — all three figures on one footing; "Outstanding" is named
     by its label and sub-line, not by an amber number. */
  .bs-val {
    font-size: var(--t-md); font-weight: 600; color: var(--ink-0);
    letter-spacing: -0.01em; line-height: 1.1;
    font-variant-numeric: tabular-nums; white-space: nowrap;
  }
  .bs-sub {
    font-size: var(--t-xs); color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }

  .note-warn {
    display: flex; align-items: flex-start; gap: 8px;
    margin: 0 0 var(--s-3);
    font-size: var(--t-xs); color: var(--ink-2); line-height: 1.5;
  }
  .nw-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--amber); flex: none; margin-top: 6px; }

  @media (max-width: 720px) {
    /* Phone: the day rail drops its progress column onto a second line and
       the crew names wrap; nothing loses its label. */
    .day-row {
      grid-template-columns: 8px minmax(0, 1fr) 52px;
      row-gap: 4px;
    }
    .dr-crew { grid-column: 2 / -1; grid-row: 2; }
    .bill-strip { grid-template-columns: 1fr; row-gap: var(--s-3); }
    .bs-cell { border-left: none; padding: 0; }
    .bs-cell + .bs-cell { border-top: 1px solid var(--line); padding-top: var(--s-3); }
    /* 44px touch floor on every row that opens something. */
    .bl-row, .iv-row, .day-row { min-height: 44px; }
    .day-blocks { padding-left: 16px; }
    .iv-row { grid-template-columns: 64px minmax(0, 1fr) 52px; }
    .iv-date { display: none; }
    /* Thumb targets — call / map chips in the action row. */
    .sheet-contacts {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--s-2);
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  .sheet-contacts .contact-pill { justify-content: center; border-radius: var(--r-md); background: var(--bg-2); min-width: 0; }
  .contact-pill { min-height: 44px; padding: 8px 14px; }
  }

  .action-row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s-2);
  }

  /* Same flat contact chip as LeadDrill — transparent, hairline, ink. */
  .contact-pill {
    appearance: none; font: inherit; cursor: pointer;
    display: inline-flex; align-items: center; gap: 6px;
    padding: 6px 12px; border-radius: var(--r-pill);
    background: transparent; border: 1px solid var(--line-2);
    color: var(--ink-1); text-decoration: none;
    font-size: var(--t-xs); font-weight: 600;
    max-width: 100%; min-width: 0;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .contact-pill:hover { color: var(--ink-0); background: var(--bg-3); }
  /* Long emails clip inside the chip, never push the sheet sideways. */
  .cp-txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
