// Phone alerts. iPhone only allows them for HQ added to the Home Screen (iOS 16.4+).
import { doc, getDoc, setDoc, deleteDoc } from 'firebase/firestore';
import { db } from './fb.js';

export const pushSupported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const installed = () => typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true);
export const isIOS = () => typeof navigator !== 'undefined' && /iPhone|iPad|iPod/.test(navigator.userAgent);

export async function register() {
  if (!('serviceWorker' in navigator)) return null;
  try { return await navigator.serviceWorker.register('./sw.js'); } catch { return null; }
}

const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...r].map((c) => c.charCodeAt(0))); };
async function keyId(sub) { const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub.endpoint)); return [...new Uint8Array(h)].slice(0, 12).map((x) => x.toString(16).padStart(2, '0')).join(''); }

/** 'on' | 'off' | 'blocked' | 'unsupported' | 'install' */
export async function pushStatus() {
  if (!pushSupported()) return isIOS() && !installed() ? 'install' : 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg && (await reg.pushManager.getSubscription());
  return sub ? 'on' : 'off';
}

export async function turnOn(uid) {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('blocked');
  const reg = (await navigator.serviceWorker.getRegistration()) || (await register());
  await navigator.serviceWorker.ready;
  const k = (await getDoc(doc(db, 'hq', uid, 'state', 'pushkey'))).get('publicKey');
  if (!k) throw new Error('nokey');
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(k) }));
  await setDoc(doc(db, 'hq', uid, 'push', await keyId(sub)), { sub: JSON.parse(JSON.stringify(sub)), ua: navigator.userAgent.slice(0, 160), at: Date.now() });
}

export async function turnOff(uid) {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg && (await reg.pushManager.getSubscription());
  if (!sub) return;
  await deleteDoc(doc(db, 'hq', uid, 'push', await keyId(sub))).catch(() => {});
  await sub.unsubscribe();
}

export const testPush = (uid) => setDoc(doc(db, 'hq', uid, 'state', 'pushtest'), { at: Date.now() });
