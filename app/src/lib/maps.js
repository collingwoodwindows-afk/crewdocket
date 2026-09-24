// ─── The platform's own maps ───────────────────────────────────────────
// Every Map / Directions link in the app comes from here. This module is
// deliberately NOT business.js: business.js rides boot (main.js imports it
// before sign-in) and a maps helper has no business in front of the sign-in
// screen's first paint — the boot ceiling in scripts/mobile-standard.test.mjs
// is what noticed. Pages that link to a map import this file, which pulls
// only the two tenant readings it needs.
import { serviceArea, city } from './business.js';

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A Google Maps search URL for a customer address, qualified with the service
 * area so a bare street name resolves in the right town.
 *
 * v2's eight map links currently pass the raw address with no locality (e.g.
 * lib/ClientDrill.svelte:684, lib/JobDrill.svelte:749); the legacy app appends
 * ", Collingwood, Ontario" (src/modules/address-maps-link.js:16). This helper
 * is the legacy behaviour, tenant-aware. It skips the suffix when the address
 * already names the town, so an out-of-area job is not dragged back home.
 */
// THE PLATFORM'S OWN MAPS. On an iPhone or iPad a maps.apple.com link opens
// the Maps app straight from any browser — no Safari hop, no web map with an
// "open in app" banner — which is the phone's own answer to "take me there".
// Everywhere else (Android, a desk) Google Maps is the map people have.
// iPadOS reports itself as a Mac; the touch points give it away.
function applePlatform() {
  try {
    const ua = navigator.userAgent || '';
    if (/iPhone|iPad|iPod/.test(ua)) return true;
    return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
  } catch (_) { return false; }
}
// The query the maps app gets: the address, with the service area added when
// the address does not already name the town (see the note above).
function mapQuery(address) {
  const addr = String(address || '').trim();
  if (!addr) return '';
  const area = serviceArea();
  const town = city();
  const needsArea = area && town && !new RegExp(`\\b${escapeRe(town)}\\b`, 'i').test(addr);
  return needsArea ? `${addr}, ${area}` : addr;
}
/** A map of the address — search mode. '' for no address. */
export function mapsUrl(address) {
  const q = mapQuery(address);
  if (!q) return '';
  return applePlatform()
    ? 'https://maps.apple.com/?q=' + encodeURIComponent(q)
    : 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
}
/** Directions to the address from wherever the phone is. '' for no address. */
export function directionsUrl(address) {
  const q = mapQuery(address);
  if (!q) return '';
  return applePlatform()
    ? 'https://maps.apple.com/?daddr=' + encodeURIComponent(q)
    : 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(q);
}
