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
  if (!after.shareId || !changed(before, after)) return;
  const ref = admin.firestore().doc(`publicShares/${after.shareId}`);
  const snap = await ref.get();
  if (!snap.exists || snap.get('org') !== event.params.org) return;
  await ref.update({ ...paymentView(after), updatedAt: Date.now() });
});

exports._paymentView = paymentView;
