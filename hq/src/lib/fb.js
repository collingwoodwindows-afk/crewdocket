// The same Firebase project as CrewDocket: one login, one set of records.
import { initializeApp } from 'firebase/app';
import { getAuth, browserLocalPersistence, setPersistence } from 'firebase/auth';
import { initializeFirestore, persistentLocalCache, persistentSingleTabManager } from 'firebase/firestore';
import { getFunctions } from 'firebase/functions';

const app = initializeApp({
  apiKey: 'AIzaSyAP5MOko5gJ6PDtPa0vkj8JBJqvJlHSpvk',
  authDomain: 'crewdocket.firebaseapp.com',
  projectId: 'crewdocket',
  storageBucket: 'crewdocket.firebasestorage.app',
  messagingSenderId: '200178989458',
  appId: '1:200178989458:web:4639276f3542753b8be94b'
});

export const auth = getAuth(app);
setPersistence(auth, browserLocalPersistence).catch(() => {});

// Cached on the phone, so Today and Approvals open on a job site with no signal.
let firestore;
try {
  firestore = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentSingleTabManager() }) });
} catch {
  firestore = initializeFirestore(app, {});
}
export const db = firestore;
export const fns = getFunctions(app, 'us-central1');

/** Where a card is finished today: CrewDocket's Tell screen. */
export const CREWDOCKET = 'https://app.crewdocket.com';
