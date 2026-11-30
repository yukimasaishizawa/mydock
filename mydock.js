import {
  getState,
  update,
  subscribe,
  elapsed,
  formatDuration,
  dateKey,
  cleanup,
  resetDemo,
  emptyWorkspace,
  validateState,
  selectWorkspace,
} from './js/storage.js';
import { icon, escapeHTML, toast, modal, closeModal, downloadJSON } from './js/ui.js';
import { renderDashboard, relockBalances } from './js/dashboard.js';
import { renderTasks, openTask } from './js/tasks.js';
import { renderFiles, exportFiles, importFiles } from './js/files.js';
import { requestToolHeight, watchToolFrameHeight } from './dock-utils.js';
import { startCloudSync } from './js/cloud-sync.js';

selectWorkspace(null);
const view = document.getElementById('view');
watchToolFrameHeight(view);
const knownTabs = ['dashboard', 'tasks', 'expenses', 'work', 'files'];
let currentTab = knownTabs.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'dashboard';
let installPrompt = null;
let rendering = false;
let workspaceTransition = false;
let accessLocked = false;
let firebaseModule = null;
let firebaseUser = null;
let firebaseUnsubscribe = () => {};
let firebaseAvailable = false;
let firebaseUnavailableReason = '';
let authReady = false;
let appStarted = false;
let settingsBody = null;
let cloudStatus = 'local';
let authFallbackTimer = null;
function trusted() {
  try {
    return localStorage.getItem('mydock:trusted') === 'yes';
  } catch {
    return false;
  }
}
function setTrusted(value) {
  localStorage.setItem('mydock:trusted', value ? 'yes' : 'no');
}
function setWorkspaceLocked(value) {
  accessLocked = value;
  document.querySelectorAll('.site-header, #view, .dock').forEach((element) => {
    element.inert = value;
  });
}
function render() {
  if (!appStarted || rendering) return;
  rendering = true;
  try {
    view.classList.toggle('tool-host', ['expenses', 'work'].includes(currentTab));
    if (currentTab === 'dashboard') renderDashboard(view);
    if (currentTab === 'tasks') renderTasks(view);
    if (currentTab === 'files') renderFiles(view).catch((err) => toast(err.message));
    if (['expenses', 'work'].includes(currentTab)) {
      const src =
        currentTab === 'expenses'
          ? './tools/expense_manager/expense_manager.html'
          : './tools/work_time_tracker/work_time_tracker.html';
      if (view.querySelector('iframe')?.getAttribute('src') !== src) {
        view.innerHTML = `<iframe class="tool-frame" title="${currentTab === 'expenses' ? 'Expense manager' : 'Work time tracker'}" src="${src}" scrolling="no"></iframe>`;
        const frame = view.querySelector('iframe');
        frame.addEventListener('load', () => requestToolHeight(frame));
      }
    }
    document.querySelectorAll('[data-tab]').forEach((b) => {
      const active = b.dataset.tab === currentTab;
      b.classList.toggle('active', active);
      if (active) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    const name = getState().profile.name || 'A';
    document.getElementById('profile-btn').textContent = name[0].toUpperCase();
  } finally {
    rendering = false;
  }
}
function go(tab, taskId) {
  if (accessLocked || !knownTabs.includes(tab)) return;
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
  if (e.message) toast('Something could not be completed. Your saved data is still here.');
});
window.addEventListener('unhandledrejection', (e) => {
  toast(e.reason?.message || 'This action could not be completed. Please try again.');
});
subscribe(() => {
  if (workspaceTransition) return;
  if (appStarted && ['dashboard', 'tasks'].includes(currentTab)) render();
});
function connection() {
  const online = navigator.onLine;
  document.getElementById('connection').classList.toggle('offline', !online);
  document.getElementById('connection-text').textContent = online ? 'Online' : 'Offline';
}
window.addEventListener('online', connection);
window.addEventListener('offline', connection);
connection();
function tick() {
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
setInterval(tick, 1000);
async function passwordHash(password, salt) {
  if (!crypto.subtle)
    throw new Error('Local passcodes require a secure browser context (HTTPS or localhost).');
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 120000, hash: 'SHA-256' },
    key,
    256,
  );
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function showAccess() {
  closeModal();
  if (document.querySelector('.auth-overlay')) return;
  const state = getState();
  const exists = !!state.profile.passwordHash;
  const previousFocus = document.activeElement;
  setWorkspaceLocked(true);
  const el = document.createElement('div');
  el.className = 'auth-overlay';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'Local workspace access');
  el.innerHTML = `<section class="auth-card"><img src="./files/logo.png" alt="My Dock"><div class="eyebrow">YOUR PERSONAL HARBOR</div><h1>${exists ? 'Back to your space.' : 'Make yourself at home.'}</h1><p>${exists ? 'Unlock your local workspace. Everything is right where you left it.' : 'A calmer place for your day. Set a local passcode once — this browser will remember you.'}</p><form id="access-form">${exists ? '' : `<label class="field">Your name<input name="name" value="${escapeHTML(state.profile.name)}" maxlength="60" required autocomplete="given-name"></label>`}<label class="field">${exists ? 'Passcode' : 'Create a passcode'}<input type="password" name="password" minlength="6" maxlength="128" required autocomplete="${exists ? 'current-password' : 'new-password'}" placeholder="At least 6 characters"></label><p id="access-error" role="alert" style="color:#b25246;display:none;margin:0"></p><button class="btn primary" type="submit">${exists ? 'Unlock my dock' : 'Open my dock'} ${icon('arrow', 15)}</button></form><p class="auth-note">${icon('shield', 12)} Browser-only access. No account is created online.<br>This convenience lock does not encrypt your stored data.</p></section>`;
  document.body.append(el);
  document.body.style.overflow = 'hidden';
  const keepFocus = (event) => {
    if (el.isConnected && !el.contains(event.target)) el.querySelector('input,button')?.focus();
  };
  document.addEventListener('focusin', keepFocus);
  el.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const fields = [...el.querySelectorAll('input,button:not([disabled])')];
    const first = fields[0],
      last = fields.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  });
  const form = el.querySelector('form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const values = new FormData(form);
      const p = String(values.get('password'));
      const profile = getState().profile;
      if (exists) {
        if ((await passwordHash(p, profile.salt)) !== profile.passwordHash)
          throw new Error('That passcode does not match. Please try again.');
      } else {
        const salt = crypto.randomUUID();
        const hash = await passwordHash(p, salt);
        update((s) => {
          s.profile.name = String(values.get('name')).trim() || 'Friend';
          s.profile.salt = salt;
          s.profile.passwordHash = hash;
        });
      }
      setTrusted(true);
      document.removeEventListener('focusin', keepFocus);
      setWorkspaceLocked(false);
      el.remove();
      document.body.style.overflow = '';
      render();
      (previousFocus?.isConnected
        ? previousFocus
        : document.getElementById('profile-btn')
      )?.focus();
      toast(
        exists
          ? 'Welcome back. Your space is ready.'
          : 'Your local workspace is ready. Make it yours.',
      );
    } catch (err) {
      const message = form.querySelector('#access-error');
      message.textContent = err.message;
      message.style.display = 'block';
    } finally {
      button.disabled = false;
    }
  };
  requestAnimationFrame(() => form.querySelector('input')?.focus());
}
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
    local: 'Local only — sign in to sync this workspace.',
    connecting: 'Connecting to your private Firebase workspace…',
    syncing: 'Saving changes to your Firebase workspace…',
    synced: 'Your workspace is synced with Firebase.',
    error: `Cloud sync needs attention: ${firebaseUnavailableReason || 'check your connection and Realtime Database Rules.'}`,
  }[cloudStatus];
}
function setCloudStatus(status, error) {
  cloudStatus = status;
  if (error) firebaseUnavailableReason = firebaseErrorMessage(error);
  const message = settingsBody?.querySelector('#cloud-sync-status');
  if (message) message.textContent = cloudStatusText();
  const pill = document.querySelector('.local-pill');
  if (pill) pill.textContent = firebaseUser ? 'Firebase sync' : 'Local workspace';
}
function renderCloudAuth(body = settingsBody) {
  const panel = body?.querySelector('#cloud-auth-panel');
  if (!panel) return;
  if (!firebaseAvailable) {
    panel.innerHTML = firebaseUnavailableReason
      ? `<strong>Cloud account unavailable.</strong><p class="small-text">${escapeHTML(firebaseUnavailableReason)} Local use remains available. Reload this page while online to retry.</p>`
      : '<strong>Preparing Firebase account…</strong><p class="small-text">You can continue with your local workspace while the cloud module loads.</p>';
    return;
  }
  if (!authReady) {
    panel.innerHTML = '<strong>Checking your Firebase account…</strong><p class="small-text">Your local workspace is not sent anywhere until you sign in.</p>';
    return;
  }
  if (firebaseUser) {
    panel.innerHTML = `<strong>Signed in as ${escapeHTML(firebaseUser.email || 'Firebase user')}</strong><p class="small-text">Your tasks, expenses, and work records sync under your account. Local passcode hashes and file contents are not uploaded.</p><p class="small-text" id="cloud-sync-status">${escapeHTML(cloudStatusText())}</p><button class="btn small" type="button" id="firebase-sign-out">Sign out</button>`;
    panel.querySelector('#firebase-sign-out').onclick = async (event) => {
      event.currentTarget.disabled = true;
      try {
        await firebaseModule.signOutUser();
        toast('Signed out. This browser is now using its local workspace.');
      } catch (error) {
        toast(firebaseErrorMessage(error));
      } finally {
        event.currentTarget.disabled = false;
      }
    };
    return;
  }
  panel.innerHTML = `<strong>Sync this workspace with Firebase</strong><p class="small-text">Sign in to sync tasks, expenses, and work records privately to your own account. Files and local passcodes stay on this device.</p><form id="firebase-auth-form" class="form-grid"><label class="field full">Email<input name="email" type="email" autocomplete="email" required maxlength="254"></label><label class="field full">Password<input name="password" type="password" autocomplete="current-password" minlength="6" maxlength="128" required></label><p class="small-text full" id="firebase-auth-error" role="alert" hidden></p><div class="full settings-actions"><button class="btn primary small" type="submit" name="action" value="signin">Sign in</button><button class="btn small" type="submit" name="action" value="create">Create account</button><button class="btn ghost small" type="submit" name="action" value="reset">Reset password</button></div></form><p class="small-text" id="cloud-sync-status">${escapeHTML(cloudStatusText())}</p>`;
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
  clearTimeout(authFallbackTimer);
  authFallbackTimer = null;
  const previousUid = firebaseUser?.uid || null;
  const nextUid = user?.uid || null;
  const changed = !authReady || previousUid !== nextUid;
  firebaseUser = user || null;
  authReady = true;
  if (changed) {
    workspaceTransition = true;
    try {
      firebaseUnsubscribe();
      firebaseUnsubscribe = () => {};
      selectWorkspace(nextUid);
      if (user?.email && !getState().profile.email) {
        update((state) => {
          state.profile.email = user.email;
        }, { preserveDemo: true });
      }
      try {
        cleanup();
      } catch (error) {
        toast(error.message);
      }
    } finally {
      workspaceTransition = false;
    }
    appStarted = true;
    render();
    const frame = view.querySelector('iframe');
    if (frame) frame.contentWindow?.location.reload();
    if (!trusted() || !getState().profile.passwordHash) showAccess();
    if (user) {
      startCloudSync(user.uid, { onStatus: setCloudStatus })
        .then((stop) => {
          if (firebaseUser?.uid === user.uid) firebaseUnsubscribe = stop;
          else stop();
        })
        .catch((error) => setCloudStatus('error', error));
    } else {
      setCloudStatus('local');
    }
  }
  renderCloudAuth();
  const pill = document.querySelector('.local-pill');
  if (pill) pill.textContent = firebaseUser ? 'Firebase sync' : 'Local workspace';
}
async function initializeFirebaseAuth() {
  authFallbackTimer = setTimeout(() => {
    if (!authReady) activateWorkspace(null);
  }, 1500);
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
}
function settings() {
  if (accessLocked) return;
  const s = getState();
  const body = modal(
    'Your workspace',
    `
    <div class="settings-note" id="cloud-auth-panel"></div>
    <div class="settings-note">${icon('shield', 18)} <strong>Local-first privacy.</strong><br>Without signing in, your workspace stays in this browser. When signed in, tasks, expenses, and work records sync to your Firebase account. Files and local passcode hashes remain on this device. Preview and the published site have separate storage.</div>
    <form id="profile-form" class="form-grid"><label class="field">Your name<input name="name" value="${escapeHTML(s.profile.name)}" maxlength="60" required></label><label class="field">Profile email (optional; syncs with this workspace)<input name="email" type="email" value="${escapeHTML(s.profile.email || '')}"></label><div class="full"><button class="btn primary small">Save profile</button></div></form>
    <div class="divider"></div><h3>Keep a little peace of mind</h3><p class="muted small-text">Back up your entire workspace, including files. Browser storage can be cleared by your device. Imported backups replace existing data after confirmation.</p><div class="settings-actions"><button class="btn" id="backup-all">${icon('download', 15)} Export backup</button><button class="btn" id="restore-all">${icon('upload', 15)} Restore backup</button><input type="file" id="backup-input" accept="application/json,.json" hidden></div>
    <div class="divider"></div><h3>A space on your home screen</h3><p class="muted small-text">Install My Dock for an app-like, offline-ready workspace. On Safari, use Share → Add to Home Screen (iPhone), or File → Add to Dock (Mac). Other browsers may offer an install button in their address bar.</p><button class="btn" id="install-app">${icon('plus', 15)} Install My Dock</button>
    <div class="divider"></div><h3>Your local passcode</h3><p class="muted small-text">This is a convenience lock, not encryption or a cloud login. Forgotten passcodes cannot be recovered online. A trusted browser stays unlocked until you lock it.</p><div class="settings-actions"><button class="btn" id="lock-workspace">${icon('lock', 15)} Lock workspace</button><button class="btn" id="change-passcode">${icon('edit', 15)} Change passcode</button></div>
    <div class="divider"></div><h3>Make it yours</h3><p class="muted small-text">${s.demo ? 'You are exploring a sample workspace. Start fresh to replace demo tasks, transactions and shifts with your own.' : 'This is your personal workspace.'} Completed tasks expire after 30 days; work records expire after one year, checked when you open the app.</p><div class="settings-actions"><button class="btn danger" id="start-fresh">Start fresh</button><button class="btn" id="reset-demo">Load sample data</button></div><p class="muted" style="font-size:10px;margin:20px 0 0">My Dock 1.0 · Saved on this origin · Weather by Open-Meteo<br>Files are kept in IndexedDB. Other data is kept in LocalStorage.</p>`,
  );
  settingsBody = body;
  renderCloudAuth(body);
  body.querySelector('#profile-form').onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    update((s) => {
      s.profile.name = String(f.get('name')).trim() || 'Friend';
      s.profile.email = String(f.get('email'));
    });
    toast('Profile saved on this device.');
  };
  body.querySelector('#backup-all').onclick = async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      const state = structuredClone(getState());
      state.profile.passwordHash = '';
      state.profile.salt = '';
      const files = await exportFiles();
      downloadJSON(
        { format: 'mydock-backup', version: 1, exportedAt: new Date().toISOString(), state, files },
        `mydock-backup-${dateKey()}.json`,
      );
      toast('Backup downloaded. Your passcode is not included.');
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
      const old = getState();
      const oldFiles = await exportFiles();
      restored.profile.passwordHash = old.profile.passwordHash;
      restored.profile.salt = old.profile.salt;
      try {
        await importFiles(backup.files);
        update((s) => Object.assign(s, restored));
      } catch (err) {
        await importFiles(oldFiles);
        throw err;
      }
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key?.startsWith('mydock:draft:')) localStorage.removeItem(key);
      }
      cleanup();
      closeModal();
      render();
      toast('Your backup has been restored on this device.');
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
  body.querySelector('#lock-workspace').onclick = () => {
    setTrusted(false);
    relockBalances();
    render();
    showAccess();
  };
  body.querySelector('#change-passcode').onclick = () => {
    const form = modal(
      'Change local passcode',
      `<form class="form-grid" id="passcode-form"><label class="field full">Current passcode<input name="current" type="password" required autocomplete="current-password"></label><label class="field full">New passcode<input name="next" type="password" minlength="6" maxlength="128" required autocomplete="new-password"></label><div class="full"><button class="btn primary">Update passcode</button></div></form>`,
    ).querySelector('form');
    form.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const f = new FormData(form);
        const p = getState().profile;
        if ((await passwordHash(String(f.get('current')), p.salt)) !== p.passwordHash)
          throw new Error('Current passcode does not match.');
        const salt = crypto.randomUUID(),
          hash = await passwordHash(String(f.get('next')), salt);
        update((s) => {
          s.profile.salt = salt;
          s.profile.passwordHash = hash;
        });
        closeModal();
        toast('Local passcode updated.');
      } catch (err) {
        toast(err.message);
      }
    };
  };
  body.querySelector('#start-fresh').onclick = async () => {
    if (
      window.confirm(
        'Remove all sample/current tasks, transactions and shifts? Local files and your profile are kept. Export a backup first.',
      )
    ) {
      emptyWorkspace();
      closeModal();
      go('dashboard');
      toast('A fresh start. Your next small win awaits.');
    }
  };
  body.querySelector('#reset-demo').onclick = () => {
    if (
      window.confirm(
        'Replace current tasks, transactions and shifts with sample data? Local files and your profile are kept.',
      )
    ) {
      const profile = getState().profile;
      resetDemo();
      update((s) => {
        s.profile = profile;
      });
      closeModal();
      go('dashboard');
      toast('Sample workspace loaded.');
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
