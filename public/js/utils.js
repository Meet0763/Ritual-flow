const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const shortDateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const dayLabelFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const monthYearFmt = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function sanitizeHexColor(color, fallback = '#38bdf8') {
  return typeof color === 'string' && HEX_COLOR_RE.test(color) ? color : fallback;
}

export function escapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function uid(prefix = 'id') {
  if (globalThis.crypto?.randomUUID) return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function toDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseDateKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(dateOrKey, delta) {
  const d = typeof dateOrKey === 'string' ? parseDateKey(dateOrKey) : new Date(dateOrKey);
  d.setDate(d.getDate() + delta);
  return toDateKey(d);
}

export function getStartOfWeekMonday(dateOrKey = new Date()) {
  const d = typeof dateOrKey === 'string' ? parseDateKey(dateOrKey) : new Date(dateOrKey);
  const day = d.getDay(); // 0=Sun, 1=Mon
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return toDateKey(d);
}

export function formatShortDate(key) {
  return shortDateFmt.format(parseDateKey(key));
}

export function getDayLabel(key) {
  return dayLabelFmt.format(parseDateKey(key));
}

export function formatMonthYear(date) {
  return monthYearFmt.format(date);
}

export function formatTime12h(hm) {
  if (!hm || !/^\d{2}:\d{2}$/.test(hm)) return '';
  const [hStr, mStr] = hm.split(':');
  const h = Number(hStr);
  const suffix = h >= 12 ? 'pm' : 'am';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${mStr} ${suffix}`;
}

export function rollOverdueGoals(state, today = toDateKey()) {
  let moved = 0;
  for (const g of state.calendarGoals) {
    if (!g.done && g.date < today) {
      g.date = today;
      moved++;
    }
  }
  return moved;
}

export function getLogValue(habit, dateKey) {
  const logs = habit.logs || habit.history || {};
  const val = logs[dateKey];
  if (val === true) return habit.dailyTarget || 1;
  if (val === false || val == null) return 0;
  return val; // number (0.5, 1, 2...) or 'skip'
}

export function isHabitSkipped(habit, dateKey) {
  return getLogValue(habit, dateKey) === 'skip';
}

export function isHabitMini(habit, dateKey) {
  const val = getLogValue(habit, dateKey);
  return typeof val === 'number' && val > 0 && val < 1;
}

export function isHabitDone(habit, dateKey) {
  const val = getLogValue(habit, dateKey);
  const target = Number(habit.dailyTarget || 1);
  return typeof val === 'number' && val >= target;
}

export function getHabitCompletionRatio(habit, dateKey) {
  const val = getLogValue(habit, dateKey);
  if (val === 'skip') return null; // Neutral rest day
  const target = Math.max(1, Number(habit.dailyTarget || 1));
  return Math.min(1, Math.max(0, Number(val) / target));
}

export function calcStreak(habit, todayKey = toDateKey()) {
  let streak = 0;
  let cursor = todayKey;

  // If today isn't logged yet, allow streak to continue from yesterday
  const todayVal = getLogValue(habit, cursor);
  if (todayVal === 0) cursor = addDays(cursor, -1);

  for (let i = 0; i < 3650; i++) {
    const val = getLogValue(habit, cursor);
    if (val === 'skip') {
      cursor = addDays(cursor, -1);
      continue;
    }
    if (typeof val === 'number' && val >= 0.5) {
      streak++;
      cursor = addDays(cursor, -1);
    } else {
      break;
    }
  }
  return streak;
}

export function calcEMA(habit, todayKey = toDateKey(), days = 45) {
  const alpha = 0.12;
  let ema = 0;
  let started = false;

  for (let i = days - 1; i >= 0; i--) {
    const key = addDays(todayKey, -i);
    const ratio = getHabitCompletionRatio(habit, key);
    if (ratio === null) continue; // Freeze day preserves EMA
    if (!started && ratio > 0) started = true;
    if (started) ema = alpha * ratio + (1 - alpha) * ema;
  }
  return Math.round(ema * 100);
}