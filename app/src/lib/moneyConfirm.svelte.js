// One "are you sure?" for every action that moves money in the books: marking
// a job or invoice paid or unpaid, recording a crew payout, adding or removing
// a crew extra. The check lives in the store functions themselves
// (store.svelte.js), so no screen — old, redesigned or future — can skip it.
// A caller that already showed its own confirmation (the AI's confirm cards,
// a bulk action that asked once) passes { confirmed: true }.
//
// MoneyConfirm.svelte is the dialog; it registers itself when mounted. With
// no dialog on screen (tests, server-side) the ask answers yes, so nothing
// headless ever hangs.
export const moneyAsk = $state({ open: false, title: '', body: '', confirmLabel: '', danger: false });
let resolver = null;
let mounted = 0;

export function registerMoneyDialog() { mounted++; return () => { mounted--; }; }

/** Resolves true only if the person taps the confirm button. */
export function confirmMoney({ title, body = '', confirmLabel = 'Yes, mark it', danger = false } = {}) {
  if (!mounted || typeof window === 'undefined') return Promise.resolve(true);
  if (resolver) resolver(false);           // a second ask cancels the first
  Object.assign(moneyAsk, { open: true, title, body, confirmLabel, danger });
  return new Promise((res) => { resolver = res; });
}

export function answerMoney(ok) {
  const r = resolver;
  resolver = null;
  moneyAsk.open = false;
  r?.(!!ok);
}
