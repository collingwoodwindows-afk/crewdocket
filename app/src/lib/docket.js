// What a docket's stamp says, decided once, so Home, the calendar, the job
// page, the customer's page and the crew's page can never disagree.
//   tone: open (booked, not confirmed) | booked | live | done | paid | late | ''
import { isJobDone, isJobPaid } from './pay.js';

export function jobStamp(j) {
  if (!j) return { label: '', tone: '' };
  if (j.status === 'cancelled') return { label: 'Cancelled', tone: '' };
  if (isJobDone(j)) return isJobPaid(j) ? { label: 'Paid', tone: 'paid' } : { label: 'Done', tone: 'done' };
  if (j.startedAt) return { label: 'Working', tone: 'live' };
  if (j.arrivedAt) return { label: 'On site', tone: 'live' };
  if (j.omwAt) return { label: 'On the way', tone: 'live' };
  if (isJobPaid(j)) return { label: 'Paid', tone: 'paid' };
  return j.status === 'confirmed' ? { label: 'Confirmed', tone: 'booked' } : { label: 'Booked', tone: 'open' };
}
export function invoiceStamp({ paid = false, late = false, sent = false } = {}) {
  return paid ? { label: 'Paid', tone: 'paid' } : late ? { label: 'Overdue', tone: 'late' } : sent ? { label: 'Sent', tone: 'booked' } : { label: 'Not sent', tone: '' };
}
export function quoteStamp(q) {
  const s = q?.status || 'draft';
  return { draft: { label: 'Draft', tone: '' }, sent: { label: 'Quoted', tone: 'open' }, viewed: { label: 'Opened', tone: 'open' }, accepted: { label: 'Accepted', tone: 'booked' }, declined: { label: 'Declined', tone: '' }, expired: { label: 'Expired', tone: '' } }[s] || { label: 'Quoted', tone: 'open' };
}
/** "13:00" → { big: '1:00', small: 'pm' }. No time booked → { big: 'Any', small: 'time' }. */
export function timeParts(t) {
  if (!t) return { big: 'Any', small: 'time' };
  const [h, m] = String(t).split(':').map(Number);
  return { big: `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')}`, small: h >= 12 ? 'pm' : 'am' };
}
