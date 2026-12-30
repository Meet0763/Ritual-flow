import { DATE_KEY_RE, isPlainObject, TIME_HM_RE } from './validation.js';

const encoder = new TextEncoder();
const MAX_LINE_OCTETS = 75;
const ICAL_DAY_MAP = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const RRULE_BY_RECURRENCE = {
  daily: 'FREQ=DAILY',
  weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
  weekly: 'FREQ=WEEKLY',
  monthly: 'FREQ=MONTHLY'
};

function stripControlChars(value, { keepNewline = false } = {}) {
  const str = String(value ?? '');
  if (keepNewline) {
    return str
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
  }
  return str.replace(/[\u0000-\u001F\u007F]/g, '');
}

export function escapeIcalText(value) {
  return stripControlChars(value, { keepNewline: true })
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

export function foldLine(line) {
  const sanitized = stripControlChars(line, { keepNewline: false });
  if (!sanitized) return '';

  const segments = [];
  let current = '';
  let currentBytes = 0;

  for (const ch of sanitized) {
    const chBytes = encoder.encode(ch).byteLength;
    if (currentBytes + chBytes > MAX_LINE_OCTETS && current.length > 0) {
      segments.push(current);
      current = ` ${ch}`;
      currentBytes = 1 + chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }

  if (current) segments.push(current);
  return segments.join('\r\n');
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function parseUtcDateKey(dateKey) {
  if (typeof dateKey !== 'string' || !DATE_KEY_RE.test(dateKey)) return null;
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return dt;
}

function addUtcDays(utcDate, days) {
  return new Date(utcDate.getTime() + days * 86_400_000);
}

function formatIcalDate(utcDate) {
  return `${utcDate.getUTCFullYear()}${pad2(utcDate.getUTCMonth() + 1)}${pad2(utcDate.getUTCDate())}`;
}

function formatIcalDateTime(y, m, d, hh, mm) {
  return `${y}${pad2(m)}${pad2(d)}T${pad2(hh)}${pad2(mm)}00`;
}

function formatDtstamp(date) {
  return (
    `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}` +
    `T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`
  );
}

function sanitizeUidPart(rawId, fallbackIndex) {
  const cleaned = stripControlChars(rawId)
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 64);
  return cleaned || String(fallbackIndex);
}

function uniqueUid(kind, rawId, fallbackIndex, seenUids) {
  const base = `${kind}-${sanitizeUidPart(rawId, fallbackIndex)}`;
  let candidate = `${base}@ritualflow`;
  let suffix = 2;
  while (seenUids.has(candidate)) {
    candidate = `${base}-${suffix}@ritualflow`;
    suffix++;
  }
  seenUids.add(candidate);
  return candidate;
}

function normalizeDaysOfWeek(rawDays) {
  if (!Array.isArray(rawDays)) return [0, 1, 2, 3, 4, 5, 6];
  const valid = new Set();
  for (const d of rawDays) {
    if (typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6) {
      valid.add(d);
    }
  }
  if (valid.size === 0) return [0, 1, 2, 3, 4, 5, 6];
  return Array.from(valid).sort((a, b) => a - b);
}

function pushTimedEventBounds(lines, utcDate, timeStr, durationMinutes) {
  const [hh, mm] = timeStr.split(':').map(Number);
  const y = utcDate.getUTCFullYear();
  const m = utcDate.getUTCMonth() + 1;
  const d = utcDate.getUTCDate();
  const endUtc = new Date(Date.UTC(y, m - 1, d, hh, mm + durationMinutes, 0));
  lines.push(`DTSTART:${formatIcalDateTime(y, m, d, hh, mm)}`);
  lines.push(
    `DTEND:${formatIcalDateTime(
      endUtc.getUTCFullYear(),
      endUtc.getUTCMonth() + 1,
      endUtc.getUTCDate(),
      endUtc.getUTCHours(),
      endUtc.getUTCMinutes()
    )}`
  );
}

/**
 * Generates an RFC 5545 iCalendar feed strictly from calendarGoals and active timed habits.
 * Intentionally never reads diaryNotes, checkIns, focusSessions, goal notes, usernames, or emails.
 */
export function generateIcalFeed(state, { now = new Date(), prodId = '-//RitualFlow//Calendar//EN' } = {}) {
  const safeState = isPlainObject(state) ? state : {};
  const safeNow = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date();
  const dtstamp = formatDtstamp(safeNow);
  const todayUtc = new Date(Date.UTC(safeNow.getUTCFullYear(), safeNow.getUTCMonth(), safeNow.getUTCDate()));
  const minDoneMs = addUtcDays(todayUtc, -30).getTime();
  const maxFutureMs = addUtcDays(todayUtc, 365).getTime();
  const mondayOffset = todayUtc.getUTCDay() === 0 ? -6 : 1 - todayUtc.getUTCDay();
  const weekMonday = addUtcDays(todayUtc, mondayOffset);

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${stripControlChars(prodId) || '-//RitualFlow//Calendar//EN'}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:RitualFlow',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H'
  ];

  const seenUids = new Set();

  // Calendar goals (all open up to +365d, plus done within last 30d up to +365d)
  const goals = Array.isArray(safeState.calendarGoals) ? safeState.calendarGoals : [];
  for (let i = 0; i < goals.length; i++) {
    const g = goals[i];
    if (!isPlainObject(g)) continue;

    const goalDate = parseUtcDateKey(g.date);
    if (!goalDate) continue;
    const goalMs = goalDate.getTime();
    const done = Boolean(g.done);

    if (goalMs > maxFutureMs) continue;
    if (done && goalMs < minDoneMs) continue;

    const rawTitle = typeof g.title === 'string' && g.title.trim() ? g.title.trim() : 'Untitled Goal';
    const summary = done ? `[Done] ${rawTitle}` : rawTitle;
    const uid = uniqueUid('goal', g.id, i + 1, seenUids);

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${uid}`);
    lines.push(`DTSTAMP:${dtstamp}`);

    if (typeof g.time === 'string' && TIME_HM_RE.test(g.time)) {
      pushTimedEventBounds(lines, goalDate, g.time, 45);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${formatIcalDate(goalDate)}`);
      lines.push(`DTEND;VALUE=DATE:${formatIcalDate(addUtcDays(goalDate, 1))}`);
    }

    lines.push(`SUMMARY:${escapeIcalText(summary)}`);
    lines.push(`STATUS:${done ? 'COMPLETED' : 'CONFIRMED'}`);

    if (typeof g.category === 'string' && g.category.trim()) {
      lines.push(`CATEGORIES:${escapeIcalText(g.category.trim())}`);
    }

    if (!done && typeof g.recurrence === 'string' && RRULE_BY_RECURRENCE[g.recurrence]) {
      lines.push(`RRULE:${RRULE_BY_RECURRENCE[g.recurrence]}`);
    }

    lines.push('END:VEVENT');
  }

  // Active (non-archived) habits that have a scheduled HH:MM time
  const habits = Array.isArray(safeState.habits) ? safeState.habits : [];
  for (let i = 0; i < habits.length; i++) {
    const h = habits[i];
    if (!isPlainObject(h) || h.archived) continue;
    if (typeof h.time !== 'string' || !TIME_HM_RE.test(h.time)) continue;

    const days = normalizeDaysOfWeek(h.daysOfWeek);
    const daysSet = new Set(days);
    let anchor = weekMonday;
    for (let offset = 0; offset < 7; offset++) {
      const cand = addUtcDays(weekMonday, offset);
      if (daysSet.has(cand.getUTCDay())) {
        anchor = cand;
        break;
      }
    }

    const name = typeof h.name === 'string' && h.name.trim() ? h.name.trim() : 'Untitled Habit';
    const emoji = typeof h.emoji === 'string' ? h.emoji.trim() : '';
    const summary = emoji && emoji !== '·' ? `${emoji} ${name}` : name;
    const byDays = days.map((d) => ICAL_DAY_MAP[d]).join(',');
    const uid = uniqueUid('habit', h.id, i + 1, seenUids);

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${uid}`);
    lines.push(`DTSTAMP:${dtstamp}`);
    pushTimedEventBounds(lines, anchor, h.time, 30);
    lines.push(`RRULE:FREQ=WEEKLY;BYDAY=${byDays}`);
    lines.push(`SUMMARY:${escapeIcalText(summary)}`);
    lines.push('CATEGORIES:Habit');
    lines.push('STATUS:CONFIRMED');
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}
