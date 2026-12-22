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
  import ProposalCard from '../lib/ProposalCard.svelte';
  import { canManage, store } from '../lib/store.svelte.js';
  import { sidekick, watchFollowing, watchInbox, runItem, dismissItem, loadPhones, savePhones, toE164 } from '../lib/sidekick.svelte.js';
  import { formatPhone } from '../lib/format.js';
  import { navigate, route } from '../lib/router.svelte.js';
  import { toast } from '../lib/toast.svelte.js';
  import { callFunction } from '../lib/firestore.js';
  import PickupCard from '../lib/PickupCard.svelte';
  import { isPlatformAdmin } from '../lib/platformAdmin.js';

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
  const pickups = $derived(sidekick.items.filter((i) => i.kind === 'pickup'));
  const texts = $derived(sidekick.items.filter((i) => i.kind !== 'pickup'));

  // A notification tap lands here with ?card=<id>: bring that card into view
  // once it has loaded, ring it, and give it focus for VoiceOver. 'all' (the
  // noon and 5pm roundup) just opens the list. A card already handled is gone
  // from the list, so there is nothing to scroll to and nothing goes wrong.
  const targetId = $derived(route.query?.card && route.query.card !== 'all' ? route.query.card : null);
  let landed = null;
  $effect(() => {
    const id = targetId;
    if (!id || landed === id || !pickups.some((p) => p.id === id)) return;
    landed = id;
    tick().then(() => {
      const el = document.getElementById('pk-' + id);
      if (!el) return;
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
      el.focus({ preventScroll: true });
    });
  });
  const FOLLOW = { negotiating: 'Still working it out', inquiry: 'New lead', quote_requested: 'Asked for a price' };
  const KIND = { done: 'Mark done', spent: 'Expense', photo: 'Screenshot', ask: 'Text', pickup: 'Picked up' };

  // ─── Android listener (beta): pair a phone so CrewDocket picks up what
  // customers agree to in Messages, WhatsApp or Messenger (functions/ambient-fns.js).
  let pair = $state(null);       // { code, expiresAt, devices }
  let pairBusy = $state(false);
  async function getPairCode() {
    pairBusy = true;
    try { pair = await callFunction('ambientPair', {}); }
    catch { toast.error('Couldn’t make a code. Try again.'); }
    finally { pairBusy = false; }
  }
  async function unpairPhones() {
    pairBusy = true;
    try { const r = await callFunction('ambientPair', { revoke: true }); pair = null; toast.success(r?.revoked ? 'Phone disconnected' : 'No phone was connected'); }
    catch { toast.error('Couldn’t disconnect. Try again.'); }
    finally { pairBusy = false; }
  }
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

  async function scrollEnd() { if (!ai.messages.length) return; stick = true; await tick(); stream?.scrollTo({ top: stream.scrollHeight, behavior: 'smooth' }); }
  // Chat-app scrolling: stay pinned to the newest message as replies, steps
  // and cards arrive, unless the owner has scrolled up to read something.
  let stick = true;
  $effect(() => {
    if (!stream) return;
    const onScroll = () => { stick = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 120; };
    const pin = () => { if (stick && ai.messages.length) stream.scrollTop = stream.scrollHeight; };
    stream.addEventListener('scroll', onScroll, { passive: true });
    const mo = new MutationObserver(() => requestAnimationFrame(pin));
    mo.observe(stream, { childList: true, subtree: true, characterData: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(pin) : null;
    ro?.observe(stream);
    pin();
    return () => { stream?.removeEventListener('scroll', onScroll); mo.disconnect(); ro?.disconnect(); };
  });

  // Edit on a card: drop it and let the owner say what to change; the model
  // still has the conversation, so "make it 2pm" is enough.
  let composer = $state(null);
  function editPreview(p) {
    ai.cancelPreview(p.id);
    text = 'Change it: ';
    queueMicrotask(() => { composer?.focus(); try { composer.selectionStart = composer.selectionEnd = text.length; } catch { /* old browsers */ } });
  }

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
    // Grab the input before the await: currentTarget is null once dispatch ends.
    const input = e.currentTarget;
    const files = [...(input.files || [])];
    input.value = '';
    await addFiles(files);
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

  // Several cards at once (book her + text her): one tap does them in order,
  // and stops at the first one that fails so nothing runs on a bad step.
  let allBusy = $state(false);
  async function confirmAll() {
    if (allBusy) return;
    allBusy = true;
    let n = 0;
    try {
      for (const p of [...ai.pendingPreviews]) {
        await ai.confirmAction(p.id);
        if (ai.pendingPreviews.some((x) => x.id === p.id)) break;   // that one failed
        n++;
      }
      if (n) toast.success(n === 1 ? 'Done' : `All ${n} done`);
    } finally { allBusy = false; scrollEnd(); }
  }

  const textOf = (m) => (m.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const imgsOf = (m) => (m.content || []).filter((b) => b.type === 'image').length;

  onMount(() => {
    if (!canManage()) { navigate('/'); return; }
    ai.probe().then((on) => { configured = on; });
    const stopInbox = watchInbox();
    if (['owner', 'admin'].includes(store.currentUser?.role)) { loadPhones(); watchFollowing(); }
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

<div class="tl">
  <header class="tl-head" class:chatting={ai.messages.length > 0}>
    <div class="tl-id">
      <p class="tl-eyebrow"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 2 14.6 9.4 22 12 14.6 14.6 12 22 9.4 14.6 2 12 9.4 9.4z"/></svg>Tell CrewDocket</p>
      <h1 class="tl-title">Say it like you&rsquo;d text your office.</h1>
      <p class="tl-sub">Type, talk, or paste a screenshot. You approve every change before anything is sent.</p>
    </div>
    {#if ai.messages.length}<button class="tl-btn" type="button" onclick={() => ai.reset()}>Start over</button>{/if}
  </header>

  {#if configured === false}
    <p class="tl-off" role="status"><span class="tl-off-dot" aria-hidden="true"></span>The assistant switches on once CrewDocket&rsquo;s AI key is added. Everything here will work then.</p>
  {/if}

  <div class="tl-stream" bind:this={stream} aria-live="polite">
    {#if pickups.length}
      <!-- Deals CrewDocket picked up from your own messaging apps (Android
           listener). One card per conversation, updated as the deal moves. -->
      <section class="tl-picked" aria-label="Agreed in your messages">
        <div class="tl-picked-h"><span class="tl-label">Agreed in your messages</span><span class="tl-count">{pickups.length}</span></div>
        {#each pickups as it (it.id)}
          <PickupCard item={it} target={it.id === targetId} busy={sidekick.running === it.id} disabled={!!sidekick.running || ai.busy || configured === false} onrun={runQueued} ondismiss={dismissItem} />
        {/each}
      </section>
    {/if}
    {#if sidekick.following.length}
      <section class="tl-follow" aria-label="Following">
        <div class="tl-picked-h"><span class="tl-label">Following · nothing to do yet</span></div>
        {#each sidekick.following as f (f.id)}
          <div class="tl-f">
            <span class="tl-f-dot" data-s={f.deal.stage} aria-hidden="true"></span>
            <b>{f.title}</b>
            <span class="tl-f-s">{FOLLOW[f.deal.stage]}{f.deal.summary ? ' · ' + f.deal.summary.replace(/^[^:]{1,40}:\s*/, '') : ''}</span>
          </div>
        {/each}
      </section>
    {/if}
    {#if texts.length}
      <section class="tl-card tl-queue" aria-label="From your texts">
        <div class="tl-card-h"><h2>From your texts</h2><span class="tl-count">{texts.length}</span></div>
        {#each texts as it (it.id)}
          <div class="tl-q">
            <div class="tl-q-body">
              <span class="tl-pill">{KIND[it.kind] || 'Text'}{it.kind === 'pickup' && it.appName ? ' · ' + it.appName : ''}{it.mediaUrls?.length ? ' · with photo' : ''}</span>
              <p>{it.text || 'Screenshot'}</p>
            </div>
            <div class="tl-acts">
              <button class="tl-btn p" type="button" disabled={!!sidekick.running || ai.busy || configured === false} onclick={() => runQueued(it)}>{sidekick.running === it.id ? 'Reading…' : 'Line it up'}</button>
              <button class="tl-btn ghost" type="button" onclick={() => dismissItem(it)}>Dismiss</button>
            </div>
          </div>
        {/each}
      </section>
    {/if}

    {#if !ai.messages.length}
      <section class="tl-start" aria-label="Start with one tap">
        <h2 class="tl-label">Start with one tap</h2>
        <div class="tl-chips">
          {#each CHIPS as c (c.label)}
            <button type="button" class="tl-chip" onclick={() => chip(c)} disabled={ai.busy}>
              <span class="tl-ico" aria-hidden="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">{@html ICON[c.icon]}</svg></span>
              <span class="tl-chip-t"><b>{c.label}</b><span>{c.hint}</span></span>
            </button>
          {/each}
        </div>
      </section>

      <section class="tl-card tl-example" aria-label="How a plan looks">
        <div class="tl-card-h"><h2>How it works</h2><span class="tl-pill soft">Example</span></div>
        <div class="tl-thread">
          <div class="tl-msg me">Rain Friday. Move Hana and Wendy to next week and let them know.</div>
          <div class="tl-msg ai">
            <div class="tl-who"><span class="tl-mark" aria-hidden="true"><svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 14.6 9.4 22 12 14.6 14.6 12 22 9.4 14.6 2 12 9.4 9.4z"/></svg></span>CrewDocket · plan ready</div>
            <p>Friday shows rain from 9am. These are the next dry mornings that fit each client&rsquo;s usual time:</p>
            <div class="tl-plan">
              <div><span class="tl-av">HV</span><span class="tl-grow"><b>Hana Vogel</b><span><s>Fri Dec 4</s> <span class="tl-arrow">→</span> Thu Dec 10, 10am</span></span><span class="tl-pill g">Text</span></div>
              <div><span class="tl-av">WL</span><span class="tl-grow"><b>Wendy Latimer</b><span><s>Fri Dec 4</s> <span class="tl-arrow">→</span> Fri Dec 11, 11am</span></span><span class="tl-pill g">Text</span></div>
            </div>
            <div class="tl-acts"><span class="tl-btn p fake" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>Approve and send 2 texts</span><span class="tl-note">Nothing is sent until you tap it.</span></div>
          </div>
        </div>
      </section>

      {#if isOwner && sidekick.phones}
        <section class="tl-card tl-truck" aria-label="Text it from the truck">
          <div class="tl-truck-i" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></div>
          <div class="tl-grow">
            <h2>Text it from the truck</h2>
            {#if bizNumber}
              <p>From your own cell, text <b>{formatPhone(bizNumber)}</b>: <q>today</q>, <q>tomorrow</q>, <q>done Smith</q>, <q>spent $45 gas</q>, or a screenshot. Answers come straight back. Changes wait here for your tap.</p>
            {:else}
              <p>Once your business has a texting number (Settings, then Texting), you can text it commands from your own cell.</p>
            {/if}
            {#each sidekick.phones as ph (ph)}
              <p class="tl-ph">{formatPhone(ph)} <button type="button" class="tl-link" onclick={() => removePhone(ph)}>Remove</button></p>
            {/each}
            {#if phoneOpen}
              <div class="tl-add">
                <input type="tel" inputmode="tel" autocomplete="tel" bind:value={phoneDraft} placeholder="Your cell number" aria-label="Your cell number" />
                <button class="tl-btn p" type="button" disabled={phoneBusy} onclick={savePhone}>Save</button>
              </div>
            {:else if sidekick.phones.length < 3}
              <button type="button" class="tl-btn" onclick={() => (phoneOpen = true)}>{sidekick.phones.length ? 'Add another cell' : 'Add my cell number'}</button>
            {/if}
          </div>
        </section>
      {/if}
      {#if isOwner && isPlatformAdmin(store.currentUser?.uid)}
        <!-- Ambient listener: hidden from every business but the CrewDocket team's
             until Sam has tested it himself. -->
        <section class="tl-card tl-truck" aria-label="Pick up bookings from your Android phone">
          <div class="tl-truck-i" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/></svg></div>
          <div class="tl-grow">
            <h2>Picks up bookings on its own <span class="tl-pill">Android · beta</span></h2>
            <p>Keep texting customers in Messages, WhatsApp or Messenger. When someone agrees to a day or a price, your phone buzzes and it lands here for one tap. Nothing is booked until you confirm.</p>
            {#if pair?.code}
              <p class="tl-code">Pairing code: <b>{pair.code}</b> <span class="tl-note">(15 minutes)</span></p>
              <p class="tl-note">Install the CrewDocket Listener app on the Android phone, open it and type this code.</p>
            {/if}
            <div class="tl-add">
              <a class="tl-btn" href="https://crewdocket.com/download/crewdocket-listener.apk">Get the Android app</a>
              <button class="tl-btn p" type="button" disabled={pairBusy} onclick={getPairCode}>{pair?.code ? 'New code' : 'Get a pairing code'}</button>
              {#if pair?.devices?.length}<button class="tl-btn ghost" type="button" disabled={pairBusy} onclick={unpairPhones}>Disconnect phone</button>{/if}
            </div>
          </div>
        </section>
      {/if}
    {:else}
      <div class="tl-thread live">
        {#each ai.messages as m, i (i)}
          {#if m.role === 'user'}
            <div class="tl-msg me">{#if imgsOf(m)}<span class="tl-img">{imgsOf(m)} photo{imgsOf(m) === 1 ? '' : 's'}</span>{/if}{textOf(m)}</div>
          {:else}
            {#if m.steps?.length}
              <!-- What it did, as the landing demo shows it: one green check per step. -->
              <div class="tl-steps" aria-label="What CrewDocket did">
                <span class="tl-mark" aria-hidden="true"><svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 14.6 9.4 22 12 14.6 14.6 12 22 9.4 14.6 2 12 9.4 9.4z"/></svg></span>
                <ul>{#each m.steps as st (st)}<li><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>{st}</li>{/each}</ul>
              </div>
            {/if}
          {/if}
          {#if m.role !== 'user' && textOf(m)}
            <div class="tl-msg ai" class:done={m.confirmedAction} class:cancelled={m.cancelled}>
              <div class="tl-who"><span class="tl-mark" aria-hidden="true"><svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 14.6 9.4 22 12 14.6 14.6 12 22 9.4 14.6 2 12 9.4 9.4z"/></svg></span>{m.confirmedAction ? 'CrewDocket · done' : 'CrewDocket'}</div>
              <p>{textOf(m)}</p>
            </div>
          {/if}
        {/each}
        {#each ai.pendingPreviews as p (p.id)}
          <div class="tl-msg ai plan-ready">
            <div class="tl-who"><span class="tl-mark" aria-hidden="true"><svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 14.6 9.4 22 12 14.6 14.6 12 22 9.4 14.6 2 12 9.4 9.4z"/></svg></span>CrewDocket · plan ready</div>
            <ProposalCard preview={p} busy={ai.busy} onconfirm={() => confirm(p.id)} oncancel={() => ai.cancelPreview(p.id)} onedit={() => editPreview(p)} />
          </div>
        {/each}
        {#if ai.pendingPreviews.length > 1}
          <button type="button" class="tl-all" disabled={ai.busy || allBusy} onclick={confirmAll}>{allBusy ? 'Doing them…' : `Confirm all ${ai.pendingPreviews.length}`}</button>
        {/if}
        {#if ai.busy}<div class="tl-msg ai thinking" aria-label="Working on it"><span></span><span></span><span></span></div>{/if}
        {#if ai.error}<div class="tl-msg ai err" role="alert">{ai.error} <button type="button" class="tl-link" onclick={() => ai.clearError()}>OK</button></div>{/if}
      </div>
    {/if}
  </div>

  <div class="tl-dock">
    {#if ai.messages.length}
      <div class="tl-mini" role="group" aria-label="Quick prompts">
        {#each CHIPS as c (c.label)}
          <button type="button" class="tl-minichip" onclick={() => chip(c)} disabled={ai.busy}><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{@html ICON[c.icon]}</svg>{c.label}</button>
        {/each}
      </div>
    {/if}
    {#if images.length}
      <div class="tl-att">
        {#each images as im, k (k)}
          <span class="tl-att-i"><img src={im.dataUrl} alt="Attached screenshot {k + 1}" /><button type="button" aria-label="Remove photo" onclick={() => images.splice(k, 1)}>×</button></span>
        {/each}
      </div>
    {/if}
    <div class="tl-composer" class:listening>
      <span class="tl-mark lg" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 14.6 9.4 22 12 14.6 14.6 12 22 9.4 14.6 2 12 9.4 9.4z"/></svg></span>
      <textarea rows="1" bind:this={composer} bind:value={text} onkeydown={onKey} placeholder={listening ? 'Listening…' : 'What needs doing?'} aria-label="Tell CrewDocket what to do"></textarea>
      <button class="tl-ib" type="button" aria-label="Add a photo or screenshot" onclick={() => { pendingPrompt = ''; fileInput?.click(); }}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg></button>
      <button class="tl-ib" class:on={listening} type="button" aria-label={listening ? 'Stop listening' : 'Talk'} aria-pressed={listening} onclick={toggleMic}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1"/><line x1="12" y1="18" x2="12" y2="22"/></svg></button>
      <button class="tl-send" type="button" aria-label="Send" onclick={() => send()} disabled={ai.busy || (!text.trim() && !images.length)}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg></button>
    </div>
    <p class="tl-foot">You approve every change. Nothing is sent without you.</p>
    <input bind:this={fileInput} type="file" accept="image/*" multiple hidden onchange={onPick} />
  </div>
</div>

<style>
  .tl { --ink: var(--v2-ink, var(--ink)); --ink2: var(--v2-ink-2, var(--ink-1)); --mute: var(--v2-mute, var(--ink-soft)); --line: var(--v2-line, rgba(15,23,42,.08)); --line2: var(--v2-line-2, rgba(15,23,42,.13)); --soft: var(--v2-soft, var(--sheet-2)); --bg: var(--v2-bg, #fff); --brand: var(--v2-brand, var(--accent)); --brand-ink: var(--v2-brand-ink, var(--accent-ink)); --brand-soft: var(--v2-brand-soft, var(--carbon-wash)); --warn: var(--v2-warn, var(--rust)); --warn-soft: var(--v2-warn-soft, #FFFBEB);
    display: flex; flex-direction: column; flex: 1; min-height: 0; width: 100%; max-width: 880px; margin: 0 auto; padding: 0 32px; color: var(--ink); overflow-x: hidden; }
  /* The shell gives this page the whole space under the top bar (full-bleed,
     no page scroll): only the message list scrolls, like a real chat app. */
  :global(.main.bleed) > .tl { max-width: 880px; margin-inline: auto; }
  .tl-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; padding: 40px 0 20px; }
  .tl-id { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  .tl-eyebrow { display: inline-flex; align-items: center; gap: 7px; margin: 0; font-size: var(--t-label); font-weight: 700; letter-spacing: .12em;  color: var(--brand); }
  .tl-title { margin: 0; font-size: clamp(30px, 4vw, 44px); line-height: 1.04; letter-spacing: -.008em; font-weight: 700; text-wrap: balance; }
  .tl-sub { margin: 0; color: var(--mute); font-size: 15px; line-height: 1.55; max-width: 56ch; text-wrap: pretty; }
  .tl-off { display: flex; align-items: center; gap: 10px; margin: 0 0 12px; padding: 11px 14px; border-radius: var(--r-lg); background: var(--warn-soft); color: var(--ink2); font-size: 14px; line-height: 1.5; }
  .tl-off-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--warn); }

  .tl-stream { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 20px; padding: 4px 2px 20px; scrollbar-width: thin; }
  .tl-label { margin: 0 0 10px; font-size: var(--t-sm); font-weight: 600; color: var(--mute); }
  .tl-chips { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
  .tl-chip { appearance: none; font: inherit; text-align: left; color: var(--ink); display: flex; align-items: flex-start; gap: 12px; padding: 14px; border-radius: var(--r-lg); border: 1px solid var(--line); background: var(--bg); box-shadow: var(--v2-sh1); cursor: pointer; transition: box-shadow .2s var(--v2-ease), transform .2s var(--v2-ease), border-color .2s; }
  .tl-chip:hover:not(:disabled) { box-shadow: var(--v2-sh2); transform: translateY(-1px); border-color: var(--line2); }
  .tl-chip:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
  .tl-chip:disabled { opacity: .5; cursor: default; }
  .tl-ico { flex: none; width: 34px; height: 34px; border-radius: var(--r-lg); display: grid; place-items: center; background: var(--soft); border: 1px solid var(--line); color: var(--ink2); }
  .tl-chip-t { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .tl-chip-t b { font-size: 14px; font-weight: 600; letter-spacing: -.008em; }
  .tl-chip-t span { font-size: var(--t-label); color: var(--mute); line-height: 1.4; }

  .tl-card { border: 1px solid var(--line); background: var(--bg); border-radius: var(--v2-r, 18px); box-shadow: var(--v2-sh2); padding: 18px 20px; display: flex; flex-direction: column; gap: 14px; }
  .tl-card-h { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .tl-card h2 { margin: 0; font-size: 15px; font-weight: 600; letter-spacing: -.008em; }
  .tl-count { font-size: var(--t-label); font-weight: 600; color: var(--brand-ink); background: var(--brand-soft); border-radius: var(--r-pill); padding: 2px 8px; }
  .tl-pill { display: inline-flex; align-items: center; font-size: var(--t-xs); font-weight: 600; padding: 3px 9px; border-radius: var(--r-pill); background: var(--soft); color: var(--ink2); white-space: nowrap; }
  .tl-pill.g { background: var(--brand-soft); color: var(--brand-ink); }
  .tl-pill.soft { color: var(--mute); }

  .tl-q { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding-top: 12px; border-top: 1px solid var(--line); }
  .tl-q:first-of-type { border-top: 0; padding-top: 0; }
  .tl-q-body { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; min-width: 0; }
  .tl-q-body p { margin: 0; font-size: 14px; line-height: 1.5; color: var(--ink2); }

  .tl-thread { display: flex; flex-direction: column; gap: 12px; }
  .tl-msg { max-width: 80%; padding: 12px 15px; border-radius: var(--r-lg); font-size: 14px; line-height: 1.55; animation: tl-in .32s var(--v2-ease) both; }
  .tl-msg p { margin: 0; white-space: pre-wrap; }
  .tl-msg.me { align-self: flex-end; background: var(--ink); color: var(--bg); border-bottom-right-radius: 6px; white-space: pre-wrap; }
  .tl-msg.ai { align-self: flex-start; max-width: 88%; background: var(--soft); border: 1px solid var(--line); border-bottom-left-radius: 6px; color: var(--ink); }
  .tl-msg.ai.done { background: var(--brand-soft); border-color: color-mix(in srgb, var(--brand) 25%, transparent); }
  .tl-msg.ai.cancelled { opacity: .55; }
  .tl-msg.ai.plan-ready { background: transparent; border: 0; padding: 0; width: min(420px, 100%); display: flex; flex-direction: column; gap: 8px; }
  .tl-msg.ai.plan-ready .tl-who { padding-left: 2px; }
  .tl-msg.err { border-color: color-mix(in srgb, var(--stamp-red) 35%, transparent); }
  .tl-img { display: inline-block; margin-right: 8px; font-size: var(--t-label); opacity: .75; }
  .tl-who { display: flex; align-items: center; gap: 8px; font-size: var(--t-label); font-weight: 600; color: var(--mute); margin-bottom: 8px; }
  .tl-mark { width: 20px; height: 20px; border-radius: 6px; display: grid; place-items: center; background: var(--brand); color: var(--bg); flex: none; }
  .tl-mark.lg { width: 30px; height: 30px; border-radius: var(--r-lg); }
  .tl-plan { display: flex; flex-direction: column; gap: 6px; margin: 12px 0; }
  .tl-plan > div { display: flex; align-items: center; gap: 10px; background: var(--bg); border: 1px solid var(--line); border-radius: var(--r-lg); padding: 9px 11px; font-size: var(--t-sm); }
  .tl-plan.one { margin-top: 0; }
  .tl-av { flex: none; width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; background: var(--soft); border: 1px solid var(--line); font-size: var(--t-xs); font-weight: 600; color: var(--ink2); }
  .tl-grow { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .tl-grow b { font-weight: 600; }
  .tl-grow > span { color: var(--ink2); }
  .tl-plan s { color: var(--mute); }
  .tl-arrow { color: var(--mute); }
  .tl-acts { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .tl-note { font-size: var(--t-label); color: var(--mute); }

  .tl-btn { appearance: none; font: inherit; display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 38px; padding: 0 14px; border-radius: var(--r-lg); border: 1px solid var(--line2); background: var(--bg); color: var(--ink); font-size: var(--t-sm); font-weight: 600; cursor: pointer; box-shadow: var(--v2-sh1); transition: background .15s, border-color .15s, transform .15s; white-space: nowrap; }
  .tl-btn:hover:not(:disabled) { background: var(--soft); }
  .tl-btn:active:not(:disabled) { transform: translateY(1px); }
  .tl-btn:disabled { opacity: .5; cursor: default; }
  .tl-btn.p { background: var(--brand); border-color: var(--brand); color: var(--bg); box-shadow: 0 6px 16px -6px color-mix(in srgb, var(--brand) 60%, transparent); }
  .tl-btn.p:hover:not(:disabled) { background: var(--brand-ink); }
  .tl-btn.ghost { background: transparent; border-color: transparent; box-shadow: none; color: var(--mute); }
  .tl-btn.fake { cursor: default; }
  .tl-btn:focus-visible, .tl-ib:focus-visible, .tl-send:focus-visible, .tl-minichip:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
  .tl-link { appearance: none; background: none; border: 0; padding: 0; font: inherit; color: var(--brand-ink); font-weight: 600; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }

  .tl-follow { display: flex; flex-direction: column; gap: 2px; }
  .tl-f { display: grid; grid-template-columns: 10px auto 1fr; align-items: center; gap: 8px; padding: 9px 4px; border-bottom: 1px solid var(--line); font-size: var(--t-sm); min-width: 0; }
  .tl-f:last-child { border-bottom: 0; }
  .tl-f b { font-weight: 600; color: var(--ink); white-space: nowrap; }
  .tl-f-s { color: var(--mute); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .tl-f-dot { width: 8px; height: 8px; border-radius: 50%; background: #f59e0b; }
  .tl-f-dot[data-s='inquiry'], .tl-f-dot[data-s='quote_requested'] { background: #3b82f6; }
  .tl-picked { display: flex; flex-direction: column; gap: 10px; }
  .tl-picked-h { display: flex; align-items: center; justify-content: space-between; padding: 0 4px; }
  .tl-picked-h .tl-label { margin: 0; }
  .tl-code { font-size: var(--t-md, 16px); margin: 8px 0 2px; }
  .tl-code b { font-family: var(--font-mono, ui-monospace, monospace); letter-spacing: .12em; font-size: 1.15em; }
  .tl-truck { flex-direction: row; align-items: flex-start; gap: 14px; }
  .tl-truck-i { flex: none; width: 38px; height: 38px; border-radius: var(--r-lg); display: grid; place-items: center; background: var(--brand-soft); color: var(--brand-ink); }
  .tl-truck .tl-grow { gap: 8px; align-items: flex-start; }
  .tl-truck p { margin: 0; font-size: 14px; line-height: 1.6; color: var(--ink2); }
  .tl-truck q { color: var(--ink); font-weight: 600; quotes: '“' '”'; }
  .tl-ph { font-variant-numeric: tabular-nums; display: flex; gap: 12px; }
  .tl-add { display: flex; gap: 8px; width: 100%; max-width: 360px; }
  .tl-add input { flex: 1; min-width: 0; min-height: 38px; padding: 0 12px; border-radius: var(--r-lg); border: 1px solid var(--line2); background: var(--bg); font: inherit; font-size: 14px; color: var(--ink); }
  .tl-add input:focus { outline: 2px solid var(--brand); outline-offset: 1px; }

  .tl-dock { flex: none; display: flex; flex-direction: column; gap: 10px; padding: 12px 0 18px; background: linear-gradient(to bottom, transparent, var(--v2-canvas, var(--desk)) 30%); }
  .tl-mini { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; padding-bottom: 2px; }
  .tl-mini::-webkit-scrollbar { display: none; }
  .tl-minichip { appearance: none; font: inherit; flex: none; display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 0 12px; border-radius: var(--r-pill); border: 1px solid var(--line); background: var(--bg); color: var(--ink2); font-size: var(--t-label); font-weight: 500; cursor: pointer; }
  .tl-minichip:hover:not(:disabled) { border-color: var(--line2); color: var(--ink); }
  .tl-att { display: flex; gap: 8px; }
  .tl-att-i { position: relative; width: 56px; height: 56px; border-radius: var(--r-lg); overflow: hidden; border: 1px solid var(--line); }
  .tl-att-i img { width: 100%; height: 100%; object-fit: cover; }
  .tl-att-i button { position: absolute; top: 3px; right: 3px; width: 20px; height: 20px; border-radius: 50%; border: 0; background: var(--ink); color: var(--bg); font-size: var(--t-sm); line-height: 1; cursor: pointer; }
  .tl-composer { display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 10px; border-radius: var(--r-lg); border: 1px solid var(--line2); background: var(--bg); box-shadow: var(--v2-sh3); transition: border-color .2s, box-shadow .2s; }
  .tl-composer:focus-within { border-color: color-mix(in srgb, var(--brand) 45%, transparent); box-shadow: var(--v2-sh3), 0 0 0 4px color-mix(in srgb, var(--brand) 12%, transparent); }
  .tl-composer.listening { border-color: var(--brand); }
  .tl-composer textarea { flex: 1; min-width: 0; resize: none; border: 0; outline: 0; background: transparent; font: inherit; font-size: 15px; line-height: 1.5; color: var(--ink); padding: 8px 4px; max-height: 140px; field-sizing: content; }
  .tl-composer textarea::placeholder { color: var(--mute); }
  .tl-ib { appearance: none; flex: none; width: 40px; height: 40px; border-radius: var(--r-lg); border: 0; background: transparent; color: var(--mute); display: grid; place-items: center; cursor: pointer; transition: background .15s, color .15s; }
  .tl-ib:hover { background: var(--soft); color: var(--ink); }
  .tl-ib.on { background: var(--brand-soft); color: var(--brand-ink); animation: tl-pulse 1.4s ease-in-out infinite; }
  .tl-send { appearance: none; flex: none; width: 42px; height: 42px; border-radius: var(--r-lg); border: 0; background: var(--ink); color: var(--bg); display: grid; place-items: center; cursor: pointer; transition: background .15s, opacity .15s, transform .15s; }
  .tl-send:not(:disabled):hover { background: var(--brand); }
  .tl-send:disabled { opacity: .3; cursor: default; }
  .tl-foot { margin: 0; text-align: center; font-size: var(--t-label); color: var(--mute); }

  .thinking { display: inline-flex; gap: 4px; align-items: center; padding: 14px 16px; }
  .thinking span { width: 6px; height: 6px; border-radius: 50%; background: var(--mute); animation: tl-dot 1.2s ease-in-out infinite; }
  .thinking span:nth-child(2) { animation-delay: .15s; }
  .thinking span:nth-child(3) { animation-delay: .3s; }
  @keyframes tl-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
  @keyframes tl-dot { 0%, 80%, 100% { opacity: .3; transform: translateY(0); } 40% { opacity: 1; transform: translateY(-3px); } }
  @keyframes tl-pulse { 50% { box-shadow: 0 0 0 5px color-mix(in srgb, var(--brand) 14%, transparent); } }
  @media (prefers-reduced-motion: reduce) { .tl-msg, .tl-ib.on, .thinking span { animation: none; } }

  @media (max-width: 900px) { .tl-chips { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  @media (max-width: 720px) {
    .tl { padding: 0 16px; }
    .tl-head { padding: 20px 0 14px; }
    .tl-title { font-size: 28px; }
    .tl-sub { font-size: 14px; }
    .tl-chips { grid-template-columns: minmax(0, 1fr); gap: 8px; }
    .tl-chip { padding: 12px; }
    .tl-card { padding: 16px; }
    .tl-msg { max-width: 92%; }
    .tl-msg.ai { max-width: 100%; }
    .tl-q { flex-direction: column; align-items: stretch; }
    .tl-dock { padding-bottom: 10px; }
    .tl-foot { display: none; }
    /* Mid-chat on a phone it's a chat window: the headline folds to one slim
       row so the messages get the screen, and the quick chips step aside. */
    .tl-head.chatting { padding: 8px 0 6px; align-items: center; }
    .tl-head.chatting .tl-title, .tl-head.chatting .tl-sub, .tl-head.chatting .tl-eyebrow { display: none; }
    .tl-head.chatting { justify-content: flex-end; }
    .tl-head.chatting .tl-btn { min-height: 34px; padding: 0 12px; font-size: var(--t-sm); }
    .tl-mini { display: none; }
    .tl-stream { gap: 12px; padding-bottom: 12px; }
    .tl-dock { padding-top: 6px; }
    .tl-composer { gap: 4px; padding: 6px 6px 6px 8px; }
    .tl-mark.lg { display: none; }
    .tl-ib { width: 36px; height: 36px; }
    .tl-start { order: 0; }
  }
  .tl-steps { display: flex; gap: 10px; align-items: flex-start; padding: 2px 0 4px; }
  .tl-steps ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
  .tl-steps li { display: flex; gap: 8px; align-items: center; font-size: var(--t-sm); color: var(--v2-ink-2, var(--ink-1)); }
  .tl-steps li svg { color: var(--v2-brand, var(--accent-ink)); flex: none; }
  .tl-all { align-self: stretch; min-height: 48px; border: 0; border-radius: var(--r-lg); background: var(--v2-brand, var(--accent)); color: #fff; font: inherit; font-size: 15px; font-weight: 600; cursor: pointer; box-shadow: var(--v2-sh2); }
  .tl-all:disabled { opacity: .6; cursor: progress; }
</style>
