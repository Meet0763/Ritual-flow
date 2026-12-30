import { api } from './api.js';
import {
  cancelPendingSave,
  clearOfflineCache,
  clearOtherUsersCache,
  flushOnExit,
  flushSave,
  isNetworkError,
  loadRemoteState,
  mutateState,
  normalizeState,
  notify,
  onSessionExpired,
  persistOfflineCache,
  readOfflineCache,
  resetSessionState,
  resolveConflictForceLocal,
  resolveConflictUseServer,
  showToast,
  store,
  subscribe,
  syncOfflineQueue
} from './state.js';
import { escapeHtml, isPlainObject } from './utils.js';
import { initBoard, openHabitModal, renderBoard } from './board.js';
import { initCalendar, openGoalModal, renderCalendar } from './calendar.js';
import { initPomodoro, renderPomodoroSelectors, resetPomodoro, setPopoverOpen } from './pomodoro.js';
import { initAnalytics, renderAnalytics } from './analytics.js';
import { initDiary, openDiaryModal, renderDiary } from './diary.js';
import { closePalette, initPalette } from './palette.js';
import { initReminders, resetReminders } from './reminders.js';
import { initRitual, openRitualModal, renderRitualStatus } from './ritual.js';

let authMode = 'login';
let deferredInstallPrompt = null;
let icalFeedEnabled = false;

function setAuthMode(mode) {
  authMode = mode;
  const loginTab = document.getElementById('tabLogin');
  const regTab = document.getElementById('tabRegister');
  loginTab.classList.toggle('active', mode === 'login');
  loginTab.setAttribute('aria-selected', String(mode === 'login'));
  regTab.classList.toggle('active', mode === 'register');
  regTab.setAttribute('aria-selected', String(mode === 'register'));
  document.getElementById('registerFields').classList.toggle('hidden', mode === 'login');
  document.getElementById('authSubmitBtn').textContent =
    mode === 'login' ? 'Sign In' : 'Create Private Account';
  document.getElementById('authPassword').autocomplete =
    mode === 'login' ? 'current-password' : 'new-password';
  document.getElementById('authError').classList.add('hidden');
}

function showAuthError(msg) {
  const el = document.getElementById('authError');
  el.textContent = msg;
  el.classList.remove('hidden');
}

function closeMenus() {
  document.getElementById('quickAddMenu')?.classList.add('hidden');
  document.getElementById('quickAddBtn')?.setAttribute('aria-expanded', 'false');
  document.getElementById('accountMenu')?.classList.add('hidden');
  document.getElementById('accountMenuBtn')?.setAttribute('aria-expanded', 'false');
}

function clearIcalSecret() {
  const urlInput = document.getElementById('icalUrlInput');
  const copyBox = document.getElementById('icalCopyBox');
  if (urlInput) urlInput.value = '';
  if (copyBox) copyBox.classList.add('hidden');
}

function clearRenderedPrivateDom() {
  closeMenus();
  closePalette();
  clearIcalSecret();
  setPopoverOpen(false);
  document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
  document.getElementById('pomoSessionNoteWrap')?.classList.add('hidden');
  [
    'backupList',
    'routinePills',
    'todayCard',
    'tomorrowCard',
    'boardContainer',
    'scheduleWeekStrip',
    'scheduleGroups',
    'homeRateBars',
    'calFilterPills',
    'calendarGridWrap',
    'statsBentoTop',
    'heatmapContainer',
    'statsInsightsCard',
    'weeklyReviewCard',
    'weekdayStatsContainer',
    'habitStrengthList',
    'diaryFilterPills',
    'diaryList',
    'goalSubtasksList',
    'ritualTopList',
    'ritualOverdueList',
    'palettePreview',
    'paletteResults'
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = '';
  });
  [
    'icalUrlInput',
    'paletteInput',
    'ritualNoteInput',
    'pomoSessionNoteInput',
    'globalSearchInput',
    'goalSubtaskAddInput'
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  icalFeedEnabled = false;
}

function renderShell() {
  const isAuthed = Boolean(store.user);
  document.getElementById('authView').classList.toggle('hidden', isAuthed);
  document.getElementById('appShell').classList.toggle('hidden', !isAuthed);
  if (!isAuthed) {
    clearRenderedPrivateDom();
    return;
  }

  const displayName = store.user.displayName || store.user.username;
  document.getElementById('userBadge').textContent = displayName;
  const avatarEl = document.getElementById('avatarCircle');
  if (avatarEl) {
    const initial = Array.from((store.user.avatar || displayName || 'A').trim())[0] || 'A';
    avatarEl.textContent = initial.toUpperCase();
  }

  const syncEl = document.getElementById('syncStatus');
  const syncMap = {
    synced: { text: `Synced v${store.version}`, cls: 'pill pill-ok' },
    saving: { text: 'Saving…', cls: 'pill pill-warn' },
    queued: { text: 'Offline · Unsaved', cls: 'pill pill-warn' },
    offline: { text: 'Offline · Cached', cls: 'pill pill-warn' },
    conflict: { text: 'Conflict', cls: 'pill pill-danger' },
    error: { text: 'Sync Error', cls: 'pill pill-danger' }
  }[store.syncStatus] || { text: 'Synced', cls: 'pill pill-ok' };

  syncEl.textContent = syncMap.text;
  syncEl.className = syncMap.cls;

  ['board', 'calendar', 'analytics', 'diary'].forEach((tab) => {
    document.getElementById(`view-${tab}`)?.classList.toggle('hidden', store.activeTab !== tab);
  });
  document.querySelectorAll('.nav-tab[data-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === store.activeTab);
  });
  document.querySelectorAll('.mob-nav-btn[data-mob]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mob === store.activeTab);
  });

  document.getElementById('conflictModal').classList.toggle('hidden', !store.conflict);

  renderPomodoroSelectors();
  renderRitualStatus();
  if (store.activeTab === 'board') renderBoard();
  if (store.activeTab === 'calendar') renderCalendar();
  if (store.activeTab === 'analytics') renderAnalytics();
  if (store.activeTab === 'diary') renderDiary();
}

function updateIcalUi({ enabled, createdAt = null, offline = false }) {
  const badgeEl = document.getElementById('icalStatusBadge');
  const genBtn = document.getElementById('icalGenerateBtn');
  const revokeBtn = document.getElementById('icalRevokeBtn');
  if (!badgeEl || !genBtn || !revokeBtn) return;

  icalFeedEnabled = Boolean(enabled);

  if (offline) {
    badgeEl.textContent = 'Offline — reconnect to manage feed';
    badgeEl.className = 'pill pill-warn';
    genBtn.disabled = true;
    revokeBtn.disabled = true;
    revokeBtn.classList.add('hidden');
    return;
  }

  genBtn.disabled = false;
  revokeBtn.disabled = false;
  if (enabled) {
    const dateNote = createdAt ? ` · ${new Date(createdAt).toLocaleDateString()}` : '';
    badgeEl.textContent = `Active feed${dateNote}`;
    badgeEl.className = 'pill pill-ok';
    genBtn.textContent = 'Rotate Feed URL';
    revokeBtn.classList.remove('hidden');
  } else {
    badgeEl.textContent = 'Not enabled';
    badgeEl.className = 'pill';
    genBtn.textContent = 'Generate Feed URL';
    revokeBtn.classList.add('hidden');
  }
}

async function openIcalModal() {
  closeMenus();
  setPopoverOpen(false);
  clearIcalSecret();

  const modal = document.getElementById('icalModal');
  const badgeEl = document.getElementById('icalStatusBadge');
  const genBtn = document.getElementById('icalGenerateBtn');
  const revokeBtn = document.getElementById('icalRevokeBtn');
  if (!modal || !badgeEl || !genBtn || !revokeBtn) return;

  modal.classList.remove('hidden');
  if (!navigator.onLine) {
    updateIcalUi({ enabled: false, offline: true });
    return;
  }

  badgeEl.textContent = 'Checking…';
  badgeEl.className = 'pill';
  genBtn.disabled = true;
  revokeBtn.disabled = true;

  try {
    const status = await api.getIcalStatus();
    updateIcalUi({ enabled: status.enabled, createdAt: status.createdAt });
  } catch (err) {
    badgeEl.textContent = err.message || 'Unable to load feed status';
    badgeEl.className = 'pill pill-danger';
    genBtn.disabled = false;
    revokeBtn.classList.add('hidden');
  }
}

async function openBackupModal() {
  closeMenus();
  const modal = document.getElementById('backupModal');
  const listEl = document.getElementById('backupList');
  modal.classList.remove('hidden');

  if (!navigator.onLine) {
    listEl.innerHTML =
      '<p class="muted sm-text">You are offline. Server snapshots are available once reconnected, or use Export JSON below.</p>';
    return;
  }

  listEl.innerHTML = '<p class="muted sm-text">Loading snapshots…</p>';

  try {
    const { backups } = await api.listBackups();
    if (!backups.length) {
      listEl.innerHTML =
        '<p class="muted sm-text">No snapshots yet. Click Take Snapshot Now to create one.</p>';
      return;
    }

    listEl.innerHTML = backups
      .map((b) => {
        const dateStr = new Date(b.createdAt).toLocaleString();
        const kb = Math.max(1, Math.round((b.bytes || 0) / 1024));
        return `
          <div class="backup-row">
            <div>
              <strong>${escapeHtml(b.label)}</strong>
              <div class="habit-meta">${escapeHtml(dateStr)} · ${kb} KB</div>
            </div>
            <button class="btn btn-ghost sm" data-restore-id="${escapeHtml(String(b.id))}" type="button">Restore</button>
          </div>
        `;
      })
      .join('');
  } catch (err) {
    listEl.innerHTML = `<p class="error-box">${escapeHtml(err.message)}</p>`;
  }
}

async function enterApp(user) {
  clearOtherUsersCache(user.id);
  store.user = user;

  const cached = readOfflineCache(user.id);
  if (cached && cached.dirty) {
    store.state = cached.state;
    store.version = cached.version;
    store.updatedAt = cached.updatedAt;
    store.dirty = true;
    notify();
    await flushSave();
    return;
  }

  try {
    await loadRemoteState();
  } catch (err) {
    if (isNetworkError(err) && cached) {
      store.state = cached.state;
      store.version = cached.version;
      store.updatedAt = cached.updatedAt;
      store.dirty = false;
      store.syncStatus = 'offline';
      notify();
      showToast('Loaded offline cache. Changes will sync when reconnected.');
      return;
    }
    resetSessionState();
    notify();
    throw err;
  }
}

function initAuth() {
  document.getElementById('tabLogin').addEventListener('click', () => setAuthMode('login'));
  document.getElementById('tabRegister').addEventListener('click', () => setAuthMode('register'));

  document.getElementById('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById('authSubmitBtn');
    if (submitBtn.disabled) return;
    document.getElementById('authError').classList.add('hidden');
    const username = document.getElementById('authUsername').value.trim();
    const password = document.getElementById('authPassword').value;

    submitBtn.disabled = true;
    try {
      const res =
        authMode === 'login'
          ? await api.login(username, password)
          : await api.register({
              username,
              password,
              displayName: document.getElementById('authDisplayName').value.trim() || username,
              avatar: document.getElementById('authAvatar').value.trim() || 'A'
            });
      document.getElementById('authPassword').value = '';
      document.getElementById('authUsername').value = '';
      document.getElementById('authDisplayName').value = '';
      await enterApp(res.user);
      showToast(`Signed in as ${res.user.displayName}`);
    } catch (err) {
      showAuthError(err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.getElementById('logoutBtn').addEventListener('click', async () => {
    const prevUserId = store.user?.id;
    await api.logout().catch(() => {});
    clearOfflineCache(prevUserId);
    resetReminders();
    resetPomodoro();
    resetSessionState();
    notify();
    showToast('Signed out.');
  });
}

function initPwaAndNetwork() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  const installBtn = document.getElementById('installAppBtn');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    installBtn?.classList.remove('hidden');
  });

  installBtn?.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    closeMenus();
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installBtn.classList.add('hidden');
  });

  window.addEventListener('online', () => {
    showToast('Back online — syncing…');
    syncOfflineQueue();
  });

  window.addEventListener('offline', () => {
    store.syncStatus = store.dirty ? 'queued' : 'offline';
    notify();
    showToast('Offline mode active. Changes are queued locally.');
  });

  window.addEventListener('pagehide', () => {
    flushOnExit();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushOnExit();
    }
  });

  document.getElementById('syncStatus')?.addEventListener('click', () => {
    if (['offline', 'queued', 'error'].includes(store.syncStatus)) {
      syncOfflineQueue();
    }
  });
}

function initIcalModal() {
  document.getElementById('openIcalBtn')?.addEventListener('click', openIcalModal);
  document.getElementById('calIcalBtn')?.addEventListener('click', openIcalModal);

  document.getElementById('icalGenerateBtn')?.addEventListener('click', async () => {
    if (icalFeedEnabled) {
      const ok = confirm(
        'Rotate Calendar Feed URL? The previous subscription URL will stop working immediately.'
      );
      if (!ok) return;
    }

    const genBtn = document.getElementById('icalGenerateBtn');
    const urlInput = document.getElementById('icalUrlInput');
    const copyBox = document.getElementById('icalCopyBox');
    if (!genBtn || !urlInput || !copyBox) return;

    genBtn.disabled = true;
    try {
      const res = await api.rotateIcalToken();
      urlInput.value = res.url || '';
      copyBox.classList.remove('hidden');
      updateIcalUi({ enabled: true, createdAt: res.createdAt });
      showToast('Feed URL generated. Copy it now — shown once.');
    } catch (err) {
      showToast(err.message || 'Could not generate feed URL.');
    } finally {
      genBtn.disabled = false;
    }
  });

  document.getElementById('icalCopyBtn')?.addEventListener('click', async () => {
    const urlInput = document.getElementById('icalUrlInput');
    const url = urlInput?.value || '';
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      showToast('Calendar feed URL copied.');
    } catch {
      urlInput.focus();
      urlInput.select();
      showToast('Select and copy the URL manually.');
    }
  });

  document.getElementById('icalRevokeBtn')?.addEventListener('click', async () => {
    const ok = confirm('Revoke your Calendar Feed? Any subscribed calendar apps will stop syncing.');
    if (!ok) return;
    const revokeBtn = document.getElementById('icalRevokeBtn');
    if (revokeBtn) revokeBtn.disabled = true;
    try {
      await api.revokeIcalToken();
      clearIcalSecret();
      updateIcalUi({ enabled: false });
      showToast('Calendar feed revoked.');
    } catch (err) {
      showToast(err.message || 'Could not revoke feed.');
    } finally {
      if (revokeBtn) revokeBtn.disabled = false;
    }
  });
}

function initGlobalControls() {
  document.getElementById('homeLogoBtn')?.addEventListener('click', () => {
    store.activeTab = 'board';
    notify();
  });

  document.querySelectorAll('.nav-tab[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeMenus();
      store.activeTab = btn.dataset.tab;
      notify();
    });
  });

  // Search input filters active view live
  document.getElementById('globalSearchInput')?.addEventListener('input', (e) => {
    store.searchQuery = e.target.value;
    if (store.activeTab === 'board') renderBoard();
    if (store.activeTab === 'calendar') renderCalendar();
    if (store.activeTab === 'diary') renderDiary();
  });

  // Quick Add menu
  const quickAddBtn = document.getElementById('quickAddBtn');
  const quickAddMenu = document.getElementById('quickAddMenu');
  quickAddBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = quickAddMenu.classList.contains('hidden');
    closeMenus();
    setPopoverOpen(false);
    quickAddMenu.classList.toggle('hidden', !isHidden);
    quickAddBtn.setAttribute('aria-expanded', String(isHidden));
  });
  quickAddMenu?.addEventListener('click', (e) => {
    const item = e.target.closest('[data-quick-add]');
    if (!item) return;
    closeMenus();
    const kind = item.dataset.quickAdd;
    if (kind === 'habit') openHabitModal(null);
    else if (kind === 'goal') openGoalModal(null, store.selectedDate);
    else if (kind === 'note') openDiaryModal(null);
  });

  // Account dropdown
  const accountBtn = document.getElementById('accountMenuBtn');
  const accountMenu = document.getElementById('accountMenu');
  accountBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = accountMenu.classList.contains('hidden');
    closeMenus();
    setPopoverOpen(false);
    accountMenu.classList.toggle('hidden', !isHidden);
    accountBtn.setAttribute('aria-expanded', String(isHidden));
  });

  document.getElementById('accountRitualBtn')?.addEventListener('click', () => {
    closeMenus();
    openRitualModal();
  });

  document.getElementById('mobileBottomNav')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-mob]');
    if (!btn) return;
    closeMenus();
    const target = btn.dataset.mob;
    if (target === 'add') {
      if (store.activeTab === 'calendar') openGoalModal(null);
      else if (store.activeTab === 'diary') openDiaryModal(null);
      else openHabitModal(null);
    } else {
      store.activeTab = target;
      notify();
    }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#quickAddBtn') && !e.target.closest('#quickAddMenu')) {
      quickAddMenu?.classList.add('hidden');
      quickAddBtn?.setAttribute('aria-expanded', 'false');
    }
    if (!e.target.closest('#accountMenuBtn') && !e.target.closest('#accountMenu')) {
      accountMenu?.classList.add('hidden');
      accountBtn?.setAttribute('aria-expanded', 'false');
    }
    const closeBtn = e.target.closest('[data-close]');
    if (closeBtn) {
      const targetId = closeBtn.dataset.close;
      if (targetId === 'icalModal') clearIcalSecret();
      document.getElementById(targetId)?.classList.add('hidden');
      return;
    }
    if (e.target.classList.contains('modal-backdrop') && e.target.id !== 'conflictModal') {
      if (e.target.id === 'icalModal') clearIcalSecret();
      e.target.classList.add('hidden');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeMenus();
      clearIcalSecret();
      document.querySelectorAll('.modal-backdrop:not(#conflictModal)').forEach((m) => {
        m.classList.add('hidden');
      });
    }
  });

  document.getElementById('openBackupsBtn').addEventListener('click', openBackupModal);

  document.getElementById('createSnapshotBtn').addEventListener('click', async () => {
    try {
      await api.createBackup('Manual snapshot');
      showToast('Snapshot saved.');
      await openBackupModal();
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('backupList').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-restore-id]');
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    try {
      cancelPendingSave();
      const res = await api.restoreBackup(Number(btn.dataset.restoreId));
      store.state = normalizeState(res.state);
      store.version = res.version;
      store.updatedAt = res.updatedAt;
      store.dirty = false;
      store.syncStatus = 'synced';
      persistOfflineCache();
      notify();
      document.getElementById('backupModal').classList.add('hidden');
      showToast('Snapshot restored (pre-restore safety copy saved).');
    } catch (err) {
      btn.disabled = false;
      showToast(err.message);
    }
  });

  document.getElementById('exportJsonBtn').addEventListener('click', () => {
    if (!store.user) return;
    const blob = new Blob([JSON.stringify(store.state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ritualflow-${store.user.username}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById('importJsonInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const raw = JSON.parse(text);
      if (
        !isPlainObject(raw) ||
        (!Array.isArray(raw.habits) && !Array.isArray(raw.calendarGoals) && !Array.isArray(raw.goals))
      ) {
        showToast('Invalid backup format: expected habits or calendarGoals array.');
        return;
      }
      const parsed = normalizeState(raw);
      const proceed = confirm(
        `Replace current data with ${parsed.habits.length} habit(s), ${parsed.calendarGoals.length} task(s), and ${parsed.diaryNotes.length} note(s)?`
      );
      if (!proceed) return;

      await api.createBackup('Pre-import safety snapshot').catch(() => {});
      mutateState(
        (s) => {
          for (const key of Object.keys(s)) delete s[key];
          Object.assign(s, parsed);
        },
        { immediate: true }
      );
      document.getElementById('backupModal').classList.add('hidden');
      showToast('JSON imported and saved.');
    } catch {
      showToast('Invalid JSON file.');
    } finally {
      e.target.value = '';
    }
  });

  document.getElementById('conflictUseServerBtn').addEventListener('click', resolveConflictUseServer);
  document.getElementById('conflictForceLocalBtn').addEventListener('click', resolveConflictForceLocal);

  window.addEventListener('beforeunload', (e) => {
    if (store.syncStatus === 'saving') {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

async function boot() {
  initAuth();
  initPwaAndNetwork();
  initGlobalControls();
  initIcalModal();
  initPomodoro();
  initBoard();
  initCalendar();
  initAnalytics();
  initDiary();
  initRitual();
  initPalette();
  initReminders();
  onSessionExpired(() => {
    resetReminders();
    resetPomodoro();
  });
  subscribe(renderShell);

  try {
    const { user } = await api.me();
    await enterApp(user);
  } catch (err) {
    if (isNetworkError(err)) {
      const cached = readOfflineCache();
      if (cached) {
        store.user = cached.user;
        store.state = cached.state;
        store.version = cached.version;
        store.updatedAt = cached.updatedAt;
        store.dirty = cached.dirty;
        store.syncStatus = cached.dirty ? 'queued' : 'offline';
        notify();
        showToast('Loaded offline cache. Changes will sync when reconnected.');
        return;
      }
    }
    notify();
  }
}

boot();
