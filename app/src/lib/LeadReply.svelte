<script>
  // The first reply to a new request, ready on the lead before the owner
  // opens it: the AI's draft where AI is on (lead.aiReply), else one written
  // from the request — their name, what they asked, the estimate they saw,
  // two days with room. Edit it, send it by text or email; sending stamps
  // the lead as contacted. lib/leadReply.js holds the rules.
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import { store, updateLead } from './store.svelte.js';
  import { sendSMS, handoffSentence } from './comms.svelte.js';
  import { reachOf } from './consent.js';
  import { businessName, ownerFirstName } from './business.js';
  import { todayISO } from './format.js';
  import { toast } from './toast.svelte.js';
  import { sendFailed, actionFailed } from './firestore.js';
  import { nextOpenDays, replyFor } from './leadReply.js';

  /** @type {{ lead: any }} */
  let { lead } = $props();

  const stage = $derived(String(lead?.status || 'new').toLowerCase());
  const show = $derived(!!lead && !lead.lastContacted && !lead._convertedTo && !['booked', 'won', 'lost'].includes(stage) && !!(lead.phone || lead.email));
  const draft = $derived(show ? replyFor({ lead, business: businessName(), owner: ownerFirstName(), days: nextOpenDays(store.jobs, store.settings, todayISO()), today: todayISO() }) : null);
  let text = $state('');
  let edited = $state(false);
  let busy = $state('');
  $effect(() => { if (draft && !edited) text = draft.text; });
  const reach = $derived(lead?.phone ? reachOf({ record: lead, kind: 'lead', clients: store.clients || [], leads: store.leads || [] }) : null);
  const canText = $derived(!!reach && reach.sendable && !reach.blocked);
  const first = $derived(String(lead?.name || '').trim().split(/\s+/)[0] || 'them');

  async function stamp() {
    try { await updateLead(lead.id, { lastContacted: new Date().toISOString(), ...(stage === 'new' ? { status: 'contacted' } : {}) }); }
    catch (e) { toast.error(actionFailed('mark them contacted', e)); }
  }
  async function sendText() {
    if (!canText || busy || !text.trim()) return;
    busy = 'text';
    try {
      const res = await sendSMS({ toPhone: lead.phone, body: text.trim(), leadId: lead.id, handoff: true });
      if (res?.handedOff) toast.info(handoffSentence(res, lead.phone));
      else toast.success('Texted ' + first);
      await stamp();
    } catch (e) { toast.error(sendFailed(e)); }
    finally { busy = ''; }
  }
  async function sendEmail() {
    if (!lead.email || !text.trim()) return;
    location.href = `mailto:${encodeURIComponent(lead.email)}?subject=${encodeURIComponent('Your request — ' + (businessName() || 'us'))}&body=${encodeURIComponent(text.trim())}`;
    await stamp();
  }
</script>

{#if show && draft}
  <section class="lr" aria-label="Your first reply">
    <div class="lr-head">
      <span class="lr-title"><Icon name={draft.source === 'ai' ? 'sparkle' : 'reply'} size={13} /> Your first reply is ready</span>
      <span class="lr-sub">Answering fast wins jobs.</span>
    </div>
    <textarea class="lr-text" rows="4" maxlength="600" bind:value={text} oninput={() => (edited = true)} aria-label="Reply to {first}"></textarea>
    <div class="lr-acts">
      {#if canText}
        <Button size="sm" onclick={sendText} loading={busy === 'text'} disabled={!text.trim()}>
          {#snippet icon()}<Icon name="messages" size={12} />{/snippet}
          {#snippet children()}Text {first}{/snippet}
        </Button>
      {/if}
      {#if lead.email}
        <Button size="sm" variant={canText ? 'ghost' : 'primary'} onclick={sendEmail} disabled={!text.trim()}>
          {#snippet icon()}<Icon name="mail" size={12} />{/snippet}
          {#snippet children()}Email{/snippet}
        </Button>
      {/if}
      {#if reach && reach.blocked}<span class="lr-note">They've opted out of texts — email or call.</span>{/if}
    </div>
  </section>
{/if}

<style>
  .lr { display: flex; flex-direction: column; gap: 8px; padding: var(--s-3); margin: 0 0 var(--s-3); border: 1px solid var(--line-2); border-radius: var(--r-md); background: var(--bg-1); }
  .lr-head { display: flex; flex-direction: column; gap: 2px; }
  .lr-title { display: inline-flex; align-items: center; gap: 6px; font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .lr-sub { font-size: var(--t-xs); color: var(--ink-3); }
  .lr-text {
    width: 100%; box-sizing: border-box; resize: vertical; min-height: 84px; font: inherit; font-size: 16px; line-height: 1.45;
    color: var(--ink-0); background: var(--bg-0); border: 1px solid var(--line-2); border-radius: var(--r-sm); padding: 8px 10px;
  }
  .lr-text:focus { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  .lr-acts { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .lr-note { font-size: var(--t-xs); color: var(--ink-2); }
</style>
