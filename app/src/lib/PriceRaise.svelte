<script>
  // "Raise prices" on the price book: one percent across every priced
  // service, rounded the way you'd write it, put into the draft for the
  // usual review-and-Save. Regulars on a standing price can go up by the
  // same percent in one tap (with an undo). lib/priceRaise.js holds the rules.
  import Icon from './Icon.svelte';
  import Button from './Button.svelte';
  import { store, patchData } from './store.svelte.js';
  import { freqPerYear } from './recurring.js';
  import { money } from './format.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import { parsePct, bookRaise, plansRaise, applyPlans, yearlyGain } from './priceRaise.js';

  /** @type {{ rows: any[], onraise: (changes: Array<{id: string, to: number}>) => void, onclose: () => void }} */
  let { rows = [], onraise, onclose } = $props();

  const PRESETS = [3, 5, 8, 10];
  let pctText = $state('5');
  let neat = $state(true);
  let busy = $state(false);
  let plansDone = $state(false);
  // What went into the draft (so the panel doesn't offer to raise the raised prices again).
  let applied = $state(/** @type {{ pct: number, changes: Array<{id: string, from: number, to: number}> } | null} */ (null));

  const pct = $derived(parsePct(pctText));
  const ok = $derived(Number.isFinite(pct));
  const book = $derived(ok ? bookRaise(rows, pct, { neat }) : []);
  const series = $derived(store.recurringSeries || []);
  const plans = $derived(ok ? plansRaise(series, pct, { neat }) : []);
  const gain = $derived(yearlyGain(plans, series, freqPerYear));
  const fmt = (n) => (Number.isInteger(n) ? money(n) : '$' + n.toFixed(2));

  function raiseBook() {
    if (!book.length) return;
    applied = { pct, changes: book.slice() };
    onraise(book);
  }
  function undoBook() {
    if (!applied) return;
    onraise(applied.changes.map((c) => ({ id: c.id, to: c.from })));
    applied = null;
  }

  async function raisePlans() {
    if (busy || !plans.length) return;
    busy = true;
    const changes = plans.slice();
    try {
      const at = new Date().toISOString();
      await patchData((raw) => ({ recurringSeries: applyPlans(raw.recurringSeries, changes, { at }) }));
      plansDone = true;
      toast.undo(`${changes.length} standing plan${changes.length === 1 ? '' : 's'} up ${pct}%`,
        () => patchData((raw) => ({ recurringSeries: applyPlans(raw.recurringSeries, changes, { back: true, at: new Date().toISOString() }) })),
        { undoVerb: 'put those prices back' });
    } catch (e) {
      toast.error(actionFailed('raise the plans', e));
    } finally {
      busy = false;
    }
  }
</script>

<div class="pr">
  <div class="pr-head">
    <span class="pr-title">Raise prices</span>
    <button type="button" class="pr-x" aria-label="Close" onclick={onclose}><Icon name="close" size={14} /></button>
  </div>

  <div class="pr-row" role="group" aria-label="By how much">
    {#each PRESETS as p (p)}
      <button type="button" class="pr-chip" class:on={pct === p} aria-pressed={pct === p} onclick={() => (pctText = String(p))}>{p}%</button>
    {/each}
    <label class="pr-custom">
      <input type="text" inputmode="decimal" autocomplete="off" aria-label="Percent" bind:value={pctText} />
      <span>%</span>
    </label>
  </div>
  <label class="pr-neat">
    <input type="checkbox" bind:checked={neat} />
    <span>Round neatly — $55 becomes $58, not $57.75</span>
  </label>

  {#if applied}
    <p class="pr-done"><Icon name="check" size={13} /> {applied.changes.length} price{applied.changes.length === 1 ? '' : 's'} up {applied.pct}% in the price book below — Save when they look right.
      <button type="button" class="pr-undo" onclick={undoBook}>Undo</button></p>
  {:else if !ok}
    <p class="pr-note">Pick a percent between 0.5 and 50.</p>
  {:else if !book.length}
    <p class="pr-note">Nothing to raise — give your services prices first.</p>
  {:else}
    <ul class="pr-list">
      {#each book.slice(0, 5) as c (c.id)}
        <li><span class="pr-name">{c.label}</span><span class="pr-from num">{fmt(c.from)}</span><Icon name="arrow-right" size={12} /><b class="num">{fmt(c.to)}</b></li>
      {/each}
      {#if book.length > 5}<li class="pr-more">and {book.length - 5} more</li>{/if}
    </ul>
    <div class="pr-acts">
      <Button size="sm" onclick={raiseBook}>
        {#snippet children()}Raise {book.length} price{book.length === 1 ? '' : 's'} {pct}%{/snippet}
      </Button>
      <span class="pr-note">Goes into the price book below — nothing is saved until you Save. Quotes and invoices already sent keep their prices.</span>
    </div>
  {/if}

  {#if ok && (plans.length || plansDone)}
    <div class="pr-plans">
      {#if plansDone}
        <p class="pr-note"><Icon name="check" size={12} /> Standing plans raised.</p>
      {:else}
        <p class="pr-plan"><b>{plans.length} regular{plans.length === 1 ? ' is' : 's are'}</b> on a standing price{gain > 0 ? ` — ${pct}% adds about ${money(gain)} a year` : ''}.</p>
        <Button size="sm" variant="ghost" onclick={raisePlans} loading={busy}>
          {#snippet children()}Raise their plans {pct}% too{/snippet}
        </Button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .pr { display: flex; flex-direction: column; gap: 10px; padding: var(--s-3); margin: 0 0 var(--s-3); border: 1px solid var(--line-2); border-radius: var(--r-md); background: var(--bg-1); }
  .pr-head { display: flex; align-items: center; justify-content: space-between; }
  .pr-title { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .pr-x { appearance: none; background: none; border: 0; color: var(--ink-3); cursor: pointer; width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; }
  .pr-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
  .pr-chip { appearance: none; min-height: 36px; min-width: 52px; padding: 0 12px; border-radius: var(--r-pill); border: 1px solid var(--line-2); background: none; color: var(--ink-1); font: inherit; font-size: var(--t-sm); cursor: pointer; font-variant-numeric: tabular-nums; }
  .pr-chip.on { border-color: var(--cwc-cobalt-2); color: var(--ink-0); background: color-mix(in srgb, var(--cwc-cobalt-2) 14%, transparent); }
  .pr-custom { display: inline-flex; align-items: center; gap: 4px; color: var(--ink-2); font-size: var(--t-sm); }
  .pr-custom input { width: 64px; min-height: 36px; padding: 4px 8px; font: inherit; font-size: 16px; color: var(--ink-0); background: var(--bg-0); border: 1px solid var(--line-2); border-radius: var(--r-sm); text-align: right; }
  .pr-neat { display: flex; gap: 8px; align-items: center; font-size: var(--t-sm); color: var(--ink-2); cursor: pointer; }
  .pr-neat input { width: 16px; height: 16px; accent-color: var(--cwc-cobalt-2); }
  .pr-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
  .pr-list li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; gap: 8px; align-items: center; font-size: var(--t-sm); color: var(--ink-1); }
  .pr-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pr-from { color: var(--ink-3); text-decoration: line-through; }
  .pr-list b { color: var(--ink-0); font-weight: 600; }
  .pr-more { color: var(--ink-3); font-size: var(--t-xs); display: block !important; }
  .pr-acts { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  .pr-note { margin: 0; font-size: var(--t-xs); color: var(--ink-3); line-height: 1.5; display: inline-flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .pr-plan { margin: 0; font-size: var(--t-xs); color: var(--ink-3); line-height: 1.5; }
  .pr-plan b { color: var(--ink-1); }
  .pr-done { margin: 0; font-size: var(--t-sm); color: var(--ink-1); line-height: 1.5; }
  .pr-undo { appearance: none; background: none; border: 0; padding: 0 0 0 6px; font: inherit; font-weight: 600; color: var(--cwc-cobalt-2); cursor: pointer; }
  .pr-plans { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding-top: 10px; border-top: 1px solid var(--line); }
  .num { font-variant-numeric: tabular-nums; }
</style>
