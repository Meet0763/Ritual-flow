export const USERNAME_RE = /^[a-zA-Z0-9_-]{3,24}$/;
export const PASSWORD_MIN_LEN = 8;
export const PASSWORD_MAX_LEN = 128;
export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const VALID_ROUTINES = new Set(['morning', 'afternoon', 'evening', 'anytime']);
export const VALID_POMO_PRESETS = new Set(['25/5/15', '50/10/20', '15/3/10']);
export const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const MAX_BACKUPS_PER_USER = 25;
export const MAX_HABITS = 500;
export const MAX_GOALS = 5000;
export const MAX_DIARY_NOTES = 500;
export const MAX_LOGS_PER_HABIT = 4000;
export const MAX_JSON_BYTES = 2 * 1024 * 1024; // 2 MB
export const AUTO_BACKUP_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const COOKIE_NAME = 'rf_session';

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function sliceCodePoints(str, max) {
  return Array.from(str).slice(0, max).join('');
}

export function stripDangerousKeys(value) {
  if (Array.isArray(value)) return value.map(stripDangerousKeys);
  if (!isPlainObject(value)) return value;
  const clean = {};
  for (const [k, v] of Object.entries(value)) {
    if (DANGEROUS_KEYS.has(k)) continue;
    clean[k] = stripDangerousKeys(v);
  }
  return clean;
}

export function createDefaultState() {
  return {
    habits: [],
    calendarGoals: [],
    diaryNotes: [],
    focusMinutesByDate: {},
    settings: { pomoPreset: '50/10/20', autoStartBreak: false }
  };
}

export function sanitizeIncomingState(raw, makeShortId) {
  if (!isPlainObject(raw)) {
    return { error: 'Invalid state payload.' };
  }

  const state = stripDangerousKeys(raw);

  if (state.habits !== undefined) {
    if (!Array.isArray(state.habits)) {
      return { error: 'Invalid state payload: habits must be an array.' };
    }
    state.habits = state.habits
      .filter(isPlainObject)
      .slice(0, MAX_HABITS)
      .map((h) => {
        const cleanLogs = {};
        const rawLogs = isPlainObject(h.logs) ? h.logs : isPlainObject(h.history) ? h.history : {};
        let logCount = 0;
        for (const [dateKey, val] of Object.entries(rawLogs)) {
          if (logCount >= MAX_LOGS_PER_HABIT) break;
          if (!DATE_KEY_RE.test(dateKey)) continue;
          if (val === 'skip' || typeof val === 'boolean') {
            cleanLogs[dateKey] = val;
            logCount++;
          } else if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
            cleanLogs[dateKey] = val;
            logCount++;
          }
        }
        const dailyTarget = Number(h.dailyTarget ?? h.targetPerDay ?? 1);
        const weeklyGoal = Number(h.weeklyGoal ?? 6);
        const rawId = typeof h.id === 'string' && h.id.length <= 64 ? h.id.trim() : '';
        return {
          ...h,
          id: rawId || makeShortId('hab'),
          name: typeof h.name === 'string' ? sliceCodePoints(h.name.trim(), 80) : 'Untitled Habit',
          emoji: typeof h.emoji === 'string' ? sliceCodePoints(h.emoji.trim(), 6) || '·' : '·',
          color: typeof h.color === 'string' && HEX_COLOR_RE.test(h.color) ? h.color : '#22c55e',
          dailyTarget: Number.isFinite(dailyTarget) ? Math.min(24, Math.max(1, Math.round(dailyTarget))) : 1,
          weeklyGoal: Number.isFinite(weeklyGoal) ? Math.min(7, Math.max(1, Math.round(weeklyGoal))) : 6,
          routine: VALID_ROUTINES.has(h.routine) ? h.routine : 'anytime',
          time: typeof h.time === 'string' && TIME_HM_RE.test(h.time) ? h.time : '',
          miniFloor: typeof h.miniFloor === 'string' ? sliceCodePoints(h.miniFloor.trim(), 80) : '',
          archived: Boolean(h.archived),
          logs: cleanLogs
        };
      });
  }

  if (state.calendarGoals !== undefined) {
    if (!Array.isArray(state.calendarGoals)) {
      return { error: 'Invalid state payload: calendarGoals must be an array.' };
    }
    state.calendarGoals = state.calendarGoals
      .filter(isPlainObject)
      .slice(0, MAX_GOALS)
      .map((g) => {
        const pomodoros = Number(g.pomodoros || 0);
        const rawId = typeof g.id === 'string' && g.id.length <= 64 ? g.id.trim() : '';
        return {
          ...g,
          id: rawId || makeShortId('goal'),
          title: typeof g.title === 'string' ? sliceCodePoints(g.title.trim(), 120) : 'Untitled Goal',
          category: typeof g.category === 'string' ? sliceCodePoints(g.category.trim(), 40) : 'Learning',
          date: typeof g.date === 'string' && DATE_KEY_RE.test(g.date) ? g.date : new Date().toISOString().slice(0, 10),
          time: typeof g.time === 'string' && TIME_HM_RE.test(g.time) ? g.time : '',
          done: Boolean(g.done),
          notes: typeof g.notes === 'string' ? sliceCodePoints(g.notes.trim(), 500) : '',
          pomodoros: Number.isFinite(pomodoros) && pomodoros >= 0 ? Math.floor(pomodoros) : 0
        };
      });
  }

  if (state.diaryNotes !== undefined) {
    if (!Array.isArray(state.diaryNotes)) {
      return { error: 'Invalid state payload: diaryNotes must be an array.' };
    }
    state.diaryNotes = state.diaryNotes
      .filter(isPlainObject)
      .slice(0, MAX_DIARY_NOTES)
      .map((n) => {
        const rawId = typeof n.id === 'string' && n.id.length <= 64 ? n.id.trim() : '';
        return {
          id: rawId || makeShortId('note'),
          date: typeof n.date === 'string' && DATE_KEY_RE.test(n.date) ? n.date : new Date().toISOString().slice(0, 10),
          title: typeof n.title === 'string' ? sliceCodePoints(n.title.trim(), 80) : 'Untitled note',
          body: typeof n.body === 'string' ? sliceCodePoints(n.body.trim(), 2000) : '',
          createdAt: typeof n.createdAt === 'string' ? sliceCodePoints(n.createdAt, 40) : new Date().toISOString()
        };
      });
  }

  if (state.focusMinutesByDate !== undefined) {
    if (!isPlainObject(state.focusMinutesByDate)) {
      return { error: 'Invalid state payload: focusMinutesByDate must be an object.' };
    }
    const cleanFocus = {};
    for (const [dateKey, mins] of Object.entries(state.focusMinutesByDate)) {
      if (!DATE_KEY_RE.test(dateKey)) continue;
      const n = Number(mins);
      if (Number.isFinite(n) && n >= 0) cleanFocus[dateKey] = Math.round(n);
    }
    state.focusMinutesByDate = cleanFocus;
  }

  if (state.settings !== undefined) {
    if (!isPlainObject(state.settings)) {
      return { error: 'Invalid state payload: settings must be an object.' };
    }
    state.settings = {
      ...state.settings,
      pomoPreset: VALID_POMO_PRESETS.has(state.settings.pomoPreset) ? state.settings.pomoPreset : '50/10/20',
      autoStartBreak: Boolean(state.settings.autoStartBreak)
    };
  }

  return { state };
}

export function parseCookieHeader(cookieHeader = '') {
  const cookies = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader) return cookies;

  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}
