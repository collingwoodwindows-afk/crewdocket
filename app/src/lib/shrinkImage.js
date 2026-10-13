// A photo made small enough to send to the AI (quote from photos, receipt
// scan): long edge 1568px — what the model reads at full detail — re-encoded
// as JPEG, which also drops every bit of metadata (GPS, device). Standalone
// on purpose: photos.js brings the Storage SDK with it.

const MAX_EDGE = 1568;
const MAX_SOURCE = 40 * 1024 * 1024;

/**
 * File → { media_type, data (base64, no prefix), dataUrl, width, height }.
 * Throws an Error with a sentence a person can read.
 */
export async function shrinkImage(file, { maxEdge = MAX_EDGE, quality = 0.8 } = {}) {
  if (!file || !/^image\//.test(file.type || '')) throw new Error('That isn\'t a photo.');
  if (file.size > MAX_SOURCE) throw new Error('That photo is too large.');
  if (/hei[cf]/i.test(file.type)) throw new Error('That photo is HEIC — choose "Most Compatible" in your camera settings, or take it from here.');
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch (_) { throw new Error('That photo couldn\'t be opened.'); }
  const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  canvas.width = canvas.height = 0;
  return { media_type: 'image/jpeg', data: dataUrl.slice(dataUrl.indexOf(',') + 1), dataUrl, width: w, height: h };
}
