/* Local-only work-time domain helpers. No Firebase or remote persistence is configured. */
import { uid, dateKey } from '../../js/storage.js';

export const QUARTER_MINUTES = 15;
export const roundUpQuarter = (minutes) =>
  Math.ceil(Math.max(0, minutes) / QUARTER_MINUTES) * QUARTER_MINUTES;
export function requiredBreakMinutes(grossMinutes) {
  if (grossMinutes > 8 * 60) return 90;
  if (grossMinutes > 6 * 60) return 60;
  return 0;
}
export function overtimeForShift(shift, clockOutAt, breakMinutes = 0) {
  const scheduledEnd = new Date(`${shift.date}T${shift.end}:00`);
  if (shift.end < shift.start) scheduledEnd.setDate(scheduledEnd.getDate() + 1);
  const rawOvertime = Math.max(0, (clockOutAt - scheduledEnd.getTime()) / 60000);
  const grossMinutes = Math.max(0, Math.round((clockOutAt - shift.clockInAt) / 60000));
  const minimumBreak = requiredBreakMinutes(grossMinutes);
  const breakShortfall = Math.max(0, minimumBreak - breakMinutes);
  return {
    scheduledEndAt: scheduledEnd.getTime(),
    rawOvertimeMinutes: Math.ceil(rawOvertime),
    overtimeMinutes: roundUpQuarter(rawOvertime),
    requiredBreakMinutes: minimumBreak,
    breakShortfallMinutes: breakShortfall,
    breakOvertimeMinutes: roundUpQuarter(breakShortfall),
    premiumMinutes: roundUpQuarter(rawOvertime + breakShortfall),
  };
}

export function ensureWorkTask(state, shift, now = Date.now()) {
  let task = shift.taskId && state.tasks.find((item) => item.id === shift.taskId);
  if (!task) task = state.tasks.find((item) => item.workShiftId === shift.id);
  if (!task) {
    task = {
      id: uid(),
      title: `Work · ${shift.date}`,
      tag: 'Work',
      due: shift.date,
      status: 'Not started',
      elapsedMs: 0,
      startedAt: null,
      completedAt: null,
      notes: `Linked to work schedule ${shift.date} · ${shift.start}–${shift.end}.`,
      logs: [],
      history: [{ action: 'Created from work schedule', at: now }],
      workShiftId: shift.id,
    };
    state.tasks.push(task);
  }
  task.workShiftId = shift.id;
  shift.taskId = task.id;
  return task;
}

export function startShift(state, shift, now = Date.now()) {
  const task = ensureWorkTask(state, shift, now);
  if (task.status === 'Completed') {
    task.status = task.elapsedMs > 0 ? 'Paused' : 'Not started';
    task.completedAt = null;
  }
  if (task.status !== 'In progress') {
    task.startedAt = now;
    task.status = 'In progress';
    task.history ||= [];
    task.history.push({ action: 'Started from work clock-in', at: now });
  }
  shift.clockInAt = now;
  shift.clockOutAt = null;
  shift.actualBreakMinutes = null;
  shift.status = 'Planned';
  return task;
}

export function finishShift(state, shift, breakMinutes, now = Date.now()) {
  const task = ensureWorkTask(state, shift, now);
  shift.clockOutAt = now;
  shift.actualBreakMinutes = breakMinutes;
  shift.status = 'Completed';
  shift.overtime = overtimeForShift(shift, now, breakMinutes);
  if (task.status === 'In progress' && task.startedAt) {
    task.elapsedMs = Math.max(
      0,
      (task.elapsedMs || 0) + now - task.startedAt - breakMinutes * 60000,
    );
  }
  task.startedAt = null;
  task.status = 'Completed';
  task.completedAt = now;
  task.history ||= [];
  task.history.push({ action: 'Completed from work clock-out', at: now });
  return task;
}

export function activeShiftForToday(shifts, today = dateKey()) {
  return (
    shifts.find((shift) => shift.date === today && shift.clockInAt && !shift.clockOutAt) || null
  );
}

export function todayWorkMinutes(shift, now = Date.now()) {
  if (!shift?.clockInAt) return 0;
  return Math.max(
    0,
    Math.floor((Math.min(now, shift.clockOutAt || now) - shift.clockInAt) / 60000) -
      (shift.actualBreakMinutes || 0),
  );
}
