import { getState, update, subscribe, uid, dateKey, money, isWorkspaceReady, hydrateWorkspaceState } from '../../js/storage.js';
import { icon, escapeHTML, toast, modal, closeModal, emptyState } from '../../js/ui.js';
import { renderAttendance, initializeAttendance } from './attendance.js';
import { openBulkShift } from './bulk_shift.js';
import { ensureWorkTask, overtimeForShift } from './work_time_logic.js';
import { observeToolHeight } from '../../dock-utils.js';

const root = document.getElementById('work-tool');
const MAX_SHIFTS = 10000;
let month = dateKey().slice(0, 7);
let selectedDate = null;
let search = '';
let statusFilter = 'all';
let rateDirty = false;

function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, mon, day] = value.split('-').map(Number);
  const date = new Date(year, mon - 1, day, 12);
  return (
    year >= 1900 &&
    year <= 9999 &&
    date.getFullYear() === year &&
    date.getMonth() === mon - 1 &&
    date.getDate() === day
  );
}
function isMonth(value) {
  return typeof value === 'string' && /^(19\d{2}|[2-9]\d{3})-(0[1-9]|1[0-2])$/.test(value);
}
function validTime(value) {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}
function clockMinutes(value) {
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}
function safeText(value) {
  return escapeHTML(value);
}
function monthLabel(value) {
  return new Date(`${value}-01T12:00:00`).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  });
}
function prettyDate(value, full = false) {
  return new Date(`${value}T12:00:00`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(full ? { year: 'numeric' } : {}),
  });
}
function timeLabel(minutes) {
  const rounded = Math.max(0, Math.round(minutes));
  return `${Math.floor(rounded / 60)}h${rounded % 60 ? ` ${rounded % 60}m` : ''}`;
}

// Pure helpers are safe for shared use; shift lengths use local wall-clock time.
export function shiftMinutes(shift) {
  if (!shift || !validTime(shift.start) || !validTime(shift.end)) return 0;
  let gross = clockMinutes(shift.end) - clockMinutes(shift.start);
  if (gross < 0) gross += 1440;
  const rest = Number(shift.breakMinutes);
  if (gross <= 0 || !Number.isInteger(rest) || rest < 0 || rest >= gross) return 0;
  return gross - rest;
}

export function validateShift(shift) {
  if (!shift || typeof shift !== 'object' || !isDate(shift.date))
    throw new Error('Choose a valid shift date between 1900 and 9999.');
  if (!validTime(shift.start) || !validTime(shift.end))
    throw new Error('Enter a valid start and end time.');
  if (shift.start === shift.end)
    throw new Error('Start and end cannot be the same. Shifts must be shorter than 24 hours.');
  let gross = clockMinutes(shift.end) - clockMinutes(shift.start);
  if (gross < 0) gross += 1440;
  if (
    !Number.isInteger(shift.breakMinutes) ||
    shift.breakMinutes < 0 ||
    shift.breakMinutes >= gross
  )
    throw new Error(
      `Breaks must be whole minutes from 0 to ${gross - 1}, shorter than this ${timeLabel(gross)} shift.`,
    );
  if (!['Planned', 'Completed'].includes(shift.status))
    throw new Error('Choose Planned or Completed.');
  if (typeof shift.note !== 'string' || shift.note.length > 500)
    throw new Error('Keep the shift note to 500 characters or fewer.');
  return shift;
}

function shiftEnd(shift) {
  const end = new Date(`${shift.date}T${shift.end}:00`);
  if (clockMinutes(shift.end) < clockMinutes(shift.start)) end.setDate(end.getDate() + 1);
  return end.getTime();
}

export function summarizeMonth(shifts, selectedMonth, hourlyRate, now = Date.now()) {
  const rows = shifts.filter((shift) => shift.date.startsWith(selectedMonth));
  let scheduled = 0,
    completed = 0,
    planned = 0,
    earnedMinutes = 0,
    overtimePay = 0;
  for (const shift of rows) {
    const minutes = shiftMinutes(shift);
    scheduled += minutes;
    if (shift.status === 'Completed') {
      const actual =
        shift.clockInAt && shift.clockOutAt
          ? Math.max(
              0,
              Math.floor((shift.clockOutAt - shift.clockInAt) / 60000) -
                (shift.actualBreakMinutes || 0),
            )
          : minutes;
      completed += actual;
      if (actual && (shift.clockOutAt ? shift.clockOutAt <= now : shiftEnd(shift) <= now))
        earnedMinutes += actual;
      if (shift.overtime && shift.clockOutAt)
        overtimePay += (shift.overtime.premiumMinutes * (Number(hourlyRate) || 0) * 1.25) / 60;
    } else planned += minutes;
  }
  const rate = Number.isFinite(hourlyRate) && hourlyRate >= 0 ? hourlyRate : 0;
  return {
    rows,
    scheduled,
    completed,
    planned,
    earnedMinutes,
    overtimePay,
    earnedPay: (earnedMinutes / 60) * rate + overtimePay,
    estimatedPay: (scheduled / 60) * rate + overtimePay,
  };
}

function showError(element, message) {
  element.textContent = message || '';
  element.hidden = !message;
}

function save(mutator, message, errorElement) {
  try {
    update(mutator);
    if (errorElement) showError(errorElement, '');
    if (message) toast(message);
    return true;
  } catch (error) {
    const text = error?.message || 'Could not save your changes. Please try again.';
    if (errorElement) showError(errorElement, text);
    else toast(text);
    return false;
  }
}

function renderSummary(state = getState()) {
  const summary = summarizeMonth(state.shifts, month, Number(state.hourlyRate));
  root.querySelector('#work-month-caption').textContent =
    `${monthLabel(month)} · ${summary.rows.filter((shift) => shift.status === 'Planned').length} planned · ${summary.rows.filter((shift) => shift.status === 'Completed').length} completed`;
  root.querySelector('#work-summary').innerHTML =
    `<article class="metric"><div class="tool-metric-label">${icon('calendar', 16)} Scheduled net time</div><div class="metric-number">${safeText(timeLabel(summary.scheduled))}</div><p>All shifts · ${safeText(timeLabel(summary.planned))} still planned</p></article><article class="metric income"><div class="tool-metric-label">${icon('check', 16)} Completed net time</div><div class="metric-number">${safeText(timeLabel(summary.completed))}</div><p>Recorded completed shifts, excluding breaks</p></article><article class="metric expense"><div class="tool-metric-label">${icon('wallet', 16)} Earned so far</div><div class="metric-number">${safeText(money(summary.earnedPay))}</div><p>Completed shifts · ${safeText(timeLabel(summary.earnedMinutes))} + overtime ${safeText(money(summary.overtimePay))}</p></article><article class="metric net"><div class="tool-metric-label">${icon('clock', 16)} Month pay estimate</div><div class="metric-number">${safeText(money(summary.estimatedPay))}</div><p>Scheduled base + recorded overtime (${safeText(money(summary.overtimePay))})</p></article>`;
}

function renderCalendar(state = getState()) {
  const [year, mon] = month.split('-').map(Number);
  const first = new Date(year, mon - 1, 1, 12);
  const days = new Date(year, mon, 0, 12).getDate();
  const offset = (first.getDay() + 6) % 7;
  const today = dateKey();
  const grouped = new Map();
  state.shifts
    .filter((shift) => shift.date.startsWith(month))
    .forEach((shift) => {
      if (!grouped.has(shift.date)) grouped.set(shift.date, []);
      grouped.get(shift.date).push(shift);
    });
  const cells = Array.from(
    { length: offset },
    () => '<div class="calendar-cell blank" aria-hidden="true"></div>',
  );
  for (let day = 1; day <= days; day++) {
    const date = `${month}-${String(day).padStart(2, '0')}`;
    const rows = (grouped.get(date) || []).sort((a, b) => a.start.localeCompare(b.start));
    const label = `${prettyDate(date, true)}${date === today ? ', today' : ''}, ${rows.length} ${rows.length === 1 ? 'shift' : 'shifts'}`;
    cells.push(
      `<div class="calendar-cell ${date === today ? 'today' : ''} ${selectedDate === date ? 'selected' : ''}"><button type="button" class="tool-day" data-day="${date}" aria-label="${safeText(label)}" aria-pressed="${selectedDate === date}"${date === today ? ' aria-current="date"' : ''}>${day}</button>${rows
        .slice(0, 3)
        .map(
          (shift) =>
            `<button type="button" class="tool-calendar-shift ${shift.status === 'Completed' ? 'completed' : 'planned'}" data-edit-shift="${safeText(shift.id)}" aria-label="Edit ${safeText(shift.status.toLowerCase())} shift, ${safeText(prettyDate(date))}, ${safeText(shift.start)} to ${safeText(shift.end)}${shift.end < shift.start ? ' next day' : ''}, ${safeText(timeLabel(shiftMinutes(shift)))} net"><span>${safeText(shift.start)}–${safeText(shift.end)}${shift.end < shift.start ? ' +1' : ''}</span><span class="tool-calendar-net">${safeText(timeLabel(shiftMinutes(shift)))} · ${safeText(shift.status)}</span></button>`,
        )
        .join(
          '',
        )}${rows.length > 3 ? `<button type="button" class="tool-calendar-more" data-day="${date}">${rows.length - 3} more</button>` : ''}</div>`,
    );
  }
  const tail = (7 - ((offset + days) % 7)) % 7;
  for (let index = 0; index < tail; index++)
    cells.push('<div class="calendar-cell blank" aria-hidden="true"></div>');
  root.querySelector('#work-calendar').innerHTML = cells.join('');
  root
    .querySelector('#work-calendar')
    .setAttribute('aria-label', `${monthLabel(month)} shift calendar`);
}

function renderShifts(state = getState()) {
  const query = search.toLocaleLowerCase();
  const rows = state.shifts
    .filter(
      (shift) =>
        shift.date.startsWith(month) &&
        (!selectedDate || shift.date === selectedDate) &&
        (statusFilter === 'all' || shift.status === statusFilter) &&
        (!query || shift.note.toLocaleLowerCase().includes(query)),
    )
    .sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
  root.querySelector('#shifts-title').textContent = selectedDate
    ? `${prettyDate(selectedDate)} shifts`
    : 'Month’s shifts';
  root.querySelector('#work-list-caption').textContent =
    `${rows.length} ${rows.length === 1 ? 'shift' : 'shifts'} · ${timeLabel(rows.reduce((sum, shift) => sum + shiftMinutes(shift), 0))} net${statusFilter !== 'all' || query ? ' · filtered' : ''}`;
  root.querySelector('#clear-day').hidden = !selectedDate;
  const target = root.querySelector('#work-shifts');
  if (!rows.length) {
    const filtered = statusFilter !== 'all' || Boolean(query);
    target.innerHTML = emptyState(
      'calendar',
      filtered
        ? 'No shifts match your filters'
        : selectedDate
          ? 'A little space in your day'
          : 'Your month is ready to plan',
      filtered
        ? 'Try another note search or choose All shifts.'
        : 'Add a planned shift or record work you have completed.',
      `<button type="button" class="btn primary small" data-new-shift>${icon('plus', 15)} Add shift</button>`,
    );
    return;
  }
  target.innerHTML = `<div class="table-wrap"><table class="tool-table"><caption class="tool-sr-only">${safeText(selectedDate ? prettyDate(selectedDate, true) : monthLabel(month))} shifts</caption><thead><tr><th scope="col">Date</th><th scope="col">Shift</th><th scope="col">Break</th><th scope="col">Net time</th><th scope="col">Status</th><th scope="col">Note</th><th scope="col"><span class="tool-sr-only">Actions</span></th></tr></thead><tbody>${rows.map((shift) => `<tr><td class="tool-date"><time datetime="${safeText(shift.date)}">${safeText(prettyDate(shift.date))}</time></td><td class="tool-shift-time">${safeText(shift.start)}–${safeText(shift.end)}${shift.end < shift.start ? '<br><span class="muted tool-small">Ends next day</span>' : ''}</td><td class="tool-shift-time">${safeText(shift.breakMinutes)}m</td><td class="tool-shift-time">${safeText(timeLabel(shiftMinutes(shift)))}</td><td><span class="tool-shift-status ${shift.status === 'Completed' ? 'completed' : 'planned'}">${icon(shift.status === 'Completed' ? 'check' : 'clock', 12)}${safeText(shift.status)}</span></td><td class="tool-shift-note">${shift.note ? safeText(shift.note) : '<span class="muted">—</span>'}</td><td><div class="tool-row-actions">${shift.status === 'Planned' ? `<button type="button" class="icon-btn" data-complete-shift="${safeText(shift.id)}" aria-label="Mark ${safeText(prettyDate(shift.date))} ${safeText(shift.start)} shift completed">${icon('check', 16)}</button>` : ''}<button type="button" class="icon-btn" data-edit-shift="${safeText(shift.id)}" aria-label="Edit ${safeText(prettyDate(shift.date))} ${safeText(shift.start)} shift">${icon('edit', 16)}</button><button type="button" class="icon-btn" data-delete-shift="${safeText(shift.id)}" aria-label="Delete ${safeText(prettyDate(shift.date))} ${safeText(shift.start)} shift">${icon('trash', 16)}</button></div></td></tr>`).join('')}</tbody></table></div>`;
}

function render(state = getState()) {
  if (!root) return;
  root.toggleAttribute('inert', !isWorkspaceReady());
  root.querySelector('#work-demo').hidden = !state.demo;
  root.querySelector('#work-prev').disabled = month === '1900-01';
  root.querySelector('#work-next').disabled = month === '9999-12';
  if (!rateDirty) root.querySelector('#hourly-rate').value = String(state.hourlyRate ?? 0);
  renderAttendance(state);
  renderSummary(state);
  renderCalendar(state);
  renderShifts(state);
}

function setMonth(value) {
  if (!isMonth(value)) {
    root.querySelector('#work-month').value = month;
    toast('Choose a valid month between 1900 and 9999.');
    return;
  }
  month = value;
  selectedDate = null;
  root.querySelector('#work-month').value = month;
  render();
}

function moveMonth(direction) {
  const [year, mon] = month.split('-').map(Number);
  const next = dateKey(new Date(year, mon - 1 + direction, 1, 12)).slice(0, 7);
  if (isMonth(next)) setMonth(next);
}

function chooseDay(date) {
  selectedDate = date;
  renderCalendar();
  renderShifts();
  root.querySelector(`[data-day="${date}"]`)?.focus({ preventScroll: true });
  root.querySelector('#work-list-caption').setAttribute('aria-live', 'polite');
}

function defaultDate() {
  return selectedDate || (dateKey().startsWith(month) ? dateKey() : `${month}-01`);
}

function shiftFormValues(form, id) {
  const values = new FormData(form);
  const rawBreak = String(values.get('breakMinutes') || '').trim();
  const existing = id ? getState().shifts.find((item) => item.id === id) : null;
  return {
    ...(existing || {}),
    id,
    date: String(values.get('date') || ''),
    start: String(values.get('start') || ''),
    end: String(values.get('end') || ''),
    breakMinutes: rawBreak === '' ? NaN : Number(rawBreak),
    status: String(values.get('status') || ''),
    note: String(values.get('note') || '').trim(),
  };
}

function openShift(id = null) {
  const state = getState();
  const existing = id ? state.shifts.find((shift) => shift.id === id) : null;
  if (id && !existing) {
    toast('This shift is no longer available.');
    return;
  }
  const shift = existing || {
    date: defaultDate(),
    start: '09:00',
    end: '17:00',
    breakMinutes: 60,
    status: 'Planned',
    note: '',
  };
  const content = modal(
    existing ? 'Edit shift' : 'Add a shift',
    `<form id="shift-form" class="form-grid" novalidate><label class="field">Date<input type="date" name="date" value="${safeText(shift.date)}" min="1900-01-01" max="9999-12-31" required></label><label class="field">Status<select name="status"><option value="Planned"${shift.status === 'Planned' ? ' selected' : ''}>Planned</option><option value="Completed"${shift.status === 'Completed' ? ' selected' : ''}>Completed</option></select></label><label class="field">Start time<input name="start" type="time" value="${safeText(shift.start)}" step="60" required></label><label class="field">End time<input name="end" type="time" value="${safeText(shift.end)}" step="60" required></label><label class="field full">Unpaid break (minutes)<input name="breakMinutes" type="number" min="0" max="1438" step="1" inputmode="numeric" value="${safeText(shift.breakMinutes)}" required></label><label class="field full">Note (optional)<textarea name="note" maxlength="500" rows="3" placeholder="Location, project, or a little context…">${safeText(shift.note)}</textarea></label><div id="shift-preview" class="tool-shift-preview full" role="status" aria-live="polite"></div><p id="shift-error" class="tool-form-error full" role="alert" hidden></p><div class="tool-dialog-actions full">${existing ? '<button type="button" class="btn danger" data-delete>Delete shift</button>' : ''}<button type="button" class="btn" data-cancel>Cancel</button><button type="submit" class="btn primary">${existing ? 'Save changes' : 'Add shift'}</button></div></form>`,
  );
  const form = content.querySelector('#shift-form');
  const error = content.querySelector('#shift-error');
  const preview = () => {
    const next = shiftFormValues(form, id || 'preview');
    const target = content.querySelector('#shift-preview');
    try {
      validateShift(next);
      const net = shiftMinutes(next);
      const gross = net + next.breakMinutes;
      const pay = (net / 60) * (Number(getState().hourlyRate) || 0);
      const earnedNote =
        next.status === 'Completed' && shiftEnd(next) > Date.now()
          ? ' Not counted as earned until the shift has ended.'
          : '';
      const oldCutoff = new Date();
      oldCutoff.setFullYear(oldCutoff.getFullYear() - 1);
      const archiveNote =
        next.date < dateKey(oldCutoff)
          ? ' This date is older than one year and will be removed by My Dock at the next startup.'
          : '';
      target.innerHTML = `<strong>${safeText(timeLabel(net))} net · ${safeText(money(pay))} estimated pay</strong><p>${safeText(timeLabel(gross))} shift − ${safeText(timeLabel(next.breakMinutes))} break.${next.end < next.start ? ' Ends the following day; allocated to its start month.' : ''}${safeText(earnedNote)}${safeText(archiveNote)}</p>`;
    } catch (problem) {
      target.textContent = problem.message;
    }
  };
  form.addEventListener('input', preview);
  form.addEventListener('change', preview);
  content.querySelector('[data-cancel]').onclick = closeModal;
  if (existing) content.querySelector('[data-delete]').onclick = () => deleteShift(existing.id);
  form.onsubmit = (event) => {
    event.preventDefault();
    const next = shiftFormValues(form, id || uid());
    try {
      validateShift(next);
    } catch (problem) {
      showError(error, problem.message);
      return;
    }
    if (existing?.clockInAt && next.status !== existing.status) {
      showError(error, 'A shift with a clock-in record cannot change status here.');
      return;
    }
    const saved = save(
      (current) => {
        const duplicate = current.shifts.some(
          (item) =>
            item.id !== next.id &&
            item.date === next.date &&
            item.start === next.start &&
            item.end === next.end,
        );
        if (duplicate)
          throw new Error(
            'A shift with this date, start, and end already exists. Edit the existing shift instead.',
          );
        if (existing) {
          const index = current.shifts.findIndex((item) => item.id === id);
          if (index < 0)
            throw new Error(
              'This shift was removed in another view. Close this editor and add a new shift.',
            );
          current.shifts[index] = next;
          if (next.clockInAt && next.clockOutAt)
            next.overtime = overtimeForShift(next, next.clockOutAt, next.actualBreakMinutes || 0);
          if (next.taskId) {
            const task = current.tasks.find((item) => item.id === next.taskId);
            if (task) {
              task.due = next.date;
              task.title = `Work · ${next.date}`;
            }
          } else if (next.status === 'Planned') ensureWorkTask(current, next);
        } else {
          if (current.shifts.length >= MAX_SHIFTS)
            throw new Error(
              'This workspace has reached the shift limit. Export a full archive in settings before removing older records.',
            );
          current.shifts.push(next);
        }
      },
      existing ? 'Shift updated.' : 'Shift added.',
      error,
    );
    if (saved) {
      if (!next.date.startsWith(month)) setMonth(next.date.slice(0, 7));
      selectedDate = next.date;
      renderCalendar();
      renderShifts();
      closeModal();
    }
  };
  preview();
}

function deleteShift(id) {
  const shift = getState().shifts.find((item) => item.id === id);
  if (!shift) {
    toast('This shift is no longer available.');
    return;
  }
  const content = modal(
    'Delete this shift?',
    `<p>Remove the <strong>${safeText(shift.status.toLowerCase())}</strong> shift on <strong>${safeText(prettyDate(shift.date, true))}</strong>, ${safeText(shift.start)}–${safeText(shift.end)} (${safeText(timeLabel(shiftMinutes(shift)))} net)?</p><p class="muted tool-small">Monthly hours and pay estimates will update. This cannot be undone without a backup.</p><div class="tool-dialog-actions"><button type="button" class="btn" data-cancel>Keep shift</button><button type="button" class="btn danger" data-confirm>Delete shift</button></div>`,
  );
  content.querySelector('[data-cancel]').onclick = closeModal;
  content.querySelector('[data-confirm]').onclick = () => {
    if (
      save((state) => {
        state.shifts = state.shifts.filter((item) => item.id !== id);
      }, 'Shift deleted.')
    )
      closeModal();
  };
}

function completeShift(id) {
  const existing = getState().shifts.find((shift) => shift.id === id);
  if (!existing) return;
  if (shiftEnd(existing) > Date.now()) {
    toast(
      'This shift has not ended yet. Review its times in the editor before marking it completed.',
    );
    openShift(id);
    return;
  }
  save((state) => {
    const shift = state.shifts.find((item) => item.id === id);
    if (!shift) throw new Error('This shift is no longer available.');
    validateShift({ ...shift, status: 'Completed' });
    shift.status = 'Completed';
  }, 'Shift marked completed. Earned pay updated.');
}

function init() {
  root.querySelectorAll('[data-icon]').forEach((element) => {
    element.innerHTML = icon(element.dataset.icon, 17);
  });
  root.querySelector('#work-month').value = month;
  root.querySelector('#work-month').onchange = (event) => setMonth(event.target.value);
  root.querySelector('#work-prev').onclick = () => moveMonth(-1);
  root.querySelector('#work-next').onclick = () => moveMonth(1);
  root.querySelector('#work-current').onclick = () => setMonth(dateKey().slice(0, 7));
  root.querySelector('#add-shift').onclick = () => openBulkShift(defaultDate());
  root.querySelector('#add-selected-shift').onclick = () => openBulkShift(defaultDate());
  root.querySelector('#work-calendar').onclick = (event) => {
    const shift = event.target.closest('[data-edit-shift]');
    if (shift) {
      openShift(shift.dataset.editShift);
      return;
    }
    const day = event.target.closest('[data-day]');
    if (day) chooseDay(day.dataset.day);
  };
  root.querySelector('#work-shifts').onclick = (event) => {
    const edit = event.target.closest('[data-edit-shift]');
    const remove = event.target.closest('[data-delete-shift]');
    const complete = event.target.closest('[data-complete-shift]');
    if (edit) openShift(edit.dataset.editShift);
    else if (remove) deleteShift(remove.dataset.deleteShift);
    else if (complete) completeShift(complete.dataset.completeShift);
    else if (event.target.closest('[data-new-shift]')) openBulkShift(defaultDate());
  };
  root.querySelector('#clear-day').onclick = () => {
    selectedDate = null;
    renderCalendar();
    renderShifts();
  };
  initializeAttendance();
  root.querySelector('#work-filters').onsubmit = (event) => event.preventDefault();
  root.querySelector('#shift-search').oninput = (event) => {
    search = event.target.value.trim();
    renderShifts();
  };
  root.querySelector('#shift-status-filter').onchange = (event) => {
    statusFilter = event.target.value;
    renderShifts();
  };
  root.querySelector('#hourly-rate').oninput = () => {
    rateDirty = true;
    showError(root.querySelector('#rate-error'), '');
  };
  const rateForm = root.querySelector('#rate-form');
  const rateInput = root.querySelector('#hourly-rate');
  rateInput.onchange = () => {
    if (rateDirty) rateForm.requestSubmit();
  };
  rateForm.onsubmit = (event) => {
    event.preventDefault();
    const input = rateInput;
    const rate = Number(input.value);
    const error = root.querySelector('#rate-error');
    if (input.value.trim() === '' || !Number.isSafeInteger(rate) || rate < 0 || rate > 1000000) {
      showError(error, 'Enter a whole-yen hourly rate from 0 to 1,000,000 JPY.');
      input.focus();
      return;
    }
    if (rate === getState().hourlyRate) {
      rateDirty = false;
      input.value = String(rate);
      showError(error, '');
      return;
    }
    if (
      save(
        (state) => {
          state.hourlyRate = rate;
        },
        'Hourly rate saved. Pay estimates updated.',
        error,
      )
    ) {
      rateDirty = false;
      input.value = String(rate);
    }
  };
  window.addEventListener('message', (event) => {
    if (
      event.origin !== location.origin ||
      event.source !== window.parent ||
      event.data?.type !== 'mydock:workspace-state'
    )
      return;
    try {
      hydrateWorkspaceState(event.data.state, !!event.data.ready);
    } catch {
      showError(root.querySelector('#tool-storage-error'), 'Firebase work data could not be validated.');
    }
  });
  window.addEventListener('dock:workspace-status', render);
  window.addEventListener('dock:storage-error', (event) =>
    showError(
      root.querySelector('#tool-storage-error'),
      String(
        event.detail ||
          'Firebase is unavailable. Reconnect before changing this data.',
      ),
    ),
  );
  subscribe(render);
  observeToolHeight();
  render();
  // Earned totals refresh when an end time passes; input and calendar focus stay intact.
  let lastDay = dateKey();
  window.setInterval(() => {
    if (document.hidden) return;
    renderSummary();
    renderAttendance();
    const today = dateKey();
    if (today !== lastDay) {
      lastDay = today;
      renderCalendar();
    }
  }, 30000);
}

if (root) init();
