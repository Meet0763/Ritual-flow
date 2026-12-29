import { notify, store } from './state.js';
import {
  addDays,
  calcEMA,
  calcStreak,
  escapeHtml,
  getDayLabel,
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
  const topEl = document.getElementById('statsBentoTop');
  const heatmapEl = document.getElementById('heatmapContainer');
  const weekdayEl = document.getElementById('weekdayStatsContainer');
  const strengthEl = document.getElementById('habitStrengthList');
  if (!heatmapEl || !weekdayEl || !strengthEl) return;

  const today = toDateKey();
  const activeHabits = store.state.habits.filter((h) => !h.archived);

  // Align the start of the annual heatmap to Monday so each row always represents the same weekday
  const heatmapStart = getStartOfWeekMonday(addDays(today, -364));
  const days = [];
  const scoreByDate = new Map();
  let cursor = heatmapStart;
  while (cursor <= today) {
    days.push(cursor);
    scoreByDate.set(cursor, getDailyScore(activeHabits, cursor));
    cursor = addDays(cursor, 1);
  }

  if (topEl) {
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
    const rankedForTop = activeHabits
      .map((h) => ({ name: h.name, ema: calcEMA(h, today) }))
      .sort((a, b) => b.ema - a.ema);
    const bestHabit = rankedForTop[0] || null;
    const bestEma = bestHabit ? bestHabit.ema : 0;

    const last7 = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
    const barsHtml = last7
      .map((d) => {
        const pct = Math.round((scoreByDate.get(d) || 0) * 100);
        const dayNum = d.slice(8);
        const letter = getDayLabel(d).slice(0, 1).toUpperCase();
        return `
          <div class="hbar-col ${d === today ? 'today' : ''}" title="${escapeHtml(`${d}: ${pct}%`)}">
            <span class="hbar-pct">${pct}%</span>
            <div class="hbar-track"><div class="hbar-fill" style="height:${Math.max(10, pct)}%"></div></div>
            <span class="hbar-day">${escapeHtml(`${dayNum}${letter}`)}</span>
          </div>
        `;
      })
      .join('');

    topEl.innerHTML = `
      <div class="stats-hero-card">
        <div>
          <div class="rate-hero">${avg30}%</div>
          <div class="rate-label">30-day habit success rate</div>
        </div>
        <div class="hatched-bars" style="min-width:210px; flex:1; max-width:280px;">${barsHtml}</div>
      </div>
      <div class="stats-kpi-tile blue">
        <div class="stats-kpi-title">Active days</div>
        <div class="stats-kpi-num">${activeDays}d</div>
        <div class="stats-kpi-sub">In last ${days.length} days</div>
      </div>
      <div class="stats-kpi-tile coral">
        <div class="stats-kpi-title">Focus (30d)</div>
        <div class="stats-kpi-num">${(focus30 / 60).toFixed(1)}h</div>
        <div class="stats-kpi-sub">${focus30}m logged</div>
      </div>
      <div class="stats-kpi-tile dark">
        <div class="stats-kpi-title">Strongest habit</div>
        <div class="stats-kpi-num" style="color:var(--mint);">${bestEma}%</div>
        <div class="stats-kpi-sub">${bestHabit ? escapeHtml(`${bestHabit.name} · ${activeHabits.length} active`) : 'No active habits yet'}</div>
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
            return `<button class="hm-cell ${lvl}" data-jump-date="${escapeHtml(dateKey)}" title="${tip}" aria-label="${tip}" type="button"></button>`;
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
    const jsDay = parseDateKey(dateKey).getDay();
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
      ? '<p class="muted sm-text" style="margin:0;">Add habits on Home to track strength scores.</p>'
      : `<div class="stat-list">${ranked
          .map(
            ({ habit, ema, streak }) => `
              <div class="stat-row">
                <span class="stat-label-wrap">
                  <span class="habit-swatch" style="background:${sanitizeHexColor(habit.color, '#8fd6c6')}" aria-hidden="true"></span>
                  <span class="stat-label">${escapeHtml(habit.name)}</span>
                </span>
                <div class="bar-wrap"><div class="bar-fill" style="width:${ema}%; background:${sanitizeHexColor(habit.color, '#8fd6c6')};"></div></div>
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
