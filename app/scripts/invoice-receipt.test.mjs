// A paid invoice's text is a receipt, not an ask.
//
//   node app/scripts/invoice-receipt.test.mjs
//
// The invoice Send tab pre-filled "here's your invoice ... for $0.00" once the
// invoice was paid — the balance is what an ask quotes. Paid, it now offers
// a receipt: the amount settled, the same customer link (which shows it paid),
// signed by the owner. Kept to GSM-7 so every segment holds 160 characters.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { smsParts } from '../src/lib/sms-encoding.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.resolve(HERE, '..', 'src', 'lib', 'InvoiceDrill.svelte'), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else failures.push(name + (detail ? ' — ' + detail : ''));
}

ok(/initialBody=\{paid \? receiptBody : smsBody\}/.test(src), 'a paid invoice pre-fills the receipt');
const block = src.slice(src.indexOf('const receiptBody'), src.indexOf('// Review request body'));
ok(/moneyExact\(billed\)/.test(block) && !/money(Exact)?\(due\)/.test(block), 'the receipt quotes what was paid (billed, to the cent), never the $0 balance');
ok(/Your receipt: \$\{url\}/.test(block), 'it carries the customer link');
// The phone's own Messages route too: on a paid invoice "Text receipt" opened
// with the INVOICE body — "here's your invoice for $0" and where to send money.
const native = src.slice(src.indexOf('async function textInvoiceNative'), src.indexOf('async function textInvoiceInApp'));
ok(/paid \? receiptBody : smsBody/.test(native), 'a paid invoice texted from the phone sends the receipt, not the invoice');
ok(/\{paid \? 'Text receipt' : 'Text now'\}/.test(src), 'and its button says so');

// Render the template with realistic values and check its encoding.
const tpl = (block.match(/`Hi \$\{firstName\}[^`]*`/) || [''])[0];
const body = [
  tpl.slice(1, -1).replace('${firstName}', 'Casey').replace('${moneyExact(billed)}', '$420.15').replace('${num}', '1001'),
  'Your receipt: https://crewdocket.com/?share=inv_1001_k3n8vq2p9xrt',
  '- Robin'
].join('\n');
const seg = smsParts(body);
ok(seg.encoding === 'GSM-7', 'the receipt stays in GSM-7 (no dashes or curly quotes)', JSON.stringify(seg));
ok(seg.segments <= 2, 'and fits in two segments with a full link', JSON.stringify(seg));

console.log(`invoice receipt: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
