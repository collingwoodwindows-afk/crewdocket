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
    { icon: '📸', label: 'Paste a text screenshot', photo: 'This is a screenshot of a customer message. Make or find the client, price the work from my price book with the right tax, and book it. Show me each step to confirm.' },
    { icon: '🌧️', label: 'Move a rain day', say: 'Check the forecast this week. For any day with rain on outdoor jobs, move those jobs to the next clear day and draft a short text to each customer. Show me the moves to confirm.' },
    { icon: '💸', label: 'Chase unpaid invoices', say: 'Who owes me money? For anything over 7 days, draft a friendly e-transfer reminder text for each one to confirm.' },
    { icon: '📋', label: 'Who’s on tomorrow?', say: 'What’s on tomorrow? List each stop with time, address, the work and who’s on it.' },
    { icon: '⛽', label: 'Log a receipt', photo: 'This is a receipt. Log it as an expense with the HST or GST split out. Show me to confirm.' },
    { icon: '📞', label: 'Quotes gone quiet', say: 'Which quotes have had no answer for 3 days or more? Draft a short friendly follow-up text for each to confirm.' }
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
</script>

<svelte:window onpaste={onPaste} />

<div class="tell">
  <header class="tell-head">
    <h1>Tell CrewDocket what to do</h1>
    <p>Type it, say it, or paste a screenshot. Nothing changes until you tap Confirm.</p>
    {#if ai.messages.length}<button class="tell-reset" type="button" onclick={() => ai.reset()}>Start over</button>{/if}
  </header>

  {#if configured === false}
    <p class="tell-off" role="status">The AI switches on once CrewDocket’s AI key is added. The prompts below will work then.</p>
  {/if}

  {#if sidekick.items.length}
    <section class="queue" aria-label="From your texts">
      <h2 class="queue-h">From your texts</h2>
      {#each sidekick.items as it (it.id)}
        <div class="q">
          <span class="q-k">{KIND[it.kind] || 'Text'}{it.mediaUrls?.length ? ' · 📷' : ''}</span>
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
        <p class="tell-eg">Try: “Book Dave Miller for gutters Tuesday at 10am for $220”</p>
        <p class="tell-eg">“Move tomorrow’s jobs to Friday”</p>
        <p class="tell-eg">“Mark Smith done”</p>
        {#if isOwner && sidekick.phones}
          <div class="truck">
            <h2 class="queue-h">Text it from the truck</h2>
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
        <span class="card-k">Ready to do</span>
        <p class="card-s">{p.summary}</p>
        <div class="card-acts">
          <button class="card-go" type="button" onclick={() => confirm(p.id)}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg> Confirm &amp; do it</button>
          <button class="card-no" type="button" onclick={() => ai.cancelPreview(p.id)}>Cancel</button>
        </div>
      </div>
    {/each}
    {#if ai.busy}<div class="msg ai thinking">Working on it…</div>{/if}
    {#if ai.error}<div class="msg ai err" role="alert">{ai.error} <button type="button" onclick={() => ai.clearError()}>OK</button></div>{/if}
  </div>

  <div class="tell-bar">
    <div class="chips" role="group" aria-label="Quick prompts">
      {#each CHIPS as c (c.label)}
        <button type="button" class="chip" onclick={() => chip(c)} disabled={ai.busy}><span aria-hidden="true">{c.icon}</span>{c.label}</button>
      {/each}
    </div>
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
  .tell { display: flex; flex-direction: column; height: calc(100dvh - var(--shell-top, 64px) - var(--tabbar-h, 0px)); max-width: 760px; margin: 0 auto; padding: 0 var(--s-4); }
  .tell-head { position: relative; padding: var(--s-4) 0 var(--s-2); }
  .tell-head h1 { margin: 0; font-size: var(--t-xl, 22px); color: var(--ink-0); letter-spacing: -0.01em; }
  .tell-head p { margin: 4px 0 0; color: var(--ink-3); font-size: var(--t-sm); }
  .tell-reset { position: absolute; right: 0; top: var(--s-4); appearance: none; background: none; border: 1px solid var(--line); color: var(--ink-2); border-radius: var(--r-sm); min-height: 36px; padding: 0 12px; font: inherit; font-size: var(--t-xs); cursor: pointer; }
  .tell-off { margin: 0 0 var(--s-2); padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-sm); color: var(--ink-2); font-size: var(--t-sm); }
  .tell-stream { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; padding: var(--s-2) 0; }
  .tell-empty { margin: auto 0; display: grid; gap: 8px; }
  .tell-eg { margin: 0; color: var(--ink-3); font-size: var(--t-sm); }
  .msg { max-width: 88%; padding: 10px 14px; border-radius: 14px; font-size: var(--t-sm); line-height: 1.5; white-space: pre-wrap; }
  .msg.me { align-self: flex-end; background: var(--accent-solid, #2563eb); color: #fff; }
  .msg.ai { align-self: flex-start; background: var(--bg-1, rgba(255,255,255,.05)); color: var(--ink-1); border: 1px solid var(--line); }
  .msg.done { border-color: var(--green, #22c55e); }
  .msg.cancelled { opacity: .6; }
  .msg.thinking { color: var(--ink-3); }
  .msg.err button { margin-left: 8px; background: none; border: 0; color: inherit; text-decoration: underline; cursor: pointer; }
  .msg-img { display: inline-flex; gap: 4px; align-items: center; opacity: .85; margin-right: 6px; }
  .card { align-self: stretch; border: 1px solid var(--line-2); border-radius: 14px; padding: 14px; background: var(--bg-0); box-shadow: 0 6px 24px rgba(0,0,0,.18); }
  .card-k { font-size: var(--t-xs); text-transform: uppercase; letter-spacing: .06em; color: var(--ink-3); }
  .card-s { margin: 6px 0 12px; color: var(--ink-0); font-size: var(--t-md, 16px); line-height: 1.45; }
  .card-acts { display: flex; gap: 8px; }
  .card-go { display: inline-flex; gap: 6px; align-items: center; appearance: none; border: 0; border-radius: var(--r-sm); background: var(--green-solid, #16a34a); color: #fff; font: inherit; font-weight: 600; min-height: 44px; padding: 0 16px; cursor: pointer; }
  .card-no { appearance: none; background: none; border: 1px solid var(--line); color: var(--ink-2); border-radius: var(--r-sm); font: inherit; min-height: 44px; padding: 0 14px; cursor: pointer; }
  .tell-bar { padding: 8px 0 calc(10px + env(safe-area-inset-bottom)); border-top: 1px solid var(--line); background: var(--bg-0); }
  .chips { display: flex; gap: 8px; overflow-x: auto; padding-bottom: 8px; scrollbar-width: none; }
  .chips::-webkit-scrollbar { display: none; }
  .chip { flex: none; display: inline-flex; gap: 6px; align-items: center; appearance: none; border: 1px solid var(--line-2); background: transparent; color: var(--ink-1); border-radius: 999px; min-height: 38px; padding: 0 14px; font: inherit; font-size: var(--t-sm); cursor: pointer; white-space: nowrap; }
  .chip:disabled { opacity: .5; }
  .att { display: flex; gap: 8px; padding-bottom: 8px; }
  .att-i { position: relative; }
  .att-i img { width: 56px; height: 56px; object-fit: cover; border-radius: 8px; border: 1px solid var(--line); }
  .att-i button { position: absolute; top: -6px; right: -6px; width: 22px; height: 22px; border-radius: 50%; border: 0; background: var(--ink-0); color: var(--bg-0); cursor: pointer; line-height: 1; }
  .bar { display: flex; gap: 6px; align-items: flex-end; border: 1px solid var(--line-2); border-radius: 16px; padding: 6px; background: var(--bg-1, transparent); }
  .bar textarea { flex: 1; resize: none; border: 0; background: transparent; color: var(--ink-0); font: inherit; font-size: 16px; padding: 10px 6px; max-height: 140px; outline: none; field-sizing: content; }
  .ib, .send { flex: none; width: 44px; height: 44px; border-radius: 12px; border: 0; display: grid; place-items: center; cursor: pointer; background: transparent; color: var(--ink-2); }
  .ib.on { color: #fff; background: var(--red, #ef4444); }
  .send { background: var(--accent-solid, #2563eb); color: #fff; }
  .send:disabled { opacity: .4; cursor: default; }
  .chip:focus-visible, .ib:focus-visible, .send:focus-visible, .card-go:focus-visible, .card-no:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .queue { display: grid; gap: 8px; padding: 4px 0 8px; }
  .queue-h { margin: 0; font-size: var(--t-xs); text-transform: uppercase; letter-spacing: .06em; color: var(--ink-3); font-weight: 600; }
  .q { border: 1px solid var(--line-2); border-radius: 14px; padding: 12px 14px; }
  .q-k { font-size: var(--t-xs); color: var(--ink-3); }
  .q-t { margin: 4px 0 10px; color: var(--ink-0); font-size: var(--t-sm); white-space: pre-wrap; }
  .truck { margin-top: var(--s-4); display: grid; gap: 8px; border-top: 1px solid var(--line); padding-top: var(--s-4); }
  .truck-p { margin: 0; color: var(--ink-2); font-size: var(--t-sm); line-height: 1.5; }
  .truck-p b { color: var(--ink-0); font-weight: 600; }
  .truck-ph { margin: 0; color: var(--ink-1); font-size: var(--t-sm); }
  .truck-add { display: flex; gap: 8px; }
  .truck-add input { flex: 1; min-height: 44px; border: 1px solid var(--line-2); border-radius: var(--r-sm); background: transparent; color: var(--ink-0); font: inherit; font-size: 16px; padding: 0 12px; }
  .linkish { appearance: none; background: none; border: 0; color: var(--ink-3); text-decoration: underline; font: inherit; font-size: var(--t-xs); cursor: pointer; margin-left: 6px; min-height: 32px; }
  .truck .card-no { justify-self: start; }
</style>
