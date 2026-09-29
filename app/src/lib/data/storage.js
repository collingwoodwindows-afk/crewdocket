// What a record carries on disk beyond what the app wrote: the stamps the
// server and the rules search on. Pure — shared by the data layer
// (backends.js) and anything that writes records outside it (the CWC import),
// so a record written either way looks the same.

import { normCleaner } from '../pay.js';

// The crew-member a payout or adjustment belongs to, stamped on the stored
// document so the rules can let each person read only their own.
export function whoOf(key, row) {
  if (key === 'payoutRecords') return normCleaner(row?.crewMember ?? row?.cleaner ?? row?.cleanerName ?? '');
  if (key === 'cleanerExtras') return normCleaner(row?.cleanerName ?? row?.cleaner ?? row?.crewMember ?? '');
  return null;
}

// A client's or lead's phone in one comparable form (+1XXXXXXXXXX), stamped
// on the stored document so the server can find who a text came from with
// one indexed query. Same normalisation as comms.svelte.js normalizePhone.
export function phoneKeyOf(key, row) {
  if (key !== 'clients' && key !== 'leads') return null;
  const raw = row?.phone ?? row?.phoneE164 ?? '';
  const d = String(raw || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d.startsWith('1')) return '+' + d;
  return '+' + d;
}

export function forStorage(key, row) {
  const who = whoOf(key, row);
  const phone = phoneKeyOf(key, row);
  let out = row;
  if (who != null) out = { ...out, _who: who };
  if (phone != null) out = { ...out, _phone: phone };
  return out;
}
