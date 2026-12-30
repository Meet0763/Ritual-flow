import { mutateState, notify, showToast, store } from './state.js';
import { openRitualModal } from './ritual.js';
import { escapeHtml, formatShortDate, toDateKey, uid } from './utils.js';

export function openDiaryModal(noteId = null) {
  const modal = document.getElementById('diaryModal');
  const titleEl = document.getElementById('diaryModalTitle');
  const delBtn = document.getElementById('deleteDiaryBtn');
  if (!modal) return;

  const note = noteId ? (store.state.diaryNotes || []).find((n) => n.id === noteId) : null;
  document.getElementById('diaryIdInput').value = note ? note.id : '';
  document.getElementById('diaryTitleInput').value = note ? note.title : '';
  document.getElementById('diaryDateInput').value = note ? note.date : toDateKey();
  document.getElementById('diaryBodyInput').value = note ? note.body : '';

  titleEl.textContent = note ? 'Edit Note' : 'New Diary Note';
  delBtn.classList.toggle('hidden', !note);
  modal.classList.remove('hidden');
}

function renderFilterPills() {
  const wrap = document.getElementById('diaryFilterPills');
  if (!wrap) return;
  const active = store.diaryFilter || 'all';
  const tabs = [
    ['all', 'All'],
    ['notes', 'Notes'],
    ['checkins', 'Check-ins'],
    ['reviews', 'Reviews']
  ];
  wrap.innerHTML = tabs
    .map(
      ([val, label]) =>
        `<button class="filter-pill ${active === val ? 'active' : ''}" data-diary-filter="${val}" type="button" role="tab" aria-selected="${active === val}">${label}</button>`
    )
    .join('');
}

function collectEntries() {
  const items = [];

  for (const n of store.state.diaryNotes || []) {
    const isReview = /weekly review/i.test(n.title || '');
    items.push({
      kind: isReview ? 'review' : 'note',
      id: n.id,
      date: n.date,
      title: n.title,
      body: n.body || '',
      sortTime: n.createdAt || '',
      mode: ''
    });
  }

  const checkIns = store.state.checkIns;
  if (checkIns && typeof checkIns === 'object') {
    for (const [dateKey, entry] of Object.entries(checkIns)) {
      if (!entry || typeof entry !== 'object') continue;
      if (!(entry.mood > 0 || entry.energy > 0 || entry.note)) continue;
      const modeLabel = entry.mode === 'evening' ? 'Evening Check-in' : entry.mode === 'morning' ? 'Morning Check-in' : 'Daily Check-in';
      const stats = [];
      if (entry.mood > 0) stats.push(`Mood ${entry.mood}/5`);
      if (entry.energy > 0) stats.push(`Energy ${entry.energy}/5`);
      const bodyParts = [];
      if (stats.length) bodyParts.push(stats.join(' · '));
      if (entry.note) bodyParts.push(entry.note);

      items.push({
        kind: 'checkin',
        id: dateKey,
        date: dateKey,
        title: modeLabel,
        body: bodyParts.join('\n'),
        sortTime: entry.updatedAt || `${dateKey}T23:59:59Z`,
        mode: entry.mode || ''
      });
    }
  }

  return items;
}

export function renderDiary() {
  renderFilterPills();

  const listEl = document.getElementById('diaryList');
  const countEl = document.getElementById('diaryViewCount');
  if (!listEl) return;

  const filter = store.diaryFilter || 'all';
  const q = (store.searchQuery || '').trim().toLowerCase();
  const allEntries = collectEntries();

  const entries = allEntries
    .filter((item) => {
      if (filter === 'notes' && item.kind !== 'note') return false;
      if (filter === 'checkins' && item.kind !== 'checkin') return false;
      if (filter === 'reviews' && item.kind !== 'review') return false;
      if (!q) return true;
      return `${item.title} ${item.body} ${item.date}`.toLowerCase().includes(q);
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.sortTime.localeCompare(a.sortTime));

  if (countEl) {
    const total = allEntries.length;
    if (q || filter !== 'all') {
      countEl.textContent = `${entries.length} of ${total} entr${total === 1 ? 'y' : 'ies'}`;
    } else {
      countEl.textContent = `${total} entr${total === 1 ? 'y' : 'ies'}`;
    }
  }

  if (entries.length === 0) {
    const emptyMsg = q
      ? 'No entries match your search.'
      : filter === 'checkins'
        ? 'No daily check-ins yet. Run your Daily Ritual from Home.'
        : filter === 'reviews'
          ? 'No weekly reviews saved yet. Save one from Stats.'
          : 'Capture daily reflections, wins, or study notes here.';
    listEl.innerHTML = `
      <div class="empty-state-card">
        <p>${emptyMsg}</p>
        ${!q && filter === 'all' ? '<button class="btn btn-light sm" data-action="new-note" type="button">+ New note</button>' : ''}
        ${!q && filter === 'checkins' ? '<button class="btn btn-light sm" data-action="open-ritual" type="button">Open Daily Ritual</button>' : ''}
      </div>
    `;
    return;
  }

  listEl.innerHTML = entries
    .map((item) => {
      const badge = item.kind === 'checkin' ? 'Check-in' : item.kind === 'review' ? 'Review' : 'Note';
      const attr =
        item.kind === 'checkin'
          ? `data-checkin-mode="${escapeHtml(item.mode)}" data-checkin-date="${escapeHtml(item.date)}"`
          : `data-note-id="${escapeHtml(item.id)}"`;
      return `
        <article class="diary-note-card ${item.kind === 'checkin' ? 'checkin-card' : ''}" ${attr} role="button" tabindex="0">
          <div class="diary-note-head">
            <div class="diary-note-title-wrap">
              <span class="diary-kind-pill ${item.kind}">${badge}</span>
              <strong>${escapeHtml(item.title)}</strong>
            </div>
            <span class="diary-note-date">${escapeHtml(formatShortDate(item.date))}</span>
          </div>
          ${item.body ? `<p class="diary-note-body">${escapeHtml(item.body)}</p>` : ''}
        </article>
      `;
    })
    .join('');
}

export function initDiary() {
  document.getElementById('addDiaryBtn')?.addEventListener('click', () => openDiaryModal(null));

  document.getElementById('diaryFilterPills')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-diary-filter]');
    if (!btn) return;
    store.diaryFilter = btn.dataset.diaryFilter;
    notify();
  });

  const handleCardOpen = (e) => {
    if (e.target.closest('[data-action="new-note"]')) {
      openDiaryModal(null);
      return;
    }
    if (e.target.closest('[data-action="open-ritual"]')) {
      openRitualModal();
      return;
    }
    const checkInCard = e.target.closest('[data-checkin-date]');
    if (checkInCard) {
      openRitualModal(checkInCard.dataset.checkinMode || undefined);
      return;
    }
    const card = e.target.closest('[data-note-id]');
    if (card) openDiaryModal(card.dataset.noteId);
  };

  document.getElementById('diaryList')?.addEventListener('click', handleCardOpen);
  document.getElementById('diaryList')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('[data-note-id], [data-checkin-date]');
    if (card) {
      e.preventDefault();
      handleCardOpen(e);
    }
  });

  document.getElementById('diaryForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('diaryIdInput').value;
    const title = document.getElementById('diaryTitleInput').value.trim();
    const date = document.getElementById('diaryDateInput').value || toDateKey();
    const body = document.getElementById('diaryBodyInput').value.trim();
    if (!title) return;

    mutateState((s) => {
      if (!Array.isArray(s.diaryNotes)) s.diaryNotes = [];
      if (id) {
        const existing = s.diaryNotes.find((n) => n.id === id);
        if (existing) Object.assign(existing, { title, date, body });
      } else {
        s.diaryNotes.push({
          id: uid('note'),
          date,
          title,
          body,
          createdAt: new Date().toISOString()
        });
      }
    });

    document.getElementById('diaryModal').classList.add('hidden');
    showToast(id ? 'Note updated.' : 'Note saved.');
  });

  document.getElementById('deleteDiaryBtn')?.addEventListener('click', () => {
    const id = document.getElementById('diaryIdInput').value;
    if (!id) return;
    const note = (store.state.diaryNotes || []).find((n) => n.id === id);
    if (!confirm(`Delete "${note?.title || 'this note'}"?`)) return;
    mutateState((s) => {
      s.diaryNotes = (s.diaryNotes || []).filter((n) => n.id !== id);
    });
    document.getElementById('diaryModal').classList.add('hidden');
    showToast('Note deleted.');
  });
}
