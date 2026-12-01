// quickAdd.js — the one list of "create / open" actions, shared by the phone
// quick-add disc (QuickAddFab) and the desktop toolbar's New menu (Shell).
//
// It lived inside QuickAddFab.svelte, which was fine while the disc was the
// only door. Desktop now opens the same list from the toolbar instead of from
// two floating cobalt discs stacked over the page's right column (they sat on
// the Needs-attention counts on every Dashboard), so the list moved here and
// both doors render it. One list means a new create action lands in both.
//
// Every row DISPATCHES; nothing here writes except the three create* calls,
// which are the same local drafts the disc always made. Nothing contacts a
// customer.
import { navigate, route } from './router.svelte.js';
import { createQuote, createInvoice, createLead } from './store.svelte.js';
import { openQuote, openInvoice, openLead } from './drills.svelte.js';
import { toast } from './toast.svelte.js';
import { actionFailed } from './firestore.js';
import { inAppTexting } from './comms.svelte.js';

function fire(evName, detail) {
  window.dispatchEvent(new CustomEvent(evName, detail ? { detail } : undefined));
}

// Day sheet + Chase queue are Calendar's sheets: open them there, navigating
// first when the operator is somewhere else.
function brainSheet(evName) {
  // GlobalSheets.svelte (in the Shell) opens these on any screen.
  window.dispatchEvent(new CustomEvent(evName));
}

// HANDSHAKE, not duplication: each contextual create dispatches a CANCELABLE
// event first. A page that wants to own its own create (its own busy guard,
// its own copy) listens, calls preventDefault(), and does the work;
// dispatchEvent returns false and we stop.
//
// WHO LISTENS:
//   quickadd:job / quickadd:client → QuickAdds.svelte, always mounted.
//   quickadd:quote / :invoice / :lead → routes/{Quotes,Invoices,Leads}, but
//     ONLY while that route is mounted. Each page has its own busy flag, and
//     the fallback below has a different one — two flags that cannot see each
//     other is a double-create waiting for a slow network, which on the ledger
//     page means two invoice numbers burned from one intent. Standing on the
//     page, the page wins.
// Everywhere else the fallback runs, so neither door ever dead-taps. The busy
// flag is module-level, so the disc and the toolbar menu share it.
let busy = false;
async function createVia(evName, run) {
  if (busy) return;
  if (!window.dispatchEvent(new CustomEvent(evName, { cancelable: true }))) return;
  busy = true;
  try { await run(); }
  catch (e) { toast.error(actionFailed('create that', e)); }
  finally { busy = false; }
}

async function newQuote() {
  // No toast: the quote sheet opening IS the answer, and a toast landed on
  // top of its close button.
  const c = await pickClient('New quote — who for?');
  if (c === null) return;   // closed the picker
  const num = await createQuote(clientFields(c));
  openQuote(num);
}
// Pick who it's for FIRST (pick:client → ClientPickSheet), then draft with
// that client already on it.
const clientFields = (c) => (c && c.id != null) ? { clientId: c.id, clientName: c.name || '', clientPhone: c.phone || '', clientEmail: c.email || '', clientAddress: c.address || '' } : {};
function pickClient(title) {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') return resolve({ id: null });
    window.dispatchEvent(new CustomEvent('pick:client', { detail: { title, onpick: resolve } }));
  });
}
async function newInvoice() {
  const c = await pickClient('New invoice — who for?');
  if (c === null) return;
  const id = await createInvoice(clientFields(c));
  openInvoice(id);
}
async function newLead() {
  const id = await createLead();
  toast.success('Lead created');
  openLead(id);
}

export const QUICK_ITEMS = {
  job:      { key: 'job',      label: 'New job',      hint: 'Schedule work',           icon: 'jobs',     onclick: () => fire('quickadd:job') },
  client:   { key: 'client',   label: 'New client',   hint: 'Add to the book',         icon: 'client',   onclick: () => fire('quickadd:client') },
  quote:    { key: 'quote',    label: 'New quote',    hint: 'Opens the builder',       icon: 'quote',    onclick: () => createVia('quickadd:quote', newQuote) },
  invoice:  { key: 'invoice',  label: 'New invoice',  hint: 'Bill without a job',      icon: 'invoices', onclick: () => createVia('quickadd:invoice', newInvoice) },
  lead:     { key: 'lead',     label: 'New lead',     hint: 'Capture an enquiry',      icon: 'leads',    onclick: () => createVia('quickadd:lead', newLead) },
  campaign: { key: 'campaign', label: 'New campaign', hint: 'Templated mass text',     icon: 'send',     onclick: () => fire('bulksms:open') },
  expense:  { key: 'expense',  label: 'Log expense',  hint: 'Materials, fuel, dump fees', icon: 'dollar', onclick: () => fire('quickadd:expense') },
  daysheet: { key: 'daysheet', label: 'Day sheet',    hint: 'Today’s stops, in order', icon: 'sun',      onclick: () => brainSheet('open:daysheet') },
  tomorrow: { key: 'tomorrow', label: 'Tomorrow',     hint: 'Confirm tomorrow’s stops', icon: 'calendar', onclick: () => brainSheet('open:nightboard') },
  chase:    { key: 'chase',    label: 'Chase queue',  hint: 'Who to follow up today', icon: 'bell',     onclick: () => brainSheet('open:chasequeue') },
  // No sparkle: without an AI key this is a lookup tool, and the sparkle is
  // kept for real AI only.
  assistant:{ key: 'assistant', label: 'Ask a question', hint: 'What’s owed, who’s booked, what’s next', icon: 'pulse', onclick: () => fire('assistant:open') }
};

// The route's own noun rises to the top of the list: on /quotes the first row
// is New quote.
const CONTEXT = {
  '/admin':    'expense',
  '/quotes':   'quote',
  '/invoices': 'invoice',
  '/leads':    'lead',
  '/clients':  'client'
};

/**
 * The phone disc's rows: the capture flows Sam reaches for from a driveway,
 * the two sheets, and (for a manager) the assistant, which has no other door
 * on a phone.
 */
export function discItems(pathname, withAssistant) {
  // Log expense rides the disc: a receipt is spent from the truck, and the
  // disc is what a manager has in their thumb there. So does New quote: the
  // neighbour who asks "what would mine cost?" is quoted from the driveway,
  // and on a phone this disc is the only create door there is.
  const base = sendable([QUICK_ITEMS.job, QUICK_ITEMS.quote, QUICK_ITEMS.client, QUICK_ITEMS.expense, QUICK_ITEMS.campaign, QUICK_ITEMS.daysheet, QUICK_ITEMS.tomorrow, QUICK_ITEMS.chase]);
  if (withAssistant) base.push(QUICK_ITEMS.assistant);
  return promote(base, pathname);
}

/**
 * The desktop toolbar's New menu: every create flow, then the two sheets.
 * (New job also has its own toolbar button beside the menu; it stays first
 * here so the menu is complete on its own.)
 */
export function toolbarItems(pathname) {
  const creates = sendable([QUICK_ITEMS.job, QUICK_ITEMS.client, QUICK_ITEMS.quote, QUICK_ITEMS.invoice, QUICK_ITEMS.lead, QUICK_ITEMS.expense, QUICK_ITEMS.campaign]);
  return [
    ...promote(creates, pathname),
    { key: 'sep-sheets', sep: true },
    QUICK_ITEMS.daysheet,
    QUICK_ITEMS.tomorrow,
    QUICK_ITEMS.chase
  ];
}

// A campaign is a group text, and group texts need the business's own texting
// number (comms.svelte.js inAppTexting) — without one, offering it from the
// + menu led to a sheet that could only refuse.
function sendable(list) {
  return inAppTexting() ? list : list.filter((it) => it.key !== 'campaign');
}

function promote(list, pathname) {
  const k = CONTEXT[pathname];
  if (!k) return list;
  const first = QUICK_ITEMS[k];
  return [first, ...list.filter(it => it.key !== first.key)];
}
