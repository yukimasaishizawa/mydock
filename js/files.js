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
let filesFirebaseUser = null;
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

const PRIVATE_TEXT_EXTENSIONS = /\.(json|md|markdown|csv|txt|yaml|yml|toml|html|htm|js|mjs|css|xml|log|ini|sql|py|sh|ts|tsx|jsx|svg)$/i;
const PRIVATE_IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;
const PRIVATE_AUDIO_EXTENSIONS = /\.(aac|flac|m4a|mid|midi|mp3|oga|ogg|opus|wav)$/i;
const PRIVATE_VIDEO_EXTENSIONS = /\.(avi|m4v|mkv|mov|mp4|mpeg|mpg|ogv|webm)$/i;
const PRIVATE_API_BASE = 'https://mydock.yukimasaishizawa.workers.dev';
let filesMode = 'repository';

function privateApiUrl(path) {
  return `${PRIVATE_API_BASE}${path}`;
}

async function loadPrivateData(filePath, idToken) {
  const response = await fetch(privateApiUrl(`/api/db?path=${encodeURIComponent(filePath)}`), {
    headers: { Accept: '*/*', Authorization: `Bearer ${idToken}` },
    cache: 'no-store',
  });
  if (!response.ok) {
    const body = await response.text();
    const contentType = response.headers.get('content-type') || '';
    if (/text\/html/i.test(contentType) || /There isn't a GitHub Pages site here/i.test(body))
      throw new Error(
        'The request did not reach the Cloudflare Worker API. Check the Cloudflare deployment and API URL.',
      );
    throw new Error(body || `Fetch failed (${response.status}).`);
  }
  return response.blob();
}

function privateFileKind(filePath, mimeType = '') {
  const name = filePath.toLowerCase();
  const mime = String(mimeType || '').toLowerCase();
  if (/\.(html|htm)$/.test(name)) return 'html';
  if (name.endsWith('.pdf') || mime === 'application/pdf') return 'pdf';
  if (PRIVATE_IMAGE_EXTENSIONS.test(name) || mime.startsWith('image/')) return 'image';
  if (/\.(md|markdown)$/.test(name)) return 'markdown';
  if (PRIVATE_AUDIO_EXTENSIONS.test(name) || mime.startsWith('audio/')) return 'audio';
  if (PRIVATE_VIDEO_EXTENSIONS.test(name) || mime.startsWith('video/')) return 'video';
  if (
    PRIVATE_TEXT_EXTENSIONS.test(name) ||
    mime.startsWith('text/') ||
    /application\/(json|xml|javascript)/.test(mime)
  )
    return 'text';
  return 'binary';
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

async function readPrivateText(filePath, blob) {
  if (blob.size > MAX_PREVIEW) return null;
  const mime = String(blob.type || '').toLowerCase();
  const declaredText =
    PRIVATE_TEXT_EXTENSIONS.test(filePath) ||
    mime.startsWith('text/') ||
    /application\/(json|xml|javascript)/.test(mime);
  if (!declaredText) {
    const sample = new Uint8Array(await blob.slice(0, Math.min(blob.size, 4096)).arrayBuffer());
    if (sample.includes(0)) return null;
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(sample);
    } catch {
      return null;
    }
  }
  return blob.text();
}

function privateViewerDocument(filePath, blob, text, kind, sourceUrl) {
  const name = escapeHTML(filePath.split('/').pop());
  const mime = escapeHTML(blob.type || 'application/octet-stream');
  const source = escapeHTML(sourceUrl);
  let preview = '';
  if (kind === 'html') {
    preview = `<iframe title="Sandboxed HTML preview" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escapeHTML(text || '')}"></iframe>`;
  } else if (kind === 'image') {
    preview = `<img alt="${name}" src="${source}">`;
  } else if (kind === 'pdf') {
    preview = `<iframe title="PDF preview" src="${source}"></iframe>`;
  } else if (kind === 'markdown' && text !== null) {
    preview = `<article class="markdown">${markdown(text)}</article>`;
  } else if (kind === 'audio') {
    preview = `<audio controls preload="metadata" src="${source}"></audio>`;
  } else if (kind === 'video') {
    preview = `<video controls preload="metadata" src="${source}"></video>`;
  } else if (text !== null) {
    preview = `<pre>${escapeHTML(displayPrivateData(filePath, text))}</pre>`;
  } else {
    preview = `<div class="binary"><h2>${name}</h2><p>This file format cannot be rendered inline by the browser.</p><p>${mime} · ${escapeHTML(formatSize(blob.size))}</p><a class="download" href="${source}" download="${name}">Download file</a></div>`;
  }

  const codeMode = text !== null
    ? `<section class="pane"><div class="modebar" role="group" aria-label="File display mode"><button type="button" data-view-mode="preview" aria-pressed="true">Preview</button><button type="button" data-view-mode="code" aria-pressed="false">Code</button></div><div id="preview-pane">${preview}</div><div id="code-pane" hidden><pre>${escapeHTML(displayPrivateData(filePath, text))}</pre></div></section>`
    : `<section class="pane">${preview}</section>`;

  const toggleScript = text !== null
    ? `<script>for(const button of document.querySelectorAll('[data-view-mode]'))button.addEventListener('click',()=>{const code=button.dataset.viewMode==='code';document.getElementById('preview-pane').hidden=code;document.getElementById('code-pane').hidden=!code;for(const item of document.querySelectorAll('[data-view-mode]'))item.setAttribute('aria-pressed',String(item===button));});window.addEventListener('pagehide',()=>URL.revokeObjectURL(${JSON.stringify(sourceUrl)}));</script>`
    : `<script>window.addEventListener('pagehide',()=>URL.revokeObjectURL(${JSON.stringify(sourceUrl)}));</script>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name} — My Dock</title><style>body{margin:0;padding:24px;background:#f8f7f3;color:#39392f;font:15px system-ui,sans-serif}header{display:flex;align-items:center;justify-content:space-between;gap:16px;max-width:1100px;margin:0 auto 16px}h1{margin:0;font-size:22px;overflow-wrap:anywhere}header p{margin:6px 0 0;color:#89877e;font-size:13px}.download,.modebar button{border:1px solid #e9e7df;border-radius:10px;background:#fffefb;color:#39392f;padding:9px 13px;text-decoration:none;cursor:pointer}.modebar{display:flex;gap:6px;max-width:1100px;margin:0 auto 10px}.modebar [aria-pressed=true]{background:#f8e6dc;border-color:#bf7155}.pane{box-sizing:border-box;max-width:1100px;margin:0 auto;padding:18px;border:1px solid #e9e7df;border-radius:16px;background:#fffefb;overflow:auto}.pane[hidden]{display:none}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:13px ui-monospace,monospace}iframe{display:block;width:100%;height:70vh;min-height:400px;border:0;background:#fff}img,video{display:block;max-width:100%;max-height:75vh;margin:auto}audio{width:100%}.markdown{line-height:1.65}.binary{padding:24px;text-align:center;color:#89877e}.binary h2{color:#39392f;overflow-wrap:anywhere}@media(max-width:600px){body{padding:12px}header{align-items:flex-start}.pane{padding:12px}}</style></head><body><header><div><h1>${name}</h1><p>${mime} · ${escapeHTML(formatSize(blob.size))}</p></div><a class="download" href="${source}" download="${name}">Download</a></header>${codeMode}${toggleScript}</body></html>`;
}

/** Render the private GitHub repository browser plus the existing device file library. */
export async function renderFiles(container, { user } = {}) {
  const renderId = ++renderSequence;
  filesFirebaseUser = user || null;
  container.innerHTML = `
    <section class="page-head">
      <div><p class="eyebrow">YOUR FILES</p><h1>Files</h1><p class="muted">Browse your private repository or files stored in this browser.</p></div>
      <div class="segmented" role="tablist" aria-label="File location">
        <button class="${filesMode === 'repository' ? 'active' : ''}" type="button" data-files-mode="repository" role="tab" aria-selected="${filesMode === 'repository'}">Private repository</button>
        <button class="${filesMode === 'device' ? 'active' : ''}" type="button" data-files-mode="device" role="tab" aria-selected="${filesMode === 'device'}">On this device</button>
      </div>
    </section>
    <section data-files-repository>
      <section class="card">
        <div class="card-head"><div><h2>yukimasaishizawa / database</h2><p class="muted small-text" style="margin:7px 0 0">Private GitHub repository · only your configured Firebase account can browse it.</p></div>${icon('lock', 18)}</div>
        <div class="file-toolbar">
          <div class="row"><button class="btn ghost small" type="button" data-repo-up aria-label="Go up one folder">${icon('back', 16)} Back</button><nav class="breadcrumbs" data-repo-breadcrumbs aria-label="Repository location"></nav></div>
          <div class="row"><label class="field"><span>Search repository files</span><input type="search" data-repo-search placeholder="Search this folder…" aria-label="Search this folder"></label><button class="btn ghost small active" type="button" data-repo-layout="grid" aria-label="Grid view" aria-pressed="true">${icon('grid', 16)}</button><button class="btn ghost small" type="button" data-repo-layout="list" aria-label="List view" aria-pressed="false">${icon('list', 16)}</button></div>
        </div>
        <div class="file-layout">
          <aside class="file-sidebar" data-repo-sidebar aria-label="Repository locations"></aside>
          <div><p class="small-text" data-repo-status role="status" aria-live="polite" style="padding:14px 22px 0"></p><div data-repo-results aria-live="polite"></div></div>
        </div>
        <p class="muted small-text" style="margin:15px 0 0">Browse and open files directly. Select a filename to open it in a new tab, or choose Preview to view it here. Access is limited to your authenticated Firebase account.</p>
      </section>
    </section>
    <section data-files-device hidden>
      <section class="card">
        <div class="file-toolbar">
          <div class="row"><button class="btn" type="button" data-import-files>${icon('upload', 15)} Import files</button><button class="btn" type="button" data-import-folder>${icon('folder', 15)} Import folder</button><input type="file" data-file-input multiple hidden><input type="file" data-folder-input webkitdirectory directory multiple hidden></div>
          <div class="row"><input type="search" data-files-search placeholder="Search this browser…" aria-label="Search local files"><button class="btn ghost small active" type="button" data-layout="grid" aria-label="Grid view">${icon('grid', 16)}</button><button class="btn ghost small" type="button" data-layout="list" aria-label="List view">${icon('list', 16)}</button></div>
        </div>
        <nav class="breadcrumbs" data-files-breadcrumbs aria-label="Local file location"></nav>
        <div class="file-layout"><aside class="file-sidebar" data-files-sidebar aria-label="Local file folders"></aside><div data-files-results></div></div>
        <p data-files-count></p><p data-files-status role="status" aria-live="polite"></p>
      </section>
    </section>`;

  const signal = replaceListener(container);
  const repoPanel = container.querySelector('[data-files-repository]');
  const devicePanel = container.querySelector('[data-files-device]');
  const modeButtons = [...container.querySelectorAll('[data-files-mode]')];
  const repoStatus = container.querySelector('[data-repo-status]');
  const repoResults = container.querySelector('[data-repo-results]');
  const repoSidebar = container.querySelector('[data-repo-sidebar]');
  const repoBreadcrumbs = container.querySelector('[data-repo-breadcrumbs]');
  let repoPath = '';
  let repoEntries = [];
  let repoSearch = '';
  let repoLayout = 'grid';
  let repoRequest = 0;
  const isHiddenRepositoryEntry = (entry) =>
    !repoPath && entry.type === 'file' && entry.path === '.gitignore';

  const setMode = (mode) => {
    filesMode = mode;
    repoPanel.hidden = mode !== 'repository';
    devicePanel.hidden = mode !== 'device';
    modeButtons.forEach((button) => {
      const selected = button.dataset.filesMode === mode;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-selected', String(selected));
    });
  };
  modeButtons.forEach((button) =>
    button.addEventListener('click', () => setMode(button.dataset.filesMode), { signal }),
  );
  if (!user && filesMode === 'repository') filesMode = 'device';
  setMode(filesMode);

  const repoCrumbs = () => {
    const crumbs = [`<button class="btn ghost small" type="button" data-repo-open="">database</button>`];
    let path = '';
    const parts = repoPath.split('/').filter(Boolean);
    parts.forEach((part, index) => {
      path = path ? `${path}/${part}` : part;
      crumbs.push(`${icon('chevron', 13)}<button class="btn ghost small" type="button" data-repo-open="${escapeHTML(path)}" ${index === parts.length - 1 ? 'aria-current="page"' : ''}>${escapeHTML(part)}</button>`);
    });
    repoBreadcrumbs.innerHTML = crumbs.join('');
  };

  const drawRepository = () => {
    repoCrumbs();
    const folders = repoEntries.filter((entry) => entry.type === 'dir');
    const entries = repoEntries.filter((entry) => {
      if (isHiddenRepositoryEntry(entry)) return false;
      if (!repoSearch.trim()) return true;
      const query = repoSearch.trim().toLocaleLowerCase();
      return entry.name.toLocaleLowerCase().includes(query) || entry.path.toLocaleLowerCase().includes(query);
    });
    repoSidebar.innerHTML = `<button class="btn ghost ${!repoPath ? 'active' : ''}" type="button" data-repo-open="">${icon('folder', 17)} Repository root</button>${folders.map((entry) => `<button class="btn ghost" style="padding-left:22px" type="button" data-repo-open="${escapeHTML(entry.path)}">${icon('folder', 16)} ${escapeHTML(entry.name)}</button>`).join('')}<div class="divider"></div><div class="section-title">PRIVATE ACCESS</div><p class="muted">${user ? 'Authenticated with Firebase. Files open without per-file approval.' : 'Sign in with your Firebase account to browse.'}</p>`;
    container.querySelectorAll('[data-repo-layout]').forEach((button) => {
      const selected = button.dataset.repoLayout === repoLayout;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    if (!user) {
      repoResults.innerHTML = '<div class="empty-state"><h3>Firebase sign-in required</h3><p>Sign in from Workspace settings to browse the private repository.</p></div>';
      return;
    }
    if (!entries.length) {
      repoResults.innerHTML = `<div class="empty-state">${icon('folder', 34)}<h3>${repoSearch ? 'No matching items' : 'This folder is empty'}</h3><p class="muted">${repoSearch ? 'Try another search.' : 'There are no files or folders here.'}</p></div>`;
      return;
    }
    if (repoLayout === 'list') {
      repoResults.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Type</th><th>Size</th><th>Action</th></tr></thead><tbody>${entries.map((entry) => {
        const path = escapeHTML(entry.path);
        const name = escapeHTML(entry.name);
        if (entry.type === 'dir') return `<tr><td><button class="btn ghost small" type="button" data-repo-open="${path}">${icon('folder', 16)} ${name}</button></td><td>Folder</td><td>—</td><td><button class="btn ghost small" type="button" data-repo-open="${path}">Open</button></td></tr>`;
        const type = entry.name.includes('.') ? escapeHTML(entry.name.split('.').pop().toUpperCase()) : 'FILE';
        return `<tr><td><button class="btn ghost small" type="button" data-repo-open-file="${path}">${icon('file', 16)} ${name}</button></td><td>${type}</td><td>${escapeHTML(formatSize(entry.size))}</td><td><button class="btn small" type="button" data-repo-preview="${path}">${icon('eye', 15)} Preview</button></td></tr>`;
      }).join('')}</tbody></table></div>`;
    } else {
      repoResults.innerHTML = `<div class="file-grid">${entries.map((entry) => {
        const path = escapeHTML(entry.path);
        const name = escapeHTML(entry.name);
        if (entry.type === 'dir') return `<article class="file-card"><button class="btn ghost full" type="button" data-repo-open="${path}">${icon('folder', 34)}<strong>${name}</strong></button><p class="muted">Folder</p></article>`;
        const type = entry.name.includes('.') ? escapeHTML(entry.name.split('.').pop().toUpperCase()) : 'FILE';
        return `<article class="file-card"><button class="btn ghost full" type="button" data-repo-open-file="${path}">${icon('file', 32)}<strong>${name}</strong></button><p class="muted">${type} · ${escapeHTML(formatSize(entry.size))}</p><div class="row"><button class="btn small" type="button" data-repo-preview="${path}">${icon('eye', 15)} Preview</button></div></article>`;
      }).join('')}</div>`;
    }
  };

  const loadRepositoryDirectory = async (nextPath = repoPath) => {
    if (!user) return;
    const requestId = ++repoRequest;
    repoPath = nextPath;
    repoEntries = [];
    repoStatus.textContent = 'Loading private repository…';
    repoResults.innerHTML = '<div class="empty-state">Loading…</div>';
    drawRepository();
    try {
      const token = await user.getIdToken();
      const response = await fetch(privateApiUrl(`/api/db/list?path=${encodeURIComponent(repoPath)}`), {
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const body = await response.text();
      if (!response.ok || /text\/html/i.test(response.headers.get('content-type') || '')) {
        if (
          /text\/html/i.test(response.headers.get('content-type') || '') ||
          /There isn't a GitHub Pages site here/i.test(body)
        )
          throw new Error(
            'The request did not reach the Cloudflare Worker API. Check the Cloudflare deployment and API URL.',
          );
        throw new Error(body || `Repository request failed (${response.status}).`);
      }
      const result = JSON.parse(body);
      if (requestId !== repoRequest || !repoPanel.isConnected) return;
      repoEntries = Array.isArray(result.entries) ? result.entries : [];
      const visibleCount = repoEntries.filter((entry) => !isHiddenRepositoryEntry(entry)).length;
      repoStatus.textContent = `${visibleCount} items · ${result.repository || 'Private repository'}`;
      drawRepository();
    } catch (error) {
      if (requestId !== repoRequest || !repoPanel.isConnected) return;
      repoEntries = [];
      drawRepository();
      repoStatus.textContent = `Could not browse this folder. ${error.message || 'Check Firebase, Cloudflare, and GitHub settings.'}`;
    }
  };

  const openLoadingTab = (filePath) => {
    const tab = window.open('', '_blank');
    if (!tab) {
      toast('Allow pop-ups to open this private file in a new tab.');
      return null;
    }
    const name = filePath.split('/').pop();
    try {
      tab.document.title = `Opening ${name}…`;
      tab.document.body.textContent = 'Loading private file…';
      tab.opener = null;
    } catch {
      // The tab can still be navigated even if its initial document is not available.
    }
    return tab;
  };

  const showPrivateFileInTab = (tab, filePath, blob, text, kind) => {
    const sourceUrl = URL.createObjectURL(blob);
    const html = privateViewerDocument(filePath, blob, text, kind, sourceUrl);
    const viewerUrl = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    try {
      tab.location.replace(viewerUrl);
      setTimeout(() => URL.revokeObjectURL(viewerUrl), 60000);
    } catch {
      URL.revokeObjectURL(sourceUrl);
      URL.revokeObjectURL(viewerUrl);
    }
  };

  const openRepositoryFileInNewTab = async (filePath) => {
    const tab = openLoadingTab(filePath);
    if (!tab) return;
    try {
      const token = await user.getIdToken();
      const blob = await loadPrivateData(filePath, token);
      const text = await readPrivateText(filePath, blob);
      let kind = privateFileKind(filePath, blob.type);
      if (text !== null && kind === 'binary') kind = 'text';
      showPrivateFileInTab(tab, filePath, blob, text, kind);
    } catch (error) {
      try {
        tab.document.title = 'Could not open file — My Dock';
        tab.document.body.textContent = `Could not open ${filePath}. ${error.message || 'Check Firebase sign-in and repository access.'}`;
      } catch {
        /* The user may have closed the tab while the file was loading. */
      }
    }
  };

  const openRepositoryPreview = async (filePath) => {
    const name = filePath.split('/').pop();
    const content = modal(
      name,
      `<div class="row between gap"><p class="muted" data-repo-detail></p><div class="row gap"><button class="btn small" type="button" data-repo-open-tab disabled>${icon('external', 16)} Open in new tab</button><button class="btn ghost small" type="button" data-repo-download disabled>${icon('download', 16)} Download</button></div></div><div class="file-preview" data-repo-preview-content role="region" aria-label="File preview"><p class="muted">Loading from the private repository…</p></div>`,
      { wide: true },
    );
    content.querySelector('[data-repo-detail]').textContent = filePath;
    const body = content.querySelector('[data-repo-preview-content]');
    const openTabButton = content.querySelector('[data-repo-open-tab]');
    const downloadButton = content.querySelector('[data-repo-download]');
    const urls = new Set();
    let blob = null;
    let text = null;
    let kind = 'binary';
    let mode = 'preview';
    let disposed = false;
    const revokeUrls = () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
    const observer = new MutationObserver(() => {
      if (!content.isConnected) {
        disposed = true;
        revokeUrls();
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const createPreviewUrl = (source) => {
      const url = URL.createObjectURL(source);
      urls.add(url);
      return url;
    };
    const message = (value) => {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = value;
      body.replaceChildren(p);
    };
    const drawPreview = () => {
      if (disposed || !blob) return;
      revokeUrls();
      body.replaceChildren();
      if (text !== null) {
        const controls = document.createElement('div');
        controls.className = 'segmented';
        controls.setAttribute('role', 'group');
        controls.setAttribute('aria-label', 'File display mode');
        controls.innerHTML = `<button class="btn small ${mode === 'preview' ? 'active' : ''}" type="button" data-repo-preview-mode="preview" aria-pressed="${mode === 'preview'}">${icon('eye', 16)} Preview</button><button class="btn small ${mode === 'code' ? 'active' : ''}" type="button" data-repo-preview-mode="code" aria-pressed="${mode === 'code'}">${icon('code', 16)} Code</button>`;
        body.append(controls);
      }
      const viewer = document.createElement('div');
      viewer.className = 'file-preview-content';
      body.append(viewer);

      if (mode === 'code' && text !== null) {
        const pre = document.createElement('pre');
        pre.className = 'code-view';
        pre.textContent = displayPrivateData(filePath, text);
        viewer.append(pre);
      } else if (kind === 'html' && text !== null) {
        const frame = document.createElement('iframe');
        frame.title = `${name} — sandboxed HTML preview`;
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.referrerPolicy = 'no-referrer';
        frame.srcdoc = text;
        frame.style.cssText = 'width:100%;min-height:420px;border:0;background:#fff;';
        viewer.append(frame);
      } else if (kind === 'image') {
        const image = document.createElement('img');
        image.alt = name;
        image.style.cssText = 'display:block;max-width:100%;max-height:65vh;margin:auto;object-fit:contain;';
        image.src = createPreviewUrl(blob);
        image.onerror = () => message('This image format cannot be previewed by your browser.');
        viewer.append(image);
      } else if (kind === 'pdf') {
        const object = document.createElement('object');
        object.type = 'application/pdf';
        object.data = createPreviewUrl(blob);
        object.style.cssText = 'width:100%;height:65vh;min-height:360px;';
        object.setAttribute('aria-label', `${name} — PDF preview`);
        const fallback = document.createElement('p');
        fallback.textContent = 'Your browser cannot render this PDF inline. Use Open in new tab or Download.';
        object.append(fallback);
        viewer.append(object);
      } else if (kind === 'markdown' && text !== null) {
        const article = document.createElement('article');
        article.className = 'markdown';
        article.innerHTML = markdown(text);
        viewer.append(article);
      } else if (kind === 'audio' || kind === 'video') {
        const media = document.createElement(kind);
        media.controls = true;
        media.preload = 'metadata';
        if (kind === 'video') media.style.cssText = 'display:block;max-width:100%;max-height:65vh;margin:auto;';
        else media.style.cssText = 'width:100%;';
        media.src = createPreviewUrl(blob);
        viewer.append(media);
      } else if (text !== null) {
        const pre = document.createElement('pre');
        pre.className = 'code-view';
        pre.textContent = displayPrivateData(filePath, text);
        viewer.append(pre);
      } else {
        const card = document.createElement('div');
        card.className = 'empty-state';
        const title = document.createElement('h3');
        title.textContent = name;
        const detail = document.createElement('p');
        detail.className = 'muted';
        detail.textContent = `${blob.type || 'Unknown binary format'} · ${formatSize(blob.size)}. This format has no built-in browser renderer; use Download to open it in an app.`;
        card.append(title, detail);
        viewer.append(card);
      }
    };
    body.addEventListener('click', (event) => {
      const button = event.target.closest('[data-repo-preview-mode]');
      if (!button) return;
      mode = button.dataset.repoPreviewMode;
      drawPreview();
    });
    downloadButton.addEventListener('click', () => blob && downloadBlob(blob, name));
    openTabButton.addEventListener('click', () => {
      if (!blob) return;
      const tab = openLoadingTab(filePath);
      if (tab) showPrivateFileInTab(tab, filePath, blob, text, kind);
    });
    try {
      const token = await user.getIdToken();
      blob = await loadPrivateData(filePath, token);
      if (disposed) return;
      text = await readPrivateText(filePath, blob);
      kind = privateFileKind(filePath, blob.type);
      if (text !== null && kind === 'binary') kind = 'text';
      if (disposed) return;
      downloadButton.disabled = false;
      openTabButton.disabled = false;
      content.querySelector('[data-repo-detail]').textContent = `${filePath} · ${formatSize(blob.size)}`;
      drawPreview();
    } catch (error) {
      if (!disposed) message(`Could not load this file. ${error.message || 'Check Firebase sign-in and GitHub repository access.'}`);
    }
  };

  const onRepositoryClick = async (event) => {
    const target = event.target.closest('button');
    if (!target || !repoPanel.contains(target)) return;
    if (target.hasAttribute('data-repo-open')) {
      await loadRepositoryDirectory(target.dataset.repoOpen || '');
    } else if (target.hasAttribute('data-repo-up')) {
      const parts = repoPath.split('/').filter(Boolean);
      parts.pop();
      await loadRepositoryDirectory(parts.join('/'));
    } else if (target.dataset.repoLayout) {
      repoLayout = target.dataset.repoLayout;
      drawRepository();
    } else if (target.hasAttribute('data-repo-open-file')) {
      await openRepositoryFileInNewTab(target.dataset.repoOpenFile);
    } else if (target.hasAttribute('data-repo-preview')) {
      await openRepositoryPreview(target.dataset.repoPreview);
    }
  };
  repoPanel.addEventListener('click', onRepositoryClick, { signal });
  repoPanel.querySelector('[data-repo-search]').addEventListener('input', (event) => {
    repoSearch = event.target.value;
    drawRepository();
  }, { signal });
  devicePanel.addEventListener('click', handleClick, { signal });
  devicePanel.addEventListener('input', (event) => {
    if (event.target.matches('[data-files-search]')) {
      search = event.target.value;
      paintBody(container);
    }
  }, { signal });
  devicePanel.querySelector('[data-file-input]').addEventListener('change', (event) => handleSelectedFiles(event, false), { signal });
  devicePanel.querySelector('[data-folder-input]').addEventListener('change', (event) => handleSelectedFiles(event, true), { signal });

  activeContainer = container;
  repoStatus.textContent = user ? 'Firebase account verified. Loading private repository…' : 'Sign in to Firebase to browse the private repository.';
  try {
    records = await loadFiles();
    if (renderId === renderSequence && container.isConnected) paintBody(container);
  } catch (error) {
    if (renderId === renderSequence && container.isConnected)
      container.querySelector('[data-files-results]').innerHTML = `<div class="empty-state">${icon('info', 30)}<h3>Local file storage unavailable</h3><p>${escapeHTML(error.message || 'This browser could not open IndexedDB.')}</p></div>`;
  }

  if (user && renderId === renderSequence) {
    drawRepository();
    await loadRepositoryDirectory('');
  } else {
    drawRepository();
  }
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
  else if (button.hasAttribute('data-files-retry'))
    await renderFiles(activeContainer, { user: filesFirebaseUser });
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
