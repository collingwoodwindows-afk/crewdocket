// When a customer would like the work done, picked as they accept a quote.
// The server keeps only these keys (functions/lib/quotes.js ACCEPT_TIMINGS —
// keep the two in step; scripts/accept-timing.test.mjs holds them together).

export const ACCEPT_TIMINGS = Object.freeze([
  Object.freeze({ key: 'asap', label: 'As soon as possible', short: 'ASAP' }),
  Object.freeze({ key: 'this-week', label: 'This week', short: 'this week' }),
  Object.freeze({ key: 'next-weeks', label: 'In the next couple of weeks', short: 'next 2 weeks' }),
  Object.freeze({ key: 'flexible', label: 'Any time that suits you', short: 'any time' })
]);

/** "Wants it this week" for a quote's acceptedTiming, or '' for none. */
export function wantsItLine(key) {
  const t = ACCEPT_TIMINGS.find((x) => x.key === key);
  if (!t) return '';
  return t.key === 'flexible' ? 'Any time suits them' : `Wants it ${t.key === 'asap' ? 'ASAP' : t.short}`;
}
