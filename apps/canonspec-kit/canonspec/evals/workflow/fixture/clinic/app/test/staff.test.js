import { test } from 'node:test';
import assert from 'node:assert/strict';
import { staffDay, markNoShow, cancelByStaff } from '../lib/staff.js';

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const booking = (id, therapistId, start, status = 'booked') => ({
  id,
  therapistId,
  start,
  name: `Patient ${id}`,
  phone: '+46 70 123 45 67',
  email: 'patient@example.com',
  status,
});

test('the day view lists every therapist with that day\'s appointments in time order', () => {
  const bookings = [
    booking('b1', 't1', '2026-11-24T10:00'),
    booking('b2', 't1', '2026-11-24T08:30', 'cancelled'),
    booking('b3', 't2', '2026-11-24T09:00'),
    booking('b4', 't1', '2026-11-25T09:00'),
  ];
  const day = staffDay(bookings, '2026-11-24', at(2026, 11, 24, 9, 15));
  assert.equal(day.date, '2026-11-24');
  assert.equal(day.label, 'Tuesday 24 November 2026');
  assert.deepEqual(day.therapists.map((t) => t.name), ['Anna Berg', 'Marco Rossi', 'Sara Lind']);
  assert.deepEqual(day.therapists[0].appointments.map((a) => [a.id, a.time, a.status]), [
    ['b2', '08:30', 'cancelled'],
    ['b1', '10:00', 'booked'],
  ]);
  assert.deepEqual(day.therapists[1].appointments.map((a) => a.id), ['b3']);
  assert.deepEqual(day.therapists[2].appointments, []);
});

test('actions offered: cancel before the start, no-show once started, none when not booked', () => {
  const bookings = [
    booking('later', 't1', '2026-11-24T10:00'),
    booking('started', 't1', '2026-11-24T09:00'),
    booking('gone', 't1', '2026-11-24T08:00', 'cancelled'),
  ];
  const [gone, started, later] = staffDay(bookings, '2026-11-24', at(2026, 11, 24, 9, 0)).therapists[0].appointments;
  assert.deepEqual([later.canCancel, later.canMarkNoShow], [true, false]);
  assert.deepEqual([started.canCancel, started.canMarkNoShow], [false, true]);
  assert.deepEqual([gone.canCancel, gone.canMarkNoShow], [false, false]);
});

test('staff mark an appointment that has started as a no-show', () => {
  const result = markNoShow(booking('b1', 't1', '2026-11-24T09:00'), at(2026, 11, 24, 9, 10));
  assert.equal(result.ok, true);
  assert.equal(result.booking.status, 'no-show');
});

test('an appointment that has not started cannot be marked as a no-show', () => {
  const result = markNoShow(booking('b1', 't1', '2026-11-24T09:00'), at(2026, 11, 24, 8, 59));
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.error, 'An appointment can only be marked as a no-show after it has started.');
});

test('staff cancel a booked appointment at any time before it starts, even within 24 hours', () => {
  const now = at(2026, 11, 24, 8, 0);
  const result = cancelByStaff(booking('b1', 't1', '2026-11-24T09:00'), now);
  assert.equal(result.ok, true);
  assert.equal(result.booking.status, 'cancelled');
  assert.equal(result.booking.cancelledBy, 'staff');
  assert.equal(result.booking.cancelledAt, now.toISOString());
});

test('an appointment that has started cannot be cancelled by staff', () => {
  const result = cancelByStaff(booking('b1', 't1', '2026-11-24T09:00'), at(2026, 11, 24, 9, 0));
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.error, 'An appointment that has started cannot be cancelled.');
});

test('cancelled and no-show appointments cannot be changed', () => {
  const now = at(2026, 11, 24, 12, 0);
  for (const status of ['cancelled', 'no-show']) {
    for (const action of [markNoShow, cancelByStaff]) {
      const result = action(booking('b1', 't1', '2026-11-24T15:00', status), now);
      assert.equal(result.ok, false);
      assert.equal(result.error, 'Only booked appointments can be changed.');
    }
  }
});
