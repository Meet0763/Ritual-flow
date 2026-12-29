import { ApiError, api } from './api.js';
import { getStartOfWeekMonday, isPlainObject, sanitizeHexColor, toDateKey, uid } from './utils.js';

const CACHE_PREFIX = 'rf_offline_v1:';
const LAST_USER_KEY = 'rf_last_user_id';
const VALID_ROUTINES = new Set(['morning', 'afternoon', 'evening', 'anytime']);
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_TOASTS = 3;

const listeners = new Set();
const sessionExpiredListeners = new Set();
let saveTimer = null;
let isSaving = false;
let pendingSave = false;
let saveRevision = 0;
let activeSavePromise = null;

export const store = {
  user: null,
  state: normalizeState({}),
  version: 1,
  updatedAt: null,
  dirty: false,
  syncStatus: 'synced', // 'synced' | 'saving' | 'queued' | 'offline' | 'conflict' | 'error'
  conflict: null,
  activeTab: 'board',
  routineFilter: 'all',
  calendarFilter: 'all',
  searchQuery: '',
  selectedWeekStart: getStartOfWeekMonday(),
  selectedDate: toDateKey(),
  scheduleDate: toDateKey(),
  selectedMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  showMobileMonthGrid: false
};

export function normalizeState(raw = {}) {
  const safeRaw = isPlainObject(raw) ? raw : {};

  const habits = Array.isArray(safeRaw.habits)
    ? safeRaw.habits
        .filter(isPlainObject)
        .map((h) => {
          const rawLogs = {
            ...(isPlainObject(h.history) ? h.history : {}),
            ...(isPlainObject(h.logs) ? h.logs : {})
          };
          const cleanLogs = {};
          for (const [k, v] of Object.entries(rawLogs)) {
            if (!DATE_KEY_RE.test(k)) continue;
            if (v === 'skip' || typeof v === 'boolean') cleanLogs[k] = v;
            else if (typeof v === 'number' && Number.isFinite(v) && v >= 0) cleanLogs[k] = v;
          }
          const dailyTarget = Number(h.dailyTarget ?? h.targetPerDay ?? 1);
          const weeklyGoal = Number(h.weeklyGoal ?? 6);
          return {
            id: typeof h.id === 'string' && h.id && h.id.length <= 64 ? h.id : uid('hab'),
            name: typeof h.name === 'string' && h.name.trim() ? h.name : 'Untitled Habit',
            emoji: typeof h.emoji === 'string' && h.emoji.trim() ? h.emoji : '·',
            color: sanitizeHexColor(h.color, '#22c55e'),
            dailyTarget: Number.isFinite(dailyTarget) ? Math.min(24, Math.max(1, Math.round(dailyTarget))) : 1,
            weeklyGoal: Number.isFinite(weeklyGoal) ? Math.min(7, Math.max(1, Math.round(weeklyGoal))) : 6,
            routine: VALID_ROUTINES.has(h.routine) ? h.routine : 'anytime',
            time: typeof h.time === 'string' && TIME_HM_RE.test(h.time) ? h.time : '',
            miniFloor: typeof h.miniFloor === 'string' ? h.miniFloor : '',
            archived: Boolean(h.archived),
            logs: cleanLogs
          };
        })
    : [];

  const rawGoals = Array.isArray(safeRaw.calendarGoals)
    ? safeRaw.calendarGoals
    : Array.isArray(safeRaw.goals)
      ? safeRaw.goals
      : [];

  const calendarGoals = rawGoals
    .filter(isPlainObject)
    .map((g) => {
      const pomodoros = Number(g.pomodoros || 0);
      const rawDate = typeof g.date === 'string' && DATE_KEY_RE.test(g.date)
        ? g.date
        : typeof g.targetDate === 'string' && DATE_KEY_RE.test(g.targetDate)
          ? g.targetDate
          : toDateKey();
      return {
        id: typeof g.id === 'string' && g.id && g.id.length <= 64 ? g.id : uid('goal'),
        title: typeof g.title === 'string' && g.title.trim() ? g.title : typeof g.text === 'string' && g.text.trim() ? g.text : 'Untitled Goal',
        category: typeof g.category === 'string' && g.category.trim() ? g.category : 'Learning',
        date: rawDate,
        time: typeof g.time === 'string' && TIME_HM_RE.test(g.time) ? g.time : '',
        done: Boolean(g.done ?? g.completed),
        notes: typeof g.notes === 'string' ? g.notes : '',
        pomodoros: Number.isFinite(pomodoros) && pomodoros >= 0 ? Math.floor(pomodoros) : 0
      };
    });

  const diaryNotes = Array.isArray(safeRaw.diaryNotes)
    ? safeRaw.diaryNotes
        .filter(isPlainObject)
        .map((n) => ({
          id: typeof n.id === 'string' && n.id && n.id.length <= 64 ? n.id : uid('note'),
          date: typeof n.date === 'string' && DATE_KEY_RE.test(n.date) ? n.date : toDateKey(),
          title: typeof n.title === 'string' && n.title.trim() ? n.title : 'Untitled note',
          body: typeof n.body === 'string' ? n.body : '',
          createdAt: typeof n.createdAt === 'string' ? n.createdAt : new Date().toISOString()
        }))
    : [];

  const focusMinutesByDate = {};
  if (isPlainObject(safeRaw.focusMinutesByDate)) {
    for (const [k, v] of Object.entries(safeRaw.focusMinutesByDate)) {
      if (!DATE_KEY_RE.test(k)) continue;
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) focusMinutesByDate[k] = Math.round(n);
    }
  }

  return {
    ...safeRaw,
    habits,
    calendarGoals,
    diaryNotes,
    focusMinutesByDate,
    settings: {
      pomoPreset: '50/10/20',
      autoStartBreak: false,
      ...(isPlainObject(safeRaw.settings) ? safeRaw.settings : {})
    }
  };
}

function cacheKeyFor(userId) {
  return `${CACHE_PREFIX}${userId}`;
}

export function cancelPendingSave() {
  clearTimeout(saveTimer);
  saveTimer = null;
  pendingSave = false;
}

export function resetSessionState() {
  cancelPendingSave();
  saveRevision += 1;
  store.user = null;
  store.state = normalizeState({});
  store.version = 1;
  store.updatedAt = null;
  store.dirty = false;
  store.syncStatus = 'synced';
  store.conflict = null;
  store.activeTab = 'board';
  store.routineFilter = 'all';
  store.calendarFilter = 'all';
  store.searchQuery = '';
  store.selectedWeekStart = getStartOfWeekMonday();
  store.selectedDate = toDateKey();
  store.scheduleDate = toDateKey();
  store.selectedMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  store.showMobileMonthGrid = false;
}

export function persistOfflineCache() {
  if (!store.user?.id) return;
  try {
    const payload = {
      user: store.user,
      state: store.state,
      version: store.version,
      updatedAt: store.updatedAt,
      dirty: store.dirty
    };
    localStorage.setItem(cacheKeyFor(store.user.id), JSON.stringify(payload));
    localStorage.setItem(LAST_USER_KEY, store.user.id);
  } catch {
    // Ignore storage quota errors
  }
}

export function readOfflineCache(userId = null) {
  try {
    const targetId = userId || localStorage.getItem(LAST_USER_KEY);
    if (!targetId) return null;
    const raw = localStorage.getItem(cacheKeyFor(targetId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.user?.id || !parsed?.state) return null;
    return {
      user: parsed.user,
      state: normalizeState(parsed.state),
      version: Number(parsed.version || 1),
      updatedAt: parsed.updatedAt || null,
      dirty: Boolean(parsed.dirty)
    };
  } catch {
    return null;
  }
}

export function clearOfflineCache(userId = null) {
  try {
    if (userId) {
      localStorage.removeItem(cacheKeyFor(userId));
    } else {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key && key.startsWith(CACHE_PREFIX)) localStorage.removeItem(key);
      }
    }
    localStorage.removeItem(LAST_USER_KEY);
  } catch {
    // Ignore storage access errors
  }
}

export function clearOtherUsersCache(activeUserId) {
  try {
    const keepKey = cacheKeyFor(activeUserId);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && key.startsWith(CACHE_PREFIX) && key !== keepKey) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore storage access errors
  }
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function onSessionExpired(fn) {
  sessionExpiredListeners.add(fn);
  return () => sessionExpiredListeners.delete(fn);
}

export function notify() {
  for (const fn of listeners) fn(store);
}

export function showToast(message) {
  const wrap = document.getElementById('toastContainer');
  if (!wrap) return;
  while (wrap.children.length >= MAX_TOASTS) {
    wrap.firstElementChild?.remove();
  }
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

export function isNetworkError(err) {
  return !(err instanceof ApiError);
}

export async function loadRemoteState() {
  cancelPendingSave();
  const res = await api.getState();
  store.state = normalizeState(res.state);
  store.version = res.version;
  store.updatedAt = res.updatedAt;
  store.dirty = false;
  store.syncStatus = 'synced';
  store.conflict = null;
  persistOfflineCache();
  notify();
}

export function mutateState(updater, { immediate = false } = {}) {
  updater(store.state);
  saveRevision += 1;
  store.dirty = true;
  if (store.conflict) {
    store.syncStatus = 'conflict';
    persistOfflineCache();
    notify();
    return;
  }
  store.syncStatus = navigator.onLine ? 'saving' : 'queued';
  persistOfflineCache();
  notify();

  clearTimeout(saveTimer);
  saveTimer = null;
  if (!navigator.onLine) return;
  saveTimer = setTimeout(flushSave, immediate ? 0 : 450);
}

export async function flushSave() {
  clearTimeout(saveTimer);
  saveTimer = null;

  if (!store.user) return;
  if (store.conflict) {
    store.syncStatus = 'conflict';
    persistOfflineCache();
    notify();
    return;
  }
  if (!navigator.onLine) {
    store.syncStatus = store.dirty ? 'queued' : 'offline';
    persistOfflineCache();
    notify();
    return;
  }

  // Single-flight guard: prevents overlapping saves from causing self-inflicted 409 conflicts
  if (isSaving) {
    pendingSave = true;
    return activeSavePromise;
  }

  const runLoop = async () => {
    isSaving = true;
    try {
      do {
        pendingSave = false;
        if (!store.user || store.conflict) break;
        if (!navigator.onLine) {
          store.syncStatus = store.dirty ? 'queued' : 'offline';
          persistOfflineCache();
          break;
        }

        const requestRevision = saveRevision;
        const requestUserId = store.user.id;
        store.syncStatus = 'saving';

        try {
          const res = await api.saveState(store.state, store.version);
          if (!store.user || store.user.id !== requestUserId) break;

          store.version = res.version;
          store.updatedAt = res.updatedAt;

          if (saveRevision === requestRevision) {
            store.dirty = false;
            store.syncStatus = 'synced';
            store.conflict = null;
          } else {
            // Edits arrived while this request was in flight; persist them next with the new version
            clearTimeout(saveTimer);
            saveTimer = null;
            pendingSave = true;
          }
          persistOfflineCache();
        } catch (err) {
          if (!store.user || store.user.id !== requestUserId) break;

          if (err instanceof ApiError && err.status === 409 && err.data) {
            store.syncStatus = 'conflict';
            store.conflict = {
              serverVersion: err.data.serverVersion,
              serverState: normalizeState(err.data.serverState)
            };
            pendingSave = false;
          } else if (err instanceof ApiError && err.status === 401) {
            // Keep dirty changes cached locally for this user, then wipe in-memory session cleanly
            persistOfflineCache();
            resetSessionState();
            store.syncStatus = 'error';
            pendingSave = false;
            for (const fn of sessionExpiredListeners) fn();
            showToast('Session expired. Sign back in to sync your pending changes.');
          } else if (isNetworkError(err)) {
            store.syncStatus = store.dirty ? 'queued' : 'offline';
            persistOfflineCache();
            pendingSave = false;
          } else {
            store.syncStatus = 'error';
            pendingSave = false;
            showToast(`Sync failed: ${err.message}`);
          }
        }
      } while (pendingSave);
    } finally {
      isSaving = false;
      activeSavePromise = null;
    }
    notify();
  };

  activeSavePromise = runLoop();
  return activeSavePromise;
}

export async function syncOfflineQueue() {
  if (!store.user) return;
  if (!navigator.onLine) {
    store.syncStatus = store.dirty ? 'queued' : 'offline';
    notify();
    return;
  }

  if (store.dirty) {
    await flushSave();
    if (store.syncStatus === 'synced') {
      showToast('Offline changes synced to server.');
    }
    return;
  }

  try {
    await loadRemoteState();
  } catch (err) {
    if (isNetworkError(err)) {
      store.syncStatus = 'offline';
      notify();
    }
  }
}

export function resolveConflictUseServer() {
  if (!store.conflict) return;
  cancelPendingSave();
  store.state = store.conflict.serverState;
  store.version = store.conflict.serverVersion;
  store.conflict = null;
  store.dirty = false;
  store.syncStatus = 'synced';
  persistOfflineCache();
  notify();
  showToast('Loaded latest server state.');
}

export async function resolveConflictForceLocal() {
  if (!store.conflict) return;
  cancelPendingSave();
  store.version = store.conflict.serverVersion;
  store.conflict = null;
  store.dirty = true;
  await flushSave();
  if (store.syncStatus === 'synced') {
    showToast('Local state saved to server.');
  }
}