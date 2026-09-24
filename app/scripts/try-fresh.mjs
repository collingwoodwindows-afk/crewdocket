// ─── `npm run try:fresh` — boot the app against an EMPTY workspace ─────────
//
// Until this existed there was no way to see this app the way a brand-new
// operator sees it. `demo.js` made DEMO unconditional in dev, so `npm run dev`
// could not talk to a real Firestore, and the only thing it ever loaded was
// the 36-client sandbox book. Nobody had ever booted this product against a
// genuinely empty database — which means `Onboarding.svelte`'s `empty-db`
// branch, the code that decides whether a new operator gets any guidance at
// all, had as far as the code can tell never run.
//
//   npm run try:fresh     zero rows. Every surface on its first second.
//   npm run try:starter   the one-client / two-stop sliver a real new
//                         workspace is seeded with.
//   npm run dev           unchanged — the full sandbox book, as always.
//
// A launcher rather than an inline env var because `VITE_DEMO_SEED=empty vite`
// is not a thing cmd.exe understands, and this repo is developed on Windows.
// It boots the SAME vite config `npm run dev` boots — same plugins, same port,
// same everything — with one env var set. No Firebase emulator is configured
// in this repo (`firebase.json` has no `emulators` block), and none is needed:
// DEMO mode already performs zero Firestore reads and zero Firestore writes,
// so an empty workspace is a seed shape, not an infrastructure problem.

import { createServer } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V2_ROOT = path.resolve(HERE, '..');

const MODES = ['empty', 'starter', 'book'];
const mode = MODES.includes(process.argv[2]) ? process.argv[2] : 'empty';

process.env.VITE_DEMO_SEED = mode;

const server = await createServer({ root: V2_ROOT, mode: 'development' });
await server.listen();

const label = {
  empty: 'EMPTY WORKSPACE — zero rows, exactly what a brand-new operator opens.',
  starter: 'STARTER SLIVER — one sample client, two stops on tomorrow.',
  book: 'SANDBOX BOOK — the full 36-client demo (same as `npm run dev`).'
}[mode];

console.log('');
console.log('  ' + label);
console.log('  Nothing is read from or written to Firestore in this mode.');
console.log('');
server.printUrls();
console.log('');
console.log('  Reminder: a resized desktop window is not a phone. Anything you');
console.log('  conclude about mobile here is UNVERIFIED-ON-DEVICE.');
console.log('');
