#!/usr/bin/env node
// The public sample: the app built as the sandbox (no sign-in, no database,
// nothing sent) on the 'demo' seed — Riverside Window Care, an invented
// company whose every contact sits in a fiction range (lib/seed.js). Never the
// 'book' seed: that one borrows the live business's crew names and towns.
//   node app/scripts/build-demo.mjs      → app/dist-demo (hosting: crewdocket-demo)
import { build } from 'vite';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

process.env.VITE_DEMO = '1';
process.env.VITE_DEMO_SEED = 'demo';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
await build({ root, logLevel: 'warn', build: { outDir: 'dist-demo', emptyOutDir: true } });
console.log('built app/dist-demo (the public sample)');
