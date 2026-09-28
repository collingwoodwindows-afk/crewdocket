// Sales tax by province — what a new quote or invoice adds, and what the line
// is called.
//
// A crew charges the tax of the province it works in, and one line on the
// document carries it. The rates below are the federal/harmonized rates on
// services; the provinces with their own separate sales tax (BC, SK, MB)
// start at GST alone, because whether their PST applies depends on the
// service — the owner adds it in Settings if theirs is taxable. Quebec's QST
// applies to services generally, so it starts combined.
//
// A new business's province is read at signup (functions/lib/orgs.js, via
// functions/lib/tax-regions.json, which app/scripts/tools/export-trade-packs.mjs
// writes from this file): off its phone's area code when there is one, else off
// the time zone the owner's browser reports — Canadian browsers name a
// Canadian zone (America/Edmonton, America/Halifax…). The owner can change it
// in Settings → Tax; every document keeps the rate it was issued at.
//
// Each province also carries the time zone most of it keeps (a business's
// quiet hours and "today" for quote expiry run on it); the owner can change it.
//
// Pure: no imports. Loaded by the Settings screen and the export tool.

/** @typedef {{ name: string, rate: number, label: string, timeZone: string, pst?: string }} TaxRegion */

/** @type {Readonly<Record<string, TaxRegion>>} */
export const TAX_REGIONS = Object.freeze({
  ON: { name: 'Ontario', rate: 0.13, label: 'HST', timeZone: 'America/Toronto' },
  QC: { name: 'Quebec', rate: 0.14975, label: 'GST + QST', timeZone: 'America/Toronto' },
  NS: { name: 'Nova Scotia', rate: 0.14, label: 'HST', timeZone: 'America/Halifax' },
  NB: { name: 'New Brunswick', rate: 0.15, label: 'HST', timeZone: 'America/Halifax' },
  NL: { name: 'Newfoundland and Labrador', rate: 0.15, label: 'HST', timeZone: 'America/St_Johns' },
  PE: { name: 'Prince Edward Island', rate: 0.15, label: 'HST', timeZone: 'America/Halifax' },
  MB: { name: 'Manitoba', rate: 0.05, label: 'GST', timeZone: 'America/Winnipeg', pst: 'RST' },
  SK: { name: 'Saskatchewan', rate: 0.05, label: 'GST', timeZone: 'America/Regina', pst: 'PST' },
  AB: { name: 'Alberta', rate: 0.05, label: 'GST', timeZone: 'America/Edmonton' },
  BC: { name: 'British Columbia', rate: 0.05, label: 'GST', timeZone: 'America/Vancouver', pst: 'PST' },
  YT: { name: 'Yukon', rate: 0.05, label: 'GST', timeZone: 'America/Whitehorse' },
  NT: { name: 'Northwest Territories', rate: 0.05, label: 'GST', timeZone: 'America/Edmonton' },
  NU: { name: 'Nunavut', rate: 0.05, label: 'GST', timeZone: 'America/Toronto' }
});

export const TAX_REGION_CODES = Object.freeze(Object.keys(TAX_REGIONS));

// Canadian area codes → province. 902/782 serve Nova Scotia AND Prince Edward
// Island (the larger is the guess); 867 serves all three territories (one tax).
/** @type {Readonly<Record<string, string>>} */
export const AREA_CODE_REGION = Object.freeze({
  ...Object.fromEntries(['226', '249', '289', '343', '365', '382', '416', '437', '519', '548', '613', '647', '683', '705', '742', '753', '807', '905', '942'].map((a) => [a, 'ON'])),
  ...Object.fromEntries(['263', '354', '367', '418', '438', '450', '468', '514', '579', '581', '819', '873'].map((a) => [a, 'QC'])),
  ...Object.fromEntries(['236', '250', '257', '604', '672', '778'].map((a) => [a, 'BC'])),
  ...Object.fromEntries(['368', '403', '587', '780', '825'].map((a) => [a, 'AB'])),
  ...Object.fromEntries(['306', '474', '639'].map((a) => [a, 'SK'])),
  ...Object.fromEntries(['204', '431', '584'].map((a) => [a, 'MB'])),
  ...Object.fromEntries(['428', '506'].map((a) => [a, 'NB'])),
  ...Object.fromEntries(['709', '879'].map((a) => [a, 'NL'])),
  ...Object.fromEntries(['782', '902'].map((a) => [a, 'NS'])),
  '867': 'YT'
});

// Canadian IANA zones → province. America/Toronto is also what most Quebec
// browsers report, so it reads as Ontario; America/Winnipeg covers a strip of
// north-western Ontario too. The guess is shown to the owner, who can change it.
/** @type {Readonly<Record<string, string>>} */
export const TIME_ZONE_REGION = Object.freeze({
  'America/Toronto': 'ON', 'America/Nipigon': 'ON', 'America/Thunder_Bay': 'ON', 'America/Rainy_River': 'ON', 'America/Atikokan': 'ON',
  'America/Montreal': 'QC', 'America/Blanc-Sablon': 'QC',
  'America/Halifax': 'NS', 'America/Glace_Bay': 'NS',
  'America/Moncton': 'NB',
  'America/St_Johns': 'NL', 'America/Goose_Bay': 'NL',
  'America/Winnipeg': 'MB',
  'America/Regina': 'SK', 'America/Swift_Current': 'SK',
  'America/Edmonton': 'AB',
  'America/Vancouver': 'BC', 'America/Dawson_Creek': 'BC', 'America/Fort_Nelson': 'BC', 'America/Creston': 'BC',
  'America/Whitehorse': 'YT', 'America/Dawson': 'YT',
  'America/Yellowknife': 'NT', 'America/Inuvik': 'NT',
  'America/Iqaluit': 'NU', 'America/Pangnirtung': 'NU', 'America/Rankin_Inlet': 'NU', 'America/Cambridge_Bay': 'NU', 'America/Resolute': 'NU'
});

/** The province a browser's time zone names, or '' (not a Canadian zone). */
export function regionForTimeZone(tz) {
  return TIME_ZONE_REGION[String(tz || '')] || '';
}

/** The province a phone number's area code belongs to, or '' (not Canadian / unknown). */
export function regionForPhone(phone) {
  let d = String(phone == null ? '' : phone).replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  if (d.length !== 10) return '';
  return AREA_CODE_REGION[d.slice(0, 3)] || '';
}

/** A province's starting tax, or null. */
export function taxForRegion(code) {
  const r = TAX_REGIONS[String(code || '').toUpperCase()];
  return r ? { region: String(code).toUpperCase(), rate: r.rate, label: r.label, timeZone: r.timeZone } : null;
}

/** "13% HST", "14.975% GST + QST" — how a rate reads in a sentence. */
export function taxSummary(rate, label) {
  const pct = Math.round(Number(rate) * 100000) / 1000;
  return `${pct}% ${label || 'tax'}`.trim();
}

/** Which province, if any, a stored rate + label match exactly. */
export function regionMatching(rate, label) {
  const r = Number(rate);
  return TAX_REGION_CODES.find((k) => Math.abs(TAX_REGIONS[k].rate - r) < 1e-9 && TAX_REGIONS[k].label === label) || '';
}
