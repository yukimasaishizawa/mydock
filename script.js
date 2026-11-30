import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signOut,
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import {
  getDatabase,
  onValue,
  ref,
  serverTimestamp,
  set,
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js';

const firebaseConfig = {
  apiKey: 'AIzaSyBuwOyr8uRYmLeYVMq21ISCL1N-qYD5sqk',
  authDomain: 'mydock-7b802.firebaseapp.com',
  databaseURL: 'https://mydock-7b802-default-rtdb.firebaseio.com/',
  projectId: 'mydock-7b802',
  storageBucket: 'mydock-7b802.firebasestorage.app',
  messagingSenderId: '127776690086',
  appId: '1:127776690086:web:bb37f8123132208a46c967',
  measurementId: 'G-FXL1WL4QKK',
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const database = getDatabase(app);

export function observeUser(callback, onError) {
  return onAuthStateChanged(auth, callback, onError);
}

export async function signInWithEmail(email, password) {
  await setPersistence(auth, browserLocalPersistence);
  return signInWithEmailAndPassword(auth, email, password);
}

export async function createEmailAccount(email, password) {
  await setPersistence(auth, browserLocalPersistence);
  return createUserWithEmailAndPassword(auth, email, password);
}

export function sendResetEmail(email) {
  return sendPasswordResetEmail(auth, email);
}

export function signOutUser() {
  return signOut(auth);
}

export function userWorkspaceRef(userId) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId)) {
    throw new Error('The Firebase user ID is invalid.');
  }
  return ref(database, `users/${userId}/mydock`);
}

export { onValue, serverTimestamp, set };
