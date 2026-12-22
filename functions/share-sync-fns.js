'use strict';
// Keep a customer's invoice page in step with the books.
//
// The app re-publishes a share when the office edits an invoice in the app,
// but payment can land from anywhere: an e-transfer match, a Stripe webhook,
// a crew member's cash, a script. Without this, the customer's link kept
// saying "Amount due" for an invoice that was already paid.
//
// Only payment fields are mirrored, and only onto a share that already
// exists and belongs to the same org: this never publishes anything new.

const { onDocumentUpdated } = require('firebase-functions/v2/firestore');
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp();

const FIELDS = ['paid', 'payStatus', 'amountPaid', 'balance', 'paidAt', 'payMethod', 'depositPaid', 'depositPaidAt'];

function paymentView(inv) {
  const out = {};
  for (const k of FIELDS) if (inv[k] !== undefined) out[k] = inv[k];
  const grand = Number(inv.grand ?? inv.total) || 0;
  const isPaid = inv.paid === true || inv.payStatus === 'paid';
  if (isPaid) {
    out.paid = true;
    out.payStatus = 'paid';
    if (out.amountPaid === undefined || Number(out.amountPaid) < grand) out.amountPaid = grand;
    out.balance = 0;
  }
  return out;
}

function changed(a, b) {
  return FIELDS.some((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

exports.syncInvoiceShare = onDocumentUpdated('orgs/{org}/invoices/{id}', async (event) => {
  const before = event.data.before.data() || {};
  const after = event.data.after.data() || {};
  if (!changed(before, after)) return;
  const fs = admin.firestore();
  const view = { ...paymentView(after), updatedAt: Date.now() };
  // Every link this customer may hold: the current share, plus any older
  // token for the same invoice number (a re-mint after a failed stamp leaves
  // the first link frozen at its old state).
  const refs = new Map();
  if (after.shareId) refs.set(after.shareId, fs.doc(`publicShares/${after.shareId}`));
  const num = after.id ?? after.num;
  if (num != null) {
    const older = await fs.collection('publicShares').where('org', '==', event.params.org).where('num', '==', num).get();
    older.docs.forEach((d) => { if (d.id.startsWith('inv_')) refs.set(d.id, d.ref); });
  }
  for (const ref of refs.values()) {
    const snap = await ref.get();
    if (!snap.exists || snap.get('org') !== event.params.org) continue;
    await ref.update(view);
  }
});

exports._paymentView = paymentView;
