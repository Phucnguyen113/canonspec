// Booking a slot: the patient's details, the free-slot check and the upcoming-booking limit.
import { randomBytes } from 'node:crypto';
import { MAX_UPCOMING_BOOKINGS } from './clinic.js';
import { isFreeSlot } from './slots.js';
import { parseLocal } from './time.js';

export const NAME_MAX_LENGTH = 100;

export const MESSAGES = {
  nameRequired: 'Please enter your name.',
  nameTooLong: `Name must be at most ${NAME_MAX_LENGTH} characters.`,
  phoneInvalid: 'Please enter a valid phone number.',
  emailInvalid: 'Please enter a valid email address.',
  slotUnavailable: 'This time is no longer available. Please choose another time.',
  limitReached: `You already have ${MAX_UPCOMING_BOOKINGS} upcoming bookings. Cancel one before booking another.`,
};

const PHONE_PATTERN = /^\+?\d{8,15}$/;
const PHONE_SEPARATORS = /[\s\-()]/g;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The phone number as the limit compares it: its digits only. */
export function normalizePhone(phone) {
  return String(phone ?? '').replace(/\D/g, '');
}

/** { field: message } for every invalid field; {} when all are valid. */
export function validateDetails({ name, phone, email }) {
  const errors = {};
  const trimmedName = String(name ?? '').trim();
  if (!trimmedName) errors.name = MESSAGES.nameRequired;
  else if (trimmedName.length > NAME_MAX_LENGTH) errors.name = MESSAGES.nameTooLong;
  if (!PHONE_PATTERN.test(String(phone ?? '').replace(PHONE_SEPARATORS, ''))) errors.phone = MESSAGES.phoneInvalid;
  if (!EMAIL_PATTERN.test(String(email ?? '').trim())) errors.email = MESSAGES.emailInvalid;
  return errors;
}

/** Booked appointments of this phone number that start after `now`. */
export function countUpcomingBookings(bookings, phone, now) {
  const digits = normalizePhone(phone);
  return bookings.filter(
    (b) => b.status === 'booked' && normalizePhone(b.phone) === digits && parseLocal(b.start) > now,
  ).length;
}

export function newBookingId() {
  return randomBytes(4).toString('hex');
}

/**
 * Checks, in order: the details (400), the slot is still free (409), the patient's limit (409).
 * Returns { ok: true, booking } or { ok: false, status, error, fields? }; it never stores anything.
 */
export function createBooking(bookings, input, now, makeId = newBookingId) {
  const fields = validateDetails(input);
  if (Object.keys(fields).length > 0) {
    return { ok: false, status: 400, error: Object.values(fields)[0], fields };
  }
  if (!isFreeSlot(input.therapistId, input.start, bookings, now)) {
    return { ok: false, status: 409, error: MESSAGES.slotUnavailable };
  }
  if (countUpcomingBookings(bookings, input.phone, now) >= MAX_UPCOMING_BOOKINGS) {
    return { ok: false, status: 409, error: MESSAGES.limitReached };
  }
  return {
    ok: true,
    booking: {
      id: makeId(),
      therapistId: input.therapistId,
      start: input.start,
      name: String(input.name).trim(),
      phone: String(input.phone).trim(),
      email: String(input.email).trim(),
      status: 'booked',
      createdAt: now.toISOString(),
    },
  };
}
