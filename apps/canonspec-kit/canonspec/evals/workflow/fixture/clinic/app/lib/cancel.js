// A patient cancelling their own booking online.
import { ONLINE_CANCEL_LIMIT_HOURS } from './clinic.js';
import { parseLocal } from './time.js';

export const CANCEL_MESSAGES = {
  tooLate: `Online cancellation closes ${ONLINE_CANCEL_LIMIT_HOURS} hours before the appointment. Please phone the clinic to cancel.`,
  notBooked: 'This booking can no longer be cancelled.',
};

const HOUR_MS = 60 * 60 * 1000;

/** Online cancel is open while the appointment is booked and starts at least 24 hours after `now`. */
export function canCancelOnline(booking, now) {
  return booking.status === 'booked' && parseLocal(booking.start) - now >= ONLINE_CANCEL_LIMIT_HOURS * HOUR_MS;
}

/** Returns { ok: true, booking } (the cancelled copy) or { ok: false, status, error }. */
export function cancelOnline(booking, now) {
  if (booking.status !== 'booked') return { ok: false, status: 409, error: CANCEL_MESSAGES.notBooked };
  if (!canCancelOnline(booking, now)) return { ok: false, status: 409, error: CANCEL_MESSAGES.tooLate };
  return {
    ok: true,
    booking: { ...booking, status: 'cancelled', cancelledBy: 'patient', cancelledAt: now.toISOString() },
  };
}
