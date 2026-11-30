const STATE_KEY = 'mydock:state:v1';

export function publishToolHeight() {
  if (window.parent === window) return;
  const height = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
  window.parent.postMessage({ type: 'mydock:tool-height', height }, location.origin);
}

export function observeToolHeight() {
  if (window.parent === window) return () => {};
  const observer = new ResizeObserver(() => publishToolHeight());
  observer.observe(document.documentElement);
  observer.observe(document.body);
  const measure = (event) => {
    if (event.origin === location.origin && event.data?.type === 'mydock:measure-tool')
      publishToolHeight();
  };
  window.addEventListener('message', measure);
  window.addEventListener('load', publishToolHeight);
  window.addEventListener('resize', publishToolHeight);
  publishToolHeight();
  return () => {
    observer.disconnect();
    window.removeEventListener('message', measure);
    window.removeEventListener('load', publishToolHeight);
    window.removeEventListener('resize', publishToolHeight);
  };
}

export function requestToolHeight(frame) {
  if (!frame?.contentWindow) return;
  frame.contentWindow.postMessage({ type: 'mydock:measure-tool' }, location.origin);
}

export function watchToolFrameHeight(container) {
  const handle = (event) => {
    if (
      event.origin !== location.origin ||
      event.data?.type !== 'mydock:tool-height' ||
      !Number.isFinite(event.data.height)
    )
      return;
    const frame = container.querySelector('iframe');
    if (!frame || event.source !== frame.contentWindow) return;
    frame.style.height = `${Math.max(520, Math.min(16000, Math.ceil(event.data.height)))}px`;
  };
  window.addEventListener('message', handle);
  return () => window.removeEventListener('message', handle);
}

export function notifyLocalStateChanged() {
  window.dispatchEvent(new CustomEvent('dock:change'));
}

export function readLocalState() {
  const raw = localStorage.getItem(STATE_KEY);
  return raw ? JSON.parse(raw) : null;
}
