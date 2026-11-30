import { getState, update, uid } from '../../js/storage.js';
import { escapeHTML, toast, modal, closeModal } from '../../js/ui.js';
import { ensureWorkTask, requiredBreakMinutes } from './work_time_logic.js';

const esc = escapeHTML;
const validDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const [y, m, d] = value.split('-').map(Number);
  const x = new Date(y, m - 1, d, 12);
  return y >= 1900 && x.getFullYear() === y && x.getMonth() === m - 1 && x.getDate() === d;
};
const validTime = (value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value || '');
const dayLabel = (value) =>
  new Date(`${value}T12:00:00`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
const spanMinutes = (start, end) => {
  const [sh, sm] = start.split(':').map(Number),
    [eh, em] = end.split(':').map(Number);
  let span = eh * 60 + em - sh * 60 - sm;
  return span < 0 ? span + 1440 : span;
};

export function openBulkShift(defaultDate) {
  const dates = new Set([defaultDate]);
  const content = modal(
    'Add shifts · multiple dates',
    `<form id="bulk-shift-form" class="form-grid" novalidate><div class="field full"><label for="bulk-date">Choose dates</label><div class="row gap"><input id="bulk-date" type="date" min="1900-01-01" max="9999-12-31" value="${esc(defaultDate)}"><button type="button" class="btn" data-add-date>Add date</button></div><div class="bulk-date-list" data-bulk-dates></div></div><label class="field">Start time<input name="start" type="time" value="09:00" required></label><label class="field">Scheduled end<input name="end" type="time" value="17:00" required></label><label class="field">Planned break (minutes)<input name="breakMinutes" type="number" min="0" value="60" step="1" required></label><label class="field">Note (optional)<input name="note" maxlength="500" placeholder="Location or project"></label><p class="muted tool-small full">A Work task will be created for each date. Clock-in starts its timer; clock-out completes it.</p><p id="bulk-shift-error" class="tool-form-error full" role="alert" hidden></p><div class="tool-dialog-actions full"><button type="button" class="btn" data-cancel>Cancel</button><button type="submit" class="btn primary">Add ${dates.size} shift</button></div></form>`,
  );
  const form = content.querySelector('#bulk-shift-form');
  const field = content.querySelector('#bulk-date');
  const list = content.querySelector('[data-bulk-dates]');
  const submit = form.querySelector('[type="submit"]');
  const error = content.querySelector('#bulk-shift-error');
  const breakInput = form.elements.breakMinutes;
  let breakEdited = false;
  breakInput.value = String(
    requiredBreakMinutes(spanMinutes(form.elements.start.value, form.elements.end.value)),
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
  form.elements.start.addEventListener('input', updateDefaultBreak);
  form.elements.end.addEventListener('input', updateDefaultBreak);
  const draw = () => {
    list.innerHTML = [...dates]
      .sort()
      .map(
        (date) =>
          `<button class="bulk-date-chip" type="button" data-remove-date="${esc(date)}">${esc(dayLabel(date))} <span aria-hidden="true">×</span></button>`,
      )
      .join('');
    submit.textContent = `Add ${dates.size} shift${dates.size === 1 ? '' : 's'}`;
  };
  draw();
  content.querySelector('[data-cancel]').onclick = closeModal;
  content.querySelector('[data-add-date]').onclick = () => {
    if (!validDate(field.value)) {
      error.textContent = 'Choose a valid date first.';
      error.hidden = false;
      return;
    }
    dates.add(field.value);
    error.hidden = true;
    draw();
  };
  list.onclick = (event) => {
    const button = event.target.closest('[data-remove-date]');
    if (button) {
      dates.delete(button.dataset.removeDate);
      draw();
    }
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    const start = form.elements.start.value,
      end = form.elements.end.value;
    const rest = Number(form.elements.breakMinutes.value);
    const note = form.elements.note.value.trim();
    const a = start.split(':').map(Number),
      b = end.split(':').map(Number);
    let span = b[0] * 60 + b[1] - a[0] * 60 - a[1];
    if (span < 0) span += 1440;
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
        'Choose at least one date, valid times, and a whole-minute break shorter than the shift.';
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
