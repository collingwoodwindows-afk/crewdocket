// Quoting fills the price book; tax is called what the business calls it.
//
//   node app/scripts/quote-price-book.test.mjs
//
// PRICE AS YOU QUOTE. A new business starts with its trade's services and no
// prices, so its first quotes are priced line by line. The first time a price
// is typed on a line for a service the book has no price for, a toast offers
// "Keep $80 per visit as your Core aeration price? [Save price]" — one tap,
// and the next quote fills it in. Owner only (the price book is Settings).
//
// TAX WORDS. Six places said "HST" whatever the province — "subtotal + HST"
// on a quote, "pre-HST" / "HST-in" on an invoice, the client statement, and a
// Reports tax tab headed "HST 13%" for a 5% GST business. They use the
// business's tax name (and today's rate) now.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib');
const read = (f) => fs.readFileSync(path.join(LIB, f), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

const q = read('QuoteDrill.svelte');
ok(/serviceKey: svc\.key/.test(q), 'a line added from the book remembers which service it is');
ok(/if \(field === 'rate'\) offerBookPrice\(next\[idx\], Number\(value\) \|\| 0\);/.test(q), 'typing a rate offers to keep it');
const offer = q.slice(q.indexOf('function offerBookPrice'), q.indexOf('function offerBookPrice') + 900);
ok(/if \(!\(rate > 0\) \|\| !canEditBook\) return;/.test(offer), '…only a real price, only for the owner');
ok(/if \(!svc \|\| svc\.priced\) return;/.test(offer), '…only when the book has no price for it (never overwrites one)');
ok(/saveSetting\(`pricing\.catalog\.\$\{svc\.key\}\.rate`, rate\)/.test(offer), '…saved where the price book keeps it');
ok(/const canEditBook = \$derived\(isAdminView\(\)\);/.test(q), 'owner gate');

ok(!/subtotal \+ HST automatically/.test(q) && /adds up the lines and \{taxLabel\(\) \|\| 'tax'\} for you/.test(q), 'quote: "the lines and GST" on a GST business');
const inv = read('InvoiceDrill.svelte');
ok(!/pre-HST ·|HST-in ·/.test(inv), 'invoice: no hard-coded HST');
ok(!/'Invoiced \(HST included\)'/.test(read('ClientDrill.svelte')), 'client statement: no hard-coded HST');
const rep = read('ReportsDrill.svelte');
ok(!/sect-meta">HST 13%|at HST 13%\./.test(rep) && /<span class="sect-meta">\{taxWords\} · rough<\/span>/.test(rep), 'reports: the business\'s tax and rate, not "HST 13%"');
ok(!/'Subtotal', 'HST',/.test(rep), 'reports CSV: the tax column is named for the business');

console.log(`quote price book: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
