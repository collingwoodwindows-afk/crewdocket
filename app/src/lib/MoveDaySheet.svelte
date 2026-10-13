<script>
  // Move the day. Two steps in one sheet:
  //   1. Which jobs, and to which day — each day shows its forecast and how
  //      many jobs are already on it; the first clear working day is picked.
  //   2. Tell them — every customer's text is already written; one tap each.
  // Mounted lazily by AuthedRoot on the first 'moveday:open' event.
  import Modal from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import { store, canManage } from './store.svelte.js';
  import { weather, weatherFor, weatherWindow, loadWeather } from './weather.svelte.js';
  import { movableJobs, dayChoices, bestDay, reasonFor, REASONS, moveMessage, workdaysOf, textGroups } from './moveDay.js';
  import { moveJobs, unmoveJobs } from './moveDayWrites.js';
  import { sendSMS, handoffSentence } from './comms.svelte.js';
  import { reachOf } from './consent.js';
  import { businessName } from './business.js';
  import { fmtTime, todayISO, greetClient, relativeDay, formatPhone } from './format.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed, sendFailed } from './firestore.js';

  /** @type {{ request: { date: string, n: number } }} */
  let { request } = $props();

  let open = $state(false);
  let from = $state('');
  let to = $state('');
  let reason = $state('other');
  let picked = $state(/** @type {Set<string>} */ (new Set()));
  let step = $state('pick');
  let busy = $state(false);
  let moved = $state(/** @type {any[]} */ ([]));
  let texted = $state(/** @type {Map<string, string>} */ (new Map()));   // row → 'sent' | 'messages' | 'copied' | 'none'
  let sending = $state('');

  const today = $derived(todayISO());
  const jobs = $derived(from ? movableJobs(store.jobs, from) : []);
  const choices = $derived(from ? dayChoices({ jobs: store.jobs, from, today, wxFor: weatherFor, workdays: workdaysOf(store.settings) }) : []);
  const fromWx = $derived(from ? weatherFor(from) : null);
  const chosen = $derived(jobs.filter((j) => picked.has(String(j.id))));

  // Each open: the day asked for, every job ticked, the best day suggested.
  let seen = 0;
  let wxSeen = false;
  $effect(() => {
    const r = request;
    if (!r || r.n === seen || !canManage()) return;
    seen = r.n;
    from = r.date || todayISO();
    step = 'pick';
    moved = [];
    texted = new Map();
    picked = new Set(movableJobs(store.jobs, from).map((j) => String(j.id)));
    to = '';
    reason = reasonFor(weatherFor(from));
    wxSeen = false;
    open = true;
    loadWeather();
  });
  // Suggest a day once the choices are in (and again when the forecast lands).
  $effect(() => {
    if (!open || step !== 'pick' || !choices.length) return;
    if (!to || !choices.some((c) => c.date === to)) to = bestDay(choices, from) || '';
  });
  $effect(() => {
    if (open && weather.status === 'ready' && !wxSeen) {
      wxSeen = true;
      const best = bestDay(choices, from);
      if (best && step === 'pick') to = best;
      if (reason === 'other') reason = reasonFor(weatherFor(from));
    }
  });

  function toggle(id) {
    const k = String(id);
    const next = new Set(picked);
    next.has(k) ? next.delete(k) : next.add(k);
    picked = next;
  }

  const dayWord = (iso) => relativeDay(iso) || iso;
  // Mid-sentence: "on tomorrow" is lower-case, "on Thursday" isn't.
  const near = (iso) => /^(Today|Tomorrow|Yesterday)$/.test(dayWord(iso));
  const inWords = (iso) => (near(iso) ? dayWord(iso).toLowerCase() : dayWord(iso));
  /** "on Thursday", "tomorrow" — a day after a verb. */
  const onDay = (iso) => (near(iso) ? '' : 'on ') + inWords(iso);
  const short = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-CA', { weekday: 'short' });
  const dom = (iso) => Number(iso.slice(8, 10));

  async function move() {
    if (busy || !to || !chosen.length) return;
    busy = true;
    // Snapshot first: the move lands in the store before the write returns,
    // and `chosen` (jobs still on the old day) is empty by then.
    const list = chosen.slice();
    try {
      const done = await moveJobs(store.jobs, list.map((j) => j.id), to, reason);
      if (!done.length) { toast.info('Nothing to move — those jobs already moved.'); return; }
      const ids = new Set(done.map((m) => String(m.id)));
      moved = list.filter((j) => ids.has(String(j.id))).map((j) => ({ ...j, _from: from }));
      const n = done.length;
      toast.undo(`Moved ${n} job${n === 1 ? '' : 's'} to ${dayWord(to)}`, () => unmoveJobs(done), { undoVerb: 'put them back' });
      step = 'tell';
    } catch (e) {
      toast.error(actionFailed('move those jobs', e));
    } finally {
      busy = false;
    }
  }

  // ── Step 2: the texts ────────────────────────────────────────────────────
  const rows = $derived(textGroups(moved, store.clients).map((g) => {
    const c = g.client;
    const j = g.jobs[0];
    const phone = c?.phone || j.phone || '';
    const reach = reachOf({ record: c, phone, clients: store.clients || [], leads: store.leads || [] });
    return {
      id: g.key,
      job: j,
      count: g.jobs.length,
      name: c?.name || j.clientName || 'Customer',
      phone,
      reach,
      body: moveMessage({ name: greetClient(c, j.clientName), from: j._from, to, times: g.times, reason, business: businessName(), today })
    };
  }));
  const left = $derived(rows.filter((r) => !texted.has(r.id) && r.reach.sendable && !r.reach.blocked).length);

  async function text(r) {
    if (sending) return;
    sending = r.id;
    try {
      const res = await sendSMS({ toPhone: r.phone, body: r.body, clientId: r.job.clientId ?? null, jobId: r.job.id, handoff: true });
      texted = new Map(texted).set(r.id, res?.handedOff || 'sent');
      if (res?.handedOff) toast.info(handoffSentence(res, r.phone));
      else toast.success(`Texted ${r.name}`);
    } catch (e) {
      toast.error(sendFailed(e));
    } finally {
      sending = '';
    }
  }
  function close() { if (!busy) open = false; }
</script>

<Modal bind:open title={step === 'pick' ? `Move ${dayWord(from)}` : 'Tell your customers'} size="md" onclose={close}>
  {#snippet children()}
    {#if step === 'pick'}
      <div class="md">
        {#if fromWx}
          <p class="md-wx" data-rating={fromWx.rating}>
            <Icon name={fromWx.icon} size={13} />
            {fromWx.label}{fromWx.tmax != null ? ` ${fromWx.tmax}°` : ''} · {fromWx.why}{fromWx.precipProb != null ? ` · ${fromWx.precipProb}% chance` : ''}
          </p>
        {/if}

        {#if !jobs.length}
          <p class="md-empty">Nothing left to move {onDay(from)} — finished jobs stay where they were done.</p>
        {:else}
          <div class="md-sec">
            <span class="md-label">Jobs <span class="dim">· {chosen.length} of {jobs.length}</span></span>
            <ul class="md-jobs">
              {#each jobs as j (j.id)}
                {@const on = picked.has(String(j.id))}
                <li>
                  <label class="md-job" class:off={!on}>
                    <input type="checkbox" checked={on} onchange={() => toggle(j.id)} />
                    <span class="md-time num">{j.time ? fmtTime(j.time) : '—'}</span>
                    <span class="md-who">{j.clientName || (store.clients || []).find((c) => c.id === j.clientId)?.name || 'Customer'}</span>
                    <span class="md-svc dim">{j.service || ''}</span>
                  </label>
                </li>
              {/each}
            </ul>
          </div>

          <div class="md-sec">
            <span class="md-label">Move to</span>
            <div class="md-days" role="radiogroup" aria-label="Move to">
              {#each choices as c (c.date)}
                <button type="button" class="md-day" class:on={to === c.date} class:rest={!c.workday}
                  role="radio" aria-checked={to === c.date}
                  aria-label="{dayWord(c.date)}, {c.count} job{c.count === 1 ? '' : 's'} booked{c.wx ? ', ' + c.wx.label + ', ' + c.wx.why : ''}"
                  onclick={() => (to = c.date)}>
                  <span class="d-dow">{c.date === today ? 'Today' : short(c.date)}</span>
                  <span class="d-dom num">{dom(c.date)}</span>
                  <span class="d-wx" data-rating={c.rating || 'none'}>
                    {#if c.wx}<Icon name={c.wx.icon} size={12} />{:else}<span class="d-nowx">·</span>{/if}
                  </span>
                  <span class="d-load num">{c.count ? c.count + ' on' : 'free'}</span>
                </button>
              {/each}
            </div>
            {#if to}
              {@const c = choices.find((x) => x.date === to)}
              <p class="md-pick">
                {dayWord(to)}{c?.wx ? ` · ${c.wx.label.toLowerCase()}, ${c.wx.why}` : weatherWindow() ? ' · no forecast that far out' : ''} · {c?.count ? `${c.count} job${c.count === 1 ? '' : 's'} already on it` : 'nothing booked yet'}
                {#if c?.rating === 'poor'}<span class="md-warn"><i class="dot red"></i>that day looks bad too</span>{/if}
              </p>
            {/if}
          </div>

          <div class="md-sec">
            <span class="md-label">Why — it goes in the text</span>
            <div class="md-reasons" role="radiogroup" aria-label="Why">
              {#each REASONS as r (r.key)}
                <button type="button" class="md-chip" class:on={reason === r.key} role="radio" aria-checked={reason === r.key} onclick={() => (reason = r.key)}>{r.label}</button>
              {/each}
            </div>
          </div>
          <p class="md-note">Times and crew stay as they are. A customer who'd confirmed goes back to unconfirmed — the new day is yours to confirm.</p>
        {/if}
      </div>
    {:else}
      <div class="md">
        <p class="md-lead">{moved.length} job{moved.length === 1 ? '' : 's'} {onDay(to)} now. Each text is written — tap to send it.</p>
        <ul class="md-texts">
          {#each rows as r (r.id)}
            <li class="md-text" class:sent={texted.has(r.id)}>
              <div class="mt-head">
                <span class="mt-who">{r.name}{#if r.count > 1}<span class="dim"> · {r.count} jobs</span>{/if}</span>
                {#if texted.has(r.id)}
                  <span class="mt-done"><Icon name="check" size={12} /> {texted.get(r.id) === 'sent' ? 'Sent' : texted.get(r.id) === 'messages' ? 'Opened in Messages' : texted.get(r.id) === 'copied' ? 'Copied' : 'Done'}</span>
                {:else if r.reach.blocked}
                  <span class="mt-flag"><i class="dot red"></i>Opted out of texts{#if r.phone} · <a href="tel:{r.phone}">Call {formatPhone(r.phone)}</a>{/if}</span>
                {:else if !r.reach.sendable}
                  <span class="mt-flag"><i class="dot"></i>No mobile number on file</span>
                {:else}
                  <Button size="sm" onclick={() => text(r)} loading={sending === r.id} disabled={!!sending && sending !== r.id}>
                    {#snippet icon()}<Icon name="messages" size={12} />{/snippet}
                    {#snippet children()}Text{/snippet}
                  </Button>
                {/if}
              </div>
              <p class="mt-body">{r.body}</p>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
  {/snippet}
  {#snippet footer()}
    <div class="md-foot">
      {#if step === 'pick'}
        <Button variant="ghost" onclick={close} disabled={busy}>Cancel</Button>
        <Button onclick={move} loading={busy} disabled={!to || !chosen.length}>
          {#snippet children()}{chosen.length ? `Move ${chosen.length} to ${to ? dayWord(to) : '…'}` : 'Pick a job'}{/snippet}
        </Button>
      {:else}
        <span class="md-left">{left ? `${left} still to text` : 'Everyone who can be texted has been'}</span>
        <Button onclick={close}>Done</Button>
      {/if}
    </div>
  {/snippet}
</Modal>

<style>
  .md { display: flex; flex-direction: column; gap: var(--s-4); }
  .md-wx { margin: 0; display: inline-flex; align-items: center; gap: 6px; font-size: var(--t-sm); color: var(--ink-1); }
  .md-wx[data-rating="poor"]::before, .md-wx[data-rating="fair"]::before { content: ''; width: 6px; height: 6px; border-radius: 50%; flex: none; }
  .md-wx[data-rating="poor"]::before { background: var(--red); }
  .md-wx[data-rating="fair"]::before { background: var(--amber); }
  .md-empty, .md-note, .md-lead { margin: 0; font-size: var(--t-sm); color: var(--ink-2); line-height: 1.5; }
  .md-note { font-size: var(--t-xs); color: var(--ink-3); }
  .md-sec { display: flex; flex-direction: column; gap: var(--s-2); }
  .md-label { font-size: var(--t-xs); font-weight: 600; color: var(--ink-2); text-transform: uppercase; letter-spacing: 0.04em; }
  .dim { color: var(--ink-3); font-weight: 500; }
  .md-jobs, .md-texts { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .md-job {
    display: grid; grid-template-columns: auto 4.2rem minmax(0, 1fr) minmax(0, 1fr); align-items: center; gap: 10px;
    min-height: 44px; padding: 4px 2px; border-bottom: 1px solid var(--line); cursor: pointer; font-size: var(--t-sm); color: var(--ink-0);
  }
  .md-job.off { color: var(--ink-3); }
  .md-job input { width: 18px; height: 18px; accent-color: var(--cwc-cobalt-2); }
  .md-time { color: var(--ink-2); }
  .md-who { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .md-svc { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: right; }
  .md-days { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 4px; scroll-snap-type: x proximity; }
  .md-day {
    appearance: none; flex: 0 0 auto; min-width: 54px; scroll-snap-align: start;
    display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 8px 6px;
    border: 1px solid var(--line-2); border-radius: var(--r-md); background: var(--bg-1); color: var(--ink-1); cursor: pointer; font: inherit;
  }
  .md-day.rest { opacity: 0.55; }
  .md-day.on { border-color: var(--cwc-cobalt-2); background: color-mix(in srgb, var(--cwc-cobalt-2) 14%, var(--bg-1)); color: var(--ink-0); opacity: 1; }
  .d-dow { font-size: var(--t-xs); color: var(--ink-3); }
  .d-dom { font-size: var(--t-md, 15px); font-weight: 600; }
  .d-wx { display: inline-flex; align-items: center; gap: 3px; color: var(--ink-3); line-height: 0; height: 12px; }
  .d-wx[data-rating="poor"]::after, .d-wx[data-rating="fair"]::after { content: ''; width: 5px; height: 5px; border-radius: 50%; }
  .d-wx[data-rating="poor"]::after { background: var(--red); }
  .d-wx[data-rating="fair"]::after { background: var(--amber); }
  .d-nowx { line-height: 12px; }
  .d-load { font-size: 11px; color: var(--ink-3); }
  .md-pick { margin: 0; font-size: var(--t-sm); color: var(--ink-2); display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: baseline; }
  .md-warn { display: inline-flex; align-items: center; gap: 6px; color: var(--ink-1); }
  .md-reasons { display: flex; flex-wrap: wrap; gap: 6px; }
  .md-chip {
    appearance: none; min-height: 36px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--line-2);
    background: none; color: var(--ink-2); font: inherit; font-size: var(--t-sm); cursor: pointer;
  }
  .md-chip.on { border-color: var(--cwc-cobalt-2); color: var(--ink-0); background: color-mix(in srgb, var(--cwc-cobalt-2) 14%, transparent); }
  .dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--ink-4, var(--ink-3)); flex: none; }
  .dot.red { background: var(--red); }
  .md-text { padding: var(--s-3) 0; border-bottom: 1px solid var(--line); display: flex; flex-direction: column; gap: 6px; }
  .md-text.sent .mt-body { color: var(--ink-3); }
  .mt-head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-2); min-height: 32px; }
  .mt-who { font-weight: 600; color: var(--ink-0); font-size: var(--t-sm); }
  .mt-done { display: inline-flex; align-items: center; gap: 4px; font-size: var(--t-sm); color: var(--ink-2); }
  .mt-flag { display: inline-flex; align-items: center; gap: 6px; font-size: var(--t-xs); color: var(--ink-2); }
  .mt-flag a { color: var(--cwc-cobalt-2); }
  .mt-body { margin: 0; font-size: var(--t-sm); color: var(--ink-2); line-height: 1.5; }
  .md-foot { display: flex; align-items: center; justify-content: flex-end; gap: var(--s-2); width: 100%; }
  .md-left { margin-right: auto; font-size: var(--t-xs); color: var(--ink-3); }
</style>
