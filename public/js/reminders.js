import { showToast, store } from './state.js';
import { formatTime12h, isHabitDone, isHabitScheduledOn, toDateKey } from './utils.js';

const REMINDER_INTERVAL_MS = 30_000;
const firedKeys = new Set();
let intervalId = null;

function formatCurrentHM(now) {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

export async function requestNotificationPermission() {
  if (typeof Notification === 'undefined' || !Notification.requestPermission) {
    return 'unsupported';
  }
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    const result = await Notification.requestPermission();
    return result === 'granted' ? 'granted' : 'denied';
  } catch {
    return 'denied';
  }
}

export function checkDueReminders(now = new Date()) {
  if (!store.user || !store.state?.settings?.remindersEnabled) return [];

  const todayKey = toDateKey(now);
  const nowHM = formatCurrentHM(now);
  const prefix = `${todayKey}:`;

  for (const key of firedKeys) {
    if (!key.startsWith(prefix)) firedKeys.delete(key);
  }

  const triggered = [];
  const timeLabel = formatTime12h(nowHM);

  for (const habit of store.state.habits || []) {
    if (habit.archived || habit.time !== nowHM) continue;
    if (!isHabitScheduledOn(habit, todayKey)) continue;
    if (isHabitDone(habit, todayKey)) continue;

    const dedupeKey = `${todayKey}:habit:${habit.id}:${nowHM}`;
    if (firedKeys.has(dedupeKey)) continue;
    firedKeys.add(dedupeKey);

    const msg = `Habit reminder (${timeLabel}): ${habit.name}`;
    showToast(msg);
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification('RitualFlow Habit', {
          body: `${habit.name} · ${timeLabel}`,
          tag: dedupeKey
        });
      } catch {
        // Ignore browser notification restrictions
      }
    }
    triggered.push({ kind: 'habit', id: habit.id, title: habit.name, time: nowHM });
  }

  for (const goal of store.state.calendarGoals || []) {
    if (goal.done || goal.date !== todayKey || goal.time !== nowHM) continue;

    const dedupeKey = `${todayKey}:goal:${goal.id}:${nowHM}`;
    if (firedKeys.has(dedupeKey)) continue;
    firedKeys.add(dedupeKey);

    const msg = `Task reminder (${timeLabel}): ${goal.title}`;
    showToast(msg);
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification('RitualFlow Task', {
          body: `${goal.title} · ${timeLabel}`,
          tag: dedupeKey
        });
      } catch {
        // Ignore browser notification restrictions
      }
    }
    triggered.push({ kind: 'goal', id: goal.id, title: goal.title, time: nowHM });
  }

  return triggered;
}

export function initReminders() {
  if (intervalId !== null) clearInterval(intervalId);
  intervalId = setInterval(() => {
    checkDueReminders();
  }, REMINDER_INTERVAL_MS);
}

export function resetReminders() {
  firedKeys.clear();
}
