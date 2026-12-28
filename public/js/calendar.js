import { mutateState, notify, showToast, store } from './state.js';
import { startFocusForGoal } from './pomodoro.js';
import {
  addDays,
  escapeHtml,
  formatMonthYear,
  formatShortDate,
  getDayLabel,
  getStartOfWeekMonday,
  parseDateKey,
  rollOverdueGoals,
  toDateKey,
  uid
} from './utils.js';

function groupGoalsByDate() {
  const map = new Map();
  for (const g of store.state.calendarGoals) {
    if (!map.has(g.date)) map.set(g.date, []);
    map.get(g.date).push(g);
  }
  return map;
}

export function openGoalModal(goalId = null, defaultDate = store.selectedDate) {
  const modal = document.getElementById('goalModal');
  const title = document.getElementById('goalModalTitle');
  const delBtn = document.getElementById('deleteGoalBtn');
  if (!modal) return;

  const goal = goalId ? store.state.calendarGoals.find((g) => g.id === goalId) : null;

  document.getElementById('goalIdInput').value = goal ? goal.id : '';
  document.getElementById('goalTitleInput').value = goal ? goal.title : '';
  document.getElementById('goalCategoryInput').value = goal ? goal.category : 'Learning';
  document.getElementById('goalDateInput').value = goal ? goal.date : defaultDate;
  document.getElementById('goalNotesInput').value = goal ? goal.notes : '';

  title.textContent = goal ? 'Edit Calendar Goal' : 'Add Calendar Goal';
  delBtn.classList.toggle('hidden', !goal);
  modal.classList.remove('hidden');
}

function renderMobileRibbon(goalsByDate, today) {
  const wrap = document.getElementById('mobileDateRibbon');
  if (!wrap) return;

  const start = addDays(today, -3);
  const days = Array.from({ length: 14 }, (_, i) => addDays(start, i));

  wrap.innerHTML = `
    <div class="toolbar" style="margin-bottom:8px;">
      <span class="muted sm-text">14-Day Quick Ribbon</span>
      <button class="btn btn-ghost sm" data-action="toggle-mob-grid" type="button">
        ${store.showMobileMonthGrid ? 'Hide Full Grid' : 'Show Full Month Grid'}
      </button>
    </div>
    <div class="ribbon-scroll">
      ${days
        .map((d) => {
          const items = goalsByDate.get(d) || [];
          const dots = items
            .slice(0, 4)
            .map((g) => {
              const cls = g.done ? 'done' : d < today ? 'overdue' : '';
              return `<span class="cal-dot ${cls}"></span>`;
            })
            .join('');
          return `
            <button class="ribbon-day ${d === store.selectedDate ? 'selected' : ''}" data-action="select-date" data-date="${escapeHtml(d)}" type="button">
              <span class="sm-text muted">${getDayLabel(d)}</span>
              <strong>${d.slice(8)}</strong>
              <div class="cal-dots">${dots}</div>
            </button>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderMonthGrid(goalsByDate, today) {
  const wrap = document.getElementById('calendarGridWrap');
  const monthLabel = document.getElementById('monthLabel');
  if (!wrap) return;

  const isMobile = window.matchMedia('(max-width: 820px)').matches;
  wrap.classList.toggle('hidden', isMobile && !store.showMobileMonthGrid);

  const year = store.selectedMonth.getFullYear();
  const month = store.selectedMonth.getMonth();
  if (monthLabel) {
    monthLabel.textContent = formatMonthYear(store.selectedMonth);
  }

  const firstOfMonth = new Date(year, month, 1);
  const gridStart = getStartOfWeekMonday(firstOfMonth);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  const dows = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  wrap.innerHTML = `
    <div class="cal-grid">
      ${dows.map((d) => `<div class="cal-dow">${d}</div>`).join('')}
      ${cells
        .map((dateKey) => {
          const inMonth = Number(dateKey.slice(5, 7)) === month + 1;
          const items = goalsByDate.get(dateKey) || [];
          const eventLines = items
            .map((g) => {
              const cls = g.done ? 'done' : dateKey < today ? 'overdue' : '';
              const fullTip = [g.title, g.category, g.notes].filter(Boolean).join(' · ');
              return `<div class="cal-event-line ${cls}" title="${escapeHtml(fullTip)}"><span class="cal-dot ${cls}" aria-hidden="true"></span><span class="cal-event-title">${escapeHtml(g.title)}</span></div>`;
            })
            .join('');

          return `
            <button
              class="cal-cell ${inMonth ? '' : 'other-month'} ${dateKey === store.selectedDate ? 'selected' : ''} ${dateKey === today ? 'today' : ''}"
              data-action="select-date"
              data-date="${escapeHtml(dateKey)}"
              type="button"
            >
              <div class="cal-cell-top">
                <span class="cal-num">${Number(dateKey.slice(8))}</span>
                ${items.length > 0 ? `<span class="cal-count">${items.length}</span>` : ''}
              </div>
              <div class="cal-events">${eventLines}</div>
            </button>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderDayInspector(goalsByDate, today) {
  const wrap = document.getElementById('dayInspector');
  if (!wrap) return;

  const dateKey = store.selectedDate;
  const items = goalsByDate.get(dateKey) || [];

  wrap.innerHTML = `
    <div class="inspector-head">
      <div>
        <h3 class="inspector-title">${formatShortDate(dateKey)}</h3>
        <div class="habit-meta">${escapeHtml(dateKey)} &middot; ${items.length} goal${items.length === 1 ? '' : 's'}</div>
      </div>
      <button class="btn btn-primary xs" data-action="add-goal-day" type="button">+ Add</button>
    </div>
    <div class="inspector-list">
      ${
        items.length === 0
          ? '<p class="inspector-empty">No goals scheduled on this date.</p>'
          : items
              .map((g) => {
                const overdue = !g.done && dateKey < today;
                const stateCls = g.done ? 'done' : overdue ? 'overdue' : '';
                return `
                  <div class="inspector-item ${stateCls}">
                    <div class="inspector-item-top">
                      <div class="inspector-item-title-wrap">
                        <span class="inspector-item-dot" aria-hidden="true"></span>
                        <div>
                          <div class="inspector-item-title">${escapeHtml(g.title)}</div>
                          <div class="habit-meta">
                            ${escapeHtml(g.category)}${overdue ? ' &middot; Overdue' : ''}${g.pomodoros ? ` &middot; ${g.pomodoros} block${g.pomodoros === 1 ? '' : 's'}` : ''}
                          </div>
                        </div>
                      </div>
                    </div>
                    ${g.notes ? `<div class="inspector-notes">${escapeHtml(g.notes)}</div>` : ''}
                    <div class="inspector-actions">
                      <button class="btn ${g.done ? 'btn-ghost' : 'btn-ok'} xs" data-action="toggle-goal" data-id="${escapeHtml(g.id)}" type="button">
                        ${g.done ? 'Undo' : 'Done'}
                      </button>
                      ${!g.done ? `<button class="btn btn-ghost xs" data-action="focus-goal" data-id="${escapeHtml(g.id)}" type="button">Focus</button>` : ''}
                      <button class="btn btn-ghost xs" data-action="push-goal" data-id="${escapeHtml(g.id)}" type="button">+1d</button>
                      <button class="row-edit-btn" data-action="edit-goal" data-id="${escapeHtml(g.id)}" type="button">Edit</button>
                    </div>
                  </div>
                `;
              })
              .join('')
      }
    </div>
  `;
}

export function renderCalendar() {
  const today = toDateKey();
  const goalsByDate = groupGoalsByDate();
  renderMobileRibbon(goalsByDate, today);
  renderMonthGrid(goalsByDate, today);
  renderDayInspector(goalsByDate, today);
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

  document.getElementById('addGoalBtn')?.addEventListener('click', () => {
    openGoalModal(null, store.selectedDate);
  });

  document.getElementById('rollOverdueBtn')?.addEventListener('click', () => {
    let moved = 0;
    mutateState((s) => {
      moved = rollOverdueGoals(s);
    });
    showToast(moved > 0 ? `Moved ${moved} overdue goal(s) to today.` : 'No overdue goals to move.');
  });

  const handleDateClick = (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'select-date') {
      store.selectedDate = btn.dataset.date;
      notify();
    } else if (btn.dataset.action === 'toggle-mob-grid') {
      store.showMobileMonthGrid = !store.showMobileMonthGrid;
      notify();
    }
  };

  document.getElementById('calendarGridWrap')?.addEventListener('click', handleDateClick);
  document.getElementById('mobileDateRibbon')?.addEventListener('click', handleDateClick);

  document.getElementById('dayInspector')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const { action, id } = btn.dataset;

    if (action === 'add-goal-day') {
      openGoalModal(null, store.selectedDate);
    } else if (action === 'toggle-goal') {
      mutateState((s) => {
        const g = s.calendarGoals.find((item) => item.id === id);
        if (g) g.done = !g.done;
      });
    } else if (action === 'push-goal') {
      mutateState((s) => {
        const g = s.calendarGoals.find((item) => item.id === id);
        if (g) g.date = addDays(g.date, 1);
      });
    } else if (action === 'focus-goal') {
      startFocusForGoal(id);
    } else if (action === 'edit-goal') {
      openGoalModal(id);
    }
  });

  document.getElementById('goalForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('goalIdInput').value;
    const payload = {
      title: document.getElementById('goalTitleInput').value.trim(),
      category: document.getElementById('goalCategoryInput').value.trim() || 'Learning',
      date: document.getElementById('goalDateInput').value || store.selectedDate,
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
    const goalDate = parseDateKey(payload.date);
    store.selectedMonth = new Date(goalDate.getFullYear(), goalDate.getMonth(), 1);
    document.getElementById('goalModal').classList.add('hidden');
    showToast(id ? 'Goal updated.' : 'Goal scheduled.');
  });

  document.getElementById('deleteGoalBtn')?.addEventListener('click', () => {
    const id = document.getElementById('goalIdInput').value;
    if (!id) return;
    const goal = store.state.calendarGoals.find((g) => g.id === id);
    if (!confirm(`Delete goal "${goal?.title || 'this goal'}"?`)) return;
    mutateState((s) => {
      s.calendarGoals = s.calendarGoals.filter((g) => g.id !== id);
    });
    document.getElementById('goalModal').classList.add('hidden');
    showToast('Goal deleted.');
  });
}