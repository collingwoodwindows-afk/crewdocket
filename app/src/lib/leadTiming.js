// When a customer would like the work done — one tap on the request form.
// The server keeps only these keys (functions/lib/leads.js TIMINGS — keep the
// two lists in step; scripts/lead-timing.test.mjs holds them together).

export const LEAD_TIMINGS = Object.freeze([
  Object.freeze({ key: 'asap', label: 'As soon as possible', short: 'ASAP' }),
  Object.freeze({ key: 'this-week', label: 'This week', short: 'This week' }),
  Object.freeze({ key: 'next-weeks', label: 'In the next couple of weeks', short: 'Next 2 weeks' }),
  Object.freeze({ key: 'pricing', label: 'Just getting a price', short: 'Price only' })
]);

/** The short word a lead row shows ('ASAP'), or '' for none / unknown. */
export function timingShort(key) {
  return LEAD_TIMINGS.find((t) => t.key === key)?.short || '';
}

/** True for the answers that mean "soon" — worth a row's attention. */
export function timingUrgent(key) {
  return key === 'asap' || key === 'this-week';
}
