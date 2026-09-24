// share.js — putting a customer link into the operator's hands.
//
// ONE routine for "mint the bundle share and get its URL onto this phone".
// ClientDrill and QuoteDrill each carried a copy of it, and both fell back to
// window.prompt() when the clipboard refused — which a standalone iOS PWA
// silently suppresses, so the operator saw a toast saying "minted" and had
// nothing to send. This module never prompts. The order is:
//
//   1. a touch device gets the native share sheet (navigator.share) — the
//      link goes straight into Messages/Mail, which is what the operator was
//      about to do by hand anyway. A dismissed sheet (AbortError) is a
//      choice, not a failure: nothing is toasted.
//   2. otherwise the clipboard, with a one-line success toast.
//   3. if the clipboard rejects (a WebView, a permissions policy, an
//      awaited mint that outlived the user gesture), the URL itself goes on
//      screen in a persistent toast with a Copy action, so the second
//      writeText runs inside a FRESH tap where it is allowed.
//
// Whether iOS rejects writeText after the awaited mint is UNVERIFIED-ON-
// DEVICE; step 3 is what makes that not matter.
//
// The mint itself may throw (no client, no active quotes): that propagates
// to the caller, which owns the busy state and the actionFailed toast.
import { mintBundleShare } from './store.svelte.js';
import { appOrigin } from './env.js';
import { toast } from './toast.svelte.js';

/** True when the device has no hover — a phone or tablet, where the native
 *  share sheet is the better landing than a clipboard nobody can see. */
function isTouchDevice() {
  try { return typeof matchMedia === 'function' && matchMedia('(hover: none)').matches; }
  catch { return false; }
}

/**
 * Hand a URL to the native share sheet. Resolves true when the sheet took
 * it (or the operator dismissed it), false when this device cannot share
 * URLs so the caller should fall through to the clipboard.
 */
async function shareUrl(url, title) {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
  try {
    if (typeof navigator.canShare === 'function' && !navigator.canShare({ url })) return false;
    await navigator.share(title ? { url, title } : { url });
    return true;
  } catch (e) {
    // The operator closed the sheet: a decision, not a failure.
    if (e && e.name === 'AbortError') return true;
    return false;
  }
}

/**
 * Put `text` on the clipboard, or on screen with a Copy action when the
 * clipboard refuses. Never throws, never prompts.
 * @returns {Promise<boolean>} true when the clipboard took it on the first try
 */
async function clipboardOrOffer(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(successMsg);
    return true;
  } catch {
    toast(text, {
      type: 'info',
      duration: 0,
      actionLabel: 'Copy',
      action: () => navigator.clipboard.writeText(text)
    });
    return false;
  }
}

/**
 * Mint (or re-mint) the client's bundle share and get its link onto this
 * device: share sheet on touch, clipboard on desktop, an on-screen Copy
 * action when the clipboard refuses. Re-running re-mints the same
 * `bundle_<clientId>` token, so the URL is stable and any recent quote edit
 * is picked up.
 *
 * @param {number|string} clientId
 * @param {number} count how many proposals the bundle carries (for the toast)
 * @returns {Promise<string>} the share URL
 * @throws whatever mintBundleShare throws (no client, nothing to bundle)
 */
export async function copyBundleLink(clientId, count) {
  const token = await mintBundleShare(clientId);
  const url = appOrigin() + '/?share=' + encodeURIComponent(token);
  const n = Number(count) || 0;
  const what = n > 0 ? `${n} proposal${n === 1 ? '' : 's'}` : 'proposals';
  if (isTouchDevice() && await shareUrl(url, `Your ${what}`)) return url;
  await clipboardOrOffer(url, `Link copied · ${what}`);
  return url;
}

/**
 * Copy any text (a phone number, an address, a link) with a "<label> copied"
 * toast, falling back to an on-screen Copy action when the clipboard refuses.
 * The shape the context rail and the palette each carried privately.
 *
 * @param {string} text
 * @param {string} label what it is, e.g. 'Phone' -> "Phone copied"
 * @returns {Promise<boolean>} true when the clipboard took it on the first try
 */
export async function copyText(text, label) {
  const s = text == null ? '' : String(text);
  if (!s) return false;
  return clipboardOrOffer(s, (label ? label + ' copied' : 'Copied'));
}
