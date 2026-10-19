<script>
  // A referred request, on the lead: who sent them, what the friend was
  // promised, and — once the friend's first job is done — the thank-you:
  // one tap books the referrer's credit (it comes off their next bill) and
  // writes the text. lib/referrals.js holds the rules.
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import { store, updateLead, updateClient } from './store.svelte.js';
  import { sendSMS, handoffSentence } from './comms.svelte.js';
  import { reachOf } from './consent.js';
  import { businessName } from './business.js';
  import { greetClient, relativeDay, dayInSentence } from './format.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed, sendFailed } from './firestore.js';
  import { referralConfig, pendingThanks, thanksText, creditOf } from './referrals.js';

  /** @type {{ lead: any, onclient?: (id: any) => void }} */
  let { lead, onclient = null } = $props();

  const by = $derived(lead?.referredBy || null);
  const referrer = $derived(by ? (store.clients || []).find((c) => String(c.id) === String(by.clientId)) || null : null);
  const cfg = $derived(referralConfig(store.settings || {}));
  const due = $derived(by ? pendingThanks([lead], store.clients, store.jobs).length > 0 : false);
  const firstName = $derived(String(referrer?.name || by?.name || '').trim().split(/\s+/)[0] || 'them');
  let busy = $state('');
  let reply = $state(/** @type {{ body: string, phone: string, sent: string } | null} */ (null));

  async function thank() {
    if (!referrer || busy) return;
    busy = 'thank';
    try {
      const at = new Date().toISOString();
      await updateLead(lead.id, { referralThankedAt: at, referralReward: cfg.reward });
      if (cfg.reward > 0) await updateClient(referrer.id, { referralCredit: creditOf(referrer) + cfg.reward });
      toast.success(cfg.reward > 0 ? `$${cfg.reward} thank-you on ${firstName}'s record — it comes off their next bill` : `Marked thanked`);
      reply = { body: thanksText({ name: greetClient(referrer), friend: lead.name, reward: cfg.reward, business: businessName() }), phone: referrer.phone || '', sent: '' };
    } catch (e) {
      toast.error(actionFailed('record the thank-you', e));
    } finally {
      busy = '';
    }
  }
  const reach = $derived(reply ? reachOf({ record: referrer, phone: reply.phone, clients: store.clients || [], leads: store.leads || [] }) : null);
  async function sendReply() {
    if (!reply || busy) return;
    busy = 'text';
    try {
      const res = await sendSMS({ toPhone: reply.phone, body: reply.body, clientId: referrer?.id ?? null, handoff: true });
      reply = { ...reply, sent: res?.handedOff || 'sent' };
      if (res?.handedOff) toast.info(handoffSentence(res, reply.phone));
      else toast.success('Texted ' + firstName);
    } catch (e) { toast.error(sendFailed(e)); }
    finally { busy = ''; }
  }
</script>

{#if by}
  <section class="rb" aria-label="Referral">
    <p class="rb-line">
      <Icon name="star" size={13} />
      <span>Referred by
        {#if referrer && onclient}<button type="button" class="rb-who" onclick={() => onclient(referrer.id)}>{referrer.name}</button>{:else}<b>{by.name || 'a customer'}</b>{/if}{by.friendReward ? ` · promised $${by.friendReward} off their first visit` : ''}</span>
    </p>
    {#if lead.referralThankedAt}
      <p class="rb-sub"><Icon name="check" size={12} /> Thanked {dayInSentence(lead.referralThankedAt)}{lead.referralReward ? ` · $${lead.referralReward} off ${firstName}'s next bill` : ''}</p>
      {#if reply && !reply.sent}
        <p class="rb-text">{reply.body}</p>
        <div class="rb-acts">
          {#if reach && reach.sendable && !reach.blocked}
            <Button size="sm" onclick={sendReply} loading={busy === 'text'}>
              {#snippet icon()}<Icon name="messages" size={12} />{/snippet}
              {#snippet children()}Text {firstName}{/snippet}
            </Button>
          {/if}
          <Button size="sm" variant="ghost" onclick={() => (reply = null)}>{#snippet children()}Not now{/snippet}</Button>
        </div>
      {/if}
    {:else if due}
      <p class="rb-sub"><i class="dot"></i>{lead.name ? String(lead.name).split(/\s+/)[0] + "'s" : 'Their'} first job is done — time to thank {firstName}.</p>
      <div class="rb-acts">
        <Button size="sm" onclick={thank} loading={busy === 'thank'} disabled={!referrer}>
          {#snippet children()}Thank {firstName}{cfg.reward > 0 ? ` · $${cfg.reward} off their next bill` : ''}{/snippet}
        </Button>
      </div>
    {:else}
      <p class="rb-sub">Once their first job is done, you'll be reminded to thank {firstName}.</p>
    {/if}
  </section>
{/if}

<style>
  .rb { display: flex; flex-direction: column; gap: 8px; padding: var(--s-3); margin: 0 0 var(--s-3); border: 1px solid var(--line-2); border-radius: var(--r-md); background: var(--bg-1); }
  .rb-line { margin: 0; display: flex; gap: 8px; align-items: baseline; font-size: var(--t-sm); color: var(--ink-1); }
  .rb-line b { color: var(--ink-0); font-weight: 600; }
  .rb-who { appearance: none; background: none; border: 0; padding: 0; font: inherit; font-weight: 600; color: var(--cwc-cobalt-2); cursor: pointer; }
  .rb-sub { margin: 0; font-size: var(--t-sm); color: var(--ink-2); display: flex; gap: 8px; align-items: baseline; }
  .rb-text { margin: 0; font-size: var(--t-sm); color: var(--ink-2); line-height: 1.5; }
  .rb-acts { display: flex; gap: 8px; flex-wrap: wrap; }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--amber); flex: none; transform: translateY(-1px); }
</style>
