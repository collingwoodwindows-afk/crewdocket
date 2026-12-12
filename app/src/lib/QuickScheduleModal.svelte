<script>
  // Quick-schedule a job for a client — the app's booking form. Used by:
  //   - Lead → Job conversion flow (after convertLeadToClient)
  //   - Quote acceptance flow (QuoteDrill)
  //   - ClientDrill's re-book / schedule-a-clean action
  //   - Comms: ConversationPane / ThreadIntel / EmailDeck (parsed-date seeds)
  //   - CampaignDrill's book-from-blast
  // Captures date / time / duration / cleaner / service (live price-book
  // chips + free text) / total / soldBy, writes a scheduled job, fires
  // onscheduled with the new id. The Calendar books its own way (drop a
  // client on a day → createJob) and does not open this sheet.

  import { untrack } from 'svelte';
  import { store, quickScheduleJob, cleanerOptions } from './store.svelte.js';
  // livePriceBook, NOT the compiled CATALOG: main.js installs the settings
  // resolvers into catalog.js at boot, so this call composes the owner's
  // price overrides at render time. An owner who re-priced gutters in
  // Settings sees the new rate here without a redeploy.
  import { livePriceBook } from './catalog.js';
  import { isWholeJob, unitPlural, perLabel, countTotal } from './unitPrice.js';
  import { todayISO, money, moneyExact, fmtTime, isoOffsetDays, relativeDay } from './format.js';
  import { workerNoun, jobNoun, defaultJobHours } from './trades.js';

  // ── Trade vocabulary ──────────────────────────────────────────────────
  // "Cleaner" is this trade's word, not every trade's. workerNoun() resolves
  // it from settings.trade; with nothing set it returns the literal that was
  // here before, so this business reads exactly as it did.
  const Worker = $derived(workerNoun({ cap: true }));
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import { openJob } from './drills.svelte.js';
  import { nextOpenDays } from './leadReply.js';
  import { salesOptions, ownerName, displayName } from './people.js';
  import Icon from './Icon.svelte';
  // The overlay kernel — one scroll-lock census, one Escape stack, one Tab
  // trap, one exit ghost, shared with Modal and every other layer.
  import {
    acquireSheet, isTopSheet, trapTab, focusInto, restoreFocus, portal, spawnSheetGhost,
    sheetDrag
  } from './Modal.svelte';

  let {
    open = $bindable(false),
    clientId = null,            // required at submit
    suggestedTotal = 0,
    suggestedService = '',
    suggestedSoldBy = null,
    suggestedDate = '',         // 'YYYY-MM-DD' — e.g. parsed from an SMS
    suggestedTime = '',         // 'HH:MM'
    suggestedNote = '',         // e.g. what the customer wrote when they accepted
    // The blast this booking came out of, when a call site knows it (the
    // campaign drill's book-from-reply). Stamped on the job by
    // quickScheduleJob so a campaign's revenue is attributable at all — it
    // was accepted by the store and never passed by this sheet.
    campaignId = null,
    // The customer named this exact day AND hour in their own text. When the
    // operator books it unchanged the job is born confirmed: asking someone
    // to confirm the time they just asked for is a wasted round trip.
    confirmIfUnchanged = false,
    // false = stay where the booking was made (the conversation), with a
    // toast that can still open the job. The drill covering the thread hid
    // the one thing left to do there: tell the customer they're booked.
    openAfter = true,
    title = 'Schedule a job',
    subtitle = '',
    onscheduled = null,         // ({jobId}) => void
    oncancel = null
  } = $props();

  // Defaults — bump 3 days out at 9am as a reasonable starting slot. Admin
  // can immediately adjust before submitting.
  function defaultDate() {
    // The business's next open day — a day it works, past its notice, with
    // room left — the same day a first reply to a lead offers. It used to be
    // "three days from now" whatever the calendar said.
    const open = nextOpenDays(store.jobs, store.settings, todayISO(), 1)[0];
    if (open) return open;
    const d = new Date(todayISO() + 'T12:00:00');
    d.setDate(d.getDate() + 3);
    // Not a Sunday by default — the sheet opened on one for any booking made
    // on a Thursday. (Saturday stays: plenty of crews work it.)
    if (d.getDay() === 0) d.setDate(d.getDate() + 1);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  let date    = $state(defaultDate());
  let time    = $state('09:00');
  let dur     = $state(2);
  let cleaner = $state('');
  let total   = $state(0);
  let service = $state('');
  let soldBy  = $state(null);
  let note    = $state('');
  let busy    = $state(false);
  let modalEl = $state(null);
  let overlayEl = $state(null);
  let lastFocused = null;
  let sheetToken = null;
  let bodyScroll = 0;

  // Non-reactive mirror of the overlay node, so the exit can still be
  // staged from a teardown after bind:this has nulled it.
  let liveOverlay = null;
  $effect(() => { if (overlayEl) liveOverlay = overlayEl; });

  // Focus moves INTO the sheet on open and back to the trigger on close.
  // preferField:false lands on the close × — the first reachable control —
  // which is both the confirmation that focus moved and the reason a sheet
  // that opens on a date field doesn't auto-pop the native picker.
  //
  // The scroll lock used to be a direct write to
  // document.documentElement.style.overflow here, while Modal managed the
  // same property with a counter — so opening this from inside a drill and
  // closing it unlocked the page out from under the drill. acquireSheet()
  // takes a ticket from that one counter instead.
  $effect(() => {
    if (typeof document === 'undefined') return;
    if (open) {
      lastFocused = document.activeElement;
      focusInto(modalEl, { preferField: false });
    } else {
      restoreFocus(lastFocused);
    }
  });

  // The list of cleaners we've ever seen on a job — picker keeps it short
  // and avoids ambiguity (admin can type a new one but the chips cover 95%).
  const cleaners = $derived.by(() => {
    return cleanerOptions().map(displayName).sort((a, b) => a.localeCompare(b));
  });

  // Seed fields on the closed→open transition only. A suggested date/time
  // (e.g. parsed out of the customer's text) wins over the +3-days default.
  // untrack() keeps parent prop identity churn from re-running this and
  // wiping the admin's in-progress edits while the modal is open.
  let prevOpen = false;
  $effect(() => {
    const isOpen = open;
    if (isOpen && !prevOpen) {
      untrack(() => {
        date    = suggestedDate || defaultDate();
        time    = suggestedTime || '09:00';
        // The trade's own job length (a mow is not a two-hour window job).
        dur     = defaultJobHours();
        durSeeded = dur;
        cleaner = '';
        total   = Number(suggestedTotal) || 0;
        service = String(suggestedService || '');
        soldBy  = suggestedSoldBy || null;
        note    = String(suggestedNote || '');
        busy    = false;
        chipSeededTotal = false;
        allSvc  = false;
        perSvc  = null; count = '';
        // A service handed in (the client's usual, the quote's) prices
        // itself the way a tap on its chip would: a per-square-foot service
        // asks how many, a flat one fills an empty total.
        const preset = service ? book.find((s) => s.label === service) : null;
        if (preset && !Number(total)) pickService(preset);
        else if (preset?.priced && Number(preset.rate) > 0 && !isWholeJob(preset.unit)) {
          // A repeat visit arrives with last time's total ($630). When that is
          // a whole count of the rate, it opens AS the count — "1800 × $0.35"
          // — so the job (and its invoice) keep the square feet.
          const n = Number(total) / Number(preset.rate);
          if (Math.round(n) > 0 && Math.abs(n - Math.round(n)) < 0.001) {
            perSvc = preset; count = String(Math.round(n)); chipSeededTotal = true;
          }
        }
      });
    }
    prevOpen = isOpen;
  });

  // ─── The day: a week of chips, and the phone's own picker for the rest ──
  // A raw "2026-10-18" in a date box was the first thing this sheet said.
  const dayChips = $derived.by(() => {
    const out = [];
    for (let i = 0; i < 7; i++) {
      const iso = isoOffsetDays(todayISO(), i);
      const d = new Date(iso + 'T12:00:00');
      out.push({
        iso,
        top: i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString('en-CA', { weekday: 'short' }),
        sub: d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })
      });
    }
    return out;
  });
  const dateInWeek = $derived(dayChips.some((c) => c.iso === date));
  // A day pulled from a text ("thursday") sat off the right edge of a phone,
  // so the sheet opened with no visible day picked. Bring the picked chip
  // into view whenever the day changes; the row scrolls, the page does not.
  let dayRowEl = $state(null);
  $effect(() => {
    const d = date, row = dayRowEl;
    if (!open || !row || !d) return;
    requestAnimationFrame(() => {
      const on = row.querySelector('.day.active');
      if (!on) return;
      const l = on.offsetLeft - row.offsetLeft, r = l + on.offsetWidth;
      if (l < row.scrollLeft || r > row.scrollLeft + row.clientWidth) row.scrollLeft = Math.max(0, l - 12);
    });
  });
  const pickedDay = $derived.by(() => {
    if (!date) return null;
    const d = new Date(date + 'T12:00:00');
    if (isNaN(d.getTime())) return null;
    return { top: d.toLocaleDateString('en-CA', { weekday: 'short' }), sub: d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }) };
  });
  const bookLabel = $derived.by(() => {
    const rd = relativeDay(date);
    if (!rd) return 'Book';
    return 'Book ' + (rd === 'Today' || rd === 'Tomorrow' ? rd.toLowerCase() : rd);
  });
  function openPicker(e) {
    try { e.currentTarget.showPicker?.(); } catch (_) { /* the native tap still opens it */ }
  }

  // ─── Which services show ───
  // The ones with a price; the rest behind "N more". A brand-new book is
  // twelve services and four prices — eight "no price" chips was most of
  // the sheet.
  let allSvc = $state(false);
  const pricedBook = $derived(book.filter((s) => s.priced && Number(s.rate) > 0));
  const shownBook = $derived(
    allSvc || pricedBook.length === 0
      ? book
      : book.filter((s) => (s.priced && Number(s.rate) > 0) || s.label === service)
  );
  const moreSvc = $derived(book.length - shownBook.length);

  const clientName = $derived.by(() => {
    const c = (store.clients || []).find(x => x.id === Number(clientId));
    return c?.name || '(client)';
  });
  // Who and where, under the title: "Priya Raman · 14 Birchwood Cres".
  const clientLine = $derived.by(() => {
    const c = (store.clients || []).find(x => x.id === Number(clientId));
    const street = String(c?.address || '').split(',')[0].trim();
    return clientName + (street ? ' · ' + street : '');
  });

  // ─── Service chips off the live price book ────────────────────────────
  // One tap names the service; free text below stays the escape hatch. A
  // FLAT-priced service may also seed the total — but only into a $0 field
  // or over a total this picker itself seeded. A figure the admin typed
  // (or a suggestedTotal from the quote/client) is money and is never
  // overwritten by a chip.
  const book = $derived(livePriceBook());
  let chipSeededTotal = $state(false);
  let durSeeded = null;
  // A per-unit price ("$6 / window") asks how many and fills the total from
  // the count (lib/unitPrice.js) — the chip used to name the service only.
  let perSvc = $state(null);
  let count = $state('');
  const countSum = $derived(perSvc ? countTotal(count, perSvc.rate) : null);
  $effect(() => {
    const t = countSum;
    if (t == null) return;
    untrack(() => { total = t; chipSeededTotal = true; });
  });
  $effect(() => { if (perSvc && service !== perSvc.label) { perSvc = null; count = ''; } });
  function pickService(svc) {
    service = svc.label;
    perSvc = null; count = '';
    // A service with its own length re-seeds the duration — unless it was typed.
    if (svc.key && dur === durSeeded) { dur = defaultJobHours(svc.key); durSeeded = dur; }
    const flat = isWholeJob(svc.unit);
    if (svc.priced && Number(svc.rate) > 0 && !flat && (Number(total) === 0 || chipSeededTotal)) {
      perSvc = svc;
      if (/hour/i.test(String(svc.unit)) && Number(dur) > 0) count = String(dur);
    }
    if (flat) {
      if (Number(total) === 0 || chipSeededTotal) {
        total = Number(svc.rate) || 0;
        chipSeededTotal = true;
      }
    } else if (chipSeededTotal) {
      // The previous chip's flat rate does not price a per-unit service —
      // hand the field back to the caller's suggestion rather than lying.
      total = Number(suggestedTotal) || 0;
      chipSeededTotal = false;
    }
  }

  async function submit() {
    if (busy) return;
    if (!clientId)   { toast.error('Pick a customer first.'); return; }
    if (!date)       { toast.error('Pick a date');    return; }
    busy = true;
    const wasAsked = !!(confirmIfUnchanged && suggestedDate && suggestedTime
      && date === suggestedDate && time === suggestedTime);
    try {
      const id = await quickScheduleJob({
        clientId,
        date,
        time,
        dur,
        cleaner,
        total,
        service,
        soldBy,
        notes: note,
        campaignId,
        confirmed: wasAsked,
        // Booked by the count (and the total still is that count): the
        // invoice bills it as "20 × $6.00".
        ...(perSvc && countSum != null && Number(total) === countSum ? { qty: parseFloat(String(count).replace(/,/g, '')), unitRate: Number(perSvc.rate), unit: perSvc.unit } : {})
      });
      // Say when, not what the screen is about to do ("opening job").
      const said = `Booked · ${relativeDay(date)}${time ? ' at ' + fmtTime(time) : ''}`;
      open = false;
      onscheduled?.({ jobId: id, date, time, confirmed: wasAsked });
      if (!openAfter) {
        toast.success(said, { actionLabel: 'Open job', action: () => openJob(id), duration: 6000 });
        return;
      }
      toast.success(said);
      // Open the drill so admin can immediately tweak / confirm. Directly,
      // with no close-then-wait dance: openDrill swaps the slot atomically
      // (see the registry contract in drills.svelte.js), and a timer here
      // raced the sheet's own teardown.
      openJob(id);
    } catch (e) {
      console.error(e);
      toast.error(actionFailed('schedule that job', e));
    } finally {
      busy = false;
    }
  }

  function cancel() {
    if (busy) return;
    open = false;
    oncancel?.();
  }

  function onKey(e) {
    if (!open) return;
    // Only the topmost layer reacts. This sheet opens over lead, quote and
    // client drills; without the check one Escape dismissed both.
    if (!isTopSheet(sheetToken)) return;
    if (e.key === 'Escape') { cancel(); return; }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { submit(); return; }
    if (e.key === 'Tab') trapTab(e, modalEl);
  }
  // Registration + listener exist only while the dialog is showing — no
  // app-wide keydown work when the sheet is closed.
  $effect(() => {
    if (!open || typeof window === 'undefined') return;
    // onBack hands the kernel the SAME cancel() the × runs: as a bottom sheet
    // this IS the screen, so the hardware Back has to dismiss it rather than
    // walk off the page behind it. The kernel stacks its entry above whatever
    // the drill underneath parked, so one press closes exactly one layer.
    // UNVERIFIED-ON-DEVICE.
    const sheet = acquireSheet({ onBack: cancel });
    sheetToken = sheet.token;
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      sheetToken = null;
      sheet.release();
    };
  });

  // Exit ghost — the same clone-and-play mechanism every other layer uses,
  // so this sheet leaves the way it arrived instead of blinking out.
  let wasOpen = false;
  let dropGhost = null;
  $effect.pre(() => {
    if (open) {
      wasOpen = true;
      if (dropGhost) { dropGhost(); dropGhost = null; }
      return;
    }
    if (!wasOpen) return;
    wasOpen = false;
    dropGhost = spawnSheetGhost(liveOverlay, { scrollTop: bodyScroll });
  });
</script>

{#if open}
  <!-- PORTALLED to <body>. This sheet is rendered from inside
       ConversationPane, ThreadIntel, EmailDeck and four drills — panes that
       animate, and any transform on an ancestor makes position:fixed
       resolve against THAT box instead of the viewport, so the backdrop
       stops covering the screen and the sheet lands somewhere inside the
       pane. Reparenting to <body> makes that structurally impossible.
       bind:open and every other prop are untouched: this moves DOM, not
       state. -->
  <div
    bind:this={overlayEl}
    class="qs-backdrop"
    data-ovl="root"
    use:portal
    use:sheetDrag={{ isTop: () => isTopSheet(sheetToken), onCommit: cancel }}
    onclick={(e) => { if (e.target === e.currentTarget || e.target.dataset?.ovl === 'scrim') cancel(); }}
    role="presentation"
  >
    <!-- Scrim is a SIBLING of the panel — the panel travels at full
         opacity while the dark fades independently. -->
    <div class="qs-scrim" data-ovl="scrim" aria-hidden="true"></div>
    <div
      bind:this={modalEl}
      class="qs-modal"
      data-ovl="panel"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabindex="-1"
    >
      <header class="qs-head">
        <div class="qs-head-text">
          <h3>{title}</h3>
          <p class="qs-sub">{subtitle || clientLine}</p>
        </div>
        <button class="qs-close" type="button" onclick={cancel} aria-label="Close" title="Close (Esc)"><Icon name="close" size={14} /></button>
      </header>

      <div class="qs-body" data-ovl="body" onscroll={(e) => { bodyScroll = e.currentTarget.scrollTop; }}>
        <div class="field">
          <span class="field-label" id="qs-day-label">Day</span>
          <div class="day-row" role="group" aria-labelledby="qs-day-label" bind:this={dayRowEl}>
            {#each dayChips as c (c.iso)}
              <button type="button" class="day" class:active={date === c.iso} aria-pressed={date === c.iso} onclick={() => { date = c.iso; }}>
                <span class="day-top">{c.top}</span><span class="day-sub num">{c.sub}</span>
              </button>
            {/each}
            <!-- Any other day: the phone's own date wheel, laid over a chip. -->
            <span class="day day-pick" class:active={!dateInWeek && !!pickedDay}>
              <span class="day-top">{!dateInWeek && pickedDay ? pickedDay.top : 'Later'}</span>
              <span class="day-sub num">{!dateInWeek && pickedDay ? pickedDay.sub : 'pick a day'}</span>
              <input type="date" bind:value={date} required aria-label="Pick another day" onclick={openPicker} />
            </span>
          </div>
        </div>

        <div class="row-2 row-keep">
          <label class="field">
            <span class="field-label">Start</span>
            <input class="text-input" type="time" bind:value={time} />
          </label>
          <label class="field">
            <span class="field-label">Hours</span>
            <input class="text-input num" type="number" inputmode="decimal" min="0" step="0.5" bind:value={dur} />
          </label>
        </div>

        <div class="field">
          <span class="field-label">Service</span>
          <div class="chip-row svc-row">
            {#each shownBook as svc (svc.key)}
              <button
                type="button"
                class="chip"
                class:active={service === svc.label}
                onclick={() => pickService(svc)}
                title={svc.priced && Number(svc.rate) > 0 ? `${moneyExact(svc.rate)} ${svc.unit}` : 'No price set yet'}
              >{svc.label}{#if svc.priced && Number(svc.rate) > 0}<span class="chip-rate num">{moneyExact(svc.rate)}{perLabel(svc.unit)}</span>{:else}<span class="chip-rate none">no price</span>{/if}</button>
            {/each}
            {#if moreSvc > 0}
              <button type="button" class="chip chip-more" onclick={() => { allSvc = true; }}>{moreSvc} more</button>
            {/if}
          </div>
          {#if perSvc}
            <div class="row-2 row-keep count-row">
              <label class="field">
                <span class="field-label">How many {unitPlural(perSvc.unit)}?</span>
                <!-- Selects on focus: a repeat visit arrives with last time's
                     count, and typing onto "1800" made "18001800" (a $6.3M job). -->
                <input class="text-input num" type="text" inputmode="decimal" autocomplete="off" placeholder="0" bind:value={count} onfocus={(e) => e.currentTarget.select()} />
              </label>
              <span class="count-sum num">× {moneyExact(perSvc.rate)}{countSum != null ? ' = ' + money(countSum) : ''}</span>
            </div>
          {/if}
          <input class="text-input" type="text" bind:value={service} placeholder="Or type a custom service" aria-label="Service" />
        </div>

        <label class="field">
          <span class="field-label">Price</span>
          <!-- After the service, because the service fills it. A $0 total
               shows as an empty box with a hint, not a hard "0" to type over. -->
          <span class="money-wrap">
            <span class="money-affix" aria-hidden="true">$</span>
            <input class="text-input num" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0"
              value={Number(total) ? total : ''}
              oninput={(e) => { total = Number(e.currentTarget.value) || 0; chipSeededTotal = false; }} />
          </span>
        </label>

        <!-- No crew yet (a one-person business): one "Unassigned" chip is a
             question with no choice in it. -->
        {#if cleaners.length > 0}
        <div class="field">
          <span class="field-label">{Worker}</span>
          <div class="chip-row">
            <button
              type="button"
              class="chip"
              class:active={cleaner === ''}
              onclick={() => cleaner = ''}
            >Unassigned</button>
            {#each cleaners as cn (cn)}
              <button
                type="button"
                class="chip"
                class:active={cleaner === cn}
                onclick={() => cleaner = cn}
              >{cn}</button>
            {/each}
          </div>
        </div>
        {/if}

        <!-- Only when someone besides the owner sells on commission — one
             chip with nothing to choose is a question nobody asked. -->
        {#if salesOptions().length > 0}
        <div class="field">
          <span class="field-label">Sold by <span class="optional">commission attribution</span></span>
          <div class="chip-row">
            <button type="button" class="chip" class:active={!soldBy || soldBy === 'admin'} onclick={() => soldBy = null}>{ownerName() || 'Owner'} · in-house</button>
            {#each salesOptions() as o (o.soldBy)}
              <button type="button" class="chip" class:active={soldBy === o.soldBy} onclick={() => soldBy = o.soldBy}>{o.label} ({Math.round(o.pct * 100)}%)</button>
            {/each}
          </div>
        </div>
        {/if}

        <label class="field">
          <span class="field-label">Note <span class="optional">optional</span></span>
          <input class="text-input" type="text" bind:value={note} placeholder="e.g. Side gate is unlocked" />
        </label>
      </div>

      <footer class="qs-foot">
        <button class="btn-ghost" type="button" onclick={cancel} disabled={busy}>Not now</button>
        <button class="btn-primary" type="button" onclick={submit} disabled={busy || !date}>
          {#if busy}Booking…{:else}{bookLabel}{/if}
        </button>
      </footer>
    </div>
  </div>
{/if}

<style>
  /* ─── House overlay vocabulary ───
     Identical to Modal, the payout sheet and the cash picker: same scrim
     colour and curve, same flat elevated fill (was --bg-1, one step off
     every other layer), same hairline, same 14px radius, same neutral drop
     shadow, same 280ms ease-out entry (was a spring with a scale, the only
     overshoot left in the overlay family). */
  .qs-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-overlay-action);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--s-5);
    --ease-drawer: var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
  }
  .qs-scrim {
    position: absolute;
    inset: 0;
    background: rgba(7, 7, 10, 0.72);
    animation: qsScrimIn 280ms var(--ease-out) both;
  }
  @keyframes qsScrimIn { from { opacity: 0; } to { opacity: 1; } }

  .qs-modal {
    position: relative;
    width: 100%;
    max-width: 540px;
    max-height: calc(100dvh - var(--s-6));
    background: var(--surface-overlay, var(--panel-fill));
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    box-shadow: 0 32px 90px rgba(15, 23, 42, 0.132), 0 10px 30px rgba(15, 23, 42, 0.084);
    display: flex;
    flex-direction: column;
    min-height: 0;
    animation: qsIn 280ms var(--ease-out);
    overflow: hidden;
  }
  @keyframes qsIn { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: translateY(0); } }

  /* ─── Exit — played by the ghost clone (see Modal's kernel) ───
     Starts from --exit-from / --exit-op, the live values sampled at the
     moment of dismissal. */
  .qs-backdrop:global(.is-closing) { pointer-events: none; }
  .qs-backdrop:global(.is-closing) .qs-modal :global(*) { animation: none !important; }
  .qs-backdrop:global(.is-closing) .qs-scrim {
    animation: qsScrimOut 200ms var(--ease-out) both;
  }
  .qs-backdrop:global(.is-closing) .qs-modal {
    animation: qsOut 200ms var(--ease-in-out, cubic-bezier(0.77, 0, 0.175, 1)) both;
  }
  @keyframes qsScrimOut {
    from { opacity: var(--exit-op, 1); }
    to   { opacity: 0; }
  }
  @keyframes qsOut {
    from { opacity: var(--exit-op, 1); transform: var(--exit-from, translateY(0) scale(1)); }
    to   { opacity: 0; transform: translateY(6px) scale(0.98); }
  }

  .qs-head {
    padding: var(--s-4) var(--s-5);
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--s-3);
    border-bottom: 1px solid var(--line);
    flex: none;
  }
  /* Truncation rail — a long title yields before the close × moves. */
  .qs-head-text { min-width: 0; }
  .qs-head h3 {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .qs-head h3 { margin: 4px 0 2px; font-size: var(--t-lg); }
  .qs-sub { margin: 0; font-size: var(--t-xs); color: var(--ink-3); }
  .qs-close {
    appearance: none;
    flex: none;
    width: 30px; height: 30px;
    border-radius: 50%;
    background: rgba(15, 23, 42, 0.048);
    border: 1px solid var(--line);
    color: var(--ink-2);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .qs-close:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.12); }
  .qs-close:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

  .qs-body {
    padding: var(--s-4) var(--s-5);
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }
  .row-2 { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-3); }
  .field { display: flex; flex-direction: column; gap: 6px; }
  .field-label {
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-3);
    text-transform: none;
    letter-spacing: 0;
  }
  .optional { color: var(--ink-3); font-weight: 600; opacity: 0.7; }
  .text-input {
    appearance: none;
    background: var(--bg-0, #fff);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    padding: 10px 12px;
    font: inherit;
    font-size: var(--t-sm);
    outline: none;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .text-input:focus { border-color: var(--accent); background: var(--bg-0, #fff); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }

  .chip-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chip {
    appearance: none;
    background: rgba(15, 23, 42, 0.036);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-1);
    padding: 6px 12px;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    cursor: pointer;
    transition: all var(--d-fast) var(--ease-out);
  }
  .chip:hover { background: rgba(15, 23, 42, 0.072); }
  /* Selected chip: fill + hairline step, ink label — the same "active"
     vocabulary the payout sheet's method buttons use. */
  .chip.active {
    background: var(--accent-fill);
    border-color: var(--accent-edge);
    color: var(--ink-0);
  }
  .chip:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

  /* Service chips — the rate rides along a step quieter than the label, so
     the row reads "Gutter Cleaning $200" as one phrase. */
  .chip-rate {
    margin-left: 6px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
  }
  .chip.active .chip-rate { color: var(--cwc-cobalt-2); }
  .chip-rate.none { font-family: inherit; font-weight: 500; color: var(--ink-4, var(--ink-3)); }
  /* Twelve-plus services wrap tall on a phone; cap the block and let it
     scroll inside itself rather than pushing the date field off screen. */
  .svc-row {
    max-height: 148px;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }

  .qs-foot {
    padding: var(--s-4) var(--s-5);
    border-top: 1px solid var(--line);
    display: flex;
    justify-content: flex-end;
    gap: var(--s-3);
    flex: none;
  }
  .btn-ghost {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-pill);
    color: var(--ink-2);
    padding: 8px 16px;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .btn-ghost:hover:not(:disabled) { background: rgba(15, 23, 42, 0.048); color: var(--ink-0); }
  .btn-ghost:disabled { opacity: 0.5; cursor: not-allowed; }
  /* CARBON: flat solid primary, no gradient, no glow, no lift.
     --accent-solid, NOT --cwc-cobalt: the brand blue is a rail-and-dot
     colour and only clears ~3.7:1 under a white label. --accent-solid
     (#059669, 5.17:1) exists for exactly this case, and this button books
     a job — it is not the place to be under AA. */
  .btn-primary {
    appearance: none;
    background: var(--accent-solid);
    border: 1px solid transparent;
    border-radius: var(--r-pill);
    color: white;
    padding: 9px 22px;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), opacity var(--d-fast) var(--ease-out);
  }
  .btn-primary:hover:not(:disabled) { background: var(--accent-solid-hover, var(--accent-solid)); }
  .btn-primary:active:not(:disabled) { background: var(--accent-solid-press, var(--accent-solid)); }
  .btn-primary:disabled { opacity: 0.45; cursor: not-allowed; }
  .btn-ghost:focus-visible,
  .btn-primary:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

  /* ─── Phone: a full-height sheet ───
     This is a form of eight fields, so it earns the full-height treatment
     rather than a content-height sheet that jumps as chips wrap — the same
     rule Modal applies to drills. It still READS as a sheet: rounded top
     corners, a drag handle and a strip of scrim above it, instead of the
     edge-to-edge borderless page it used to be (which was indistinguishable
     from a route change and had no visible way back except the ×). */
  @media (max-width: 720px) {
    .qs-backdrop {
      padding: 0;
      align-items: flex-end;
      justify-content: stretch;
    }
    .qs-scrim { animation: qsScrimIn var(--d-sheet-in, 500ms) var(--ease-drawer) both; }
    .qs-modal {
      max-width: none;
      width: 100%;
      height: calc(100dvh - max(16px, env(safe-area-inset-top, 0px)) - var(--comms-kb, 0px));
      max-height: calc(100dvh - max(16px, env(safe-area-inset-top, 0px)) - var(--comms-kb, 0px));
      border-radius: var(--r-lg) var(--r-lg) 0 0;
      border-bottom: none;
      box-shadow: 0 -12px 40px rgba(15, 23, 42, 0.11);
      animation: qsSheetUp var(--d-sheet-in, 500ms) var(--ease-drawer);
    }
    .qs-backdrop:global(.is-closing) .qs-scrim {
      animation-duration: var(--exit-ms, var(--d-scrim-out, 250ms));
      animation-timing-function: var(--ease-drawer);
    }
    .qs-backdrop:global(.is-closing) .qs-modal {
      animation: qsSheetDown var(--exit-ms, var(--d-sheet-out, 280ms)) var(--ease-drawer) both;
    }
    .qs-head {
      padding: calc(var(--s-4) + 8px)
               calc(var(--s-3) + env(safe-area-inset-right, 0px))
               var(--s-4)
               calc(var(--s-4) + env(safe-area-inset-left, 0px));
    }
    .qs-body {
      flex: 1;
      padding-left: calc(var(--s-4) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-4) + env(safe-area-inset-right, 0px));
    }
    .qs-foot {
      padding: var(--s-3)
               calc(var(--s-4) + env(safe-area-inset-right, 0px))
               calc(var(--s-3) + env(safe-area-inset-bottom, 0px))
               calc(var(--s-4) + env(safe-area-inset-left, 0px));
      gap: var(--s-2);
    }
    /* Stack the paired fields — 2-col grids read cramped at phone width. */
    .row-2 { grid-template-columns: minmax(0, 1fr); }
    /* Real thumb targets: 44px close, 44px fields, and the commit action
       takes the wide share of the bottom row. */
    .qs-close { width: 44px; height: 44px; }
    .text-input { min-height: 44px; }
    .chip { min-height: 44px; padding: 6px 16px; display: inline-flex; align-items: center; }
    .btn-ghost { min-height: 48px; padding: 10px 18px; flex: 0 1 auto; }
    .btn-primary { min-height: 48px; padding: 10px 18px; flex: 2 1 auto; }
  }
  @keyframes qsSheetUp {
    from { transform: translateY(100%); }
    to   { transform: translateY(0); }
  }
  @keyframes qsSheetDown {
    from { transform: var(--exit-from, translateY(0)); }
    to   { transform: translateY(100%); }
  }

  /* Reduced motion — instant in and out. */
  @media (prefers-reduced-motion: reduce) {
    .qs-scrim,
    .qs-modal {
      animation-duration: 0.001ms !important;
      animation-delay: 0ms !important;
    }
  }

  /* ─── The honest grabber ───────────────────────────────────────────
     This sheet painted a 36x4 handle on every viewport under 720px, a narrow
     desktop window included, and nothing could ever pull it — a control that
     isn't one. The gesture is real now (use:sheetDrag on the layer, the
     overlay kernel's own action), so the handle appears exactly where the
     gesture does: the same two conditions swipeAllowed() tests, a touch
     pointer and sheet territory. While the finger has the sheet it thickens
     and brightens, so the grabber is a live readout of the drag rather than
     a picture of one.
     :global on the attribute half — data-drag is stamped by the kernel's
     action with setAttribute, so the compiler cannot see it in the template;
     the class keeps its scoping hash. */
  @media (max-width: 720px) and (hover: none) {
    .qs-modal::after {
      content: '';
      position: absolute;
      top: 8px;
      left: 50%;
      transform: translateX(-50%);
      transform-origin: center;
      width: 36px;
      height: 4px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.216);
      pointer-events: none;
      z-index: 1;
      /* scaleX, not width: a LAYOUT property animated on the pseudo-element
         of a panel that is being transformed on every pointermove is the one
         frame budget this sheet cannot spare. 1.28 is 46/36 exactly, and
         transform-origin has to be restated because the base rule centres
         with translateX(-50%). */
      transition:
        transform var(--d-fast) var(--ease-out),
        background var(--d-fast) var(--ease-out);
    }
    .qs-modal:global([data-drag="1"])::after {
      transform: translateX(-50%) scaleX(1.28);
      background: rgba(15, 23, 42, 0.36);
    }
  }
  /* The day row: a week of two-line chips that scrolls sideways on a
     phone, plus "Later" carrying the native picker. */
  .day-row {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    scrollbar-width: none;
    overscroll-behavior-x: contain;
    margin: 0 calc(-1 * var(--s-1, 4px));
    padding: 2px var(--s-1, 4px);
  }
  .day-row::-webkit-scrollbar { display: none; }
  /* A desk modal has room for the week on two lines; sideways scrolling
     is a phone gesture (it cut "Tue" in half with no scrollbar to say so). */
  @media (min-width: 721px) {
    .day-row { flex-wrap: wrap; overflow: visible; margin: 0; padding: 0; }
    .day-row .day { min-width: 0; flex: 1 0 calc(25% - 6px); }
  }
  .day {
    position: relative;
    flex: none;
    display: inline-flex;
    flex-direction: column;
    align-items: flex-start;
    justify-content: center;
    gap: 1px;
    min-width: 76px;
    min-height: 52px;
    padding: 6px 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: rgba(15, 23, 42, 0.036);
    color: var(--ink-1);
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .day:hover { background: rgba(15, 23, 42, 0.072); }
  .day.active { background: var(--accent-fill); border-color: var(--accent-edge); color: var(--ink-0); }
  .day:focus-visible, .day-pick:focus-within { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .day-top { font-size: var(--t-sm); font-weight: 600; line-height: 1.2; }
  .day-sub { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); line-height: 1.2; }
  .day.active .day-sub { color: var(--ink-2); }
  .day-pick input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    cursor: pointer;
    border: 0;
    padding: 0;
  }
  /* Start and hours stay side by side even on a phone — two short boxes. */
  .row-2.row-keep { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
  .row-keep .text-input { width: 100%; min-width: 0; }
  .chip-more { color: var(--ink-3); }
  .money-wrap { position: relative; display: flex; align-items: center; }
  .money-affix { position: absolute; left: 12px; color: var(--ink-3); font-size: var(--t-sm); pointer-events: none; }
  .money-wrap .text-input { width: 100%; padding-left: 26px; }
  .count-row { align-items: end; }
  .count-sum { padding-bottom: 12px; font-size: var(--t-sm); color: var(--ink-2); }
</style>
