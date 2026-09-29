// What a business's request form offers — the pure half of lib/leadForm.js,
// kept import-free so the test suite can run it.

// Price-book rows a customer would never ask for by name.
const NOT_A_REQUEST = /\b(minimum|trip|travel|surcharge|fee|call-?out)\b/i;

/**
 * The price book's services, in its order, as a customer would name them —
 * "Gutter cleaning · per foot" and "Gutter cleaning · standard home" are one
 * thing to ask for, and a minimum visit charge is nothing to ask for at all.
 * @param {Array<{label?: string}>} book price-book rows (catalog.livePriceBook())
 * @returns {string[]} at most 24 labels
 */
export function formServicesFrom(book) {
  const out = [];
  for (const row of Array.isArray(book) ? book : []) {
    const label = String(row?.label || '').split(/\s+[·•|–—-]\s+/)[0].trim();
    if (!label || NOT_A_REQUEST.test(label) || out.includes(label)) continue;
    out.push(label);
    if (out.length >= 24) break;
  }
  return out;
}
