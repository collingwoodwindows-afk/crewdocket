// drafts.js — the in-progress message per thread, kept in localStorage.
//
// A mid-reply page reload or an accidental tap on another thread must not
// lose what the operator typed. The conversation pane saves on input; the
// Comms route reads the index to mark threads that hold a draft, and the
// drafts panel lists them. One key scheme, one place.
//
// localStorage can be absent (a private window, a locked-down WebView) or
// throw on touch; every read and write is wrapped so the composer works with
// no persistence at all.

export const DRAFT_PREFIX = 'cwc-v2:comms-draft:';

/** The storage key for one thread in one compose mode ('sms' | 'note'). */
export function draftKeyFor(threadId, mode) {
  return DRAFT_PREFIX + (mode || 'sms') + ':' + (threadId || 'none');
}

/** The saved draft, or '' when there is none (or no storage). */
export function loadDraft(threadId, mode) {
  try {
    return localStorage.getItem(draftKeyFor(threadId, mode)) || '';
  } catch (_) { return ''; }
}

/**
 * Save (or, for an empty text, clear) the draft, then tell the app: the
 * route's draft markers and the drafts panel listen for 'comms:draft' so
 * they never poll storage.
 */
export function saveDraft(threadId, mode, text) {
  try {
    const key = draftKeyFor(threadId, mode);
    if (text) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
  } catch (_) {}
  notifyDrafts();
}

/** Drop the draft for one thread in one mode (a send, a discard). */
export function clearDraft(threadId, mode) {
  try { localStorage.removeItem(draftKeyFor(threadId, mode)); } catch (_) {}
  notifyDrafts();
}

function notifyDrafts() {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('comms:draft'));
    }
  } catch (_) {}
}

/** Every SMS draft on this device: { [threadId]: text }. */
export function draftsIndex() {
  const out = {};
  const smsPrefix = draftKeyFor('', 'sms').replace(/none$/, '');
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(smsPrefix)) continue;
      const threadId = key.slice(smsPrefix.length);
      if (!threadId || threadId === 'none') continue;
      const text = localStorage.getItem(key) || '';
      if (text) out[threadId] = text;
    }
  } catch (_) {}
  return out;
}
