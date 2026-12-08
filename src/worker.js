const OWNER = 'yukimasaishizawa';
const PRIVATE_REPO = 'database';
const ALLOWED_CORS_ORIGINS = new Set(['https://yukimasaishizawa.github.io']);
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

function withCors(request, response) {
  const origin = request.headers.get('Origin');
  if (!origin || !ALLOWED_CORS_ORIGINS.has(origin)) return response;

  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', origin);
  const vary = headers.get('Vary');
  if (!vary) headers.set('Vary', 'Origin');
  else if (!vary.split(',').some((value) => value.trim().toLowerCase() === 'origin'))
    headers.set('Vary', `${vary}, Origin`);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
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
  return isSafeRepositoryPath(path);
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

async function githubApiJson(endpoint, env) {
  let response;
  try {
    response = await fetch(
      `https://api.github.com/repos/${OWNER}/${PRIVATE_REPO}${endpoint}`,
      {
        headers: {
          Authorization: `Bearer ${env.GITHUB_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'MyDock-Private-Repository-Browser',
        },
      },
    );
  } catch {
    return { error: textResponse('Could not connect to the private repository.', 502) };
  }
  if (!response.ok) return { error: repositoryError(response, 'file') };
  try {
    return { data: await response.json() };
  } catch {
    return { error: textResponse('The repository returned an invalid response.', 502) };
  }
}

async function readRepositoryTree(treeSha, env) {
  const files = [];
  const pending = [{ sha: treeSha, prefix: '' }];

  while (pending.length) {
    const batch = pending.splice(0, 8);
    const results = await Promise.all(
      batch.map(({ sha }) => githubApiJson(`/git/trees/${encodeURIComponent(sha)}`, env)),
    );
    for (let index = 0; index < results.length; index += 1) {
      const result = results[index];
      if (result.error) return { error: result.error };
      if (!Array.isArray(result.data.tree) || result.data.truncated)
        return { error: textResponse('The private repository tree is too large to search completely.', 502) };

      const prefix = batch[index].prefix;
      for (const item of result.data.tree) {
        const path = prefix ? `${prefix}/${item.path}` : item.path;
        if (item.type === 'tree' && typeof item.sha === 'string') {
          pending.push({ sha: item.sha, prefix: path });
        } else if (item.type === 'blob' && isSafeRepositoryPath(path)) {
          files.push({
            name: path.split('/').pop(),
            path,
            type: 'file',
            size: Number.isFinite(item.size) ? item.size : 0,
            supported: true,
          });
        }
      }
    }
  }

  return { files };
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
    }))
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));

  return jsonResponse({ repository: `${OWNER}/${PRIVATE_REPO}`, path: requestedPath, entries });
}

async function handleRepositorySearch(request, env, auth) {
  const query = new URL(request.url).searchParams.get('q')?.trim() || '';
  if (!query || query.length > 200)
    return textResponse('Enter a search term of 1 to 200 characters.', 400);

  const repository = await githubApiJson('', env);
  if (repository.error) return repository.error;
  const branch = repository.data.default_branch;
  if (typeof branch !== 'string' || !branch)
    return textResponse('The repository default branch could not be determined.', 502);

  const encodedBranch = branch.split('/').map(encodeURIComponent).join('/');
  const ref = await githubApiJson(`/git/ref/heads/${encodedBranch}`, env);
  if (ref.error) return ref.error;
  const commitSha = ref.data.object?.sha;
  if (typeof commitSha !== 'string')
    return textResponse('The repository default branch could not be read.', 502);

  const commit = await githubApiJson(`/git/commits/${encodeURIComponent(commitSha)}`, env);
  if (commit.error) return commit.error;
  const treeSha = commit.data.tree?.sha;
  if (typeof treeSha !== 'string')
    return textResponse('The repository file tree could not be read.', 502);

  const recursive = await githubApiJson(
    `/git/trees/${encodeURIComponent(treeSha)}?recursive=1`,
    env,
  );
  if (recursive.error) return recursive.error;

  let files;
  if (recursive.data.truncated) {
    const completeTree = await readRepositoryTree(treeSha, env);
    if (completeTree.error) return completeTree.error;
    files = completeTree.files;
  } else if (Array.isArray(recursive.data.tree)) {
    files = recursive.data.tree
      .filter((item) => item.type === 'blob' && isSafeRepositoryPath(item.path))
      .map((item) => ({
        name: item.path.split('/').pop(),
        path: item.path,
        type: 'file',
        size: Number.isFinite(item.size) ? item.size : 0,
        supported: true,
      }));
  } else {
    return textResponse('The repository returned an invalid file tree.', 502);
  }

  const normalizedQuery = query.toLocaleLowerCase();
  const entries = files
    .filter(
      (file) =>
        file.path !== '.gitignore' &&
        file.path.toLocaleLowerCase().includes(normalizedQuery),
    )
    .sort((a, b) => a.path.localeCompare(b.path));

  return jsonResponse({ repository: `${OWNER}/${PRIVATE_REPO}`, query, entries });
}

async function handlePrivateFile(request, env, auth) {
  const path = new URL(request.url).searchParams.get('path');
  if (!isValidFilePath(path))
    return textResponse('Choose a supported file in the private repository.', 400);

  let response;
  try {
    response = await githubRequest(path, env, 'application/vnd.github.raw+json');
  } catch {
    return textResponse('Could not connect to the private repository.', 502);
  }
  if (!response.ok) return repositoryError(response, 'file');

  return new Response(response.body, {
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
    const isPrivateApi =
      url.pathname === '/api/db' ||
      url.pathname === '/api/db/list' ||
      url.pathname === '/api/db/search';
    if (!isPrivateApi) return env.ASSETS.fetch(request);

    if (request.method === 'OPTIONS')
      return withCors(
        request,
        new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Authorization, Accept',
            'Access-Control-Max-Age': '86400',
            'Cache-Control': 'no-store',
          },
        }),
      );

    let response;
    if (request.method !== 'GET') {
      response = new Response('Method not allowed.', {
        status: 405,
        headers: { Allow: 'GET, OPTIONS', 'Cache-Control': 'no-store' },
      });
    } else if (
      !env.FIREBASE_API_KEY ||
      !env.FIREBASE_DATABASE_URL ||
      !env.DB_ALLOWED_FIREBASE_UID ||
      !env.GITHUB_TOKEN
    ) {
      response = textResponse('Private repository access is not fully configured.', 503);
    } else {
      const auth = await authenticateFirebase(request, env);
      if (auth.error) response = auth.error;
      else if (url.pathname === '/api/db/list')
        response = await handleRepositoryList(request, env, auth);
      else if (url.pathname === '/api/db/search')
        response = await handleRepositorySearch(request, env, auth);
      else response = await handlePrivateFile(request, env, auth);
    }

    return withCors(request, response);
  },
};
