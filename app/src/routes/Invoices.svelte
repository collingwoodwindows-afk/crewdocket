<script>
  import { onMount } from 'svelte';
  import { store, markInvoicePaid, canManage, isAdminView, createInvoice, stampChase, viewerName, shareIdForInvoice, cleanerOptions } from '../lib/store.svelte.js';
  import { appOrigin, shareLink } from '../lib/env.js';
  import ActionMenu from '../lib/ActionMenu.svelte';
  import { navigate } from '../lib/router.svelte.js';
  import { money, moneyExact, moneyCents, relativeDay, dayInSentence, daysSince, daysPastDue, NET_DAYS, invoiceDue, todayISO, isoOffsetDays, colorFor, initials, payMethodLabel, greetName, greetClient } from '../lib/format.js';
  import { isInvoicePaid, documentHstRate, refundOwed, isOwner } from '../lib/pay.js';
  import { sendSMS, phoneMatches, normalizePhone, inAppTexting, handoffSentence } from '../lib/comms.svelte.js';
  import { searchRecords } from '../lib/search.js';
  import { actionFailed } from '../lib/firestore.js';
  import { parseDeposits, matchDeposits, AUTO_SAFE } from '../lib/etransferMatch.js';
  import Modal from '../lib/Modal.svelte';
  import ChaseQueue from '../lib/ChaseQueue.svelte';
  import Icon from '../lib/Icon.svelte';
  import StatusPill from '../lib/StatusPill.svelte';
  import Metric from '../lib/Metric.svelte';
  import Panel from '../lib/Panel.svelte';
  import DataTable from '../lib/DataTable.svelte';
  import EmptyState, { isDayOne } from '../lib/EmptyState.svelte';
  // `drills` is read, not only written: the row whose drill is open stays
  // marked (see `.is-open` in the stylesheet).
  // `lastOpened` = the row whose drill you just closed; see its contract in
  // drills.svelte.js. Paints as `.is-seen`, a quieter sibling of `.is-open`.
  import { drills, lastOpened, openInvoice, openClient } from '../lib/drills.svelte.js';
  import { toast } from '../lib/toast.svelte.js';
  import { recall, rememberAll } from '../lib/viewMemory.js';

  // ── ROLE GUARD ────────────────────────────────────────────────────────
  // This page carried five canManage() calls and NOT ONE of them gated the
  // route: they hide the collections radar and two empty-state CTAs. The
  // ledger itself reads `store.invoices` unscoped, so a cleaner who arrived
  // here read every customer's name and exactly how much they owe — the AR
  // book, in full. Affordance gating is not access control. Bounce on mount,
  // same shape as Contractors.svelte:49; /my-pay is the money page that IS
  // theirs.
  onMount(() => {
    if (!canManage()) navigate('/my-pay');
  });

  // ── VIEW MEMORY ───────────────────────────────────────────────────────
  // Search and filter survive leaving the page (lib/viewMemory.js — read its
  // header for why this is a session Map and not storage). Bulk `selected`
  // and every busy flag deliberately do NOT: coming back to pre-checked rows
  // and then hitting a bulk action is a destructive surprise.
  let q = $state(recall('invoices', 'q', ''));
  // unpaid | overdue | recent | paid | all | <bucket> where bucket is one of
  // 'b-w1' (8-14d), 'b-w2' (15-30d), 'b-w4' (31-60d), 'b-w8' (60+d). The
  // bucket filters are wired into the aging chart so Sam can click a slice
  // to drill the list down to just that age band.
  let filter = $state(recall('invoices', 'filter', 'unpaid'));
  $effect(() => { rememberAll('invoices', { q, filter }); });
  let selected = $state(new Set());
  // Touch bulk-select is entered on purpose (Select / Done in the ledger
  // header) — see DataTable's `selecting` note.
  let selecting = $state(false);

  // O(1) lookup maps for the hot paths — the row snippet, the client-column
  // sort, and the search filter each used to do linear store scans per
  // invoice (or per comparison). invoice.jobId is the canonical job link for
  // v2-created invoices; legacy invoices may not have it set.
  const clientById = $derived(new Map(store.clients.map(c => [c.id, c])));

  // ─── Hold a row for its menu (touch) ─── the gesture every list carries.
  // Open, Call, Text, and the customer's own link. Money verbs stay in the
  // drill: marking paid from a held row is a mis-tap away from a wrong ledger.
  let ctxInv = $state(null);
  let ctxMenu = $state(null);
  const ctxItems = $derived.by(() => {
    const inv = ctxInv;
    if (!inv) return [];
    const c = clientById.get(inv.clientId);
    const who = c?.name || inv.billToName || 'the client';
    const e164 = normalizePhone(c?.phone || inv.billToPhone || '');
    const shareId = shareIdForInvoice(inv);
    const out = [{ key: 'open', label: 'Open invoice', icon: 'external', onclick: () => openInvoice(inv.id) }];
    if (c) out.push({ key: 'client', label: 'Open ' + who, icon: 'clients', onclick: () => openClient(c.id) });
    if (e164) {
      out.push({ key: 'call', label: 'Call ' + who, icon: 'phone', onclick: () => { location.href = 'tel:' + e164; } });
      out.push({ key: 'text', label: 'Text ' + who, icon: 'messages', onclick: () => { location.href = 'sms:' + e164; } });
    }
    if (shareId) {
      out.push({ key: 'link', label: 'Copy customer link', icon: 'copy', onclick: async () => {
        try { await navigator.clipboard.writeText(shareLink(shareId)); toast.success('Link copied'); }
        catch (_) { toast.error('Could not copy'); }
      } });
    }
    return out;
  });
  function holdRow(inv) { ctxInv = inv; ctxMenu?.show(); }
  const jobById    = $derived(new Map(store.jobs.map(j => [j.id, j])));

  // daysSince imported from format.js (Infinity for missing). ageBucket is
  // only ever called with a truthy date; the aging loop below guards i.date so
  // an undated invoice never lands in the 60+ bucket.

  // THE amount an invoice is worth on this page. invoiceDue is the shared
  // read-side rule (grand verbatim when stamped, else the pre-tax total
  // grossed up); documentHstRate is the shared rate resolver — the document's
  // own stamped rate when it has a usable one, else the compiled 13%. Passing
  // the rate rather than letting the default apply is what makes this figure
  // identical to computeOwnerStats' AR block and to the invoice drill, on an
  // invoice that was issued at any rate other than today's.
  const invDue = (i) => invoiceDue(i, documentHstRate(i));
  // AN INVOICE FOR NOTHING IS NOT MONEY TO COLLECT. isInvoicePaid reads the
  // status flags only, so a $0 draft with no lines on it stays "unpaid"
  // forever — and every AR surface on this page counted it: the Overdue
  // metric, the aging ledger, the overdue filter and the collections radar
  // all carried ghosts that owe nobody anything, so the number in the band
  // did not match the money in the book. (ChaseQueue already guards with
  // `if (due <= 0) continue`, which is why nobody was ever texted about one.)
  // ONE predicate, read by all four, so the count, the chart, the filter and
  // the radar cannot disagree. The plain `unpaid` lane is deliberately NOT
  // gated on it: a $0 draft is unfinished work and belongs where you can
  // still find it.
  const owesMoney = (i) => !isInvoicePaid(i) && invDue(i) > 0;

  // ─── Chase state — the ladder the Chase Queue writes ────────────────────
  // store.stampChase puts `{ touches:[{ts,by,rung}], lastChasedAt,
  // snoozeUntil, state }` on the record. THE CONTRACT LIVES IN ChaseQueue
  // .svelte — rung is one per touch capped at 2, a row sleeps a night after
  // a nudge and a WEEK after the final notice. These three helpers implement
  // the same rule so a reminder fired from this page advances the same ladder
  // instead of running a second, invisible one beside it.
  const FINAL_RUNG = 2;
  const chaseOf = (rec) => (rec?.chase && typeof rec.chase === 'object') ? rec.chase : {};
  const touchesOf = (ch) => Array.isArray(ch.touches) ? ch.touches.length : 0;
  const rungOf = (ch) => Math.min(touchesOf(ch), FINAL_RUNG);
  // Sleeping = stamped to come back later, or terminally resolved.
  // markInvoicePaid stamps state:'closed', so a settled chase never wakes.
  function chaseSleeping(ch, today) {
    if (ch.state === 'dead' || ch.state === 'closed') return true;
    return !!(ch.snoozeUntil && ch.snoozeUntil > today);
  }
  // A payment promise the customer made in a text (stamped by ThreadIntel /
  // the Comms brain onto inv.promisedAt). Someone who said "e-transfer coming
  // Thursday" is not who you chase on Tuesday.
  const promiseLive = (inv, today) => !!(inv?.promisedAt && String(inv.promisedAt) >= today);
  // Hoisted so the row snippet doesn't build a Date per invoice per render.
  const today = $derived(todayISO());

  // What a phone row says after its dot: paid, or the days against terms —
  // the same "98d overdue" the dashboard prints, so the two screens agree.
  // "yesterday", "Tue, Oct 6" — a relative day mid-sentence.
  const lowerDay = (r) => (/^(Today|Yesterday|Tomorrow)$/.test(r) ? r.toLowerCase() : /^[A-Z][a-z]+day$/.test(r) ? 'on ' + r : r);

  function phoneState(inv, paid) {
    if (paid) return 'Paid';
    const late = daysPastDue(inv.date);
    if (late == null) return 'Pending';
    if (late > 0) return late === 1 ? '1 day overdue' : late + ' days overdue';
    if (late === 0) return 'Due today';
    if (late === -1) return 'Due tomorrow';
    return 'Due in ' + (-late) + ' days';
  }

  function ageBucket(iso, paid) {
    if (paid) return { label: 'Paid', tone: 'green' };
    const d = daysSince(iso);
    if (d <= 7)  return { label: 'Fresh',    tone: 'green' };
    if (d <= 14) return { label: 'Aging',    tone: 'amber' };
    if (d <= 30) return { label: 'Overdue',  tone: 'orange' };
    if (d <= 60) return { label: '30+ days', tone: 'red' };
    return        { label: '60+ days', tone: 'deep' };
  }

  // One rollup pass over the ledger. Every headline number and every aging
  // bucket comes out of a single loop — this used to be ~9 sibling deriveds
  // each doing their own full sweep (with repeated isInvoicePaid/daysSince
  // calls) on every invoice mutation.
  const rollup = $derived.by(() => {
    const r = {
      total: 0, paidCount: 0, unpaidCount: 0, recentCount: 0,
      totalPaid: 0, totalUnpaid: 0,
      overdueCount: 0, overdueTotal: 0,
      buckets: { current: 0, w1: 0, w2: 0, w4: 0, w8: 0 },
      counts:  { current: 0, w1: 0, w2: 0, w4: 0, w8: 0 }
    };
    for (const i of store.invoices) {
      r.total++;
      const paid = isInvoicePaid(i);
      const amt = invDue(i);
      const age = i.date ? daysSince(i.date) : null;
      // Same predicate the 'recent' filter uses, so its chip count can't lie.
      if (age != null && age <= 30) r.recentCount++;
      if (paid) {
        r.paidCount++; r.totalPaid += amt;
      } else {
        r.unpaidCount++; r.totalUnpaid += amt;
        if (age != null && age > 14 && amt > 0) { r.overdueCount++; r.overdueTotal += amt; }
        const d = age ?? 0; // undated unpaid invoices land in the freshest bucket
        // Aging is a ledger of money owed, so a $0 row occupies no rung of
        // it — see owesMoney above; bucketFilter is gated on the same rule.
        if (amt <= 0)      { /* owes nothing — no rung */ }
        else if (d <= 7)   { r.buckets.current += amt; r.counts.current++; }
        else if (d <= 14)  { r.buckets.w1 += amt; r.counts.w1++; }
        else if (d <= 30)  { r.buckets.w2 += amt; r.counts.w2++; }
        else if (d <= 60)  { r.buckets.w4 += amt; r.counts.w4++; }
        else               { r.buckets.w8 += amt; r.counts.w8++; }
      }
    }
    return r;
  });

  // Aging buckets (unpaid only) — cheap read off the rollup.
  const aging = $derived({ buckets: rollup.buckets, counts: rollup.counts });

  const agingTotal = $derived.by(() => {
    const a = aging;
    return a.buckets.current + a.buckets.w1 + a.buckets.w2 + a.buckets.w4 + a.buckets.w8;
  });
  // `agingPct()` lived here and had exactly one caller: the width of a
  // stacked-bar segment. The bar is gone (ZERO CHARTS — see the note on the
  // aging markup) and a percentage of the AR total is not a fact this page
  // states anywhere else, so the helper went with it rather than sitting
  // uncalled. `agingTotal` above is still read twice, by the panel heading.

  // ─── COLLECTIONS RADAR — "what do I chase first" ───────────────────────
  // Every unpaid invoice past 14 days (the same population the Overdue metric
  // and the `overdue` filter count, so the three can never disagree).
  //
  // ORDER IS THE WHOLE VALUE OF THIS PANEL. It used to be a flat
  // `amount × age` sort, which put the same $4,000 invoice at the top every
  // single morning whether or not Sam had texted that customer twenty minutes
  // earlier — the list could not tell "nobody has spoken to them" apart from
  // "chased three times, promised Thursday". So rows are TIERED first:
  //
  //   0  cold      — never chased, no promise. Nobody has asked for this money.
  //   1  due again — chased before, but the ladder's sleep has expired.
  //   2  in hand   — chased and still sleeping, or a payment promise on file.
  //
  // and only INSIDE a tier does amount × age decide, so the biggest oldest
  // untouched balance leads and a promise never outranks silence.
  const followUpAll = $derived.by(() => {
    const out = [];
    for (const i of store.invoices) {
      if (!i.date || !owesMoney(i)) continue;
      const age = daysSince(i.date);
      if (age <= 14) continue;
      const amt = invDue(i);
      const ch = chaseOf(i);
      const touches = touchesOf(ch);
      const sleeping = chaseSleeping(ch, today);
      const promised = promiseLive(i, today);
      out.push({
        ...i,
        _age: age,
        _late: age - NET_DAYS,
        _amt: amt,
        _score: amt * age,
        _touches: touches,
        _rung: rungOf(ch),
        _chasedDays: ch.lastChasedAt ? daysSince(ch.lastChasedAt) : null,
        _sleeping: sleeping,
        _promised: promised,
        // Sleeping and promised are both "someone is already on it".
        _tier: (sleeping || promised) ? 2 : (touches > 0 ? 1 : 0)
      });
    }
    return out.sort((a, b) => a._tier - b._tier || b._score - a._score);
  });
  // The rows the panel renders. The COUNT and the TOTAL below come from the
  // full list, never from this slice — the panel used to headline the sum of
  // its own top six as though it were the whole overdue book, so it read
  // "$2,100 · 6" beside a command band saying "$8,400 · 22".
  const followUp = $derived(followUpAll.slice(0, 6));
  const followUpTotal = $derived(followUpAll.reduce((s, i) => s + i._amt, 0));
  // Which invoices a nudge would actually reach: not already sleeping, no
  // live promise, and a phone number to text.
  const nudgeable = $derived(followUpAll.filter(i =>
    !i._sleeping && !i._promised && (clientById.get(i.clientId)?.phone || i.billToPhone)
  ));
  // How many TEXTS that is. sendRemindersFor collapses every invoice for one
  // phone into a single "you have $X outstanding" message, so counting
  // invoices on the button would promise five sends and make one. The button
  // states the number of people who will receive something.
  const nudgeTargets = $derived(new Set(
    nudgeable.map(i => clientById.get(i.clientId)?.phone || i.billToPhone)
  ).size);
  // Never chased, nobody promised anything — the honest "untouched" count.
  const untouchedCount = $derived(followUpAll.filter(i => i._tier === 0).length);

  // Bucket → filter map for clickable aging chart.
  // 'b-current' ALSO takes undated unpaid invoices, because the rollup above
  // puts them there (`const d = age ?? 0`). While it required a date, the ≤7d
  // legend row could read "4 · $900" and open a list of three — the chart
  // counted money the filter behind it refused to show.
  const bucketFilter = {
    'b-current': (i) => owesMoney(i) && (!i.date || daysSince(i.date) <= 7),
    'b-w1':      (i) => owesMoney(i) && i.date && daysSince(i.date) > 7  && daysSince(i.date) <= 14,
    'b-w2':      (i) => owesMoney(i) && i.date && daysSince(i.date) > 14 && daysSince(i.date) <= 30,
    'b-w4':      (i) => owesMoney(i) && i.date && daysSince(i.date) > 30 && daysSince(i.date) <= 60,
    'b-w8':      (i) => owesMoney(i) && i.date && daysSince(i.date) > 60
  };

  // ONE SEARCH LAW. Three hand-rolled `.includes()` tests used to live here,
  // so the same word reached a different set of invoices on this page than it
  // did in the command palette — and an invoice was unreachable by its
  // CLIENT'S ADDRESS, which is how half of them get described out loud.
  // searchRecords runs the real index over the whole ledger and hands back a
  // membership set; the page keeps its own date sort.
  //
  // Keyed off `store.invoices` (stable between store changes) rather than the
  // already-narrowed array, so the index is built once per data change and
  // reused for the whole typing burst instead of once per keystroke.
  const searchHits = $derived.by(() => {
    const term = q.trim();
    if (!term) return null;
    return new Set(searchRecords('invoice', store.invoices, term, { clients: store.clients }));
  });

  const filtered = $derived.by(() => {
    let arr = store.invoices;
    if (filter === 'unpaid')   arr = arr.filter(i => !isInvoicePaid(i));
    if (filter === 'paid')     arr = arr.filter(i => isInvoicePaid(i));
    if (filter === 'recent')   arr = arr.filter(i => i.date && daysSince(i.date) <= 30);
    if (filter === 'overdue')  arr = arr.filter(i => owesMoney(i) && i.date && daysSince(i.date) > 14);
    if (bucketFilter[filter])  arr = arr.filter(bucketFilter[filter]);
    const term = q.trim().toLowerCase();
    // phoneMatches stays as an OR: it is the app's one exact-digits law, and a
    // partial number typed with dashes must keep landing on the nose.
    if (term && searchHits) {
      arr = arr.filter(i => searchHits.has(i)
        || phoneMatches(clientById.get(i.clientId)?.phone || i.billToPhone, term));
    }
    arr = arr.slice().sort((a, b) => {
      const dir = (filter === 'unpaid' || filter === 'overdue') ? 1 : -1;
      return (a.date || '').localeCompare(b.date || '') * dir;
    });
    return arr;
  });

  const totalUnpaid  = $derived(rollup.totalUnpaid);
  const totalPaid    = $derived(rollup.totalPaid);

  // Purge stale selections when the visible list narrows. Called explicitly
  // from the filter buttons + search input rather than a write-state $effect
  // that rebuilt a Set on every keystroke.
  function pruneSelection() {
    if (!selected.size) return;
    const visibleIds = new Set(filtered.map(i => i.id));
    const next = new Set();
    for (const id of selected) if (visibleIds.has(id)) next.add(id);
    if (next.size !== selected.size) selected = next;
  }
  function setFilter(v) { filter = v; pruneSelection(); }

  // ─── Money that has to go back out ───────────────────────────────────
  // A payment stamped `needsRefund` (an overpayment, a duplicate card charge,
  // a cancelled job already settled) was visible only inside the drill, so an
  // invoice the business OWES money on read as a plain settled row on the one
  // page that is supposed to know where every dollar is. pay.js owns the
  // predicate; this map is only how the ledger reads it back.
  const refundByInvoice = $derived.by(() => {
    const m = new Map();
    for (const inv of store.invoices) {
      const rs = refundOwed(inv, store.payments || []);
      if (!rs.length) continue;
      m.set(inv.id, rs.reduce((sum, r) => sum + (Number(r.amount) || 0), 0));
    }
    return m;
  });

  const overdueCount = $derived(rollup.overdueCount);
  const overdueTotal = $derived(rollup.overdueTotal);
  const collectionRate = $derived(rollup.total ? Math.round((rollup.paidCount / rollup.total) * 100) : 0);

  // ─── The chase queue, from the page that owns the money ───────────────
  // It mounted on Dashboard and Calendar only, while THIS page read the same
  // chase ladder (chaseOf/rungOf above) to draw its collections radar. The
  // one screen where an operator is already looking at what is owed had no
  // door to the queue that works it.
  let chaseOpen = $state(false);

  // ─── E-TRANSFERS: PASTE THE EMAILS, FIND THE INVOICES ─────────────────
  // Interac notifications land in a mailbox, not in this app, so every one of
  // them used to be reconciled by eye against the ledger. etransferMatch.js
  // has done the matching since the day it was written and NOTHING mounted
  // it. Paste the block, read the verdicts, mark the ones you agree with.
  //
  // NOTHING HERE CONTACTS ANYBODY. It reads text the operator pasted and
  // writes payments they confirmed; there is no send path on this sheet.
  let etOpen = $state(false);
  let etBlob = $state('');
  let etBusy = $state(false);
  let etDone = $state(new Set());

  // The shape matchDeposits wants: one open invoice, with the figure THIS
  // page bills at (invDue) and the client's name resolved through the book,
  // because an Interac email carries a person's name and never an invoice id.
  //
  // AN INVOICE SETTLED FROM THIS SHEET STAYS IN THE POOL. It is no longer
  // open, but dropping it would strip `match` off the very row that just
  // succeeded, and the row would flip from "Marked paid" back to a dash the
  // instant the write landed. It cannot be double-claimed: matchDeposits
  // consumes an invoice once, and the same inputs produce the same pairing.
  const etOpenInvoices = $derived(
    store.invoices
      .filter(i => !isInvoicePaid(i) || etDone.has(i.id))
      .map(i => ({
        id: i.id,
        num: i.num ?? i.id,
        date: i.date || '',
        clientId: i.clientId,
        amount: invDue(i),
        clientName: nameOf(i)
      }))
  );
  const etRows = $derived.by(() => {
    const blob = etBlob.trim();
    if (!blob) return [];
    return matchDeposits(parseDeposits(blob), etOpenInvoices);
  });
  const etSafe = $derived(etRows.filter(r => r.confidence === AUTO_SAFE && r.match && !etDone.has(r.match.id)));

  async function etMarkPaid(row) {
    if (etBusy || !row?.match) return;
    etBusy = true;
    try {
      if ((await markInvoicePaid(row.match.id, 'etransfer')) === false) return;
      etDone = new Set(etDone).add(row.match.id);
      toast.success('Invoice #' + row.match.num + ' marked paid by e-transfer');
    } catch (e) {
      toast.error(actionFailed('mark invoice #' + row.match.num + ' paid', e));
    } finally { etBusy = false; }
  }
  async function etApplyAllSafe() {
    if (etBusy) return;
    const rows = etSafe;
    if (rows.length === 0) return;
    const { confirmMoney } = await import('../lib/moneyConfirm.svelte.js');
    if (!(await confirmMoney({ title: `Mark ${rows.length} matched invoice${rows.length === 1 ? '' : 's'} paid by e-transfer?`, body: rows.map((r) => '#' + r.match.num).join(', '), confirmLabel: 'Yes, mark paid' }))) return;
    etBusy = true;
    const done = new Set(etDone);
    let n = 0;
    try {
      for (const r of rows) {
        await markInvoicePaid(r.match.id, 'etransfer', { confirmed: true });
        done.add(r.match.id);
        n++;
      }
      toast.success('Marked ' + n + ' invoice' + (n === 1 ? '' : 's') + ' paid by e-transfer');
    } catch (e) {
      toast.error(n
        ? `${n} marked paid. ` + actionFailed(`apply the other ${rows.length - n}`, e)
        : actionFailed('apply the exact matches', e));
    } finally {
      // COMMIT WHAT LANDED, even on a failure part-way down the list. A write
      // that succeeded is a payment on the books; leaving its id out of
      // `etDone` would drop that invoice from `etOpenInvoices` on the next
      // recompute, and matchDeposits — working from a smaller pool — would
      // re-pair its deposit onto somebody else's invoice.
      etDone = done;
      etBusy = false;
    }
  }

  // Manual invoice — bill without completing a job. Creates a blank draft
  // and opens the drill straight on its Build tab (client picker + catalog
  // + line items). The auto-invoice and quote-convert paths are untouched.
  let newBusy = $state(false);
  async function newInvoice() {
    if (newBusy) return;
    newBusy = true;
    try {
      const id = await createInvoice();
      toast.success('Invoice #' + id + ' drafted — pick the client and add lines');
      openInvoice(id);
    } catch (e) {
      toast.error(actionFailed('draft a new invoice', e));
    } finally { newBusy = false; }
  }

  // ── CLAIM `quickadd:invoice` ──────────────────────────────────────────
  // QuickAddFab dispatches a CANCELABLE `quickadd:invoice` and falls back to
  // its own createInvoice() if nobody catches it — correct everywhere except
  // here, where it is a second create path with a second busy flag that
  // `newBusy` above cannot see. On the ledger page that means two invoice
  // NUMBERS burned from one intent, and an empty invoice in the book. Claim
  // the event while this route is mounted: one path, one flag. (The handshake
  // is documented at QuickAddFab.svelte:96.)
  function onQuickAddInvoice(e) {
    e.preventDefault();
    newInvoice();
  }
  onMount(() => {
    window.addEventListener('quickadd:invoice', onQuickAddInvoice);
    return () => window.removeEventListener('quickadd:invoice', onQuickAddInvoice);
  });

  function toggleSelect(id, e) {
    e?.stopPropagation();
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    selected = next;
  }
  // (No local select-all: DataTable owns the header checkbox and selects
  // every sorted row. The dead copy that used to live here capped at 120 and
  // would have quietly under-selected a long ledger.)
  function clearSelection() { selected = new Set(); }
  const selectedCount = $derived(selected.size);
  const selectedTotal = $derived.by(() => {
    let t = 0;
    for (const inv of store.invoices) if (selected.has(inv.id)) t += invDue(inv);
    return t;
  });

  async function bulkMarkPaid() {
    if (!selectedCount) return;
    const ids = Array.from(selected);
    const { confirmMoney } = await import('../lib/moneyConfirm.svelte.js');
    if (!(await confirmMoney({ title: `Mark ${ids.length} invoice${ids.length === 1 ? '' : 's'} paid?`, body: `${money(selectedTotal)} total.`, confirmLabel: 'Yes, mark paid' }))) return;
    let done = 0, failed = 0;
    for (const id of ids) {
      try { await markInvoicePaid(id, 'cash', { confirmed: true }); done++; }
      catch (e) { failed++; console.error('[invoices] bulk mark-paid failed for #' + id, e); }
    }
    // Never report a silent all-fail as success. When every write bounced
    // (offline, rules) the old copy still said "Marked 0 paid" in the
    // success colour and cleared the selection, so the money looked settled.
    if (failed && done)   toast.warn(`Marked ${done} paid · ${failed} failed`);
    else if (failed)      toast.error(`Couldn't mark ${failed} paid — nothing was saved`);
    else                  toast.success(`Marked ${done} paid`);
    if (done) clearSelection();
  }
  // A reminder IS a chase touch. Stamping it here is what keeps this page,
  // the invoice drill and the Chase Queue on ONE ladder: without it a text
  // sent from the radar was invisible to the queue, which would then draft
  // the identical nudge tomorrow at the same rung. Ladder rule (rung capped
  // at 2, final notice sleeps a week not a night) mirrors ChaseQueue.svelte.
  async function stampReminderTouch(inv) {
    const ch = chaseOf(inv);
    const rung = rungOf(ch);
    const nowIso = new Date().toISOString();
    await stampChase('invoice', inv.id, {
      touches: [{ ts: nowIso, by: viewerName(), rung }],
      lastChasedAt: nowIso,
      snoozeUntil: isoOffsetDays(todayISO(), rung >= FINAL_RUNG ? 7 : 1)
    });
  }

  // Shared reminder dispatch — collapses N invoices for the same client
  // into one "you have X outstanding" SMS so Sam doesn't blast the same
  // person five times in a row. Phone falls back to the invoice's own
  // billTo number (ChaseQueue reads the same pair); an invoice billed to
  // someone with no client record used to be silently unreachable.
  async function sendRemindersFor(invList, label = 'invoices') {
    const byPhone = new Map();
    for (const inv of invList) {
      if (isInvoicePaid(inv)) continue;
      const c = clientById.get(inv.clientId);
      const phone = c?.phone || inv.billToPhone;
      if (!phone) continue;
      if (!byPhone.has(phone)) byPhone.set(phone, { client: c, name: c?.name || inv.billToName || '', invoices: [] });
      byPhone.get(phone).invoices.push(inv);
    }
    if (!byPhone.size) { toast.warn(`No ${label} have a phone number to text.`); return { sent: 0, failed: 0 }; }
    // WITHOUT A BUSINESS NUMBER, ONE PERSON AT A TIME. A reminder to one
    // client hands off to the phone's own Messages like every other single
    // send; a batch can't be handed off (one compose sheet per person), and
    // used to fail with a refusal the operator had no way to act on.
    const handoff = !inAppTexting();
    if (handoff && byPhone.size > 1) {
      toast.info('Texting several clients at once needs a business number. Use Remind on each one — it opens in your Messages.');
      return { sent: 0, failed: 0 };
    }
    let sent = 0, failed = 0;
    // WHY it failed, not just how many. Every one of these sends used to die
    // into `catch { failed++ }` and the operator was told "2 failed" with no
    // reason at all — offline, opted out, bad number and out of credit all
    // read the same. sendSMS rejects with the human sentence on `.message`
    // and the kind on `.code`; keep the first one and let firestore.js say it.
    let firstFail = null;
    const stamped = [];
    for (const [phone, { client, name: fullName, invoices }] of byPhone) {
      const totalOwed = invoices.reduce((s, i) => s + invDue(i), 0);
      const name = client ? greetClient(client, fullName) : greetName(fullName);
      const noun = invoices.length === 1 ? 'invoice' : `${invoices.length} invoices`;
      // GSM-7 ONLY. The em dash that used to sit after "reminder" is not in
      // the GSM alphabet, so every one of these reminders left as UCS-2 - 70
      // characters a segment instead of 160, which split most of them in two
      // and billed double. A colon carries the same beat and encodes clean.
      const body = `Hi ${name}, friendly reminder: your ${noun} for ${moneyExact(totalOwed)} ${invoices.length === 1 ? 'is' : 'are'} still outstanding. Let me know if you have any questions. Thanks!`;
      try {
        const r = await sendSMS({ toPhone: phone, body, clientId: client?.id ?? null, invoiceId: invoices[0].id, sender: 'v2-bulk-reminder', handoff });
        if (r?.handedOff) {
          // Handed to the phone: logged as chased (they chose to send it),
          // and the toast says where the text is waiting.
          for (const inv of invoices) {
            try { await stampReminderTouch(inv); } catch (_) {}
          }
          toast.info(handoffSentence(r, phone));
          return { sent: 1, failed: 0 };
        }
        sent++;
        stamped.push(...invoices);
      } catch (e) { failed++; if (!firstFail) firstFail = e; }
    }
    // Stamp only what actually went out. A failed send must not advance the
    // ladder — that would sleep an invoice nobody was ever told about.
    for (const inv of stamped) {
      try { await stampReminderTouch(inv); }
      catch (e) { console.warn('[invoices] chase stamp failed for #' + inv.id, e); }
    }
    if (sent && !failed) toast.success(`Reminded ${sent} client${sent === 1 ? '' : 's'} · logged as chased`);
    else if (sent && failed) {
      toast.warn(`${sent} sent. ` + actionFailed(failed === 1 ? 'send the other one' : `send the other ${failed}`, firstFail));
    } else {
      toast.error(actionFailed(failed === 1 ? 'send that reminder' : `send those ${failed} reminders`, firstFail));
    }
    return { sent, failed };
  }
  async function bulkSendReminder() {
    if (!selectedCount) return;
    const list = store.invoices.filter(i => selected.has(i.id));
    await sendRemindersFor(list, 'selected invoices');
  }
  // Nudge everything that's genuinely waiting on a nudge — the `nudgeable`
  // set, whose size is printed on the button. This used to send to whatever
  // six rows happened to render, under a label that said "all".
  let radarBusy = $state(false);
  async function remindAllFollowUp() {
    if (radarBusy || nudgeable.length === 0) return;
    radarBusy = true;
    try {
      await sendRemindersFor(nudgeable, 'overdue invoices');
    } finally {
      radarBusy = false;
    }
  }
  // One row, one tap. The most common collections action there is, and it
  // took four clicks (open drill → Send tab → composer → send).
  let rowBusy = $state(null);
  async function remindOne(inv) {
    if (rowBusy) return;
    rowBusy = inv.id;
    try {
      await sendRemindersFor([inv], 'this invoice');
    } finally {
      rowBusy = null;
    }
  }

  // initials/colorFor are shared helpers from format.js — flat muted solid
  // per name (CARBON: no gradient fills, avatars included).
  const avatarColor = colorFor;

  // ─── Presentational-only derivations (no data math changes) ───────────
  // Everything below is for the cockpit chrome: trailing sparklines, the
  // paid-rate trend chip, the resolved client name + monogram per row, and
  // the hero sub-readouts. None of it changes how invoices are computed,
  // filtered, sorted, or written — it just shapes existing values for the
  // instrument cluster.

  const unpaidCount = $derived(rollup.unpaidCount);

  // Resolve the display name for an invoice the same way the row snippet
  // does, so the avatar monogram + row name always agree. Mirrors the
  // fallback chain already used inline (client → linked-job client →
  // stamped name).
  function nameOf(inv) {
    const c = clientById.get(inv.clientId);
    const job = inv.jobId ? jobById.get(inv.jobId) : null;
    const jobClient = job?.clientId ? clientById.get(job.clientId) : null;
    return c?.name
      || jobClient?.name
      || inv.clientName
      || inv.to
      || 'Client #' + (inv.clientId ?? '?');
  }

  // THE SPARKLINE RESIDUE IS GONE. Three 12-week arrays (billed, collected,
  // newInv), a `weeklySeries` view over them and a `collectedTrend` percentage
  // were still being computed on every invoice mutation to feed an
  // instrument-cluster sparkline that the chroma diet deleted — nothing has
  // rendered any of them since. CARBON states no charts, so the arithmetic
  // behind the chart goes with the chart.

  // Aging bar segments as data so the markup stays declarative + keyed.
  // Each entry carries its bucket-filter key (preserving the existing
  // `filter = 'b-*'` wiring), tone class, label, amount + count.
  const agingSegs = $derived.by(() => {
    const a = aging;
    return [
      { key: 'b-current', cls: 'green',  label: 'Under a week',  amt: a.buckets.current, count: a.counts.current },
      { key: 'b-w1',      cls: 'amber',  label: '1–2 weeks',     amt: a.buckets.w1,      count: a.counts.w1 },
      { key: 'b-w2',      cls: 'orange', label: '2–4 weeks',     amt: a.buckets.w2,      count: a.counts.w2 },
      { key: 'b-w4',      cls: 'red',    label: '1–2 months',    amt: a.buckets.w4,      count: a.counts.w4 },
      { key: 'b-w8',      cls: 'deep',   label: 'Over 2 months', amt: a.buckets.w8,      count: a.counts.w8 }
    ];
  });

  // ─── Presentational-only Atlas shaping ────────────────────────────────
  // Display strings + filter-chip data for the command header band. None of
  // these change a computed value — they format existing derives so the
  // header reads as a clean Atlas instrument cluster.

  // Status filter chips — mirrors the FilterBar `filters` config that drove
  // the old composition (same values, same counts, same `filter = v` wiring),
  // rendered as inline Atlas segmented chips inside the command panel.
  // EVERY chip states its own count. Two of them used to pass `count: null`
  // and render bare, so "Last 30d" and "Paid" were the only filters on the
  // page you had to click to find out how much was behind them.
  const statusChips = $derived([
    { value: 'unpaid',  label: 'Unpaid',   count: unpaidCount },
    { value: 'overdue', label: 'Overdue',  count: overdueCount, warn: overdueCount > 0 },
    { value: 'recent',  label: 'Last 30 days', count: rollup.recentCount },
    { value: 'paid',    label: 'Paid',     count: rollup.paidCount },
    { value: 'all',     label: 'All',      count: rollup.total }
  ]);

  // ─── Footer aggregate + split empty state (cockpit vocabulary) ──────────
  // The ledger proves its own total: this sum sits under the amount column
  // and must reconcile with what the command band claims. Presentational read
  // of the same `filtered` list the rows render — no filter logic here.
  const filteredTotal = $derived(filtered.reduce((s, i) => s + invDue(i), 0));
  // Anything the user chose that narrows the ledger. Drives the "Filtered ·"
  // prefix so a partial total is never mistaken for the whole book.
  const isNarrowed = $derived(q.trim() !== '' || filter !== 'all');
  // The footer's "Filtered ·" is for a view the owner chose. The page opens
  // on Unpaid, whose own header names it — that view, and All, aren't.
  const footerFiltered = $derived(q.trim() !== '' || (filter !== 'unpaid' && filter !== 'all'));
  function clearFilters() { q = ''; setFilter('all'); }
  // Workspace-wide emptiness, not ledger emptiness — see EmptyState.isDayOne.
  const dayOne = $derived(isDayOne(store));

  // Does the AR section split 7/5? Only when there's something to chase —
  // otherwise the aging chart takes the full row instead of leaving a hole.
  const hasRadar = $derived(canManage() && followUpAll.length > 0);
  // The aging panel earns its place once some money is LATE. Before that it
  // broke two on-time invoices into "≤7d $62 / 8–14d $62" — a chart of
  // nothing to do, pushing the invoices themselves below a phone's fold.
  const showAging = $derived(agingTotal > 0 && overdueCount > 0);

  // Human label for the currently-active filter — used in the list panel's
  // header so the band and the table agree on what's being shown. Covers the
  // clickable aging-bucket filters too.
  const activeFilterLabel = $derived.by(() => {
    const named = {
      unpaid: 'Unpaid', overdue: 'Overdue', recent: 'Last 30 days',
      paid: 'Paid', all: 'All invoices',
      'b-current': 'Under a week old', 'b-w1': '1–2 weeks old', 'b-w2': '2–4 weeks old',
      'b-w4': '1–2 months old', 'b-w8': 'Over 2 months old'
    };
    return named[filter] || 'Invoices';
  });
</script>

<div class="bento">

  <!-- ───────── COMMAND BAND ─────────
       Same rhythm as Jobs / Quotes / Leads: identity row, then the headline
       quartet on one hairline-divided instrument. Outstanding and Overdue are
       doors — the whole cell filters the ledger below (setFilter wiring
       unchanged). Collected and Paid rate have no destination, so they carry
       no hover: the presence of hover IS the affordance vocabulary. -->
  <section class="command-band cb-stack" data-span="12">
    <div class="cb-head-row">
      <div class="cmd-id">
        <span class="eyebrow">Getting paid</span>
        <h1 class="cmd-title">Invoices</h1>
        <p class="cmd-sub">
          <span class="nw">{money(totalUnpaid)} open</span> · <span class="nw">{unpaidCount} invoice{unpaidCount === 1 ? '' : 's'}</span>{#if overdueCount > 0}{' · '}<span class="nw">{overdueCount} past 14 days</span>{/if}
        </p>
      </div>
      {#if canManage()}
        <div class="cmd-actions">
          {#if isAdminView()}
            <button class="band-btn" type="button" onclick={() => etOpen = true} title="Paste the Interac notification emails and match them to open invoices">
              <Icon name="dollar" size={14} />
              <span>Match e-transfers</span>
            </button>
          {/if}
          <button class="band-btn" type="button" onclick={() => chaseOpen = true} title="Everything worth chasing — overdue money, stalled quotes, overdue regulars, cooling leads">
            <Icon name="clock" size={14} />
            <span>Chase queue</span>
          </button>
          <button class="new-btn" type="button" onclick={newInvoice} disabled={newBusy} title="Bill without completing a job — opens the invoice builder">
            <Icon name="plus" size={15} />
            <span>New invoice</span>
          </button>
        </div>
      {/if}
    </div>

    <div class="cmd-metrics">
      <button class="cmd-metric" class:active={filter === 'unpaid'} type="button" onclick={() => setFilter('unpaid')} aria-label="Show unpaid invoices">
        <Metric label="Outstanding" value={money(totalUnpaid)} tone="gold"
          sub={`${unpaidCount} open invoice${unpaidCount === 1 ? '' : 's'}`} />
      </button>
      <button class="cmd-metric" class:active={filter === 'overdue'} type="button" onclick={() => setFilter('overdue')} aria-label="Show overdue invoices">
        <Metric label="Overdue 14+ days" value={money(overdueTotal)} tone={overdueCount > 0 ? 'negative' : 'neutral'}
          sub={overdueCount === 0 ? 'nothing past 14 days' : `${overdueCount} invoice${overdueCount === 1 ? '' : 's'}`} />
      </button>
      <div class="cmd-metric cmd-metric-static">
        <!-- Invoices carry their tax, so this runs higher than Profit's revenue
             (which is before tax) — say so, or the two pages disagree. -->
        <Metric label="Collected" value={money(totalPaid)} tone="positive" sub="all time, with tax" />
      </div>
      <div class="cmd-metric cmd-metric-static">
        <Metric label="Paid rate" value={`${collectionRate}%`} sub={`${rollup.paidCount} of ${rollup.total} settled`} />
      </div>
    </div>

    <!-- Search + status chips live IN THE BAND on every cockpit page. They
         used to sit in the ledger panel's header here (and half-in, half-out
         on Quotes), which meant the same two controls appeared in a different
         place on each of the four pages. Handlers are unchanged. -->
    <div class="cmd-controls">
      <label class="cmd-search">
        <Icon name="search" size={15} />
        <input
          type="search"
          value={q}
          oninput={(e) => { q = e.currentTarget.value; pruneSelection(); }}
          placeholder="Search invoices, clients, notes…"
          aria-label="Search invoices"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="none"
          spellcheck="false"
          enterkeyhint="search"
        />
      </label>
      <div class="pills" role="group" aria-label="Filter invoices by status">
        <!-- "Overdue 0" is not a choice: a chip with nothing behind it waits
             for its first invoice. Unpaid (the page's own view), All and the
             selected chip always stay. -->
        {#each statusChips.filter((c) => c.count > 0 || c.value === 'unpaid' || c.value === 'all' || c.value === filter) as chip (chip.value)}
          <button
            type="button"
            class="pill"
            class:active={filter === chip.value}
            class:warn={chip.warn}
            onclick={() => setFilter(chip.value)}
          >
            {chip.label}
            {#if chip.count != null}<span class="pill-count">{chip.count}</span>{/if}
          </button>
        {/each}
      </div>
    </div>
    </section>

  <!-- ───────── AR aging — the page's ONE chart ─────────
       Every band and legend row is a button that filters the ledger to that
       age band (`filter = 'b-*'` wiring fully preserved). Sits above the
       ledger and nothing visual follows once the ledger starts. -->
  {#if showAging}
    <Panel span={hasRadar ? 7 : 12}>
      {#snippet header()}
        <div class="phead">
          <span class="eyebrow">How long it's been owed</span>
          <h2 class="phead-title">{money(agingTotal)} due</h2>
        </div>
        <span class="phead-meta">{unpaidCount} open invoice{unpaidCount === 1 ? '' : 's'}</span>
      {/snippet}

      <div class="aging">
        <!-- ZERO CHARTS. A 10px stacked proportion bar used to sit here, one
             segment per age band, width ∝ dollars. It was a chart, and it was
             a chart that said nothing the rows below it did not already say
             outright: every band's label, count and exact amount are printed
             on the ledger rail, and every one of those rows is the same
             click-to-filter control the segments were. So the bar carried no
             fact and no action of its own — only a shape.
             Removing it also settles a real defect the composition had: the
             two controls were not equivalent. A band under ~1% of the total
             rendered as a 4px sliver (`min-width: 4px`) that was effectively
             un-hittable on a phone, while its ledger row was a full 40px
             target stating the same number. One control, and it is the one
             that works. -->
        <!-- Ledger rows, not a chip grid: label left, count and amount right
             on one tabular rail — the same money treatment the list below
             uses. Each row filters the ledger to its band. -->
        <div class="aging-legend">
          <!-- Only the bands holding money. Three "$0" rows at 42% opacity used
               to lead a five-row ladder whose answer was in the last two. A band
               that is the active filter stays, so the filter can be seen and
               cleared even after its last invoice is paid. -->
          {#each agingSegs.filter(sg => sg.amt > 0 || filter === sg.key) as seg (seg.key)}
            <button
              type="button"
              class="leg"
              class:active={filter === seg.key}
              class:empty={seg.amt === 0}
              onclick={() => setFilter(seg.key)}
            >
              <span class="leg-dot dot-{seg.cls}" aria-hidden="true"></span>
              <span class="leg-txt">{seg.label}</span>
              <span class="leg-ct">{seg.count} invoice{seg.count === 1 ? '' : 's'}</span>
              <span class="leg-amt">{money(seg.amt)}</span>
            </button>
          {/each}
        </div>
      </div>
    </Panel>

    <!-- ───────── Collections radar ─────────
         THE chase list. Every row answers the four questions a collections
         call needs answered before you dial: how old, how much, has anyone
         already asked, and what happened when they did. Untouched money
         leads; a live promise or a fresh nudge sinks. The trailing button is
         the chase itself — one tap, one text, one ladder touch. -->
    {#if hasRadar}
      <Panel span={showAging ? 5 : 12} tone="cobalt">
        {#snippet header()}
          <div class="phead">
            <span class="eyebrow">Collections radar</span>
            <h2 class="phead-title">{money(followUpTotal)}</h2>
          </div>
          <!-- A batch needs the business number (each row's own Remind
               hands off to the phone without one). -->
          {#if inAppTexting()}
          <button
            class="nudge-cta"
            type="button"
            onclick={remindAllFollowUp}
            disabled={radarBusy || nudgeTargets === 0}
            title={nudgeTargets === 0
              ? 'Everyone overdue has either been chased already or has a payment promise on file'
              : 'One text per person, deduped — skips anyone already chased or promising to pay'}
            aria-label="Send reminders to {nudgeTargets} overdue clients"
          >
            <Icon name="send" size={13} />
            {radarBusy ? 'Sending…' : nudgeTargets === 0 ? 'All chased' : `Nudge ${nudgeTargets}`}
          </button>
          {/if}
        {/snippet}

        <button class="radar-lead" type="button" onclick={() => setFilter('overdue')} aria-label="Filter to overdue invoices">
          <span class="radar-count">{followUpAll.length}</span>
          <span class="radar-copy">overdue · <span class="nw">{untouchedCount} never chased</span></span>
          <span class="radar-go" aria-hidden="true"><Icon name="arrow-right" size={13} /></span>
        </button>

        <ul class="radar-list">
          {#each followUp as inv, idx (`fu-${inv.id ?? idx}`)}
            {@const name = nameOf(inv)}
            {@const canText = !!(clientById.get(inv.clientId)?.phone || inv.billToPhone)}
            <li>
              <div class="radar-row" class:radar-row-quiet={inv._tier === 2} class:is-open={drills.invoiceId === inv.id}>
                <button class="radar-open" type="button" aria-current={drills.invoiceId === inv.id ? 'true' : undefined} onclick={() => openInvoice(inv.id)} title="Open invoice #{inv.id}">
                  <span class="radar-mono" style="--ava: {avatarColor(name)}" aria-hidden="true">{initials(name)}</span>
                  <span class="radar-id">
                    <span class="radar-name">{name}</span>
                    <!-- The chase record, in words. Tone is a dot, never a
                         capsule — a promise is green, a live nudge amber. -->
                    <span class="radar-state">
                      <!-- Age rides here only on phones, where the dedicated
                           age column gives way to the 44px send target. -->
                      <span class="radar-age-inline">{inv._late}d overdue ·</span>
                      {#if inv._promised}
                        <i class="rs-dot" data-tone="green" aria-hidden="true"></i><span class="nw">promised {inv.promisedAt}</span>
                      {:else if inv._touches > 0}
                        <i class="rs-dot" data-tone="amber" aria-hidden="true"></i><span class="nw">chased {inv._touches}×{inv._chasedDays != null && Number.isFinite(inv._chasedDays) ? ' · ' + (inv._chasedDays === 0 ? 'today' : inv._chasedDays + 'd ago') : ''}</span>{#if inv._rung >= 2}<span class="nw">{' · '}final</span>{/if}
                      {:else}
                        <i class="rs-dot" data-tone="cold" aria-hidden="true"></i><span class="nw">never chased</span>
                      {/if}
                    </span>
                  </span>
                  <span class="radar-age">{inv._late}d overdue</span>
                  <span class="radar-amt">{money(inv._amt)}</span>
                </button>
                {#if canText}
                  <button
                    class="radar-nudge"
                    type="button"
                    onclick={() => remindOne(inv)}
                    disabled={rowBusy != null}
                    title={inv._sleeping ? 'Already chased — texting again advances the ladder' : `Text ${name} about ${money(inv._amt)}`}
                    aria-label="Text {name} a reminder"
                  >
                    {#if rowBusy === inv.id}<span class="rn-wait">…</span>{:else}<Icon name="send" size={12} />{/if}
                  </button>
                {:else}
                  <span class="radar-nophone" title="No phone on this invoice or its client">—</span>
                {/if}
              </div>
            </li>
          {/each}
        </ul>
        {#if followUpAll.length > followUp.length}
          <button class="radar-more" type="button" onclick={() => setFilter('overdue')}>
            +{followUpAll.length - followUp.length} more overdue <Icon name="arrow-right" size={11} />
          </button>
        {/if}
      </Panel>
    {/if}
  {/if}

  <!-- ───────── Invoice list ─────────
       The AR ledger inside its own Panel. Search + active-view live in the
       header; the DataTable is restyled to Atlas (calm rows, age pills,
       crew/cash chips). Every column, sortFn, snippet, and handler is
       preserved verbatim from the original composition. -->
  <Panel span={12}>
    {#snippet header()}
      <div class="phead list-phead">
        <span class="eyebrow">{activeFilterLabel}</span>
        <h2 class="phead-title">{filtered.length} invoice{filtered.length === 1 ? '' : 's'}</h2>
      </div>
      {#if filtered.length > 0}
        <span class="phead-end list-phead-end">
          <span class="phead-meta">{money(filteredTotal)}</span>
          <button class="sel-toggle" type="button" onclick={() => { if (selecting) { selecting = false; selected = new Set(); } else { selecting = true; } }} aria-pressed={selecting}>
            {selecting ? 'Done' : 'Select'}
          </button>
        </span>
      {/if}
    {/snippet}

    <DataTable
      items={filtered}
      selectable
      bind:selected
      bind:selecting
      onopen={(inv) => openInvoice(inv.id)}
      onhold={holdRow}
      rowKey={(inv) => inv.id}
      columns={[
        { key: 'client', label: 'Client',  width: 'minmax(200px, 2fr)', sortable: true, sortFn: (a, b) => (clientById.get(a.clientId)?.name || '').localeCompare(clientById.get(b.clientId)?.name || '') },
        { key: 'id',     label: 'Invoice', width: '96px',  sortable: true },
        { key: 'status', label: 'Status',  width: 'minmax(112px, 0.9fr)' },
        { key: 'crew',   label: 'Crew',    width: 'minmax(130px, 1fr)' },
        { key: 'date',   label: 'Issued',  width: 'minmax(118px, 1fr)', align: 'right', sortable: true },
        { key: 'amt',    label: 'Amount',  width: 'minmax(120px, 0.8fr)', align: 'right', sortable: true, sortFn: (a, b) => invDue(a) - invDue(b) }
      ]}
    >
      <!-- Bank-statement column order: who owes → which invoice → what state →
           who worked it → how old → HOW MUCH. Money is the last data column so
           every figure stacks on one right rail. -->
      {#snippet row(inv, isSel)}
        {@const paid = isInvoicePaid(inv)}
        {@const bucket = inv.date ? ageBucket(inv.date, paid) : { label: paid ? 'Paid' : 'Pending', tone: paid ? 'green' : 'indigo' }}
        {@const job = inv.jobId ? jobById.get(inv.jobId) : null}
        {@const name = nameOf(inv)}
        {@const cleaner = job?.cleaner || ''}
        {@const isCash = String(inv.payMethod || '').toLowerCase() === 'cash'}
        {@const overdue = !paid && inv.date && daysSince(inv.date) > 14}
        {@const chaseTouches = !paid ? touchesOf(chaseOf(inv)) : 0}
        {@const promised = !paid && promiseLive(inv, today)}
        {@const refund = refundByInvoice.get(inv.id) || 0}
        <!-- The held mark rides the identity cell and is read back up to the
             row with `:has()` — DataTable owns `.dt-row`, this route does not.
             `aria-current` goes here too: this cell is the row's accessible
             name, so it is the honest place to say "this is the one open". -->
        <span class="cell-client cell-trunc" class:is-open={drills.invoiceId === inv.id} class:is-seen={drills.invoiceId === null && lastOpened.invoiceId === inv.id} aria-current={drills.invoiceId === inv.id ? 'true' : undefined}>
          <span class="ava" style="background: {avatarColor(name)}" aria-hidden="true">{initials(name)}</span>
          <span class="cell-client-txt">
            <span class="cell-name">{name}</span>
            <!-- Has it gone to them? The one question an unpaid row could
                 not answer (store.markInvoiceSent stamps it on every send). -->
            {#if !paid}
              <!-- Opened beats sent: they have seen it (functions/view-fns.js). -->
              <span class="cell-sub" class:cell-unsent={!inv.sentAt && !inv.viewedAt}>{inv.viewedAt ? 'opened ' + dayInSentence(inv.lastViewedAt || inv.viewedAt) : inv.sentAt ? 'sent ' + dayInSentence(inv.sentAt) + (inv.sentVia ? ' · ' + inv.sentVia : '') : 'not sent yet'}</span>
            {:else if inv.notes}<span class="cell-sub cell-note">{inv.notes.length > 44 ? inv.notes.slice(0, 44) + '…' : inv.notes}</span>{/if}
          </span>
        </span>
        <span class="cell-id">#{inv.num ?? inv.id ?? '—'}</span>
        <!-- Same words as the phone row and the dashboard ("Due in 13d",
             "3d overdue"): this column said "Fresh" — an aging bucket's
             nickname — beside an invoice nobody had even sent. -->
        <span>
          <StatusPill label={inv.date ? phoneState(inv, paid) : bucket.label} tone={bucket.tone} />
        </span>
        <!-- Crew + payment-method cell. Who did the work and (for cash) who's
             holding the money. Plain muted text — the only thing that earns a
             tone here is the missing-collector flag, and it's a dot, not a
             third capsule competing with the status pill. -->
        <span class="crew-cell">
          {#if paid && isCash}
            {#if inv.cashCollector && !isOwner(inv.cashCollector)}
              <span class="crew-txt">{inv.cashCollector}</span><span class="crew-sub">· cash kept</span>
            {:else if inv.cashCollector || cleanerOptions().length === 0}
              <!-- The owner's own cash, or no crew to have kept it: nothing to flag. -->
              <span class="crew-sub">cash</span>
            {:else}
              <span class="flag"><span class="flag-dot" aria-hidden="true"></span>no collector</span>
            {/if}
          {:else if cleaner && cleanerOptions().length > 0}
            <!-- A one-person business: the owner's own name on every row. -->
            <span class="crew-txt">{cleaner}</span>
            {#if inv.payMethod && !isCash}<span class="crew-sub">· {payMethodLabel(inv.payMethod)}</span>{/if}
          {:else if inv.payMethod}
            <span class="crew-sub">{payMethodLabel(inv.payMethod)}</span>
          {:else}
            <span class="crew-sub">—</span>
          {/if}
        </span>
        <!-- Issued + how it's aging + what's already been done about it. The
             chase token is the difference between "60 days late" and "60 days
             late and nobody has ever asked", which is the only version of
             that fact you can act on. -->
        <span class="cell-right cell-date">
          {#if inv.date}
            <span class="cell-date-rel" class:cell-date-late={overdue}>{relativeDay(inv.date)}</span>
            <!-- The age, in words, once the date itself stops saying it
                 ("Today 0d", "Monday 5d" said it twice). -->
            {#if !paid && daysSince(inv.date) > 6}<span class="cell-age">{daysSince(inv.date)} days</span>{/if}
          {:else}<span class="crew-sub">—</span>{/if}
          <!-- MONEY OWED BACK OUTRANKS EVERY OTHER TOKEN ON THIS ROW. A
               refund is the one state where the business is the debtor, and it
               was legible only inside the drill. -->
          {#if refund > 0}
            <span class="cell-chase cell-refund" title="An overpayment or duplicate charge on this invoice is owed back"><i class="rs-dot" data-tone="red" aria-hidden="true"></i>Refund owed {money(refund)}</span>
          {:else if promised}
            <span class="cell-chase" title="Payment promised {inv.promisedAt}"><i class="rs-dot" data-tone="green" aria-hidden="true"></i>promised</span>
          {:else if chaseTouches > 0}
            <span class="cell-chase" title="Chased {chaseTouches} time{chaseTouches === 1 ? '' : 's'}"><i class="rs-dot" data-tone="amber" aria-hidden="true"></i>chased {chaseTouches}×</span>
          {/if}
        </span>
        <!-- A row is one invoice: its amount to the cent, as the customer
             sees it ("$711.90" — the row said "$712" over the sheet's $711.90).
             Sums above stay in round dollars. -->
        <span class="cell-right cell-amt r-amt" class:amt-paid={paid}>{moneyCents(invDue(inv))}</span>
      {/snippet}

      <!-- ───────── THE PHONE ROW ─────────
           This is the money page, and under 720px DataTable's generic flatten
           turned each invoice into a six-line, label-less card — about four
           rows per screen on the one list Sam scans most. Two lines instead:

             line 1   avatar · client ················· AMOUNT
             line 2   ● state · #num · age · chase token

           Crew and payment method are gone — they answer "who worked it",
           which is a question you ask INSIDE an invoice, not while scanning
           the ledger for what to chase. Notes go too. Every fact still on the
           row is computed exactly as the desktop row computes it, from the
           same helpers, so the two renders can never disagree. ≈60px rows →
           9-10 visible. -->
      {#snippet phoneRow(inv, _isSel)}
        {@const paid = isInvoicePaid(inv)}
        {@const bucket = inv.date ? ageBucket(inv.date, paid) : { label: paid ? 'Paid' : 'Pending', tone: paid ? 'green' : 'indigo' }}
        {@const name = nameOf(inv)}
        {@const overdue = !paid && inv.date && daysSince(inv.date) > 14}
        {@const chaseTouches = !paid ? touchesOf(chaseOf(inv)) : 0}
        {@const promised = !paid && promiseLive(inv, today)}
        {@const refund = refundByInvoice.get(inv.id) || 0}
        <span class="prow" class:is-open={drills.invoiceId === inv.id} class:is-seen={drills.invoiceId === null && lastOpened.invoiceId === inv.id} aria-current={drills.invoiceId === inv.id ? 'true' : undefined}>
          <span class="prow-1">
            <span class="ava" style="background: {avatarColor(name)}" aria-hidden="true">{initials(name)}</span>
            <span class="prow-name">{name}</span>
            <span class="prow-amt" class:amt-paid={paid}>{moneyCents(invDue(inv))}</span>
          </span>
          <span class="prow-2">
            <i class="pr-dot" data-tone={bucket.tone} aria-hidden="true"></i>
            <!-- Where it stands, then the next fact you'd act on: for money
                 owed, has it reached them ("not sent yet" is the one to fix);
                 for money in, when and how. The number and the issue date
                 live in the sheet — "#1002 · Tue, Oct 6" beside "Due in 6d"
                 read as two due dates. -->
            {#if paid}
              <span class="pr-state">Paid{inv.paidAt ? ' ' + lowerDay(relativeDay(inv.paidAt)) : ''}</span>
              {#if inv.payMethod}
                <span class="pr-sep" aria-hidden="true">·</span>
                <span class="pr-tok">{payMethodLabel(inv.payMethod)}</span>
              {/if}
            {:else}
              <span class="pr-state" class:pr-late={overdue}>{phoneState(inv, paid)}</span>
              <span class="pr-sep" aria-hidden="true">·</span>
              <span class="pr-tok" class:pr-unsent={!inv.sentAt && !inv.viewedAt}>{inv.viewedAt ? 'opened ' + lowerDay(relativeDay(inv.lastViewedAt || inv.viewedAt)) : inv.sentAt ? 'sent ' + lowerDay(relativeDay(inv.sentAt)) : 'not sent yet'}</span>
            {/if}
            {#if refund > 0}
              <span class="pr-sep" aria-hidden="true">·</span>
              <span class="pr-tok pr-refund">refund {money(refund)}</span>
            {:else if promised}
              <span class="pr-sep" aria-hidden="true">·</span>
              <span class="pr-tok pr-ok">promised</span>
            {:else if chaseTouches > 0}
              <span class="pr-sep" aria-hidden="true">·</span>
              <span class="pr-tok pr-warn">chased {chaseTouches}×</span>
            {/if}
          </span>
        </span>
      {/snippet}
      {#snippet bulkActions(_, _clear)}
        {#if inAppTexting() || selectedCount === 1}
          <button class="bulk-btn ghost" type="button" onclick={bulkSendReminder}>
            <Icon name="send" size={12} /> Remind
          </button>
        {/if}
        <button class="bulk-btn primary" type="button" onclick={bulkMarkPaid}>
          <Icon name="check" size={12} /> Mark paid · {money(selectedTotal)}
        </button>
      {/snippet}
      {#snippet empty()}
        <!-- LOADING, not empty. Until the store says 'ready' an empty ledger
             is UNKNOWN — "no invoices yet" over a book that simply hasn't
             arrived reads as money vanishing. -->
        {#if store.loadState === 'loading'}
          <ul class="skeleton" aria-hidden="true">
            {#each [0, 1, 2, 3, 4] as sk (sk)}
              <li class="sk-row">
                <span class="sk-avatar"></span>
                <span class="sk-stack"><span class="sk-bar sk-w60"></span><span class="sk-bar sk-sm sk-w40"></span></span>
                <span class="sk-bar sk-amt"></span>
              </li>
            {/each}
          </ul>
          <p class="loading-note" role="status">Loading the ledger…</p>
        {:else}
        <!-- Split empty voices: the book is genuinely empty vs. the filters
             hid it. The second always carries a live reset — a partial view
             must never read as "the money is gone".
             THE DEAD END IS CLOSED: the true-empty branch used to name "New
             invoice" in prose and offer no button at all — the only empty
             state in the app with no action, on the page that holds the
             money. It now carries the button it was describing. -->
        <div class="es-slot">
          <!-- A filter can only hide invoices that exist: with none at all
               the page opens on "Unpaid" and used to blame the filter. -->
          {#if isNarrowed && store.invoices.length > 0 && filter === 'unpaid' && !q.trim()}
            <EmptyState
              kind="filtered"
              icon="invoices"
              title="All paid up"
              hint="Nothing is waiting on a customer."
              actionLabel="Show every invoice"
              onaction={clearFilters}
            />
          {:else if isNarrowed && store.invoices.length > 0}
            <EmptyState
              kind="filtered"
              icon="invoices"
              title="Nothing matches this view"
              hint={q ? 'No invoice matches “' + q + '”.' : 'The status filter is hiding every invoice.'}
              actionLabel="Clear filters"
              onaction={clearFilters}
            />
          {:else if dayOne && canManage()}
            <EmptyState
              kind="day-one"
              icon="invoices"
              title="No invoices yet"
              hint="Mark a job done and the invoice is already written — this is where it waits to get paid."
              actionLabel="New invoice"
              onaction={newInvoice}
              secondaryLabel="Open the calendar"
              secondaryHref="#/calendar"
              footnote="An invoice sits here until you send it."
            />
          {:else if canManage()}
            <EmptyState
              kind="first-run"
              icon="invoices"
              title="No invoices yet"
              hint="Complete a job, or bill one directly."
              actionLabel="New invoice"
              onaction={newInvoice}
            />
          {:else}
            <!-- A crew member cannot raise an invoice, so there is no honest
                 button to give them. Say what fills it and get out of the way. -->
            <EmptyState
              kind="waiting"
              icon="invoices"
              title="No invoices yet"
              hint="An invoice is written the moment a job you did is marked done."
            />
          {/if}
        </div>
        {/if}
      {/snippet}
    </DataTable>

    <!-- The ledger proves its own total: the sum sits under the amount
         column and reconciles with what the command band claims.
         HONEST COUNT: this used to append "· showing first 120" over a table
         that renders every matching row — the cap only ever applied to
         select-all. The footer now states exactly what is on screen. -->
    <!-- Long lists only: the panel header states the same count and total. -->
    {#if filtered.length > 5}
      <div class="list-foot">
        <span class="foot-label">
          {footerFiltered ? 'Filtered · ' : ''}{filtered.length} invoice{filtered.length === 1 ? '' : 's'}
        </span>
        <span class="foot-sum">{money(filteredTotal)}</span>
      </div>
    {/if}
  </Panel>

</div>

<!-- ───────── E-TRANSFERS ─────────
     A reconciliation sheet, not a send path: it reads text the operator
     pasted and writes only payments they confirmed. Owner-only. -->
{#if isAdminView()}
  <Modal bind:open={etOpen} title="E-transfers" size="lg">
    <div class="et">
      <p class="et-lede">
        Paste the Interac notification emails below — the whole block, in any
        order. Each deposit is matched against the {etOpenInvoices.length} open
        invoice{etOpenInvoices.length === 1 ? '' : 's'} by amount and by name.
        Nothing is written until you mark a row paid.
      </p>
      <label class="et-field">
        <span class="et-label">Pasted emails</span>
        <textarea
          class="et-input"
          bind:value={etBlob}
          rows="6"
          inputmode="text"
          autocapitalize="none"
          autocorrect="off"
          spellcheck="false"
          placeholder="INTERAC e-Transfer: Jane Doe sent you money…"
        ></textarea>
      </label>

      {#if etBlob.trim() && etRows.length === 0}
        <p class="et-none">Nothing in that text reads as a deposit. Paste the full notification email, subject line included.</p>
      {:else if etRows.length > 0}
        <div class="et-head">
          <span class="et-count">{etRows.length} deposit{etRows.length === 1 ? '' : 's'} read</span>
          {#if etSafe.length > 0}
            <button class="et-apply" type="button" onclick={etApplyAllSafe} disabled={etBusy}>
              {etBusy ? 'Applying…' : `Apply all exact (${etSafe.length})`}
            </button>
          {/if}
        </div>
        <ul class="et-rows">
          {#each etRows as row, ri (row.i ?? ri)}
            {@const settled = !!row.match && etDone.has(row.match.id)}
            <li class="et-row" class:et-row-done={settled}>
              <span class="et-who">
                <span class="et-name">{row.name || 'Name not read'}</span>
                <span class="et-why">{row.why}</span>
              </span>
              <span class="et-amt">{row.amount == null ? '—' : money(row.amount)}</span>
              <span class="et-verdict">
                <i class="rs-dot" data-tone={row.confidence === 'exact' ? 'green' : row.confidence === 'none' ? 'cold' : 'amber'} aria-hidden="true"></i>
                {row.confidence === 'exact' ? 'Exact' : row.confidence === 'amount' ? 'Amount only' : row.confidence === 'name' ? 'Name only' : row.confidence === 'multiple' ? 'Several' : 'No match'}
              </span>
              <span class="et-act">
                {#if settled}
                  <span class="et-settled">Marked paid</span>
                {:else if row.match}
                  <button class="et-mark" type="button" onclick={() => etMarkPaid(row)} disabled={etBusy}>
                    Mark #{row.match.num} paid
                  </button>
                {:else}
                  <span class="et-settled">—</span>
                {/if}
              </span>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </Modal>
{/if}

{#if canManage()}<ChaseQueue bind:open={chaseOpen} />{/if}

<!-- The held row's menu — one for the ledger, filled by whichever row was held. -->
<ActionMenu bind:this={ctxMenu} headless items={ctxItems} label="Invoice actions" />

<style>
  /* ═══════════ COCKPIT VOCABULARY ═══════════
     Shared VERBATIM across Jobs / Invoices / Quotes / Leads so the four
     cockpit pages read as one instrument: one search field, one chip shape,
     one row anatomy, one money column, one footer aggregate. Scoped styles
     mean it lives four times — change it in one file, change it in all four. */

  /* Wrap hygiene — atomic units ("$3,240 ready to nudge") never break
     mid-phrase; their container wraps between units. */
  .nw { white-space: nowrap; }

  /* ─── Band identity ─── */
  .cmd-id { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .cmd-title {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1;
    color: var(--ink-0);
  }
  .cmd-sub {
    font-size: var(--t-sm);
    color: var(--ink-2);
    font-weight: 500;
    max-width: 56ch;
    font-variant-numeric: tabular-nums;
  }
  .cmd-actions { display: flex; align-items: center; gap: var(--s-3); flex-shrink: 0; flex-wrap: wrap; }

  /* THE QUARTET, THE CONTROL BAR AND THE CHIP LIVE IN app.css NOW.
     `.cmd-metrics/.cmd-metric`, `.cmd-controls/.cmd-search` and
     `.pills/.pill/.pill-count` were byte-identical in four routes, each with
     a comment saying "change it in one file, change it in all four". They are
     one global block now, keyed to `.cmd-controls`/`.cmd-scope` so the dozen
     unrelated `.pill` spans in the drills keep their own size.
     `.cmd-metric-static` needs no rule either: the global hands the pointer
     cursor only to cells that are actually buttons. */

  /* Warn flags — a tone dot + short text, never another filled capsule
     stacked beside the status pill. */
  .flag {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--amber);
    white-space: nowrap;
  }
  .flag-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--amber);
    flex: none;
  }

  /* `.list-foot/.foot-label/.foot-sum` are global too (app.css) — the same
     five-route duplicate. The phone override below still belongs here. */

  /* ─── Empty: the hand-rolled `.empty` / `.empty-head` / `.empty-sub` /
     `.empty-act` block is gone; this page renders `lib/EmptyState.svelte`.
     DataTable already pads its own empty region (`.dt-empty`, --s-9), so the
     component's own monument padding would stack a second gutter on top —
     zero it here rather than teaching the component about its container.
     (`.empty` was also, unintentionally, styling the zero-amount aging-legend
     buttons, which carry `class:empty`. See the note at `.leg.empty`.) ─── */
  .es-slot :global(.empty-state) { padding: 0; }

  /* ═══════════ LOADING (cockpit vocabulary) ═══════════
     A list that is still loading must NOT render the empty state. Flat bars on
     the row grid, a calm opacity pulse (no gradient, no shimmer sweep), and a
     live status line so a screen reader hears "loading" instead of silence. */
  .skeleton { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .sk-row {
    display: grid;
    grid-template-columns: 28px minmax(0, 1fr) 84px;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-3) 12px;
    min-height: 56px;
    border-bottom: 1px solid var(--panel-line);
  }
  .sk-row:last-child { border-bottom: none; }
  .sk-stack { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
  .sk-bar {
    height: 10px;
    border-radius: var(--r-sm);
    background: rgba(15, 23, 42, 0.072);
    animation: sk-pulse 1.6s var(--ease-out) infinite;
  }
  .sk-bar.sk-sm { height: 8px; background: var(--fill-hover); }
  .sk-avatar {
    width: 28px; height: 28px;
    border-radius: var(--r-sm);
    background: rgba(15, 23, 42, 0.06);
    animation: sk-pulse 1.6s var(--ease-out) infinite;
  }
  .sk-amt { width: 100%; }
  .sk-w60 { width: 60%; }
  .sk-w40 { width: 40%; }
  @keyframes sk-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.42; } }
  @media (prefers-reduced-motion: reduce) {
    .sk-bar, .sk-avatar { animation: none; opacity: 0.7; }
  }
  .loading-note {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    padding-top: var(--s-3);
  }

  /* ═══════════ INVOICES-SPECIFIC ═══════════ */

  /* Primary action — flat cobalt, identical to the Quotes New-quote button. */
  .new-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    color: #fff;
    /* --accent-solid, not --cwc-cobalt: this fill carries a white label and
       only the solid rung clears AA. Hover/press are their own solid rungs,
       guarded behind (hover: hover) — filter:brightness on a fill already at
       the contrast floor pushes it under. Identical block on all four pages. */
    background: var(--accent-solid);
    border: 1px solid var(--accent-edge);
    padding: 0 18px;
    height: 44px;
    border-radius: var(--r-md);
    cursor: pointer;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.07);
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .new-btn:hover { background: var(--accent-solid-hover); }
  }
  .new-btn:active { background: var(--accent-solid-press); transition-duration: 0s; }
  .new-btn:disabled { opacity: 0.6; cursor: default; box-shadow: none; }

  /* `.phead/.phead-title/.phead-meta` — global (app.css), eleven copies ago. */


  /* ─── Secondary band action — a hairline ghost beside the one solid
     primary. Same 44px floor, no fill, so "New invoice" stays the only
     filled control in the band. ─── */
  .band-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-2);
    background: transparent;
    border: 1px solid var(--panel-line);
    padding: 0 14px;
    height: 44px;
    border-radius: var(--r-md);
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .band-btn:hover { color: var(--ink-0); background: var(--fill-hover); border-color: var(--line-2); }
  }
  .band-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  /* ─── E-transfer reconciliation sheet ─── */
  .et { display: flex; flex-direction: column; gap: var(--s-4); min-width: 0; }
  .et-lede { font-size: var(--t-sm); color: var(--ink-2); line-height: 1.5; }
  .et-field { display: flex; flex-direction: column; gap: var(--s-2); min-width: 0; }
  .et-label { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  .et-input {
    width: 100%;
    min-height: 132px;
    resize: vertical;
    font: inherit;
    /* 16px, always: anything smaller and iOS zooms the whole sheet on focus. */
    font-size: var(--t-md);
    line-height: 1.45;
    color: var(--ink-0);
    background: var(--bg-1);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-md);
    padding: var(--s-3);
  }
  .et-input:focus { outline: none; border-color: var(--accent-edge); }
  .et-none { font-size: var(--t-sm); color: var(--ink-3); }
  .et-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
  }
  .et-count { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  .et-apply {
    appearance: none;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: #fff;
    background: var(--accent-solid);
    border: 1px solid var(--accent-edge);
    min-height: 44px;
    padding: 0 var(--s-4);
    border-radius: var(--r-md);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .et-apply:hover:not(:disabled) { background: var(--accent-solid-hover); }
  }
  .et-apply:active { background: var(--accent-solid-press); transition-duration: 0s; }
  .et-apply:disabled { cursor: progress; }
  .et-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .et-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 96px 118px auto;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-3) 0;
    border-top: 1px solid var(--panel-line);
    min-height: 56px;
  }
  /* A settled row stays on screen and stops offering the button — it is a
     receipt now, not an action. */
  .et-row-done .et-name { color: var(--ink-2); }
  .et-who { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .et-name { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .et-why { font-size: var(--t-xs); color: var(--ink-3); line-height: 1.4; }
  .et-amt {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    text-align: right;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .et-verdict {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .et-act { display: flex; justify-content: flex-end; min-width: 0; }
  .et-mark {
    appearance: none;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-1);
    background: transparent;
    border: 1px solid var(--panel-line);
    min-height: 44px;
    padding: 0 var(--s-3);
    border-radius: var(--r-md);
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .et-mark:hover:not(:disabled) { color: var(--ink-0); background: var(--fill-hover); border-color: var(--line-2); }
  }
  .et-mark:disabled { cursor: progress; }
  .et-settled { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); white-space: nowrap; }
  @media (max-width: 560px) {
    .et-row {
      grid-template-columns: minmax(0, 1fr) auto;
      row-gap: var(--s-2);
    }
    .et-amt { text-align: right; }
    .et-verdict { grid-column: 1; }
    .et-act { grid-column: 2; }
  }

  /* ─── AR aging — a ledger, no chart ───────── */
  .aging { display: flex; flex-direction: column; gap: var(--s-4); min-width: 0; }
  /* `.aging-bar` / `.aging-seg` and the five `.seg-*` fills went with the
     stacked bar (see the note on the markup). The `.seg-*` names survive
     BELOW as `.dot-*` on the legend dots, which is where that "fresh money is
     quiet, old money heats up" ramp still earns its keep: five dots, one idea,
     no rainbow. */

  /* Legend as LEDGER ROWS, not a chip grid: dot + label left, count and
     amount right on the same tabular rail the list below uses. */
  .aging-legend { display: flex; flex-direction: column; }
  .leg {
    appearance: none;
    display: flex;
    align-items: center;
    gap: var(--s-3);
    width: 100%;
    text-align: left;
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--line);
    padding: 9px var(--s-2) 9px var(--s-3);
    cursor: pointer;
    font: inherit;
    min-width: 0;
    min-height: 40px;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .leg:last-child { border-bottom: none; }
  .leg:hover { background: var(--fill-rest); }
  .leg.active { background: var(--accent-fill); }
  /* A zero-amount aging band. NOTE: `class:empty` here collided with the
     page's old hand-rolled `.empty` empty-state block, which set
     `flex-direction: column` and (further down) `padding: 0` — so an aging
     band that happened to hold $0 rendered as a padding-less vertical stack
     instead of a ledger row. Both `.empty` rules are gone; this is now the
     only thing `.empty` means on this page. */
  .leg.empty { opacity: 0.42; }
  /* ONE DOT, AND ONLY ON OVERDUE MONEY. The five dots were a heat ramp —
     slate to amber to red to deep red — which is rank drawn in colour, and a
     6px dot cannot carry five steps of severity at arm's length (G3). The
     ladder's ORDER is the rank. Money inside the 14-day terms is not an
     exception and carries no mark (the slot keeps its width so the labels
     stay on one edge); money past terms is, and carries the red dot. */
  .leg-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; background: transparent; }
  .dot-orange, .dot-red, .dot-deep { background: var(--red); }
  .leg-txt {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    white-space: nowrap;
    flex: 0 1 auto;
    min-width: 0;
  }
  /* The count reads with its label ("1–2 weeks  1 invoice"), not as a lone
     digit floating mid-row. */
  .leg-ct {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    flex: 1 1 auto;
    white-space: nowrap;
  }
  .leg-amt {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    text-align: right;
    min-width: 78px;
    flex-shrink: 0;
  }
  .leg.empty .leg-amt { color: var(--ink-3); }

  /* ─── Collections radar — mirrors the Quotes stalled panel exactly. ─── */
  .nudge-cta {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-0);
    background: var(--fill-hover);
    border: 1px solid var(--line-2);
    padding: 8px 14px;
    border-radius: var(--r-md);
    cursor: pointer;
    flex-shrink: 0;
    min-height: 36px;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .nudge-cta:hover:not(:disabled) { background: rgba(15, 23, 42, 0.084); border-color: var(--line-3); }
  .nudge-cta:disabled { opacity: 0.6; cursor: wait; }

  .radar-lead {
    appearance: none;
    display: flex;
    align-items: center;
    gap: var(--s-3);
    width: 100%;
    text-align: left;
    font: inherit;
    cursor: pointer;
    padding: 2px 2px var(--s-3);
    border-radius: 0;
    /* A row, not a box: the card around it already says this is the chase
       list, and a bordered box inside a card is a frame saying it twice. */
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--line);
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .radar-lead:hover .radar-copy { color: var(--ink-0); }
    .radar-lead:hover .radar-go { color: var(--ink-1); }
  }
  .radar-count {
    font-family: var(--font-display);
    font-size: var(--t-2xl);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.03em;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  .radar-copy { font-size: var(--t-sm); color: var(--ink-2); font-weight: 500; min-width: 0; flex: 1; }
  .radar-go { color: var(--ink-3); display: inline-flex; flex-shrink: 0; }

  .radar-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .radar-list li { min-width: 0; }
  /* Row = one open-the-invoice target + one chase target. The hairline is on
     the wrapper so the two buttons read as a single ledger line. */
  .radar-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    border-bottom: 1px solid var(--line);
    transition: background var(--d-fast) var(--ease-out);
  }
  .radar-list li:last-child .radar-row { border-bottom: none; }
  .radar-row:hover { background: var(--fill-rest); }
  /* Tier 2 — already chased or promised. Present, but visibly not the work. */
  .radar-row-quiet { opacity: 0.62; }

  /* ─── HELD — the row whose drill is open ──────────────────────────────
     Selection is a PLACE, not an event. The desktop drill is a drawer over
     a list that stays fully visible, so the row you opened stays marked
     while the sheet is up AND after it closes — you come back to where you
     were instead of re-finding it.

     No new vocabulary: the hover signature HELD rather than transient —
     accent fill plus a cobalt edge. On a flat borderless row the edge is a
     2px inset rail; nothing is laid out or moved to make room for it.
     The mark rides the wrapper, not the open button, because the wrapper is
     the whole ledger line (open target + chase target read as one row).

     COMPOSITION WITH HOVER: hover on a held row deepens the fill one step
     and leaves the rail alone, so the cursor is still answered and the mark
     is still the mark. 18% is the `--accent-wash-hi` rung the doctrine
     adds, written as the color-mix it will become. */
  .radar-row.is-open {
    background: var(--accent-fill);
    box-shadow: inset 2px 0 0 var(--accent);
  }
  @media (hover: hover) {
    .radar-row.is-open:hover { background: color-mix(in srgb, var(--accent) 18%, transparent); }
  }
  /* A held row is this morning's work by definition — it stops being quiet. */
  .radar-row.radar-row-quiet.is-open { opacity: 1; }

  /* The ledger's held row. DataTable owns `.dt-row`, so the mark is carried
     by a class on the row's identity cell and read back up with `:has()` —
     no edit to a shared component, and no rule that can escape this route:
     Invoices is the app's only DataTable consumer and the selector requires
     a class only this file emits. `:has()` is a progressive enhancement
     here — a browser without it paints no mark and nothing else changes.
     DataTable already draws a left rail on `::before` for hover/selected;
     held holds it open rather than adding a second one.

     WHY `.dt-row` IS DOUBLED: a `:global` rule carries no scope class, while
     DataTable's own `.dt-row:hover` / `.dt-row.selected` gain theirs — so the
     natural spelling lands on an exact specificity TIE and resolves by
     stylesheet order across two components, which nothing guarantees. On a
     phone, where a tapped row keeps `:hover` until the next tap lands, that
     tie is the difference between the mark holding and the mark washing out.
     Doubling the class settles it at author level instead of by luck.
     Focus is unaffected: `:focus-visible` marks itself with a 1px accent ring
     (a different property), which still paints over the held fill. */
  :global(.dt-row.dt-row:has(> .cell-client.is-open)),
  :global(.dt-row.dt-row:has(> .prow.is-open)) {
    background: var(--accent-fill);
  }
  :global(.dt-row.dt-row:has(> .cell-client.is-open)::before),
  :global(.dt-row.dt-row:has(> .prow.is-open)::before) {
    opacity: 1;
    transform: scaleY(1);
  }
  @media (hover: hover) {
    :global(.dt-row.dt-row:has(> .cell-client.is-open):hover),
    :global(.dt-row.dt-row:has(> .prow.is-open):hover) {
      background: color-mix(in srgb, var(--accent) 18%, transparent);
    }
  }
  /* Seen — the row whose sheet you just closed. The ledger row already owns
     a leading rail (DataTable's `.dt-row::before`, at rest scaleY(0)), so
     the landmark is that same rail held at half presence: no fill, nothing
     new drawn, one accent. Held is the fill; seen is the rail alone — the
     two read as different weights of the same idea, which is what they are.
     Doubled `.dt-row.dt-row` for the same specificity reason spelled out
     above, and it can never collide with held (the class is only applied
     when no drill is up). */
  :global(.dt-row.dt-row:has(> .cell-client.is-seen)::before),
  :global(.dt-row.dt-row:has(> .prow.is-seen)::before) {
    opacity: 0.5;
    transform: scaleY(1);
  }
  .radar-open {
    appearance: none;
    display: flex;
    align-items: center;
    gap: var(--s-3);
    flex: 1 1 auto;
    min-width: 0;
    text-align: left;
    font: inherit;
    cursor: pointer;
    padding: var(--s-2) var(--s-2) var(--s-2) 0;
    background: transparent;
    border: none;
    min-height: 44px;
  }
  .radar-open:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-sm); }
  /* Name over chase state — the two facts a collections decision needs. */
  .radar-id { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
  .radar-state {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .radar-age-inline { display: none; font-weight: 600; color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .rs-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--ink-4); }
  .rs-dot[data-tone="green"] { background: var(--green); }
  .rs-dot[data-tone="amber"] { background: var(--amber); }
  .rs-dot[data-tone="cold"]  { background: var(--ink-4); }
  .rs-dot[data-tone="red"]   { background: var(--red); }
  /* The refund line is the only one on this row that names money we owe. It
     stays ink like every other token; the dot carries the alarm. */
  .cell-refund { color: var(--ink-1); }
  /* The chase action. Quiet until the row is hovered — it is one tap from
     sending a real text, so it never reads as decoration. */
  .radar-nudge {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 32px;
    height: 32px;
    border-radius: var(--r-md);
    background: var(--fill-hover);
    border: 1px solid var(--line-2);
    color: var(--ink-2);
    cursor: pointer;
    font: inherit;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .radar-nudge:hover:not(:disabled) { background: var(--accent-fill); border-color: var(--accent-edge); color: var(--cwc-cobalt-2); }
  .radar-nudge:disabled { opacity: 0.45; cursor: wait; }
  .radar-nudge:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .rn-wait { font-size: var(--t-sm); font-weight: 600; line-height: 1; }
  .radar-nophone { flex: none; width: 32px; text-align: center; color: var(--ink-4); font-size: var(--t-xs); }
  @media (hover: none), (any-pointer: coarse) {
    /* Thumb target on phones — the send button is the point of the panel. */
    .radar-nudge, .radar-nophone { width: 44px; }
    .radar-nudge { height: 44px; }
  }
  .radar-mono {
    width: 28px; height: 28px;
    flex-shrink: 0;
    border-radius: var(--r-sm);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--ava, var(--bg-3));
    color: #fff;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    box-shadow: 0 1px 0 var(--edge) inset;
  }
  /* Name sits in the column stack now (name over chase state), so it must NOT
     flex-grow — in a column container that stretches it vertically. */
  .radar-name {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    min-width: 0;
    flex: 0 0 auto;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .radar-age {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  .radar-amt {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    text-align: right;
    min-width: 68px;
    flex-shrink: 0;
  }
  /* "+N more overdue" — the panel says out loud that it is showing a slice. */
  .radar-more {
    appearance: none;
    background: transparent;
    border: none;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0;
    font: inherit;
    font-size: var(--t-xs);
    color: var(--ink-2);
    font-weight: 600;
    white-space: nowrap;
    /* Colour only. The gap used to grow on hover, which walks the arrow
       sideways under the cursor — a hover transform by another name. */
    transition: color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .radar-more:hover { color: var(--ink-0); }
  }

  /* ─── Ledger row cells ─────────
     Row identity at --t-base, the same size the client name renders at on
     Jobs, Quotes, Leads and JobRow. (DataTable's own .cell-name rule sets
     weight + colour; the size is ours because the markup is ours.) */
  .cell-name { font-size: var(--t-base); }
  .cell-client { display: inline-flex; align-items: center; gap: 10px; min-width: 0; }
  /* DataTable's desktop `.cell-trunc` sets display:block, which stacked the
     avatar on its own line above the name. The client cell stays a row; the
     name inside it carries the ellipsis instead. */
  :global(.dt-row) .cell-client.cell-trunc { display: flex; }
  .cell-client-txt .cell-name, .cell-client-txt .cell-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ava {
    width: 28px; height: 28px;
    border-radius: var(--r-sm);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: var(--t-xs);
    font-weight: 600;
    color: #fff;
    letter-spacing: 0.01em;
    flex-shrink: 0;
    box-shadow: 0 1px 0 var(--edge) inset;
  }
  .cell-client-txt { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  /* An unpaid bill that never went out reads a step brighter than "sent Tue"
     (ink, not colour — tone is a dot in this app). */
  .cell-unsent { color: var(--ink-2) !important; }
  .cell-note { color: var(--ink-3); }

  /* Issued cell — "3 weeks ago" is one atomic unit; the age reads as quiet
     tabular text beside it, not as another capsule. */
  .cell-date { gap: 4px 8px; flex-wrap: wrap; }
  .cell-date-rel { color: var(--ink-2); font-weight: 500; white-space: nowrap; font-size: var(--t-xs); }
  .cell-date-late { color: var(--ink-0); font-weight: 600; }
  .cell-age {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  /* Chase token — dot + short text, the same vocabulary as the radar. Never
     a filled capsule: the status pill already owns that shape in this row. */
  .cell-chase {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
  }

  /* Crew / method — plain muted text. The three tinted capsules that used to
     live here (crew teal, cash violet, warn amber) were the loudest chip zoo
     in the app; only the missing-collector flag still earns a tone, as a dot. */
  .crew-cell { display: inline-flex; align-items: center; gap: 5px; min-width: 0; flex-wrap: wrap; }
  .crew-txt {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    text-transform: capitalize;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .crew-sub { color: var(--ink-3); font-size: var(--t-xs); font-weight: 500; white-space: nowrap; }

  /* THE money column — ink-first, 600, tabular, tight-tracked, last data
     column. Settled money recedes to ink-2; what's still owed holds ink-0.
     Tone lives in the status dot, never in the figure. */
  .cell-right.cell-amt.r-amt {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .cell-right.cell-amt.r-amt.amt-paid { color: var(--ink-2); }

  /* (Was `.empty { padding: 0 }` — the DataTable-empty reset. It now lives on
     `.es-slot :global(.empty-state)` beside the rest of the empty-state CSS,
     because a bare `.empty` here was never only hitting the empty state.) */

  /* Bulk action buttons inside the DataTable bulk-bar */
  /* Rest sits one rung UNDER the hover fill. The two used to be 0.04 and 0.07;
     collapsing both onto --fill-hover would have made the hover a no-op on the
     one control in the bulk bar that is not the primary. */
  .bulk-btn {
    appearance: none;
    background: var(--fill-rest);
    border: 1px solid var(--line-2);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 6px 12px;
    border-radius: var(--r-md);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .bulk-btn:hover { background: var(--fill-hover); border-color: var(--line-3); }
  }
  /* The one solid control in the bulk bar, on the same rungs as .new-btn:
     --accent-solid is the only cobalt that clears AA under a white label, and
     filter:brightness on a fill already at the contrast floor pushes it under. */
  .bulk-btn.primary {
    background: var(--accent-solid);
    border-color: var(--accent-edge);
    color: #fff;
  }
  @media (hover: hover) {
    .bulk-btn.primary:hover { background: var(--accent-solid-hover); }
  }
  .bulk-btn.primary:active { background: var(--accent-solid-press); transition-duration: 0s; }

  /* ═══════════ RESPONSIVE ═══════════
     The .bento grid collapses to one column < 900px (app.css). Here we reflow
     the band internals and the list tools so nothing crowds and every control
     stays a comfortable tap target. */
  /* ─── Phone-first (≤720px): head row stacks, the primary action goes
     full-width, chip rows become one-line momentum scrollers. ─── */
  @media (max-width: 720px) {
    /* The radar's one verb was 36px tall on a phone — under the thumb floor. */
    .nudge-cta { min-height: 44px; }
    .cb-head-row { flex-direction: column; align-items: stretch; }
    .cmd-actions { width: 100%; }
    /* One "New invoice" on a phone, and it is the disc (its menu puts New
       invoice first on this page). A full-width cobalt slab at the top of the
       scroll was a second primary for the same verb. */
    .new-btn { display: none; }
    /* The quartet leaves the phone: Outstanding and Overdue are the sub line
       and the chip row (both with their counts), and on a book where every
       open invoice is late the two tiles were the same $836 side by side.
       Collected and Paid rate are desk questions; they stay on a wider screen. */
    .cmd-metrics { display: none; }

    /* Aging bar — fatter band so the age-band taps actually land; the 40px
       legend rows below remain the primary touch control. */
    .aging-bar { height: 18px; }
    .leg { min-height: 44px; }

    /* The 16px search row and the one-line chip scroller are in the global
       cockpit block (app.css) at this same breakpoint. */

    /* Bulk-bar buttons — thumb-sized. */
    .bulk-btn { min-height: 44px; padding: 8px 16px; }

    /* ─── The phone row ───
       Two lines, ≈60px, 9-10 to a screen. DataTable owns the padded box
       (`.dt-phone`); everything here is the anatomy inside it.

       (The tripled-class `.cell-client.cell-client.cell-client` hack that used
       to live here is gone — it existed to out-specify DataTable's generic
       flatten, and the flatten no longer runs on this table.) */
    .prow-1 {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
    }
    /* The monogram carries INITIALS — two characters a person reads to know
       whose money this is — so 9.5px inside a 24px circle was the wrong
       geometry, not just the wrong type. The circle and the glyph grow
       together; .prow-name's line box is 14px × 1.45 = 20.3px, which 28px
       already exceeded, so the row does not get taller. */
    .prow-1 .ava {
      width: 28px; height: 28px;
      font-size: var(--t-xs);
      border-radius: var(--r-sm);
    }
    .prow-name {
      flex: 1 1 auto;
      min-width: 0;
      font-size: var(--t-base);
      font-weight: 600;
      color: var(--ink-0);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* THE money rail. Same treatment as the desktop amount column — ink-first,
       tabular, tight-tracked — so a phone and a laptop read the same figure the
       same way. Settled money recedes; what's owed holds ink-0. */
    .prow-amt {
      flex: 0 0 auto;
      font-size: var(--t-md);
      font-weight: 600;
      color: var(--ink-0);
      letter-spacing: -0.02em;
      font-variant-numeric: tabular-nums;
      font-feature-settings: "tnum";
      white-space: nowrap;
    }
    .prow-amt.amt-paid { color: var(--ink-2); }

    /* Line 2 — the state line. One dot carries tone (never a capsule: at this
       size a filled pill is a second amount competing with the real one), then
       the identity, the age, and what's already been done about it. Indented
       past the avatar so the two lines share a text rail. */
    .prow-2 {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
      /* 28px avatar + the 9px .prow-1 gap: line 2 starts on line 1's text
         rail exactly. If the avatar size above ever changes, this moves with
         it or every row in the list shows a 4px rail break. */
      padding-left: 37px;
      font-size: var(--t-xs);
      font-weight: 500;
      color: var(--ink-3);
      font-variant-numeric: tabular-nums;
      overflow: hidden;
      white-space: nowrap;
    }
    .pr-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--ink-4); }
    /* Same chroma-diet ramp as the aging legend on this page: fresh money is
       quiet slate, old money heats up. One palette, two places. */
    .pr-dot[data-tone="green"]  { background: rgba(148,163,184,0.55); }
    .pr-dot[data-tone="amber"]  { background: rgba(148,163,184,0.80); }
    .pr-dot[data-tone="orange"] { background: rgba(222,178,108,0.80); }
    .pr-dot[data-tone="red"]    { background: rgba(224,122,110,0.85); }
    .pr-dot[data-tone="deep"]   { background: rgba(226,92,80,1); }
    .pr-state { font-weight: 600; color: var(--ink-2); flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .pr-sep { flex: none; color: var(--ink-4); }
    /* Ink: the row's dot already says the money is late. */
    .pr-late { color: var(--ink-1); font-weight: 600; }
    .pr-tok { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .pr-ok { color: var(--ink-2); }
    .pr-warn { color: var(--ink-0); font-weight: 600; }
    .pr-refund { color: var(--ink-0); font-weight: 600; }
    /* The one send state that needs doing something about. */
    .pr-unsent { color: var(--ink-1); }

    /* The list header, on a phone: one quiet line. The active chip above
       already names the view, and the band's sub line already gave the
       total — a 26px "2 invoices" under "Unpaid 2" was the third telling. */
    .list-phead .eyebrow { display: none; }
    .list-phead, .list-phead-end { align-self: center; }
    .list-phead .phead-title { font-size: var(--t-sm); font-weight: 600; color: var(--ink-2); letter-spacing: 0; }

    .list-foot { padding-left: 0; padding-right: 0; }
    /* Skeleton follows the row's phone reflow so loading and loaded occupy
       the same space. */
    .sk-row { grid-template-columns: 28px minmax(0, 1fr); gap: var(--s-3); padding: var(--s-3) 0; }
    .sk-amt { display: none; }
    .loading-note { padding-left: 0; }
  }

  @media (max-width: 560px) {
    .cmd-metric { padding: var(--s-2) var(--s-3); }

    /* 375px: the radar row carries a 44px send target now, so the fixed
       columns give ground first — the name/next-step column keeps its
       truncation rail instead of the money being pushed off it. */
    .radar-open { gap: var(--s-2); }
    .radar-amt { min-width: 0; }
    /* The age is not lost — it moves into the row's own state line. */
    .radar-age { display: none; }
    .radar-age-inline { display: inline; }
  }
  /* 721–960 (a tablet) has the quick-add disc too, so the page's own filled
     New button would be a second primary for the same verb — same call as
     the phone block above. */
  @media (max-width: 960px) { .new-btn { display: none; } }
</style>
