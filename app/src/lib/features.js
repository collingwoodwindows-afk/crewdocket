// What CrewDocket can actually do for a business today.
//
// A button for a feature whose server half is not deployed is a button that
// can only fail, so the screens that offer one ask here first. Flip a flag
// when the backend for it ships for every business.
//
//   cardPayments — a card DEPOSIT link minted as a customer accepts a quote
//                  (QuotePublic). Not built for CrewDocket yet.
//
// Card links on INVOICES are live per business: on once the business has
// connected its Stripe account (functions/stripe-fns.js writes
// settings.payments.card) — invoiceCardLinks() below.
//
// Texting has its own live answer (comms.svelte.js inAppTexting(): does this
// business have a number) and is not a flag here.
export const FEATURES = Object.freeze({
  cardPayments: false
});

/** Can this business send card links on invoices? (Pass store.settings.) */
export function invoiceCardLinks(settings) {
  return !!(settings && settings.payments && settings.payments.card && settings.payments.card.enabled === true);
}
