// Receipt scan — the pure half (tested in node).
//
// A photo of a receipt → what the expense sheet needs: who it was from, the
// day, the total, the GST/HST on it and a category. The model reads; this
// file checks what it read (a total that's a number, tax smaller than the
// total, a real day not in the future, a known category) and drops anything
// that doesn't hold up — the owner sees the filled-in sheet and taps Log.

'use strict';

const CATEGORIES = ['materials', 'fuel', 'disposal', 'equipment', 'vehicle', 'insurance', 'marketing', 'other'];

const SYSTEM = [
  'You read receipts for a Canadian outdoor service business (window cleaning, lawn care, gutters and the like) so the owner can log the expense.',
  'From the photo, give: the vendor\'s name as printed; the purchase date; the grand total paid (tax included); the GST/HST charged (or GST + HST together; leave out provincial sales tax, PST and QST, which aren\'t claimable the same way — if only a combined tax is shown and you can\'t tell, give null); and the best category:',
  'materials (supplies, chemicals, parts, mulch, soap), fuel (gas, diesel), disposal (dump and landfill fees), equipment (tools, ladders, mowers, repairs to them), vehicle (truck repairs, tires, parking, washes), insurance (insurance, licences, permits), marketing (ads, signs, printing, website), other.',
  'note: a few words on what was bought ("Squeegee rubbers and soap"). If something can\'t be read, use null — never guess a number. If the photo isn\'t a receipt, set is_receipt to false.'
].join('\n');

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['is_receipt', 'vendor', 'date', 'total', 'tax', 'category', 'note'],
  properties: {
    is_receipt: { type: 'boolean' },
    vendor: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    date: { anyOf: [{ type: 'string', format: 'date' }, { type: 'null' }] },
    total: { anyOf: [{ type: 'number' }, { type: 'null' }] },
    tax: { anyOf: [{ type: 'number' }, { type: 'null' }] },
    category: { type: 'string', enum: CATEGORIES },
    note: { anyOf: [{ type: 'string' }, { type: 'null' }] }
  }
};

const r2 = (n) => Math.round(n * 100) / 100;

/** What the model read, checked against what a receipt can be. */
function cleanReceipt(raw, today) {
  if (!raw || typeof raw !== 'object' || raw.is_receipt === false) return { isReceipt: false };
  const total = typeof raw.total === 'number' && Number.isFinite(raw.total) && raw.total > 0 && raw.total < 100000 ? r2(raw.total) : null;
  const tax = total != null && typeof raw.tax === 'number' && Number.isFinite(raw.tax) && raw.tax > 0 && raw.tax < total ? r2(raw.tax) : null;
  const d = typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) && !Number.isNaN(Date.parse(raw.date + 'T12:00:00Z')) ? raw.date : null;
  const date = d && d <= today && d >= '2000-01-01' ? d : null;
  const vendor = typeof raw.vendor === 'string' ? raw.vendor.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  const note = typeof raw.note === 'string' ? raw.note.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  return {
    isReceipt: true,
    vendor,
    date,
    total,
    tax,
    category: CATEGORIES.includes(raw.category) ? raw.category : 'other',
    note: [vendor, note].filter(Boolean).join(' — ').slice(0, 160)
  };
}

module.exports = { CATEGORIES, SYSTEM, SCHEMA, cleanReceipt };
