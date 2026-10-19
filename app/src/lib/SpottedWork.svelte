<script>
  // "Spotted more work here?" on a job — anyone on the job can note it; the
  // office turns it into a quote in one tap (lib/spotted.js).
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import { store, updateJob, createQuote, viewerName, canManage } from './store.svelte.js';
  import { openQuote } from './drills.svelte.js';
  import { livePriceBook } from './catalog.js';
  import { newDocumentTax } from './pay.js';
  import { invoiceTotals, relativeDay, dayInSentence } from './format.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import { spottedNote, quoteFromSpotted } from './spotted.js';

  /** @type {{ job: any, client?: any }} */
  let { job, client = null } = $props();

  const office = $derived(canManage());
  const spotted = $derived(job?.spotted && job.spotted.text ? job.spotted : null);
  let writing = $state(false);
  let text = $state('');
  let busy = $state('');
  const newKey = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : 'k' + Date.now() + Math.random());

  async function save() {
    const note = spottedNote(text, viewerName(), new Date().toISOString());
    if (!note || busy) return;
    busy = 'save';
    try {
      await updateJob(job.id, { spotted: note });
      writing = false; text = '';
      toast.success(office ? 'Noted on the job' : 'Sent to the office — thanks');
    } catch (e) { toast.error(actionFailed('save that', e)); }
    finally { busy = ''; }
  }

  async function quoteIt() {
    if (!spotted || busy) return;
    busy = 'quote';
    try {
      const { items, fields } = quoteFromSpotted(job, client, livePriceBook(), newKey);
      const tax = newDocumentTax();
      const sub = Math.round(items.reduce((s, i) => s + (Number(i.amount) || 0), 0) * 100) / 100;
      const t = invoiceTotals(sub, tax.includeHst, tax.hstRate);
      const num = await createQuote({ ...tax, ...fields, items, subtotal: sub, hst: t.hst, grand: t.grand, balance: t.grand });
      await updateJob(job.id, { spotted: { ...spotted, quoteNum: num } });
      openQuote(num);
    } catch (e) { toast.error(actionFailed('start that quote', e)); }
    finally { busy = ''; }
  }
  async function setAside() {
    if (!spotted || busy) return;
    try { await updateJob(job.id, { spotted: { ...spotted, dismissed: true } }); }
    catch (e) { toast.error(actionFailed('set that aside', e)); }
  }
</script>

{#if spotted}
  <section class="sw" aria-label="Spotted work">
    <p class="sw-line"><Icon name="eye" size={13} /><span><b>Spotted:</b> {spotted.text}</span></p>
    <p class="sw-by">{spotted.by ? spotted.by + ', ' : ''}{dayInSentence(spotted.at)}{spotted.quoteNum != null ? ` · quoted (#${spotted.quoteNum})` : spotted.dismissed ? ' · set aside' : ''}</p>
    {#if office && spotted.quoteNum == null && !spotted.dismissed}
      <div class="sw-acts">
        <Button size="sm" onclick={quoteIt} loading={busy === 'quote'}>
          {#snippet children()}Quote it{/snippet}
        </Button>
        <Button size="sm" variant="ghost" onclick={setAside}>{#snippet children()}Not now{/snippet}</Button>
      </div>
    {:else if office && spotted.quoteNum != null}
      <button type="button" class="sw-link" onclick={() => openQuote(spotted.quoteNum)}>Open quote #{spotted.quoteNum}</button>
    {/if}
  </section>
{:else if writing}
  <section class="sw" aria-label="Spotted work">
    <label class="sw-label" for="sw-text">What did you see that needs doing?</label>
    <textarea id="sw-text" class="sw-text" rows="2" maxlength="280" bind:value={text} placeholder="e.g. Gutters overflowing at the back, deck could use a wash"></textarea>
    <div class="sw-acts">
      <Button size="sm" onclick={save} loading={busy === 'save'} disabled={text.trim().length < 3}>{#snippet children()}{office ? 'Save' : 'Send to the office'}{/snippet}</Button>
      <Button size="sm" variant="ghost" onclick={() => { writing = false; text = ''; }}>{#snippet children()}Cancel{/snippet}</Button>
    </div>
  </section>
{:else}
  <button type="button" class="sw-open" onclick={() => (writing = true)}><Icon name="eye" size={13} /> Spotted more work here?</button>
{/if}

<style>
  .sw { display: flex; flex-direction: column; gap: 8px; padding: var(--s-3); margin: 0 0 var(--s-3); border: 1px solid var(--line-2); border-radius: var(--r-md); background: var(--bg-1); }
  .sw-line { margin: 0; display: flex; gap: 8px; align-items: baseline; font-size: var(--t-sm); color: var(--ink-1); line-height: 1.5; }
  .sw-line b { color: var(--ink-0); font-weight: 600; }
  .sw-by { margin: 0; font-size: var(--t-xs); color: var(--ink-3); }
  .sw-acts { display: flex; gap: 8px; flex-wrap: wrap; }
  .sw-link { appearance: none; background: none; border: 0; padding: 0; font: inherit; font-size: var(--t-sm); color: var(--cwc-cobalt-2); cursor: pointer; align-self: flex-start; }
  .sw-label { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .sw-text { width: 100%; box-sizing: border-box; resize: vertical; font: inherit; font-size: 16px; line-height: 1.45; color: var(--ink-0); background: var(--bg-0); border: 1px solid var(--line-2); border-radius: var(--r-sm); padding: 8px 10px; }
  .sw-text:focus { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  .sw-open { appearance: none; background: none; border: 0; padding: 6px 0; margin: 0 0 var(--s-3); font: inherit; font-size: var(--t-sm); color: var(--ink-2); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; min-height: 36px; }
  .sw-open:hover { color: var(--ink-0); }
</style>
