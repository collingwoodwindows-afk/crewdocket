<script>
  import { untrack } from 'svelte';
  import { store, markInvoicePaid, unmarkInvoicePaid, updateInvoice, patchData, mintInvoiceShare, createClient, shareIdForInvoice, cleanerOptions, markInvoiceSent, updateClient } from './store.svelte.js';
  import { creditOf, creditLine } from './referrals.js';
  import { money, moneyExact, moneyCents, relativeDay, dayInSentence, daysSince, NET_DAYS, daysPastDue, normalizeInvoiceItems, invoiceFallbackLine, invoiceTotals,
           invoiceDue, invoiceBalance, subtotalOf, subtotalBreakdown, lineAmountOf, discountValueOf,
           colorFor, initials, payMethodLabel, dayLabel, greetClient, greetName, shortDate } from './format.js';
  import { isInvoicePaid, documentHstRate, refundOwed } from './pay.js';
  // WHITE-LABEL SEAM. Every customer-bound identity fact — the trading name,
  // where the money goes, the review link, how the owner signs — resolves
  // through business.js (owner's saved settings, today's compiled literals as
  // fallback). No operator identity may be spelled out in a body below.
  import { businessName, ownerFirstName, paymentLine, reviewUrl, taxLabel } from './business.js';
  // THE AUDIT TRAIL. audit.js reconstructs this invoice's history from stamps
  // that already exist on the record — it writes nothing. Using it here
  // instead of a hand-rolled events array is what stops this drill telling
  // one story while the job drill and the client's history tell another.
  import { auditForInvoice, summarize } from './audit.js';
  import { formatPhone, phoneMatches, threadForPhone, inAppTexting } from './comms.svelte.js';
  // ONE ERROR VOICE. firestore.js turns any thrown thing — a Firestore code, a
  // fetch TypeError, a 401, a Stripe refusal — into one sentence naming the
  // action that failed. No raw exception text reaches a toast from this drill.
  import { actionFailed } from './firestore.js';
  import { tidyName } from './names.js';
  // CONSENT. The same leaf the conversation pane refuses on: a customer who
  // replied STOP is not textable from a drill either, native SMS app included.
  import { consentOf, consentSentence } from './consent.js';
  // The card link is minted in ONE place (stripeLink.js), so the chase queue
  // and this button create the same link for the same amount.
  import { ensurePaymentLink } from './stripeLink.js';
  // ONE way to put a link on the device (clipboard, then an on-screen Copy
  // action when the clipboard refuses) — never window.prompt, never a URL
  // dumped into a red toast a thumb cannot select from.
  import { copyText, sendLink, canSendLink } from './share.js';
  import { appOrigin, shareLink } from './env.js';
  import { DEMO } from './demo.js';
  import { livePriceBook } from './catalog.js';
  import { autofocus } from './actions.js';
  import { gmailCompose, EMAIL_TEMPLATES, signoff } from './emailTemplates.js';
  import ThreadIntel from './ThreadIntel.svelte';
  import Modal, { isSheetViewport, watchSheetViewport } from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import ActionMenu from './ActionMenu.svelte';
  import { haptic, HAPTIC } from './haptics.js';
  import DrillShell from './DrillShell.svelte';
  import InlineEdit from './InlineEdit.svelte';
  import { isWholeJob, unitPlural } from './unitPrice.js';
  import ActivityFeed from './ActivityFeed.svelte';
  import ConfirmInline from './ConfirmInline.svelte';
  import SendComposer from './SendComposer.svelte';
  import InvoicePublic from './InvoicePublic.svelte';
  import CashCollectorPicker from './CashCollectorPicker.svelte';
  import { toast } from './toast.svelte.js';
  import { openQuote } from './drills.svelte.js';
  import { serviceTitleLabel } from './trades.js';
  import { invoiceCardLinks } from './features.js';

  let { invoiceId = $bindable(null), onClient = null, onJob = null } = $props();

  const open = $derived(invoiceId !== null);
  const inv  = $derived(invoiceId !== null ? store.invoices.find(i => i.id === invoiceId) : null);
  const c    = $derived(inv ? store.clients.find(x => x.id === inv.clientId) : null);
  // Linked jobs — the REAL pointers in the data are inv.jobId (108 of 109
  // invoices have it) and j.invoiceNum ↔ inv.num. The old filter checked
  // j.invoiceId, a field jobs never carry, so linking silently fell through
  // to the same-client-same-date heuristic (kept here as last resort).
  const jobsLinked = $derived(inv ? store.jobs.filter(j =>
    (inv.jobId != null && j.id === inv.jobId) ||
    (inv.num != null && j.invoiceNum != null && Number(j.invoiceNum) === Number(inv.num)) ||
    j.invoiceId === inv.id ||
    (j.clientId === inv.clientId && j.date === inv.date)
  ) : []);
  // THE job this bill came off, by its real pointer — the facts rail opens it.
  const linkedJob = $derived(inv && inv.jobId != null ? store.jobs.find((j) => String(j.id) === String(inv.jobId)) || null : null);

  // daysSince imported from format.js; overdue/age call sites guard inv.date.
  const paid    = $derived(isInvoicePaid(inv));
  const overdue = $derived(!paid && inv?.date && daysSince(inv.date) > NET_DAYS);
  // Days since ISSUE — what "open" means while an invoice is inside terms.
  const age     = $derived(inv?.date ? daysSince(inv.date) : 0);
  // Days since DUE — the only number that may follow the word "overdue".
  // See NET_DAYS in format.js for the 90-versus-76 bug this replaced.
  const daysLate = $derived(inv?.date ? daysPastDue(inv.date) : null);

  // ─── THE amount, resolved ONCE ─────────────────────────────────────────
  // Every dollar figure this drill shows a human or puts in front of a
  // customer comes from the two derivations below. They used to be one
  // hand-rolled
  // `Number(inv.grand) || Number(inv.total) || 0` repeated at eleven call
  // sites — the hero, the SMS body, three Gmail templates, the Stripe
  // charge amount, the card-link email, the totals card, the activity feed.
  //
  // That expression is NOT the app's rule for what a customer owes.
  // format.invoiceDue() is: `grand` verbatim when stamped, otherwise the
  // pre-tax `total` grossed up at the document's own rate. 53 of 109 real
  // invoices carry a stamped grand and are identical under both readings;
  // the other 56 are legacy rows with `total` only, and on those the AR
  // list, the collections radar, the bulk reminder SMS, the chase queue and
  // computeOwnerStats all said `total × 1.13` while this drill — and the
  // Stripe link it creates — said the bare pre-tax `total`. Same invoice,
  // two amounts, one of them a real card charge.
  //
  // documentHstRate() is the one rate resolver (pay.js): the document's own
  // stamped rate when it has a usable one, else the compiled 13%. It rejects
  // NaN, which the `typeof x === 'number'` test this file used did not.
  //
  // TWO FIGURES, AND THE DIFFERENCE IS A PARTIAL PAYMENT. `billed` is what the
  // DOCUMENT says — the bill as issued, and therefore what the totals ladder,
  // the tax line, the preview and the receipt are statements about. `due` is
  // what is STILL OWED: billed minus everything already received (format
  // .invoiceBalance, never negative). Every ASK reads `due` — the chase text,
  // the reminder email, the card charge, the hero — because the stripe webhook
  // now stamps `amountPaid` on a partial card payment, and until this split
  // existed a customer who paid half was texted the whole bill again and the
  // "pay by card" link charged them for it a second time.
  const docRate    = $derived(documentHstRate(inv));
  const billed     = $derived(invoiceDue(inv, docRate));
  const amountPaid = $derived(Math.max(0, Number(inv?.amountPaid) || 0));
  const due        = $derived(invoiceBalance(inv, docRate));
  const partPaid   = $derived(!paid && amountPaid > 0);
  // A SETTLED BILL IS A STATEMENT, NOT AN ASK. The webhook stamps `amountPaid`
  // with the whole figure when a card clears in one go, so a balance-only hero
  // printed "$0.00 · paid" on this drill's biggest number. Once it is paid the
  // headline is the bill that was settled; while it is open it is what is left.
  const heroAmount = $derived(paid ? billed : due);

  // ─── Can this customer be texted ───────────────────────────────────────
  // Same leaf as the conversation pane (consent.js): the thread's STOP stamp
  // first, the client record second. Gates BOTH send routes below — the
  // in-app composer refuses on its own, and the native sms: button used to
  // hand a STOPped number straight to the phone's messages app.
  const invThread  = $derived(c?.phone ? threadForPhone(c.phone) : null);
  const consent    = $derived(consentOf(invThread, c));
  // SEND FIRST. A written invoice nobody has sent opened on "Mark paid" as
  // its big button — the step after the one that hadn't happened. Until it
  // goes out (any route stamps sentAt), "Text invoice" is the commit and the
  // pay buttons step down; the moment it's sent, Mark paid leads again.
  const sendFirst  = $derived(!paid && !inv?.sentAt && !inv?.viewedAt && !!c?.phone && !consent.blocked);

  // ─── Is the card link still spendable ──────────────────────────────────
  // stripeWebhook sets `stripeLinkActive:false` the moment a link is used
  // (settled in full, or consumed by a partial). The drill offered "Copy card
  // link" and "Email card link" off `inv.stripeUrl` alone, so a spent link
  // kept going out and the customer landed on a dead Stripe page.
  const cardLinkLive = $derived(!paid && !!inv?.stripeUrl && inv?.stripeLinkActive !== false);
  const cardLinkSpent = $derived(!!inv?.stripeUrl && inv?.stripeLinkActive === false);
  const cardLinkSpentAt = $derived(inv?.stripeLinkSettledAt || inv?.lastPartialAt || null);
  // Overpayment the webhook flagged — money we owe BACK. Nothing read it.
  const refunds = $derived(inv ? refundOwed(inv, store.payments || []) : []);
  const refundTotal = $derived(
    Math.round(refunds.reduce((s, p) => s + (Number(p.amount) || 0), 0) * 100) / 100
  );

  // ─── Chase state — the same object the Chase Queue reads ───────────────
  // store.stampChase writes `rec.chase = { touches:[{ts,by,rung}],
  // lastChasedAt, snoozeUntil, state }`. Read-only here: the drill reports
  // what has already been done so nobody chases the same customer twice in a
  // morning from two different surfaces.
  const chase        = $derived((inv?.chase && typeof inv.chase === 'object') ? inv.chase : {});
  const chaseTouches = $derived(Array.isArray(chase.touches) ? chase.touches : []);
  const chaseDays    = $derived(chase.lastChasedAt ? daysSince(chase.lastChasedAt) : null);

  let tab = $state('preview');
  let busy = $state(null);
  let confirmDelete = $state(false);

  // A fresh manual invoice (New invoice button) opens straight on the Build
  // tab — no client, no lines, nothing to preview yet. Everything else opens
  // on Preview as before. Fires ONLY when the drill opens on a new id
  // (untrack keeps store edits from re-running it and yanking the tab away
  // mid-build after the first line saves).
  let lastOpenedId = null;
  $effect(() => {
    const id = invoiceId;
    if (id === null) { lastOpenedId = null; return; }
    if (id === lastOpenedId) return;
    lastOpenedId = id;
    untrack(() => {
      const i = store.invoices.find(x => x.id === id);
      const fresh = i && i._createdBy === 'v2-manual' && !i.clientId
        && !(Array.isArray(i.items) && i.items.length) && !(Number(i.total) > 0);
      tab = fresh ? 'build' : 'preview';
    });
  });

  function close() { invoiceId = null; }

  // ─── Build tab — real line items on the invoice doc ───
  // `items` (below) is the DISPLAY derivation with job/fallback synthesis;
  // the builder edits the actual inv.items array. Saving recomputes
  // total/hst/grand so the AR list, drill hero, and customer share always
  // agree with the lines.
  const realItems = $derived(Array.isArray(inv?.items) ? inv.items : []);
  // Gross / discount / net for the rows on the invoice doc. Quote→invoice
  // conversion copies `q.items` verbatim, so a converted invoice CAN carry
  // kind:'discount' rows even though the builder has no "add discount" button
  // — the builder must read them, not just tolerate them.
  const buildTotals = $derived(subtotalBreakdown(realItems));
  function recomputeAndSave(nextItems) {
    // format.subtotalOf is the one line-item rule, shared with the preview
    // sum, the builder totals card and (pending) the store's share-mint and
    // quote-denormalizer. This used to be an inline reduce that summed
    // discount rows as POSITIVE lines: editing any line on a converted
    // discounted invoice re-stamped total/hst/grand with the discount added
    // back on — the customer's bill silently grew by twice the discount.
    const sub = subtotalOf(nextItems);
    const includeHst = inv?.includeHst !== false;
    // format.invoiceTotals is the one HST rule shared with the store's
    // auto-invoice + quote-conversion paths — an inline copy here is how the
    // drill and the store used to round the same subtotal differently.
    // The RATE is the document's own (docRate), not the compiled default: an
    // invoice issued at a rate other than 13% used to have its tax silently
    // re-stamped at 13% the moment anyone edited a line on it, so the bill
    // contradicted the tax line the customer had already been shown.
    const t = invoiceTotals(sub, includeHst, docRate);
    return updateInvoice(invoiceId, { items: nextItems, total: t.total, hst: t.hst, grand: t.grand, includeHst });
  }
  function saveBuildItem(idx, field, value) {
    const next = realItems.slice();
    next[idx] = { ...next[idx], [field]: (field === 'qty' || field === 'rate' || field === 'amount') ? (Number(value) || 0) : value };
    if (field === 'qty' || field === 'rate') {
      const it = next[idx];
      next[idx] = { ...it, amount: (Number(it.qty) || 1) * (Number(it.rate) || 0) };
    }
    return recomputeAndSave(next);
  }
  // saveBuildItem keeps rejecting on purpose — InlineEdit awaits it, stays in
  // edit mode and toasts on failure. These four fire straight from onclick,
  // so they need their own catch: without it a failed write was an unhandled
  // rejection and the line silently reverted on the next snapshot with no
  // word to the user that the invoice total never changed.
  async function saveBuildItems(next, okMsg = null) {
    try {
      await recomputeAndSave(next);
      if (okMsg) toast.success(okMsg);
      return true;
    } catch (e) {
      toast.error(actionFailed('save that line', e));
      return false;
    }
  }
  const addBuildItem = () => saveBuildItems([...realItems, { kind: 'item', description: '', qty: 1, rate: 0, amount: 0 }]);
  // The picker reads the LIVE price book — the owner's /settings rate
  // overrides with the compiled CATALOG as fallback — so a rate edit shows
  // up here, not just on the settings screen. $derived: a save re-renders
  // the chips. The add-handler builds an explicit row (no spread), so the
  // book's provenance fields can never leak into Firestore.
  const serviceBook = $derived(livePriceBook());
  const addBuildFromCatalog = (svc) => saveBuildItems([...realItems, {
    kind: 'item', description: svc.label, qty: 1, rate: svc.rate, amount: svc.rate, unit: svc.unit
  }], 'Added: ' + svc.label);
  // Row shape is IDENTICAL to QuoteDrill.addDiscount — flat carries its
  // magnitude in both rate and amount, percent carries the percentage in
  // `rate` with `amount: 0` and the `percent: true` marker. format
  // .discountValueOf is the only thing that reads them, on every surface.
  const addBuildDiscount = (percent = false) => saveBuildItems([...realItems, {
    kind: 'discount',
    description: percent ? 'Discount (%)' : 'Discount',
    percent,
    qty: 1,
    rate: percent ? 10 : 25,
    amount: percent ? 0 : 25
  }]);
  const removeBuildItem = (idx) => saveBuildItems(realItems.filter((_, i) => i !== idx));
  // Legacy/derived invoices (Adriana's case): no items array, but the linked
  // job (or service+total) gives us a plausible line. One click turns that
  // suggestion into REAL editable lines. See `seedRows` for why this is not
  // the same list the preview renders.
  const seedBuildItems = () => saveBuildItems(seedRows.map(it => ({ ...it, kind: it.kind || 'item' })));
  const saveService = (v) => updateInvoice(invoiceId, { service: v });

  // ─── Client linker (Build tab) — same flow as the quote builder ───
  let clientPickerOpen = $state(false);
  let clientPickerQuery = $state('');
  // Precomputed lowercase haystacks — recomputed only when the client list
  // changes, so each picker keystroke is a plain .includes instead of
  // rebuilding+lowercasing every client's name/email/address.
  const clientHaystacks = $derived.by(() => {
    const m = new Map();
    for (const x of store.clients || []) {
      if (!x || x.type === 'lead') continue;
      m.set(x.id, [x.name, x.email, x.address].filter(Boolean).join(' ').toLowerCase());
    }
    return m;
  });
  const clientPickerMatches = $derived.by(() => {
    const term = clientPickerQuery.trim().toLowerCase();
    const list = (store.clients || []).filter(x => x && x.type !== 'lead');
    if (!term) return list.slice(0, 25);
    return list.filter(x =>
      (clientHaystacks.get(x.id) || '').includes(term) || phoneMatches(x.phone, term)
    ).slice(0, 25);
  });
  async function linkToClient(clientId) {
    if (!inv) return;
    try {
      const cl = store.clients.find(x => x.id === clientId);
      if (!cl) { toast.error('Client not found'); return; }
      await updateInvoice(invoiceId, {
        clientId,
        billToName:    cl.name    || '',
        billToPhone:   cl.phone   || '',
        billToEmail:   cl.email   || '',
        billToAddress: cl.address || ''
      });
      clientPickerOpen = false;
      clientPickerQuery = '';
      toast.success('Billing ' + (cl.name || 'client'));
    } catch (e) { toast.error(actionFailed('bill this client', e)); }
  }
  async function createAndLink() {
    const name = clientPickerQuery.trim();
    if (!name) return;
    try {
      const id = await createClient({ name: tidyName(name) });
      await linkToClient(id);
    } catch (e) { toast.error(actionFailed('create that client', e)); }
  }

  // When the admin edits the invoice total inline, HST + grand are now
  // stale unless we recompute. Shares format.invoiceTotals with the store's
  // auto-invoice path so the customer-facing share + AR list show consistent
  // numbers (it is literally the same function, not a matching copy).
  function saveTotal(v) {
    const includeHst = inv?.includeHst !== false;
    const t = invoiceTotals(Number(v) || 0, includeHst, docRate);
    return updateInvoice(invoiceId, { total: t.total, hst: t.hst, grand: t.grand, includeHst });
  }
  const saveDate  = (v) => updateInvoice(invoiceId, { date: v });
  // ── TWO NOTE FIELDS, AND THE DIFFERENCE IS THE POINT ──────────────────
  // `notes` is rendered verbatim on the customer's document
  // (InvoicePublic.svelte:503-506, and on the printed/PDF copy). This editor
  // used to be headed with the single word "Notes" and nothing anywhere said
  // where it ends up — so the field that a customer reads was the obvious
  // place to type "chase this one, always late" or the pricing rationale you
  // do not want quoted back at you. That is a privacy defect in the UI, not
  // in the data: the operator was never told.
  //
  // `internalNotes` is the field that was missing. It is written through the
  // same generic updateInvoice() patch, it is read by nothing on any public
  // surface, and it exists only once someone types in it.
  //
  // DELIBERATELY NOT A MIGRATION. Every invoice already out there was written
  // under the old rule, and some of those notes are genuinely for the
  // customer ("access code 4821, side gate"). Silently blanking them would
  // change documents that are already in people's inboxes. So nothing moves;
  // the labels now tell the truth and the right field exists from here on.
  // Moving existing content is an owner decision — see the wave report.
  const saveNotes = (v) => updateInvoice(invoiceId, { notes: v });
  const saveInternalNotes = (v) => updateInvoice(invoiceId, { internalNotes: v });
  // A referral thank-you owed to this customer comes off this bill in one tap.
  const credit = $derived(creditOf(c));
  let creditBusy = $state(false);
  async function applyCredit() {
    if (!c || !credit || paid || creditBusy) return;
    creditBusy = true;
    const amount = credit;
    try {
      if (!(await saveBuildItems([...realItems, creditLine(amount)]))) return;
      await updateClient(c.id, { referralCredit: 0 });
      toast.success(`$${amount} referral thank-you taken off`);
    } catch (e) {
      toast.error(actionFailed('apply the thank-you', e));
    } finally {
      creditBusy = false;
    }
  }
  // The job's photos ride on their invoice page by default; this hides them
  // (or brings them back) for this one invoice.
  async function togglePhotos() {
    const hide = inv?.hidePhotos !== true;
    try {
      await updateInvoice(invoiceId, { hidePhotos: hide });
      toast.success(hide ? 'Job photos hidden from their invoice' : 'Job photos back on their invoice');
    } catch (e) {
      toast.error(actionFailed('change that', e));
    }
  }

  let ccpOpen = $state(false);
  let pendingPayMethod = $state(null);

  async function doMarkPaid(method) {
    if (method === 'cash') {
      pendingPayMethod = 'cash';
      // No crew: nothing to reconcile, nobody to ask about (see JobDrill).
      if (cleanerOptions().length === 0) { await onCashCollected(null); return; }
      ccpOpen = true;
      return;
    }
    busy = 'paid';
    haptic(HAPTIC.commit);
    try { await markInvoicePaid(invoiceId, method); toast.success(`Paid · ${payMethodLabel(method)}`); }
    catch (e) { toast.error(actionFailed('mark this invoice paid', e)); }
    finally { busy = null; }
  }
  // Pull suggested cleaner from linked job (if any)
  const ccpSuggested = $derived.by(() => {
    if (!inv?.jobId) return '';
    return store.jobs.find(j => j.id === inv.jobId)?.cleaner || '';
  });
  async function onCashCollected(collector) {
    busy = 'paid';
    try {
      await markInvoicePaid(invoiceId, pendingPayMethod || 'cash', { cashCollector: collector || null });
      toast.success(collector ? `Paid · cash · ${collector} collected` : 'Paid · cash');
    } catch (e) { toast.error(actionFailed('record the cash payment', e)); }
    finally { busy = null; pendingPayMethod = null; }
  }
  async function doUnmarkPaid() {
    busy = 'paid';
    try {
      await unmarkInvoicePaid(invoiceId);
      toast.success('Marked unpaid — job updated too');
    } catch (e) { toast.error(actionFailed('mark this invoice unpaid', e)); }
    finally { busy = null; }
  }
  async function doDelete() {
    busy = 'delete';
    const snapshot = inv ? { ...inv } : null;
    try {
      await patchData((raw) => ({ invoices: (raw.invoices || []).filter(i => i.id !== invoiceId) }));
      close();
      // ONE undo window for the whole app (toast.undo / UNDO_MS), and an
      // HONEST one: Toaster owns the failure sentence now, so a restore that
      // does not land says so and keeps the row up with Undo re-enabled. The
      // site-level catch that used to swallow that is gone on purpose — it
      // toasted "Restore failed: …" and then closed the only way back.
      toast.undo(
        'Invoice deleted' + (snapshot?.num != null ? ' · #' + snapshot.num : ''),
        snapshot ? async () => {
          await patchData((raw) => ({ invoices: [...(raw.invoices || []), snapshot] }));
          toast.success('Invoice restored');
        } : null,
        { undoVerb: 'put the invoice back' }
      );
    } catch (e) { toast.error(actionFailed('delete this invoice', e)); }
    finally { busy = null; }
  }
  function shareUrl(preview = false) {
    if (!inv) return '';
    // Customer portal: /?share=<token>. The token is NOT derivable any more —
    // new shares carry a random suffix so the id space can't be walked, so it
    // must come from shareIdForInvoice (stamped inv.shareId, else the legacy
    // derivable id for every share minted before that change). Hand-rolling
    // 'inv_' + pad4 here would point a brand-new share at a doc that doesn't
    // exist.
    const id = shareIdForInvoice(inv);
    if (!id) return '';
    // appOrigin() is `location.origin` unless a build sets VITE_APP_ORIGIN —
    // unset everywhere today, so this link is byte-identical. The seam exists
    // because this URL is texted to a customer and lives in their phone for
    // months; a preview channel or a staging host minting links to itself is
    // a dead link discovered by the customer, not by us.
    return shareLink(id, { preview });
  }
  async function ensureSharePublic() {
    if (!inv) return;
    const num = inv.num ?? inv.id;
    if (num == null) return;
    try { await mintInvoiceShare(num); } catch (e) { console.warn('[invoice] share mint failed', e); }
  }

  // Single source of truth for the SMS body sent to customers — used by
  // both the native sms: button (which opens the phone's SMS app) and the
  // in-app SendComposer pre-fill (sends through Twilio).
  const smsBody = $derived.by(() => {
    if (!inv) return '';
    const firstName = greetClient(c);
    const url = shareUrl();
    return [
      // A part-paid bill is not "your invoice for $412.50" — that reads as a
      // different, smaller invoice and the customer asks which one is real.
      // Same figure, named for what it is: the balance left on the one they
      // already part-paid.
      partPaid
        ? `Hi ${firstName}, here's the balance on your invoice from ${businessName()}, ${moneyExact(due)} of ${moneyExact(billed)}:`
        : `Hi ${firstName}, here's your invoice from ${businessName()} for ${moneyExact(due)}:`,
      url,
      ``,
      // paymentLine() is THE payment instruction — one sentence, one address,
      // the same wording the comms 'invoice' template sends. The address
      // resolves through etransferEmail() (owner's setting, else the compiled
      // literal), so this body can never tell a customer to pay the wrong
      // operator.
      // GSM-7 ONLY, same rule as the review ask below: one em dash forces the
      // whole message to UCS-2 and halves the per-segment budget, so a body
      // that fits in one segment starts billing two. A hyphen reads the same.
      `${paymentLine()} Reply with any questions - thanks!`
    ].join('\n');
  });

  // A paid invoice's text is a RECEIPT, not an ask: the invoice body above
  // would say "here's your invoice for $0.00". Same link — the customer's page
  // shows it paid. GSM-7 only (hyphens, no dashes), one segment where it can.
  const receiptBody = $derived.by(() => {
    if (!inv) return '';
    const firstName = greetClient(c);
    const url = shareUrl();
    const num = inv.num ?? inv.id;
    const sign = ownerFirstName() || businessName();
    return [
      `Hi ${firstName}, thanks - your payment of ${moneyExact(billed)} for invoice #${num} is received.`,
      url ? `Your receipt: ${url}` : '',
      sign ? `- ${sign}` : ''
    ].filter(Boolean).join('\n');
  });

  // Review request body — fired after the customer pays. Keeps wording warm
  // and never asks twice (the markReviewSent stamp on the invoice prevents
  // double-tap accidents).
  const reviewBody = $derived.by(() => {
    if (!inv) return '';
    const firstName = greetClient(c);
    // GSM-7 ONLY. Two em dashes in one body pushed the whole message to UCS-2,
    // which halves the per-segment budget: this review ask was billing two
    // segments for a sentence that fits in one. Hyphens read the same.
    return `Hi ${firstName}, thanks again for choosing ${businessName()}! If you were happy with the work, a quick Google review goes a long way: ${reviewUrl()} - really appreciate it. - ${ownerFirstName()}`;
  });
  async function askForReview() {
    if (!inv || !c?.phone) { toast.error('Add a phone number for this customer first.'); return; }
    // A review ask is still a text to a customer. Same refusal, same sentence.
    if (consent.blocked) { toast.error(consentSentence(consent)); return; }
    const phone = String(c.phone).replace(/[^\d+]/g, '');
    location.href = `sms:${phone}?body=${encodeURIComponent(reviewBody)}`;
    // Stamp so the button can disable / show "Sent" once Sam triggers it.
    try {
      await updateInvoice(inv.id, { reviewRequestedAt: new Date().toISOString() });
    } catch (e) {
      // Non-fatal: the SMS app already opened. But the stamp is what makes
      // the button read "Sent", so a swallowed failure means Sam re-asks the
      // same customer for a review later.
      console.warn('[invoice] review-request stamp failed', e);
    }
  }

  async function copyShareLink() {
    if (!inv) return;
    // Mint first: an invoice's first link is created here.
    await ensureSharePublic();
    const url = shareUrl();
    if (!url) {
      toast.error("Couldn't make the link just now — try again in a moment");
      return;
    }
    // share.js owns "get this link onto the device": clipboard first, and when
    // the clipboard refuses (a WebView, a permissions policy, an awaited mint
    // that outlived the tap) the URL goes on screen in a persistent toast with
    // a Copy action that runs inside a FRESH tap. The red toast this replaces
    // printed the link into a strip nobody can select from on a phone.
    const how = await sendLink(url, `Invoice #${inv.num ?? inv.id}${businessName() ? ' from ' + businessName() : ''}`, 'Share link');
    if (how && how !== 'dismissed') noteSent('link');
  }
  // Record that it went out (see store.markInvoiceSent). A receipt for a paid
  // bill is not "sending the invoice". Best effort: a failed stamp never
  // blocks the send itself.
  function noteSent(via) {
    if (!inv || paid) return;
    markInvoiceSent(inv.id, via).catch((e) => console.warn('[invoice] sent stamp failed', e));
    // A business taking cards: the invoice it just sent carries a card link,
    // so the customer's page offers "Pay by card" without anyone asking.
    if (invoiceCardLinks(store.settings) && !inv.stripeUrl) {
      ensurePaymentLink(inv, { due, clientName: c?.name || inv.billToName || '' })
        .catch((e) => console.warn('[stripeLink] card link on send failed', e));
    }
  }
  // Curated templates → Gmail compose under the business account. One voice
  // for every send; drafts open in the browser so Sam reviews + fires.
  async function emailInvoice() {
    if (!inv) return;
    await ensureSharePublic();
    gmailCompose({
      to: c?.email || inv.billToEmail || '',
      ...EMAIL_TEMPLATES.invoiceSend({
        name: c?.name || inv.billToName || '',
        num: inv.num ?? inv.id,
        items,
        subtotal: netSubtotal,
        hst: hstShown,
        // The bill as issued: this email IS the document, and its own ladder
        // has to add up. The reminder below asks for the balance instead.
        grand: billed,
        includeHst: includesHst,
        url: shareUrl(),
        service: inv.service || ''
      })
    });
    noteSent('email');
  }
  async function emailReminder() {
    if (!inv) return;
    await ensureSharePublic();
    gmailCompose({
      to: c?.email || inv.billToEmail || '',
      ...EMAIL_TEMPLATES.invoiceReminder({
        name: c?.name || inv.billToName || '',
        num: inv.num ?? inv.id,
        grand: due,
        url: shareUrl(),
        ageDays: age
      })
    });
  }
  function emailReceipt() {
    if (!inv) return;
    gmailCompose({
      to: c?.email || inv.billToEmail || '',
      ...EMAIL_TEMPLATES.paymentReceipt({
        name: c?.name || inv.billToName || '',
        num: inv.num ?? inv.id,
        grand: billed,
        method: payMethodLabel(inv.payMethod)
      })
    });
  }

  // ─── Card payments (Stripe) — enabled per invoice, Sam's call ───
  // Creates a non-expiring Stripe Payment Link for THIS invoice's amount.
  // The link goes out by email/text (works for any card, any country —
  // built for the France-mansion case). stripeWebhook marks the invoice
  // paid automatically when the card clears.
  //
  // THE MINT IS NOT HERE ANY MORE. The endpoint call, the Bearer token, the
  // invoice patch and the share re-mint all live in stripeLink.js
  // ensurePaymentLink(), which builds its URL with fnUrl('stripeCreatePaymentLink'),
  // because the chase queue must be able to create the same link for the same
  // amount without opening this drill. What is left here is the part a drill
  // owns: a busy flag, a DEMO word, and one sentence when it does not land.
  let cardBusy = $state(false);

  async function enableCardPayment() {
    if (!inv || cardBusy) return;
    if (DEMO) { toast.info('Sandbox — card links are created on the live app'); return; }
    cardBusy = true;
    try {
      // `due` is the CHARGE: the balance still owing, so a customer who has
      // already part-paid is asked for the remainder and not the whole bill.
      const url = await ensurePaymentLink(inv, { due, clientName: c?.name || inv.billToName || '' });
      if (url) toast.success('Card payment enabled — link ready to send');
    } catch (e) {
      toast.error(actionFailed('set up card payment', e));
    } finally {
      cardBusy = false;
    }
  }
  // A used link cannot be paid again, so "New link" has to clear the spent one
  // before ensurePaymentLink (idempotent on stripeUrl) will mint anything. The
  // fresh link is for `due` — the remainder — never the original bill.
  async function newCardLink() {
    if (!inv || cardBusy) return;
    if (DEMO) { toast.info('Sandbox — card links are created on the live app'); return; }
    cardBusy = true;
    try {
      await updateInvoice(invoiceId, {
        stripeUrl: '', stripeLinkId: '', stripeLinkActive: null, stripeLinkSettledAt: null
      });
      const url = await ensurePaymentLink({ ...inv, stripeUrl: '', stripeLinkId: '' }, {
        due, clientName: c?.name || inv.billToName || ''
      });
      if (url) toast.success('New card link ready · ' + moneyExact(due));
    } catch (e) {
      toast.error(actionFailed('create a new card link', e));
    } finally {
      cardBusy = false;
    }
  }
  async function copyCardLink() {
    // Same one routine as the share link — a payment URL is the last thing
    // that should land in a toast the operator cannot copy out of.
    await copyText(inv?.stripeUrl, 'Card link');
  }
  function emailCardLink() {
    gmailCompose({
      to: c?.email || inv.billToEmail || '',
      subject: `Pay by card — invoice #${inv.num ?? inv.id} · ${moneyExact(due)}`,
      body: [
        `Hi ${c ? greetClient(c) : greetName(inv.billToName)},`,
        ``,
        `You can pay invoice #${inv.num ?? inv.id} (${moneyExact(due)}) securely by credit card here:`,
        ``,
        `${inv.stripeUrl}`,
        ``,
        `Any card works, from anywhere — the page handles it all. E-transfer is also still fine if you prefer.`,
        ``,
        `Thanks!`,
        signoff()
      ].join('\n')
    });
  }

  // Native SMS — opens the phone's SMS app with body + recipient
  // pre-filled. Best for outside-business-hours or when Twilio is
  // unavailable, and the customer is in your contacts already.
  async function textInvoiceNative() {
    if (!inv || !c?.phone) return;
    // The phone's own messages app has never heard of this customer's STOP.
    // Handing it the number is the same send the composer refuses, one layer
    // further out, so it refuses here too and says why.
    if (consent.blocked) { toast.error(consentSentence(consent)); return; }
    await ensureSharePublic();
    const phone = String(c.phone).replace(/[^\d+]/g, '');
    // iOS uses `&body=`, Android typically uses `?body=`. Both UAs accept
    // the `?` form. encodeURIComponent so newlines + ampersands survive.
    // A paid invoice's text is the receipt. It used to be the invoice body —
    // "here's your invoice for $0" with the e-transfer address, asking a
    // customer who had just paid to pay.
    if (!paid) noteSent('text');
    location.href = `sms:${phone}?body=${encodeURIComponent(paid ? receiptBody : smsBody)}`;
  }

  // On a phone, one "Mark paid" that asks how — three equal method buttons
  // ("Mark paid" / "Cash" / "Cheque") hid which method the first one
  // recorded (e-transfer).
  let payMenu = $state(null);
  // Opened a tick later: the tap that asks for it is still bubbling, and the
  // menu's outside-click listener would take that same tap as a dismissal.
  function openPayMenu() { setTimeout(() => payMenu?.show(), 0); }
  // One glyph per way to pay (four "$" signs said nothing), and Card — the
  // job sheet's pay row offered it and this one didn't: a tap on the
  // owner's own terminal is still a card payment to log.
  const payItems = [
    { key: 'etransfer', label: 'E-transfer', icon: 'send', onclick: () => doMarkPaid('etransfer') },
    { key: 'cash', label: 'Cash', icon: 'money', onclick: () => doMarkPaid('cash') },
    { key: 'card', label: 'Card', icon: 'credit-card', onclick: () => doMarkPaid('card') },
    { key: 'cheque', label: 'Cheque', icon: 'invoices', onclick: () => doMarkPaid('cheque') }
  ];

  // In-app SMS — opens the Send-SMS tab. The composer reads
  // `initialBody` and pre-fills the textarea so Sam can review or edit
  // before hitting Send (which goes through Twilio for audit + threading).
  async function textInvoiceInApp() {
    if (!inv) return;
    await ensureSharePublic();
    tab = 'message';
  }

  const tabsDef = $derived.by(() => [
    { key: 'preview',  label: 'Preview' },
    { key: 'build',    label: 'Build', count: realItems.length },
    { key: 'overview', label: 'Details' },
    { key: 'message',  label: 'Send' },
    { key: 'activity', label: 'Activity' }
  ]);
  // FIVE TABS, NOT SIX. The 'Actions' tab was four-fifths a copy of surfaces
  // already on screen — the pay buttons of the commit bar, the menu's copy
  // share link, the menu's delete — and on a phone the sixth chip pushed the
  // strip under DrillShell's scroll mask. Its one unique thing (the card link)
  // and its one destructive thing (delete) moved into Details, where the rest
  // of this invoice's facts already live.

  // ─── What the CUSTOMER's document contains ─────────────────────────────
  // This expression is byte-for-byte the one store.mintInvoiceShare uses to
  // build the share doc's `items` array, and the one InvoicePublic falls back
  // to when it is handed no items prop. That identity is the whole point: the
  // preview below is not an approximation of the customer's page, it is the
  // same component fed the same rows.
  //
  // It used to carry a third branch — synthesize a line per LINKED JOB when
  // the invoice had no items array — which neither of the other two surfaces
  // has. On the 56 real invoices with no items array, the preview therefore
  // showed the job's service description while the document the customer
  // actually opened showed the invoice's own `service` line. Same money,
  // different words, and no way to tell from the drill which one had been
  // sent. The job-derived rows are still built — as `seedRows` below, which
  // is a BUILDER suggestion, not a rendering of the bill.
  const items = $derived(normalizeInvoiceItems(inv) || invoiceFallbackLine(inv));

  // Starting-point rows for "turn this into real editable lines". Linked work
  // is the better seed when it exists (it names the actual job), and it is
  // safe here because nothing renders these until Sam commits them to
  // inv.items — at which point they ARE the customer's lines.
  const seedRows = $derived.by(() => {
    const normalized = normalizeInvoiceItems(inv);
    if (normalized) return normalized;
    if (jobsLinked.length > 0) {
      return jobsLinked.map(j => ({
        description: j.service || inv?.service || 'Service',
        qty: 1,
        rate: Number(j.total) || 0,
        amount: Number(j.total) || 0
      }));
    }
    return invoiceFallbackLine(inv);
  });

  // Default to true (HST included) when the flag is missing — matches
  // store.computeInvoiceTotals + the auto-invoice path. Without this,
  // older auto-invoices created before includeHst was stamped show as
  // HST-not-included in the preview, breaking the customer's bill math.
  const includesHst = $derived(inv?.includeHst !== false);

  // ─── The totals ladder, and why it always reconciles ───────────────────
  // Pre-tax net, from the lines when there are lines (subtotalOf is the one
  // rule — it SUBTRACTS discount rows rather than charging their positive
  // magnitudes) and from the stamped `total` otherwise.
  const netSubtotal = $derived(
    realItems.length ? buildTotals.subtotal : (Number(inv?.total) || 0)
  );
  // Tax shown = the stamped `hst` when the invoice carries one (history stays
  // frozen at the rate it was issued at), else whatever is left between the
  // net and what the customer owes. Deriving the remainder rather than
  // recomputing `net × rate` guarantees subtotal + HST === the printed total
  // on every row, including legacy invoices that never had an `hst` field.
  const hstShown = $derived.by(() => {
    if (!includesHst) return 0;
    const stamped = Number(inv?.hst);
    if (Number.isFinite(stamped) && stamped > 0) return stamped;
    return Math.max(0, Math.round((billed - netSubtotal) * 100) / 100);
  });
  // The tax line names the rate the DOCUMENT was issued at, not a literal
  // "13%" — an invoice stamped at another rate used to print a label that
  // contradicted its own figure. (0.13 × 100 is 13.000000000000002 in
  // IEEE-754, so the percentage is rounded before it is printed.)
  const hstLabel = $derived(taxLabel() + ' (' + (Math.round(docRate * 100000) / 1000) + '%)');

  // ─── THE TRAIL ─────────────────────────────────────────────────────────
  // Built by audit.js (auditForInvoice) — the same reconstruction the job
  // drill and the client history run, so three surfaces cannot tell three
  // stories about one invoice. It reads every stamp the record already
  // carries: raised (with provenance — auto-on-completion vs by hand), sent,
  // opened from the share link, a payment promise logged from their reply,
  // every chase touch with its rung and the person who sent it, written off,
  // snoozed, paid with method + collector, and the last edit.
  //
  // The hand-rolled array this replaces knew three of those events, and none
  // of the gaps. Rows the record can't attribute are NOT dropped — they say
  // "unknown", with a one-line note naming exactly what is missing (cash with
  // no collector, a paid flag with no paidAt). A trail that quietly omits
  // what it can't prove is worse than no trail, because the hole is invisible.
  const trail = $derived(inv ? auditForInvoice(inv) : []);
  const trailStats = $derived(summarize(trail));

  // relativeDay never prints a year, so a bill issued in November 2024 titles
  // as "Fri, Nov 8" — this November, to anyone reading the hero. On an
  // invoice that is a solvency question: the age is the whole story. Only the
  // hero pays for the extra four characters; the lists keep their short form.
  function dayWithYear(iso) {
    const s = relativeDay(iso);
    if (!s) return String(iso || '') || '—';
    const y = String(iso || '').slice(0, 4);
    return (y && y !== String(new Date().getFullYear())) ? s + ', ' + y : s;
  }

  // ─── THE COMMIT BAR IS ONE ROW, NOT A TOOLBAR ──────────────────────────
  // Under 720px Modal hoists `primary` into the fixed footer strip and gives
  // every direct child `flex: 1 1 0; min-width: 0` — an equal share of ONE
  // row. `.comms-actions` is `display: contents`, so its four buttons are
  // four MORE direct children: with the three pay buttons that is seven at
  // 42px each on a 375px phone. The pay decision commits; the send routes
  // become a readable row in the body. Same signal DrillShell hoists on.
  let sheetPhone = $state(false);
  $effect(() => {
    sheetPhone = isSheetViewport();
    return watchSheetViewport((v) => { sheetPhone = v; });
  });
</script>

<!-- Declared once, rendered in ONE place at a time — hero on desktop, body
     row on a phone. Two copies would be two "Text now" buttons. -->
{#snippet invComms()}
  <span class="comms-actions">
    {#if c?.phone}
      <!-- Both send routes read the SAME consent leaf: a customer who replied
           STOP cannot be texted from the phone's messages app either, and the
           button says so on its face instead of failing at the carrier. -->
      <!-- (While it's unsent, the footer carries this as "Text invoice".) -->
      <!-- With a business number the text goes from it (written on Send,
           logged on the thread); the phone hand-off is the quiet second.
           Without one, the phone is the only way and the only button. -->
      {#if inAppTexting()}
        {#if !sendFirst}
          <Button
            variant="secondary" size="md" onclick={textInvoiceInApp}
            disabled={consent.blocked}
            title={consent.blocked ? consentSentence(consent) : 'Write it on Send and text it from your business number'}
          >
            {#snippet icon()}<Icon name="messages" size={14} />{/snippet}
            {#snippet children()}{paid ? 'Text receipt' : 'Text now'}{/snippet}
          </Button>
        {/if}
        <Button
          variant={sheetPhone ? 'secondary' : 'ghost'} size="md" onclick={textInvoiceNative}
          disabled={consent.blocked}
          title={consent.blocked ? consentSentence(consent) : "Open your phone's Messages with the link written in"}
        >
          {#snippet icon()}<Icon name="phone" size={14} />{/snippet}
          {#snippet children()}From my phone{/snippet}
        </Button>
      {:else if !sendFirst}
        <Button
          variant="secondary" size="md" onclick={textInvoiceNative}
          disabled={consent.blocked}
          title={consent.blocked ? consentSentence(consent) : "Open phone's SMS app with the invoice link pre-filled"}
        >
          {#snippet icon()}<Icon name="messages" size={14} />{/snippet}
          {#snippet children()}{paid ? 'Text receipt' : 'Text now'}{/snippet}
        </Button>
      {/if}
    {/if}
    {#if c?.email}
      <Button variant="secondary" size="md" onclick={emailInvoice}>
        {#snippet icon()}<Icon name="mail" size={14} />{/snippet}
        {#snippet children()}Email{/snippet}
      </Button>
    {/if}
    <Button variant={sheetPhone ? "secondary" : "ghost"} size="md" onclick={copyShareLink}>
      {#snippet icon()}<Icon name="link" size={14} />{/snippet}
      {#snippet children()}{canSendLink() ? 'Send link…' : 'Copy link'}{/snippet}
    </Button>
  </span>
{/snippet}

<Modal bind:open={() => open, (v) => { if (!v) close(); }} title="" size="lg" onclose={close}>
  {#snippet children()}
    {#if inv}
      <DrillShell
        accent={paid ? 'green' : overdue ? 'red' : 'amber'}
        avatarText={initials(c?.name || 'Client')}
        avatarColor={colorFor(c?.name || 'Client')}
        eyebrow={'Invoice #' + (inv.id || '—') + ' · ' + (inv.date ? dayWithYear(inv.date) : 'no date')}
        title={c?.name || inv.billToName || 'Client'}
        amount={moneyExact(heroAmount)}
        amountSub={paid ? 'paid'
          : due <= 0 ? 'nothing due'
          : partPaid ? 'still owing'
          : 'balance due'}
        bind:active={tab}
        tabs={tabsDef}
        facts={[
          // This rail used to read: billed to (the title), issued (the title),
          // age (the amount's own subtitle), method (the status pill). Four
          // cells, four things already on screen — the definition of density
          // without depth. These four are the ones the hero CANNOT say, and
          // every one of them was previously two taps into another tab: the
          // two ways to chase this money, what the money is for, and what
          // work it came off.
          // Then: "Linked · Job #2" was a database id you then went to the
          // ⋯ menu to open, and "Email · —" a whole row saying nothing. Now
          // the job is its day and opens on a tap, the phone dials, and a
          // way to reach them that they don't have isn't a row.
          { label: 'For', value: inv.service || realItems[0]?.description || '—' },
          ...(linkedJob
            ? [{ label: 'Job', value: linkedJob.date ? relativeDay(linkedJob.date) : 'Job #' + linkedJob.id, onclick: () => { const to = linkedJob.id; close(); onJob?.(to); } }]
            : inv.quoteId != null
              ? [{ label: 'Quote', value: '#' + inv.quoteId, onclick: () => { const to = inv.quoteId; close(); openQuote(to); } }]
              : []),
          ...(c?.phone ? [{ label: 'Phone', value: formatPhone(c.phone), href: 'tel:' + String(c.phone).replace(/[^\d+]/g, '') }] : []),
          ...((c?.email || inv.billToEmail) ? [{ label: 'Email', value: c?.email || inv.billToEmail, wrap: true }] : [])
        ]}
        menuItems={[
          { key: 'open-client', label: 'Open client',      icon: 'client', onclick: () => { if (c) { const to = c.id; close(); onClient?.(to); } } },
          ...(inv.quoteId ? [{ key: 'open-quote', label: 'Open source quote', icon: 'quote', onclick: () => { const to = inv.quoteId; close(); openQuote(to); } }] : []),
          ...(inv.jobId   ? [{ key: 'open-job',   label: 'Open linked job',   icon: 'jobs',  onclick: () => { const to = inv.jobId; close(); onJob?.(to); } }] : []),
          ...(inv.jobId != null ? [{ key: 'photos', label: inv.hidePhotos === true ? 'Show job photos on their invoice' : 'Hide job photos from their invoice', icon: 'image', onclick: togglePhotos }] : []),
          { key: 'copy-link',   label: 'Copy share link',  icon: 'link',   onclick: copyShareLink },
          ...(!paid ? [{ key: 'email-reminder', label: 'Email · payment reminder', icon: 'mail', onclick: emailReminder }] : []),
          ...(paid  ? [{ key: 'email-receipt',  label: 'Email · receipt + review ask', icon: 'mail', onclick: emailReceipt }] : []),
          { key: 'delete',      label: 'Delete invoice',   icon: 'trash',  danger: true, onclick: () => { confirmDelete = true; tab = 'overview'; } }
        ]}
      >
        {#snippet statusRow()}
          <!-- ONE pill vocabulary: flat, hairline-edged, sentence case. The
               money state is a 6px dot — a bank statement doesn't shout. -->
          {#if paid}
            <span class="pill"><i class="pd" data-tone="green"></i>Paid{inv.payMethod ? ' · ' + payMethodLabel(inv.payMethod) : ''}{inv.cashCollector ? ' · ' + inv.cashCollector + ' collected' : ''}</span>
          {:else if overdue}
            <span class="pill"><i class="pd" data-tone="red"></i>{daysLate} day{daysLate === 1 ? '' : 's'} overdue</span>
          {:else}
            <!-- Amber only in the last few days; twelve days out is calm. -->
            <span class="pill"><i class="pd" data-tone={NET_DAYS - age <= 3 ? 'amber' : 'neutral'}></i>{NET_DAYS - age > 0 ? 'Due in ' + (NET_DAYS - age) + ' day' + (NET_DAYS - age === 1 ? '' : 's') : 'Due today'}</span>
          {/if}
          <!-- Has it gone to them, and have they seen it? (markInvoiceSent /
               shareViewed.) An unpaid bill nobody sent is the one to send. -->
          {#if !paid}
            {#if inv.viewedAt}
              <span class="pill" title="They opened the invoice link"><i class="pd" data-tone="green"></i>Opened {dayInSentence(inv.lastViewedAt || inv.viewedAt)}</span>
            {:else if inv.sentAt}
              <span class="pill"><i class="pd" data-tone="neutral"></i>Sent {dayInSentence(inv.sentAt)}{inv.sentVia ? ' · ' + inv.sentVia : ''}</span>
            {:else}
              <span class="pill"><i class="pd" data-tone="amber"></i>Not sent yet</span>
            {/if}
          {/if}
          <!-- Consent is a fact about the record, so it belongs in the record's
               own status row and not only in a disabled button's tooltip: a
               thumb cannot hover, and "why is Text now greyed out" has to be
               answerable from the page. -->
          {#if consent.blocked}
            <span class="pill" title={consentSentence(consent)}><i class="pd" data-tone="red"></i>Texts stopped{consent.keyword ? ' · they replied ' + consent.keyword : ''}</span>
          {:else if consent.unreachable}
            <span class="pill" title="The carrier refused this number. Call them instead."><i class="pd" data-tone="amber"></i>Number unreachable</span>
          {/if}
          <!-- A PART PAYMENT IS A DIFFERENT BILL. The stripe webhook stamps
               `amountPaid` when a card settles less than the whole invoice;
               nothing read it, so the hero, the chase text and the card charge
               all kept asking for the full amount. Figures stay in ink and
               tabular — the judgement is the dot, never the number. -->
          {#if partPaid}
            <span class="pill" title="Part of this bill is already in — the hero shows what is still owed">
              <i class="pd" data-tone="green"></i>Paid {moneyExact(amountPaid)} of {moneyExact(billed)}
            </span>
          {/if}
          {#if refunds.length > 0}
            <span class="pill" title="They paid more than the bill — this is money to send back">
              <i class="pd" data-tone="red"></i>Refund owed {moneyExact(refundTotal)}
            </span>
          {/if}
          {#if !paid && inv.promisedAt}
            <span class="pill" title="Payment promise logged from their text"><i class="pd" data-tone="green"></i>Promised · {inv.promisedAt}</span>
          {/if}
          <!-- What's already been done about this. The chase ladder is the
               only answer to "do I nudge again or did I nudge yesterday?",
               and until now it was invisible everywhere but the queue. -->
          {#if !paid && chaseTouches.length > 0}
            <span class="pill" title={'Chase ladder · ' + chaseTouches.length + ' touch' + (chaseTouches.length === 1 ? '' : 'es') + (chase.snoozeUntil ? ' · sleeping until ' + chase.snoozeUntil : '')}>
              <i class="pd" data-tone="amber"></i>Chased {chaseTouches.length}×{chaseDays != null && Number.isFinite(chaseDays) ? ' · ' + (chaseDays === 0 ? 'today' : chaseDays === 1 ? 'yesterday' : chaseDays + ' days ago') : ''}
            </span>
          {/if}
          <!-- LIVE means spendable. stripeWebhook sets stripeLinkActive:false
               the moment a link is used, and this pill used to read "live" off
               the URL alone — so a spent link kept being copied and emailed
               and the customer landed on a dead Stripe page. -->
          {#if cardLinkLive}
            <span class="pill" title="Card payment link active"><i class="pd" data-tone="cobalt"></i>Card link live</span>
          {:else if cardLinkSpent}
            <span class="pill" title="This link has already been used — mint a new one from Details"><i class="pd"></i>Card link used{cardLinkSpentAt ? ' · ' + relativeDay(cardLinkSpentAt) : ''}</span>
          {/if}
        {/snippet}

        {#snippet primary()}
          {#if sendFirst && tab === 'message'}
            <!-- On Send the composer's own button is the send — a second
                 "Text invoice" under it sent the unedited text. -->
            <Button variant="secondary" size="md" loading={busy === 'paid'} onclick={openPayMenu}>
              {#snippet children()}Mark paid…{/snippet}
            </Button>
          {:else if sendFirst}
            <Button variant="primary" size="md" onclick={inAppTexting() ? textInvoiceInApp : textInvoiceNative}
              title={inAppTexting() ? 'Write it on Send and text it from your business number' : "Open your phone's Messages with the invoice link written in"}>
              {#snippet icon()}<Icon name="messages" size={14} />{/snippet}
              {#snippet children()}Text invoice{/snippet}
            </Button>
            <!-- Paid on the spot before it was ever sent — the crew took
                 cash, or the e-transfer beat the invoice. -->
            {#if sheetPhone}
              <Button variant="secondary" size="md" loading={busy === 'paid'} onclick={openPayMenu}>
                {#snippet children()}Mark paid…{/snippet}
              </Button>
            {:else}
              <Button variant="secondary" size="md" loading={busy === 'paid'} onclick={() => doMarkPaid('etransfer')}>
                {#snippet children()}Mark paid · e-transfer{/snippet}
              </Button>
              <Button variant="secondary" size="md" loading={busy === 'paid'} onclick={() => doMarkPaid('cash')}>
                {#snippet children()}Cash{/snippet}
              </Button>
            {/if}
          {:else if !paid && sheetPhone}
            <Button variant="primary" size="md" loading={busy === 'paid'} onclick={openPayMenu}>
              {#snippet icon()}<Icon name="check" size={14} />{/snippet}
              {#snippet children()}Mark paid…{/snippet}
            </Button>
          {:else if !paid}
            <Button variant="primary" size="md" loading={busy === 'paid'} onclick={() => doMarkPaid('etransfer')}>
              {#snippet icon()}<Icon name="check" size={14} />{/snippet}
              <!-- "Mark paid · E-tr" was an abbreviation invented to survive a
                   third of a phone row — the one place in the app that asked a
                   cleaner to decode a truncation about money. On the sheet the
                   label is just the commit; on desktop, where the row is not
                   split into equal shares, it names the method in full. -->
              {#snippet children()}{sheetPhone ? 'Mark paid' : 'Mark paid · e-transfer'}{/snippet}
            </Button>
            <Button variant="secondary" size="md" loading={busy === 'paid'} onclick={() => doMarkPaid('cash')}>
              {#snippet children()}Cash{/snippet}
            </Button>
            <Button variant="secondary" size="md" loading={busy === 'paid'} onclick={() => doMarkPaid('cheque')}>
              {#snippet children()}Cheque{/snippet}
            </Button>
          {:else}
            {#if c?.phone && !inv.reviewRequestedAt && !reviewUrl()}
              <!-- No review link yet (every new business): the ask would text a
                   sentence with a hole where the link goes. Send them to add
                   it instead — one field, then this button becomes the ask. -->
              <Button variant="secondary" size="md" onclick={() => { location.hash = '/settings?s=set-business'; }}
                title="Add your Google review link in Business details">
                {#snippet icon()}<Icon name="star-fill" size={14} />{/snippet}
                {#snippet children()}Add review link{/snippet}
              </Button>
            {:else if c?.phone && !inv.reviewRequestedAt}
              <!-- A review ask is a text to a customer, so it wears the same
                   refusal as the other two send routes rather than looking
                   live and failing under the thumb. -->
              <Button
                variant="primary" size="md" onclick={askForReview}
                disabled={consent.blocked}
                title={consent.blocked ? consentSentence(consent) : 'Send the Google review link to the client'}
              >
                {#snippet icon()}<Icon name="star-fill" size={14} />{/snippet}
                {#snippet children()}Ask for review{/snippet}
              </Button>
            {:else if inv.reviewRequestedAt}
              <span class="pill" title={'Sent ' + relativeDay(inv.reviewRequestedAt)}>
                <i class="pd" data-tone="green"></i>Review request sent
              </span>
            {/if}
            <Button variant="ghost" size="md" loading={busy === 'paid'} onclick={doUnmarkPaid}>
              {#snippet children()}Unmark paid{/snippet}
            </Button>
          {/if}
          <!-- Under 720px the send routes move into the body — see invComms. -->
          {#if !sheetPhone}{@render invComms()}{/if}
        {/snippet}

        {#snippet children()}
          <!-- Lives inside the sheet so it opens on top of it. -->
          <ActionMenu bind:this={payMenu} headless items={payItems} label={due > 0 ? `How did they pay ${moneyExact(due)}?` : 'How did they pay?'} />
          <!-- The send routes, on a phone. Downstairs the commit bar is one
               row of equal shares, so with the three pay buttons already in it
               these four would each get 42px and lose their labels. Here they
               get full width, on every tab, above the fold. -->
          {#if sheetPhone}
            <div class="sheet-comms">{@render invComms()}</div>
          {/if}

          {#if tab === 'preview'}
            <div class="preview-wrap">
              <div class="preview-eyebrow">
                <span class="pe-label"><Icon name="eye" size={11} /> In-app preview</span>
                {#if shareUrl()}
                  <!-- preview=1: the office looking is not the customer looking
                       (PublicApp skips the "they opened it" ping). -->
                  <a class="pe-link" href={shareUrl(true)} target="_blank" rel="noopener">
                    Open live customer link <Icon name="external" size={11} />
                  </a>
                {/if}
              </div>
              <div class="preview-doc">
                <InvoicePublic invoice={inv} client={c} items={items} />
              </div>
            </div>
          {/if}

          {#if tab === 'build'}
            <!-- Billing client — first, so an unbilled invoice is obviously
                 broken and one tap fixes it. Same flow as the quote builder. -->
            <section class="block link-section">
              <h4>Billing</h4>
              {#if c}
                <div class="link-row">
                  <div class="link-id">
                    <span class="link-avatar" style="background: {colorFor(c.name)}">{initials(c.name)}</span>
                    <div class="link-text">
                      <strong>{c.name}</strong>
                      <span class="dim">{[c.phone && formatPhone(c.phone), c.email, c.address].filter(Boolean).join(' · ') || '—'}</span>
                    </div>
                  </div>
                  <button type="button" class="link-change" onclick={() => clientPickerOpen = true}>Change…</button>
                </div>
              {:else}
                <div class="link-row link-unlinked">
                  <div class="link-id">
                    <span class="link-avatar link-avatar-unlinked"><Icon name="client" size={14} /></span>
                    <div class="link-text">
                      <strong class="link-warn"><i class="pd" data-tone="amber"></i>No client on this invoice</strong>
                      <span class="dim">Pick who this bill goes to — the share link needs a name.</span>
                    </div>
                  </div>
                  <button type="button" class="link-change link-change-primary" onclick={() => clientPickerOpen = true}>Pick a client</button>
                </div>
              {/if}
              {#if clientPickerOpen}
                <div class="client-picker">
                  <!-- iOS keyboard contract for a search field: no capitalised
                       first letter, no autocorrect on a surname, no red
                       underline, no autofill guess, and a Search return key.
                       Same five attributes every other search box in the app
                       carries — a client picker is a search box. -->
                  <input
                    type="text"
                    class="cp-search"
                    placeholder={store.clients.length ? 'Search client name, phone, email…' : 'Customer’s name'}
                    bind:value={clientPickerQuery}
                    onkeydown={(e) => {
                      if (e.key === 'Escape') { clientPickerOpen = false; clientPickerQuery = ''; }
                      // Enter on a name nobody has yet adds them — the same as the button below.
                      else if (e.key === 'Enter' && clientPickerQuery.trim() && clientPickerMatches.length === 0) { e.preventDefault(); createAndLink(); }
                    }}
                    aria-label={store.clients.length ? 'Search clients' : 'Customer’s name'}
                    autocomplete="off"
                    autocorrect="off"
                    autocapitalize="none"
                    spellcheck="false"
                    enterkeyhint="search"
                    use:autofocus
                  />
                  <ul class="cp-list">
                    {#each clientPickerMatches as cand (cand.id)}
                      <li>
                        <button type="button" class="cp-item" onclick={() => linkToClient(cand.id)}>
                          <span class="cp-avatar" style="background: {colorFor(cand.name)}">{initials(cand.name)}</span>
                          <span class="cp-text">
                            <strong>{cand.name || 'Unnamed'}</strong>
                            <span class="dim">{[cand.phone && formatPhone(cand.phone), cand.address].filter(Boolean).join(' · ')}</span>
                          </span>
                        </button>
                      </li>
                    {/each}
                    {#if clientPickerMatches.length === 0}
                      <li class="cp-empty">
                        {#if clientPickerQuery.trim()}
                          <span>Nobody called “{clientPickerQuery.trim()}” yet.</span>
                          <button type="button" class="cp-create" onclick={createAndLink}>
                            <Icon name="plus" size={12} /> Add “{clientPickerQuery.trim()}” and bill them
                          </button>
                        {:else if !store.clients.length}
                          <span>No clients yet — type their name to add them.</span>
                        {:else}
                          <span>Type a name, phone or email.</span>
                        {/if}
                      </li>
                    {/if}
                  </ul>
                  <div class="cp-foot">
                    <button type="button" class="cp-cancel" onclick={() => { clientPickerOpen = false; clientPickerQuery = ''; }}>Cancel</button>
                  </div>
                </div>
              {/if}
            </section>

            <section class="block">
              <h4>Line items <span class="dim">· {realItems.length}</span></h4>
              {#if realItems.length === 0}
                <div class="seed-row">
                  <p class="empty-inline">No lines on this invoice yet{seedRows.length > 0 && (Number(seedRows[0]?.amount) || 0) > 0 ? ' — but the linked work gives us a starting point.' : '.'}</p>
                  {#if seedRows.length > 0 && (Number(seedRows[0]?.amount) || 0) > 0}
                    <button type="button" class="seed-btn" onclick={seedBuildItems}>
                      <Icon name="plus" size={12} /> Use {seedRows.length === 1 ? 'that line' : 'those ' + seedRows.length + ' lines'} as a starting point
                    </button>
                  {/if}
                </div>
              {:else}
                <div class="items-table">
                  <header class="items-row items-head">
                    <span>Description</span>
                    <span class="right">Qty</span>
                    <span class="right">Rate</span>
                    <span class="right">Amount</span>
                    <span></span>
                  </header>
                  {#each realItems as it, i (i)}
                    {@const isDisc = (it.kind || 'item') === 'discount'}
                    <div class="items-row">
                      <span class="il-desc">
                        {#if isDisc}<span class="disc-tag"><i class="pd" data-tone="red"></i>Discount</span>{/if}
                        <InlineEdit value={it.description || ''} onsave={(v) => saveBuildItem(i, 'description', v)} placeholder="Description" />
                        {#if it.unit && !isDisc}<span class="dim">{it.unit}</span>{/if}
                      </span>
                      <!-- Qty / Rate / Amount land on their own column's right
                           edge, so the header row and every value below it read
                           down one rail — the same wrapper the quote builder
                           uses. Bare InlineEdits sat flush LEFT under the
                           right-aligned "Qty" and "Rate" headings, which is the
                           one place the two builders looked like different
                           tools doing the same job. -->
                      <!-- On a phone the count names its unit ("Sq ft 1800"), as on a quote. -->
                      <span class="il-num il-qty" data-q={!it.unit || isWholeJob(it.unit) ? 'Qty' : (u => u.charAt(0).toUpperCase() + u.slice(1))(unitPlural(it.unit))}>
                        <InlineEdit type="number" value={it.qty ?? 1} onsave={(v) => saveBuildItem(i, 'qty', v)} format={(v) => (Number(v) || 1).toLocaleString('en-CA')} />
                      </span>
                      <span class="il-num il-rate">
                        <InlineEdit type="number" value={it.rate ?? 0} onsave={(v) => saveBuildItem(i, 'rate', v)} format={(v) => isDisc && it.percent ? (v || 0) + '%' : moneyExact(v || 0)} />
                      </span>
                      <!-- A discount row prints what it actually takes off, not
                           its stored magnitude: a 10% row carries rate:10 and
                           amount:0, so the old cell read "$10" on a $1,200 bill. -->
                      <span class="il-amt mono num right" class:is-neg={isDisc}>{isDisc ? '−' + moneyCents(discountValueOf(it, buildTotals.gross)) : moneyCents(lineAmountOf(it))}</span>
                      <button class="rm-btn" type="button" onclick={() => removeBuildItem(i)} title="Remove"><Icon name="trash" size={12} /></button>
                    </div>
                  {/each}
                </div>
              {/if}

              <!-- Same three actions as the quote builder. The invoice
                   builder used to offer only "Add blank line", so a discount
                   could exist on an invoice ONLY by arriving from a converted
                   quote — Sam could not take $25 off a bill he raised
                   directly, on a surface that already reads, renders and
                   correctly subtracts discount rows. Both write the identical
                   row shape and both settle through subtotalOf. -->
              <div class="builder-actions">
                <Button variant="ghost" size="sm" onclick={addBuildItem}>
                  {#snippet icon()}<Icon name="plus" size={12} />{/snippet}
                  {#snippet children()}Blank line{/snippet}
                </Button>
                <Button variant="ghost" size="sm" onclick={() => addBuildDiscount(false)}>
                  {#snippet icon()}<Icon name="minus" size={12} />{/snippet}
                  {#snippet children()}$ discount{/snippet}
                </Button>
                <Button variant="ghost" size="sm" onclick={() => addBuildDiscount(true)}>
                  {#snippet icon()}<Icon name="minus" size={12} />{/snippet}
                  {#snippet children()}% discount{/snippet}
                </Button>
              </div>

              <!-- Totals — recomputed from the lines on every save, so the AR
                   list, the hero amount, and the customer link always agree.
                   The ladder is built to ADD UP: gross − discount = net, net +
                   HST = total due, and "total due" is the same invoiceDue()
                   figure the AR list and the Stripe charge use. It used to
                   print a $0 tax line and a pre-tax total on any invoice
                   without a stamped breakdown. -->
              <div class="totals-card">
                <div class="tot-row"><span>Subtotal</span><span class="mono num">{moneyCents(realItems.length ? buildTotals.gross : Number(inv.total) || 0)}</span></div>
                {#if buildTotals.discount > 0}<div class="tot-row tot-discount"><span>Discount</span><span class="mono num">−{moneyCents(buildTotals.discount)}</span></div>{/if}
                {#if includesHst}<div class="tot-row"><span>{hstLabel}</span><span class="mono num">{moneyCents(hstShown)}</span></div>{/if}
                <div class="tot-row tot-grand"><span>Total due</span><span class="mono num">{moneyCents(billed)}</span></div>
                <!-- The ladder ends at what the DOCUMENT says. What has landed
                     against it since is a second, smaller ladder, so the bill
                     and the balance can never be read as the same figure. -->
                {#if amountPaid > 0}
                  <div class="tot-row"><span>Paid to date</span><span class="mono num">−{moneyCents(amountPaid)}</span></div>
                  <div class="tot-row tot-grand"><span>Still owing</span><span class="mono num">{moneyCents(due)}</span></div>
                {/if}
              </div>


              <h4 class="mt">Add a service</h4>
              <!-- WHITE-LABEL: the book is the OPERATOR's (livePriceBook reads
                   their /settings overrides), so the sentence names them, not
                   the house this app was built for. -->
              <p class="dim">Tap a service to add it at your price. Change the amount or price on the line after.</p>
              <div class="catalog">
                {#each serviceBook as svc (svc.key)}
                  <button class="cat-chip" type="button" onclick={() => addBuildFromCatalog(svc)} title={`${svc.label} · ${svc.unit} · ${moneyExact(svc.rate)}`}>
                    <span class="cat-ic"><Icon name={svc.icon} size={13} /></span>
                    <span class="cat-text">
                      <span class="cat-label">{svc.label}</span>
                      <span class="cat-rate mono">{#if svc.priced}{moneyExact(svc.rate)}{:else}<span class="dim">no price yet</span>{/if} <span class="dim">· {svc.unit}</span></span>
                    </span>
                    <span class="cat-plus"><Icon name="plus" size={12} /></span>
                  </button>
                {/each}
              </div>
            </section>

            <section class="block">
              <h4>Service headline</h4>
              <p class="dim">What the customer sees as the job title on their bill.</p>
              <InlineEdit value={inv.service || ''} onsave={saveService} placeholder={`e.g. ${serviceTitleLabel()}`} />
            </section>
          {/if}

          {#if tab === 'overview'}
            {#if credit > 0 && !paid}
              <div class="credit-row">
                <span><i class="pd" data-tone="amber"></i> {c?.name || 'This customer'} has a <b>${credit} referral thank-you</b> owed.</span>
                <Button size="sm" onclick={applyCredit} loading={creditBusy}>
                  {#snippet children()}Take it off this bill{/snippet}
                </Button>
              </div>
            {/if}
            <!-- The brain, money-aware: "e-transfer coming thursday" in their
                 last text becomes a logged payment promise on this invoice. -->
            {#if c && !paid}
              <ThreadIntel clientId={c.id} context="invoice" invoice={inv} />
            {/if}
            <div class="grid-2">
              <section class="block">
                <h4>Details</h4>
                <dl class="kv">
                  <dt>Client</dt>
                  <dd>
                    {#if c}<button class="link" type="button" onclick={() => { const to = c.id; close(); onClient?.(to); }}>{c.name} →</button>
                    {:else}<span class="dim">(unlinked)</span>{/if}
                  </dd>
                  {#if inv.quoteId}
                    <dt>Source</dt>
                    <dd><button class="link" type="button" onclick={() => { const to = inv.quoteId; close(); openQuote(to); }}>Quote #{inv.quoteId} →</button></dd>
                  {/if}
                  <dt>Date</dt>
                  <dd><InlineEdit type="date"   value={inv.date}  onsave={saveDate} format={(v) => v ? dayLabel(v) : '—'} /></dd>
                  <dt>Subtotal</dt>
                  <dd>
                    <InlineEdit type="number" value={inv.total} onsave={saveTotal} format={(v) => moneyExact(v)} />
                    <span class="dim micro">before {taxLabel() || 'tax'}</span>
                  </dd>
                  {#if includesHst && hstShown > 0}
                    <dt>{hstLabel}</dt>
                    <dd class="num"><span class="dim">+ {moneyExact(hstShown)}</span></dd>
                  {/if}
                  <dt>Total</dt>
                  <dd><span class="amount-grand">{moneyExact(billed)}</span>{#if includesHst && hstShown > 0} <span class="dim micro">with {taxLabel() || 'tax'}</span>{/if}</dd>
                  {#if amountPaid > 0}
                    <dt>Paid to date</dt>
                    <dd><span class="amount-grand">−{moneyExact(amountPaid)}</span> <span class="dim micro">{inv.lastPartialAt ? 'by card · ' + relativeDay(inv.lastPartialAt) : 'received against this bill'}</span></dd>
                  {/if}
                  {#if partPaid}
                    <dt>Still owing</dt>
                    <dd><span class="amount-grand">{moneyExact(due)}</span> <span class="dim micro">what every reminder asks for</span></dd>
                  {/if}
                  {#if inv.payMethod}<dt>Method</dt><dd>{payMethodLabel(inv.payMethod)}</dd>{/if}
                  {#if inv.paidAt}<dt>Paid on</dt><dd>{relativeDay(inv.paidAt)}</dd>{/if}
                </dl>
                <h4 class="mt">Notes</h4>
                <p class="note-scope note-scope-public">The customer reads this on their invoice.</p>
                <InlineEdit type="textarea" value={inv.notes} onsave={saveNotes} placeholder="Add a note for the customer" />
                <h4 class="mt">Internal notes</h4>
                <p class="note-scope">Only your team sees this. Never printed, never shared.</p>
                <InlineEdit type="textarea" value={inv.internalNotes} onsave={saveInternalNotes} placeholder="Add a private note" />
              </section>

              <section class="block">
                <h4>Linked work</h4>
                {#if jobsLinked.length === 0}
                  <p class="dim">No jobs linked.</p>
                {:else}
                  <ul class="rows">
                    {#each jobsLinked as j, i (j.id ?? 'j' + i)}
                      <li>
                        <button class="row" type="button" onclick={() => { close(); onJob?.(j.id); }}>
                          <span class="row-date num">{shortDate(j.date)}</span>
                          <span class="row-main">{j.service || 'Job'}</span>
                          <span class="row-amt mono num">{moneyExact(j.total)}</span>
                          <span class="row-go" aria-hidden="true"><Icon name="chevron-right" size={12} /></span>
                        </button>
                      </li>
                    {/each}
                  </ul>
                {/if}

                <h4 class="mt">Contact</h4>
                {#if c?.phone || c?.email}
                  <div class="contact-row">
                    {#if c.phone}<a class="contact" href={'tel:' + c.phone}><Icon name="phone" size={12} /> {formatPhone(c.phone)}</a>{/if}
                    {#if c.email}<a class="contact" href={'mailto:' + c.email}><Icon name="mail" size={12} /> {c.email}</a>{/if}
                  </div>
                {:else}
                  <p class="dim">No contact info.</p>
                {/if}

                <!-- FOUR PEERS, NOT FOUR PRIMARIES. A row of identical cobalt
                     buttons says "all of these are THE action"; they are one
                     question with four answers, and the commit bar already
                     carries this drill's single primary. Same correction the
                     job drill made to the identical row, guard included. -->
                {#if !paid}
                  <h4 class="mt">Mark paid</h4>
                  <p class="dim">However the money actually landed. The commit bar's button is this same write, pre-answered as e-transfer.</p>
                  <div class="action-row">
                    <Button variant="secondary" size="md" loading={busy === 'paid'} disabled={!!busy && busy !== 'paid'} onclick={() => doMarkPaid('cash')}>{#snippet children()}Cash{/snippet}</Button>
                    <Button variant="secondary" size="md" loading={busy === 'paid'} disabled={!!busy && busy !== 'paid'} onclick={() => doMarkPaid('etransfer')}>{#snippet children()}E-transfer{/snippet}</Button>
                    <Button variant="secondary" size="md" loading={busy === 'paid'} disabled={!!busy && busy !== 'paid'} onclick={() => doMarkPaid('cheque')}>{#snippet children()}Cheque{/snippet}</Button>
                    <Button variant="secondary" size="md" loading={busy === 'paid'} disabled={!!busy && busy !== 'paid'} onclick={() => doMarkPaid('card')}>{#snippet children()}Card{/snippet}</Button>
                  </div>
                {/if}

                <!-- Money we owe BACK. The webhook has stamped it on the
                     payment row since the day partial card payments shipped and
                     no surface in the app read it. -->
                {#if refunds.length > 0}
                  <h4 class="mt">Refund owed</h4>
                  <p class="refund-line">
                    <i class="pd" data-tone="red"></i>
                    <span class="amount-grand">{moneyExact(refundTotal)}</span>
                    <span class="prov">{refunds.length === 1 ? 'One payment' : refunds.length + ' payments'} came in over the bill. Send it back before this invoice is closed.</span>
                  </p>
                {/if}

                <!-- Once the business has connected Stripe (Settings → Card
                     payments); before that the button could only fail. -->
                {#if !paid && (invoiceCardLinks(store.settings) || inv.stripeUrl)}
                  <h4 class="mt">Card payment <span class="card-sub">Stripe · per-invoice, your call</span></h4>
                  {#if cardLinkLive}
                    <p class="dim card-on">
                      <i class="pd" data-tone="green"></i> Live — send the secure card link
                      (any card, any country; the invoice marks itself paid when it clears).
                    </p>
                    <div class="action-row">
                      <Button variant="secondary" size="md" onclick={emailCardLink} disabled={!(c?.email || inv.billToEmail)}>
                        {#snippet icon()}<Icon name="mail" size={13} />{/snippet}
                        {#snippet children()}Email card link{/snippet}
                      </Button>
                      <Button variant="secondary" size="md" onclick={copyCardLink}>
                        {#snippet children()}Copy card link{/snippet}
                      </Button>
                    </div>
                  {:else if cardLinkSpent}
                    <!-- A used link cannot be paid twice. Sending it again is
                         how a customer meets a dead Stripe page and calls to
                         ask whether their money went somewhere. -->
                    <p class="prov">Card link used{cardLinkSpentAt ? ' · ' + relativeDay(cardLinkSpentAt) : ''}. It can't be paid again — mint a fresh one for what is still owed.</p>
                    <div class="action-row">
                      <Button variant="secondary" size="md" loading={cardBusy} onclick={newCardLink}>
                        {#snippet icon()}<Icon name="dollar" size={13} />{/snippet}
                        {#snippet children()}New link · {moneyExact(due)}{/snippet}
                      </Button>
                    </div>
                  {:else}
                    <div class="action-row">
                      <Button variant="secondary" size="md" loading={cardBusy} onclick={enableCardPayment}>
                        {#snippet icon()}<Icon name="dollar" size={13} />{/snippet}
                        {#snippet children()}Enable card payment · {moneyExact(due)}{/snippet}
                      </Button>
                    </div>
                    <p class="dim card-hint">Creates a secure Stripe link for exactly this invoice. Nothing changes for e-transfer clients.</p>
                  {/if}
                {/if}
              </section>
            </div>

            <!-- Delete lives at the bottom of the record it deletes, under its
                 own rule — not behind a tab whose other four fifths were
                 duplicates. The overflow menu's Delete lands here. -->
            <section class="block danger-block">
              <h4>Danger</h4>
              {#if confirmDelete}
                <ConfirmInline
                  bind:open={confirmDelete}
                  label="Delete this invoice permanently?"
                  confirmLabel="Delete"
                  onconfirm={doDelete}
                  danger={true}
                />
              {:else}
                <Button variant="danger" size="md" onclick={() => confirmDelete = true}>
                  {#snippet children()}Delete invoice{/snippet}
                </Button>
              {/if}
            </section>
          {/if}

          {#if tab === 'message'}
            {#if c?.phone}
              <SendComposer
                toPhone={c.phone}
                toName={c.name}
                context={{ name: greetClient(c), total: moneyExact(due) }}
                clientId={c.id}
                invoiceId={inv.id}
                initialBody={paid ? receiptBody : smsBody}
                onSent={() => noteSent('text')}
              />
            {:else}
              <!-- Not a dead end: no phone ≠ no way to send. Offer the email
                   path inline, or the client record to fix the missing number. -->
              <div class="empty">
                <!-- The send row above already has Copy link; a second one here
                     read as two different links. -->
                <p>No phone for this customer yet. Copy the {paid ? 'receipt' : 'invoice'} link above and send it any way you like.</p>
                {#if !paid && (c?.email || inv.billToEmail)}
                  <Button variant="ghost" size="md" onclick={emailInvoice}>
                    {#snippet icon()}<Icon name="mail" size={14} />{/snippet}
                    {#snippet children()}Email it{/snippet}
                  </Button>
                {:else if paid && (c?.email || inv.billToEmail)}
                  <Button variant="ghost" size="md" onclick={emailReceipt}>
                    {#snippet icon()}<Icon name="mail" size={14} />{/snippet}
                    {#snippet children()}Email the receipt{/snippet}
                  </Button>
                {:else if c}
                  <Button variant="ghost" size="md" onclick={() => { const to = c.id; close(); onClient?.(to); }}>
                    {#snippet children()}Add their phone or email{/snippet}
                  </Button>
                {/if}
              </div>
            {/if}
          {/if}

          {#if tab === 'activity'}
            <!-- The trail's headline — counts only, tone in the dot. Says up
                 front how much of this invoice's story is provable. -->
            {#if trail.length > 0}
              <p class="trail-sum">
                <span class="nw">{trailStats.total} event{trailStats.total === 1 ? '' : 's'}</span>
                {#if trailStats.moneyRows > 0}
                  <span class="nw">{trailStats.moneyRows} moved money</span>
                {/if}
                {#if trailStats.gaps > 0}
                  <span class="nw trail-gaps"><i class="pd" data-tone="amber"></i>{trailStats.gaps} hole{trailStats.gaps === 1 ? '' : 's'} in the record</span>
                {/if}
              </p>
            {/if}
            <ActivityFeed events={trail} emptyLabel="Nothing stamped yet — issuing, sending, chasing and getting paid all land here." />
          {/if}
        {/snippet}
      </DrillShell>
    {/if}
  {/snippet}

</Modal>

<CashCollectorPicker
  bind:open={ccpOpen}
  amount={due}
  clientName={c?.name || inv?.billToName || ''}
  suggested={ccpSuggested}
  onpick={onCashCollected}
  oncancel={() => { pendingPayMethod = null; }}
/>

<style>
  /* ── Editorial sections ──────────────────────────────────────────────
     `.block` and `.grid-2` are DrillShell's now (`:global(.dshell .block)`,
     `:global(.dshell .grid-2)`): every surface inside a drill is one page in
     one family, so the band grammar is spelled once and this drill's near-copy
     is gone. What stays here are this drill's own variants, and they qualify
     on `.block` so they outrank the shared rule rather than tying with it. */
  .card-sub { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); text-transform: none; letter-spacing: 0.01em; margin-left: 8px; }
  .card-on { display: inline-flex; align-items: center; gap: 8px; color: var(--ink-2); }
  .card-hint { margin-top: 4px; }

  /* The quick-facts rail is DrillShell's now (`facts` prop) — this drill was
     the only one hand-rolling a near-copy, so its cell widths, label size and
     truncation drifted from the other four. Its local styles went with it. */

  /* ── One dot vocabulary. Tone is a 6px dot — never a filled capsule. ── */
  .pd {
    display: inline-block; flex: none;
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-3);
  }
  .pd[data-tone="green"]  { background: var(--green); }
  .pd[data-tone="red"]    { background: var(--negative); }
  .pd[data-tone="amber"]  { background: var(--amber); }
  .pd[data-tone="cobalt"] { background: var(--cwc-cobalt-2); }
  .comms-actions { display: contents; }
  .credit-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 10px 12px; margin-bottom: var(--s-3); border: 1px solid var(--line-2); border-radius: var(--r-md); background: var(--bg-1); font-size: var(--t-sm); color: var(--ink-1); }
  .credit-row b { color: var(--ink-0); font-weight: 600; }
  .sheet-comms :global(.btn) { width: 100%; justify-content: center; }
  /* The send routes as a body row — phones only (the block that renders it
     is gated on the same sheet signal). Open, hairline-ruled, no fill. */
  /* Two equal columns of house buttons: four send routes wrapped into a
     ragged 3 + 1 with two different button weights. */
  .sheet-comms {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: stretch;
    gap: var(--s-2);
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  .sheet-comms :global(button) { min-height: 44px; }

  /* The trail's headline (.trail-sum / .trail-gaps) lives in DrillShell —
     three drills render that line, so it is spelled once. */
  .nw { white-space: nowrap; }

  .preview-wrap { display: flex; flex-direction: column; gap: var(--s-3); }
  /* The document's own lane. On desktop it is a plain block that the doc
     centres itself inside (`.doc` carries max-width + margin-inline:auto), so
     this wrapper changes nothing; on a phone it becomes the one legitimate
     sideways scroller in the app — see the phone block. */
  .preview-doc { min-width: 0; }
  /* CARBON: flat hairline rule under the eyebrow — no glass fill, no dashed
     accent box. Matches the quote drill's preview header exactly. */
  .preview-eyebrow {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    padding: 4px 2px 8px;
    border-bottom: 1px solid var(--line);
  }
  .pe-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-xs);
    color: var(--ink-3);
    text-transform: none;
    letter-spacing: 0.01em;
    font-weight: 600;
    white-space: nowrap;
  }
  .pe-link {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    text-decoration: none;
    padding: 4px 8px;
    border-radius: var(--r-sm);
    white-space: nowrap;
    transition: all var(--d-fast) var(--ease-out);
  }
  .pe-link:hover { color: var(--ink-0); background: var(--bg-3); }
  /* Where a note ends up, said before the field rather than after the mistake.
     Muted ink, no capsule, no colour — it is a caption, not an alert; the two
     fields differ by one word each and that word is the whole contract. */
  .note-scope {
    margin: 0 0 var(--s-2);
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
  }
  .note-scope-public { color: var(--ink-2); }
  .dim { color: var(--ink-3); font-size: var(--t-sm); }
  .micro { font-size: var(--t-xs); font-style: normal; margin-left: 6px; opacity: 0.8; white-space: nowrap; }
  .amount-grand { font-weight: 600; color: var(--ink-0); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .link { appearance: none; background: transparent; border: none; color: var(--cwc-cobalt-2); cursor: pointer; font: inherit; padding: 0; }
  .link:hover { color: var(--accent); text-decoration: underline; }

  /* ONE pill vocabulary — flat, hairline-edged, sentence case. Tone lives in
     the leading dot so the hero money is the only loud thing in the header. */
  .pill {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--t-label); font-weight: 600; text-transform: none; letter-spacing: 0.01em;
    padding: 3px 0; border-radius: 0;
    color: var(--ink-1); background: transparent; border: 1px solid var(--line-2);
    white-space: nowrap; /* "Paid · cash · Duk collected" is one atomic unit */
    /* Money inside a pill ("Paid $412.50 of $825.00") still reads down a
       rail — figures never reflow between two states of the same fact. */
    font-variant-numeric: tabular-nums;
  }

  /* Provenance — where a fact came from and when, at the quietest ink. Never
     a colour: a spent card link is history, not an error. */
  .prov { margin: 0; font-size: var(--t-label); font-weight: 500; color: var(--ink-3); line-height: 1.5; }
  .refund-line {
    margin: 0;
    display: flex; align-items: baseline; flex-wrap: wrap; gap: 8px;
    font-size: var(--t-sm);
  }
  .refund-line .prov { flex: 1 1 220px; min-width: 0; }
  /* The destructive rule sits at the foot of the record it destroys, ruled
     off from it — not behind a tab, and never beside an ordinary action. */
  .block.danger-block { border-top: 1px solid var(--line-2); margin-top: var(--s-4); }

  /* ── KV ledger rows — label left ink-3, value right ink-0 tabular, one
     hairline between pairs. The details tab reads like a statement. ── */
  .kv { display: grid; grid-template-columns: minmax(78px, auto) minmax(0, 1fr); column-gap: 0; row-gap: 0; margin: 0; }
  /* One hairline per row: label and value stretch to one height so the rule
     under "Date" and the rule under its value are the same line. */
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
     first) · trailing number + reserved 20px action slot. Hairlines only. ── */
  .rows { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .rows li + li > .row { border-top: 1px solid var(--line); }
  .row {
    appearance: none; width: 100%;
    background: transparent;
    border: none; border-radius: 0;
    color: inherit; text-align: left; cursor: pointer;
    display: grid; grid-template-columns: 92px minmax(0, 1fr) auto 20px; gap: var(--s-3);
    align-items: center; min-height: 44px; padding: 6px; font: inherit;
    transition: background var(--d-fast) var(--ease-out);
  }
  .row:hover { background: var(--fill-hover); }
  .row:hover .row-go { opacity: 1; }
  .row-date { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row-main { font-size: var(--t-sm); color: var(--ink-1); font-weight: 500; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .row-amt  { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); font-variant-numeric: tabular-nums; white-space: nowrap; text-align: right; }
  /* Reserved slot — always present so nothing reflows when it lights up. */
  .row-go {
    display: inline-flex; align-items: center; justify-content: flex-end;
    color: var(--ink-3); opacity: 0;
    transition: opacity var(--d-fast) var(--ease-out);
  }

  .contact-row { display: flex; gap: var(--s-2); flex-wrap: wrap; }
  .contact {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 6px 12px; border-radius: var(--r-pill);
    background: transparent; border: 1px solid var(--line-2);
    color: var(--ink-1); text-decoration: none;
    font-size: var(--t-xs); font-weight: 600;
    /* Long emails clip on ONE line inside the chip instead of wrapping or
       pushing past the sheet — contact chips are atomic units. */
    min-width: 0; max-width: 100%; overflow: hidden; white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .contact:hover { color: var(--ink-0); background: var(--bg-3); }

  .action-row { display: flex; gap: var(--s-2); flex-wrap: wrap; }
  .empty {
    padding: var(--s-7); text-align: center; color: var(--ink-3);
    display: flex; flex-direction: column; align-items: center; gap: var(--s-3);
  }
  .empty p { margin: 0; }

  /* ───────── Build tab — mirrors the quote builder's vocabulary ───────── */
  .block.link-section { gap: var(--s-2); }
  /* Billing identity — a true floating object (it owns the picker), so it
     keeps a card. Flat panel fill + hairline; "unbilled" is an amber DOT on
     the sentence, not an amber wash across the row. */
  .link-row {
    display: flex; align-items: center; gap: var(--s-3);
    padding: 12px var(--s-4); border-radius: var(--r-xl);
    border: 1px solid var(--line); background: var(--panel-fill);
  }
  .link-id { display: flex; align-items: center; gap: var(--s-3); flex: 1; min-width: 0; }
  .link-avatar {
    width: 32px; height: 32px; border-radius: 50%;
    color: white; font-weight: 600; font-size: var(--t-label);
    display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
  }
  .link-avatar-unlinked { background: var(--bg-3); color: var(--ink-3); border: 1px solid var(--line-2); }
  .link-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
  .link-text strong { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .link-warn { display: inline-flex; align-items: center; gap: 7px; }
  .link-text .dim { font-size: var(--t-label); font-style: normal; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .link-change {
    appearance: none; background: transparent;
    border: 1px solid var(--line-2); color: var(--ink-1);
    padding: 6px 12px; border-radius: var(--r-md);
    font: inherit; font-size: var(--t-label); font-weight: 600; cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out); flex-shrink: 0;
  }
  .link-change:hover { background: var(--bg-3); color: var(--ink-0); }
  /* CARBON: the fix-it CTA is cobalt — the amber tint on the row already
     says "broken"; the button says "act". One accent, period. */
  /* AA UNDER A WHITE LABEL. --accent is the edge/text cobalt; only
     --accent-solid (#2563eb, 5.17:1) passes AA behind white type, and its
     hover is a token too — a brightness() filter is a lighter fill nobody
     measured, on the one button that says "act". */
  .link-change.link-change-primary { background: var(--accent-solid); color: white; border-color: var(--accent-solid); }
  .link-change.link-change-primary:hover { background: var(--accent-solid-hover); border-color: var(--accent-solid-hover); color: white; }

  .client-picker {
    margin-top: var(--s-2); padding: var(--s-3);
    border: 1px solid var(--line-2); border-radius: var(--r-md);
    background: var(--bg-1);
    display: flex; flex-direction: column; gap: var(--s-2);
  }
  .cp-search {
    appearance: none; background: var(--bg-2);
    border: 1px solid var(--line-2); color: var(--ink-0);
    padding: 10px 12px; border-radius: var(--r-sm);
    font: inherit; font-size: var(--t-sm); outline: none;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .cp-search:focus { border-color: var(--accent); }
  .cp-list {
    list-style: none; padding: 0; margin: 0;
    max-height: 280px; overflow-y: auto;
    display: flex; flex-direction: column; gap: 2px;
  }
  .cp-item {
    width: 100%; appearance: none; background: transparent;
    border: 1px solid transparent; color: inherit; text-align: left; cursor: pointer;
    padding: 8px 10px; border-radius: var(--r-sm);
    display: flex; align-items: center; gap: var(--s-3);
    transition: all var(--d-fast) var(--ease-out);
  }
  .cp-item:hover { background: var(--bg-3); border-color: var(--line-2); }
  .cp-avatar {
    width: 28px; height: 28px; border-radius: 50%;
    color: white; font-weight: 600; font-size: var(--t-xs);
    display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
  }
  .cp-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
  .cp-text strong { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .cp-text .dim { font-size: var(--t-label); font-style: normal; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cp-empty {
    padding: var(--s-3); text-align: center; color: var(--ink-3); font-size: var(--t-sm);
    display: flex; flex-direction: column; gap: var(--s-2); align-items: center;
  }
  .cp-create {
    appearance: none;
    background: var(--accent-solid);
    border: 1px solid var(--accent-solid); color: white;
    padding: 8px 14px; border-radius: var(--r-md);
    font: inherit; font-size: var(--t-label); font-weight: 600; cursor: pointer;
    display: inline-flex; align-items: center; gap: 6px;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .cp-create:hover { background: var(--accent-solid-hover); border-color: var(--accent-solid-hover); }
  .cp-foot { display: flex; justify-content: flex-end; }
  .cp-cancel {
    appearance: none; background: transparent;
    border: 1px solid var(--line); color: var(--ink-2);
    padding: 6px 14px; border-radius: var(--r-md);
    font: inherit; font-size: var(--t-label); font-weight: 600; cursor: pointer;
  }
  .cp-cancel:hover { background: var(--fill-hover); color: var(--ink-0); }

  /* ───────── Add a service ─────────
     A LIST, below the lines it adds to. It used to sit ABOVE the line items
     as a grid of bordered cards — on a phone, ten boxed tiles to scroll past
     before seeing what was already on the document. Now the document's own
     lines lead, and the price book follows as one hairline list: the icon,
     the service, its saved rate, and the plus that adds it. */
  .catalog {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
    column-gap: var(--s-5);
    margin-top: var(--s-1);
  }
  .cat-chip {
    appearance: none;
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--line);
    border-radius: 0;
    color: inherit;
    text-align: left;
    cursor: pointer;
    padding: 9px 2px;
    min-height: 48px;
    display: grid;
    grid-template-columns: 22px minmax(0, 1fr) 20px;
    gap: 10px;
    align-items: center;
    transition: background-color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) { .cat-chip:hover { background: var(--fill-hover); } }
  .cat-chip:active { background: var(--fill-hover); }
  .cat-ic { width: 22px; height: 22px; color: var(--ink-3); display: flex; align-items: center; justify-content: center; }
  .cat-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .cat-label { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* Geist with tabular figures, not mono: "$5 · per window" is a phrase. */
  .cat-rate { font-family: var(--font-sans, inherit); font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .cat-plus { color: var(--accent); display: flex; justify-content: center; }
  .cat-chip:hover .cat-plus { color: var(--ink-0); }

  /* ── Line items read as a ledger: hairline rules only, right-aligned
     tabular figures, no per-row card border or fill. ── */
  /* Qty / Rate / Amount all land on their own column's right edge, so the
     header row and every value below it read down one rail. Verbatim from the
     quote builder — the two tables are one component in two files. */
  .il-num { display: flex; justify-content: flex-end; align-items: center; min-width: 0; }
  .il-amt { min-width: 0; }
  .items-table { display: flex; flex-direction: column; }
  .items-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 60px 100px 110px 28px;
    gap: var(--s-3); align-items: center;
    padding: 8px 6px; border-radius: 0;
    background: transparent; border: none; border-top: 1px solid var(--line);
    min-height: 44px;
    font-size: var(--t-sm);
  }
  .items-head { color: var(--ink-3); font-size: var(--t-label); font-weight: 600; text-transform: none; letter-spacing: 0.01em; background: transparent; border: none; padding: 4px 6px; min-height: 0; }
  .il-desc { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
  .rm-btn {
    appearance: none; background: transparent; border: none; color: var(--ink-3); cursor: pointer;
    width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center;
    border-radius: 4px; transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .rm-btn:hover { color: var(--negative); background: var(--bg-3); }
  .right { text-align: right; }
  /* A discount line is marked by a dot + word, not a red wash across the row
     — same vocabulary as the quote builder. */
  .disc-tag {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--t-xs); font-weight: 600; color: var(--ink-2);
    background: transparent; border: none;
    padding: 1px 0; border-radius: 0;
    letter-spacing: 0.01em; white-space: nowrap; flex-shrink: 0;
  }
  /* A discount is a decision, not an alarm: the figure stays ink and the
     red lives in the row's own dot (.disc-tag). Same rule as the quote
     builder, which stopped colouring these first. */
  .num.is-neg { color: var(--ink-1); }

  .builder-actions { display: flex; gap: 2px 4px; flex-wrap: wrap; margin-top: var(--s-1, 4px); }
  /* Totals — the ledger proves its own sum. Open rules, right rail, no card. */
  .totals-card {
    margin-top: var(--s-4);
    padding: var(--s-3) 6px 0;
    border: none; border-top: 1px solid var(--line-2); border-radius: 0;
    background: transparent;
    display: flex; flex-direction: column; gap: 6px;
    align-self: flex-end; width: 100%; max-width: 320px; margin-left: auto;
  }
  .tot-row { display: flex; justify-content: space-between; font-size: var(--t-sm); color: var(--ink-3); gap: var(--s-5); }
  .tot-row > span { white-space: nowrap; } /* money + label are atomic units */
  .tot-row > span:last-child { color: var(--ink-1); font-variant-numeric: tabular-nums; }
  .tot-row.tot-grand {
    padding-top: var(--s-2); border-top: 1px solid var(--line); margin-top: 4px;
    font-size: var(--t-md); font-weight: 600; color: var(--ink-2);
  }
  .tot-row.tot-grand span:last-child { color: var(--ink-0); }
  .tot-row.tot-discount > span:last-child { color: var(--ink-1); }

  .seed-row { display: flex; flex-direction: column; gap: var(--s-2); align-items: flex-start; }
  .empty-inline { color: var(--ink-3); font-size: var(--t-sm); }
  .seed-btn {
    appearance: none;
    background: var(--accent-solid);
    border: 1px solid var(--accent-solid); color: white;
    padding: 9px 16px; border-radius: var(--r-md);
    font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer;
    display: inline-flex; align-items: center; gap: 6px;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .seed-btn:hover { background: var(--accent-solid-hover); border-color: var(--accent-solid-hover); }

  @media (max-width: 720px) {
    /* The two-up collapse is DrillShell's too — same rule, one place. */
    .catalog { grid-template-columns: 1fr; }
    /* Stacked KV — a value right-aligned under its own label reads as a
       typo, so pairs return to the left edge on the narrow sheet. */
    /* A ledger at every width, as on the job sheet: label left, value
       right, one hairline a row. Stacked, Date / Subtotal / HST / Total were
       four tall cards with the money hugging the left edge. */
    .kv { grid-template-columns: auto minmax(0, 1fr); }
    /* Line-item rows on phones — desc across row 1, then qty · rate ·
       amount as three real columns on row 2 with the delete button spanning
       both rows at the right. (They used to be placed in ONE cell — three
       grid children explicitly assigned to column 1 / row 2 — so qty, rate
       and the amount painted on top of each other on every phone. Verbatim
       from the quote builder; the two tables are one component in two
       files and they must collapse the same way.)
       Remove button gets a 44px thumb target; the editable qty/rate cells
       get readable type instead of 11px squint-text. */
    .items-row {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) 44px;
      grid-template-rows: auto auto;
      gap: 4px 8px;
      padding: 10px 12px;
    }
    .rm-btn { width: 44px; height: 44px; }
    .items-row > .il-desc { grid-column: 1 / 4; grid-row: 1; }
    .items-row > .il-qty  { grid-column: 1; grid-row: 2; justify-content: flex-start; }
    .items-row > .il-rate { grid-column: 2; grid-row: 2; justify-content: flex-start; }
    .items-row > .il-amt  { grid-column: 3; grid-row: 2; }
    .items-row > .rm-btn  { grid-column: 4; grid-row: 1 / -1; align-self: center; }
    /* The header row is hidden on a phone, so each numeric cell names
       itself. Amount needs no label — it's the money on the right rail. */
    .il-qty::before,
    .il-rate::before {
      content: attr(data-q);
      flex: none;
      margin-right: 6px;
      font-size: var(--t-label); font-weight: 600; color: var(--ink-3);
      letter-spacing: 0.01em;
    }
    .il-rate::before { content: 'Rate'; }
    .items-head { display: none; }
    .totals-card { max-width: none; margin-left: 0; align-self: stretch; }

    /* Preview — the public invoice doc can be wider than a phone; contain
       it in its own momentum scroller instead of letting it drag the whole
       sheet sideways. The eyebrow (and its "open live link") stays put — only
       the document travels, under the app's standard right-edge fade so the
       sideways scroll is visible rather than discovered. */
    .preview-doc {
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-x: contain;
      mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
      -webkit-mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
    }
    .preview-eyebrow { flex-wrap: wrap; }
    .pe-link { min-height: 44px; padding: 6px 10px; }

    /* Touch floors — every tap target in the drill reaches ~44px. */
    .link-change { min-height: 44px; padding: 10px 16px; }
    .cp-search { min-height: 44px; font-size: var(--t-md); } /* 16px stops iOS focus-zoom */
    .cp-item { min-height: 48px; }
    .cp-create, .cp-cancel { min-height: 44px; }
    .contact { min-height: 44px; padding: 10px 14px; }
    /* The chevron is a hover accelerator — on touch the whole row is the
       target, so the slot collapses instead of eating the amount's rail. */
    .row { min-height: 44px; grid-template-columns: 78px minmax(0, 1fr) auto; padding: 6px 4px; }
    .row-go { display: none; }
  }

  /* Sub-tweak (page-local, not a system breakpoint): on the narrowest phones
     the three row-2 tracks stop being equal. Qty is a single digit; rate and
     amount are money and lose their last character first, so qty gives its
     share to them. Same rule in the quote builder. */
  @media (max-width: 480px) {
    .items-row {
      /* Equal thirds: a count booked by the square foot is four digits. */
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) 44px;
      column-gap: 6px;
      padding: 10px 8px;
    }
  }

</style>
