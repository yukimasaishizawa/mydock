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
  get,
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

function privateFilePathsRef(userId) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId)) {
    throw new Error('The Firebase user ID is invalid.');
  }
  return ref(database, `users/${userId}/privateFiles/allowedPaths`);
}

function validPrivateFilePath(path) {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path.length <= 1024 &&
    !path.startsWith('/') &&
    !/[\\\u0000-\u001f\u007f]/.test(path) &&
    path
      .split('/')
      .every((part) => part && part !== '.' && part !== '..' && part.length <= 255) &&
    /\.(json|md|markdown|csv|txt|yaml|yml|toml|html|htm|pdf|png|jpe?g|gif|webp|avif|bmp|ico|svg|js|mjs|css|xml|log|ini|sql|py|sh|ts|tsx|jsx)$/i.test(path)
  );
}

export async function getPrivateFilePaths(userId) {
  const snapshot = await get(privateFilePathsRef(userId));
  const value = snapshot.val();
  const paths = Array.isArray(value)
    ? value
    : value && typeof value === 'object'
      ? Object.values(value)
      : [];
  return [...new Set(paths.filter(validPrivateFilePath))].sort();
}

export async function savePrivateFilePaths(userId, paths) {
  if (!Array.isArray(paths) || paths.length > 100) {
    throw new Error('Save up to 100 private file paths.');
  }
  if (paths.some((path) => !validPrivateFilePath(path))) {
    throw new Error('A file path is invalid or uses an unsupported format.');
  }
  const nextPaths = [...new Set(paths)];
  await set(privateFilePathsRef(userId), nextPaths.length ? nextPaths : null);
  return nextPaths.sort();
}

export function userWorkspaceRef(userId) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId)) {
    throw new Error('The Firebase user ID is invalid.');
  }
  return ref(database, `users/${userId}/mydock`);
}

export { onValue, serverTimestamp, set };
