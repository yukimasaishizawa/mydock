import { uid } from './storage.js';
import { icon, escapeHTML, toast, modal, markdown } from './ui.js';

const DB_NAME = 'mydock-files';
const CACHE_KEY = 'mydock:filetree';
const MAX_FILE = 50 * 1024 * 1024;
const MAX_TOTAL = 200 * 1024 * 1024;
const MAX_COUNT = 2000;
const MAX_PREVIEW = 2 * 1024 * 1024;
const MIME_PATTERN = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;
let dbPromise;
let currentPath = '';
let search = '';
let layout = 'grid';
let activeContainer = null;
let renderSequence = 0;
let records = [];
let busy = false;

function openDatabase() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('This browser does not support local file storage.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('metadata'))
        db.createObjectStore('metadata', { keyPath: 'key' });
    };
    request.onerror = () =>
      reject(
        new Error('Could not open local file storage. Check your browser storage permissions.'),
      );
    request.onblocked = () =>
      reject(new Error('Local file storage is busy in another tab. Close that tab and retry.'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = undefined;
      };
      resolve(db);
    };
  }).catch((error) => {
    dbPromise = undefined;
    throw error;
  });
  return dbPromise;
}

function transaction(db, stores, mode, run) {
  return new Promise((resolve, reject) => {
    let tx;
    let value;
    try {
      tx = db.transaction(stores, mode);
      tx.oncomplete = () => resolve(value);
      tx.onerror = () =>
        reject(
          new Error(
            tx.error?.name === 'QuotaExceededError'
              ? 'Storage is full. Export a backup and remove some files before trying again.'
              : 'Local file storage could not complete this change.',
          ),
        );
      tx.onabort = () =>
        reject(
          new Error(
            tx.error?.name === 'QuotaExceededError'
              ? 'Storage is full. No files were changed.'
              : 'The file change was cancelled. No partial import was saved.',
          ),
        );
      run(tx, (result) => {
        value = result;
      });
    } catch (error) {
      if (tx) {
        try {
          tx.abort();
        } catch {
          /* Already finished. */
        }
      }
      reject(error);
    }
  });
}

async function readRecords(db) {
  return transaction(db, ['files'], 'readonly', (tx, result) => {
    const request = tx.objectStore('files').getAll();
    request.onsuccess = () => result(request.result);
  });
}

function validatePath(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 1024 ||
    value.startsWith('/') ||
    /[\\\u0000-\u001f\u007f]/.test(value) ||
    /^[a-z]:/i.test(value)
  ) {
    throw new Error(
      'A file has an invalid relative path. Absolute paths and backslashes are not accepted.',
    );
  }
  const parts = value.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || part.length > 255))
    throw new Error('A file path contains an empty, oversized, or unsafe folder name.');
  return value;
}

function validateHierarchy(files) {
  const paths = new Set();
  for (const file of files) {
    if (paths.has(file.path)) throw new Error('The import contains duplicate file paths.');
    paths.add(file.path);
  }
  for (const path of paths) {
    const parts = path.split('/');
    parts.pop();
    while (parts.length) {
      if (paths.has(parts.join('/')))
        throw new Error(
          'A file and a folder cannot have the same path. Rename one before importing.',
        );
      parts.pop();
    }
  }
}

function mimeFor(name, supplied = '') {
  const ext = name.toLowerCase().split('.').pop();
  const types = {
    html: 'text/html',
    htm: 'text/html',
    md: 'text/markdown',
    markdown: 'text/markdown',
    txt: 'text/plain',
    csv: 'text/csv',
    json: 'application/json',
    js: 'text/javascript',
    mjs: 'text/javascript',
    css: 'text/css',
    xml: 'application/xml',
    svg: 'image/svg+xml',
    pdf: 'application/pdf',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    avif: 'image/avif',
    bmp: 'image/bmp',
    ico: 'image/x-icon',
  };
  return (
    types[ext] ||
    (MIME_PATTERN.test(supplied) ? supplied.toLowerCase() : 'application/octet-stream')
  );
}

function kindOf(file) {
  const type = mimeFor(file.name, file.type);
  if (type === 'text/html' || type === 'application/xhtml+xml') return 'html';
  if (type === 'text/markdown') return 'markdown';
  if (type.startsWith('image/')) return 'image';
  if (type === 'application/pdf') return 'pdf';
  if (
    type.startsWith('text/') ||
    /^(application\/(json|xml|javascript))$/.test(type) ||
    /\.(log|yaml|yml|toml|ini|sql|py|sh|ts|tsx|jsx)$/i.test(file.name)
  )
    return 'text';
  return 'binary';
}

function cacheMetadata(files) {
  try {
    sessionStorage.setItem(
      CACHE_KEY,
      JSON.stringify({
        version: 1,
        updated: Date.now(),
        files: files.map(({ id, path, name, type, size, modified }) => ({
          id,
          path,
          name,
          type,
          size,
          modified,
        })),
      }),
    );
  } catch {
    /* The cache is optional; IndexedDB remains the source of truth. */
  }
}

async function loadFiles() {
  const db = await openDatabase();
  const files = await readRecords(db);
  cacheMetadata(files);
  return files;
}

function notifyChange() {
  window.dispatchEvent(new CustomEvent('dock:files-change'));
}

function formatSize(size) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function formatModified(value) {
  return new Date(value).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function foldersOf(files) {
  const folders = new Set();
  files.forEach((file) => {
    const parts = file.path.split('/');
    parts.pop();
    while (parts.length) {
      folders.add(parts.join('/'));
      parts.pop();
    }
  });
  return [...folders].sort((a, b) => a.localeCompare(b));
}

function entriesAtPath() {
  const prefix = currentPath ? `${currentPath}/` : '';
  const visible = records.filter((file) => file.path.startsWith(prefix));
  if (search.trim()) {
    const needle = search.trim().toLocaleLowerCase();
    return visible
      .filter(
        (file) =>
          file.name.toLocaleLowerCase().includes(needle) ||
          file.path.toLocaleLowerCase().includes(needle),
      )
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((file) => ({ folder: false, file, path: file.path, name: file.name }));
  }
  const folders = new Map();
  const files = [];
  visible.forEach((file) => {
    const relative = file.path.slice(prefix.length);
    const slash = relative.indexOf('/');
    if (slash >= 0) {
      const name = relative.slice(0, slash);
      const path = `${prefix}${name}`;
      if (!folders.has(path)) folders.set(path, { folder: true, path, name, count: 0 });
      folders.get(path).count += 1;
    } else files.push({ folder: false, file, path: file.path, name: file.name });
  });
  return [...folders.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .concat(files.sort((a, b) => a.name.localeCompare(b.name)));
}

function breadcrumbHTML() {
  let path = '';
  const crumbs = [
    `<button type="button" class="btn ghost small" data-folder="" ${!currentPath ? 'aria-current="page"' : ''}>${icon('folder', 16)} All files</button>`,
  ];
  currentPath
    .split('/')
    .filter(Boolean)
    .forEach((part, index, parts) => {
      path = path ? `${path}/${part}` : part;
      crumbs.push(
        `${icon('chevron', 14)}<button type="button" class="btn ghost small" data-folder="${escapeHTML(path)}" ${index === parts.length - 1 ? 'aria-current="page"' : ''}>${escapeHTML(part)}</button>`,
      );
    });
  return crumbs.join('');
}

function sidebarHTML() {
  const folders = foldersOf(records).filter((path) => !path.includes('/'));
  return `<div class="section-title">LOCATIONS</div><button class="btn ghost ${!currentPath ? 'active' : ''}" type="button" data-folder="" ${!currentPath ? 'aria-current="page"' : ''}>${icon('folder')} All files <span class="muted">${records.length}</span></button>${folders.map((path) => `<button type="button" class="btn ghost ${currentPath === path || currentPath.startsWith(`${path}/`) ? 'active' : ''}" data-folder="${escapeHTML(path)}">${icon('folder')} ${escapeHTML(path)}</button>`).join('')}<div class="divider"></div><p class="muted">${icon('lock', 16)} Browser-local storage</p><p class="muted">Files stay in this browser. No GitHub connection or automatic device sync.</p>`;
}

function fileIcon(file) {
  const kind = kindOf(file);
  return kind === 'html' || kind === 'text' ? 'code' : 'file';
}

function entryHTML(entry) {
  const encodedPath = escapeHTML(entry.path);
  const label = escapeHTML(entry.name);
  if (entry.folder) {
    return `<article class="file-card card"><button type="button" class="btn ghost full" data-folder="${encodedPath}" aria-label="Open folder ${label}">${icon('folder', 34)}<strong>${label}</strong></button><p class="muted">${entry.count} ${entry.count === 1 ? 'file' : 'files'}</p><button type="button" class="icon-btn" data-delete-folder="${encodedPath}" aria-label="Delete folder ${label}">${icon('trash', 17)}</button></article>`;
  }
  const file = entry.file;
  return `<article class="file-card card"><button type="button" class="btn ghost full" data-preview="${escapeHTML(file.id)}" aria-label="Preview ${label}">${icon(fileIcon(file), 34)}<strong>${label}</strong></button>${file.id.startsWith('demo-') ? '<span class="badge">Demo</span>' : ''}<p class="muted">${escapeHTML(formatSize(file.size))} · ${escapeHTML(formatModified(file.modified))}</p>${search.trim() ? `<p class="muted">${encodedPath}</p>` : ''}<div class="row gap"><button class="btn ghost small" type="button" data-preview="${escapeHTML(file.id)}">${icon('eye', 16)} Preview</button><button class="icon-btn" type="button" data-delete="${escapeHTML(file.id)}" aria-label="Delete ${label}">${icon('trash', 17)}</button></div></article>`;
}

function listHTML(entries) {
  return `<div class="table-wrap"><table><thead><tr><th scope="col">Name</th><th scope="col">Size</th><th scope="col">Modified</th><th scope="col">Actions</th></tr></thead><tbody>${entries
    .map((entry) => {
      const label = escapeHTML(entry.name);
      if (entry.folder)
        return `<tr><td><button class="btn ghost small" type="button" data-folder="${escapeHTML(entry.path)}">${icon('folder', 18)} ${label}</button></td><td>${entry.count} files</td><td>—</td><td><button class="icon-btn" type="button" data-delete-folder="${escapeHTML(entry.path)}" aria-label="Delete folder ${label}">${icon('trash', 17)}</button></td></tr>`;
      const file = entry.file;
      return `<tr><td><button class="btn ghost small" type="button" data-preview="${escapeHTML(file.id)}">${icon(fileIcon(file), 18)} ${label}</button>${file.id.startsWith('demo-') ? ' <span class="badge">Demo</span>' : ''}${search.trim() ? `<div class="muted">${escapeHTML(file.path)}</div>` : ''}</td><td>${escapeHTML(formatSize(file.size))}</td><td>${escapeHTML(formatModified(file.modified))}</td><td><button class="icon-btn" type="button" data-delete="${escapeHTML(file.id)}" aria-label="Delete ${label}">${icon('trash', 17)}</button></td></tr>`;
    })
    .join('')}</tbody></table></div>`;
}

function paintBody(container = activeContainer) {
  if (!container?.querySelector('[data-files-results]')) return;
  const available = foldersOf(records);
  if (currentPath && !available.includes(currentPath)) currentPath = '';
  const entries = entriesAtPath();
  container.querySelector('[data-files-breadcrumbs]').innerHTML = breadcrumbHTML();
  container.querySelector('[data-files-sidebar]').innerHTML = sidebarHTML();
  container.querySelector('[data-files-count]').textContent =
    `${entries.length} ${search.trim() ? 'results' : 'items'} · ${formatSize(records.reduce((total, file) => total + file.size, 0))} stored`;
  const results = container.querySelector('[data-files-results]');
  results.innerHTML = entries.length
    ? layout === 'grid'
      ? `<div class="file-grid">${entries.map(entryHTML).join('')}</div>`
      : listHTML(entries)
    : `<div class="empty-state">${icon('folder', 36)}<h3>${search.trim() ? 'No matching files' : 'A little room for your files'}</h3><p class="muted">${search.trim() ? 'Try another filename or search from All files.' : 'Import a document or a folder to keep it close.'}</p></div>`;
  container.querySelectorAll('[data-layout]').forEach((button) => {
    const selected = button.dataset.layout === layout;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  setBusy(busy);
}

function setBusy(value) {
  busy = value;
  activeContainer
    ?.querySelectorAll(
      '[data-import-files], [data-import-folder], [data-delete], [data-delete-folder]',
    )
    .forEach((button) => {
      button.disabled = value;
    });
  const status = activeContainer?.querySelector('[data-files-status]');
  if (status) status.textContent = value ? 'Saving files locally…' : '';
}

const PRIVATE_DATA_PREFIX = 'data/';
const PRIVATE_TEXT_EXTENSIONS = /\.(json|md|markdown|csv|txt|yaml|yml|toml)$/i;

function validatePrivatePath(value) {
  const path = String(value || '').trim();
  if (
    !path ||
    path.length > 1024 ||
    path.startsWith('/') ||
    /[\\\u0000-\u001f\u007f]/.test(path) ||
    !path.startsWith(PRIVATE_DATA_PREFIX)
  )
    throw new Error('Enter a relative file path inside the allowed data/ folder.');
  const parts = path.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || part.length > 255))
    throw new Error('The path contains an empty or unsafe folder name.');
  if (!PRIVATE_TEXT_EXTENSIONS.test(path))
    throw new Error('Only JSON, Markdown, CSV, text, YAML, and TOML files are supported.');
  return path;
}

async function loadPrivateData(filePath, idToken) {
  const response = await fetch(`/api/db?path=${encodeURIComponent(filePath)}`, {
    headers: { Accept: 'text/plain', Authorization: `Bearer ${idToken}` },
    cache: 'no-store',
  });
  const body = await response.text();
  if (!response.ok) throw new Error(body || `Fetch failed (${response.status}).`);
  return body;
}

function displayPrivateData(filePath, body) {
  if (filePath.toLowerCase().endsWith('.json')) {
    try {
      return JSON.stringify(JSON.parse(body), null, 2);
    } catch {
      // Keep malformed JSON visible as raw text so it can still be inspected.
    }
  }
  return body;
}

/** Render the private-repository reader. Content is displayed as inert text. */
export async function renderFiles(container, { user } = {}) {
  container.innerHTML = `
    <section class="page-head">
      <p class="eyebrow">PRIVATE REPOSITORY</p>
      <h1>Files</h1>
      <p class="muted">Read selected files after Firebase verifies your account.</p>
    </section>
    <section class="card">
      <div class="card-head"><h2>Load a repository file</h2>${icon('file', 18)}</div>
      <form data-private-file-form class="form-grid">
        <label class="field full">Repository path
          <input data-private-file-path type="text" value="data/sample.json" maxlength="1024" autocomplete="off" spellcheck="false" required aria-describedby="private-file-help">
        </label>
        <p class="muted small-text full" id="private-file-help">Save the exact path to your Firebase allowlist before loading. Paths must be under data/. Supported formats: JSON, Markdown, CSV, TXT, YAML, and TOML. Maximum file size: 2 MB.</p>
        <div class="full row gap">
          <button class="btn" type="button" data-private-file-save disabled>${icon('plus', 15)} Save path to Firebase</button>
          <button class="btn primary" type="submit" data-private-file-submit disabled>${icon('download', 16)} Load file</button>
        </div>
      </form>
      <p class="small-text" style="margin:14px 0 0">The Worker verifies your Firebase ID token and permits only the configured owner account. The token is sent in the Authorization header and is not stored by My Dock.</p>
      <p class="small-text" data-private-file-status role="status" aria-live="polite"></p>
    </section>
    <section class="card">
      <div class="card-head"><h2>Firebase file allowlist</h2>${icon('lock', 17)}</div>
      <p class="muted small-text">These exact paths are stored at users/{uid}/privateFiles/allowedPaths in Realtime Database. Your published database rules must permit the signed-in user to read and write only their own privateFiles branch.</p>
      <div data-private-file-paths role="list" aria-label="Allowed repository file paths">Loading Firebase paths…</div>
    </section>
    <section class="card" data-private-file-result hidden>
      <div class="card-head"><h2 data-private-file-title></h2><span class="badge" data-private-file-format></span></div>
      <pre class="code-view" data-private-file-content></pre>
    </section>`;

  const form = container.querySelector('[data-private-file-form]');
  const pathInput = container.querySelector('[data-private-file-path]');
  const submit = container.querySelector('[data-private-file-submit]');
  const savePath = container.querySelector('[data-private-file-save]');
  const status = container.querySelector('[data-private-file-status]');
  const result = container.querySelector('[data-private-file-result]');
  const output = container.querySelector('[data-private-file-content]');
  const pathList = container.querySelector('[data-private-file-paths]');
  let firebaseApi = null;
  let allowedPaths = [];
  let pathsReady = false;

  const drawAllowedPaths = () => {
    if (!user) {
      pathList.textContent = 'Sign in to Firebase to manage allowed paths.';
    } else if (!pathsReady) {
      pathList.textContent = 'Loading Firebase paths…';
    } else if (!allowedPaths.length) {
      pathList.textContent = 'No paths saved yet. Enter a path above and save it to Firebase.';
    } else {
      pathList.innerHTML = allowedPaths
        .map(
          (path) =>
            `<div class="row between gap" role="listitem" style="padding:9px 0;border-bottom:1px solid var(--line)"><code>${escapeHTML(path)}</code><button class="btn ghost small" type="button" data-private-file-remove="${escapeHTML(path)}">Remove</button></div>`,
        )
        .join('');
    }
  };

  drawAllowedPaths();
  if (user) {
    status.textContent = 'Loading your Firebase file allowlist…';
    try {
      firebaseApi = await import('../script.js');
      allowedPaths = await firebaseApi.getPrivateFilePaths(user.uid);
      if (!form.isConnected) return;
      pathsReady = true;
      savePath.disabled = false;
      submit.disabled = false;
      drawAllowedPaths();
      status.textContent = 'Firebase sign-in is active.';
    } catch (error) {
      if (form.isConnected) {
        pathList.textContent = 'The Firebase allowlist could not be read.';
        status.textContent = `Check Firebase sign-in and publish the updated database.rules.json. ${error.message || ''}`;
      }
    }
  } else {
    status.textContent = 'Sign in to Firebase from Workspace settings to manage or load private files.';
  }

  savePath.addEventListener('click', async () => {
    status.textContent = '';
    let filePath;
    try {
      filePath = validatePrivatePath(pathInput.value);
      if (!user || !firebaseApi || !pathsReady) throw new Error('Firebase sign-in is required.');
      if (allowedPaths.includes(filePath)) throw new Error('This path is already on your Firebase allowlist.');
    } catch (error) {
      status.textContent = error.message;
      return;
    }

    savePath.disabled = true;
    submit.disabled = true;
    status.textContent = 'Saving the path to Firebase…';
    try {
      allowedPaths = await firebaseApi.savePrivateFilePaths(user.uid, [...allowedPaths, filePath]);
      if (!form.isConnected) return;
      drawAllowedPaths();
      status.textContent = 'Path saved. You can now load this file.';
    } catch (error) {
      if (form.isConnected) status.textContent = `Could not save the path. ${error.message || ''}`;
    } finally {
      if (form.isConnected && pathsReady) {
        savePath.disabled = false;
        submit.disabled = false;
      }
    }
  });

  pathList.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-private-file-remove]');
    if (!button || !user || !firebaseApi || !pathsReady) return;
    const filePath = button.dataset.privateFileRemove;
    button.disabled = true;
    status.textContent = 'Removing the path from Firebase…';
    try {
      allowedPaths = await firebaseApi.savePrivateFilePaths(
        user.uid,
        allowedPaths.filter((path) => path !== filePath),
      );
      if (!form.isConnected) return;
      drawAllowedPaths();
      status.textContent = 'Path removed from Firebase.';
      if (container.querySelector('[data-private-file-title]')?.textContent === filePath)
        result.hidden = true;
    } catch (error) {
      if (form.isConnected) status.textContent = `Could not remove the path. ${error.message || ''}`;
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    result.hidden = true;
    status.textContent = '';
    let filePath;
    try {
      filePath = validatePrivatePath(pathInput.value);
    } catch (error) {
      status.textContent = error.message;
      pathInput.focus();
      return;
    }
    if (!user || !pathsReady) {
      status.textContent = 'Sign in to Firebase and load your allowlist before requesting a file.';
      return;
    }
    if (!allowedPaths.includes(filePath)) {
      status.textContent = 'Save this exact path to your Firebase allowlist before loading it.';
      return;
    }

    submit.disabled = true;
    status.textContent = 'Loading from the private repository…';
    try {
      const idToken = await user.getIdToken();
      const body = await loadPrivateData(filePath, idToken);
      if (!form.isConnected) return;
      output.textContent = displayPrivateData(filePath, body);
      container.querySelector('[data-private-file-title]').textContent = filePath;
      container.querySelector('[data-private-file-format]').textContent =
        filePath.split('.').pop().toUpperCase();
      result.hidden = false;
      status.textContent = 'File loaded successfully.';
    } catch (error) {
      if (form.isConnected) {
        status.textContent = `Could not load this file. ${error.message || 'Check the path and Worker configuration.'}`;
      }
    } finally {
      if (form.isConnected && pathsReady) submit.disabled = false;
    }
  });
}

const listeners = new WeakMap();
function replaceListener(container) {
  listeners.get(container)?.abort();
  const controller = new AbortController();
  listeners.set(container, controller);
  return controller.signal;
}

async function handleClick(event) {
  const button = event.target.closest('button');
  if (!button || !event.currentTarget.contains(button)) return;
  if (button.hasAttribute('data-folder')) {
    currentPath = button.dataset.folder;
    search = '';
    const input = activeContainer?.querySelector('[data-files-search]');
    if (input) input.value = '';
    paintBody();
  } else if (button.dataset.layout) {
    layout = button.dataset.layout;
    paintBody();
  } else if (button.hasAttribute('data-import-files'))
    activeContainer.querySelector('[data-file-input]').click();
  else if (button.hasAttribute('data-import-folder'))
    activeContainer.querySelector('[data-folder-input]').click();
  else if (button.dataset.preview) {
    const file = records.find((item) => item.id === button.dataset.preview);
    if (file) openPreview(file);
  } else if (button.dataset.delete)
    await deletePaths(
      records.filter((file) => file.id === button.dataset.delete),
      false,
    );
  else if (button.hasAttribute('data-delete-folder'))
    await deletePaths(
      records.filter((file) => file.path.startsWith(`${button.dataset.deleteFolder}/`)),
      true,
    );
  else if (button.hasAttribute('data-files-retry')) await renderFiles(activeContainer);
}

async function refreshVisible() {
  records = await loadFiles();
  if (activeContainer?.querySelector('[data-files-results]')) paintBody();
  notifyChange();
}

async function handleSelectedFiles(event, folderImport) {
  const selected = [...event.target.files];
  event.target.value = '';
  if (!selected.length || busy) return;
  setBusy(true);
  try {
    if (selected.length > MAX_COUNT) throw new Error(`Import up to ${MAX_COUNT} files at a time.`);
    let total = 0;
    const files = selected.map((file) => {
      if (file.size > MAX_FILE) throw new Error('Each imported file must be 50 MB or smaller.');
      total += file.size;
      const relative =
        folderImport && file.webkitRelativePath ? file.webkitRelativePath : file.name;
      const path = validatePath(currentPath ? `${currentPath}/${relative}` : relative);
      const name = path.split('/').pop();
      const type = mimeFor(name, file.type);
      return {
        id: uid(),
        path,
        name,
        type,
        size: file.size,
        blob: file.slice(0, file.size, type),
        modified: Number.isFinite(file.lastModified) ? file.lastModified : Date.now(),
      };
    });
    if (total > MAX_TOTAL) throw new Error('Import up to 200 MB at a time.');
    validateHierarchy(files);
    const db = await openDatabase();
    const existing = await readRecords(db);
    const byPath = new Map(existing.map((file) => [file.path, file]));
    const replacements = files.filter((file) => byPath.has(file.path));
    if (
      replacements.length &&
      !window.confirm(
        `Replace ${replacements.length} existing ${replacements.length === 1 ? 'file' : 'files'} with the same path? Other files will be kept.`,
      )
    )
      return;
    const importedPaths = new Set(files.map((file) => file.path));
    const merged = existing.filter((file) => !importedPaths.has(file.path)).concat(files);
    validateHierarchy(merged);
    if (merged.length > MAX_COUNT || merged.reduce((size, file) => size + file.size, 0) > MAX_TOTAL)
      throw new Error(
        'This library supports up to 2,000 files and 200 MB. Export a backup and remove some files before importing more.',
      );
    await transaction(db, ['files'], 'readwrite', (tx) => {
      const store = tx.objectStore('files');
      files.forEach((file) => {
        const prior = byPath.get(file.path);
        if (prior) store.delete(prior.id);
        store.put(file);
      });
    });
    await refreshVisible();
    toast(`${files.length} ${files.length === 1 ? 'file saved' : 'files saved'} to this browser.`);
  } catch (error) {
    toast(error.message || 'The files could not be imported.');
  } finally {
    setBusy(false);
  }
}

async function deletePaths(files, folder) {
  if (busy || !files.length) return;
  const label = folder ? `this folder and its ${files.length} files` : `“${files[0].name}”`;
  if (!window.confirm(`Delete ${label} from this browser? This cannot be undone without a backup.`))
    return;
  setBusy(true);
  try {
    const db = await openDatabase();
    await transaction(db, ['files'], 'readwrite', (tx) =>
      files.forEach((file) => tx.objectStore('files').delete(file.id)),
    );
    await refreshVisible();
    toast(folder ? 'Folder deleted.' : 'File deleted.');
  } catch (error) {
    toast(error.message || 'The file could not be deleted.');
  } finally {
    setBusy(false);
  }
}

function openPreview(file) {
  const content = modal(
    file.name,
    `<div class="row between gap"><div class="segmented" role="group" aria-label="File display mode"><button class="btn small active" type="button" data-preview-mode="preview" aria-pressed="true">${icon('eye', 16)} Preview</button><button class="btn small" type="button" data-preview-mode="code" aria-pressed="false">${icon('code', 16)} Code</button></div><div class="row gap"><button class="btn small" type="button" data-open-tab disabled>${icon('external', 16)} Open in new tab</button><button class="btn ghost small" type="button" data-download-file>${icon('download', 16)} Download</button></div></div><p class="muted" data-file-detail></p><div class="file-preview" data-preview-content role="region" aria-label="File content"><p class="muted">Preparing preview…</p></div>`,
    { wide: true },
  );
  content.querySelector('[data-file-detail]').textContent =
    `${file.path} · ${formatSize(file.size)}${file.id.startsWith('demo-') ? ' · Demo document' : ''}`;
  const kind = kindOf(file);
  const urls = new Set();
  const body = content.querySelector('[data-preview-content]');
  let text = null;
  let ready = false;
  let disposed = false;
  let mode = 'preview';
  const revokePreviews = () => {
    urls.forEach((url) => URL.revokeObjectURL(url));
    urls.clear();
  };
  const observer = new MutationObserver(() => {
    if (!content.isConnected) {
      disposed = true;
      revokePreviews();
      observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const localURL = (blob) => {
    const url = URL.createObjectURL(blob);
    urls.add(url);
    return url;
  };
  const showMessage = (message) => {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = message;
    body.replaceChildren(p);
  };
  function draw() {
    if (disposed || !ready) return;
    revokePreviews();
    body.replaceChildren();
    content.querySelectorAll('[data-preview-mode]').forEach((button) => {
      const selected = button.dataset.previewMode === mode;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    if (mode === 'code') {
      if (text === null) {
        showMessage(
          'Code view is available for HTML, Markdown, SVG, and text files up to 2 MB. Download this file to inspect it.',
        );
        return;
      }
      const pre = document.createElement('pre');
      pre.className = 'code-view';
      const code = document.createElement('code');
      code.textContent = text;
      pre.append(code);
      body.append(pre);
      return;
    }
    if (kind === 'html') {
      if (text === null) {
        showMessage('This HTML file is too large to preview. Download it to view locally.');
        return;
      }
      const frame = document.createElement('iframe');
      frame.title = `${file.name} — sandboxed HTML preview`;
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.referrerPolicy = 'no-referrer';
      frame.srcdoc = text;
      frame.style.cssText = 'width:100%;min-height:420px;border:0;background:#fff;';
      body.append(frame);
    } else if (kind === 'image') {
      const image = document.createElement('img');
      image.alt = file.name;
      image.style.cssText =
        'display:block;max-width:100%;max-height:65vh;margin:auto;object-fit:contain;';
      image.src = localURL(file.blob.slice(0, file.size, mimeFor(file.name, file.type)));
      image.onerror = () =>
        showMessage(
          'This image format cannot be previewed by your browser. Download the original file instead.',
        );
      body.append(image);
    } else if (kind === 'pdf') {
      const object = document.createElement('object');
      object.type = 'application/pdf';
      object.data = localURL(file.blob.slice(0, file.size, 'application/pdf'));
      object.style.cssText = 'width:100%;height:65vh;min-height:360px;';
      object.setAttribute('aria-label', `${file.name} — PDF preview`);
      const fallback = document.createElement('p');
      fallback.textContent =
        'Your browser cannot show this PDF here. Use Open in new tab or Download.';
      object.append(fallback);
      body.append(object);
    } else if (kind === 'markdown' && text !== null) {
      const article = document.createElement('article');
      article.className = 'markdown';
      article.innerHTML = markdown(text);
      body.append(article);
    } else if (kind === 'text' && text !== null) {
      const pre = document.createElement('pre');
      pre.className = 'code-view';
      pre.textContent = text;
      body.append(pre);
    } else
      showMessage(
        kind === 'binary'
          ? 'No inline preview for this format. Download the original file to open it.'
          : 'This file is too large for inline text preview. Download it to read the full content.',
      );
  }
  content.querySelectorAll('[data-preview-mode]').forEach((button) =>
    button.addEventListener('click', () => {
      mode = button.dataset.previewMode;
      draw();
    }),
  );
  content
    .querySelector('[data-download-file]')
    .addEventListener('click', () => downloadBlob(file.blob, file.name));
  content.querySelector('[data-open-tab]').addEventListener('click', () => {
    // Never navigate directly to an active HTML or SVG Blob on the app origin.
    // A wrapper keeps imported HTML in an opaque-origin, script-only sandbox.
    let blob;
    let innerURL;
    if (kind === 'html') {
      if (text === null) {
        toast('Download this large HTML file instead.');
        return;
      }
      blob = new Blob(
        [
          `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHTML(file.name)}</title><style>html,body{margin:0;height:100%;}iframe{display:block;border:0;width:100%;height:100%;}</style><iframe title="Sandboxed document" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escapeHTML(text)}"></iframe></html>`,
        ],
        { type: 'text/html' },
      );
    } else if (kind === 'image') {
      innerURL = URL.createObjectURL(file.blob.slice(0, file.size, mimeFor(file.name, file.type)));
      blob = new Blob(
        [
          `<!doctype html><html lang="en"><meta charset="utf-8"><title>${escapeHTML(file.name)}</title><style>body{margin:0;display:grid;min-height:100vh;place-items:center;background:#f8f7f3;}img{max-width:100%;max-height:100vh;}</style><img alt="${escapeHTML(file.name)}" src="${escapeHTML(innerURL)}"></html>`,
        ],
        { type: 'text/html' },
      );
    } else
      blob = file.blob.slice(
        0,
        file.size,
        kind === 'pdf'
          ? 'application/pdf'
          : kind === 'text' || kind === 'markdown'
            ? 'text/plain;charset=utf-8'
            : 'application/octet-stream',
      );
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      if (innerURL) URL.revokeObjectURL(innerURL);
    }, 120000);
  });
  (async () => {
    try {
      if (
        file.size <= MAX_PREVIEW &&
        (['html', 'markdown', 'text'].includes(kind) ||
          mimeFor(file.name, file.type) === 'image/svg+xml')
      )
        text = await file.blob.text();
      if (disposed) return;
      ready = true;
      content.querySelector('[data-open-tab]').disabled = kind === 'html' && text === null;
      draw();
    } catch {
      if (!disposed) showMessage('This file could not be read. Try downloading the original.');
    }
  })();
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('A file could not be read for backup.'));
    reader.readAsDataURL(blob);
  });
}

/** Return JSON-serializable backup records, with raw base64 in content. */
export async function exportFiles() {
  const files = await loadFiles();
  const result = [];
  for (const { id, path, name, type, size, blob, modified } of files) {
    result.push({ id, path, name, type, size, modified, content: await toBase64(blob) });
  }
  return result;
}

/** Validate the complete backup, then atomically replace the file library.
 * The Settings restore UI is responsible for obtaining replacement confirmation.
 * File/folder picker imports above merge instead of calling this function.
 */
export async function importFiles(input) {
  if (!Array.isArray(input) || input.length > MAX_COUNT)
    throw new Error(`The file backup must contain an array of at most ${MAX_COUNT} records.`);
  const ids = new Set();
  let total = 0;
  const validated = input.map((record) => {
    if (!record || typeof record !== 'object' || Array.isArray(record))
      throw new Error('The backup contains an invalid file record.');
    const path = validatePath(record.path);
    const name = path.split('/').pop();
    if (record.name !== name) throw new Error('A backup filename does not match its path.');
    if (
      typeof record.id !== 'string' ||
      !record.id ||
      record.id.length > 200 ||
      /[\u0000-\u001f\u007f]/.test(record.id) ||
      ids.has(record.id)
    )
      throw new Error('The backup contains an invalid or duplicate file ID.');
    ids.add(record.id);
    if (
      typeof record.type !== 'string' ||
      record.type.length > 127 ||
      (record.type && !MIME_PATTERN.test(record.type))
    )
      throw new Error('A backup file has an invalid media type.');
    if (!Number.isSafeInteger(record.size) || record.size < 0 || record.size > MAX_FILE)
      throw new Error('Backup files must each be 50 MB or smaller.');
    if (
      !Number.isFinite(record.modified) ||
      record.modified < 0 ||
      record.modified > 8640000000000000
    )
      throw new Error('A backup file has an invalid modification date.');
    if (
      typeof record.content !== 'string' ||
      record.content.length > Math.ceil(MAX_FILE / 3) * 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(record.content)
    )
      throw new Error('A backup file has invalid base64 content.');
    total += record.size;
    if (total > MAX_TOTAL) throw new Error('The file backup exceeds the 200 MB import limit.');
    let binary;
    try {
      binary = atob(record.content);
    } catch {
      throw new Error('A backup file could not be decoded.');
    }
    if (binary.length !== record.size)
      throw new Error('A backup file size does not match its content.');
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const type = mimeFor(name, record.type);
    return {
      id: record.id,
      path,
      name,
      type,
      size: record.size,
      blob: new Blob([bytes], { type }),
      modified: record.modified,
    };
  });
  validateHierarchy(validated);
  const db = await openDatabase();
  // A restore, including an empty one, counts as initialization and never seeds.
  const stores = db.objectStoreNames.contains('metadata') ? ['files', 'metadata'] : ['files'];
  await transaction(db, stores, 'readwrite', (tx) => {
    const store = tx.objectStore('files');
    store.clear();
    validated.forEach((file) => store.put(file));
    if (stores.includes('metadata'))
      tx.objectStore('metadata').put({ key: 'seeded', at: Date.now() });
  });
  cacheMetadata(validated);
  records = validated;
  if (activeContainer?.querySelector('[data-files-results]')) paintBody();
  notifyChange();
  return validated.length;
}
