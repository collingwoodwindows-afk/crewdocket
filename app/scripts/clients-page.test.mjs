// The client book: add from where you are, and money words that mean one thing.
//
//   node app/scripts/clients-page.test.mjs
//
// · "New client" sits in the page header like New quote / New job — adding a
//   client no longer means hunting the top bar's menu.
// · A client's revenue is what the client sheet calls it (clientLedger: done
//   AND paid). The list summed every booking, so a new client with one job on
//   Friday read "$320 lifetime" and lit up as the VIP. Work not done yet shows
//   as "booked"; done-but-unpaid is the owed column.
// · "Top relationships" waits until the book is longer than a screenful —
//   with a handful of clients it just listed them twice.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'routes', 'Clients.svelte'), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

ok(/<button class="new-btn" type="button" onclick=\{\(\) => window\.dispatchEvent\(new CustomEvent\('quickadd:client'\)\)\}>/.test(src), 'the page has its own New client button');
ok(/if \(isJobDone\(j\) && isJobPaid\(j\)\) e\.revenue \+= Number\(j\.total\) \|\| 0;/.test(src), 'revenue = done and paid, as on the client sheet');
ok(/else if \(!isJobDone\(j\)\) e\.booked \+= Number\(j\.total\) \|\| 0;/.test(src), 'work not done yet is "booked"');
ok(/\{money\(c\._booked\)\}/.test(src) && /'booked · '/.test(src), 'the row says so (the figure, then "booked · 1 job" under it)');
ok(!/delta=\{revTrend\}/.test(src) && !src.includes('const monthlyRevenue'), 'no month-over-month chip beside the lifetime figure');
ok(/enriched\.length <= 6 \? \[\] :/.test(src), 'no "Top relationships" strip for a short book');

const drill = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib', 'ClientDrill.svelte'), 'utf8');
ok(/\{#if clientJobs\.length > 0 \|\| openItems\.length > 0 \|\| openTotal > 0\}\s*<div class="read-strip">/.test(drill), "a brand-new client's sheet has no row of four dashes");

// Import: a quiet button beside New client, on an empty book, and a deep
// link the getting-started guide uses.
ok(src.includes("onclick={() => importOpen = true}") && src.includes('<ClientImport bind:open={importOpen} />'), 'Import sits beside New client');
ok(src.includes('secondaryLabel="Import your list"'), '…and on an empty book');
ok(src.includes("if (route.query?.import !== '1') return;") && src.includes('importOpen = true;') && src.includes('route.query = rest;'), '#/clients?import=1 opens it, once');
const guide = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib', 'Onboarding.svelte'), 'utf8');
ok(guide.includes("alt: { label: 'Import your list', href: '#/clients?import=1' }") && guide.includes('runAction({ action: s.alt })'), "the guide's first-client step offers it");

console.log(`clients page: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
