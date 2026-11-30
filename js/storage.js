const KEY = 'mydock:state:v1';
const ACTIVE_USER_KEY = 'mydock:active-user';
const stateKey = () => {
  const userId = sessionStorage.getItem(ACTIVE_USER_KEY);
  return userId ? `${KEY}:user:${userId}` : KEY;
};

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
  memory = undefined;
  window.dispatchEvent(new CustomEvent('dock:change'));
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
function day(offset) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return dateKey(d);
}
function seed() {
  const task = (title, tag, due, status, elapsedMs) => ({
    id: uid(),
    title,
    tag,
    due,
    status,
    elapsedMs,
    startedAt: null,
    completedAt: status === 'Completed' ? Date.now() - 86400000 : null,
    notes: '',
    logs: [],
    history: [],
  });
  const tasks = [
    task('Design a little more intentionally', 'Work', day(0), 'Paused', 4500000),
    task('Read a chapter, take a few notes', 'Study', day(0), 'Not started', 0),
    task('Make time for a personal project', 'Hobby', day(1), 'Paused', 1800000),
    task('Plan the week ahead', 'Work', day(2), 'Not started', 0),
    task('Review this month’s goals', 'Study', day(-1), 'Completed', 3600000),
    task('Organize the inspiration folder', 'Hobby', day(-2), 'Completed', 2700000),
  ];
  tasks[0].notes =
    '# A more thoughtful workspace\n\nA small plan for a calmer day.\n\n- Review the current layout\n- Explore two directions\n- Make room for what matters\n\n```css\n.focus { color: #bf7155; }\n```';
  tasks[0].logs = [
    {
      id: uid(),
      text: 'Collected references and sketched the first direction.',
      at: Date.now() - 7200000,
    },
  ];
  const transactions = [
    {
      id: uid(),
      title: 'A coffee & a quiet moment',
      type: 'expense',
      amount: 520,
      category: 'Food',
      account: 'Cash',
      date: day(0),
    },
    {
      id: uid(),
      title: 'Groceries for the week',
      type: 'expense',
      amount: 3840,
      category: 'Food',
      account: 'Bank',
      date: day(-1),
    },
    {
      id: uid(),
      title: 'Train to the city',
      type: 'expense',
      amount: 760,
      category: 'Transport',
      account: 'Cash',
      date: day(-2),
    },
    {
      id: uid(),
      title: 'Monthly salary',
      type: 'income',
      amount: 185000,
      category: 'Salary',
      account: 'Bank',
      date: day(-4),
    },
  ];
  for (let i = 1; i < 6; i++) {
    const d = new Date();
    d.setMonth(d.getMonth() - i, 10);
    const date = dateKey(d);
    transactions.push(
      {
        id: uid(),
        title: 'Monthly salary',
        type: 'income',
        amount: 165000 + i * 5500,
        category: 'Salary',
        account: 'Bank',
        date,
      },
      {
        id: uid(),
        title: 'Monthly living expenses',
        type: 'expense',
        amount: 85000 + i * 6800,
        category: 'Home',
        account: 'Bank',
        date,
      },
    );
  }
  const shifts = [];
  const now = new Date();
  const max = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  for (let i = 1; i <= max; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), i);
    if ([1, 3, 5].includes(d.getDay()))
      shifts.push({
        id: uid(),
        date: dateKey(d),
        start: '09:00',
        end: '17:00',
        breakMinutes: 60,
        status: i < now.getDate() ? 'Completed' : 'Planned',
        note: 'Studio shift',
      });
  }
  return {
    version: 1,
    demo: true,
    profile: { name: 'Alex', email: '', passwordHash: '', salt: '' },
    tasks,
    focusId: tasks[0].id,
    pinnedIds: [tasks[0].id],
    transactions,
    accounts: [
      { name: 'Bank', openingBalance: 42000 },
      { name: 'Cash', openingBalance: 12000 },
      { name: 'Savings', openingBalance: 230000 },
    ],
    shifts,
    hourlyRate: 1500,
  };
}
let memory;
function announceError(message) {
  window.dispatchEvent(new CustomEvent('dock:storage-error', { detail: message }));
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
      if (!Array.isArray(data.pinnedIds)) data.pinnedIds = data.focusId ? [data.focusId] : [];
      data.pinnedIds = data.pinnedIds.filter((id) =>
        data.tasks.some((task) => task.id === id && task.status !== 'Completed'),
      );
      data.focusId = data.pinnedIds[0] || null;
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
  if (!preserveDemo) state.demo = false;
  try {
    localStorage.setItem(stateKey(), JSON.stringify(state));
    memory = state;
  } catch {
    throw new Error(
      'Your changes could not be saved. Storage may be full or blocked. Export a backup first.',
    );
  }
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
export function resetDemo() {
  update((s) => Object.assign(s, seed()), { preserveDemo: true });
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
