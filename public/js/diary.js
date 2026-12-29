import { mutateState, showToast, store } from './state.js';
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

export function renderDiary() {
  const listEl = document.getElementById('diaryList');
  const countEl = document.getElementById('diaryViewCount');
  if (!listEl) return;

  const q = (store.searchQuery || '').trim().toLowerCase();
  const notes = [...(store.state.diaryNotes || [])]
    .filter((n) => {
      if (!q) return true;
      return `${n.title} ${n.body} ${n.date}`.toLowerCase().includes(q);
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));

  if (countEl) {
    const total = (store.state.diaryNotes || []).length;
    if (q) {
      countEl.textContent = `${notes.length} of ${total} note${total === 1 ? '' : 's'}`;
    } else {
      countEl.textContent = `${total} note${total === 1 ? '' : 's'}`;
    }
  }

  if (notes.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state-card">
        <p>${q ? 'No notes match your search.' : 'Capture daily reflections, wins, or study notes here.'}</p>
        ${!q ? '<button class="btn btn-light sm" data-action="new-note" type="button">+ New note</button>' : ''}
      </div>
    `;
    return;
  }

  listEl.innerHTML = notes
    .map(
      (n) => `
        <article class="diary-note-card" data-note-id="${escapeHtml(n.id)}" role="button" tabindex="0">
          <div class="diary-note-head">
            <strong>${escapeHtml(n.title)}</strong>
            <span class="diary-note-date">${escapeHtml(formatShortDate(n.date))}</span>
          </div>
          ${n.body ? `<p class="diary-note-body">${escapeHtml(n.body)}</p>` : ''}
        </article>
      `
    )
    .join('');
}

export function initDiary() {
  document.getElementById('addDiaryBtn')?.addEventListener('click', () => openDiaryModal(null));

  document.getElementById('diaryList')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="new-note"]')) {
      openDiaryModal(null);
      return;
    }
    const card = e.target.closest('[data-note-id]');
    if (card) openDiaryModal(card.dataset.noteId);
  });

  document.getElementById('diaryList')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('[data-note-id]');
    if (card) {
      e.preventDefault();
      openDiaryModal(card.dataset.noteId);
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
