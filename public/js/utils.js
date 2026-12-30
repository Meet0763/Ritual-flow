const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_MAP = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6
};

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

export function getIsoWeekRange(dateKey = toDateKey()) {
  const start = getStartOfWeekMonday(dateKey);
  return { start, end: addDays(start, 6) };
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
  if (!hm || !TIME_HM_RE.test(hm)) return '';
  const [hStr, mStr] = hm.split(':');
  const h = Number(hStr);
  const suffix = h >= 12 ? 'pm' : 'am';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${mStr} ${suffix}`;
}

function normalizeDaysOfWeek(days) {
  if (!Array.isArray(days)) return ALL_DAYS;
  const uniq = new Set();
  for (const d of days) {
    if (typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6) {
      uniq.add(d);
    }
  }
  if (uniq.size === 0) return ALL_DAYS;
  return [...uniq].sort((a, b) => a - b);
}

export function isHabitScheduledOn(habit, dateKey) {
  const days = normalizeDaysOfWeek(habit?.daysOfWeek);
  return days.includes(parseDateKey(dateKey).getDay());
}

export function formatDaysOfWeekShort(days) {
  const clean = normalizeDaysOfWeek(days);
  if (clean.length === 7) return 'Every day';
  const key = clean.join(',');
  if (key === '1,2,3,4,5') return 'Weekdays';
  if (key === '0,6') return 'Weekends';
  return clean.map((d) => DOW_SHORT[d]).join(', ');
}

export function sortHabits(habits) {
  if (!Array.isArray(habits)) return [];
  return habits
    .map((h, idx) => {
      const orderNum = Number(h?.sortOrder);
      return {
        h,
        idx,
        order: h?.sortOrder !== undefined && h?.sortOrder !== null && Number.isFinite(orderNum) ? orderNum : 9999
      };
    })
    .sort((a, b) => a.order - b.order || a.idx - b.idx)
    .map((entry) => entry.h);
}

export function getNextRecurrenceDate(dateKey, recurrence) {
  if (typeof dateKey !== 'string' || !DATE_KEY_RE.test(dateKey)) return '';
  if (recurrence === 'daily') {
    return addDays(dateKey, 1);
  }
  if (recurrence === 'weekdays') {
    let next = addDays(dateKey, 1);
    while (true) {
      const dow = parseDateKey(next).getDay();
      if (dow !== 0 && dow !== 6) return next;
      next = addDays(next, 1);
    }
  }
  if (recurrence === 'weekly') {
    return addDays(dateKey, 7);
  }
  if (recurrence === 'monthly') {
    const [y, m, d] = dateKey.split('-').map(Number);
    const nextY = m === 12 ? y + 1 : y;
    const nextM = m === 12 ? 1 : m + 1;
    const lastDay = new Date(nextY, nextM, 0).getDate();
    const clampedD = Math.min(d, lastDay);
    return `${nextY}-${String(nextM).padStart(2, '0')}-${String(clampedD).padStart(2, '0')}`;
  }
  return '';
}

function isValidDateKey(key) {
  if (typeof key !== 'string' || !DATE_KEY_RE.test(key)) return false;
  return toDateKey(parseDateKey(key)) === key;
}

export function parseQuickAdd(input, todayKey = toDateKey()) {
  const safeToday = isValidDateKey(todayKey) ? todayKey : toDateKey();
  let text = Array.from(String(input ?? '')).slice(0, 200).join('').trim();

  let kind = 'goal';
  if (/^note\s*:\s*/i.test(text)) {
    kind = 'note';
    text = text.replace(/^note\s*:\s*/i, '');
  } else if (/^habit\s*:\s*/i.test(text)) {
    kind = 'habit';
    text = text.replace(/^habit\s*:\s*/i, '');
  }

  let category = '';
  const tagMatch = text.match(/(?:^|\s)#([a-zA-Z0-9_-]{1,32})(?=\s|$)/);
  if (tagMatch) {
    category = tagMatch[1];
    text = text.replace(tagMatch[0], ' ');
  }

  let recurrence = '';
  const recPatterns = [
    [/\b(?:every\s+day|daily)\b/i, 'daily'],
    [/\b(?:every\s+)?weekdays?\b/i, 'weekdays'],
    [/\b(?:every\s+week|weekly)\b/i, 'weekly'],
    [/\b(?:every\s+month|monthly)\b/i, 'monthly']
  ];
  for (const [re, value] of recPatterns) {
    const m = text.match(re);
    if (m) {
      recurrence = value;
      text = text.replace(m[0], ' ');
      break;
    }
  }

  let date = safeToday;
  const isoMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch && isValidDateKey(isoMatch[1])) {
    date = isoMatch[1];
    text = text.replace(isoMatch[0], ' ');
  } else {
    const relTmr = text.match(/\b(?:tomorrow|tmr)\b/i);
    if (relTmr) {
      date = addDays(safeToday, 1);
      text = text.replace(relTmr[0], ' ');
    } else {
      const relToday = text.match(/\btoday\b/i);
      if (relToday) {
        date = safeToday;
        text = text.replace(relToday[0], ' ');
      } else {
        const wdMatch = text.match(
          /\b(?:on\s+)?(next\s+)?(sunday|sun|monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat)\b/i
        );
        if (wdMatch) {
          const hasNext = Boolean(wdMatch[1]);
          const targetDow = WEEKDAY_MAP[wdMatch[2].toLowerCase()];
          const curDow = parseDateKey(safeToday).getDay();
          let delta = (targetDow - curDow + 7) % 7;
          if (hasNext && delta === 0) delta = 7;
          date = addDays(safeToday, delta);
          text = text.replace(wdMatch[0], ' ');
        }
      }
    }
  }

  let time = '';
  const t12 = text.match(/\b(?:at\s+)?(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(am|pm)\b/i);
  if (t12) {
    let hour = Number(t12[1]);
    const minute = t12[2] || '00';
    const suffix = t12[3].toLowerCase();
    if (suffix === 'am' && hour === 12) hour = 0;
    else if (suffix === 'pm' && hour < 12) hour += 12;
    const candidate = `${String(hour).padStart(2, '0')}:${minute}`;
    if (TIME_HM_RE.test(candidate)) {
      time = candidate;
      text = text.replace(t12[0], ' ');
    }
  } else {
    const t24 = text.match(/\b(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)\b/);
    if (t24) {
      const candidate = `${String(Number(t24[1])).padStart(2, '0')}:${t24[2]}`;
      if (TIME_HM_RE.test(candidate)) {
        time = candidate;
        text = text.replace(t24[0], ' ');
      }
    }
  }

  const title = text.replace(/\s+/g, ' ').trim();
  return { title, date, time, category, recurrence, kind };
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
  if (val === 0 && !isHabitScheduledOn(habit, dateKey)) return null; // Unscheduled rest day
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
    if (val === 'skip' || (val === 0 && !isHabitScheduledOn(habit, cursor))) {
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
    if (ratio === null) continue; // Freeze / unscheduled day preserves EMA
    if (!started && ratio > 0) started = true;
    if (started) ema = alpha * ratio + (1 - alpha) * ema;
  }
  return Math.round(ema * 100);
}
