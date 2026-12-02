const OWNER = 'yukimasaishizawa';
const PRIVATE_REPO = 'dock2026';
const ALLOWED_PREFIX = 'data/';
const ALLOWED_EXTENSIONS = /\.(json|md|markdown|csv|txt|yaml|yml|toml)$/i;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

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

function isValidPath(path) {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path.length <= 1024 &&
    path.startsWith(ALLOWED_PREFIX) &&
    !/[\\\u0000-\u001f\u007f]/.test(path) &&
    path
      .split('/')
      .every((part) => part && part !== '.' && part !== '..' && part.length <= 255) &&
    ALLOWED_EXTENSIONS.test(path)
  );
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
    return { error: textResponse('This Firebase account is not authorized to read private files.', 403) };
  }
  return { userId: user.localId, idToken: match[1] };
}

async function getAllowedPaths(userId, idToken, env) {
  const base = String(env.FIREBASE_DATABASE_URL || '').replace(/\/$/, '');
  const databasePath = `users/${encodeURIComponent(userId)}/privateFiles/allowedPaths.json`;
  const url = `${base}/${databasePath}?auth=${encodeURIComponent(idToken)}`;
  const response = await fetch(url, {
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
  return [...new Set(paths.filter(isValidPath))];
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/db') {
      if (request.method !== 'GET') {
        return new Response('Method not allowed.', {
          status: 405,
          headers: { Allow: 'GET', 'Cache-Control': 'no-store' },
        });
      }

      if (!env.FIREBASE_API_KEY || !env.FIREBASE_DATABASE_URL || !env.DB_ALLOWED_FIREBASE_UID || !env.GITHUB_TOKEN) {
        return textResponse('Private file access is not fully configured.', 503);
      }

      const auth = await authenticateFirebase(request, env);
      if (auth.error) return auth.error;

      const path = url.searchParams.get('path');
      if (!isValidPath(path)) {
        return textResponse('Use a supported text file under data/.', 400);
      }

      let allowedPaths;
      try {
        allowedPaths = await getAllowedPaths(auth.userId, auth.idToken, env);
      } catch {
        return textResponse(
          'Could not read the Firebase file-path list. Check Realtime Database Rules and try again.',
          503,
        );
      }
      if (!allowedPaths.includes(path)) {
        return textResponse('This path is not on your Firebase file allowlist.', 403);
      }

      const encodedPath = path.split('/').map(encodeURIComponent).join('/');
      const apiUrl = `https://api.github.com/repos/${OWNER}/${PRIVATE_REPO}/contents/${encodedPath}`;
      let githubResponse;
      try {
        githubResponse = await fetch(apiUrl, {
          headers: {
            Authorization: `Bearer ${env.GITHUB_TOKEN}`,
            Accept: 'application/vnd.github.raw+json',
            'User-Agent': 'MyDock-Private-Data-Reader',
          },
        });
      } catch {
        return textResponse('Could not connect to the repository service.', 502);
      }

      if (!githubResponse.ok) {
        const message =
          githubResponse.status === 404
            ? 'File not found in the configured repository.'
            : 'The repository file could not be read.';
        return textResponse(message, githubResponse.status);
      }

      const body = await githubResponse.text();
      if (new TextEncoder().encode(body).byteLength > MAX_RESPONSE_BYTES) {
        return textResponse('File is too large to display (2 MB maximum).', 413);
      }
      return textResponse(body);
    }

    return env.ASSETS.fetch(request);
  },
};
