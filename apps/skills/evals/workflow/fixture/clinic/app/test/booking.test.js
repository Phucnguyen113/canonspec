import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBooking, validateDetails, MESSAGES } from '../lib/booking.js';

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const now = at(2026, 11, 23, 7, 0);
const fixedId = () => 'abc12345';
const input = (overrides = {}) => ({
  therapistId: 't2',
  start: '2026-11-25T14:30',
  name: 'Jane Doe',
  phone: '+46 70 123 45 67',
  email: 'jane@example.com',
  ...overrides,
});

test('valid details pass', () => {
  assert.deepEqual(validateDetails(input()), {});
});

test('name is required and at most 100 characters', () => {
  assert.deepEqual(validateDetails(input({ name: '   ' })), { name: 'Please enter your name.' });
  assert.deepEqual(validateDetails(input({ name: 'a'.repeat(101) })), { name: 'Name must be at most 100 characters.' });
  assert.deepEqual(validateDetails(input({ name: 'a'.repeat(100) })), {});
});

test('phone must hold 8 to 15 digits, with an optional leading + and spaces, dashes or brackets', () => {
  const message = 'Please enter a valid phone number.';
  for (const phone of ['', '1234567', '+46 70 abc 45 67', '1234567890123456', '12+3456789']) {
    assert.deepEqual(validateDetails(input({ phone })), { phone: message }, phone);
  }
  for (const phone of ['12345678', '+46 70-123 45 67', '(070) 123 4567', '+123456789012345']) {
    assert.deepEqual(validateDetails(input({ phone })), {}, phone);
  }
});

test('email must look like name@domain.tld', () => {
  const message = 'Please enter a valid email address.';
  for (const email of ['', 'jane', 'jane@example', 'jane @example.com', '@example.com']) {
    assert.deepEqual(validateDetails(input({ email })), { email: message }, email);
  }
});

test('every invalid field is reported at once', () => {
  assert.deepEqual(Object.keys(validateDetails({ name: '', phone: '', email: '' })), ['name', 'phone', 'email']);
});

test('a valid booking is created as booked with trimmed details', () => {
  const result = createBooking([], input({ name: '  Jane Doe ', email: ' jane@example.com ' }), now, fixedId);
  assert.equal(result.ok, true);
  assert.deepEqual(result.booking, {
    id: 'abc12345',
    therapistId: 't2',
    start: '2026-11-25T14:30',
    name: 'Jane Doe',
    phone: '+46 70 123 45 67',
    email: 'jane@example.com',
    status: 'booked',
    createdAt: now.toISOString(),
  });
});

test('invalid details are refused with 400 and the field messages', () => {
  const result = createBooking([], input({ email: 'nope' }), now, fixedId);
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.deepEqual(result.fields, { email: 'Please enter a valid email address.' });
});

test('a time that is taken or not offered is refused with 409', () => {
  const taken = createBooking([], input(), now, fixedId).booking;
  const again = createBooking([taken], input({ phone: '+46 70 999 99 99' }), now, fixedId);
  assert.equal(again.ok, false);
  assert.equal(again.status, 409);
  assert.equal(again.error, 'This time is no longer available. Please choose another time.');

  const saturday = createBooking([], input({ start: '2026-11-28T10:00' }), now, fixedId);
  assert.equal(saturday.status, 409);
  assert.equal(saturday.error, MESSAGES.slotUnavailable);
});

test('an unknown therapist is refused', () => {
  const result = createBooking([], input({ therapistId: 'nobody' }), now, fixedId);
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.error, MESSAGES.slotUnavailable);
});
