import { emptyWorkspaceState, validateState } from './storage.js';

const STATE_PREFIX = 'mydock:state:v1';
const QUEUE_PREFIX = 'mydock:offline-pending:v1:';
const DRAFT_PREFIX = 'mydock:draft:';
const AUXILIARY_KEYS = new Set([
  'mydock:weather',
  'mydock:trusted',
  'mydock:finance-cloud-ready:v1',
  'mydock:last-firebase-user:v1',
]);
const COLLECTIONS = ['tasks', 'transactions', 'shifts'];
const ALL_COLLECTIONS = [...COLLECTIONS, 'accounts'];
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const clone = (value) => structuredClone(value);

function readJson(key, raw) {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`Legacy My Dock data in “${key}” cannot be read. It has not been deleted.`);
  }
}

function mergeWorkspace(target, source) {
  const merged = clone(target);
  for (const collection of COLLECTIONS) {
    const rows = new Map(merged[collection].map((item) => [item.id, item]));
    source[collection].forEach((item) => rows.set(item.id, clone(item)));
    merged[collection] = [...rows.values()];
  }
  const accounts = new Map(merged.accounts.map((item) => [item.name, item]));
  source.accounts.forEach((item) => accounts.set(item.name, clone(item)));
  merged.accounts = [...accounts.values()];
  merged.profile = { ...merged.profile, ...clone(source.profile) };
  merged.demo = source.demo;
  merged.hourlyRate = source.hourlyRate;
  merged.pinnedIds = [...new Set([...(merged.pinnedIds || []), ...(source.pinnedIds || [])])];
  merged.pinnedIds = merged.pinnedIds.filter((id) =>
    merged.tasks.some((task) => task.id === id && task.status !== 'Completed'),
  );
  merged.focusId = merged.pinnedIds[0] || null;
  return validateState(merged);
}

function applyQueue(state, queue, key) {
  if (
    !queue ||
    queue.version !== 1 ||
    !Number.isSafeInteger(queue.generation) ||
    !queue.upserts ||
    !queue.deletes ||
    !queue.fields ||
    typeof queue.fields !== 'object'
  )
    throw new Error(`Legacy offline queue “${key}” is invalid. It has not been deleted.`);

  const result = clone(state);
  for (const collection of COLLECTIONS) {
    const upserts = queue.upserts[collection];
    const deletes = queue.deletes[collection];
    if (!Array.isArray(upserts) || !Array.isArray(deletes))
      throw new Error(`Legacy offline queue “${key}” is incomplete. It has not been deleted.`);
    const rows = new Map(result[collection].map((item) => [item.id, item]));
    deletes.forEach((id) => rows.delete(id));
    for (const entry of upserts) {
      if (!entry || !entry.value || !entry.fields || !Array.isArray(entry.removedFields))
        throw new Error(`Legacy offline queue “${key}” contains an invalid record. It has not been deleted.`);
      const base = rows.get(entry.id);
      const item = base
        ? { ...base, ...clone(entry.fields) }
        : { ...clone(entry.value), ...clone(entry.fields) };
      entry.removedFields.forEach((field) => delete item[field]);
      rows.set(entry.id, item);
    }
    result[collection] = [...rows.values()];
  }

  const accountUpserts = queue.upserts.accounts;
  if (!Array.isArray(accountUpserts))
    throw new Error(`Legacy offline queue “${key}” is incomplete. It has not been deleted.`);
  const accounts = new Map(result.accounts.map((item) => [item.name, item]));
  for (const entry of accountUpserts) {
    if (!entry || !entry.value || !entry.fields || !Array.isArray(entry.removedFields))
      throw new Error(`Legacy offline queue “${key}” contains an invalid account. It has not been deleted.`);
    const base = accounts.get(entry.id);
    const account = base
      ? { ...base, ...clone(entry.fields) }
      : { ...clone(entry.value), ...clone(entry.fields) };
    entry.removedFields.forEach((field) => delete account[field]);
    accounts.set(entry.id, account);
  }
  result.accounts = [...accounts.values()];

  if (queue.fields.profile || queue.fields.profileRemoved?.length) {
    result.profile = { ...result.profile, ...clone(queue.fields.profile || {}) };
    (queue.fields.profileRemoved || []).forEach((field) => delete result.profile[field]);
  }
  for (const field of ['demo', 'hourlyRate', 'pinnedIds'])
    if (hasOwn(queue.fields, field)) result[field] = clone(queue.fields[field]);
  result.pinnedIds = (result.pinnedIds || []).filter((id) =>
    result.tasks.some((task) => task.id === id && task.status !== 'Completed'),
  );
  result.focusId = result.pinnedIds[0] || null;
  return validateState(result);
}

function legacyKeys(userId) {
  const scopedStateKeys = new Set([STATE_PREFIX, `${STATE_PREFIX}:user:${userId}`]);
  const scopedQueueKeys = new Set(
    [...scopedStateKeys].map((key) => `${QUEUE_PREFIX}${key}`),
  );
  const keys = [];
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (
      key &&
      (scopedStateKeys.has(key) ||
        scopedQueueKeys.has(key) ||
        key.startsWith(DRAFT_PREFIX) ||
        AUXILIARY_KEYS.has(key))
    )
      keys.push(key);
  }
  return keys;
}

export function readLegacyWorkspace(userId) {
  let keys;
  try {
    keys = legacyKeys(userId);
  } catch {
    throw new Error('Old My Dock data cannot be inspected in this browser. Nothing was deleted.');
  }

  const stateKeys = keys
    .filter((key) => key === STATE_PREFIX || key.startsWith(`${STATE_PREFIX}:user:`))
    .sort((left, right) => {
      const leftCurrent = left === `${STATE_PREFIX}:user:${userId}`;
      const rightCurrent = right === `${STATE_PREFIX}:user:${userId}`;
      return Number(leftCurrent) - Number(rightCurrent) || left.localeCompare(right);
    });
  const stateCandidates = [];
  for (const key of stateKeys) {
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    try {
      stateCandidates.push(validateState(readJson(key, raw)));
    } catch (error) {
      throw new Error(`${error.message || 'Legacy workspace data is invalid.'} Nothing was deleted.`);
    }
  }

  const queues = [];
  for (const stateKey of stateKeys) {
    const queueKey = `${QUEUE_PREFIX}${stateKey}`;
    const raw = localStorage.getItem(queueKey);
    if (raw) queues.push({ key: queueKey, value: readJson(queueKey, raw) });
  }
  for (const key of keys.filter((item) => item.startsWith(QUEUE_PREFIX))) {
    if (queues.some((queue) => queue.key === key)) continue;
    const raw = localStorage.getItem(key);
    if (raw) queues.push({ key, value: readJson(key, raw) });
  }

  const drafts = [];
  for (const key of keys.filter((item) => item.startsWith(DRAFT_PREFIX))) {
    const taskId = key.slice(DRAFT_PREFIX.length);
    const value = localStorage.getItem(key);
    if (taskId && value !== null) drafts.push({ key, taskId, value });
  }

  const hasLegacyData = stateCandidates.length > 0 || queues.length > 0 || drafts.length > 0;
  return { keys, stateCandidates, queues, drafts, hasLegacyData, userId };
}

export function mergeLegacyWorkspace(remoteState, legacy) {
  let merged = clone(remoteState || emptyWorkspaceState());
  for (const candidate of legacy.stateCandidates) {
    if (candidate.demo) continue;
    merged = mergeWorkspace(merged, candidate);
  }
  for (const queue of legacy.queues) {
    if (queue.value?.fields?.demo === true) continue;
    merged = applyQueue(merged, queue.value, queue.key);
  }

  const tasks = new Map(merged.tasks.map((task) => [task.id, task]));
  const orphanDrafts = { ...(merged.legacyDrafts || {}) };
  for (const draft of legacy.drafts) {
    const task = tasks.get(draft.taskId);
    if (task) {
      task.notes = draft.value;
      task.history ||= [];
      task.history.push({ action: 'Legacy local note draft imported to Firebase', at: Date.now() });
    } else {
      orphanDrafts[draft.taskId] = draft.value;
    }
  }
  if (Object.keys(orphanDrafts).length) merged.legacyDrafts = orphanDrafts;
  merged.tasks = [...tasks.values()];
  merged.focusId = merged.pinnedIds?.[0] || null;
  return validateState(merged);
}

export function clearLegacyWorkspace(legacy) {
  try {
    for (const key of legacy.keys) localStorage.removeItem(key);
    if (sessionStorage.getItem('mydock:active-user') === legacy.userId)
      sessionStorage.removeItem('mydock:active-user');
    return true;
  } catch {
    return false;
  }
}
