<!--
  Ambient lab (CrewDocket team only, inside the Platform console): the
  engine's brain for your own business. Every conversation it followed, what it
  understood each time and why, the shadow / live switch, and the test bench.
-->
<script>
  import { callFunction } from './firestore.js';

  let data = $state(null);
  let error = $state('');
  let loading = $state(false);
  let running = $state(false);
  let run = $state(null);
  let open = $state({});

  const STAGE = { none: 'Not business', inquiry: 'New enquiry', quote_requested: 'Wants a price', negotiating: 'Still deciding', agreed: 'Agreed', changed: 'Changed', cancelled: 'Cancelled', issue: 'Problem' };
  const DECIDE = { quiet: 'Followed quietly', card: 'Card', interrupt: 'Card + buzz' };
  const GATE = { 'no-job-words': 'Skipped: no job words', 'ai-off-or-cap': 'Skipped: AI off or daily cap', 'model-error': 'Model error' };

  const ago = (t) => {
    if (!t) return '';
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
  };
  const money = (n) => (n == null ? '' : '$' + n);
  const pct = (x) => Math.round((x || 0) * 100) + '%';
  const cents = (usd) => (usd == null ? '' : (Math.round(usd * 10000) / 100) + '¢');

  async function load(extra = {}) {
    loading = true; error = '';
    try { data = await callFunction('ambientBrain', extra); }
    catch (e) { error = e?.message || 'Could not load.'; }
    finally { loading = false; }
  }
  async function setLive(live) {
    if (live && !confirm('Turn ambient live? Cards will start showing in your assistant and urgent ones will buzz your phone.')) return;
    await load({ live });
  }
  async function runBench() {
    running = true; error = '';
    try { run = await callFunction('ambientBench', {}); await load(); }
    catch (e) { error = e?.message || 'The bench did not finish.'; }
    finally { running = false; }
  }
  $effect(() => { load(); });
</script>

<section class="pf-card lab">
  <div class="lab-head">
    <h2>Ambient lab <span class="muted">your business only</span></h2>
    <div class="lab-acts">
      {#if data}
        <span class="mode" data-live={data.live}>{data.live ? 'Live' : 'Shadow'}</span>
        <button class="pf-btn" type="button" onclick={() => setLive(!data.live)} disabled={loading}>{data.live ? 'Back to shadow' : 'Go live'}</button>
      {/if}
      <button class="pf-btn" type="button" onclick={runBench} disabled={running}>{running ? 'Running the bench…' : 'Run test bench'}</button>
      <button class="pf-btn quiet" type="button" onclick={() => load()} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
    </div>
  </div>
  {#if error}<p class="pf-err">{error}</p>{/if}
  {#if data}
    <p class="muted">{data.live ? 'Cards and urgent buzzes are on.' : 'Shadow: every conversation is judged and kept here, nothing is shown to you yet.'}
      {#each data.devices as d}<span class="dev" class:warn={d.health && d.health !== 'ok'}>{d.label} · seen {ago(d.lastSeen)}{#if d.health === 'no-disk-access'}{" · can't read Messages"}{:else if d.health === 'error'}{' · read error'}{:else if d.health === 'paused'}{' · paused'}{:else if d.health === 'ok'}{' · checking in'}{/if}</span>{/each}</p>

    {#if run || data.bench.length}
      {@const c = (run || data.bench[0]).card}
      <div class="bench">
        <div class="kpis">
          <div><b class="num">{c.score}%</b><small>passed ({c.passed}/{c.cases})</small></div>
          <div><b class="num">{c.false_alarms}</b><small>false alarms</small></div>
          <div><b class="num">{c.misses}</b><small>missed</small></div>
          <div><b class="num">{c.wrong_details}</b><small>wrong details</small></div>
          <div><b class="num">{cents(c.cost_per_call_usd)}</b><small>per conversation</small></div>
          <div><b class="num">{(c.ms_avg / 1000).toFixed(1)}s</b><small>average</small></div>
        </div>
        {#if c.failed?.length}
          <ul class="fails">
            {#each c.failed as f (f.id)}
              <li><b>{f.about}</b> <span class="tag" data-k={f.kind}>{f.kind.replace('_', ' ')}</span><small>{f.misses.join(' · ')}</small>{#if f.reason}<small class="why">“{f.reason}”</small>{/if}</li>
            {/each}
          </ul>
        {/if}
        {#if data.bench.length > 1}
          <p class="hist">Earlier runs: {#each data.bench.slice(run ? 0 : 1, 6) as b}<span>{new Date(b.at).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })} {b.card.score}% · {b.model.replace('claude-', '')}</span>{/each}</p>
        {/if}
      </div>
    {/if}

    <h2 class="sub-h">Conversations it followed <span class="muted">last 14 days</span></h2>
    {#if !data.threads.length}<p class="muted">Nothing yet. Text back and forth with someone about a job and it will show here.</p>{/if}
    <ul class="threads">
      {#each data.threads as t (t.id)}
        {@const j = t.judgements[0]}
        <li>
          <button class="row" type="button" onclick={() => (open[t.id] = !open[t.id])} aria-expanded={!!open[t.id]}>
            <span class="who"><b>{t.title}</b><small>{t.app}{t.clientId != null ? ' · saved client' : ''} · {ago(t.updatedAt)}</small></span>
            <span class="now">
              {#if j?.report}<span class="stage" data-s={j.report.stage}>{STAGE[j.report.stage]}</span><small>{DECIDE[j.decision]}</small>
              {:else if j}<small>{GATE[j.gate] || j.gate}</small>{/if}
            </span>
          </button>
          {#if open[t.id]}
            <div class="detail">
              <ol class="chat">
                {#each t.msgs as m}<li class:me={m.me}>{m.text}</li>{/each}
              </ol>
              <ol class="judged">
                {#each t.judgements as k (k.at)}
                  <li>
                    <small>{ago(k.at)}{k.ms ? ` · ${(k.ms / 1000).toFixed(1)}s` : ''}{k.usage ? ` · ${k.usage.input_tokens + (k.usage.cache_read_input_tokens || 0)} in / ${k.usage.output_tokens} out` : ''}</small>
                    {#if k.report}
                      <p><b>{STAGE[k.report.stage]}</b> · {DECIDE[k.decision]} · {pct(k.report.confidence)} sure</p>
                      {#if k.report.summary}<p>{k.report.summary}</p>{/if}
                      <p class="facts">{[k.report.date, k.report.time, money(k.report.price), k.report.job && 'job ' + k.report.job, k.report.missing?.length && 'missing ' + k.report.missing.join(', ')].filter(Boolean).join(' · ')}</p>
                      {#if k.report.reason}<p class="why">“{k.report.reason}”</p>{/if}
                    {:else}
                      <p>{GATE[k.gate] || k.gate}{k.error ? ': ' + k.error : ''}</p>
                    {/if}
                  </li>
                {/each}
              </ol>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {:else if !error}
    <p class="muted">Loading…</p>
  {/if}
</section>

<style>
  /* The console's card, button and heading look (its styles are scoped to Platform.svelte). */
  .pf-card { background: var(--panel-2-fill, var(--bg-1)); border: 1px solid var(--line); border-radius: 16px; padding: var(--s-5); min-width: 0; }
  h2 { margin: 0 0 var(--s-3); font-size: var(--t-md); font-weight: 600; letter-spacing: -0.015em; color: var(--ink-0); }
  .sub-h { margin-top: var(--s-5); }
  .muted { color: var(--ink-3); font-size: var(--t-sm); margin: 0 0 var(--s-3); font-weight: 500; }
  h2 .muted { margin-left: 6px; }
  .num { font-variant-numeric: tabular-nums; }
  .pf-err { margin: 0 0 var(--s-3); color: var(--red, #ef4444); font-size: var(--t-sm); font-weight: 600; }
  .pf-btn { display: inline-flex; align-items: center; min-height: 36px; padding: 0 14px; border-radius: 10px; border: 1px solid var(--line-2); background: var(--fill-rest, rgba(15, 23, 42, 0.048)); color: var(--ink-0); font: 600 var(--t-sm) var(--font-sans); cursor: pointer; white-space: nowrap; }
  .pf-btn:hover { background: var(--fill-hover, rgba(15, 23, 42, 0.096)); }
  .pf-btn.quiet { border-color: transparent; background: none; color: var(--ink-2); }
  .pf-btn:disabled { opacity: 0.6; cursor: default; }
  .lab-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--s-2); margin-bottom: var(--s-2); }
  .lab-head h2 { margin: 0; }
  .lab-acts { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; }
  .mode { padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 650; background: var(--bg-2, #eef0ef); color: var(--ink-2); }
  .mode[data-live='true'] { background: color-mix(in srgb, var(--ok, #047857) 14%, transparent); color: var(--ok, #047857); }
  .dev { margin-left: 10px; color: var(--ink-3); }
  .dev.warn { color: var(--warning); }
  .bench { border: 1px solid var(--line); border-radius: 12px; padding: var(--s-4); display: grid; gap: var(--s-3); }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: var(--s-3); }
  .kpis b { display: block; font-family: var(--font-display); font-size: 26px; font-weight: 650; letter-spacing: -0.03em; color: var(--ink-0); }
  .kpis small { font-size: var(--t-xs); color: var(--ink-3); }
  .fails { list-style: none; margin: 0; padding: 0; }
  .fails li { display: grid; gap: 2px; padding: 8px 0; border-top: 1px solid var(--line); font-size: var(--t-sm); }
  .fails small { color: var(--ink-2); font-size: var(--t-xs); }
  .tag { justify-self: start; font-size: 11px; font-weight: 600; padding: 1px 8px; border-radius: 999px; background: var(--bg-2, #eef0ef); color: var(--ink-2); }
  .tag[data-k='false_alarm'], .tag[data-k='miss'] { background: color-mix(in srgb, #dc2626 12%, transparent); color: #b91c1c; }
  .why { color: var(--ink-3); font-style: italic; }
  .hist { margin: 0; font-size: var(--t-xs); color: var(--ink-3); display: flex; flex-wrap: wrap; gap: 4px 14px; }
  .threads { list-style: none; margin: 0; padding: 0; }
  .threads > li { border-top: 1px solid var(--line); }
  .row { width: 100%; display: flex; justify-content: space-between; gap: 12px; align-items: center; padding: 12px 0; background: none; border: 0; text-align: left; cursor: pointer; font: inherit; color: inherit; }
  .who, .now { display: grid; gap: 2px; }
  .now { justify-items: end; }
  .who b { font-size: var(--t-sm); color: var(--ink-0); }
  .who small, .now small { font-size: var(--t-xs); color: var(--ink-3); }
  .stage { font-size: 12px; font-weight: 650; padding: 2px 9px; border-radius: 999px; background: var(--bg-2, #eef0ef); color: var(--ink-2); }
  .stage[data-s='agreed'], .stage[data-s='changed'] { background: color-mix(in srgb, var(--ok, #047857) 14%, transparent); color: var(--ok, #047857); }
  .stage[data-s='cancelled'], .stage[data-s='issue'] { background: color-mix(in srgb, #dc2626 12%, transparent); color: #b91c1c; }
  .stage[data-s='negotiating'], .stage[data-s='quote_requested'], .stage[data-s='inquiry'] { background: color-mix(in srgb, #2563eb 12%, transparent); color: #1d4ed8; }
  .detail { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: var(--s-4); padding: 0 0 var(--s-4); }
  .chat, .judged { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; align-content: start; }
  .chat li { max-width: 85%; padding: 7px 11px; border-radius: 14px; background: var(--fill-rest, rgba(15, 23, 42, 0.06)); font-size: var(--t-sm); justify-self: start; }
  .chat li.me { justify-self: end; background: color-mix(in srgb, #2563eb 14%, transparent); }
  .judged li { padding: 8px 10px; border: 1px solid var(--line); border-radius: 10px; font-size: var(--t-sm); }
  .judged p { margin: 2px 0 0; }
  .judged small { color: var(--ink-3); font-size: var(--t-xs); }
  .facts { color: var(--ink-2); font-size: var(--t-xs); }
  @media (max-width: 760px) { .detail { grid-template-columns: 1fr; } }
</style>
