// The clinic's fixed facts: therapists, opening hours and booking rules.

export const THERAPISTS = [
  { id: 't1', name: 'Anna Berg', specialty: 'Sports injuries' },
  { id: 't2', name: 'Marco Rossi', specialty: 'Back and neck pain' },
  { id: 't3', name: 'Sara Lind', specialty: 'Rehabilitation after surgery' },
];

export const OPEN_WEEKDAYS = [1, 2, 3, 4, 5]; // Monday to Friday (Date#getDay)
export const OPENING_MINUTE = 8 * 60; // 08:00
export const CLOSING_MINUTE = 18 * 60; // 18:00
export const SLOT_MINUTES = 30;
export const BOOKING_WINDOW_DAYS = 14;
export const MAX_UPCOMING_BOOKINGS = 2;
export const ONLINE_CANCEL_LIMIT_HOURS = 24;

export function findTherapist(id) {
  return THERAPISTS.find((t) => t.id === id) ?? null;
}
