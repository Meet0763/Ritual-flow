import { mutateState, notify, showToast, store } from './state.js';
import { openGoalModal, toggleGoalWithRecurrence } from './calendar.js';
import { startFocusForGoal } from './pomodoro.js';
import { openRitualModal, renderRitualStatus } from './ritual.js';
import {
  addDays,
  calcEMA,
  calcStreak,
  escapeHtml,
  formatDaysOfWeekShort,
  formatShortDate,
  formatTime12h,
  getDayLabel,
  getHabitCompletionRatio,
  getLogValue,
  getStartOfWeekMonday,
  isHabitDone,
  isHabitMini,
  isHabitScheduledOn,
  isHabitSkipped,
  rollOverdueGoals,
  sanitizeHexColor,
  sortHabits,
  toDateKey,
  uid
} from './utils.js';

const CHECK_SVG =
  '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 5"/></svg>';
const FREEZE_SVG =
  '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 8h10"/></svg>';
const PLUS_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

let activeSheetHabitId = '';
let activeSheetDate = '';
let longPressTimer = null;
let suppressNextClick = false;
let touchStartX = 0;
let touchStartY = 0;

function getWeekDays(weekStart) {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
}

function getDailyHabitRate(activeHabits, dateKey) {
  if (!activeHabits.length) return 0;
  let sum = 0;
  let count = 0;
  for (const h of activeHabits) {
    const r = getHabitCompletionRatio(h, dateKey);
    if (r === null) continue;
    sum += r;
    count += 1;
  }
  return count ? Math.round((sum / count) * 100) : 0;
}

function getDayCellMeta(habit, dateKey) {
  const val = getLogValue(habit, dateKey);
  const target = Number(habit.dailyTarget || 1);
  const scheduled = isHabitScheduledOn(habit, dateKey);

  if (val === 'skip') return { cls: 'skip', text: FREEZE_SVG, title: 'Rest / Freeze day' };
  if (typeof val === 'number' && val >= target) {
    return { cls: 'done', text: target > 1 ? `${val}/${target}` : CHECK_SVG, title: scheduled ? 'Completed' : 'Bonus completed' };
  }
  if (typeof val === 'number' && val > 0 && val < 1) {
    return { cls: 'mini', text: '½', title: 'Mini session (0.5 credit)' };
  }
  if (typeof val === 'number' && val > 0) {
    return { cls: 'partial', text: `${val}/${target}`, title: `${val} of ${target}` };
  }
  if (!scheduled) {
    return { cls: 'unscheduled', text: '–', title: 'Unscheduled rest day · Tap to log bonus session' };
  }
  return { cls: '', text: '', title: 'Click to log · Long-press or ••• for options' };
}

function setHabitLogMode(habitId, dateKey, mode) {
  mutateState((s) => {
    const habit = s.habits.find((h) => h.id === habitId);
    if (!habit) return;
    if (!habit.logs) habit.logs = {};
    const target = Math.max(1, Number(habit.dailyTarget || 1));

    if (mode === 'full') habit.logs[dateKey] = target;
    else if (mode === 'mini') habit.logs[dateKey] = 0.5;
    else if (mode === 'skip') habit.logs[dateKey] = 'skip';
    else if (mode === 'clear') delete habit.logs[dateKey];
  });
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

function openHabitLogSheet(habitId, dateKey) {
  const sheet = document.getElementById('habitLogSheet');
  const titleEl = document.getElementById('habitLogSheetTitle');
  const metaEl = document.getElementById('habitLogSheetMeta');
  const habit = store.state.habits.find((h) => h.id === habitId);
  if (!sheet || !habit) return;

  activeSheetHabitId = habitId;
  activeSheetDate = dateKey;
  if (titleEl) titleEl.textContent = habit.name;

  if (metaEl) {
    const val = getLogValue(habit, dateKey);
    const target = Math.max(1, Number(habit.dailyTarget || 1));
    let status = 'Not logged';
    if (val === 'skip') status = 'Rest / Freeze';
    else if (typeof val === 'number' && val >= target) status = 'Done';
    else if (typeof val === 'number' && val > 0 && val < 1) status = '½ Mini';
    else if (typeof val === 'number' && val > 0) status = `${val}/${target}`;
    else if (!isHabitScheduledOn(habit, dateKey)) status = 'Unscheduled rest day';
    metaEl.textContent = `${formatShortDate(dateKey)} · ${status}`;
  }

  sheet.classList.remove('hidden');
}

function moveHabitOrder(habitId, direction, visibleIds) {
  const visIdx = visibleIds.indexOf(habitId);
  const swapVisIdx = visIdx + direction;
  if (visIdx === -1 || swapVisIdx < 0 || swapVisIdx >= visibleIds.length) return;
  const swapId = visibleIds[swapVisIdx];

  mutateState((s) => {
    const ordered = sortHabits(s.habits.filter((h) => !h.archived));
    const archived = s.habits.filter((h) => h.archived);
    const i = ordered.findIndex((h) => h.id === habitId);
    const j = ordered.findIndex((h) => h.id === swapId);
    if (i === -1 || j === -1) return;
    [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    ordered.forEach((h, idx) => {
      h.sortOrder = idx;
    });
    archived.forEach((h, idx) => {
      h.sortOrder = ordered.length + idx;
    });
  });
}

function slotFromTime(timeStr, fallback = 'anytime') {
  if (!timeStr || !/^\d{2}:\d{2}$/.test(timeStr)) return fallback;
  const hour = Number(timeStr.slice(0, 2));
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

function renderSubtasksInline(goal) {
  const subtasks = Array.isArray(goal.subtasks) ? goal.subtasks : [];
  if (!subtasks.length) return '';
  return `
    <div class="inline-subtasks">
      ${subtasks
        .map(
          (st) => `
            <button
              class="inline-subtask-btn ${st.done ? 'done' : ''}"
              data-action="toggle-subtask"
              data-goal-id="${escapeHtml(goal.id)}"
              data-subtask-id="${escapeHtml(st.id)}"
              type="button"
              aria-pressed="${Boolean(st.done)}"
            >
              <span class="subtask-mini-box">${st.done ? CHECK_SVG : ''}</span>
              <span class="subtask-mini-title">${escapeHtml(st.title)}</span>
            </button>
          `
        )
        .join('')}
    </div>
  `;
}

function renderLeftRail(activeHabits, today) {
  const diaryCountEl = document.getElementById('diaryPromoCount');
  if (diaryCountEl) {
    const count = (store.state.diaryNotes || []).length;
    diaryCountEl.textContent = `${count} note${count === 1 ? '' : 's'}`;
  }

  const overdueTitle = document.getElementById('overduePromoTitle');
  const overdueSub = document.getElementById('overduePromoSub');
  if (overdueTitle && overdueSub) {
    const overdue = store.state.calendarGoals.filter((g) => !g.done && g.date < today).length;
    const openToday = store.state.calendarGoals.filter((g) => !g.done && g.date === today).length;
    if (overdue > 0) {
      overdueTitle.textContent = `${overdue} Overdue`;
      overdueSub.textContent = 'Click to roll to today';
    } else if (openToday > 0) {
      overdueTitle.textContent = `${openToday} Due today`;
      overdueSub.textContent = 'Open calendar tasks';
    } else {
      overdueTitle.textContent = 'All caught up';
      overdueSub.textContent = 'No overdue tasks';
    }
  }

  renderRitualStatus();

  const rateEl = document.getElementById('homeRateValue');
  const barsEl = document.getElementById('homeRateBars');
  if (rateEl && barsEl) {
    const last7 = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
    const pcts = last7.map((d) => getDailyHabitRate(activeHabits, d));
    const avg = activeHabits.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / 7) : 0;
    rateEl.textContent = `${avg}%`;

    barsEl.innerHTML = last7
      .map((d, i) => {
        const pct = pcts[i];
        const dayNum = d.slice(8);
        const letter = getDayLabel(d).slice(0, 1).toUpperCase();
        const isToday = d === today;
        const barH = Math.max(10, pct);
        return `
          <div class="hbar-col ${isToday ? 'today' : ''}" title="${escapeHtml(`${d}: ${pct}%`)}">
            <span class="hbar-pct">${pct}%</span>
            <div class="hbar-track"><div class="hbar-fill" style="height:${barH}%"></div></div>
            <span class="hbar-day">${escapeHtml(`${dayNum}${letter}`)}</span>
          </div>
        `;
      })
      .join('');
  }
}

function renderFilterPills(activeHabits, archivedHabits, today) {
  const wrap = document.getElementById('routinePills');
  if (!wrap) return;

  const todayHabits = activeHabits.filter((h) => isHabitScheduledOn(h, today) || getLogValue(h, today) !== 0);
  const todayGoals = store.state.calendarGoals.filter((g) => !g.done && g.date <= today);
  const counts = {
    all: todayHabits.length + todayGoals.length
  };

  const tabs = [
    ['all', `All (${counts.all})`],
    ['morning', 'Morning'],
    ['afternoon', 'Afternoon'],
    ['evening', 'Evening'],
    ['anytime', 'Anytime']
  ];

  const routineHtml = tabs
    .map(
      ([val, label]) =>
        `<button class="filter-pill ${!store.showArchived && store.routineFilter === val ? 'active' : ''}" data-filter="${val}" type="button" role="tab" aria-selected="${!store.showArchived && store.routineFilter === val}">${label}</button>`
    )
    .join('');

  const archivedPill =
    archivedHabits.length > 0 || store.showArchived
      ? `<button class="filter-pill ${store.showArchived ? 'active' : ''}" data-toggle-archived="1" type="button" role="tab" aria-selected="${Boolean(store.showArchived)}">Archived (${archivedHabits.length})</button>`
      : '';

  wrap.innerHTML = `${routineHtml}${archivedPill}`;
}

function renderGoalCapsule(g, today, showFocus = true) {
  const overdue = !g.done && g.date < today;
  const isTop = Boolean(g.priority && g.ritualDate === today && !g.done);
  const subtasks = Array.isArray(g.subtasks) ? g.subtasks : [];
  const subDone = subtasks.filter((st) => st.done).length;
  const metaParts = [
    overdue ? `Overdue ${formatShortDate(g.date)}` : '',
    g.time ? formatTime12h(g.time) : '',
    g.category,
    g.recurrence ? `↻ ${g.recurrence}` : ''
  ].filter(Boolean);

  return `
    <div class="capsule-item">
      <div class="capsule-row ${g.done ? 'done' : ''}">
        <div class="capsule-main">
          <button class="check-circle ${g.done ? 'done' : ''}" data-action="toggle-goal" data-id="${escapeHtml(g.id)}" aria-label="${escapeHtml(`Toggle ${g.title}`)}" type="button">${g.done ? CHECK_SVG : ''}</button>
          <div class="capsule-text">
            <span class="capsule-title">
              ${isTop ? '<span class="top-priority-badge">Top</span>' : ''}
              ${escapeHtml(g.title)}
              ${subtasks.length > 0 ? `<span class="subtask-count-badge">${subDone}/${subtasks.length}</span>` : ''}
            </span>
            ${metaParts.length ? `<span class="capsule-sub">${escapeHtml(metaParts.join(' · '))}</span>` : ''}
          </div>
        </div>
        <div class="capsule-actions">
          ${showFocus && !g.done ? `<button class="tiny-chip" data-action="focus-goal" data-id="${escapeHtml(g.id)}" type="button">Focus</button>` : ''}
          <button class="tiny-chip" data-action="edit-goal" data-id="${escapeHtml(g.id)}" type="button">Edit</button>
        </div>
      </div>
      ${renderSubtasksInline(g)}
    </div>
  `;
}

function renderDayCards(activeHabits, today, query) {
  const todayEl = document.getElementById('todayCard');
  const tmrEl = document.getElementById('tomorrowCard');
  if (!todayEl || !tmrEl) return;

  const matchesFilter = (routine) => store.routineFilter === 'all' || routine === store.routineFilter;
  const matchesQuery = (text) => !query || text.toLowerCase().includes(query);

  const todayHabits = activeHabits
    .filter((h) => isHabitScheduledOn(h, today) || getLogValue(h, today) !== 0)
    .filter((h) => matchesFilter(h.routine) && matchesQuery(`${h.name} ${h.routine} ${h.miniFloor}`));
  const todayGoals = store.state.calendarGoals
    .filter((g) => g.date <= today)
    .filter((g) => matchesFilter(slotFromTime(g.time)) && matchesQuery(`${g.title} ${g.category} ${g.notes}`))
    .sort((a, b) => {
      const topA = Number(Boolean(a.priority && a.ritualDate === today && !a.done));
      const topB = Number(Boolean(b.priority && b.ritualDate === today && !b.done));
      return Number(a.done) - Number(b.done) || topB - topA || a.date.localeCompare(b.date);
    });

  const todayDone =
    todayHabits.filter((h) => isHabitDone(h, today) || isHabitMini(h, today)).length +
    todayGoals.filter((g) => g.done).length;
  const todayTotal = todayHabits.length + todayGoals.length;

  const habitRows = todayHabits
    .map((h) => {
      const done = isHabitDone(h, today);
      const mini = isHabitMini(h, today);
      const skip = isHabitSkipped(h, today);
      const target = Number(h.dailyTarget || 1);
      const val = getLogValue(h, today);
      const subParts = [];
      if (target > 1) subParts.push(`${typeof val === 'number' ? val : 0}/${target}`);
      if (mini) subParts.push('½ mini');
      if (skip) subParts.push('freeze');
      if (!isHabitScheduledOn(h, today)) subParts.push('bonus');
      if (h.time) subParts.push(formatTime12h(h.time));
      else subParts.push(h.routine);

      return `
        <div class="capsule-row ${done ? 'done' : ''}">
          <div class="capsule-main">
            <button class="check-circle ${done ? 'done' : mini ? 'mini' : ''}" data-action="toggle-day" data-habit="${escapeHtml(h.id)}" data-date="${escapeHtml(today)}" title="Tap to log · Long-press or ••• for options" aria-label="${escapeHtml(`Toggle ${h.name}`)}" type="button">${done ? CHECK_SVG : mini ? '½' : skip ? FREEZE_SVG : ''}</button>
            <div class="capsule-text">
              <span class="capsule-title">${escapeHtml(h.name)}</span>
              <span class="capsule-sub">${escapeHtml(subParts.join(' · '))}</span>
            </div>
          </div>
          <div class="capsule-actions">
            <button class="tiny-chip" data-action="habit-log-sheet" data-habit="${escapeHtml(h.id)}" data-date="${escapeHtml(today)}" aria-label="${escapeHtml(`Log options for ${h.name}`)}" title="Quick log options" type="button">•••</button>
            <button class="tiny-chip" data-action="edit-habit" data-habit="${escapeHtml(h.id)}" type="button">Edit</button>
          </div>
        </div>
      `;
    })
    .join('');

  const goalRows = todayGoals.map((g) => renderGoalCapsule(g, today, true)).join('');

  todayEl.innerHTML = `
    <div class="day-card-head">
      <h2 class="day-card-title">Today</h2>
      <div class="day-card-meta">
        <button class="card-plus-btn" data-action="add-goal-today" title="Add task for today" aria-label="Add task for today" type="button">${PLUS_SVG}</button>
        <span>${todayDone}/${todayTotal}</span>
      </div>
    </div>
    <div class="capsule-list">
      ${habitRows || goalRows ? `${habitRows}${goalRows}` : `<div class="capsule-sub" style="padding:8px 2px;">${query ? 'No matches for your search.' : 'Nothing scheduled today. Tap + to add a habit or task.'}</div>`}
    </div>
  `;

  const tomorrow = addDays(today, 1);
  const tmrGoals = store.state.calendarGoals
    .filter((g) => g.date === tomorrow)
    .filter((g) => matchesFilter(slotFromTime(g.time)) && matchesQuery(`${g.title} ${g.category} ${g.notes}`));
  const tmrHabits = activeHabits
    .filter((h) => isHabitScheduledOn(h, tomorrow) || getLogValue(h, tomorrow) !== 0)
    .filter((h) => matchesFilter(h.routine) && matchesQuery(`${h.name} ${h.routine}`))
    .slice(0, Math.max(0, 6 - tmrGoals.length));

  const tmrDone =
    tmrGoals.filter((g) => g.done).length +
    tmrHabits.filter((h) => isHabitDone(h, tomorrow)).length;
  const tmrTotal = tmrGoals.length + tmrHabits.length;

  const tmrHtml = [
    ...tmrGoals.map((g) => renderGoalCapsule(g, today, false)),
    ...tmrHabits.map((h) => {
      const done = isHabitDone(h, tomorrow);
      const mini = isHabitMini(h, tomorrow);
      const skip = isHabitSkipped(h, tomorrow);
      return `
        <div class="capsule-row ${done ? 'done' : ''}">
          <div class="capsule-main">
            <button class="check-circle ${done ? 'done' : mini ? 'mini' : ''}" data-action="toggle-day" data-habit="${escapeHtml(h.id)}" data-date="${escapeHtml(tomorrow)}" aria-label="${escapeHtml(`Toggle ${h.name} tomorrow`)}" type="button">${done ? CHECK_SVG : mini ? '½' : skip ? FREEZE_SVG : ''}</button>
            <div class="capsule-text">
              <span class="capsule-title">${escapeHtml(h.name)}</span>
              <span class="capsule-sub">${escapeHtml(h.time ? formatTime12h(h.time) : h.routine)}</span>
            </div>
          </div>
          <div class="capsule-actions">
            <button class="tiny-chip" data-action="habit-log-sheet" data-habit="${escapeHtml(h.id)}" data-date="${escapeHtml(tomorrow)}" aria-label="${escapeHtml(`Log options for ${h.name}`)}" title="Quick log options" type="button">•••</button>
          </div>
        </div>
      `;
    })
  ].join('');

  tmrEl.innerHTML = `
    <div class="day-card-head">
      <h2 class="day-card-title">Tomorrow (${escapeHtml(formatShortDate(tomorrow))})</h2>
      <div class="day-card-meta">
        <button class="card-plus-btn" data-action="add-goal-tomorrow" title="Add task for tomorrow" aria-label="Add task for tomorrow" type="button">${PLUS_SVG}</button>
        <span>${tmrDone}/${tmrTotal}</span>
      </div>
    </div>
    <div class="capsule-list">
      ${tmrHtml || '<div class="capsule-sub" style="padding:6px 2px;">No tasks scheduled for tomorrow.</div>'}
    </div>
  `;
}

function renderSchedulePanel(activeHabits, today, query) {
  const stripEl = document.getElementById('scheduleWeekStrip');
  const groupsEl = document.getElementById('scheduleGroups');
  if (!stripEl || !groupsEl) return;

  const sel = store.scheduleDate || today;
  const start = addDays(sel, -3);
  const stripDays = Array.from({ length: 7 }, (_, i) => addDays(start, i));

  stripEl.innerHTML = stripDays
    .map(
      (d) => `
        <button class="wstrip-day ${d === sel ? 'active' : ''} ${d === today ? 'today' : ''}" data-sched-date="${escapeHtml(d)}" type="button">
          <span class="ws-dow">${escapeHtml(getDayLabel(d))}</span>
          <span class="ws-num">${escapeHtml(d.slice(8))}</span>
        </button>
      `
    )
    .join('');

  const matchesQuery = (text) => !query || text.toLowerCase().includes(query);

  const dayGoals = store.state.calendarGoals
    .filter((g) => g.date === sel && matchesQuery(`${g.title} ${g.category} ${g.notes}`))
    .map((g) => ({
      kind: 'goal',
      id: g.id,
      title: g.title,
      tag: g.category || 'Task',
      time: g.time || '',
      slot: slotFromTime(g.time, 'morning'),
      done: g.done,
      notes: g.notes || '',
      sortTime: g.time || '23:59'
    }));

  const dayHabits = activeHabits
    .filter((h) => isHabitScheduledOn(h, sel) || getLogValue(h, sel) !== 0)
    .filter((h) => matchesQuery(`${h.name} ${h.routine} ${h.miniFloor}`))
    .map((h) => ({
      kind: 'habit',
      id: h.id,
      title: h.name,
      tag: h.routine,
      time: h.time || '',
      slot: h.time ? slotFromTime(h.time, h.routine) : h.routine,
      done: isHabitDone(h, sel),
      notes: h.miniFloor ? `Mini floor: ${h.miniFloor}` : '',
      sortTime: h.time || '23:59'
    }));

  const allItems = [...dayGoals, ...dayHabits].sort((a, b) => a.sortTime.localeCompare(b.sortTime));
  const featuredId = allItems.find((x) => x.kind === 'goal' && !x.done)?.id || allItems.find((x) => !x.done)?.id || '';

  const slotMeta = [
    ['morning', 'Morning'],
    ['afternoon', 'Afternoon'],
    ['evening', 'Evening'],
    ['anytime', 'Anytime']
  ];

  const html = slotMeta
    .map(([key, label]) => {
      const items = allItems.filter((x) => x.slot === key);
      if (!items.length) return '';
      const blocks = items
        .map((item) => {
          const isFeatured = item.id === featuredId && !item.done;
          const timeLabel = item.time ? formatTime12h(item.time) : label;
          const noteLines = item.notes
            ? item.notes
                .split('\n')
                .map((l) => l.trim())
                .filter(Boolean)
                .slice(0, 3)
                .map((l) => `– ${escapeHtml(l)}`)
                .join('\n')
            : '';

          return `
            <div class="sched-block ${isFeatured ? 'featured' : ''} ${item.done ? 'done' : ''}" data-open-kind="${item.kind}" data-open-id="${escapeHtml(item.id)}">
              <div class="sched-time-col">
                <span class="sched-time">${escapeHtml(timeLabel)}</span>
                <span class="sched-tag">${escapeHtml(item.tag)}</span>
              </div>
              <div class="sched-body">
                <div class="sched-title-row">
                  <button
                    class="check-circle ${item.done ? 'done' : ''}"
                    data-action="${item.kind === 'goal' ? 'toggle-goal' : 'toggle-day'}"
                    ${item.kind === 'goal' ? `data-id="${escapeHtml(item.id)}"` : `data-habit="${escapeHtml(item.id)}" data-date="${escapeHtml(sel)}"`}
                    aria-label="${escapeHtml(`Toggle ${item.title}`)}"
                    type="button"
                  >${item.done ? CHECK_SVG : ''}</button>
                  <span class="sched-title">${escapeHtml(item.title)}</span>
                </div>
                ${noteLines ? `<div class="sched-notes">${noteLines}</div>` : ''}
              </div>
            </div>
          `;
        })
        .join('');

      return `
        <div class="sched-group">
          <div class="sched-group-label">${label}</div>
          ${blocks}
        </div>
      `;
    })
    .filter(Boolean)
    .join('');

  groupsEl.innerHTML = html || '<p class="sched-empty">No scheduled habits or tasks for this day.</p>';
}

function renderWeekMatrix(activeHabits, archivedHabits, today, query) {
  const container = document.getElementById('boardContainer');
  const weekLabel = document.getElementById('weekLabel');
  if (!container) return;

  const weekDays = getWeekDays(store.selectedWeekStart);
  if (weekLabel) {
    weekLabel.textContent = `${formatShortDate(weekDays[0])} – ${formatShortDate(weekDays[6])}`;
  }

  if (store.showArchived) {
    const filtered = archivedHabits.filter(
      (h) => !query || `${h.name} ${h.routine} ${h.miniFloor}`.toLowerCase().includes(query)
    );
    if (!filtered.length) {
      container.innerHTML = '<p class="muted sm-text" style="margin:6px 0 0;">No archived habits.</p>';
      return;
    }
    container.innerHTML = `
      <div class="archived-list">
        ${filtered
          .map(
            (h) => `
              <div class="archived-row">
                <div class="habit-cell-title">
                  <span class="habit-swatch" style="background:${sanitizeHexColor(h.color, '#8fd6c6')}" aria-hidden="true"></span>
                  <div>
                    <div class="habit-name">${escapeHtml(h.name)}</div>
                    <div class="habit-meta">${escapeHtml(formatDaysOfWeekShort(h.daysOfWeek))} · ${escapeHtml(h.routine)}</div>
                  </div>
                </div>
                <div class="capsule-actions">
                  <button class="tiny-chip" data-action="unarchive-habit" data-habit="${escapeHtml(h.id)}" type="button">Restore</button>
                  <button class="tiny-chip" data-action="edit-habit" data-habit="${escapeHtml(h.id)}" type="button">Edit</button>
                </div>
              </div>
            `
          )
          .join('')}
      </div>
    `;
    return;
  }

  const habits = activeHabits.filter(
    (h) =>
      (store.routineFilter === 'all' || h.routine === store.routineFilter) &&
      (!query || `${h.name} ${h.routine} ${h.miniFloor}`.toLowerCase().includes(query))
  );

  if (!habits.length) {
    container.innerHTML = '<p class="muted sm-text" style="margin:6px 0 0;">No habits in this view yet.</p>';
    return;
  }

  const rows = habits
    .map((h, idx) => {
      const streak = calcStreak(h, today);
      const ema = calcEMA(h, today);
      const weekCount = weekDays.filter((d) => isHabitDone(h, d) || isHabitMini(h, d)).length;
      const schedLabel = formatDaysOfWeekShort(h.daysOfWeek);
      const cells = weekDays
        .map((d) => {
          const meta = getDayCellMeta(h, d);
          return `
            <td>
              <button
                class="day-btn ${meta.cls} ${d === today ? 'today' : ''}"
                data-action="toggle-day"
                data-habit="${escapeHtml(h.id)}"
                data-date="${escapeHtml(d)}"
                title="${escapeHtml(meta.title)}"
                aria-label="${escapeHtml(`${h.name} on ${d}: ${meta.title}`)}"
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
              <span class="habit-swatch" style="background:${sanitizeHexColor(h.color, '#8fd6c6')}" aria-hidden="true"></span>
              <div style="min-width:0;">
                <div class="habit-name">${escapeHtml(h.name)}</div>
                <div class="habit-meta">${weekCount}/${h.weeklyGoal}d · ${streak}d · ${ema}%${schedLabel !== 'Every day' ? ` · ${escapeHtml(schedLabel)}` : ''}</div>
              </div>
            </div>
          </td>
          ${cells}
          <td>
            <div class="row-actions-cell">
              <button class="reorder-btn" data-action="move-habit-up" data-habit="${escapeHtml(h.id)}" ${idx === 0 ? 'disabled' : ''} aria-label="${escapeHtml(`Move ${h.name} up`)}" title="Move up" type="button">↑</button>
              <button class="reorder-btn" data-action="move-habit-down" data-habit="${escapeHtml(h.id)}" ${idx === habits.length - 1 ? 'disabled' : ''} aria-label="${escapeHtml(`Move ${h.name} down`)}" title="Move down" type="button">↓</button>
              <button class="row-edit-btn" data-action="edit-habit" data-habit="${escapeHtml(h.id)}" type="button">Edit</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="board-table-wrap">
      <table class="board-table" data-visible-habits="${escapeHtml(habits.map((h) => h.id).join(','))}">
        <thead>
          <tr>
            <th>Habit</th>
            ${weekDays
              .map(
                (d) =>
                  `<th class="${d === today ? 'today-col' : ''}"><div>${escapeHtml(getDayLabel(d))}</div><span class="dow-num">${escapeHtml(d.slice(8))}</span></th>`
              )
              .join('')}
            <th></th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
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
  document.getElementById('habitTimeInput').value = habit ? habit.time || '' : '';
  document.getElementById('habitEmojiInput').value = habit ? habit.emoji || '·' : '·';
  document.getElementById('habitDailyTarget').value = habit ? habit.dailyTarget : 1;
  document.getElementById('habitWeeklyGoal').value = habit ? habit.weeklyGoal : 6;
  document.getElementById('habitColorInput').value = habit ? habit.color : '#8fd6c6';
  document.getElementById('habitRoutineInput').value = habit ? habit.routine : 'anytime';
  document.getElementById('habitMiniFloorInput').value = habit ? habit.miniFloor : '';

  const days = Array.isArray(habit?.daysOfWeek) && habit.daysOfWeek.length
    ? new Set(habit.daysOfWeek)
    : new Set([0, 1, 2, 3, 4, 5, 6]);
  document.querySelectorAll('#habitDaysRow input[name="habitDay"]').forEach((input) => {
    input.checked = days.has(Number(input.value));
  });

  const archivedInput = document.getElementById('habitArchivedInput');
  if (archivedInput) archivedInput.checked = Boolean(habit?.archived);

  title.textContent = habit ? 'Edit Habit' : 'Add Habit';
  delBtn.classList.toggle('hidden', !habit);
  modal.classList.remove('hidden');
}

export function renderBoard() {
  const today = toDateKey();
  const query = (store.searchQuery || '').trim().toLowerCase();
  const allSorted = sortHabits(store.state.habits);
  const activeHabits = allSorted.filter((h) => !h.archived);
  const archivedHabits = allSorted.filter((h) => h.archived);

  renderLeftRail(activeHabits, today);
  renderFilterPills(activeHabits, archivedHabits, today);
  renderDayCards(activeHabits, today, query);
  renderSchedulePanel(activeHabits, today, query);
  renderWeekMatrix(activeHabits, archivedHabits, today, query);
}

function attachLongPress(container) {
  if (!container) return;
  const cancel = () => {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  };

  container.addEventListener(
    'touchstart',
    (e) => {
      const btn = e.target.closest('button[data-action="toggle-day"][data-habit][data-date]');
      if (!btn) return;
      const touch = e.touches?.[0];
      touchStartX = touch ? touch.clientX : 0;
      touchStartY = touch ? touch.clientY : 0;
      cancel();
      longPressTimer = setTimeout(() => {
        suppressNextClick = true;
        openHabitLogSheet(btn.dataset.habit, btn.dataset.date);
        longPressTimer = null;
      }, 450);
    },
    { passive: true }
  );

  container.addEventListener(
    'touchmove',
    (e) => {
      if (!longPressTimer) return;
      const touch = e.touches?.[0];
      if (!touch) return;
      if (Math.hypot(touch.clientX - touchStartX, touch.clientY - touchStartY) > 10) cancel();
    },
    { passive: true }
  );
  container.addEventListener(
    'touchend',
    () => {
      cancel();
      if (suppressNextClick) {
        setTimeout(() => {
          suppressNextClick = false;
        }, 400);
      }
    },
    { passive: true }
  );
  container.addEventListener('touchcancel', cancel, { passive: true });
}

export function initBoard() {
  document.getElementById('diaryPromoCard')?.addEventListener('click', () => {
    store.activeTab = 'diary';
    notify();
  });

  document.getElementById('openRitualBtn')?.addEventListener('click', () => {
    openRitualModal();
  });

  document.getElementById('overduePromoCard')?.addEventListener('click', () => {
    const today = toDateKey();
    const overdue = store.state.calendarGoals.filter((g) => !g.done && g.date < today).length;
    if (overdue > 0) {
      let moved = 0;
      mutateState((s) => {
        moved = rollOverdueGoals(s);
      });
      showToast(`Rolled ${moved} overdue task${moved === 1 ? '' : 's'} to today.`);
    } else {
      store.activeTab = 'calendar';
      notify();
    }
  });

  document.getElementById('ratePromoCard')?.addEventListener('click', () => {
    store.activeTab = 'analytics';
    notify();
  });
  document.getElementById('ratePromoCard')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      store.activeTab = 'analytics';
      notify();
    }
  });

  document.getElementById('routinePills')?.addEventListener('click', (e) => {
    const archBtn = e.target.closest('button[data-toggle-archived]');
    if (archBtn) {
      store.showArchived = !store.showArchived;
      notify();
      return;
    }
    const btn = e.target.closest('button[data-filter]');
    if (!btn) return;
    store.showArchived = false;
    store.routineFilter = btn.dataset.filter;
    notify();
  });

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

  document.getElementById('addHabitBtn')?.addEventListener('click', () => openHabitModal(null));
  document.getElementById('scheduleAddBtn')?.addEventListener('click', () => {
    openGoalModal(null, store.scheduleDate || toDateKey());
  });

  document.getElementById('habitLogSheet')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-log-mode]');
    if (!btn || !activeSheetHabitId) return;
    const mode = btn.dataset.logMode;
    const habitId = activeSheetHabitId;
    const dateKey = activeSheetDate || toDateKey();
    document.getElementById('habitLogSheet')?.classList.add('hidden');
    if (mode === 'edit') {
      openHabitModal(habitId);
    } else {
      setHabitLogMode(habitId, dateKey, mode);
    }
  });

  const handleBoardAction = (e) => {
    const btn = e.target.closest('button[data-action]');
    if (btn) {
      e.stopPropagation();
      const { action, habit, date, id, goalId, subtaskId } = btn.dataset;
      if (action === 'toggle-day' && suppressNextClick) {
        suppressNextClick = false;
        return;
      }
      if (action === 'toggle-day') {
        const mode = e.altKey ? 'skip' : e.shiftKey ? 'mini' : 'step';
        cycleHabitLog(habit, date, mode);
      } else if (action === 'habit-log-sheet') {
        openHabitLogSheet(habit, date);
      } else if (action === 'edit-habit') {
        openHabitModal(habit);
      } else if (action === 'unarchive-habit') {
        mutateState((s) => {
          const h = s.habits.find((item) => item.id === habit);
          if (h) h.archived = false;
        });
        showToast('Habit restored.');
      } else if (action === 'move-habit-up' || action === 'move-habit-down') {
        const table = document.querySelector('#boardContainer table[data-visible-habits]');
        const visibleIds = (table?.dataset.visibleHabits || '').split(',').filter(Boolean);
        moveHabitOrder(habit, action === 'move-habit-up' ? -1 : 1, visibleIds);
      } else if (action === 'toggle-goal') {
        toggleGoalWithRecurrence(id);
      } else if (action === 'toggle-subtask') {
        mutateState((s) => {
          const g = s.calendarGoals.find((item) => item.id === goalId);
          const st = g?.subtasks?.find((item) => item.id === subtaskId);
          if (st) st.done = !st.done;
        });
      } else if (action === 'edit-goal') {
        openGoalModal(id);
      } else if (action === 'focus-goal') {
        startFocusForGoal(id);
      } else if (action === 'add-goal-today') {
        openGoalModal(null, toDateKey());
      } else if (action === 'add-goal-tomorrow') {
        openGoalModal(null, addDays(toDateKey(), 1));
      }
      return;
    }

    const schedBlock = e.target.closest('[data-open-kind][data-open-id]');
    if (schedBlock) {
      if (schedBlock.dataset.openKind === 'goal') openGoalModal(schedBlock.dataset.openId);
      else openHabitModal(schedBlock.dataset.openId);
    }
  };

  ['todayCard', 'tomorrowCard', 'boardContainer', 'scheduleGroups'].forEach((id) => {
    const el = document.getElementById(id);
    el?.addEventListener('click', handleBoardAction);
    attachLongPress(el);
  });

  document.getElementById('scheduleWeekStrip')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-sched-date]');
    if (!btn) return;
    store.scheduleDate = btn.dataset.schedDate;
    notify();
  });

  document.getElementById('habitForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('habitIdInput').value;
    const dayChecks = [...document.querySelectorAll('#habitDaysRow input[name="habitDay"]')];
    const selectedDays = dayChecks.length
      ? dayChecks
          .filter((el) => el.checked)
          .map((el) => Number(el.value))
          .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
          .sort((a, b) => a - b)
      : [0, 1, 2, 3, 4, 5, 6];

    if (dayChecks.length && selectedDays.length === 0) {
      showToast('Pick at least one scheduled day.');
      return;
    }

    const payload = {
      name: document.getElementById('habitNameInput').value.trim(),
      time: document.getElementById('habitTimeInput').value || '',
      emoji: document.getElementById('habitEmojiInput').value.trim() || '·',
      dailyTarget: Math.max(1, Number(document.getElementById('habitDailyTarget').value || 1)),
      weeklyGoal: Math.min(7, Math.max(1, Number(document.getElementById('habitWeeklyGoal').value || 6))),
      color: document.getElementById('habitColorInput').value || '#8fd6c6',
      routine: document.getElementById('habitRoutineInput').value || 'anytime',
      miniFloor: document.getElementById('habitMiniFloorInput').value.trim(),
      daysOfWeek: [...new Set(selectedDays)],
      archived: Boolean(document.getElementById('habitArchivedInput')?.checked)
    };

    if (!payload.name) return;

    mutateState((s) => {
      if (id) {
        const existing = s.habits.find((h) => h.id === id);
        if (existing) Object.assign(existing, payload);
      } else {
        const maxOrder = s.habits.reduce((m, h, idx) => Math.max(m, Number(h.sortOrder ?? idx)), -1);
        s.habits.push({ id: uid('hab'), ...payload, sortOrder: maxOrder + 1, logs: {} });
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
