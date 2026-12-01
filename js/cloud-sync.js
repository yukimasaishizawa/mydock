import {
  getState,
  dateKey,
  pruneExpiredTransactions,
  subscribe,
  update,
  validateState,
} from './storage.js';

function cloudSafeState(state) {
  const copy = structuredClone(state);
  // The local convenience lock is device-specific and must never leave this browser.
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

function fingerprint(state) {
  const canonicalize = (value) => {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, canonicalize(value[key])]),
      );
    }
    return value;
  };
  return JSON.stringify(canonicalize(cloudSafeState(state)));
}

function mergeInitial(localState, remoteState) {
  if (localState.demo) return remoteState;
  const byId = (items) => new Map(items.map((item) => [item.id, item]));
  const mergeItems = (localItems, remoteItems) => {
    const result = byId(localItems);
    remoteItems.forEach((item) => result.set(item.id, item));
    return [...result.values()];
  };
  const merged = {
    ...localState,
    ...remoteState,
    profile: { ...localState.profile, ...remoteState.profile },
    tasks: mergeItems(localState.tasks, remoteState.tasks),
    transactions: mergeItems(localState.transactions, remoteState.transactions),
    shifts: mergeItems(localState.shifts, remoteState.shifts),
    pinnedIds: [...new Set([...(remoteState.pinnedIds || []), ...(localState.pinnedIds || [])])],
    accounts: remoteState.accounts,
    demo: localState.demo && remoteState.demo,
  };
  return validateState(merged);
}

function mergeWithExpiredRemoteDedup(localState, remoteState, expiredRemoteIds) {
  if (!expiredRemoteIds.size) return mergeInitial(localState, remoteState);
  const localCopy = structuredClone(localState);
  localCopy.transactions = localCopy.transactions.filter(
    (transaction) => !expiredRemoteIds.has(transaction.id),
  );
  return mergeInitial(localCopy, remoteState);
}

export async function startCloudSync(userId, { onStatus = () => {} } = {}) {
  const firebase = await import('../script.js');
  const databaseRef = firebase.userWorkspaceRef(userId);
  let stopRemote = () => {};
  let stopLocal = () => {};
  let timer = null;
  let ready = false;
  let applyingRemote = false;
  let localDirty = false;
  let localVersion = 0;
  let lastWriteFingerprint = '';
  let lastSyncedFingerprint = '';
  let stopped = false;

  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener('online', retryWhenOnline);
    stopRemote();
    stopLocal();
  };

  const scheduleWrite = (delay = 650) => {
    if (stopped || !ready || applyingRemote) return;
    if (lastSyncedFingerprint && fingerprint(getState()) === lastSyncedFingerprint) return;
    localDirty = true;
    localVersion += 1;
    onStatus('syncing');
    clearTimeout(timer);
    timer = setTimeout(() => writeCurrentState(), delay);
  };
  const retryWhenOnline = () => {
    if (ready && localDirty) scheduleWrite(0);
  };
  window.addEventListener('online', retryWhenOnline);

  const writeCurrentState = async () => {
    if (stopped || !ready) return;
    const version = localVersion;
    const state = cloudSafeState(getState());
    const writeFingerprint = fingerprint(state);
    lastWriteFingerprint = writeFingerprint;
    try {
      await firebase.set(databaseRef, {
        schemaVersion: 1,
        updatedAt: firebase.serverTimestamp(),
        state,
      });
      if (stopped) return;
      lastSyncedFingerprint = writeFingerprint;
      if (version === localVersion) localDirty = false;
      onStatus('synced');
    } catch (error) {
      onStatus('error', error);
    }
  };

  stopLocal = subscribe(() => {
    if (ready && !applyingRemote) scheduleWrite();
  });

  stopRemote = firebase.onValue(
    databaseRef,
    (snapshot) => {
      if (stopped) return;
      const current = getState();
      if (!snapshot.exists() || !snapshot.val()?.state) {
        if (!ready) {
          ready = true;
          scheduleWrite(0);
        }
        return;
      }

      let remoteState;
      try {
        remoteState = validateState(restoreNullDefaults(snapshot.val().state));
      } catch (error) {
        onStatus('error', new Error(`Cloud data could not be validated: ${error.message}`));
        return;
      }

      const rawRemoteFingerprint = fingerprint(remoteState);
      const cutoff = new Date();
      cutoff.setFullYear(cutoff.getFullYear() - 1);
      const cutoffKey = dateKey(cutoff);
      const expiredRemoteIds = new Set(
        remoteState.transactions
          .filter((transaction) => transaction.date < cutoffKey)
          .map((transaction) => transaction.id),
      );
      const remoteNeedsCleanup = pruneExpiredTransactions(remoteState);
      const remoteFingerprint = fingerprint(remoteState);
      if (!ready) {
        let nextState;
        try {
          nextState = mergeWithExpiredRemoteDedup(current, remoteState, expiredRemoteIds);
        } catch (error) {
          onStatus('error', new Error(`Local and cloud data could not be combined safely: ${error.message}`));
          return;
        }
        const currentFingerprint = fingerprint(current);
        const mergedFingerprint = fingerprint(nextState);
        lastSyncedFingerprint = rawRemoteFingerprint;
        ready = true;
        if (mergedFingerprint !== currentFingerprint) {
          applyingRemote = true;
          try {
            update((state) => Object.assign(state, nextState), { preserveDemo: true });
          } finally {
            applyingRemote = false;
          }
        }
        if (remoteNeedsCleanup || mergedFingerprint !== remoteFingerprint) scheduleWrite(0);
        else onStatus('synced');
        return;
      }

      if (rawRemoteFingerprint === lastWriteFingerprint) {
        lastSyncedFingerprint = rawRemoteFingerprint;
        if (!localDirty) onStatus('synced');
        return;
      }
      if (localDirty) {
        // A local edit is still waiting to reach Firebase; retain both sides' distinct records.
        try {
          const combined = mergeWithExpiredRemoteDedup(current, remoteState, expiredRemoteIds);
          lastSyncedFingerprint = rawRemoteFingerprint;
          if (fingerprint(combined) !== fingerprint(current)) {
            applyingRemote = true;
            try {
              update((state) => Object.assign(state, combined), { preserveDemo: true });
            } finally {
              applyingRemote = false;
            }
          }
          scheduleWrite();
        } catch (error) {
          onStatus('error', new Error(`Concurrent changes could not be combined safely: ${error.message}`));
        }
        return;
      }
      if (fingerprint(current) !== remoteFingerprint) {
        applyingRemote = true;
        try {
          update((state) => Object.assign(state, remoteState), { preserveDemo: true });
        } finally {
          applyingRemote = false;
        }
      }
      lastSyncedFingerprint = rawRemoteFingerprint;
      if (remoteNeedsCleanup) scheduleWrite(0);
      else onStatus('synced');
    },
    (error) => onStatus('error', error),
  );

  onStatus('connecting');
  return stop;
}
