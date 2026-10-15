<script>
  // ═══ PHOTO STRIP ═══════════════════════════════════════════════════════
  // The whole job-photo surface in one self-contained component: the strip,
  // the camera, the viewer, the delete. Drop it into any drill with a record
  // id and it owns everything from there.
  //
  //   <PhotoStrip jobId={job.id} />
  //   <PhotoStrip scope="clients" recordId={client.id} title="Property photos" />
  //   <PhotoStrip prefix="photos/batches/cb_123" readonly />
  //
  // ─── WHAT IT IS BUILT FOR ───────────────────────────────────────────────
  // A cleaner standing at a window with cold hands and one bar of signal. So:
  //
  //   ONE TAP TO THE CAMERA. The primary control is a file input carrying
  //   `capture="environment"`, which on a phone skips the picker sheet and
  //   opens the rear camera directly. The library picker is a separate,
  //   quieter control — because the shot that matters is the one being taken
  //   right now, not one from the roll.
  //
  //   THE QUEUE IS VISIBLE. A photo that could not upload is not hidden and
  //   not pretended-away: it sits in the strip with an amber dot and the
  //   words "waiting for signal", and photos.js sends it by itself when the
  //   radio returns. The crew can drive away and be right.
  //
  //   NOTHING IS EVER SILENTLY LOST. Skipped files, refused files and failed
  //   files all get a named line under the strip with a reason. The one
  //   outcome this component will not produce is a photo that seemed to work.
  //
  // ─── WHAT IT DOES NOT DO ────────────────────────────────────────────────
  // Adding a photo writes NOTHING to Firestore. The photos live in Storage
  // under a path derived from the record id, so there is no document field to
  // keep in sync, no array to guard, and no way for a failed upload to leave a
  // dangling reference in `cwc/data`. `onchange` exists purely so a host that
  // WANTS a count on the record can stamp one — it is never required.
  //
  // REMOVING one is the single exception, and it is deliberate. A job photo is
  // damage-dispute evidence; the bucket has no versioning and no soft-delete
  // retention, so a deleted object used to leave no trace that it had ever
  // existed. photos.js now writes a tombstone to cwc/data BEFORE it deletes,
  // and refuses to delete if that write does not land. This component's job is
  // only to say so honestly before the tap — see the evidence line in the
  // viewer footer — and to hide the control on a photo that has settled into
  // the record (photos.js canRemovePhoto). Neither is an accusation: the crew
  // deletes mis-shots constantly and that stays one tap.

  import Icon from './Icon.svelte';
  import EmptyState from './EmptyState.svelte';
  import ConfirmInline from './ConfirmInline.svelte';
  // The overlay kernel — one scroll-lock census, one Escape stack, one Tab
  // trap, one exit ghost. The lightbox is a layer like any other and must not
  // unlock the drill behind it.
  import {
    acquireSheet, isTopSheet, trapTab, focusInto, restoreFocus, portal, spawnSheetGhost
  } from './Modal.svelte';
  import {
    resolvePrefix, listPhotos, uploadPhotos, deletePhoto, canRemovePhoto,
    onPhotoQueueChange, flushQueue, discardQueued,
    photoSize, MAX_PER_PREFIX
  } from './photos.js';
  import { viewerName } from './store.svelte.js';
  import { toast } from './toast.svelte.js';
  import { isOnline, onNetChange } from './firestore.js';

  let {
    /** Convenience for the common case — same as scope="jobs" recordId={id}. */
    jobId = '',
    /** 'jobs' | 'clients' | 'batches' | 'commercial' | 'leads' | 'quotes' */
    scope = 'jobs',
    recordId = '',
    /** Explicit prefix, if the host already built one. Wins over the above. */
    prefix = '',
    title = 'Photos',
    /** Copy for the first-run empty. Override for a non-job surface. */
    emptyHint = 'Before-and-after shots settle damage disputes, let the office check the work without driving out, and give an invoice its proof of completion.',
    /** Read-only surface (a customer-facing view, an archived record). */
    readonly = false,
    canDelete = true,
    compact = false,
    /** Thumbnails shown before the "+N more" tile. */
    previewLimit = 12,
    /** (summary) => void — { count, photos, queued, prefix }. Optional. */
    onchange = null
  } = $props();

  const prefixPath = $derived(resolvePrefix(prefix || jobId || recordId, jobId ? 'jobs' : scope));

  let photos = $state([]);
  let queued = $state([]);
  let notices = $state([]);      // skipped / failed files, named and explained
  let loading = $state(true);
  let loadError = $state('');
  let uploading = $state(false);
  let progress = $state(null);   // { done, total, pct, name }
  let expanded = $state(false);
  let online = $state(true);
  let touch = $state(false);

  let camInput = $state(null);
  let libInput = $state(null);
  let abort = null;

  // ─── Load ───────────────────────────────────────────────────────────────
  // Token-guarded: a drill that switches records mid-fetch must not paint the
  // previous job's photos into the new one.
  let loadToken = 0;

  async function load(path) {
    const mine = ++loadToken;
    if (!path) { photos = []; loading = false; loadError = ''; return; }
    loading = true;
    loadError = '';
    try {
      const list = await listPhotos(path);
      if (mine !== loadToken) return;
      photos = list;
    } catch (e) {
      if (mine !== loadToken) return;
      console.warn('[PhotoStrip] list failed', e);
      // Two different sentences, because they lead to two different actions:
      // one waits for signal, the other is worth telling Sam about.
      loadError = isOnline()
        ? "Couldn't load the photos for this record."
        : "No signal — the photos will appear when you're back in range.";
    } finally {
      if (mine === loadToken) loading = false;
    }
  }

  $effect(() => {
    const path = prefixPath;
    load(path);
  });

  // Pending uploads for THIS record, straight from the queue in photos.js —
  // which means a photo parked by a different drill (or by the previous
  // session) shows up here the moment this strip mounts.
  $effect(() => {
    const path = prefixPath;
    return onPhotoQueueChange((all) => {
      queued = path ? all.filter((q) => q.prefix === path) : [];
    });
  });

  // When the radio comes back, the queue drains on its own — re-list a moment
  // later so the parked tiles become real ones without a manual refresh.
  $effect(() => {
    let timer = null;
    const stop = onNetChange((s) => {
      const was = online;
      online = s.online;
      if (s.online && !was && prefixPath) {
        clearTimeout(timer);
        timer = setTimeout(() => load(prefixPath), 3000);
      }
    });
    return () => { clearTimeout(timer); stop(); };
  });

  $effect(() => {
    // Coarse pointer → offer the camera as the primary control. Read once on
    // mount rather than in CSS, because the two buttons need different LABELS,
    // not just different visibility.
    if (typeof window === 'undefined' || !window.matchMedia) return;
    try { touch = window.matchMedia('(hover: none)').matches; } catch (_) {}
  });

  // Cancel any in-flight upload when the strip goes away (drill closed).
  $effect(() => () => { try { abort?.abort(); } catch (_) {} });

  const total = $derived(photos.length + queued.length);
  const atCeiling = $derived(total >= MAX_PER_PREFIX);

  // One list the strip and the lightbox both walk. Real photos first in
  // chronological order, then whatever is still waiting — which is always the
  // newest thing, since it was taken seconds ago.
  const tiles = $derived([
    ...photos.map((p) => ({
      key: p.path, url: p.url, photo: p, pending: false,
      label: describe(p)
    })),
    ...queued.map((q) => ({
      key: 'q:' + q.id, url: q.previewUrl, pendingItem: q, pending: true,
      label: `${q.name || 'Photo'} — waiting for signal`
    }))
  ]);

  const shown = $derived(expanded ? tiles : tiles.slice(0, previewLimit));
  const hiddenCount = $derived(Math.max(0, tiles.length - shown.length));

  function describe(p) {
    const who = p.uploadedBy ? ` by ${p.uploadedBy}` : '';
    const when = p.uploadedAt ? ` on ${shortDate(p.uploadedAt)}` : '';
    return `Photo${who}${when}`.trim();
  }

  function shortDate(iso) {
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    } catch (_) { return ''; }
  }

  function shortTime(iso) {
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    } catch (_) { return ''; }
  }

  $effect(() => {
    onchange?.({ count: photos.length, photos, queued, prefix: prefixPath });
  });

  // ─── Add ────────────────────────────────────────────────────────────────

  function openCamera() { camInput?.click(); }
  function openLibrary() { libInput?.click(); }

  async function onPick(e) {
    const input = e.currentTarget;
    const files = input.files;
    if (!files || files.length === 0) return;
    await ingest(files);
    // Clearing the input matters: without it, picking the SAME file twice in a
    // row fires no change event the second time and the tap does nothing.
    try { input.value = ''; } catch (_) {}
  }

  async function ingest(files) {
    if (!prefixPath || uploading) return;
    uploading = true;
    notices = [];
    progress = { done: 0, total: files.length, pct: 0, name: '' };
    abort = typeof AbortController === 'function' ? new AbortController() : null;

    try {
      const res = await uploadPhotos(prefixPath, files, {
        uploadedBy: viewerName(),
        existingCount: total,
        signal: abort?.signal,
        onProgress: (p) => {
          progress = {
            done: Math.min(p.total, Math.round((p.overallPct / 100) * p.total)),
            total: p.total,
            pct: p.overallPct,
            name: p.name || ''
          };
        },
        // Paint each photo the instant it lands rather than making the crew
        // stare at a spinner until all twelve are done.
        onPhoto: (photo) => { photos = [...photos, photo]; }
      });

      const lines = [...res.skipped, ...res.failed];
      if (lines.length) notices = lines;

      if (res.queued.length) {
        const n = res.queued.length;
        toast.warn(
          n === 1
            ? "No signal — the photo is saved on this phone and uploads by itself when you're back in range."
            : `No signal — ${n} photos are saved on this phone and upload by themselves when you're back in range.`,
          { key: 'photo:queued', icon: 'cloud', duration: 9000 }
        );
        // If any of them landed durably in IndexedDB it survives a reload; if
        // not, the crew deserves to know it only lasts while the app is open.
        if (res.queued.some((q) => q.durable === false)) {
          toast.warn(
            'This browser can\'t hold photos while offline — keep the app open until they upload.',
            { key: 'photo:nodurable', icon: 'flag', duration: 10000 }
          );
        }
      }
      if (res.failed.length) {
        toast.error(res.failed[0].message, { key: 'photo:' + res.failed[0].kind });
      }
      if (res.uploaded.length && !res.failed.length && !res.queued.length) {
        toast.success(
          res.uploaded.length === 1 ? 'Photo added.' : `${res.uploaded.length} photos added.`,
          { key: 'photo:added' }
        );
      }
    } catch (e) {
      console.error('[PhotoStrip] upload run failed', e);
      toast.error("Couldn't add those photos. Try again.", { key: 'photo:run' });
    } finally {
      uploading = false;
      progress = null;
      abort = null;
    }
  }

  function cancelUpload() {
    try { abort?.abort(); } catch (_) {}
  }

  async function retryQueue() {
    const { sent } = await flushQueue({ quiet: true });
    if (sent > 0) {
      toast.success(sent === 1 ? 'Photo uploaded.' : `${sent} photos uploaded.`, { key: 'photo:flushed' });
      await load(prefixPath);
    } else {
      toast.warn("Still no signal — they'll go up on their own.", { key: 'photo:stillqueued', icon: 'cloud' });
    }
  }

  // ─── Lightbox ───────────────────────────────────────────────────────────

  let viewer = $state(-1);            // index into `tiles`, -1 = closed
  let confirmingDelete = $state(false);
  let deleting = $state(false);
  const current = $derived(viewer >= 0 && viewer < tiles.length ? tiles[viewer] : null);

  // Whether THIS viewer may take THIS photo off the record, and the sentence to
  // show when they may not. photos.js owns the rule and enforces it again on
  // the way to the bucket — this is only the affordance. A photo still parked
  // on the phone is always discardable: it never became evidence.
  const removable = $derived(
    !current                ? { ok: false, reason: 'none', message: '' } :
    current.pending         ? { ok: true,  reason: 'queued', message: '' } :
                              canRemovePhoto(current.photo)
  );

  let overlayEl = $state(null);
  let panelEl = $state(null);
  let liveOverlay = null;
  let lastFocused = null;
  let sheetToken = null;
  $effect(() => { if (overlayEl) liveOverlay = overlayEl; });

  // A scrim dismissal must be ARMED BY THE PRESS, not decided by the release.
  // Without this, a drag that starts on the photo (pinch-pan, a long-press
  // that slides, a text selection in the footer) and ends over the dark fires
  // a click on the overlay and closes the viewer — the same press-origin bug
  // Modal.svelte:399-417 documents and fixes with its own armed guard.
  let scrimArmed = false;
  function onScrimDown(e) {
    scrimArmed = e.target === e.currentTarget || e.target?.dataset?.ovl === 'scrim';
  }
  function onScrimClick(e) {
    const onScrim = e.target === e.currentTarget || e.target?.dataset?.ovl === 'scrim';
    const armed = scrimArmed;
    scrimArmed = false;
    if (onScrim && armed) closeViewer();
  }

  function openViewer(i) {
    confirmingDelete = false;
    scrimArmed = false;
    viewer = i;
  }
  function closeViewer() {
    confirmingDelete = false;
    viewer = -1;
  }
  function step(delta) {
    if (tiles.length === 0) return;
    confirmingDelete = false;
    viewer = (viewer + delta + tiles.length) % tiles.length;
  }

  // The viewer's index points into a list that shrinks under it — a delete, or
  // a queued photo turning real. Clamp rather than letting it dangle open on
  // nothing.
  $effect(() => {
    if (viewer < 0) return;
    if (tiles.length === 0) { viewer = -1; return; }
    if (viewer >= tiles.length) viewer = tiles.length - 1;
  });

  function onKey(e) {
    if (viewer < 0) return;
    if (!isTopSheet(sheetToken)) return;
    if (e.key === 'Escape') { e.preventDefault(); closeViewer(); return; }
    if (e.key === 'Tab') { trapTab(e, panelEl); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); step(1); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
  }

  // OPEN vs WHICH PHOTO. The sheet is acquired off a boolean, not off the
  // index: arrow-stepping through the strip changes `viewer` a dozen times in
  // a row, and an effect that tracked the index would release and re-acquire
  // on every press — toggling the scroll lock, and (now that the sheet owns
  // an onBack) rewinding and re-pushing a history entry per photo.
  const viewerOpen = $derived(viewer >= 0);
  $effect(() => {
    if (!viewerOpen || typeof window === 'undefined') return;
    const sheet = acquireSheet({ onBack: closeViewer });
    sheetToken = sheet.token;
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      sheetToken = null;
      sheet.release();
    };
  });

  $effect(() => {
    if (typeof document === 'undefined') return;
    if (viewer >= 0) {
      lastFocused = document.activeElement;
      focusInto(panelEl, { preferField: false });
    } else {
      restoreFocus(lastFocused);
    }
  });

  // Exit ghost — the same clone-and-play every other layer uses.
  let wasOpen = false;
  let dropGhost = null;
  $effect.pre(() => {
    if (viewer >= 0) {
      wasOpen = true;
      if (dropGhost) { dropGhost(); dropGhost = null; }
      return;
    }
    if (!wasOpen) return;
    wasOpen = false;
    dropGhost = spawnSheetGhost(liveOverlay);
  });

  async function removeCurrent() {
    const tile = current;
    if (!tile || deleting) return;
    deleting = true;
    try {
      if (tile.pending) {
        discardQueued(tile.pendingItem.id);
        toast.success('Photo discarded — it never left this phone.', { key: 'photo:discarded' });
      } else {
        // The whole row, not just the path: photos.js puts its size and the
        // time it was taken into the tombstone, and it has them right here.
        await deletePhoto(tile.photo);
        photos = photos.filter((p) => p.path !== tile.photo.path);
        toast.success('Photo deleted — the removal is on the record.', { key: 'photo:deleted' });
      }
      if (tiles.length <= 1) closeViewer();
    } catch (e) {
      toast.error(e?.message || "Couldn't delete that photo.", { key: 'photo:delfail' });
    } finally {
      deleting = false;
      confirmingDelete = false;
    }
  }
</script>

<section class="ps" class:compact aria-labelledby="ps-h-{prefixPath || 'none'}">
  <!-- Open hairline-ruled section. The photos themselves are the objects that
       get cards; the section around them is just a rule and a label. -->
  <header class="ps-head">
    <h3 class="ps-title" id="ps-h-{prefixPath || 'none'}">
      {title}
      {#if total > 0}<span class="ps-count num">{total}</span>{/if}
    </h3>

    <!-- Hidden while the empty state below shows the same two buttons —
         "Take photo · Choose" over "Take photo · Choose from library" was
         one decision asked twice. Uploading still shows Stop here. -->
    {#if !readonly && prefixPath && (uploading || loading || loadError || tiles.length > 0)}
      <div class="ps-add">
        {#if uploading}
          <button class="ps-btn ps-btn-quiet" type="button" onclick={cancelUpload}>Stop</button>
        {:else if atCeiling}
          <span class="ps-full">Full — {MAX_PER_PREFIX} max</span>
        {:else if touch}
          <button class="ps-btn ps-btn-go" type="button" onclick={openCamera}>
            <Icon name="image" size={12} /> Take photo
          </button>
          <button class="ps-btn" type="button" onclick={openLibrary}>Choose</button>
        {:else}
          <button class="ps-btn ps-btn-go" type="button" onclick={openLibrary}>
            <Icon name="plus" size={12} /> Add photos
          </button>
        {/if}
      </div>
    {/if}
  </header>

  <!-- Two inputs, deliberately. `capture` opens the rear camera with no picker
       in between; the second one is the camera roll. One input cannot be both,
       and on a job site the camera is the one that matters. -->
  {#if !readonly}
    <input
      bind:this={camInput}
      class="ps-file"
      type="file"
      accept="image/*"
      capture="environment"
      onchange={onPick}
      tabindex="-1"
      aria-hidden="true"
    />
    <input
      bind:this={libInput}
      class="ps-file"
      type="file"
      accept="image/*"
      multiple
      onchange={onPick}
      tabindex="-1"
      aria-hidden="true"
    />
  {/if}

  {#if uploading && progress}
    <!-- One cobalt rail, filling. Progress is the only moving thing on the
         panel, so it does not need a second signal to be noticed. -->
    <div class="ps-prog" role="status">
      <div class="ps-prog-bar" aria-hidden="true">
        <span class="ps-prog-fill" style="width: {Math.max(3, progress.pct)}%"></span>
      </div>
      <p class="ps-prog-text">
        {progress.total > 1 ? `Uploading ${progress.total} photos` : 'Uploading'}
        <span class="num">{progress.pct}%</span>
      </p>
    </div>
  {/if}

  {#if loading}
    <div class="ps-grid" aria-hidden="true">
      {#each [0, 1, 2] as i (i)}<div class="ps-tile ps-tile-ghost"></div>{/each}
    </div>
  {:else if loadError}
    <p class="ps-note">
      <span class="ps-dot ps-dot-warn" aria-hidden="true"></span>
      {loadError}
      <button class="ps-link" type="button" onclick={() => load(prefixPath)}>Try again</button>
    </p>
  {:else if tiles.length === 0}
    {#if readonly || !prefixPath}
      <p class="ps-note ps-note-quiet">No photos on this record.</p>
    {:else}
      <EmptyState
        icon="image"
        kind="first-run"
        {compact}
        title="No photos here yet"
        hint={emptyHint}
        actionLabel={touch ? 'Take photo' : 'Add photos'}
        onaction={touch ? openCamera : openLibrary}
        secondaryLabel={touch ? 'Choose from library' : ''}
        onsecondary={touch ? openLibrary : null}
      />
    {/if}
  {:else}
    <div class="ps-grid">
      {#each shown as tile, i (tile.key)}
        <button
          class="ps-tile"
          class:pending={tile.pending}
          type="button"
          onclick={() => openViewer(i)}
          aria-label="{tile.label} — open"
        >
          {#if tile.url}
            <img src={tile.url} alt="" loading="lazy" decoding="async" />
          {:else}
            <span class="ps-tile-blank" aria-hidden="true"><Icon name="image" size={16} /></span>
          {/if}
          {#if tile.pending}
            <span class="ps-badge" title="Waiting for signal">
              <span class="ps-dot ps-dot-warn" aria-hidden="true"></span>
              waiting
            </span>
          {/if}
        </button>
      {/each}

      {#if hiddenCount > 0}
        <button class="ps-tile ps-more" type="button" onclick={() => (expanded = true)}>
          <span class="num">+{hiddenCount}</span>
          <span class="ps-more-label">more</span>
        </button>
      {:else if expanded && tiles.length > previewLimit}
        <button class="ps-tile ps-more" type="button" onclick={() => (expanded = false)}>
          <span class="ps-more-label">Show less</span>
        </button>
      {/if}
    </div>
  {/if}

  {#if queued.length > 0 && !uploading}
    <p class="ps-note">
      <span class="ps-dot ps-dot-warn" aria-hidden="true"></span>
      <span class="num">{queued.length}</span>
      {queued.length === 1 ? 'photo is' : 'photos are'} saved on this phone, waiting for signal.
      <button class="ps-link" type="button" onclick={retryQueue}>Try now</button>
    </p>
  {/if}

  {#each notices as n, i (n.name + i)}
    <p class="ps-note">
      <span class="ps-dot ps-dot-bad" aria-hidden="true"></span>
      <span class="ps-note-name">{n.name}</span> — {n.message}
    </p>
  {/each}
</section>

{#if viewer >= 0 && current}
  <!-- Portalled to <body>: position:fixed measures against the nearest
       transformed ancestor, and drills animate. -->
  <div
    bind:this={overlayEl}
    class="pv-root"
    data-ovl="root"
    use:portal
    onpointerdown={onScrimDown}
    onclick={onScrimClick}
    role="presentation"
  >
    <div class="pv-scrim" data-ovl="scrim" aria-hidden="true"></div>
    <div
      bind:this={panelEl}
      class="pv-panel"
      data-ovl="panel"
      role="dialog"
      aria-modal="true"
      aria-label="Photo viewer"
      tabindex="-1"
    >
      <header class="pv-head">
        <p class="pv-pos">
          <span class="num">{viewer + 1}</span> of <span class="num">{tiles.length}</span>
        </p>
        <button class="pv-icon" type="button" onclick={closeViewer} aria-label="Close" title="Close (Esc)">
          <Icon name="close" size={15} />
        </button>
      </header>

      <div class="pv-stage">
        {#if tiles.length > 1}
          <button class="pv-nav pv-prev" type="button" onclick={() => step(-1)} aria-label="Previous photo">
            <Icon name="arrow-left" size={17} />
          </button>
        {/if}

        {#if current.url}
          <img class="pv-img" src={current.url} alt={current.label} />
        {:else}
          <p class="pv-blank">This photo hasn't finished uploading yet.</p>
        {/if}

        {#if tiles.length > 1}
          <button class="pv-nav pv-next" type="button" onclick={() => step(1)} aria-label="Next photo">
            <Icon name="arrow-right" size={17} />
          </button>
        {/if}
      </div>

      <footer class="pv-foot">
        <div class="pv-meta">
          {#if current.pending}
            <p class="pv-line">
              <span class="ps-dot ps-dot-warn" aria-hidden="true"></span>
              Waiting for signal — this photo is saved on this phone only.
            </p>
            <p class="pv-sub">{current.pendingItem.name} · <span class="num">{photoSize(current.pendingItem.bytes)}</span></p>
          {:else}
            <p class="pv-line">
              {current.photo.uploadedBy || 'Crew'}
              {#if current.photo.uploadedAt}· {shortTime(current.photo.uploadedAt)}{/if}
            </p>
            <p class="pv-sub">
              {#if current.photo.width}<span class="num">{current.photo.width}×{current.photo.height}</span>{' · '}{/if}
              <span class="num">{photoSize(current.photo.bytes)}</span>
            </p>
          {/if}
        </div>

        <div class="pv-acts">
          {#if !current.pending && current.url}
            <!-- A link, not a button: middle-click, "open in new tab" and
                 "save image as" all have to work — this is the URL that gets
                 attached to a damage-dispute email. -->
            <a class="pv-btn" href={current.url} target="_blank" rel="noopener noreferrer">
              <Icon name="external" size={12} /> Open
            </a>
          {/if}
          {#if !readonly && canDelete && removable.ok}
            {#if confirmingDelete}
              <ConfirmInline
                bind:open={confirmingDelete}
                label={current.pending ? 'Discard this photo?' : 'Delete this photo?'}
                confirmLabel={current.pending ? 'Discard' : 'Delete'}
                onconfirm={removeCurrent}
              />
            {:else}
              <button
                class="pv-btn pv-btn-danger"
                type="button"
                disabled={deleting}
                onclick={() => (confirmingDelete = true)}
              >
                <Icon name="trash" size={12} /> {current.pending ? 'Discard' : 'Delete'}
              </button>
            {/if}
          {/if}
        </div>

        <!-- One quiet line on its own row. It says what these photos are and
             what a removal leaves behind — nothing more. Body ink, no dot, no
             red, no capitals: it is a fact about the record, not a warning
             about the person reading it. Never shown for a parked photo, which
             never reached the bucket and is recorded nowhere. -->
        {#if !readonly && canDelete && !current.pending}
          {#if !removable.ok}
            <p class="pv-evidence">{removable.message}</p>
          {:else if confirmingDelete}
            <p class="pv-evidence">
              Photos are the record of the work, so removing one is noted with your name and the time.
            </p>
          {/if}
        {/if}
      </footer>
    </div>
  </div>
{/if}

<style>
  /* ─── Section ─────────────────────────────────────────────────────────
     Open and hairline-ruled. No panel fill, no card around the group — the
     photos are the objects, and they get the cards. */
  .ps {
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    min-width: 0;
  }
  .ps.compact { gap: var(--s-2); }

  .ps-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    padding-bottom: var(--s-2);
    border-bottom: 1px solid var(--line);
    min-width: 0;
  }
  .ps-title {
    display: flex;
    align-items: baseline;
    gap: 8px;
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-3);
    min-width: 0;
    /* Truncation rail — a host can pass any title. */
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ps-count {
    color: var(--ink-2);
    font-size: var(--t-xs);
    font-weight: 600;
    flex: none;
  }
  .ps-add { display: flex; align-items: center; gap: 6px; flex: none; }
  .ps-full { font-size: var(--t-xs); color: var(--ink-3); }

  .ps-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: transparent;
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 5px 11px;
    border-radius: var(--r-md);
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out);
  }
  /* ─── HOVER IS A MOUSE TREATMENT ──────────────────────────────────────
     iOS applies :hover on tap and leaves it lit until the next touch, so an
     ungated hover on the camera button left it looking pressed for the rest
     of the job. Every hover in this component now sits behind (hover: hover)
     with an :active twin that releases cleanly on a finger lift. */
  @media (hover: hover) {
    .ps-btn:hover { background: var(--bg-3); border-color: var(--line-3); color: var(--ink-0); }
  }
  .ps-btn:active { background: var(--bg-3); border-color: var(--line-3); color: var(--ink-0); }
  .ps-btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  /* The camera is the primary move on a job site. Cobalt wash + cobalt text —
     plain --accent under a label is 3.68:1, so the LUMINANCE step carries the
     text and the fill stays a wash. */
  .ps-btn-go {
    background: var(--accent-fill);
    border-color: var(--accent-edge);
    color: var(--cwc-cobalt-2);
  }
  @media (hover: hover) {
    .ps-btn-go:hover {
      background: var(--accent-solid);
      border-color: var(--accent-solid);
      color: #fff;
    }
  }
  .ps-btn-go:active,
  .ps-btn-go:focus-visible {
    background: var(--accent-solid);
    border-color: var(--accent-solid);
    color: #fff;
  }
  .ps-btn-quiet { color: var(--ink-2); }

  /* Visually gone, still a real focusable-by-label input. `display:none` would
     make .click() unreliable in some engines. */
  .ps-file {
    position: absolute;
    width: 1px; height: 1px;
    padding: 0; margin: -1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }

  /* ─── Progress ─────────────────────────────────────────────────────── */
  .ps-prog { display: flex; flex-direction: column; gap: 5px; }
  .ps-prog-bar {
    height: 3px;
    border-radius: 999px;
    background: var(--bg-3);
    overflow: hidden;
  }
  .ps-prog-fill {
    display: block;
    height: 100%;
    background: var(--accent);
    border-radius: 999px;
    transition: width var(--d-norm) var(--ease-out);
  }
  .ps-prog-text {
    font-size: var(--t-xs);
    color: var(--ink-3);
    display: flex;
    gap: 6px;
  }

  /* ─── The strip ────────────────────────────────────────────────────────
     Wraps rather than scrolls sideways. A horizontal strip hides photos off
     the right edge, and hidden evidence is the exact failure this feature
     exists to prevent. */
  .ps-grid {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s-2);
    min-width: 0;
  }

  .ps-tile {
    appearance: none;
    position: relative;
    width: 84px;
    height: 84px;
    flex: none;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--bg-2);
    overflow: hidden;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .ps-tile img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  @media (hover: hover) {
    .ps-tile:hover { border-color: var(--line-3); }
  }
  .ps-tile:active { border-color: var(--line-3); }
  .ps-tile:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .ps-tile.pending img { opacity: 0.55; }
  .ps-tile-blank { color: var(--ink-4); }
  .ps-tile-ghost { background: var(--bg-2); border-style: dashed; border-color: var(--line); cursor: default; }

  .ps-badge {
    position: absolute;
    left: 4px; right: 4px; bottom: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    padding: 2px 0;
    border-radius: var(--r-sm);
    background: rgba(9, 9, 11, 0.82);
    color: var(--ink-2);
    font-size: var(--t-xs);
    font-weight: 600;
  }

  .ps-more {
    flex-direction: column;
    gap: 2px;
    background: var(--bg-1);
    border-style: dashed;
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
  }
  .ps-more-label { font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; }

  /* ─── Notes ─────────────────────────────────────────────────────────── */
  .ps-note {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 6px;
    font-size: var(--t-xs);
    color: var(--ink-2);
    line-height: 1.5;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .ps-note-quiet { color: var(--ink-3); }
  .ps-note-name { color: var(--ink-1); font-weight: 600; }
  /* Tone as dots, never as a wash. */
  .ps-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    flex: none;
    align-self: center;
    background: var(--ink-4);
  }
  .ps-dot-warn { background: var(--amber); }
  .ps-dot-bad  { background: var(--red); }

  .ps-link {
    appearance: none;
    background: none;
    border: 0;
    padding: 0;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    cursor: pointer;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .ps-link:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 3px; }
  /* "Try again" / "Try now" are the recovery taps on a surface whose whole
     failure mode is no signal — they were bare inline text with zero padding,
     roughly a 16px target. Real height on touch, the underline unchanged. */
  @media (hover: none), (any-pointer: coarse) {
    .ps-link { display: inline-flex; align-items: center; min-height: 44px; }
  }

  /* ─── Lightbox ─────────────────────────────────────────────────────────
     House overlay vocabulary: same scrim, same flat elevated fill, same
     hairline, same 14px radius, same entry curve as Modal and the pickers. */
  .pv-root {
    position: fixed;
    inset: 0;
    z-index: var(--z-overlay-action);
    display: flex;
    align-items: center;
    justify-content: center;
    /* Four physical edges, four insets. Only the bottom was covered. */
    padding: var(--s-5);
    padding-top: max(var(--s-5), env(safe-area-inset-top, 0px));
    padding-right: max(var(--s-5), env(safe-area-inset-right, 0px));
    padding-bottom: max(var(--s-5), env(safe-area-inset-bottom, 0px));
    padding-left: max(var(--s-5), env(safe-area-inset-left, 0px));
  }
  .pv-scrim {
    position: absolute;
    inset: 0;
    background: rgba(7, 7, 10, 0.86);
    animation: pvScrimIn 240ms var(--ease-out) both;
  }
  .pv-panel {
    position: relative;
    display: flex;
    flex-direction: column;
    width: min(980px, 100%);
    max-height: 100%;
    background: var(--bg-2);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    box-shadow: var(--shadow-3);
    overflow: hidden;
    animation: pvIn 260ms var(--ease-out) both;
  }

  .pv-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    padding: 10px var(--s-3) 10px var(--s-4);
    border-bottom: 1px solid var(--line);
    flex: none;
  }
  .pv-pos { font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; }
  .pv-icon {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px; height: 30px;
    border-radius: var(--r-md);
    border: 1px solid var(--line-2);
    background: transparent;
    color: var(--ink-2);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .pv-icon:hover { background: var(--bg-3); color: var(--ink-0); }
  }
  .pv-icon:active { background: var(--bg-3); color: var(--ink-0); }
  .pv-icon:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

  .pv-stage {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-0);
    padding: var(--s-3);
  }
  .pv-img {
    max-width: 100%;
    max-height: min(68vh, 720px);
    object-fit: contain;
    display: block;
    border-radius: var(--r-sm);
  }
  .pv-blank { font-size: var(--t-sm); color: var(--ink-3); padding: var(--s-6) var(--s-4); text-align: center; }

  .pv-nav {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    width: 40px; height: 40px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    border: 1px solid var(--line-2);
    background: rgba(9, 9, 11, 0.72);
    color: var(--ink-1);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .pv-nav:hover { background: var(--bg-3); color: var(--ink-0); }
  }
  .pv-nav:active { background: var(--bg-3); color: var(--ink-0); }
  .pv-nav:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .pv-prev { left: var(--s-3); }
  .pv-next { right: var(--s-3); }

  .pv-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
    padding: var(--s-3) var(--s-4);
    border-top: 1px solid var(--line);
    flex: none;
    min-width: 0;
  }
  .pv-meta { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .pv-line {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-sm);
    color: var(--ink-1);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pv-sub { font-size: var(--t-xs); color: var(--ink-3); }
  .pv-acts { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

  /* The evidence line. `flex: 1 0 100%` inside the wrapping footer puts it on
     its own row under the actions, at any width, with no order juggling and
     no second media query. Quiet ink, no tone dot — the tone dots in this
     component mean "something went wrong", and nothing has. */
  .pv-evidence {
    flex: 1 0 100%;
    margin: 0;
    font-size: var(--t-xs);
    line-height: 1.5;
    color: var(--ink-3);
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .pv-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: transparent;
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 6px 12px;
    border-radius: var(--r-md);
    text-decoration: none;
    white-space: nowrap;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .pv-btn:hover { background: var(--bg-3); border-color: var(--line-3); color: var(--ink-0); }
    /* Derived from the token, not a frozen literal — the muted red moves if
       --negative ever does. */
    .pv-btn-danger:hover {
      background: color-mix(in srgb, var(--negative) 10%, transparent);
      border-color: color-mix(in srgb, var(--negative) 45%, transparent);
      color: var(--negative);
    }
  }
  .pv-btn:active { background: var(--bg-3); border-color: var(--line-3); color: var(--ink-0); }
  .pv-btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .pv-btn:disabled { opacity: 0.55; cursor: default; }
  .pv-btn-danger { color: var(--negative); border-color: color-mix(in srgb, var(--negative) 32%, transparent); }
  .pv-btn-danger:active {
    background: color-mix(in srgb, var(--negative) 10%, transparent);
    border-color: color-mix(in srgb, var(--negative) 45%, transparent);
    color: var(--negative);
  }

  @keyframes pvScrimIn { from { opacity: 0; } to { opacity: 1; } }
  @keyframes pvIn {
    from { opacity: 0; transform: scale(0.985) translateY(6px); }
    to   { opacity: 1; transform: none; }
  }
  /* app.css zeroes animation duration globally under the preference; this
     also drops the transform so nothing travels even for that zeroed frame. */
  @media (prefers-reduced-motion: reduce) {
    .pv-panel, .pv-scrim { animation: none; }
    .ps-tile:hover { transform: none; }
    .ps-prog-fill { transition: none; }
  }

  /* ─── Phone ───────────────────────────────────────────────────────────
     375px: four 76px tiles fit a row with the gutters. Every control that
     adds, views or deletes a photo clears the 44px touch floor. */
  @media (max-width: 720px) {
    .ps-tile { width: 76px; height: 76px; }
    .ps-btn { min-height: 44px; padding: 10px 16px; }
    /* THE HANDOFF. The overlay drops its padding here — which also drops the
       insets it was carrying — and the panel goes edge-to-edge with square
       corners, so the PANEL takes them over. Nothing may fall in the gap:
       without this the close × and the "3 of 7" counter render under the
       status bar and the notch on a crew phone, which is the confirmed bug
       class (chrome hides, nobody picks up the inset). The footer already
       held the bottom edge; the head and the stage were the hole. */
    .pv-root { padding: 0; }
    .pv-head {
      padding-top: calc(10px + env(safe-area-inset-top, 0px));
      padding-left: calc(var(--s-4) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-3) + env(safe-area-inset-right, 0px));
    }
    /* The prev/next arrows are absolutely positioned against this box, so
       padding walks them in off the cutout for free. */
    .pv-stage {
      padding-left: calc(var(--s-3) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-3) + env(safe-area-inset-right, 0px));
    }
    .pv-panel {
      width: 100%;
      max-height: 100%;
      height: 100%;
      border-radius: 0;
      border-left: 0;
      border-right: 0;
      animation-name: pvSheetIn;
    }
    /* 100%, not none: a tall portrait shot must stay inside the stage —
       unconstrained it would paint under the footer and hide Delete. */
    .pv-img { max-height: 100%; }
    .pv-icon { width: 44px; height: 44px; }
    .pv-nav { width: 44px; height: 44px; }
    .pv-btn { min-height: 44px; padding: 11px 18px; }
    .pv-foot {
      padding-bottom: max(var(--s-3), env(safe-area-inset-bottom, 0px));
      padding-left: calc(var(--s-4) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-4) + env(safe-area-inset-right, 0px));
    }
  }
  @keyframes pvSheetIn {
    from { opacity: 0; transform: translateY(14px); }
    to   { opacity: 1; transform: none; }
  }

  /* ─── Touch floors, keyed on the INPUT not the width ──────────────────
     The 44px bumps above live in a WIDTH query, so a 900px tablet propped on
     a tailgate — still a gloved thumb — got the 30px desktop close button and
     40px arrows. This block repeats them for any pointer that cannot hover,
     at any width. Placed last so it wins the cascade against the base rules
     it is raising. */
  @media (hover: none), (any-pointer: coarse) {
    .ps-btn { min-height: 44px; padding: 10px 16px; }
    .pv-icon { width: 44px; height: 44px; }
    .pv-nav { width: 44px; height: 44px; }
    .pv-btn { min-height: 44px; padding: 11px 18px; }
  }
</style>
