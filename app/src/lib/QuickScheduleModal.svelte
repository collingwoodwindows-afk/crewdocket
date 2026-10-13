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
  import { todayISO, money, fmtTime } from './format.js';
  import { workerNoun, jobNoun, defaultJobHours } from './trades.js';

  // ── Trade vocabulary ──────────────────────────────────────────────────
  // "Cleaner" is this trade's word, not every trade's. workerNoun() resolves
  // it from settings.trade; with nothing set it returns the literal that was
  // here before, so this business reads exactly as it did.
  const Worker = $derived(workerNoun({ cap: true }));
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import { openJob } from './drills.svelte.js';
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
    // The blast this booking came out of, when a call site knows it (the
    // campaign drill's book-from-reply). Stamped on the job by
    // quickScheduleJob so a campaign's revenue is attributable at all — it
    // was accepted by the store and never passed by this sheet.
    campaignId = null,
    title = 'Schedule a job',
    subtitle = '',
    onscheduled = null,         // ({jobId}) => void
    oncancel = null
  } = $props();

  // Defaults — bump 3 days out at 9am as a reasonable starting slot. Admin
  // can immediately adjust before submitting.
  function defaultDate() {
    const d = new Date(todayISO() + 'T12:00:00');
    d.setDate(d.getDate() + 3);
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
        note    = '';
        busy    = false;
        chipSeededTotal = false;
      });
    }
    prevOpen = isOpen;
  });

  const clientName = $derived.by(() => {
    const c = (store.clients || []).find(x => x.id === Number(clientId));
    return c?.name || '(client)';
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
    if (!clientId)   { toast.error('Missing client'); return; }
    if (!date)       { toast.error('Pick a date');    return; }
    busy = true;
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
        // Booked by the count (and the total still is that count): the
        // invoice bills it as "20 × $6.00".
        ...(perSvc && countSum != null && Number(total) === countSum ? { qty: parseFloat(String(count).replace(/,/g, '')), unitRate: Number(perSvc.rate) } : {})
      });
      toast.success('Scheduled · opening job');
      open = false;
      onscheduled?.({ jobId: id });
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
          <p class="qs-eyebrow"><Icon name="calendar" size={10} /> Quick schedule</p>
          <h3>{title}</h3>
          <p class="qs-sub">{subtitle || `Booking ${clientName}`}</p>
        </div>
        <button class="qs-close" type="button" onclick={cancel} aria-label="Close" title="Close (Esc)"><Icon name="close" size={14} /></button>
      </header>

      <div class="qs-body" data-ovl="body" onscroll={(e) => { bodyScroll = e.currentTarget.scrollTop; }}>
        <div class="row-2">
          <label class="field">
            <span class="field-label">Date</span>
            <input class="text-input" type="date" bind:value={date} required />
          </label>
          <label class="field">
            <span class="field-label">Time</span>
            <input class="text-input" type="time" bind:value={time} />
          </label>
        </div>

        <div class="row-2">
          <label class="field">
            <span class="field-label">Hours</span>
            <input class="text-input mono num" type="number" inputmode="decimal" min="0" step="0.5" bind:value={dur} />
          </label>
          <label class="field">
            <span class="field-label">Total <span class="optional">$</span></span>
            <!-- A $0 total shows as an empty box with a hint, not a hard "0"
                 the owner has to select and type over. -->
            <input class="text-input mono num" type="number" inputmode="decimal" min="0" step="1" placeholder="Price"
              value={Number(total) ? total : ''}
              oninput={(e) => { total = Number(e.currentTarget.value) || 0; chipSeededTotal = false; }} />
          </label>
        </div>

        <div class="field">
          <span class="field-label">Service <span class="optional">from your price book</span></span>
          <div class="chip-row svc-row">
            {#each book as svc (svc.key)}
              <button
                type="button"
                class="chip"
                class:active={service === svc.label}
                onclick={() => pickService(svc)}
                title={svc.priced && Number(svc.rate) > 0 ? `${money(svc.rate)} ${svc.unit}` : 'No price set yet'}
              >{svc.label}{#if svc.priced && Number(svc.rate) > 0}<span class="chip-rate num">{money(svc.rate)}{perLabel(svc.unit)}</span>{:else}<span class="chip-rate none">no price</span>{/if}</button>
            {/each}
          </div>
          {#if perSvc}
            <div class="row-2 count-row">
              <label class="field">
                <span class="field-label">How many {unitPlural(perSvc.unit)}?</span>
                <input class="text-input mono num" type="text" inputmode="decimal" autocomplete="off" placeholder="0" bind:value={count} />
              </label>
              <span class="count-sum num">× {money(perSvc.rate)}{countSum != null ? ' = ' + money(countSum) : ''}</span>
            </div>
          {/if}
          <input class="text-input" type="text" bind:value={service} placeholder="Or type a custom service" />
        </div>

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
          {#if busy}Scheduling…{:else}Schedule{/if}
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
    box-shadow: 0 32px 90px rgba(0,0,0,0.66), 0 10px 30px rgba(0,0,0,0.42);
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
  .qs-eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    text-transform: none;
    letter-spacing: 0.01em;
    margin: 0;
  }
  .qs-head h3 { margin: 4px 0 2px; font-size: var(--t-lg); }
  .qs-sub { margin: 0; font-size: var(--t-xs); color: var(--ink-3); }
  .qs-close {
    appearance: none;
    flex: none;
    width: 30px; height: 30px;
    border-radius: 50%;
    background: rgba(255,255,255,0.04);
    border: 1px solid var(--line);
    color: var(--ink-2);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .qs-close:hover { color: var(--ink-0); background: rgba(255,255,255,0.10); }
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
    background: rgba(255,255,255,0.04);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-0);
    padding: 10px 12px;
    font: inherit;
    font-size: var(--t-sm);
    outline: none;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .text-input:focus { border-color: var(--accent-edge); }

  .chip-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chip {
    appearance: none;
    background: rgba(255,255,255,0.03);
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
  .chip:hover { background: rgba(255,255,255,0.06); }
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
  .btn-ghost:hover:not(:disabled) { background: rgba(255,255,255,0.04); color: var(--ink-0); }
  .btn-ghost:disabled { opacity: 0.5; cursor: not-allowed; }
  /* CARBON: flat solid primary, no gradient, no glow, no lift.
     --accent-solid, NOT --cwc-cobalt: the brand blue is a rail-and-dot
     colour and only clears ~3.7:1 under a white label. --accent-solid
     (#2563eb, 5.17:1) exists for exactly this case, and this button books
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
      box-shadow: 0 -12px 40px rgba(0,0,0,0.55);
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
    .row-2 { grid-template-columns: 1fr; }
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
      background: rgba(255,255,255,0.18);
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
      background: rgba(255,255,255,0.36);
    }
  }
  .count-row { align-items: end; }
  .count-sum { padding-bottom: 12px; font-size: var(--t-sm); color: var(--ink-2); }
</style>
