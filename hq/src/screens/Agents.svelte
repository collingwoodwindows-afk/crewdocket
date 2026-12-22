<script>
  // HQ itself: is the Mac up, is the agent listening, how HQ should behave
  // (quiet hours, a crew's day, the API backup cap, rehearsal), and a record
  // of everything it did.
  import Icon from '../lib/Icon.svelte';
  import { hq, refreshStatus, saveSettings } from '../lib/hq.svelte.js';
  import { pushStatus, turnOn, turnOff, testPush } from '../lib/push.js';
  let alerts = $state('');      // on | off | blocked | unsupported | install
  let alertBusy = $state(false);
  let alertMsg = $state('');
  $effect(() => { pushStatus().then((s) => (alerts = s)).catch(() => (alerts = 'unsupported')); });
  async function toggleAlerts(on) {
    alertBusy = true; alertMsg = '';
    try {
      if (on) { await turnOn(hq.uid); await testPush(hq.uid); alertMsg = 'Test alert sent. It should land in a few seconds.'; }
      else await turnOff(hq.uid);
    } catch (e) { alertMsg = e.message === 'blocked' ? 'Alerts are blocked for HQ. Turn them on in iPhone Settings, Notifications, HQ.' : e.message === 'nokey' ? 'The Mac hasn’t set up alerts yet. Make sure it’s on, then try again.' : 'Couldn’t turn alerts on. Try again.'; }
    alerts = await pushStatus().catch(() => alerts); alertBusy = false;
  }
  import { macState, agentState, timeOfDay, shortDate, isoDay, cleanTitle, money } from '../lib/logic.js';

  const mac = $derived(macState(hq.status, hq.now));
  const agent = $derived(agentState(hq.agent, hq.now));
  const dev = $derived(hq.status?.devices?.find((d) => d.heartbeats) || hq.status?.devices?.[0] || null);
  const today = $derived(hq.status?.today || { conversations: 0, deals: 0 });
  const s = $derived(hq.settings || {});
  let checking = $state(false);
  async function check() { checking = true; await refreshStatus(); checking = false; }

  let saved = $state('');
  let err = $state('');
  async function set(key, value) {
    err = '';
    try { await saveSettings({ [key]: value }); saved = key; setTimeout(() => { if (saved === key) saved = ''; }, 1600); }
    catch { err = 'Couldn’t save that. Check your signal.'; }
  }
  const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : d);

  // Everything HQ did in the last three days, newest first.
  const SHOW = { done: ['Done', 'done'], failed: ['Failed', 'stuck'], skipped: ['Skipped', ''], replaced: ['Replaced', ''], running: ['Working', 'working'], approved: ['Going', 'working'] };
  const activity = $derived(hq.approvals.filter((c) => SHOW[c.status]).sort((a, b) => (b.doneAt || b.decidedAt || b.createdAt) - (a.doneAt || a.decidedAt || a.createdAt)).slice(0, 60));
  let showAll = $state(location.hash.includes('activity'));
  const when = (ms) => (isoDay(ms) === hq.today ? timeOfDay(ms) : `${shortDate(isoDay(ms))} ${timeOfDay(ms)}`);
</script>

<div class="screen">
  <a class="back" href="#/today"><Icon name="arrow" size={16} />Today</a>
  <header class="hd"><div><p>Status and settings</p><h1>HQ</h1></div></header>

  <div class="box mac">
    <div class="top">
      <span class="ic ic-{mac.tone}"><Icon name="laptop" size={22} /></span>
      <div class="t"><b>{dev?.label || 'Your Mac'}</b><small>{hq.loaded.status ? mac.long : 'Checking…'}</small></div>
    </div>
    {#if mac.tone === 'warn'}<p class="warn" role="status"><Icon name="alert" size={16} />{mac.short}</p>{/if}
    <button class="btn" type="button" onclick={check} disabled={checking}>{checking ? 'Checking…' : 'Check now'}</button>
  </div>

  <section class="sec">
    <div class="sec-h"><h2>Running</h2></div>
    <div class="list">
      <div class="row">
        <b class="nm">{#if agent.busy}<span class="live"></span>{/if}HQ agent</b>
        <span class="tag tag-{agent.tone === 'ok' ? 'working' : 'stuck'}"><Icon name={agent.tone === 'ok' ? 'spark' : 'alert'} size={12} />{agent.tone === 'ok' ? (agent.busy ? 'Working' : 'Ready') : agent.tone === 'off' ? 'Off' : agent.limited ? 'Out of usage' : 'Needs you'}</span>
        <small>{agent.busy ? agent.short : agent.long}</small>
        <small class="mono r">{hq.agent?.beat ? timeOfDay(hq.agent.beat) : ''}</small>
      </div>
      <div class="row">
        <b class="nm">{#if mac.tone === 'ok'}<span class="live"></span>{/if}Booking listener</b>
        {#if mac.tone === 'ok'}<span class="tag tag-working"><Icon name="spark" size={12} />{hq.status?.live ? 'Live' : 'Test mode'}</span>
        {:else}<span class="tag tag-stuck"><Icon name="alert" size={12} />Stopped</span>{/if}
        <small>Read {today.conversations} {today.conversations === 1 ? 'conversation' : 'conversations'} today, found {today.deals} {today.deals === 1 ? 'deal' : 'deals'}</small>
        <small class="mono r">{dev?.lastSeen ? timeOfDay(dev.lastSeen) : ''}</small>
      </div>
      <div class="row">
        <b>Thinking</b>
        <span class="tag">{hq.agent?.limited ? 'API backup' : 'Subscription'}</span>
        <small>Your Claude subscription first. Client replies use the API only when it’s out{hq.agent?.api?.month ? `; this month ${money(hq.agent.api.usd, true)} of ${money(num(s.apiCapUsd, 10))}` : ''}.</small>
      </div>
    </div>
  </section>

  <section class="sec">
    <div class="sec-h"><h2>Settings</h2>{#if saved}<span class="ok">Saved</span>{/if}</div>
    <div class="list set">
      <label class="srow">
        <span><b>Quiet hours</b><small>Texts you approve at night wait and go out in the morning.</small></span>
        <input type="checkbox" role="switch" checked={s.quietHours !== false} onchange={(e) => set('quietHours', e.currentTarget.checked)} />
      </label>
      {#if s.quietHours !== false}
        <div class="srow two">
          <label>From<input type="time" value={s.quietStart || '20:30'} onchange={(e) => set('quietStart', e.currentTarget.value)} /></label>
          <label>Until<input type="time" value={s.quietEnd || '08:00'} onchange={(e) => set('quietEnd', e.currentTarget.value)} /></label>
        </div>
      {/if}
      <label class="srow">
        <span><b>Phone alerts</b><small>{alerts === 'install' ? 'Add HQ to your Home Screen first: Share, then Add to Home Screen. Then turn this on from there.' : alerts === 'blocked' ? 'Blocked. Turn them on in iPhone Settings, Notifications, HQ.' : alerts === 'unsupported' ? 'This browser can’t show alerts.' : 'One alert when new cards come in. None during quiet hours.'}</small>{#if alertMsg}<small class="ok">{alertMsg}</small>{/if}</span>
        <input type="checkbox" role="switch" checked={alerts === 'on'} disabled={alertBusy || !['on', 'off'].includes(alerts)} onchange={(e) => toggleAlerts(e.currentTarget.checked)} />
      </label>
      <label class="srow">
        <span><b>A crew’s day</b><small>Plan and HQ warn when a day goes over this.</small></span>
        <span class="money">$<input type="number" inputmode="numeric" min="100" step="50" value={num(s.dayCap, 1200)} onchange={(e) => set('dayCap', Number(e.currentTarget.value) || 1200)} /></span>
      </label>
      <label class="srow">
        <span><b>API backup cap</b><small>Most HQ may spend on the API in a month, when your subscription is out.</small></span>
        <span class="money">$<input type="number" inputmode="numeric" min="0" step="5" value={num(s.apiCapUsd, 10)} onchange={(e) => set('apiCapUsd', Math.max(0, Number(e.currentTarget.value) || 0))} /></span>
      </label>
      <label class="srow">
        <span><b>Rehearsal mode</b><small>{s.rehearsal ? 'On: HQ works on a practice copy and every text goes to your own phone.' : 'Off: HQ works on your real CrewDocket and texts your clients.'}</small></span>
        <input type="checkbox" role="switch" checked={!!s.rehearsal} onchange={(e) => set('rehearsal', e.currentTarget.checked)} />
      </label>
    </div>
    {#if err}<p class="err" role="alert">{err}</p>{/if}
  </section>

  <section class="sec">
    <div class="sec-h"><h2>Activity</h2><span>Last 3 days</span></div>
    {#if activity.length === 0}
      <div class="list"><p class="empty">Nothing yet.</p></div>
    {:else}
      <div class="list">
        {#each (showAll ? activity : activity.slice(0, 8)) as c (c.id)}
          <div class="row">
            <b class:dim={c.status === 'skipped' || c.status === 'replaced'}>{cleanTitle(c.title)}{c.org === 'hq-rehearsal' ? ' · practice' : ''}</b>
            <span class="tag {SHOW[c.status][1] ? 'tag-' + SHOW[c.status][1] : ''}">{SHOW[c.status][0]}</span>
            <small class:bad={c.status === 'failed'}>{c.status === 'failed' ? c.error : c.result || (c.text?.body ? `“${c.text.body.slice(0, 90)}${c.text.body.length > 90 ? '…' : ''}”` : c.why || '')}</small>
            <small class="mono r">{when(c.doneAt || c.decidedAt || c.createdAt)}</small>
          </div>
        {/each}
      </div>
      {#if !showAll && activity.length > 8}<button class="btn btn-plain" type="button" onclick={() => (showAll = true)}>Show all {activity.length}</button>{/if}
    {/if}
  </section>
</div>

<style>
  .back { display: inline-flex; align-items: center; gap: 4px; align-self: flex-start; margin: -8px 0 -12px; color: var(--bay); font-size: 15px; font-weight: 600; min-height: 36px; }
  .back :global(svg) { transform: rotate(180deg); }
  .mac { padding: var(--space-4); display: flex; flex-direction: column; gap: var(--space-3); }
  .top { display: flex; align-items: center; gap: 12px; }
  .ic { flex: none; width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; }
  .ic-ok { background: var(--agent-soft); color: var(--agent); }
  .ic-warn { background: var(--buzz-soft); color: var(--buzz); }
  .ic-off { background: var(--surface-raised); color: var(--ink-muted); }
  .t { display: flex; flex-direction: column; min-width: 0; }
  .t b { font-size: 17px; line-height: 22px; font-weight: 600; }
  .t small { font-size: 13px; line-height: 18px; color: var(--ink-muted); }
  .warn { margin: 0; display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-radius: var(--radius-md); background: var(--buzz-soft); color: var(--buzz); font-size: 13px; line-height: 18px; font-weight: 600; }
  .nm { display: flex; align-items: center; gap: 8px; }
  .r { text-align: right; }
  .row > :nth-child(2) { justify-self: end; align-self: start; }
  .dim { color: var(--ink-muted); font-weight: 500; }
  .bad { color: var(--danger) !important; }
  .ok { font-size: 13px; font-weight: 600; color: var(--bay); }
  .srow { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 12px 16px; border-bottom: 1px solid var(--line); min-height: var(--target); }
  .srow:last-child { border-bottom: 0; }
  .srow > span:first-child { display: flex; flex-direction: column; min-width: 0; }
  .srow b { font-weight: 600; }
  .srow small { font-size: 13px; line-height: 18px; color: var(--ink-muted); }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .two label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--ink-muted); }
  input[type='time'], .money input { min-height: 40px; border: 1px solid var(--line-strong); border-radius: var(--radius-sm); background: var(--surface); color: var(--ink); font: inherit; font-size: 16px; padding: 6px 10px; }
  .money { display: inline-flex; align-items: center; gap: 4px; color: var(--ink-muted); font-weight: 600; }
  .money input { width: 92px; text-align: right; }
  input[role='switch'] { appearance: none; flex: none; width: 50px; height: 30px; border-radius: 15px; background: var(--surface-raised); border: 1px solid var(--line-strong); position: relative; cursor: pointer; transition: background .15s; }
  input[role='switch']::after { content: ''; position: absolute; top: 3px; left: 3px; width: 22px; height: 22px; border-radius: 50%; background: var(--ink-muted); transition: transform .15s, background .15s; }
  input[role='switch']:checked { background: var(--bay); border-color: var(--bay); }
  input[role='switch']:checked::after { transform: translateX(20px); background: var(--on-bay); }
  .err { margin: 0; color: var(--danger); font-size: 13px; }
</style>
