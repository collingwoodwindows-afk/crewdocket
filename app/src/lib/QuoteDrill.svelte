<script>
  import { store, updateQuote, setQuoteStatus, deleteQuote, restoreQuote, patchData, mintQuoteShare, mintInvoiceShare, convertLeadToClient, createQuote, createClient, shareIdForQuote, isAdminView, discardEmptyQuote } from './store.svelte.js';
  import { isEmptyDraft } from './quoteDraft.js';
  import { openQuote } from './drills.svelte.js';
  import QuickScheduleModal from './QuickScheduleModal.svelte';
  // Reads the same quotes the legacy app writes (cwc/quotes doc). Updates are
  // routed through updateQuote() which writes back to cwc/quotes so legacy
  // and v2 stay in sync.
  import { money, moneyExact, moneyCents, inDays, relativeDay, todayISO, isoOffsetDays, colorFor, initials, daysSince,
           lineAmountOf, discountValueOf, invoiceTotals, dayLabel, greetName, greetClient } from './format.js';
  import { documentHstRate } from './pay.js';
  import { gmailCompose, EMAIL_TEMPLATES } from './emailTemplates.js';
  // Identity seam (lib/business.js, a leaf module — cycle-safe): resolves the
  // owner's saved trading name, falling back to today's compiled literal, so
  // the quote SMS reads byte-identical for the current business and correctly
  // for the next operator.
  import { businessName, taxLabel } from './business.js';
  import { formatPhone, phoneMatches, threadForPhone, inAppTexting } from './comms.svelte.js';
  // CONSENT, BEFORE THE TAP. consent.js is the one reader of the STOP state
  // (thread flag + record flag reconciled); the in-app composer already
  // refuses a blocked number, and the native sms: route — which leaves the
  // app and can no longer be stopped — must refuse it too.
  import { consentOf, consentSentence } from './consent.js';
  import ThreadIntel from './ThreadIntel.svelte';
  import Modal, { isSheetViewport, watchSheetViewport } from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import { wantsItLine } from './acceptTiming.js';
  import AiQuoteDraft from './AiQuoteDraft.svelte';
  import QuoteTemplates from './QuoteTemplates.svelte';
  import { applyTemplate } from './quoteTemplates.js';
  import { draftItems, leadSeed } from './aiDraft.js';
  import { autofocus } from './actions.js';
  import { isWholeJob, unitPlural } from './unitPrice.js';
  import DrillShell from './DrillShell.svelte';
  import InlineEdit from './InlineEdit.svelte';
  import ConfirmInline from './ConfirmInline.svelte';
  import ActivityFeed from './ActivityFeed.svelte';
  // THE AUDIT TRAIL. audit.js is a read layer over the stamps this quote
  // already carries; it writes nothing. See the `trail` derived below.
  import { auditForQuote, sortEvents, summarize } from './audit.js';
  import SendComposer from './SendComposer.svelte';
  // The tier/optional-add-on engine lives in QuotePublic's module script —
  // ONE rule shared by this builder and the customer's page, so the two can
  // never price a selection differently. See the contract comment there.
  import QuotePublic, {
    QUOTE_TIERS, tierLabel, quoteTierKeys, activeTierOf,
    menuRateOf, menuAmountOf, isOptionLine, isTierLine,
    activeQuoteItems, applyQuoteSelection, computeQuoteTotals
  } from './QuotePublic.svelte';
  import { appOrigin, shareLink } from './env.js';
  import { toast } from './toast.svelte.js';
  import { saveSetting } from './settings.svelte.js';
  // ONE failure voice: the action in the operator's words, then the reason in
  // plain English. Raw exception text never reaches a toast.
  import { actionFailed } from './firestore.js';
  import { tidyName } from './names.js';
  // Bundle links: mint, share sheet on touch, clipboard on desktop, an
  // on-screen Copy action when the clipboard refuses. Never window.prompt.
  import { copyBundleLink, copyText, sendLink, canSendLink } from './share.js';

  let { quoteId = $bindable(null), onClient = null } = $props();

  const open = $derived(quoteId !== null);

  // The business's own trade's "What's included" list — the example under an
  // empty bullet box, and one tap to start from it. It was a pressure-washing
  // example on every business ("Hot water pressure wash…" on a lawn quote).
  // Loaded when a quote opens: the kits are every trade's copy, too heavy
  // for this chunk to carry up front. The list is DERIVED from the trade, not
  // read once: a quote opened before the business's settings had loaded (a
  // cold start, a link from a notification) read the default trade and kept
  // it — window-cleaning bullets on a lawn care quote for the whole session.
  let kitsMod = $state(null);
  $effect(() => {
    if (!open || kitsMod) return;
    import('./starterKits.js').then((m) => { kitsMod = m; }).catch(() => {});
  });
  const tradeScope = $derived(kitsMod ? [...(kitsMod.starterKit(tradeKey())?.scope?.bullets || [])] : []);
  // The service list under the lines: open on an empty quote, a tap away after.
  let catalogOpen = $state(false);
  const bulletsExample = $derived(tradeScope.length
    ? tradeScope.slice(0, 3).map((b) => '• ' + b).join('\n')
    : '• What the job covers\n• What you bring and set up\n• How you leave the place');
  const q    = $derived(quoteId !== null ? store.quotes.find(x => x.id === quoteId) : null);

  // Service catalog — shared with the invoice builder (lib/catalog.js).
  import { livePriceBook } from './catalog.js';
  import { serviceTitleLabel, jobNoun, tradeKey } from './trades.js';

  // Quotes may reference a client or a lead, depending on legacy data
  const c = $derived(q ? store.clients.find(x => x.id === q.clientId) : null);
  const l = $derived(q && !c ? store.leads.find(x => x.id === q.leadId) : null);
  const contactName  = $derived(c?.name || l?.name || q?.contactName || '');
  const contactPhone = $derived(c?.phone || l?.phone || q?.contactPhone || '');
  const contactEmail = $derived(c?.email || l?.email || q?.contactEmail || '');
  // The one consent verdict this drill reads, the same rule the composer and
  // the conversation pane read. A quote is a sales text: an opted-out number
  // is a refusal, not a warning.
  const consent    = $derived(contactPhone ? consentOf(threadForPhone(contactPhone), c || l) : null);
  const smsBlocked = $derived(consent?.blocked === true);
  // A ready draft's primary button texts the quote; the comms row then
  // doesn't offer the same "Text now" a second time.
  const primaryTexts = $derived(currentStage === 'draft' && items.length > 0 && Number(total) > 0 && !!contactPhone && !smsBlocked);

  const STAGES = [
    { k: 'draft',    label: 'Draft',    tone: 'indigo' },
    { k: 'sent',     label: 'Sent',     tone: 'violet' },
    { k: 'viewed',   label: 'Viewed',   tone: 'amber' },
    { k: 'accepted', label: 'Accepted', tone: 'green' },
    { k: 'declined', label: 'Declined', tone: 'red' },
    { k: 'expired',  label: 'Expired',  tone: 'amber' }
  ];

  // ─── Line-item money — ONE rule, shared with everything downstream ─────
  // Items live on the quote doc as { description, qty, rate, amount, kind },
  // where kind is 'item' | 'discount' and a discount carries a POSITIVE
  // magnitude (a "$25 off" row is literally rate:25, amount:25).
  //
  // This block used to hand-roll all four steps, and its `lineAmount` was
  // subtly different from format.lineAmountOf in two ways that both read $0
  // for real money:
  //
  //   • It never looked at `price`. Legacy quote rows — and every row
  //     store.denormalizeQuote writes back into `lines` — are priced in
  //     `price`, not `rate`, so a legacy proposal totalled ZERO here while
  //     the customer's share document (built from subtotalOf) showed the
  //     real figure. The hero said $0, the SMS quoted $0, and Convert to
  //     invoice stamped a $0 invoice.
  //   • `Number.isFinite(Number(it.amount))` accepts a stamped 0 and returns
  //     it, where the canonical rule deliberately falls through to qty × rate
  //     — the catalog and percent-discount paths write `amount: 0` with the
  //     real value in `rate`, and the share doc bills them at qty × rate.
  //
  // subtotalBreakdown is the single implementation (format.js), the same one
  // store.denormalizeQuote uses to stamp subtotal/hst/grand and the same one
  // the invoice builder sums with. Percent discounts resolve against the
  // NON-discount gross, so two stacked percentages each bite the same base
  // instead of compounding.
  const items = $derived(Array.isArray(q?.items) ? q.items : []);
  // ─── Tiers + optional add-ons ──────────────────────────────────────────
  // Lines may carry tier ('good'|'better'|'best') or optional/selected flags
  // with their menu price in optRate — see QuotePublic's module script for
  // the full data contract. `currentTier` is the package the customer's page
  // opens on; totals below are for THAT configuration, which is also exactly
  // what store.denormalizeQuote stamps (inactive lines persist at rate 0).
  const tierKeys    = $derived(quoteTierKeys(items));
  const hasTiers    = $derived(tierKeys.length > 0);
  const currentTier = $derived(activeTierOf(q, items));
  const optionCount = $derived(items.filter(isOptionLine).length);
  // computeQuoteTotals (shared with QuotePublic) reads the PERSISTED
  // selection and re-derives flagged rows from their menu price, so even a
  // doc written without the derivation rule totals correctly here.
  const totals        = $derived(computeQuoteTotals(q, items, {}));
  const grossSubtotal = $derived(totals.gross);
  const discountAmt   = $derived(totals.discount);
  const subtotal      = $derived(totals.subtotal);
  // documentHstRate is the one rate resolver: the quote's own stamped rate
  // when usable, else the compiled 13%. The `typeof x === 'number'` test this
  // replaced accepted NaN (typeof NaN is 'number') and rendered "HST $NaN".
  const hstRate     = $derived(documentHstRate(q));
  const includesHst = $derived(q?.includeHst !== false);
  // Rounded through invoiceTotals — the same WRITE-side helper that stamps
  // these fields — so the ladder printed here adds up to the cent and matches
  // what convertToInvoice will put on the invoice. The old unrounded
  // `subtotal * hstRate` could show a total a cent off its own parts.
  const computed = $derived(invoiceTotals(subtotal, includesHst, hstRate));
  const hst   = $derived(computed.hst);
  const total = $derived(q?.totalOverride != null ? Number(q.totalOverride) : computed.grand);
  // The tax line names the rate this DOCUMENT was issued at. (0.13 × 100 is
  // 13.000000000000002 in IEEE-754, so round before printing.)
  const hstLabel = $derived(taxLabel() + ' (' + (Math.round(hstRate * 100000) / 1000) + '%)');

  // Deposit ladder — surfaces the upfront amount + completion balance under
  // the grand total. When a pct is stamped the dollars derive from the LIVE
  // total (a package change moves the total, and a stamped dollar figure
  // computed for the old configuration would quietly contradict it — same
  // pct-first rule as QuotePublic, so both surfaces always agree). Quotes
  // with only stamped dollars keep them.
  const depositPct  = $derived(Number(q?.depositPct) || 0);
  const depositAmt  = $derived(depositPct > 0
    ? Math.round((Number(total) || 0) * depositPct) / 100
    : Number(q?.deposit) || 0);
  const balanceAmt  = $derived(depositAmt > 0
    ? Math.round(((Number(total) || 0) - depositAmt) * 100) / 100
    : Number(q?.balance) || 0);

  // An undated quote is good for 30 days from issue on the customer's copy
  // (QuotePublic expiryDate); the owner sees the same date.
  const impliedExpiry = $derived.by(() => {
    const issue = String(q?.date || '').slice(0, 10);
    const d = new Date(issue + 'T12:00:00');
    if (!issue || isNaN(d.getTime())) return '';
    d.setDate(d.getDate() + 30);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  });

  let tab = $state('preview');
  let busy = $state(null);
  let confirmDelete = $state(false);

  // ─── Client linker (Build tab) ───
  // Quotes created via "New quote" don't carry a clientId — this is how Sam
  // (or the dispatch assistant) attaches one after the fact. Without this,
  // accepted quotes were floating with no relationship to a client record,
  // breaking ClientDrill rollups and bundle-share generation.
  let clientPickerOpen = $state(false);
  let clientPickerQuery = $state('');

  // A quote that has nothing on it yet opens where the work is: the Build tab,
  // with the client picker already open when nobody is attached. Decided once
  // per quote, so it never yanks someone off the tab they chose.
  let openedFor = null;
  $effect(() => {
    const id = q?.id;
    if (id == null || id === openedFor) return;
    openedFor = id;
    // …and so does a draft still at $0 — a line waiting for its price is
    // work, and the preview of a $0 quote is nothing to look at.
    if (items.length === 0 || (currentStage === 'draft' && !(Number(total) > 0))) {
      tab = 'items';
      if (!c && !l) clientPickerOpen = true;
    }
  });
  const clientPickerMatches = $derived.by(() => {
    const term = clientPickerQuery.trim().toLowerCase();
    const list = (store.clients || []).filter(x => x && x.type !== 'lead');
    if (!term) return list.slice(0, 25);
    return list.filter(x => {
      const hay = [x.name, x.email, x.address].filter(Boolean).join(' ').toLowerCase();
      // Format-agnostic phone match — "(705) 555-0331" hits "7055550331".
      return hay.includes(term) || phoneMatches(x.phone, term);
    }).slice(0, 25);
  });
  async function linkToClient(clientId) {
    if (!q) return;
    try {
      const cl = store.clients.find(x => x.id === clientId);
      if (!cl) { toast.error('Client not found'); return; }
      await updateQuote(quoteId, {
        clientId,
        leadId: null,
        clientName:    cl.name    || '',
        clientPhone:   cl.phone   || '',
        clientEmail:   cl.email   || '',
        clientAddress: cl.address || '',
        contactName:    q.contactName    || cl.name    || '',
        contactPhone:   q.contactPhone   || cl.phone   || '',
        contactEmail:   q.contactEmail   || cl.email   || '',
        contactAddress: q.contactAddress || cl.address || ''
      });
      clientPickerOpen = false;
      clientPickerQuery = '';
      toast.success('Linked to ' + (cl.name || 'client'));
      // They pressed Book on a quote with nobody on it — picking the client
      // was the missing step, so carry straight on to the booking.
      if (bookAfterLink) { bookAfterLink = false; bookFirstClean(); }
    } catch (e) { toast.error(actionFailed('link that client to the quote', e)); }
  }
  async function createAndLink() {
    const name = clientPickerQuery.trim();
    if (!name) return;
    try {
      const id = await createClient({ name: tidyName(name) });
      await linkToClient(id);
    } catch (e) { toast.error(actionFailed('create that client', e)); }
  }

  // (Removed: backfill $effect that wrote default values via updateQuote
  // when bind:value saw undefined. With InlineEdit switched to one-way
  // `value={q.X || ''}` we no longer need defaults at the prop boundary,
  // and the effect was the root cause of a Svelte 5 effect_update_depth
  // exceeded loop — each updateQuote re-derived q, which re-fired this
  // effect, which fired another updateQuote, etc.)

  // A New quote closed with nothing on it is thrown away (quoteDraft.js) —
  // it used to sit in the list for good as "Unnamed · $0". Quietly: nothing
  // the person made is lost, so there's nothing to tell them.
  function close() {
    const leaving = q;
    quoteId = null;
    if (leaving && isEmptyDraft(leaving, { shareId: shareIdForQuote(leaving) })) {
      discardEmptyQuote(leaving.id ?? leaving.num).catch(() => {});
    }
  }

  // Inline savers
  const saveTitle    = (v) => updateQuote(quoteId, { title: v });
  const saveContact  = (v) => updateQuote(quoteId, { contactName: v });
  const saveNotes    = (v) => updateQuote(quoteId, { notes: v });
  // Internal-only counterpart to `notes`. `notes` is minted onto the customer's
  // share doc and printed on their copy; this one is read by no public surface
  // and is never copied into the invoice at conversion. See the block comment
  // beside the two editors below.
  const saveInternalNotes = (v) => updateQuote(quoteId, { internalNotes: v });
  const saveTerms    = (v) => updateQuote(quoteId, { terms: v });
  const saveOverride = (v) => updateQuote(quoteId, { totalOverride: v === '' || v == null ? null : Number(v) });

  // ─── Item writes — ONE funnel ──────────────────────────────────────────
  // Every items write passes through itemsPatch():
  //   • applyQuoteSelection keeps inactive tier/optional lines persisted at
  //     rate 0 / amount 0 (menu price parked in optRate), which is what makes
  //     store.denormalizeQuote's stamped subtotal/hst/grand — and every
  //     consumer of them, from the Quotes list to the customer's share doc —
  //     equal the selected configuration. Persist anything else and the
  //     owner's number and the customer's number split.
  //   • selectedTier is re-normalized on the same patch (cleared when the
  //     last tier line goes, defaulted when the first arrives).
  //   • when a depositPct is stamped, deposit/balance dollars are re-derived
  //     from the new grand so the ladder can't go stale against its own total.
  function itemsPatch(nextItems, tierOverride, pctOverride) {
    const tier = tierOverride !== undefined ? tierOverride : activeTierOf(q, nextItems);
    const stamped = applyQuoteSelection(nextItems, tier);
    const patch = { selectedTier: tier, items: stamped };
    const pct = Number(pctOverride ?? q?.depositPct) || 0;
    if (pct > 0) {
      const t = computeQuoteTotals({ ...q, selectedTier: tier }, stamped, {});
      const dep = Math.round(t.grand * pct) / 100;
      patch.deposit = dep;
      patch.balance = Math.round((t.grand - dep) * 100) / 100;
    }
    return patch;
  }

  function saveItem(idx, field, value) {
    const next = items.slice();
    next[idx] = { ...next[idx], [field]: field === 'qty' || field === 'rate' || field === 'amount' ? (Number(value) || 0) : value };
    // A rate edit on a tier/optional line is a MENU price edit — optRate is
    // what applyQuoteSelection derives rate/amount from, so without this the
    // funnel would put the old price straight back.
    if (field === 'rate' && (isTierLine(next[idx]) || isOptionLine(next[idx]))) {
      next[idx] = { ...next[idx], optRate: Number(value) || 0 };
    }
    // Auto-compute amount if qty/rate changed and no manual amount
    if (field === 'qty' || field === 'rate') {
      const it = next[idx];
      next[idx] = { ...it, amount: (Number(it.qty) || 1) * (Number(it.rate) || 0) };
    }
    if (field === 'rate') offerBookPrice(next[idx], Number(value) || 0);
    // A per-square-foot (window, hour…) line priced on the spot still read
    // "Sq ft 1" — a $0.25 quote. Once it has a rate, ask how many, the way a
    // service priced in the book does the moment it's added.
    const was = items[idx];
    if (field === 'rate' && Number(value) > 0 && !Number(was?.rate) && was?.unit && !isWholeJob(was.unit)
        && (Number(was.qty) || 1) === 1 && !askCount.includes(was._key)) {
      askCount = [...askCount, was._key];
    }
    return updateQuote(quoteId, itemsPatch(next));
  }

  // A new business starts with its trade's services and no prices, so the
  // first quotes are priced line by line. The first time a price is typed for
  // a service the book has no price for, offer to keep it — the price book
  // fills in as they quote instead of being a chore in Settings.
  function offerBookPrice(line, rate) {
    if (!(rate > 0) || !canEditBook) return;
    const svc = serviceBook.find((s) => (line.serviceKey && s.key === line.serviceKey)
      || (!line.serviceKey && s.label === String(line.description || '').trim()));
    if (!svc || svc.priced) return;
    toast(`Keep ${moneyExact(rate)} ${svc.unit} as your ${svc.label} price?`, {
      key: 'book-price-' + svc.key,
      duration: 9000,
      actionLabel: 'Save price',
      action: async () => {
        await saveSetting(`pricing.catalog.${svc.key}.rate`, rate);
        toast.success(`${svc.label}: ${moneyExact(rate)} ${svc.unit} — in your price book`);
      }
    });
  }
  // Stable identity for new line items — the #each is keyed by _key so an
  // InlineEdit in progress never gets reused against a shifted row after a
  // mid-list delete. Legacy items without _key fall back to index (status quo).
  const newItemKey = () => (crypto.randomUUID ? crypto.randomUUID() : 'k' + Date.now() + Math.random());
  // Line-item writes are money edits fired straight from onclick. Un-caught,
  // a failed write was an unhandled rejection: the row flickered in from the
  // optimistic patch, the next snapshot removed it again, and nothing ever
  // told Sam the price he just typed never left the device.
  async function saveItems(next, okMsg = null) {
    try {
      await updateQuote(quoteId, itemsPatch(next));
      if (okMsg) toast.success(okMsg);
      return true;
    } catch (e) {
      toast.error(actionFailed('save that line', e));
      return false;
    }
  }

  // ─── Tier / optional placement ─────────────────────────────────────────
  // One control per line: always included (base), one of the three packages,
  // or an optional extra the customer ticks. Moving a line re-anchors its
  // menu price in optRate and lets the funnel derive the billed rate/amount.
  function placementOf(it) {
    if (isOptionLine(it)) return 'optional';
    if (isTierLine(it)) return it.tier;
    return 'base';
  }
  // The words the placement picker shows — same as its option labels.
  function placementLabel(it) {
    const p = placementOf(it);
    if (p === 'optional') return 'Optional extra';
    if (p === 'base') return 'Always included';
    return tierLabel(p) + ' package';
  }
  async function setPlacement(idx, val) {
    const src = items[idx];
    if (!src || (src.kind || 'item') === 'discount' || placementOf(src) === val) return;
    const menu = menuRateOf(src);
    // Strip all option metadata, then re-add for the new placement.
    const { tier: _t, optional: _o, selected: _s, optRate: _r, ...it } = { ...src };
    it.rate   = menu;
    it.amount = (Number(it.qty) || 1) * menu;
    if (val === 'optional') {
      it.optional = true;
      it.selected = false;   // add-ons start unticked — the attach is the customer's yes
      it.optRate  = menu;
    } else if (QUOTE_TIERS.some(t => t.key === val)) {
      it.tier    = val;
      it.optRate = menu;
    }
    const next = items.slice();
    next[idx] = it;
    await saveItems(next);
  }
  // Owner pre-ticks an add-on so it starts INCLUDED on the customer's page
  // (they can still untick it there).
  async function toggleOptionDefault(idx) {
    const src = items[idx];
    if (!src || !isOptionLine(src)) return;
    const next = items.slice();
    next[idx] = { ...src, selected: src.selected !== true };
    await saveItems(next);
  }
  // Which package the customer's page opens on. Also what THIS drill's
  // totals, the stamped grand and a conversion to invoice all price.
  async function setTier(k) {
    if (!q || k === currentTier) return;
    try {
      await updateQuote(quoteId, itemsPatch(items, k));
      toast.success('Customer opens on ' + tierLabel(k));
    } catch (e) {
      toast.error(actionFailed('change the package', e));
    }
  }
  async function addItem() {
    await saveItems([...items, { _key: newItemKey(), kind: 'item', description: '', qty: 1, rate: 0, amount: 0 }]);
  }
  // The catalog chips read the LIVE price book — the owner's /settings rate
  // overrides with the compiled CATALOG as fallback — so a re-priced service
  // reaches the QUOTE builder too, not just invoices and quick-schedule.
  // (Without this, a quote and the invoice that followed it could offer two
  // different prices for the same service.) The add-handler below builds an
  // explicit row, so the book's provenance fields can never leak to Firestore.
  const serviceBook = $derived(livePriceBook());
  // The price-book service a lead's request named ("Spring cleanup"), while
  // it isn't on the quote yet.
  const askedSvc = $derived.by(() => {
    const want = String(q?.service || l?.service || '').trim().toLowerCase();
    if (!want) return null;
    const svc = serviceBook.find((s) => String(s.label || '').trim().toLowerCase() === want);
    if (!svc || items.some((it) => it?.serviceKey === svc.key)) return null;
    return svc;
  });
  // The price book is the owner's (Settings is owner-only).
  const canEditBook = $derived(isAdminView());
  // A service sold by the square foot (or window, or hour) lands as one unit
  // — "1 × $0.35" made a $0.40 quote. The new line asks how many right under
  // itself, the way the booking sheet does, until a count is set.
  let askCount = $state([]);
  let countDraft = $state({});
  async function commitCount(i, it) {
    const n = parseFloat(String(countDraft[it._key] ?? '').replace(/,/g, ''));
    if (!(n > 0)) return;
    await saveItem(i, 'qty', n);
    askCount = askCount.filter((k) => k !== it._key);
  }
  async function addFromCatalog(svc) {
    const qty = svc.unit === 'flat' ? 1 : 1;
    const key = newItemKey();
    if (svc.priced && Number(svc.rate) > 0 && !isWholeJob(svc.unit)) askCount = [...askCount, key];
    const next = [...items, {
      _key: key,
      kind: 'item',
      description: svc.label,
      qty,
      rate: svc.rate,
      amount: qty * svc.rate,
      unit: svc.unit,
      serviceKey: svc.key
    }];
    await saveItems(next, svc.priced ? 'Added: ' + svc.label : 'Added: ' + svc.label + ' — put in your price on the line');
    // "Put in your price on the line" pointed at a line that was usually off
    // screen. An unpriced line is brought into view with its price open.
    if (!svc.priced) {
      setTimeout(() => {
        const row = typeof document !== 'undefined' ? document.querySelector(`[data-line="${key}"]`) : null;
        if (!row) return;
        row.scrollIntoView({ block: 'center', behavior: 'smooth' });
        row.querySelector('.il-rate button')?.click();
      }, 60);
    }
  }
  // The AI writer's lines, onto the end of the quote — one undo takes them
  // all back off.
  async function addDraftLines(lines) {
    const added = draftItems(lines, serviceBook, newItemKey);
    if (!added.length) return false;
    if (!(await saveItems([...items, ...added]))) return false;
    const keys = new Set(added.map((a) => a._key));
    const unpriced = added.filter((a) => !a.rate).length;
    toast.undo(
      `Added ${added.length} line${added.length === 1 ? '' : 's'}` + (unpriced ? ` — ${unpriced} need${unpriced === 1 ? 's' : ''} a price` : ''),
      () => saveItems(items.filter((it) => !keys.has(it._key))),
      { undoVerb: 'take those lines off' }
    );
    return true;
  }
  // A saved template onto this quote: its lines added; on an empty quote,
  // its included-list, notes, terms, deposit and package too. One undo puts
  // the quote back as it was.
  async function useTemplate(t) {
    if (!q) return false;
    const { patch, added } = applyTemplate(t, items, newItemKey);
    if (!added) return false;
    const { items: nextItems, selectedTier, ...rest } = patch;
    const before = items.slice();
    const prev = {};
    for (const k of Object.keys(rest)) prev[k] = q[k] ?? null;
    try {
      await updateQuote(quoteId, { ...rest, ...itemsPatch(nextItems, selectedTier ?? undefined, rest.depositPct) });
    } catch (e) {
      toast.error(actionFailed('use that template', e));
      return false;
    }
    toast.undo(`Added "${t.name}" — ${added} line${added === 1 ? '' : 's'}`,
      () => updateQuote(quoteId, { ...prev, ...itemsPatch(before, undefined, prev.depositPct ?? undefined) }),
      { undoVerb: 'take the template off' });
    return true;
  }
  async function addDiscount(percent = false) {
    const next = [...items, {
      _key: newItemKey(),
      kind: 'discount',
      description: percent ? 'Discount (%)' : 'Discount',
      percent,
      qty: 1,
      rate: percent ? 10 : 25,
      amount: percent ? 0 : 25
    }];
    await saveItems(next);
  }
  async function removeItem(idx) {
    await saveItems(items.filter((_, i) => i !== idx));
  }

  // Send via SMS quick link
  async function sendQuoteViaSMS() {
    if (!contactPhone) {
      toast.error('No phone on file');
      return;
    }
    tab = 'message';
  }
  // Customer-facing share link. Legacy + v2 use the same /?share=quote_NNNN
  // pattern (handled by the shim in public/index.html → redirects to legacy
  // portal which reads publicShares/quote_NNNN). The publicShares doc is
  // minted by ensureSharePublic() on first share/email/text.
  function shareUrl(preview = false) {
    if (!q) return '';
    // The token is NOT derivable any more — new shares carry a random suffix,
    // so it has to come from shareIdForQuote (stamped q.shareId, else the
    // legacy derivable id for shares minted before that change).
    const id = shareIdForQuote(q);
    if (!id) return '';
    // appOrigin() — location.origin unless VITE_APP_ORIGIN is set.
    return shareLink(id, { preview });
  }
  async function ensureSharePublic() {
    if (!q) return;
    const num = q.num ?? q.id;
    if (num == null) return;
    try { await mintQuoteShare(num); } catch (e) { console.warn('[quote] share mint failed', e); }
  }
  async function copyShareLink() {
    if (!q) return;
    // Mint first: a quote's first link is created here, so there is no URL
    // to copy until it exists.
    await ensureSharePublic();
    const url = shareUrl();
    if (!url) { toast.error("Couldn't make the link just now — try again in a moment"); return; }
    // Same copy route as the bundle link: clipboard, and when the clipboard
    // refuses (routine inside a standalone iOS webview) the URL goes on screen
    // behind a Copy action that runs inside a fresh tap. The old branch put the
    // link inside a four-second error toast and called it a failure, which left
    // the operator with nothing to paste.
    const how = await sendLink(url, `Quote #${q.num ?? q.id}${businessName() ? ' from ' + businessName() : ''}`, 'Share link');
    if (how && how !== 'dismissed') markSentIfDraft();
  }
  // The in-app composer already files a draft as Sent once its text goes out;
  // texting from the phone, emailing, or copying the link to send did not, so
  // every one of those quotes sat in Drafts (and out of the follow-up queue)
  // until someone also pressed "Mark as sent". Best effort, never blocks.
  function markSentIfDraft() {
    if (String(q?.status || 'draft') !== 'draft') return;
    setQuoteStatus(quoteId, 'sent').catch((e) => console.warn('[quote] auto status-to-sent failed', e));
  }
  // Curated template → Gmail compose under the business account.
  async function emailQuote() {
    if (!q) return;
    await ensureSharePublic();
    gmailCompose({
      to: contactEmail || '',
      ...EMAIL_TEMPLATES.quoteSend({
        name: contactName || '',
        num: q.num ?? q.id,
        grand: Number(total) || 0,
        url: shareUrl(),
        service: q.title || q.service || '',
        expires: q.expires || ''
      })
    });
    markSentIfDraft();
  }
  async function emailFollowUp() {
    if (!q) return;
    await ensureSharePublic();
    const sentDaysAgo = q.sentAt ? daysSince(q.sentAt) : (q.date ? daysSince(q.date) : null);
    gmailCompose({
      to: contactEmail || '',
      ...EMAIL_TEMPLATES.quoteFollowUp({
        name: contactName || '',
        num: q.num ?? q.id,
        grand: Number(total) || 0,
        url: shareUrl(),
        sentDaysAgo: Number.isFinite(sentDaysAgo) && sentDaysAgo > 0 ? sentDaysAgo : null
      })
    });
  }
  // SMS body — single source of truth, used by both native sms: and the
  // in-app SendComposer pre-fill so both paths send the same wording.
  const smsBody = $derived.by(() => {
    if (!q) return '';
    const firstName = c ? greetClient(c) : greetName(contactName);
    const url = shareUrl();
    const hasChoices = hasTiers || optionCount > 0;
    return [
      `Hi ${firstName}, here's your quote from ${businessName()} for ${moneyExact(total)}:`,
      url,
      ``,
      hasChoices
        // GSM-7 ONLY, same rule as InvoiceDrill's body: one em dash forces the
        // whole message to UCS-2 and halves the per-segment budget, so a quote
        // text that fit in one segment starts billing two. A hyphen reads the
        // same. UI typography elsewhere in this file is unaffected.
        ? `Tap to view, pick the options that suit you & accept right from your phone. Reply with any questions - thanks!`
        : `Tap to view & accept right from your phone. Reply with any questions - thanks!`
    ].join('\n');
  });

  // Native SMS — opens the phone's SMS app pre-filled. Best for one-tap
  // sends on mobile without going through Twilio.
  async function textQuoteNative() {
    if (!q || !contactPhone) return;
    // The button is disabled when they have opted out; this is the second
    // lock, because a keyboard activation or a stale render must not put a
    // sales text in front of someone who said STOP.
    if (smsBlocked) { toast.error(consentSentence(consent)); return; }
    await ensureSharePublic();
    const phone = String(contactPhone).replace(/[^\d+]/g, '');
    markSentIfDraft();
    location.href = `sms:${phone}?body=${encodeURIComponent(smsBody)}`;
  }

  // In-app SMS — switches to the Send-SMS tab; the composer reads
  // initialBody and pre-fills with the same template, plus audit trail
  // through Comms.
  async function textQuoteInApp() {
    if (!q) return;
    await ensureSharePublic();
    tab = 'message';
  }
  // Kept for any old call sites that still reference textQuote
  const textQuote = textQuoteInApp;

  async function changeStatus(s) {
    busy = 'status';
    try { await setQuoteStatus(quoteId, s); toast.success('Moved to ' + s); }
    catch (e) { toast.error(actionFailed('move the quote to ' + s, e)); }
    finally { busy = null; }
  }

  // ── THE UNDO THAT WASN'T, AND NOW IS ──────────────────────────────────
  // HISTORY, kept because the shape of this bug is easy to reintroduce.
  // This used to offer an "Undo" that ran:
  //     await patchData((raw) => ({ quotes: [...(raw.quotes || []), snapshot] }));
  //     toast.success('Quote restored');
  // and then told the operator the quote was back. It was not. Quotes do not
  // live in `cwc/data` — they live in `cwc/quotes`, reachable only through
  // patchQuotes(), which is exactly what deleteQuote() (imported at the top of
  // this same file) uses. patchData() has no `quotes` branch, so the write
  // landed on a document nobody reads:
  //   · the quote stayed deleted, permanently, while the toast said "restored"
  //   · and it GREW A PHANTOM `quotes` ARRAY on the fat doc — the one document
  //     with a 1 MiB ceiling that every write in the business shares. Undoing
  //     a few big quotes was a slow push toward the outage that ceiling causes.
  // It failed silently in both directions: the wipe guard measures `quotes`
  // against `cwc/data`, where the array is absent, so prevLen is 0 and the
  // check never fires. A toast that lies about a destructive action is worse
  // than no undo at all, because the operator stops checking the next one.
  //
  // THE REPAIR. store.svelte.js now exports restoreQuote(snapshot), routed
  // through patchQuotes — the same door the delete went out of. deleteQuote
  // returns the row it actually removed (captured inside the transaction, so
  // it is the server's copy, not a stale local one), and that exact row is
  // what goes back: same num, same stamps, same shareId, so the link already
  // in the customer's inbox resolves to the same doc it always did.
  //
  // THE TOAST IS NOW LOAD-BEARING, in both directions. Toaster awaits the
  // action and dismisses ONLY on resolve, so the row disappearing is proof
  // the write landed; a rejection leaves it on screen with the button live,
  // and says so out loud rather than logging to a console nobody has open.
  async function doDelete() {
    busy = 'delete';
    try {
      const snapshot = await deleteQuote(quoteId);
      close();
      if (!snapshot) {
        // Nothing came back: the row was already gone from cwc/quotes (another
        // device deleted it first). "Deleted" is still the honest word for the
        // state; there is simply nothing to offer an Undo for, so none is
        // offered. A button with an empty snapshot behind it is the old bug.
        toast.success('Quote deleted');
        return;
      }
      // toast.undo owns the window (UNDO_MS), the label and the tone, so one
      // deleted record can never offer a different way back than the next.
      toast.undo('Quote deleted', async () => {
        try {
          await restoreQuote(snapshot);
        } catch (e) {
          // Say it, then rethrow so the toast STAYS: a silent failed Undo is
          // the same lie in the opposite direction. `toasted` tells Toaster
          // the failure is already explained, so it is not said twice.
          toast.error(actionFailed('put the quote back', e));
          e.toasted = true;
          throw e;
        }
        toast.success('Quote restored');
      }, { undoVerb: 'put the quote back' });
    } catch (e) { toast.error(actionFailed('delete this quote', e)); }
    finally { busy = null; }
  }

  // ─── Quick-schedule first clean from accepted quote ───
  // Tighter Quote → Invoice → Job flow: instead of forcing Sam through the
  // Calendar route after accepting a quote, surface a single CTA that opens
  // the QuickScheduleModal pre-filled with the quote's price/service and
  // (when the quote lives on a lead) silently convert that lead to a client
  // first. Removes 3-4 clicks from every won deal.
  let scheduleModalOpen = $state(false);
  let scheduleSeed = $state({ clientId: null, total: 0, service: '', soldBy: null });
  let bookAfterLink = false;
  async function bookFirstClean() {
    if (!q) return;
    let clientId = q.clientId || null;
    // No client or lead on it, but the quote names who it's for (typed on the
    // quote, or filled in when the customer accepted): the client they
    // already have with that phone, else a new client from those details.
    if (!clientId && !q.leadId && (q.contactName || q.clientName)) {
      const phone = q.contactPhone || q.clientPhone || '';
      // The same person, by phone; with no phone on the quote, by exact name
      // (never a new duplicate of a client already in the book).
      const named = String(q.contactName || q.clientName || '').trim().toLowerCase();
      const book = (store.clients || []).filter(x => x && x.type !== 'lead');
      const known = phone
        ? book.find(x => phoneMatches(x.phone, phone))
        : book.find(x => String(x.name || '').trim().toLowerCase() === named) || null;
      try {
        if (known) { await linkToClient(known.id); clientId = known.id; }
        else {
          clientId = await createClient({
            name:    q.contactName    || q.clientName    || '',
            phone,
            email:   q.contactEmail   || q.clientEmail   || '',
            address: q.contactAddress || q.clientAddress || ''
          });
          await linkToClient(clientId);
        }
      } catch (e) { toast.error(actionFailed('add them as a client', e)); return; }
    }
    // Quote may be attached to a lead instead of a client; convert silently.
    if (!clientId && q.leadId) {
      try {
        clientId = await convertLeadToClient(q.leadId);
        // Re-stamp the quote with the new clientId so future actions skip
        // this branch.
        await updateQuote(quoteId, { clientId, leadId: q.leadId });
      } catch (e) { toast.error(actionFailed('convert this lead', e)); return; }
    }
    if (!clientId) {
      // Nobody on it at all: open the picker right here; choosing someone
      // books it.
      bookAfterLink = true;
      tab = 'items';
      clientPickerOpen = true;
      toast.info('Who is it for? Pick the client and it books.');
      return;
    }
    scheduleSeed = {
      clientId,
      // A JOB'S `total` IS PRE-TAX. Every reader of it treats it that way:
      // ensureInvoiceForJob hands it to invoiceTotals as the SUBTOTAL and adds
      // HST on top, and jobCut/salesCut take the crew's and the closer's
      // percentages out of it. This seeded the drill's `total` — the tax-in
      // grand — so a $1,000 + HST quote booked a $1,130 job, which then billed
      // $1,276.90 and paid the crew a percentage of the customer's tax. Seed
      // the same pre-tax figure convertToInvoice stamps as the invoice's
      // `total`, so the job, the invoice and the pay math all price one sale.
      total:   Number(invoiceTotals(Number(subtotal) || 0, includesHst, hstRate).total) || 0,
      // What the quote SOLD, before the service it was opened under: a quote
      // started from the client's usual house wash that also sold the
      // driveway booked "House wash" at the price of both.
      // (A title the owner typed still names it; one that only repeats the
      // service it was opened under does not.)
      service: (q.title && q.title !== q.service ? q.title : '') || soldServices() || q.title || q.service,
      soldBy:  q.soldBy || null
    };
    scheduleModalOpen = true;
  }

  // ─── The cross-stamp: one accepted quote, one job, one invoice ──────────
  // "Convert to invoice" and "Book first clean" are peer buttons on an
  // accepted quote and Sam presses both. The conversion wrote an invoice
  // carrying quoteId and no jobId; the booking wrote a job carrying neither.
  // When the crew marked that job done, store.ensureInvoiceForJob looked for
  // an invoice with `jobId === job.id`, found nothing, and fell back to
  // triangulating clientId + date + total — which could not find the
  // converted invoice either, because its date is the day of the CONVERSION
  // and its total is the pre-HST subtotal. So it minted a second invoice: two
  // numbers, two share links, two AR rows, and a customer asked to pay twice
  // for one clean.
  //
  // This closes the ring the moment the job exists — job.quoteId,
  // quote.convertedJobId, invoice.jobId — so the lookup resolves by id
  // instead of guessing. It also carries the scope the customer bought onto
  // the job, because the person standing in the driveway is the one who needs
  // to know what was sold.
  // What they bought, as the job's service line: the accepted package's lines
  // (ticked extras included), "House wash + Driveway + 2 more".
  // "As soon as possible" / "this week" opens the booking on the next
  // working day rather than three days out — Sunday skipped, like the
  // sheet's own default.
  function soonDay(timing) {
    if (timing !== 'asap' && timing !== 'this-week') return '';
    let iso = isoOffsetDays(todayISO(), 1);
    if (new Date(iso + 'T12:00:00').getDay() === 0) iso = isoOffsetDays(iso, 1);
    return iso;
  }

  function soldServices() {
    const names = [...new Set(activeQuoteItems(q?.items, currentTier)
      .map(it => String(it?.description || '').trim())
      .filter(Boolean))];
    if (names.length <= 2) return names.join(' + ');
    return names.slice(0, 2).join(' + ') + ' + ' + (names.length - 2) + ' more';
  }

  function quoteScopeNote() {
    // The title only when the owner gave it one — the store mirrors the
    // service into it, which made "Sold on quote #1001 · House wash" on a
    // job that also sold the driveway.
    const named = q?.title && q.title !== q.service ? q.title : '';
    const out = ['Sold on quote #' + (q?.id ?? '') + (named ? ' · ' + named : '')];
    const bl = Array.isArray(q?.bullets)
      ? q.bullets.map(b => String(b ?? '').trim()).filter(Boolean)
      : [];
    if (bl.length) {
      if (q?.bulletsTitle) out.push(String(q.bulletsTitle).trim() + ':');
      for (const b of bl) out.push('· ' + b);
    } else if (q?.scope) {
      out.push(String(q.scope).trim());
    }
    return out.join('\n');
  }

  async function linkBookedJobToQuote(jobId) {
    if (jobId == null || !q) return;
    // Everything read off this drill is captured now: the schedule sheet
    // opens the new job the moment it's booked, which swaps this drill out
    // and nulls quoteId/q while the writes below are still in flight. (The
    // quote was never stamped convertedJobId, so it read "not booked" and
    // offered to book it again.)
    const qid      = quoteId;
    const qNum     = q.id;
    const invId    = q.convertedInvoiceId ?? null;
    const scopeTxt = quoteScopeNote();
    // ONLY THE FIRST job booked off a quote carries the money link. A quote
    // can sell a recurring plan; the converted invoice bills the first clean,
    // and every clean after it earns its own invoice the ordinary way. The
    // scope still travels to every job — the crew needs it on the driveway
    // whether or not that visit is the one the quote invoiced.
    const isFirst = q.convertedJobId == null;
    await patchData((raw) => {
      const patch = {
        jobs: (raw.jobs || []).map((j) => {
          if (Number(j?.id) !== Number(jobId)) return j;
          const had = String(j.notes || '').trim();
          const notes = had ? had + '\n\n' + scopeTxt : scopeTxt;
          return isFirst ? { ...j, quoteId: qNum, notes } : { ...j, notes };
        })
      };
      if (!isFirst) return patch;
      // Only stamps an invoice that has no job yet — never re-points one
      // already tied to different work.
      if (invId != null) {
        let touched = false;
        const next = (raw.invoices || []).map((i) => {
          if (Number(i?.id) !== Number(invId) || i?.jobId != null) return i;
          touched = true;
          return { ...i, jobId };
        });
        if (touched) patch.invoices = next;
      }
      return patch;
    });
    if (isFirst) await updateQuote(qid, { convertedJobId: jobId });
  }

  // Duplicate the current quote into a new draft. Sam uses this to clone
  // a pattern (e.g. the Monaco condo proposal) for the next similar building
  // — line items, deposit pct, scope, and terms all carry over. The new
  // quote opens immediately so admin can adjust client + pricing.
  // Count of OTHER active quotes for the same client (not this quote,
  // not declined, not expired). Determines whether "Send as bundle" is
  // worth offering on this drill — single-quote clients don't need it.
  const siblingQuoteCount = $derived.by(() => {
    if (!q || q.clientId == null) return 0;
    return (store.quotes || []).filter(other => {
      if (other.id === q.id && other.num === q.num) return false;
      if (Number(other.clientId) !== Number(q.clientId)) return false;
      const s = String(other.status || 'draft');
      return s !== 'declined' && s !== 'expired';
    }).length;
  });

  // Mint + copy a bundle share that includes this quote AND the client's
  // other active proposals. Same flow as ClientDrill's sendBundle — Sam
  // sometimes wants to send the bundle starting from a specific quote,
  // not from the client surface.
  async function sendBundleFromQuote() {
    if (!q || q.clientId == null) {
      toast.error('Quote needs a linked client first');
      return;
    }
    busy = 'bundle';
    try {
      // share.js owns the whole route: mint, share sheet on touch, clipboard
      // on desktop, and an on-screen Copy action when the clipboard refuses.
      // window.prompt used to be that fallback — a modal dialog that blocks
      // the app and, on iOS, can be suppressed entirely, so the link the
      // operator was promised simply never appeared.
      await copyBundleLink(q.clientId, siblingQuoteCount + 1);
    } catch (e) {
      toast.error(actionFailed('copy the bundle link', e));
    } finally {
      busy = null;
    }
  }

  async function duplicateQuote() {
    if (!q) return;
    busy = 'duplicate';
    try {
      const newNum = await createQuote({
        clientId:       q.clientId,
        clientName:     q.clientName,
        clientPhone:    q.clientPhone,
        clientEmail:    q.clientEmail,
        clientAddress:  q.clientAddress,
        contactName:    q.contactName,
        contactPhone:   q.contactPhone,
        contactEmail:   q.contactEmail,
        contactAddress: q.contactAddress,
        title:          (q.title ? q.title + ' (copy)' : ''),
        service:        q.service,
        scope:          q.scope,
        lines:          Array.isArray(q.lines) ? q.lines.map(l => ({ ...l })) : [],
        items:          Array.isArray(q.items) ? q.items.map(i => ({ ...i })) : [],
        // Tier/option flags ride on the items; the chosen package must ride
        // with them or the copy silently reverts to the first tier.
        selectedTier:   q.selectedTier ?? null,
        bullets:        Array.isArray(q.bullets) ? q.bullets.slice() : null,
        bulletsTitle:   q.bulletsTitle || null,
        subtotal:       q.subtotal,
        hst:            q.hst,
        grand:          q.grand,
        deposit:        q.deposit,
        depositPct:     q.depositPct,
        balance:        q.balance,
        includeHst:     q.includeHst !== false,
        // Carry the rate forward. documentHstRate() reads it on every surface
        // that prints a tax line, so a copy of a document quoted at a given
        // rate keeps quoting at that rate instead of silently adopting the
        // compiled default.
        hstRate:        hstRate,
        totalOverride:  q.totalOverride ?? null,
        notes:          q.notes,
        terms:          q.terms,
        soldBy:         q.soldBy || null,
        date:           todayISO(),
        // expires 30 days out by default
        expires:        (() => {
          const d = new Date(); d.setDate(d.getDate() + 30);
          return d.toISOString().slice(0, 10);
        })(),
        status:         'draft'
      });
      toast.success('Duplicated · #' + newNum + ' is a fresh draft');
      // Straight handoff to the new draft. openDrill closes every other drill
      // before it claims its slot, so close()+a 200ms timer only bought a
      // blank frame and a second exit animation between two records the
      // operator reads as one continuous move.
      openQuote(newNum);
    } catch (e) {
      toast.error(actionFailed('duplicate this quote', e));
    } finally {
      busy = null;
    }
  }

  async function convertToInvoice() {
    if (!q) return;
    // THE OTHER ORDER OF THE SAME DOUBLE-BILL. If Sam booked the first clean
    // first and the crew already marked it done, that job minted its own
    // auto-invoice. Converting now would put a SECOND invoice for the same
    // work in front of the same customer. Adopt the invoice that already
    // exists instead: stamp it as this quote's converted invoice so the
    // button flips to "Already invoiced · #N" and say which number to check.
    const bookedJobId = q.convertedJobId ?? null;
    if (bookedJobId != null && q.convertedInvoiceId == null) {
      const already = (store.invoices || []).find(i => i?.jobId != null && Number(i.jobId) === Number(bookedJobId));
      if (already) {
        busy = 'convert';
        try {
          await updateQuote(quoteId, { convertedInvoiceId: already.id, status: 'accepted' });
          toast('Job #' + bookedJobId + ' was already invoiced as #' + already.id + ' — linked, not duplicated', { type: 'success', duration: 8000 });
        } catch (e) { toast.error(actionFailed('link the existing invoice', e)); }
        finally { busy = null; }
        return;
      }
    }
    busy = 'convert';
    try {
      const nowIso = new Date().toISOString();
      // Carry the FULL HST breakdown onto the invoice so the customer-facing
      // share doc has: items → subtotal → HST → grand. The legacy portal
      // reads `payload.grand` for the headline amount and `payload.hst` for
      // the tax line, so getting these right is what makes the invoice look
      // like a real invoice (not a half-broken one).
      //
      // Invoice convention (matches store.computeInvoiceTotals):
      //   total = pre-HST subtotal
      //   hst   = total × the rate this document was issued at
      //   grand = total + hst (or totalOverride)
      let newInvoiceId;
      // Snapshot values BEFORE the patch so we can use them in the share-mint
      // step (the derived values would otherwise re-fire).
      //
      // Routed through format.invoiceTotals — the ONE write-side rounding
      // rule, shared with the store's auto-invoice path and the invoice
      // builder — rather than copying the drill's displayed figures. The
      // subtotal it is handed comes from subtotalBreakdown, so a discounted
      // quote converts to an invoice billing the NET the customer accepted.
      const invRate     = hstRate;
      const invTotals   = invoiceTotals(Number(subtotal) || 0, includesHst, invRate);
      const invSubtotal = invTotals.total;
      const invHst      = invTotals.hst;
      const invGrand    = q.totalOverride != null ? (Number(q.totalOverride) || 0) : invTotals.grand;
      // The invoice bills the ACCEPTED configuration: the selected package's
      // lines + ticked add-ons, menu-priced, with the tier/optional metadata
      // stripped — an invoice line is a plain line. Unselected tier lines and
      // unticked options (persisted at rate 0 precisely so the stamped quote
      // totals stay honest) must not ride along as $0 rows the customer
      // would puzzle over. `subtotal` above prices the same selection, so
      // the invoice's items and its totals can't disagree.
      const invItems = activeQuoteItems(q.items, currentTier)
        .map(({ optional, selected, tier, optRate, ...rest }) => ({ ...rest }));
      // Carry the deposit ladder onto the invoice. Without this, a customer
      // accepting a 15% deposit quote (e.g. Monaco) would convert to an
      // invoice with NO deposit shown — the property manager would think
      // they owed the full amount on day one. Stamp the same depositPct +
      // deposit + balance values from the quote so the customer share shows
      // the upfront-vs-completion ladder consistently.
      const invDepositPct = Number(q?.depositPct) || 0;
      const invDeposit    = Number(q?.deposit) || (invDepositPct > 0 ? Math.round(invGrand * invDepositPct) / 100 : 0);
      const invBalance    = Number(q?.balance) || (invDeposit > 0 ? Math.round((invGrand - invDeposit) * 100) / 100 : 0);
      // …AND CARRY WHETHER IT WAS ALREADY PAID. reconcileQuoteDeposit stamps
      // depositPaid/depositPaidAt on the QUOTE when the customer pays a card
      // deposit, and appends a {kind:'deposit'} payment row that no invoice
      // reader matches. Carrying only the LADDER and not the stamp is how a
      // customer who paid $1,661 at 11pm gets an invoice three weeks later
      // telling them to send a deposit to book work that is already finished
      // — with a Pay-by-card button for the FULL total on top of what they
      // already sent. The stamp travels now, and every reader of it (the
      // customer document, the amount due, the card link) treats the deposit
      // as received rather than owing.
      const depPaid   = q?.depositPaid === true && invDeposit > 0;
      const depPaidAt = depPaid ? (q?.depositPaidAt || todayISO()) : null;
      // Carry scope + terms + bullets verbatim so the customer reads the same
      // content they accepted on the quote. Prepend a one-liner trail back to
      // the source quote for audit.
      // Named `sourceLine`, not `trail`: `trail` is this drill's audit
      // timeline, and one word meaning two things one scroll apart is how a
      // later edit reaches for the wrong one.
      const sourceLine = 'From quote #' + q.id + (q.title ? ' · ' + q.title : '');
      const invNotes = q?.notes ? (sourceLine + '\n\n' + q.notes) : sourceLine;
      const invBullets = Array.isArray(q?.bullets) ? q.bullets.slice() : null;
      const invBulletsTitle = q?.bulletsTitle || null;
      const billTo = {
        billToName:    c?.name    || l?.name    || q.contactName    || '',
        billToPhone:   c?.phone   || l?.phone   || q.contactPhone   || '',
        billToEmail:   c?.email   || l?.email   || q.contactEmail   || '',
        billToAddress: c?.address || l?.address || q.contactAddress || ''
      };
      await patchData((raw) => {
        // MONEY — INVOICE NUMBER ALLOCATION. Reduce over `id` AND `num`, not
        // `id` alone. This is the rule store.svelte.js states in full at
        // createInvoice (:3452): "max(id, num) across the whole array, so a
        // manual invoice can never reuse a number an auto-invoice already
        // took." This path — quote → invoice — was a third copy of the
        // allocation that reduced over `id` only, and rows where `num ≠ id`
        // demonstrably exist (the boot backfill exists precisely because of
        // them).
        //
        // What that costs when it collides: the share token is minted from
        // the NUMBER (`inv_0042`), and so is the Stripe reconciliation key. Two
        // invoices landing on one number means one customer-facing document
        // for two bills and one payment settling whichever the webhook finds
        // first. The other stays open forever, or gets chased for money that
        // was already paid.
        //
        // Allocated INSIDE the patch builder on purpose: patchData re-runs
        // this against fresh server state, so a number baked off a stale
        // snapshot cannot survive a concurrent write from another device.
        const maxId = (raw.invoices || []).reduce(
          (m, i) => Math.max(m, Number(i.id) || 0, Number(i.num) || 0), 0);
        newInvoiceId = maxId + 1;
        const newInv = {
          id: newInvoiceId,
          num: newInvoiceId,
          clientId: q.clientId || null,
          leadId: q.leadId || null,
          date: todayISO(),
          total: invSubtotal,
          hst:   invHst,
          grand: invGrand,
          includeHst: includesHst,
          // Stamp the rate the document was issued at. documentHstRate() reads
          // it back on every surface that prints a tax line, so this invoice
          // keeps saying "HST (13%)" — and computing HST at 13% — for the rest
          // of its life even if the rate changes. Without the stamp a 2026
          // invoice re-renders with 2027's rate on its face.
          hstRate: invRate,
          totalOverride: q.totalOverride != null ? q.totalOverride : null,
          items: invItems,
          ...billTo,
          notes: invNotes,
          terms: q?.terms || null,
          bullets: invBullets,
          bulletsTitle: invBulletsTitle,
          depositPct: invDepositPct,
          deposit:    invDeposit,
          balance:    invBalance,
          // Deposit already settled on the quote — see the block above.
          // amountPaid is the running total received against this invoice;
          // it starts at the deposit rather than 0 so "what is still owed"
          // is a subtraction every surface can make without knowing the
          // deposit's history.
          depositPaid:   depPaid,
          depositPaidAt: depPaidAt,
          amountPaid:    depPaid ? invDeposit : 0,
          paid: false,
          payStatus: 'unpaid',
          quoteId: q.id,
          // The other half of the cross-stamp — set only when this quote
          // already booked a job, so store.findInvoiceForJob resolves THIS
          // invoice when the crew marks that job done instead of minting a
          // second one. Omitted (not written as null) otherwise, so an
          // invoice converted from a quote with no job keeps today's shape.
          ...(q.convertedJobId != null ? { jobId: q.convertedJobId } : {}),
          service: q.service || q.title || null,
          createdAt: nowIso,
          _createdAt: nowIso,
          _createdBy: 'v2-quote-convert'
        };
        return { invoices: [...(raw.invoices || []), newInv] };
      });
      // Quote lives in cwc/quotes (separate doc) — update it through updateQuote.
      await updateQuote(quoteId, {
        convertedInvoiceId: newInvoiceId,
        status: 'accepted',
        acceptedAt: nowIso
      });
      // Mint the customer-facing share doc so /?share=inv_NNNN works the
      // instant the invoice exists — no manual backfill step needed.
      try { await mintInvoiceShare(newInvoiceId); }
      catch (e) { console.warn('[convertToInvoice] share mint failed', e); }
      toast.success('Invoice #' + newInvoiceId + ' created · share link ready');
    } catch (e) { toast.error(actionFailed('turn this quote into an invoice', e)); }
    finally { busy = null; }
  }

  // ─── Chase state — the ladder the Chase Queue and the Quotes page write ─
  // store.stampChase puts `{ touches:[{ts,by,rung}], lastChasedAt,
  // snoozeUntil, state }` on the quote. Read-only here: the drill reports
  // what has already been done so a follow-up isn't sent twice from two
  // surfaces on the same morning.
  const chase        = $derived((q?.chase && typeof q.chase === 'object') ? q.chase : {});
  const chaseTouches = $derived(Array.isArray(chase.touches) ? chase.touches : []);
  const chaseDays    = $derived(chase.lastChasedAt ? daysSince(chase.lastChasedAt) : null);

  const currentStage = $derived(q?.status || 'draft');
  // Expiry runway — quotes carry an `expires` date but nothing surfaced it
  // in the drill. Positive = days left, negative = already lapsed. Only
  // meaningful while the quote is still live (draft/sent/viewed).
  const expiresInDays = $derived(q?.expires ? -daysSince(q.expires) : null);
  const expiryLive    = $derived(currentStage === 'draft' || currentStage === 'sent' || currentStage === 'viewed');
  const saveExpires   = (v) => updateQuote(quoteId, { expires: v || null });
  const accentForStage = $derived.by(() => {
    if (currentStage === 'accepted') return 'green';
    if (currentStage === 'declined') return 'red';
    if (currentStage === 'sent')     return 'violet';
    if (currentStage === 'viewed')   return 'amber';
    if (currentStage === 'expired')  return 'amber';
    return 'indigo';
  });

  // THE TRAIL. audit.js reconstructs this quote's history from the stamps
  // already on the record — the same reconstruction the job, invoice and
  // client timelines read, so no two surfaces can tell different stories.
  // This drill used to build the list by hand and printed `touch.by` raw: a
  // follow-up written by a background job rendered its provenance tag in the
  // "who" slot, and an unstamped one rendered blank instead of saying it had
  // no author. actorOf answers both, and summarize() counts the holes.
  const trail      = $derived(q ? sortEvents(auditForQuote(q, { chase })) : []);
  const trailStats = $derived(summarize(trail));

  // relativeDay never prints a year. A quote issued in 2024 and a quote whose
  // validity lapsed in 2024 both render as a bare "Tue, Mar 5" — which on the
  // one rail you read before phoning a customer about their price says the
  // opposite of the truth. Only these two cells pay for the year.
  function dayWithYear(iso) {
    const s = relativeDay(iso);
    if (!s) return String(iso || '') || '—';
    const y = String(iso || '').slice(0, 4);
    return (y && y !== String(new Date().getFullYear())) ? s + ', ' + y : s;
  }

  // ─── THE COMMIT BAR IS ONE ROW, NOT A TOOLBAR ──────────────────────────
  // Under 720px Modal hoists `primary` into the fixed footer strip and gives
  // every direct child `flex: 1 1 0; min-width: 0` — an equal share of ONE
  // row. `.comms-actions` is `display: contents`, so its three send buttons
  // are three MORE direct children on top of the stage actions: up to seven
  // at 42px each on a 375px phone. The stage decision commits; the send
  // routes become a readable row in the body. Same signal DrillShell
  // hoists on, so the two can never disagree.
  let sheetPhone = $state(false);
  $effect(() => {
    sheetPhone = isSheetViewport();
    return watchSheetViewport((v) => { sheetPhone = v; });
  });
</script>

<!-- Declared once, rendered in ONE place at a time — hero on desktop, body
     row on a phone. Two copies would be two "Text now" buttons. -->
{#snippet quoteComms()}
  <!-- A draft with no priced line has nothing to send yet: "Text now" on a $0
       quote opened Messages with a link to an empty page. Once it's out, the
       row stays for re-sends. -->
  {#if currentStage !== 'draft' || (items.length > 0 && Number(total) > 0)}
  <span class="comms-actions">
    {#if contactPhone}
      <!-- With a business number the quote goes from it (written on Send,
           logged on the thread); the phone hand-off is the quiet second.
           Without one, the phone is the only way and the only button. -->
      {#if inAppTexting()}
        {#if !primaryTexts}
          <Button variant="secondary" size="md" onclick={textQuoteInApp} disabled={smsBlocked}
            title={smsBlocked ? consentSentence(consent) : 'Write it on Send and text it from your business number'}>
            {#snippet icon()}<Icon name="messages" size={14} />{/snippet}
            {#snippet children()}Text now{/snippet}
          </Button>
        {/if}
        <Button variant={sheetPhone ? 'secondary' : 'ghost'} size="md" onclick={textQuoteNative} disabled={smsBlocked}
          title={smsBlocked ? consentSentence(consent) : "Open your phone's Messages with the quote link written in"}>
          {#snippet icon()}<Icon name="phone" size={14} />{/snippet}
          {#snippet children()}From my phone{/snippet}
        </Button>
      {:else if !primaryTexts}
      <Button
        variant="secondary"
        size="md"
        onclick={textQuoteNative}
        disabled={smsBlocked}
        title={smsBlocked ? consentSentence(consent) : "Open phone's SMS app with quote link pre-filled"}
      >
        {#snippet icon()}<Icon name="messages" size={14} />{/snippet}
        {#snippet children()}Text now{/snippet}
      </Button>
      {/if}
      <!-- A disabled button explains itself on a pointer through its title
           and nowhere at all on a thumb. The reason is the whole point of the
           refusal, so it is on the page. "via app" stays live because
           SendComposer says it again and offers the opt-out control a dead
           button cannot. -->
      {#if smsBlocked}<span class="sms-blocked">{consentSentence(consent)}</span>{/if}
    {/if}
    {#if contactEmail}
      <Button variant="secondary" size="md" onclick={emailQuote}>
        {#snippet icon()}<Icon name="mail" size={14} />{/snippet}
        {#snippet children()}Email{/snippet}
      </Button>
    {/if}
  </span>
  {/if}
{/snippet}

<Modal bind:open={() => open, (v) => { if (!v) close(); }} title="" size="xl" onclose={close}>
  {#snippet children()}
    {#if q}
      <DrillShell
        accent={accentForStage}
        avatarText={initials(contactName || 'Quote')}
        avatarColor={colorFor(contactName || 'Quote')}
        eyebrow={'Quote #' + (q.id || '—')}
        title={q.title || ((c?.name || l?.name || q?.contactName) ? contactName + (q.scope ? ' — ' + q.scope : ` — ${serviceTitleLabel().toLowerCase()} quote`) : `New ${serviceTitleLabel().toLowerCase()} quote`)}
        amount={moneyExact(total)}
        amountSub={depositAmt > 0 ? 'incl. ' + moneyExact(depositAmt) + ' deposit' : 'total'}
        bind:active={tab}
        tabs={[
          { key: 'preview',  label: 'Preview' },
          { key: 'items',    label: 'Build',     count: items.length },
          { key: 'status',   label: 'Status' },
          { key: 'message',  label: 'Send' },
          { key: 'activity', label: 'Activity' }
        ]}
        facts={[
          // "For · Hal Whitmore" under the title "Hal Whitmore — lawn care
          // quote", and "Deposit · —": two rows that said nothing new. The
          // name stays only when there's no one on it yet (that IS news);
          // the number dials; a deposit shows when there is one.
          ...(!contactName ? [{ label: 'For', value: 'No client yet' }] : []),
          { label: 'Issued',      value: q.date ? dayWithYear(q.date) : '—' },
          // Once they've said yes, how long it was open stops mattering —
          // when they said it is the fact.
          (currentStage === 'accepted' && q.acceptedAt)
            ? { label: 'Accepted', value: dayWithYear(q.acceptedAt) }
            : { label: 'Valid until', value: q.expires ? dayWithYear(q.expires) : (impliedExpiry ? dayWithYear(impliedExpiry) : '—') },
          ...(depositAmt > 0 ? [{ label: 'Deposit', value: moneyExact(depositAmt) }] : []),
          ...(contactPhone ? [{ label: 'Phone', value: formatPhone(contactPhone), href: 'tel:' + String(contactPhone).replace(/[^\d+]/g, '') }] : [])
        ]}
        menuItems={[
          ...(c ? [{ key: 'open-client', label: 'Open client', icon: 'client', onclick: () => { const to = c.id; close(); onClient?.(to); } }] : []),
          { key: 'link-client', label: c ? 'Change client…' : 'Link a client…', icon: 'client',
            onclick: () => { tab = 'items'; clientPickerOpen = true; } },
          { key: 'invoice',     label: 'Convert to invoice', icon: 'invoices', onclick: convertToInvoice },
          ...((currentStage === 'sent' || currentStage === 'viewed') ? [{
            key: 'email-follow', label: 'Email · follow-up nudge', icon: 'mail', onclick: emailFollowUp
          }] : []),
          { key: 'duplicate',   label: 'Duplicate quote',    icon: 'plus',     onclick: duplicateQuote },
          ...(siblingQuoteCount >= 1 ? [{
            key: 'bundle',
            label: 'Send this + ' + siblingQuoteCount + ' more as one link',
            icon: 'copy',
            onclick: sendBundleFromQuote
          }] : []),
          { key: 'delete',      label: 'Delete quote',       icon: 'trash',    danger: true, onclick: () => { confirmDelete = true; tab = 'status'; } }
        ]}
      >
        {#snippet statusRow()}
          <!-- ONE pill vocabulary: flat, hairline-edged, sentence case. The
               stage is a 6px dot — six tinted capsules was the chip zoo. -->
          {#each STAGES as s (s.k)}
            {#if s.k === currentStage}
              <span class="pill" data-tone={s.tone}><i class="pd"></i>{s.label}</span>
            {/if}
          {/each}
          <!-- What the customer said as they accepted (quote-fns.js). -->
          {#if currentStage === 'accepted' && q.requestedDate && q.convertedJobId == null}
            <span class="pill" data-tone="amber" title="Picked online when they accepted"><i class="pd"></i>Picked {relativeDay(q.requestedDate)}</span>
          {/if}
          <!-- Booked: the day it's on answers "wants it this week". -->
          {#if currentStage === 'accepted' && q.convertedJobId != null}
            {@const bj = (store.jobs || []).find((j) => Number(j?.id) === Number(q.convertedJobId))}
            {#if bj?.date}<span class="pill" data-tone="green"><i class="pd"></i>Booked {(d => /^(Today|Tomorrow)$/.test(d) ? d.toLowerCase() : d)(relativeDay(bj.date))}</span>{/if}
          {:else if currentStage === 'accepted' && wantsItLine(q.acceptedTiming)}
            <span class="pill" data-tone={q.acceptedTiming === 'asap' || q.acceptedTiming === 'this-week' ? 'amber' : 'neutral'}><i class="pd"></i>{wantsItLine(q.acceptedTiming)}</span>
          {/if}
          {#if currentStage === 'accepted' && q.acceptedNote}
            <span class="pill" title={q.acceptedNote}>“{q.acceptedNote.length > 60 ? q.acceptedNote.slice(0, 58) + '…' : q.acceptedNote}”</span>
          {/if}
          {#if expiryLive && expiresInDays != null}
            {#if expiresInDays < 0}
              <span class="pill" data-tone="red" title="Past its valid-until date — re-send or extend it"><i class="pd"></i>Lapsed · {inDays(Math.abs(expiresInDays))} ago</span>
            {:else if expiresInDays === 0}
              <span class="pill" data-tone="amber"><i class="pd"></i>Expires today</span>
            {:else if expiresInDays <= 7}
              <span class="pill" data-tone="amber"><i class="pd"></i>Expires in {inDays(expiresInDays)}</span>
            {/if}
          {/if}
          <!-- What's already been done about it. Until now the follow-up
               history existed only inside the Chase Queue, so the one screen
               you open before phoning a customer couldn't tell you whether
               you'd phoned them yesterday. -->
          {#if chaseTouches.length > 0}
            <span class="pill" data-tone="amber" title={'Follow-up ladder · ' + chaseTouches.length + ' touch' + (chaseTouches.length === 1 ? '' : 'es') + (chase.snoozeUntil ? ' · sleeping until ' + chase.snoozeUntil : '')}>
              <i class="pd"></i>Chased {chaseTouches.length}×{chaseDays != null && Number.isFinite(chaseDays) ? ' · ' + (chaseDays === 0 ? 'today' : chaseDays === 1 ? 'yesterday' : chaseDays + ' days ago') : ''}
            </span>
          {/if}
          {#if items.length > 0}<span class="pill">{items.length} line{items.length === 1 ? '' : 's'}</span>{/if}
          {#if hasTiers}<span class="pill" data-tone="indigo" title="The package the customer's page opens on — totals here price this configuration"><i class="pd"></i>{tierLabel(currentTier)} package</span>{/if}
          {#if optionCount > 0}<span class="pill" title="Customer-tickable add-ons on the share page">{optionCount} optional extra{optionCount === 1 ? '' : 's'}</span>{/if}
        {/snippet}

        {#snippet primary()}
          <!-- An empty draft has nothing to send or accept yet: the builder
               below is the next step, so the bar stays clear until there's a
               line on it. -->
          {#if currentStage === 'draft' && items.length > 0 && Number(total) > 0}
            <!-- A ready draft's main move is SENDING it: with a phone on file,
                 the primary button texts the link (which marks it sent).
                 "Mark as sent" is only for one that went out some other way. -->
            {#if contactPhone && !smsBlocked}
              <!-- On the Send tab the composer's own button sends this same
                   text; two blue buttons for one send was one too many. -->
              {#if tab !== 'message'}
                <Button variant="primary" size="md" onclick={inAppTexting() ? textQuoteInApp : textQuoteNative}>
                  {#snippet icon()}<Icon name="messages" size={14} />{/snippet}
                  {#snippet children()}Text quote{/snippet}
                </Button>
              {/if}
            {:else}
              <Button variant="primary" size="md" loading={busy === 'status'} onclick={() => changeStatus('sent')}>
                {#snippet icon()}<Icon name="send" size={14} />{/snippet}
                {#snippet children()}Mark as sent{/snippet}
              </Button>
            {/if}
          {/if}
          {#if currentStage !== 'accepted' && currentStage !== 'declined' && items.length > 0 && Number(total) > 0}
            <!-- For a yes that came by phone or in person; a customer's own
                 yes on their link arrives by itself. -->
            <Button variant="secondary" size="md" loading={busy === 'status'} onclick={() => changeStatus('accepted')}
                    title="They said yes by phone or in person">
              {#snippet icon()}<Icon name="check" size={14} />{/snippet}
              {#snippet children()}Mark accepted{/snippet}
            </Button>
          {/if}
          <!-- Accepted: the next thing is booking the work. Its invoice is
               made when the job is marked done, so converting to an invoice
               up front (to bill a deposit first) is the side door. -->
          {#if currentStage === 'accepted'}
            <Button variant={q.convertedJobId != null ? 'secondary' : 'primary'} size="md" onclick={bookFirstClean}
                    title={q.convertedJobId != null
                      ? 'Job #' + q.convertedJobId + ' is already booked on this quote — this schedules another visit'
                      : 'Put it on the schedule'}>
              {#snippet icon()}<Icon name="calendar" size={14} />{/snippet}
              {#snippet children()}{q.convertedJobId != null ? `Book another ${jobNoun()}` : `Book the ${jobNoun()}`}{/snippet}
            </Button>
          {/if}
          {#if currentStage === 'accepted' && !q.convertedInvoiceId}
            <Button variant="secondary" size="md" loading={busy === 'convert'} onclick={convertToInvoice}>
              {#snippet icon()}<Icon name="invoices" size={14} />{/snippet}
              {#snippet children()}{q.convertedJobId != null ? 'Invoice now' : 'Invoice first'}{/snippet}
            </Button>
          {/if}
          <!-- Under 720px the send routes move into the body — see quoteComms. -->
          {#if !sheetPhone}{@render quoteComms()}{/if}
        {/snippet}

        {#snippet children()}
          <!-- The send routes, on a phone. Full width and a 44px target,
               directly under the hero, on every tab — the same reach the hero
               row gives them on desktop, instead of a 42px sliver downstairs. -->
          {#if sheetPhone && (contactEmail || (contactPhone && (!primaryTexts || inAppTexting() || smsBlocked)))}
            <div class="sheet-comms">{@render quoteComms()}</div>
          {/if}

          {#if tab === 'preview'}
            <div class="preview-wrap">
              <div class="preview-eyebrow">
                <span class="pe-label"><Icon name="eye" size={11} /> In-app preview</span>
                {#if shareUrl()}
                  <!-- preview=1: the office looking is not the customer looking. -->
                  <a class="pe-link" href={shareUrl(true)} target="_blank" rel="noopener" onclick={ensureSharePublic}>
                    Open live customer link <Icon name="external" size={11} />
                  </a>
                {/if}
              </div>
              <div class="preview-doc">
                <QuotePublic quote={q} client={c} />
              </div>
            </div>
          {/if}

          {#if tab === 'items'}
            <!-- Linked client — surfaced FIRST so an unlinked quote is
                 obviously broken and a one-click fix is in front of Sam.
                 Quotes created via "New quote" don't get a client by default;
                 this picker is how you attach them. Once linked, the chip
                 below shows the client; click "Change" to re-link. -->
            <section class="block link-section">
              <h4>Linked client</h4>
              {#if c}
                <div class="link-row">
                  <div class="link-id">
                    <span class="link-avatar" style="background: {colorFor(c.name)}">{initials(c.name)}</span>
                    <div class="link-text">
                      <strong>{c.name}</strong>
                      <span class="dim">
                        {[c.phone && formatPhone(c.phone), c.email, c.address].filter(Boolean).join(' · ') || '—'}
                      </span>
                    </div>
                  </div>
                  <button type="button" class="link-change" onclick={() => clientPickerOpen = true}>
                    Change…
                  </button>
                </div>
              {:else if l && !clientPickerOpen}
                <!-- A quote off a lead is attached — to the lead. The amber
                     "Unlinked quote · Pick a client" here asked the owner to
                     make a client of someone who hasn't said yes yet. -->
                <div class="link-row">
                  <div class="link-id">
                    <span class="link-avatar" style="background: {colorFor(l.name || '')}">{initials(l.name || '?')}</span>
                    <div class="link-text">
                      <strong>{l.name || 'Lead'}</strong>
                      <span class="dim">Lead{[l.phone && formatPhone(l.phone), l.address].filter(Boolean).length ? ' · ' + [l.phone && formatPhone(l.phone), l.address].filter(Boolean).join(' · ') : ''}</span>
                    </div>
                  </div>
                  <button type="button" class="link-change" onclick={() => clientPickerOpen = true}>
                    Change…
                  </button>
                </div>
              {:else if !clientPickerOpen}
                <div class="link-row link-unlinked">
                  <div class="link-id">
                    <span class="link-avatar link-avatar-unlinked"><Icon name="client" size={14} /></span>
                    <div class="link-text">
                      <strong class="link-warn"><i class="pd" data-tone="amber"></i>Unlinked quote</strong>
                      <span class="dim">No client attached — the share link will read "Valued client" instead of a name.</span>
                    </div>
                  </div>
                  <button type="button" class="link-change link-change-primary" onclick={() => clientPickerOpen = true}>
                    Pick a client
                  </button>
                </div>
              {/if}
              {#if clientPickerOpen}
                <div class="client-picker">
                  <input
                    type="text"
                    class="cp-search"
                    placeholder={store.clients.length ? 'Search client name, phone, email…' : 'Customer’s name'}
                    aria-label={store.clients.length ? 'Search clients' : 'Customer’s name'}
                    autocomplete="off"
                    autocorrect="off"
                    autocapitalize="none"
                    spellcheck="false"
                    enterkeyhint="search"
                    bind:value={clientPickerQuery}
                    onkeydown={(e) => {
                      if (e.key === 'Escape') { clientPickerOpen = false; clientPickerQuery = ''; bookAfterLink = false; }
                      // Enter on a name nobody has yet adds them — the same as the button below.
                      else if (e.key === 'Enter' && clientPickerQuery.trim() && clientPickerMatches.length === 0) { e.preventDefault(); createAndLink(); }
                    }}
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
                            <Icon name="plus" size={12} /> Add “{clientPickerQuery.trim()}” as a new client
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
                    <button type="button" class="cp-cancel" onclick={() => { clientPickerOpen = false; clientPickerQuery = ''; bookAfterLink = false; }}>Cancel</button>
                  </div>
                </div>
              {/if}
            </section>

            <section class="block">

              <!-- Line items table -->
              <h4>Line items <span class="dim">· {items.length}</span></h4>
              {#if q?.spottedNote}
                <!-- Started from what the crew saw on a job: their words stay in view. -->
                <p class="spotted-note"><Icon name="eye" size={13} /><span><b>The crew spotted:</b> {q.spottedNote}</span></p>
              {/if}
              {#key quoteId}
                <QuoteTemplates {q} {items} onuse={useTemplate} />
                <AiQuoteDraft book={serviceBook} seed={q?.spottedNote ? (items.length ? '' : q.spottedNote) : (items.length === 0 ? leadSeed(l) : '')} expanded={items.length === 0} ondraft={addDraftLines} />
              {/key}
              {#if items.length === 0}
                <p class="empty-inline">No lines yet — tap a service below, or add a blank line. The customer’s copy stays empty until there’s a line on it.</p>
              {:else}
                <div class="items-table">
                  <header class="items-row items-head">
                    <span>Description</span>
                    <span class="right">Qty</span>
                    <span class="right">Rate</span>
                    <span class="right">Amount</span>
                    <span></span>
                  </header>
                  {#each items as it, i (it._key ?? i)}
                    {@const isDisc = it.kind === 'discount'}
                    {@const isOpt  = isOptionLine(it)}
                    {@const isTier = isTierLine(it)}
                    {@const activeNow = !isDisc && (isTier ? it.tier === currentTier : true) && (isOpt ? it.selected === true : true)}
                    <div class="items-row" data-line={it._key} class:is-discount={isDisc} class:is-inactive={!isDisc && !activeNow}>
                      <span class="il-desc">
                        <span class="il-desc-main">
                          {#if isDisc}<span class="disc-tag"><i class="pd" data-tone="red"></i>Discount</span>{/if}
                          <InlineEdit value={it.description || ''} onsave={(v) => saveItem(i, 'description', v)} placeholder="Description" />
                          {#if it.unit && !isDisc}<span class="dim il-unit" class:counted={!isWholeJob(it.unit)}>{it.unit}</span>{/if}
                        </span>
                        {#if !isDisc}
                          <!-- Placement — base line, one of the three packages,
                               or a customer-tickable extra. Quiet text-select;
                               the good/better/best feature's front door. -->
                          <span class="il-meta">
                            <!-- On a phone the select has to be 16px or iOS zooms
                                 the sheet on tap — which made the picker louder
                                 than the line it belongs to. The words are drawn
                                 at label size underneath; the real select sits
                                 over them, invisible, so the tap still opens the
                                 native picker. -->
                            <span class="place-wrap">
                            <span class="place-face" aria-hidden="true">{placementLabel(it)}</span>
                            <select
                              class="place-select"
                              value={placementOf(it)}
                              onchange={(e) => setPlacement(i, e.currentTarget.value)}
                              aria-label="Line placement"
                            >
                              <option value="base">Always included</option>
                              {#each QUOTE_TIERS as t (t.key)}
                                <option value={t.key}>{t.label} package</option>
                              {/each}
                              <option value="optional">Optional extra</option>
                            </select>
                            </span>
                            {#if isOpt}
                              <button
                                type="button"
                                class="pre-tick"
                                class:on={it.selected === true}
                                onclick={() => toggleOptionDefault(i)}
                                title={it.selected === true ? 'Starts ticked on the customer page — tap to start unticked' : 'Starts unticked on the customer page — tap to pre-tick it'}
                              >
                                <span class="pt-box" aria-hidden="true"><Icon name="check" size={9} /></span>
                                Pre-ticked
                              </button>
                            {/if}
                            {#if !activeNow}
                              <span class="dim il-off">{isOpt ? 'not ticked' : 'not in ' + tierLabel(currentTier)}</span>
                            {/if}
                          </span>
                        {/if}
                      </span>
                      <!-- Editable cells are wrapped so they can be pinned to
                           the same right rail as their column headers — bare
                           InlineEdits sat flush LEFT under "Qty" and "Rate". -->
                      <!-- On a phone the cell names itself by its unit: "Sq ft 1800",
                           not "Qty 1800". -->
                      <span class="il-num il-qty" data-q={!it.unit || isWholeJob(it.unit) ? 'Qty' : (u => u.charAt(0).toUpperCase() + u.slice(1))(unitPlural(it.unit))}>
                        <InlineEdit type="number" value={it.qty ?? 1} onsave={(v) => saveItem(i, 'qty', v)} format={(v) => (Number(v) || 1).toLocaleString('en-CA')} />
                      </span>
                      <!-- Flagged lines edit their MENU price (optRate) — the
                           persisted rate is 0 while inactive, and showing $0
                           would invite Sam to "fix" a price that isn't wrong. -->
                      <!-- A line with no price yet asks for one ("Add price",
                           amber) instead of reading as a $0 line. -->
                      <span class="il-num il-rate" class:needs-price={!isDisc && !Number((isTier || isOpt) ? menuRateOf(it) : it.rate)}>
                        <InlineEdit type="number" value={(isTier || isOpt) ? menuRateOf(it) : (it.rate ?? 0)} onsave={(v) => saveItem(i, 'rate', v)} format={(v) => isDisc && it.percent ? (v || 0) + '%' : (!isDisc && !Number(v) ? 'Add price' : moneyExact(v || 0))} />
                      </span>
                      <!-- A discount row prints what it actually takes off,
                           not its stored magnitude: a 10% row carries rate:10
                           and amount:0. Same two helpers the subtotal uses,
                           so the column can never disagree with the ladder. -->
                      <!-- In cents, like the subtotal under it: "$630" over "$790.00" read
                           as two different ledgers. -->
                      <span class="il-amt num right">{isDisc ? '−' + moneyCents(discountValueOf(it, grossSubtotal)) : moneyCents((isTier || isOpt) ? menuAmountOf(it) : lineAmountOf(it))}</span>
                      <button class="rm-btn" type="button" onclick={() => removeItem(i)} title="Remove"><Icon name="trash" size={12} /></button>
                    </div>
                    {#if askCount.includes(it._key)}
                      <form class="count-ask" onsubmit={(e) => { e.preventDefault(); commitCount(i, it); }}>
                        <label class="ca-label" for="ca-{it._key}">How many {unitPlural(it.unit)}?</label>
                        <input id="ca-{it._key}" class="ca-in num" type="text" inputmode="decimal" autocomplete="off" placeholder="0" enterkeyhint="done"
                          bind:value={countDraft[it._key]} use:autofocus />
                        <span class="ca-sum num">× {moneyExact(it.rate)}{parseFloat(countDraft[it._key]) > 0 ? ' = ' + moneyExact(parseFloat(String(countDraft[it._key]).replace(/,/g, '')) * Number(it.rate)) : ''}</span>
                        <button class="ca-ok" type="submit" disabled={!(parseFloat(countDraft[it._key]) > 0)}>Set</button>
                      </form>
                    {/if}
                  {/each}
                </div>
              {/if}

              <!-- ADD A SERVICE, RIGHT UNDER THE LINES. It sat under the totals,
                   so every line after the first meant scrolling past the total
                   and back. Open on an empty quote; one tap to open after that. -->
              {#if items.length > 0 && !catalogOpen}
                <button type="button" class="add-svc" onclick={() => (catalogOpen = true)}>
                  <Icon name="plus" size={14} /> Add a service
                </button>
              {:else}
                <div class="svc-pick">
                  <p class="svc-pick-head"><span>Add a service</span><span class="dim">at your price — change it on the line after</span></p>
                {#if askedSvc}
                  <!-- The service the request named, first and one tap away —
                       it was in the list below, in among a dozen others. -->
                  <button class="cat-chip cat-asked" type="button" onclick={() => addFromCatalog(askedSvc)}>
                    <span class="cat-ic"><Icon name={askedSvc.icon} size={13} /></span>
                    <span class="cat-text">
                      <!-- A lead ASKED for it; a client's quote starts from what they
                           usually have — "They asked for" over a regular's usual
                           service put words in their mouth. -->
                      <span class="cat-label">{l?.service && String(l.service).trim().toLowerCase() === String(askedSvc.label).trim().toLowerCase() ? 'They asked for' : 'Their usual:'} {askedSvc.label}</span>
                      <span class="cat-rate">{#if askedSvc.priced}{moneyExact(askedSvc.rate)} · {askedSvc.unit}{:else}<span class="dim">no price yet · {askedSvc.unit}</span>{/if}</span>
                    </span>
                    <span class="cat-plus"><Icon name="plus" size={12} /></span>
                  </button>
                {/if}
                <div class="catalog">
                  {#each serviceBook as svc (svc.key)}
                    <button class="cat-chip" type="button" onclick={() => addFromCatalog(svc)} title={svc.priced ? `${svc.label} · ${svc.unit} · ${moneyExact(svc.rate)}` : `${svc.label} · no price yet`}>
                      <span class="cat-ic"><Icon name={svc.icon} size={13} /></span>
                      <span class="cat-text">
                        <span class="cat-label">{svc.label}</span>
                        <!-- An unpriced service is "no price yet", never "$0". -->
                        <span class="cat-rate num">{#if svc.priced}{moneyExact(svc.rate)}{:else}<span class="dim">no price yet</span>{/if} <span class="dim">· {svc.unit}</span></span>
                      </span>
                      <span class="cat-plus"><Icon name="plus" size={12} /></span>
                    </button>
                  {/each}
                </div>
                  {#if items.length > 0}<button type="button" class="svc-done" onclick={() => (catalogOpen = false)}>Done adding</button>{/if}
                </div>
              {/if}

              <div class="builder-actions">
                <Button variant="ghost" size="sm" onclick={addItem}>
                  {#snippet icon()}<Icon name="plus" size={12} />{/snippet}
                  {#snippet children()}Blank line{/snippet}
                </Button>
                <!-- Discounts once there's something to take them off. -->
                {#if items.some((x) => x.kind !== 'discount')}
                  <Button variant="ghost" size="sm" onclick={() => addDiscount(false)}>
                    {#snippet icon()}<Icon name="minus" size={12} />{/snippet}
                    {#snippet children()}$ discount{/snippet}
                  </Button>
                  <Button variant="ghost" size="sm" onclick={() => addDiscount(true)}>
                    {#snippet icon()}<Icon name="minus" size={12} />{/snippet}
                    {#snippet children()}% discount{/snippet}
                  </Button>
                {/if}
              </div>


              <!-- Packages — one row per tier with ITS configuration's grand
                   total (base + that tier's lines + pre-ticked extras, less
                   discounts, plus HST — the shared computeQuoteTotals rule).
                   The marked one is what the customer's page opens on and
                   what every total below prices. -->
              {#if hasTiers}
                <div class="tier-strip" role="radiogroup" aria-label="Default package">
                  {#each tierKeys as k (k)}
                    {@const tt = computeQuoteTotals(q, items, { tier: k })}
                    {@const lineCount = items.filter(x => isTierLine(x) && x.tier === k).length}
                    <button
                      type="button"
                      class="tier-card"
                      class:active={currentTier === k}
                      role="radio"
                      aria-checked={currentTier === k}
                      onclick={() => setTier(k)}
                    >
                      <span class="tc-head">
                        <span class="tc-pick" aria-hidden="true">{#if currentTier === k}<Icon name="check" size={10} />{/if}</span>
                        <span class="tc-name">{tierLabel(k)}</span>
                        <span class="tc-total num">{moneyExact(tt.grand)}</span>
                      </span>
                      <span class="tc-sub">{lineCount} line{lineCount === 1 ? '' : 's'}{currentTier === k ? ' · customer opens here' : ''}</span>
                    </button>
                  {/each}
                </div>
                <p class="dim">The customer picks their package on the quote page — the totals below price the {tierLabel(currentTier)} package.</p>
              {/if}

              <!-- Totals summary + deposit ladder
                   When the quote has a deposit %, we surface the upfront and
                   balance amounts here so Sam sees exactly what the customer
                   will see on the share. -->
              <div class="totals-card">
                <div class="tot-row"><span>Subtotal</span><span class="num">{moneyCents(grossSubtotal)}</span></div>
                {#if discountAmt > 0}<div class="tot-row tot-discount"><span>Discount</span><span class="num">−{moneyCents(discountAmt)}</span></div>{/if}
                {#if includesHst}<div class="tot-row"><span>{hstLabel}</span><span class="num">{moneyCents(hst)}</span></div>{/if}
                <div class="tot-row tot-grand"><span>Total</span><span class="num">{moneyCents(total)}</span></div>
                <!-- An override means the ladder above no longer explains the
                     number below it. Say so rather than printing parts that
                     don't add up to the total the customer will be shown. -->
                {#if q.totalOverride != null && Math.abs(computed.grand - total) >= 0.02}
                  <div class="tot-note"><i class="pd" data-tone="amber"></i>Total override in force — the lines add to {moneyExact(computed.grand)}</div>
                {/if}
                {#if depositAmt > 0}
                  <div class="tot-row tot-deposit"><span>Deposit{depositPct > 0 ? ` (${depositPct}%)` : ''}</span><span class="num">{moneyCents(depositAmt)}</span></div>
                  <div class="tot-row tot-balance"><span>Balance on completion</span><span class="num">{moneyCents(balanceAmt)}</span></div>
                {/if}
              </div>

            </section>

            <!-- Pricing terms — deposit ladder, validity window, override.
                 Its own ruled section so the builder reads: WHO → WHAT → HOW MUCH. -->
            <section class="block">
              <h4>Deposit</h4>
              <p class="dim">Percentage of the grand total billed upfront. Leave 0 for no deposit.</p>
              <div class="dep-row">
                <InlineEdit
                  type="number"
                  value={q?.depositPct ?? 0}
                  onsave={(v) => {
                    const pct = Math.max(0, Math.min(100, Number(v) || 0));
                    const dep = Math.round((Number(total) || 0) * pct) / 100;
                    const bal = Math.round(((Number(total) || 0) - dep) * 100) / 100;
                    updateQuote(quoteId, { depositPct: pct, deposit: dep, balance: bal });
                  }}
                  format={(v) => (Number(v) || 0) + '%'}
                  placeholder="0"
                />
                {#if Number(q?.depositPct) > 0}
                  <span class="dim num dep-math">
                    <span class="nowrap">= {moneyExact(depositAmt)} upfront</span>
                    <span class="nowrap">· {moneyExact(balanceAmt)} on completion</span>
                  </span>
                {/if}
              </div>

              <h4 class="mt">Valid until</h4>
              <p class="dim">The customer can accept until this date. Left blank, a quote is good for 30 days from the day it was issued.</p>
              <div class="dep-row">
                <InlineEdit type="date" value={q.expires || ''} onsave={saveExpires} placeholder="30 days from issue" format={(v) => v ? dayLabel(v) : '30 days from issue'} />
                <!-- How far off, not the date again: beside "Fri, Nov 6, 2026"
                     it printed "Fri, Nov 6". -->
                {#if expiresInDays != null}<span class="dim nowrap">{expiresInDays > 0 ? 'in ' + inDays(expiresInDays) : expiresInDays === 0 ? 'today' : inDays(-expiresInDays) + ' ago'}</span>{/if}
              </div>

              <h4 class="mt">Set the total yourself</h4>
              <p class="dim">Leave blank and it adds up the lines and {taxLabel() || 'tax'} for you.{#if hasTiers || optionCount > 0}{' '}A set total freezes the price, so package choice and optional extras are turned off on the customer page while one is set.{/if}</p>
              <InlineEdit type="number" value={q.totalOverride ?? ''} onsave={saveOverride} placeholder="Auto" format={(v) => v == null || v === '' ? 'Auto' : moneyExact(v)} />
            </section>

            <!-- Customer-facing copy — what they read on the share doc. -->
            <section class="block">
              <div class="two-col">
                <div>
                  <h4>Customer notes</h4>
                  <p class="dim">Shown in the preview — and on their copy.</p>
                  <InlineEdit type="textarea" value={q.notes || ''} onsave={saveNotes} placeholder="e.g. Estimated 4-hour service window" />
                  <!-- The field that was missing. A quote is where pricing
                       reasoning gets written down — "can drop to $850 if he
                       pushes", "he haggled last time" — and until now the only
                       box on this page went straight onto the document the
                       customer opens. This one is read by nothing public: not
                       QuotePublic, not the share mint, not the invoice
                       conversion at :782 (which copies `notes`, and only
                       `notes`). Written through the same generic updateQuote()
                       patch, so it exists only once someone types in it. -->
                  <h4 class="mt">Internal notes</h4>
                  <p class="dim">Only your team sees this. Never on their copy.</p>
                  <InlineEdit type="textarea" value={q.internalNotes || ''} onsave={saveInternalNotes} placeholder="e.g. haggled last time — hold the price" />
                </div>
                <div>
                  <h4>Terms</h4>
                  <p class="dim">Shown in the preview.</p>
                  <InlineEdit type="textarea" value={q.terms || ''} onsave={saveTerms} placeholder="Payment due upon completion. 30-day validity." />
                </div>
              </div>

              <!-- Structured bullets ("What's included" / "Specialized method").
                   Sam types one bullet per line — the preview renders them as
                   a chevron list, matching the polish of the source proposal
                   PDFs. Optional title field renames the section header. -->
              <h4 class="mt">What's included · bullet list</h4>
              <p class="dim">One bullet per line. Shows as a clean chevron list on the customer share.</p>
              <div class="bullets-form">
                <label class="bf-row">
                  <span class="bf-label">Section title</span>
                  <InlineEdit
                    value={q.bulletsTitle || ''}
                    onsave={(v) => updateQuote(quoteId, { bulletsTitle: v || null })}
                    placeholder="What's included"
                  />
                </label>
                <label class="bf-row bf-textarea">
                  <span class="bf-label">Bullets</span>
                  <InlineEdit
                    type="textarea"
                    value={Array.isArray(q.bullets) ? q.bullets.join('\n') : ''}
                    onsave={(v) => {
                      const lines = String(v || '').split('\n').map(l => l.trim()).filter(Boolean);
                      updateQuote(quoteId, { bullets: lines });
                    }}
                    placeholder={bulletsExample}
                  />
                </label>
                {#if tradeScope.length > 0 && !(Array.isArray(q.bullets) && q.bullets.length > 0)}
                  <!-- Fills the box with the trade's usual list for this
                       business to edit. Only on a tap: it's printed on the
                       customer's copy, so nothing lands there unseen. -->
                  <div class="bf-use">
                    <Button variant="secondary" size="sm" onclick={() => updateQuote(quoteId, { bullets: [...tradeScope] })}>
                      {#snippet children()}Start from the usual list{/snippet}
                    </Button>
                    <span class="dim">{tradeScope.length} lines — edit them after</span>
                  </div>
                {/if}
              </div>
            </section>
          {/if}

          {#if tab === 'status'}
            <!-- The brain, pipeline-aware: their last text parsed while the
                 quote sits out — "thursday works" is your close signal. -->
            {#if c}
              <ThreadIntel clientId={c.id} context="quote" />
            {/if}
            <section class="block">
              <h4>Move to stage</h4>
              <div class="stages">
                {#each STAGES as s (s.k)}
                  <button
                    type="button"
                    class="stage"
                    class:active={currentStage === s.k}
                    data-tone={s.tone}
                    disabled={busy === 'status'}
                    onclick={() => changeStatus(s.k)}
                  >
                    <i class="pd"></i>{s.label}
                  </button>
                {/each}
              </div>

              <h4 class="mt">Convert</h4>
              <Button variant="primary" size="md" loading={busy === 'convert'} onclick={convertToInvoice} disabled={!!q.convertedInvoiceId}>
                {#snippet children()}{q.convertedInvoiceId ? 'Already invoiced · #' + q.convertedInvoiceId : 'Convert to invoice'}{/snippet}
              </Button>

              <h4 class="mt">Danger</h4>
              {#if confirmDelete}
                <ConfirmInline
                  bind:open={confirmDelete}
                  label="Delete this quote permanently?"
                  confirmLabel="Delete"
                  onconfirm={doDelete}
                  danger={true}
                />
              {:else}
                <Button variant="danger" size="md" onclick={() => confirmDelete = true}>
                  {#snippet children()}Delete quote{/snippet}
                </Button>
              {/if}
            </section>
          {/if}

          {#if tab === 'message'}
            {#if contactPhone}
              <SendComposer
                toPhone={contactPhone}
                toName={contactName}
                context={{ name: c ? greetClient(c) : greetName(contactName), total: moneyExact(total) }}
                clientId={c?.id}
                leadId={l?.id}
                initialBody={smsBody}
                onSent={async (info) => {
                  // A STAGED reminder has not been sent to anyone — a human
                  // fires it later — so it must not stamp the quote as Sent.
                  // Filing a draft as sent on a message nobody has read drops
                  // it out of the draft queue and into the follow-up queue for
                  // a conversation that never happened.
                  if (info?.scheduled) return;
                  // After the text goes out, stamp the quote as Sent (if it
                  // was still a draft). Saves the second click.
                  const cur = String(q?.status || 'draft');
                  if (cur === 'draft') {
                    try { await setQuoteStatus(quoteId, 'sent'); }
                    catch (e) {
                      // The text went out but the quote is still filed as a
                      // draft — say so, or it silently drops out of the
                      // sent-quote follow-up queue.
                      console.warn('[quote] auto status-to-sent failed', e);
                      toast.warn('Sent — but the quote is still marked draft');
                    }
                  }
                }}
              />
            {:else}
              <!-- Not a dead end: no phone ≠ no way to send. Offer the email
                   path inline, or the client record to fix the missing number. -->
              <div class="empty">
                <p>No phone for this customer yet. {canSendLink() ? 'Send the link' : 'Copy the link and send it'} any way you like.</p>
                <Button variant="secondary" size="md" onclick={copyShareLink}>
                  {#snippet icon()}<Icon name="link" size={14} />{/snippet}
                  {#snippet children()}{canSendLink() ? 'Send the quote link…' : 'Copy the quote link'}{/snippet}
                </Button>
                {#if contactEmail}
                  <Button variant="ghost" size="md" onclick={emailQuote}>
                    {#snippet icon()}<Icon name="mail" size={14} />{/snippet}
                    {#snippet children()}Email it{/snippet}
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
            <!-- The headline says up front how much of the story is provable:
                 a trail that counts its own holes is the only kind worth
                 reading. Same shape as the job and invoice trails. -->
            {#if trail.length > 0}
              <p class="trail-sum">
                <span class="nowrap">{trailStats.total} event{trailStats.total === 1 ? '' : 's'}</span>
                {#if trailStats.gaps > 0}
                  <span class="nowrap trail-gaps"><i class="pd" data-tone="amber"></i>{trailStats.gaps} hole{trailStats.gaps === 1 ? '' : 's'} in the record</span>
                {/if}
              </p>
            {/if}
            <ActivityFeed events={trail} emptyLabel="Nothing logged yet — sending, viewing and accepting this quote all stamp here." />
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

<QuickScheduleModal
  bind:open={scheduleModalOpen}
  clientId={scheduleSeed.clientId}
  suggestedTotal={scheduleSeed.total}
  suggestedService={scheduleSeed.service}
  suggestedSoldBy={scheduleSeed.soldBy}
  suggestedDate={q?.convertedJobId == null ? (q?.requestedDate || soonDay(q?.acceptedTiming)) : ''}
  suggestedNote={q?.acceptedNote || ''}
  title={q?.convertedJobId != null ? 'Book another ' + jobNoun() : 'Book the ' + jobNoun()}
  subtitle="From quote #{q?.id}"
  onscheduled={async ({ jobId } = {}) => {
    scheduleModalOpen = false;
    const invoiceLinked = q?.convertedJobId == null ? (q?.convertedInvoiceId ?? null) : null;
    // Close the ring BEFORE the drill closes — `q` is read inside.
    try { await linkBookedJobToQuote(jobId); }
    catch (e) {
      console.warn('[bookFirstClean] quote ⇄ job cross-stamp failed', e);
      toast.error("Booked, but couldn't link it to the quote — check the invoice before billing");
      close();
      return;
    }
    // The sheet already said "Scheduled"; only the invoice link is news.
    if (invoiceLinked != null) toast.success('Linked to invoice #' + invoiceLinked);
    close();
  }}
  oncancel={() => { scheduleModalOpen = false; }}
/>

<style>
  .comms-actions { display: contents; }
  /* The refusal, in provenance ink: it explains a control, it is not one.
     Full-basis so it takes its own line in both wrapping rows this snippet
     renders into (the hero's .primary-slot and the phone's .sheet-comms)
     instead of squeezing the send buttons. */
  .sms-blocked { flex-basis: 100%; min-width: 0; font-size: var(--t-xs); color: var(--ink-3); }
  /* The send routes as a body row — phones only (the block that renders it
     is gated on the same sheet signal). Open, hairline-ruled, no fill. */
  /* Equal house buttons in a grid — the same shape as the invoice drill's
     send routes — instead of a ragged row of two weights. A consent notice
     takes the full width. */
  .sheet-comms {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(100px, 1fr));
    align-items: stretch;
    gap: var(--s-2);
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  .sheet-comms :global(button) { min-height: 44px; }
  .sheet-comms :global(.btn) { width: 100%; justify-content: center; }
  .sheet-comms .sms-blocked { grid-column: 1 / -1; }
  .preview-wrap { display: flex; flex-direction: column; gap: var(--s-3); }
  /* The document's own lane. On desktop it is a plain block that the doc
     centres itself inside (`.doc` carries max-width + margin-inline:auto), so
     this wrapper changes nothing; on a phone it becomes the one legitimate
     sideways scroller in the app — see the phone block. */
  .preview-doc { min-width: 0; }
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
    font-size: var(--t-label);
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
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    text-decoration: none;
    padding: 4px 8px;
    border-radius: var(--r-sm);
    white-space: nowrap;
    transition: all var(--d-fast) var(--ease-out);
  }
  .pe-link:hover { color: var(--ink-0); background: var(--bg-3); }

  /* ── One dot vocabulary. Tone is a 6px dot — never a filled capsule. ── */
  .pd {
    display: inline-block; flex: none;
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-3);
  }
  .pd[data-tone="red"]   { background: var(--negative); }
  .pd[data-tone="amber"] { background: var(--amber); }

  /* ONE pill vocabulary — flat, hairline-edged, sentence case. */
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
    white-space: nowrap; /* "Expires in 5d" is one atomic unit */
  }
  /* One cobalt + the three semantics. Draft and Sent used to be an indigo
     and a violet dot — two more hues in a one-accent room; the word beside
     the dot is what names the stage. */
  .pill[data-tone="green"]  .pd { background: var(--green); }
  .pill[data-tone="indigo"] .pd { background: var(--cwc-cobalt-2); }
  .pill[data-tone="violet"] .pd { background: var(--cwc-cobalt-2); }
  .pill[data-tone="amber"]  .pd { background: var(--amber); }
  .pill[data-tone="red"]    .pd { background: var(--negative); }

  .right { text-align: right; }

  /* Editorial sections (.grid-2 / .block / .block h4) and the trail
     headline (.trail-sum) live in DrillShell — one grammar, one place,
     shared by every drill inside the shell. */
  .dim { color: var(--ink-3); font-size: var(--t-sm); }
  .nowrap { white-space: nowrap; }
  .empty-inline { margin: 0; color: var(--ink-3); font-size: var(--t-sm); }

  /* Quick facts (for / issued / valid until / deposit) live in DrillShell —
     one rail shared by every drill. */

  /* ── Line items read as a ledger: hairline rules only, right-aligned
     tabular figures, no per-row card border or fill. ── */
  .items-table { display: flex; flex-direction: column; }
  .count-ask {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 10px;
    padding: 8px 0 12px;
    border-bottom: 1px solid var(--line);
  }
  .ca-label { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  @media (max-width: 720px) { .ca-label { flex-basis: 100%; } .ca-ok { margin-left: auto; } }
  .ca-in {
    width: 110px;
    min-height: 40px;
    padding: 0 12px;
    border: 1px solid var(--accent-edge);
    border-radius: var(--r-md);
    background: var(--bg-2, rgba(15, 23, 42, 0.036));
    color: var(--ink-0);
    font: inherit;
    font-size: 16px;
  }
  .ca-in:focus { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  .ca-sum { font-size: var(--t-sm); color: var(--ink-2); }
  .ca-ok {
    min-height: 40px;
    padding: 0 16px;
    border: none;
    border-radius: var(--r-pill);
    background: var(--accent-solid);
    color: #fff;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    cursor: pointer;
  }
  .ca-ok:disabled { opacity: 0.45; cursor: default; }
  .items-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 60px 100px 110px 28px;
    gap: var(--s-3);
    align-items: center;
    padding: 8px 6px;
    border-radius: 0;
    background: transparent;
    border: none;
    border-top: 1px solid var(--line);
    min-height: 44px;
    font-size: var(--t-sm);
  }
  .items-head { color: var(--ink-3); font-size: var(--t-label); font-weight: 600; text-transform: none; letter-spacing: 0.01em; background: transparent; border: none; padding: 4px 6px; min-height: 0; }
  /* Qty / Rate / Amount all land on their own column's right edge, so the
     header row and every value below it read down one rail. */
  .il-num { display: flex; justify-content: flex-end; align-items: center; min-width: 0; }
  .il-amt { min-width: 0; }
  .rm-btn {
    appearance: none; background: transparent; border: none; color: var(--ink-3); cursor: pointer;
    width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center;
    border-radius: 4px; transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .rm-btn:hover { color: var(--negative); background: var(--bg-3); }

  .stages { display: flex; gap: 6px; flex-wrap: wrap; }
  .stage {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line-2);
    color: var(--ink-2);
    padding: 6px 14px;
    border-radius: var(--r-md);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .stage:hover { background: var(--bg-3); color: var(--ink-0); }
  /* Six tinted actives was the chip zoo. One selected treatment — a raised
     neutral fill — and the stage's identity stays in its dot. */
  .stage.active { color: var(--ink-0); background: var(--bg-3); border-color: var(--line-3); }
  .stage[data-tone="indigo"] .pd { background: var(--cwc-cobalt-2); }
  .stage[data-tone="violet"] .pd { background: var(--cwc-cobalt-2); }
  .stage[data-tone="amber"]  .pd { background: var(--amber); }
  .stage[data-tone="green"]  .pd { background: var(--green); }
  .stage[data-tone="red"]    .pd { background: var(--negative); }

  .empty {
    padding: var(--s-7); text-align: center; color: var(--ink-3);
    display: flex; flex-direction: column; align-items: center; gap: var(--s-3);
  }
  .empty p { margin: 0; }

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
  /* The asked-for service: its own tinted row above the list. */
  .cat-chip.cat-asked {
    width: 100%;
    border: 1px solid var(--accent-edge);
    border-radius: var(--r-md);
    background: color-mix(in srgb, var(--accent) 9%, transparent);
    padding: 9px 12px;
    margin: var(--s-2) 0 var(--s-1);
  }
  .cat-chip.cat-asked .cat-plus { color: var(--accent); }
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

  /* ───────── Builder + totals ─────────
     The totals stop being a card and become the ledger's own footer: a
     hairline rule above, figures on the same right rail as the line
     amounts, so the table visibly proves the hero's number. */
  /* One quiet row under the service list: blank line, $ off, % off. */
  .builder-actions { display: flex; gap: 2px 4px; flex-wrap: wrap; margin-top: var(--s-1, 4px); }
  .totals-card {
    margin-top: var(--s-4);
    /* The right rail is the AMOUNT column's edge, not the table's edge: the
       amount track is followed by a 12px gap, the 28px remove-button track
       and the row's own 6px padding. Without that 46px the totals sat 46px
       right of the figures they are supposed to prove. */
    padding: var(--s-3) 46px 0 6px;
    border: none;
    border-top: 1px solid var(--line-2);
    border-radius: 0;
    background: transparent;
    display: flex;
    flex-direction: column;
    gap: 6px;
    align-self: flex-end;
    width: 100%;
    max-width: 366px;
    margin-left: auto;
  }
  .tot-row { display: flex; justify-content: space-between; font-size: var(--t-sm); color: var(--ink-3); gap: var(--s-5); }
  .tot-row > span { white-space: nowrap; } /* money + label are atomic units */
  .tot-row > span:last-child { color: var(--ink-1); font-variant-numeric: tabular-nums; }
  /* Ink-first money — the leading minus already says "subtracted"; a red
     figure in a totals stack just fights the grand total for attention. */
  .tot-row.tot-discount > span:last-child { color: var(--ink-1); }
  .tot-row.tot-grand {
    padding-top: var(--s-2);
    border-top: 1px solid var(--line);
    margin-top: 4px;
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-2);
  }
  /* Ink-first money — tone lives in the status pill, not the number. */
  .tot-row.tot-grand span:last-child { color: var(--ink-0); }
  .tot-row.tot-deposit {
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px dashed var(--line);
  }
  .tot-row.tot-deposit span:first-child  { color: var(--ink-1); font-weight: 600; }
  .tot-row.tot-deposit span:last-child   { color: var(--ink-0); font-weight: 600; }
  .tot-row.tot-balance span:first-child  { color: var(--ink-3); }
  .tot-row.tot-balance span:last-child   { color: var(--ink-1); font-weight: 600; }
  /* Reconciliation note — printed only when an override makes the ladder
     stop explaining the total. Plain text with a tone dot, never a capsule. */
  .tot-note {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    padding-top: var(--s-2);
    margin-top: 2px;
    border-top: 1px solid var(--line);
  }
  .dep-row {
    display: flex;
    align-items: baseline;
    gap: var(--s-3);
    flex-wrap: wrap;
  }
  /* Deposit math wraps BETWEEN its two units, never inside one. */
  .dep-math { display: inline-flex; flex-wrap: wrap; gap: 2px 6px; }
  /* Bullets editor — paired with the "What's included" preview block */
  .bullets-form {
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    margin-top: var(--s-2);
  }
  .bf-row {
    display: grid;
    grid-template-columns: 120px minmax(0, 1fr);
    gap: var(--s-3);
    align-items: center;
  }
  .bf-row.bf-textarea { align-items: flex-start; }
  .bf-use { display: flex; align-items: center; gap: var(--s-3); flex-wrap: wrap; padding-left: calc(120px + var(--s-3)); }
  @media (max-width: 720px) { .bf-use { padding-left: 0; } }
  .bf-label {
    font-size: var(--t-label);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-3);
  }

  /* Items table additions — a discount line is marked by a dot + word, not
     a red wash across the row. */
  .il-desc { display: flex; flex-direction: column; align-items: stretch; gap: 3px; min-width: 0; }
  .il-desc-main { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }

  /* ── Placement row — the good/better/best + optional controls ──────────
     Quiet by design: a text-styled select and, for extras, a mini pre-tick
     toggle. They sit UNDER the description so the ledger's four columns
     stay a ledger. */
  .il-meta { display: inline-flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
  .place-select {
    appearance: none;
    -webkit-appearance: none;
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    padding: 2px 18px 2px 6px;
    margin-left: -6px;   /* optical align with the description text */
    max-width: 100%;
    cursor: pointer;
    /* Tiny inline chevron so the select reads as a control without a box. */
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='5' viewBox='0 0 8 5'%3E%3Cpath d='M1 1l3 3 3-3' fill='none' stroke='%23888f9c' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 5px center;
    transition: border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out), background-color var(--d-fast) var(--ease-out);
  }
  /* Desktop: the wrapper steps aside so the select is the flex item it was
     (as a flex item of its own it clipped to "Always include"). */
  .place-wrap { display: contents; }
  .place-face { display: none; }
  .place-select:hover { color: var(--ink-1); border-color: var(--line-2); background-color: var(--bg-3); }
  .place-select:focus-visible { outline: 2px solid var(--cwc-cobalt-2); outline-offset: 1px; }
  .pre-tick {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    background: transparent;
    border: none;
    padding: 2px 4px;
    border-radius: var(--r-sm);
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out);
  }
  .pre-tick:hover { color: var(--ink-1); }
  .pre-tick:focus-visible { outline: 2px solid var(--cwc-cobalt-2); outline-offset: 1px; }
  .pt-box {
    width: 13px; height: 13px;
    border-radius: 4px;
    border: 1px solid var(--line-3);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: transparent;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .pre-tick.on { color: var(--ink-1); }
  .pre-tick.on .pt-box { background: var(--accent-solid); border-color: var(--accent-solid); color: #fff; }
  .il-off { font-size: var(--t-xs); white-space: nowrap; }
  /* A line the selected configuration doesn't bill — present, priced, dim.
     The menu amount stays legible (it's real money, just not in THIS total). */
  .items-row.is-inactive .il-desc-main,
  .items-row.is-inactive .il-qty,
  .items-row.is-inactive .il-rate { opacity: 0.55; }
  .il-rate.needs-price :global(*) { color: var(--amber); font-weight: 600; }
  .items-row.is-inactive .il-amt { color: var(--ink-3); }

  /* ── Package strip — one card per tier, the true objects of the feature ── */
  .tier-strip {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
    gap: var(--s-3);
    margin-top: var(--s-3);
  }
  .tier-card {
    appearance: none;
    font: inherit;
    text-align: left;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 10px 12px;
    min-height: 44px;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    background: transparent;
    color: var(--ink-1);
    transition: border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .tier-card:hover { background: var(--bg-3); border-color: var(--line-3); }
  .tier-card.active { border-color: var(--accent); background: var(--bg-2); }
  .tier-card:focus-visible { outline: 2px solid var(--cwc-cobalt-2); outline-offset: 2px; }
  .tc-head { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .tc-pick {
    width: 15px; height: 15px;
    flex-shrink: 0;
    border-radius: 50%;
    border: 1.5px solid var(--line-3);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: #fff;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .tier-card.active .tc-pick { background: var(--accent-solid); border-color: var(--accent-solid); }
  .tc-name { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tc-total { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .tc-sub { font-size: var(--t-xs); color: var(--ink-3); padding-left: 22px; }

  .disc-tag {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    background: transparent;
    border: none;
    padding: 1px 0;
    border-radius: 0;
    letter-spacing: 0.01em;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 0 var(--s-6); }
  .two-col > div + div { border-left: 1px solid var(--line); padding-left: var(--s-6); }
  .two-col > div { min-width: 0; display: flex; flex-direction: column; gap: var(--s-2); }
  @media (max-width: 720px) {
    .two-col { grid-template-columns: minmax(0, 1fr); gap: var(--s-4); }
    .two-col > div + div { border-left: none; padding-left: 0; padding-top: var(--s-4); border-top: 1px solid var(--line); }
    .catalog { grid-template-columns: minmax(0, 1fr); }
    /* Line-item rows on phones — desc across row 1, then qty · rate ·
       amount as three real columns on row 2 with the delete button spanning
       both rows at the right. (They used to be placed in ONE cell — three
       grid children explicitly assigned to column 1 / row 2 — so qty, rate
       and the amount painted on top of each other on every phone.) */
    .items-row {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) 44px;
      grid-template-rows: auto auto;
      gap: 4px 8px;
      padding: 10px 12px;
    }
    .rm-btn { width: 44px; height: 44px; }
    .items-row > .il-desc { grid-column: 1 / 4; grid-row: 1; }
    /* The line's name is what the owner reads down the list — body size,
       not the figures' size. */
    .il-desc-main { font-size: var(--t-base); font-weight: 500; }
    /* "Sq ft 1,800" already names the unit on the row below. */
    .il-unit.counted { display: none; }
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
    /* Placement controls at thumb height. */
    .place-wrap { position: relative; display: inline-flex; align-items: center; min-height: 44px; border-radius: var(--r-sm); }
    .place-face {
      display: inline-block;
      font-size: var(--t-label);
      font-weight: 500;
      color: var(--ink-3);
      padding-right: 16px;
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='5' viewBox='0 0 8 5'%3E%3Cpath d='M1 1l3 3 3-3' fill='none' stroke='%23888f9c' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
      background-repeat: no-repeat;
      background-position: right 3px center;
    }
    .place-select { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; padding: 0; opacity: 0; font-size: 16px; }
    .place-wrap:has(.place-select:focus-visible) { outline: 2px solid var(--cwc-cobalt-2); outline-offset: 1px; }
    .pre-tick { min-height: 44px; }
    .tier-strip { grid-template-columns: minmax(0, 1fr); }
    .tier-card { min-height: 56px; padding: 12px 14px; }
    .bf-row { grid-template-columns: minmax(0, 1fr); gap: 4px; }
    .bf-label { font-size: var(--t-label); }
    /* Same idea on a phone — the amount column now ends 64px in from the
       row's right edge (12px row padding + 44px delete track + 8px gap). */
    .totals-card { max-width: none; margin-left: 0; align-self: stretch; padding-right: 64px; }
    .dep-row { gap: var(--s-2); }

    /* Preview — the public quote doc can be wider than a phone; contain it
       in its own momentum scroller instead of dragging the sheet sideways.
       The eyebrow (and its "open live link") stays put — only the document
       travels, under the app's standard right-edge fade so the sideways
       scroll is visible rather than discovered. */
    .preview-doc {
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-x: contain;
      mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
      -webkit-mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
    }
    .preview-eyebrow { flex-wrap: wrap; }
    .pe-link { min-height: 44px; padding: 6px 10px; }

    /* Stage buttons — the main mobile workflow control; each fills its
       share of the row at thumb height. */
    .stage { min-height: 44px; padding: 10px 16px; flex: 1 1 auto; }

    /* Touch floors — client linker + picker match the invoice drill. */
    .link-change { min-height: 44px; padding: 10px 16px; }
    .cp-search { min-height: 44px; font-size: var(--t-md); } /* 16px stops iOS focus-zoom */
    .cp-item { min-height: 48px; }
    .cp-create, .cp-cancel { min-height: 44px; }
  }

  /* Sub-tweak (page-local, not a system breakpoint): on the narrowest phones
     the three row-2 tracks stop being equal. Qty is a single digit; rate and
     amount are money and lose their last character first, so qty gives its
     share to them. The totals rail follows the row's new geometry
     (8px padding + 44px delete track + 6px gap). Same rule in the invoice
     builder — the two tables are one component in two files. */
  @media (max-width: 480px) {
    /* Equal thirds again: a count is no longer one digit ("Sq ft 1800"),
       and the shrunken first track ran its pencil into "Rate". */
    .items-row {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) 44px;
      column-gap: 6px;
      padding: 10px 8px;
    }
    .totals-card { padding-right: 58px; }
  }

  /* ───────── Client linker (top of Build tab) ───────── */
  /* Compound on .block so the tighter gap always beats DrillShell's shared
     block grammar, whichever order the two stylesheets land in. */
  .block.link-section { gap: var(--s-2); }
  /* Client identity — a true floating object (it owns the picker), so it
     keeps a card. Flat panel fill + hairline; "unlinked" is an amber DOT on
     the sentence, not an amber wash across the row. */
  .link-row {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    padding: 12px var(--s-4);
    border-radius: var(--r-xl);
    border: 1px solid var(--line);
    background: var(--panel-fill);
  }
  .link-id { display: flex; align-items: center; gap: var(--s-3); flex: 1; min-width: 0; }
  .link-avatar {
    width: 32px; height: 32px;
    border-radius: 50%;
    color: white;
    font-weight: 600;
    font-size: var(--t-label);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .link-avatar-unlinked {
    background: var(--bg-3);
    color: var(--ink-3);
    border: 1px solid var(--line-2);
  }
  .link-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
  .link-text strong { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .link-warn { display: inline-flex; align-items: center; gap: 7px; }
  .link-text .dim {
    font-size: var(--t-label);
    color: var(--ink-3);
    font-style: normal;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .link-change {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    padding: 6px 12px;
    border-radius: var(--r-pill);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
    flex-shrink: 0;
  }
  .link-change:hover { background: var(--bg-3); color: var(--ink-0); }
  /* CARBON: the fix-it CTA is cobalt — the amber tint on the row already
     says "broken"; the button says "act". One accent, period. */
  .link-change.link-change-primary {
    background: var(--accent-solid);
    color: white;
    border-color: var(--accent-solid);
  }
  .link-change.link-change-primary:hover { background: var(--accent-solid-hover); border-color: var(--accent-solid-hover); }

  .client-picker {
    margin-top: var(--s-2);
    padding: var(--s-3);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    background: var(--bg-1);
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
  }
  .cp-search {
    appearance: none;
    background: var(--bg-2);
    border: 1px solid var(--line-2);
    color: var(--ink-0);
    padding: 10px 12px;
    border-radius: var(--r-sm);
    font: inherit;
    font-size: var(--t-sm);
    outline: none;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .cp-search:focus { border-color: var(--accent); }
  .cp-list {
    list-style: none;
    padding: 0;
    margin: 0;
    max-height: 280px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .cp-item {
    width: 100%;
    appearance: none;
    background: transparent;
    border: 1px solid transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
    padding: 8px 10px;
    border-radius: var(--r-sm);
    display: flex;
    align-items: center;
    gap: var(--s-3);
    transition: all var(--d-fast) var(--ease-out);
  }
  .cp-item:hover { background: var(--bg-3); border-color: var(--line-2); }
  .cp-avatar {
    width: 28px; height: 28px;
    border-radius: 50%;
    color: white;
    font-weight: 600;
    font-size: var(--t-xs);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .cp-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
  .cp-text strong { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .cp-text .dim {
    font-size: var(--t-label);
    color: var(--ink-3);
    font-style: normal;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cp-empty {
    padding: var(--s-3);
    text-align: center;
    color: var(--ink-3);
    font-size: var(--t-sm);
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    align-items: center;
  }
  .cp-create {
    appearance: none;
    background: var(--accent-solid);
    border: 1px solid var(--accent-solid);
    color: white;
    padding: 8px 14px;
    border-radius: var(--r-md);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    transition: background var(--d-fast) var(--ease-out);
  }
  .cp-create:hover { background: var(--accent-solid-hover); }
  .cp-foot { display: flex; justify-content: flex-end; }
  .cp-cancel {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line);
    color: var(--ink-2);
    padding: 6px 14px;
    border-radius: var(--r-pill);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 600;
    cursor: pointer;
  }
  .cp-cancel:hover { background: var(--bg-3); color: var(--ink-0); }
  .spotted-note { margin: 0 0 var(--s-3); display: flex; gap: 8px; align-items: baseline; font-size: var(--t-sm); color: var(--ink-1); line-height: 1.5; padding: 10px 12px; border: 1px solid var(--line-2); border-radius: var(--r-md); background: var(--bg-1); }
  .spotted-note b { color: var(--ink-0); font-weight: 600; }
  /* Add a service, under the lines. */
  .add-svc { appearance: none; width: 100%; display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 48px; margin: var(--s-3) 0 var(--s-2); border: 1px dashed var(--line-2); border-radius: var(--r-md); background: transparent; color: var(--ink-1); font: inherit; font-size: var(--t-sm); font-weight: 600; cursor: pointer; transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out); }
  .add-svc:hover { background: var(--bg-1); border-color: var(--ink-4, var(--line-2)); color: var(--ink-0); }
  .add-svc:focus-visible, .svc-done:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .svc-pick { margin: var(--s-3) 0 var(--s-2); display: flex; flex-direction: column; gap: var(--s-2); }
  .svc-pick-head { margin: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; font-size: var(--t-sm); }
  .svc-pick-head > span:first-child { font-weight: 600; color: var(--ink-0); }
  .svc-pick-head .dim { font-size: var(--t-xs); }
  .svc-done { appearance: none; align-self: flex-end; background: none; border: 0; padding: 6px 0; min-height: 36px; font: inherit; font-size: var(--t-sm); font-weight: 600; color: var(--cwc-cobalt-2); cursor: pointer; }
</style>
