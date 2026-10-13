// A join or signup link opened on a phone that is already signed in.
//
//   node app/scripts/signed-in-door.test.mjs
//
// Join and signup live on the signed-out screen, so a signed-in phone opening
// a crew member's join link got "Nothing lives at #/join". The signed-in app
// now answers both paths with SignedInDoor: who the phone is signed in as,
// "Sign out and join" (the URL and its invite stay, so the join screen picks
// them up — checked in the browser), or stay.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

const app = read('App.svelte');
const page = app.slice(app.indexOf('{#snippet page()}'));
// Loaded on demand (it's rare, and not worth carrying before sign-in), but
// still the first thing the signed-in page answers for those two paths.
ok(/\{#if route\.pathname === '\/join' \|\| route\.pathname === '\/signup'\}\s*<!--[^>]*-->\s*\{#await import\('\.\/lib\/SignedInDoor\.svelte'\) then m\}\s*<m\.default which=\{route\.pathname\} \/>/.test(page), 'the signed-in app answers /join and /signup before anything else');
const door = read('lib/SignedInDoor.svelte');
ok(/await signOut\(\);/.test(door) && !/navigate\('\/join'\)|location\.hash\s*=/.test(door.slice(door.indexOf('async function signOutAndGo'), door.indexOf('</script>'))), 'signing out leaves the URL (and its invite) where it is');
ok(/navigate\('\/dashboard'\)/.test(door), 'staying goes back to the business they are in');
ok(/class="sid-wrap"><div class="sid">/.test(door), 'the content sits inside a wrapper (the shell styles main’s direct children)');
const login = read('lib/LoginScreen.svelte');
ok(/preAuthDoor\(route\.pathname\)/.test(login), 'the signed-out screen opens the join door from the same path');

// The join link names the business ("Join Ridgeline Gutters").
const invite = read('lib/InviteModal.svelte');
ok(/&w=' \+ encodeURIComponent\(businessName\(\)\)/.test(invite), 'the invite link carries the business name');
ok(/\$\{workspace\} sent you this link\./.test(read('routes/Join.svelte')), 'the join screen says who sent it');

console.log(`signed-in door: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
