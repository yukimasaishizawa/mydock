import { createSign } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const PROJECT_ID = 'mydock-7b802';
const DATABASE_URL = 'https://mydock-7b802-default-rtdb.firebaseio.com';
const TIME_ZONE = 'Asia/Tokyo';
const MAX_TITLES = 4;

function base64Url(value) {
  return Buffer.from(value).toString('base64url');
}

export function dateKeyInJapan(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  const part = (type) => parts.find((item) => item.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function addDays(key, count) {
  const date = new Date(`${key}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

function dateKeyFromTimestamp(value) {
  if (value === null || value === undefined || value === '') return '';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? dateKeyInJapan(date) : '';
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    return Object.keys(value)
      .sort((left, right) => Number(left) - Number(right))
      .map((key) => value[key]);
  }
  return [];
}

function createAccessToken() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error('Set the FIREBASE_SERVICE_ACCOUNT_JSON GitHub Actions secret.');

  let account;
  try {
    account = JSON.parse(raw);
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON.');
  }
  if (!account.client_email || !account.private_key) {
    throw new Error('The service account JSON is missing client_email or private_key.');
  }
  if (account.project_id && account.project_id !== PROJECT_ID) {
    throw new Error(`The service account belongs to ${account.project_id}, not ${PROJECT_ID}.`);
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64Url(
    JSON.stringify({
      iss: account.client_email,
      sub: account.client_email,
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
      scope: [
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/firebase.database',
        'https://www.googleapis.com/auth/firebase.messaging',
      ].join(' '),
    }),
  );
  const unsigned = `${header}.${claims}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const assertion = `${unsigned}.${signer.sign(account.private_key).toString('base64url')}`;

  return fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  }).then(async (response) => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.access_token) {
      throw new Error(`Google OAuth token request failed (${response.status}).`);
    }
    return body.access_token;
  });
}

async function databaseRequest(path, accessToken, { method = 'GET', value, query = {} } = {}) {
  const segments = path ? path.split('/').map(encodeURIComponent).join('/') : '';
  const url = new URL(`${segments}.json`, `${DATABASE_URL}/`);
  for (const [key, item] of Object.entries(query)) url.searchParams.set(key, item);

  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
  const text = await response.text();
  let result = null;
  if (text) {
    try {
      result = JSON.parse(text);
    } catch {
      result = text;
    }
  }
  if (!response.ok) {
    const detail = typeof result === 'string' ? result : JSON.stringify(result);
    throw new Error(`Realtime Database ${method} failed (${response.status}): ${detail.slice(0, 300)}`);
  }
  return result;
}

async function cleanOldDispatchRecords(accessToken, today) {
  const keys = await databaseRequest('notificationDispatch', accessToken, {
    query: { shallow: 'true' },
  });
  const cutoff = addDays(today, -45);
  const deletions = Object.fromEntries(
    Object.keys(keys || {})
      .filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key) && key < cutoff)
      .map((key) => [key, null]),
  );
  if (Object.keys(deletions).length) {
    await databaseRequest('notificationDispatch', accessToken, {
      method: 'PATCH',
      value: deletions,
    });
  }
}

export function notificationType() {
  const selected = process.env.MYDOCK_NOTIFICATION_TYPE;
  if (selected === 'morning' || selected === 'evening') return selected;

  const schedule = process.env.GITHUB_EVENT_SCHEDULE;
  if (schedule === '0 21 * * *') return 'morning';
  if (schedule === '0 8 * * *') return 'evening';
  throw new Error('Choose morning/evening for manual runs or use a recognized scheduled cron.');
}

export function userTasks(workspace) {
  const state = workspace?.state || {};
  const tasks = asArray(state.tasks);
  const shifts = asArray(state.shifts);
  const shiftTaskIds = new Set(shifts.map((shift) => shift?.taskId).filter(Boolean));
  return tasks.filter((task) => task && !task.workShiftId && !shiftTaskIds.has(task.id));
}

export function buildNotification(type, tasks, today) {
  if (type === 'evening') {
    const incomplete = tasks.filter(
      (task) => task.status !== 'Completed' && task.due === today,
    );
    if (!incomplete.length) return null;
    const titles = incomplete
      .slice(0, MAX_TITLES)
      .map((task) => String(task.title || 'Untitled task').replace(/\s+/g, ' ').trim());
    const rest = incomplete.length - titles.length;
    const suffix = rest > 0 ? `、ほか${rest}件` : '';
    return {
      title: 'My Dock · 未完了タスクがあります',
      body: `今日が期限の未完了タスクが${incomplete.length}件あります：${titles.join('、')}${suffix}`,
    };
  }

  const yesterday = addDays(today, -1);
  const completedYesterday = tasks.filter(
    (task) =>
      task.status === 'Completed' &&
      dateKeyFromTimestamp(task.completedAt) === yesterday &&
      task.due &&
      task.due >= yesterday,
  );
  const dueYesterday = tasks.filter((task) => task.due === yesterday);
  const completedEarlyWithLaterDeadline = tasks.filter(
    (task) =>
      task.status === 'Completed' &&
      dateKeyFromTimestamp(task.completedAt) === yesterday &&
      task.due > yesterday,
  );
  const total = dueYesterday.length + completedEarlyWithLaterDeadline.length;
  const percentage = total ? Math.round((completedYesterday.length / total) * 100) : 0;
  const achievement = total
    ? `昨日の達成度：${completedYesterday.length}/${total}件（${percentage}%）`
    : '昨日が期限のタスクはありませんでした';

  const dueToday = tasks.filter((task) => task.status !== 'Completed' && task.due === today);
  const titles = dueToday
    .slice(0, MAX_TITLES)
    .map((task) => String(task.title || 'Untitled task').replace(/\s+/g, ' ').trim());
  const rest = dueToday.length - titles.length;
  const todaySummary = dueToday.length
    ? `今日の期限：${dueToday.length}件 — ${titles.join('、')}${rest > 0 ? `、ほか${rest}件` : ''}`
    : '今日が期限の未完了タスクはありません';

  return {
    title: 'My Dock · 朝のタスクまとめ',
    body: `${achievement}。${todaySummary}`,
  };
}

export async function sendPush(accessToken, token, notification, type, today, appUrl, iconUrl) {
  const response = await fetch(
    `https://fcm.googleapis.com/v1/projects/${PROJECT_ID}/messages:send`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          token,
          data: {
            type,
            title: notification.title,
            body: notification.body,
            url: `${appUrl}#tasks`,
            icon: iconUrl,
            tag: `mydock-${type}-${today}`,
          },
          webpush: { headers: { Urgency: 'high' } },
        },
      }),
    },
  );
  const text = await response.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { message: text.slice(0, 300) };
  }

  if (response.ok) return 'sent';
  const detail = JSON.stringify(body);
  const unregistered =
    body.error?.status === 'UNREGISTERED' ||
    (Array.isArray(body.error?.details) &&
      body.error.details.some((item) => item.errorCode === 'UNREGISTERED'));
  if (unregistered) return 'invalid';
  throw new Error(`FCM delivery failed (${response.status}): ${detail.slice(0, 300)}`);
}

export async function main() {
  const type = notificationType();
  const today = dateKeyInJapan();
  const appUrl = new URL(process.env.MYDOCK_APP_URL || 'https://yukimasaishizawa.github.io/mydock/');
  appUrl.hash = '';
  if (appUrl.protocol !== 'https:') throw new Error('MYDOCK_APP_URL must use HTTPS.');
  const iconUrl = new URL('files/applogo.png', appUrl).href;
  const accessToken = await createAccessToken();
  await cleanOldDispatchRecords(accessToken, today);

  const allDevices = await databaseRequest('notificationDevices', accessToken);
  const users = Object.entries(allDevices || {}).filter(([, devices]) => devices && typeof devices === 'object');
  if (!users.length) {
    console.log('No notification devices are registered yet.');
    return;
  }

  const dispatchPath = `notificationDispatch/${today}/${type}`;
  const dispatched = (await databaseRequest(dispatchPath, accessToken)) || {};
  let sent = 0;
  let skipped = 0;
  let removed = 0;

  for (const [userId, deviceMap] of users) {
    const workspace = await databaseRequest(`users/${userId}/mydock`, accessToken);
    const notification = buildNotification(type, userTasks(workspace), today);
    const devices = Object.entries(deviceMap || {}).filter(([, device]) => device?.token);

    for (const [deviceId, device] of devices) {
      if (dispatched[userId]?.[deviceId]) {
        skipped += 1;
        continue;
      }
      const recordPath = `${dispatchPath}/${userId}/${deviceId}`;
      if (!notification) {
        await databaseRequest(recordPath, accessToken, {
          method: 'PUT',
          value: { processedAt: Date.now(), result: 'no-pending-tasks' },
        });
        dispatched[userId] ||= {};
        dispatched[userId][deviceId] = true;
        skipped += 1;
        continue;
      }

      const outcome = await sendPush(
        accessToken,
        device.token,
        notification,
        type,
        today,
        appUrl.href,
        iconUrl,
      );
      if (outcome === 'invalid') {
        await databaseRequest(`notificationDevices/${userId}/${deviceId}`, accessToken, {
          method: 'DELETE',
        });
        removed += 1;
        continue;
      }
      await databaseRequest(recordPath, accessToken, {
        method: 'PUT',
        value: { processedAt: Date.now(), result: 'sent' },
      });
      dispatched[userId] ||= {};
      dispatched[userId][deviceId] = true;
      sent += 1;
    }
  }

  console.log(`My Dock ${type} notifications for ${today} (${TIME_ZONE}): sent ${sent}, skipped ${skipped}, removed invalid tokens ${removed}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message || 'Notification dispatch failed.');
    process.exitCode = 1;
  });
}
