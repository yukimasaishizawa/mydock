import {
  getState,
  update,
  subscribe,
  elapsed,
  formatDuration,
  dateKey,
  cleanup,
  emptyWorkspace,
  validateState,
  selectWorkspace,
  setFinanceCloudReady,
  isWorkspaceReady,
  setWorkspaceReady,
} from './js/storage.js';
import { icon, escapeHTML, toast, modal, closeModal, downloadJSON } from './js/ui.js';
import { renderDashboard, relockBalances } from './js/dashboard.js';
import { renderTasks, openTask } from './js/tasks.js';
import { renderFiles, exportFiles, importFiles } from './js/files.js';
import { requestToolHeight, watchToolFrameHeight } from './dock-utils.js';
import { startCloudSync } from './js/cloud-sync.js';
import {
  enableNotifications,
  disableNotifications,
  restoreNotificationRegistration,
} from './js/notifications.js';

selectWorkspace(null);
const view = document.getElementById('view');
watchToolFrameHeight(view);
const knownTabs = ['dashboard', 'tasks', 'expenses', 'work', 'files'];
let currentTab = knownTabs.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'dashboard';
let lastTickDate = dateKey();
let installPrompt = null;
let rendering = false;
let workspaceTransition = false;
let firebaseModule = null;
let firebaseUser = null;
let firebaseUnsubscribe = () => {};
let firebaseAvailable = false;
let firebaseUnavailableReason = '';
let authReady = false;
let appStarted = false;
let activeWorkspaceId = null;
let firebaseInitialization = null;
let settingsBody = null;
let cloudStatus = 'connecting';
let cleanedWorkspaceId = null;
let profileEmailSetFor = null;
let notificationStatus = '';
let notificationBusy = false;
function renderWorkspaceGate(container) {
  const title =
    cloudStatus === 'error'
      ? 'Firebase connection needs attention.'
      : cloudStatus === 'connecting' || cloudStatus === 'syncing'
        ? 'Connecting to your Firebase workspace…'
        : 'Sign in to your Firebase workspace.';
  const detail =
    cloudStatus === 'error'
      ? 'Dashboard, Tasks, Expenses, and Work time are unavailable until Firebase is reachable. No edits are stored on this device.'
      : 'Dashboard, Tasks, Expenses, and Work time load from Firebase only. Sign in and wait for the initial sync before viewing or editing this data.';
  container.innerHTML = `<section class="card empty-state"><span class="empty-icon">${icon('shield', 24)}</span><h2>${escapeHTML(title)}</h2><p>${escapeHTML(detail)}</p><button class="btn primary" type="button" data-open-settings>Open Firebase settings</button></section>`;
  container.querySelector('[data-open-settings]').onclick = settings;
}

function render() {
  if (!appStarted || rendering) return;
  rendering = true;
  try {
    view.classList.toggle('tool-host', ['expenses', 'work'].includes(currentTab));
    if (currentTab === 'files') {
      renderFiles(view, { user: firebaseUser }).catch((err) => toast(err.message));
    } else if (!isWorkspaceReady()) {
      renderWorkspaceGate(view);
    } else if (currentTab === 'dashboard') {
      renderDashboard(view);
    } else if (currentTab === 'tasks') {
      renderTasks(view);
    } else if (['expenses', 'work'].includes(currentTab)) {
      const src =
        currentTab === 'expenses'
          ? './tools/expense_manager/expense_manager.html'
          : './tools/work_time_tracker/work_time_tracker.html';
      if (view.querySelector('iframe')?.getAttribute('src') !== src) {
        view.innerHTML = `<iframe class="tool-frame" title="${currentTab === 'expenses' ? 'Expense manager' : 'Work time tracker'}" src="${src}" scrolling="no"></iframe>`;
        const frame = view.querySelector('iframe');
        frame.addEventListener('load', () => {
          requestToolHeight(frame);
          if (currentTab === 'expenses') sendFinanceStateToFrame();
          if (currentTab === 'work') sendWorkspaceStateToFrame();
        });
      } else if (currentTab === 'expenses') {
        sendFinanceStateToFrame();
      } else {
        sendWorkspaceStateToFrame();
      }
    }
    document.querySelectorAll('[data-tab]').forEach((button) => {
      const active = button.dataset.tab === currentTab;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    const name = getState().profile.name || 'A';
    document.getElementById('profile-btn').textContent = name[0].toUpperCase();
  } finally {
    rendering = false;
  }
}
function sendFinanceStateToFrame() {
  const frame = view.querySelector('iframe');
  if (currentTab !== 'expenses' || !frame?.contentWindow) return;
  const state = getState();
  frame.contentWindow.postMessage(
    {
      type: 'mydock:finance-state',
      ready: isWorkspaceReady(),
      status: cloudStatus,
      transactions: state.transactions,
      accounts: state.accounts,
    },
    location.origin,
  );
}
function sendWorkspaceStateToFrame() {
  const frame = view.querySelector('iframe');
  if (currentTab !== 'work' || !frame?.contentWindow) return;
  frame.contentWindow.postMessage(
    {
      type: 'mydock:workspace-state',
      ready: isWorkspaceReady(),
      status: cloudStatus,
      state: getState(),
    },
    location.origin,
  );
}
function go(tab, taskId) {
  if (!knownTabs.includes(tab)) return;
  relockBalances();
  currentTab = tab;
  history.replaceState(null, '', `#${tab}`);
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (taskId) openTask(taskId);
}
document.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => go(b.dataset.tab)));
window.addEventListener('hashchange', () => go(location.hash.slice(1)));
window.addEventListener('dock:navigate', (e) => go(e.detail.tab, e.detail.taskId));
window.addEventListener('dock:storage-error', (e) => toast(e.detail));
window.addEventListener('error', (e) => {
  if (e.message) toast('Something could not be completed. Check your Firebase connection.');
});
window.addEventListener('unhandledrejection', (e) => {
  toast(e.reason?.message || 'This action could not be completed. Please try again.');
});
subscribe(() => {
  if (workspaceTransition) return;
  if (appStarted && ['dashboard', 'tasks'].includes(currentTab)) render();
  if (appStarted && currentTab === 'expenses') sendFinanceStateToFrame();
  if (appStarted && currentTab === 'work') sendWorkspaceStateToFrame();
});
window.addEventListener('message', (event) => {
  const frame = view.querySelector('iframe');
  if (event.origin !== location.origin || event.source !== frame?.contentWindow) return;
  try {
    if (currentTab === 'expenses' && event.data?.type === 'mydock:finance-update') {
      const next = validateState({
        ...getState(),
        transactions: event.data.transactions,
        accounts: event.data.accounts,
      });
      update((state) => {
        state.transactions = next.transactions;
        state.accounts = next.accounts;
      });
    } else if (currentTab === 'work' && event.data?.type === 'mydock:workspace-update') {
      const next = validateState(event.data.state);
      update((state) => Object.assign(state, next));
    }
  } catch {
    toast('The tool changes could not be validated for Firebase sync.');
  }
});
function connection() {
  const online = navigator.onLine;
  document.getElementById('connection').classList.toggle('offline', !online);
  document.getElementById('connection-text').textContent = online ? 'Online' : 'Offline';
}
window.addEventListener('online', () => {
  connection();
  if (firebaseUser) setCloudStatus('connecting');
  if (!firebaseAvailable) initializeFirebaseAuth();
});
window.addEventListener('offline', () => {
  connection();
  if (firebaseUser) setCloudStatus('connecting');
});
connection();
function tick() {
  const currentDate = dateKey();
  if (currentDate !== lastTickDate) {
    lastTickDate = currentDate;
    if (currentTab === 'dashboard' && appStarted && isWorkspaceReady()) render();
  }
  const s = getState();
  document.querySelectorAll('[data-elapsed]').forEach((el) => {
    const t = s.tasks.find((t) => t.id === el.dataset.elapsed);
    if (t) el.textContent = formatDuration(elapsed(t));
  });
  document
    .querySelectorAll('[data-clock]')
    .forEach((el) => (el.textContent = new Date().toLocaleTimeString('en-GB')));
  document
    .querySelectorAll('[data-date]')
    .forEach(
      (el) =>
        (el.textContent = new Date().toLocaleDateString('en-US', {
          weekday: 'long',
          month: 'long',
          day: 'numeric',
          year: 'numeric',
        })),
    );
}
tick();
setInterval(tick, 1000);
function firebaseErrorMessage(error) {
  const messages = {
    'auth/invalid-credential': 'Email or password is incorrect.',
    'auth/user-not-found': 'No account was found for this email.',
    'auth/wrong-password': 'Email or password is incorrect.',
    'auth/email-already-in-use': 'An account already exists for this email.',
    'auth/weak-password': 'Choose a password with at least 6 characters.',
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/too-many-requests': 'Too many attempts. Wait a little and try again.',
    'auth/network-request-failed': 'Firebase could not connect. Check your internet connection.',
    'auth/operation-not-allowed': 'Email/Password sign-in is not enabled in Firebase Authentication.',
  };
  return messages[error?.code] || error?.message || 'Firebase could not complete that request.';
}
function cloudStatusText() {
  return {
    'auth-required': 'Sign in to load and edit your Firebase workspace.',
    connecting: 'Connecting to your private Firebase workspace…',
    syncing: 'Saving changes to Firebase…',
    synced: 'Your workspace is synced with Firebase.',
    error: `Firebase sync needs attention: ${firebaseUnavailableReason || 'check your connection and Realtime Database Rules.'}`,
  }[cloudStatus] || 'Firebase sign-in is required. No workspace data is stored on this device.';
}

function setCloudStatus(status, error) {
  cloudStatus = status;
  if (error) firebaseUnavailableReason = firebaseErrorMessage(error);
  if (status === 'synced' && firebaseUser) {
    setWorkspaceReady(true);
    setFinanceCloudReady(true);
    if (cleanedWorkspaceId !== firebaseUser.uid) {
      cleanedWorkspaceId = firebaseUser.uid;
      try {
        cleanup();
      } catch (cleanupError) {
        toast(cleanupError.message);
      }
    }
    if (firebaseUser.email && profileEmailSetFor !== firebaseUser.uid && !getState().profile.email) {
      profileEmailSetFor = firebaseUser.uid;
      update((state) => {
        state.profile.email = firebaseUser.email;
      });
    }
  } else if (['connecting', 'error', 'auth-required'].includes(status)) {
    setWorkspaceReady(false);
    setFinanceCloudReady(false);
  }
  const message = settingsBody?.querySelector('#cloud-sync-status');
  if (message) message.textContent = cloudStatusText();
  const pill = document.querySelector('.local-pill');
  if (pill)
    pill.textContent = isWorkspaceReady()
      ? 'Firebase synced'
      : firebaseUser
        ? 'Firebase connecting'
        : 'Sign-in required';
  sendFinanceStateToFrame();
  sendWorkspaceStateToFrame();
  if (appStarted) render();
  refreshSettingsControls();
}

function refreshSettingsControls() {
  if (!settingsBody) return;
  const canEdit = isWorkspaceReady();
  settingsBody
    .querySelectorAll('#profile-form input, #profile-form button, #backup-all, #restore-all, #start-fresh')
    .forEach((element) => (element.disabled = !canEdit));
}

function renderCloudAuth(body = settingsBody) {
  const panel = body?.querySelector('#cloud-auth-panel');
  if (!panel) return;
  if (!firebaseAvailable) {
    panel.innerHTML = firebaseUnavailableReason
      ? `<strong>Firebase account unavailable.</strong><p class="small-text">${escapeHTML(firebaseUnavailableReason)} Workspace data remains unavailable until Firebase reconnects. Reload this page while online to retry.</p>`
      : '<strong>Preparing Firebase account…</strong><p class="small-text">Dashboard, Tasks, Expenses, and Work time are not available until Firebase sign-in and sync complete.</p>';
    return;
  }
  if (!authReady) {
    panel.innerHTML = '<strong>Checking your Firebase account…</strong><p class="small-text">Workspace data is read from Firebase only.</p>';
    return;
  }
  if (firebaseUser) {
    panel.innerHTML = `<strong>Signed in as ${escapeHTML(firebaseUser.email || 'Firebase user')}</strong><p class="small-text">Dashboard, tasks, expenses, and work records are loaded from and saved to Firebase only. Firebase sign-in state is managed by Firebase Authentication; File tab storage is unchanged.</p><p class="small-text" id="cloud-sync-status">${escapeHTML(cloudStatusText())}</p><div class="divider"></div><h3>Task notifications</h3><p class="small-text" id="notification-status" aria-live="polite"></p><div class="settings-actions"><button class="btn primary small" type="button" id="notification-enable">Enable on this device</button><button class="btn small" type="button" id="notification-disable">Disable on this device</button></div><p class="small-text">Notifications are sent at 6:00 and 17:00 Japan time. Browser permission is requested only after you press Enable. On iPhone or iPad, add My Dock to the Home Screen and open that installed app first; iOS/iPadOS 16.4 or later is required.</p><button class="btn small" type="button" id="firebase-sign-out">Sign out</button>`;
    bindNotificationControls(panel);
    panel.querySelector('#firebase-sign-out').onclick = async (event) => {
      event.currentTarget.disabled = true;
      try {
        await firebaseModule.signOutUser();
        toast('Signed out. Workspace data is no longer available on this device.');
      } catch (error) {
        toast(firebaseErrorMessage(error));
      } finally {
        event.currentTarget.disabled = false;
      }
    };
    return;
  }
  panel.innerHTML = `<strong>Sync this workspace with Firebase</strong><p class="small-text">Sign in to load Dashboard, Tasks, Expenses, and Work time from your private Firebase account. These app records are not saved on this device. File tab behavior is unchanged.</p><form id="firebase-auth-form" class="form-grid"><label class="field full">Email<input name="email" type="email" autocomplete="email" required maxlength="254"></label><label class="field full">Password<input name="password" type="password" autocomplete="current-password" minlength="6" maxlength="128" required></label><p class="small-text full" id="firebase-auth-error" role="alert" hidden></p><div class="full settings-actions"><button class="btn primary small" type="submit" name="action" value="signin">Sign in</button><button class="btn small" type="submit" name="action" value="create">Create account</button><button class="btn ghost small" type="submit" name="action" value="reset">Reset password</button></div></form><p class="small-text" id="cloud-sync-status">${escapeHTML(cloudStatusText())}</p>`;
  panel.querySelector('button[value="reset"]').formNoValidate = true;
  panel.querySelector('#firebase-auth-form').onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitButtons = [...form.querySelectorAll('button')];
    const errorBox = form.querySelector('#firebase-auth-error');
    const values = new FormData(form);
    const email = String(values.get('email') || '').trim();
    const password = String(values.get('password') || '');
    const action = event.submitter?.value || 'signin';
    errorBox.hidden = true;
    submitButtons.forEach((button) => (button.disabled = true));
    try {
      if (action === 'reset') {
        await firebaseModule.sendResetEmail(email);
        toast('Password reset email sent. Check your inbox.');
      } else if (action === 'create') {
        await firebaseModule.createEmailAccount(email, password);
        toast('Firebase account created. Your workspace is syncing.');
      } else {
        await firebaseModule.signInWithEmail(email, password);
        toast('Signed in. Your workspace is syncing.');
      }
    } catch (error) {
      errorBox.textContent = firebaseErrorMessage(error);
      errorBox.hidden = false;
    } finally {
      submitButtons.forEach((button) => (button.disabled = false));
    }
  };
}
function activateWorkspace(user) {
  const previousWorkspaceId = activeWorkspaceId;
  const nextUid = user?.uid ?? null;
  const changed = !authReady || previousWorkspaceId !== nextUid;
  activeWorkspaceId = nextUid;
  firebaseUser = user || null;
  authReady = true;
  if (changed) {
    workspaceTransition = true;
    try {
      firebaseUnsubscribe();
      firebaseUnsubscribe = () => {};
      selectWorkspace(nextUid);
      cleanedWorkspaceId = null;
      profileEmailSetFor = null;
    } finally {
      workspaceTransition = false;
    }
    appStarted = true;
    cloudStatus = user ? 'connecting' : 'auth-required';
    setWorkspaceReady(false);
    setFinanceCloudReady(false);
    render();
    if (user) {
      notificationStatus = '';
      void restoreNotificationRegistration(user.uid)
        .then((restored) => {
          if (firebaseUser?.uid !== user.uid) return;
          notificationStatus = restored
            ? 'Notifications are enabled on this device and the registration is synced with Firebase.'
            : '';
          refreshNotificationControls();
        })
        .catch((error) => {
          if (firebaseUser?.uid !== user.uid) return;
          notificationStatus = `Notification registration could not be restored: ${error.message}`;
          refreshNotificationControls();
        });
      startCloudSync(user.uid, { onStatus: setCloudStatus })
        .then((stop) => {
          if (firebaseUser?.uid === user.uid) firebaseUnsubscribe = stop;
          else stop();
        })
        .catch((error) => setCloudStatus('error', error));
    }
  }
  renderCloudAuth();
  const pill = document.querySelector('.local-pill');
  if (pill)
    pill.textContent = isWorkspaceReady()
      ? 'Firebase synced'
      : firebaseUser
        ? 'Firebase connecting'
        : 'Sign-in required';
}

function notificationDefaultStatus() {
  if (!('Notification' in window) || !('serviceWorker' in navigator)) {
    return 'This browser does not support web push notifications.';
  }
  if (!globalThis.__MYDOCK_VAPID_KEY__) {
    return 'Add the Firebase Web Push public key to notification-config.js before enabling notifications.';
  }
  if (Notification.permission === 'denied') {
    return 'Notifications are blocked in browser settings. Allow them there, then sign in again.';
  }
  if (Notification.permission === 'granted') {
    return 'Notifications are allowed by this browser. Device registration will be restored when you sign in.';
  }
  return 'Notifications are not enabled on this device yet.';
}

function refreshNotificationControls() {
  const panel = settingsBody?.querySelector('#cloud-auth-panel');
  if (!panel) return;
  const status = panel.querySelector('#notification-status');
  const enable = panel.querySelector('#notification-enable');
  const disable = panel.querySelector('#notification-disable');
  if (!status || !enable || !disable) return;
  status.textContent = notificationStatus || notificationDefaultStatus();
  const supported = 'Notification' in window && 'serviceWorker' in navigator;
  const configured = Boolean(globalThis.__MYDOCK_VAPID_KEY__);
  enable.disabled = notificationBusy || !firebaseUser || !supported || !configured;
  disable.disabled = notificationBusy || !firebaseUser || !supported || !configured;
}

function bindNotificationControls(panel) {
  panel.querySelector('#notification-enable').onclick = async () => {
    notificationBusy = true;
    refreshNotificationControls();
    try {
      await enableNotifications(firebaseUser.uid);
      notificationStatus = 'Notifications are enabled on this device and the registration is synced with Firebase.';
      toast('Task notifications enabled on this device.');
    } catch (error) {
      notificationStatus = error.message || 'Notifications could not be enabled.';
      toast(notificationStatus);
    } finally {
      notificationBusy = false;
      refreshNotificationControls();
    }
  };
  panel.querySelector('#notification-disable').onclick = async () => {
    notificationBusy = true;
    refreshNotificationControls();
    try {
      await disableNotifications(firebaseUser.uid);
      notificationStatus = 'Notifications are disabled on this device.';
      toast('Task notifications disabled on this device.');
    } catch (error) {
      notificationStatus = error.message || 'Notifications could not be disabled.';
      toast(notificationStatus);
    } finally {
      notificationBusy = false;
      refreshNotificationControls();
    }
  };
  refreshNotificationControls();
}

async function initializeFirebaseAuth() {
  if (firebaseAvailable || firebaseInitialization) return firebaseInitialization;
  firebaseInitialization = (async () => {
    try {
      firebaseModule = await import('./script.js');
      firebaseAvailable = true;
      renderCloudAuth();
      firebaseModule.observeUser(
        (user) => activateWorkspace(user),
        (error) => {
          if (!authReady) activateWorkspace(null);
          renderCloudAuth();
          setCloudStatus('error', error);
        },
      );
    } catch (error) {
      firebaseAvailable = false;
      firebaseUnavailableReason = firebaseErrorMessage(error);
      activateWorkspace(null);
      renderCloudAuth();
      setCloudStatus('error', error);
    }
  })();
  try {
    await firebaseInitialization;
  } finally {
    firebaseInitialization = null;
  }
}

function settings() {
  const s = getState();
  const body = modal(
    'Your workspace',
    `
    <div class="settings-note" id="cloud-auth-panel"></div>
    <div class="settings-note">${icon('shield', 18)} <strong>Your data, your workspace.</strong><br>Dashboard, Tasks, Expenses, and Work time are loaded from and saved directly to Firebase. Editing is available only while signed in and connected; unsynced changes are not cached on this device. File tab behavior is unchanged. Preview and the published site use separate Firebase authentication sessions.</div>
    <p class="muted small-text">Your display name is part of the Firebase workspace and is available on your signed-in devices.</p><form id="profile-form" class="form-grid"><label class="field">Your name<input name="name" value="${escapeHTML(s.profile.name)}" maxlength="60" required></label><label class="field">Profile email (optional; syncs with this workspace)<input name="email" type="email" value="${escapeHTML(s.profile.email || '')}"></label><div class="full"><button class="btn primary small">Save profile</button></div></form>
    <div class="divider"></div><h3>Keep a little peace of mind</h3><p class="muted small-text">Back up your entire workspace, including files. The downloaded backup is a user-requested file. Restored Dashboard, Tasks, Expenses, and Work time data is written to Firebase after confirmation.</p><div class="settings-actions"><button class="btn" id="backup-all">${icon('upload', 15)} Export backup</button><button class="btn" id="restore-all">${icon('download', 15)} Restore backup</button><input type="file" id="backup-input" accept="application/json,.json" hidden></div>
    <div class="divider"></div><h3>A space on your home screen</h3><p class="muted small-text">Install My Dock for an app-like, offline-ready workspace. On Safari, use Share → Add to Home Screen (iPhone), or File → Add to Dock (Mac). Other browsers may offer an install button in their address bar.</p><button class="btn" id="install-app">${icon('plus', 15)} Install My Dock</button>
    <div class="divider"></div><h3>Local access</h3><p class="muted small-text">Firebase Authentication controls access to Dashboard, Tasks, Expenses, and Work time. The app does not cache those records on this device.</p>
    <div class="divider"></div><h3>Make it yours</h3>
    <p class="muted small-text">${s.demo
      ? 'This workspace contains sample data from an earlier version. Start fresh to clear tasks, transactions and shifts.'
      : 'This is your personal workspace.'} Completed tasks expire after 30 days; work records expire after one year, checked in the Firebase workspace.</p>
    <div class="settings-actions">
      <button class="btn danger" id="start-fresh">Start fresh</button>
    </div>
    <p class="muted" style="font-size:10px;margin:20px 0 0">My Dock 1.0 · Dashboard, Tasks, Expenses, and Work time: Firebase only · Weather by Open-Meteo<br>File tab storage is unchanged. The app shell may be cached for offline launch; workspace records are not.</p>`,
  );
  settingsBody = body;
  renderCloudAuth(body);
  refreshSettingsControls();
  body.querySelector('#profile-form').onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    update((s) => {
      s.profile.name = String(f.get('name')).trim() || 'Friend';
      s.profile.email = String(f.get('email'));
    });
    toast('Profile saved to Firebase.');
  };
  body.querySelector('#backup-all').onclick = async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      const state = structuredClone(getState());
      const files = await exportFiles();
      downloadJSON(
        { format: 'mydock-backup', version: 1, exportedAt: new Date().toISOString(), state, files },
        `mydock-backup-${dateKey()}.json`,
      );
      toast('Backup downloaded.');
    } catch (err) {
      toast(err.message);
    } finally {
      b.disabled = false;
    }
  };
  const input = body.querySelector('#backup-input');
  body.querySelector('#restore-all').onclick = () => input.click();
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      if (file.size > 300 * 1024 * 1024)
        throw new Error('Choose a backup smaller than 300 MB (up to 200 MB of original files).');
      const backup = JSON.parse(await file.text());
      if (backup.format !== 'mydock-backup' || backup.version !== 1)
        throw new Error('This is not a My Dock backup.');
      const restored = validateState(backup.state);
      if (!Array.isArray(backup.files)) throw new Error('Backup files are missing.');
      if (
        !window.confirm(
          'Replace all current tasks, notes, transactions, work records and files with this backup? Export a backup first if you want to keep them.',
        )
      )
        return;
      const oldFiles = await exportFiles();
      try {
        await importFiles(backup.files);
        update((s) => Object.assign(s, restored));
      } catch (err) {
        await importFiles(oldFiles);
        throw err;
      }
      cleanup();
      closeModal();
      render();
      toast('Backup restored to your Firebase workspace.');
    } catch (err) {
      toast(err.message);
    } finally {
      input.value = '';
    }
  };
  body.querySelector('#install-app').onclick = async () => {
    if (installPrompt) {
      await installPrompt.prompt();
      installPrompt = null;
    } else
      toast(
        'Use your browser’s install menu. On Safari: Share → Add to Home Screen, or File → Add to Dock.',
      );
  };
  body.querySelector('#start-fresh').onclick = async () => {
    if (
      window.confirm(
        'Remove all tasks, transactions, shifts and opening balances from your Firebase workspace? File tab data and your profile are kept. Export a backup first.',
      )
    ) {
      emptyWorkspace();
      closeModal();
      go('dashboard');
      toast('A fresh start. Your next small win awaits.');
    }
  };
}
document.getElementById('settings-btn').innerHTML = icon('settings', 18);
document.getElementById('settings-btn').onclick = settings;
document.getElementById('profile-btn').onclick = settings;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
});
initializeFirebaseAuth();
if ('serviceWorker' in navigator)
  window.addEventListener('load', () =>
    navigator.serviceWorker
      .register('./sw.js')
      .catch(() =>
        toast('Offline installation is unavailable in this browser. Online use still works.'),
      ),
  );
