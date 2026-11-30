<script>
  // The business's own texting number: see it, or get one.
  //
  // Getting one is three taps: an area code (filled in from the business's
  // own phone), a list of numbers free in it, and "Use this number". The
  // server buys it into the business's own Twilio account
  // (functions/texting-fns.js textingClaimNumber) and writes
  // settings.texting, which is what turns in-app texting on everywhere.
  import Icon from './Icon.svelte';
  import { areaCode as bizAreaCode } from './business.js';
  import Button from './Button.svelte';
  import { store } from './store.svelte.js';
  import { callFunction } from './firestore.js';
  import { formatPhone } from './format.js';
  import { toast } from './toast.svelte.js';
  import { DEMO } from './demo.js';
  import { textingDoor, checkTextingDoor } from './textingDoor.svelte.js';

  const texting = $derived(store.settings?.texting || null);
  const number = $derived(typeof texting?.number === 'string' ? texting.number : '');
  const paused = $derived(texting?.status === 'suspended');
  const isOwner = $derived(store.currentUser?.role === 'owner');

  function areaFrom(raw) {
    const d = String(raw || '').replace(/\D/g, '');
    const ten = d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
    return ten.length === 10 ? ten.slice(0, 3) : '';
  }
  let areaCode = $state('');
  $effect(() => { if (!areaCode) areaCode = areaFrom(store.settings?.business?.phone); });

  let busy = $state('');           // '' | 'search' | 'claim' | 'ask'
  let options = $state(null);      // [{ number, locality, region }] once searched
  let nearby = $state(false);
  let picked = $state('');
  let closed = $state('');         // why numbers cannot be had right now
  checkTextingDoor();
  // Closed before anyone types: the server said so up front.
  const shut = $derived(textingDoor.known && !textingDoor.open);

  const REASONS = {
    'not-open': "Business numbers aren't open yet. Until they are, every Text button sends from your phone.",
    'not-configured': "Business numbers aren't open yet. Until they are, every Text button sends from your phone.",
    'number-taken': 'Someone just took that number. Pick another.',
    'has-number': 'This business already has a number.',
    'search-failed': "Couldn't look up numbers just now. Try again in a moment."
  };
  const reasonOf = (e) => {
    const m = String(e?.message || '');
    const key = Object.keys(REASONS).find((k) => m.includes(k)) || e?.details?.reason;
    return REASONS[key] || "That didn't work. Try again in a moment.";
  };

  async function search() {
    if (busy) return;
    const ac = String(areaCode || '').replace(/\D/g, '').slice(0, 3);
    busy = 'search'; picked = ''; closed = '';
    try {
      if (DEMO) {
        await new Promise((r) => setTimeout(r, 300));
        options = [1, 2, 3].map((i) => ({ number: `+1${ac || '705'}555010${i}`, locality: 'Riverbend', region: 'ON' }));
        nearby = false;
      } else {
        const res = await callFunction('textingNumbersAvailable', { areaCode: ac });
        options = res?.numbers || [];
        nearby = !!res?.nearby;
      }
    } catch (e) {
      const why = reasonOf(e);
      if (/aren't open/.test(why)) closed = why; else toast.error(why);
      options = null;
    } finally {
      busy = '';
    }
  }

  // The door is shut for this business: the owner can ask for a number, and
  // the CrewDocket team opens it from the platform console.
  async function ask() {
    if (busy) return;
    busy = 'ask';
    try {
      if (!DEMO) await callFunction('textingNumbersAvailable', { request: true, areaCode: String(areaCode || '').replace(/\D/g, '').slice(0, 3) });
      textingDoor.requested = true;
      toast.success("Asked. We'll set up your number and let you know.");
    } catch (e) {
      toast.error(reasonOf(e));
    } finally {
      busy = '';
    }
  }

  async function claim() {
    if (busy || !picked) return;
    busy = 'claim';
    try {
      if (DEMO) {
        await new Promise((r) => setTimeout(r, 400));
        toast.info('The demo cannot buy a number.');
      } else {
        const res = await callFunction('textingClaimNumber', { number: picked });
        toast.success(`${formatPhone(res?.number || picked)} is your business number`);
        options = null; picked = '';
      }
    } catch (e) {
      toast.error(reasonOf(e));
      if (/took that number/.test(reasonOf(e))) search();
    } finally {
      busy = '';
    }
  }
</script>

<div class="tn">
  {#if number}
    <div class="tn-have">
      <span class="tn-num num">{formatPhone(number)}</span>
      <span class="tn-state" class:paused><span class="tn-dot"></span>{paused ? 'Paused' : 'Active'}</span>
    </div>
    {#if paused}
      <p class="tn-line">
        Texting from this number is paused, so every Text button sends from your phone for now.
        Replies still come in. Write to <a href="mailto:crewdocket@gmail.com">crewdocket@gmail.com</a> to turn it back on.
      </p>
    {:else}
      <p class="tn-line">
        Texts from the app go out from this number, and replies come back to Messages for
        the whole office. Put it on your truck, your website and your invoices.
      </p>
    {/if}
  {:else if !isOwner}
    <p class="tn-line">The owner can get the business its own texting number here.</p>
  {:else}
    <p class="tn-line">
      A number customers text your business at. Replies land in Messages for everyone in the
      office, reminders go out on time, and you can text a list at once. Until you have one,
      every Text button sends from your phone.
    </p>
    {#if closed || shut}
      {#if textingDoor.requested}
        <p class="tn-closed"><Icon name="check" size={13} /> You've asked for a number. We'll set it up and let you know — until then, every Text button sends from your phone.</p>
      {:else}
        <p class="tn-closed"><Icon name="clock" size={13} /> Business numbers are being opened a few businesses at a time. Ask for yours and we'll set it up.</p>
        <form class="tn-search" onsubmit={(e) => { e.preventDefault(); ask(); }}>
          <label class="tn-label" for="tn-area-ask">Area code</label>
          <input id="tn-area-ask" class="tn-in num" type="text" inputmode="numeric" maxlength="3" autocomplete="off"
            enterkeyhint="send" placeholder={bizAreaCode() || 'e.g. 416'} bind:value={areaCode} />
          <Button variant="secondary" loading={busy === 'ask'} onclick={ask}>
            {#snippet children()}Ask for a number{/snippet}
          </Button>
        </form>
      {/if}
    {:else if textingDoor.known}
      <form class="tn-search" onsubmit={(e) => { e.preventDefault(); search(); }}>
        <label class="tn-label" for="tn-area">Area code</label>
        <input id="tn-area" class="tn-in num" type="text" inputmode="numeric" maxlength="3" autocomplete="off"
          enterkeyhint="search" placeholder={bizAreaCode() || 'e.g. 416'} bind:value={areaCode} />
        <Button variant="secondary" loading={busy === 'search'} onclick={search}>
          {#snippet children()}Show numbers{/snippet}
        </Button>
      </form>
      {#if options}
        {#if options.length === 0}
          <p class="tn-line">No numbers free right now. Try a nearby area code.</p>
        {:else}
          {#if nearby}<p class="tn-line">Nothing free in {areaCode} — these are the closest available.</p>{/if}
          <div class="tn-list" role="radiogroup" aria-label="Numbers you can have">
            {#each options as o (o.number)}
              <button type="button" class="tn-opt" role="radio" aria-checked={picked === o.number}
                class:on={picked === o.number} onclick={() => (picked = o.number)}>
                <span class="num">{formatPhone(o.number)}</span>
                {#if o.locality}<span class="tn-where">{o.locality}{o.region ? ', ' + o.region : ''}</span>{/if}
              </button>
            {/each}
          </div>
          <div class="tn-go">
            <Button disabled={!picked} loading={busy === 'claim'} onclick={claim}>
              {#snippet children()}{picked ? `Use ${formatPhone(picked)}` : 'Pick a number'}{/snippet}
            </Button>
          </div>
        {/if}
      {/if}
    {/if}
  {/if}
</div>

<style>
  .tn { display: flex; flex-direction: column; gap: var(--s-3); }
  .tn-have { display: flex; align-items: baseline; gap: var(--s-3); flex-wrap: wrap; }
  .tn-num { font-size: var(--t-xl, 22px); font-weight: 700; color: var(--ink-0); }
  .tn-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--green, #22c55e); }
  .tn-state.paused .tn-dot { background: var(--amber); }
  .tn-line a { color: inherit; }
  .tn-state { display: inline-flex; align-items: center; gap: 6px; font-size: var(--t-xs); color: var(--ink-2); }
  .tn-line { margin: 0; max-width: 62ch; font-size: var(--t-sm); line-height: 1.6; color: var(--ink-2); }
  .tn-closed { margin: 0; display: flex; align-items: center; gap: 8px; font-size: var(--t-sm); color: var(--ink-2); }
  .tn-search { display: flex; align-items: center; gap: var(--s-2); flex-wrap: wrap; }
  .tn-label { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  .tn-in {
    appearance: none; width: 80px; min-height: 38px; padding: 9px 12px;
    background: var(--bg-3); border: 1px solid var(--panel-line, var(--line)); border-radius: var(--r-md);
    color: var(--ink-0); font: inherit; font-size: var(--t-sm); font-weight: 500;
  }
  .tn-in:focus { outline: none; border-color: var(--cobalt); }
  .tn-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 8px; }
  .tn-opt {
    display: flex; flex-direction: column; align-items: flex-start; gap: 2px;
    padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-md);
    background: transparent; color: var(--ink-1); font: inherit; text-align: left; cursor: pointer;
  }
  .tn-opt.on { border-color: var(--cobalt); box-shadow: 0 0 0 1px var(--cobalt); }
  .tn-opt .num { font-size: var(--t-sm); font-weight: 600; }
  .tn-where { font-size: var(--t-xs); color: var(--ink-3); }
  .tn-go { align-self: flex-start; }
</style>
