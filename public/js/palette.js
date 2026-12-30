import { mutateState, notify, showToast, store } from './state.js';
import { openHabitModal } from './board.js';
import { openGoalModal } from './calendar.js';
import { openDiaryModal } from './diary.js';
import { openRitualModal } from './ritual.js';
import { togglePomodoroTimer } from './pomodoro.js';
import {
  addDays,
  escapeHtml,
  formatShortDate,
  formatTime12h,
  getLogValue,
  isHabitDone,
  parseDateKey,
  parseQuickAdd,
  sortHabits,
  toDateKey,
  uid
} from './utils.js';

let initialized = false;
let currentItems = [];
let activeIndex = 0;

function slotFromTime(timeStr, fallback = 'anytime') {
  if (!timeStr || !/^\d{2}:\d{2}$/.test(timeStr)) return fallback;
  const hour = Number(timeStr.slice(0, 2));
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

function formatDateBadge(dateKey, todayKey) {
  if (dateKey === todayKey) return 'Today';
  if (dateKey === addDays(todayKey, 1)) return 'Tomorrow';
  return formatShortDate(dateKey);
}

function executeQuickAdd(parsed) {
  const title = parsed.title.trim();
  if (!title) return;
  const today = toDateKey();

  if (parsed.kind === 'habit') {
    const daysOfWeek = parsed.recurrence === 'weekdays' ? [1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6];
    mutateState((s) => {
      s.habits.push({
        id: uid('hab'),
        name: Array.from(title).slice(0, 80).join(''),
        emoji: '·',
        color: '#8fd6c6',
        dailyTarget: 1,
        weeklyGoal: Math.min(7, daysOfWeek.length),
        routine: slotFromTime(parsed.time, 'anytime'),
        time: parsed.time || '',
        miniFloor: '',
        daysOfWeek,
        sortOrder: Math.min(10000, s.habits.length),
        archived: false,
        logs: {}
      });
    });
    showToast(`Habit added: ${title}`);
    return;
  }

  if (parsed.kind === 'note') {
    mutateState((s) => {
      if (!Array.isArray(s.diaryNotes)) s.diaryNotes = [];
      s.diaryNotes.push({
        id: uid('note'),
        date: parsed.date || today,
        title: Array.from(title).slice(0, 80).join(''),
        body: '',
        createdAt: new Date().toISOString()
      });
    });
    showToast(`Diary note saved: ${title}`);
    return;
  }

  const targetDate = parsed.date || today;
  mutateState((s) => {
    s.calendarGoals.push({
      id: uid('goal'),
      title: Array.from(title).slice(0, 120).join(''),
      category: parsed.category || 'Study',
      date: targetDate,
      time: parsed.time || '',
      done: false,
      notes: '',
      pomodoros: 0,
      recurrence: parsed.recurrence || '',
      subtasks: [],
      priority: false,
      ritualDate: ''
    });
  });
  store.selectedDate = targetDate;
  store.scheduleDate = targetDate;
  const dt = parseDateKey(targetDate);
  store.selectedMonth = new Date(dt.getFullYear(), dt.getMonth(), 1);
  notify();
  showToast(`Task added for ${formatDateBadge(targetDate, today)}: ${title}`);
}

function toggleHabitToday(habitId) {
  const today = toDateKey();
  let nextLabel = '';
  mutateState((s) => {
    const habit = s.habits.find((h) => h.id === habitId);
    if (!habit) return;
    if (!habit.logs) habit.logs = {};
    const cur = getLogValue(habit, today);
    const target = Math.max(1, Number(habit.dailyTarget || 1));
    if (cur === 'skip' || cur === 0.5 || cur === 0) {
      habit.logs[today] = target;
      nextLabel = `Completed "${habit.name}"`;
    } else if (typeof cur === 'number' && cur < target) {
      habit.logs[today] = target;
      nextLabel = `Completed "${habit.name}"`;
    } else {
      habit.logs[today] = 0;
      nextLabel = `Unchecked "${habit.name}"`;
    }
  });
  if (nextLabel) showToast(nextLabel);
}

function getNavigationCommands() {
  return [
    {
      id: 'nav-board',
      section: 'Navigate',
      title: 'Home',
      meta: 'Dashboard & daily checklist',
      keywords: 'home board today dashboard tasks habits',
      badge: 'Go',
      run: () => {
        store.activeTab = 'board';
        notify();
      }
    },
    {
      id: 'nav-calendar',
      section: 'Navigate',
      title: 'Calendar',
      meta: 'Monthly task grid',
      keywords: 'calendar month schedule goals',
      badge: 'Go',
      run: () => {
        store.activeTab = 'calendar';
        notify();
      }
    },
    {
      id: 'nav-analytics',
      section: 'Navigate',
      title: 'Stats',
      meta: 'Heatmap, insights & weekly review',
      keywords: 'stats analytics heatmap insights review ema',
      badge: 'Go',
      run: () => {
        store.activeTab = 'analytics';
        notify();
      }
    },
    {
      id: 'nav-diary',
      section: 'Navigate',
      title: 'Diary',
      meta: 'Notes, check-ins & reviews',
      keywords: 'diary journal notes reflections',
      badge: 'Go',
      run: () => {
        store.activeTab = 'diary';
        notify();
      }
    },
    {
      id: 'cmd-ritual',
      section: 'Actions',
      title: 'Morning / Evening Ritual',
      meta: 'Daily check-in, priorities & overdue triage',
      keywords: 'ritual checkin mood energy morning evening priorities',
      badge: 'Open',
      run: () => openRitualModal()
    },
    {
      id: 'cmd-new-habit',
      section: 'Actions',
      title: 'New Habit',
      meta: 'Create a recurring habit',
      keywords: 'new add create habit',
      badge: 'Create',
      run: () => openHabitModal(null)
    },
    {
      id: 'cmd-new-goal',
      section: 'Actions',
      title: 'New Task',
      meta: 'Schedule a task or goal',
      keywords: 'new add create task goal',
      badge: 'Create',
      run: () => openGoalModal(null, store.selectedDate)
    },
    {
      id: 'cmd-new-note',
      section: 'Actions',
      title: 'New Diary Note',
      meta: 'Write a quick reflection',
      keywords: 'new add create diary note reflection',
      badge: 'Create',
      run: () => openDiaryModal(null)
    },
    {
      id: 'cmd-pomo',
      section: 'Actions',
      title: 'Toggle Focus Timer',
      meta: 'Start or pause Pomodoro block',
      keywords: 'focus timer pomodoro start pause block',
      badge: 'Timer',
      run: () => togglePomodoroTimer()
    },
    {
      id: 'cmd-ical',
      section: 'Actions',
      title: 'Calendar Feed (.ics)',
      meta: 'Subscribe from Apple / Google Calendar',
      keywords: 'ical ics calendar feed subscribe export',
      badge: 'Sync',
      run: () => document.getElementById('openIcalBtn')?.click()
    },
    {
      id: 'cmd-backups',
      section: 'Actions',
      title: 'Time Machine',
      meta: 'Snapshots & JSON import/export',
      keywords: 'time machine backup snapshot export import restore',
      badge: 'Data',
      run: () => document.getElementById('openBackupsBtn')?.click()
    }
  ];
}

function renderPreview(parsed, rawTrimmed, today) {
  const previewEl = document.getElementById('palettePreview');
  if (!previewEl) return;

  if (!rawTrimmed || !parsed.title) {
    previewEl.innerHTML = '';
    previewEl.classList.add('hidden');
    return;
  }

  const kindLabel = parsed.kind === 'habit' ? 'Habit' : parsed.kind === 'note' ? 'Note' : 'Task';
  const pills = [`<span class="palette-pill kind">${escapeHtml(kindLabel)}</span>`];
  if (parsed.kind !== 'habit' && parsed.date) {
    pills.push(`<span class="palette-pill">${escapeHtml(formatDateBadge(parsed.date, today))}</span>`);
  }
  if (parsed.time && parsed.kind !== 'note') {
    pills.push(`<span class="palette-pill">${escapeHtml(formatTime12h(parsed.time))}</span>`);
  }
  if (parsed.category && parsed.kind === 'goal') {
    pills.push(`<span class="palette-pill tag">#${escapeHtml(parsed.category)}</span>`);
  }
  if (parsed.recurrence && parsed.kind !== 'note') {
    const recMap = {
      daily: 'Daily',
      weekdays: 'Weekdays',
      weekly: 'Weekly',
      monthly: 'Monthly'
    };
    pills.push(`<span class="palette-pill rec">${escapeHtml(recMap[parsed.recurrence] || parsed.recurrence)}</span>`);
  }

  previewEl.innerHTML = pills.join('');
  previewEl.classList.remove('hidden');
}

function buildItems(rawQuery) {
  const today = toDateKey();
  const trimmed = rawQuery.trim();
  const q = trimmed.toLowerCase();
  const items = [];
  const parsed = trimmed ? parseQuickAdd(trimmed, today) : null;

  renderPreview(parsed || { title: '' }, trimmed, today);

  if (parsed && parsed.title) {
    const kindLabel = parsed.kind === 'habit' ? 'Habit' : parsed.kind === 'note' ? 'Note' : 'Task';
    const metaParts = [];
    if (parsed.kind !== 'habit' && parsed.date) metaParts.push(formatDateBadge(parsed.date, today));
    if (parsed.time && parsed.kind !== 'note') metaParts.push(formatTime12h(parsed.time));
    if (parsed.category && parsed.kind === 'goal') metaParts.push(`#${parsed.category}`);
    if (parsed.recurrence && parsed.kind !== 'note') metaParts.push(parsed.recurrence);

    items.push({
      id: 'quick-add',
      section: 'Quick Add',
      title: `Create ${kindLabel}: ${parsed.title}`,
      meta: metaParts.join(' · ') || 'Press Enter to add immediately',
      badge: 'Enter ↵',
      run: () => executeQuickAdd(parsed)
    });
  }

  const navMatches = getNavigationCommands().filter((cmd) => {
    if (!q) return true;
    return `${cmd.title} ${cmd.meta} ${cmd.keywords}`.toLowerCase().includes(q);
  });
  items.push(...navMatches);

  const activeHabits = sortHabits((store.state.habits || []).filter((h) => !h.archived));
  const habitMatches = activeHabits
    .filter((h) => !q || `${h.name} ${h.routine} ${h.miniFloor}`.toLowerCase().includes(q))
    .slice(0, q ? 6 : 3);

  for (const h of habitMatches) {
    const done = isHabitDone(h, today);
    const meta = [h.time ? formatTime12h(h.time) : h.routine, done ? 'Done today' : 'Click to toggle today']
      .filter(Boolean)
      .join(' · ');
    items.push({
      id: `habit-${h.id}`,
      section: 'Habits',
      title: h.name,
      meta,
      badge: done ? 'Undo' : 'Done',
      editHabitId: h.id,
      run: () => toggleHabitToday(h.id)
    });
  }

  const goalMatches = (store.state.calendarGoals || [])
    .filter((g) => !g.done)
    .filter((g) => !q || `${g.title} ${g.category} ${g.notes} ${g.date}`.toLowerCase().includes(q))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, q ? 6 : 3);

  for (const g of goalMatches) {
    const meta = [formatDateBadge(g.date, today), g.time ? formatTime12h(g.time) : '', g.category]
      .filter(Boolean)
      .join(' · ');
    items.push({
      id: `goal-${g.id}`,
      section: 'Open Tasks',
      title: g.title,
      meta,
      badge: 'Open',
      run: () => {
        store.selectedDate = g.date;
        store.scheduleDate = g.date;
        const dt = parseDateKey(g.date);
        store.selectedMonth = new Date(dt.getFullYear(), dt.getMonth(), 1);
        store.activeTab = 'calendar';
        notify();
        openGoalModal(g.id);
      }
    });
  }

  const noteMatches = [...(store.state.diaryNotes || [])]
    .filter((n) => !q || `${n.title} ${n.body} ${n.date}`.toLowerCase().includes(q))
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
    .slice(0, q ? 5 : 2);

  for (const n of noteMatches) {
    items.push({
      id: `note-${n.id}`,
      section: 'Diary',
      title: n.title,
      meta: formatShortDate(n.date),
      badge: 'View',
      run: () => {
        store.activeTab = 'diary';
        notify();
        openDiaryModal(n.id);
      }
    });
  }

  return items;
}

function renderResults() {
  const input = document.getElementById('paletteInput');
  const resultsEl = document.getElementById('paletteResults');
  if (!input || !resultsEl) return;

  currentItems = buildItems(input.value || '');
  if (activeIndex >= currentItems.length) activeIndex = Math.max(0, currentItems.length - 1);

  if (!currentItems.length) {
    resultsEl.innerHTML = '<div class="palette-empty muted sm-text">No matching commands or items.</div>';
    return;
  }

  let lastSection = '';
  const html = currentItems
    .map((item, idx) => {
      const heading =
        item.section !== lastSection
          ? `<div class="palette-group-label">${escapeHtml(item.section)}</div>`
          : '';
      lastSection = item.section;
      const isSelected = idx === activeIndex;
      const editBtn = item.editHabitId
        ? `<button class="tiny-chip palette-edit-btn" data-palette-edit-habit="${escapeHtml(item.editHabitId)}" type="button">Edit</button>`
        : '';
      return `
        ${heading}
        <div
          class="palette-item ${isSelected ? 'active' : ''} ${item.id === 'quick-add' ? 'quick-add' : ''}"
          data-palette-index="${idx}"
          role="option"
          aria-selected="${isSelected}"
          tabindex="-1"
        >
          <div class="palette-item-main">
            <div class="palette-item-title">${escapeHtml(item.title)}</div>
            ${item.meta ? `<div class="palette-item-meta">${escapeHtml(item.meta)}</div>` : ''}
          </div>
          <div class="palette-item-right">
            ${editBtn}
            <span class="palette-badge">${escapeHtml(item.badge)}</span>
          </div>
        </div>
      `;
    })
    .join('');

  resultsEl.innerHTML = html;
  resultsEl.querySelector('.palette-item.active')?.scrollIntoView({ block: 'nearest' });
}

function updateActiveHighlight() {
  const resultsEl = document.getElementById('paletteResults');
  if (!resultsEl) return;
  resultsEl.querySelectorAll('.palette-item').forEach((el) => {
    const idx = Number(el.dataset.paletteIndex);
    const active = idx === activeIndex;
    el.classList.toggle('active', active);
    el.setAttribute('aria-selected', String(active));
    if (active) el.scrollIntoView({ block: 'nearest' });
  });
}

function executeIndex(idx) {
  const item = currentItems[idx];
  if (!item) return;
  closePalette();
  item.run();
}

export function openPalette() {
  if (!store.user) return;
  const modal = document.getElementById('paletteModal');
  const input = document.getElementById('paletteInput');
  if (!modal || !input) return;

  document.getElementById('quickAddMenu')?.classList.add('hidden');
  document.getElementById('accountMenu')?.classList.add('hidden');
  document.getElementById('pomoPopover')?.classList.add('hidden');

  modal.classList.remove('hidden');
  activeIndex = 0;
  renderResults();
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

export function closePalette() {
  const modal = document.getElementById('paletteModal');
  const input = document.getElementById('paletteInput');
  const preview = document.getElementById('palettePreview');
  if (modal) modal.classList.add('hidden');
  if (input) input.value = '';
  if (preview) {
    preview.innerHTML = '';
    preview.classList.add('hidden');
  }
  activeIndex = 0;
  currentItems = [];
}

export function initPalette() {
  if (initialized) return;
  initialized = true;

  const modal = document.getElementById('paletteModal');
  const input = document.getElementById('paletteInput');
  const resultsEl = document.getElementById('paletteResults');
  const openBtn = document.getElementById('paletteOpenBtn');

  openBtn?.addEventListener('click', () => {
    openPalette();
  });

  input?.addEventListener('input', () => {
    activeIndex = 0;
    renderResults();
  });

  input?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!currentItems.length) return;
      activeIndex = (activeIndex + 1) % currentItems.length;
      updateActiveHighlight();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!currentItems.length) return;
      activeIndex = (activeIndex - 1 + currentItems.length) % currentItems.length;
      updateActiveHighlight();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (currentItems.length) executeIndex(activeIndex);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closePalette();
    }
  });

  resultsEl?.addEventListener('click', (e) => {
    const editBtn = e.target.closest('[data-palette-edit-habit]');
    if (editBtn) {
      e.stopPropagation();
      const id = editBtn.dataset.paletteEditHabit;
      closePalette();
      openHabitModal(id);
      return;
    }
    const row = e.target.closest('[data-palette-index]');
    if (row) {
      executeIndex(Number(row.dataset.paletteIndex));
    }
  });

  modal?.addEventListener('click', (e) => {
    if (e.target === modal || e.target.closest('[data-close="paletteModal"]')) {
      closePalette();
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      if (!store.user) return;
      e.preventDefault();
      if (modal && !modal.classList.contains('hidden')) closePalette();
      else openPalette();
    } else if (e.key === 'Escape' && modal && !modal.classList.contains('hidden')) {
      closePalette();
    }
  });
}
