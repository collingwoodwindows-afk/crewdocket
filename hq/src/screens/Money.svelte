<script>
  import Amount from '../lib/Amount.svelte';
  import WeekBars from '../lib/WeekBars.svelte';
  import Icon from '../lib/Icon.svelte';
  import { hq } from '../lib/hq.svelte.js';
  import { money, unpaid, sumOwed, paidBetween, hstForYear, weekStart, addDays, monthYear, shortDate } from '../lib/logic.js';
  import { CREWDOCKET, db, auth } from '../lib/fb.js';
  import { doc, setDoc } from 'firebase/firestore';

  const wk = $derived(weekStart(hq.today));
  const inWeek = $derived(paidBetween(hq.invoices, wk, addDays(hq.today, 1)));
  const lastWeek = $derived(paidBetween(hq.invoices, addDays(wk, -7), addDays(hq.today, -6)));
  const diff = $derived(inWeek - lastWeek);
  const owed = $derived(unpaid(hq.invoices, hq.today));
  const year = $derived(Number(hq.today.slice(0, 4)));
  const hst = $derived(hstForYear(hq.invoices, year));
  const inMonth = $derived(paidBetween(hq.invoices, hq.today.slice(0, 8) + '01', addDays(hq.today, 1)));
  let showAll = $state(false);
  const shown = $derived(showAll ? owed : owed.slice(0, 6));
  const ready = $derived(hq.loaded.invoices);
  // Ask the agent for a reminder card for one invoice, now. It still skips
  // anyone who texted STOP or already has a card waiting.
  let asked = $state({});
  async function remind(i) {
    asked = { ...asked, [i.id]: 'asking' };
    try {
      await setDoc(doc(db, 'hq', auth.currentUser.uid, 'state', 'remind'), { id: String(i.id), at: Date.now() });
      asked = { ...asked, [i.id]: 'asked' };
    } catch { asked = { ...asked, [i.id]: 'failed' }; }
  }
</script>

<div class="screen">
  <header class="hd"><div><p>{monthYear(hq.today)}</p><h1>Money</h1></div></header>

  <div class="stats">
    <div class="stat"><span>In this week</span><strong>{#if ready}<Amount value={inWeek} />{:else}–{/if}</strong><small>{#if ready}<b class={diff >= 0 ? 'in' : 'owe'}>{diff >= 0 ? '+' : '−'}{money(Math.abs(diff))}</b> vs same days last week{/if}</small></div>
    <div class="stat"><span>Owed to you</span><strong>{#if ready}<Amount value={sumOwed(owed)} />{:else}–{/if}</strong><small>{#if ready}<b class="owe">{owed.length} {owed.length === 1 ? 'invoice' : 'invoices'}</b>{/if}</small></div>
    <div class="stat"><span>In this month</span><strong>{#if ready}<Amount value={inMonth} />{:else}–{/if}</strong><small>Paid invoices, with HST</small></div>
    <div class="stat"><span>HST charged, {year}</span><strong>{#if ready}<Amount value={hst} />{:else}–{/if}</strong><small>Before input credits</small></div>
  </div>

  {#if ready}<WeekBars invoices={hq.invoices} today={hq.today} />{/if}

  <section class="sec">
    <div class="sec-h"><h2>Unpaid</h2>{#if owed.length > 6}<button class="more" type="button" onclick={() => (showAll = !showAll)}>{showAll ? 'Show fewer' : `All ${owed.length}`}</button>{/if}</div>
    <div class="list">
      {#if !ready}<p class="empty">Loading…</p>
      {:else if owed.length === 0}<p class="empty">Everyone’s paid up.</p>
      {:else}
        {#each shown as i (i.id)}
          <div class="inv-row">
            <a class="row inv" href={`${CREWDOCKET}/#/invoices?id=${encodeURIComponent(i.id)}`} target="_blank" rel="noopener">
              <b>{i.clientName || i.billToName || `Invoice ${i.num || i.id}`}</b><b class="fig">{money(i.owed)}</b>
              <small>#{i.num || i.id}{i.service ? ' · ' + i.service : ''}{i.date ? ' · ' + shortDate(i.date) : ''}</small>
              <small class:late={i.age >= 14}>{i.age != null ? `${i.age} days` : ''}</small>
            </a>
            <button class="nudge" type="button" disabled={asked[i.id] === 'asking' || asked[i.id] === 'asked'} onclick={() => remind(i)}>
              {asked[i.id] === 'asked' ? 'Card coming' : asked[i.id] === 'failed' ? 'Try again' : 'Remind'}
            </button>
          </div>
        {/each}
      {/if}
    </div>
  </section>

  <div class="box dave">
    <Icon name="doc" size={22} />
    <div><b>Package for Dave</b><small>The tax-season agent (Phase 3) gathers every slip and business total here in February.</small></div>
  </div>
</div>

<style>
  .more { background: none; border: 0; padding: 0; color: var(--bay); font-size: 13px; font-weight: 600; cursor: pointer; min-height: 32px; }
  .inv { color: var(--ink); flex: 1; min-width: 0; }
  .inv-row { display: flex; align-items: center; gap: 8px; }
  .nudge { flex: none; min-height: 36px; padding: 0 12px; border-radius: var(--radius-pill); border: 1px solid var(--line-strong); background: var(--surface); color: var(--ink); font: 600 12.5px/1 var(--font-sans); cursor: pointer; }
  .nudge:disabled { color: var(--ink-muted); cursor: default; }
  .nudge:not(:disabled):hover { border-color: var(--bay); color: var(--bay); }
  .inv small:last-child { text-align: right; }
  .late { color: var(--buzz) !important; }
  .dave { padding: var(--space-4); display: flex; gap: 12px; align-items: flex-start; color: var(--ink-muted); }
  .dave div { display: flex; flex-direction: column; }
  .dave b { color: var(--ink); font-weight: 600; }
  .dave small { font-size: 13px; line-height: 18px; }
</style>
