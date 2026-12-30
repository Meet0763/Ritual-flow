export const USERNAME_RE = /^[a-zA-Z0-9_-]{3,24}$/;
export const PASSWORD_MIN_LEN = 8;
export const PASSWORD_MAX_LEN = 128;
export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const VALID_ROUTINES = new Set(['morning', 'afternoon', 'evening', 'anytime']);
export const VALID_POMO_PRESETS = new Set(['25/5/15', '50/10/20', '15/3/10']);
export const VALID_RECURRENCES = new Set(['', 'daily', 'weekdays', 'weekly', 'monthly']);
export const VALID_STATS_RANGES = new Set([30, 90, 365]);
export const VALID_RITUAL_MODES = new Set(['', 'morning', 'evening']);
export const ICAL_TOKEN_RE = /^[0-9a-f]{64}$/;
export const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const MAX_BACKUPS_PER_USER = 25;
export const MAX_HABITS = 500;
export const MAX_GOALS = 5000;
export const MAX_DIARY_NOTES = 500;
export const MAX_LOGS_PER_HABIT = 4000;
export const MAX_SUBTASKS = 25;
export const MAX_CHECKINS = 1500;
export const MAX_FOCUS_SESSIONS = 500;
export const MAX_JSON_BYTES = 2 * 1024 * 1024; // 2 MB
export const AUTO_BACKUP_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const COOKIE_NAME = 'rf_session';

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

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

function sanitizeDaysOfWeek(rawDays) {
  if (!Array.isArray(rawDays)) return [...ALL_DAYS];
  const valid = new Set();
  for (const d of rawDays) {
    if (typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6) {
      valid.add(d);
    }
  }
  if (valid.size === 0) return [...ALL_DAYS];
  return Array.from(valid).sort((a, b) => a - b);
}

function clampInt(value, min, max, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function createDefaultState() {
  return {
    habits: [],
    calendarGoals: [],
    diaryNotes: [],
    focusMinutesByDate: {},
    checkIns: {},
    focusSessions: [],
    settings: {
      pomoPreset: '50/10/20',
      autoStartBreak: false,
      pomoAutoCompleteGoal: false,
      pomoNotify: true,
      statsRangeDays: 30,
      remindersEnabled: false
    }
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
      .map((h, index) => {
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
          daysOfWeek: sanitizeDaysOfWeek(h.daysOfWeek),
          sortOrder: clampInt(h.sortOrder, 0, 10000, Math.min(10000, index)),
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
        const subtasks = Array.isArray(g.subtasks)
          ? g.subtasks
              .filter(isPlainObject)
              .slice(0, MAX_SUBTASKS)
              .map((st) => {
                const rawSubId = typeof st.id === 'string' && st.id.length <= 64 ? st.id.trim() : '';
                return {
                  id: rawSubId || makeShortId('sub'),
                  title: typeof st.title === 'string' ? sliceCodePoints(st.title.trim(), 120) : '',
                  done: Boolean(st.done)
                };
              })
              .filter((st) => st.title.length > 0)
          : [];
        return {
          ...g,
          id: rawId || makeShortId('goal'),
          title: typeof g.title === 'string' ? sliceCodePoints(g.title.trim(), 120) : 'Untitled Goal',
          category: typeof g.category === 'string' ? sliceCodePoints(g.category.trim(), 40) : 'Learning',
          date: typeof g.date === 'string' && DATE_KEY_RE.test(g.date) ? g.date : new Date().toISOString().slice(0, 10),
          time: typeof g.time === 'string' && TIME_HM_RE.test(g.time) ? g.time : '',
          done: Boolean(g.done),
          notes: typeof g.notes === 'string' ? sliceCodePoints(g.notes.trim(), 500) : '',
          pomodoros: Number.isFinite(pomodoros) && pomodoros >= 0 ? Math.floor(pomodoros) : 0,
          recurrence: typeof g.recurrence === 'string' && VALID_RECURRENCES.has(g.recurrence) ? g.recurrence : '',
          subtasks,
          priority: Boolean(g.priority),
          ritualDate: typeof g.ritualDate === 'string' && DATE_KEY_RE.test(g.ritualDate) ? g.ritualDate : ''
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

  if (state.checkIns !== undefined) {
    if (!isPlainObject(state.checkIns)) {
      return { error: 'Invalid state payload: checkIns must be an object.' };
    }
    const validEntries = Object.entries(state.checkIns)
      .filter(([dateKey, val]) => DATE_KEY_RE.test(dateKey) && isPlainObject(val))
      .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
      .slice(0, MAX_CHECKINS);

    const cleanCheckIns = {};
    for (const [dateKey, val] of validEntries) {
      const topIds = [];
      if (Array.isArray(val.topIds)) {
        const seenTop = new Set();
        for (const id of val.topIds) {
          if (topIds.length >= 3) break;
          if (typeof id !== 'string') continue;
          const trimmed = id.trim();
          if (!trimmed || trimmed.length > 64 || seenTop.has(trimmed)) continue;
          seenTop.add(trimmed);
          topIds.push(trimmed);
        }
      }
      cleanCheckIns[dateKey] = {
        mood: clampInt(val.mood, 0, 5, 0),
        energy: clampInt(val.energy, 0, 5, 0),
        note: typeof val.note === 'string' ? sliceCodePoints(val.note.trim(), 500) : '',
        mode: typeof val.mode === 'string' && VALID_RITUAL_MODES.has(val.mode) ? val.mode : '',
        topIds,
        updatedAt: typeof val.updatedAt === 'string' ? sliceCodePoints(val.updatedAt, 40) : ''
      };
    }
    state.checkIns = cleanCheckIns;
  }

  if (state.focusSessions !== undefined) {
    if (!Array.isArray(state.focusSessions)) {
      return { error: 'Invalid state payload: focusSessions must be an array.' };
    }
    const cleanSessions = [];
    for (let i = state.focusSessions.length - 1; i >= 0 && cleanSessions.length < MAX_FOCUS_SESSIONS; i--) {
      const s = state.focusSessions[i];
      if (!isPlainObject(s)) continue;
      if (typeof s.date !== 'string' || !DATE_KEY_RE.test(s.date)) continue;
      const rawId = typeof s.id === 'string' && s.id.trim().length > 0 && s.id.trim().length <= 64
        ? s.id.trim()
        : '';
      const rawHabitId = typeof s.habitId === 'string' ? s.habitId.trim() : '';
      const rawGoalId = typeof s.goalId === 'string' ? s.goalId.trim() : '';
      cleanSessions.push({
        id: rawId || makeShortId('foc'),
        date: s.date,
        minutes: clampInt(s.minutes, 1, 300, 25),
        distractions: clampInt(s.distractions, 0, 99, 0),
        note: typeof s.note === 'string' ? sliceCodePoints(s.note.trim(), 300) : '',
        habitId: rawHabitId.length <= 64 ? rawHabitId : '',
        goalId: rawGoalId.length <= 64 ? rawGoalId : '',
        createdAt: typeof s.createdAt === 'string' ? sliceCodePoints(s.createdAt, 40) : ''
      });
    }
    cleanSessions.reverse();
    state.focusSessions = cleanSessions;
  }

  if (state.settings !== undefined) {
    if (!isPlainObject(state.settings)) {
      return { error: 'Invalid state payload: settings must be an object.' };
    }
    state.settings = {
      ...state.settings,
      pomoPreset: VALID_POMO_PRESETS.has(state.settings.pomoPreset) ? state.settings.pomoPreset : '50/10/20',
      autoStartBreak: Boolean(state.settings.autoStartBreak),
      pomoAutoCompleteGoal: Boolean(state.settings.pomoAutoCompleteGoal),
      pomoNotify: state.settings.pomoNotify === undefined ? true : Boolean(state.settings.pomoNotify),
      statsRangeDays: VALID_STATS_RANGES.has(state.settings.statsRangeDays) ? state.settings.statsRangeDays : 30,
      remindersEnabled: Boolean(state.settings.remindersEnabled)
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
