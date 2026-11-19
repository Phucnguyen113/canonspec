// Appointment times are clinic wall-clock times, stored as "YYYY-MM-DDTHH:MM" without a zone
// and read in the server's local time zone.

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const pad = (n) => String(n).padStart(2, '0');

export function dateKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function timeOfDay(minutes) {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** "2026-11-23T09:00" -> local Date, or null when malformed. */
export function parseLocal(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value));
  if (!match) return null;
  const [, y, m, d, h, min] = match.map(Number);
  const date = new Date(y, m - 1, d, h, min);
  return dateKey(date) === value.slice(0, 10) && date.getHours() === h && date.getMinutes() === min ? date : null;
}

/** "2026-11-23" -> local midnight Date, or null when malformed. */
export function parseDateKey(value) {
  return parseLocal(`${value}T00:00`);
}

/** "Monday 23 November" */
export function dayLabel(date) {
  return `${DAY_NAMES[date.getDay()]} ${date.getDate()} ${MONTH_NAMES[date.getMonth()]}`;
}

/** "Monday 23 November 2026" */
export function fullDateLabel(date) {
  return `${dayLabel(date)} ${date.getFullYear()}`;
}
