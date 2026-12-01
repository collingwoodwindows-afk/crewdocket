<script>
  // ─── TELL CREWDOCKET ─────────────────────────────────────────────────
  // The zero-typing page: one bar pinned at the bottom (type, talk, or paste a
  // screenshot), one-tap prompts above it, and every change the AI wants to
  // make shown as a card with one Confirm button. Nothing is written until the
  // owner taps Confirm (lib/ai.svelte.js turns write tools into previews).
  //
  // Same engine as the assistant panel (aiChat + lib/aiTools.js); this page is
  // the big, obvious door to it, linked from the home screen.
  import { onMount, tick } from 'svelte';
  import { ai } from '../lib/ai.svelte.js';
  import { canManage, store } from '../lib/store.svelte.js';
  import { sidekick, watchInbox, runItem, dismissItem, loadPhones, savePhones, toE164 } from '../lib/sidekick.svelte.js';
  import { formatPhone } from '../lib/format.js';
  import { navigate } from '../lib/router.svelte.js';
  import { toast } from '../lib/toast.svelte.js';

  let text = $state('');
  let images = $state([]);            // [{ dataUrl }]
  let listening = $state(false);
  let configured = $state(null);
  let stream;
  let fileInput;
  let pendingPrompt = '';             // prompt to send with the next picked photo
  let recog = null;
  let phoneDraft = $state('');
  let phoneOpen = $state(false);
  let phoneBusy = $state(false);
  const isOwner = $derived(['owner', 'admin'].includes(store.currentUser?.role));
  const bizNumber = $derived(typeof store.settings?.texting?.number === 'string' ? store.settings.texting.number : '');
  const KIND = { done: 'Mark done', spent: 'Expense', photo: 'Screenshot', ask: 'Text' };
  const ICON = {
    cam: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z"/><circle cx="12" cy="13" r="3"/>',
    rain: '<path d="M20 16.6A5 5 0 0 0 18 7h-1.3A8 8 0 1 0 4 15.3"/><path d="M8 19v2M8 13v2M16 19v2M16 13v2M12 21v2M12 15v2"/>',
    cash: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
    list: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01"/>',
    receipt: '<path d="M4 2v20l3-2 3 2 2-2 2 2 3-2 3 2V2l-3 2-3-2-2 2-2-2-3 2z"/><path d="M8 8h8M8 12h8M8 16h5"/>',
    quote: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/>'
  };

  async function savePhone() {
    if (!toE164(phoneDraft)) { toast.error('Enter a 10-digit cell number.'); return; }
    phoneBusy = true;
    try { await savePhones([...(sidekick.phones || []), phoneDraft]); phoneDraft = ''; phoneOpen = false; toast.success('Saved — text your business number from that phone'); }
    catch { toast.error('Couldn’t save that number. Try again.'); }
    finally { phoneBusy = false; }
  }
  async function removePhone(p) {
    try { await savePhones((sidekick.phones || []).filter((x) => x !== p)); } catch { toast.error('Couldn’t remove it. Try again.'); }
  }
  async function runQueued(item) {
    try { await runItem(item); } catch { toast.error('Couldn’t open that text. Try again.'); }
    scrollEnd();
  }

  const SpeechRec = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;

  const CHIPS = [
    { icon: 'cam', hint: 'Pull out who, what and when', label: 'Paste a text screenshot', photo: 'This is a screenshot of a customer message. Make or find the client, price the work from my price book with the right tax, and book it. Show me each step to confirm.' },
    { icon: 'rain', hint: 'Shift outdoor jobs off wet days', label: 'Move a rain day', say: 'Check the forecast this week. For any day with rain on outdoor jobs, move those jobs to the next clear day and draft a short text to each customer. Show me the moves to confirm.' },
    { icon: 'cash', hint: 'Friendly e-Transfer reminders', label: 'Chase unpaid invoices', say: 'Who owes me money? For anything over 7 days, draft a friendly e-transfer reminder text for each one to confirm.' },
    { icon: 'list', hint: 'Stops, times and who’s on', label: 'Who’s on tomorrow?', say: 'What’s on tomorrow? List each stop with time, address, the work and who’s on it.' },
    { icon: 'receipt', hint: 'Split out HST or GST', label: 'Log a receipt', photo: 'This is a receipt. Log it as an expense with the HST or GST split out. Show me to confirm.' },
    { icon: 'quote', hint: 'Nudge the ones that went quiet', label: 'Quotes gone quiet', say: 'Which quotes have had no answer for 3 days or more? Draft a short friendly follow-up text for each to confirm.' }
  ];

  async function scrollEnd() { await tick(); stream?.scrollTo({ top: stream.scrollHeight, behavior: 'smooth' }); }

  async function send(msg = text) {
    const t = String(msg || '').trim();
    if ((!t && !images.length) || ai.busy) return;
    const imgs = images.map((i) => i.dataUrl);
    text = ''; images = [];
    scrollEnd();
    await ai.send(t, imgs);
    scrollEnd();
  }

  function chip(c) {
    if (c.photo) { pendingPrompt = c.photo; fileInput?.click(); return; }
    send(c.say);
  }

  async function addFiles(files) {
    for (const f of files || []) {
      if (!/^image\//.test(f.type) || images.length >= 4) continue;
      try { const { shrinkImage } = await import('../lib/shrinkImage.js'); const s = await shrinkImage(f); images.push({ dataUrl: s.dataUrl }); }
      catch { toast.error('That photo couldn’t be read — try a screenshot or a JPEG.'); }
    }
  }

  async function onPick(e) {
    await addFiles(e.currentTarget.files);
    e.currentTarget.value = '';
    if (pendingPrompt && images.length) { const p = pendingPrompt; pendingPrompt = ''; send(p); }
  }

  function onPaste(e) {
    const files = [...(e.clipboardData?.items || [])].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); addFiles(files); }
  }

  function toggleMic() {
    if (!SpeechRec) { toast.info('Your browser can’t take voice here — use the mic on your keyboard instead.'); return; }
    if (listening) { recog?.stop(); return; }
    recog = new SpeechRec();
    recog.lang = 'en-CA';
    recog.interimResults = true;
    recog.continuous = false;
    const before = text ? text.trim() + ' ' : '';
    recog.onresult = (ev) => { text = before + [...ev.results].map((r) => r[0].transcript).join(' '); };
    recog.onend = () => { listening = false; };
    recog.onerror = () => { listening = false; };
    listening = true;
    recog.start();
  }

  function onKey(e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  }

  async function confirm(id) {
    const out = await ai.confirmAction(id);
    if (out?.message) toast.success(out.message);
    scrollEnd();
  }

  const textOf = (m) => (m.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const imgsOf = (m) => (m.content || []).filter((b) => b.type === 'image').length;

  onMount(() => {
    if (!canManage()) { navigate('/'); return; }
    ai.probe().then((on) => { configured = on; });
    const stopInbox = watchInbox();
    if (['owner', 'admin'].includes(store.currentUser?.role)) loadPhones();
    scrollEnd();
    return () => { recog?.stop(); stopInbox(); };
  });

  // The composer's send button owns the bottom-right corner here, so the
  // quick-add FAB steps aside (QuickAddFab reads body.tell-open).
  onMount(() => {
    document.body.classList.add('tell-open');
    return () => document.body.classList.remove('tell-open');
  });
</script>

<svelte:window onpaste={onPaste} />

<div class="tell">
  <header class="tell-head">
    <h1>Tell CrewDocket what to do</h1>
    <p>Type it, say it, or paste a screenshot. Nothing changes until you tap <b>Confirm</b>.</p>
    {#if ai.messages.length}<button class="tell-reset" type="button" onclick={() => ai.reset()}>Start over</button>{/if}
  </header>

  {#if configured === false}
    <p class="tell-off" role="status"><span class="tell-off-dot" aria-hidden="true"></span>The assistant switches on once CrewDocket’s AI key is added. Everything below will work then.</p>
  {/if}

  {#if sidekick.items.length}
    <section class="queue" aria-label="From your texts">
      <h2 class="queue-h">From your texts</h2>
      {#each sidekick.items as it (it.id)}
        <div class="q">
          <span class="q-k">{KIND[it.kind] || 'Text'}{it.mediaUrls?.length ? ' · with photo' : ''}</span>
          <p class="q-t">{it.text || 'Screenshot'}</p>
          <div class="card-acts">
            <button class="card-go" type="button" disabled={!!sidekick.running || ai.busy || configured === false} onclick={() => runQueued(it)}>{sidekick.running === it.id ? 'Reading…' : 'Line it up'}</button>
            <button class="card-no" type="button" onclick={() => dismissItem(it)}>Dismiss</button>
          </div>
        </div>
      {/each}
    </section>
  {/if}

  <div class="tell-stream" bind:this={stream} aria-live="polite">
    {#if !ai.messages.length}
      <div class="tell-empty">
        <div class="grid" role="group" aria-label="Start with one tap">
          {#each CHIPS as c (c.label)}
            <button type="button" class="tile" onclick={() => chip(c)} disabled={ai.busy}>
              <span class="tile-i" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">{@html ICON[c.icon]}</svg></span>
              <span class="tile-l">{c.label}</span>
              <span class="tile-h">{c.hint}</span>
            </button>
          {/each}
        </div>
        <p class="tell-eg">Or just say it: <q>Book Dave Miller for gutters Tuesday at 10am for $220</q> · <q>Move tomorrow’s jobs to Friday</q> · <q>Mark Smith done</q></p>
        {#if isOwner && sidekick.phones}
          <div class="truck">
            <h2 class="truck-h"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>Text it from the truck</h2>
            {#if bizNumber}
              <p class="truck-p">From your own cell, text {formatPhone(bizNumber)}: <b>today</b>, <b>tomorrow</b>, <b>done Smith</b>, <b>spent $45 gas</b>, or a screenshot. Reads come straight back; changes wait here for your tap.</p>
            {:else}
              <p class="truck-p">Once your business has a texting number (Settings → Texting), you can text it commands from your own cell.</p>
            {/if}
            {#each sidekick.phones as ph (ph)}
              <p class="truck-ph">{formatPhone(ph)} <button type="button" class="linkish" onclick={() => removePhone(ph)}>Remove</button></p>
            {/each}
            {#if phoneOpen}
              <div class="truck-add">
                <input type="tel" inputmode="tel" autocomplete="tel" bind:value={phoneDraft} placeholder="Your cell number" aria-label="Your cell number" />
                <button class="card-go" type="button" disabled={phoneBusy} onclick={savePhone}>Save</button>
              </div>
            {:else if sidekick.phones.length < 3}
              <button type="button" class="card-no" onclick={() => (phoneOpen = true)}>{sidekick.phones.length ? 'Add another cell' : 'Add my cell number'}</button>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
    {#each ai.messages as m, i (i)}
      {#if m.role === 'user'}
        <div class="msg me">{#if imgsOf(m)}<span class="msg-img"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg> {imgsOf(m)} photo{imgsOf(m) === 1 ? '' : 's'}</span>{/if}{textOf(m)}</div>
      {:else if textOf(m)}
        <div class="msg ai" class:done={m.confirmedAction} class:cancelled={m.cancelled}>{textOf(m)}</div>
      {/if}
    {/each}
    {#each ai.pendingPreviews as p (p.id)}
      <div class="card">
        <span class="card-k"><span class="card-dot" aria-hidden="true"></span>Ready when you are</span>
        <p class="card-s">{p.summary}</p>
        <div class="card-acts">
          <button class="card-go" type="button" onclick={() => confirm(p.id)}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg> Confirm &amp; do it</button>
          <button class="card-no" type="button" onclick={() => ai.cancelPreview(p.id)}>Cancel</button>
        </div>
      </div>
    {/each}
    {#if ai.busy}<div class="msg ai thinking" aria-label="Working on it"><span></span><span></span><span></span></div>{/if}
    {#if ai.error}<div class="msg ai err" role="alert">{ai.error} <button type="button" onclick={() => ai.clearError()}>OK</button></div>{/if}
  </div>

  <div class="tell-bar">
    {#if ai.messages.length}
    <div class="chips" role="group" aria-label="Quick prompts">
      {#each CHIPS as c (c.label)}
        <button type="button" class="chip" onclick={() => chip(c)} disabled={ai.busy}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{@html ICON[c.icon]}</svg>{c.label}</button>
      {/each}
    </div>
    {/if}
    {#if images.length}
      <div class="att">
        {#each images as im, k (k)}
          <span class="att-i"><img src={im.dataUrl} alt="Attached" /><button type="button" aria-label="Remove photo" onclick={() => images.splice(k, 1)}>×</button></span>
        {/each}
      </div>
    {/if}
    <div class="bar">
      <button class="ib" type="button" aria-label="Add a photo or screenshot" onclick={() => { pendingPrompt = ''; fileInput?.click(); }}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg></button>
      <textarea rows="1" bind:value={text} onkeydown={onKey} placeholder="Tell it what to do…" aria-label="Tell CrewDocket what to do"></textarea>
      <button class="ib" class:on={listening} type="button" aria-label={listening ? 'Stop listening' : 'Talk'} onclick={toggleMic}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1"/><line x1="12" y1="18" x2="12" y2="22"/></svg></button>
      <button class="send" type="button" aria-label="Send" onclick={() => send()} disabled={ai.busy || (!text.trim() && !images.length)}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg></button>
    </div>
    <input bind:this={fileInput} type="file" accept="image/*" multiple hidden onchange={onPick} />
  </div>
</div>

<style>
  .tell { display: flex; flex-direction: column; height: calc(100dvh - var(--shell-top, 64px) - var(--tabbar-h, 0px)); max-width: 820px; margin: 0 auto; padding: 0 var(--s-5); }
  .tell-head { position: relative; padding: var(--s-7) 0 var(--s-4); }
  .tell-head h1 { margin: 0; font-size: var(--t-2xl); font-weight: 600; color: var(--ink-0); letter-spacing: -0.025em; line-height: 1.15; text-wrap: balance; }
  .tell-head p { margin: 8px 0 0; color: var(--ink-3); font-size: var(--t-base); line-height: 1.5; }
  .tell-head p b { color: var(--ink-1); font-weight: 600; }
  .tell-reset { position: absolute; right: 0; top: var(--s-7); appearance: none; background: var(--fill-rest); border: 1px solid var(--line-2); color: var(--ink-2); border-radius: var(--r-md); min-height: 34px; padding: 0 12px; font: inherit; font-size: var(--t-sm); cursor: pointer; transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out); }
  .tell-reset:hover { background: var(--fill-hover); color: var(--ink-0); }
  .tell-off { display: flex; align-items: center; gap: 10px; margin: 0 0 var(--s-3); padding: 10px 14px; border: 1px solid color-mix(in srgb, var(--amber) 28%, transparent); background: color-mix(in srgb, var(--amber) 7%, transparent); border-radius: var(--r-lg); color: var(--ink-1); font-size: var(--t-sm); line-height: 1.5; }
  .tell-off-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--amber); box-shadow: 0 0 0 3px color-mix(in srgb, var(--amber) 18%, transparent); }

  .tell-stream { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; padding: var(--s-2) 0 var(--s-4); scrollbar-width: thin; }
  .tell-empty { display: grid; gap: var(--s-5); padding-top: var(--s-2); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
  .tile { display: grid; grid-template-columns: auto 1fr; grid-template-rows: auto auto; column-gap: 12px; row-gap: 2px; align-items: center; text-align: left; appearance: none; border: 1px solid var(--line-2); background: var(--bg-1); box-shadow: var(--panel-edge); color: var(--ink-0); border-radius: var(--r-xl); padding: 14px; font: inherit; cursor: pointer; transition: border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out); }
  .tile:hover:not(:disabled) { border-color: var(--line-3); background: var(--bg-2); }
  .tile:active:not(:disabled) { transform: translateY(1px); }
  .tile:disabled { opacity: .5; cursor: default; }
  .tile-i { grid-row: span 2; width: 36px; height: 36px; border-radius: var(--r-md); display: grid; place-items: center; background: var(--accent-fill); color: var(--accent-2); border: 1px solid var(--accent-edge); }
  .tile-l { font-size: var(--t-base); font-weight: 600; letter-spacing: -0.01em; }
  .tile-h { font-size: var(--t-sm); color: var(--ink-3); line-height: 1.4; }
  .tell-eg { margin: 0; color: var(--ink-3); font-size: var(--t-sm); line-height: 1.7; }
  .tell-eg q { color: var(--ink-1); quotes: '“' '”'; }

  .msg { max-width: 82%; padding: 10px 14px; border-radius: 16px; font-size: var(--t-base); line-height: 1.5; white-space: pre-wrap; animation: msg-in var(--d-norm) var(--ease-out); }
  .msg.me { align-self: flex-end; background: var(--accent-solid); color: var(--ink-0); border-bottom-right-radius: 6px; }
  .msg.ai { align-self: flex-start; background: var(--bg-2); color: var(--ink-1); border: 1px solid var(--line); border-bottom-left-radius: 6px; }
  .msg.done { border-color: color-mix(in srgb, var(--green) 45%, transparent); background: color-mix(in srgb, var(--green) 8%, var(--bg-2)); color: var(--ink-0); }
  .msg.cancelled { opacity: .55; }
  .msg.thinking { display: inline-flex; gap: 4px; align-items: center; padding: 14px 16px; }
  .msg.thinking span { width: 6px; height: 6px; border-radius: 50%; background: var(--ink-3); animation: dot 1.2s var(--ease-in-out) infinite; }
  .msg.thinking span:nth-child(2) { animation-delay: .15s; }
  .msg.thinking span:nth-child(3) { animation-delay: .3s; }
  .msg.err { border-color: color-mix(in srgb, var(--red) 40%, transparent); }
  .msg.err button { margin-left: 8px; background: none; border: 0; color: var(--ink-0); text-decoration: underline; text-underline-offset: 3px; cursor: pointer; font: inherit; }
  .msg-img { display: inline-flex; gap: 4px; align-items: center; opacity: .85; margin-right: 6px; }

  .card { align-self: stretch; border: 1px solid var(--line-2); border-radius: var(--r-2xl); padding: 18px; background: var(--bg-1); box-shadow: var(--shadow-3); animation: msg-in var(--d-slow) var(--ease-out); }
  .card-k { display: inline-flex; align-items: center; gap: 8px; font-size: var(--t-xs); text-transform: uppercase; letter-spacing: .08em; color: var(--ink-3); font-weight: 600; }
  .card-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--green); box-shadow: 0 0 0 3px color-mix(in srgb, var(--green) 20%, transparent); }
  .card-s { margin: 10px 0 16px; color: var(--ink-0); font-size: var(--t-md); line-height: 1.5; letter-spacing: -0.005em; }
  .card-acts { display: flex; gap: 8px; flex-wrap: wrap; }
  .card-go { display: inline-flex; gap: 8px; align-items: center; appearance: none; border: 0; border-radius: var(--r-md); background: var(--accent-solid); color: var(--ink-0); font: inherit; font-weight: 600; min-height: 44px; padding: 0 18px; cursor: pointer; box-shadow: 0 1px 0 rgba(15, 23, 42, 0.144) inset, 0 4px 14px -4px var(--accent-glow); transition: background var(--d-fast) var(--ease-out); }
  .card-go:hover { background: var(--accent-solid-hover); }
  .card-go:active { background: var(--accent-solid-press); }
  .card-no { appearance: none; background: var(--fill-rest); border: 1px solid var(--line-2); color: var(--ink-1); border-radius: var(--r-md); font: inherit; min-height: 44px; padding: 0 16px; cursor: pointer; transition: background var(--d-fast) var(--ease-out); }
  .card-no:hover { background: var(--fill-hover); color: var(--ink-0); }

  .tell-bar { padding: 10px 0 calc(14px + env(safe-area-inset-bottom)); background: linear-gradient(to bottom, transparent, var(--bg-0) 28%); }
  .chips { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 10px; scrollbar-width: none; mask-image: linear-gradient(to right, #000 92%, transparent); }
  .chips::-webkit-scrollbar { display: none; }
  .chip { flex: none; display: inline-flex; gap: 6px; align-items: center; appearance: none; border: 1px solid var(--line-2); background: var(--bg-1); color: var(--ink-1); border-radius: var(--r-pill); min-height: 34px; padding: 0 12px; font: inherit; font-size: var(--t-sm); cursor: pointer; white-space: nowrap; transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out); }
  .chip svg { color: var(--ink-3); }
  .chip:hover:not(:disabled) { background: var(--bg-2); color: var(--ink-0); }
  .chip:disabled { opacity: .5; }
  .att { display: flex; gap: 8px; padding-bottom: 10px; }
  .att-i { position: relative; }
  .att-i img { width: 56px; height: 56px; object-fit: cover; border-radius: var(--r-md); border: 1px solid var(--line-2); }
  .att-i button { position: absolute; top: -6px; right: -6px; width: 22px; height: 22px; border-radius: 50%; border: 0; background: var(--ink-0); color: var(--bg-0); cursor: pointer; line-height: 1; }
  .bar { display: flex; gap: 4px; align-items: flex-end; border: 1px solid var(--line-2); border-radius: var(--r-2xl); padding: 6px; background: var(--bg-2); box-shadow: var(--shadow-2); transition: border-color var(--d-fast) var(--ease-out), box-shadow var(--d-fast) var(--ease-out); }
  .bar:focus-within { border-color: var(--accent-edge); box-shadow: var(--shadow-2), 0 0 0 4px var(--accent-fill); }
  .bar textarea { flex: 1; resize: none; border: 0; background: transparent; color: var(--ink-0); font: inherit; font-size: 16px; line-height: 1.45; padding: 11px 6px; max-height: 160px; outline: none; field-sizing: content; }
  .bar textarea::placeholder { color: var(--ink-3); }
  .ib, .send { flex: none; width: 44px; height: 44px; border-radius: var(--r-lg); border: 0; display: grid; place-items: center; cursor: pointer; background: transparent; color: var(--ink-2); transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out), opacity var(--d-fast); }
  .ib:hover { background: var(--fill-hover); color: var(--ink-0); }
  .ib.on { color: var(--ink-0); background: var(--danger-solid); animation: pulse 1.4s var(--ease-in-out) infinite; }
  .send { background: var(--accent-solid); color: var(--ink-0); }
  .send:hover:not(:disabled) { background: var(--accent-solid-hover); }
  .send:disabled { opacity: .35; cursor: default; }
  .tile:focus-visible, .chip:focus-visible, .ib:focus-visible, .send:focus-visible, .card-go:focus-visible, .card-no:focus-visible, .tell-reset:focus-visible, .linkish:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

  .queue { display: grid; gap: 8px; padding: 4px 0 8px; }
  .queue-h { margin: 0; font-size: var(--t-xs); text-transform: uppercase; letter-spacing: .08em; color: var(--ink-3); font-weight: 600; }
  .q { border: 1px solid var(--line-2); border-radius: var(--r-xl); padding: 14px; background: var(--bg-1); }
  .q-k { font-size: var(--t-xs); color: var(--ink-3); text-transform: uppercase; letter-spacing: .06em; font-weight: 600; }
  .q-t { margin: 6px 0 12px; color: var(--ink-0); font-size: var(--t-base); line-height: 1.5; white-space: pre-wrap; }

  .truck { display: grid; gap: 10px; border: 1px solid var(--line); border-radius: var(--r-xl); padding: 18px; background: var(--fill-rest); }
  .truck-h { display: flex; align-items: center; gap: 8px; margin: 0; font-size: var(--t-base); font-weight: 600; color: var(--ink-0); letter-spacing: -0.01em; }
  .truck-h svg { color: var(--accent-2); }
  .truck-p { margin: 0; color: var(--ink-2); font-size: var(--t-sm); line-height: 1.55; }
  .truck-p b { color: var(--ink-0); font-weight: 600; }
  .truck-ph { margin: 0; color: var(--ink-1); font-size: var(--t-sm); font-variant-numeric: tabular-nums; }
  .truck-add { display: flex; gap: 8px; }
  .truck-add input { flex: 1; min-width: 0; min-height: 44px; border: 1px solid var(--line-2); border-radius: var(--r-md); background: var(--bg-2); color: var(--ink-0); font: inherit; font-size: 16px; padding: 0 12px; }
  .truck-add input:focus { outline: none; border-color: var(--accent-edge); box-shadow: 0 0 0 3px var(--accent-fill); }
  .linkish { appearance: none; background: none; border: 0; color: var(--ink-3); text-decoration: underline; text-underline-offset: 3px; font: inherit; font-size: var(--t-xs); cursor: pointer; margin-left: 6px; min-height: 32px; }
  .linkish:hover { color: var(--ink-1); }
  .truck .card-no { justify-self: start; }

  @keyframes msg-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
  @keyframes dot { 0%, 80%, 100% { opacity: .3; transform: translateY(0); } 40% { opacity: 1; transform: translateY(-3px); } }
  @keyframes pulse { 0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--danger-solid) 50%, transparent); } 50% { box-shadow: 0 0 0 6px transparent; } }
  @media (prefers-reduced-motion: reduce) { .msg, .card, .msg.thinking span, .ib.on { animation: none; } }
  @media (max-width: 640px) {
    .tell { height: auto; min-height: calc(100dvh - var(--shell-top, 64px) - var(--tabbar-h, 0px)); }
    .tell-stream { overflow: visible; }
    .tell-bar { position: sticky; bottom: 0; z-index: 2; padding-bottom: 12px; }
  }
  @media (max-width: 640px) { .tell { padding: 0 var(--s-4); } .tell-head { padding-top: var(--s-5); } .tell-reset { top: var(--s-5); } .grid { grid-template-columns: 1fr 1fr; } .tile { grid-template-columns: 1fr; padding: 12px; } .tile-i { grid-row: auto; margin-bottom: 6px; } }
</style>
