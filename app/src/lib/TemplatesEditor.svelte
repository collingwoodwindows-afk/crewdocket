<script>
  /* TemplatesEditor — the library behind every one-tap message.
   *
   * Four things this surface owes the owner:
   *   1. Variables you can SEE and insert, not memorise. The palette below
   *      drops a token at the caret and states what each one fills with.
   *   2. A preview rendered against a REAL record — an actual client and an
   *      actual booked job off the book, steppable, so what's on screen is
   *      the text that will land on somebody's phone. Sample data is only
   *      used when the book is empty, and then it says so.
   *   3. The real cost. SMS bills per segment: 160 plain characters is one,
   *      but a single emoji or curly quote flips the whole message to 70 —
   *      so a template can silently cost triple. Stated on the preview and
   *      on every library row that runs long.
   *   4. Delete you can take back. Two-step confirm in place, then an undo
   *      that restores the exact previous set — including a reset that wiped
   *      the whole custom library.
   *
   * Storage: store.templates (fat doc). An empty array means "use the
   * built-ins" — so the FIRST edit of any kind copies the whole built-in set
   * into the owner's own, which is stated in the UI rather than left as a
   * surprise.
   */
  import { tick } from 'svelte';
  import { store, patchData } from './store.svelte.js';
  import { DEFAULT_TEMPLATES, getTemplates, renderTemplate } from './comms.svelte.js';
  import { smsSegments } from './campaigns.svelte.js';
  import { money, moneyExact, relativeDay, fmtTime, todayISO, greetName, greetClient } from './format.js';
  // The multi-tenant seam (lib/business.js). Resolvers read the owner's saved
  // settings and fall back to today's literals, so this reads identically for
  // the current business and correctly for the next one. IDENTITY_TOKENS is
  // the one registry of {business}/{owner}/{etransfer}/… — this palette and
  // the renderer read the same list, so they cannot drift apart.
  import {
    ownerName, businessName, phone as bizPhone, website as bizWebsite,
    IDENTITY_TOKENS, identity
  } from './business.js';
  import { autofocus } from './actions.js';
  import Modal from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import { serviceTitleLabel } from './trades.js';

  let { open = $bindable(false) } = $props();

  const templates = $derived(getTemplates());
  // An empty store.templates means the built-ins are in play. Any save from
  // here materialises them as a custom set — worth saying out loud once.
  const usingCustom = $derived(!!(store.templates && store.templates.length > 0));

  let editing = $state(null);
  // The legend is for writing. Open on its own it was eleven chips — the
  // whole first screen on a phone — above the templates you came to see.
  let varsOpen = $state(false);
  let draft = $state({ key: '', label: '', body: '' });
  let bodyEl = $state(null);
  let saving = $state(false);

  // Two-step confirms. One key at a time; opening another closes the first.
  let confirmDelete = $state(null);   // template key
  let confirmReset  = $state(false);

  // ─── Variables ───
  // Two namespaces, deliberately separate (see business.js):
  //   • CONTEXT — facts about THEM, filled per send from the client/job.
  //   • IDENTITY — facts about the BUSINESS, resolved through business.js
  //     from the owner's saved settings (compiled literals as fallback), so
  //     a template survives a rename or a new e-transfer address untouched.
  const VARS = [
    { token: '{name}',    fills: 'first name, or “there”' },
    { token: '{date}',    fills: 'the job date' },
    { token: '{time}',    fills: 'the job time' },
    { token: '{service}', fills: 'the service booked' },
    { token: '{total}',   fills: 'the amount' }
  ];
  const IDVARS = IDENTITY_TOKENS.map(t => ({ token: '{' + t.token + '}', fills: t.fills }));
  const KNOWN = new Set(['name', 'date', 'time', 'service', 'total', ...IDENTITY_TOKENS.map(t => t.token)]);

  // Substitute identity tokens before the context pass. Reads store.settings
  // through identity(), so a $derived calling this re-runs the moment the
  // owner saves a new name. A resolver that yields nothing leaves its token
  // visible — a bug the operator can see, not one the customer finds.
  function fillIdentity(text) {
    const ids = identity();
    return String(text || '').replace(/\{([a-z][a-z0-9_]*)\}/g, (m, t) =>
      Object.prototype.hasOwnProperty.call(ids, t) ? ids[t] : m);
  }

  // Fallback only — used when the book is genuinely empty (a brand-new
  // install). Dated relative to today so it never reads as a stale
  // hard-coded string from a past release.
  // Shaped like a real send: first name, the date in words (it printed
  // "2026-10-08"), the app's one time style, the service in sentence case.
  const sampleContext = (() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return {
      name: greetName('Jane Robertson'),
      date: d.toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' }),
      time: '9am',
      service: serviceTitleLabel().toLowerCase(),
      total: '$240'
    };
  })();

  // ─── Preview subjects: real people, real jobs ───
  // Ordered by how much of a template they can actually fill — an upcoming
  // job carries date, time, service and money, so those come first. Only
  // computed while the sheet is open.
  const previewSubjects = $derived.by(() => {
    if (!open) return [];
    const out = [];
    const usedClients = new Set();
    const today = todayISO();
    const byId = new Map(store.clients.map(c => [c.id, c]));

    const dated = (store.jobs || [])
      .filter(j => j.clientId != null && j.date && byId.has(j.clientId))
      .sort((a, b) => {
        // Upcoming first (soonest → furthest), then the most recent past.
        const au = (a.date >= today) ? 0 : 1;
        const bu = (b.date >= today) ? 0 : 1;
        if (au !== bu) return au - bu;
        return au === 0
          ? String(a.date).localeCompare(String(b.date))
          : String(b.date).localeCompare(String(a.date));
      });

    for (const j of dated) {
      if (out.length >= 6) break;
      if (usedClients.has(j.clientId)) continue;
      const c = byId.get(j.clientId);
      if (!c) continue;
      usedClients.add(j.clientId);
      const amount = Number(j.total) > 0 ? Number(j.total) : Number(c.total) || 0;
      out.push({
        key: 'j' + j.id,
        who: c.name || 'Client',
        when: relativeDay(j.date) + (j.time ? ' · ' + fmtTime(j.time) : '') + ' · ' + (j.service || 'job'),
        // What the real send fills: first name, exact money.
        ctx: {
          name: greetClient(c),
          date: relativeDay(j.date),
          time: fmtTime(j.time),
          service: j.service || c.service || '',
          total: amount > 0 ? moneyExact(amount) : ''
        }
      });
    }

    // Then clients with nothing booked — the leaner case, which is exactly
    // where an unfilled {date} shows up as a hole in the sentence.
    for (const c of store.clients) {
      if (out.length >= 10) break;
      if (usedClients.has(c.id)) continue;
      usedClients.add(c.id);
      out.push({
        key: 'c' + c.id,
        who: c.name || 'Client',
        when: c.address ? c.address : 'nothing booked',
        ctx: {
          name: greetClient(c),
          date: '',
          time: '',
          service: c.service || '',
          total: Number(c.total) > 0 ? moneyExact(c.total) : ''
        }
      });
    }
    return out;
  });

  let previewIdx = $state(0);
  // Clamp rather than reset: the book can change under an open sheet.
  const subjectIdx = $derived(previewSubjects.length ? Math.min(previewIdx, previewSubjects.length - 1) : 0);
  const subject = $derived(previewSubjects[subjectIdx] || null);
  const previewCtx = $derived(subject ? subject.ctx : sampleContext);
  function stepSubject(d) {
    const n = previewSubjects.length;
    if (n < 2) return;
    previewIdx = (subjectIdx + d + n) % n;
  }

  // Split a body into plain text and {token} runs so the list rows and the
  // editor can show variables as chips instead of raw braces.
  function segmentsOf(body) {
    const out = [];
    const re = /\{(\w+)\}/g;
    const s = String(body || '');
    let last = 0, m;
    while ((m = re.exec(s)) !== null) {
      if (m.index > last) out.push({ t: 'text', v: s.slice(last, m.index) });
      out.push({ t: KNOWN.has(m[1]) ? 'var' : 'unknown', v: m[0] });
      last = m.index + m[0].length;
    }
    if (last < s.length) out.push({ t: 'text', v: s.slice(last) });
    return out;
  }

  const preview = $derived(renderTemplate(fillIdentity(draft.body), previewCtx));
  const previewSeg = $derived(smsSegments(preview));

  // Tokens renderTemplate does NOT know — they go out literally, braces and
  // all. Silent before; now the editor says it plainly.
  const unknownVars = $derived.by(() => {
    const found = new Set();
    for (const m of String(draft.body || '').matchAll(/\{(\w+)\}/g)) {
      if (!KNOWN.has(m[1])) found.add(m[0]);
    }
    return [...found];
  });

  // Known tokens that render to NOTHING for the record on screen. {name} and
  // {service} have word fallbacks ("there" / "service"); date, time and total
  // do not — they leave a hole mid-sentence, which is the exact failure the
  // preview exists to catch.
  const emptyVars = $derived.by(() => {
    const out = [];
    const body = String(draft.body || '');
    for (const t of ['date', 'time', 'total']) {
      if (body.includes('{' + t + '}') && !previewCtx[t]) out.push('{' + t + '}');
    }
    return out;
  });

  function startNew() {
    draft = { key: 'tpl-' + Math.random().toString(36).slice(2, 8), label: '', body: '' };
    editing = 'new';
    confirmDelete = null;
    confirmReset = false;
  }
  function startEdit(t) {
    draft = { key: t.key, label: t.label, body: t.body };
    editing = t.key;
    confirmDelete = null;
    confirmReset = false;
  }
  function cancelEdit() { editing = null; draft = { key: '', label: '', body: '' }; }

  // Last known caret in the body field. Recorded on every interaction so a
  // chip click — which blurs the textarea before it fires — still knows where
  // "here" was. Null means the field was never touched: append at the end
  // rather than silently inserting at position 0.
  let caret = $state(null);
  function syncCaret(e) {
    const el = e.currentTarget;
    caret = { s: el.selectionStart ?? 0, e: el.selectionEnd ?? 0 };
  }

  // Insert a token at the caret (or at the end when the body isn't focused),
  // then put the caret back after it so typing continues naturally.
  async function insertVar(token) {
    const el = bodyEl;
    const cur = String(draft.body || '');
    const s = caret ? Math.min(caret.s, cur.length) : cur.length;
    const e = caret ? Math.min(caret.e, cur.length) : cur.length;
    draft.body = cur.slice(0, s) + token + cur.slice(e);
    const p = s + token.length;
    caret = { s: p, e: p };
    if (!el) return;
    await tick();
    el.focus();
    try { el.setSelectionRange(p, p); } catch (_) {}
  }

  // The set to write against: whatever is live right now. When the built-ins
  // are still in play they get materialised, which is what usingCustom warns
  // about above.
  function baseSet() {
    return (store.templates && store.templates.length > 0) ? store.templates : DEFAULT_TEMPLATES;
  }

  // ─── Undo ───
  // Every destructive write parks the array it replaced. Restoring writes
  // that array back verbatim, so a delete AND a full reset-to-built-ins are
  // both one tap from being taken back — position in the list included.
  let undo = $state(null);   // { label, templates, verb }
  async function runUndo() {
    const snap = undo;
    if (!snap) return;
    try {
      await patchData(() => ({ templates: snap.templates }));
      undo = null;
      toast.success('Put back');
    } catch (e) {
      toast.error(actionFailed(snap.verb, e));
      e.toasted = true;   // Toaster's runner explains nothing twice
      throw e;            // keeps the toast's Undo button alive for another go
    }
  }

  async function saveDraft() {
    if (!draft.label.trim() || !draft.body.trim()) {
      toast.error('Give it a name and a message.');
      return;
    }
    saving = true;
    try {
      let next;
      const existing = baseSet();
      if (editing === 'new') {
        next = [...existing, { ...draft, label: draft.label.trim(), body: draft.body.trim() }];
      } else {
        next = existing.map(t => t.key === editing ? { ...t, ...draft, label: draft.label.trim(), body: draft.body.trim() } : t);
      }
      await patchData(() => ({ templates: next }));
      toast.success(editing === 'new' ? 'Template added' : 'Template updated');
      cancelEdit();
    } catch (e) { toast.error(actionFailed(editing === 'new' ? 'add that template' : 'save that template', e)); }
    finally { saving = false; }
  }

  async function duplicateTemplate(t) {
    try {
      const copy = {
        key: 'tpl-' + Math.random().toString(36).slice(2, 8),
        label: (t.label || 'Template') + ' copy',
        body: t.body
      };
      await patchData(() => ({ templates: [...baseSet(), copy] }));
      toast.success('Duplicated — edit the copy');
      startEdit(copy);
    } catch (e) { toast.error(actionFailed('duplicate that template', e)); }
  }

  async function deleteTemplate(key) {
    confirmDelete = null;
    const before = baseSet();
    const gone = before.find(t => t.key === key);
    try {
      await patchData(() => ({ templates: before.filter(t => t.key !== key) }));
      if (editing === key) cancelEdit();
      undo = { label: 'Deleted “' + (gone?.label || 'template') + '”', templates: before, verb: 'put that template back' };
      toast.undo('Removed — you can put it back', runUndo, { undoVerb: undo.verb });
    } catch (e) { toast.error(actionFailed('remove that template', e)); }
  }

  async function resetToDefaults() {
    confirmReset = false;
    const before = baseSet();
    try {
      await patchData(() => ({ templates: [] }));
      cancelEdit();
      undo = { label: 'Reset to the built-in set — ' + before.length + ' custom template' + (before.length === 1 ? '' : 's') + ' removed', templates: before, verb: 'put your templates back' };
      toast.undo('Back to the built-in templates', runUndo, { undoVerb: undo.verb });
    } catch (e) { toast.error(actionFailed('restore the built-in templates', e)); }
  }

  // Cost of a stored template as it renders for the record on screen — the
  // only number that means anything to a bill. Identity is filled first so
  // a long business name or review URL is priced at its real length.
  function rowSeg(body) {
    return smsSegments(renderTemplate(fillIdentity(body), previewCtx));
  }
  // The note says whose name the lengths were counted with — so it shows
  // only when a row actually prints a length.
  const anyLong = $derived(templates.some((t) => { const s = rowSeg(t.body); return s.segments > 1 || s.unicode; }));

  // ─── Email signature — under every curated email send ───
  let sigDraft = $state(store.emailSignature || '');
  let sigDirty = $state(false);
  $effect(() => {
    // An undo offer does not survive the sheet closing: restoring a
    // days-old snapshot over whatever has been edited since would be a
    // second destructive act wearing the word "Undo".
    if (!open) { undo = null; return; }
    if (!sigDirty) sigDraft = store.emailSignature || '';
  });
  async function saveSignature() {
    try {
      await patchData(() => ({ emailSignature: sigDraft.trim() }));
      sigDirty = false;
      toast.success('Signature saved — every email send uses it now');
    } catch (e) { toast.error(actionFailed('save your signature', e)); }
  }
</script>

<Modal bind:open title="Message templates" size="lg">
  {#snippet children()}
    <div class="te">
      <!-- ───────── Head: what this set is, and the two ways to change it ───────── -->
      <header class="te-head">
        <div class="te-headline">
          <p class="te-sub">
            One tap fills a message and swaps the variables for the real client, job and
            amount. {usingCustom
              ? 'You’re on your own set — the built-ins are one reset away.'
              : 'You’re on the built-in set. The first edit copies it into your own.'}
          </p>
        </div>
        <div class="te-head-actions">
          {#if usingCustom}
            {#if confirmReset}
              <span class="cf">
                <span class="cf-label">Delete every custom template?</span>
                <button class="cf-go" type="button" onclick={resetToDefaults}>Reset</button>
                <button class="cf-no" type="button" onclick={() => confirmReset = false}>Keep</button>
              </span>
            {:else}
              <Button variant="ghost" size="sm" onclick={() => { confirmReset = true; confirmDelete = null; }}>
                {#snippet children()}Reset to built-ins{/snippet}
              </Button>
            {/if}
          {/if}
          <Button variant="primary" size="sm" onclick={startNew}>
            {#snippet icon()}<Icon name="plus" size={12} />{/snippet}
            {#snippet children()}New template{/snippet}
          </Button>
        </div>
      </header>

      <!-- ───────── Undo — the durable half of it. The toast fades; this
           stays until it's used, dismissed, or the sheet closes. ───────── -->
      {#if undo}
        <div class="te-undo" role="status">
          <span class="te-undo-dot" aria-hidden="true"></span>
          <span class="te-undo-label">{undo.label}</span>
          <!-- runUndo re-throws so the TOAST's Undo button can stay alive on
               failure; the inline one has already been told by the error
               toast, so it swallows the rejection. -->
          <button class="te-undo-go" type="button" onclick={() => runUndo().catch(() => {})}>Undo</button>
          <button class="te-undo-x" type="button" onclick={() => undo = null} aria-label="Dismiss">
            <Icon name="close" size={11} />
          </button>
        </div>
      {/if}

      <!-- ───────── Variable legend. While writing it sits under the message
           box, where a tap drops a token at the cursor; browsing, it is one
           line that opens — eleven chips were the whole first screen on a
           phone, above the templates you came to see. ───────── -->
      {#snippet legend()}
      <section class="te-vars">
          {#snippet varChips(list)}
            <ul class="var-list">
              {#each list as v (v.token)}
                <li>
                  {#if editing}
                    <button class="var-chip is-btn" type="button" onclick={() => insertVar(v.token)} title="{v.fills} — insert at the cursor" aria-label="Insert {v.token}, {v.fills}">
                      <code>{v.token}</code>
                      <span class="var-fills">{v.fills}</span>
                      <span class="var-plus" aria-hidden="true"><Icon name="plus" size={9} /></span>
                    </button>
                  {:else}
                    <span class="var-chip">
                      <code>{v.token}</code>
                      <span class="var-fills">{v.fills}</span>
                    </span>
                  {/if}
                </li>
              {/each}
            </ul>
          {/snippet}
          <div class="te-vars-group">
            <span class="te-vars-label">About them — filled per send from the client and job</span>
            {@render varChips(VARS)}
          </div>
          <div class="te-vars-group">
            <span class="te-vars-label">About your business — filled from Settings, so a rename never rewrites a template</span>
            {@render varChips(IDVARS)}
          </div>
        </section>
      {/snippet}
      {#if !editing}
        {#if varsOpen}
          {@render legend()}
        {:else}
          <button class="te-vars-peek" type="button" onclick={() => varsOpen = true} aria-expanded="false">
            <span>What <code>{'{name}'}</code>, <code>{'{total}'}</code> and the other curly words fill in</span>
            <Icon name="chevron-down" size={12} />
          </button>
        {/if}
      {/if}

      <!-- ───────── Editor ───────── -->
      {#if editing}
        <section class="te-edit">
          <header class="tee-head">
            <h4>{editing === 'new' ? 'New template' : 'Editing “' + (draft.label || 'untitled') + '”'}</h4>
            <button class="tee-close" type="button" onclick={cancelEdit} aria-label="Close editor"><Icon name="close" size={12} /></button>
          </header>

          <label class="te-field">
            <span>Label</span>
            <input type="text" bind:value={draft.label} placeholder="e.g. On the way" use:autofocus={editing === 'new'} />
          </label>

          <label class="te-field">
            <span>Message</span>
            <textarea
              bind:this={bodyEl}
              rows="4"
              bind:value={draft.body}
              placeholder={'Hi {name}, just heading out to your place now.'}
              onfocus={syncCaret}
              onclick={syncCaret}
              onkeyup={syncCaret}
              onselect={syncCaret}
            ></textarea>
          </label>
          <p class="te-hint">Tap a variable to drop it in at the cursor.</p>
          {@render legend()}

          {#if unknownVars.length > 0}
            <p class="te-warn">
              <span class="warn-dot" data-tone="red" aria-hidden="true"></span>
              <span>{unknownVars.join(', ')} {unknownVars.length === 1 ? 'isn’t' : 'aren’t'} a known variable —
              {unknownVars.length === 1 ? 'it' : 'they'} will go out to the customer exactly like that, braces and all.</span>
            </p>
          {/if}

          {#if emptyVars.length > 0}
            <p class="te-warn">
              <span class="warn-dot" data-tone="amber" aria-hidden="true"></span>
              <span>{subject ? subject.who : 'This record'} has no {emptyVars.join(' or ')} on file, so {emptyVars.length === 1 ? 'it renders' : 'they render'} as
              nothing. Step through a few people below before you save.</span>
            </p>
          {/if}

          <!-- Live preview — the real rendered string, for a real record,
               with the real cost. -->
          <div class="te-preview">
            <div class="tep-head">
              <div class="tep-who">
                <span class="tep-label">Preview as</span>
                {#if subject}
                  <span class="tep-name" title={subject.who}>{subject.who}</span>
                  <span class="tep-when" title={subject.when}>{subject.when}</span>
                {:else}
                  <span class="tep-name">Jane Robertson</span>
                  <span class="tep-when">sample — no clients on file yet</span>
                {/if}
              </div>
              {#if previewSubjects.length > 1}
                <div class="tep-nav">
                  <button type="button" onclick={() => stepSubject(-1)} aria-label="Previous record"><Icon name="chevron-up" size={11} /></button>
                  <span class="tep-count num">{subjectIdx + 1}/{previewSubjects.length}</span>
                  <button type="button" onclick={() => stepSubject(1)} aria-label="Next record"><Icon name="chevron-down" size={11} /></button>
                </div>
              {/if}
            </div>

            <div class="tep-bubble">
              {#if preview.trim()}{preview}{:else}<span class="tep-empty">Type a message to see it rendered.</span>{/if}
            </div>

            <!-- What it costs. SMS bills per segment, and unicode quietly
                 cuts the segment down from 160 characters to 70. -->
            <p class="tep-cost" class:warn={previewSeg.segments > 1}>
              <span class="num">{previewSeg.chars}</span> characters ·
              <span class="num">{previewSeg.segments}</span> {previewSeg.segments === 1 ? 'text' : 'texts'} per person
              {#if previewSeg.unicode}
                — an emoji or curly quote makes each text hold 70 characters instead of 160
              {:else if previewSeg.segments > 1}
                — over 160 characters, so it bills as {previewSeg.segments} texts
              {:else}
                — under 160 characters, one text
              {/if}
            </p>
          </div>

          <div class="te-edit-actions">
            {#if editing !== 'new'}
              {#if confirmDelete === editing}
                <span class="cf">
                  <span class="cf-label">Delete “{draft.label || 'this'}”?</span>
                  <button class="cf-go" type="button" onclick={() => deleteTemplate(editing)}>Delete</button>
                  <button class="cf-no" type="button" onclick={() => confirmDelete = null}>Keep</button>
                </span>
              {:else}
                <button class="te-del" type="button" onclick={() => confirmDelete = editing}>
                  <Icon name="trash" size={11} /> Delete
                </button>
              {/if}
            {/if}
            <span class="te-spacer"></span>
            <Button variant="ghost" size="sm" onclick={cancelEdit}>{#snippet children()}Cancel{/snippet}</Button>
            <Button variant="primary" size="sm" loading={saving} disabled={!draft.label.trim() || !draft.body.trim()} onclick={saveDraft}>
              {#snippet icon()}<Icon name="check" size={12} />{/snippet}
              {#snippet children()}{editing === 'new' ? 'Add template' : 'Save changes'}{/snippet}
            </Button>
          </div>
        </section>
      {/if}

      <!-- ───────── The library ───────── -->
      <section class="te-lib">
        <header class="te-lib-head">
          <span class="te-lib-title">Library <span class="dim num">· {templates.length}</span></span>
          {#if subject && anyLong}
            <span class="te-lib-note">Lengths counted with {subject.who}'s details</span>
          {/if}
        </header>
        {#if templates.length === 0}
          <p class="te-empty">No templates yet. Add one, or reset to the built-in set.</p>
        {:else}
          <ul class="te-list">
            {#each templates as t (t.key)}
              {@const s = rowSeg(t.body)}
              <li class="te-row" class:active={editing === t.key}>
                <button class="te-main" type="button" onclick={() => startEdit(t)} title="Edit this template">
                  <span class="te-label-row">
                    <span class="te-label">{t.label}</span>
                    {#if s.segments > 1 || s.unicode}
                      <span class="te-seg num" class:hot={s.segments > 2}>
                        {s.segments} texts long{#if s.unicode}{' · '}curly quote or dash{/if}
                      </span>
                    {/if}
                  </span>
                  <!-- One unbroken line: any newline between the blocks would
                       render as a stray space inside the sentence. -->
                  <span class="te-body">{#each segmentsOf(t.body) as p, i (i)}{#if p.t === 'text'}{p.v}{:else}<span class="tok" class:unknown={p.t === 'unknown'}>{p.v}</span>{/if}{/each}</span>
                </button>
                <div class="te-actions">
                  {#if confirmDelete === t.key}
                    <span class="cf">
                      <span class="cf-label">Delete?</span>
                      <button class="cf-go" type="button" onclick={() => deleteTemplate(t.key)}>Delete</button>
                      <button class="cf-no" type="button" onclick={() => confirmDelete = null}>Keep</button>
                    </span>
                  {:else}
                    <button class="te-act te-act-edit" type="button" onclick={() => startEdit(t)} title="Edit" aria-label="Edit {t.label}">
                      <Icon name="edit" size={12} />
                    </button>
                    <button class="te-act" type="button" onclick={() => duplicateTemplate(t)} title="Duplicate" aria-label="Duplicate {t.label}">
                      <Icon name="copy" size={12} />
                    </button>
                    <button class="te-act danger" type="button" onclick={() => { confirmDelete = t.key; confirmReset = false; }} title="Delete" aria-label="Delete {t.label}">
                      <Icon name="trash" size={12} />
                    </button>
                  {/if}
                </div>
              </li>
            {/each}
          </ul>
        {/if}
      </section>

      <!-- Email signature — one block, every invoice/quote/receipt/reply
           email carries it. Multi-line: name, phone, website, the works. -->
      <section class="te-sig">
        <div class="te-sig-head">
          <h4>Email signature</h4>
          <span class="te-sig-sub">Closes every curated email (invoices, quotes, receipts, hub replies).</span>
        </div>
        <textarea
          rows="3"
          bind:value={sigDraft}
          oninput={() => sigDirty = true}
          placeholder={`${ownerName()} — ${businessName()}\n${bizPhone()} · ${bizWebsite()}`}
        ></textarea>
        {#if sigDirty}
          <div class="te-sig-actions">
            <Button variant="ghost" size="sm" onclick={() => { sigDraft = store.emailSignature || ''; sigDirty = false; }}>
              {#snippet children()}Cancel{/snippet}
            </Button>
            <Button variant="primary" size="sm" onclick={saveSignature}>
              {#snippet children()}Save signature{/snippet}
            </Button>
          </div>
        {/if}
      </section>
    </div>
  {/snippet}

  {#snippet footer()}
    <Button variant="ghost" size="md" onclick={() => open = false}>{#snippet children()}Close{/snippet}</Button>
  {/snippet}
</Modal>

<style>
  .te { display: flex; flex-direction: column; gap: var(--s-4); }

  /* ───────── Head ───────── */
  .te-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--s-3);
    flex-wrap: wrap;
  }
  .te-headline { min-width: 0; flex: 1; }
  .te-sub { margin: 0; font-size: var(--t-xs); color: var(--ink-2); max-width: 52ch; line-height: 1.55; }
  .te-head-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }

  /* ───────── Undo strip ─────────
     Flat, hairline, one cobalt dot. Sits under the head so it is on screen
     the moment something is removed. */
  .te-undo {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 8px 7px 12px;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    background: transparent;
  }
  .te-undo-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--cwc-cobalt); flex: none;
  }
  .te-undo-label {
    font-size: var(--t-label); font-weight: 500; color: var(--ink-2);
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    flex: 1;
  }
  .te-undo-go {
    appearance: none;
    border: 1px solid var(--line-2);
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--cwc-cobalt-2);
    font: inherit; font-size: var(--t-label); font-weight: 600;
    padding: 4px 12px;
    cursor: pointer; flex: none;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .te-undo-go:hover { background: rgba(15, 23, 42, 0.06); border-color: var(--accent-edge); }
  .te-undo-x {
    appearance: none;
    width: 24px; height: 24px;
    display: inline-flex; align-items: center; justify-content: center;
    background: transparent; border: none; border-radius: var(--r-sm);
    color: var(--ink-3); cursor: pointer; flex: none;
    transition: color var(--d-fast) var(--ease-out);
  }
  .te-undo-x:hover { color: var(--ink-0); }

  /* ───────── Variable legend ─────────
     An open ruled strip, not a card. While the editor is up each chip is a
     button that inserts at the caret; otherwise it's a plain fact. */
  .te-vars {
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
  }
  .te-vars-peek {
    appearance: none; display: flex; align-items: center; justify-content: space-between; gap: var(--s-2);
    width: 100%; min-height: 44px; padding: 10px 12px; text-align: left;
    background: none; border: 1px solid var(--line); border-radius: var(--r-md, 10px);
    font: inherit; font-size: var(--t-sm, 13px); color: var(--ink-2); cursor: pointer;
  }
  .te-vars-peek code { color: var(--cwc-cobalt-2); font-size: 0.95em; }
  .te-vars-peek :global(svg) { flex-shrink: 0; color: var(--ink-3); }
  @media (hover: hover) { .te-vars-peek:hover { color: var(--ink-1); border-color: var(--line-strong, var(--line)); } }
  .te-vars-group { display: flex; flex-direction: column; gap: var(--s-2); }
  .te-vars-label { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); letter-spacing: 0; }
  .var-list { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
  .var-chip {
    display: inline-flex;
    align-items: baseline;
    gap: 7px;
    padding: 5px 10px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    white-space: nowrap;
  }
  .var-chip code {
    font-family: var(--font-mono);
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
  }
  .var-fills { color: var(--ink-3); }
  .var-chip.is-btn {
    cursor: pointer;
    transition: border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .var-chip.is-btn:hover { border-color: var(--accent-edge); background: rgba(15, 23, 42, 0.048); }
  .var-plus { color: var(--ink-3); display: inline-flex; align-self: center; }
  .var-chip.is-btn:hover .var-plus { color: var(--cwc-cobalt-2); }

  /* ───────── Editor ─────────
     The active workspace steps its hairline up. No rail, no tinted wash. */
  .te-edit {
    padding: var(--s-3) var(--s-4);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    background: rgba(15, 23, 42, 0.024);
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
  }
  .tee-head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-2); }
  .te-edit h4 {
    font-size: var(--t-sm);
    font-weight: 600;
    letter-spacing: 0;
    color: var(--ink-0);
    margin: 0;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tee-close {
    appearance: none;
    width: 26px; height: 26px;
    display: inline-flex; align-items: center; justify-content: center;
    background: transparent; border: none; border-radius: var(--r-md);
    color: var(--ink-3); cursor: pointer; flex: none;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .tee-close:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); }

  .te-field { display: flex; flex-direction: column; gap: 4px; }
  .te-field span {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    letter-spacing: 0;
  }
  .te-field input, .te-field textarea {
    appearance: none;
    background: var(--bg-0);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-sm);
    padding: 9px 11px;
    line-height: 1.55;
    resize: vertical;
    outline: none;
    transition: border-color var(--d-fast) var(--ease-out), box-shadow var(--d-fast) var(--ease-out);
  }
  .te-field input:focus, .te-field textarea:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-fill);
  }
  .te-hint { margin: -6px 0 0; font-size: var(--t-label); font-weight: 500; color: var(--ink-3); }

  /* Warnings — a stated consequence with one semantic dot. */
  .te-warn {
    margin: 0;
    display: flex;
    align-items: flex-start;
    gap: 7px;
    font-size: var(--t-label);
    font-weight: 500;
    line-height: 1.5;
    color: var(--ink-2);
  }
  .warn-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-4);
    flex: none;
    margin-top: 5px;
  }
  .warn-dot[data-tone="red"]   { background: var(--red); }
  .warn-dot[data-tone="amber"] { background: var(--amber); }

  /* ───────── Preview ─────────
     The rendered string as it will actually arrive, for a real record, with
     the same segment maths the composer and campaign blaster run. */
  .te-preview {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .tep-head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); min-width: 0; }
  .tep-who { display: flex; align-items: baseline; gap: 7px; min-width: 0; }
  .tep-label { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); letter-spacing: 0; flex: none; }
  .tep-name {
    font-size: var(--t-label); font-weight: 600; color: var(--ink-1);
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .tep-when {
    font-size: var(--t-label); font-weight: 500; color: var(--ink-3);
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .tep-nav { display: flex; align-items: center; gap: 2px; flex: none; }
  .tep-nav button {
    appearance: none;
    width: 24px; height: 24px;
    display: inline-flex; align-items: center; justify-content: center;
    background: transparent; border: 1px solid var(--line); border-radius: var(--r-sm);
    color: var(--ink-3); cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .tep-nav button:hover { color: var(--ink-0); border-color: var(--line-2); }
  .tep-count { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); padding: 0 4px; }

  .tep-bubble {
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-md) var(--r-md) var(--r-md) var(--r-sm);
    background: var(--bg-3);
    font-size: var(--t-sm);
    color: var(--ink-1);
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .tep-empty { color: var(--ink-3); }
  .tep-cost {
    margin: 0;
    font-size: var(--t-label);
    font-weight: 500;
    line-height: 1.5;
    color: var(--ink-3);
  }
  .tep-cost.warn { color: var(--ink-2); }
  .tep-cost .num { color: var(--ink-1); font-weight: 600; }

  .te-edit-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .te-spacer { flex: 1; }
  .te-del {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-3);
    font: inherit; font-size: var(--t-label); font-weight: 500;
    padding: 6px 11px;
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .te-del:hover { color: var(--red); border-color: color-mix(in srgb, var(--red) 40%, transparent); }

  /* ───────── Inline confirm — the only delete path ─────────
     Replaces the action in place. Flat, hairline, one red word; no gradient
     capsule and no browser confirm() to click through on autopilot. */
  .cf {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 4px 3px 10px;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    background: transparent;
    white-space: nowrap;
  }
  .cf-label { font-size: var(--t-label); font-weight: 500; color: var(--ink-2); }
  .cf-go, .cf-no {
    appearance: none;
    border: 1px solid var(--line);
    border-radius: var(--r-sm);
    background: transparent;
    font: inherit; font-size: var(--t-label); font-weight: 600;
    padding: 4px 10px;
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .cf-go { color: var(--red); border-color: color-mix(in srgb, var(--red) 35%, transparent); }
  .cf-go:hover { background: color-mix(in srgb, var(--red) 12%, transparent); }
  .cf-no { color: var(--ink-2); }
  .cf-no:hover { color: var(--ink-0); border-color: var(--line-2); background: rgba(15, 23, 42, 0.06); }

  /* ───────── Library ───────── */
  .te-lib { display: flex; flex-direction: column; gap: var(--s-2); }
  .te-lib-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-2);
    padding-bottom: 6px;
    border-bottom: 1px solid var(--line);
  }
  .te-lib-title { font-size: var(--t-label); font-weight: 600; color: var(--ink-2); letter-spacing: 0; }
  .te-lib-note {
    font-size: var(--t-label); font-weight: 500; color: var(--ink-3);
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .dim { color: var(--ink-3); font-weight: 500; }
  .te-empty { margin: 0; font-size: var(--t-xs); color: var(--ink-3); }

  .te-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .te-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--s-3);
    align-items: center;
    padding: var(--s-2) var(--s-2) var(--s-2) 2px;
    border-radius: var(--r-md);
    transition: background var(--d-fast) var(--ease-out);
  }
  .te-row + .te-row { border-top: 1px solid var(--line); }
  .te-row:hover { background: rgba(15, 23, 42, 0.036); }
  .te-row.active { background: rgba(15, 23, 42, 0.048); box-shadow: inset 2px 0 0 var(--cwc-cobalt); }
  .te-main {
    appearance: none;
    background: transparent;
    border: none;
    padding: 0 0 0 var(--s-2);
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .te-label-row { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
  .te-label {
    font-size: var(--t-sm); font-weight: 600; color: var(--ink-0);
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  /* Cost only appears when it is news: one segment is the silent default. */
  .te-seg {
    font-size: var(--t-xs); font-weight: 600; color: var(--ink-3);
    white-space: nowrap; flex: none;
  }
  .te-seg.hot { color: var(--ink-0); font-weight: 600; }
  .te-body {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Variables read as variables even in the collapsed row. */
  .tok { color: var(--cwc-cobalt-2); font-family: var(--font-mono); font-size: var(--t-xs); }
  .tok.unknown { color: var(--red); }

  .te-actions { display: flex; gap: 4px; align-items: center; }
  .te-act {
    appearance: none;
    width: 30px; height: 30px;
    border-radius: var(--r-md);
    background: transparent;
    border: 1px solid transparent;
    color: var(--ink-3);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .te-act:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); border-color: var(--line); }
  .te-act.danger:hover { color: var(--red); border-color: color-mix(in srgb, var(--red) 35%, transparent); background: transparent; }

  /* ───────── Signature ───────── */
  .te-sig {
    display: flex; flex-direction: column; gap: 8px;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
  }
  .te-sig-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
  .te-sig h4 { margin: 0; font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .te-sig-sub { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); }
  .te-sig textarea {
    appearance: none;
    background: var(--bg-0);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit; font-size: var(--t-sm);
    padding: 9px 11px; line-height: 1.55; resize: vertical;
    outline: none;
    transition: border-color var(--d-fast) var(--ease-out), box-shadow var(--d-fast) var(--ease-out);
  }
  .te-sig textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-fill); }
  .te-sig-actions { display: flex; gap: 6px; justify-content: flex-end; }

  /* ── Mobile: the sheet is narrow; every control reaches a tap target ── */
  @media (max-width: 720px) {
    .te-head { flex-direction: column; align-items: stretch; }
    .te-head-actions { justify-content: flex-start; }
    .var-chip { min-height: 40px; align-items: center; }
    /* Writing on a phone: the tokens name themselves, so the chips drop
       their gloss and fit three or four to a row under the message. */
    .te-edit .var-fills { display: none; }
    .te-edit .var-list { gap: 6px; }
    .te-field input, .te-field textarea { min-height: 44px; }
    .te-act { width: 44px; height: 44px; }
    /* The row itself opens the editor, so a phone keeps the two actions it
       cannot reach any other way, beside the row instead of on a line of
       their own under every template. */
    .te-act-edit { display: none; }
    .te-del { min-height: 44px; }
    .cf-go, .cf-no { min-height: 40px; padding: 8px 12px; }
    .te-row { gap: var(--s-1, 4px); padding-right: 0; border-radius: 0; }
    .te-actions { gap: 0; }
    .tee-close { width: 44px; height: 44px; }
    .te-undo { flex-wrap: wrap; row-gap: 6px; }
    .te-undo-label { flex: 1 1 100%; white-space: normal; }
    .te-undo-go { min-height: 40px; padding: 8px 14px; }
    .te-undo-x { width: 40px; height: 40px; margin-left: auto; }
    /* The preview stepper is the control that makes the preview honest —
       it does not get to be a 24px target on a phone. */
    .tep-head { flex-wrap: wrap; row-gap: 6px; }
    .tep-nav button { width: 44px; height: 44px; }
    .tep-count { font-size: var(--t-label); }
  }
</style>
