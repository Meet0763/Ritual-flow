import { notify, store } from './state.js';
import {
  addDays,
  calcEMA,
  calcStreak,
  escapeHtml,
  getHabitCompletionRatio,
  getStartOfWeekMonday,
  parseDateKey,
  sanitizeHexColor,
  toDateKey
} from './utils.js';

function getDailyScore(activeHabits, dateKey) {
  if (activeHabits.length === 0) return 0;
  let total = 0;
  let counted = 0;
  for (const h of activeHabits) {
    const ratio = getHabitCompletionRatio(h, dateKey);
    if (ratio === null) continue;
    total += ratio;
    counted += 1;
  }
  return counted > 0 ? total / counted : 0;
}

export function renderAnalytics() {
  const kpiEl = document.getElementById('analyticsKpiGrid');
  const heatmapEl = document.getElementById('heatmapContainer');
  const weekdayEl = document.getElementById('weekdayStatsContainer');
  const strengthEl = document.getElementById('habitStrengthList');
  if (!heatmapEl || !weekdayEl || !strengthEl) return;

  const today = toDateKey();
  const activeHabits = store.state.habits.filter((h) => !h.archived);

  // Align the start of the heatmap to Monday so each row always represents the same weekday
  const heatmapStart = getStartOfWeekMonday(addDays(today, -179));
  const days = [];
  const scoreByDate = new Map();
  let cursor = heatmapStart;
  while (cursor <= today) {
    days.push(cursor);
    scoreByDate.set(cursor, getDailyScore(activeHabits, cursor));
    cursor = addDays(cursor, 1);
  }

  // Summary metrics inside top ledger strip (reusing computed daily scores)
  if (kpiEl) {
    let score30 = 0;
    let focus30 = 0;
    for (let i = 0; i < 30; i++) {
      const k = addDays(today, -i);
      score30 += scoreByDate.has(k) ? scoreByDate.get(k) : getDailyScore(activeHabits, k);
      focus30 += Number(store.state.focusMinutesByDate[k] || 0);
    }
    const activeDays = days.filter((k) => {
      const s = scoreByDate.get(k) || 0;
      const m = Number(store.state.focusMinutesByDate[k] || 0);
      return s > 0 || m > 0;
    }).length;
    const avg30 = activeHabits.length ? Math.round((score30 / 30) * 100) : 0;
    const bestEma = activeHabits.reduce((max, h) => Math.max(max, calcEMA(h, today)), 0);

    kpiEl.innerHTML = `
      <div class="kpi-card">
        <div class="kpi-value">${avg30}%</div>
        <div class="kpi-label">30-day average</div>
        <div class="kpi-sub">Daily habit completion</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-value">${activeDays}d</div>
        <div class="kpi-label">Active days</div>
        <div class="kpi-sub">In last ${days.length} days</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-value">${(focus30 / 60).toFixed(1)}h</div>
        <div class="kpi-label">Focus (30d)</div>
        <div class="kpi-sub">${focus30}m total logged</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-value">${bestEma}%</div>
        <div class="kpi-label">Strongest habit</div>
        <div class="kpi-sub">${activeHabits.length} active habit${activeHabits.length === 1 ? '' : 's'}</div>
      </div>
    `;
  }

  heatmapEl.innerHTML = `
    <div class="heatmap-layout">
      <div class="hm-dow-col" aria-hidden="true">
        <span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span><span>Sun</span>
      </div>
      <div class="heatmap-grid">
        ${days
          .map((dateKey) => {
            const score = scoreByDate.get(dateKey) || 0;
            const mins = Number(store.state.focusMinutesByDate[dateKey] || 0);
            let lvl = '';
            if (score >= 0.85) lvl = 'hm-4';
            else if (score >= 0.6) lvl = 'hm-3';
            else if (score >= 0.35) lvl = 'hm-2';
            else if (score > 0 || mins > 0) lvl = 'hm-1';

            const tip = escapeHtml(`${dateKey}: ${Math.round(score * 100)}% habits · ${mins}m focus`);
            return `<button class="hm-cell ${lvl}" data-jump-date="${dateKey}" title="${tip}" aria-label="${tip}" type="button"></button>`;
          })
          .join('')}
      </div>
    </div>
  `;

  // Weekday Reliability (Last 60 days, reusing computed daily scores)
  const weekdayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const buckets = Array.from({ length: 7 }, () => ({ scoreSum: 0, focusSum: 0, count: 0 }));

  for (let i = 0; i < 60; i++) {
    const dateKey = addDays(today, -i);
    const jsDay = parseDateKey(dateKey).getDay(); // 0=Sun..6=Sat
    const idx = jsDay === 0 ? 6 : jsDay - 1;
    const score = scoreByDate.has(dateKey)
      ? scoreByDate.get(dateKey)
      : getDailyScore(activeHabits, dateKey);
    buckets[idx].scoreSum += score;
    buckets[idx].focusSum += Number(store.state.focusMinutesByDate[dateKey] || 0);
    buckets[idx].count += 1;
  }

  const pcts = buckets.map((b) => (b.count ? Math.round((b.scoreSum / b.count) * 100) : 0));
  const topPct = Math.max(...pcts, 0);

  weekdayEl.innerHTML = `<div class="stat-list">${buckets
    .map((b, i) => {
      const pct = pcts[i];
      const avgMins = b.count ? Math.round(b.focusSum / b.count) : 0;
      const isBest = topPct > 0 && pct === topPct;
      return `
        <div class="stat-row ${isBest ? 'best' : ''}">
          <span class="stat-day">${weekdayNames[i]}</span>
          <div class="bar-wrap"><div class="bar-fill" style="width:${pct}%"></div></div>
          <span class="stat-metric muted">${pct}% &middot; ${avgMins}m</span>
        </div>
      `;
    })
    .join('')}</div>`;

  // Habit Strength (EMA)
  const ranked = [...activeHabits]
    .map((h) => ({ habit: h, ema: calcEMA(h, today), streak: calcStreak(h, today) }))
    .sort((a, b) => b.ema - a.ema);

  strengthEl.innerHTML =
    ranked.length === 0
      ? '<p class="muted sm-text" style="margin:0;">Add habits on the Board to track strength scores.</p>'
      : `<div class="stat-list">${ranked
          .map(
            ({ habit, ema, streak }) => `
              <div class="stat-row">
                <span class="stat-label-wrap">
                  <span class="habit-swatch" style="background:${sanitizeHexColor(habit.color)}" aria-hidden="true"></span>
                  <span class="stat-label">${escapeHtml(habit.name)}</span>
                </span>
                <div class="bar-wrap"><div class="bar-fill" style="width:${ema}%; background:${sanitizeHexColor(habit.color)};"></div></div>
                <span class="stat-metric muted">${ema}% &middot; ${streak}d</span>
              </div>
            `
          )
          .join('')}</div>`;
}

export function initAnalytics() {
  document.getElementById('heatmapContainer')?.addEventListener('click', (e) => {
    const cell = e.target.closest('button[data-jump-date]');
    if (!cell) return;
    store.selectedWeekStart = getStartOfWeekMonday(cell.dataset.jumpDate);
    store.activeTab = 'board';
    notify();
  });
}
