// The staff day view: each therapist's appointments for one day, no-show and cancel.
import { THERAPISTS } from './clinic.js';
import { fullDateLabel, parseDateKey, parseLocal } from './time.js';

export const STAFF_MESSAGES = {
  notBooked: 'Only booked appointments can be changed.',
  noShowTooEarly: 'An appointment can only be marked as a no-show after it has started.',
  cancelStarted: 'An appointment that has started cannot be cancelled.',
};

const hasStarted = (booking, now) => parseLocal(booking.start) <= now;

/** Every therapist, in the clinic's order, with the day's appointments (all statuses) by start time. */
export function staffDay(bookings, date, now) {
  return {
    date,
    label: fullDateLabel(parseDateKey(date)),
    therapists: THERAPISTS.map((therapist) => ({
      id: therapist.id,
      name: therapist.name,
      appointments: bookings
        .filter((b) => b.therapistId === therapist.id && b.start.startsWith(`${date}T`))
        .sort((a, b) => a.start.localeCompare(b.start))
        .map((b) => ({
          id: b.id,
          time: b.start.slice(11),
          name: b.name,
          phone: b.phone,
          email: b.email,
          status: b.status,
          canMarkNoShow: b.status === 'booked' && hasStarted(b, now),
          canCancel: b.status === 'booked' && !hasStarted(b, now),
        })),
    })),
  };
}

export function markNoShow(booking, now) {
  if (booking.status !== 'booked') return { ok: false, status: 409, error: STAFF_MESSAGES.notBooked };
  if (!hasStarted(booking, now)) return { ok: false, status: 409, error: STAFF_MESSAGES.noShowTooEarly };
  return { ok: true, booking: { ...booking, status: 'no-show' } };
}

/** Staff may cancel at any time before the start; the patients' 24-hour limit does not apply. */
export function cancelByStaff(booking, now) {
  if (booking.status !== 'booked') return { ok: false, status: 409, error: STAFF_MESSAGES.notBooked };
  if (hasStarted(booking, now)) return { ok: false, status: 409, error: STAFF_MESSAGES.cancelStarted };
  return {
    ok: true,
    booking: { ...booking, status: 'cancelled', cancelledBy: 'staff', cancelledAt: now.toISOString() },
  };
}
