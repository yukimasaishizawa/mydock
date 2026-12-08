import { getState, update, uid, dateKey, elapsed, formatDuration } from './storage.js';
import { icon, escapeHTML, toast, modal, closeModal, markdown, emptyState } from './ui.js';
import { datePickerField, mountDatePicker, todayKey } from './date-picker.js';

const TAGS = ['Work', 'Study', 'Hobby'];
const filters = { tag: 'All', query: '', completedOpen: false };
const viewBindings = new WeakMap();
let activeDetail = null;
let newTaskDatePicker = null;
const esc = (value) => escapeHTML(String(value ?? ''));
const findTask = (id) => getState().tasks.find((task) => task.id === id);

function localDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date
    : null;
}

function dayDistance(value) {
  const date = localDate(value);
  if (!date) return null;
  const today = new Date();
  return Math.round(
    (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) -
      Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) /
      86400000,
  );
}

function isTrashed(task, today = dateKey()) {
  return Boolean(task.trashedAt) ||
    (task.status === 'Completed' && task.completedAt && dateKey(new Date(task.completedAt)) < today);
}

function trashDaysRemaining(task, now = Date.now()) {
  if (!task.trashedAt) return null;
  return Math.max(0, Math.ceil((task.trashedAt + 15 * 86400000 - now) / 86400000));
}

function dueLabel(task) {
  const date = localDate(task.due);
  const days = dayDistance(task.due);
  if (!date || days === null) return 'No due date';
  const display = date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined,
  });
  if (days < 0) return `${display} · ${Math.abs(days)} ${days === -1 ? 'day' : 'days'} overdue`;
  if (days === 0) return `${display} · Due today`;
  if (days === 1) return `${display} · Tomorrow`;
  return `${display} · ${days} days left`;
}

function timestamp(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Unknown time';
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

function timeHTML(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? `<time datetime="${date.toISOString()}">${esc(timestamp(value))}</time>`
    : 'Unknown time';
}

function history(task, action, at = Date.now()) {
  if (!Array.isArray(task.history)) task.history = [];
  task.history.push({ action, at });
}

function changeTask(id, mutator) {
  let found = false;
  try {
    update((state) => {
      const task = state.tasks.find((item) => item.id === id);
      if (!task) return;
      found = true;
      mutator(task, state);
    });
  } catch (error) {
    toast('Your change could not be saved. Please try again.');
    return false;
  }
  if (!found) toast('This task is no longer available.');
  return found;
}

/** Timestamp-based timers continue across navigation, reloads, and closed tabs. */
export function toggleTimer(id) {
  const task = findTask(id);
  if (!task) {
    toast('This task is no longer available.');
    return false;
  }
  if (task.status === 'Completed') {
    toast('Reopen this task before starting its timer.');
    return false;
  }
  const now = Date.now();
  const saved = changeTask(id, (current) => {
    if (current.status === 'Completed') return;
    if (current.startedAt !== null && current.startedAt !== undefined) {
      current.elapsedMs = elapsed(current);
      current.startedAt = null;
      current.status = 'Paused';
      history(current, 'Timer paused', now);
    } else {
      const resumed = current.status === 'Paused' || current.elapsedMs > 0;
      current.elapsedMs = Math.max(0, Number(current.elapsedMs) || 0);
      current.startedAt = now;
      current.status = 'In progress';
      history(current, resumed ? 'Timer resumed' : 'Timer started', now);
    }
  });
  if (saved) refreshActiveDetail(id);
  return saved;
}

export function completeTask(id) {
  const task = findTask(id);
  if (!task) {
    toast('This task is no longer available.');
    return false;
  }
  if (task.status === 'Completed') return true;
  const now = Date.now();
  const saved = changeTask(id, (current, state) => {
    if (current.status === 'Completed') return;
    current.elapsedMs = elapsed(current);
    current.startedAt = null;
    current.status = 'Completed';
    current.completedAt = now;
    history(current, 'Task completed', now);
    if (state.focusId === id) state.focusId = null;
  });
  if (saved) {
    refreshActiveDetail(id);
    toast('Task completed. A small win, well earned.');
  }
  return saved;
}

function restoreTask(id) {
  const task = findTask(id);
  if (!task || !isTrashed(task)) return false;
  const saved = changeTask(id, (current) => {
    delete current.trashedAt;
    current.status = current.elapsedMs > 0 ? 'Paused' : 'Not started';
    current.startedAt = null;
    current.completedAt = null;
    history(current, 'Restored from Trash');
  });
  if (saved) toast('Task restored from Trash.');
  return saved;
}

function pinTask(id) {
  const task = findTask(id);
  if (!task || task.status === 'Completed') {
    toast('Choose an active task for your focus.');
    return false;
  }
  let pinned = false;
  const saved = changeTask(id, (current, state) => {
    state.pinnedIds ||= state.focusId ? [state.focusId] : [];
    pinned = !state.pinnedIds.includes(id);
    state.pinnedIds = pinned
      ? [...state.pinnedIds, id]
      : state.pinnedIds.filter((item) => item !== id);
    state.focusId = state.pinnedIds[0] || null;
    history(current, pinned ? 'Pinned as today’s focus' : 'Unpinned from today’s focus');
  });
  if (saved) {
    refreshActiveDetail(id);
    toast(pinned ? 'Pinned as today’s focus.' : 'Focus unpinned.');
  }
  return saved;
}

/** Dashboard can reuse the same safe, semantic tiles and delegate their data-action controls. */
export function taskTile(task, compact = false) {
  const id = esc(task.id);
  const tag = TAGS.includes(task.tag) ? task.tag : 'Work';
  const completed = task.status === 'Completed';
  const trashed = isTrashed(task);
  const daysRemaining = trashed ? trashDaysRemaining(task) ?? 15 : null;
  const running = !completed && task.startedAt !== null && task.startedAt !== undefined;
  const state = getState();
  const pinned =
    (state.pinnedIds || (state.focusId ? [state.focusId] : [])).includes(task.id) && !completed;
  const overdue = !completed && dayDistance(task.due) < 0;
  const timerLabel = running
    ? 'Pause timer'
    : task.status === 'Paused' || task.elapsedMs > 0
      ? 'Resume timer'
      : 'Start timer';
  return `<article class="task-tile ${tag.toLowerCase()}${compact ? ' compact' : ''}${completed ? ' completed' : ''}${pinned ? ' pinned' : ''}" data-task-id="${id}">
    <div class="task-main">
      <div class="row gap">
        <span class="task-tag tag ${tag.toLowerCase()}">${esc(tag)}</span>
        ${pinned ? `<span class="badge">${icon('pin', 12)} Focus</span>` : ''}
        ${overdue ? '<span class="badge overdue">Overdue</span>' : ''}
        ${trashed ? `<span class="badge trash-expiry">Trash · deletes in ${daysRemaining} ${daysRemaining === 1 ? 'day' : 'days'}</span>` : ''}
      </div>
      <h3 class="task-title"><button type="button" class="task-open" data-action="open-task" data-open-task="${id}" data-task-id="${id}">${esc(task.title)}</button></h3>
      <div class="task-meta"><span>${icon('calendar', 14)} ${completed && task.completedAt ? `Completed ${esc(timestamp(task.completedAt))}` : esc(dueLabel(task))}</span><span class="task-status">${esc(task.status)}</span></div>
    </div>
    <div class="task-actions">
      <span class="task-timer" data-elapsed="${id}" aria-label="Time spent">${esc(formatDuration(elapsed(task)))}</span>
      ${trashed
        ? `<button class="btn small" type="button" data-action="restore-task" data-task-id="${id}">${icon('back', 15)} Restore</button>`
        : !completed
          ? `<button class="icon-btn${pinned ? ' active' : ''}" type="button" data-action="pin-task" data-pin-task="${id}" data-task-id="${id}" aria-pressed="${pinned}" aria-label="${pinned ? 'Unpin focus' : 'Pin as focus'}: ${esc(task.title)}" title="${pinned ? 'Unpin focus' : 'Pin as focus'}">${icon('pin', 17)}</button>
      <button class="icon-btn" type="button" data-action="toggle-timer" data-timer="${id}" data-task-id="${id}" aria-label="${timerLabel}: ${esc(task.title)}" title="${timerLabel}">${icon(running ? 'pause' : 'play', 18)}</button>
      <button class="icon-btn" type="button" data-action="complete-task" data-complete-task="${id}" data-task-id="${id}" aria-label="Complete task: ${esc(task.title)}" title="Complete task">${icon('check', 18)}</button>`
          : `<span class="badge">${icon('check', 14)} Done</span>`}
    </div>
  </article>`;
}

function matchingTasks() {
  const query = filters.query.trim().toLocaleLowerCase();
  const today = dateKey();
  return getState().tasks.filter((task) => {
    const trashed = isTrashed(task, today);
    if (filters.tag === 'Trash' ? !trashed : trashed) return false;
    if (filters.tag !== 'All' && filters.tag !== 'Trash' && task.tag !== filters.tag) return false;
    if (!query) return true;
    return [task.title, task.tag, task.notes, ...(task.logs || []).map((log) => log.text)].some(
      (value) =>
        String(value || '')
          .toLocaleLowerCase()
          .includes(query),
    );
  });
}

function groupHTML(title, tasks, subtitle = '') {
  if (!tasks.length) return '';
  return `<section class="task-group"><div class="section-title row between"><h2>${esc(title)} <span class="muted">${tasks.length}</span></h2>${subtitle ? `<span class="muted">${esc(subtitle)}</span>` : ''}</div><div class="task-list">${tasks.map((task) => taskTile(task)).join('')}</div></section>`;
}

function refreshView(root) {
  if (!root || !root.isConnected) return;
  const tasks = matchingTasks();
  const trashView = filters.tag === 'Trash';
  const todayKey = dateKey();
  const active = trashView ? [] : tasks.filter((task) => task.status !== 'Completed');
  const completed = (trashView ? [] : tasks)
    .filter(
      (task) =>
        task.status === 'Completed' &&
        task.completedAt &&
        dateKey(new Date(task.completedAt)) === todayKey &&
        !isTrashed(task, todayKey),
    )
    .sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
  const byDue = (a, b) =>
    String(a.due || '').localeCompare(String(b.due || '')) ||
    String(a.title).localeCompare(String(b.title));
  active.sort(byDue);
  const noDue = active.filter((task) => dayDistance(task.due) === null);
  // Keep undated tasks at the end of Today instead of moving them to a separate bottom group.
  const dueToday = active
    .filter((task) => dayDistance(task.due) !== null && dayDistance(task.due) <= 0)
    .concat(noDue);
  const tomorrow = active.filter((task) => dayDistance(task.due) === 1);
  const upcoming = active.filter((task) => dayDistance(task.due) > 1);
  const upcomingDates = [...new Set(upcoming.map((task) => task.due))];
  const state = getState();
  const pinned = active
    .filter((task) => (state.pinnedIds || (state.focusId ? [state.focusId] : [])).includes(task.id))
    .sort(byDue);
  const completeHTML = trashView
    ? ''
    : `<details class="completed-accordion card" data-completed${filters.completedOpen ? ' open' : ''}><summary class="row between"><span>${icon('check', 18)} Completed <span class="badge">${completed.length}</span></span><span class="muted">${icon('chevron', 16)}</span></summary><div class="completed-content"><p class="muted">Only tasks completed today stay here. Earlier completions move to Trash and are permanently removed 15 days later.</p>${completed.length ? `<div class="task-list">${completed.map((task) => taskTile(task)).join('')}</div>` : '<p class="muted">No tasks completed today match this view.</p>'}</div></details>`;
  let groups = '';
  if (trashView) {
    groups = groupHTML('Trash', tasks, 'Permanently removed 15 days after moving here');
  } else {
    groups = groupHTML('Pinned', pinned, 'Your pinned tasks');
    groups += groupHTML(
      'Today',
      dueToday,
      dueToday.some((task) => dayDistance(task.due) < 0)
        ? 'Includes overdue tasks'
        : 'One small win at a time',
    );
    groups += groupHTML('Tomorrow', tomorrow);
    if (upcoming.length) {
      groups += `<section class="task-group"><div class="section-title"><h2>Upcoming <span class="muted">${upcoming.length}</span></h2></div>${upcomingDates
        .map(
          (due) =>
            `<div class="task-date-group"><h3 class="muted">${esc(localDate(due).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }))}</h3><div class="task-list">${upcoming
              .filter((task) => task.due === due)
              .map((task) => taskTile(task))
              .join('')}</div></div>`,
        )
        .join('')}</section>`;
    }
  }
  if (!tasks.length)
    groups = emptyState(
      'tasks',
      filters.tag === 'Trash' && !filters.query
        ? 'Trash is empty'
        : filters.query || filters.tag !== 'All'
          ? 'No matching tasks'
          : 'Make room for focus',
      filters.tag === 'Trash' && !filters.query
        ? 'Completed tasks from earlier days appear here. Trash items are deleted after 15 days.'
        : filters.query || filters.tag !== 'All'
          ? 'Try another search or clear your filters.'
          : 'Add a task and pick your next small win.',
      `<button type="button" class="btn primary" data-action="${filters.query || filters.tag !== 'All' ? 'clear-filters' : 'show-new'}">${filters.query || filters.tag !== 'All' ? 'Clear filters' : 'Add your first task'}</button>`,
    );
  else if (!trashView && !active.length)
    groups = emptyState(
      'check',
      'Nothing active in this view',
      'Your completed tasks are safely tucked away above.',
    );
  root.querySelector('[data-task-groups]').innerHTML = completeHTML + groups;
  root.querySelector('[data-result-count]').textContent =
    trashView
      ? `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} in Trash`
      : `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} · ${active.length} active`;
  root.querySelectorAll('[data-tag-filter]').forEach((button) => {
    const selected = button.dataset.tagFilter === filters.tag;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
}

function showNewTask(root, show = true) {
  const form = root.querySelector('[data-new-task]');
  form.hidden = !show;
  root.querySelector('[data-action="show-new"]').setAttribute('aria-expanded', String(show));
  if (show) form.elements.title.focus();
}

/** Repeated state renders replace only task groups, never live form inputs or the modal. */
export function renderTasks(container) {
  let root = container.querySelector('[data-tasks-view]');
  if (!root) {
    container.innerHTML = `<section data-tasks-view>
      <div class="page-head row between"><div><p class="eyebrow">A LITTLE STRUCTURE, A LITTLE SPACE</p><h1>Tasks</h1><p class="muted">Pick your next small win.</p></div><button type="button" class="btn primary" data-action="show-new" aria-expanded="false" aria-controls="new-task-form">${icon('plus', 18)} New task</button></div>
      <form class="card form-grid" id="new-task-form" data-new-task hidden>
        <div class="field full"><label for="new-task-title">Task name</label><input id="new-task-title" name="title" required maxlength="200" placeholder="What would you like to work on?" autocomplete="off"></div>
        <div class="field"><label for="new-task-tag">Tag</label><select id="new-task-tag" name="tag">${TAGS.map((tag) => `<option>${tag}</option>`).join('')}</select></div>
        ${datePickerField({ label: 'Deadline', name: 'due', optional: true })}
        <div class="row gap full"><button type="submit" class="btn primary">${icon('plus', 16)} Add task</button><button type="button" class="btn ghost" data-action="hide-new">Cancel</button></div>
      </form>
      <div class="file-toolbar task-toolbar row between"><div class="segmented" role="group" aria-label="Filter tasks by tag">${['All', ...TAGS, 'Trash'].map((tag) => `<button type="button" data-tag-filter="${tag}" aria-pressed="${filters.tag === tag}" class="${filters.tag === tag ? 'active' : ''}">${tag}</button>`).join('')}</div><div class="field task-search"><label for="task-search" class="muted">Search tasks</label><input type="search" id="task-search" data-task-search value="${esc(filters.query)}" placeholder="Search tasks, notes, or logs…" autocomplete="off"></div></div>
      <p class="muted" data-result-count role="status"></p><div data-task-groups></div>
    </section>`;
    root = container.querySelector('[data-tasks-view]');
  }
  if (!viewBindings.has(root)) {
    newTaskDatePicker = mountDatePicker(root.querySelector('[data-new-task] [data-date-picker]'));
    const click = (event) => {
      const filter = event.target.closest('[data-tag-filter]');
      if (filter && root.contains(filter)) {
        filters.tag = filter.dataset.tagFilter;
        refreshView(root);
        return;
      }
      const button = event.target.closest('[data-action]');
      if (button && root.contains(button)) {
        const action = button.dataset.action;
        const id = button.dataset.taskId;
        if (action === 'show-new') showNewTask(root, true);
        else if (action === 'hide-new') showNewTask(root, false);
        else if (action === 'clear-filters') {
          filters.tag = 'All';
          filters.query = '';
          root.querySelector('[data-task-search]').value = '';
          refreshView(root);
        } else if (action === 'open-task') openTask(id);
        else if (action === 'restore-task') {
          restoreTask(id);
          refreshView(root);
        } else if (action === 'toggle-timer') {
          toggleTimer(id);
          refreshView(root);
        } else if (action === 'complete-task') {
          completeTask(id);
          refreshView(root);
        } else if (action === 'pin-task') {
          pinTask(id);
          refreshView(root);
        }
        return;
      }
      const tile = event.target.closest('.task-tile[data-task-id]');
      if (
        tile &&
        root.contains(tile) &&
        !event.target.closest('a, input, select, textarea') &&
        !window.getSelection()?.toString()
      )
        openTask(tile.dataset.taskId);
    };
    const search = (event) => {
      if (event.target.matches('[data-task-search]') && !event.isComposing) {
        filters.query = event.target.value;
        refreshView(root);
      }
    };
    root.addEventListener('click', click);
    root.addEventListener('input', search);
    root.addEventListener('compositionend', search);
    root.addEventListener(
      'toggle',
      (event) => {
        if (event.target.matches('[data-completed]') && root.contains(event.target))
          filters.completedOpen = event.target.open;
      },
      true,
    );
    root.addEventListener('submit', (event) => {
      const form = event.target;
      if (!form.matches('[data-new-task]')) return;
      event.preventDefault();
      if (!form.reportValidity()) return;
      const title = form.elements.title.value.trim();
      const tag = form.elements.tag.value;
      const due = form.elements.due.value;
      if (!title) {
        form.elements.title.setCustomValidity('Enter a task name.');
        form.elements.title.reportValidity();
        return;
      }
      if (!TAGS.includes(tag) || (due && !localDate(due))) {
        toast('Please choose a valid tag and due date.');
        return;
      }
      const now = Date.now();
      try {
        update((state) =>
          state.tasks.push({
            id: uid(),
            title,
            tag,
            due,
            status: 'Not started',
            elapsedMs: 0,
            startedAt: null,
            completedAt: null,
            notes: '',
            logs: [],
            history: [{ action: 'Task created', at: now }],
          }),
        );
      } catch (error) {
        toast('Your task could not be saved. Please try again.');
        return;
      }
      form.reset();
      newTaskDatePicker?.setValue(todayKey());
      showNewTask(root, false);
      refreshView(root);
      toast('Task added. Make room for focus.');
    });
    root.addEventListener('input', (event) => {
      if (event.target.name === 'title') event.target.setCustomValidity('');
    });
    viewBindings.set(root, true);
  }
  refreshView(root);
}

function detailControls(task) {
  const id = esc(task.id);
  const completed = task.status === 'Completed';
  const running = !completed && task.startedAt !== null && task.startedAt !== undefined;
  const state = getState();
  const pinned =
    (state.pinnedIds || (state.focusId ? [state.focusId] : [])).includes(task.id) && !completed;
  const timerLabel = running
    ? 'Pause'
    : task.status === 'Paused' || task.elapsedMs > 0
      ? 'Resume'
      : 'Start';
  return `<div class="row between"><div><span class="badge">${esc(task.status)}</span><p class="metric-number" data-elapsed="${id}" aria-label="Time spent">${esc(formatDuration(elapsed(task)))}</p></div><span class="tag ${esc((TAGS.includes(task.tag) ? task.tag : 'Work').toLowerCase())}">${esc(task.tag)}</span></div>
    <div class="row gap task-detail-actions">${completed ? `<button class="btn" type="button" data-detail-action="reopen">${icon('back', 17)} Reopen task</button><span class="muted">Completed ${esc(timestamp(task.completedAt))}</span>` : `<button type="button" class="btn primary" data-detail-action="timer">${icon(running ? 'pause' : 'play', 17)} ${timerLabel}</button><button type="button" class="btn" data-detail-action="complete">${icon('check', 17)} Complete</button><button type="button" class="btn${pinned ? ' active' : ' ghost'}" data-detail-action="pin" aria-pressed="${pinned}">${icon('pin', 17)} ${pinned ? 'Unpin focus' : 'Pin as focus'}</button>`}</div>`;
}

function logsHTML(task) {
  const logs = [...(task.logs || [])].sort((a, b) => b.at - a.at);
  return logs.length
    ? logs
        .map(
          (log) =>
            `<article class="log-item"><div class="row between"><span class="muted">${timeHTML(log.at)}</span><button type="button" class="icon-btn" data-detail-action="delete-log" data-log-id="${esc(log.id)}" title="Delete log entry" aria-label="Delete log entry from ${esc(timestamp(log.at))}">${icon('trash', 14)}</button></div><p class="log-text">${esc(log.text).replace(/\n/g, '<br>')}</p></article>`,
        )
        .join('')
    : '<p class="muted">No log entries yet. Capture a quick update as you go.</p>';
}

function historyHTML(task) {
  return (task.history || []).length
    ? [...task.history]
        .reverse()
        .map(
          (item) =>
            `<div class="log-item"><span>${esc(item.action)}</span><div class="muted">${timeHTML(item.at)}</div></div>`,
        )
        .join('')
    : '<p class="muted">Your task activity will appear here.</p>';
}

function noteStatus(detail, task, applied = false) {
  const input = detail.root.querySelector('[data-note-input]');
  const dirty = input.value !== (task.notes || '');
  const status = detail.root.querySelector('[data-note-status]');
  status.textContent = dirty
    ? 'Unsaved changes · Apply to save your notes to Firebase.'
    : applied
      ? 'Notes saved to Firebase.'
      : 'Notes are up to date.';
  detail.root.querySelector('[data-detail-action="apply-notes"]').disabled = !dirty;
}

function refreshActiveDetail(id) {
  const detail = activeDetail;
  if (!detail || detail.id !== id) return;
  if (!detail.root.isConnected) {
    detail.abort.abort();
    activeDetail = null;
    return;
  }
  const task = findTask(id);
  if (!task) return;
  detail.root.querySelector('[data-detail-title]').textContent = task.title;
  detail.root.querySelector('[data-detail-due]').textContent = dueLabel(task);
  detail.root.querySelector('[data-detail-controls]').innerHTML = detailControls(task);
  detail.root.querySelector('[data-detail-logs]').innerHTML = logsHTML(task);
  detail.root.querySelector('[data-detail-history]').innerHTML = historyHTML(task);
  noteStatus(detail, task);
}

function switchNotes(detail, preview) {
  detail.preview = preview;
  const editor = detail.root.querySelector('[data-note-input]');
  const output = detail.root.querySelector('[data-note-preview]');
  editor.hidden = preview;
  output.hidden = !preview;
  if (preview)
    output.innerHTML = editor.value.trim()
      ? markdown(editor.value)
      : '<p class="muted">Nothing to preview yet. Add a note in Edit.</p>';
  detail.root.querySelectorAll('[data-note-mode]').forEach((button) => {
    const selected = (button.dataset.noteMode === 'preview') === preview;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
  });
}

/** The modal is intentionally not subscribed to global rerenders: live drafts and inputs remain intact. */
export function openTask(id) {
  const task = findTask(id);
  if (!task) {
    toast('This task is no longer available.');
    return;
  }
  if (activeDetail) activeDetail.abort.abort();
  const notes = task.notes || '';
  const suffix = esc(uid());
  const content = modal(
    'Task details',
    `<div class="task-detail" data-task-detail>
    <div class="card-head"><p class="eyebrow">YOUR NEXT SMALL WIN</p><h2 data-detail-title>${esc(task.title)}</h2><p class="muted" data-detail-due>${esc(dueLabel(task))}</p></div>
    <section class="card" data-detail-controls aria-label="Task timer and status">${detailControls(task)}</section>
    <form class="form-grid" data-edit-task><div class="field full"><label for="detail-title-${suffix}">Task name</label><input id="detail-title-${suffix}" name="title" required maxlength="200" value="${esc(task.title)}" autocomplete="off"></div><div class="field"><label for="detail-tag-${suffix}">Tag</label><select id="detail-tag-${suffix}" name="tag">${TAGS.map((tag) => `<option${task.tag === tag ? ' selected' : ''}>${tag}</option>`).join('')}</select></div>${datePickerField({ label: 'Deadline', name: 'due', value: task.due || todayKey(), optional: true })}<div class="full row gap"><button type="submit" class="btn small">${icon('check', 16)} Save details</button><span class="muted" data-details-status role="status"></span></div></form>
    <div class="divider"></div><div class="detail-grid">
      <section aria-labelledby="notes-heading-${suffix}"><div class="section-title row between"><h3 id="notes-heading-${suffix}">Notes</h3><div class="segmented" role="tablist" aria-label="Note mode"><button type="button" class="active" role="tab" id="note-edit-tab-${suffix}" aria-selected="true" aria-controls="note-editor-${suffix}" data-note-mode="edit">${icon('edit', 15)} Edit</button><button type="button" role="tab" id="note-preview-tab-${suffix}" aria-selected="false" aria-controls="note-preview-${suffix}" tabindex="-1" data-note-mode="preview">${icon('eye', 15)} Preview</button></div></div>
      <label class="muted" for="note-editor-${suffix}">Markdown notes · headings, lists, links, and code</label><textarea class="note-input" id="note-editor-${suffix}" data-note-input rows="13" aria-labelledby="notes-heading-${suffix}" placeholder="A little context, a plan, or a useful link…">${esc(notes)}</textarea><div class="markdown note-preview" id="note-preview-${suffix}" data-note-preview role="tabpanel" aria-labelledby="note-preview-tab-${suffix}" hidden></div><div class="row between gap"><span class="muted" data-note-status role="status"></span><button class="btn primary small" type="button" data-detail-action="apply-notes">${icon('check', 16)} Apply</button></div></section>
      <section aria-labelledby="log-heading-${suffix}"><div class="section-title"><h3 id="log-heading-${suffix}">Task log</h3></div><form data-log-form><div class="field"><label for="log-input-${suffix}">Add a timestamped update</label><textarea id="log-input-${suffix}" name="text" rows="3" required placeholder="What changed? What’s next?"></textarea></div><button type="submit" class="btn small">${icon('plus', 16)} Add log</button></form><div data-detail-logs>${logsHTML(task)}</div></section>
    </div><div class="divider"></div><details class="task-history"><summary class="section-title">${icon('clock', 17)} Activity history <span class="muted">Start, pause, completion, and edits</span></summary><div data-detail-history>${historyHTML(task)}</div></details>
    <div class="divider"></div><div class="row between"><span class="muted">Stored in your Firebase workspace.</span><button type="button" class="btn danger small" data-detail-action="ask-delete">${icon('trash', 16)} Delete task</button></div><div class="card" data-delete-confirm hidden role="alert"><p>Delete this task permanently? Its timer, notes, logs, and history will be removed from Firebase.</p><div class="row gap"><button type="button" class="btn danger" data-detail-action="confirm-delete">Delete permanently</button><button type="button" class="btn ghost" data-detail-action="cancel-delete">Keep task</button></div></div>
  </div>`,
    { wide: true },
  );
  const root = content.querySelector('[data-task-detail]') || content;
  const detail = {
    id,
    root,
    abort: new AbortController(),
    preview: false,
  };
  activeDetail = detail;
  mountDatePicker(root.querySelector('[data-edit-task] [data-date-picker]'));
  const options = { signal: detail.abort.signal };
  noteStatus(detail, task);

  root.addEventListener(
    'input',
    (event) => {
      if (event.target.matches('[data-note-input]')) {
        const current = findTask(id);
        if (current) noteStatus(detail, current);
      }
      if (event.target.name === 'title' || event.target.name === 'text')
        event.target.setCustomValidity('');
      if (event.target.closest('[data-edit-task]'))
        root.querySelector('[data-details-status]').textContent = 'Unsaved changes';
    },
    options,
  );

  root.addEventListener(
    'keydown',
    (event) => {
      const tab = event.target.closest('[data-note-mode]');
      if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const preview =
        event.key === 'End'
          ? true
          : event.key === 'Home'
            ? false
            : tab.dataset.noteMode !== 'preview';
      switchNotes(detail, preview);
      root.querySelector(`[data-note-mode="${preview ? 'preview' : 'edit'}"]`).focus();
    },
    options,
  );

  root.addEventListener(
    'click',
    (event) => {
      const tab = event.target.closest('[data-note-mode]');
      if (tab && root.contains(tab)) {
        switchNotes(detail, tab.dataset.noteMode === 'preview');
        return;
      }
      const button = event.target.closest('[data-detail-action]');
      if (!button || !root.contains(button)) return;
      const action = button.dataset.detailAction;
      if (action === 'timer') toggleTimer(id);
      else if (action === 'complete') completeTask(id);
      else if (action === 'pin') pinTask(id);
      else if (action === 'reopen') {
        if (
          changeTask(id, (current) => {
            delete current.trashedAt;
            current.status = current.elapsedMs > 0 ? 'Paused' : 'Not started';
            current.startedAt = null;
            current.completedAt = null;
            history(current, 'Task reopened');
          })
        ) {
          refreshActiveDetail(id);
          toast('Task reopened.');
        }
      } else if (action === 'apply-notes') {
        const value = root.querySelector('[data-note-input]').value;
        if (
          changeTask(id, (current) => {
            current.notes = value;
            history(current, 'Notes applied');
          })
        ) {
          refreshActiveDetail(id);
          noteStatus(detail, findTask(id), true);
          if (detail.preview) switchNotes(detail, true);
          toast('Notes applied.');
        }
      } else if (action === 'delete-log') {
        if (
          changeTask(id, (current) => {
            current.logs = (current.logs || []).filter((log) => log.id !== button.dataset.logId);
            history(current, 'Log entry deleted');
          })
        )
          refreshActiveDetail(id);
      } else if (action === 'ask-delete') {
        root.querySelector('[data-delete-confirm]').hidden = false;
        root.querySelector('[data-detail-action="cancel-delete"]').focus();
      } else if (action === 'cancel-delete') {
        root.querySelector('[data-delete-confirm]').hidden = true;
        root.querySelector('[data-detail-action="ask-delete"]').focus();
      } else if (action === 'confirm-delete') {
        try {
          update((state) => {
            state.tasks = state.tasks.filter((current) => current.id !== id);
            state.pinnedIds = (state.pinnedIds || []).filter((item) => item !== id);
            state.focusId = state.pinnedIds[0] || null;
          });
        } catch (error) {
          toast('The task could not be deleted. Please try again.');
          return;
        }
        detail.abort.abort();
        activeDetail = null;
        closeModal();
        toast('Task deleted from Firebase.');
      }
    },
    options,
  );

  root.addEventListener(
    'submit',
    (event) => {
      event.preventDefault();
      const form = event.target;
      if (!form.reportValidity()) return;
      if (form.matches('[data-edit-task]')) {
        const title = form.elements.title.value.trim();
        const due = form.elements.due.value;
        const tag = form.elements.tag.value;
        if (!title) {
          form.elements.title.setCustomValidity('Enter a task name.');
          form.elements.title.reportValidity();
          return;
        }
        if (!TAGS.includes(tag) || (due && !localDate(due))) {
          toast('Please choose a valid tag and due date.');
          return;
        }
        if (
          changeTask(id, (current) => {
            const changed = current.title !== title || current.due !== due || current.tag !== tag;
            current.title = title;
            current.due = due;
            current.tag = tag;
            if (changed) history(current, 'Task details updated');
          })
        ) {
          refreshActiveDetail(id);
          root.querySelector('[data-details-status]').textContent = 'Details saved';
          toast('Task details saved.');
        }
      } else if (form.matches('[data-log-form]')) {
        const text = form.elements.text.value.trim();
        if (!text) {
          form.elements.text.setCustomValidity('Enter a log update.');
          form.elements.text.reportValidity();
          return;
        }
        const now = Date.now();
        if (
          changeTask(id, (current) => {
            if (!Array.isArray(current.logs)) current.logs = [];
            current.logs.push({ id: uid(), text, at: now });
            history(current, 'Log entry added', now);
          })
        ) {
          form.reset();
          refreshActiveDetail(id);
          form.elements.text.focus();
          toast('Log entry added.');
        }
      }
    },
    options,
  );
}

/** Explicit completed shortcut from the dashboard. */
export function showCompletedTasks() {
  filters.completedOpen = true;
  filters.tag = 'All';
  filters.query = '';
  window.dispatchEvent(new CustomEvent('dock:navigate', { detail: { tab: 'tasks' } }));
}
