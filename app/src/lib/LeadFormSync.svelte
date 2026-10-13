<script>
  // Keeps the business's public request form in step with the app: when the
  // price book, the letterhead or "show prices" changes, the public copy is
  // republished a moment later. Without this the form only refreshed when
  // someone opened its panel — fine for a list of services, not for prices a
  // customer is shown. Office only; renders nothing.
  import { store, isAdminView } from './store.svelte.js';
  import { leadFormId, formPayload, publishLeadForm } from './leadForm.js';

  let last = null;
  let timer = null;
  $effect(() => {
    // Read what the payload depends on, so the effect re-runs on any change.
    void store.settings?.pricing; void store.settings?.business; void store.settings?.leadForm; void store.settings?.referrals;
    if (!isAdminView() || !leadFormId()) return;
    let sig;
    try { sig = JSON.stringify(formPayload()); } catch { return; }
    if (last === null) { last = sig; return; }   // first look: the panel publishes on open
    if (sig === last) return;
    last = sig;
    clearTimeout(timer);
    timer = setTimeout(() => {
      publishLeadForm().catch((e) => console.warn('[leadForm] republish failed', e));
    }, 2500);
    return () => {};
  });
</script>
