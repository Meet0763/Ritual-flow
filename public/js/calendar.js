import { mutateState, notify, showToast, store } from './state.js';
import { startFocusForGoal } from './pomodoro.js';
import {
  addDays,
  escapeHtml,
  formatMonthYear,
  formatTime12h,
  getStartOfWeekMonday,
  parseDateKey,
  rollOverdueGoals,
  toDateKey,
  uid
} from './utils.js';

const CHECK_SVG =
  '<svg viewBox="0 0 16 16" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 5"/></svg>';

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

export function openGoalModal(goalId = null, defaultDate = store.selectedDate) {
  const modal = document.getElementById('goalModal');
  const title = document.getElementById('goalModalTitle');
  const delBtn = document.getElementById('deleteGoalBtn');
  const focusBtn = document.getElementById('goalFocusBtn');
  if (!modal) return;

  const goal = goalId ? store.state.calendarGoals.find((g) => g.id === goalId) : null;

  document.getElementById('goalIdInput').value = goal ? goal.id : '';
  document.getElementById('goalTitleInput').value = goal ? goal.title : '';
  document.getElementById('goalCategoryInput').value = goal ? goal.category : 'Study';
  document.getElementById('goalDateInput').value = goal ? goal.date : defaultDate;
  document.getElementById('goalTimeInput').value = goal ? goal.time || '' : '';
  document.getElementById('goalNotesInput').value = goal ? goal.notes : '';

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
  const dows = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  wrap.innerHTML = `
    <div class="clean-cal-grid">
      ${dows.map((d) => `<div class="clean-cal-dow">${d}</div>`).join('')}
      ${cells
        .map((dateKey) => {
          const inMonth = Number(dateKey.slice(5, 7)) === month + 1;
          const items = goalsByDate.get(dateKey) || [];
          const chips = items
            .map((g) => {
              const cls = g.done ? 'done' : dateKey < today ? 'overdue' : dateKey === today ? 'today-task' : '';
              const timeText = g.time ? formatTime12h(g.time) : '';
              const tip = [g.title, timeText, g.category, g.notes].filter(Boolean).join(' · ');
              return `
                <div class="cal-task-chip ${cls}" data-action="edit-goal" data-id="${escapeHtml(g.id)}" title="${escapeHtml(tip)}">
                  <button class="cal-task-check" data-action="toggle-goal" data-id="${escapeHtml(g.id)}" aria-label="${escapeHtml(`Toggle ${g.title}`)}" type="button">${g.done ? CHECK_SVG : ''}</button>
                  <div class="cal-task-body">
                    ${timeText ? `<span class="cal-task-time">${escapeHtml(timeText)}</span>` : ''}
                    <span class="cal-task-text">${escapeHtml(g.title)}</span>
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
              <div class="clean-cal-tasks">${chips}</div>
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

  document.getElementById('calendarGridWrap')?.addEventListener('click', (e) => {
    const toggleBtn = e.target.closest('button[data-action="toggle-goal"]');
    if (toggleBtn) {
      e.stopPropagation();
      const id = toggleBtn.dataset.id;
      mutateState((s) => {
        const g = s.calendarGoals.find((item) => item.id === id);
        if (g) g.done = !g.done;
      });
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

  document.getElementById('goalFocusBtn')?.addEventListener('click', () => {
    const id = document.getElementById('goalIdInput').value;
    if (!id) return;
    document.getElementById('goalModal').classList.add('hidden');
    startFocusForGoal(id);
  });

  document.getElementById('goalForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('goalIdInput').value;
    const payload = {
      title: document.getElementById('goalTitleInput').value.trim(),
      category: document.getElementById('goalCategoryInput').value.trim() || 'Study',
      date: document.getElementById('goalDateInput').value || store.selectedDate || toDateKey(),
      time: document.getElementById('goalTimeInput').value || '',
      notes: document.getElementById('goalNotesInput').value.trim()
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
