// node functions/test/etransfer-inbox.test.cjs
'use strict';
const E = require('../lib/etransfer-inbox.js');
let pass = 0, fail = 0; const failures = [];
const ok = (c, n) => { if (c) pass++; else { fail++; failures.push(n); } };
const NOW = Date.UTC(2026, 11, 12, 15, 0);

const mail = (o = {}) => ({ id: '18c4f2a9b1e0d7aa', subject: 'INTERAC e-Transfer: Jane Doe sent you money.', body: 'Hi Sam,\nJane Doe sent you $260.00 (CAD).\nMessage: windows', date: NOW - 60000, ...o });

ok(E.cleanEmail(mail(), NOW)?.id === '18c4f2a9b1e0d7aa', 'keeps a normal notification');
ok(E.cleanEmail(mail({ subject: 'Lunch?', body: 'tacos' }), NOW) === null, 'refuses anything without interac');
ok(E.cleanEmail(mail({ subject: 'Fwd', body: 'your Interac deposit' }), NOW) !== null, 'interac in the body is enough');
ok(E.cleanEmail(mail({ id: '../orgs/x' }), NOW) === null, 'refuses an id that is not a plain doc id');
ok(E.cleanEmail(mail({ id: '' }), NOW) === null, 'refuses no id');
ok(E.cleanEmail(null, NOW) === null && E.cleanEmail('x', NOW) === null, 'refuses junk');
ok(E.cleanEmail(mail({ body: 'interac ' + 'x'.repeat(9000) }), NOW).body.length === E.MAX_BODY, 'caps the body');
ok(E.cleanEmail(mail({ body: 'a\r\nInterac\rb' }), NOW).body === 'a\nInterac\nb', 'normalises line ends');
ok(E.cleanEmail(mail({ date: NOW + 86400000 }), NOW).receivedAt === NOW, 'a future date falls back to now');
ok(E.cleanEmail(mail({ date: 'nope' }), NOW).receivedAt === NOW, 'a bad date falls back to now');
ok(E.cleanEmail(mail(), NOW).receivedAt === NOW - 60000, 'keeps a good date');

const many = Array.from({ length: 50 }, (_, i) => mail({ id: 'abcdef' + i }));
ok(E.cleanBatch(many, NOW).length === E.MAX_ITEMS, 'caps a run');
ok(E.cleanBatch([mail(), mail()], NOW).length === 1, 'dedupes by id');
ok(E.cleanBatch('x', NOW).length === 0, 'non-array is empty');

const one = E.pushFor([E.cleanEmail(mail(), NOW)]);
ok(one.title === 'e-Transfer from Jane Doe', 'push names the sender: ' + one.title);
const auto = E.pushFor([E.cleanEmail(mail({ subject: 'INTERAC e-Transfer: A money transfer from JOHN SMITH has been automatically deposited.' }), NOW)]);
ok(auto.title === 'e-Transfer from JOHN SMITH', 'push reads autodeposit subjects: ' + auto.title);
ok(E.pushFor([E.cleanEmail(mail({ subject: 'Interac' }), NOW)]).title === 'e-Transfer received', 'push without a name');
ok(E.pushFor([1, 2].map((i) => E.cleanEmail(mail({ id: 'abcdef' + i }), NOW))).title === '2 e-Transfers received', 'push for several');
ok(E.pushFor([]) === null, 'no push for none');

const tok = 'A'.repeat(43);
const s = E.appsScript({ url: 'https://app.crewdocket.com/api/etransfer/inbound', token: tok });
ok(s.includes(tok) && s.includes('from:payments.interac.ca') && s.includes('everyMinutes(10)'), 'script carries token, search and trigger');
let threw = false; try { E.appsScript({ url: 'http://x', token: tok }); } catch { threw = true; }
ok(threw, 'script refuses a non-https url');
threw = false; try { E.appsScript({ url: 'https://x', token: "x'; evil()" }); } catch { threw = true; }
ok(threw, 'script refuses a token that could break out of the string');

console.log(`etransfer-inbox: ${pass} passed, ${fail} failed`);
if (fail) { failures.forEach((f) => console.log('  FAIL ' + f)); process.exit(1); }
