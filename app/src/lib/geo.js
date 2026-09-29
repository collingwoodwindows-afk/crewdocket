// Pick the right town out of open-meteo's geocoder results.
//
// "Regina" is in Saskatchewan and in Louisiana; "Richmond" is in five
// provinces. Prefer a Canadian result in the business's province, then any
// result in that province/state, then the first Canadian one, then the first.
// Coordinates are rounded to 4 places (~11 m) — plenty for a forecast.
export function pickTownMatch(results, regionName) {
  const rows = Array.isArray(results) ? results.filter(r => r && Number.isFinite(r.latitude) && Number.isFinite(r.longitude)) : [];
  if (!rows.length) return null;
  const reg = String(regionName || '').trim().toLowerCase();
  const ca = rows.filter(r => r.country_code === 'CA');
  const best = (reg && ca.find(r => String(r.admin1 || '').toLowerCase() === reg))
    || (reg && rows.find(r => String(r.admin1 || '').toLowerCase() === reg))
    || ca[0] || rows[0];
  return { lat: Math.round(best.latitude * 1e4) / 1e4, lon: Math.round(best.longitude * 1e4) / 1e4 };
}
