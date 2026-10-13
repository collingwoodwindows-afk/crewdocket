// stripeLink.js — minting the customer's card link, once, from anywhere.
//
// The Stripe Payment Link for an invoice used to exist only inside
// InvoiceDrill.enableCardPayment: open the drill, press the button, or the
// invoice never got one. The chase queue, which is where a bill actually
// gets chased, could only append a card link that already existed, so the
// second and third reminders went out with an e-transfer address and no way
// to pay by card at all.
//
// This is that routine with the drill's UI taken off it: no busy flag, no
// toasts, no component state. The caller owns those. What lives here is the
// part that must never fork — the endpoint, the charged amount, the patch
// onto the invoice row and the re-mint of the customer's share page.
//
// IDEMPOTENT: an invoice that already carries `stripeUrl` gets that URL back
// without a network call, so a chase rung can ask for a link on every row
// and only pay for the ones that need minting.
//
// FAILURE: throws an Error with a plain sentence on `message`, the server's
// kind on `code`, the HTTP status on `status` and the raw response text on
// `cause`, which is exactly what firestore.js actionFailed() reads. Callers
// toast `actionFailed('enable card payment', e)` and fall through to their
// existing text; nothing here half-writes an invoice.
import { patchData, mintInvoiceShare, viewerName } from './store.svelte.js';
import { getIdToken } from './firestore.js';
import { fnUrl } from './env.js';
import { DEMO } from './demo.js';
import { businessName } from './business.js';

/** An Error carrying the fields kindOf()/actionFailed() classify on. */
function linkError(message, { code = null, status = null, cause = null } = {}) {
  const e = new Error(message);
  if (code) e.code = code;
  if (status) e.status = status;
  if (cause) e.cause = cause;
  return e;
}

/**
 * MONEY. Make sure this invoice has a live card link, and return it.
 *
 * @param {object} inv the invoice row
 * @param {{due:number, clientName?:string}} opts
 *        `due` is THE CHARGE — the one figure that moves real money off a
 *        real card, so the caller passes the same number the AR list, the
 *        reminder text and the share page are quoting (invoiceDue, or
 *        invoiceBalance once a partial has landed). `clientName` prints on
 *        the Stripe receipt.
 * @returns {Promise<string|null>} the payment URL, or null in the sandbox
 *          (where card links are never minted against live Stripe keys).
 * @throws {Error} plain message; `code`, `status`, `cause` attached.
 */
export async function ensurePaymentLink(inv, { due, clientName = '' } = {}) {
  if (!inv || inv.id == null) throw linkError('That invoice could not be read', { code: 'invalid' });
  if (inv.stripeUrl) return inv.stripeUrl;
  // The sandbox has no Stripe account behind it. Returning null rather than
  // throwing lets a chase rung carry on with its e-transfer text.
  if (DEMO) return null;

  const amount = Math.round((Number(due) || 0) * 100) / 100;
  if (!(amount > 0)) throw linkError('That invoice has nothing left to charge', { code: 'invalid' });

  const idToken = await getIdToken();
  if (!idToken) throw linkError('You are signed out', { code: 'auth', status: 401 });

  // A fetch() rejection propagates untouched: it is a TypeError, which
  // kindOf() already reads as 'offline' without any help from here.
  const res = await fetch(fnUrl('stripeCreatePaymentLink'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + idToken },
    body: JSON.stringify({
      invoiceId: inv.num ?? inv.id,
      amount,
      // Customer-bound copy: the trading name resolver, never a compiled
      // business name (white-label seam, business.js).
      label: `Invoice #${inv.num ?? inv.id} — ${inv.service || businessName()}`,
      clientName: clientName || inv.billToName || ''
    })
  });

  const raw = await res.text().catch(() => '');
  let json = {};
  try { json = raw ? JSON.parse(raw) : {}; } catch { json = {}; }
  if (!res.ok || !json.ok || !json.url) {
    throw linkError('The card link could not be created', {
      code: json.code || null,
      status: res.status,
      cause: json.error || raw || null
    });
  }

  const nowIso = new Date().toISOString();
  const who = viewerName();
  await patchData((data) => ({
    invoices: (data.invoices || []).map(i => i.id === inv.id
      // A fresh link is a live one: an earlier link's "spent" stamp must not
      // make the new one read as used.
      ? { ...i, stripeUrl: json.url, stripeLinkId: json.linkId, stripeLinkActive: true, stripeLinkSettledAt: null, lastEditedAt: nowIso, lastEditedBy: who }
      : i)
  }));
  // The share page prints the Pay-by-card button off the invoice row, so it
  // is re-minted with the link on it. A share that fails to re-mint is not a
  // failed payment link: the URL is already good and is returned either way.
  try { await mintInvoiceShare(inv.num ?? inv.id); }
  catch (e) { console.warn('[stripeLink] share re-mint after card-link failed', e); }
  return json.url;
}
