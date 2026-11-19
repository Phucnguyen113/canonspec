// Which 30-minute slots a therapist still has free.
import {
  BOOKING_WINDOW_DAYS,
  CLOSING_MINUTE,
  OPEN_WEEKDAYS,
  OPENING_MINUTE,
  SLOT_MINUTES,
  findTherapist,
} from './clinic.js';
import { dateKey, dayLabel, parseLocal, timeOfDay } from './time.js';

/** A booked or no-show appointment holds its slot; a cancelled one frees it. */
export function holdsSlot(booking) {
  return booking.status !== 'cancelled';
}

/**
 * Free slots for the 14 calendar days starting today, grouped by day:
 * [{ date: "2026-11-23", label: "Monday 23 November", times: ["08:00", ...] }].
 * Only opening days, only slots that start after `now`; days with no free slot are left out.
 */
export function freeSlots(therapistId, bookings, now) {
  if (!findTherapist(therapistId)) return [];
  const taken = new Set(bookings.filter((b) => b.therapistId === therapistId && holdsSlot(b)).map((b) => b.start));
  const days = [];
  for (let offset = 0; offset < BOOKING_WINDOW_DAYS; offset += 1) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    if (!OPEN_WEEKDAYS.includes(day.getDay())) continue;
    const date = dateKey(day);
    const times = [];
    for (let minute = OPENING_MINUTE; minute + SLOT_MINUTES <= CLOSING_MINUTE; minute += SLOT_MINUTES) {
      const start = `${date}T${timeOfDay(minute)}`;
      if (parseLocal(start) > now && !taken.has(start)) times.push(timeOfDay(minute));
    }
    if (times.length > 0) days.push({ date, label: dayLabel(day), times });
  }
  return days;
}

/** True when `start` ("YYYY-MM-DDTHH:MM") is one of the therapist's free slots right now. */
export function isFreeSlot(therapistId, start, bookings, now) {
  const [date, time] = String(start).split('T');
  return freeSlots(therapistId, bookings, now).some((day) => day.date === date && day.times.includes(time));
}
