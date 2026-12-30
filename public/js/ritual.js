import { mutateState, showToast, store } from './state.js';
import { addDays, escapeHtml, formatShortDate, formatTime12h, toDateKey, uid } from './utils.js';

const MAX_TOP = 3;
const MAX_NOTE = 500;

let currentMode = 'morning';
let selectedMood = 0;
let selectedEnergy = 0;
let selectedTopIds = new Set();

function clampCodePoints(str, max) {
  return Array.from(String(str || '')).slice(0, max).join('');
}

function getDefaultMode() {
  return new Date().getHours() >= 17 ? 'evening' : 'morning';
}

function renderModeButtons() {
  const morningBtn = document.getElementById('ritualModeMorning');
  const eveningBtn = document.getElementById('ritualModeEvening');
  if (morningBtn) {
    morningBtn.classList.toggle('active', currentMode === 'morning');
    morningBtn.setAttribute('aria-pressed', String(currentMode === 'morning'));
  }
  if (eveningBtn) {
    eveningBtn.classList.toggle('active', currentMode === 'evening');
    eveningBtn.setAttribute('aria-pressed', String(currentMode === 'evening'));
  }
}

function renderRatingPickers() {
  document.querySelectorAll('#ritualMoodPicker button[data-mood]').forEach((btn) => {
    const active = Number(btn.dataset.mood) === selectedMood;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  document.querySelectorAll('#ritualEnergyPicker button[data-energy]').forEach((btn) => {
    const active = Number(btn.dataset.energy) === selectedEnergy;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function renderTopList(today) {
  const listEl = document.getElementById('ritualTopList');
  if (!listEl) return;

  const candidates = store.state.calendarGoals
    .filter((g) => !g.done && g.date <= today)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time || '23:59').localeCompare(b.time || '23:59'));

  if (!candidates.length) {
    listEl.innerHTML = '<div class="muted sm-text">No open tasks for today. You are all clear.</div>';
    return;
  }

  listEl.innerHTML = candidates
    .map((g) => {
      const checked = selectedTopIds.has(g.id);
      const meta = [
        g.date < today ? `Overdue ${formatShortDate(g.date)}` : '',
        g.time ? formatTime12h(g.time) : '',
        g.category || ''
      ]
        .filter(Boolean)
        .join(' · ');

      return `
        <button class="ritual-top-item ${checked ? 'selected' : ''}" data-top-id="${escapeHtml(g.id)}" type="button" aria-pressed="${checked}">
          <span class="ritual-top-check">${checked ? '★' : '☆'}</span>
          <span class="ritual-top-text">
            <span class="ritual-top-title">${escapeHtml(g.title)}</span>
            ${meta ? `<span class="ritual-top-meta">${escapeHtml(meta)}</span>` : ''}
          </span>
        </button>
      `;
    })
    .join('');
}

function renderOverdueList(today) {
  const section = document.getElementById('ritualOverdueSection');
  const listEl = document.getElementById('ritualOverdueList');
  if (!section || !listEl) return;

  const overdue = store.state.calendarGoals
    .filter((g) => !g.done && g.date < today)
    .sort((a, b) => a.date.localeCompare(b.date));

  section.classList.toggle('hidden', overdue.length === 0);
  if (!overdue.length) {
    listEl.innerHTML = '';
    return;
  }

  listEl.innerHTML = overdue
    .map(
      (g) => `
        <div class="ritual-overdue-row">
          <div class="ritual-overdue-info">
            <span class="ritual-overdue-title">${escapeHtml(g.title)}</span>
            <span class="ritual-overdue-meta">${escapeHtml(formatShortDate(g.date))}${g.category ? ` · ${escapeHtml(g.category)}` : ''}</span>
          </div>
          <div class="ritual-overdue-actions">
            <button class="tiny-chip" data-triage="today" data-id="${escapeHtml(g.id)}" type="button">Today</button>
            <button class="tiny-chip" data-triage="tomorrow" data-id="${escapeHtml(g.id)}" type="button">Tomorrow</button>
            <button class="tiny-chip danger" data-triage="drop" data-id="${escapeHtml(g.id)}" type="button">Drop</button>
          </div>
        </div>
      `
    )
    .join('');
}

export function renderRitualStatus() {
  const el = document.getElementById('ritualCardStatus');
  if (!el) return;

  const today = toDateKey();
  const entry = store.state.checkIns?.[today];
  if (entry && (entry.mood > 0 || entry.energy > 0 || entry.note || entry.mode)) {
    const parts = [];
    if (entry.mood > 0) parts.push(`${entry.mood}/5 mood`);
    else if (entry.energy > 0) parts.push(`${entry.energy}/5 energy`);
    const prefix = entry.mode === 'evening' ? 'Evening done' : entry.mode === 'morning' ? 'Morning done' : 'Done';
    el.textContent = parts.length ? `${prefix} · ${parts.join(' · ')}` : prefix;
    return;
  }

  el.textContent = getDefaultMode() === 'evening' ? 'Evening check-in ready' : 'Morning check-in ready';
}

export function openRitualModal(mode) {
  const modal = document.getElementById('ritualModal');
  if (!modal) return;

  const today = toDateKey();
  const existing = store.state.checkIns?.[today] || null;
  currentMode = mode === 'morning' || mode === 'evening' ? mode : existing?.mode || getDefaultMode();
  selectedMood = Number(existing?.mood || 0);
  selectedEnergy = Number(existing?.energy || 0);

  const openIds = new Set(store.state.calendarGoals.filter((g) => !g.done && g.date <= today).map((g) => g.id));
  const initialTop = new Set();
  if (Array.isArray(existing?.topIds)) {
    for (const id of existing.topIds) {
      if (openIds.has(id) && initialTop.size < MAX_TOP) initialTop.add(id);
    }
  }
  if (initialTop.size === 0) {
    for (const g of store.state.calendarGoals) {
      if (!g.done && g.priority && g.ritualDate === today && openIds.has(g.id) && initialTop.size < MAX_TOP) {
        initialTop.add(g.id);
      }
    }
  }
  selectedTopIds = initialTop;

  const noteInput = document.getElementById('ritualNoteInput');
  if (noteInput) noteInput.value = existing?.note || '';

  const saveDiaryEl = document.getElementById('ritualSaveToDiary');
  if (saveDiaryEl) saveDiaryEl.checked = false;

  renderModeButtons();
  renderTopList(today);
  renderOverdueList(today);
  renderRatingPickers();
  modal.classList.remove('hidden');
}

export function initRitual() {
  document.getElementById('ritualModeMorning')?.addEventListener('click', () => {
    currentMode = 'morning';
    renderModeButtons();
  });

  document.getElementById('ritualModeEvening')?.addEventListener('click', () => {
    currentMode = 'evening';
    renderModeButtons();
  });

  document.getElementById('ritualTopList')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-top-id]');
    if (!btn) return;
    const id = btn.dataset.topId;
    if (selectedTopIds.has(id)) {
      selectedTopIds.delete(id);
    } else {
      if (selectedTopIds.size >= MAX_TOP) {
        showToast(`Pick up to ${MAX_TOP} top priorities.`);
        return;
      }
      selectedTopIds.add(id);
    }
    renderTopList(toDateKey());
  });

  document.getElementById('ritualOverdueList')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-triage][data-id]');
    if (!btn) return;
    const { triage, id } = btn.dataset;
    const today = toDateKey();
    const goal = store.state.calendarGoals.find((g) => g.id === id);
    if (!goal) return;

    if (triage === 'drop') {
      if (!confirm(`Drop overdue task "${goal.title}"?`)) return;
      selectedTopIds.delete(id);
      mutateState((s) => {
        s.calendarGoals = s.calendarGoals.filter((g) => g.id !== id);
      });
      showToast('Task dropped.');
    } else if (triage === 'today') {
      mutateState((s) => {
        const g = s.calendarGoals.find((item) => item.id === id);
        if (g) g.date = today;
      });
      showToast('Moved to today.');
    } else if (triage === 'tomorrow') {
      selectedTopIds.delete(id);
      const tomorrow = addDays(today, 1);
      mutateState((s) => {
        const g = s.calendarGoals.find((item) => item.id === id);
        if (g) {
          g.date = tomorrow;
          if (g.ritualDate === today) {
            g.priority = false;
            g.ritualDate = '';
          }
        }
      });
      showToast('Moved to tomorrow.');
    }

    renderTopList(today);
    renderOverdueList(today);
  });

  document.getElementById('ritualMoodPicker')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-mood]');
    if (!btn) return;
    const val = Number(btn.dataset.mood);
    selectedMood = selectedMood === val ? 0 : val;
    renderRatingPickers();
  });

  document.getElementById('ritualEnergyPicker')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-energy]');
    if (!btn) return;
    const val = Number(btn.dataset.energy);
    selectedEnergy = selectedEnergy === val ? 0 : val;
    renderRatingPickers();
  });

  document.getElementById('ritualForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const today = toDateKey();
    const note = clampCodePoints(document.getElementById('ritualNoteInput')?.value.trim() || '', MAX_NOTE);
    const saveToDiary = Boolean(document.getElementById('ritualSaveToDiary')?.checked);
    const topIds = [...selectedTopIds].slice(0, MAX_TOP);
    const topSet = new Set(topIds);

    mutateState((s) => {
      if (!s.checkIns || typeof s.checkIns !== 'object') s.checkIns = {};
      s.checkIns[today] = {
        mood: selectedMood,
        energy: selectedEnergy,
        note,
        mode: currentMode,
        topIds,
        updatedAt: new Date().toISOString()
      };

      for (const g of s.calendarGoals) {
        if (topSet.has(g.id)) {
          g.priority = true;
          g.ritualDate = today;
        } else if (!g.done && g.date <= today && g.priority && g.ritualDate === today) {
          g.priority = false;
          g.ritualDate = '';
        }
      }

      if (saveToDiary && (note || selectedMood > 0 || selectedEnergy > 0)) {
        if (!Array.isArray(s.diaryNotes)) s.diaryNotes = [];
        const lines = [];
        if (selectedMood > 0) lines.push(`Mood: ${selectedMood}/5`);
        if (selectedEnergy > 0) lines.push(`Energy: ${selectedEnergy}/5`);
        if (topIds.length) {
          const topTitles = topIds
            .map((tid) => s.calendarGoals.find((g) => g.id === tid)?.title)
            .filter(Boolean);
          if (topTitles.length) lines.push(`Top priorities: ${topTitles.join(', ')}`);
        }
        if (note) lines.push(note);
        s.diaryNotes.push({
          id: uid('note'),
          date: today,
          title: currentMode === 'morning' ? 'Morning Check-in' : 'Evening Check-in',
          body: lines.join('\n'),
          createdAt: new Date().toISOString()
        });
      }
    });

    document.getElementById('ritualModal')?.classList.add('hidden');
    renderRitualStatus();
    showToast(saveToDiary ? 'Check-in saved to Ritual & Diary.' : 'Daily check-in saved.');
  });

  renderRitualStatus();
}
