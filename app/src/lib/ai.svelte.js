// AI client — talks to the aiChat / aiConfirm cloud functions.
// Maintains an in-memory conversation per browser tab (sessionStorage-
// persisted) so refreshes don't lose context.

import { getAuth } from "firebase/auth";
import { fnUrl } from "./env.js";

// Two endpoints. The project and region used to be spelled out here as a
// PROJECT/REGION pair; both now come from env.js, whose compiled fallbacks are
// the same "cwc-pro-34d0f" / "us-central1" values, so these two URLs resolve to
// the identical strings they always did.
const URL_CHAT    = fnUrl('aiChat');
const URL_CONFIRM = fnUrl('aiConfirm');

const STORAGE_KEY = "cwc_ai_thread_v1";

function loadThread() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) { return []; }
}
function saveThread(thread) {
  try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(thread.slice(-40))); } catch (_) {}
}

// Reactive state — Svelte 5 $state under the hood, wrapped so consumers can
// import a single object and bind freely.
function createAi() {
  let messages = $state(loadThread());
  let busy = $state(false);
  let error = $state(null);
  let pendingPreviews = $state([]); // [{ id, action, input, summary }]

  function _clearError() { error = null; }

  async function getAuthToken() {
    const u = getAuth().currentUser;
    if (!u) throw new Error("Not signed in");
    return await u.getIdToken();
  }

  // Add a user message (text + optional images) and call aiChat.
  // The server's response includes the assistant text + any toolEvents.
  // toolEvents with `preview: true` become pendingPreviews — the UI shows
  // a Confirm card and the user taps to execute (commit) the action.
  async function send(text, images = []) {
    if (!text && (!images || images.length === 0)) return;
    if (busy) return;
    error = null;
    const userContent = [];
    for (const img of (images || [])) {
      // img can be a data URL or { base64, media_type } pair
      const dataUrl = typeof img === "string" ? img : img?.dataUrl;
      if (!dataUrl) continue;
      const m = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
      if (!m) continue;
      userContent.push({
        type: "image",
        source: { type: "base64", media_type: m[1], data: m[2] }
      });
    }
    if (text) userContent.push({ type: "text", text });

    const userMsg = { role: "user", content: userContent };
    messages.push(userMsg);
    // Also push a UI-only mirror so the chat renders the user bubble immediately.
    saveThread(messages);
    busy = true;
    try {
      const token = await getAuthToken();
      // Build the API payload — only role+content needed by Anthropic.
      const payload = { messages: messages.map(m => ({ role: m.role, content: m.content })) };
      const r = await fetch(URL_CHAT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "authorization": "Bearer " + token
        },
        body: JSON.stringify(payload)
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        throw new Error(data?.error || ("Request failed: " + r.status));
      }
      // Mirror an assistant message into our local thread for display.
      // We DON'T include the raw tool_use blocks — the server already
      // looped through them. Just the final text + any preview events.
      const assistantUi = {
        role: "assistant",
        content: data.text ? [{ type: "text", text: data.text }] : [],
        toolEvents: data.toolEvents || [],
        usage: data.usage || null
      };
      messages.push(assistantUi);
      saveThread(messages);
      // Surface previews
      const previews = (data.toolEvents || [])
        .filter(e => e.result && e.result.preview)
        .map((e, idx) => ({
          id: `${Date.now()}-${idx}`,
          action: e.result.action,
          input: e.result.input,
          summary: e.result.summary || (e.name + ": " + JSON.stringify(e.input).slice(0, 80))
        }));
      if (previews.length > 0) {
        pendingPreviews.push(...previews);
      }
    } catch (e) {
      error = String(e?.message || e);
    } finally {
      busy = false;
    }
  }

  async function confirmAction(previewId) {
    const idx = pendingPreviews.findIndex(p => p.id === previewId);
    if (idx === -1) return;
    const p = pendingPreviews[idx];
    busy = true;
    try {
      const token = await getAuthToken();
      const r = await fetch(URL_CONFIRM, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "authorization": "Bearer " + token
        },
        body: JSON.stringify({ action: p.action, input: p.input })
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.ok) throw new Error(data?.error || ("Failed: " + r.status));
      // Remove from pending + log into thread as a system note.
      pendingPreviews.splice(idx, 1);
      messages.push({
        role: "assistant",
        content: [{ type: "text", text: `✓ ${p.summary}` }],
        confirmedAction: { action: p.action, result: data.result }
      });
      saveThread(messages);
      return data.result;
    } catch (e) {
      error = String(e?.message || e);
    } finally {
      busy = false;
    }
  }

  function cancelPreview(previewId) {
    const idx = pendingPreviews.findIndex(p => p.id === previewId);
    if (idx === -1) return;
    const p = pendingPreviews[idx];
    pendingPreviews.splice(idx, 1);
    messages.push({
      role: "assistant",
      content: [{ type: "text", text: `✗ Cancelled: ${p.summary}` }],
      cancelled: true
    });
    saveThread(messages);
  }

  function reset() {
    messages.splice(0, messages.length);
    pendingPreviews.splice(0, pendingPreviews.length);
    error = null;
    saveThread(messages);
  }

  return {
    get messages() { return messages; },
    get busy() { return busy; },
    get error() { return error; },
    get pendingPreviews() { return pendingPreviews; },
    send,
    confirmAction,
    cancelPreview,
    reset,
    clearError: _clearError
  };
}

export const ai = createAi();
