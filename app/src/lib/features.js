// What CrewDocket can actually do for a business today.
//
// A button for a feature whose server half is not deployed is a button that
// can only fail, so the screens that offer one ask here first. Flip a flag
// when the backend for it ships for every business.
//
//   cardPayments — Stripe card links on invoices (functions:
//                  stripeCreatePaymentLink + its webhook). Not deployed for
//                  CrewDocket; per-business Stripe Connect is the plan.
//
// Texting has its own live answer (comms.svelte.js inAppTexting(): does this
// business have a number) and is not a flag here.
export const FEATURES = Object.freeze({
  cardPayments: false
});
