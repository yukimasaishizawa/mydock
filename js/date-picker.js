import { escapeHTML, icon } from './ui.js';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function todayKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function validDate(value) {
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
}

function dateLabel(value, options = {}) {
  if (!validDate(value)) return '';
  return new Date(`${value}T12:00:00`).toLocaleDateString('en-US', options);
}

export function datePickerField({ label, name, value = '', optional = false }) {
  const initial = validDate(value) ? value : todayKey();
  const optionalLabel = optional ? ' <span class="muted">(optional)</span>' : '';
  const clearButton = optional
    ? '<button type="button" class="btn small ghost" data-date-clear>Clear date</button>'
    : '';

  return `<div class="field date-picker-field full" data-date-picker data-optional="${optional}">
    <span class="date-picker-label">${label}${optionalLabel}</span>
    <input type="hidden" name="${name}" value="${initial}" data-date-value>
    <div class="bulk-calendar-picker">
      <div class="bulk-calendar-heading">
        <button type="button" class="icon-btn" data-date-prev aria-label="Previous month">${icon('back', 16)}</button>
        <strong data-date-month></strong>
        <button type="button" class="icon-btn" data-date-next aria-label="Next month">${icon('arrow', 16)}</button>
      </div>
      <div class="bulk-calendar-weekdays" aria-hidden="true">${WEEKDAYS.map((day) => `<span>${day}</span>`).join('')}</div>
      <div class="bulk-calendar-grid" data-date-grid role="group" aria-label="Choose a date"></div>
    </div>
    <div class="date-picker-footer">
      <span class="muted" data-date-selected aria-live="polite"></span>
      ${clearButton}
    </div>
  </div>`;
}

export function mountDatePicker(container) {
  if (!container) return null;
  const valueInput = container.querySelector('[data-date-value]');
  const monthHeading = container.querySelector('[data-date-month]');
  const grid = container.querySelector('[data-date-grid]');
  const selectedLabel = container.querySelector('[data-date-selected]');
  const clearButton = container.querySelector('[data-date-clear]');
  let selected = validDate(valueInput.value) ? valueInput.value : todayKey();
  let month = selected.slice(0, 7);

  const draw = () => {
    const [year, monthNumber] = month.split('-').map(Number);
    const firstDay = new Date(year, monthNumber - 1, 1, 12);
    const dayCount = new Date(year, monthNumber, 0, 12).getDate();
    const leadingBlanks = (firstDay.getDay() + 6) % 7;
    const cells = Array.from(
      { length: leadingBlanks },
      () => '<span class="bulk-calendar-empty" aria-hidden="true"></span>',
    );

    for (let day = 1; day <= dayCount; day++) {
      const date = `${month}-${String(day).padStart(2, '0')}`;
      const isSelected = date === selected;
      cells.push(
        `<button type="button" class="bulk-calendar-day${isSelected ? ' selected' : ''}" data-date-day="${date}" aria-label="${isSelected ? 'Selected' : 'Select'} ${escapeHTML(dateLabel(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }))}" aria-pressed="${isSelected}">${day}</button>`,
      );
    }

    const trailingBlanks = (7 - ((leadingBlanks + dayCount) % 7)) % 7;
    for (let index = 0; index < trailingBlanks; index++)
      cells.push('<span class="bulk-calendar-empty" aria-hidden="true"></span>');

    monthHeading.textContent = dateLabel(`${month}-01`, { month: 'long', year: 'numeric' });
    grid.innerHTML = cells.join('');
    container.querySelector('[data-date-prev]').disabled = month <= '1900-01';
    container.querySelector('[data-date-next]').disabled = month >= '9999-12';
    selectedLabel.textContent = selected
      ? `Selected: ${dateLabel(selected, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}`
      : 'No date selected';
    if (clearButton) clearButton.hidden = !selected;
  };

  const setValue = (value) => {
    selected = validDate(value) ? value : '';
    if (selected) month = selected.slice(0, 7);
    valueInput.value = selected;
    draw();
  };

  const moveMonth = (direction) => {
    const [year, monthNumber] = month.split('-').map(Number);
    const next = new Date(year, monthNumber - 1 + direction, 1, 12);
    if (next.getFullYear() < 1900 || next.getFullYear() > 9999) return;
    month = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
    draw();
  };

  container.querySelector('[data-date-prev]').addEventListener('click', () => moveMonth(-1));
  container.querySelector('[data-date-next]').addEventListener('click', () => moveMonth(1));
  grid.addEventListener('click', (event) => {
    const button = event.target.closest('[data-date-day]');
    if (button) setValue(button.dataset.dateDay);
  });
  clearButton?.addEventListener('click', () => setValue(''));

  draw();
  return {
    setValue,
    getValue: () => selected,
  };
}
