// E-transfer inbox, app side: the Interac notification emails the owner's own
// Gmail forwarded (orgs/{org}/etransferInbox, written by functions
// etransferInbound). The "Match e-transfers" sheet reads them like a paste, so
// a deposit is waiting for a tap before anyone opens Gmail. Marking a row paid
// marks its email matched; nothing here marks an invoice paid by itself.
import { collection, doc, updateDoc, onSnapshot, query, where, limit } from 'firebase/firestore';
import { db, callFunction } from './firestore.js';
import { store } from './store.svelte.js';
import { DEMO } from './demo.js';
import { isInvoicePaid, documentHstRate } from './pay.js';
import { invoiceDue } from './format.js';

const org = () => store.currentUser?.org || null;

/** items: emails waiting · link: null = unknown, false = can't connect here, else { connected, lastSeen } */
export const etInbox = $state({ items: [], link: null, script: '', busy: false });

let unsub = null;
export function watchEtInbox() {
  if (DEMO) { if (!etInbox.items.length && !demoSeeded) seedDemo(); return stop; }
  const o = org();
  if (!o || unsub) return stop;
  unsub = onSnapshot(query(collection(db, 'orgs', o, 'etransferInbox'), where('status', '==', 'new'), limit(40)),
    (snap) => {
      etInbox.items = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.receivedAt || 0) - (b.receivedAt || 0));
    },
    () => { etInbox.items = []; });
  return stop;
}
function stop() { unsub?.(); unsub = null; }

/** The email's text the way the matcher reads a paste. */
export const emailText = (e) => [e.subject, e.body].filter(Boolean).join('\n');

/** Take an email out of the waiting list: 'matched' once its invoice is paid, or 'dismissed'. */
export async function settleEmail(id, status, invoiceId = null) {
  etInbox.items = etInbox.items.filter((e) => e.id !== id);
  if (DEMO || !org()) return;
  try {
    await updateDoc(doc(db, 'orgs', org(), 'etransferInbox', id), { status, handledAt: Date.now(), ...(invoiceId ? { invoiceId: String(invoiceId) } : {}) });
  } catch { /* the snapshot puts it back if the write failed */ }
}

/** Whether Gmail forwarding is on. Quietly false where the feature isn't open yet. */
export async function loadLink() {
  if (DEMO) { etInbox.link = { connected: true, lastSeen: Date.now() - 4 * 60000 }; return; }
  try {
    const r = await callFunction('etransferLink', { status: true });
    etInbox.link = { connected: !!r?.connected, lastSeen: Number(r?.lastSeen) || 0 };
  } catch { etInbox.link = false; }
}

/** A new script (and token) to paste into script.google.com. Revokes the old one. */
export async function makeScript() {
  if (DEMO) { const e = new Error('That needs your own workspace — this is the sample business.'); e.refused = true; throw e; }
  etInbox.busy = true;
  try {
    const r = await callFunction('etransferLink', {});
    etInbox.script = r?.script || '';
    etInbox.link = { connected: true, lastSeen: 0 };
  } finally { etInbox.busy = false; }
}

export async function disconnect() {
  if (DEMO) { etInbox.link = { connected: false, lastSeen: 0 }; return; }
  etInbox.busy = true;
  try {
    await callFunction('etransferLink', { revoke: true });
    etInbox.link = { connected: false, lastSeen: 0 };
    etInbox.script = '';
  } finally { etInbox.busy = false; }
}

// ─── The sample business ────────────────────────────────────────────────
// Two deposits built from the sample book's own open invoices, so the preview
// shows the real flow: one that matches exactly, one paid by a spouse whose
// amount agrees but whose name doesn't. Nothing is written anywhere.
let demoSeeded = false;
function seedDemo() {
  const open = (store.invoices || []).filter((i) => !isInvoicePaid(i));
  const nameOf = (i) => (store.clients || []).find((c) => c.id === i.clientId)?.name || i.clientName || '';
  const withName = open.filter((i) => nameOf(i).split(/\s+/).length >= 2);
  if (withName.length < 2) return;
  demoSeeded = true;
  const [a, b] = withName;
  const due = (i) => invoiceDue(i, documentHstRate(i)).toFixed(2);
  const upper = (s) => s.toUpperCase();
  const now = Date.now();
  // A person's partner pays, or a company pays from a holding account: the
  // amount agrees and the name doesn't, which is the case the sheet flags.
  const BIZ = /\b(dental|inc|ltd|condo|condominiums|property|management|group|clinic|church|school|corp|co)\b/i;
  const sender = BIZ.test(nameOf(b))
    ? nameOf(b).split(/\s+/).filter((w) => !BIZ.test(w)).map((w) => w[0]).join('').toUpperCase() + ' HOLDINGS LTD'
    : 'PAT ' + upper(nameOf(b).split(/\s+/).slice(-1)[0]);
  etInbox.items = [
    {
      id: 'demo-et-1', receivedAt: now - 52 * 60000,
      subject: `INTERAC e-Transfer: ${upper(nameOf(a))} sent you money.`,
      body: `Hi Jordan,\n${upper(nameOf(a))} sent you $${due(a)} (CAD) and the money has been automatically deposited into your bank account.\nMessage: Thanks, windows look great`
    },
    {
      id: 'demo-et-2', receivedAt: now - 9 * 60000,
      subject: `INTERAC e-Transfer: ${sender} sent you money.`,
      body: `Hi Jordan,\n${sender} sent you $${due(b)} (CAD) and the money has been automatically deposited into your bank account.`
    }
  ];
}
