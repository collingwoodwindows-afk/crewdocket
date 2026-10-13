// Job photos on the customer's invoice page, end to end on the emulators.
//
//   node app/scripts/share-photos.e2e.mjs      (emulators running)
//
// A share that may show photos gets that job's photos — images only, oldest
// first, as links that open. A hidden set, a retired link, another job's
// folder and a made-up token get nothing.

import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.FIREBASE_STORAGE_EMULATOR_HOST ||= '127.0.0.1:9199';
const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const admin = require('firebase-admin');
admin.initializeApp({ projectId: 'demo-crewdocket', storageBucket: 'demo-crewdocket.appspot.com' });
const db = admin.firestore();
const bucket = admin.storage().bucket();
const FN = 'http://127.0.0.1:5001/demo-crewdocket/us-central1';

let pass = 0, fail = 0;
const ok = (c, n, d = '') => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + (d ? ' — ' + d : '')); } };
const call = async (token) => {
  const r = await fetch(`${FN}/sharePhotos`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:5321' }, body: JSON.stringify({ token }) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

const ORG = 'e2ePhotoOrg0001';
const JOB = 'j77';
const run = Math.random().toString(36).slice(2, 10);
const TOKEN = `inv_1077_e2e${run}aaaa`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const put = (path, meta, contentType = 'image/png', body = PNG) => bucket.file(path).save(body, {
  contentType, metadata: { contentType, metadata: { firebaseStorageDownloadTokens: randomUUID(), ...meta } }
});

console.log('share photos e2e');
const base = `orgs/${ORG}/photos/jobs/${JOB}/`;
try {
  await put(base + 'b-after.png', { uploadedAt: '2026-10-09T15:00:00Z', w: '1', h: '1', caption: 'After' });
  await put(base + 'a-before.png', { uploadedAt: '2026-10-09T13:00:00Z', w: '1', h: '1', caption: 'Before' });
  await put(base + 'c-note.txt', { uploadedAt: '2026-10-09T16:00:00Z' }, 'text/plain', Buffer.from('not a photo'));
  await put(base + 'thumbs/a.png', { uploadedAt: '2026-10-09T12:00:00Z' });
  await put(`orgs/${ORG}/photos/jobs/j78/other.png`, { uploadedAt: '2026-10-09T12:00:00Z' });
  await db.doc(`publicShares/${TOKEN}`).set({ org: ORG, num: 1077, jobId: JOB, showPhotos: true, grand: 100 });

  const r = await call(TOKEN);
  ok(r.status === 200 && r.body?.ok, 'the invoice link gets an answer', JSON.stringify(r));
  const photos = r.body?.photos || [];
  ok(photos.length === 2, 'only that job\'s photos: no text file, no sub-folder, not the job next door', JSON.stringify(photos.map((p) => p.caption)));
  ok(photos[0]?.caption === 'Before' && photos[1]?.caption === 'After', 'oldest first: before, then after');
  const img = photos[0] ? await fetch(photos[0].url) : null;
  ok(img && img.ok && (await img.arrayBuffer()).byteLength === PNG.length, 'each link opens the photo', photos[0]?.url);

  await db.doc(`publicShares/${TOKEN}`).update({ showPhotos: false });
  ok((await call(TOKEN)).body?.photos?.length === 0, 'hidden by the office: none');
  await db.doc(`publicShares/${TOKEN}`).update({ showPhotos: true, retired: true });
  ok((await call(TOKEN)).body?.photos?.length === 0, 'a retired link: none');
  await db.doc(`publicShares/${TOKEN}`).update({ retired: false, jobId: '../j78' });
  ok((await call(TOKEN)).body?.photos?.length === 0, 'a job id that tries to climb out of its folder: none');
  ok((await call(`inv_1077_e2e${run}zzzz`)).body?.photos?.length === 0, 'a link that doesn\'t exist: none');
  ok((await call('quote_1077_abcdefabcdef12')).status === 404, 'a quote link isn\'t an invoice link');
  ok((await call('../../etc')).status === 404, 'junk is refused');
} finally {
  await bucket.deleteFiles({ prefix: `orgs/${ORG}/` }).catch(() => {});
  await db.doc(`publicShares/${TOKEN}`).delete().catch(() => {});
}
console.log(`share photos: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
