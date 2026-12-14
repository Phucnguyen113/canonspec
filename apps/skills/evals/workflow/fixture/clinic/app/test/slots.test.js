import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freeSlots, isFreeSlot } from '../lib/slots.js';

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const booking = (start, status = 'booked', therapistId = 't1') => ({
  id: `b-${start}-${status}`,
  therapistId,
  start,
  name: 'Jane Doe',
  phone: '+46 70 123 45 67',
  email: 'jane@example.com',
  status,
});

test('offers 30-minute slots from 08:00 to 17:30 on each weekday', () => {
  const days = freeSlots('t1', [], at(2026, 11, 23, 7, 0));
  const first = days[0];
  assert.equal(first.date, '2026-11-23');
  assert.equal(first.label, 'Monday 23 November');
  assert.equal(first.times.length, 20);
  assert.equal(first.times[0], '08:00');
  assert.equal(first.times[1], '08:30');
  assert.equal(first.times.at(-1), '17:30');
  assert.ok(!first.times.includes('18:00'));
});

test('covers the 14 calendar days starting today, Monday to Friday only', () => {
  const days = freeSlots('t1', [], at(2026, 11, 23, 7, 0));
  assert.deepEqual(
    days.map((d) => d.date),
    [
      '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27',
      '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04',
    ],
  );
  assert.equal(days.reduce((n, d) => n + d.times.length, 0), 200);
});

test('starting on a Saturday, the window still ends 13 days later', () => {
  const days = freeSlots('t1', [], at(2026, 11, 28, 10, 0));
  assert.equal(days[0].date, '2026-11-30');
  assert.equal(days.at(-1).date, '2026-12-11');
  assert.equal(days.length, 10);
});

test('today only offers slots that start after the current time', () => {
  const days = freeSlots('t1', [], at(2026, 11, 23, 10, 15));
  assert.equal(days[0].date, '2026-11-23');
  assert.equal(days[0].times[0], '10:30');
  assert.equal(days[0].times.length, 15);
});

test('a slot that starts exactly now is not offered', () => {
  const days = freeSlots('t1', [], at(2026, 11, 23, 10, 0));
  assert.equal(days[0].times[0], '10:30');
});

test('a day with no free slot left is not listed', () => {
  const days = freeSlots('t1', [], at(2026, 11, 23, 17, 30));
  assert.equal(days[0].date, '2026-11-24');
});

test('booked and no-show slots are taken; cancelled slots are free again', () => {
  const bookings = [
    booking('2026-11-24T09:00', 'booked'),
    booking('2026-11-24T09:30', 'no-show'),
    booking('2026-11-24T10:00', 'cancelled'),
    booking('2026-11-24T10:30', 'booked', 't2'),
  ];
  const day = freeSlots('t1', bookings, at(2026, 11, 23, 7, 0)).find((d) => d.date === '2026-11-24');
  assert.ok(!day.times.includes('09:00'));
  assert.ok(!day.times.includes('09:30'));
  assert.ok(day.times.includes('10:00'));
  assert.ok(day.times.includes('10:30'), "another therapist's booking does not take the slot");
  assert.equal(day.times.length, 18);
});

test('isFreeSlot accepts only offered, free slot starts', () => {
  const now = at(2026, 11, 23, 7, 0);
  const bookings = [booking('2026-11-24T09:00')];
  assert.equal(isFreeSlot('t1', '2026-11-24T09:30', bookings, now), true);
  assert.equal(isFreeSlot('t1', '2026-11-24T09:00', bookings, now), false, 'taken');
  assert.equal(isFreeSlot('t1', '2026-11-24T09:15', bookings, now), false, 'not on the 30-minute grid');
  assert.equal(isFreeSlot('t1', '2026-11-24T18:00', bookings, now), false, 'after closing');
  assert.equal(isFreeSlot('t1', '2026-11-24T07:30', bookings, now), false, 'before opening');
  assert.equal(isFreeSlot('t1', '2026-11-28T09:00', bookings, now), false, 'Saturday');
  assert.equal(isFreeSlot('t1', '2026-12-07T09:00', bookings, now), false, 'past the 14 days');
  assert.equal(isFreeSlot('t1', '2026-11-20T09:00', bookings, now), false, 'in the past');
  assert.equal(isFreeSlot('t9', '2026-11-24T09:30', bookings, now), false, 'unknown therapist');
  assert.equal(isFreeSlot('t1', 'not-a-time', bookings, now), false, 'malformed');
});
