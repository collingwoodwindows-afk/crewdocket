// Ask CrewDocket — the conversation engine (the assistant panel's Chat).
//
// One turn: the owner's words (and photos) go to aiChat with the whole
// conversation; the model answers or asks for tools. Read tools run right
// here against the app's own data (aiTools.js — the same numbers the screens
// show); write tools become Confirm cards; the results go back, and so on
// until the model has answered. Nothing is written until the owner taps
// Confirm (aiActions.js).
//
// THE HISTORY IS APPEND-ONLY. The model's turns come back carrying thinking
// blocks bound to everything before them, so nothing earlier is ever edited
// or removed — notes about what the owner confirmed ride on their NEXT
// message, and the business context is written once, in the first one.

import { callFunction } from './firestore.js';
import { store, viewerName } from './store.svelte.js';
import { livePriceBook } from './catalog.js';
import { todayISO } from './format.js';
import { weatherFor } from './weather.svelte.js';
import { reachOf } from './consent.js';
import { businessName, taxLabel } from './business.js';
import { hstRate } from './settings.svelte.js';
import { tradeName } from './trades.js';
import { READ_TOOLS, WRITE_TOOLS, runTool, previewFor, contextLine, stepLabel } from './aiTools.js';

const STORAGE_KEY = 'cd_ai_thread_v2';
const MAX_STEPS = 8;
const MAX_HISTORY = 76;   // the function takes 80; a new conversation starts before that

function load() {
  try {
    const raw = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
    if (raw && Array.isArray(raw.api) && Array.isArray(raw.ui)) return raw;
  } catch (_) { /* fresh */ }
  return { api: [], ui: [], notes: [] };
}

const SAY = {
  'not-configured': "The assistant isn't switched on for this account yet.",
  'ai-paused': 'The assistant is paused for a moment — try again shortly.',
  'daily-cap': "That's today's limit for the assistant — it resets tomorrow.",
  busy: 'The assistant is busy right now — try again in a minute.',
  'too-long': 'This conversation is long — start a new one with the ↺ button.',
  'too-many-images': 'That\'s a lot of photos for one conversation — start a new one with ↺.',
  'bad-image': 'That photo couldn\'t be read — try a JPEG or PNG.'
};
function sentence(e) {
  const reason = e?.details?.reason || String(e?.message || '').trim();
  return SAY[reason] || (/permission/i.test(String(e?.code)) ? 'The assistant is for the office.' : 'Couldn\'t reach the assistant — check your connection and try again.');
}

function context() {
  const settings = store.settings || {};
  const days = settings.booking && Array.isArray(settings.booking.days) ? settings.booking.days.map(Number) : null;
  return {
    clients: store.clients || [], jobs: store.jobs || [], invoices: store.invoices || [], quotes: store.quotes || [],
    leads: store.leads || [], expenses: store.expenses || [], series: store.recurringSeries || [],
    book: livePriceBook(), crew: (store.cleaners || []).map((c) => ({ name: c.name, role: c.role || 'crew' })),
    today: todayISO(), weatherFor, workdays: days,
    taxRate: (() => { try { return hstRate(); } catch { return 0.13; } })(), taxName: (() => { try { return taxLabel() || 'HST'; } catch { return 'HST'; } })(),
    blocked: (c) => reachOf({ record: c, clients: store.clients || [], leads: store.leads || [] }).blocked
  };
}

// The code that carries out a confirmed card. Fetched as soon as the
// assistant loads, not on the Confirm tap: a page opened before an app update
// would otherwise ask for a file the update replaced and get the HTML page
// back ("text/html is not a valid JavaScript MIME type").
let actionsMod = null;
const loadActions = () => (actionsMod ||= import('./aiActions.js').catch((e) => { actionsMod = null; throw e; }));
if (typeof window !== 'undefined') setTimeout(() => { loadActions().catch(() => {}); }, 400);
const STALE = /MIME type|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i;

function createAi() {
  const saved = load();
  let api = saved.api;                       // what the model sees (append-only)
  let notes = saved.notes || [];             // outcomes to tell the model with the next message
  let messages = $state(saved.ui);           // what the panel shows
  let busy = $state(false);
  let error = $state(null);
  let pendingPreviews = $state(Array.isArray(saved.pending) ? saved.pending : []);
  let configured = $state(/** @type {boolean|null} */ (null));

  function save() {
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ api, ui: messages, notes, pending: pendingPreviews })); }
    catch (_) {
      // Photos can outgrow session storage: keep the words, drop the pictures from the saved copy.
      try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ api: [], ui: messages.map((m) => ({ ...m, content: (m.content || []).filter((b) => b.type !== 'image') })), notes: [] })); } catch (_) { /* nothing */ }
    }
  }

  /** The owner's blocks onto the history — merged into a trailing user turn (tool results) so turns always alternate. */
  function pushUser(blocks) {
    const last = api[api.length - 1];
    if (last && last.role === 'user') last.content = [...last.content, ...blocks];
    else api.push({ role: 'user', content: blocks });
  }

  async function probe() {
    if (configured !== null) return configured;
    try { configured = (await callFunction('aiChat', { probe: true }))?.configured === true; }
    catch (_) { configured = false; }
    return configured;
  }

  async function send(text, images = []) {
    text = String(text || '').trim();
    if ((!text && !images?.length) || busy) return;
    if (api.length >= MAX_HISTORY) { error = SAY['too-long']; return; }
    error = null;

    const imgBlocks = [];
    for (const img of images || []) {
      const dataUrl = typeof img === 'string' ? img : img?.dataUrl;
      const m = /^data:([^;]+);base64,(.+)$/.exec(dataUrl || '');
      if (m) imgBlocks.push({ type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
    }
    const lead = [];
    if (!api.length) {
      const b = store.settings?.business || {};
      lead.push({ type: 'text', text: contextLine({ business: businessName(), trade: tradeName(), today: todayISO(), timeZone: b.timeZone, crew: (store.cleaners || []).map((c) => c.name), role: store.currentUser?.role === 'owner' ? 'owner' : (viewerName() || 'office'), autoText: store.settings?.ai?.autoConfirmText === true }) });
    }
    if (notes.length) { lead.push({ type: 'text', text: `[Since my last message: ${notes.join(' ')}]` }); notes = []; }
    pushUser([...lead, ...imgBlocks, { type: 'text', text: text || 'What do you see in this?' }]);
    messages.push({ role: 'user', content: [...imgBlocks, ...(text ? [{ type: 'text', text }] : [])] });
    messages.push({ role: 'assistant', content: [], toolEvents: [], steps: imgBlocks.length ? [`Read the ${imgBlocks.length === 1 ? 'screenshot' : imgBlocks.length + ' photos'}`] : [] });
    const ui = messages[messages.length - 1];
    busy = true;
    save();

    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        const res = await callFunction('aiChat', { messages: api });
        configured = true;
        const content = Array.isArray(res?.content) ? res.content : [];
        api.push({ role: 'assistant', content });
        const said = content.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n\n').trim();
        if (said) ui.content = [{ type: 'text', text: [ui.content[0]?.text, said].filter(Boolean).join('\n\n') }];
        const calls = content.filter((b) => b.type === 'tool_use');
        if (res?.stop !== 'tool_use' || !calls.length) break;

        const ctx = context();
        const results = [];
        for (const call of calls) {
          if (READ_TOOLS.includes(call.name)) {
            const out = runTool(call.name, call.input, ctx);
            ui.toolEvents.push({ name: call.name, input: call.input, result: out.error ? { error: out.error } : {} });
            const lbl = stepLabel(call.name, call.input, out, ctx);
            if (lbl && !(ui.steps ||= []).includes(lbl)) ui.steps.push(lbl);
            results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(out), ...(out.error ? { is_error: true } : {}) });
          } else if (WRITE_TOOLS.includes(call.name)) {
            const p = previewFor(call.name, call.input, ctx);
            if (p.ok) {
              pendingPreviews.push({ id: `${Date.now()}-${call.id}`, action: call.name, input: p.input, summary: p.summary, card: p.card || null });
              for (const r of (p.card?.rows || []).filter((r) => r.tag === 'New')) { const l = `New client: ${r.value}`; if (!(ui.steps ||= []).includes(l)) ui.steps.push(l); }
              if (p.card?.money) { const l = `Priced with ${p.card.money.taxName.replace(/ (\d)/, ' $1')}`; if (!ui.steps.includes(l)) ui.steps.push(l); }
              ui.toolEvents.push({ name: call.name, input: call.input, result: { preview: true } });
              results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify({ status: 'waiting_for_owner', card: p.summary, note: 'Not done yet: the owner sees this as a Confirm card. Tell them it is ready to confirm.' }) });
            } else {
              ui.toolEvents.push({ name: call.name, input: call.input, result: { error: p.error } });
              results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify({ error: p.error }), is_error: true });
            }
          } else {
            results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify({ error: 'Unknown tool.' }), is_error: true });
          }
        }
        api.push({ role: 'user', content: results });
        save();
        if (step === MAX_STEPS - 1) ui.content = [{ type: 'text', text: [ui.content[0]?.text, 'That took more steps than I can take at once — ask me again more specifically.'].filter(Boolean).join('\n\n') }];
      }
    } catch (e) {
      if (e?.details?.reason === 'not-configured') configured = false;
      error = sentence(e);
      if (!ui.content.length && !ui.toolEvents.length) messages.pop();
    } finally {
      busy = false;
      save();
    }
  }

  async function confirmAction(previewId) {
    const idx = pendingPreviews.findIndex((p) => p.id === previewId);
    if (idx === -1 || busy) return;
    const p = pendingPreviews[idx];
    busy = true;
    try {
      let execute;
      try { ({ execute } = await loadActions()); }
      catch (e) {
        // The app updated under this page. Keep the card (it's saved with the
        // chat) and reload onto the new version; it's still there to confirm.
        if (STALE.test(String(e?.message || e)) && !sessionStorage.getItem('cd.aiReloaded')) {
          save();
          try { sessionStorage.setItem('cd.aiReloaded', '1'); } catch (_) {}
          error = 'CrewDocket just updated — reloading. Tap Confirm again after.';
          setTimeout(() => location.reload(), 600);
          return;
        }
        throw e;
      }
      try { sessionStorage.removeItem('cd.aiReloaded'); } catch (_) {}
      const out = await execute(p.action, p.input);
      pendingPreviews.splice(pendingPreviews.findIndex((x) => x.id === p.id), 1);
      messages.push({ role: 'assistant', content: [{ type: 'text', text: `✓ ${p.summary}` }], confirmedAction: { action: p.action, message: out?.message || 'Done' } });
      notes.push(`I confirmed: ${p.summary}.`);
      save();
      return out;
    } catch (e) {
      error = String(e?.message || 'That didn\'t go through — try again.');
    } finally {
      busy = false;
    }
  }

  function cancelPreview(previewId) {
    const idx = pendingPreviews.findIndex((p) => p.id === previewId);
    if (idx === -1) return;
    const p = pendingPreviews[idx];
    pendingPreviews.splice(idx, 1);
    messages.push({ role: 'assistant', content: [{ type: 'text', text: `✗ Cancelled: ${p.summary}` }], cancelled: true });
    notes.push(`I cancelled: ${p.summary}.`);
    save();
  }

  function reset() {
    api = []; notes = [];
    messages.splice(0, messages.length);
    pendingPreviews.splice(0, pendingPreviews.length);
    error = null;
    save();
  }

  return {
    get messages() { return messages; },
    get busy() { return busy; },
    get error() { return error; },
    get pendingPreviews() { return pendingPreviews; },
    get configured() { return configured; },
    send, confirmAction, cancelPreview, reset, probe,
    clearError() { error = null; }
  };
}

export const ai = createAi();
