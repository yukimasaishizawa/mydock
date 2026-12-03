const QUEUE_PREFIX = 'mydock:offline-pending:v1:';
const COLLECTIONS = ['tasks', 'transactions', 'shifts'];
const ALL_COLLECTIONS = [...COLLECTIONS, 'accounts'];
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const clone = (value) => structuredClone(value);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function queueKey(workspaceKey) {
  return `${QUEUE_PREFIX}${workspaceKey}`;
}

function emptyQueue() {
  return {
    version: 1,
    generation: 0,
    upserts: Object.fromEntries(ALL_COLLECTIONS.map((name) => [name, []])),
    deletes: Object.fromEntries(COLLECTIONS.map((name) => [name, []])),
    fields: {},
  };
}

function diffEntity(id, before, after) {
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  const fields = {};
  const removedFields = [];
  for (const key of keys) {
    const beforeHas = !!before && hasOwn(before, key);
    const afterHas = !!after && hasOwn(after, key);
    if (beforeHas === afterHas && same(before?.[key], after?.[key])) continue;
    if (afterHas) fields[key] = clone(after[key]);
    else removedFields.push(key);
  }
  return { id, value: clone(after), fields, removedFields };
}

function diffCollection(before = [], after = [], idKey = 'id') {
  const oldItems = new Map(before.map((item) => [item[idKey], item]));
  const newItems = new Map(after.map((item) => [item[idKey], item]));
  const upserts = [];
  const deletes = [];
  for (const [id, item] of newItems) {
    const previous = oldItems.get(id);
    if (!previous || !same(previous, item)) upserts.push(diffEntity(id, previous, item));
  }
  for (const id of oldItems.keys()) if (!newItems.has(id)) deletes.push(id);
  return { upserts, deletes };
}

function hasChanges(queue) {
  return (
    ALL_COLLECTIONS.some((name) => queue.upserts[name].length > 0) ||
    COLLECTIONS.some((name) => queue.deletes[name].length > 0) ||
    Object.keys(queue.fields).length > 0
  );
}

export function createPendingChanges(before, after) {
  const queue = emptyQueue();
  for (const name of COLLECTIONS) {
    const changes = diffCollection(before[name], after[name]);
    queue.upserts[name] = changes.upserts;
    queue.deletes[name] = changes.deletes;
  }
  queue.upserts.accounts = diffCollection(before.accounts, after.accounts, 'name').upserts;

  const oldProfile = before.profile || {};
  const newProfile = after.profile || {};
  const profilePatch = {};
  const profileRemoved = [];
  for (const key of new Set([...Object.keys(oldProfile), ...Object.keys(newProfile)])) {
    const oldHas = hasOwn(oldProfile, key);
    const newHas = hasOwn(newProfile, key);
    if (oldHas === newHas && same(oldProfile[key], newProfile[key])) continue;
    if (newHas) profilePatch[key] = clone(newProfile[key]);
    else profileRemoved.push(key);
  }
  if (Object.keys(profilePatch).length) queue.fields.profile = profilePatch;
  if (profileRemoved.length) queue.fields.profileRemoved = profileRemoved;

  for (const key of ['demo', 'hourlyRate', 'pinnedIds']) {
    if (!same(before[key], after[key])) queue.fields[key] = clone(after[key]);
  }
  return hasChanges(queue) ? queue : null;
}

function mergeEntityEntry(existing, incoming) {
  if (!existing) return clone(incoming);
  const fields = { ...existing.fields };
  const removed = new Set(existing.removedFields);
  for (const key of incoming.removedFields) {
    delete fields[key];
    removed.add(key);
  }
  for (const [key, value] of Object.entries(incoming.fields)) {
    fields[key] = clone(value);
    removed.delete(key);
  }
  return {
    id: incoming.id,
    value: clone(incoming.value),
    fields,
    removedFields: [...removed],
  };
}

export function mergePendingChanges(existing, incoming) {
  const result = existing ? clone(existing) : emptyQueue();
  for (const name of COLLECTIONS) {
    const deletes = new Set(result.deletes[name]);
    for (const id of incoming.deletes[name]) {
      result.upserts[name] = result.upserts[name].filter((entry) => entry.id !== id);
      deletes.add(id);
    }
    result.deletes[name] = [...deletes];
    for (const entry of incoming.upserts[name]) {
      result.deletes[name] = result.deletes[name].filter((id) => id !== entry.id);
      const index = result.upserts[name].findIndex((item) => item.id === entry.id);
      if (index === -1) result.upserts[name].push(clone(entry));
      else result.upserts[name][index] = mergeEntityEntry(result.upserts[name][index], entry);
    }
  }
  for (const entry of incoming.upserts.accounts) {
    const index = result.upserts.accounts.findIndex((item) => item.id === entry.id);
    if (index === -1) result.upserts.accounts.push(clone(entry));
    else result.upserts.accounts[index] = mergeEntityEntry(result.upserts.accounts[index], entry);
  }
  for (const [key, value] of Object.entries(incoming.fields)) {
    if (key === 'profile') result.fields.profile = { ...(result.fields.profile || {}), ...clone(value) };
    else if (key === 'profileRemoved') {
      const removed = new Set([...(result.fields.profileRemoved || []), ...value]);
      for (const profileKey of Object.keys(result.fields.profile || {})) removed.delete(profileKey);
      result.fields.profileRemoved = [...removed];
    } else result.fields[key] = clone(value);
  }
  result.version = 1;
  result.generation = Math.max(existing?.generation || 0, incoming.generation || 0) + 1;
  return result;
}

function validateQueue(value) {
  if (
    !value ||
    value.version !== 1 ||
    !Number.isSafeInteger(value.generation) ||
    value.generation < 1 ||
    !value.upserts ||
    !value.deletes ||
    !value.fields ||
    typeof value.fields !== 'object'
  )
    throw new Error('The offline change queue is invalid. No queued changes were removed.');
  for (const name of ALL_COLLECTIONS) {
    if (!Array.isArray(value.upserts[name]))
      throw new Error('The offline change queue is incomplete. No queued changes were removed.');
    for (const entry of value.upserts[name]) {
      if (
        !entry ||
        (typeof entry.id !== 'string' && typeof entry.id !== 'number') ||
        !entry.value ||
        typeof entry.value !== 'object' ||
        !entry.fields ||
        typeof entry.fields !== 'object' ||
        !Array.isArray(entry.removedFields)
      )
        throw new Error('An offline change could not be read. No queued changes were removed.');
    }
  }
  for (const name of COLLECTIONS)
    if (!Array.isArray(value.deletes[name]) || value.deletes[name].some((id) => typeof id !== 'string'))
      throw new Error('The offline delete queue is invalid. No queued changes were removed.');
  return value;
}

export function readPendingChanges(workspaceKey) {
  const raw = localStorage.getItem(queueKey(workspaceKey));
  return raw ? validateQueue(JSON.parse(raw)) : null;
}

export function savePendingChanges(workspaceKey, delta) {
  const merged = mergePendingChanges(readPendingChanges(workspaceKey), delta);
  localStorage.setItem(queueKey(workspaceKey), JSON.stringify(merged));
  return merged;
}

export function applyPendingChanges(state, queue) {
  const next = clone(state);
  for (const name of COLLECTIONS) {
    const rows = new Map((next[name] || []).map((item) => [item.id, item]));
    for (const id of queue.deletes[name]) rows.delete(id);
    for (const entry of queue.upserts[name]) {
      const base = rows.get(entry.id);
      const item = base ? { ...base, ...clone(entry.fields) } : { ...clone(entry.value), ...clone(entry.fields) };
      for (const key of entry.removedFields) delete item[key];
      rows.set(entry.id, item);
    }
    next[name] = [...rows.values()];
  }

  const accounts = new Map((next.accounts || []).map((item) => [item.name, item]));
  for (const entry of queue.upserts.accounts) {
    const base = accounts.get(entry.id);
    const account = base ? { ...base, ...clone(entry.fields) } : { ...clone(entry.value), ...clone(entry.fields) };
    for (const key of entry.removedFields) delete account[key];
    accounts.set(entry.id, account);
  }
  next.accounts = [...accounts.values()];

  if (queue.fields.profile || queue.fields.profileRemoved?.length) {
    next.profile = { ...(next.profile || {}), ...clone(queue.fields.profile || {}) };
    for (const key of queue.fields.profileRemoved || []) delete next.profile[key];
  }
  for (const key of ['demo', 'hourlyRate', 'pinnedIds'])
    if (hasOwn(queue.fields, key)) next[key] = clone(queue.fields[key]);
  next.pinnedIds = (next.pinnedIds || []).filter((id) =>
    next.tasks.some((task) => task.id === id && task.status !== 'Completed'),
  );
  next.focusId = next.pinnedIds[0] || null;
  return next;
}

export function acknowledgePendingChanges(workspaceKey, generation) {
  const current = readPendingChanges(workspaceKey);
  if (!current || current.generation !== generation) return false;
  localStorage.removeItem(queueKey(workspaceKey));
  return true;
}

export function movePendingChanges(fromWorkspaceKey, toWorkspaceKey) {
  if (fromWorkspaceKey === toWorkspaceKey) return false;
  const pending = readPendingChanges(fromWorkspaceKey);
  if (!pending) return false;
  const merged = mergePendingChanges(readPendingChanges(toWorkspaceKey), pending);
  localStorage.setItem(queueKey(toWorkspaceKey), JSON.stringify(merged));
  localStorage.removeItem(queueKey(fromWorkspaceKey));
  return true;
}
