<script>
  import { onMount } from 'svelte';

  // ─── Row swipe (touch) ─── the same shell Jobs and Clients carry: drag a
  // quote left for Call and Text. No right-hand tray — a quote's next step
  // (send it, follow up, accept) is a decision made inside the drill, not a
  // flick. A full left drag only closes, so no gesture dials anyone.
  let swipeOn = $state(false);

  // ─── Hold a row for its menu (touch) ─── the gesture every list carries.
  // Open, Call, Text, and the customer's own link when one has been minted
  // (minting is the drill's job — a hold never creates a public page).
  let ctxQuote = $state(null);
  let ctxMenu = $state(null);
  const ctxItems = $derived.by(() => {
    const q = ctxQuote;
    if (!q) return [];
    const who = q.clientName || q.contactName || 'the client';
    const e164 = normalizePhone(q.clientPhone || q.contactPhone || '');
    const key = q.id ?? q.num;
    const shareId = shareIdForQuote(q);
    const out = [{ key: 'open', label: 'Open quote', icon: 'external', onclick: () => openQuote(key) }];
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
  function holdRow(q) { ctxQuote = q; ctxMenu?.show(); }
  $effect(() => {
    let mq = null;
    const onChange = (e) => { swipeOn = e.matches; };
    try {
      mq = window.matchMedia('(hover: none)');
      swipeOn = mq.matches;
      mq.addEventListener('change', onChange);
    } catch (_) {}
    return () => { try { mq?.removeEventListener('change', onChange); } catch (_) {} };
  });
  import { store, createQuote, canManage, shareIdForQuote, discardEmptyQuote } from '../lib/store.svelte.js';
  import { staleEmptyDrafts } from '../lib/quoteDraft.js';
  import { appOrigin, shareLink } from '../lib/env.js';
  import ActionMenu from '../lib/ActionMenu.svelte';
  import { navigate } from '../lib/router.svelte.js';
  import { money, moneyCents, daysSince, relativeDay, todayISO, colorFor, initials,
           quoteValue } from '../lib/format.js';
  import { salesAttribution, isSalesPerson } from '../lib/pay.js';
  import { phoneMatches, normalizePhone } from '../lib/comms.svelte.js';
  import { rowSwipe, longPress } from '../lib/comms/ui.js';
  import { searchRecords } from '../lib/search.js';
  import { actionFailed } from '../lib/firestore.js';
  import ChaseQueue from '../lib/ChaseQueue.svelte';
  import Icon from '../lib/Icon.svelte';
  import StatusPill from '../lib/StatusPill.svelte';
  import Panel from '../lib/Panel.svelte';
  import Metric from '../lib/Metric.svelte';
  import EmptyState, { isDayOne } from '../lib/EmptyState.svelte';
  // `drills` is read, not only written: the row whose drill is open stays
  // marked (see `.is-open` in the stylesheet). Each match below MIRRORS the
  // exact argument its own row passes to openQuote — the radar opens on
  // `num ?? id` and the list opens on `id ?? num`, and a match written any
  // looser than the opener would mark a row that is not the one showing.
  // `lastOpened` = the row whose drill you just closed; see its contract in
  // drills.svelte.js. It is keyed the same way `drills` is, so the match
  // below mirrors the opener exactly like the ones above.
  import { drills, lastOpened, openQuote } from '../lib/drills.svelte.js';
  import { toast } from '../lib/toast.svelte.js';
  import { recall, rememberAll } from '../lib/viewMemory.js';

  // ── ROLE GUARD ────────────────────────────────────────────────────────
  // Same story as Invoices: five canManage() calls, all of them affordances
  // (follow-up radar, empty-state CTA, the sold-by chip) and none of them a
  // route gate. `store.quotes` reads unscoped, so every price this business
  // has ever put in front of a customer — with the customer's name on it —
  // was one keystroke from a cleaner account. Managers and sales are the
  // operators here; a cleaner goes to the board that is theirs.
  onMount(() => {
    if (!canManage()) navigate('/dashboard');
  });

  // A New quote left blank when the app closed or reloaded never got the
  // builder's close, which throws it away. The same rule runs here, as the
  // quotes arrive, for any that are half an hour old and not open
  // (lib/quoteDraft.js); the store re-checks each inside its write. Each is
  // tried once per visit.
  const draftsTried = new Set();
  $effect(() => {
    if (store.loadState !== 'ready' || !canManage()) return;
    for (const id of staleEmptyDrafts(store.quotes, { openId: drills.quoteId, shareIdFor: shareIdForQuote })) {
      if (draftsTried.has(id)) continue;
      draftsTried.add(id);
      discardEmptyQuote(id).catch(() => {});
    }
  });

  // ── VIEW MEMORY ───────────────────────────────────────────────────────
  // See lib/viewMemory.js. `busy` is NOT remembered — it describes a write
  // that did not survive the unmount, and restoring it would paint a
  // permanently disabled button.
  let q = $state(recall('quotes', 'q', ''));
  // all | open | accepted | declined | draft | expired | followup | review
  // 'followup' = undecided 7+ days out, either never opened ('stalled') or
  //              opened and gone quiet ('silent'). Exactly the population the
  //              follow-up radar ranks, so the chip count and the panel count
  //              can never disagree.
  // 'review'   = soldBy is set but channel is missing (bare 'ian')
  let filter = $state(recall('quotes', 'filter', 'all'));
  let busy = $state(false);
  $effect(() => { rememberAll('quotes', { q, filter }); });

  function statusMeta(s) {
    if (s === 'accepted' || s === 'won')      return { label: 'Accepted', tone: 'green', icon: 'check' };
    if (s === 'declined' || s === 'lost')     return { label: 'Declined', tone: 'red', icon: 'close' };
    if (s === 'sent')                          return { label: 'Sent',     tone: 'violet', icon: 'send' };
    if (s === 'viewed')                        return { label: 'Viewed',   tone: 'amber', icon: 'eye' };
    if (s === 'expired')                       return { label: 'Expired',  tone: 'amber', icon: 'clock' };
    return                                            { label: 'Draft',    tone: 'indigo', icon: 'edit' };
  }

  // initials/colorFor are shared helpers from format.js — flat muted solid
  // per name (CARBON: no gradient fills, avatars included).
  const avatarColor = colorFor;

  // ─── WHAT A QUOTE IS WORTH ─────────────────────────────────────────────
  // Precedence, and why:
  //   1. totalOverride — Sam typed a final number; it beats every computation
  //      and it is what QuoteDrill's hero, the customer share and the
  //      converted invoice all use.
  //   2. the stamped `grand` — written by store.denormalizeQuote on every
  //      save, from subtotalOf() + invoiceTotals(). Frozen at issue.
  //   3. computed from the lines, through the SAME two helpers.
  //
  // Step 3 is new and it is the point. This used to be
  // `Number(qt.grand) || Number(qt.totalOverride) || 0`, which reads $0 for
  // any quote whose `grand` was never stamped — a quote written in the legacy
  // app, or one whose items have not been through a v2 save. A $4,000
  // proposal sitting in the pipeline as $0 does not just look wrong, it
  // silently drops out of Pipeline in play, Expected revenue, the funnel
  // stage values, the stalled radar's total and the list footer, while the
  // drill that Sam opens shows the real number. Falling through to the
  // canonical line-item math means the page and the drill agree on every
  // quote, and no proposal can hide at zero.
  //
  // The order also matters: `grand` first meant an override of $0 (a freebie,
  // a warranty re-do) resolved to the stale computed grand instead of $0.
  //
  // THIS RULE NOW LIVES IN format.js AS `quoteValue`, imported above. It was
  // written here first and then lifted, and for a while both copies existed —
  // exactly the local-copy-versus-shared-export hazard that lets two surfaces
  // drift apart on a money number. The local one is deleted; the math is
  // unchanged (format.js resolves the rate with hstRateOf, and pay.js's
  // documentHstRate — what this copy called — is a re-export of hstRateOf).

  // One tagging pass over the store. Status, age, expiry distance, and
  // amount are derived exactly once per quote; kpis, the funnel, the radar,
  // and the filtered list all read the tags. (statusOf used to be re-derived
  // across ~10 separate passes, each re-parsing dates.)
  //
  // Rules preserved verbatim from the old statusOf/isStalled helpers:
  //   expired = expiry date in the past and not accepted/declined
  //   stalled = sent 7+ days ago (sentAt || date), no view, not decided
  //
  // `chase` is the ladder store.stampChase writes (the Chase Queue nudges
  // quotes too). Reading it here is what stops the follow-up panel from
  // recommending the same quote every morning regardless of whether it was
  // already chased last night.
  const tagged = $derived.by(() => {
    const today = todayISO();
    return store.quotes.map(qt => {
      const exp = qt.expires ? daysSince(qt.expires) : null; // days past expiry; negative = still in the future
      // DECIDED beats expired. The guard used to name only 'accepted' and
      // 'declined', so a quote carrying the legacy 'won'/'lost' spelling that
      // happened to pass its valid-until date was re-tagged 'expired' — it
      // dropped out of the Accepted count and out of Accepted VALUE, and
      // reappeared as an expiry to chase. An expiry date is meaningless once
      // the customer has answered.
      const decided = ['accepted', 'won', 'declined', 'lost'].includes(String(qt.status || ''));
      const expired = exp != null && exp > 0 && !decided;
      const status = expired ? 'expired' : (qt.status || 'draft');
      const sent = qt.sentAt || qt.date;
      const age = sent ? daysSince(sent) : null;
      const ch = (qt.chase && typeof qt.chase === 'object') ? qt.chase : {};
      const touches = Array.isArray(ch.touches) ? ch.touches.length : 0;
      return {
        qt, status, age, exp,
        amt: quoteValue(qt),
        stalled: status === 'sent' && age != null && age >= 7,
        // Opened it and went quiet. A DIFFERENT kind of stall from "never
        // opened" and the one more likely to close — they read the price and
        // did not say no. It had no surface on this page at all.
        silent: status === 'viewed' && age != null && age >= 7,
        touches,
        chasedDays: ch.lastChasedAt ? daysSince(ch.lastChasedAt) : null,
        sleeping: ch.state === 'dead' || ch.state === 'closed' ||
                  !!(ch.snoozeUntil && ch.snoozeUntil > today)
      };
    });
  });

  // Sales-channel ambiguity (bare 'ian' soldBy with no -online/-direct).
  // Same logic as the Jobs audit lane — once the quote becomes a job
  // the same ambiguity travels with it, but Sam can fix it here first.
  function needsSalesChannel(qt) {
    const raw = String(qt?.soldBy || '').toLowerCase().trim();
    if (!raw) return false;
    // Only a salesperson named without a channel needs a pick; any other
    // name is whoever booked it in-house.
    if (!isSalesPerson(raw)) return false;
    return salesAttribution(raw) === null;
  }

  // KPI rollups — one loop over the tagged quotes buckets every count + sum
  // (was 8 separate filter passes each re-deriving status per quote).
  const kpis = $derived.by(() => {
    let total = 0, sent = 0, sentVal = 0, viewed = 0, viewedVal = 0,
        accepted = 0, acceptedVal = 0, declined = 0, declinedVal = 0,
        draft = 0, draftVal = 0, expired = 0, expiredVal = 0,
        stalled = 0, stalledVal = 0, silent = 0, silentVal = 0, reviewNeeded = 0;
    for (const t of tagged) {
      total++;
      const s = t.status, amt = t.amt;
      if (s === 'sent')                          { sent++;     sentVal += amt; }
      else if (s === 'viewed')                   { viewed++;   viewedVal += amt; }
      else if (s === 'accepted' || s === 'won')  { accepted++; acceptedVal += amt; }
      else if (s === 'declined' || s === 'lost') { declined++; declinedVal += amt; }
      else if (s === 'draft')                    { draft++;    draftVal += amt; }
      else if (s === 'expired')                  { expired++;  expiredVal += amt; }
      if (t.stalled) { stalled++; stalledVal += amt; }
      if (t.silent)  { silent++;  silentVal += amt; }
      if (needsSalesChannel(t.qt)) reviewNeeded++;
    }
    const decided = accepted + declined;
    // A rate needs a few decisions behind it: one yes is not "100%", and an
    // expected-revenue figure built on it was a guess wearing a number.
    const winRate = decided >= 3 ? Math.round((accepted / decided) * 100) : 0;
    return {
      total,
      sent, sentVal,
      viewed, viewedVal,
      accepted, acceptedVal,
      declined, declinedVal,
      draft, draftVal,
      expired, expiredVal,
      stalled, stalledVal,
      silent, silentVal,
      reviewNeeded,
      pipeline: sentVal + viewedVal + draftVal,
      wonValue: acceptedVal,
      // Weighted pipeline — expected revenue if recent win rate holds. Gives
      // Sam a "what's this lane actually worth?" number to plan against.
      // OUT ON PURPOSE: drafts. A quote that has never left the building has
      // no win rate to apply. The subline below names the base it uses, so
      // the number can't read as a weighting of `pipeline` (which does
      // include drafts).
      outValue: sentVal + viewedVal,
      expectedRevenue: Math.round((sentVal + viewedVal) * (winRate / 100)),
      winRate
    };
  });

  // Funnel data — Draft → Sent → Viewed → Accepted, with declined as a
  // sidebar count (it's a terminal state, not a stage). Each stage states its
  // own count and dollar value; the conversion BETWEEN stages is funnelSteps
  // below. `pct` (each count as a share of the biggest stage) existed only to
  // set a bar width and went out with the bar — nothing reads it now, and a
  // stage's share of the largest stage was never a number anyone acts on.
  //
  // `tone` went with it too, and that was checked rather than assumed: its
  // ONLY consumer in the whole file was `.fs-fill[data-tone=…]`, the four
  // fills of that bar. There is no `.funnel-stage[data-tone]` rule, so once
  // the bar left, the attribute painted nothing — a dead prop threaded
  // through a derived and onto the DOM. (The `.rs-dot[data-tone]` set further
  // down is a different, live component and is untouched.)
  const funnel = $derived.by(() => [
    { key: 'draft',    label: 'Draft',    count: kpis.draft,    value: kpis.draftVal    },
    { key: 'sent',     label: 'Sent',     count: kpis.sent,     value: kpis.sentVal     },
    { key: 'viewed',   label: 'Viewed',   count: kpis.viewed,   value: kpis.viewedVal   },
    { key: 'accepted', label: 'Accepted', count: kpis.accepted, value: kpis.acceptedVal }
  ]);

  // ─── Presentational only (no logic change) ──────────────────────────────
  // Stage-to-stage conversion ratios for the pipeline rail's "step" chips.
  // Pure read of the already-derived funnel counts; never feeds a store write
  // or the filtered list. Returns the % of the prior stage's count that made
  // it into this stage (clamped 0..100 for display sanity).
  const funnelSteps = $derived.by(() => {
    const out = [];
    for (let i = 1; i < funnel.length; i++) {
      const prev = funnel[i - 1].count;
      const cur  = funnel[i].count;
      const pct = prev > 0 ? Math.min(100, Math.round((cur / prev) * 100)) : null;
      out.push({ key: funnel[i].key, pct });
    }
    return out;
  });

  // Expiry-urgency rollup for the pipeline rail footer. Counts open quotes by
  // how close they are to (or past) their expiry date. Pure read; the row-level
  // expSoon flag below stays the source of truth for per-row cues.
  const expiryWatch = $derived.by(() => {
    let soon = 0, soonVal = 0;
    for (const t of tagged) {
      if (t.exp == null) continue;
      if (t.status === 'accepted' || t.status === 'declined') continue;
      if (t.exp > -3 && t.exp <= 0) { soon++; soonVal += t.amt; }
    }
    return { soon, soonVal };
  });

  // ─── FOLLOW-UP RADAR — "what's actually going to close" ────────────────
  // Two shapes of stall, both undecided and both 7+ days out:
  //   • silent  — they OPENED it and went quiet. They have seen the price and
  //               have not said no. The warmest thing in the pipeline, and it
  //               had no surface on this page.
  //   • stalled — sent, never opened. Colder: the question is whether the
  //               link even landed.
  //
  // Order answers "what do I work first": opened-and-quiet leads, then
  // never-opened, and inside each the biggest number. Anything already chased
  // and still sleeping sinks to the bottom regardless of value — the panel
  // used to hand back the same top row every morning no matter how many times
  // Sam had already nudged it.
  const stalledAll = $derived.by(() => {
    return tagged
      .filter(t => t.stalled || t.silent)
      .map(t => ({
        ...t.qt,
        _age: t.age || 0,
        _amt: t.amt,
        _opened: t.silent,
        _touches: t.touches,
        _chasedDays: t.chasedDays,
        _sleeping: t.sleeping,
        // 0 opened-and-quiet · 1 never opened · 2 already chased, sleeping
        _tier: t.sleeping ? 2 : (t.silent ? 0 : 1)
      }))
      .sort((a, b) => a._tier - b._tier || b._amt - a._amt);
  });
  // Top rows for the radar display only — the count and total below always
  // come from the full list.
  const stalledQuotes = $derived(stalledAll.slice(0, 4));
  const stalledTotal  = $derived(stalledAll.reduce((s, x) => s + x._amt, 0));
  // Not yet chased at all. The honest "how much of this is untouched" number.
  const stalledFresh  = $derived(stalledAll.filter(x => x._touches === 0).length);

  // ONE SEARCH LAW. Four hand-rolled `.includes()` tests used to live in the
  // filter below, so the same word reached a different set of quotes here than
  // it did in the command palette. searchRecords runs the real index over the
  // whole pipeline and hands back a membership set; this page keeps its own
  // newest-first sort.
  //
  // The set holds the RAW quote objects, because the rows here are `{ qt, … }`
  // wrappers built fresh on every recompute — `store.quotes` is the array whose
  // identity survives a keystroke, so the index is built once per data change.
  const searchHits = $derived.by(() => {
    const term = q.trim();
    if (!term) return null;
    return new Set(searchRecords('quote', store.quotes, term, { clients: store.clients }));
  });

  // Filtered list of tagged entries — the row template reads the tag
  // (status/age/exp/amt) straight off each entry instead of re-deriving.
  const filtered = $derived.by(() => {
    let arr = tagged;
    if (filter === 'open')     arr = arr.filter(t => ['draft','sent','viewed'].includes(t.status));
    if (filter === 'accepted') arr = arr.filter(t => ['accepted','won'].includes(t.status));
    if (filter === 'declined') arr = arr.filter(t => ['declined','lost'].includes(t.status));
    if (filter === 'draft')    arr = arr.filter(t => t.status === 'draft');
    if (filter === 'expired')  arr = arr.filter(t => t.status === 'expired');
    if (filter === 'followup') arr = arr.filter(t => t.stalled || t.silent);
    if (filter === 'review')   arr = arr.filter(t => needsSalesChannel(t.qt));
    const term = q.trim().toLowerCase();
    // phoneMatches stays as an OR: it is the app's one exact-digits law, and a
    // partial number typed with dashes must keep landing on the nose.
    if (term && searchHits) {
      arr = arr.filter(({ qt: x }) => searchHits.has(x)
        || phoneMatches(x.clientPhone || x.contactPhone, term));
    }
    return arr.slice().sort((a, b) => String(b.qt.date || b.qt.createdAt || '').localeCompare(String(a.qt.date || a.qt.createdAt || '')));
  });

  // THE RENDER CAP. This was the one cockpit list with no ceiling: Clients
  // stops at 200 rows and Jobs at 120, while a full book painted every quote
  // it had — 447 rows and ten thousand DOM elements at the projected client
  // ceiling, which is where a mid-range phone stops scrolling smoothly. A
  // quote row is heavier than a job row, so 150 is the rung that keeps this
  // page inside the same budget. Sliced ONCE here, not inline in the
  // template, where the old pattern allocated a fresh copy per row.
  //
  // The foot below says out loud that it is showing a slice, and the search
  // box is the way past it — the same contract Clients states.
  const QUOTE_CAP = 150;
  const shown = $derived(filtered.slice(0, QUOTE_CAP));
  // An accepted quote's row says whether the work is on the schedule yet —
  // by the quote's own link, or a job that points back at it.
  const liveJobs = $derived((store.jobs || []).filter(j => j && !j.deletedAt));
  const jobDateById = $derived(new Map(liveJobs.map(j => [String(j.id), j.date])));
  const jobDateByQuote = $derived(new Map(liveJobs.filter(j => j.quoteId != null).map(j => [String(j.quoteId), j.date])));

  // ─── The chase queue, from the page that owns the pipeline ────────────
  // It mounted on Dashboard and Calendar only, while THIS page reads the same
  // chase ladder to draw its follow-up radar. The screen where an operator is
  // already looking at what has gone quiet had no door to the queue that
  // works it.
  let chaseOpen = $state(false);

  async function newQuote() {
    if (busy) return;
    busy = true;
    try {
      const num = await createQuote();
      openQuote(num);
    } catch (e) {
      toast.error(actionFailed('start a new quote', e));
    } finally { busy = false; }
  }

  // ── CLAIM `quickadd:quote` ────────────────────────────────────────────
  // QuickAddFab dispatches a CANCELABLE `quickadd:quote` and falls back to
  // its own createQuote() when nobody catches it. That fallback is correct
  // for every other page and wrong on this one: it is a second create path
  // with a second busy flag, invisible to `busy` above, so the FAB and this
  // page's own button could each mint a quote from one intent. Claiming the
  // event is the handshake QuickAddFab documents at :96 — one path, one flag,
  // while this route is mounted.
  function onQuickAddQuote(e) {
    e.preventDefault();
    newQuote();
  }
  onMount(() => {
    window.addEventListener('quickadd:quote', onQuickAddQuote);
    return () => window.removeEventListener('quickadd:quote', onQuickAddQuote);
  });

  // ─── Presentational-only Atlas shaping (no data math change) ─────────────
  // The status filter rail. Same option set the old FilterBar dropdown fed —
  // recomposed as inline Atlas pills. 'review' only appears for managers when
  // there's something to triage, exactly as before.
  const statusFilters = $derived([
    { value: 'all',      label: 'All',       count: kpis.total },
    { value: 'open',     label: 'Open',      count: kpis.sent + kpis.draft + kpis.viewed },
    // Counts EXACTLY the rows the radar ranks (stalled + silent). The old
    // 'Stalled' chip counted only never-opened quotes, so clicking through
    // from a radar that also listed opened-and-quiet ones landed on a
    // shorter list than the panel had just promised.
    { value: 'followup', label: 'Follow up', count: kpis.stalled + kpis.silent, warn: (kpis.stalled + kpis.silent) > 0 },
    { value: 'accepted', label: 'Accepted',  count: kpis.accepted },
    { value: 'draft',    label: 'Drafts',    count: kpis.draft },
    { value: 'expired',  label: 'Expired',   count: kpis.expired, warn: kpis.expired > 0 },
    { value: 'declined', label: 'Declined',  count: kpis.declined },
    ...(canManage() && kpis.reviewNeeded > 0 ? [{ value: 'review', label: 'Pick channel', count: kpis.reviewNeeded, warn: true }] : [])
  ]);
  // A chip earns its place by showing a DIFFERENT list. "Declined 0" shows
  // nothing; "Open 1" beside "All 1" shows the same one quote. Warn chips
  // stay (they say something needs doing), and so does the selected one. A
  // lone "All" is not a choice — the row goes.
  const shownFilters = $derived(statusFilters.filter((f) =>
    f.value === 'all' || f.value === filter || (f.count > 0 && (f.warn || f.count !== kpis.total))));

  // ─── Footer aggregate + split empty state (cockpit vocabulary) ──────────
  // What the list currently on screen is worth. The list proves the number
  // the command band claims. Presentational read of the same `filtered`
  // entries the rows render — no filter logic lives here.
  const filteredTotal = $derived(filtered.reduce((s, t) => s + t.amt, 0));
  const isNarrowed = $derived(q.trim() !== '' || filter !== 'all');
  function clearFilters() { filter = 'all'; q = ''; }
  // Workspace-wide emptiness, not pipeline emptiness — see EmptyState.isDayOne.
  const dayOne = $derived(isDayOne(store));

  // Does the pipeline section split 7/5? Only when there's something stalled
  // to chase — otherwise the funnel takes the full row instead of a hole.
  const hasStalled = $derived(canManage() && stalledQuotes.length > 0);
  // The funnel earns its space once there is some history to read — or when
  // a quote is about to lapse, which its foot line is how you find out.
  const showFunnel = $derived(kpis.total >= 5 || expiryWatch.soon > 0);
</script>

<div class="bento">

  <!-- ───────── COMMAND BAND ─────────
       Same rhythm as Jobs / Invoices / Leads: identity row, then the headline
       numbers on one hairline-divided instrument. Pipeline and Accepted are
       doors — the whole cell drops the list to that stage. Expected revenue
       has no destination, so it carries no hover: the presence of hover IS
       the affordance vocabulary. -->
  <section class="command-band cb-stack" data-span="12">
    <div class="cb-head-row">
      <div class="cmd-id">
        <span class="eyebrow">Prices you've sent</span>
        <h1 class="cmd-title">Quotes</h1>
        <p class="cmd-sub">
          {#if kpis.total > 0}
            <!-- Won and declined once there are some: "0 won · 0 declined" under a
                 new business's first two quotes read as a scorecard of nothing. -->
            <!-- A draft hasn't gone anywhere yet — "1 open" over a quote the
                 customer has never seen read as one waiting on them. -->
            {@const out = kpis.sent + kpis.viewed}
            {#if out > 0}<span class="nw">{out} waiting on an answer</span>{/if}{#if out > 0 && kpis.draft > 0}{' · '}{/if}{#if kpis.draft > 0}<span class="nw">{kpis.draft} {kpis.draft === 1 ? 'draft' : 'drafts'}</span>{/if}{#if kpis.accepted > 0}{' · '}<span class="nw">{kpis.accepted} won</span>{/if}{#if kpis.declined > 0}{' · '}<span class="nw">{kpis.declined} declined</span>{/if}
          {:else}
            Your first quote shows up here
          {/if}
        </p>
      </div>
      <div class="cmd-actions">
        <!-- Win rate reads once, in the Expected-revenue subline below — the
             old header chip repeated the same number twice in one band. -->
        {#if canManage()}
          <button class="band-btn" type="button" onclick={() => chaseOpen = true} title="Everything worth chasing — stalled quotes, overdue money, overdue regulars, cooling leads">
            <Icon name="clock" size={14} />
            <span>Chase queue</span>
          </button>
        {/if}
        <button class="new-btn" type="button" onclick={newQuote} disabled={busy}>
          <Icon name="plus" size={15} />
          <span>New quote</span>
        </button>
      </div>
    </div>

    <div class="cmd-metrics">
      <button class="cmd-metric" class:active={filter === 'open'} type="button" onclick={() => filter = 'open'} aria-label="Show open quotes">
        <Metric label="Open quotes" value={money(kpis.pipeline)} tone="gold"
          sub={`${kpis.sent} sent · ${kpis.viewed} viewed · ${kpis.draft} draft`} />
      </button>
      {#if kpis.winRate > 0}
      <div class="cmd-metric cmd-metric-static">
        <!-- The subline names the exact base the weighting is applied to.
             "× open value" implied `pipeline` (which counts drafts); the
             calculation has always used sent + viewed only. -->
        <Metric label="Expected revenue" value={kpis.winRate > 0 ? money(kpis.expectedRevenue) : '—'}
          sub={kpis.winRate > 0 ? `${kpis.winRate}% win rate × ${money(kpis.outValue)} out` : 'after 3 quotes are decided'} />
      </div>
      {/if}
      <button class="cmd-metric" class:active={filter === 'accepted'} type="button" onclick={() => filter = 'accepted'} aria-label="Show accepted quotes">
        <Metric label="Accepted" value={money(kpis.wonValue)} tone="positive"
          sub={`${kpis.accepted} won${kpis.expired ? ` · ${kpis.expired} expired` : ''}`} />
      </button>
    </div>

    <!-- Search + stage chips live IN THE BAND on every cockpit page. They used
         to be split across two surfaces here — the search field in the list
         panel's header, the chips loose in its body — so neither read as one
         control bar. Handlers are unchanged. -->
    <div class="cmd-controls">
      <label class="cmd-search">
        <Icon name="search" size={15} />
        <input
          type="search"
          bind:value={q}
          placeholder="Search quotes, clients, services…"
          aria-label="Search quotes"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="none"
          spellcheck="false"
          enterkeyhint="search"
        />
      </label>
      {#if shownFilters.length > 1}
      <div class="pills" role="group" aria-label="Filter by status">
        {#each shownFilters as f (f.value)}
          <button
            class="pill"
            type="button"
            class:active={filter === f.value}
            class:warn={f.warn}
            onclick={() => filter = f.value}
          >
            {f.label}
            <span class="pill-count">{f.count}</span>
          </button>
        {/each}
      </div>
      {/if}
    </div>
    </section>

  <!-- ───────── CONVERSION FUNNEL (the page's ONE chart) ─────────
       Draft → Sent → Viewed → Accepted as a vertical conversion ladder. Each
       stage is a click-to-filter row; the bar width is relative to the biggest
       stage; step-conversion % rides between stages. Same funnel/funnelSteps
       data the old horizontal rail used — recomposed calm + vertical. The
       expiry-urgency line folds in at the foot.
       Held back until there are a handful of quotes: a funnel of 1 / 0 / 0 / 0
       says nothing a new business needs, and the list below already does. -->
  {#if showFunnel}
    <Panel span={hasStalled ? 7 : 12}>
      {#snippet header()}
        <div class="phead">
          <span class="eyebrow">Conversion</span>
          <h2 class="phead-title">Pipeline funnel</h2>
        </div>
        <span class="phead-meta">{money(kpis.acceptedVal + kpis.sentVal + kpis.viewedVal + kpis.draftVal)} open + won</span>
      {/snippet}

      <div class="funnel">
        {#each funnel as st, i (st.key)}
          {#if i > 0}
            {@const step = funnelSteps[i - 1]}
            <div class="funnel-step" aria-hidden="true">
              <span class="step-rail"></span>
              {#if step && step.pct != null}<span class="step-pct">{step.pct}%</span>{/if}
            </div>
          {/if}
          <button
            class="funnel-stage"
            type="button"
            class:active={filter === st.key || (filter === 'open' && (st.key === 'draft' || st.key === 'sent' || st.key === 'viewed')) || (filter === 'accepted' && st.key === 'accepted')}
            onclick={() => filter = st.key === 'accepted' ? 'accepted' : st.key === 'draft' ? 'draft' : st.key === 'sent' ? 'open' : st.key === 'viewed' ? 'open' : 'all'}
          >
            <span class="fs-top">
              <span class="fs-label">{st.label}</span>
              <span class="fs-count">{st.count}</span>
              <span class="fs-value">{money(st.value)}</span>
            </span>
            <!-- ZERO CHARTS. An 8px proportion bar used to sit here, width ∝
                 this stage's count against the biggest stage. It was the last
                 graph on the page and it was the weakest thing on it: the
                 stage's count and dollar value are printed one line above in
                 tabular figures, and the number that actually matters between
                 stages — what fraction converted — is the step chip BETWEEN
                 the rows, which is a real derived fact and stays. The bar
                 restated a count as a width and added a fourth blue.
                 It was also quietly dishonest: `Math.max(st.pct, 6)` floored
                 every non-empty stage at 6% of the rail, so one quote and
                 eleven quotes drew nearly the same bar. A shape you have to
                 lie to draw is not carrying information. -->

          </button>
        {/each}
      </div>

      {#if expiryWatch.soon > 0}
        <button class="funnel-foot" type="button" onclick={() => filter = 'expired'}>
          <span class="foot-ic"><Icon name="clock" size={13} /></span>
          <span class="foot-text"><strong>{expiryWatch.soon}</strong> open quote{expiryWatch.soon === 1 ? ' expires' : 's expire'} <span class="nw">in the next 3 days</span></span>
          <!-- The money is the row's figure, right-aligned like every other
               list amount; it used to trail the sentence as "· $475" and
               wrap onto a line of its own on a phone. -->
          <span class="foot-amt num">{money(expiryWatch.soonVal)}</span>
          <span class="foot-cta" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
        </button>
      {/if}
    </Panel>
  {/if}
  {#if kpis.total > 0}

    <!-- ───────── Follow-up radar (manager) ─────────
         Undecided quotes 7+ days out, ranked by what's likeliest to close:
         opened-and-quiet first (they've seen the price and haven't said no),
         then never-opened, and anything already chased sinks. Each row states
         its own next step. Renders only for managers when there's something
         to work. -->
    {#if hasStalled}
      <Panel span={showFunnel ? 5 : 12} tone="cobalt">
        {#snippet header()}
          <div class="phead">
            <span class="eyebrow">Follow up</span>
            <h2 class="phead-title">{money(stalledTotal)}</h2>
          </div>
          <span class="phead-meta">{stalledAll.length} sitting 7 days+</span>
        {/snippet}

        <button class="radar-lead" type="button" onclick={() => filter = 'followup'} aria-label="Filter to quotes needing follow-up">
          <span class="radar-count">{stalledFresh > 0 ? stalledFresh : stalledAll.length}</span>
          <span class="radar-copy">
            {#if stalledFresh > 0}
              {stalledFresh === 1 ? 'quote' : 'quotes'} nobody has chased yet{#if kpis.silent > 0}{' · '}<span class="nw">{kpis.silent} opened and went quiet</span>{/if}
            {:else}
              all chased at least once — {stalledAll.length === 1 ? 'it' : 'they'} still {stalledAll.length === 1 ? 'has' : 'have'}n't decided
            {/if}
          </span>
          <span class="radar-go" aria-hidden="true"><Icon name="arrow-right" size={13} /></span>
        </button>

        <ul class="radar-list">
          {#each stalledQuotes as qt, idx (`st-${qt.id ?? qt.num ?? idx}`)}
            {@const who = qt.clientName || qt.contactName || 'Client'}
            {@const radarKey = qt.num ?? qt.id}
            <li>
              <button class="radar-row" class:radar-row-quiet={qt._sleeping} class:is-open={radarKey != null && drills.quoteId === radarKey} aria-current={radarKey != null && drills.quoteId === radarKey ? 'true' : undefined} type="button" onclick={() => openQuote(radarKey)} title="Open quote #{radarKey}">
                <span class="radar-mono" style="--ava: {avatarColor(who)}" aria-hidden="true">{initials(who)}</span>
                <span class="radar-id">
                  <span class="radar-name">{who}</span>
                  <!-- The next step, spelled out. Tone is a dot only. -->
                  <span class="radar-state">
                    <!-- Age rides here on a phone, where its own column gives
                         the next step room (same move as the Invoices radar). -->
                    <span class="radar-age-inline">{qt._age === 1 ? '1 day' : qt._age + ' days'} ·</span>
                    {#if qt._touches > 0}
                      <i class="rs-dot" data-tone="amber" aria-hidden="true"></i><span class="nw">chased {qt._touches}×{qt._chasedDays != null && Number.isFinite(qt._chasedDays) ? ' · ' + (qt._chasedDays === 0 ? 'today' : qt._chasedDays === 1 ? 'yesterday' : qt._chasedDays + ' days ago') : ''}</span>
                    {:else if qt._opened}
                      <i class="rs-dot" data-tone="green" aria-hidden="true"></i><span class="nw">opened · ask for the yes</span>
                    {:else}
                      <i class="rs-dot" data-tone="cold" aria-hidden="true"></i><span class="nw">not opened · resend it</span>
                    {/if}
                  </span>
                </span>
                <span class="radar-age">{qt._age === 1 ? '1 day' : qt._age + ' days'}</span>
                <span class="radar-amt">{money(qt._amt)}</span>
              </button>
            </li>
          {/each}
        </ul>
        {#if stalledAll.length > stalledQuotes.length}
          <button class="radar-more" type="button" onclick={() => filter = 'followup'}>
            +{stalledAll.length - stalledQuotes.length} more to follow up <Icon name="arrow-right" size={11} />
          </button>
        {/if}
      </Panel>
    {/if}
  {/if}

  <!-- ───────── QUOTES LIST ─────────
       The main content: every quote as an Atlas row inside one panel. Inline
       search + status filter pills live in the panel header band (no separate
       FilterBar). Each row carries the client monogram, service, dates, a
       status pill, expiry urgency, and the total. Click opens the drill —
       same openQuote(id ?? num) as the old DataTable onopen. -->
  <Panel span={12}>
    {#snippet header()}
      <!-- Eyebrow (which view) → title (the honest count) → meta (the money):
           the same three parts every list panel in the cockpit carries. -->
      <div class="phead list-phead">
        <span class="eyebrow">{(statusFilters.find(f => f.value === filter) || { label: 'All quotes' }).label}</span>
        <h2 class="phead-title">{filtered.length} {filtered.length === 1 ? 'quote' : 'quotes'}</h2>
      </div>
      {#if filtered.length > 0}
        <span class="phead-meta">{money(filteredTotal)}</span>
      {/if}
    {/snippet}

    {#if store.loadState === 'loading' && filtered.length === 0}
      <!-- LOADING, not empty. "No quotes yet" over a pipeline that simply
           hasn't arrived reads as lost work. -->
      <ul class="skeleton" aria-hidden="true">
        {#each [0, 1, 2, 3, 4] as sk (sk)}
          <li class="sk-row">
            <span class="sk-avatar"></span>
            <span class="sk-stack"><span class="sk-bar sk-w60"></span><span class="sk-bar sk-sm sk-w40"></span></span>
            <span class="sk-bar sk-amt"></span>
          </li>
        {/each}
      </ul>
      <p class="loading-note" role="status">Loading the pipeline…</p>
    {:else if filtered.length === 0}
      <!-- Split empty voices: no pipeline yet vs. the filters hid it. The
           second always carries a live reset so nothing looks lost.
           `busy` no longer disables the CTA — `newQuote()` opens with
           `if (busy) return`, so the re-entrancy guard is in the function
           where it belongs rather than in two places that can disagree. -->
      {#if isNarrowed && (store.quotes || []).length > 0}
        <EmptyState
          kind="filtered"
          icon="quote"
          title="Nothing matches this view"
          hint={q ? 'No quote matches “' + q + '”.' : 'The stage filter is hiding every quote.'}
          actionLabel="Clear filters"
          onaction={clearFilters}
        />
      {:else if dayOne && canManage()}
        <EmptyState
          kind="day-one"
          icon="quote"
          title="No quotes yet"
          hint="Price a job here and send it as a link they can accept from their phone."
          actionLabel="Build a quote"
          onaction={newQuote}
          footnote="Nothing reaches the customer until you press send."
        />
      {:else}
        <EmptyState
          kind="first-run"
          icon="quote"
          title="No quotes yet"
          hint="Send a price as a link. Your customer picks a package and accepts from their phone."
          actionLabel="New quote"
          onaction={newQuote}
        />
      {/if}
    {:else}
      <ul class="qlist">
        {#each shown as t, i (t.qt.id ?? t.qt.num ?? i)}
          {@const quote  = t.qt}
          {@const total  = t.amt}
          {@const s      = t.status}
          {@const meta   = statusMeta(s)}
          <!-- Same words the open quote uses ("For: No client yet") — and no
               "U" avatar standing in for a person who doesn't exist yet. -->
          {@const named  = !!(quote.clientName || quote.contactName)}
          {@const name   = quote.clientName || quote.contactName || 'No client yet'}
          {@const lines  = (Array.isArray(quote.items) ? quote.items : []).filter(it => it && it.description && it.kind !== 'discount')}
          {@const svc    = quote.service || quote.title
                           || (lines.length ? lines[0].description + (lines.length > 1 ? ` + ${lines.length - 1} more` : '') : 'Nothing on it yet')}
          {@const expDays = t.exp}
          {@const expSoon = expDays != null && expDays > -3 && expDays <= 0 && s !== 'accepted' && s !== 'declined'}
          {@const attr   = quote.soldBy ? salesAttribution(quote.soldBy) : null}
          {@const rowKey = quote.id ?? quote.num}
          {@const held   = rowKey != null && drills.quoteId === rowKey}
          {@const e164 = normalizePhone(quote.clientPhone || quote.contactPhone || '')}
          <li class="qrow" class:row-hot={s === 'expired'} class:row-soon={expSoon} class:is-open={held}
              class:is-seen={drills.quoteId === null && rowKey != null && lastOpened.quoteId === rowKey}
              class:swipe-on={swipeOn}
              use:rowSwipe={{
                enabled: swipeOn,
                leadSelector: null,
                trailSelector: e164 ? '.qz.trail' : null,
                threshold: 0.4,
                flick: 0.4
              }}
              use:longPress={{ enabled: swipeOn, onHold: () => holdRow(quote) }}>
            {#if swipeOn && e164}
              <div class="qz-zones" aria-hidden="true">
                <span class="qz trail">
                  <a class="qz-btn" href={'tel:' + e164} tabindex="-1" aria-label="Call {name}" onclick={(e) => e.stopPropagation()}>
                    <Icon name="phone" size={15} /><span class="qz-l">Call</span>
                  </a>
                  <a class="qz-btn" href={'sms:' + e164} tabindex="-1" aria-label="Text {name}" onclick={(e) => e.stopPropagation()}>
                    <Icon name="messages" size={15} /><span class="qz-l">Text</span>
                  </a>
                </span>
              </div>
            {/if}
            <button class="qrow-btn" type="button" aria-current={held ? 'true' : undefined} onclick={() => openQuote(rowKey)} title="Open quote #{quote.num ?? quote.id}">
              <span class="q-avatar" class:q-avatar-blank={!named} style={named ? `background: ${avatarColor(name)}` : ''} aria-hidden="true">{named ? initials(name) : ''}</span>

              <span class="r-main">
                <span class="r-line">
                  <span class="r-name">{name}</span>
                  <span class="q-id">#{String(quote.num ?? quote.id ?? '').padStart(4, '0')}</span>
                  <!-- Attribution reads only in the 'Pick channel' triage view —
                       on every row it stacked a fourth capsule next to the
                       status pill (the radar + filter counts already flag it). -->
                  {#if canManage() && filter === 'review' && quote.soldBy}
                    {#if attr}
                      <span class="q-attr" title={`Sold by ${attr.person} · ${attr.channel}`}>{attr.person} · {attr.channel}</span>
                    {:else if needsSalesChannel(quote)}
                      <span class="flag" title="Pick a channel"><span class="flag-dot" aria-hidden="true"></span>pick channel</span>
                    {/if}
                  {/if}
                </span>
                <span class="r-meta">
                  <span class="q-svc">{svc}</span>
                  <!-- Dot rides INSIDE the date unit so a wrapped meta line
                       never strands a lone "·" hugging nothing. -->
                  <span class="q-date"><span class="q-dot" aria-hidden="true">·</span> {quote.date ? relativeDay(quote.date) : '—'}</span>
                  <!-- Chase history, on the row. Sam should not have to open
                       a quote to find out whether he already followed up. -->
                  {#if t.touches > 0}
                    <span class="q-chase" title="Followed up {t.touches} time{t.touches === 1 ? '' : 's'}">
                      <i class="rs-dot" data-tone="amber" aria-hidden="true"></i>chased {t.touches}×{t.chasedDays != null && Number.isFinite(t.chasedDays) ? ' · ' + (t.chasedDays === 0 ? 'today' : t.chasedDays + 'd') : ''}
                    </span>
                  {/if}
                </span>
              </span>

              <span class="r-trail">
                <span class="q-exp">
                  {#if s === 'expired'}
                    <!-- status pill already reads EXPIRED — repeating it here
                         doubled the signal on every expired row -->
                  {:else if s === 'accepted'}
                    {@const booked = (quote.convertedJobId != null ? jobDateById.get(String(quote.convertedJobId)) : undefined) ?? jobDateByQuote.get(String(quote.id))}
                    {#if booked}
                      <span class="exp-quiet">booked {relativeDay(booked)}</span>
                    {:else if quote.convertedJobId == null && !quote.convertedInvoiceId}
                      <span class="exp-count">not booked</span>
                    {/if}
                  {:else if s === 'draft'}
                    <!-- A draft hasn't gone to anyone, so "expires Thu, Nov 12"
                         was a deadline on nothing. What it needs is sending. -->
                    <span class="exp-quiet">not sent yet</span>
                  {:else if expDays != null && expDays > -8 && expDays <= 0 && s !== 'accepted' && s !== 'declined'}
                    <span class="exp-count" class:exp-urgent={expSoon}>{expDays === 0 ? 'expires today' : expDays === -1 ? '1 day left' : (-expDays) + ' days left'}</span>
                  {:else if quote.expires && s !== 'accepted' && s !== 'declined'}
                    <!-- An accepted or declined quote has no deadline left; its
                         old expiry date was noise on a decided row. -->
                    <span class="exp-quiet">expires {relativeDay(quote.expires)}</span>
                  {/if}
                </span>

                <StatusPill label={meta.label} tone={meta.tone} icon={meta.icon} />

                <span class="r-amt">{moneyCents(total)}</span>
                <span class="r-go" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
              </span>
            </button>
          </li>
        {/each}
      </ul>

      <!-- The list proves its own total: the active tab's pipeline value sits
           under the amount column, and says "Filtered" when it's partial.
           Only on a list long enough to scroll the panel header (same count,
           same total) out of view — on a short one it said it twice. -->
      {#if filtered.length > 5}
      <div class="list-foot">
        <span class="foot-label">
          {isNarrowed ? 'Filtered · ' : ''}{filtered.length} quote{filtered.length === 1 ? '' : 's'}{filtered.length > QUOTE_CAP ? ' · showing first ' + QUOTE_CAP : ''}
        </span>
        <span class="foot-sum">{money(filteredTotal)}</span>
      </div>
      {/if}
    {/if}
  </Panel>

</div>

{#if canManage()}<ChaseQueue bind:open={chaseOpen} />{/if}

<!-- The held row's menu — one for the list, filled by whichever row was held. -->
{#if swipeOn}
  <ActionMenu bind:this={ctxMenu} headless items={ctxItems} label="Quote actions" />
{/if}

<style>
  /* ═══════════ COCKPIT VOCABULARY ═══════════
     Shared VERBATIM across Jobs / Invoices / Quotes / Leads so the four
     cockpit pages read as one instrument: one search field, one chip shape,
     one row anatomy, one money column, one footer aggregate. Scoped styles
     mean it lives four times — change it in one file, change it in all four. */

  /* Wrap hygiene — atomic units ("3 open", "within 3 days") never break
     mid-phrase; the line wraps between units. */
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

  /* ═══════════ COCKPIT VOCABULARY LIVES IN app.css ═══════════
     `.cmd-metric`, `.cmd-controls/.cmd-search`, `.pills/.pill/.pill-count`
     and `.list-foot/.foot-label/.foot-sum` were copied byte for byte into
     four routes. They are one global block now.

     THE ONE LINE THAT STAYS: this band carries THREE numbers, not four, so
     the track count is genuinely local. Keeping it scoped also keeps this
     page's own 1100px step (below) in charge of when the row breaks — the
     global breaks a four-up at 1240px, which is a wider viewport than three
     cells here actually need. */
  .cmd-metrics { grid-template-columns: repeat(3, 1fr); }

  /* Warn flags — a tone dot + short text, never another filled capsule
     stacked beside the status pill. */
  .flag {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-1);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .flag-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--amber);
    flex: none;
  }

  /* ─── Row anatomy: identity | facts | trailing numbers. The facts column is
     the only elastic one and always truncates first, so a long service line
     can never push the money off the right rail. ─── */
  .r-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .r-line { display: flex; align-items: center; gap: var(--s-2); min-width: 0; }
  /* Row identity at --t-base on every cockpit list AND on JobRow — the name is
     the thing being read, not a label. */
  .r-name {
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-0);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .r-meta { display: flex; align-items: center; gap: 6px; font-size: var(--t-xs); color: var(--ink-2); min-width: 0; white-space: nowrap; overflow: hidden; }
  .r-meta > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .r-trail { display: flex; align-items: center; justify-content: flex-end; gap: var(--s-3); min-width: 0; }
  /* THE money column — identical treatment on all four cockpit pages:
     ink-first, 600, tabular, tight-tracked, right-aligned on a shared rail. */
  .r-amt {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    text-align: right;
    white-space: nowrap;
    min-width: 84px;
  }
  /* Reserved action slot — present in EVERY row at all times so nothing
     reflows when the chevron brightens on hover. */
  .r-go {
    flex: 0 0 20px;
    display: inline-flex;
    justify-content: flex-end;
    color: var(--ink-4);
    transition: color var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    /* No hover nudge on the chevron — colour is the affordance. */
    .qrow-btn:hover .r-go { color: var(--ink-1); }
  }
  @media (hover: none), (any-pointer: coarse) {
    .r-go { display: none; }
  }

  /* ─── Empty: the hand-rolled block is gone; this page renders
     `lib/EmptyState.svelte`, which brings the live region, the kind weighting
     and the <420px stacked-CTA rule this copy never had. ─── */

  /* ═══════════ LOADING (cockpit vocabulary) ═══════════
     A list that is still loading must NOT render the empty state. Flat bars on
     the row grid, a calm opacity pulse (no gradient, no shimmer sweep), and a
     live status line so a screen reader hears "loading" instead of silence. */
  .skeleton { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .sk-row {
    display: grid;
    grid-template-columns: 38px minmax(0, 1fr) 84px;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-3) var(--s-4);
    min-height: 62px;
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
    width: 38px; height: 38px;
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
    padding: var(--s-3) var(--s-4) 0;
  }

  /* ═══════════ QUOTES-SPECIFIC ═══════════ */

  /* ─── Secondary band action — a hairline ghost beside the one solid
     primary. Same 44px floor, no fill, so "New quote" stays the only filled
     control in the band. ─── */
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

  /* Primary action — flat cobalt, the page's one interactive accent. */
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

  /* ─── Conversion funnel (vertical ladder) ─────
     Each stage is a full-width click-to-filter row: label + count + value on
     the top line, a relative-width bar beneath. A thin connector rail with the
     step-conversion % sits between stages. Chroma diet: every stage label is
     ink — the bar's single cool ramp carries the progression and the accepted
     stage's green fill is the only real color. */
  .funnel { display: flex; flex-direction: column; gap: 0; }
  .funnel-stage {
    appearance: none;
    background: transparent;
    border: 1px solid transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
    font: inherit;
    padding: var(--s-3);
    border-radius: var(--r-md);
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .funnel-stage:hover { background: var(--fill-rest); border-color: var(--line); }
  /* No box on the stage the list is filtered to — the chip row lights the
     active filter, the same call the metric quartet made. The label steps up
     to ink so the row still reads as current. */
  .funnel-stage.active .fs-label { color: var(--ink-0); }
  .funnel-stage:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .fs-top { display: flex; align-items: baseline; gap: var(--s-3); }
  .fs-label {
    font-size: var(--t-xs);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    min-width: 64px;
  }
  .fs-count {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.03em;
    line-height: 1;
    font-variant-numeric: tabular-nums;
  }
  .fs-value {
    margin-left: auto;
    font-size: var(--t-sm);
    color: var(--ink-2);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  /* `.fs-bar` / `.fs-fill` and its four tone fills went with the proportion
     bar (see the note on the markup). The funnel is now four ledger rows and
     the step-conversion chips between them — label, count, value, and the
     one derived percentage that is not just a count wearing a shape. */

  /* Step connector between stages — a short vertical rail + a % chip. */
  .funnel-step {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    padding-left: var(--s-3);
    height: 18px;
  }
  /* The 2px connector rail is gone (a rail is a rail, G3); the conversion
     figure keeps its indent so it still reads as sitting BETWEEN two stages. */
  .step-rail { display: none; }
  .funnel-step { padding-left: calc(var(--s-3) + 64px + var(--s-3)); }
  .step-pct {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.02em;
  }

  /* Expiry-urgency footer inside the funnel — clickable to the expired view.
     Muted CARBON gold, not the old neon amber wash. */
  .funnel-foot {
    appearance: none;
    display: flex;
    align-items: center;
    gap: var(--s-3);
    width: 100%;
    text-align: left;
    font: inherit;
    cursor: pointer;
    padding: var(--s-3) 2px;
    margin-top: var(--s-1);
    border-radius: 0;
    /* The brass wash, off the token rather than off a hard-coded copy of it:
       208,170,94 IS --cwc-gold, and a literal cannot follow the token when
       the palette moves. */
    /* A plain line with an amber dot — quotes about to lapse are an exception,
       and the dot says so; the brass wash and brass words said it twice more. */
    background: transparent;
    border: none;
    border-top: 1px solid var(--line);
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .funnel-foot:hover { background: var(--fill-hover); }
  }
  .foot-ic { display: inline-flex; flex-shrink: 0; color: var(--ink-3); position: relative; }
  .foot-ic::after {
    content: ''; position: absolute; top: -2px; right: -3px;
    width: 6px; height: 6px; border-radius: 50%; background: var(--amber);
  }
  .foot-text { font-size: var(--t-xs); font-weight: 600; color: var(--ink-1); min-width: 0; flex: 1; }
  .foot-text strong { color: var(--ink-0); font-weight: 600; }
  .foot-amt { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); white-space: nowrap; font-variant-numeric: tabular-nums; flex-shrink: 0; }
  .foot-cta { display: inline-flex; align-items: center; color: var(--ink-3); flex-shrink: 0; }

  /* ─── Stalled radar panel — mirrors the Invoices collections radar exactly.
     Numbers are ink; the panel's gold tone carries the urgency. ─── */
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
    /* A row, not a box — same move as the Invoices radar. */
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
  .radar-row {
    appearance: none;
    display: flex;
    align-items: center;
    gap: var(--s-3);
    width: 100%;
    text-align: left;
    font: inherit;
    cursor: pointer;
    padding: var(--s-2) var(--s-2) var(--s-2) 0;
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--line);
    min-height: 44px;
    transition: background var(--d-fast) var(--ease-out);
  }
  .radar-list li:last-child .radar-row { border-bottom: none; }
  .radar-row:hover { background: var(--fill-rest); }
  /* Already chased and sleeping — present, but visibly not this morning's
     work. Same treatment as the Invoices collections radar. */
  .radar-row-quiet { opacity: 0.62; }

  /* ─── HELD — the row whose drill is open ──────────────────────────────
     Selection is a PLACE, not an event. The desktop drill is a drawer over
     a list that stays fully visible, so the row you opened stays marked
     while the sheet is up AND after it closes — you come back to where you
     were instead of re-finding it.

     No new vocabulary: the hover signature HELD rather than transient —
     accent fill plus a cobalt EDGE, the edge being whatever edge the row
     already has. This row is flat and borderless, so the edge is a 2px
     inset rail. Nothing moves.

     COMPOSITION WITH HOVER: hover on a held row deepens the fill one step
     and leaves the rail alone. 18% is the `--accent-wash-hi` rung the
     doctrine adds, written as the color-mix it will become. */
  .radar-row.is-open {
    background: var(--accent-fill);
    box-shadow: inset 2px 0 0 var(--accent);
  }
  @media (hover: hover) {
    .radar-row.is-open:hover { background: color-mix(in srgb, var(--accent) 18%, transparent); }
  }
  /* A held row is the one you are working — it stops being asleep. */
  .radar-row.radar-row-quiet.is-open { opacity: 1; }
  /* Name over next-step. The identity column is the only elastic one, so a
     long "never opened — resend the link" truncates before the money moves. */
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
  @media (max-width: 560px) {
    .radar-age { display: none; }
    .radar-age-inline { display: inline; }
  }
  .rs-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--ink-4); }
  .rs-dot[data-tone="green"] { background: var(--green); }
  .rs-dot[data-tone="amber"] { background: var(--amber); }
  .rs-dot[data-tone="cold"]  { background: var(--ink-4); }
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
  /* Sits in the column stack now — must not flex-grow, or it stretches
     vertically inside .radar-id. */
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

  /* ─── Quotes list ─────
     Editorial rows: no per-row card chrome inside the already-open section,
     just a single hairline between rows and a quiet hover fill. The
     transparent left border keeps hot/soon rows aligned with the rest. */
  .qlist { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .qrow {
    transition: background var(--d-fast) var(--ease-out);
    min-width: 0;
  }
  /* ─── Row swipe shell (touch) ─── same shell as Jobs and Clients. */
  .qrow.swipe-on { position: relative; overflow: hidden; touch-action: pan-y; }
  .qrow.swipe-on .qrow-btn {
    position: relative;
    z-index: 1;
    background-color: var(--bg-0);
    transform: translateX(var(--row-x));
    transition: background var(--d-fast) var(--ease-out), transform var(--row-t, var(--d-norm)) var(--ease-out);
    touch-action: pan-y;
  }
  .qz-zones { position: absolute; inset: 0; display: flex; justify-content: flex-end; align-items: stretch; }
  .qz { display: flex; align-items: stretch; width: min(150px, calc(40% - 12px)); }
  .qz-btn {
    appearance: none;
    flex: 1;
    min-width: 0;
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    padding: 0 4px;
    background: var(--bg-3);
    border: none;
    border-radius: 0;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-1);
    text-decoration: none;
    cursor: pointer;
  }
  .qz-btn + .qz-btn { border-left: 1px solid var(--line); }
  .qz-btn:active { background: var(--bg-2); }
  .qz-l { max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  @media (prefers-reduced-motion: reduce) { .qrow.swipe-on .qrow-btn { transition: none; } }
  .qrow + .qrow { border-top: 1px solid var(--panel-line); }
  @media (hover: hover) {
    /* One flat 0.04 step — the same row-hover value every list in the cockpit
       uses, including JobRow and the dashboard's ledger rows. */
    .qrow:hover { background: var(--fill-hover); }
  }

  /* Held — same law as the radar row above, except this row already OWNS a
     left rail (the 2px border the hot/soon tones colour). So the held state
     takes that rail cobalt rather than drawing a second one beside it: one
     edge, one meaning at a time. Placed after row-hot/row-soon so held wins
     the tie — only one row is ever open, and an expired quote still says
     "Expired" on its status pill, so no fact is lost. */
  .qrow.is-open { background: var(--accent-fill); box-shadow: inset 2px 0 0 var(--accent); }
  @media (hover: hover) {
    .qrow.is-open:hover { background: color-mix(in srgb, var(--accent) 18%, transparent); }
  }
  /* Seen — the quote whose sheet you just closed. A 2px cobalt rail INSIDE
     the row so it cannot fight the border-left the status rail already owns.
     Excluded on hot/soon rows on purpose: an expired quote is already
     shouting on that exact edge, and "you were here" is the less important
     of the two facts. Same one-edge-one-meaning rule the .is-open comment
     above states. Never paints with .is-open — the class is only applied
     when no drill is up. */
  .qrow.is-seen:not(.row-hot):not(.row-soon) { box-shadow: inset 2px 0 0 var(--accent-edge); }
  .qrow-btn {
    appearance: none;
    width: 100%;
    display: grid;
    grid-template-columns: 38px minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-3) var(--s-4);
    background: transparent;
    border: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .qrow-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-md); }

  /* A quote with nobody on it yet: an empty dashed tile, not a person. */
  .q-avatar.q-avatar-blank { background: transparent; border: 1px dashed var(--line-3); box-shadow: none; }
  .q-avatar {
    width: 38px;
    height: 38px;
    border-radius: var(--r-sm);
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
    color: #fff;
    box-shadow: 0 1px 0 var(--edge) inset;
  }
  .q-id {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
  }
  .q-svc { color: var(--ink-2); font-weight: 500; max-width: 240px; }
  .q-dot { color: var(--ink-4); }
  /* Chase token — dot + short text, same vocabulary as the radar. */
  .q-chase {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--ink-3);
    font-weight: 500;
    white-space: nowrap;
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
  }
  .q-date { font-weight: 500; white-space: nowrap; color: var(--ink-3); flex-shrink: 0; }
  /* Sold-by attribution — plain muted text in the triage view only. It used
     to be a fourth capsule on the row. */
  .q-attr {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    text-transform: capitalize;
    white-space: nowrap;
    flex-shrink: 0;
  }

  /* Expiry cell — quiet by default, an urgent countdown when close. Plain
     text, never a chip: four capsules a row was the old tell. */
  .q-exp {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-xs);
    color: var(--ink-3);
    white-space: nowrap;
    justify-content: flex-end;
    min-width: 68px;
  }
  .exp-quiet { color: var(--ink-3); font-weight: 500; }
  .exp-count {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-2);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  /* Days-left in weight, not amber: the row's status dot carries the tone,
     and an amber number is the one kind of colour the grammar forbids. */
  .exp-count.exp-urgent { color: var(--ink-0); }

  /* ═══════════ RESPONSIVE ═══════════
     The .bento grid collapses to one column < 900px (app.css). Here we reflow
     the headline instrument and the list row's dense grid. */
  @media (max-width: 1100px) {
    .cmd-metrics { grid-template-columns: 1fr 1fr; row-gap: var(--s-4); }
    .cmd-metric:nth-child(odd)::before { display: none; }
  }
  @media (max-width: 720px) {
    /* The list's header, one quiet line — the chip above names the view. */
    .list-phead .eyebrow { display: none; }
    .list-phead .phead-title { font-size: var(--t-sm); font-weight: 600; color: var(--ink-2); letter-spacing: 0; }
    .list-phead { align-self: center; }
    .cmd-actions { flex-wrap: wrap; width: 100%; }
    /* One "New quote" on a phone, and it is the disc (its menu puts New quote
       first on this page) — a full-width cobalt slab under the title was a
       second primary for the same verb. */
    .new-btn { display: none; }
    /* TWO columns, not one (mobile-native §5.5). A single column turned the
       three headline numbers into three stacked rows — roughly a third of a
       phone screen of pre-list scroll before the first quote — while every
       other cockpit page (Jobs:1817, Invoices:1668) runs its numbers 2-up at
       this width. Per the Metric-in-flex law nothing here sizes the value:
       Metric's own container query reads the track it lands in and steps
       itself, so a 2-up phone row and a 4-up desktop row stay one instrument.
       Zero column gutter — the hairlines are already off at this width (next
       line), so a gutter would be dead measure, not a divider. */
    /* THE FUNNEL AS ONE ROW OF FOUR. Stacked, it was four 60px ledger rows
       with a percentage wedged between each pair — a full phone screen of
       pipeline before the first quote. Across, each stage is its name, its
       count and its value in one cell, and the board starts a screen sooner.
       The step conversions are a desk read and stay on the wider layout. */
    .funnel { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0; }
    .funnel-step { display: none; }
    .funnel-stage { padding: var(--s-2) var(--s-2) var(--s-2) 0; gap: 0; min-width: 0; }
    .funnel-stage + .funnel-step + .funnel-stage { padding-left: var(--s-2); border-left: 1px solid var(--line); border-radius: 0; }
    .fs-top { flex-direction: column; align-items: flex-start; gap: 3px; min-width: 0; }
    .fs-label { min-width: 0; }
    .fs-count { font-size: var(--t-lg); }
    .fs-value { margin-left: 0; font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }

    /* The quartet leaves the phone. Pipeline and Accepted are the chip row's
       Open and Accepted (with counts) and the funnel's rows under it; the
       sub line carries open / won / declined. Expected revenue is a desk
       number. Same call as Jobs and Invoices. */
    .cmd-metrics { display: none; }

    /* The 16px search row and the one-line chip scroller are in the global
       cockpit block (app.css) at this same breakpoint. */

    /* Row drops to identity + facts, with the trailing cluster hung under the
       name — status and expiry left, money right. No hairline of its own
       inside the row: it drew a rule between a quote and its own status,
       one divider too many (Jobs made the same cut). Status leads the line,
       since it is what the list is scanned for; the expiry follows it. */
    .qrow-btn {
      grid-template-columns: 36px minmax(0, 1fr);
      gap: 6px var(--s-3);
    }
    .q-avatar { width: 36px; height: 36px; align-self: start; margin-top: 2px; }
    .r-trail {
      grid-column: 2 / -1;
      justify-content: flex-start;
      gap: var(--s-2) var(--s-3);
      flex-wrap: wrap;
      padding-top: 0;
      margin-top: 0;
      border-top: none;
    }
    .r-trail > :global(.sp) { order: -1; }
    .q-exp { min-width: 0; justify-content: flex-start; }
    .r-amt { min-width: 0; margin-left: auto; font-size: var(--t-base); }
    .r-go { display: none; }
    /* Skeleton follows the row's phone reflow so loading and loaded occupy
       the same space. */
    .sk-row { grid-template-columns: 36px minmax(0, 1fr); gap: var(--s-3); padding: var(--s-3) var(--s-2); }
    .sk-avatar { width: 36px; height: 36px; }
    .sk-amt { display: none; }
    .loading-note { padding-left: var(--s-2); padding-right: var(--s-2); }
  }
  @media (max-width: 480px) {
    /* 375px pass: the service + date meta line can outrun the main column
       once the amount takes its cell — cap the service harder and let the
       meta wrap instead of pushing the row wide. */
    /* The service keeps its whole name on one line of its own measure; the
       date wraps after it. A 130px cap broke "Skylights + hard-to-reach
       glass" over two lines beside a date that had room to move. */
    .q-svc { max-width: 100%; white-space: nowrap; }
    .r-meta { flex-wrap: wrap; white-space: normal; row-gap: 2px; }
    .qrow-btn { padding: var(--s-3) var(--s-2); }
  }
  /* 721–960 (a tablet) has the quick-add disc too, so the page's own filled
     New button would be a second primary for the same verb — same call as
     the phone block above. */
  @media (max-width: 960px) { .new-btn { display: none; } }
</style>
