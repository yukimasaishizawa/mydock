import { getState, update, dateKey, money } from '../../js/storage.js';
import { escapeHTML, toast, modal, closeModal } from '../../js/ui.js';
import {
  activeShiftForToday,
  todayWorkMinutes,
  startShift,
  finishShift,
  requiredBreakMinutes,
} from './work_time_logic.js';

const root = document.getElementById('work-tool');
const safe = escapeHTML;
const mins = (n) => `${Math.floor(n / 60)}h ${String(n % 60).padStart(2, '0')}m`;
const time = (value) =>
  new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const localDateLabel = (date) =>
  new Date(`${date}T12:00:00`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

export function renderAttendance(state = getState()) {
  if (!root) return;
  const today = dateKey();
  const shift =
    activeShiftForToday(state.shifts, today) ||
    state.shifts.find((item) => item.date === today && item.clockInAt && item.clockOutAt) ||
    null;
  const running = !!(shift?.clockInAt && !shift.clockOutAt);
  const scheduled =
    state.shifts.find((item) => item.date === today && item.status === 'Planned') || shift;
  root.querySelector('#clock-in').disabled = running || !scheduled;
  root.querySelector('#clock-out').disabled = !running;
  root.querySelector('#attendance-status').textContent = running
    ? `Clocked in at ${time(shift.clockInAt)} · ${shift.note || 'Work shift'}`
    : shift?.clockOutAt
      ? `Clocked out at ${time(shift.clockOutAt)}`
      : scheduled
        ? `${localDateLabel(today)} · ${scheduled.start}–${scheduled.end}`
        : 'Add a shift for today before clocking in.';
  root.querySelector('#scheduled-end-today').textContent = scheduled?.end || '—';
  root.querySelector('#worked-today').textContent = mins(
    shift?.clockInAt ? todayWorkMinutes(shift) : 0,
  );
  let percent = 0;
  let message = scheduled
    ? `Planned end at ${scheduled.end}`
    : 'Your progress appears after clock-in.';
  if (running && scheduled) {
    const end = new Date(`${scheduled.date}T${scheduled.end}:00`);
    if (scheduled.end < scheduled.start) end.setDate(end.getDate() + 1);
    percent = Math.max(
      0,
      Math.min(100, ((Date.now() - shift.clockInAt) / Math.max(1, end - shift.clockInAt)) * 100),
    );
    message =
      Date.now() < end.getTime()
        ? `${mins(Math.ceil((end.getTime() - Date.now()) / 60000))} until scheduled end`
        : 'Past scheduled end · overtime is accruing';
  } else if (shift?.clockOutAt) {
    percent = 100;
    message = 'Shift complete';
  }
  root.querySelector('#attendance-progress').style.width = `${percent}%`;
  root
    .querySelector('.attendance-track')
    .setAttribute('aria-valuenow', String(Math.round(percent)));
  root.querySelector('#attendance-progress-label').textContent = message;
  const completed = state.shifts
    .filter((item) => item.overtime && item.clockOutAt)
    .sort((a, b) => b.clockOutAt - a.clockOutAt);
  const rate = Number(state.hourlyRate) || 0;
  const pay = (item) => (item.overtime.premiumMinutes * rate * 1.25) / 60;
  root.querySelector('#overtime-total').textContent = money(
    completed.reduce((sum, item) => sum + pay(item), 0),
  );
  root.querySelector('#overtime-entries').innerHTML = completed.length
    ? completed
        .map(
          (item) =>
            `<div class="overtime-entry"><span>${safe(localDateLabel(item.date))} · schedule ${safe(item.start)}–${safe(item.end)}<br>Clocked ${safe(time(item.clockInAt))}–${safe(time(item.clockOutAt))}</span><span>After end ${safe(mins(item.overtime.overtimeMinutes))} · break short ${safe(mins(item.overtime.breakShortfallMinutes))}</span><strong>${safe(mins(item.overtime.premiumMinutes))} premium · ${safe(money(pay(item)))}</strong></div>`,
        )
        .join('')
    : '<p class="muted tool-small">No overtime recorded yet.</p>';
}

function persist(change, success) {
  try {
    update(change);
    renderAttendance();
    if (success) toast(success);
    return true;
  } catch (error) {
    toast(error?.message || 'Could not save your attendance.');
    return false;
  }
}

function clockIn() {
  const shift = getState().shifts.find(
    (item) => item.date === dateKey() && item.status === 'Planned',
  );
  if (!shift) {
    toast('Add a planned shift for today before clocking in.');
    return;
  }
  const now = Date.now();
  persist((state) => {
    const current = state.shifts.find((item) => item.id === shift.id);
    if (!current || current.status !== 'Planned')
      throw new Error('This shift is no longer available.');
    startShift(state, current, now);
  }, 'Clock-in time saved. Your Work task has started.');
}

function clockOut() {
  const shift = activeShiftForToday(getState().shifts);
  if (!shift) return;
  const duration = Math.max(0, Math.floor((Date.now() - shift.clockInAt) / 60000));
  const required = requiredBreakMinutes(duration);
  const content = modal(
    'Clock out',
    `<p>Enter the total unpaid break for today. For a ${safe(mins(duration))} shift, the guideline is ${required} minutes. A shortfall is added to overtime at 1.25×.</p><form id="clock-out-form" class="form-grid"><label class="field full">Break taken (minutes)<input name="break" type="number" min="0" max="${duration}" step="1" value="0" required></label><p class="tool-form-error full" id="clock-out-error" role="alert" hidden></p><div class="tool-dialog-actions full"><button type="button" class="btn" data-cancel>Cancel</button><button class="btn primary" type="submit">Save clock-out</button></div></form>`,
  );
  const form = content.querySelector('#clock-out-form');
  content.querySelector('[data-cancel]').onclick = closeModal;
  form.onsubmit = (event) => {
    event.preventDefault();
    const rest = Number(form.elements.break.value);
    if (!Number.isInteger(rest) || rest < 0 || rest > duration) {
      const error = content.querySelector('#clock-out-error');
      error.textContent = 'Enter whole minutes within today’s elapsed shift.';
      error.hidden = false;
      return;
    }
    const now = Date.now();
    if (
      persist((state) => {
        const current = state.shifts.find((item) => item.id === shift.id);
        if (!current || current.clockOutAt)
          throw new Error('This shift has already been clocked out.');
        finishShift(state, current, rest, now);
      }, 'Clock-out saved. Work task completed and overtime logged.')
    )
      closeModal();
  };
}

export function initializeAttendance() {
  root.querySelector('#clock-in').onclick = clockIn;
  root.querySelector('#clock-out').onclick = clockOut;
}
