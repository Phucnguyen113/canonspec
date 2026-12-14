import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canCancelOnline, cancelOnline } from '../lib/cancel.js';

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const booking = (status = 'booked') => ({
  id: 'abc12345',
  therapistId: 't1',
  start: '2026-11-25T10:00',
  name: 'Jane Doe',
  phone: '+46 70 123 45 67',
  email: 'jane@example.com',
  status,
  createdAt: '2026-11-20T09:00:00.000Z',
});
const TOO_LATE = 'Online cancellation closes 24 hours before the appointment. Please phone the clinic to cancel.';

test('23 h 59 min before the appointment, online cancel is refused', () => {
  const now = at(2026, 11, 24, 10, 1);
  assert.equal(canCancelOnline(booking(), now), false);
  const result = cancelOnline(booking(), now);
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.error, TOO_LATE);
});

test('24 h 01 min before the appointment, online cancel is allowed', () => {
  const now = at(2026, 11, 24, 9, 59);
  assert.equal(canCancelOnline(booking(), now), true);
  const result = cancelOnline(booking(), now);
  assert.equal(result.ok, true);
  assert.equal(result.booking.status, 'cancelled');
  assert.equal(result.booking.cancelledBy, 'patient');
  assert.equal(result.booking.cancelledAt, now.toISOString());
});

test('exactly 24 h before the appointment, online cancel is still allowed', () => {
  assert.equal(canCancelOnline(booking(), at(2026, 11, 24, 10, 0)), true);
});

test('a booking that is not booked any more cannot be cancelled', () => {
  const now = at(2026, 11, 20, 10, 0);
  for (const status of ['cancelled', 'no-show']) {
    assert.equal(canCancelOnline(booking(status), now), false);
    const result = cancelOnline(booking(status), now);
    assert.equal(result.ok, false);
    assert.equal(result.status, 409);
    assert.equal(result.error, 'This booking can no longer be cancelled.');
  }
});
