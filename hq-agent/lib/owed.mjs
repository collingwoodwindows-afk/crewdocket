/** What a customer still owes. Same rule as the app's invoiceBalance and the
 *  customer's own invoice page: money in, or a deposit marked paid. A stamped
 *  `balance` is the after-deposit figure from the quote, so it is never read. */
export function owedOf(i) {
  const total = Number(i?.total) || 0, rate = Number(i?.hstRate) || 0.13;
  const due = Number(i?.grand) > 0 ? Number(i.grand) : i?.includeHst === false ? total : total * (1 + rate);
  const pct = Number(i?.depositPct) || 0;
  const dep = i?.depositPaid === true ? (Number(i?.deposit) || (pct > 0 ? due * pct / 100 : 0)) : 0;
  return Math.max(0, Math.round((due - (Number(i?.amountPaid) || dep)) * 100) / 100);
}
