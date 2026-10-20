<script>
  // NightBoard — the "tonight" ritual, sister sheet to DaySheet. Where the
  // day sheet answers "what does today look like?" for the crew, the night
  // board answers "is tomorrow locked?" for Sam: which stops are confirmed,
  // which still need a confirmation text (one tap sends it, human-confirmed
  // inline), and whether tomorrow's weather puts exterior work at risk.
  //
  // Read-only over the store — this component writes nothing. The only side
  // effects are clipboard + sendSMS, both user-initiated and confirm-gated.
  import Modal from './Modal.svelte';
  import { conditionsLabel } from './trades.js';
  import ConfirmInline from './ConfirmInline.svelte';
  import StatusPill from './StatusPill.svelte';
  import Icon from './Icon.svelte';
  import { store, scopedJobs, canManage } from './store.svelte.js';
  import { weather, weatherFor, loadWeather } from './weather.svelte.js';
  import { sendSMS, handoffSentence, normalizePhone, formatPhone, getTemplates, DEFAULT_TEMPLATES, renderTemplate } from './comms.svelte.js';
  import { money, moneyExact, moneyCents, fmtTime, todayISO, displayCleaner, greetClient } from './format.js';
  import { isJobDone, jobCut } from './pay.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';

  let { open = $bindable(false) } = $props();

  // Tomorrow, computed fresh every time the sheet opens — a dashboard left
  // open overnight (counter tablet) must not brief a stale "tomorrow".
  function tomorrowISO() {
    const d = new Date(todayISO() + 'T12:00:00');
    d.setDate(d.getDate() + 1);
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }
  let date = $state(tomorrowISO());
  // Weather is cached for 3h and degrades silently — safe to poke on open.
  $effect(() => { if (open) { date = tomorrowISO(); loadWeather(); } });

  // ─── Tomorrow's run ──────────────────────────────────────────────────────
  // Same scoping rule as the DaySheet: managers see the whole board, cleaners
  // their own day. Contractor sub-jobs (Dazzle/Northern) are financial-only
  // tracking — they never appear on dispatch surfaces.
  const jobs = $derived(
    (canManage() ? store.jobs : scopedJobs()).filter(j => !j.contractorId)
  );
  const clientById = $derived(new Map((store.clients || []).map(c => [c.id, c])));

  // ─── Whose money is on this board ────────────────────────────────────────
  // Same rule the Day Sheet now runs: the board is scoped for a cleaner, so
  // the money on it should be theirs. jobCut() is the pay engine's own
  // precedence chain — nothing is re-derived here, this only chooses which
  // number to print. Owner view is byte-for-byte what it was.
  const crewView = $derived(!canManage());
  function stopMoney(j) {
    return crewView ? moneyCents(jobCut(j)) : moneyExact(j.total);
  }

  // Minutes-since-midnight sort key; unparseable/missing times sink to the end.
  function timeKey(t) {
    const m = String(t || '').match(/^(\d{1,2}):?(\d{2})?/);
    return m ? Number(m[1]) * 60 + Number(m[2] || 0) : 24 * 60;
  }

  const run = $derived.by(() =>
    jobs
      .filter(j => j.date === date)
      .sort((a, b) => timeKey(a.time) - timeKey(b.time))
      .map(j => ({ j, c: clientById.get(j.clientId) || null }))
  );

  // The two states that matter tonight. Done jobs (rare for tomorrow, but
  // possible after a reschedule) are settled — they appear in neither list.
  const confirmed = $derived(
    run.filter(x => !isJobDone(x.j) && x.j.status === 'confirmed')
  );
  const needsConfirm = $derived(
    run.filter(x => !isJobDone(x.j) && x.j.status !== 'confirmed')
  );

  // ─── Weather risk ────────────────────────────────────────────────────────
  // Daily fields only (open-meteo). The callout only exists when tomorrow
  // rates fair/poor for exterior cleaning — a good day says nothing.
  const wx = $derived(weather.status === 'ready' ? weatherFor(date) : null);
  const wxLine = $derived.by(() => {
    if (!wx) return '';
    if (wx.rating === 'good') return 'clear window all day';
    if (wx.rating === 'fair') {
      return wx.why === 'breezy'
        ? `breezy — gusts to ${wx.wind} km/h`
        : rainLine('showers possible');
    }
    if (wx.why === 'high wind') return `high wind — ${wx.wind} km/h`;
    if (wx.why === 'freezing')  return 'freezing — exterior work is off';
    return rainLine(wx.why || 'rain likely');
  });
  // Same phrasing rule as DaySheet: open-meteo returns a null probability
  // often enough that "— 0% chance" was a real line, so a rain read with no
  // odds speaks in millimetres.
  function rainLine(lead) {
    return wx.precipProb > 0
      ? `${lead} — ${wx.precipProb}% chance`
      : `${lead} — ${wx.precip} mm expected`;
  }

  // A stop is weather-exposed unless its service reads clearly interior-only.
  // No service string means window cleaning by default — assume outside glass.
  function isExteriorExposed(j) {
    const s = String(j.service || '');
    if (!s) return true;
    if (/interior/i.test(s) && !/exterior|outside/i.test(s)) return false;
    return true;
  }
  const wxRisk = $derived(wx && wx.rating !== 'good' ? wx : null);
  const exposedStops = $derived(wxRisk ? run.filter(x => isExteriorExposed(x.j)) : []);

  const longDate = $derived(
    new Date(date + 'T12:00:00').toLocaleDateString('en-CA', {
      weekday: 'long', month: 'long', day: 'numeric'
    })
  );

  // ─── Text to confirm ─────────────────────────────────────────────────────
  // One tap per unconfirmed stop, gated behind ConfirmInline — no SMS ever
  // auto-fires. Body comes from the 'confirm' template (custom set wins,
  // shipped default as fallback) rendered with the job's real context.
  let confirmFor = $state(null);   // job id whose inline confirm is open
  let sendingFor = $state(null);   // job id mid-send
  let sentIds = $state(new Set()); // jobs texted this session — button flips to "Sent"

  function rowPhone(x) {
    return normalizePhone(x.c?.phone || '');
  }

  function confirmBody(x) {
    const tpl = (getTemplates() || []).find(t => t.key === 'confirm')
      || DEFAULT_TEMPLATES.find(t => t.key === 'confirm');
    return renderTemplate(tpl.body, {
      name:    greetClient(x.c, x.j.clientName),
      date:    longDate,
      time:    fmtTime(x.j.time) || 'the scheduled time',
      service: x.j.service || x.c?.service || '',
      // CUSTOMER BOUNDARY — to the cent. money() rounds to whole dollars for
      // in-app density; a confirmation text that quotes $452 for a $452.45
      // job is the document disagreeing with the bill.
      total:   moneyCents(x.j.total)
    });
  }

  async function textToConfirm(x) {
    const phone = rowPhone(x);
    if (!phone || sendingFor) return;
    sendingFor = x.j.id;
    try {
      const r = await sendSMS({
        toPhone: phone,
        body: confirmBody(x),
        clientId: x.j.clientId || null,
        jobId: x.j.id || null,
        sender: 'v2-nightboard',
        handoff: true
      });
      sentIds = new Set([...sentIds, x.j.id]);
      // Out of range the outbox took it; nothing failed, and nothing has been
      // delivered either, so it is not announced as a send that happened.
      if (r?.handedOff) toast.info(handoffSentence(r, phone));
      else if (r?.queued) toast.info("No signal — it'll send by itself when you're back in range.");
      else toast.success(`Confirmation text sent to ${x.c?.name || x.j.clientName || 'client'}`);
    } catch (e) {
      // The reason clause is firestore.js's one voice — never a raw exception
      // in front of whoever is closing out the night.
      toast.error(actionFailed('send the confirmation text', e));
    } finally {
      sendingFor = null;
    }
  }

  // ─── Plain-text brief (clipboard) ────────────────────────────────────────
  const briefText = $derived.by(() => {
    const lines = [`Tomorrow brief — ${longDate}`];
    if (wx) {
      lines.push(`Weather: ${wx.label}${wx.tmax != null ? ` ${wx.tmax}°` : ''} — ${wxLine}`);
    }
    const stopLine = ({ j, c }) => [
      fmtTime(j.time) || 'anytime',
      c?.name || j.clientName || 'Unknown',
      c?.address || '',
      j.service || '',
      stopMoney(j),
      j.cleaner ? displayCleaner(j.cleaner) : ''
    ].filter(Boolean).join(' — ');
    if (confirmed.length) {
      lines.push('', `Confirmed (${confirmed.length})`);
      for (const x of confirmed) lines.push(stopLine(x));
    }
    if (needsConfirm.length) {
      lines.push('', `Needs confirmation (${needsConfirm.length})`);
      for (const x of needsConfirm) {
        lines.push(stopLine(x) + (rowPhone(x) ? '' : ' — no phone on file'));
      }
    }
    if (wxRisk && exposedStops.length) {
      lines.push('', `Weather risk: ${wxLine}`);
      lines.push('Exterior stops exposed: ' + exposedStops
        .map(x => `${x.c?.name || x.j.clientName || 'Unknown'} ${fmtTime(x.j.time) || ''}`.trim())
        .join(', '));
    }
    return lines.join('\n');
  });

  async function copyBrief() {
    try {
      await navigator.clipboard.writeText(briefText);
      toast.success('Tomorrow brief copied');
    } catch (e) {
      toast.error(actionFailed('copy the brief', e));
    }
  }
</script>

<Modal bind:open placement="right" size="md">
  <div class="nb">

    <!-- Header — tomorrow's identity + its weather verdict. -->
    <header class="nb-head">
      <div class="nb-head-main">
        <span class="nb-eyebrow">The night before</span>
        <h2 class="nb-title">Tomorrow</h2>
        <p class="nb-date">{longDate}</p>
      </div>
      {#if wx}
        <span class="wx-chip" data-rating={wx.rating} title="{conditionsLabel({ cap: true })}: {wx.rating}">
          <span class="wx-dot" aria-hidden="true"></span>
          <span class="wx-main">{wx.label}{wx.tmax != null ? ` ${wx.tmax}°` : ''}</span>
          <span class="wx-line">{wxLine}</span>
        </span>
      {/if}
    </header>

    {#if run.length === 0}
      <!-- Empty board -->
      <div class="nb-empty">
        <div class="nb-empty-ic"><Icon name="calendar" size={30} /></div>
        <p class="nb-empty-lead">Nothing on tomorrow's board.</p>
        <p class="nb-empty-sub">Stops scheduled for {longDate} will show up here with their confirmation state.</p>
      </div>
    {:else}

      <!-- Confirmed — locked in, nothing to do. -->
      <section class="nb-sec">
        <header class="sec-head">
          <span class="sec-label">Confirmed</span>
          <span class="sec-meta num">{confirmed.length} of {run.length}</span>
        </header>
        {#if confirmed.length === 0}
          <p class="sec-none">Nothing confirmed yet.</p>
        {:else}
          <ol class="stops">
            {#each confirmed as { j, c }, i (j.id ?? `${j.date}-${j.time}-${i}`)}
              <li class="stop">
                <div class="stop-time num">{fmtTime(j.time) || '—'}</div>
                <div class="stop-main">
                  <div class="stop-name">{c?.name || j.clientName || 'Unknown'}</div>
                  {#if j.service}
                    <div class="stop-service">{j.service}</div>
                  {/if}
                </div>
                <div class="stop-side">
                  <div class="stop-total num">{stopMoney(j)}</div>
                  {#if crewView}<div class="stop-cut-cap">your cut</div>{/if}
                  <div class="stop-pills">
                    {#if j.cleaner}<span class="stop-cleaner">{displayCleaner(j.cleaner)}</span>{/if}
                    <StatusPill label="Confirmed" tone="cobalt" />
                  </div>
                </div>
              </li>
            {/each}
          </ol>
        {/if}
      </section>

      <!-- Needs confirmation — the night's actual work. One tap texts the
           confirm request; ConfirmInline keeps a human on the trigger. -->
      <section class="nb-sec">
        <header class="sec-head">
          <span class="sec-label">Needs confirmation</span>
          <span class="sec-meta num">{needsConfirm.length}</span>
        </header>
        {#if needsConfirm.length === 0}
          <p class="sec-none">All of tomorrow's stops are confirmed — sleep well.</p>
        {:else}
          <ol class="stops">
            {#each needsConfirm as x, i (x.j.id ?? `${x.j.date}-${x.j.time}-${i}`)}
              {@const phone = rowPhone(x)}
              {@const sent = sentIds.has(x.j.id)}
              <li class="stop">
                <div class="stop-time num">{fmtTime(x.j.time) || '—'}</div>
                <div class="stop-main">
                  <div class="stop-name">{x.c?.name || x.j.clientName || 'Unknown'}</div>
                  {#if x.j.service}
                    <div class="stop-service">{x.j.service}</div>
                  {/if}
                  {#if !phone}
                    <div class="stop-nophone">No phone on file — confirm another way.</div>
                  {/if}
                </div>
                <div class="stop-side">
                  <div class="stop-total num">{stopMoney(x.j)}</div>
                  {#if crewView}<div class="stop-cut-cap">your cut</div>{/if}
                  <div class="stop-act">
                    {#if confirmFor === x.j.id}
                      <ConfirmInline
                        open={confirmFor === x.j.id}
                        danger={false}
                        label="Text {(x.c?.name || x.j.clientName || 'client').split(' ')[0]} {formatPhone(phone)}?"
                        confirmLabel="Send"
                        onconfirm={() => { confirmFor = null; textToConfirm(x); }}
                        oncancel={() => { confirmFor = null; }}
                      />
                    {:else}
                      <button
                        class="nb-textbtn"
                        class:sent
                        type="button"
                        disabled={!phone || sendingFor === x.j.id}
                        title={!phone
                          ? 'No phone number on file for this client'
                          : sent
                            ? 'Confirmation text sent — tap to send again'
                            : 'Text a confirmation request: ' + confirmBody(x)}
                        aria-label={'Text ' + (x.c?.name || x.j.clientName || 'this client') +
                          ' to confirm' + (sent ? ' again' : '') +
                          (fmtTime(x.j.time) ? ` — ${fmtTime(x.j.time)}` : '')}
                        onclick={() => (confirmFor = x.j.id)}
                      >
                        <Icon name="send" size={12} />
                        {sendingFor === x.j.id ? 'Sending…' : sent ? 'Sent' : 'Text to confirm'}
                      </button>
                    {/if}
                  </div>
                </div>
              </li>
            {/each}
          </ol>
        {/if}
      </section>

      <!-- Weather risk — only speaks when tomorrow rates fair/poor. -->
      {#if wxRisk}
        <section class="nb-sec">
          <header class="sec-head">
            <span class="sec-label">Weather risk</span>
            <span class="sec-meta num">{exposedStops.length} exposed</span>
          </header>
          <div class="wx-callout" data-rating={wxRisk.rating}>
            <span class="wx-callout-dot" aria-hidden="true"></span>
            <p class="wx-callout-body">
              <strong>{wxLine}</strong>
              {#if exposedStops.length > 0}
                <span class="wx-callout-dim">{' — '}exterior work at </span>
                <!-- One line, no whitespace between the pieces: a newline before
                     the comma rendered "Alice 9am , Bob 10am". -->
                {#each exposedStops as x, i (x.j.id ?? i)}{#if i > 0}<span class="wx-callout-dim">{', '}</span>{/if}<span class="nw">{x.c?.name || x.j.clientName || 'Unknown'}{fmtTime(x.j.time) ? ` ${fmtTime(x.j.time)}` : ''}</span>{/each}
                <span class="wx-callout-dim"> could streak or slip — worth a heads-up or a swap to interior work.</span>
              {:else}
                <span class="wx-callout-dim">{' — '}no exterior stops on the board, so tomorrow rides it out.</span>
              {/if}
            </p>
          </div>
        </section>
      {/if}
    {/if}
  </div>

  {#snippet footer()}
    <div class="nb-foot">
      {#if run.length > 0}
        <span class="nb-foot-hint num">
          {confirmed.length} confirmed · {needsConfirm.length} to confirm
        </span>
      {/if}
      <button
        class="nb-btn"
        type="button"
        disabled={run.length === 0}
        onclick={copyBrief}
      >
        <Icon name="copy" size={14} /> Copy tomorrow brief
      </button>
    </div>
  {/snippet}
</Modal>

<style>
  .nb { display: flex; flex-direction: column; gap: var(--s-6); }

  /* ─── Header ─── */
  .nb-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--s-4);
    flex-wrap: wrap;
  }
  .nb-head-main { min-width: 0; }
  .nb-eyebrow {
    display: block;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--ink-3);
  }
  .nb-title {
    margin: 4px 0 0;
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--ink-0);
  }
  .nb-date {
    margin: 3px 0 0;
    font-size: var(--t-sm);
    color: var(--ink-2);
  }
  /* Weather verdict chip — quiet pill, tone lives in the dot only. */
  /* The forecast verdict as a line — dot, reading, reason — not a capsule. */
  .wx-chip {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 4px 0;
    border: none;
    border-radius: 0;
    background: none;
    font-size: var(--t-xs);
    line-height: 1.35;
    max-width: 100%;
    min-width: 0;
  }
  .wx-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-3);
    flex: none;
  }
  /* Flat dots. The halo rings here were the last glow left in the two field
     sheets — DaySheet dropped its pair; this is the matching pass. CARBON:
     no glows, tone lives in the dot itself. */
  .wx-chip[data-rating="good"] .wx-dot { background: var(--green); }
  .wx-chip[data-rating="fair"] .wx-dot { background: var(--amber); }
  .wx-chip[data-rating="poor"] .wx-dot { background: var(--red); }
  .wx-main { font-weight: 600; color: var(--ink-1); white-space: nowrap; }
  .wx-line { color: var(--ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  /* ─── Sections — open composition, hairline-ruled headers ─── */
  .nb-sec { min-width: 0; }
  .sec-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-3);
    padding-bottom: var(--s-2);
    border-bottom: 1px solid var(--line);
    margin-bottom: var(--s-2);
  }
  .sec-label {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.01em;
  }
  .sec-meta {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
  }
  .sec-none {
    margin: 0;
    padding: var(--s-2) 0;
    font-size: var(--t-sm);
    color: var(--ink-3);
  }
  .num { font-variant-numeric: tabular-nums; }
  .nw { white-space: nowrap; }

  /* ─── Stops — hairline-divided rows, not cards ─── */
  .stops { list-style: none; margin: 0; padding: 0; }
  .stop {
    display: grid;
    grid-template-columns: 62px minmax(0, 1fr) auto;
    gap: var(--s-3);
    align-items: start;
    padding: var(--s-3) 0;
    border-bottom: 1px solid var(--line);
  }
  .stop:last-child { border-bottom: none; }
  /* The time is a coordinate, not an accent — cobalt on every single row
     spent the sheet's one accent on nothing. Muted ink, tabular, same rule
     DaySheet already follows. */
  .stop-time {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    padding-top: 1px;
    white-space: nowrap;
  }
  .stop-main { min-width: 0; }
  .stop-name {
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-0);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .stop-service {
    margin-top: 2px;
    font-size: var(--t-xs);
    color: var(--ink-2);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .stop-nophone {
    margin-top: 2px;
    font-size: var(--t-xs);
    color: var(--ink-3);
  }

  .stop-side {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 6px;
    min-width: 0;
  }
  /* Row money — INK, 600, tabular, on a fixed right measure so every stop's
     figure stacks by place value down the board. (Was brass: the design law
     is ink-first numbers, with tone reserved for dots.) */
  .stop-total {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    letter-spacing: -0.01em;
    white-space: nowrap;
  }
  /* Caption under a crew member's own figure — quiet, the number is the
     object. Only rendered on a crew device; the owner never sees it. */
  .stop-cut-cap {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.01em;
    text-align: right;
    white-space: nowrap;
    margin-top: -3px;
  }
  .stop-pills {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .stop-cleaner {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-1);
    background: transparent;
    border: none;
    padding: 3px 0;
    border-radius: 0;
    white-space: nowrap;
  }
  .stop-act {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: var(--s-2);
    min-width: 0;
  }

  /* Per-row send trigger — quiet pill; the loud moment is ConfirmInline. */
  .nb-textbtn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 30px;
    padding: 4px 12px;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    background: transparent;
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out);
  }
  /* Hover is a MOUSE treatment — iOS applies it on tap and leaves it lit
     until the next touch, so the row you just texted stayed highlighted.
     Gated, with the :active twin as the touch press answer. */
  @media (hover: hover) {
    .nb-textbtn:hover:not(:disabled) {
      background: rgba(255,255,255,0.05);
      border-color: var(--line-3);
      color: var(--ink-0);
    }
  }
  .nb-textbtn:active:not(:disabled) {
    background: rgba(255,255,255,0.05);
    border-color: var(--line-3);
    color: var(--ink-0);
  }
  .nb-textbtn:disabled { opacity: 0.45; cursor: not-allowed; }
  .nb-textbtn.sent { color: var(--ink-2); border-color: var(--line); }

  /* ─── Weather-risk callout — quiet, hairline, tone in the dot only ─── */
  .wx-callout {
    display: flex;
    align-items: baseline;
    gap: 9px;
    padding: var(--s-3);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    background: var(--fill-rest);
  }
  .wx-callout-dot {
    width: 6px; height: 6px; border-radius: 50%;
    flex: none;
    transform: translateY(-1px);
    background: var(--ink-3);
  }
  .wx-callout[data-rating="fair"] .wx-callout-dot { background: var(--amber); }
  .wx-callout[data-rating="poor"] .wx-callout-dot { background: var(--red); }
  .wx-callout-body {
    margin: 0;
    font-size: var(--t-sm);
    line-height: 1.5;
    color: var(--ink-1);
    min-width: 0;
  }
  .wx-callout-body strong { font-weight: 600; color: var(--ink-0); }
  .wx-callout-dim { color: var(--ink-3); }

  /* ─── Empty board ─── */
  .nb-empty {
    padding: var(--s-8) var(--s-4);
    text-align: center;
    color: var(--ink-2);
  }
  .nb-empty-ic { color: var(--ink-4); margin-bottom: var(--s-3); }
  .nb-empty-lead {
    margin: 0;
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-1);
  }
  .nb-empty-sub {
    margin: var(--s-2) 0 0;
    font-size: var(--t-sm);
    color: var(--ink-3);
  }

  /* ─── Footer ─── */
  .nb-foot {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--s-3);
    flex-wrap: wrap;
    width: 100%;
    min-width: 0;
  }
  .nb-foot-hint {
    font-size: var(--t-xs);
    color: var(--ink-3);
    margin-right: auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .nb-btn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 38px;
    padding: 0 var(--s-4);
    border-radius: var(--r-md);
    background: transparent;
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .nb-btn:hover:not(:disabled) {
      background: rgba(255,255,255,0.05);
      border-color: var(--line-3);
      color: var(--ink-0);
    }
  }
  .nb-btn:active:not(:disabled) {
    background: rgba(255,255,255,0.05);
    border-color: var(--line-3);
    color: var(--ink-0);
  }
  .nb-btn:disabled { opacity: 0.45; cursor: not-allowed; }

  /* ─── Touch floors ────────────────────────────────────────────────────
     Keyed on the INPUT, not the width: the per-row send trigger was a 30px
     target on anything wider than a phone, and this sheet gets used on a
     tablet on the counter. */
  @media (hover: none), (any-pointer: coarse) {
    .nb-textbtn { min-height: 44px; }
    .nb-btn { min-height: 44px; }
  }

  /* ─── Sheet width (720 = the system sheets/floors breakpoint) ───────── */
  @media (max-width: 720px) {
    .stop {
      grid-template-columns: 56px minmax(0, 1fr);
      grid-template-areas:
        "time main"
        "side side";
      row-gap: var(--s-2);
    }
    .stop-time { grid-area: time; }
    .stop-main { grid-area: main; }
    .stop-side {
      grid-area: side;
      flex-direction: row;
      align-items: center;
      justify-content: space-between;
      width: 100%;
      flex-wrap: wrap;
      gap: var(--s-2);
    }
    /* The side rail is a ROW here; the caption rides beside its number
       rather than under it. */
    .stop-cut-cap { margin-top: 0; align-self: center; }
    .nb-textbtn { min-height: 44px; }
    .nb-btn { min-height: 44px; }
    .nb-foot-hint { flex-basis: 100%; margin-right: 0; }
    .wx-chip { order: 3; }
  }
</style>
