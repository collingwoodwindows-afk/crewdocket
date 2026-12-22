<script>
  // Admin-only "Settle up with a cleaner" overlay. Captures amount, method,
  // optional note + date, writes a payoutRecord, and closes. The CleanerDrill
  // and Crew page both wire this in so Sam can pay $4,030 to Duk in two taps.

  import { createPayoutRecord } from './store.svelte.js';
  import { actionFailed } from './firestore.js';
  import { money, todayISO } from './format.js';
  import { toast } from './toast.svelte.js';
  import Icon from './Icon.svelte';
  import { autofocus } from './actions.js';
  // The overlay kernel — one scroll-lock census, one Escape stack, one Tab
  // trap, one exit ghost, shared with Modal and every other layer.
  import {
    acquireSheet, isTopSheet, trapTab, restoreFocus, portal, spawnSheetGhost,
    sheetDrag
  } from './Modal.svelte';

  let {
    open = $bindable(false),
    crewMember = '',          // cleaner display name
    suggestedAmount = 0,      // pre-fills the amount input — usually netOwed
    cashHeld = 0,             // cash they're already holding (netOwed nets it)
    onsettled = null,         // callback after successful payout: ({record}) => void
    oncancel  = null
  } = $props();

  const METHODS = ['e-Transfer', 'Cash', 'Cheque', 'Other'];
  // Two taps saved on every payout: Sam types the same handful of notes.
  const NOTE_PRESETS = ['Weekly pay', 'Advance', 'Partial', 'Cash on hand'];
  // Same "remember what I did last time" idiom CashCollectorPicker uses for
  // the collector. Almost every payout is an e-Transfer, but during a week of
  // cash settlements re-picking Cash four times in a row is pure friction.
  const LAST_METHOD_KEY = 'v2.payout.lastMethod';

  let amount = $state(0);
  let method = $state('e-Transfer');
  let note   = $state('');
  let date   = $state(todayISO());
  let busy   = $state(false);
  let modalEl = $state(null);
  let overlayEl = $state(null);
  let lastFocused = null;
  let sheetToken = null;
  let bodyScroll = 0;

  // Non-reactive mirror of the overlay node, so the exit can still be
  // staged from a teardown after bind:this has nulled it.
  let liveOverlay = null;
  $effect(() => { if (overlayEl) liveOverlay = overlayEl; });

  // Re-seed every time the modal opens so a fresh "Settle up $4,030" doesn't
  // inherit the previous payout's amount.
  $effect(() => {
    if (open) {
      amount = Number(suggestedAmount) || 0;
      let remembered = '';
      try { remembered = localStorage.getItem(LAST_METHOD_KEY) || ''; } catch (_) {}
      method = METHODS.includes(remembered) ? remembered : 'e-Transfer';
      note   = '';
      date   = todayISO();
      busy   = false;
    }
  });

  // Restore focus on close. Focus-in is handled by use:autofocus on the
  // amount input — the one field this sheet exists to fill.
  //
  // The scroll lock is NOT set here any more: it used to write
  // document.documentElement.style.overflow directly while Modal managed
  // the same property with a counter, so opening this sheet over a drill
  // and closing it unlocked the page out from under the drill still
  // standing behind it. acquireSheet() takes a ticket from that counter.
  $effect(() => {
    if (typeof document === 'undefined') return;
    if (open) lastFocused = document.activeElement;
    else restoreFocus(lastFocused);
  });

  async function submit() {
    if (busy) return;
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      toast.error('Put in the amount — more than $0.');
      return;
    }
    busy = true;
    try {
      const record = await createPayoutRecord({
        crewMember,
        amount: amt,
        method,
        note,
        date
      });
      if (record === false) return;   // cancelled at the confirm
      try { localStorage.setItem(LAST_METHOD_KEY, method); } catch (_) {}
      toast.success(`Paid ${money(amt)} to ${crewMember} (${method})`);
      open = false;
      onsettled?.({ record });
    } catch (e) {
      toast.error(actionFailed('record that payment', e));
    } finally {
      busy = false;
    }
  }

  function cancel() {
    if (busy) return;
    open = false;
    oncancel?.();
  }

  // Enter anywhere in the form pays. The global handler only catches
  // Cmd/Ctrl+Enter, which does not exist on the phone this gets used on;
  // scoping bare Enter to the fields keeps it off the Cancel button.
  function onFieldKey(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    submit();
  }

  const amtNum  = $derived(Number(amount) || 0);
  const owedNum = $derived(Number(suggestedAmount) || 0);
  const cashNum = $derived(Number(cashHeld) || 0);

  // What the balance looks like the instant this payout lands. Positive =
  // still owing, zero = square, negative = paid past the balance (a credit
  // carried against future work). This is the one place the consequence is
  // stated — the footer summary sticks to who/what/when so no figure has
  // two homes.
  const balanceAfter = $derived(Math.round((owedNum - amtNum) * 100) / 100);

  // Thumb-sized shortcuts for the amounts actually typed on a truck phone:
  // the whole balance, half of it, and a round figure you can hand over in
  // notes. Derived from suggestedAmount only — never a new pay calculation.
  const round2 = (n) => Math.round(n * 100) / 100;
  const quickAmounts = $derived.by(() => {
    const o = round2(owedNum);
    if (!(o > 0)) return [];
    const out = [{ v: o, label: 'Full ' + money(o) }];
    const half = round2(o / 2);
    if (half > 0 && half !== o) out.push({ v: half, label: 'Half ' + money(half) });
    const step = o >= 1000 ? 500 : o >= 200 ? 100 : 20;
    const down = Math.floor(o / step) * step;
    if (down > 0 && down !== o && down !== half) out.push({ v: down, label: money(down) });
    return out;
  });

  function fmtShortDate(iso) {
    if (!iso) return '';
    const d = new Date(iso + 'T12:00:00');
    return isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function onKey(e) {
    if (!open) return;
    // Only the topmost layer reacts. This sheet opens over drills; without
    // the check one Escape dismissed the payout AND the cleaner behind it.
    if (!isTopSheet(sheetToken)) return;
    if (e.key === 'Escape') { cancel(); return; }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { submit(); return; }
    if (e.key === 'Tab') trapTab(e, modalEl);
  }

  // Registration + listener live and die with the sheet: no app-wide
  // keydown work while it is closed (it is mounted on every crew row).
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
  <!-- Portalled to <body>: position:fixed is measured against the nearest
       transformed ancestor, and this sheet is mounted from inside drills
       and crew rows that animate. -->
  <div
    bind:this={overlayEl}
    class="po-backdrop"
    data-ovl="root"
    use:portal
    use:sheetDrag={{ isTop: () => isTopSheet(sheetToken), onCommit: cancel }}
    onclick={(e) => { if (e.target === e.currentTarget || e.target.dataset?.ovl === 'scrim') cancel(); }}
    role="presentation"
  >
    <!-- Scrim is a SIBLING of the panel — the panel travels at full
         opacity while the dark fades independently. -->
    <div class="po-scrim" data-ovl="scrim" aria-hidden="true"></div>
    <div
      bind:this={modalEl}
      class="po-modal"
      data-ovl="panel"
      role="dialog"
      aria-modal="true"
      aria-label="Record a payout"
      tabindex="-1"
    >
      <header class="po-head">
        <div class="po-head-text">
          <p class="po-eyebrow"><Icon name="dollar" size={10} /> Settle up</p>
          <h3>Pay {crewMember}</h3>
        </div>
        <button class="po-close" type="button" onclick={cancel} aria-label="Close" title="Close (Esc)"><Icon name="close" size={14} /></button>
      </header>

      <div class="po-body" data-ovl="body" onscroll={(e) => { bodyScroll = e.currentTarget.scrollTop; }}>
        <label class="field">
          <span class="field-label">Amount</span>
          <div class="amount-wrap">
            <span class="amount-prefix">$</span>
            <input
              class="amount-input mono num"
              type="number"
              inputmode="decimal"
              enterkeyhint="done"
              step="0.01"
              min="0"
              bind:value={amount}
              onkeydown={onFieldKey}
              use:autofocus
            />
          </div>

          <!-- Thumb shortcuts instead of typing $1,942.50 on a phone. -->
          {#if quickAmounts.length > 0}
            <div class="quick-row" role="group" aria-label="Quick amounts">
              {#each quickAmounts as q (q.v)}
                <button
                  type="button"
                  class="quick-btn"
                  class:active={amtNum === q.v}
                  aria-pressed={amtNum === q.v}
                  onclick={() => amount = q.v}
                >{q.label}</button>
              {/each}
            </div>
          {/if}

          <!-- The consequence, in one line, the moment the number changes.
               Stated once here; the footer summary says who/what/when. -->
          {#if owedNum > 0 && amtNum > 0}
            <p class="after-line" class:over={balanceAfter < 0}>
              {#if balanceAfter > 0}
                Leaves <strong>{money(balanceAfter)}</strong> still owing to {crewMember}.
              {:else if balanceAfter === 0}
                Settles {crewMember} up in full.
              {:else}
                <strong>{money(Math.abs(balanceAfter))}</strong> more than owed — carries as credit against {crewMember}'s next jobs.
              {/if}
            </p>
          {/if}

          {#if cashNum > 0}
            <p class="cash-line">
              Already net of the {money(cashNum)} cash {crewMember} is holding — don't subtract it twice.
            </p>
          {/if}
        </label>

        <div class="field">
          <span class="field-label" id="po-method-label">Method</span>
          <div class="method-row" role="group" aria-labelledby="po-method-label">
            {#each METHODS as m (m)}
              <button
                type="button"
                class="method-btn"
                class:active={method === m}
                aria-pressed={method === m}
                onclick={() => method = m}
              >{m}</button>
            {/each}
          </div>
        </div>

        <label class="field">
          <span class="field-label">Date</span>
          <input class="text-input" type="date" bind:value={date} onkeydown={onFieldKey} />
        </label>

        <label class="field">
          <span class="field-label">Note <span class="optional">optional</span></span>
          <input
            class="text-input"
            type="text"
            bind:value={note}
            onkeydown={onFieldKey}
            placeholder="e.g. April payroll, half advance, etc."
          />
          <div class="quick-row" role="group" aria-label="Common notes">
            {#each NOTE_PRESETS as n (n)}
              <button
                type="button"
                class="quick-btn quick-note"
                class:active={note === n}
                aria-pressed={note === n}
                onclick={() => note = note === n ? '' : n}
              >{n}</button>
            {/each}
          </div>
        </label>
      </div>

      <footer class="po-foot">
        {#if amtNum > 0}
          <span class="po-sum">
            {money(amtNum)} to {crewMember} · {method} · {date && date !== todayISO() ? fmtShortDate(date) : 'today'}
          </span>
        {/if}
        <button class="btn-ghost" type="button" onclick={cancel} disabled={busy}>Cancel</button>
        <button class="btn-primary" type="button" onclick={submit} disabled={busy || !(amtNum > 0)}>
          {#if busy}…paying{:else}Pay {money(amtNum)} →{/if}
        </button>
      </footer>
    </div>
  </div>
{/if}

<style>
  /* ─── House overlay vocabulary ───
     Identical to Modal: same scrim colour and curve, same flat elevated
     fill, same hairline, same 14px radius, same neutral drop shadow, same
     280ms entry. These four layers used to be four different surfaces. */
  .po-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-overlay-action);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--s-5);
    padding-bottom: max(var(--s-5), env(safe-area-inset-bottom));
    --ease-drawer: var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
  }
  .po-scrim {
    position: absolute;
    inset: 0;
    background: rgba(7, 7, 10, 0.72);
    animation: poScrimIn 280ms var(--ease-out) both;
  }
  @keyframes poScrimIn { from { opacity: 0; } to { opacity: 1; } }

  .po-modal {
    position: relative;
    width: 100%;
    max-width: 460px;
    /* The sheet grew (quick amounts, the after-line, note presets) and a
       phone in landscape is ~340px tall. Cap the frame and let the body
       scroll so the header and the pay button are always reachable. */
    max-height: calc(100dvh - var(--s-6));
    background: var(--surface-overlay, var(--panel-fill));
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    box-shadow: 0 32px 90px rgba(15, 23, 42, 0.132), 0 10px 30px rgba(15, 23, 42, 0.084);
    display: flex;
    flex-direction: column;
    min-height: 0;
    animation: poIn 280ms var(--ease-out);
  }
  @media (min-width: 1800px) {
    .po-modal { max-width: 540px; }
  }
  @keyframes poIn { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: translateY(0); } }

  /* ─── Exit — played by the ghost clone (see Modal's kernel) ───
     Starts from --exit-from / --exit-op, the live values sampled at the
     moment of dismissal, so a sheet cancelled mid-flight leaves from where
     it actually is instead of snapping to rest first. */
  .po-backdrop:global(.is-closing) { pointer-events: none; }
  .po-backdrop:global(.is-closing) .po-modal :global(*) { animation: none !important; }
  .po-backdrop:global(.is-closing) .po-scrim {
    animation: poScrimOut 200ms var(--ease-out) both;
  }
  .po-backdrop:global(.is-closing) .po-modal {
    animation: poOut 200ms var(--ease-in-out, cubic-bezier(0.77, 0, 0.175, 1)) both;
  }
  @keyframes poScrimOut {
    from { opacity: var(--exit-op, 1); }
    to   { opacity: 0; }
  }
  @keyframes poOut {
    from { opacity: var(--exit-op, 1); transform: var(--exit-from, translateY(0) scale(1)); }
    to   { opacity: 0; transform: translateY(6px) scale(0.98); }
  }

  .po-head {
    padding: var(--s-4) var(--s-5);
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--s-3);
    border-bottom: 1px solid var(--line);
    flex: none;
  }
  /* Truncation rail — a long crew name yields before the close × moves. */
  .po-head-text { min-width: 0; }
  .po-head h3 {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .po-eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    text-transform: none;
    letter-spacing: 0.01em;
    margin: 0;
  }
  .po-head h3 { margin: 4px 0 0; font-size: var(--t-lg); }
  /* The same plain × every other sheet in the app closes with (Modal's
     .modal-close): no ring, no fill until pressed. */
  .po-close {
    appearance: none;
    flex: none;
    width: 36px; height: 36px;
    border-radius: var(--r-md);
    background: transparent;
    border: none;
    color: var(--ink-2);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .po-close:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.072); }
  .po-close:active { background: rgba(15, 23, 42, 0.144); color: var(--ink-0); }

  .po-body {
    padding: var(--s-4) var(--s-5);
    display: flex;
    flex-direction: column;
    gap: var(--s-4);
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }
  .field { display: flex; flex-direction: column; gap: 6px; }
  /* Design law: labels sentence case, 11.5–12.5px, 500–600, ink-3. These
     were 10px — the only sub-law labels left in the overlay family, and
     the ones sitting over a money field. */
  .field-label {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    text-transform: none;
    letter-spacing: 0;
  }
  .optional { color: var(--ink-3); font-weight: 600; opacity: 0.7; }

  .amount-wrap {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    background: var(--bg-0, #fff);
    border: 1px solid var(--line-2);
    border-radius: var(--r-lg);
    padding: 2px 16px;
    box-shadow: 0 1px 1px rgba(15, 23, 42, 0.04);
    transition: border-color var(--d-fast) var(--ease-out), box-shadow var(--d-fast) var(--ease-out);
  }
  .amount-wrap:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }
  .amount-input:focus, .amount-input:focus-visible { outline: none !important; box-shadow: none !important; }
  .amount-input::-webkit-outer-spin-button, .amount-input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
  .amount-input { -moz-appearance: textfield; background: transparent !important; border: 0 !important; box-shadow: none !important; min-height: 0; }
  .amount-prefix { color: var(--ink-2); font-size: var(--t-lg); font-weight: 600; margin-right: 6px; }
  .amount-input {
    appearance: none;
    background: transparent;
    border: none;
    color: var(--ink-0);
    font-size: var(--t-2xl);
    font-weight: 600;
    letter-spacing: -.008em;
    width: 100%;
    padding: 8px 0;
    outline: none;
    font-variant-numeric: proportional-nums;
  }
  /* Quick amounts + note presets — hairline chips, real tap targets. These
     replaced an 11px underlined text link that was the only way to fill in
     the full balance; on a phone it was a 14px-tall target. */
  .quick-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 2px;
    min-width: 0;
  }
  .quick-btn {
    appearance: none;
    background: var(--bg-0, #fff);
    border: 1px solid var(--line-2);
    border-radius: var(--r-pill);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    letter-spacing: 0.01em;
    padding: 7px 12px;
    min-height: 34px;
    cursor: pointer;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .quick-btn:hover { border-color: var(--line-3); color: var(--ink-0); }
  .quick-btn.active { background: var(--accent-fill); border-color: var(--accent); color: var(--accent-ink, var(--ink-0)); }
  .quick-btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .quick-note { font-variant-numeric: normal; }

  /* The consequence of the number above, in plain words. Ink-first: the
     figure is emphasised by weight, and only the over-payment case borrows
     amber — that's the state worth catching before the confirm tap. */
  .after-line {
    margin: 0;
    font-size: var(--t-sm);
    line-height: 1.5;
    color: var(--ink-2);
  }
  .after-line strong { color: var(--ink-0); font-weight: 600; }
  .after-line.over { color: var(--ink-0); font-weight: 600; }
  .after-line.over strong { color: var(--ink-0); font-weight: 600; }
  .cash-line {
    margin: 0;
    font-size: var(--t-sm);
    line-height: 1.5;
    color: var(--ink-3);
  }

  .method-row {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 4px;
    padding: 4px;
    border: 1px solid var(--line-2);
    border-radius: var(--r-lg);
    background: color-mix(in srgb, var(--ink-0) 3%, transparent);
  }
  .method-btn {
    appearance: none;
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--r-lg);
    color: var(--ink-2);
    padding: 8px 10px;
    min-height: 38px;
    font: inherit;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    transition: all var(--d-fast) var(--ease-out);
  }
  .method-btn:hover { color: var(--ink-0); }
  .method-btn.active {
    background: var(--bg-0, #fff);
    color: var(--ink-0);
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08), 0 0 0 1px var(--line-2);
  }
  .text-input {
    appearance: none;
    background: var(--bg-0, #fff);
    border: 1px solid var(--line-2);
    border-radius: var(--r-lg);
    color: var(--ink-0);
    min-height: 44px;
    padding: 10px 14px;
    font: inherit;
    font-size: 14px;
    outline: none;
    box-shadow: 0 1px 1px rgba(15, 23, 42, 0.04);
    transition: border-color var(--d-fast) var(--ease-out), box-shadow var(--d-fast) var(--ease-out);
  }
  .text-input:focus, .text-input:focus-visible { border-color: var(--accent); outline: none; box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }

  .po-foot {
    padding: var(--s-4) var(--s-5);
    border-top: 1px solid var(--line);
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: var(--s-3);
    flex: none;
  }
  /* Settle summary — the plain-words line that says exactly what the
     confirm tap will do. Left-anchored, wraps under the buttons at 375px. */
  .po-sum {
    margin-right: auto;
    font-size: var(--t-sm);
    line-height: 1.45;
    color: var(--ink-2);
    min-width: 0;
  }
  .btn-ghost {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-2);
    padding: 8px 16px;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    cursor: pointer;
  }
  .btn-ghost:hover:not(:disabled) { background: rgba(15, 23, 42, 0.048); color: var(--ink-0); }
  .btn-ghost:disabled { opacity: 0.5; cursor: not-allowed; }

  /* CARBON: flat solid primary — no gradient, no glow, and no hover lift
     (the design law calls for a hairline/fill step, not movement).
     --accent-solid, NOT --cwc-cobalt: the brand blue is a rail-and-dot
     colour and only clears ~3.7:1 under a white label, so the one button
     in this app that moves money was reading under AA. --accent-solid
     (var(--accent)) clears 5.17:1 and exists for exactly this case. */
  .btn-primary {
    appearance: none;
    background: var(--accent-solid);
    border: 1px solid transparent;
    border-radius: var(--r-md);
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
  .btn-primary:focus-visible,
  .btn-ghost:focus-visible,
  .po-close:focus-visible,
  .method-btn:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
  }

  /* ─── Phone: a real bottom sheet ───
     Was a centred card floating in a padded backdrop — a squeezed desktop
     dialog with its close × up at the top of the screen and its pay button
     wherever the content happened to end. Now it rides up from the bottom
     edge on the house drawer curve, with the same drag handle, safe-area
     insets and 44px targets as every other layer. */
  @media (max-width: 720px) {
    .po-backdrop {
      align-items: flex-end;
      justify-content: stretch;
      padding: 0;
    }
    .po-scrim { animation: poScrimIn var(--d-sheet-in, 500ms) var(--ease-drawer) both; }
    .po-modal {
      max-width: 100%;
      max-height: 92dvh;
      border-radius: var(--r-lg) var(--r-lg) 0 0;
      border-bottom: none;
      box-shadow: 0 -12px 40px rgba(15, 23, 42, 0.11);
      animation: poSheetUp var(--d-sheet-in, 500ms) var(--ease-drawer);
    }
    .po-backdrop:global(.is-closing) .po-scrim {
      animation-duration: var(--exit-ms, var(--d-scrim-out, 250ms));
      animation-timing-function: var(--ease-drawer);
    }
    .po-backdrop:global(.is-closing) .po-modal {
      animation: poSheetDown var(--exit-ms, var(--d-sheet-out, 280ms)) var(--ease-drawer) both;
    }
    /* Clear the handle, and clear a landscape notch on the leading edge
       (env() resolves to 0px in portrait, so 375px renders unchanged). */
    .po-head {
      padding-top: calc(var(--s-4) + 8px);
      padding-left: calc(var(--s-4) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-3) + env(safe-area-inset-right, 0px));
    }
    .po-body {
      padding-left: calc(var(--s-4) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-4) + env(safe-area-inset-right, 0px));
    }
    .po-close { width: 44px; height: 44px; }
    .method-row { grid-template-columns: repeat(2, 1fr); }
    .method-btn { min-height: 44px; }
    .text-input { min-height: 44px; }
    /* Quick amounts share the row evenly so all three are equally hittable
       rather than the widest one dominating a 375px sheet. */
    .quick-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); }
    .quick-btn {
      min-height: 44px;
      padding: 0 16px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    /* Thumb zone: the summary reads above, then Cancel and the pay button
       sit on the bottom row with the commit action taking the wider share
       and clearing the home indicator. */
    .po-foot {
      padding-left: calc(var(--s-4) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-4) + env(safe-area-inset-right, 0px));
      padding-bottom: calc(var(--s-4) + env(safe-area-inset-bottom, 0px));
      gap: var(--s-2);
    }
    .btn-ghost { min-height: 48px; padding: 10px 20px; flex: 0 1 auto; }
    .btn-primary { min-height: 48px; padding: 10px 20px; flex: 2 1 auto; }
    .po-sum { flex-basis: 100%; margin-right: 0; }
  }
  @keyframes poSheetUp {
    from { transform: translateY(100%); }
    to   { transform: translateY(0); }
  }
  @keyframes poSheetDown {
    from { transform: var(--exit-from, translateY(0)); }
    to   { transform: translateY(100%); }
  }

  /* Reduced motion — instant in and out. The ghost is never staged under
     the preference; this keeps the guarantee local to the layer. */
  @media (prefers-reduced-motion: reduce) {
    .po-scrim,
    .po-modal {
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
    .po-modal::after {
      content: '';
      position: absolute;
      top: 8px;
      left: 50%;
      transform: translateX(-50%);
      transform-origin: center;
      width: 36px;
      height: 4px;
      border-radius: var(--r-pill);
      background: rgba(15, 23, 42, 0.216);
      pointer-events: none;
      /* scaleX, not width: a LAYOUT property animated on the pseudo-element
         of a panel that is being transformed on every pointermove is the one
         frame budget this sheet cannot spare. 1.28 is 46/36 exactly, and
         transform-origin has to be restated because the base rule centres
         with translateX(-50%). */
      transition:
        transform var(--d-fast) var(--ease-out),
        background var(--d-fast) var(--ease-out);
    }
    .po-modal:global([data-drag="1"])::after {
      transform: translateX(-50%) scaleX(1.28);
      background: rgba(15, 23, 42, 0.36);
    }
  }
</style>
