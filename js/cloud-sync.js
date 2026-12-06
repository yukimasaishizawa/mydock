import { readLegacyWorkspace, mergeLegacyWorkspace, clearLegacyWorkspace } from './legacy-migration.js';
import {
  getState,
  emptyWorkspaceState,
  dateKey,
  pruneExpiredTransactions,
  cleanup as cleanupWorkspace,
  isWorkspaceReady,
  setWorkspaceReady,
  subscribe,
  update,
  validateState,
} from './storage.js';

function cloudSafeState(state) {
  const copy = structuredClone(state);
  delete copy.profile.passwordHash;
  delete copy.profile.salt;
  return JSON.parse(JSON.stringify(copy));
}

function restoreNullDefaults(raw) {
  const state = structuredClone(raw);
  const normalizeArray = (value, emptyWhenMissing = false) => {
    if (Array.isArray(value)) return value;
    if (value == null) return emptyWhenMissing ? [] : value;
    if (typeof value !== 'object') return value;
    const keys = Object.keys(value).sort((a, b) => Number(a) - Number(b));
    if (keys.some((key, index) => key !== String(index))) return value;
    return keys.map((key) => value[key]);
  };
  for (const key of ['tasks', 'transactions', 'shifts', 'pinnedIds'])
    state[key] = normalizeArray(state[key], true);
  state.accounts = normalizeArray(state.accounts);
  if (Array.isArray(state.tasks)) {
    state.tasks = state.tasks.map((task) => ({
      ...task,
      logs: normalizeArray(task.logs, true),
      history: normalizeArray(task.history, true),
      startedAt: task.startedAt ?? null,
      completedAt: task.completedAt ?? null,
    }));
  }
  return state;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
}

function fingerprint(state) {
  return JSON.stringify(canonical(cloudSafeState(state)));
}

const same = (left, right) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));

function clearDemoWorkspace(state) {
  if (!state.demo) return false;
  const empty = emptyWorkspaceState();
  state.demo = false;
  state.tasks = empty.tasks;
  state.focusId = null;
  state.pinnedIds = empty.pinnedIds;
  state.transactions = empty.transactions;
  state.accounts = empty.accounts;
  state.shifts = empty.shifts;
  state.hourlyRate = empty.hourlyRate;
  return true;
}

function mergeCollection(baseItems, localItems, remoteItems, keyName) {
  const base = new Map(baseItems.map((item) => [item[keyName], item]));
  const local = new Map(localItems.map((item) => [item[keyName], item]));
  const remote = new Map(remoteItems.map((item) => [item[keyName], item]));
  const result = [];
  const keys = new Set([...base.keys(), ...local.keys(), ...remote.keys()]);

  for (const key of keys) {
    const before = base.get(key);
    const current = local.get(key);
    const latest = remote.get(key);
    const localChanged = !same(before, current);
    if (!localChanged) {
      if (latest) result.push(latest);
      continue;
    }
    if (!current) continue;
    if (!before || !latest) {
      result.push(current);
      continue;
    }
    const merged = { ...latest };
    const fields = new Set([...Object.keys(before), ...Object.keys(current)]);
    for (const field of fields) {
      if (same(before[field], current[field])) continue;
      if (Object.prototype.hasOwnProperty.call(current, field)) merged[field] = current[field];
      else delete merged[field];
    }
    result.push(merged);
  }
  return result;
}

function mergeConcurrent(baseState, localState, remoteState) {
  const merged = structuredClone(remoteState);
  for (const key of ['tasks', 'transactions', 'shifts'])
    merged[key] = mergeCollection(baseState[key], localState[key], remoteState[key], 'id');
  merged.accounts = mergeCollection(
    baseState.accounts,
    localState.accounts,
    remoteState.accounts,
    'name',
  );
  for (const key of ['demo', 'hourlyRate', 'pinnedIds'])
    if (!same(baseState[key], localState[key])) merged[key] = structuredClone(localState[key]);

  const baseProfile = baseState.profile || {};
  const localProfile = localState.profile || {};
  const remoteProfile = remoteState.profile || {};
  merged.profile = { ...remoteProfile };
  for (const key of new Set([...Object.keys(baseProfile), ...Object.keys(localProfile)])) {
    if (same(baseProfile[key], localProfile[key])) continue;
    if (Object.prototype.hasOwnProperty.call(localProfile, key)) merged.profile[key] = localProfile[key];
    else delete merged.profile[key];
  }
  merged.pinnedIds = merged.pinnedIds.filter((id) =>
    merged.tasks.some((task) => task.id === id && task.status !== 'Completed'),
  );
  merged.focusId = merged.pinnedIds[0] || null;
  return validateState(merged);
}

function pruneExpiredWorkspace(state, now = Date.now()) {
  let changed = pruneExpiredTransactions(state);
  const today = dateKey(new Date(now));
  for (const task of state.tasks) {
    if (
      task.status === 'Completed' &&
      task.completedAt &&
      dateKey(new Date(task.completedAt)) < today &&
      !task.trashedAt
    ) {
      task.trashedAt = now;
      changed = true;
    }
  }
  const taskCount = state.tasks.length;
  state.tasks = state.tasks.filter(
    (task) => !(task.trashedAt && now - task.trashedAt >= 15 * 86400000),
  );
  changed ||= state.tasks.length !== taskCount;
  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - 1);
  const cutoffKey = dateKey(cutoff);
  const shiftCount = state.shifts.length;
  state.shifts = state.shifts.filter((shift) => shift.date >= cutoffKey);
  changed ||= state.shifts.length !== shiftCount;
  state.pinnedIds = (state.pinnedIds || []).filter((id) =>
    state.tasks.some((task) => task.id === id && task.status !== 'Completed'),
  );
  state.focusId = state.pinnedIds[0] || null;
  return changed;
}

export async function startCloudSync(userId, { onStatus = () => {} } = {}) {
  const firebase = await import('../script.js');
  const databaseRef = firebase.userWorkspaceRef(userId);
  let stopRemote = () => {};
  let stopLocal = () => {};
  let timer = null;
  let dailyCleanupTimer = null;
  let ready = false;
  let applyingRemote = false;
  let localDirty = false;
  let localVersion = 0;
  let writing = false;
  let writeAgain = false;
  let lastWriteFingerprint = '';
  let lastSyncedFingerprint = '';
  let baseState = null;
  let legacyToClear = null;
  let stopped = false;

  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(dailyCleanupTimer);
    window.removeEventListener('online', retryWhenOnline);
    stopRemote();
    stopLocal();
    setWorkspaceReady(false);
  };

  const scheduleWrite = (delay = 500) => {
    if (stopped || !ready || applyingRemote) return;
    localDirty = true;
    localVersion += 1;
    onStatus('syncing');
    if (writing) {
      writeAgain = true;
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(writeCurrentState, delay);
  };

  const retryWhenOnline = () => {
    if (ready && localDirty) scheduleWrite(0);
  };
  window.addEventListener('online', retryWhenOnline);

  function scheduleDailyCleanup(delay = null) {
    if (stopped || !ready) return;
    clearTimeout(dailyCleanupTimer);
    const now = Date.now();
    const nextMidnight = new Date(now);
    nextMidnight.setHours(24, 0, 1, 0);
    const nextTrashExpiry = getState().tasks.reduce(
      (earliest, task) =>
        task.trashedAt
          ? Math.min(earliest, task.trashedAt + 15 * 86400000)
          : earliest,
      Infinity,
    );
    const nextCleanupAt = Math.min(nextMidnight.getTime(), nextTrashExpiry);
    const wait = delay ?? Math.max(1000, nextCleanupAt - now);
    dailyCleanupTimer = setTimeout(() => {
      dailyCleanupTimer = null;
      if (stopped) return;
      if (!isWorkspaceReady()) {
        scheduleDailyCleanup(60000);
        return;
      }
      try {
        cleanupWorkspace();
      } catch (error) {
        onStatus('error', error);
      }
      scheduleDailyCleanup();
    }, wait);
  }

  async function writeCurrentState() {
    if (stopped || !ready || writing) return;
    writing = true;
    const version = localVersion;
    const state = cloudSafeState(getState());
    const writeFingerprint = fingerprint(state);
    lastWriteFingerprint = writeFingerprint;
    try {
      await firebase.set(databaseRef, {
        schemaVersion: 2,
        legacyMigrationCompleted: true,
        updatedAt: firebase.serverTimestamp(),
        state,
      });
      if (stopped) return;
      baseState = validateState(structuredClone(state));
      lastSyncedFingerprint = writeFingerprint;
      if (legacyToClear) {
        const migrated = legacyToClear;
        if (!clearLegacyWorkspace(migrated)) {
          legacyToClear = migrated;
          writing = false;
          onStatus('error', new Error('Firebase confirmed the migration, but old browser data could not be cleared. It will be retried the next time you sign in.'));
          return;
        }
        legacyToClear = null;
      }
      localDirty = version !== localVersion;
      const needsAnotherWrite = writeAgain || localDirty;
      writing = false;
      writeAgain = false;
      if (needsAnotherWrite) {
        localDirty = true;
        clearTimeout(timer);
        timer = setTimeout(writeCurrentState, 0);
      } else {
        onStatus('synced');
      }
    } catch (error) {
      writing = false;
      writeAgain = false;
      onStatus('error', error);
    }
  }

  stopLocal = subscribe(() => {
    if (ready && !applyingRemote) {
      scheduleWrite();
      scheduleDailyCleanup();
    }
  });

  stopRemote = firebase.onValue(
    databaseRef,
    (snapshot) => {
      if (stopped) return;
      const rootValue = snapshot.exists() ? snapshot.val() || {} : {};
      const hasRemoteState = !!rootValue.state;
      let remoteState;
      let legacy;
      let rawRemoteFingerprint = '';
      let remoteDemoCleanup = false;
      try {
        remoteState = hasRemoteState
          ? validateState(restoreNullDefaults(rootValue.state))
          : emptyWorkspaceState();
        if (hasRemoteState) {
          rawRemoteFingerprint = fingerprint(remoteState);
          remoteDemoCleanup = clearDemoWorkspace(remoteState);
        }
        legacy = readLegacyWorkspace(userId);
      } catch (error) {
        onStatus('error', error);
        return;
      }

      if (!ready) {
        let initialState;
        let initialNeedsCleanup = false;
        try {
          initialState = mergeLegacyWorkspace(remoteState, legacy);
          const workspacePruned = pruneExpiredWorkspace(initialState);
          initialNeedsCleanup = remoteDemoCleanup || workspacePruned;
        } catch (error) {
          onStatus('error', new Error(`Old device data could not be merged safely: ${error.message}`));
          return;
        }
        const needsMigrationWrite =
          !rootValue.legacyMigrationCompleted ||
          legacy.keys.length > 0 ||
          !hasRemoteState ||
          initialNeedsCleanup;
        ready = true;
        baseState = structuredClone(remoteState);
        lastSyncedFingerprint = fingerprint(remoteState);
        applyingRemote = true;
        try {
          update((state) => Object.assign(state, initialState), {
            preserveDemo: true,
            origin: 'remote',
          });
        } catch (error) {
          ready = false;
          onStatus('error', new Error(`Firebase workspace could not be loaded: ${error.message}`));
          return;
        } finally {
          applyingRemote = false;
        }
        scheduleDailyCleanup();
        if (needsMigrationWrite) {
          legacyToClear = legacy;
          scheduleWrite(0);
        } else {
          if (!clearLegacyWorkspace(legacy)) {
            onStatus('error', new Error('Old browser-only app data could not be cleared. Sign in again after closing other My Dock tabs.'));
            return;
          }
          onStatus('synced');
        }
        return;
      }

      if (!hasRemoteState) return;
      const remoteNeedsCleanup = remoteDemoCleanup || pruneExpiredWorkspace(remoteState);
      const remoteFingerprint = fingerprint(remoteState);

      if (rawRemoteFingerprint === lastWriteFingerprint) {
        baseState = structuredClone(remoteState);
        lastSyncedFingerprint = rawRemoteFingerprint;
        scheduleDailyCleanup();
        if (writing) return;
        if (localDirty) scheduleWrite(0);
        else onStatus('synced');
        return;
      }

      if (localDirty) {
        try {
          const current = getState();
          const combined = mergeConcurrent(baseState || remoteState, current, remoteState);
          baseState = structuredClone(remoteState);
          lastSyncedFingerprint = rawRemoteFingerprint;
          if (fingerprint(combined) !== fingerprint(current)) {
            applyingRemote = true;
            try {
              update((state) => Object.assign(state, combined), {
                preserveDemo: true,
                origin: 'remote',
              });
            } finally {
              applyingRemote = false;
            }
          }
          scheduleDailyCleanup();
          if (remoteNeedsCleanup || fingerprint(combined) !== remoteFingerprint) scheduleWrite(0);
          else onStatus('synced');
        } catch (error) {
          onStatus('error', new Error(`Concurrent Firebase changes could not be combined: ${error.message}`));
        }
        return;
      }

      baseState = structuredClone(remoteState);
      lastSyncedFingerprint = rawRemoteFingerprint;
      if (fingerprint(getState()) !== remoteFingerprint) {
        applyingRemote = true;
        try {
          update((state) => Object.assign(state, remoteState), {
            preserveDemo: true,
            origin: 'remote',
          });
        } catch (error) {
          onStatus('error', new Error(`Firebase workspace could not be applied: ${error.message}`));
          return;
        } finally {
          applyingRemote = false;
        }
      }
      scheduleDailyCleanup();
      if (remoteNeedsCleanup) scheduleWrite(0);
      else onStatus('synced');
    },
    (error) => onStatus('error', error),
  );

  onStatus('connecting');
  return stop;
}
