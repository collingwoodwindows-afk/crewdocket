// The business's request form — "ask for a quote", at a link the owner puts on
// their website, Google profile and Facebook: {origin}/r/{id} (hosting serves
// it through sharePage, so the posted link previews with the business's name;
// `/?form={id}` links handed out before keep working).
//
// The form a customer opens reads one public document, publicForms/{id}: the
// business's letterhead and the services it offers. This module writes it —
// the id is made once and kept in settings.leadForm.id; the document is
// refreshed whenever the office opens the form panel, so a renamed service or
// a new phone number reaches the form without anyone thinking about it.
// A submission goes to functions/lead-fns.js, which files it as a lead.

import { doc, setDoc } from 'firebase/firestore';
import { db } from './firestore.js';
import { store } from './store.svelte.js';
import { rawOverride, saveSettings } from './settings.svelte.js';
import { publicBusinessSnapshot } from './business.js';
import { livePriceBook } from './catalog.js';
import { formServicesFrom } from './leadFormServices.js';
import { buildFormPricing } from './leadEstimate.js';
import { appOrigin } from './env.js';
import { DEMO } from './demo.js';
import { referralConfig } from './referrals.js';

const ID_RE = /^[a-z0-9]{12,40}$/;
const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

/** The business's form id, or '' before it has one. */
export function leadFormId() {
  const id = rawOverride('leadForm.id');
  return typeof id === 'string' && ID_RE.test(id) ? id : '';
}

/** The link a customer opens, or '' before the form exists. */
export function leadFormUrl(id = leadFormId()) {
  return id ? `${appOrigin()}/r/${id}` : '';
}

/** Does the form show prices from the price book (instant estimates)? Off unless the owner turns it on. */
export function formShowsPrices() {
  return rawOverride('leadForm.showPrices') === true;
}

/** Everything the public copy carries, as one comparable value. */
/** The referral program as the public form publishes it: on, and what a friend gets — or null. */
function referralOn() {
  const cfg = referralConfig(store.settings || {});
  return cfg.on ? { friendReward: cfg.friendReward } : null;
}

export function formPayload(book = livePriceBook()) {
  const showPrices = formShowsPrices();
  return {
    business: publicBusinessSnapshot(),
    services: formServicesFrom(book),
    showPrices,
    pricing: showPrices ? buildFormPricing(book) : null,
    referral: referralOn()
  };
}

/** What the form offers: the price book's services, as a customer names them. */
export function formServices(book = livePriceBook()) {
  return formServicesFrom(book);
}

function newId(len = 16) {
  const bytes = new Uint8Array(len);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ALPHABET[b & 31]).join('');
}

/**
 * Make the form if the business has none, and bring its public copy up to
 * date. Owner/admin only (the id lives in settings). Returns the id.
 */
export async function publishLeadForm() {
  const org = store.currentUser?.org;
  if (DEMO || !org) return leadFormId();
  let id = leadFormId();
  if (!id) {
    id = newId();
    await saveSettings([{ path: 'leadForm.id', value: id }], { reason: 'Request form' });
  }
  await setDoc(doc(db, 'publicForms', id), {
    org,
    ...formPayload(),
    active: true,
    updatedAt: Date.now()
  }, { merge: true });
  return id;
}

/** Has a request ever come in through the form? */
export function formHasDelivered(leads) {
  return (Array.isArray(leads) ? leads : []).some((l) => l?._createdBy === 'leadForm');
}
