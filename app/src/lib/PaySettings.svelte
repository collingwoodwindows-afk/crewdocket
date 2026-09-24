<script>
  /* PaySettings — the money tunables.
   *
   * These are the most dangerous settings in the app: every one of them
   * multiplies against real dollars. The section is built around a single
   * promise, and everything else here is in service of it:
   *
   *   CHANGING A RATE MUST NEVER SILENTLY REWRITE WHAT SOMEONE WAS ALREADY
   *   TOLD THEY EARNED.
   *
   * The app is mostly built for that already — markJobDone() snapshots
   * `cleanerPctApplied` / `cleanerPayout` / `salesCommissionApplied` onto the
   * job, and pay.js jobCut() reads the snapshot back before it ever looks at a
   * live rate. But "mostly" is the problem, and this surface exists to make the
   * gaps visible instead of leaving them to be discovered on payday:
   *
   *   1. jobCut deliberately DISCARDS a `cleanerPctApplied` ≥ 0.99 as legacy
   *      corruption (the Windfall Phase 6 `_comm_*` rows the old admin stamped
   *      at 100%) and recomputes from the live pct. Those jobs LOOK frozen and
   *      are not. This is the exception the architecture sweep found.
   *   2. Jobs with no `cleanerPayout` at all — legacy rows, anything marked
   *      done outside markJobDone — read the live pct forever.
   *   3. `salesCommissionApplied` is stamped only when the commission was
   *      already non-zero at done-time, so a job attributed to a salesperson
   *      after completion reads live.
   *   4. The contractor take pct is NEVER snapshotted. Every job that
   *      contractor ever did is recomputed on every read.
   *
   * So before any save, pay.js `settingPayImpact()` walks the job list with the
   * exact same predicates and rounding jobCut/salesCut/ownerRevenue use, and
   * this component states the answer in plain English — "N historical jobs
   * would be recalculated by this change" — lists them with old → new, and
   * makes the owner confirm a second time. Nothing moves invisibly.
   *
   * And when it CANNOT be made safe, it refuses. If the settings resolvers
   * were never installed into pay.js at boot, a saved rate would show one
   * number here and a different number on the Crew page. Every save is
   * disabled in that state, with the reason and the fix on screen.
   */
  import { store, isAdminView } from './store.svelte.js';
  import { crewPctDivergence } from './settings.svelte.js';
  import {
    settingsGroups,
    saveSetting,
    resetSetting,
    validateSetting,
    manifestFor,
    toInputValue,
    fromInputValue,
    formatSettingValue,
    settingsAuditLog,
    settingsLastChanged
  } from './settings.svelte.js';
  import {
    settingPayImpact,
    payResolverStatus,
    PAY_BASIS_LABEL,
    normCleaner
  } from './pay.js';
  import { money, timeAgo } from './format.js';
  import { autofocus } from './actions.js';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import { toast } from './toast.svelte.js';

  // ─── The wiring check ───────────────────────────────────────────────────
  // pay.js cannot import the settings layer (it would close an ESM cycle with
  // a temporal dead zone — see the comment block in pay.js), so the resolvers
  // are INSTALLED into it, once, at boot. Read the status at instance init: if
  // it is not wired, the whole app is reading compiled constants, and a rate
  // saved from this screen would be honoured here and ignored on Crew, MyPay,
  // Profit and every invoice. That is worse than not offering the control at
  // all, so we don't offer it.
  const wiring = payResolverStatus();
  const wired = wiring.installed;

  const owner = $derived(isAdminView());
  // Impact is counted against the job list. Until it has actually loaded, a
  // count of zero is "we don't know yet", not "nothing moves" — and those two
  // must never be confused on this screen.
  const dataReady = $derived(store.loadState === 'ready');
  const canSave = $derived(wired && owner && dataReady);

  // ─── Manifest rows ──────────────────────────────────────────────────────
  const groups = $derived(settingsGroups());
  const rowsIn = (key) => groups.find(g => g.key === key)?.items || [];

  const crewGroup    = $derived(rowsIn('crewPay'));
  const defaultRow   = $derived(crewGroup.find(r => r.path === 'pay.defaultCleanerPct') || null);
  const crewRows     = $derived(crewGroup.filter(r => r.collection === 'cleanerPct'));
  const salesRows    = $derived(rowsIn('salesPay'));
  const contractRows = $derived(rowsIn('contractors'));
  const cadenceRows  = $derived(rowsIn('cadence'));

  // Sales rows grouped by person so the two channels read as one person's deal.
  const salesPeople = $derived.by(() => {
    const by = new Map();
    for (const r of salesRows) {
      const person = String(r.itemKey || '').split('.')[0] || '—';
      if (!by.has(person)) by.set(person, []);
      by.get(person).push(r);
    }
    return [...by.entries()].map(([person, items]) => ({ person, items }));
  });

  // ─── The new-hire trap ──────────────────────────────────────────────────
  // A crew member with no compiled rate and no saved rate silently inherits
  // 30%. That has bitten before: a new hire's payout looked deliberate and
  // wasn't. Every row on an inherited rate is flagged, and those are exactly
  // the keys a change to the DEFAULT rate would move.
  const listedCrewKeys = $derived(new Set(crewRows.map(r => r.itemKey)));

  // Crew who appear on jobs but can't be given a settings row at all: the path
  // validator fails closed on names it can't spell as a record key (an
  // apostrophe, an accent). They are on the default rate with no way to change
  // it, which is the trap in its most invisible form — so it gets said out loud.
  const unreachableCrew = $derived.by(() => {
    const counts = new Map();
    for (const j of (store.jobs || [])) {
      const k = normCleaner(j?.cleaner);
      if (!k || listedCrewKeys.has(k)) continue;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    return [...counts.entries()]
      .map(([key, jobs]) => ({ key, jobs }))
      .sort((a, b) => b.jobs - a.jobs);
  });

  const inheritedKeys = $derived.by(() => {
    const keys = new Set();
    for (const r of crewRows) if (!r.isOverridden && !r.known) keys.add(r.itemKey);
    for (const u of unreachableCrew) keys.add(u.key);
    return keys;
  });

  // Any row warning that a second editor writes the same number elsewhere.
  const conflictNote = $derived(
    [...crewRows, ...salesRows].find(r => r.conflictsWith)?.conflictsWith || null
  );

  // That second editor is not hypothetical: the LEGACY app has its own
  // crew-rate screen writing to cwc/crewPcts, and this app pays on a compiled
  // snapshot of it. Nothing keeps them in step, so they can already disagree
  // about real money with nobody told. This compares them and reports; it
  // changes no math. Silence means they match.
  const crewDrift = $derived(crewPctDivergence());

  // ─── Editing ────────────────────────────────────────────────────────────
  let editingPath = $state(null);
  // Display units (30, not 0.30) — `bind:value` on a number input hands back a
  // number, or null when the box is empty. Both are handled: an empty box is
  // mid-edit, and validateSetting(null) refuses it rather than reading it as 0.
  let draft       = $state(null);
  let resetMode   = $state(false);   // Save will clear the override, not set one
  let confirming  = $state(false);   // second-step confirm for a retro change
  let saving      = $state(false);
  let listOpen    = $state(false);

  const allRows = $derived([
    ...(defaultRow ? [defaultRow] : []),
    ...crewRows, ...salesRows, ...contractRows, ...cadenceRows
  ]);
  const editingRow = $derived(allRows.find(r => r.path === editingPath) || null);

  function openEditor(row) {
    if (editingPath === row.path) { closeEditor(); return; }
    editingPath = row.path;
    draft = toInputValue(row, row.value);
    resetMode = false;
    confirming = false;
    listOpen = false;
  }
  function closeEditor() {
    editingPath = null;
    draft = null;
    resetMode = false;
    confirming = false;
    listOpen = false;
  }
  function armReset(row) {
    resetMode = true;
    confirming = false;
    listOpen = false;
    draft = toInputValue(row, row.default);
  }

  // The candidate value, in canonical units, plus its validation verdict.
  // Reset is evaluated exactly like a save to the compiled default, because
  // that is what it is — clearing an override moves money the same way.
  const pending = $derived.by(() => {
    const row = editingRow;
    if (!row) return null;
    const value = resetMode ? row.default : fromInputValue(row, draft);
    const check = validateSetting(row.path, value);
    // A reset is never "unchanged" even when the override happens to equal the
    // default — clearing it is what makes this rate follow the default again.
    const unchanged = !resetMode && check.ok && check.value === row.value;
    return { value, ok: check.ok, error: check.error || '', unchanged };
  });

  // What history this change would rewrite. Only meaningful once the job list
  // is in — see dataReady.
  const impact = $derived.by(() => {
    const row = editingRow;
    if (!row || !pending?.ok || pending.unchanged || !dataReady) return null;
    const rep = settingPayImpact(row.path, pending.value, store.jobs, {
      defaultRateKeys: inheritedKeys
    });
    return rep.count > 0 ? rep : null;
  });

  const clientNames = $derived.by(() => {
    const m = new Map();
    for (const c of (store.clients || [])) m.set(c.id, c.name || c.company || '');
    return m;
  });
  const nameFor = (id) => clientNames.get(id) || 'No client';

  const VISIBLE_ROWS = 10;

  async function commit() {
    const row = editingRow;
    if (!row || !pending?.ok || !canSave) return;
    // Anything that moves history takes a second, deliberate confirmation.
    if (impact && !confirming) { confirming = true; listOpen = true; return; }
    saving = true;
    try {
      if (resetMode) {
        await resetSetting(row.path);
        toast.success(`${row.label} back to the default — ${formatSettingValue(row, row.default)}`);
      } else {
        await saveSetting(row.path, pending.value);
        toast.success(`${row.label} is now ${formatSettingValue(row, pending.value)}`);
      }
      closeEditor();
    } catch (e) {
      toast.error('Not saved: ' + (e?.message || 'unknown error'));
    } finally {
      saving = false;
    }
  }

  // ─── Change log ─────────────────────────────────────────────────────────
  const payLog = $derived(
    settingsAuditLog().filter(e => String(e?.path || '').startsWith('pay.')).slice(0, 8)
  );
  const lastChanged = $derived(settingsLastChanged());
  function logValue(path, v) {
    const spec = manifestFor(path);
    return spec ? formatSettingValue(spec, v) : String(v);
  }

  // ─── Row presentation ───────────────────────────────────────────────────
  //   'custom'    — an override is in force
  //   'inherited' — no rate of their own; running on the default (the trap)
  //   'stale'     — a saved value failed validation; running on the default
  //   'default'   — on its compiled rate, which is the intended state
  function stateOf(row) {
    if (row.isStale) return 'stale';
    if (row.isOverridden) return 'custom';
    if (row.collection === 'cleanerPct' && !row.known) return 'inherited';
    return 'default';
  }
</script>

<div class="pay">

  <!-- ═══ Refusals — stated before anything is editable ═══════════════════ -->
  {#if !wired}
    <div class="notice notice-stop" role="alert">
      <span class="dot dot-red" aria-hidden="true"></span>
      <div class="notice-body">
        <p class="notice-title">Pay settings aren’t connected to the app yet — saving is off.</p>
        <p class="notice-text">
          The rest of the app is still reading its built-in rates. If a rate were saved from
          here right now, this screen would show the new number and the Crew page, My Pay,
          Profit and every payout would keep using the old one. A rate that means two
          different things is worse than a rate you can’t change, so this screen won’t save.
        </p>
        <p class="notice-text">
          One-time fix, at app start-up (settings.svelte.js, module scope):
        </p>
        <pre class="notice-code">installPayResolvers({'{'}
  cleanerPct, salesTable, contractorOwnerPct,
  staleLeadDays, overdueCadenceMultiplier,
  overdueMinDays, maxPlausibleGapDays,
  version: () =&gt; store.settings
{'}'});</pre>
        {#if wiring.missing.length}
          <p class="notice-text dim">Not connected: {wiring.missing.join(', ')}.</p>
        {/if}
      </div>
    </div>
  {/if}

  <!-- Two live sources of truth for real pay. The LEGACY app has its own
       crew-rate screen writing to cwc/crewPcts; this app pays on a compiled
       snapshot of it. Nothing keeps them in step, so if they have drifted a
       payout depends on which app you open. Shown only when they actually
       disagree — silence means they match. -->
  {#if crewDrift.status === 'diverged'}
    <div class="notice notice-stop" role="alert">
      <span class="dot dot-red" aria-hidden="true"></span>
      <div class="notice-body">
        <p class="notice-title">
          The old app’s crew-rate screen and this app disagree about
          {crewDrift.rows.length === 1 ? 'a rate' : `${crewDrift.rows.length} rates`}.
        </p>
        <p class="notice-text">{crewDrift.note}</p>
        <ul class="drift-list">
          {#each crewDrift.rows as r (r.who + r.kind)}
            <li class="drift-row">
              <span class="drift-who">{r.who}</span>
              <span class="drift-kind">{r.kind}</span>
              <span class="drift-vals">
                <span class="drift-old">{Math.round(r.legacy * 1000) / 10}%</span>
                <span class="drift-arrow" aria-hidden="true">→</span>
                <span class="drift-live num">{Math.round(r.live * 1000) / 10}%</span>
              </span>
            </li>
          {/each}
        </ul>
        <p class="notice-text dim">
          This app is paying the figure on the right. Nothing here has changed anyone’s pay —
          it is only telling you the two disagree.
        </p>
      </div>
    </div>
  {/if}

  {#if wired && !owner}
    <div class="notice" role="note">
      <span class="dot dot-amber" aria-hidden="true"></span>
      <div class="notice-body">
        <p class="notice-title">Read-only</p>
        <p class="notice-text">Only the owner can change pay. You can see every rate here, but not edit one.</p>
      </div>
    </div>
  {:else if !dataReady}
    <div class="notice" role="note">
      <span class="dot dot-amber" aria-hidden="true"></span>
      <div class="notice-body">
        <p class="notice-title">Still loading the job history</p>
        <p class="notice-text">
          Saving is off until it’s in. Without the full job list this screen can’t tell you
          whether a change would move past pay — and “no jobs affected” must never mean
          “we haven’t looked”.
        </p>
      </div>
    </div>
  {/if}

  <!-- ═══ How pay history is protected ═══════════════════════════════════ -->
  <section class="sec">
    <p class="lead">
      A rate change applies to work from now on. Finished jobs keep the payout they were
      stamped with when they were marked done — with the exceptions below, which this
      screen counts for you before you save.
    </p>
    <ul class="freeze">
      <li><span class="dot dot-green" aria-hidden="true"></span>Snapshotted at completion — frozen, can’t move.</li>
      <li><span class="dot dot-green" aria-hidden="true"></span>Flat payout you typed in — frozen, can’t move.</li>
      <li><span class="dot dot-amber" aria-hidden="true"></span>Never snapshotted, or stamped at 100% by the old app — these read the live rate and <em>will</em> move.</li>
      <li><span class="dot dot-red" aria-hidden="true"></span>Contractor splits — never snapshotted at all. Changing one rewrites that contractor’s whole history.</li>
    </ul>
  </section>

  <!-- ═══ Crew pay ═══════════════════════════════════════════════════════ -->
  <section class="sec">
    <header class="sec-head">
      <h3 class="sec-title">Crew pay</h3>
      <p class="sec-help">Each person’s share of a job’s total.</p>
    </header>

    {#if conflictNote}
      <p class="sec-warn">
        <span class="dot dot-amber" aria-hidden="true"></span>
        The old admin app has its own crew-rate editor writing to a different record
        ({conflictNote}). Until it’s retired, change a rate in one place only.
      </p>
    {/if}

    <ul class="rows">
      {#if defaultRow}
        {@render rateRow(defaultRow, 'Default rate', 'Used for anyone without a rate of their own.')}
      {/if}
      {#each crewRows as row (row.path)}
        {@render rateRow(row, row.label, `Share of a job’s total paid to ${row.label}.`)}
      {/each}
    </ul>

    {#if unreachableCrew.length}
      <p class="sec-warn">
        <span class="dot dot-amber" aria-hidden="true"></span>
        <span>
          {#each unreachableCrew as u, i (u.key)}{i ? ', ' : ''}<strong>{u.key}</strong> ({u.jobs} job{u.jobs === 1 ? '' : 's'}){/each}
          {unreachableCrew.length === 1 ? 'is on jobs' : 'are on jobs'} but can’t be given a rate
          here — the name has characters the settings record can’t store, so it stays on the
          default. Fix the spelling on the job and the rate becomes editable.
        </span>
      </p>
    {/if}
  </section>

  <!-- ═══ Sales commission ═══════════════════════════════════════════════ -->
  {#if salesPeople.length}
    <section class="sec">
      <header class="sec-head">
        <h3 class="sec-title">Sales commission</h3>
        <p class="sec-help">What a salesperson earns, by how the deal came in.</p>
      </header>
      {#each salesPeople as p (p.person)}
        <p class="sub-head">{p.person.charAt(0).toUpperCase() + p.person.slice(1)}</p>
        <ul class="rows">
          {#each p.items as row (row.path)}
            {@render rateRow(row, row.label.split('·').slice(1).join('·').trim() || row.label, row.help)}
          {/each}
        </ul>
      {/each}
    </section>
  {/if}

  <!-- ═══ Contractor splits ══════════════════════════════════════════════ -->
  {#if contractRows.length}
    <section class="sec">
      <header class="sec-head">
        <h3 class="sec-title">Contractor splits</h3>
        <p class="sec-help">The share of each contractor sub-job that lands in the business.</p>
      </header>
      <p class="sec-warn sec-warn-hard">
        <span class="dot dot-red" aria-hidden="true"></span>
        Nothing here is frozen. This percentage isn’t stored on the job — it’s recalculated
        every time a number is read — so changing it rewrites revenue and profit for every
        job that contractor has ever done, back to the beginning. Freezing it properly needs
        the split stamped onto each job first.
      </p>
      <ul class="rows">
        {#each contractRows as row (row.path)}
          {@render rateRow(row, row.label, row.help)}
        {/each}
      </ul>
    </section>
  {/if}

  <!-- ═══ Follow-up timing ═══════════════════════════════════════════════ -->
  {#if cadenceRows.length}
    <section class="sec">
      <header class="sec-head">
        <h3 class="sec-title">Follow-up timing</h3>
        <p class="sec-help">When the app starts nudging you. No money is derived from these.</p>
      </header>
      <ul class="rows">
        {#each cadenceRows as row (row.path)}
          {@render rateRow(row, row.label, row.help)}
        {/each}
      </ul>
    </section>
  {/if}

  <!-- ═══ Change log ═════════════════════════════════════════════════════ -->
  {#if payLog.length}
    <section class="sec">
      <header class="sec-head">
        <h3 class="sec-title">Recent pay changes</h3>
        {#if lastChanged.at}
          <p class="sec-help">Last change {timeAgo(lastChanged.at)}{lastChanged.by ? ` by ${lastChanged.by}` : ''}.</p>
        {/if}
      </header>
      <ul class="log">
        {#each payLog as e, i (e.at + e.path + i)}
          <li class="log-row">
            <span class="log-what">{e.label || e.path}</span>
            <span class="log-move">
              <span class="log-from">{logValue(e.path, e.from)}</span>
              <span class="log-arrow" aria-hidden="true">→</span>
              <span class="log-to">{e.to == null ? 'default' : logValue(e.path, e.to)}</span>
            </span>
            <span class="log-when">{timeAgo(e.at)}{e.by ? ` · ${e.by}` : ''}</span>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</div>

<!-- ═══════════════════════════════════════════════════════════════════════
     One row + its inline editor. Every rate on this screen uses it, so the
     impact check can never be skipped for one of them.
     ═══════════════════════════════════════════════════════════════════════ -->
{#snippet rateRow(row, title, help)}
  {@const st = stateOf(row)}
  <li class="row" class:open={editingPath === row.path}>
    <button
      class="row-main"
      type="button"
      aria-expanded={editingPath === row.path}
      onclick={() => openEditor(row)}
    >
      <span class="row-id">
        <span class="row-name">{title}</span>
        {#if st === 'inherited'}
          <span class="tag tag-amber"><span class="dot dot-amber" aria-hidden="true"></span>No rate set — on the default</span>
        {:else if st === 'stale'}
          <span class="tag tag-red"><span class="dot dot-red" aria-hidden="true"></span>Saved value was invalid — on the default</span>
        {:else if st === 'custom'}
          <span class="tag tag-cobalt"><span class="dot dot-cobalt" aria-hidden="true"></span>Yours</span>
        {/if}
      </span>
      <span class="row-val">
        <span class="val">{formatSettingValue(row, row.value)}</span>
        <span class="chev" aria-hidden="true"><Icon name={editingPath === row.path ? 'chevron-up' : 'chevron-down'} size={12} /></span>
      </span>
    </button>

    {#if editingPath === row.path}
      <div class="edit">
        <p class="edit-help">{help}</p>

        <div class="edit-field">
          <label class="edit-label" for="ps-{row.path}">New value</label>
          <div class="edit-input">
            <input
              id="ps-{row.path}"
              type="number"
              inputmode="decimal"
              step="any"
              bind:value={draft}
              disabled={!canSave || resetMode}
              oninput={() => { confirming = false; }}
              use:autofocus
            />
            <span class="edit-unit">{row.unit}</span>
          </div>
          <span class="edit-meta">
            Default {formatSettingValue(row, row.default)}
            {#if row.isOverridden}{' · '}now {formatSettingValue(row, row.value)}{/if}
          </span>
        </div>

        {#if pending && !pending.ok}
          <p class="edit-error">
            <span class="dot dot-red" aria-hidden="true"></span>{pending.error}
          </p>
        {:else if pending?.unchanged}
          <p class="edit-note">That’s the value already in force — nothing to save.</p>
        {/if}

        <!-- ── The honest part: what already-finished work this would move ── -->
        {#if impact}
          <div class="impact" class:total={impact.kind === 'contractorOwnerPct'}>
            <div class="impact-head">
              <span class="dot {impact.kind === 'contractorOwnerPct' ? 'dot-red' : 'dot-amber'}" aria-hidden="true"></span>
              <span class="impact-title">
                {impact.count} historical job{impact.count === 1 ? '' : 's'} would be
                recalculated by this change
              </span>
            </div>
            <p class="impact-sum">
              {impact.kind === 'contractorOwnerPct' ? 'Recorded revenue' : 'Recorded pay'} on
              {impact.count === 1 ? 'it' : 'them'} moves by
              <strong class:up={impact.deltaTotal > 0} class:down={impact.deltaTotal < 0}>
                {impact.deltaTotal > 0 ? '+' : ''}{money(impact.deltaTotal)}
              </strong>
              in total.
            </p>
            <p class="impact-why">
              {#if impact.kind === 'contractorOwnerPct'}
                This split isn’t stored on any job, so all of them recalculate — there is no
                way to change it and leave the past alone.
              {:else}
                {#if impact.reasons['bad-snapshot']}
                  {impact.reasons['bad-snapshot']} were stamped at 100% by the old app; the app
                  already ignores that stamp and works the pay out live, so they follow this rate.
                {/if}
                {#if impact.reasons['no-snapshot']}
                  {impact.reasons['no-snapshot']} never had their pay stamped at completion, so
                  they read the live rate.
                {/if}
              {/if}
            </p>

            <button class="impact-toggle" type="button" onclick={() => listOpen = !listOpen}>
              {listOpen ? 'Hide' : 'Show'} the {impact.count === 1 ? 'job' : 'jobs'}
              <Icon name={listOpen ? 'chevron-up' : 'chevron-down'} size={11} />
            </button>

            {#if listOpen}
              <ul class="impact-list">
                {#each impact.rows.slice(0, VISIBLE_ROWS) as r (r.id ?? r.date + r.total)}
                  <li class="ir">
                    <span class="ir-who">
                      <span class="ir-client">{nameFor(r.clientId)}</span>
                      <span class="ir-meta">{r.date || 'no date'} · {money(r.total)} job{r.who ? ` · ${r.who}` : ''}</span>
                      <span class="ir-why">{PAY_BASIS_LABEL[r.reason] || 'Reads the live rate'}</span>
                    </span>
                    <span class="ir-move">
                      <span class="ir-from">{money(r.from)}</span>
                      <span class="ir-arrow" aria-hidden="true">→</span>
                      <span class="ir-to" class:up={r.delta > 0} class:down={r.delta < 0}>{money(r.to)}</span>
                    </span>
                  </li>
                {/each}
              </ul>
              {#if impact.count > VISIBLE_ROWS}
                <p class="impact-more">+ {impact.count - VISIBLE_ROWS} more, same effect.</p>
              {/if}
            {/if}
          </div>
        {:else if pending?.ok && !pending.unchanged && dataReady}
          <p class="edit-safe">
            <span class="dot dot-green" aria-hidden="true"></span>
            No finished job moves. This applies to work from here on.
          </p>
        {/if}

        <!-- ── Actions ── -->
        <div class="edit-actions">
          {#if row.isOverridden && !resetMode}
            <button class="link" type="button" disabled={!canSave} onclick={() => armReset(row)}>
              Reset to default
            </button>
          {:else if resetMode}
            <span class="reset-flag">
              Resetting to {formatSettingValue(row, row.default)}
              <button class="link" type="button" onclick={() => { resetMode = false; confirming = false; draft = toInputValue(row, row.value); }}>keep mine</button>
            </span>
          {/if}
          <span class="spacer"></span>

          {#if confirming}
            <span class="cf">
              <span class="cf-label">
                Recalculate {impact?.count} past job{impact?.count === 1 ? '' : 's'}?
              </span>
              <button class="cf-go" type="button" onclick={commit} disabled={saving}>
                {saving ? 'Saving…' : 'Apply'}
              </button>
              <button class="cf-no" type="button" onclick={() => confirming = false} disabled={saving}>Cancel</button>
            </span>
          {:else}
            <Button variant="ghost" size="sm" onclick={closeEditor}>
              {#snippet children()}Cancel{/snippet}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={!canSave || !pending?.ok || pending?.unchanged}
              onclick={commit}
            >
              {#snippet children()}{impact ? `Review ${impact.count} affected` : (resetMode ? 'Reset' : 'Save')}{/snippet}
            </Button>
          {/if}
        </div>
      </div>
    {/if}
  </li>
{/snippet}

<style>
  /* CARBON: open hairline-ruled sections on the canvas. Cards only for the two
     things that are genuinely objects — a refusal notice and an impact report. */
  .pay {
    display: flex;
    flex-direction: column;
    gap: var(--s-5);
    min-width: 0;
  }

  /* ── Notices — the only chrome that outranks the content ── */
  .notice {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    padding: var(--s-4);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-xl);
    background: var(--panel-fill);
  }
  .notice-stop { border-color: color-mix(in srgb, var(--red) 32%, transparent); }
  .notice-body { min-width: 0; display: flex; flex-direction: column; gap: 7px; }
  .notice-title { margin: 0; font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .notice-text { margin: 0; font-size: var(--t-label); font-weight: 500; line-height: 1.6; color: var(--ink-2); max-width: 68ch; }
  .notice-text.dim { color: var(--ink-3); }

  /* Legacy-vs-live rate drift. Three-zone row: who | what | old → live. */
  .drift-list { list-style: none; margin: var(--s-3) 0 var(--s-2); padding: 0; }
  .drift-row {
    display: grid;
    grid-template-columns: minmax(0, auto) minmax(0, 1fr) auto;
    align-items: baseline;
    gap: var(--s-3);
    padding: 7px 0;
    border-top: 1px solid var(--line);
  }
  .drift-row:first-child { border-top: none; }
  .drift-who {
    font-weight: 600; color: var(--ink-0);
    text-transform: capitalize; white-space: nowrap;
  }
  .drift-kind {
    font-size: var(--t-sm); color: var(--ink-3);
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .drift-vals { display: inline-flex; align-items: baseline; gap: 7px; white-space: nowrap; }
  .drift-old { color: var(--ink-3); text-decoration: line-through; }
  .drift-arrow { color: var(--ink-4); }
  .drift-live { font-weight: 600; color: var(--ink-0); }
  @media (max-width: 720px) {
    .drift-row { grid-template-columns: minmax(0, 1fr) auto; row-gap: 2px; }
    .drift-kind { grid-column: 1; grid-row: 2; }
    .drift-vals { grid-column: 2; grid-row: 1 / span 2; align-self: center; }
  }
  .notice-code {
    margin: 0;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--bg-0);
    font-family: var(--font-mono);
    font-size: var(--t-label);
    line-height: 1.6;
    color: var(--ink-1);
    overflow-x: auto;
    white-space: pre;
  }

  /* ── Sections ── */
  .sec { display: flex; flex-direction: column; gap: var(--s-3); min-width: 0; }
  .sec + .sec { padding-top: var(--s-4); border-top: 1px solid var(--line); }
  .sec-head { display: flex; flex-direction: column; gap: 3px; }
  .sec-title { margin: 0; font-size: var(--t-sm); font-weight: 600; letter-spacing: 0; color: var(--ink-0); }
  .sec-help { margin: 0; font-size: var(--t-label); font-weight: 500; color: var(--ink-3); }
  .sub-head {
    margin: var(--s-2) 0 0;
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-2);
  }

  .lead { margin: 0; font-size: var(--t-sm); font-weight: 500; line-height: 1.65; color: var(--ink-2); max-width: 72ch; }
  .freeze { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 5px; }
  .freeze li {
    display: flex; align-items: flex-start; gap: 8px;
    font-size: var(--t-label); font-weight: 500; line-height: 1.55; color: var(--ink-3);
  }
  .freeze em { font-style: normal; color: var(--ink-1); font-weight: 600; }

  .sec-warn {
    margin: 0;
    display: flex; align-items: flex-start; gap: 8px;
    font-size: var(--t-label); font-weight: 500; line-height: 1.55;
    color: var(--ink-2);
    max-width: 72ch;
  }
  .sec-warn strong { font-weight: 600; color: var(--ink-1); }
  .sec-warn-hard { color: var(--ink-1); }

  /* ── Dots — the only place colour is spent ── */
  .dot { width: 6px; height: 6px; border-radius: 50%; flex: none; margin-top: 6px; }
  .dot-red    { background: var(--red); }
  .dot-amber  { background: var(--amber); }
  .dot-green  { background: var(--green); }
  .dot-cobalt { background: var(--cwc-cobalt); }

  /* ── Rate rows ── */
  .rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .row + .row { border-top: 1px solid var(--line); }
  .row.open { background: rgba(255, 255, 255, 0.02); }

  .row-main {
    appearance: none;
    width: 100%;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--s-3);
    background: transparent;
    border: none;
    border-radius: var(--r-md);
    padding: 11px 8px 11px 2px;
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  .row-main:hover { background: rgba(255, 255, 255, 0.03); }
  .row-main:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }

  .row-id { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .row-name {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tag {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--t-label); font-weight: 500; color: var(--ink-3);
    min-width: 0;
  }
  .tag .dot { margin-top: 0; }
  .tag-amber  { color: var(--ink-2); }
  .tag-red    { color: var(--ink-2); }
  .tag-cobalt { color: var(--ink-3); }

  .row-val { display: inline-flex; align-items: center; gap: 8px; flex: none; }
  .val {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .chev { color: var(--ink-3); display: inline-flex; }

  /* ── Editor — the open workspace steps its hairline up; no cobalt rail ── */
  .edit {
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    margin: 0 0 var(--s-3) 2px;
    padding: var(--s-3) var(--s-4);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    background: rgba(255, 255, 255, 0.02);
  }
  .edit-help { margin: 0; font-size: var(--t-label); font-weight: 500; line-height: 1.55; color: var(--ink-3); max-width: 64ch; }

  .edit-field { display: flex; flex-direction: column; gap: 5px; }
  .edit-label { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); }
  .edit-input { display: inline-flex; align-items: center; gap: 8px; }
  .edit-input input {
    appearance: none;
    width: 132px;
    background: var(--bg-0);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-md);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    padding: 9px 11px;
    outline: none;
    transition: border-color var(--d-fast) var(--ease-out), box-shadow var(--d-fast) var(--ease-out);
  }
  .edit-input input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-fill); }
  .edit-input input:disabled { opacity: 0.5; cursor: not-allowed; }
  .edit-unit { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); }
  .edit-meta { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); font-variant-numeric: tabular-nums; }

  .edit-error, .edit-note, .edit-safe {
    margin: 0;
    display: flex; align-items: flex-start; gap: 8px;
    font-size: var(--t-label); font-weight: 500; line-height: 1.55;
    color: var(--ink-2);
  }
  .edit-note { color: var(--ink-3); }

  /* ── Impact — a real card, because it is a real object ── */
  .impact {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: var(--s-3);
    border: 1px solid color-mix(in srgb, var(--amber) 28%, transparent);
    border-radius: var(--r-xl);
    background: var(--panel-fill);
  }
  .impact.total { border-color: color-mix(in srgb, var(--red) 34%, transparent); }
  .impact-head { display: flex; align-items: flex-start; gap: 8px; }
  .impact-title { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); line-height: 1.45; }
  .impact-sum, .impact-why {
    margin: 0;
    font-size: var(--t-label); font-weight: 500; line-height: 1.6; color: var(--ink-2);
  }
  .impact-why { color: var(--ink-3); }
  .impact-sum strong { font-weight: 600; color: var(--ink-0); font-variant-numeric: tabular-nums; }
  .impact-sum strong.up { color: var(--ink-1); }
  .impact-sum strong.down { color: var(--ink-0); font-weight: 600; }

  .impact-toggle {
    appearance: none;
    align-self: flex-start;
    display: inline-flex; align-items: center; gap: 5px;
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit; font-size: var(--t-label); font-weight: 500;
    padding: 6px 11px;
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .impact-toggle:hover { color: var(--ink-0); border-color: var(--line-2); }

  .impact-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .ir {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--s-3);
    align-items: center;
    padding: 8px 0;
  }
  .ir + .ir { border-top: 1px solid var(--line); }
  .ir-who { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .ir-client {
    font-size: var(--t-label); font-weight: 600; color: var(--ink-1);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .ir-meta, .ir-why {
    font-size: var(--t-xs); font-weight: 500; color: var(--ink-3);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .ir-move {
    display: inline-flex; align-items: baseline; gap: 6px; flex: none;
    font-size: var(--t-label); font-weight: 600;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .ir-from { color: var(--ink-3); text-decoration: line-through; }
  .ir-arrow { color: var(--ink-3); font-weight: 500; }
  .ir-to { color: var(--ink-0); }
  .ir-to.up { color: var(--ink-1); }
  .ir-to.down { color: var(--ink-0); font-weight: 600; }
  .impact-more { margin: 0; font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }

  /* ── Actions ── */
  .edit-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .spacer { flex: 1; }
  .link {
    appearance: none;
    background: transparent; border: none; padding: 0;
    font: inherit; font-size: var(--t-label); font-weight: 500;
    color: var(--ink-3);
    cursor: pointer;
    text-decoration: underline;
    text-underline-offset: 3px;
    text-decoration-color: var(--line-2);
  }
  .link:hover:not(:disabled) { color: var(--ink-0); }
  .link:disabled { opacity: 0.45; cursor: not-allowed; }
  .reset-flag {
    display: inline-flex; align-items: center; gap: 8px;
    font-size: var(--t-label); font-weight: 500; color: var(--ink-2);
  }

  /* Inline confirm — the app's established two-step for anything irreversible. */
  .cf {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 3px 4px 3px 10px;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    flex-wrap: wrap;
  }
  .cf-label { font-size: var(--t-label); font-weight: 500; color: var(--ink-2); }
  .cf-go, .cf-no {
    appearance: none;
    border: 1px solid var(--line);
    border-radius: var(--r-sm);
    background: transparent;
    font: inherit; font-size: var(--t-label); font-weight: 600;
    padding: 5px 11px;
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .cf-go { color: var(--amber); border-color: color-mix(in srgb, var(--amber) 38%, transparent); }
  .cf-go:hover:not(:disabled) { background: color-mix(in srgb, var(--amber) 12%, transparent); }
  .cf-no { color: var(--ink-2); }
  .cf-no:hover:not(:disabled) { color: var(--ink-0); border-color: var(--line-2); }
  .cf-go:disabled, .cf-no:disabled { opacity: 0.45; cursor: not-allowed; }

  /* ── Change log ── */
  .log { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .log-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    gap: var(--s-3);
    align-items: baseline;
    padding: 8px 0;
    font-size: var(--t-label);
    font-weight: 500;
  }
  .log-row + .log-row { border-top: 1px solid var(--line); }
  .log-what { color: var(--ink-1); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .log-move {
    display: inline-flex; align-items: baseline; gap: 5px;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .log-from { color: var(--ink-3); text-decoration: line-through; }
  .log-arrow { color: var(--ink-3); }
  .log-when { color: var(--ink-3); white-space: nowrap; }

  /* ── Mobile: 375px, every control a real target ── */
  @media (max-width: 720px) {
    .row-main { min-height: 44px; padding: 12px 6px 12px 2px; }
    .edit-input input { min-height: 44px; flex: 1; width: auto; }
    .edit-input { width: 100%; }
    .impact-toggle { min-height: 44px; }
    .cf { width: 100%; justify-content: flex-end; }
    .cf-go, .cf-no { min-height: 40px; padding: 8px 14px; }
    .link { min-height: 44px; display: inline-flex; align-items: center; }
    .ir { grid-template-columns: minmax(0, 1fr); gap: 4px; }
    .ir-move { justify-content: flex-start; }
    .log-row { grid-template-columns: minmax(0, 1fr); gap: 3px; }
    .log-when { grid-row: 3; }
  }
</style>
