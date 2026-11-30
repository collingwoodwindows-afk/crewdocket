// The owner's "confirm your email" link, sent through Firebase Auth's REST
// endpoint with the signed-in person's ID token. A plain fetch instead of the
// SDK's sendEmailVerification keeps it off the boot bundle (mobile-standard
// test). The link lands back on the app, which notices the confirmed address.
import { auth } from './firestore.js';
import { FB_CONFIG, USE_EMULATORS, EMULATOR_HOST, EMULATOR_PORTS } from './env.js';

export async function sendVerifyEmail() {
  const user = auth.currentUser;
  if (!user || user.emailVerified || !user.email) return false;
  const idToken = await user.getIdToken();
  const base = USE_EMULATORS
    ? `http://${EMULATOR_HOST}:${EMULATOR_PORTS.auth}/identitytoolkit.googleapis.com`
    : 'https://identitytoolkit.googleapis.com';
  const res = await fetch(`${base}/v1/accounts:sendOobCode?key=${encodeURIComponent(FB_CONFIG.apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestType: 'VERIFY_EMAIL', idToken, continueUrl: `${location.origin}/` })
  });
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json())?.error?.message || ''; } catch { /* not JSON */ }
    throw Object.assign(new Error(msg || 'send failed'), { code: /TOO_MANY/.test(msg) ? 'auth/too-many-requests' : 'auth/send-failed' });
  }
  return true;
}
