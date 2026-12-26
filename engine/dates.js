// Date helpers shared by the browser page and the GitHub Action. No dependencies.

export const DEFAULT_TZ = 'America/New_York';

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function parseMonth(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month || '').trim());
  if (!m) throw new Error('Month must be in YYYY-MM format');
  const mm = Number(m[2]);
  if (mm < 1 || mm > 12) throw new Error('Month must be in YYYY-MM format');
  return { year: Number(m[1]), month: mm };
}

export function monthLabel(month) {
  const { year, month: mm } = parseMonth(month);
  return new Date(Date.UTC(year, mm - 1, 1)).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function monthRange(month) {
  const { year, month: mm } = parseMonth(month);
  const last = daysInMonth(year, mm);
  return { start: `${month}-01`, end: `${month}-${pad2(last)}` };
}

export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function diffDays(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

export function prevMonth(month) {
  const { year, month: mm } = parseMonth(month);
  const d = new Date(Date.UTC(year, mm - 2, 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
}

export function nextMonth(month) {
  const { year, month: mm } = parseMonth(month);
  const d = new Date(Date.UTC(year, mm, 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
}

function tzOffsetMinutes(utcMs, timeZone) {
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'shortOffset',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = dtf.formatToParts(new Date(utcMs));
    const name = (parts.find((p) => p.type === 'timeZoneName') || {}).value || 'GMT';
    if (/^GMT$/i.test(name) || /^UTC$/i.test(name)) return 0;
    const m = /(?:GMT|UTC)([+-])(\d{1,2})(?::(\d{2}))?/i.exec(name);
    if (!m) return 0;
    return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0));
  } catch (e) {
    return timeZone === DEFAULT_TZ ? -300 : 0;
  }
}

export function localDate(iso, timeZone = DEFAULT_TZ) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

export function localTime(iso, timeZone = DEFAULT_TZ) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleTimeString('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function localMidnightMs(date, timeZone = DEFAULT_TZ) {
  const guess = Date.parse(date + 'T00:00:00Z');
  const off = tzOffsetMinutes(guess, timeZone);
  let ms = guess - off * 60000;
  const off2 = tzOffsetMinutes(ms, timeZone);
  ms = guess - off2 * 60000;
  return ms;
}

export function dayWindow(date, timeZone = DEFAULT_TZ) {
  return {
    start: localMidnightMs(date, timeZone),
    end: localMidnightMs(addDays(date, 1), timeZone),
  };
}

// Readable date parts for a YYYY-MM-DD date (used for row headers and copy text).
export function dateParts(date) {
  const [y, m, d] = String(date).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const weekday = dt.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  const monthDay = dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return {
    weekday: weekday + '.',
    monthDay,
    label: `${weekday}., ${monthDay}`,
    long: `${weekday}, ${monthDay}, ${y}`,
  };
}

// Current YYYY-MM month in the church time zone.
export function currentMonth(now = new Date(), timeZone = DEFAULT_TZ) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === 'year').value);
  const m = Number(parts.find((p) => p.type === 'month').value);
  return `${y}-${pad2(m)}`;
}

// True when a YYYY-MM month is before the current month in the church time
// zone. Invalid months return false; callers validate the format first.
export function isPastMonth(month, now = new Date(), timeZone = DEFAULT_TZ) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) return false;
  return String(month) < currentMonth(now, timeZone);
}

// Default month for a scheduled run: next month in the church time zone.
export function defaultPlanMonth(now = new Date(), timeZone = DEFAULT_TZ) {
  return nextMonth(currentMonth(now, timeZone));
}

// Default month when the Schedule tab opens: the next upcoming month.
export function defaultScheduleMonth(now = new Date(), timeZone = DEFAULT_TZ) {
  return nextMonth(currentMonth(now, timeZone));
}
