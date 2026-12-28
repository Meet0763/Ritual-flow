import { mutateState, notify, showToast, store } from './state.js';
import { startFocusForGoal } from './pomodoro.js';
import {
  addDays,
  calcEMA,
  calcStreak,
  escapeHtml,
  formatShortDate,
  getDayLabel,
  getLogValue,
  getStartOfWeekMonday,
  isHabitDone,
  isHabitMini,
  isHabitSkipped,
  rollOverdueGoals,
  sanitizeHexColor,
  toDateKey,
  uid
} from './utils.js';

function getWeekDays(weekStart) {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
}

const CHECK_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 5"/></svg>';
const FREEZE_SVG =
  '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 8h10"/></svg>';

function getDayCellMeta(habit, dateKey) {
  const val = getLogValue(habit, dateKey);
  const target = Number(habit.dailyTarget || 1);

  if (val === 'skip') return { cls: 'skip', text: FREEZE_SVG, title: 'Rest / Freeze day' };
  if (typeof val === 'number' && val >= target) {
    return { cls: 'done', text: target > 1 ? `${val}/${target}` : CHECK_SVG, title: 'Completed' };
  }
  if (typeof val === 'number' && val > 0 && val < 1) {
    return { cls: 'mini', text: '½', title: 'Mini session (0.5 credit)' };
  }
  if (typeof val === 'number' && val > 0) {
    return { cls: 'partial', text: `${val}/${target}`, title: `${val} of ${target}` };
  }
  return { cls: '', text: '', title: 'Click to log · Shift+Click mini · Alt+Click freeze' };
}

function cycleHabitLog(habitId, dateKey, mode = 'step') {
  mutateState((s) => {
    const habit = s.habits.find((h) => h.id === habitId);
    if (!habit) return;
    if (!habit.logs) habit.logs = {};
    const cur = getLogValue(habit, dateKey);
    const target = Number(habit.dailyTarget || 1);

    if (mode === 'skip') {
      habit.logs[dateKey] = cur === 'skip' ? 0 : 'skip';
      return;
    }
    if (mode === 'mini') {
      habit.logs[dateKey] = cur === 0.5 ? 0 : 0.5;
      return;
    }

    if (cur === 'skip' || cur === 0.5 || cur === 0) {
      habit.logs[dateKey] = 1;
    } else if (typeof cur === 'number' && cur < target) {
      habit.logs[dateKey] = Math.min(target, Math.floor(cur) + 1);
    } else {
      habit.logs[dateKey] = 0;
    }
  });
}

function renderKPIs() {
  const container = document.getElementById('kpiGrid');
  if (!container) return;

  const today = toDateKey();
  const activeHabits = store.state.habits.filter((h) => !h.archived);
  const doneToday = activeHabits.filter((h) => isHabitDone(h, today) || isHabitMini(h, today)).length;
  const bestStreak = activeHabits.reduce((max, h) => Math.max(max, calcStreak(h, today)), 0);

  const weekDays = getWeekDays(getStartOfWeekMonday(today));
  const todayMins = Number(store.state.focusMinutesByDate[today] || 0);
  const weekMins = weekDays.reduce((sum, d) => sum + Number(store.state.focusMinutesByDate[d] || 0), 0);

  const openDue = store.state.calendarGoals.filter((g) => !g.done && g.date <= today);
  const overdueCount = openDue.filter((g) => g.date < today).length;

  container.innerHTML = `
    <div class="kpi-card">
      <div class="kpi-value">${doneToday} / ${activeHabits.length}</div>
      <div class="kpi-label">Done today</div>
      <div class="kpi-sub">${activeHabits.length ? Math.round((doneToday / activeHabits.length) * 100) : 0}% completion</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-value">${(weekMins / 60).toFixed(1)}h</div>
      <div class="kpi-label">Focus this week</div>
      <div class="kpi-sub">${todayMins}m logged today</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-value">${bestStreak}d</div>
      <div class="kpi-label">Top active streak</div>
      <div class="kpi-sub">Mini &amp; freeze protected</div>
    </div>
    <div class="kpi-card clickable" data-jump-agenda="true" role="button" tabindex="0">
      <div class="kpi-value">${openDue.length}</div>
      <div class="kpi-label">Due agenda</div>
      <div class="kpi-sub">
        <span class="kpi-dot ${overdueCount > 0 ? 'danger' : 'ok'}" aria-hidden="true"></span>
        <span>${overdueCount > 0 ? `${overdueCount} overdue` : 'All caught up'}</span>
      </div>
    </div>
  `;
}

function renderCommandCenter() {
  const el = document.getElementById('commandCenter');
  if (!el) return;

  const today = toDateKey();
  const items = store.state.calendarGoals
    .filter((g) => !g.done && g.date <= today)
    .sort((a, b) => a.date.localeCompare(b.date));

  const overdueCount = items.filter((g) => g.date < today).length;
  const hiddenCount = Math.max(0, items.length - 6);

  if (items.length === 0) {
    el.innerHTML = `
      <div class="agenda-empty">
        <strong class="agenda-title">Today's Agenda</strong>
        <span class="pill pill-ok">All caught up</span>
      </div>
    `;
    return;
  }

  el.innerHTML = `
    <div class="agenda-head">
      <div class="agenda-title-group">
        <strong class="agenda-title">Today's Agenda</strong>
        ${overdueCount > 0 ? `<span class="pill pill-danger">${overdueCount} overdue</span>` : `<span class="muted sm-text">${items.length} due today</span>`}
      </div>
      ${
        overdueCount > 0
          ? `<button class="btn btn-ghost xs" data-action="roll-overdue" type="button">Roll overdue to today</button>`
          : ''
      }
    </div>
    ${items
      .slice(0, 6)
      .map((g) => {
        const isOverdue = g.date < today;
        return `
          <div class="agenda-row ${isOverdue ? 'overdue' : ''}">
            <div class="agenda-row-main">
              <span class="agenda-status-dot" aria-hidden="true"></span>
              <div>
                <div class="agenda-row-title">${escapeHtml(g.title)}</div>
                <div class="habit-meta">
                  ${escapeHtml(g.category)} &middot; ${isOverdue ? `Overdue (${escapeHtml(g.date)})` : 'Due today'}${g.pomodoros ? ` &middot; ${g.pomodoros} block${g.pomodoros === 1 ? '' : 's'}` : ''}
                </div>
              </div>
            </div>
            <div class="agenda-actions">
              <button class="btn btn-ghost xs" data-action="focus-goal" data-id="${escapeHtml(g.id)}" type="button">Focus</button>
              <button class="btn btn-ghost xs" data-action="push-goal" data-id="${escapeHtml(g.id)}" type="button">+1d</button>
              <button class="btn btn-ok xs" data-action="complete-goal" data-id="${escapeHtml(g.id)}" type="button">Done</button>
            </div>
          </div>
        `;
      })
      .join('')}
    ${
      hiddenCount > 0
        ? `<div class="agenda-more"><span>+${hiddenCount} more pending goal${hiddenCount === 1 ? '' : 's'}</span><button class="btn btn-ghost xs" data-action="open-calendar" type="button">Open Calendar</button></div>`
        : ''
    }
  `;
}

export function openHabitModal(habitId = null) {
  const modal = document.getElementById('habitModal');
  const title = document.getElementById('habitModalTitle');
  const delBtn = document.getElementById('deleteHabitBtn');
  if (!modal) return;

  const habit = habitId ? store.state.habits.find((h) => h.id === habitId) : null;

  document.getElementById('habitIdInput').value = habit ? habit.id : '';
  document.getElementById('habitNameInput').value = habit ? habit.name : '';
  document.getElementById('habitEmojiInput').value = habit ? habit.emoji : '·';
  document.getElementById('habitDailyTarget').value = habit ? habit.dailyTarget : 1;
  document.getElementById('habitWeeklyGoal').value = habit ? habit.weeklyGoal : 6;
  document.getElementById('habitColorInput').value = habit ? habit.color : '#22c55e';
  document.getElementById('habitRoutineInput').value = habit ? habit.routine : 'anytime';
  document.getElementById('habitMiniFloorInput').value = habit ? habit.miniFloor : '';

  title.textContent = habit ? 'Edit Habit' : 'Add Habit';
  delBtn.classList.toggle('hidden', !habit);
  modal.classList.remove('hidden');
}

export function renderBoard() {
  renderKPIs();
  renderCommandCenter();

  const container = document.getElementById('boardContainer');
  const weekLabel = document.getElementById('weekLabel');
  const weekSubtitle = document.getElementById('weekSubtitle');
  if (!container) return;

  const today = toDateKey();
  const weekDays = getWeekDays(store.selectedWeekStart);
  const weekRange = `${formatShortDate(weekDays[0])} – ${formatShortDate(weekDays[6])}`;
  if (weekLabel) weekLabel.textContent = weekRange;
  if (weekSubtitle) {
    weekSubtitle.textContent =
      store.routineFilter === 'all'
        ? `Weekly check-ins · ${weekRange}`
        : `${store.routineFilter.charAt(0).toUpperCase() + store.routineFilter.slice(1)} routine · ${weekRange}`;
  }

  const habits = store.state.habits.filter(
    (h) => !h.archived && (store.routineFilter === 'all' || h.routine === store.routineFilter)
  );

  if (habits.length === 0) {
    container.innerHTML = `
      <div class="empty-ledger">
        <p class="muted">No habits in this view yet.</p>
        <button class="btn btn-primary sm" data-action="add-habit-empty" type="button">+ Add habit</button>
      </div>
    `;
    return;
  }

  const isMobile = window.matchMedia('(max-width: 820px)').matches;

  if (!isMobile) {
    const tableRows = habits
      .map((h) => {
        const streak = calcStreak(h, today);
        const ema = calcEMA(h, today);
        const weekCount = weekDays.filter((d) => isHabitDone(h, d) || isHabitMini(h, d)).length;

        const dayCells = weekDays
          .map((d) => {
            const meta = getDayCellMeta(h, d);
            const todayCls = d === today ? 'today' : '';
            const safeTitle = escapeHtml(meta.title);
            const ariaLabel = escapeHtml(`${h.name} on ${d}: ${meta.title}`);
            return `
              <td>
                <button
                  class="day-btn ${meta.cls} ${todayCls}"
                  data-action="toggle-day"
                  data-habit="${escapeHtml(h.id)}"
                  data-date="${escapeHtml(d)}"
                  title="${safeTitle}"
                  aria-label="${ariaLabel}"
                  type="button"
                >${meta.text}</button>
              </td>
            `;
          })
          .join('');

        return `
          <tr>
            <td>
              <div class="habit-cell-title">
                <span class="habit-swatch" style="background:${sanitizeHexColor(h.color, '#22c55e')}" aria-hidden="true"></span>
                <div class="habit-cell-body">
                  <div class="habit-name">${escapeHtml(h.name)}</div>
                  <div class="habit-meta" title="${h.miniFloor ? escapeHtml(`Low-energy floor: ${h.miniFloor}`) : ''}">
                    ${escapeHtml(h.routine)} · ${weekCount}/${h.weeklyGoal}d · ${streak}d · ${ema}%
                  </div>
                </div>
              </div>
            </td>
            ${dayCells}
            <td>
              <button class="row-edit-btn" data-action="edit-habit" data-habit="${escapeHtml(h.id)}" type="button">Edit</button>
            </td>
          </tr>
        `;
      })
      .join('');

    container.innerHTML = `
      <div class="board-table-wrap">
        <table class="board-table">
          <thead>
            <tr>
              <th>Habit</th>
              ${weekDays
                .map(
                  (d) =>
                    `<th class="${d === today ? 'today-col' : ''}"><div>${getDayLabel(d)}</div><span class="dow-num">${d.slice(8)}</span></th>`
                )
                .join('')}
              <th></th>
            </tr>
          </thead>
          <tbody>${tableRows}</tbody>
        </table>
      </div>
    `;
    return;
  }

  const mobileCards = habits
    .map((h) => {
      const streak = calcStreak(h, today);
      const ema = calcEMA(h, today);
      const weekCount = weekDays.filter((d) => isHabitDone(h, d) || isHabitMini(h, d)).length;
      const pct = Math.min(100, Math.round((weekCount / Math.max(1, h.weeklyGoal)) * 100));

      return `
        <article class="mob-habit-card">
          <div class="mob-card-head">
            <div class="mob-card-title">
              <span class="habit-swatch" style="background:${sanitizeHexColor(h.color, '#22c55e')}" aria-hidden="true"></span>
              <div>
                <div class="habit-name">${escapeHtml(h.name)}</div>
                <div class="habit-meta">${streak}d streak · ${ema}% · ${weekCount}/${h.weeklyGoal}d${h.miniFloor ? ` · ${escapeHtml(h.miniFloor)}` : ''}</div>
              </div>
            </div>
            <button class="row-edit-btn" data-action="edit-habit" data-habit="${escapeHtml(h.id)}" type="button">Edit</button>
          </div>
          <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
          <div class="mob-days-row">
            ${weekDays
              .map((d) => {
                const meta = getDayCellMeta(h, d);
                const ariaLabel = escapeHtml(`${h.name} on ${d}: ${meta.title}`);
                return `
                  <div class="mob-day-col ${d === today ? 'today-col' : ''}">
                    <span>${getDayLabel(d).slice(0, 2)}</span>
                    <button
                      class="day-btn ${meta.cls} ${d === today ? 'today' : ''}"
                      data-action="toggle-day"
                      data-habit="${escapeHtml(h.id)}"
                      data-date="${escapeHtml(d)}"
                      aria-label="${ariaLabel}"
                      type="button"
                    >${meta.text}</button>
                  </div>
                `;
              })
              .join('')}
          </div>
          <div class="mob-quick-row">
            <span class="mob-quick-label">Today quick log</span>
            <div class="toolbar-group">
              <button class="btn btn-ghost xs" data-action="mini-today" data-habit="${escapeHtml(h.id)}" aria-label="${escapeHtml(`Log mini session for ${h.name} today`)}" type="button">½ Mini</button>
              <button class="btn btn-ghost xs" data-action="skip-today" data-habit="${escapeHtml(h.id)}" aria-label="${escapeHtml(`Toggle freeze day for ${h.name} today`)}" type="button">${isHabitSkipped(h, today) ? 'Unfreeze' : 'Freeze'}</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  container.innerHTML = `<div class="mobile-cards">${mobileCards}</div>`;
}

export function initBoard() {
  document.getElementById('prevWeekBtn')?.addEventListener('click', () => {
    store.selectedWeekStart = addDays(store.selectedWeekStart, -7);
    notify();
  });

  document.getElementById('nextWeekBtn')?.addEventListener('click', () => {
    store.selectedWeekStart = addDays(store.selectedWeekStart, 7);
    notify();
  });

  document.getElementById('todayWeekBtn')?.addEventListener('click', () => {
    store.selectedWeekStart = getStartOfWeekMonday();
    notify();
  });

  document.getElementById('routineFilter')?.addEventListener('change', (e) => {
    store.routineFilter = e.target.value;
    notify();
  });

  document.getElementById('addHabitBtn')?.addEventListener('click', () => openHabitModal(null));

  document.getElementById('kpiGrid')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-jump-agenda]')) {
      document.getElementById('commandCenter')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
  document.getElementById('kpiGrid')?.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-jump-agenda]')) {
      e.preventDefault();
      document.getElementById('commandCenter')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  document.getElementById('commandCenter')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;

    if (action === 'open-calendar') {
      store.activeTab = 'calendar';
      notify();
    } else if (action === 'focus-goal') {
      startFocusForGoal(id);
    } else if (action === 'complete-goal') {
      mutateState((s) => {
        const g = s.calendarGoals.find((item) => item.id === id);
        if (g) g.done = true;
      });
    } else if (action === 'push-goal') {
      mutateState((s) => {
        const g = s.calendarGoals.find((item) => item.id === id);
        if (g) g.date = addDays(g.date, 1);
      });
    } else if (action === 'roll-overdue') {
      let moved = 0;
      mutateState((s) => {
        moved = rollOverdueGoals(s);
      });
      showToast(moved > 0 ? `Moved ${moved} overdue goal(s) to today.` : 'No overdue goals to move.');
    }
  });

  document.getElementById('boardContainer')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const { action, habit, date } = btn.dataset;

    if (action === 'add-habit-empty') {
      openHabitModal(null);
    } else if (action === 'toggle-day') {
      const mode = e.altKey ? 'skip' : e.shiftKey ? 'mini' : 'step';
      cycleHabitLog(habit, date, mode);
    } else if (action === 'mini-today') {
      cycleHabitLog(habit, toDateKey(), 'mini');
    } else if (action === 'skip-today') {
      cycleHabitLog(habit, toDateKey(), 'skip');
    } else if (action === 'edit-habit') {
      openHabitModal(habit);
    }
  });

  document.getElementById('habitForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('habitIdInput').value;
    const payload = {
      name: document.getElementById('habitNameInput').value.trim(),
      emoji: document.getElementById('habitEmojiInput').value.trim() || '✅',
      dailyTarget: Math.max(1, Number(document.getElementById('habitDailyTarget').value || 1)),
      weeklyGoal: Math.min(7, Math.max(1, Number(document.getElementById('habitWeeklyGoal').value || 6))),
      color: document.getElementById('habitColorInput').value || '#38bdf8',
      routine: document.getElementById('habitRoutineInput').value || 'anytime',
      miniFloor: document.getElementById('habitMiniFloorInput').value.trim()
    };

    if (!payload.name) return;

    mutateState((s) => {
      if (id) {
        const existing = s.habits.find((h) => h.id === id);
        if (existing) Object.assign(existing, payload);
      } else {
        s.habits.push({ id: uid('hab'), ...payload, archived: false, logs: {} });
      }
    });

    document.getElementById('habitModal').classList.add('hidden');
    showToast(id ? 'Habit updated.' : 'Habit created.');
  });

  document.getElementById('deleteHabitBtn')?.addEventListener('click', () => {
    const id = document.getElementById('habitIdInput').value;
    if (!id) return;
    const habit = store.state.habits.find((h) => h.id === id);
    if (!confirm(`Delete "${habit?.name || 'this habit'}" and all its history?`)) return;
    mutateState((s) => {
      s.habits = s.habits.filter((h) => h.id !== id);
    });
    document.getElementById('habitModal').classList.add('hidden');
    showToast('Habit deleted.');
  });
}