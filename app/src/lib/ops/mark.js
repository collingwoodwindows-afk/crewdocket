/**
 * THE CONTROL PLANE — the tenant mark.
 *
 * docs/control-plane.md §4.6, the wrong-tenant guard: "The tenant's identity
 * owns the chrome. Business name in the header at all times, plus a
 * DETERMINISTIC GLYPH AND HUE derived from `tenantId` — the ONE sanctioned
 * deviation from the single-accent law, argued explicitly: colour here is not
 * decoration, it is the pre-attentive signal that you are in a different
 * book, and IT APPEARS NOWHERE ELSE IN THE CONSOLE."
 *
 * That last clause is the contract this file exists to keep. The mark renders
 * in exactly two places — the support-session chrome and the type-to-confirm
 * dialog — and never on the fleet, never on a tenant detail header outside a
 * session, never as a per-row avatar. The moment ten of these appear in a
 * list they stop being a warning and become a colour scheme, and the guard
 * they were built for is gone.
 *
 * The worst outcome in the whole design is Sam writing tenant B's correction
 * into tenant A's book. This is one of five mechanisms against it (the others
 * are: one write session at a time enforced server-side, typing the four-char
 * shortCode, a hard reload on tenant switch, and write mode being
 * desktop-only). None of them is sufficient alone; this one's job is the
 * half-second before he clicks.
 */

/** FNV-1a. Small, stable, and — the property that matters — identical in
 *  every browser and every future rewrite, so a tenant's mark never changes
 *  under Sam. A hash whose output drifts between versions would make the
 *  signal worse than none: he would learn the wrong colour. */
function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Twelve hues at 30° spacing. Not a continuous hue wheel: adjacent tenants
 * on a 360-step wheel can land 4° apart and read as the same colour under a
 * truck windscreen, which is precisely the moment the guard is needed. Twelve
 * is the most a person can tell apart at a glance, and the founding cohort is
 * ten.
 *
 * Saturation and lightness are pinned to the CARBON "instrument" level (the
 * chroma diet, app.css) so the mark reads as part of the system and not as a
 * sticker — it is allowed to be a different hue from cobalt, it is not
 * allowed to be louder than cobalt.
 */
const HUE_STEPS = 12;

/** Geometric glyphs, not letters. A letter would be read as an initial and
 *  compete with the business name six pixels away; a shape is recognised
 *  without being read. */
const GLYPHS = ['◆', '●', '■', '▲', '▼', '◗', '◐', '⬢', '✦', '◈', '⬟', '⬣'];

/**
 * @param {string} tenantId  the minted id (`t_xxxxxxxxxx`) — never the project
 *                           id, never the business name (§2.1: nothing outside
 *                           `placement` may contain a project id, and a mark
 *                           keyed on a NAME would change when a business
 *                           rebrands, which is the one time you least want the
 *                           chrome to move).
 */
export function tenantMark(tenantId) {
  const id = String(tenantId || '');
  if (!id) return { glyph: '○', hue: 0, color: 'var(--ops-ink-3)', dim: 'transparent' };
  const h = hash32(id);
  const hue = (h % HUE_STEPS) * (360 / HUE_STEPS);
  const glyph = GLYPHS[(h >>> 8) % GLYPHS.length];
  return {
    glyph,
    hue,
    color: `hsl(${hue} 58% 62%)`,
    dim: `hsl(${hue} 58% 62% / 0.12)`,
    edge: `hsl(${hue} 58% 62% / 0.38)`
  };
}

/**
 * The four-character code typed to confirm a support write (§4.6). Real
 * records carry `identity.shortCode` and this is only the fallback for a
 * record that predates it — it is deterministic so the fallback is stable,
 * and it deliberately excludes the letters and digits people confuse under
 * pressure (I/1, O/0), because a guard that is annoying to satisfy correctly
 * is a guard people learn to satisfy carelessly.
 */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function fallbackShortCode(tenantId) {
  let h = hash32(String(tenantId || ''));
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += CODE_ALPHABET[h % CODE_ALPHABET.length];
    h = Math.floor(h / CODE_ALPHABET.length) + 7;
  }
  return out;
}

export function shortCodeOf(tenant) {
  const c = tenant?.identity?.shortCode;
  if (typeof c === 'string' && c.length >= 3) return c.toUpperCase();
  return fallbackShortCode(tenant?.tenantId);
}
