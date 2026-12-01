// Ask CrewDocket — what a Confirm tap runs. Each action goes through the
// app's own write path (the same one the screens use), so audit stamps, pay,
// invoice links, customer pages and opt-outs behave exactly as if the owner
// had done it by hand. The model never writes; only this file does, and only
// on the owner's tap. Loaded on first Confirm.

import { store, createJob, createClient, createQuote, markInvoicePaid, markJobDone, markJobPaid, unmarkJobPaid, unmarkInvoicePaid, updateJob, deleteJob, updateClient, updateInvoice, createPayoutRecord, createCleanerExtra } from './store.svelte.js';
import { moveJobs } from './moveDayWrites.js';
import { createExpense } from './expenseWrites.js';
import { sendSMS, handoffSentence } from './comms.svelte.js';
import { newDocumentTax } from './pay.js';
import { invoiceTotals } from './format.js';
import { openJob, openClient, openQuote } from './drills.svelte.js';

const newKey = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : 'k' + Date.now() + Math.random());

/**
 * Run a confirmed action. Returns { message, open? } — `open` takes the owner
 * to what was made. Throws (with the store's own sentence) when the write fails.
 */
export async function execute(action, input) {
  switch (action) {
    case 'book_job': {
      const id = await createJob({ ...input }, { source: 'assistant' });
      return { message: 'Booked', open: () => openJob(id) };
    }
    case 'move_jobs': {
      const moves = await moveJobs(store.jobs, input.jobIds, input.date, 'other');
      if (input.time && input.jobIds.length === 1) {
        const { rescheduleJob } = await import('./store.svelte.js');
        await rescheduleJob(input.jobIds[0], { time: input.time });
      }
      return { message: moves.length === 1 ? 'Moved' : `Moved ${moves.length} jobs`, open: moves.length === 1 ? () => openJob(moves[0].id) : null };
    }
    case 'create_client': {
      const id = await createClient({ ...input });
      return { message: 'Customer added', open: () => openClient(id) };
    }
    case 'create_quote': {
      const c = input.clientId != null ? (store.clients || []).find((x) => String(x.id) === String(input.clientId)) : null;
      const items = input.items.map((it) => ({ _key: newKey(), ...it }));
      const tax = newDocumentTax();
      const sub = Math.round(items.reduce((s, it) => s + (Number(it.amount) || 0), 0) * 100) / 100;
      const t = invoiceTotals(sub, tax.includeHst, tax.hstRate);
      const num = await createQuote({
        ...tax, items, subtotal: sub, hst: t.hst, grand: t.grand, balance: t.grand,
        clientId: c ? c.id : null, clientName: c?.name || '', clientPhone: c?.phone || '', clientEmail: c?.email || '', clientAddress: c?.address || '',
        service: items.map((it) => it.description).join(', ').slice(0, 120),
        notes: input.notes || ''
      });
      return { message: `Quote #${num} drafted`, open: () => openQuote(num) };
    }
    case 'mark_invoice_paid': {
      await markInvoicePaid(input.invoiceId, input.method, { confirmed: true });   // the AI card was the confirm
      return { message: `Bill #${input.num} marked paid` };
    }
    case 'send_text': {
      const res = await sendSMS({ toPhone: input.phone, body: input.body, clientId: input.clientId, handoff: true });
      return { message: res?.handedOff ? handoffSentence(res, input.phone) : 'Text sent' };
    }
    case 'log_expense': {
      await createExpense({ ...input });
      return { message: 'Expense logged' };
    }
    case 'mark_job_done': {
      await markJobDone(input.jobId);
      return { message: 'Marked done', open: () => openJob(input.jobId) };
    }
    // Everything below: the Confirm card WAS the confirmation, so the store's
    // own money confirm is skipped ({ confirmed: true }).
    case 'mark_job_paid': {
      await markJobPaid(input.jobId, input.method, { cashCollector: input.cashCollector || null, confirmed: true });
      return { message: 'Marked paid', open: () => openJob(input.jobId) };
    }
    case 'unmark_paid': {
      if (input.jobId != null) await unmarkJobPaid(input.jobId, { confirmed: true });
      else await unmarkInvoicePaid(input.invoiceId, { confirmed: true });
      return { message: 'Back to unpaid', open: input.jobId != null ? () => openJob(input.jobId) : null };
    }
    case 'set_cash_collector': {
      await updateJob(input.jobId, { cashCollector: input.collector || null });
      const inv = (store.invoices || []).find((i) => String(i.jobId) === String(input.jobId));
      if (inv) await updateInvoice(inv.id, { cashCollector: input.collector || null });
      return { message: input.collector ? `${input.collector} collected` : 'Collector cleared', open: () => openJob(input.jobId) };
    }
    case 'update_job': {
      await updateJob(input.jobId, input.fields);
      return { message: 'Job updated', open: () => openJob(input.jobId) };
    }
    case 'cancel_job': {
      await deleteJob(input.jobId);
      return { message: 'Job cancelled' };
    }
    case 'update_client': {
      await updateClient(input.clientId, input.fields);
      return { message: 'Customer updated', open: () => openClient(input.clientId) };
    }
    case 'record_crew_payout': {
      await createPayoutRecord({ ...input, confirmed: true });
      return { message: `Recorded pay for ${input.crewMember}` };
    }
    case 'adjust_crew_pay': {
      await createCleanerExtra({ ...input, confirmed: true });
      return { message: input.type === 'deduct' ? 'Deduction logged' : 'Bonus logged' };
    }
    default:
      throw new Error('That action isn\'t one the assistant can do.');
  }
}
