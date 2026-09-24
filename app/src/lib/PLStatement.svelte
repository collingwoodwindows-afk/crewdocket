<script>
  // PLStatement — a profit-and-loss read as a STATEMENT: the top line, each
  // cost on its own line, the net under a rule, and each line's share of the
  // top line printed in a right-hand column.
  //
  // It replaces the segmented P&L bar that five surfaces drew (Reports, the
  // Profit page, the Owner drill, and the Sales drill twice): a four-colour
  // strip — red crew pay, amber commissions, cobalt net — sitting over a dot
  // legend that already printed every figure. The legend was the statement;
  // the bar was the same answer said again in colour, which is the one thing
  // the grammar says tone must never be (G3). The widths it encoded are the
  // share column here, as numbers.
  //
  // The lines are handed in already computed. This component does no money
  // math beyond the share, and the caller is responsible for the foot being
  // the top line less the costs (every current caller's net is defined that
  // way, so the column sums).
  //
  //   <PLStatement
  //     top={{ label: 'Revenue collected', value: 14676 }}
  //     lines={[
  //       { label: 'Crew pay', value: 4404 },                 // shown as − $4,404
  //       { label: 'Bonuses recovered', value: 120, add: true } // shown as + $120
  //     ]}
  //     foot={{ label: 'Net kept', value: 8600 }}
  //   />
  import { money } from './format.js';

  let {
    top,               // { label, value }
    lines = [],        // [{ label, value, add? }] — value is a positive magnitude
    foot,              // { label, value }
    keeps = 'keeps',   // word before the foot's share; '' for none
    max = 560          // measure in px; the statement never stretches a wide pane
  } = $props();

  const share = (v) => {
    const t = Number(top?.value) || 0;
    return t > 0 ? Math.round((Math.abs(Number(v) || 0) / t) * 100) + '%' : '';
  };
</script>

<dl class="pls" style:max-width="{max}px">
  <div class="pls-line">
    <dt>{top.label}</dt>
    <dd class="pls-amt num mono">{money(top.value)}</dd>
    <dd class="pls-share" aria-hidden="true"></dd>
  </div>
  {#each lines as l (l.label)}
    <div class="pls-line">
      <dt>{l.label}</dt>
      <dd class="pls-amt num mono">{l.add ? '+ ' : '− '}{money(Math.abs(Number(l.value) || 0))}</dd>
      <dd class="pls-share num mono">{share(l.value)}</dd>
    </div>
  {/each}
  <div class="pls-line pls-foot">
    <dt>{foot.label}</dt>
    <dd class="pls-amt num mono">{money(foot.value)}</dd>
    <dd class="pls-share num mono">{(Number(foot.value) || 0) > 0 && share(foot.value) ? (keeps ? keeps + ' ' : '') + share(foot.value) : ''}</dd>
  </div>
</dl>

<style>
  .pls { margin: 0; display: flex; flex-direction: column; width: 100%; }
  .pls-line {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto 72px;
    align-items: baseline;
    gap: var(--s-4);
    padding: 9px 0;
    border-top: 1px solid var(--line);
  }
  .pls-line:first-child { border-top: none; padding-top: 0; }
  .pls-line dt { font-size: var(--t-sm); font-weight: 500; color: var(--ink-2); min-width: 0; }
  .pls-line dd { margin: 0; }
  .pls-amt {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    text-align: right;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .pls-share { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); text-align: right; white-space: nowrap; }
  .pls-foot { border-top: 1px solid var(--line-2); padding-top: 11px; }
  .pls-foot dt { color: var(--ink-0); font-weight: 600; }
  .pls-foot .pls-amt {
    font-family: var(--font-display);
    font-size: var(--t-md);
    letter-spacing: -0.02em;
    color: var(--ink-0);
  }
</style>
