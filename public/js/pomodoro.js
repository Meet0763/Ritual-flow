import { mutateState, showToast, store } from './state.js';
import { requestNotificationPermission } from './reminders.js';
import { escapeHtml, getLogValue, getNextRecurrenceDate, toDateKey, uid } from './utils.js';

const PRESETS = {
  '25/5/15': { focus: 25, short: 5, long: 15 },
  '50/10/20': { focus: 50, short: 10, long: 20 },
  '15/3/10': { focus: 15, short: 3, long: 10 }
};
const MAX_FOCUS_SESSIONS = 500;
const MAX_SESSION_NOTE = 300;

let sharedAudioCtx = null;
let lastCycleRenderKey = '';
let lastHabitOptionsHtml = '';
let lastGoalOptionsHtml = '';
let lastRenderedClock = '';
let lastRenderedPhase = '';
let lastRenderedRunning = null;
let lastRenderedDistractions = -1;

const pomo = {
  preset: '50/10/20',
  phase: 'focus', // 'focus' | 'short' | 'long'
  remainingSec: 50 * 60,
  endTimeMs: null,
  running: false,
  cycleCount: 0, // 0..3 within a 4-Pomodoro set
  distractions: 0,
  lastCompletedSessionId: '',
  selectedHabitId: '',
  habitAutoPicked: false,
  selectedGoalId: '',
  autoStart: false,
  timerId: null
};

function getPresetDurations() {
  return PRESETS[pomo.preset] || PRESETS['50/10/20'];
}

function getPhaseDurationSec(phase = pomo.phase) {
  return getPresetDurations()[phase] * 60;
}

function formatClock(totalSec) {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function clampCodePoints(str, max) {
  return Array.from(String(str || '')).slice(0, max).join('');
}

function ensureAudioContext() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function playChime() {
  try {
    const ctx = ensureAudioContext();
    if (!ctx) return;
    [523.25, 659.25, 783.99].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.08, ctx.currentTime + i * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.14 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.14);
      osc.stop(ctx.currentTime + i * 0.14 + 0.36);
    });
  } catch {
    // Ignore autoplay audio restrictions
  }
}

function sendDesktopNotification(title, body) {
  try {
    if (store.state.settings?.pomoNotify === false) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    new Notification(title, { body });
  } catch {
    // Ignore notification restrictions
  }
}

function spawnNextRecurringGoalInState(s, goal) {
  if (!goal?.recurrence) return '';
  const nextDate = getNextRecurrenceDate(goal.date, goal.recurrence);
  if (!nextDate) return '';
  const normTitle = goal.title.trim().toLowerCase();
  const duplicate = s.calendarGoals.some(
    (g) => g.date === nextDate && g.title.trim().toLowerCase() === normTitle
  );
  if (duplicate) return '';
  const nextSubtasks = Array.isArray(goal.subtasks)
    ? goal.subtasks.map((st) => ({ id: uid('sub'), title: st.title, done: false }))
    : [];
  s.calendarGoals.push({
    id: uid('goal'),
    title: goal.title,
    category: goal.category || 'Study',
    date: nextDate,
    time: goal.time || '',
    notes: goal.notes || '',
    recurrence: goal.recurrence,
    subtasks: nextSubtasks,
    priority: false,
    ritualDate: '',
    done: false,
    pomodoros: 0
  });
  return nextDate;
}

function showSessionNotePrompt(visible) {
  const wrap = document.getElementById('pomoSessionNoteWrap');
  const input = document.getElementById('pomoSessionNoteInput');
  if (!wrap) return;
  wrap.classList.toggle('hidden', !visible);
  if (visible && input) {
    input.value = '';
    setPopoverOpen(true);
    setTimeout(() => input.focus(), 40);
  }
}

function stopTimer() {
  if (pomo.timerId) {
    clearInterval(pomo.timerId);
    pomo.timerId = null;
  }
  if (pomo.running && pomo.endTimeMs !== null) {
    pomo.remainingSec = Math.max(0, Math.ceil((pomo.endTimeMs - Date.now()) / 1000));
  }
  pomo.endTimeMs = null;
  pomo.running = false;
}

function syncClockFromWallTime() {
  if (!pomo.running || pomo.endTimeMs === null) return;
  const nextRemaining = Math.max(0, Math.ceil((pomo.endTimeMs - Date.now()) / 1000));
  if (nextRemaining <= 0) {
    completePhase(true);
    return;
  }
  if (nextRemaining !== pomo.remainingSec) {
    pomo.remainingSec = nextRemaining;
    renderPomodoroUI();
  }
}

function startTimer() {
  if (pomo.running) return;
  ensureAudioContext();
  if (pomo.phase === 'focus' && pomo.remainingSec === getPhaseDurationSec('focus')) {
    pomo.distractions = 0;
  }
  pomo.running = true;
  pomo.endTimeMs = Date.now() + pomo.remainingSec * 1000;
  pomo.timerId = setInterval(syncClockFromWallTime, 250);
  renderPomodoroUI();
}

export function togglePomodoroTimer() {
  if (pomo.running) {
    stopTimer();
    renderPomodoroUI();
  } else {
    startTimer();
  }
  return pomo.running;
}

function completePhase(logWork) {
  stopTimer();
  const durations = getPresetDurations();

  if (pomo.phase === 'focus') {
    if (logWork) {
      playChime();
      const today = toDateKey();
      const minutes = durations.focus;
      const habitId = pomo.selectedHabitId;
      const goalId = pomo.selectedGoalId;
      const distractions = Math.min(99, Math.max(0, pomo.distractions));
      const sessionId = uid('foc');
      pomo.lastCompletedSessionId = sessionId;

      mutateState(
        (s) => {
          s.focusMinutesByDate[today] = Number(s.focusMinutesByDate[today] || 0) + minutes;

          if (!Array.isArray(s.focusSessions)) s.focusSessions = [];
          s.focusSessions.push({
            id: sessionId,
            date: today,
            minutes,
            distractions,
            note: '',
            habitId: habitId || '',
            goalId: goalId || '',
            createdAt: new Date().toISOString()
          });
          if (s.focusSessions.length > MAX_FOCUS_SESSIONS) {
            s.focusSessions = s.focusSessions.slice(-MAX_FOCUS_SESSIONS);
          }

          if (habitId) {
            const habit = s.habits.find((h) => h.id === habitId);
            if (habit) {
              if (!habit.logs) habit.logs = {};
              const cur = getLogValue(habit, today);
              habit.logs[today] = cur === 0.5 ? 1 : typeof cur === 'number' ? cur + 1 : 1;
            }
          }

          if (goalId) {
            const goal = s.calendarGoals.find((g) => g.id === goalId);
            if (goal) {
              goal.pomodoros = Number(goal.pomodoros || 0) + 1;
              if (s.settings?.pomoAutoCompleteGoal && !goal.done) {
                goal.done = true;
                spawnNextRecurringGoalInState(s, goal);
              }
            }
          }
        },
        { immediate: true }
      );

      showToast(`Focus complete (+${minutes}m logged). Time for a break.`);
      sendDesktopNotification('Focus block complete!', `+${minutes}m logged. Time for a break.`);
      showSessionNotePrompt(true);
    }

    pomo.distractions = 0;
    pomo.cycleCount += 1;
    if (pomo.cycleCount >= 4) {
      pomo.phase = 'long';
      pomo.cycleCount = 0;
    } else {
      pomo.phase = 'short';
    }
  } else {
    if (logWork) {
      playChime();
      showToast('Break finished. Ready for the next focus block.');
      sendDesktopNotification('Break finished', 'Ready for the next focus block.');
    }
    pomo.phase = 'focus';
    pomo.distractions = 0;
  }

  pomo.remainingSec = getPhaseDurationSec();
  renderPomodoroUI();

  if (pomo.autoStart && logWork) {
    startTimer();
  }
}

export function resetPomodoro() {
  stopTimer();
  pomo.preset = '50/10/20';
  pomo.phase = 'focus';
  pomo.remainingSec = getPhaseDurationSec('focus');
  pomo.cycleCount = 0;
  pomo.distractions = 0;
  pomo.lastCompletedSessionId = '';
  pomo.selectedHabitId = '';
  pomo.habitAutoPicked = false;
  pomo.selectedGoalId = '';
  pomo.autoStart = false;
  lastCycleRenderKey = '';
  lastHabitOptionsHtml = '';
  lastGoalOptionsHtml = '';
  lastRenderedClock = '';
  lastRenderedPhase = '';
  lastRenderedRunning = null;
  lastRenderedDistractions = -1;
  showSessionNotePrompt(false);
  const noteInput = document.getElementById('pomoSessionNoteInput');
  if (noteInput) noteInput.value = '';
  setPopoverOpen(false);
  document.title = 'RitualFlow';
}

export function startFocusForGoal(goalId) {
  stopTimer();
  pomo.phase = 'focus';
  pomo.remainingSec = getPhaseDurationSec('focus');
  pomo.distractions = 0;
  pomo.selectedGoalId = goalId;
  renderPomodoroSelectors();
  startTimer();
  showToast('Pomodoro started for selected goal.');
}

export function renderPomodoroUI() {
  const badge = document.getElementById('pomoPhaseBadge');
  const clock = document.getElementById('pomoDisplay');
  const cycles = document.getElementById('pomoCycles');
  const startBtn = document.getElementById('pomoStartBtn');
  const mobFocusLabel = document.getElementById('mobFocusLabel');
  const distractionCountEl = document.getElementById('pomoDistractionCount');

  if (!badge || !clock) return;

  const formatted = formatClock(pomo.remainingSec);
  if (formatted !== lastRenderedClock) {
    clock.textContent = formatted;
    lastRenderedClock = formatted;
  }

  const phaseMeta = {
    focus: { label: 'Focus', cls: 'pill pill-accent' },
    short: { label: 'Short Break', cls: 'pill pill-ok' },
    long: { label: 'Long Break', cls: 'pill pill-warn' }
  }[pomo.phase];

  if (pomo.phase !== lastRenderedPhase) {
    badge.textContent = '';
    badge.title = phaseMeta.label;
    badge.setAttribute('aria-label', phaseMeta.label);
    badge.className = phaseMeta.cls;
    lastRenderedPhase = pomo.phase;
  }

  const cycleKey = `${pomo.cycleCount}`;
  if (cycleKey !== lastCycleRenderKey && cycles) {
    cycles.innerHTML = Array.from({ length: 4 }, (_, idx) => {
      const done = idx < pomo.cycleCount ? 'done' : '';
      return `<span class="cycle-dot ${done}"></span>`;
    }).join('');
    lastCycleRenderKey = cycleKey;
  }

  if (pomo.running !== lastRenderedRunning && startBtn) {
    startBtn.textContent = pomo.running ? 'Pause' : 'Start';
    lastRenderedRunning = pomo.running;
  }

  if (distractionCountEl && pomo.distractions !== lastRenderedDistractions) {
    distractionCountEl.textContent = String(pomo.distractions);
    lastRenderedDistractions = pomo.distractions;
  }

  if (mobFocusLabel) {
    const label = pomo.running ? formatted : 'Focus';
    if (mobFocusLabel.textContent !== label) mobFocusLabel.textContent = label;
  }

  const nextTitle = pomo.running ? `${formatted} · ${phaseMeta.label} — RitualFlow` : 'RitualFlow';
  if (document.title !== nextTitle) document.title = nextTitle;
}

export function renderPomodoroSelectors() {
  const presetEl = document.getElementById('pomoPreset');
  const autoStartEl = document.getElementById('pomoAutoStart');
  const autoCompleteEl = document.getElementById('pomoAutoCompleteGoal');
  const notifyEl = document.getElementById('pomoNotify');
  const reminderEl = document.getElementById('pomoReminderToggle');
  const habitSel = document.getElementById('pomoHabitSelect');
  const goalSel = document.getElementById('pomoGoalSelect');

  if (!habitSel || !goalSel) return;

  const settings = store.state.settings || {};
  const savedPreset = settings.pomoPreset;
  if (savedPreset && PRESETS[savedPreset] && !pomo.running && pomo.preset !== savedPreset) {
    pomo.preset = savedPreset;
    pomo.remainingSec = getPhaseDurationSec();
  }
  pomo.autoStart = Boolean(settings.autoStartBreak);

  if (presetEl && presetEl.value !== pomo.preset) presetEl.value = pomo.preset;
  if (autoStartEl && autoStartEl.checked !== pomo.autoStart) autoStartEl.checked = pomo.autoStart;
  if (autoCompleteEl) autoCompleteEl.checked = Boolean(settings.pomoAutoCompleteGoal);
  if (notifyEl) notifyEl.checked = settings.pomoNotify !== false;
  if (reminderEl) reminderEl.checked = Boolean(settings.remindersEnabled);

  const activeHabits = store.state.habits.filter((h) => !h.archived);
  if (!pomo.habitAutoPicked && activeHabits.length > 0) {
    const focusHabit = activeHabits.find((h) => /focus|study/i.test(h.name));
    pomo.selectedHabitId = focusHabit ? focusHabit.id : activeHabits[0].id;
    pomo.habitAutoPicked = true;
  }

  const habitHtml =
    '<option value="">Auto-log habit: None</option>' +
    activeHabits
      .map(
        (h) =>
          `<option value="${escapeHtml(h.id)}">${escapeHtml(h.emoji)} ${escapeHtml(h.name)}</option>`
      )
      .join('');
  if (habitHtml !== lastHabitOptionsHtml) {
    habitSel.innerHTML = habitHtml;
    lastHabitOptionsHtml = habitHtml;
  }
  habitSel.value = activeHabits.some((h) => h.id === pomo.selectedHabitId)
    ? pomo.selectedHabitId
    : '';

  const openGoals = store.state.calendarGoals
    .filter((g) => !g.done)
    .sort((a, b) => a.date.localeCompare(b.date));

  const goalHtml =
    '<option value="">Target goal: None</option>' +
    openGoals
      .map(
        (g) =>
          `<option value="${escapeHtml(g.id)}">[${escapeHtml(g.date)}] ${escapeHtml(g.title)}</option>`
      )
      .join('');
  if (goalHtml !== lastGoalOptionsHtml) {
    goalSel.innerHTML = goalHtml;
    lastGoalOptionsHtml = goalHtml;
  }
  goalSel.value = openGoals.some((g) => g.id === pomo.selectedGoalId) ? pomo.selectedGoalId : '';

  renderPomodoroUI();
}

export function setPopoverOpen(open) {
  const pop = document.getElementById('pomoPopover');
  const toggleBtn = document.getElementById('pomoToggleConfigBtn');
  if (!pop || !toggleBtn) return;
  pop.classList.toggle('hidden', !open);
  toggleBtn.setAttribute('aria-expanded', String(open));
}

function saveSessionNote() {
  const input = document.getElementById('pomoSessionNoteInput');
  const saveDiaryEl = document.getElementById('pomoSaveToDiary');
  const note = clampCodePoints(input?.value.trim() || '', MAX_SESSION_NOTE);
  if (!note) {
    showSessionNotePrompt(false);
    return;
  }
  const sessionId = pomo.lastCompletedSessionId;
  const shouldDiary = Boolean(saveDiaryEl?.checked);
  const today = toDateKey();

  mutateState((s) => {
    const sessions = Array.isArray(s.focusSessions) ? s.focusSessions : [];
    const target = sessionId ? sessions.find((fs) => fs.id === sessionId) : sessions[sessions.length - 1];
    if (target) target.note = note;

    if (shouldDiary) {
      if (!Array.isArray(s.diaryNotes)) s.diaryNotes = [];
      const linkedGoal = target?.goalId ? s.calendarGoals.find((g) => g.id === target.goalId) : null;
      const linkedHabit = target?.habitId ? s.habits.find((h) => h.id === target.habitId) : null;
      const label = linkedGoal?.title || linkedHabit?.name || 'Focus session';
      const meta = target ? `${target.minutes}m · ${target.distractions} distractions` : 'Focus block';
      s.diaryNotes.push({
        id: uid('note'),
        date: today,
        title: `Focus: ${label}`,
        body: `${meta}\n${note}`,
        createdAt: new Date().toISOString()
      });
    }
  });

  if (input) input.value = '';
  showSessionNotePrompt(false);
  showToast(shouldDiary ? 'Session note saved to Focus & Diary.' : 'Session note saved.');
}

export function initPomodoro() {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) syncClockFromWallTime();
  });

  document.getElementById('pomoToggleConfigBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = document.getElementById('pomoPopover');
    if (!pop) return;
    document.getElementById('quickAddMenu')?.classList.add('hidden');
    document.getElementById('accountMenu')?.classList.add('hidden');
    setPopoverOpen(pop.classList.contains('hidden'));
  });

  document.addEventListener('click', (e) => {
    const bar = document.getElementById('pomoBar');
    const pop = document.getElementById('pomoPopover');
    if (!bar || !pop || pop.classList.contains('hidden')) return;
    if (e.target.closest('#mobFocusBtn')) return;
    if (!bar.contains(e.target)) setPopoverOpen(false);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setPopoverOpen(false);
  });

  document.getElementById('pomoStartBtn')?.addEventListener('click', () => {
    togglePomodoroTimer();
  });

  document.getElementById('pomoResetBtn')?.addEventListener('click', () => {
    stopTimer();
    pomo.distractions = 0;
    pomo.remainingSec = getPhaseDurationSec();
    renderPomodoroUI();
  });

  document.getElementById('pomoSkipBtn')?.addEventListener('click', () => {
    completePhase(false);
  });

  document.getElementById('pomoDistractionBtn')?.addEventListener('click', () => {
    if (!pomo.running || pomo.phase !== 'focus') {
      showToast('Start a focus block to track distractions.');
      return;
    }
    pomo.distractions = Math.min(99, pomo.distractions + 1);
    renderPomodoroUI();
  });

  document.getElementById('pomoSaveNoteBtn')?.addEventListener('click', saveSessionNote);
  document.getElementById('pomoSessionNoteInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveSessionNote();
    }
  });

  document.getElementById('pomoPreset')?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (!PRESETS[val]) return;
    stopTimer();
    pomo.preset = val;
    pomo.phase = 'focus';
    pomo.distractions = 0;
    pomo.remainingSec = getPhaseDurationSec('focus');
    mutateState((s) => {
      s.settings.pomoPreset = val;
    });
    renderPomodoroUI();
  });

  document.getElementById('pomoHabitSelect')?.addEventListener('change', (e) => {
    pomo.selectedHabitId = e.target.value;
    pomo.habitAutoPicked = true;
  });

  document.getElementById('pomoGoalSelect')?.addEventListener('change', (e) => {
    pomo.selectedGoalId = e.target.value;
  });

  document.getElementById('pomoAutoStart')?.addEventListener('change', (e) => {
    pomo.autoStart = e.target.checked;
    mutateState((s) => {
      s.settings.autoStartBreak = pomo.autoStart;
    });
  });

  document.getElementById('pomoAutoCompleteGoal')?.addEventListener('change', (e) => {
    const checked = e.target.checked;
    mutateState((s) => {
      s.settings.pomoAutoCompleteGoal = checked;
    });
  });

  document.getElementById('pomoNotify')?.addEventListener('change', async (e) => {
    const checked = e.target.checked;
    mutateState((s) => {
      s.settings.pomoNotify = checked;
    });
    if (checked) {
      const perm = await requestNotificationPermission();
      if (perm === 'denied') showToast('Notifications blocked in browser settings.');
    }
  });

  document.getElementById('pomoReminderToggle')?.addEventListener('change', async (e) => {
    const checked = e.target.checked;
    mutateState((s) => {
      s.settings.remindersEnabled = checked;
    });
    if (checked) {
      const perm = await requestNotificationPermission();
      if (perm === 'denied') showToast('In-app reminders on; desktop alerts blocked by browser.');
    }
  });

  renderPomodoroUI();
}
