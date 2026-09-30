// An invoice records going out to the customer.
//
//   node app/scripts/invoice-sent.test.mjs
//
// The activity trail had a "Sent to the client" event reading invoice.sentAt,
// but nothing wrote it, so no screen could tell a bill that went out from one
// still sitting in the app. Texting it (phone or in-app), emailing it, or
// copying its link now stamps sentAt / sentVia / sentCount — not for a paid
// invoice's receipt — and the Invoices list says "sent tue · text" or "not
// sent yet". Also: a solo owner's cash payment is no longer flagged "no
// collector" on the list.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadStore, startBusiness } from './tools/ssr-store.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else failures.push(name + (detail ? ' — ' + detail : '')); }

const drill = read('lib/InvoiceDrill.svelte');
ok(/function noteSent\(via\) \{\s*if \(!inv \|\| paid\) return;/.test(drill), 'a receipt for a paid bill is not "sending the invoice"');
ok(/noteSent\('email'\);/.test(drill) && /noteSent\('text'\);\s*location\.href = `sms:/.test(drill) && /noteSent\('link'\);/.test(drill), 'email, text and copy-link all record it');
ok(/onSent=\{\(\) => noteSent\('text'\)\}/.test(drill), 'so does an in-app text');
ok(/if \(!isInvoicePaid\(linkedInvoice\)\) markInvoiceSent\(linkedInvoice\.id, 'text'\)/.test(read('lib/JobDrill.svelte')), "and the job's Text invoice button");

const list = read('routes/Invoices.svelte');
ok(/'not sent yet'/.test(list) && /'sent ' \+ relativeDay\(inv\.sentAt\)/.test(list), 'the list says sent or not');
ok(/inv\.viewedAt \? 'opened ' \+ relativeDay\(inv\.lastViewedAt \|\| inv\.viewedAt\)/.test(list), '…and opened, once the customer has');
ok(/\{:else if inv\.cashCollector \|\| cleanerOptions\(\)\.length === 0\}/.test(list), "no 'no collector' flag for the owner's own cash or a crewless business");

const dash = read('routes/Dashboard.svelte');
ok(dash.includes("{inv.viewedAt ? 'opened' : inv.sentAt ? 'sent' : 'not sent'}"), "the dashboard's unpaid list says opened / sent / not sent");

const chase = read('lib/ChaseQueue.svelte');
ok(chase.includes("const neverSent = (inv, chase) => !inv.sentAt && !inv.viewedAt && touchCount(chase) === 0;"), 'the chase queue knows an invoice that never went out');
ok(chase.includes("if (unsent) return `Hi ${first}, it's ${owner} from ${biz} - here's your invoice #${num}") && chase.includes("${unsent ? 'never sent · ' : ''}"), '…says so, and drafts the invoice itself instead of a "friendly nudge"');

ok(drill.includes('<span class="pill"><i class="pd" data-tone="amber"></i>Not sent yet</span>') && drill.includes('>Opened {relativeDay(inv.lastViewedAt || inv.viewedAt).toLowerCase()}</span>'), "the invoice sheet's status row says not sent / sent / opened");

const { server, S, memoryBackend } = await loadStore();
try {
  ok(await startBusiness(S, memoryBackend), 'a business loads');
  const id = await S.createInvoice({ billToName: 'Jordan Pike', total: 80 });
  await S.markInvoiceSent(id, 'text');
  await S.markInvoiceSent(id, 'email');
  await new Promise((r) => setTimeout(r, 50));
  const inv = S.store.invoices.find((i) => i.id === id);
  ok(!!inv.sentAt && inv.sentVia === 'email' && inv.sentCount === 2, 'stamped: latest send, how, how many', JSON.stringify({ sentAt: inv.sentAt, sentVia: inv.sentVia, sentCount: inv.sentCount }));
  const r = await S.markInvoiceSent(null, 'text').then(() => 'no error', (e) => e);
  ok(r instanceof Error, 'no invoice, no silent write');
} catch (e) {
  ok(false, 'store section could not run', e.stack || e.message);
} finally {
  await server.close();
}

console.log(`invoice sent: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
process.exit(0);
