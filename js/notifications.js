const FIREBASE_VERSION = '13.4.0';
let modulesPromise;
let activeMessaging = null;

function appRoot() {
  return new URL('./', window.location.href);
}

function appIcon() {
  return new URL('files/applogo.png', appRoot()).href;
}

function validateUserId(userId) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId || '')) {
    throw new Error('The Firebase user ID is invalid.');
  }
}

async function loadModules() {
  const vapidKey = String(globalThis.__MYDOCK_VAPID_KEY__ || '').trim();
  if (!vapidKey) {
    throw new Error('Add the Firebase Web Push public key to notification-config.js first.');
  }
  if (
    !('Notification' in window) ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    throw new Error('This browser does not support web push notifications.');
  }

  if (!modulesPromise) {
    modulesPromise = Promise.all([
      import('../script.js'),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-database.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-messaging.js`),
    ]).catch((error) => {
      modulesPromise = null;
      throw error;
    });
  }

  const [firebase, databaseSdk, messagingSdk] = await modulesPromise;
  if (!(await messagingSdk.isSupported())) {
    throw new Error('Firebase push notifications are not supported in this browser context.');
  }
  if (firebase.auth.currentUser?.uid == null) {
    throw new Error('Sign in to Firebase before changing notification settings.');
  }
  return { firebase, databaseSdk, messagingSdk, vapidKey };
}

async function registerServiceWorker() {
  const root = appRoot();
  const registration = await navigator.serviceWorker.register(new URL('sw.js', root), {
    scope: root.pathname,
    updateViaCache: 'none',
  });
  await navigator.serviceWorker.ready;
  return registration;
}

async function deviceIdFor(token) {
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, '0'),
  ).join('');
}

function listenForForegroundMessages(messagingSdk, messaging) {
  if (activeMessaging === messaging) return;
  activeMessaging = messaging;
  messagingSdk.onMessage(messaging, (payload) => {
    const data = payload.data || {};
    const title = data.title || payload.notification?.title || 'My Dock';
    const body = data.body || payload.notification?.body || '';
    const url = data.url || `${appRoot().href}#tasks`;
    const icon = data.icon || appIcon();
    void navigator.serviceWorker.ready
      .then((registration) =>
        registration.showNotification(title, {
          body,
          icon,
          badge: icon,
          tag: data.tag || 'mydock-task-notification',
          data: { url },
        }),
      )
      .catch(() => {});
  });
}

async function getDeviceToken(messagingSdk, messaging, registration, vapidKey) {
  const token = await messagingSdk.getToken(messaging, {
    vapidKey,
    serviceWorkerRegistration: registration,
  });
  if (!token) {
    throw new Error('Firebase did not return a push token for this device.');
  }
  return token;
}

async function registerDevice(userId, requestPermission) {
  validateUserId(userId);
  if (!globalThis.__MYDOCK_VAPID_KEY__) {
    throw new Error('Add the Firebase Web Push public key to notification-config.js first.');
  }
  if (
    !('Notification' in window) ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    throw new Error('This browser does not support web push notifications.');
  }

  if (Notification.permission === 'default' && requestPermission) {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      throw new Error('Notifications were not allowed in this browser.');
    }
  } else if (Notification.permission !== 'granted') {
    throw new Error('Allow notifications in your browser settings first.');
  }

  const { firebase, databaseSdk, messagingSdk, vapidKey } = await loadModules();
  if (firebase.auth.currentUser?.uid !== userId) {
    throw new Error('The signed-in Firebase account changed. Reopen settings and try again.');
  }

  const registration = await registerServiceWorker();
  const messaging = messagingSdk.getMessaging(firebase.app);
  const token = await getDeviceToken(messagingSdk, messaging, registration, vapidKey);
  const deviceId = await deviceIdFor(token);
  const deviceRef = databaseSdk.ref(
    firebase.database,
    `notificationDevices/${userId}/${deviceId}`,
  );
  await databaseSdk.set(deviceRef, {
    userId,
    token,
    updatedAt: Date.now(),
  });
  listenForForegroundMessages(messagingSdk, messaging);
  return { deviceId };
}

export async function enableNotifications(userId) {
  return registerDevice(userId, true);
}

export async function restoreNotificationRegistration(userId) {
  if (
    !globalThis.__MYDOCK_VAPID_KEY__ ||
    !('Notification' in window) ||
    Notification.permission !== 'granted'
  ) {
    return false;
  }
  await registerDevice(userId, false);
  return true;
}

export async function disableNotifications(userId) {
  validateUserId(userId);
  const { firebase, databaseSdk, messagingSdk, vapidKey } = await loadModules();
  if (firebase.auth.currentUser?.uid !== userId) {
    throw new Error('The signed-in Firebase account changed. Reopen settings and try again.');
  }
  if (Notification.permission !== 'granted') {
    throw new Error('Allow notifications in browser settings temporarily, then disable this device here.');
  }

  const registration = await registerServiceWorker();
  const messaging = messagingSdk.getMessaging(firebase.app);
  const token = await getDeviceToken(messagingSdk, messaging, registration, vapidKey);
  const deviceId = await deviceIdFor(token);
  await databaseSdk.remove(
    databaseSdk.ref(firebase.database, `notificationDevices/${userId}/${deviceId}`),
  );
  await messagingSdk.deleteToken(messaging);
}
