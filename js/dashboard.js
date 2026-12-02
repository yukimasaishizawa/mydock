import {
  getState,
  dateKey,
  elapsed,
  formatDuration,
  money,
  shiftHours,
  accountBalance,
} from './storage.js';
import { icon, escapeHTML, toast } from './ui.js';
import { openTask, toggleTimer, completeTask, showCompletedTasks } from './tasks.js';
let balancesVisible = false;
let weather;
try {
  weather = JSON.parse(localStorage.getItem('mydock:weather') || 'null');
} catch {}
let weatherLoading = false;
let weatherError = false;
export const relockBalances = () => {
  balancesVisible = false;
};
const navigate = (tab) =>
  window.dispatchEvent(new CustomEvent('dock:navigate', { detail: { tab } }));
function dueLabel(due) {
  if (!due) return 'No due date';
  const today = dateKey();
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (due < today) return 'Overdue';
  if (due === today) return 'Today';
  if (due === dateKey(tomorrow)) return 'Tomorrow';
  return new Date(due + 'T12:00:00').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}
function compactTask(task) {
  const dateLabel =
    task.status === 'Completed'
      ? 'Completed ' +
        new Date(task.completedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
      : dueLabel(task.due);
  return `<div class="task-tile compact" data-open-task="${escapeHTML(task.id)}" tabindex="0" role="button" aria-label="Open ${escapeHTML(task.title)}"><button class="task-checkbox ${task.status === 'Completed' ? 'completed' : ''}" data-complete-task="${escapeHTML(task.id)}" aria-label="Complete ${escapeHTML(task.title)}" ${task.status === 'Completed' ? 'disabled' : ''}>${task.status === 'Completed' ? icon('check', 12) : ''}</button><div class="task-info"><p class="task-title">${escapeHTML(task.title)}</p><div class="task-meta"><span>${icon('calendar', 11)} ${escapeHTML(dateLabel)}</span><span>${escapeHTML(task.status)}</span></div></div><div class="task-actions"><span class="tag ${task.tag.toLowerCase()}">${escapeHTML(task.tag)}</span><span class="task-time" data-elapsed="${escapeHTML(task.id)}">${formatDuration(elapsed(task))}</span></div></div>`;
}
function weatherHTML() {
  if (!weather)
    return `<span class="weather-icon">${icon('cloud', 32)}</span><div><span class="weather-temp">—°</span><p>${weatherLoading ? 'Checking the sky…' : 'Weather unavailable'}</p></div><div class="weather-location"><b class="small-text">Sagamihara</b><p><button class="text-link" data-weather-refresh>Retry forecast</button></p></div>`;
  const w = weather.current;
  const code = w.weather_code;
  const condition =
    code === 0
      ? 'Clear sky'
      : code <= 3
        ? 'Partly cloudy'
        : code <= 48
          ? 'Foggy'
          : code <= 67
            ? 'Rainy'
            : code <= 77
              ? 'Snowy'
              : code <= 82
                ? 'Rain showers'
                : code <= 86
                  ? 'Snow showers'
                  : 'Thunderstorms';
  const name = code === 0 ? 'sun' : code <= 48 ? 'cloud' : 'rain';
  const stale = Date.now() - weather.fetchedAt > 3600000;
  return `<span class="weather-icon">${icon(name, 34)}</span><div><span class="weather-temp">${Math.round(w.temperature_2m)}°</span><p>${condition}</p></div><div class="weather-location"><b class="small-text">Sagamihara</b><p>${weather.daily.precipitation_probability_max[0]}% chance of rain</p><p>${weatherError ? 'Refresh failed · saved forecast' : stale ? 'Last saved forecast' : 'Open-Meteo'} · ${new Date(weather.fetchedAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })}</p>${weatherError ? '<p><button class="text-link" data-weather-refresh>Retry forecast</button></p>' : ''}</div>`;
}
export async function loadWeather(force = false) {
  if (weatherLoading || (!force && weather && Date.now() - weather.fetchedAt < 1800000)) return;
  weatherLoading = true;
  try {
    const res = await fetch(
      'https://api.open-meteo.com/v1/forecast?latitude=35.5714&longitude=139.3732&current=temperature_2m,weather_code&daily=precipitation_probability_max&timezone=Asia%2FTokyo&forecast_days=1',
      { signal: AbortSignal.timeout(10000) },
    );
    if (!res.ok) throw new Error('Weather service is unavailable');
    const data = await res.json();
    if (
      !Number.isFinite(data.current?.temperature_2m) ||
      !Array.isArray(data.daily?.precipitation_probability_max)
    )
      throw new Error('Invalid weather data');
    weatherError = false;
    weather = { ...data, fetchedAt: Date.now() };
    try {
      localStorage.setItem('mydock:weather', JSON.stringify(weather));
    } catch {}
  } catch {
    weatherError = true;
    if (force) toast('Could not reach Open-Meteo. Your local workspace still works.');
  } finally {
    weatherLoading = false;
    const el = document.getElementById('weather');
    if (el) {
      el.innerHTML = weatherHTML();
      el.querySelector('[data-weather-refresh]')?.addEventListener('click', () =>
        loadWeather(true),
      );
    }
  }
}
const TIMER_START_ACTIONS = new Set([
  'Timer started',
  'Timer resumed',
  'Started from work clock-in',
]);
const TIMER_STOP_ACTIONS = new Set([
  'Timer paused',
  'Task completed',
  'Completed from work clock-out',
]);

function trackedTodayByTag(tasks, today, now, shifts) {
  const dayStart = new Date(`${today}T00:00:00`).getTime();
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);
  const dayEndMs = dayEnd.getTime();
  const totals = { Work: 0, Study: 0, Hobby: 0 };
  const shiftsById = new Map(shifts.map((shift) => [shift.id, shift]));
  const shiftsByTaskId = new Map(
    shifts.filter((shift) => shift.taskId).map((shift) => [shift.taskId, shift]),
  );

  for (const task of tasks) {
    // elapsedMs is lifetime-cumulative; daily totals must come from timestamped sessions.
    const events = (Array.isArray(task.history) ? task.history : [])
      .filter((event) => event && Number.isFinite(event.at) && event.at > 0)
      .sort((a, b) => a.at - b.at);
    const intervals = [];
    let sessionStart = null;

    for (const event of events) {
      if (TIMER_START_ACTIONS.has(event.action)) {
        if (sessionStart !== null && event.at > sessionStart) {
          intervals.push([sessionStart, event.at]);
        }
        sessionStart = event.at;
      } else if (TIMER_STOP_ACTIONS.has(event.action) && sessionStart !== null) {
        if (event.at > sessionStart) intervals.push([sessionStart, event.at]);
        sessionStart = null;
      }
    }

    if (task.status === 'In progress' && Number.isFinite(task.startedAt) && task.startedAt > 0) {
      if (sessionStart !== null && task.startedAt > sessionStart) {
        intervals.push([sessionStart, task.startedAt]);
      }
      intervals.push([task.startedAt, now]);
    }

    const tag = Object.prototype.hasOwnProperty.call(totals, task.tag) ? task.tag : 'Work';
    let taskTodayMs = 0;
    for (const [start, end] of intervals) {
      taskTodayMs += Math.max(0, Math.min(end, dayEndMs) - Math.max(start, dayStart));
    }
    const shift =
      (task.workShiftId && shiftsById.get(task.workShiftId)) || shiftsByTaskId.get(task.id);
    // Breaks are stored as a total, not individual intervals, so assign them to clock-out day.
    if (
      shift?.clockOutAt >= dayStart &&
      shift.clockOutAt < dayEndMs &&
      Number.isFinite(shift.actualBreakMinutes)
    ) {
      taskTodayMs = Math.max(0, taskTodayMs - shift.actualBreakMinutes * 60000);
    }
    totals[tag] += taskTodayMs;
  }

  return totals;
}

export function renderDashboard(container) {
  const s = getState();
  const now = new Date();
  const today = dateKey();
  const active = s.tasks.filter((t) => t.status !== 'Completed');
  const workShiftTaskIds = new Set(s.shifts.map((shift) => shift.taskId).filter(Boolean));
  const progressTasks = s.tasks.filter(
    (task) => !task.workShiftId && !workShiftTaskIds.has(task.id),
  );
  const progressActive = progressTasks.filter((task) => task.status !== 'Completed');
  const completedToday = progressTasks.filter(
    (task) =>
      task.status === 'Completed' &&
      task.completedAt &&
      dateKey(new Date(task.completedAt)) === today,
  );
  // Today's pool is today's completions plus everything still open; exclude shifts and older wins.
  const progressTotal = progressActive.length + completedToday.length;
  const dueToday = active.filter((t) => t.due && t.due <= today);
  const upcoming = active.filter((t) => t.due > today).sort((a, b) => a.due.localeCompare(b.due));
  const running = s.tasks.filter((t) => t.status === 'In progress' && t.startedAt);
  const nearest = [...active].sort((a, b) => {
    if (a.due && b.due) return a.due.localeCompare(b.due);
    if (a.due) return -1;
    if (b.due) return 1;
    return a.title.localeCompare(b.title);
  })[0];
  const focusTasks = running.length ? running : nearest ? [nearest] : [];
  const percent = progressTotal
    ? Math.round((completedToday.length / progressTotal) * 100)
    : 0;
  const timeByTag = Object.entries(
    trackedTodayByTag(s.tasks, today, now.getTime(), s.shifts),
  ).map(([tag, ms]) => ({ tag, ms }));
  const total = timeByTag.reduce((sum, item) => sum + item.ms, 0);
  const hours = Math.floor(total / 3600000),
    mins = Math.floor(total / 60000) % 60;
  const month = today.slice(0, 7);
  const shifts = s.shifts.filter((t) => t.date.startsWith(month));
  const planned = shifts.reduce((sum, t) => sum + shiftHours(t), 0);
  const actual = shifts
    .filter((t) => {
      const end = new Date(`${t.date}T${t.end}:00`);
      if (t.end < t.start) end.setDate(end.getDate() + 1);
      return t.status === 'Completed' && end.getTime() <= Date.now();
    })
    .reduce((sum, t) => sum + shiftHours(t), 0);
  const transactions = [...s.transactions].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - 5 + i, 1);
    const key = dateKey(d).slice(0, 7);
    const tx = s.transactions.filter((t) => t.date.startsWith(key));
    return {
      label: d.toLocaleDateString('en-US', { month: 'short' }),
      income: tx.filter((t) => t.type === 'income').reduce((a, t) => a + t.amount, 0),
      expense: tx.filter((t) => t.type === 'expense').reduce((a, t) => a + t.amount, 0),
    };
  });
  const max = Math.max(1, ...months.flatMap((m) => [m.income, m.expense]));
  const balance = s.accounts.reduce((a, t) => a + accountBalance(s, t.name), 0);
  const greeting =
    now.getHours() < 12 ? 'Good morning' : now.getHours() < 18 ? 'Good afternoon' : 'Good evening';
  container.innerHTML = `
    <div class="page-head dashboard-page-head"><div><h1>${greeting}, ${escapeHTML(s.profile.name || 'friend')}<span style="color:var(--accent)">.</span></h1></div><div class="weather-mini" id="weather">${weatherHTML()}</div></div>
    <div class="dashboard-grid">
      <section class="focus-card"><div class="focus-top"><div><div class="eyebrow">${icon('clock', 13)} ${running.length ? 'IN PROGRESS NOW' : 'NEXT BY DEADLINE'}</div>${focusTasks.length ? focusTasks.map((task) => `<article class="dashboard-focus-task"><div class="row gap"><span class="tag ${escapeHTML(task.tag.toLowerCase())}">${escapeHTML(task.tag)}</span><span class="small-text muted">${escapeHTML(dueLabel(task.due))}</span></div><h2>${escapeHTML(task.title)}</h2><div class="focus-status">${escapeHTML(task.status)} · task time</div><div class="focus-bottom"><div class="focus-timer" data-elapsed="${escapeHTML(task.id)}">${formatDuration(elapsed(task))}</div><div class="row"><button class="icon-btn" data-running-details="${escapeHTML(task.id)}" aria-label="Open task details">${icon('external', 17)}</button><button class="btn primary" data-running-timer="${escapeHTML(task.id)}">${icon(task.status === 'In progress' ? 'pause' : 'play', 14)} ${task.status === 'In progress' ? 'Pause' : 'Start'}</button></div></div></article>`).join('') : '<h2>One thing at a time.</h2><p class="muted small-text">Add a task to give your day a little direction.</p>'}</div><div class="focus-orbit ${running.length ? 'running' : ''}">${icon('leaf', 32)}</div></div></section>
      <section class="card progress-card"><div class="card-head"><h2>A little progress</h2>${icon('leaf', 17)}</div><div class="progress-body"><div class="progress-ring" style="--pct:${percent}%"><span>${percent}<small style="font-size:14px">%</small></span></div><div class="progress-key"><div><b>${completedToday.length}</b> completed today</div><div><b>${progressActive.length}</b> in your queue</div><div><b>${progressActive.filter((t) => t.status === 'In progress').length}</b> in progress</div></div></div><div class="progress-footer"><span class="dot sage"></span>${completedToday.length ? 'Small steps are still steps. Keep going.' : 'Your next small win starts here.'}</div></section>
      <section class="card today-card"><div class="card-head"><h2>On your list today <span class="badge" style="margin-left:7px">${dueToday.length}</span></h2><button class="text-link" data-goto="tasks">All tasks ${icon('arrow', 13)}</button></div>${dueToday.length ? dueToday.slice(0, 4).map(compactTask).join('') : '<div class="empty-state" style="padding:20px"><p>Nothing due today. There’s room to breathe.</p><button class="btn small" data-goto="tasks">Pick your next task</button></div>'}${upcoming.length ? `<div class="row between" style="padding:15px 0;color:var(--muted);font-size:10px"><span>Up next · ${escapeHTML(upcoming[0].title)}</span><span>${dueLabel(upcoming[0].due)}</span></div>` : ''}</section>
      <section class="card time-card"><div class="card-head"><h2>Where your time goes</h2><span class="muted" style="font-size:10px">Today</span></div><div class="time-total">${hours}<small>h</small> ${String(mins).padStart(2, '0')}<small>m</small><span class="muted" style="font:10px -apple-system,sans-serif;margin-left:10px">tracked today</span></div><div class="time-bar">${total ? timeByTag.map((t) => `<span class="${t.tag.toLowerCase()}" style="width:${(t.ms / total) * 100}%" title="${t.tag}: ${formatDuration(t.ms)}"></span>`).join('') : '<span style="width:100%;background:var(--line)"></span>'}</div><div class="time-legend">${timeByTag.map((t) => `<div class="row"><span><i class="dot ${t.tag === 'Work' ? 'peach' : t.tag === 'Study' ? 'lavender' : 'sage'}"></i>${t.tag}</span><b>${(t.ms / 3600000).toFixed(1)} h</b></div>`).join('')}</div></section>
    </div>
    <div class="overview-strip"><span><strong>${completedToday.length}</strong> completed today</span><span><strong>${dueToday.length}</strong> due today</span><span><strong>${running.length}</strong> in progress now</span><button class="text-link" data-show-completed>View completed ${icon('arrow', 12)}</button></div>
    ${
      completedToday.length
        ? `<section class="card recent-wins"><div class="card-head"><h3>${icon('check', 15)} Today’s small wins</h3><button class="text-link" data-show-completed>All completed ${icon('arrow', 12)}</button></div><div class="wins-grid">${[
            ...completedToday,
          ]
            .sort((a, b) => b.completedAt - a.completedAt)
            .slice(0, 2)
            .map(compactTask)
            .join('')}</div></section>`
        : ''
    }
    <section class="finance-section"><div class="section-title"><h2>Your money, at a glance</h2><button class="text-link" data-goto="expenses">Open expenses ${icon('arrow', 13)}</button></div><div class="finance-grid">
      <section class="card transactions-list"><div class="card-head"><h3>Recent transactions</h3>${icon('wallet', 16)}</div>${transactions.length ? transactions.map((t) => `<div class="transaction-row"><span class="transaction-icon">${icon(t.category === 'Transport' ? 'arrow' : t.type === 'income' ? 'wallet' : 'leaf', 14)}</span><div><div class="transaction-name">${escapeHTML(t.title)}</div><div class="transaction-date">${new Date(t.date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · ${escapeHTML(t.category)}</div></div><span class="transaction-amount ${t.type}">${t.type === 'income' ? '+' : '−'}${money(t.amount)}</span></div>`).join('') : '<p class="muted small-text">No transactions yet. Add one in Expenses.</p>'}</section>
      <section class="card"><div class="card-head"><h3>Income & expenses</h3><span class="muted" style="font-size:9px">6 months · JPY</span></div><div class="row between"><div class="chart-legend"><span><i class="dot sage"></i>Income</span><span><i class="dot peach"></i>Expenses</span></div><span class="muted" style="font-size:9px;margin-bottom:23px">Max ${money(max === 1 ? 0 : max)}</span></div><div class="bar-chart" role="img" aria-label="Monthly income and expenses in JPY">${months.map((m) => `<div class="bar-group" aria-label="${m.label}: income ${money(m.income)}, expenses ${money(m.expense)}"><div class="bar income" style="height:${(m.income / max) * 100}%" title="${m.label} income: ${money(m.income)}"></div><div class="bar expense" style="height:${(m.expense / max) * 100}%" title="${m.label} expenses: ${money(m.expense)}"></div></div>`).join('')}</div><div class="chart-labels">${months.map((m) => `<span>${m.label}</span>`).join('')}</div></section>
      <section class="card balance-card"><button class="balance-lock" id="balance-toggle" aria-label="${balancesVisible ? 'Hide' : 'Reveal'} account balances"><div class="row between"><h3 style="margin:0">Your balances</h3>${icon(balancesVisible ? 'eye' : 'lock', 15)}</div><div class="balance-amount">${balancesVisible ? money(balance) : '•••,•••'}</div>${s.accounts.map((a) => `<div class="account-row"><span>${a.name}</span><span>${balancesVisible ? money(accountBalance(s, a.name)) : '•••,•••'}</span></div>`).join('')}<div class="privacy-note">${icon('shield', 11)} ${balancesVisible ? 'Tap to hide · auto-locks on tab change' : 'Only for your eyes. Tap to reveal.'}</div></button></section>
    </div></section>
    <div class="work-section"><section class="card"><div class="card-head"><h2>Work, with balance</h2><button class="text-link" data-goto="work">View schedule ${icon('arrow', 13)}</button></div><div class="work-overview"><div class="work-metric"><p class="muted small-text" style="margin-bottom:8px">${now.toLocaleDateString('en-US', { month: 'long' })} · hours worked</p><div class="metric-number">${actual.toFixed(1)} <span class="muted" style="font-size:16px">/ ${planned.toFixed(1)} h</span></div></div><div style="flex:1"><div class="row between small-text"><span class="muted">Monthly plan</span><span>${planned ? Math.round((actual / planned) * 100) : 0}%</span></div><div class="progress-track"><div class="progress-fill" style="width:${planned ? Math.min(100, (actual / planned) * 100) : 0}%"></div></div><p class="muted" style="font-size:10px;margin:0">${shifts.filter((t) => t.status === 'Planned').length} shifts ahead · take time to recharge</p></div></div></section><section class="card"><div class="card-head"><h3>Coming up</h3>${icon('calendar', 16)}</div>${
      shifts
        .filter((t) => t.status === 'Planned' && t.date >= today)
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(0, 2)
        .map(
          (t) =>
            `<div class="upcoming-row"><span>${new Date(t.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span><span class="muted">${t.start} — ${t.end}</span></div>`,
        )
        .join('') || '<p class="muted small-text">No upcoming shifts. Plan one in Work time.</p>'
    }</section></div>
    <footer class="dashboard-footer"><span>${icon('shield', 11)} Saved on this device. A space that stays yours.</span><span>${s.demo ? 'Sample workspace · edit it or start fresh in Settings' : 'Your personal workspace'} · My Dock</span></footer>`;
  container
    .querySelectorAll('[data-goto]')
    .forEach((b) => (b.onclick = () => navigate(b.dataset.goto)));
  container
    .querySelectorAll('[data-show-completed]')
    .forEach((b) => (b.onclick = showCompletedTasks));
  container.querySelectorAll('[data-open-task]').forEach((el) => {
    el.onclick = (e) => {
      if (!e.target.closest('[data-complete-task]')) openTask(el.dataset.openTask);
    };
    el.onkeydown = (e) => {
      if (e.target === el && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        openTask(el.dataset.openTask);
      }
    };
  });
  container.querySelectorAll('[data-complete-task]').forEach(
    (el) =>
      (el.onclick = (e) => {
        e.stopPropagation();
        completeTask(el.dataset.completeTask);
      }),
  );
  container
    .querySelectorAll('[data-running-details]')
    .forEach((button) =>
      button.addEventListener('click', () => openTask(button.dataset.runningDetails)),
    );
  container
    .querySelectorAll('[data-running-timer]')
    .forEach((button) =>
      button.addEventListener('click', () => toggleTimer(button.dataset.runningTimer)),
    );
  container.querySelector('#balance-toggle').onclick = () => {
    balancesVisible = !balancesVisible;
    renderDashboard(container);
  };
  container
    .querySelector('[data-weather-refresh]')
    ?.addEventListener('click', () => loadWeather(true));
  loadWeather();
}
