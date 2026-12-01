import { getState, update, uid } from '../../js/storage.js';
import { escapeHTML, toast, modal, closeModal, icon } from '../../js/ui.js';
import { ensureWorkTask, requiredBreakMinutes } from './work_time_logic.js';

const esc = escapeHTML;
const validDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day, 12);
  return (
    year >= 1900 &&
    year <= 9999 &&
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
};
const validTime = (value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value || '');
const dayLabel = (value) =>
  new Date(`${value}T12:00:00`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
const monthLabel = (value) =>
  new Date(`${value}-01T12:00:00`).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  });
const spanMinutes = (start, end) => {
  const [startHour, startMinute] = start.split(':').map(Number);
  const [endHour, endMinute] = end.split(':').map(Number);
  let span = endHour * 60 + endMinute - startHour * 60 - startMinute;
  return span < 0 ? span + 1440 : span;
};
const formatNumericTime = (input) => {
  const digits = input.value.replace(/\D/g, '').slice(0, 4);
  if (digits.length !== 4) {
    input.value = digits;
    return;
  }
  const hour = Number(digits.slice(0, 2));
  const minute = Number(digits.slice(2));
  input.value = hour < 24 && minute < 60 ? `${digits.slice(0, 2)}:${digits.slice(2)}` : digits;
};

export function openBulkShift(defaultDate) {
  const dates = new Set(validDate(defaultDate) ? [defaultDate] : []);
  let month = validDate(defaultDate) ? defaultDate.slice(0, 7) : new Date().toISOString().slice(0, 7);
  const content = modal(
    'Add shifts · multiple dates',
    `<form id="bulk-shift-form" class="form-grid bulk-shift-form" novalidate>
      <div class="field full">
        <span class="bulk-field-label">Choose dates</span>
        <div class="bulk-calendar-picker">
          <div class="bulk-calendar-heading">
            <button type="button" class="icon-btn" data-month-prev aria-label="Previous month">${icon('back', 16)}</button>
            <strong data-bulk-month></strong>
            <button type="button" class="icon-btn" data-month-next aria-label="Next month">${icon('arrow', 16)}</button>
          </div>
          <div class="bulk-calendar-weekdays" aria-hidden="true">
            <span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span>
          </div>
          <div class="bulk-calendar-grid" data-bulk-calendar role="group" aria-label="Choose one or more shift dates"></div>
        </div>
        <div class="bulk-selection-heading"><span>Selected dates</span><span data-bulk-count></span></div>
        <div class="bulk-date-list" data-bulk-dates aria-live="polite"></div>
      </div>
      <label class="field bulk-time-field">Start time (HHMM)<input name="start" type="text" inputmode="numeric" maxlength="5" value="" placeholder="e.g. 0900" autocomplete="off" required></label>
      <label class="field bulk-time-field">Scheduled end (HHMM)<input name="end" type="text" inputmode="numeric" maxlength="5" value="" placeholder="e.g. 1700" autocomplete="off" required></label>
      <label class="field">Planned break (minutes)<input name="breakMinutes" type="number" min="0" value="60" step="1" required></label>
      <label class="field">Note (optional)<input name="note" maxlength="500" placeholder="Location or project"></label>
      <p class="muted tool-small full">A Work task will be created for each date. Clock-in starts its timer; clock-out completes it.</p>
      <p id="bulk-shift-error" class="tool-form-error full" role="alert" hidden></p>
      <div class="tool-dialog-actions full"><button type="button" class="btn" data-cancel>Cancel</button><button type="submit" class="btn primary">Add shifts</button></div>
    </form>`,
  );
  const form = content.querySelector('#bulk-shift-form');
  const calendar = content.querySelector('[data-bulk-calendar]');
  const monthHeading = content.querySelector('[data-bulk-month]');
  const list = content.querySelector('[data-bulk-dates]');
  const count = content.querySelector('[data-bulk-count]');
  const submit = form.querySelector('[type="submit"]');
  const error = content.querySelector('#bulk-shift-error');
  const startInput = form.elements.start;
  const endInput = form.elements.end;
  const breakInput = form.elements.breakMinutes;
  let breakEdited = false;

  formatNumericTime(startInput);
  formatNumericTime(endInput);
  if (validTime(startInput.value) && validTime(endInput.value))
    breakInput.value = String(
      requiredBreakMinutes(spanMinutes(startInput.value, endInput.value)),
    );
  breakInput.addEventListener('input', () => {
    breakEdited = true;
  });
  const updateDefaultBreak = () => {
    if (!breakEdited && validTime(form.elements.start.value) && validTime(form.elements.end.value))
      breakInput.value = String(
        requiredBreakMinutes(spanMinutes(form.elements.start.value, form.elements.end.value)),
      );
  };
  [startInput, endInput].forEach((input) => {
    input.addEventListener('input', () => {
      formatNumericTime(input);
      updateDefaultBreak();
    });
  });

  const drawCalendar = () => {
    const [year, monthNumber] = month.split('-').map(Number);
    const firstDay = new Date(year, monthNumber - 1, 1, 12);
    const dayCount = new Date(year, monthNumber, 0, 12).getDate();
    const leadingBlanks = (firstDay.getDay() + 6) % 7;
    const cells = Array.from(
      { length: leadingBlanks },
      () => '<span class="bulk-calendar-empty" aria-hidden="true"></span>',
    );
    for (let day = 1; day <= dayCount; day++) {
      const value = `${month}-${String(day).padStart(2, '0')}`;
      const selected = dates.has(value);
      cells.push(
        `<button type="button" class="bulk-calendar-day${selected ? ' selected' : ''}" data-calendar-date="${value}" aria-label="${selected ? 'Remove' : 'Select'} ${esc(dayLabel(value))}" aria-pressed="${selected}">${day}</button>`,
      );
    }
    const trailingBlanks = (7 - ((leadingBlanks + dayCount) % 7)) % 7;
    for (let index = 0; index < trailingBlanks; index++)
      cells.push('<span class="bulk-calendar-empty" aria-hidden="true"></span>');

    monthHeading.textContent = monthLabel(month);
    calendar.innerHTML = cells.join('');
    content.querySelector('[data-month-prev]').disabled = month <= '1900-01';
    content.querySelector('[data-month-next]').disabled = month >= '9999-12';
  };
  const draw = () => {
    const selectedDates = [...dates].sort();
    list.innerHTML = selectedDates.length
      ? selectedDates
          .map(
            (date) =>
              `<button class="bulk-date-chip" type="button" data-remove-date="${date}" aria-label="Remove ${esc(dayLabel(date))}">${esc(dayLabel(date))} <span aria-hidden="true">×</span></button>`,
          )
          .join('')
      : '<span class="muted tool-small">Tap dates on the calendar to select them.</span>';
    count.textContent = `${selectedDates.length} selected`;
    submit.textContent = `Add ${selectedDates.length} shift${selectedDates.length === 1 ? '' : 's'}`;
    drawCalendar();
  };
  const moveMonth = (direction) => {
    const [year, monthNumber] = month.split('-').map(Number);
    const next = new Date(year, monthNumber - 1 + direction, 1, 12);
    const nextYear = next.getFullYear();
    if (nextYear < 1900 || nextYear > 9999) return;
    month = `${nextYear}-${String(next.getMonth() + 1).padStart(2, '0')}`;
    drawCalendar();
  };

  draw();
  content.querySelector('[data-cancel]').onclick = closeModal;
  content.querySelector('[data-month-prev]').onclick = () => moveMonth(-1);
  content.querySelector('[data-month-next]').onclick = () => moveMonth(1);
  calendar.onclick = (event) => {
    const button = event.target.closest('[data-calendar-date]');
    if (!button) return;
    const date = button.dataset.calendarDate;
    if (dates.has(date)) dates.delete(date);
    else dates.add(date);
    error.hidden = true;
    draw();
  };
  list.onclick = (event) => {
    const button = event.target.closest('[data-remove-date]');
    if (!button) return;
    dates.delete(button.dataset.removeDate);
    draw();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    const start = form.elements.start.value;
    const end = form.elements.end.value;
    const rest = Number(form.elements.breakMinutes.value);
    const note = form.elements.note.value.trim();
    const span = validTime(start) && validTime(end) ? spanMinutes(start, end) : 0;
    if (
      !dates.size ||
      !validTime(start) ||
      !validTime(end) ||
      span <= 0 ||
      !Number.isInteger(rest) ||
      rest < 0 ||
      rest >= span ||
      note.length > 500
    ) {
      error.textContent =
        'Choose one or more dates, valid times, and a whole-minute break shorter than the shift.';
      error.hidden = false;
      return;
    }
    const shifts = [...dates]
      .sort()
      .map((date) => ({
        id: uid(),
        date,
        start,
        end,
        breakMinutes: rest,
        status: 'Planned',
        note,
        taskId: null,
      }));
    try {
      update((state) => {
        if (
          state.shifts.length + shifts.length > 10000 ||
          state.tasks.length + shifts.length > 10000
        )
          throw new Error('This workspace has reached its shift or task limit.');
        for (const shift of shifts)
          if (
            state.shifts.some(
              (item) =>
                item.date === shift.date && item.start === shift.start && item.end === shift.end,
            )
          )
            throw new Error(`A shift already exists on ${shift.date} at these times.`);
        for (const shift of shifts) {
          state.shifts.push(shift);
          ensureWorkTask(state, shift);
        }
      });
      toast(`${shifts.length} shift${shifts.length === 1 ? '' : 's'} added with Work tasks.`);
      closeModal();
    } catch (problem) {
      error.textContent = problem?.message || 'Could not save these shifts.';
      error.hidden = false;
    }
  };
}
