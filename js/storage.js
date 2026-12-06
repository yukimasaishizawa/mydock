let activeUserId = null;
let workspaceReady = false;
let financeCloudReady = false;
let memory = seed();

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

export const emptyWorkspaceState = () => seed();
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

function announceError(message) {
  window.dispatchEvent(new CustomEvent('dock:storage-error', { detail: message }));
}
function announceChange() {
  window.dispatchEvent(new CustomEvent('dock:change'));
}

export function isWorkspaceReady() {
  return workspaceReady && (activeUserId !== null || window.parent !== window);
}

export function setWorkspaceReady(ready) {
  workspaceReady = Boolean(ready);
  window.dispatchEvent(
    new CustomEvent('dock:workspace-status', { detail: { ready: workspaceReady } }),
  );
}

export function isFinanceCloudReady() {
  return financeCloudReady;
}

export function setFinanceCloudReady(ready) {
  financeCloudReady = Boolean(ready);
  window.dispatchEvent(
    new CustomEvent('dock:finance-cloud-status', { detail: { ready: financeCloudReady } }),
  );
}

export function selectWorkspace(userId = null) {
  activeUserId = userId;
  workspaceReady = false;
  financeCloudReady = false;
  memory = seed();
  setWorkspaceReady(false);
  setFinanceCloudReady(false);
  announceChange();
  return getState();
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
  return structuredClone(memory);
}

function notifyParent(state) {
  if (window.parent === window) return;
  const copy = structuredClone(state);
  if (location.pathname.includes('/work_time_tracker/')) {
    window.parent.postMessage(
      { type: 'mydock:workspace-update', state: copy },
      window.location.origin,
    );
  } else if (location.pathname.includes('/expense_manager/')) {
    window.parent.postMessage(
      {
        type: 'mydock:finance-update',
        transactions: copy.transactions,
        accounts: copy.accounts,
      },
      window.location.origin,
    );
  }
}

export function update(mutator, { preserveDemo = false, origin = 'local' } = {}) {
  if (origin !== 'remote' && !isWorkspaceReady()) {
    throw new Error('Connect to your signed-in Firebase workspace before changing data.');
  }
  const state = getState();
  mutator(state);
  pruneExpiredTransactions(state);
  if (!preserveDemo) state.demo = false;
  const validated = validateState(state);
  memory = validated;
  announceChange();
  notifyParent(validated);
  return getState();
}

export function hydrateWorkspaceState(state, ready = false) {
  memory = validateState(structuredClone(state));
  workspaceReady = Boolean(ready);
  announceChange();
  window.dispatchEvent(
    new CustomEvent('dock:workspace-status', { detail: { ready: workspaceReady } }),
  );
  return getState();
}

export function hydrateFinanceState(transactions, accounts, ready = false) {
  const state = validateState({
    ...getState(),
    transactions: structuredClone(transactions),
    accounts: structuredClone(accounts),
  });
  pruneExpiredTransactions(state);
  memory = state;
  workspaceReady = Boolean(ready);
  announceChange();
  window.dispatchEvent(
    new CustomEvent('dock:workspace-status', { detail: { ready: workspaceReady } }),
  );
  return getState();
}

export function subscribe(callback) {
  const handle = () => callback(getState());
  window.addEventListener('dock:change', handle);
  return () => window.removeEventListener('dock:change', handle);
}

export function cleanup() {
  const now = Date.now();
  const today = dateKey(new Date(now));
  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - 1);
  const current = getState();
  const next = structuredClone(current);
  pruneExpiredTransactions(next, new Date(now));
  next.tasks.forEach((task) => {
    if (
      task.status === 'Completed' &&
      task.completedAt &&
      dateKey(new Date(task.completedAt)) < today &&
      !task.trashedAt
    )
      task.trashedAt = now;
  });
  next.tasks = next.tasks.filter(
    (task) => !(task.trashedAt && now - task.trashedAt >= 15 * 86400000),
  );
  next.pinnedIds = (Array.isArray(next.pinnedIds) ? next.pinnedIds : []).filter((id) =>
    next.tasks.some((task) => task.id === id && task.status !== 'Completed'),
  );
  next.focusId = next.pinnedIds[0] || null;
  next.shifts = next.shifts.filter((shift) => shift.date >= dateKey(cutoff));
  if (JSON.stringify(current) === JSON.stringify(next)) return false;
  update((state) => Object.assign(state, next), { preserveDemo: true });
  return true;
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
    (state.accounts.find((account) => account.name === name)?.openingBalance || 0) +
    state.transactions
      .filter((transaction) => transaction.account === name)
      .reduce(
        (sum, transaction) =>
          sum + (transaction.type === 'income' ? transaction.amount : -transaction.amount),
        0,
      )
  );
}

export function emptyWorkspace() {
  update((state) => {
    state.tasks = [];
    state.focusId = null;
    state.pinnedIds = [];
    state.transactions = [];
    state.shifts = [];
    state.accounts.forEach((account) => (account.openingBalance = 0));
    state.demo = false;
  });
}

export function validateState(state) {
  const bad = () => {
    throw new Error('This is not a valid My Dock workspace. No data was replaced.');
  };
  if (
    !state ||
    state.version !== 1 ||
    typeof state.demo !== 'boolean' ||
    !Array.isArray(state.tasks) ||
    !Array.isArray(state.transactions) ||
    !Array.isArray(state.shifts) ||
    !Array.isArray(state.accounts) ||
    !state.profile
  )
    bad();
  if (typeof state.profile === 'object') {
    delete state.profile.passwordHash;
    delete state.profile.salt;
  }
  if (!Array.isArray(state.pinnedIds))
    state.pinnedIds = state.focusId ? [state.focusId] : [];
  const str = (value) => typeof value === 'string';
  const num = (value) => Number.isFinite(value) && value >= 0;
  const date = (value) => {
    if (!str(value) || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [year, month, day] = value.split('-').map(Number);
    const parsed = new Date(year, month - 1, day, 12);
    return (
      year >= 100 &&
      parsed.getFullYear() === year &&
      parsed.getMonth() === month - 1 &&
      parsed.getDate() === day
    );
  };
  const validId = (value) =>
    str(value) && value.length > 0 && value.length <= 200 && !/[\u0000-\u001f]/.test(value);
  if (
    !str(state.profile.name) ||
    !state.profile.name.trim() ||
    state.profile.name.length > 60 ||
    !str(state.profile.email) ||
    !num(state.hourlyRate) ||
    state.hourlyRate > 1000000
  )
    bad();
  for (const collection of [state.tasks, state.transactions, state.shifts])
    if (
      collection.some((item) => !item || !validId(item.id)) ||
      new Set(collection.map((item) => item.id)).size !== collection.length
    )
      bad();
  for (const task of state.tasks) {
    if (
      !str(task.title) ||
      !task.title.trim() ||
      task.title.length > 200 ||
      !['Work', 'Study', 'Hobby'].includes(task.tag) ||
      !['Not started', 'In progress', 'Paused', 'Completed'].includes(task.status) ||
      !num(task.elapsedMs) ||
      !(task.due === '' || date(task.due)) ||
      !Array.isArray(task.logs) ||
      !Array.isArray(task.history) ||
      !str(task.notes) ||
      !(task.startedAt === null || num(task.startedAt)) ||
      !(task.completedAt === null || num(task.completedAt)) ||
      (task.trashedAt !== undefined && task.trashedAt !== null && !num(task.trashedAt)) ||
      task.logs.some((log) => !log || !validId(log.id) || !str(log.text) || !num(log.at)) ||
      task.history.some((item) => !item || !str(item.action) || !num(item.at)) ||
      (task.workShiftId !== undefined && !validId(task.workShiftId))
    )
      bad();
    if (
      (task.status === 'In progress' && !(task.startedAt > 0)) ||
      (task.status !== 'In progress' && task.startedAt !== null) ||
      (task.status === 'Completed' && !(task.completedAt > 0))
    )
      bad();
  }
  for (const transaction of state.transactions)
    if (
      !str(transaction.title) ||
      !transaction.title.trim() ||
      transaction.title.length > 120 ||
      !['income', 'expense'].includes(transaction.type) ||
      !Number.isSafeInteger(transaction.amount) ||
      transaction.amount <= 0 ||
      transaction.amount > 1000000000 ||
      !date(transaction.date) ||
      transaction.date < '1900-01-01' ||
      !['Bank', 'Cash', 'Savings'].includes(transaction.account) ||
      !['Food', 'Transport', 'Shopping', 'Home', 'Salary', 'Other'].includes(transaction.category)
    )
      bad();
  for (const shift of state.shifts) {
    if (
      !date(shift.date) ||
      shift.date < '1900-01-01' ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(shift.start) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(shift.end) ||
      !Number.isInteger(shift.breakMinutes) ||
      shift.breakMinutes < 0 ||
      !['Planned', 'Completed'].includes(shift.status) ||
      !str(shift.note) ||
      shift.note.length > 500 ||
      (shift.taskId !== undefined && !validId(shift.taskId)) ||
      (shift.clockInAt !== undefined && shift.clockInAt !== null && !num(shift.clockInAt)) ||
      (shift.clockOutAt !== undefined && shift.clockOutAt !== null && !num(shift.clockOutAt)) ||
      (shift.actualBreakMinutes !== undefined &&
        shift.actualBreakMinutes !== null &&
        (!Number.isInteger(shift.actualBreakMinutes) || shift.actualBreakMinutes < 0)) ||
      (shift.overtime !== undefined &&
        (!shift.overtime ||
          typeof shift.overtime !== 'object' ||
          Object.values(shift.overtime).some((value) => !Number.isFinite(value) || value < 0)))
    )
      bad();
    const toMinutes = (value) => {
      const [hours, minutes] = value.split(':').map(Number);
      return hours * 60 + minutes;
    };
    let gross = toMinutes(shift.end) - toMinutes(shift.start);
    if (gross < 0) gross += 1440;
    if (gross === 0 || shift.breakMinutes >= gross) bad();
  }
  if (
    state.accounts.length !== 3 ||
    state.accounts.some(
      (account) =>
        !['Bank', 'Cash', 'Savings'].includes(account.name) ||
        !Number.isFinite(account.openingBalance),
    ) ||
    new Set(state.accounts.map((account) => account.name)).size !== 3
  )
    bad();
  if (state.tasks.length > 10000 || state.transactions.length > 50000 || state.shifts.length > 10000)
    bad();
  if (
    !Array.isArray(state.pinnedIds) ||
    state.pinnedIds.some(
      (id) => !state.tasks.some((task) => task.id === id && task.status !== 'Completed'),
    ) ||
    new Set(state.pinnedIds).size !== state.pinnedIds.length
  )
    bad();
  state.focusId = state.pinnedIds[0] || null;
  return state;
}
