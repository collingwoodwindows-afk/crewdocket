// A customer's name typed fast on a phone often arrives all lower case:
// "hal smith" is saved as "Hal Smith" (and "o'brien" as "O'Brien"). Anything
// typed with capitals on purpose — "McKay", "DeSouza", "ABC Property Mgmt" —
// is left exactly as typed. Tested in app/scripts/names.test.mjs.
export function tidyName(s) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (t !== t.toLowerCase()) return t;
  return t.replace(/(^|[\s'’-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
}
