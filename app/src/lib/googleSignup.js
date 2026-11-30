// "Continue with Google" for a NEW owner (Signup.svelte step 3).
//
// The Google popup runs on a second, throwaway Firebase app, so the main app
// never sees a signed-in user without a business (which would flash the
// "not connected to a business" screen mid-signup). With the Google ID token
// in hand, createOrg makes the business on that same Google login; then the
// main app signs in with the same Google credential — its first token already
// carries the business.
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithCredential, connectAuthEmulator } from 'firebase/auth';
import { FB_CONFIG, USE_EMULATORS, EMULATOR_HOST, EMULATOR_PORTS } from './env.js';
import { auth } from './firestore.js';

/** Popup → { idToken, credential, email, name }. Throws { code } on cancel/failure. */
export async function googlePopup() {
  const side = initializeApp(FB_CONFIG, 'google-signup-' + Date.now());
  try {
    const sideAuth = getAuth(side);
    if (USE_EMULATORS) connectAuthEmulator(sideAuth, `http://${EMULATOR_HOST}:${EMULATOR_PORTS.auth}`, { disableWarnings: true });
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const result = await signInWithPopup(sideAuth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const tok = await result.user.getIdTokenResult();
    return { idToken: tok.token, credential, email: result.user.email || '', name: result.user.displayName || '', org: tok.claims?.org || '' };
  } finally {
    deleteApp(side).catch(() => {});
  }
}

/** Sign the main app in with the Google credential from googlePopup(). */
export async function signInMainWithGoogle(credential) {
  const cred = await signInWithCredential(auth, credential);
  await cred.user.getIdToken(true);
  return cred.user;
}

/**
 * "Continue with Google" on the sign-in screen. Only a Google login that
 * already belongs to a business signs the app in; any other is refused with
 * { code: 'no-business' } so the screen can offer to start one, and the app
 * never sits signed in with nowhere to go.
 */
export async function googleSignIn() {
  const g = await googlePopup();
  if (!g.org) throw Object.assign(new Error('no business'), { code: 'no-business', email: g.email });
  return signInMainWithGoogle(g.credential);
}
