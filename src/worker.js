const OWNER = 'yukimasaishizawa';
const PRIVATE_REPO = 'database';
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const ALLOWED_EXTENSIONS =
  /\.(json|md|markdown|csv|txt|yaml|yml|toml|html|htm|pdf|png|jpe?g|gif|webp|avif|bmp|ico|svg|js|mjs|css|xml|log|ini|sql|py|sh|ts|tsx|jsx)$/i;
const CONTENT_TYPES = {
  json: 'application/json; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  yaml: 'text/yaml; charset=utf-8',
  yml: 'text/yaml; charset=utf-8',
  toml: 'text/plain; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  log: 'text/plain; charset=utf-8',
  ini: 'text/plain; charset=utf-8',
  sql: 'text/plain; charset=utf-8',
  py: 'text/plain; charset=utf-8',
  sh: 'text/plain; charset=utf-8',
  ts: 'text/plain; charset=utf-8',
  tsx: 'text/plain; charset=utf-8',
  jsx: 'text/plain; charset=utf-8',
};

function textResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function isSafeRepositoryPath(path, allowRoot = false) {
  if (typeof path !== 'string' || path.length > 1024 || path.startsWith('/') || /[\\\u0000-\u001f\u007f]/.test(path))
    return false;
  if (!path) return allowRoot;
  return path
    .split('/')
    .every((part) => part && part !== '.' && part !== '..' && part.length <= 255);
}

function isValidFilePath(path) {
  return isSafeRepositoryPath(path) && ALLOWED_EXTENSIONS.test(path);
}

function contentTypeFor(path) {
  const extension = path.split('.').pop().toLowerCase();
  return CONTENT_TYPES[extension] || 'application/octet-stream';
}

async function authenticateFirebase(request, env) {
  const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(request.headers.get('Authorization') || '');
  if (!match) return { error: textResponse('Firebase sign-in is required.', 401) };

  let response;
  try {
    response = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: match[1] }),
      },
    );
  } catch {
    return { error: textResponse('Could not verify the Firebase sign-in.', 502) };
  }
  if (!response.ok) return { error: textResponse('The Firebase sign-in is invalid or expired.', 401) };

  let payload;
  try {
    payload = await response.json();
  } catch {
    return { error: textResponse('Could not verify the Firebase sign-in.', 502) };
  }
  const user = payload.users?.[0];
  if (!user?.localId || user.disabled) {
    return { error: textResponse('The Firebase sign-in is invalid or expired.', 401) };
  }
  if (user.localId !== env.DB_ALLOWED_FIREBASE_UID) {
    return { error: textResponse('This Firebase account is not authorized to browse private files.', 403) };
  }
  return { userId: user.localId, idToken: match[1] };
}

async function getAllowedPaths(userId, idToken, env) {
  const base = String(env.FIREBASE_DATABASE_URL || '').replace(/\/$/, '');
  const databasePath = `users/${encodeURIComponent(userId)}/privateFiles/allowedPaths.json`;
  const response = await fetch(`${base}/${databasePath}?auth=${encodeURIComponent(idToken)}`, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('Firebase path list read was denied.');

  const stored = await response.json();
  const paths = Array.isArray(stored)
    ? stored
    : stored && typeof stored === 'object'
      ? Object.values(stored)
      : [];
  return [...new Set(paths.filter(isValidFilePath))];
}

function githubContentsUrl(path, query = '') {
  const encodedPath = path ? `/${path.split('/').map(encodeURIComponent).join('/')}` : '';
  return `https://api.github.com/repos/${OWNER}/${PRIVATE_REPO}/contents${encodedPath}${query}`;
}

async function githubRequest(path, env, accept, query = '') {
  return fetch(githubContentsUrl(path, query), {
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: accept,
      'User-Agent': 'MyDock-Private-Repository-Browser',
    },
  });
}

function repositoryError(response, kind) {
  if (response.status === 404)
    return textResponse(kind === 'directory' ? 'Folder not found in the configured repository.' : 'File not found in the configured repository.', 404);
  return textResponse('The private repository could not be read. Check the GitHub token and repository permissions.', response.status === 403 ? 502 : response.status);
}

async function handleRepositoryList(request, env, auth) {
  const requestedPath = new URL(request.url).searchParams.get('path') ?? '';
  if (!isSafeRepositoryPath(requestedPath, true))
    return textResponse('The folder path is invalid.', 400);

  let allowedPaths;
  try {
    allowedPaths = await getAllowedPaths(auth.userId, auth.idToken, env);
  } catch {
    return textResponse('Could not read the Firebase file-path list. Check Realtime Database Rules and try again.', 503);
  }

  let response;
  try {
    response = await githubRequest(requestedPath, env, 'application/vnd.github+json', '?per_page=100');
  } catch {
    return textResponse('Could not connect to the private repository.', 502);
  }
  if (!response.ok) return repositoryError(response, 'directory');

  let contents;
  try {
    contents = await response.json();
  } catch {
    return textResponse('The repository returned an invalid directory listing.', 502);
  }
  if (!Array.isArray(contents)) return textResponse('That path is a file, not a folder.', 400);

  const entries = contents
    .filter((item) =>
      (item.type === 'dir' || item.type === 'file') &&
      typeof item.name === 'string' &&
      isSafeRepositoryPath(item.path) &&
      item.path.startsWith(requestedPath ? `${requestedPath}/` : ''),
    )
    .map((item) => ({
      name: item.name,
      path: item.path,
      type: item.type,
      size: Number.isFinite(item.size) ? item.size : 0,
      supported: item.type === 'dir' || isValidFilePath(item.path),
      allowed: item.type === 'file' && allowedPaths.includes(item.path),
    }))
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));

  return jsonResponse({ repository: `${OWNER}/${PRIVATE_REPO}`, path: requestedPath, entries });
}

async function handlePrivateFile(request, env, auth) {
  const path = new URL(request.url).searchParams.get('path');
  if (!isValidFilePath(path))
    return textResponse('Choose a supported file in the private repository.', 400);

  let allowedPaths;
  try {
    allowedPaths = await getAllowedPaths(auth.userId, auth.idToken, env);
  } catch {
    return textResponse('Could not read the Firebase file-path list. Check Realtime Database Rules and try again.', 503);
  }
  if (!allowedPaths.includes(path))
    return textResponse('This file is not on your Firebase allowlist.', 403);

  let response;
  try {
    response = await githubRequest(path, env, 'application/vnd.github.raw+json');
  } catch {
    return textResponse('Could not connect to the private repository.', 502);
  }
  if (!response.ok) return repositoryError(response, 'file');

  let body;
  try {
    body = await response.arrayBuffer();
  } catch {
    return textResponse('The repository file could not be read.', 502);
  }
  if (body.byteLength > MAX_RESPONSE_BYTES)
    return textResponse('File is too large to preview (2 MB maximum).', 413);

  return new Response(body, {
    headers: {
      'Content-Type': contentTypeFor(path),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.split('/').pop())}`,
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/db' || url.pathname === '/api/db/list') {
      if (request.method !== 'GET')
        return new Response('Method not allowed.', {
          status: 405,
          headers: { Allow: 'GET', 'Cache-Control': 'no-store' },
        });
      if (!env.FIREBASE_API_KEY || !env.FIREBASE_DATABASE_URL || !env.DB_ALLOWED_FIREBASE_UID || !env.GITHUB_TOKEN)
        return textResponse('Private repository access is not fully configured.', 503);

      const auth = await authenticateFirebase(request, env);
      if (auth.error) return auth.error;
      if (url.pathname === '/api/db/list') return handleRepositoryList(request, env, auth);
      return handlePrivateFile(request, env, auth);
    }
    return env.ASSETS.fetch(request);
  },
};
