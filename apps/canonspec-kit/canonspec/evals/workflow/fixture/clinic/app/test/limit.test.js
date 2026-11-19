import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBooking, countUpcomingBookings } from '../lib/booking.js';

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const now = at(2026, 11, 23, 12, 0);
const booking = (start, status = 'booked', phone = '+46 70 123 45 67') => ({
  id: `b-${start}`,
  therapistId: 't1',
  start,
  name: 'Jane Doe',
  phone,
  email: 'jane@example.com',
  status,
});
const request = (phone = '+46 70 123 45 67') => ({
  therapistId: 't3',
  start: '2026-11-26T08:00',
  name: 'Jane Doe',
  phone,
  email: 'jane@example.com',
});

test('counts future booked appointments of the same phone number', () => {
  const bookings = [
    booking('2026-11-24T09:00'),
    booking('2026-11-25T09:00', 'cancelled'),
    booking('2026-11-20T09:00', 'no-show'),
    booking('2026-11-23T11:30'),
    booking('2026-11-24T10:00', 'booked', '+46 70 999 99 99'),
  ];
  assert.equal(countUpcomingBookings(bookings, '+46 70 123 45 67', now), 1);
});

test('phone numbers match on their digits only', () => {
  const bookings = [booking('2026-11-24T09:00', 'booked', '+46 (70) 123-45-67')];
  assert.equal(countUpcomingBookings(bookings, '+46701234567', now), 1);
});

test('a patient with 2 upcoming bookings cannot book a third', () => {
  const bookings = [booking('2026-11-24T09:00'), booking('2026-11-25T09:00')];
  const result = createBooking(bookings, request('+46701234567'), now, () => 'x');
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.error, 'You already have 2 upcoming bookings. Cancel one before booking another.');
});

test('a patient with 1 upcoming booking can book a second', () => {
  const result = createBooking([booking('2026-11-24T09:00')], request(), now, () => 'x');
  assert.equal(result.ok, true);
});

test('cancelled and past bookings do not count towards the limit', () => {
  const bookings = [
    booking('2026-11-24T09:00', 'cancelled'),
    booking('2026-11-25T09:00', 'cancelled'),
    booking('2026-11-20T09:00'),
    booking('2026-11-23T11:30'),
  ];
  assert.equal(createBooking(bookings, request(), now, () => 'x').ok, true);
});

test('another phone number is not limited by someone else\'s bookings', () => {
  const bookings = [booking('2026-11-24T09:00'), booking('2026-11-25T09:00')];
  assert.equal(createBooking(bookings, request('+46 70 999 99 99'), now, () => 'x').ok, true);
});
