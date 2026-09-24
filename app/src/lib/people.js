// Who works here — read from the business's own team roster and pay
// settings, never from a list compiled into the app.
//
// Every person is identified by a KEY: the lowercase name the pay math and
// job assignment use (`job.cleaner`, `payout.crewMember`, the `person` half
// of `job.soldBy = 'person-channel'`). See pay.js normCleaner.
//
// Roster rows (meta/shared `crewRoster`):
//   { key?, name, phone?, email?, role?: 'owner'|'admin'|'sales'|'cleaner', notCrew? }

import { store, cleanerOptions } from './store.svelte.js';
import { normCleaner, salesTable, isSalesPerson, ownerKey, isOwner } from './pay.js';

export const CHANNEL_LABEL = Object.freeze({
  online: 'Online',
  direct: 'Direct',
  commercial: 'Commercial',
  referral: 'Referral'
});

export function keyOf(nameOrKey) {
  return normCleaner(nameOrKey);
}

export function rosterMember(nameOrKey) {
  const k = normCleaner(nameOrKey);
  if (!k) return null;
  return (store.crewRoster || []).find((m) => normCleaner(m?.key || m?.name) === k) || null;
}

/** The name to print for a key: the roster's spelling, else Title-cased. */
export function displayName(nameOrKey) {
  const m = rosterMember(nameOrKey);
  if (m?.name) return String(m.name).trim();
  const raw = String(nameOrKey || '').trim();
  if (!raw) return '';
  if (isOwner(raw) && store.currentUser?.role === 'owner' && store.currentUser?.displayName) {
    return store.currentUser.displayName;
  }
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function ownerName() {
  return displayName(ownerKey());
}

/** Everyone who earns commission, with their channel rates. */
export function salesPeople() {
  const table = salesTable();
  return Object.keys(table)
    .filter((k) => isSalesPerson(k))
    .map((key) => ({ key, name: displayName(key), channels: table[key] || {} }));
}

/**
 * The ways a job can be attributed to a salesperson, as `soldBy` values:
 *   [{ soldBy: 'dana-online', person: 'dana', channel: 'online', pct, label }]
 */
export function salesOptions() {
  const out = [];
  for (const p of salesPeople()) {
    for (const [channel, pct] of Object.entries(p.channels)) {
      if (typeof pct !== 'number' || !Number.isFinite(pct)) continue;
      out.push({
        soldBy: `${p.key}-${channel}`,
        person: p.key,
        channel,
        pct,
        label: `${p.name} · ${CHANNEL_LABEL[channel] || channel}`
      });
    }
  }
  return out;
}

/** The first salesperson, for a lead that should go to "sales". */
export function defaultSalesperson() {
  return salesPeople()[0] || null;
}

/** Crew who can be assigned work, as display names. */
export function crewNames() {
  return cleanerOptions().map(displayName);
}
