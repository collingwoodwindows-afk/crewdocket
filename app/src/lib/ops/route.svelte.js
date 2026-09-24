/**
 * THE CONTROL PLANE — its own tiny hash reader.
 *
 * WHY NOT IMPORT THE PRODUCT'S ROUTER: `v2/src/lib/router.svelte.js` closes
 * drills, remembers per-page scroll offsets for the tenant app's `<main>`,
 * and carries a table of drill query keys. None of that is true here, and
 * importing it would be the console's first dependency on a product module
 * that other people are actively editing. docs/control-plane.md §1.3 —
 * "Zero shared code with v2/src except pure formatters."
 *
 * It is also the difference between this directory being liftable and not.
 * Moving lib/ops + routes/ops into the `control/` Vite app of §1.1 should be
 * a directory move; one import of the product's router would make it a
 * rewrite of every screen's navigation.
 *
 * The two routers coexist happily today: both listen to `hashchange`, neither
 * writes what the other reads, and the product's router simply resolves
 * `/ops` to whatever App.svelte maps it to.
 */

const EMPTY = { section: 'fleet', tenantId: '', query: {} };

function parse() {
  if (typeof location === 'undefined') return { ...EMPTY };
  const raw = location.hash.replace(/^#/, '') || '/';
  const q = raw.indexOf('?');
  const path = q === -1 ? raw : raw.slice(0, q);
  const query = Object.fromEntries(new URLSearchParams(q === -1 ? '' : raw.slice(q + 1)));
  const seg = path.split('/').filter(Boolean);

  // `/ops` · `/ops/support` · `/ops/log` · `/ops/provision` · `/ops/broadcast`
  // `/ops/t/<tenantId>`
  const i = seg.indexOf('ops');
  const rest = i === -1 ? [] : seg.slice(i + 1);
  if (rest.length === 0) return { section: 'fleet', tenantId: '', query };
  if (rest[0] === 't') return { section: 'tenant', tenantId: rest[1] || '', query };
  return { section: rest[0], tenantId: '', query };
}

export const opsRoute = $state(parse());

function sync() {
  const next = parse();
  opsRoute.section = next.section;
  opsRoute.tenantId = next.tenantId;
  opsRoute.query = next.query;
}

let attached = false;

export function startOpsRoute() {
  if (typeof window === 'undefined') return () => {};
  sync();
  if (attached) return () => {};
  attached = true;
  window.addEventListener('hashchange', sync);
  return () => {
    window.removeEventListener('hashchange', sync);
    attached = false;
  };
}

/** Build a console URL. Every one of them is keyed on the MINTED tenantId
 *  and never on a project id — §2.1 rule 1 covers links as well as fields. */
export function opsHref(section, tenantId = '') {
  if (section === 'fleet') return '#/ops';
  if (section === 'tenant') return `#/ops/t/${encodeURIComponent(tenantId)}`;
  return `#/ops/${section}`;
}
