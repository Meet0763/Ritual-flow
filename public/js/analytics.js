import { mutateState, notify, showToast, store } from './state.js';
import {
  addDays,
  calcEMA,
  calcStreak,
  escapeHtml,
  formatShortDate,
  getDayLabel,
  getHabitCompletionRatio,
  getIsoWeekRange,
  getStartOfWeekMonday,
  isHabitScheduledOn,
  isPlainObject,
  parseDateKey,
  sanitizeHexColor,
  toDateKey,
  uid
} from './utils.js';

const VALID_RANGES = new Set([30, 90, 365]);

function getRangeDays() {
  const raw = Number(store.state.settings?.statsRangeDays || 30);
  return VALID_RANGES.has(raw) ? raw : 30;
}

function getRangeLabel(days) {
  return days === 365 ? '1Y' : `${days}d`;
}

function getDailyMetrics(activeHabits, dateKey) {
  if (activeHabits.length === 0) return { score: 0, counted: 0, hasActivity: false };
  let total = 0;
  let counted = 0;
  let hasActivity = false;
  for (const h of activeHabits) {
    const ratio = getHabitCompletionRatio(h, dateKey);
    if (ratio === null) continue;
    total += ratio;
    counted += 1;
    if (ratio > 0) hasActivity = true;
  }
  return {
    score: counted > 0 ? total / counted : null,
    counted,
    hasActivity
  };
}

function getFocusMinutes(dateKey) {
  return Number(store.state.focusMinutesByDate?.[dateKey] || 0);
}

function getFocusSessions() {
  return Array.isArray(store.state.focusSessions) ? store.state.focusSessions : [];
}

function getCheckIns() {
  return isPlainObject(store.state.checkIns) ? store.state.checkIns : {};
}

function averageScoreForDates(dates, metricsByDate) {
  let sum = 0;
  let count = 0;
  for (const d of dates) {
    const m = metricsByDate.get(d);
    if (m && m.score !== null) {
      sum += m.score;
      count += 1;
    }
  }
  return count > 0 ? { avg: sum / count, count } : { avg: null, count: 0 };
}

function buildInsights(activeHabits, metricsByDate, today, rangeDays) {
  const checkIns = getCheckIns();
  const focusSessions = getFocusSessions();
  const rangeStart = addDays(today, -(rangeDays - 1));
  const insights = [];

  const sessionsInRange = focusSessions.filter(
    (s) => s && typeof s.date === 'string' && s.date >= rangeStart && s.date <= today
  );
  const checkInsInRange = Object.entries(checkIns).filter(
    ([d, v]) => d >= rangeStart && d <= today && isPlainObject(v)
  );

  // 1. Morning vs later focus completion rate
  if (sessionsInRange.length >= 2) {
    const morningDays = new Set();
    const laterDays = new Set();
    let cleanSessions = 0;
    let trackedSessions = 0;

    for (const s of sessionsInRange) {
      const created = s.createdAt ? new Date(s.createdAt) : null;
      const hour = created && !Number.isNaN(created.getTime()) ? created.getHours() : null;
      if (hour !== null) {
        if (hour < 12) morningDays.add(s.date);
        else laterDays.add(s.date);
      }
      if (typeof s.distractions === 'number') {
        trackedSessions += 1;
        if (s.distractions === 0) cleanSessions += 1;
      }
    }

    const onlyMorning = [...morningDays].filter((d) => !laterDays.has(d));
    const onlyLater = [...laterDays].filter((d) => !morningDays.has(d));
    const mStats = averageScoreForDates(onlyMorning, metricsByDate);
    const lStats = averageScoreForDates(onlyLater, metricsByDate);

    if (mStats.count >= 2 && lStats.count >= 2) {
      const mPct = Math.round(mStats.avg * 100);
      const lPct = Math.round(lStats.avg * 100);
      const delta = mPct - lPct;
      if (delta !== 0) {
        insights.push({
          tone: delta > 0 ? 'mint' : 'coral',
          label: 'Morning vs later focus',
          metric: `${delta > 0 ? '+' : ''}${delta}%`,
          text:
            delta > 0
              ? `Days with morning focus average ${mPct}% habits vs ${lPct}% on later-focus days.`
              : `Later-focus days average ${lPct}% habits vs ${mPct}% on morning-focus days.`
        });
      }
    }

    if (trackedSessions >= 3) {
      const cleanPct = Math.round((cleanSessions / trackedSessions) * 100);
      insights.push({
        tone: cleanPct >= 70 ? 'mint' : 'blue',
        label: 'Clean focus blocks',
        metric: `${cleanPct}%`,
        text: `${cleanSessions} of ${trackedSessions} focus blocks had zero logged distractions.`
      });
    }
  }

  // 2. Mood & Energy delta vs habit completion %
  const highMood = [];
  const lowMood = [];
  const highEnergy = [];
  const lowEnergy = [];
  for (const [d, ci] of checkInsInRange) {
    const m = metricsByDate.get(d);
    if (!m || m.score === null) continue;
    const mood = Number(ci.mood || 0);
    const energy = Number(ci.energy || 0);
    if (mood >= 4) highMood.push(d);
    else if (mood >= 1 && mood <= 3) lowMood.push(d);
    if (energy >= 4) highEnergy.push(d);
    else if (energy >= 1 && energy <= 3) lowEnergy.push(d);
  }

  const hmStats = averageScoreForDates(highMood, metricsByDate);
  const lmStats = averageScoreForDates(lowMood, metricsByDate);
  if (hmStats.count >= 2 && lmStats.count >= 2) {
    const hPct = Math.round(hmStats.avg * 100);
    const lPct = Math.round(lmStats.avg * 100);
    const delta = hPct - lPct;
    insights.push({
      tone: delta >= 0 ? 'mint' : 'coral',
      label: 'Mood vs habits',
      metric: `${delta >= 0 ? '+' : ''}${delta}%`,
      text: `High-mood days (4–5) average ${hPct}% completion vs ${lPct}% on lower-mood days (1–3).`
    });
  }

  const heStats = averageScoreForDates(highEnergy, metricsByDate);
  const leStats = averageScoreForDates(lowEnergy, metricsByDate);
  if (heStats.count >= 2 && leStats.count >= 2) {
    const hPct = Math.round(heStats.avg * 100);
    const lPct = Math.round(leStats.avg * 100);
    const delta = hPct - lPct;
    insights.push({
      tone: delta >= 0 ? 'blue' : 'coral',
      label: 'Energy vs habits',
      metric: `${delta >= 0 ? '+' : ''}${delta}%`,
      text: `High-energy days (4–5) hit ${hPct}% habits vs ${lPct}% on lower-energy days (1–3).`
    });
  }

  // 3. Rest/skip day impact on next-day focus & habits
  const afterSkipFocus = [];
  const afterRegularFocus = [];
  for (let i = rangeDays - 1; i >= 1; i--) {
    const d = addDays(today, -i);
    const nextD = addDays(d, 1);
    const hadSkip = activeHabits.some((h) => (h.logs || {})[d] === 'skip');
    const nextFocus = getFocusMinutes(nextD);
    if (hadSkip) afterSkipFocus.push(nextFocus);
    else if (metricsByDate.get(d)?.counted > 0) afterRegularFocus.push(nextFocus);
  }
  if (afterSkipFocus.length >= 2 && afterRegularFocus.length >= 2) {
    const skipAvg = Math.round(afterSkipFocus.reduce((a, b) => a + b, 0) / afterSkipFocus.length);
    const regAvg = Math.round(afterRegularFocus.reduce((a, b) => a + b, 0) / afterRegularFocus.length);
    const diff = skipAvg - regAvg;
    insights.push({
      tone: 'blue',
      label: 'Rest-day rebound',
      metric: `${diff >= 0 ? '+' : ''}${diff}m`,
      text: `Days after a logged rest/freeze average ${skipAvg}m focus vs ${regAvg}m after regular days.`
    });
  }

  // 4. Strongest vs toughest weekday across selected range
  const weekdayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const wdBuckets = Array.from({ length: 7 }, () => ({ sum: 0, count: 0 }));
  for (let i = 0; i < rangeDays; i++) {
    const d = addDays(today, -i);
    const m = metricsByDate.get(d);
    if (!m || m.score === null) continue;
    const jsDay = parseDateKey(d).getDay();
    const idx = jsDay === 0 ? 6 : jsDay - 1;
    wdBuckets[idx].sum += m.score;
    wdBuckets[idx].count += 1;
  }
  const eligibleWd = wdBuckets
    .map((b, idx) => (b.count >= 2 ? { name: weekdayNames[idx], pct: Math.round((b.sum / b.count) * 100) } : null))
    .filter(Boolean)
    .sort((a, b) => b.pct - a.pct);

  if (eligibleWd.length >= 2) {
    const best = eligibleWd[0];
    const worst = eligibleWd[eligibleWd.length - 1];
    if (best.pct - worst.pct >= 8) {
      insights.push({
        tone: 'mint',
        label: 'Best weekday',
        metric: best.name,
        text: `${best.name} leads at ${best.pct}% completion, compared to ${worst.name} at ${worst.pct}%.`
      });
    }
  }

  return {
    insights,
    meta: {
      checkIns: checkInsInRange.length,
      focusSessions: sessionsInRange.length
    }
  };
}

function buildWeeklyReview(activeHabits, metricsByDate, today) {
  const { start, end } = getIsoWeekRange(today);
  const prevStart = addDays(start, -7);
  const prevEnd = addDays(start, -1);

  const weekDates = [];
  let c = start;
  while (c <= end && c <= today) {
    weekDates.push(c);
    c = addDays(c, 1);
  }
  const prevDates = [];
  c = prevStart;
  while (c <= prevEnd) {
    prevDates.push(c);
    c = addDays(c, 1);
  }

  const ensureMetric = (d) => {
    if (!metricsByDate.has(d)) metricsByDate.set(d, getDailyMetrics(activeHabits, d));
    return metricsByDate.get(d);
  };
  for (const d of [...weekDates, ...prevDates]) ensureMetric(d);

  const curAvg = averageScoreForDates(weekDates, metricsByDate);
  const prevAvg = averageScoreForDates(prevDates, metricsByDate);
  const ratePct = curAvg.avg !== null ? Math.round(curAvg.avg * 100) : null;
  const prevPct = prevAvg.avg !== null ? Math.round(prevAvg.avg * 100) : null;
  const delta = ratePct !== null && prevPct !== null ? ratePct - prevPct : null;

  let focusMins = 0;
  for (const d of weekDates) focusMins += getFocusMinutes(d);
  const focusSessions = getFocusSessions().filter((s) => s && s.date >= start && s.date <= end);
  const focusHours = (focusMins / 60).toFixed(1);

  // Strongest / weakest scheduled habit this week
  const habitScores = [];
  for (const h of activeHabits) {
    let sum = 0;
    let scheduled = 0;
    for (const d of weekDates) {
      if (!isHabitScheduledOn(h, d)) continue;
      const ratio = getHabitCompletionRatio(h, d);
      if (ratio === null) continue;
      sum += ratio;
      scheduled += 1;
    }
    if (scheduled > 0) {
      habitScores.push({ habit: h, pct: Math.round((sum / scheduled) * 100), scheduled });
    }
  }
  habitScores.sort((a, b) => b.pct - a.pct);
  const strongest = habitScores[0] || null;
  const weakest = habitScores.length >= 2 ? habitScores[habitScores.length - 1] : null;

  // Mood & energy averages from checkIns
  const checkIns = getCheckIns();
  let moodSum = 0;
  let moodCount = 0;
  let energySum = 0;
  let energyCount = 0;
  for (const d of weekDates) {
    const ci = checkIns[d];
    if (!isPlainObject(ci)) continue;
    if (Number(ci.mood) >= 1) {
      moodSum += Number(ci.mood);
      moodCount += 1;
    }
    if (Number(ci.energy) >= 1) {
      energySum += Number(ci.energy);
      energyCount += 1;
    }
  }
  const avgMood = moodCount > 0 ? (moodSum / moodCount).toFixed(1) : null;
  const avgEnergy = energyCount > 0 ? (energySum / energyCount).toFixed(1) : null;

  const doneTasks = (store.state.calendarGoals || []).filter(
    (g) => g.done && g.date >= start && g.date <= end
  ).length;

  const title = `Weekly Review · ${formatShortDate(start)} – ${formatShortDate(end)}`;
  const bodyLines = [
    `Week: ${start} to ${end}`,
    `Habit completion: ${ratePct !== null ? `${ratePct}%` : 'No scheduled habits yet'}${
      delta !== null ? ` (${delta >= 0 ? '+' : ''}${delta}% vs previous week)` : ''
    }`,
    `Focus time: ${focusHours}h (${focusMins}m across ${focusSessions.length} logged block${focusSessions.length === 1 ? '' : 's'})`,
    `Tasks completed: ${doneTasks}`,
    strongest ? `Strongest habit: ${strongest.habit.name} (${strongest.pct}%)` : null,
    weakest ? `Needs attention: ${weakest.habit.name} (${weakest.pct}%)` : null,
    `Check-ins: Mood ${avgMood ?? '—'}/5 · Energy ${avgEnergy ?? '—'}/5 (${Math.max(moodCount, energyCount)} logged)`
  ].filter(Boolean);

  return {
    start,
    end,
    title,
    body: bodyLines.join('\n'),
    ratePct,
    delta,
    focusMins,
    focusHours,
    focusSessionCount: focusSessions.length,
    strongest,
    weakest,
    avgMood,
    avgEnergy,
    doneTasks
  };
}

let lastWeeklyReview = null;

function syncRangePills(rangeDays) {
  const wrap = document.getElementById('statsRangePills');
  if (!wrap) return;
  wrap.querySelectorAll('button[data-range]').forEach((btn) => {
    const active = Number(btn.dataset.range) === rangeDays;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
}

export function renderAnalytics() {
  const topEl = document.getElementById('statsBentoTop');
  const heatmapEl = document.getElementById('heatmapContainer');
  const insightsEl = document.getElementById('statsInsightsCard');
  const reviewEl = document.getElementById('weeklyReviewCard');
  const weekdayEl = document.getElementById('weekdayStatsContainer');
  const weekdayRangeLabel = document.getElementById('weekdayRangeLabel');
  const strengthEl = document.getElementById('habitStrengthList');
  if (!heatmapEl || !weekdayEl || !strengthEl) return;

  const today = toDateKey();
  const rangeDays = getRangeDays();
  const rangeLabel = getRangeLabel(rangeDays);
  syncRangePills(rangeDays);
  if (weekdayRangeLabel) weekdayRangeLabel.textContent = `(${rangeLabel})`;

  const activeHabits = store.state.habits.filter((h) => !h.archived);

  // Align the annual heatmap start to Monday (53-week coverage)
  const heatmapStart = getStartOfWeekMonday(addDays(today, -364));
  const days = [];
  const metricsByDate = new Map();
  let cursor = heatmapStart;
  while (cursor <= today) {
    days.push(cursor);
    metricsByDate.set(cursor, getDailyMetrics(activeHabits, cursor));
    cursor = addDays(cursor, 1);
  }

  // Ensure every day in selected range exists in metricsByDate
  const rangeDates = [];
  for (let i = 0; i < rangeDays; i++) {
    const k = addDays(today, -i);
    rangeDates.push(k);
    if (!metricsByDate.has(k)) metricsByDate.set(k, getDailyMetrics(activeHabits, k));
  }

  if (topEl) {
    const rangeScore = averageScoreForDates(rangeDates, metricsByDate);
    const avgPct = rangeScore.avg !== null ? Math.round(rangeScore.avg * 100) : 0;
    let focusTotal = 0;
    let activeDays = 0;
    for (const k of rangeDates) {
      const m = metricsByDate.get(k);
      const mins = getFocusMinutes(k);
      focusTotal += mins;
      if ((m && m.hasActivity) || mins > 0) activeDays += 1;
    }

    const rankedForTop = activeHabits
      .map((h) => ({ name: h.name, ema: calcEMA(h, today) }))
      .sort((a, b) => b.ema - a.ema);
    const bestHabit = rankedForTop[0] || null;
    const bestEma = bestHabit ? bestHabit.ema : 0;

    const last7 = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
    const barsHtml = last7
      .map((d) => {
        const m = metricsByDate.get(d);
        const pct = m && m.score !== null ? Math.round(m.score * 100) : 0;
        const dayNum = d.slice(8);
        const letter = getDayLabel(d).slice(0, 1).toUpperCase();
        const tip = m && m.score !== null ? `${d}: ${pct}%` : `${d}: Rest / unscheduled`;
        return `
          <div class="hbar-col ${d === today ? 'today' : ''}" title="${escapeHtml(tip)}">
            <span class="hbar-pct">${m && m.score !== null ? `${pct}%` : '—'}</span>
            <div class="hbar-track"><div class="hbar-fill" style="height:${Math.max(10, pct)}%"></div></div>
            <span class="hbar-day">${escapeHtml(`${dayNum}${letter}`)}</span>
          </div>
        `;
      })
      .join('');

    topEl.innerHTML = `
      <div class="stats-hero-card">
        <div>
          <div class="rate-hero">${rangeScore.avg !== null ? `${avgPct}%` : '—'}</div>
          <div class="rate-label">${escapeHtml(rangeLabel)} habit success rate</div>
        </div>
        <div class="hatched-bars" style="min-width:210px; flex:1; max-width:280px;">${barsHtml}</div>
      </div>
      <div class="stats-kpi-tile blue">
        <div class="stats-kpi-title">Active days</div>
        <div class="stats-kpi-num">${activeDays}d</div>
        <div class="stats-kpi-sub">In last ${rangeDays} days</div>
      </div>
      <div class="stats-kpi-tile coral">
        <div class="stats-kpi-title">Focus (${escapeHtml(rangeLabel)})</div>
        <div class="stats-kpi-num">${(focusTotal / 60).toFixed(1)}h</div>
        <div class="stats-kpi-sub">${focusTotal}m logged</div>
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
            const m = metricsByDate.get(dateKey);
            const score = m && m.score !== null ? m.score : 0;
            const mins = getFocusMinutes(dateKey);
            const unscheduled = activeHabits.length > 0 && m && m.counted === 0 && mins === 0;
            let lvl = '';
            if (score >= 0.85) lvl = 'hm-4';
            else if (score >= 0.6) lvl = 'hm-3';
            else if (score >= 0.35) lvl = 'hm-2';
            else if (score > 0 || mins > 0) lvl = 'hm-1';
            else if (unscheduled) lvl = 'hm-rest';

            const label =
              m && m.score !== null
                ? `${dateKey}: ${Math.round(score * 100)}% habits · ${mins}m focus`
                : `${dateKey}: Rest / unscheduled · ${mins}m focus`;
            const tip = escapeHtml(label);
            return `<button class="hm-cell ${lvl}" data-jump-date="${escapeHtml(dateKey)}" title="${tip}" aria-label="${tip}" type="button"></button>`;
          })
          .join('')}
      </div>
    </div>
  `;

  // Deterministic Correlations & Insights
  if (insightsEl) {
    const { insights, meta } = buildInsights(activeHabits, metricsByDate, today, rangeDays);
    insightsEl.innerHTML = `
      <div class="section-head">
        <h3 class="card-heading">Insights &amp; Correlations</h3>
        <span class="muted sm-text">${escapeHtml(rangeLabel)} · ${meta.checkIns} check-in${meta.checkIns === 1 ? '' : 's'} · ${meta.focusSessions} block${meta.focusSessions === 1 ? '' : 's'}</span>
      </div>
      ${
        insights.length === 0
          ? `<div class="insights-empty">
              <p class="muted sm-text">Log a few more days of habits, focus blocks, and Daily Ritual check-ins to unlock real correlations — no guesswork or fake averages.</p>
            </div>`
          : `<div class="insights-list">${insights
              .map(
                (item) => `
                <div class="insight-row">
                  <span class="insight-badge ${escapeHtml(item.tone)}">${escapeHtml(item.metric)}</span>
                  <div class="insight-copy">
                    <div class="insight-label">${escapeHtml(item.label)}</div>
                    <div class="insight-text muted">${escapeHtml(item.text)}</div>
                  </div>
                </div>
              `
              )
              .join('')}</div>`
      }
    `;
  }

  // Auto-generated Weekly Review (Mon–Sun)
  if (reviewEl) {
    const rev = buildWeeklyReview(activeHabits, metricsByDate, today);
    lastWeeklyReview = rev;
    const deltaText =
      rev.delta === null
        ? 'Baseline week'
        : `${rev.delta >= 0 ? '+' : ''}${rev.delta}% vs prev`;
    const deltaCls = rev.delta === null ? 'neutral' : rev.delta >= 0 ? 'up' : 'down';

    reviewEl.innerHTML = `
      <div class="section-head">
        <div>
          <h3 class="card-heading">Weekly Review</h3>
          <span class="muted sm-text">${escapeHtml(`${formatShortDate(rev.start)} – ${formatShortDate(rev.end)}`)}</span>
        </div>
        <button id="saveWeeklyReviewBtn" class="btn btn-ok sm" type="button">Save to Diary</button>
      </div>
      <div class="review-metrics">
        <div class="review-stat">
          <span class="review-stat-label">Completion</span>
          <strong class="review-stat-value">${rev.ratePct !== null ? `${rev.ratePct}%` : '—'}</strong>
          <span class="review-delta ${deltaCls}">${escapeHtml(deltaText)}</span>
        </div>
        <div class="review-stat">
          <span class="review-stat-label">Focus</span>
          <strong class="review-stat-value">${rev.focusHours}h</strong>
          <span class="muted sm-text">${rev.focusMins}m · ${rev.doneTasks} task${rev.doneTasks === 1 ? '' : 's'}</span>
        </div>
        <div class="review-stat">
          <span class="review-stat-label">Mood / Energy</span>
          <strong class="review-stat-value">${rev.avgMood ?? '—'} / ${rev.avgEnergy ?? '—'}</strong>
          <span class="muted sm-text">out of 5.0</span>
        </div>
      </div>
      <div class="review-highlights">
        <div class="review-line">
          <span class="review-line-key">Strongest</span>
          <span class="review-line-val">${rev.strongest ? escapeHtml(`${rev.strongest.habit.name} · ${rev.strongest.pct}%`) : 'Log a scheduled habit'}</span>
        </div>
        <div class="review-line">
          <span class="review-line-key">Weakest</span>
          <span class="review-line-val">${rev.weakest ? escapeHtml(`${rev.weakest.habit.name} · ${rev.weakest.pct}%`) : '—'}</span>
        </div>
      </div>
    `;
  }

  // Weekday Reliability (for selected range, respecting rest days)
  const weekdayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const buckets = Array.from({ length: 7 }, () => ({ scoreSum: 0, scoreCount: 0, focusSum: 0, dayCount: 0 }));

  for (const dateKey of rangeDates) {
    const jsDay = parseDateKey(dateKey).getDay();
    const idx = jsDay === 0 ? 6 : jsDay - 1;
    const m = metricsByDate.get(dateKey);
    if (m && m.score !== null) {
      buckets[idx].scoreSum += m.score;
      buckets[idx].scoreCount += 1;
    }
    buckets[idx].focusSum += getFocusMinutes(dateKey);
    buckets[idx].dayCount += 1;
  }

  const pcts = buckets.map((b) => (b.scoreCount ? Math.round((b.scoreSum / b.scoreCount) * 100) : 0));
  const topPct = Math.max(...pcts, 0);

  weekdayEl.innerHTML = `<div class="stat-list">${buckets
    .map((b, i) => {
      const pct = pcts[i];
      const avgMins = b.dayCount ? Math.round(b.focusSum / b.dayCount) : 0;
      const isBest = topPct > 0 && pct === topPct;
      return `
        <div class="stat-row ${isBest ? 'best' : ''}">
          <span class="stat-day">${weekdayNames[i]}</span>
          <div class="bar-wrap"><div class="bar-fill" style="width:${pct}%"></div></div>
          <span class="stat-metric muted">${b.scoreCount ? `${pct}%` : '—'} &middot; ${avgMins}m</span>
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

  document.getElementById('statsRangePills')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-range]');
    if (!btn) return;
    const days = Number(btn.dataset.range);
    if (!VALID_RANGES.has(days)) return;
    if (store.state.settings?.statsRangeDays === days) return;
    mutateState((s) => {
      if (!s.settings || typeof s.settings !== 'object') s.settings = {};
      s.settings.statsRangeDays = days;
    });
  });

  document.getElementById('weeklyReviewCard')?.addEventListener('click', (e) => {
    const btn = e.target.closest('#saveWeeklyReviewBtn');
    if (!btn || !lastWeeklyReview) return;
    const rev = lastWeeklyReview;
    const today = toDateKey();
    let updated = false;
    mutateState((s) => {
      if (!Array.isArray(s.diaryNotes)) s.diaryNotes = [];
      const existing = s.diaryNotes.find((n) => n.title === rev.title);
      if (existing) {
        existing.body = rev.body;
        existing.date = today;
        updated = true;
      } else {
        s.diaryNotes.unshift({
          id: uid('note'),
          date: today,
          title: rev.title.slice(0, 80),
          body: rev.body.slice(0, 2000),
          createdAt: new Date().toISOString()
        });
      }
    });
    showToast(updated ? 'Weekly Review updated in Diary.' : 'Weekly Review saved to Diary.');
  });
}
