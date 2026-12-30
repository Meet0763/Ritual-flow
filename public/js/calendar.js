import { mutateState, notify, showToast, store } from './state.js';
import { startFocusForGoal } from './pomodoro.js';
import {
  addDays,
  escapeHtml,
  formatMonthYear,
  formatShortDate,
  formatTime12h,
  getNextRecurrenceDate,
  getStartOfWeekMonday,
  parseDateKey,
  rollOverdueGoals,
  toDateKey,
  uid
} from './utils.js';

const CHECK_SVG =
  '<svg viewBox="0 0 16 16" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 5"/></svg>';
const VALID_RECURRENCES = new Set(['', 'daily', 'weekdays', 'weekly', 'monthly']);
const MAX_SUBTASKS = 25;
const MAX_SUBTASK_TITLE = 120;
const MAX_VIRTUAL_PREVIEWS = 60;

let modalSubtasks = [];

function clampCodePoints(str, max) {
  return Array.from(String(str || '')).slice(0, max).join('');
}

export function toggleGoalWithRecurrence(goalId) {
  let spawnedDate = '';
  let nextDone = false;

  mutateState((s) => {
    const g = s.calendarGoals.find((item) => item.id === goalId);
    if (!g) return;
    g.done = !g.done;
    nextDone = g.done;

    if (g.done && g.recurrence && VALID_RECURRENCES.has(g.recurrence)) {
      const candidate = getNextRecurrenceDate(g.date, g.recurrence);
      if (candidate) {
        const normTitle = g.title.trim().toLowerCase();
        const exists = s.calendarGoals.some(
          (item) => item.date === candidate && item.title.trim().toLowerCase() === normTitle
        );
        if (!exists) {
          const clonedSubtasks = Array.isArray(g.subtasks)
            ? g.subtasks.map((st) => ({ id: uid('sub'), title: st.title, done: false }))
            : [];
          s.calendarGoals.push({
            id: uid('goal'),
            title: g.title,
            category: g.category || 'Study',
            date: candidate,
            time: g.time || '',
            notes: g.notes || '',
            recurrence: g.recurrence,
            subtasks: clonedSubtasks,
            priority: false,
            ritualDate: '',
            done: false,
            pomodoros: 0
          });
          spawnedDate = candidate;
        }
      }
    }
  });

  if (spawnedDate) {
    showToast(`Next occurrence scheduled for ${formatShortDate(spawnedDate)}.`);
  }
  return { done: nextDone, spawnedDate };
}

function groupGoalsByDate(today) {
  const q = (store.searchQuery || '').trim().toLowerCase();
  const filter = store.calendarFilter || 'all';
  const map = new Map();

  for (const g of store.state.calendarGoals) {
    if (q && !`${g.title} ${g.category} ${g.notes}`.toLowerCase().includes(q)) continue;
    if (filter === 'open' && g.done) continue;
    if (filter === 'done' && !g.done) continue;
    if (filter === 'overdue' && (g.done || g.date >= today)) continue;

    if (!map.has(g.date)) map.set(g.date, []);
    map.get(g.date).push(g);
  }

  for (const list of map.values()) {
    list.sort((a, b) => Number(a.done) - Number(b.done) || (a.time || '23:59').localeCompare(b.time || '23:59'));
  }
  return map;
}

function buildVirtualPreviews(gridStart, gridEnd) {
  const filter = store.calendarFilter || 'all';
  const map = new Map();
  if (filter === 'done' || filter === 'overdue') return map;

  const q = (store.searchQuery || '').trim().toLowerCase();
  const realKeys = new Set(
    store.state.calendarGoals.map((g) => `${g.title.trim().toLowerCase()}|${g.date}`)
  );
  const virtualKeys = new Set();
  let total = 0;

  for (const g of store.state.calendarGoals) {
    if (total >= MAX_VIRTUAL_PREVIEWS) break;
    if (g.done || !g.recurrence || !VALID_RECURRENCES.has(g.recurrence)) continue;
    if (q && !`${g.title} ${g.category} ${g.notes}`.toLowerCase().includes(q)) continue;

    const normTitle = g.title.trim().toLowerCase();
    let cursor = getNextRecurrenceDate(g.date, g.recurrence);
    let guard = 0;
    while (cursor && cursor <= gridEnd && total < MAX_VIRTUAL_PREVIEWS && guard < 400) {
      guard += 1;
      if (cursor >= gridStart) {
        const key = `${normTitle}|${cursor}`;
        if (!realKeys.has(key) && !virtualKeys.has(key)) {
          virtualKeys.add(key);
          if (!map.has(cursor)) map.set(cursor, []);
          map.get(cursor).push({
            parentId: g.id,
            title: g.title,
            time: g.time || '',
            category: g.category || '',
            recurrence: g.recurrence
          });
          total += 1;
        }
      }
      cursor = getNextRecurrenceDate(cursor, g.recurrence);
    }
  }
  return map;
}

function renderModalSubtasks() {
  const listEl = document.getElementById('goalSubtasksList');
  if (!listEl) return;
  if (!modalSubtasks.length) {
    listEl.innerHTML = '<div class="muted sm-text">No sub-tasks yet.</div>';
    return;
  }
  listEl.innerHTML = modalSubtasks
    .map(
      (st) => `
        <div class="goal-subtask-row">
          <label class="inline-check goal-subtask-check">
            <input type="checkbox" data-sub-toggle="${escapeHtml(st.id)}" ${st.done ? 'checked' : ''} />
            <span class="goal-subtask-title ${st.done ? 'done' : ''}">${escapeHtml(st.title)}</span>
          </label>
          <button class="btn-icon xs" data-sub-del="${escapeHtml(st.id)}" type="button" aria-label="${escapeHtml(`Remove ${st.title}`)}">✕</button>
        </div>
      `
    )
    .join('');
}

function addModalSubtask() {
  const input = document.getElementById('goalSubtaskAddInput');
  if (!input) return;
  const title = clampCodePoints(input.value.trim(), MAX_SUBTASK_TITLE);
  if (!title) return;
  if (modalSubtasks.length >= MAX_SUBTASKS) {
    showToast(`Maximum ${MAX_SUBTASKS} sub-tasks per task.`);
    return;
  }
  modalSubtasks.push({ id: uid('sub'), title, done: false });
  input.value = '';
  renderModalSubtasks();
  input.focus();
}

export function openGoalModal(goalId = null, defaultDate = store.selectedDate) {
  const modal = document.getElementById('goalModal');
  const title = document.getElementById('goalModalTitle');
  const delBtn = document.getElementById('deleteGoalBtn');
  const focusBtn = document.getElementById('goalFocusBtn');
  if (!modal) return;

  const goal = goalId ? store.state.calendarGoals.find((g) => g.id === goalId) : null;
  const today = toDateKey();

  document.getElementById('goalIdInput').value = goal ? goal.id : '';
  document.getElementById('goalTitleInput').value = goal ? goal.title : '';
  document.getElementById('goalCategoryInput').value = goal ? goal.category : 'Study';
  document.getElementById('goalDateInput').value = goal ? goal.date : defaultDate;
  document.getElementById('goalTimeInput').value = goal ? goal.time || '' : '';
  document.getElementById('goalNotesInput').value = goal ? goal.notes : '';

  const recEl = document.getElementById('goalRecurrenceInput');
  if (recEl) recEl.value = goal?.recurrence && VALID_RECURRENCES.has(goal.recurrence) ? goal.recurrence : '';

  const priEl = document.getElementById('goalPriorityInput');
  if (priEl) {
    priEl.checked = Boolean(
      goal?.priority && (goal.ritualDate === today || goal.ritualDate === goal.date || !goal.ritualDate)
    );
  }

  const subInput = document.getElementById('goalSubtaskAddInput');
  if (subInput) subInput.value = '';

  modalSubtasks = Array.isArray(goal?.subtasks)
    ? goal.subtasks.map((st) => ({ id: st.id || uid('sub'), title: st.title, done: Boolean(st.done) }))
    : [];
  renderModalSubtasks();

  title.textContent = goal ? 'Edit Task' : 'Add Task';
  delBtn.classList.toggle('hidden', !goal);
  focusBtn?.classList.toggle('hidden', !goal || goal.done);
  modal.classList.remove('hidden');
}

function renderFilterPills() {
  const wrap = document.getElementById('calFilterPills');
  if (!wrap) return;
  const active = store.calendarFilter || 'all';
  const tabs = [
    ['all', 'All'],
    ['open', 'Open'],
    ['overdue', 'Overdue'],
    ['done', 'Done']
  ];
  wrap.innerHTML = tabs
    .map(
      ([val, label]) =>
        `<button class="filter-pill ${active === val ? 'active' : ''}" data-cal-filter="${val}" type="button">${label}</button>`
    )
    .join('');
}

export function renderCalendar() {
  renderFilterPills();

  const wrap = document.getElementById('calendarGridWrap');
  const monthLabel = document.getElementById('monthLabel');
  if (!wrap) return;

  const today = toDateKey();
  const goalsByDate = groupGoalsByDate(today);
  const year = store.selectedMonth.getFullYear();
  const month = store.selectedMonth.getMonth();
  if (monthLabel) {
    monthLabel.textContent = formatMonthYear(store.selectedMonth);
  }

  const firstOfMonth = new Date(year, month, 1);
  const gridStart = getStartOfWeekMonday(firstOfMonth);
  const row6Start = addDays(gridStart, 35);
  const needsSixRows = Number(row6Start.slice(5, 7)) === month + 1;
  const cells = Array.from({ length: needsSixRows ? 42 : 35 }, (_, i) => addDays(gridStart, i));
  const virtualByDate = buildVirtualPreviews(cells[0], cells[cells.length - 1]);
  const dows = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  wrap.innerHTML = `
    <div class="clean-cal-grid">
      ${dows.map((d) => `<div class="clean-cal-dow">${d}</div>`).join('')}
      ${cells
        .map((dateKey) => {
          const inMonth = Number(dateKey.slice(5, 7)) === month + 1;
          const items = goalsByDate.get(dateKey) || [];
          const virtuals = virtualByDate.get(dateKey) || [];

          const realChips = items
            .map((g) => {
              const cls = g.done ? 'done' : dateKey < today ? 'overdue' : dateKey === today ? 'today-task' : '';
              const timeText = g.time ? formatTime12h(g.time) : '';
              const subtasks = Array.isArray(g.subtasks) ? g.subtasks : [];
              const subDone = subtasks.filter((st) => st.done).length;
              const isTop = Boolean(g.priority && g.ritualDate === today && !g.done);
              const tip = [g.title, timeText, g.category, g.recurrence ? `repeats ${g.recurrence}` : '', g.notes]
                .filter(Boolean)
                .join(' · ');

              return `
                <div class="cal-task-chip ${cls}" data-action="edit-goal" data-id="${escapeHtml(g.id)}" title="${escapeHtml(tip)}">
                  <button class="cal-task-check" data-action="toggle-goal" data-id="${escapeHtml(g.id)}" aria-label="${escapeHtml(`Toggle ${g.title}`)}" type="button">${g.done ? CHECK_SVG : ''}</button>
                  <div class="cal-task-body">
                    ${timeText ? `<span class="cal-task-time">${escapeHtml(timeText)}</span>` : ''}
                    <span class="cal-task-text">
                      ${isTop ? '<span class="cal-priority-dot" title="Top priority today" aria-label="Top priority"></span>' : ''}
                      ${escapeHtml(g.title)}
                      ${g.recurrence ? `<span class="cal-recur-badge" title="${escapeHtml(`Repeats ${g.recurrence}`)}">↻</span>` : ''}
                      ${subtasks.length > 0 ? `<span class="cal-subtask-count">${subDone}/${subtasks.length}</span>` : ''}
                    </span>
                  </div>
                </div>
              `;
            })
            .join('');

          const virtualChips = virtuals
            .map((v) => {
              const timeText = v.time ? formatTime12h(v.time) : '';
              const tip = `Recurring preview (${v.recurrence}) — click to edit series`;
              return `
                <div class="cal-task-chip virtual" data-action="edit-goal" data-id="${escapeHtml(v.parentId)}" role="button" tabindex="0" title="${escapeHtml(tip)}">
                  <div class="cal-task-body">
                    ${timeText ? `<span class="cal-task-time">${escapeHtml(timeText)}</span>` : ''}
                    <span class="cal-task-text">${escapeHtml(v.title)} <span class="cal-recur-badge">↻</span></span>
                  </div>
                </div>
              `;
            })
            .join('');

          return `
            <div class="clean-cal-cell ${inMonth ? '' : 'other-month'} ${dateKey === today ? 'today' : ''}" data-cell-date="${escapeHtml(dateKey)}">
              <div class="clean-cal-top">
                <span class="clean-cal-num">${Number(dateKey.slice(8))}</span>
                ${items.length > 0 ? `<span class="clean-cal-count">${items.length}</span>` : ''}
              </div>
              <div class="clean-cal-tasks">${realChips}${virtualChips}</div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

export function initCalendar() {
  document.getElementById('prevMonthBtn')?.addEventListener('click', () => {
    store.selectedMonth = new Date(
      store.selectedMonth.getFullYear(),
      store.selectedMonth.getMonth() - 1,
      1
    );
    notify();
  });

  document.getElementById('nextMonthBtn')?.addEventListener('click', () => {
    store.selectedMonth = new Date(
      store.selectedMonth.getFullYear(),
      store.selectedMonth.getMonth() + 1,
      1
    );
    notify();
  });

  document.getElementById('todayMonthBtn')?.addEventListener('click', () => {
    const now = new Date();
    store.selectedMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    store.selectedDate = toDateKey(now);
    notify();
  });

  document.getElementById('calFilterPills')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-cal-filter]');
    if (!btn) return;
    store.calendarFilter = btn.dataset.calFilter;
    notify();
  });

  document.getElementById('addGoalBtn')?.addEventListener('click', () => {
    openGoalModal(null, store.selectedDate || toDateKey());
  });

  document.getElementById('rollOverdueBtn')?.addEventListener('click', () => {
    let moved = 0;
    mutateState((s) => {
      moved = rollOverdueGoals(s);
    });
    showToast(moved > 0 ? `Moved ${moved} overdue task${moved === 1 ? '' : 's'} to today.` : 'No overdue tasks to move.');
  });

  const gridWrap = document.getElementById('calendarGridWrap');
  gridWrap?.addEventListener('click', (e) => {
    const toggleBtn = e.target.closest('button[data-action="toggle-goal"]');
    if (toggleBtn) {
      e.stopPropagation();
      toggleGoalWithRecurrence(toggleBtn.dataset.id);
      return;
    }

    const chip = e.target.closest('[data-action="edit-goal"]');
    if (chip) {
      e.stopPropagation();
      openGoalModal(chip.dataset.id);
      return;
    }

    const cell = e.target.closest('[data-cell-date]');
    if (cell) {
      const dateKey = cell.dataset.cellDate;
      store.selectedDate = dateKey;
      openGoalModal(null, dateKey);
    }
  });

  gridWrap?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const chip = e.target.closest('[data-action="edit-goal"]');
    if (chip) {
      e.preventDefault();
      openGoalModal(chip.dataset.id);
    }
  });

  document.getElementById('goalSubtaskAddBtn')?.addEventListener('click', addModalSubtask);
  document.getElementById('goalSubtaskAddInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addModalSubtask();
    }
  });

  document.getElementById('goalSubtasksList')?.addEventListener('change', (e) => {
    const id = e.target.dataset.subToggle;
    if (!id) return;
    const st = modalSubtasks.find((item) => item.id === id);
    if (st) {
      st.done = e.target.checked;
      renderModalSubtasks();
    }
  });

  document.getElementById('goalSubtasksList')?.addEventListener('click', (e) => {
    const delBtn = e.target.closest('button[data-sub-del]');
    if (!delBtn) return;
    const id = delBtn.dataset.subDel;
    modalSubtasks = modalSubtasks.filter((item) => item.id !== id);
    renderModalSubtasks();
  });

  document.getElementById('goalFocusBtn')?.addEventListener('click', () => {
    const id = document.getElementById('goalIdInput').value;
    if (!id) return;
    document.getElementById('goalModal').classList.add('hidden');
    startFocusForGoal(id);
  });

  document.getElementById('goalForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('goalIdInput').value;
    const dateVal = document.getElementById('goalDateInput').value || store.selectedDate || toDateKey();
    const rawRec = document.getElementById('goalRecurrenceInput')?.value || '';
    const recurrence = VALID_RECURRENCES.has(rawRec) ? rawRec : '';
    const priority = Boolean(document.getElementById('goalPriorityInput')?.checked);

    const existingGoal = id ? store.state.calendarGoals.find((g) => g.id === id) : null;
    const keepTodayRitual =
      priority && existingGoal?.ritualDate === toDateKey() && existingGoal?.date === dateVal;
    const payload = {
      title: document.getElementById('goalTitleInput').value.trim(),
      category: document.getElementById('goalCategoryInput').value.trim() || 'Study',
      date: dateVal,
      time: document.getElementById('goalTimeInput').value || '',
      notes: document.getElementById('goalNotesInput').value.trim(),
      recurrence,
      priority,
      ritualDate: priority ? (keepTodayRitual ? toDateKey() : dateVal || toDateKey()) : '',
      subtasks: modalSubtasks.slice(0, MAX_SUBTASKS).map((st) => ({
        id: st.id || uid('sub'),
        title: clampCodePoints(st.title.trim(), MAX_SUBTASK_TITLE),
        done: Boolean(st.done)
      })).filter((st) => st.title)
    };
    if (!payload.title) return;

    mutateState((s) => {
      if (id) {
        const existing = s.calendarGoals.find((g) => g.id === id);
        if (existing) Object.assign(existing, payload);
      } else {
        s.calendarGoals.push({ id: uid('goal'), ...payload, done: false, pomodoros: 0 });
      }
    });

    store.selectedDate = payload.date;
    store.scheduleDate = payload.date;
    const goalDate = parseDateKey(payload.date);
    store.selectedMonth = new Date(goalDate.getFullYear(), goalDate.getMonth(), 1);
    document.getElementById('goalModal').classList.add('hidden');
    showToast(id ? 'Task updated.' : 'Task scheduled.');
  });

  document.getElementById('deleteGoalBtn')?.addEventListener('click', () => {
    const id = document.getElementById('goalIdInput').value;
    if (!id) return;
    const goal = store.state.calendarGoals.find((g) => g.id === id);
    if (!confirm(`Delete task "${goal?.title || 'this task'}"?`)) return;
    mutateState((s) => {
      s.calendarGoals = s.calendarGoals.filter((g) => g.id !== id);
    });
    document.getElementById('goalModal').classList.add('hidden');
    showToast('Task deleted.');
  });
}
