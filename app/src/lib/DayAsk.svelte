<script>
  // "Priya asked for Tuesday instead" — on the job sheet, answered in one tap,
  // then the reply text one more. lib/dayAsk.js holds the rules.
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import { store, updateJob } from './store.svelte.js';
  import { sendSMS, handoffSentence } from './comms.svelte.js';
  import { reachOf } from './consent.js';
  import { businessName } from './business.js';
  import { relativeDay, dayInSentence, fmtTime, greetClient, todayISO } from './format.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed, sendFailed } from './firestore.js';
  import { askPending, acceptPatch, askReply } from './dayAsk.js';

  /** @type {{ job: any, client?: any }} */
  let { job, client = null } = $props();

  const ask = $derived(askPending(job) ? job.changeAsk : null);
  let busy = $state('');
  let reply = $state(/** @type {{ body: string, phone: string, sent: string } | null} */ (null));

  const who = $derived(client?.name || job?.clientName || 'They');
  const day = (iso) => relativeDay(iso) || iso;
  const phone = $derived(client?.phone || job?.phone || '');
  const reach = $derived(reachOf({ record: client, phone, clients: store.clients || [], leads: store.leads || [] }));

  async function answer(yes) {
    if (!ask || busy) return;
    busy = yes ? 'yes' : 'no';
    const from = String(job.date || '').slice(0, 10);
    const to = ask.date;
    try {
      await updateJob(job.id, yes ? acceptPatch(job, new Date().toISOString()) : { changeAsk: null });
      toast.success(yes ? `Moved to ${day(to)} — confirmed, they picked it` : `Kept ${day(from)}`);
      reply = {
        body: askReply({ yes, name: greetClient(client, job.clientName), from, to, time: job.time, business: businessName(), today: todayISO() }),
        phone,
        sent: ''
      };
    } catch (e) {
      toast.error(actionFailed(yes ? 'move the job' : 'answer that', e));
    } finally {
      busy = '';
    }
  }

  async function sendReply() {
    if (!reply || busy) return;
    busy = 'text';
    try {
      const res = await sendSMS({ toPhone: reply.phone, body: reply.body, clientId: job.clientId ?? null, jobId: job.id, handoff: true });
      reply = { ...reply, sent: res?.handedOff || 'sent' };
      if (res?.handedOff) toast.info(handoffSentence(res, reply.phone));
      else toast.success('Texted ' + who);
    } catch (e) {
      toast.error(sendFailed(e));
    } finally {
      busy = '';
    }
  }
</script>

{#if ask}
  <section class="da" aria-label="Asked for another day">
    <p class="da-line">
      <i class="dot" aria-hidden="true"></i>
      <span><b>{who}</b> asked to move this to <b>{day(ask.date)}</b>{job.time ? ` at ${fmtTime(job.time)}` : ''} — from their page{ask.at ? `, ${dayInSentence(ask.at)}` : ''}.</span>
    </p>
    {#if ask.note}<p class="da-note">“{ask.note}”</p>{/if}
    <div class="da-acts">
      <Button size="sm" onclick={() => answer(true)} loading={busy === 'yes'} disabled={!!busy}>
        {#snippet children()}Move it to {day(ask.date)}{/snippet}
      </Button>
      <Button size="sm" variant="ghost" onclick={() => answer(false)} loading={busy === 'no'} disabled={!!busy}>
        {#snippet children()}Keep {day(String(job.date).slice(0, 10))}{/snippet}
      </Button>
    </div>
  </section>
{:else if reply && !reply.sent}
  <section class="da" aria-label="Tell them">
    <p class="da-line"><span>Tell {who}:</span></p>
    <p class="da-note">{reply.body}</p>
    <div class="da-acts">
      {#if reach.sendable && !reach.blocked}
        <Button size="sm" onclick={sendReply} loading={busy === 'text'}>
          {#snippet icon()}<Icon name="messages" size={12} />{/snippet}
          {#snippet children()}Text {who}{/snippet}
        </Button>
      {:else if phone}
        <a class="da-call" href="tel:{phone}"><Icon name="phone" size={12} /> Call instead</a>
      {/if}
      <Button size="sm" variant="ghost" onclick={() => (reply = null)}>
        {#snippet children()}Not now{/snippet}
      </Button>
    </div>
  </section>
{/if}

<style>
  .da { display: flex; flex-direction: column; gap: 8px; padding: var(--s-3); margin: 0 0 var(--s-3); border: 1px solid var(--line-2); border-radius: var(--r-md); background: var(--bg-1); }
  .da-line { margin: 0; display: flex; gap: 8px; align-items: baseline; font-size: var(--t-sm); color: var(--ink-1); line-height: 1.5; }
  .da-line b { color: var(--ink-0); font-weight: 600; }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--amber); flex: none; transform: translateY(-1px); }
  .da-note { margin: 0; font-size: var(--t-sm); color: var(--ink-2); line-height: 1.5; }
  .da-acts { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .da-call { display: inline-flex; align-items: center; gap: 6px; font-size: var(--t-sm); color: var(--cwc-cobalt-2); }
</style>
