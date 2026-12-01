const paths = {
  dashboard:
    '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  tasks:
    '<rect x="4" y="4" width="16" height="17" rx="3"/><path d="M9 4V2h6v2M8 10l2 2 4-4M8 16h8"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  wallet:
    '<path d="M20 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h15V8H5a3 3 0 0 1 0-6"/><path d="M20 12h-5v5h5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  folder:
    '<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  play: '<path d="m8 5 11 7-11 7Z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  pin: '<path d="m15 3 6 6-4 1-3 5-5-5 5-3ZM9 15l-5 5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  settings:
    '<path d="m10 3-.5 3-2 .9-2.7-1.3-2 3.5L5 11v2l-2.2 1.9 2 3.5 2.7-1.3 2 .9.5 3h4l.5-3 2-.9 2.7 1.3 2-3.5L19 13v-2l2.2-1.9-2-3.5L16.5 7l-2-.9L14 3Z"/><circle cx="12" cy="12" r="3"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 16v5h16v-5"/>',
  file: '<path d="M14 2H5v20h14V7ZM14 2v5h5M8 12h8M8 16h6"/>',
  code: '<path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 1v2M12 21v2M1 12h2M21 12h2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/>',
  rain: '<path d="M6 15a4 4 0 1 1 .5-8A6 6 0 0 1 18 8a3.5 3.5 0 1 1 0 7ZM8 19l-1 3m6-3-1 3m6-3-1 3"/>',
  cloud: '<path d="M6 18a5 5 0 1 1 .5-10A6 6 0 0 1 18 9a4.5 4.5 0 1 1 0 9Z"/>',
  leaf: '<path d="M20 3C5 1 2 9 5 16s16 4 15-13ZM4 20 16 8"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  calendar:
    '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 2v6m10-6v6M3 11h18M8 15h2m4 0h2M8 18h2"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
  edit: '<path d="m15 3 6 6-12 12H3v-6ZM13 5l6 6"/>',
  log: '<path d="M4 3h16v16H8l-4 3ZM8 8h8M8 12h5"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  list: '<path d="M8 5h13M8 12h13M8 19h13M3 5h.1M3 12h.1M3 19h.1"/>',
  back: '<path d="M19 12H5m5-5-5 5 5 5"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
  external: '<path d="M14 3h7v7m0-7L10 14M10 3H3v18h18v-7"/>',
  shield: '<path d="m12 2 9 4v6c0 6-9 10-9 10S3 18 3 12V6ZM8 12l3 3 5-6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
};
export function icon(name, size = 20) {
  return `<svg width="${Number(size) || 20}" height="${Number(size) || 20}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.file}</svg>`;
}
export function escapeHTML(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}
let activeModal = null,
  previousFocus = null,
  activeModalDocument = document,
  activeModalHost = null,
  modalBodyWasLocked = false;

function documentForModal() {
  try {
    return window.parent !== window ? window.parent.document : document;
  } catch {
    return document;
  }
}

function ensureToolModalStyles(targetDocument) {
  if (targetDocument.getElementById('mydock-tool-modal-styles')) return;
  const stylesheet = targetDocument.createElement('link');
  stylesheet.id = 'mydock-tool-modal-styles';
  stylesheet.rel = 'stylesheet';
  stylesheet.href = new URL('./tools/tool.css', targetDocument.baseURI).href;
  targetDocument.head.append(stylesheet);
}

export function closeModal() {
  if (activeModal) {
    const focusTarget = previousFocus;
    activeModalHost?.remove();
    activeModal.remove();
    activeModal = null;
    activeModalHost = null;
    if (!modalBodyWasLocked) activeModalDocument.body.classList.remove('modal-open');
    activeModalDocument = document;
    modalBodyWasLocked = false;
    previousFocus = null;
    focusTarget?.focus();
  }
}
export function modal(title, html, options = { wide: false }) {
  closeModal();
  previousFocus = document.activeElement;
  const targetDocument = documentForModal();
  const isToolPortal = targetDocument !== document;
  if (isToolPortal) ensureToolModalStyles(targetDocument);
  const overlay = targetDocument.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `<section class="modal ${options.wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title"><header class="modal-header"><h2 id="modal-title">${escapeHTML(title)}</h2><button class="icon-btn" data-modal-close aria-label="Close dialog">${icon('close')}</button></header><div class="modal-body">${html}</div></section>`;
  overlay.querySelector('[data-modal-close]').onclick = closeModal;
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal();
    if (e.key === 'Tab') {
      const items = [
        ...overlay.querySelectorAll(
          'button:not([disabled]), input:not([disabled]), select, textarea, a[href], [tabindex="0"]',
        ),
      ].filter((x) => x.getClientRects().length);
      const first = items[0],
        last = items.at(-1);
      if (e.shiftKey && targetDocument.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && targetDocument.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    }
  });
  if (isToolPortal) {
    const host = targetDocument.createElement('div');
    host.className = 'tool-body tool-modal-host';
    host.append(overlay);
    targetDocument.body.append(host);
    activeModalHost = host;
  } else {
    targetDocument.body.append(overlay);
  }
  modalBodyWasLocked = targetDocument.body.classList.contains('modal-open');
  targetDocument.body.classList.add('modal-open');
  activeModalDocument = targetDocument;
  activeModal = overlay;
  (targetDocument.defaultView || window).requestAnimationFrame(() =>
    overlay.querySelector('input,textarea,button')?.focus(),
  );
  return overlay.querySelector('.modal-body');
}
export function toast(message) {
  let wrap = document.getElementById('toast-wrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.id = 'toast-wrap';
    wrap.setAttribute('role', 'status');
    wrap.setAttribute('aria-live', 'polite');
    document.body.append(wrap);
  }
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  wrap.append(el);
  setTimeout(() => el.remove(), 4200);
}
export function emptyState(name, title, subtitle, actionHTML = '') {
  return `<div class="empty-state">${icon(name, 36)}<h3>${escapeHTML(title)}</h3><p>${escapeHTML(subtitle)}</p>${actionHTML}</div>`;
}
function inline(text) {
  return text
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
    );
}
export function markdown(text) {
  const lines = escapeHTML(text).split('\n');
  let result = '',
    code = false,
    list = false,
    paragraph = [];
  const flush = () => {
    if (paragraph.length) {
      result += `<p>${inline(paragraph.join('<br>'))}</p>`;
      paragraph = [];
    }
    if (list) {
      result += '</ul>';
      list = false;
    }
  };
  for (const line of lines) {
    if (line.startsWith('```')) {
      flush();
      code = !code;
      result += code ? '<pre><code>' : '</code></pre>';
      continue;
    }
    if (code) {
      result += line + '\n';
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.+)/);
    if (h) {
      flush();
      result += `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`;
      continue;
    }
    const li = line.match(/^\s*[-*]\s+(.+)/);
    if (li) {
      if (paragraph.length) {
        result += `<p>${inline(paragraph.join('<br>'))}</p>`;
        paragraph = [];
      }
      if (!list) {
        result += '<ul>';
        list = true;
      }
      result += `<li>${inline(li[1])}</li>`;
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    if (list) {
      result += '</ul>';
      list = false;
    }
    paragraph.push(line);
  }
  flush();
  if (code) result += '</code></pre>';
  return result;
}
export function downloadJSON(data, name) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
