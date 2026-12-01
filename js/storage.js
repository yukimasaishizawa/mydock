const KEY = 'mydock:state:v1';
const ACTIVE_USER_KEY = 'mydock:active-user';
const stateKey = () => {
  const userId = sessionStorage.getItem(ACTIVE_USER_KEY);
  return userId ? `${KEY}:user:${userId}` : KEY;
};
const FINANCE_READY_KEY = 'mydock:finance-cloud-ready:v1';
const FINANCE_ONLY_PREFIX = 'mydock:finance-cloud-only:v1:';
let financeCloudOnly = false;
let financeCloudReady = false;
const financeOnlyKey = () => `${FINANCE_ONLY_PREFIX}${stateKey()}`;
function isFinanceCloudOnly() {
  try {
    return financeCloudOnly || localStorage.getItem(financeOnlyKey()) === '1';
  } catch {
    return financeCloudOnly;
  }
}
export function isFinanceCloudReady() {
  if (financeCloudReady) return true;
  try {
    const userId = sessionStorage.getItem(ACTIVE_USER_KEY);
    return !!userId && localStorage.getItem(FINANCE_READY_KEY) === userId;
  } catch {
    return false;
  }
}
function withoutLocalFinance(state) {
  const copy = structuredClone(state);
  copy.transactions = [];
  copy.accounts = (copy.accounts || []).map((account) => ({
    name: account.name,
    openingBalance: 0,
  }));
  return copy;
}
function scrubCurrentWorkspaceFinance() {
  const raw = localStorage.getItem(stateKey());
  if (!raw) return;
  localStorage.setItem(stateKey(), JSON.stringify(withoutLocalFinance(JSON.parse(raw))));
}
export function setFinanceCloudReady(ready) {
  financeCloudReady = false;
  try {
    const userId = sessionStorage.getItem(ACTIVE_USER_KEY);
    if (ready) {
      localStorage.setItem(`${FINANCE_ONLY_PREFIX}${stateKey()}`, '1');
      financeCloudOnly = true;
      scrubCurrentWorkspaceFinance();
      if (userId) localStorage.setItem(FINANCE_READY_KEY, userId);
      financeCloudReady = true;
    } else {
      localStorage.removeItem(FINANCE_READY_KEY);
    }
  } catch {
    financeCloudOnly = financeCloudOnly || !!ready;
    financeCloudReady = false;
    try {
      localStorage.removeItem(FINANCE_READY_KEY);
    } catch {}
    if (ready) announceError('Firebase-only expense storage could not clear the browser cache.');
  }
  window.dispatchEvent(
    new CustomEvent('dock:finance-cloud-status', { detail: { ready: !!ready } }),
  );
}

export function workspaceStorageKey() {
  return stateKey();
}

export function selectWorkspace(userId = null) {
  const previousUserId = sessionStorage.getItem(ACTIVE_USER_KEY);
  const previousKey = stateKey();
  const nextKey = userId ? `${KEY}:user:${userId}` : KEY;
  if (userId && !localStorage.getItem(nextKey)) {
    const anonymousData = previousUserId ? null : localStorage.getItem(previousKey);
    localStorage.setItem(nextKey, anonymousData || JSON.stringify(seed()));
    if (anonymousData && !previousUserId) localStorage.setItem(KEY, JSON.stringify(seed()));
  }
  if (userId) sessionStorage.setItem(ACTIVE_USER_KEY, userId);
  else sessionStorage.removeItem(ACTIVE_USER_KEY);
  try {
    localStorage.removeItem(FINANCE_READY_KEY);
    financeCloudOnly = localStorage.getItem(financeOnlyKey()) === '1';
  } catch {
    financeCloudOnly = false;
  }
  financeCloudReady = false;
  memory = undefined;
  window.dispatchEvent(new CustomEvent('dock:change'));
  window.dispatchEvent(new CustomEvent('dock:finance-cloud-status', { detail: { ready: false } }));
  return getState();
}

export const uid = () => crypto.randomUUID();
export function dateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
export function elapsed(task) {
  return Math.max(
    0,
    (task.elapsedMs || 0) +
      (task.startedAt && task.status === 'In progress' ? Date.now() - task.startedAt : 0),
  );
}
export function formatDuration(ms) {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
export const money = (amount) =>
  new Intl.NumberFormat('en-JP', {
    style: 'currency',
    currency: 'JPY',
    maximumFractionDigits: 0,
  }).format(amount);
function seed() {
  return {
    version: 1,
    demo: false,
    profile: { name: 'Friend', email: '' },
    tasks: [],
    focusId: null,
    pinnedIds: [],
    transactions: [],
    accounts: [
      { name: 'Bank', openingBalance: 0 },
      { name: 'Cash', openingBalance: 0 },
      { name: 'Savings', openingBalance: 0 },
    ],
    shifts: [],
    hourlyRate: 0,
  };
}
let memory;
function announceError(message) {
  window.dispatchEvent(new CustomEvent('dock:storage-error', { detail: message }));
}
export function pruneExpiredTransactions(state, now = new Date()) {
  if (!Array.isArray(state.transactions)) return false;
  const cutoff = new Date(now);
  cutoff.setFullYear(cutoff.getFullYear() - 1);
  const cutoffKey = dateKey(cutoff);
  const expired = state.transactions.filter((transaction) => transaction.date < cutoffKey);
  if (!expired.length) return false;
  const netByAccount = new Map();
  for (const transaction of expired) {
    const amount = transaction.type === 'income' ? transaction.amount : -transaction.amount;
    netByAccount.set(
      transaction.account,
      (netByAccount.get(transaction.account) || 0) + amount,
    );
  }
  state.accounts = state.accounts.map((account) => ({
    ...account,
    openingBalance: account.openingBalance + (netByAccount.get(account.name) || 0),
  }));
  state.transactions = state.transactions.filter((transaction) => transaction.date >= cutoffKey);
  return true;
}
export function getState() {
  try {
    const raw = localStorage.getItem(stateKey());
    if (raw) {
      const data = JSON.parse(raw);
      if (
        data.version !== 1 ||
        !Array.isArray(data.tasks) ||
        !Array.isArray(data.transactions) ||
        !Array.isArray(data.shifts)
      )
        throw new Error('Invalid saved data');
      if (data.profile && typeof data.profile === 'object') {
        const hadLocalPasscode = 'passwordHash' in data.profile || 'salt' in data.profile;
        delete data.profile.passwordHash;
        delete data.profile.salt;
        if (hadLocalPasscode) {
          try {
            localStorage.setItem(stateKey(), JSON.stringify(data));
          } catch {}
        }
      }
      if (!Array.isArray(data.pinnedIds)) data.pinnedIds = data.focusId ? [data.focusId] : [];
      data.pinnedIds = data.pinnedIds.filter((id) =>
        data.tasks.some((task) => task.id === id && task.status !== 'Completed'),
      );
      data.focusId = data.pinnedIds[0] || null;
      if (isFinanceCloudOnly()) {
        if (memory) {
          data.transactions = structuredClone(memory.transactions);
          data.accounts = structuredClone(memory.accounts);
        } else {
          const hadLocalFinance = data.transactions.length > 0 ||
            data.accounts.some((account) => account.openingBalance !== 0);
          data.transactions = [];
          data.accounts = data.accounts.map((account) => ({ ...account, openingBalance: 0 }));
          if (hadLocalFinance)
            localStorage.setItem(stateKey(), JSON.stringify(withoutLocalFinance(data)));
        }
      }
      memory = data;
      return data;
    }
    if (!memory) {
      memory = seed();
      localStorage.setItem(stateKey(), JSON.stringify(memory));
    }
    return structuredClone(memory);
  } catch {
    if (!memory) memory = seed();
    announceError('Browser storage is unavailable. Export a backup before closing this page.');
    return structuredClone(memory);
  }
}
export function update(mutator, { preserveDemo = false } = {}) {
  const state = getState();
  mutator(state);
  pruneExpiredTransactions(state);
  if (!preserveDemo) state.demo = false;
  try {
    const localState = isFinanceCloudOnly() ? withoutLocalFinance(state) : state;
    localStorage.setItem(stateKey(), JSON.stringify(localState));
    memory = state;
  } catch {
    throw new Error(
      'Your changes could not be saved. Storage may be full or blocked. Export a backup first.',
    );
  }
  window.dispatchEvent(new CustomEvent('dock:change'));
  if (isFinanceCloudOnly() && isFinanceCloudReady() && window.parent !== window) {
    window.parent.postMessage(
      {
        type: 'mydock:finance-update',
        transactions: structuredClone(state.transactions),
        accounts: structuredClone(state.accounts),
      },
      window.location.origin,
    );
  }
  return state;
}
export function hydrateFinanceState(transactions, accounts) {
  const state = validateState({
    ...getState(),
    transactions: structuredClone(transactions),
    accounts: structuredClone(accounts),
  });
  pruneExpiredTransactions(state);
  memory = state;
  window.dispatchEvent(new CustomEvent('dock:change'));
  return state;
}
export function subscribe(callback) {
  const handle = (e) => {
    if (e.type === 'storage' && e.key !== stateKey() && e.key !== ACTIVE_USER_KEY) return;
    callback(getState());
  };
  window.addEventListener('dock:change', handle);
  window.addEventListener('storage', handle);
  return () => {
    window.removeEventListener('dock:change', handle);
    window.removeEventListener('storage', handle);
  };
}
export function cleanup() {
  const now = Date.now();
  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - 1);
  update((s) => {
    s.tasks = s.tasks.filter((t) => {
      const expired =
        t.status === 'Completed' && t.completedAt && now - t.completedAt >= 30 * 86400000;
      if (expired) {
        try {
          localStorage.removeItem(`mydock:draft:${t.id}`);
        } catch {}
      }
      return !expired;
    });
    s.pinnedIds = (Array.isArray(s.pinnedIds) ? s.pinnedIds : []).filter((id) =>
      s.tasks.some((t) => t.id === id && t.status !== 'Completed'),
    );
    s.focusId = s.pinnedIds[0] || null;
    s.shifts = s.shifts.filter((shift) => shift.date >= dateKey(cutoff));
  }, { preserveDemo: true });
}
export function shiftHours(shift) {
  if (!/^\d\d:\d\d$/.test(shift.start) || !/^\d\d:\d\d$/.test(shift.end)) return 0;
  const [a, b] = shift.start.split(':').map(Number),
    [c, d] = shift.end.split(':').map(Number);
  let mins = c * 60 + d - a * 60 - b;
  if (mins < 0) mins += 1440;
  return Math.max(0, mins - (Number(shift.breakMinutes) || 0)) / 60;
}
export function accountBalance(state, name) {
  return (
    (state.accounts.find((a) => a.name === name)?.openingBalance || 0) +
    state.transactions
      .filter((t) => t.account === name)
      .reduce((sum, t) => sum + (t.type === 'income' ? t.amount : -t.amount), 0)
  );
}
export function emptyWorkspace() {
  update((s) => {
    s.tasks = [];
    s.focusId = null;
    s.pinnedIds = [];
    s.transactions = [];
    s.shifts = [];
    s.accounts.forEach((a) => (a.openingBalance = 0));
    s.demo = false;
  });
}
export function validateState(s) {
  const bad = () => {
    throw new Error('This is not a valid My Dock backup. Nothing has been replaced.');
  };
  if (
    !s ||
    s.version !== 1 ||
    typeof s.demo !== 'boolean' ||
    !Array.isArray(s.tasks) ||
    !Array.isArray(s.transactions) ||
    !Array.isArray(s.shifts) ||
    !Array.isArray(s.accounts) ||
    !s.profile
  )
    bad();
  if (typeof s.profile === 'object') {
    delete s.profile.passwordHash;
    delete s.profile.salt;
  }
  if (!Array.isArray(s.pinnedIds)) s.pinnedIds = s.focusId ? [s.focusId] : [];
  const str = (v) => typeof v === 'string';
  const num = (v) => Number.isFinite(v) && v >= 0;
  const date = (v) => {
    if (!str(v) || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const [y, m, d] = v.split('-').map(Number),
      value = new Date(y, m - 1, d, 12);
    return (
      y >= 100 && value.getFullYear() === y && value.getMonth() === m - 1 && value.getDate() === d
    );
  };
  const validId = (v) => str(v) && v.length > 0 && v.length <= 200 && !/[\u0000-\u001f]/.test(v);
  if (
    !str(s.profile.name) ||
    !s.profile.name.trim() ||
    s.profile.name.length > 60 ||
    !str(s.profile.email) ||
    !num(s.hourlyRate) ||
    s.hourlyRate > 1000000
  )
    bad();
  for (const collection of [s.tasks, s.transactions, s.shifts])
    if (
      collection.some((t) => !t || !validId(t.id)) ||
      new Set(collection.map((t) => t.id)).size !== collection.length
    )
      bad();
  for (const t of s.tasks) {
    if (
      !str(t.title) ||
      !t.title.trim() ||
      t.title.length > 200 ||
      !['Work', 'Study', 'Hobby'].includes(t.tag) ||
      !['Not started', 'In progress', 'Paused', 'Completed'].includes(t.status) ||
      !num(t.elapsedMs) ||
      !(t.due === '' || date(t.due)) ||
      !Array.isArray(t.logs) ||
      !Array.isArray(t.history) ||
      !str(t.notes) ||
      !(t.startedAt === null || num(t.startedAt)) ||
      !(t.completedAt === null || num(t.completedAt)) ||
      t.logs.some((l) => !l || !validId(l.id) || !str(l.text) || !num(l.at)) ||
      t.history.some((h) => !h || !str(h.action) || !num(h.at)) ||
      (t.workShiftId !== undefined && !validId(t.workShiftId))
    )
      bad();
    if (
      (t.status === 'In progress' && !(t.startedAt > 0)) ||
      (t.status !== 'In progress' && t.startedAt !== null) ||
      (t.status === 'Completed' && !(t.completedAt > 0))
    )
      bad();
  }
  for (const t of s.transactions)
    if (
      !str(t.title) ||
      !t.title.trim() ||
      t.title.length > 120 ||
      !['income', 'expense'].includes(t.type) ||
      !Number.isSafeInteger(t.amount) ||
      t.amount <= 0 ||
      t.amount > 1000000000 ||
      !date(t.date) ||
      t.date < '1900-01-01' ||
      !['Bank', 'Cash', 'Savings'].includes(t.account) ||
      !['Food', 'Transport', 'Shopping', 'Home', 'Salary', 'Other'].includes(t.category)
    )
      bad();
  for (const t of s.shifts) {
    if (
      !date(t.date) ||
      t.date < '1900-01-01' ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(t.start) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(t.end) ||
      !Number.isInteger(t.breakMinutes) ||
      t.breakMinutes < 0 ||
      !['Planned', 'Completed'].includes(t.status) ||
      !str(t.note) ||
      t.note.length > 500 ||
      (t.taskId !== undefined && !validId(t.taskId)) ||
      (t.clockInAt !== undefined && t.clockInAt !== null && !num(t.clockInAt)) ||
      (t.clockOutAt !== undefined && t.clockOutAt !== null && !num(t.clockOutAt)) ||
      (t.actualBreakMinutes !== undefined &&
        t.actualBreakMinutes !== null &&
        (!Number.isInteger(t.actualBreakMinutes) || t.actualBreakMinutes < 0)) ||
      (t.overtime !== undefined &&
        (!t.overtime ||
          typeof t.overtime !== 'object' ||
          Object.values(t.overtime).some((v) => !Number.isFinite(v) || v < 0)))
    )
      bad();
    const toMinutes = (v) => {
      const [h, m] = v.split(':').map(Number);
      return h * 60 + m;
    };
    let gross = toMinutes(t.end) - toMinutes(t.start);
    if (gross < 0) gross += 1440;
    if (gross === 0 || t.breakMinutes >= gross) bad();
  }
  if (
    s.accounts.length !== 3 ||
    s.accounts.some(
      (a) => !['Bank', 'Cash', 'Savings'].includes(a.name) || !Number.isFinite(a.openingBalance),
    ) ||
    new Set(s.accounts.map((a) => a.name)).size !== 3
  )
    bad();
  if (s.tasks.length > 10000 || s.transactions.length > 50000 || s.shifts.length > 10000) bad();
  if (
    !Array.isArray(s.pinnedIds) ||
    s.pinnedIds.some((id) => !s.tasks.some((t) => t.id === id && t.status !== 'Completed')) ||
    new Set(s.pinnedIds).size !== s.pinnedIds.length
  )
    bad();
  s.focusId = s.pinnedIds[0] || null;
  return s;
}
