import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultState,
  ICAL_TOKEN_RE,
  MAX_CHECKINS,
  MAX_FOCUS_SESSIONS,
  MAX_SUBTASKS,
  sanitizeIncomingState,
  VALID_RECURRENCES,
  VALID_RITUAL_MODES,
  VALID_STATS_RANGES
} from '../shared/validation.js';
import { escapeIcalText, foldLine, generateIcalFeed } from '../shared/ical.js';

let seq = 0;
const makeId = (prefix) => `${prefix}_${++seq}`;

describe('Shared Validation (Extended Schema & Backward Compatibility)', () => {
  it('exports new constants and complete default state', () => {
    assert.deepEqual([...VALID_RECURRENCES].sort(), ['', 'daily', 'monthly', 'weekdays', 'weekly']);
    assert.equal(MAX_SUBTASKS, 25);
    assert.equal(MAX_CHECKINS, 1500);
    assert.equal(MAX_FOCUS_SESSIONS, 500);
    assert.deepEqual([...VALID_STATS_RANGES].sort((a, b) => a - b), [30, 90, 365]);
    assert.deepEqual([...VALID_RITUAL_MODES].sort(), ['', 'evening', 'morning']);
    assert.ok(ICAL_TOKEN_RE.test('a'.repeat(64)));
    assert.ok(!ICAL_TOKEN_RE.test('A'.repeat(64)));
    assert.ok(!ICAL_TOKEN_RE.test('a'.repeat(63)));

    const def = createDefaultState();
    assert.deepEqual(def.checkIns, {});
    assert.deepEqual(def.focusSessions, []);
    assert.deepEqual(def.settings, {
      pomoPreset: '50/10/20',
      autoStartBreak: false,
      pomoAutoCompleteGoal: false,
      pomoNotify: true,
      statsRangeDays: 30,
      remindersEnabled: false
    });
  });

  it('normalizes habit daysOfWeek and sortOrder while preserving legacy habits', () => {
    const { state, error } = sanitizeIncomingState(
      {
        habits: [
          { id: 'h1', name: 'Legacy' },
          { id: 'h2', name: 'Custom Days', daysOfWeek: [5, 1, 5, 3, -1, 7, '2', null], sortOrder: 4.6 },
          { id: 'h3', name: 'Empty Days', daysOfWeek: [], sortOrder: 999999 },
          { id: 'h4', name: 'Bad Days', daysOfWeek: ['x', 9], sortOrder: -10 }
        ]
      },
      makeId
    );
    assert.equal(error, undefined);
    assert.deepEqual(state.habits[0].daysOfWeek, [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(state.habits[0].sortOrder, 0);
    assert.deepEqual(state.habits[1].daysOfWeek, [1, 3, 5]);
    assert.equal(state.habits[1].sortOrder, 5);
    assert.deepEqual(state.habits[2].daysOfWeek, [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(state.habits[2].sortOrder, 10000);
    assert.deepEqual(state.habits[3].daysOfWeek, [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(state.habits[3].sortOrder, 0);
  });

  it('sanitizes goal recurrence, subtasks (max 25, <=120 code points), priority, and ritualDate', () => {
    const manySubtasks = Array.from({ length: 30 }, (_, i) => ({
      id: i === 0 ? 's1' : 'x'.repeat(80),
      title: i === 0 ? '😀'.repeat(130) : `  Task ${i}  `,
      done: i % 2 === 0
    }));
    manySubtasks[1] = { id: 'empty', title: '   ', done: true };

    const { state, error } = sanitizeIncomingState(
      {
        calendarGoals: [
          {
            id: 'g1',
            title: 'Plan',
            date: '2026-12-29',
            recurrence: 'weekdays',
            priority: 1,
            ritualDate: '2026-12-29',
            subtasks: manySubtasks
          },
          {
            id: 'g2',
            title: 'Bad fields',
            date: '2026-12-29',
            recurrence: 'yearly',
            priority: 0,
            ritualDate: 'bad-date',
            subtasks: 'not-array'
          }
        ]
      },
      makeId
    );
    assert.equal(error, undefined);
    const g1 = state.calendarGoals[0];
    assert.equal(g1.recurrence, 'weekdays');
    assert.equal(g1.priority, true);
    assert.equal(g1.ritualDate, '2026-12-29');
    assert.ok(g1.subtasks.length <= MAX_SUBTASKS);
    assert.equal(g1.subtasks[0].id, 's1');
    assert.equal(Array.from(g1.subtasks[0].title).length, 120);
    assert.equal(g1.subtasks[0].done, true);
    assert.ok(g1.subtasks.every((s) => s.id.length <= 64 && s.title.length > 0));

    const g2 = state.calendarGoals[1];
    assert.equal(g2.recurrence, '');
    assert.equal(g2.priority, false);
    assert.equal(g2.ritualDate, '');
    assert.deepEqual(g2.subtasks, []);
  });

  it('validates checkIns strictly and keeps the 1500 most recent date keys', () => {
    assert.ok(sanitizeIncomingState({ checkIns: [] }, makeId).error);
    assert.ok(sanitizeIncomingState({ checkIns: 'bad' }, makeId).error);

    const rawCheckIns = {
      'bad-key': { mood: 5, energy: 5 },
      '2026-12-29': {
        mood: 9,
        energy: -2,
        note: `  ${'a'.repeat(550)}  `,
        mode: 'evening',
        topIds: ['g1', 'g1', 'g2', 'x'.repeat(70), 'g3', 'g4'],
        updatedAt: '2026-12-29T10:00:00.000Z'.repeat(3)
      },
      '2026-12-28': 'not-an-object'
    };

    const start = Date.UTC(2020, 0, 1);
    for (let i = 0; i < 1520; i++) {
      const d = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
      rawCheckIns[d] = { mood: 3, energy: 4, mode: 'invalid', note: '' };
    }

    const { state, error } = sanitizeIncomingState({ checkIns: rawCheckIns }, makeId);
    assert.equal(error, undefined);
    const keys = Object.keys(state.checkIns);
    assert.equal(keys.length, MAX_CHECKINS);
    assert.ok('2026-12-29' in state.checkIns);
    assert.ok(!('2020-01-01' in state.checkIns));
    assert.ok(!('bad-key' in state.checkIns));
    assert.ok(!('2026-12-28' in state.checkIns));

    const latest = state.checkIns['2026-12-29'];
    assert.equal(latest.mood, 5);
    assert.equal(latest.energy, 0);
    assert.equal(Array.from(latest.note).length, 500);
    assert.equal(latest.mode, 'evening');
    assert.deepEqual(latest.topIds, ['g1', 'g2', 'g3']);
    assert.equal(latest.updatedAt.length, 40);
  });

  it('validates focusSessions strictly and keeps the 500 most recent valid entries', () => {
    assert.ok(sanitizeIncomingState({ focusSessions: {} }, makeId).error);
    assert.ok(sanitizeIncomingState({ focusSessions: 'nope' }, makeId).error);

    const rawSessions = [];
    for (let i = 0; i < 510; i++) {
      rawSessions.push({
        id: `f_${i}`,
        date: '2026-12-29',
        minutes: i === 509 ? 999 : i === 508 ? 0 : 25,
        distractions: i === 509 ? 150 : i === 508 ? -3 : 1,
        note: i === 509 ? 'n'.repeat(350) : `note ${i}`,
        habitId: i === 509 ? 'h'.repeat(70) : 'h1',
        goalId: 'g1',
        createdAt: '2026-12-29T12:00:00Z'
      });
    }
    rawSessions.push({ id: 'bad_date', date: 'not-a-date', minutes: 25 });

    const { state, error } = sanitizeIncomingState({ focusSessions: rawSessions }, makeId);
    assert.equal(error, undefined);
    assert.equal(state.focusSessions.length, MAX_FOCUS_SESSIONS);
    assert.equal(state.focusSessions[0].id, 'f_10');
    assert.equal(state.focusSessions[498].minutes, 1);
    assert.equal(state.focusSessions[498].distractions, 0);
    const last = state.focusSessions[499];
    assert.equal(last.id, 'f_509');
    assert.equal(last.minutes, 300);
    assert.equal(last.distractions, 99);
    assert.equal(last.note.length, 300);
    assert.equal(last.habitId, '');
    assert.equal(last.goalId, 'g1');
  });

  it('keeps settings backward-compatible with pomoNotify defaulting to true', () => {
    const legacy = sanitizeIncomingState({ settings: { pomoPreset: '25/5/15', autoStartBreak: true } }, makeId);
    assert.equal(legacy.state.settings.pomoPreset, '25/5/15');
    assert.equal(legacy.state.settings.autoStartBreak, true);
    assert.equal(legacy.state.settings.pomoAutoCompleteGoal, false);
    assert.equal(legacy.state.settings.pomoNotify, true);
    assert.equal(legacy.state.settings.statsRangeDays, 30);
    assert.equal(legacy.state.settings.remindersEnabled, false);

    const explicit = sanitizeIncomingState(
      {
        settings: {
          pomoNotify: false,
          pomoAutoCompleteGoal: true,
          statsRangeDays: 90,
          remindersEnabled: true
        }
      },
      makeId
    );
    assert.equal(explicit.state.settings.pomoNotify, false);
    assert.equal(explicit.state.settings.pomoAutoCompleteGoal, true);
    assert.equal(explicit.state.settings.statsRangeDays, 90);
    assert.equal(explicit.state.settings.remindersEnabled, true);

    const invalidRange = sanitizeIncomingState({ settings: { statsRangeDays: 14 } }, makeId);
    assert.equal(invalidRange.state.settings.statsRangeDays, 30);
  });
});

describe('RFC 5545 iCal Feed Generator (shared/ical.js)', () => {
  const fixedNow = new Date('2026-12-29T12:34:56.000Z'); // Tuesday

  it('escapes special characters, strips control chars, and neutralizes CRLF injection', () => {
    assert.equal(escapeIcalText('A\\B;C,D\nE\r\nF\u0000\u0007'), 'A\\\\B\\;C\\,D\\nE\\nF');
  });

  it('folds lines strictly at <=75 UTF-8 octets without splitting multi-byte emoji', () => {
    const input = `SUMMARY:${'🎯'.repeat(20)} café ${'x'.repeat(60)}`;
    const folded = foldLine(input);
    const lines = folded.split('\r\n');
    assert.ok(lines.length > 1);
    const enc = new TextEncoder();
    for (let i = 0; i < lines.length; i++) {
      assert.ok(enc.encode(lines[i]).byteLength <= 75, `Line ${i} exceeds 75 octets: ${lines[i]}`);
      if (i > 0) assert.ok(lines[i].startsWith(' '));
      assert.ok(!/[\uD800-\uDFFF]/.test(lines[i].replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')));
    }
    const unfolded = lines.map((l, i) => (i === 0 ? l : l.slice(1))).join('');
    assert.equal(unfolded, input);
  });

  it('produces strict CRLF output, handles goals & habits accurately, and leaks zero private data', () => {
    const state = {
      habits: [
        { id: 'hab 1', name: 'Deep Work', emoji: '🎯', time: '09:00', daysOfWeek: [1, 3, 5], archived: false },
        { id: 'hab_arch', name: 'Archived Habit', emoji: '💤', time: '08:00', daysOfWeek: [1], archived: true },
        { id: 'hab_notime', name: 'Untimed Habit', emoji: '📚', time: '', daysOfWeek: [0, 1, 2, 3, 4, 5, 6] }
      ],
      calendarGoals: [
        {
          id: 'g_allday',
          title: 'Write; Plan, Q1\nReview\\Now\r\nFAKE:PROP',
          category: 'Work',
          date: '2026-12-30',
          time: '',
          done: false,
          recurrence: 'weekdays',
          notes: 'TOP_SECRET_GOAL_NOTE'
        },
        {
          id: 'g_timed',
          title: 'Late Study',
          category: 'Learning',
          date: '2026-12-31',
          time: '23:30',
          done: false,
          recurrence: 'monthly'
        },
        {
          id: 'g_done_recent',
          title: 'Shipped Feature',
          date: '2026-12-20',
          done: true,
          recurrence: 'daily'
        },
        {
          id: 'g_done_old',
          title: 'Old Completed Task',
          date: '2026-10-01',
          done: true
        },
        {
          id: 'g_overdue',
          title: 'Still Open Old Task',
          date: '2026-09-01',
          done: false
        },
        {
          id: 'g_far_future',
          title: 'Way Too Far Future',
          date: '2029-01-01',
          done: false
        },
        {
          id: 'g_bad_date',
          title: 'Invalid Calendar Date',
          date: '2026-02-31',
          done: false
        },
        {
          id: 'g_allday', // duplicate ID test
          title: 'Duplicate ID Goal',
          date: '2026-12-29',
          done: false,
          recurrence: 'weekly'
        }
      ],
      diaryNotes: [{ id: 'n1', date: '2026-12-29', title: 'SECRET_DIARY_TITLE', body: 'SECRET_DIARY_BODY' }],
      checkIns: { '2026-12-29': { mood: 2, energy: 1, note: 'SECRET_MOOD_NOTE', mode: 'evening' } },
      focusSessions: [{ id: 'f1', date: '2026-12-29', minutes: 50, note: 'SECRET_FOCUS_NOTE' }],
      username: 'SECRET_USERNAME',
      email: 'secret@example.com'
    };

    const ics = generateIcalFeed(state, { now: fixedNow, prodId: '-//RitualFlow//Test//EN\r\nINJECTED:1' });
    assert.ok(ics.endsWith('\r\n'));
    assert.equal(ics.replace(/\r\n/g, '').includes('\n'), false, 'No bare LF allowed');
    assert.equal(ics.replace(/\r\n/g, '').includes('\r'), false, 'No bare CR allowed');

    // Privacy check: zero leakage
    for (const secret of [
      'SECRET_DIARY_TITLE',
      'SECRET_DIARY_BODY',
      'SECRET_MOOD_NOTE',
      'SECRET_FOCUS_NOTE',
      'TOP_SECRET_GOAL_NOTE',
      'SECRET_USERNAME',
      'secret@example.com',
      'Archived Habit',
      'Untimed Habit',
      'Old Completed Task',
      'Way Too Far Future',
      'Invalid Calendar Date'
    ]) {
      assert.equal(ics.includes(secret), false, `Unexpected leaked/excluded text: ${secret}`);
    }

    // Unfold for easier semantic assertions
    const unfolded = ics.replace(/\r\n /g, '');
    assert.ok(unfolded.includes('BEGIN:VCALENDAR\r\n'));
    assert.ok(unfolded.includes('PRODID:-//RitualFlow//Test//ENINJECTED:1\r\n'));
    assert.ok(unfolded.includes('END:VCALENDAR\r\n'));

    // Escaped goal & weekdays RRULE
    assert.ok(unfolded.includes('UID:goal-g_allday@ritualflow\r\n'));
    assert.ok(unfolded.includes('UID:goal-g_allday-2@ritualflow\r\n'));
    assert.ok(unfolded.includes('DTSTART;VALUE=DATE:20261230\r\n'));
    assert.ok(unfolded.includes('DTEND;VALUE=DATE:20261231\r\n'));
    assert.ok(unfolded.includes('SUMMARY:Write\\; Plan\\, Q1\\nReview\\\\Now\\nFAKE:PROP\r\n'));
    assert.ok(unfolded.includes('RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR\r\n'));

    // Timed goal rollover (23:30 + 45m -> 2027-01-01 00:15)
    assert.ok(unfolded.includes('DTSTART:20261231T233000\r\n'));
    assert.ok(unfolded.includes('DTEND:20270101T001500\r\n'));
    assert.ok(unfolded.includes('RRULE:FREQ=MONTHLY\r\n'));

    // Recent done goal prefixed [Done], no RRULE
    const doneEvent = unfolded
      .split('BEGIN:VEVENT\r\n')
      .find((block) => block.includes('UID:goal-g_done_recent@ritualflow'));
    assert.ok(doneEvent);
    assert.ok(doneEvent.includes('SUMMARY:[Done] Shipped Feature\r\n'));
    assert.ok(doneEvent.includes('STATUS:COMPLETED\r\n'));
    assert.ok(!doneEvent.includes('RRULE:'));

    // Overdue open goal included
    assert.ok(unfolded.includes('SUMMARY:Still Open Old Task\r\n'));

    // Duplicate ID weekly goal included
    assert.ok(unfolded.includes('RRULE:FREQ=WEEKLY\r\n'));

    // Active timed habit anchored to Monday 2026-12-28 (first day in [1,3,5]), 30min duration
    const habitEvent = unfolded
      .split('BEGIN:VEVENT\r\n')
      .find((block) => block.includes('UID:habit-hab_1@ritualflow'));
    assert.ok(habitEvent);
    assert.ok(habitEvent.includes('DTSTART:20261228T090000\r\n'));
    assert.ok(habitEvent.includes('DTEND:20261228T093000\r\n'));
    assert.ok(habitEvent.includes('RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR\r\n'));
    assert.ok(habitEvent.includes('SUMMARY:🎯 Deep Work\r\n'));
  });
});
