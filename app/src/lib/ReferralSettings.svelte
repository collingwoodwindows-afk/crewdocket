<script>
  // Settings → Referrals. On: every customer's page carries their own "send a
  // friend" link to the request form; a request through it arrives tagged
  // with who sent it; once the friend's first job is done the office is
  // nudged to thank them, and the thank-you comes off their next bill.
  // lib/referrals.js (app) and functions/lib/referrals.js (server) hold the rules.
  import { store, isAdminView } from './store.svelte.js';
  import { saveSettings } from './settings.svelte.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import { referralConfig } from './referrals.js';

  const cfg = $derived(referralConfig(store.settings || {}));
  const canEdit = $derived(isAdminView());
  const hasForm = $derived(!!store.settings?.leadForm?.id);
  let busy = $state(false);
  let rewardDraft = $state('');
  let friendDraft = $state('');
  $effect(() => { rewardDraft = String(cfg.reward || ''); });
  $effect(() => { friendDraft = String(cfg.friendReward || ''); });

  async function save(writes, msg) {
    if (busy || !canEdit) return;
    busy = true;
    try {
      await saveSettings(writes, { reason: 'Referrals' });
      if (msg) toast.success(msg);
    } catch (e) { toast.error(actionFailed('save that', e)); }
    finally { busy = false; }
  }
  function toggle(on) {
    const writes = [{ path: 'referrals.on', value: on, label: 'Referral program' }];
    // A sensible thank-you to start from; the owner changes it below.
    if (on && !cfg.reward) writes.push({ path: 'referrals.reward', value: 20, label: 'Referral thank-you' });
    save(writes, on ? 'Referrals on — every customer page now has a "send a friend" link' : 'Referrals off');
  }
  function saveAmount(path, draft, current, label) {
    const n = draft === '' ? 0 : Math.round(Number(draft));
    if (!Number.isFinite(n) || n < 0 || n > 500) { toast.info('A whole-dollar amount from 0 to 500.'); return false; }
    if (n !== current) save([{ path, value: n, label }]);
    return true;
  }
</script>

<div class="rf">
  <label class="rf-switch">
    <input type="checkbox" checked={cfg.on} disabled={!canEdit || busy} onchange={(e) => toggle(e.currentTarget.checked)} />
    <span><b>Run a referral program</b>
      <small>Each customer's page gets their own link to your request form. Requests that come through it show who sent them, and once the friend's first job is done you're reminded to say thanks.</small>
    </span>
  </label>

  {#if cfg.on}
    {#if !hasForm}
      <p class="rf-warn"><i class="dot"></i>Turn on your request form (Leads → Request form) — the friend's link opens it.</p>
    {/if}
    <div class="rf-row">
      <label class="rf-label" for="rf-reward">The customer who sends a friend gets</label>
      <div class="rf-amt">
        <span>$</span>
        <input id="rf-reward" class="rf-in" type="text" inputmode="numeric" autocomplete="off" disabled={!canEdit || busy}
          bind:value={rewardDraft} onblur={() => { if (!saveAmount('referrals.reward', rewardDraft, cfg.reward, 'Referral thank-you')) rewardDraft = String(cfg.reward || ''); }} />
        <span class="rf-hint">off their next visit, once the friend's first job is done</span>
      </div>
    </div>
    <div class="rf-row">
      <label class="rf-label" for="rf-friend">The friend gets (optional)</label>
      <div class="rf-amt">
        <span>$</span>
        <input id="rf-friend" class="rf-in" type="text" inputmode="numeric" autocomplete="off" placeholder="0" disabled={!canEdit || busy}
          bind:value={friendDraft} onblur={() => { if (!saveAmount('referrals.friendReward', friendDraft, cfg.friendReward, 'Referral · friend\'s discount')) friendDraft = String(cfg.friendReward || ''); }} />
        <span class="rf-hint">off their first visit — shown on the form when they open the link</span>
      </div>
    </div>
  {/if}
</div>

<style>
  .rf { display: flex; flex-direction: column; gap: var(--s-4); }
  .rf-switch { display: flex; gap: 12px; align-items: flex-start; cursor: pointer; }
  .rf-switch input { width: 20px; height: 20px; margin-top: 2px; accent-color: var(--accent-solid); flex-shrink: 0; }
  .rf-switch span { display: grid; gap: 3px; }
  .rf-switch b { font-size: var(--t-sm); color: var(--ink-0); font-weight: 600; }
  .rf-switch small { font-size: var(--t-xs); color: var(--ink-3); line-height: 1.5; max-width: 60ch; }
  .rf-row { display: grid; gap: 8px; }
  .rf-label { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  .rf-amt { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; color: var(--ink-2); }
  .rf-in { width: 80px; min-height: 40px; padding: 0 12px; font: inherit; font-size: 16px; border-radius: var(--r-md, 10px); border: 1px solid var(--line-2); background: var(--bg-3, rgba(255,255,255,0.03)); color: var(--ink-0); }
  .rf-hint { font-size: var(--t-xs); color: var(--ink-3); }
  .rf-warn { margin: 0; font-size: var(--t-sm); color: var(--ink-1); display: flex; gap: 8px; align-items: baseline; }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--amber); flex: none; transform: translateY(-1px); }
</style>
