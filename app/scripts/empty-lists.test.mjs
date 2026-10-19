// An empty list never blames a filter for hiding records that don't exist.
//
//   node app/scripts/empty-lists.test.mjs
//
// Invoices opens on "Unpaid" and Jobs on "Upcoming". On a new business both
// said "Nothing matches this view — the status filter is hiding every …"
// with a "Clear filters" button, over a book with nothing in it. The
// filtered voice now needs at least one record; otherwise the page's own
// first-run message shows. Invoices with invoices but none unpaid says
// "All paid up".

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'routes');
const read = (f) => fs.readFileSync(path.join(R, f), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

const inv = read('Invoices.svelte');
ok(/\{:else if isNarrowed && store\.invoices\.length > 0\}\s*<EmptyState\s*kind="filtered"/.test(inv), 'Invoices: the filter voice needs an invoice to hide');
ok(/isNarrowed && store\.invoices\.length > 0 && filter === 'unpaid' && !q\.trim\(\)\}[\s\S]{0,200}title="All paid up"/.test(inv), 'Invoices: nothing unpaid is "All paid up"');
ok(/\{:else if isNarrowed && store\.jobs\.length > 0\}/.test(read('Jobs.svelte')), 'Jobs: same');
ok(/\{#if isNarrowed && \(store\.quotes \|\| \[\]\)\.length > 0\}/.test(read('Quotes.svelte')), 'Quotes: same');
ok(/\{#if isNarrowed && \(store\.leads \|\| \[\]\)\.length > 0\}/.test(read('Leads.svelte')), 'Leads: same');

// Leads on day one: one "No leads yet" (with the form link), not five kanban
// columns each saying "No … leads", and not the form banner on top of it.
const leads = read('Leads.svelte');
ok(/\{:else if layout === 'kanban' && visible\.length > 0\}/.test(leads), 'Leads: no empty board of columns — on day one or once every lead is booked');
ok(/!webDoorConnected && allLeads\.length > 0\}/.test(leads), 'Leads: the form banner waits for a lead');

console.log(`empty lists: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
