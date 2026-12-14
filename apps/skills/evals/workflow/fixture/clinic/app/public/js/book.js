// BK-03 Your details + confirmation, with "Manage booking" (online cancel).
//   /book.html?therapist=t1&start=2026-11-23T09:00   the details form
//   /book.html?booking=<id>                           the confirmation
//   /book.html?booking=<id>&manage=1                  the confirmation with the manage panel
import { api, fullDateLabel } from './api.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const FIELDS = ['name', 'phone', 'email'];

const HEADINGS = {
  booked: ['Booking confirmed', 'Your appointment is booked. Keep the booking reference.'],
  cancelled: ['Booking cancelled', 'This appointment has been cancelled.'],
  'no-show': ['Appointment missed', 'The clinic marked this appointment as missed.'],
};

function showOnly(viewId) {
  for (const id of ['details-view', 'booking-view', 'not-found-view']) $(id).hidden = id !== viewId;
}

function showMessage(id, message) {
  $(id).textContent = message ?? '';
  $(id).hidden = !message;
}

function renderBooking(booking, manage) {
  const [heading, lead] = HEADINGS[booking.status];
  $('booking-heading').textContent = heading;
  $('booking-lead').textContent = lead;
  $('booking-date').textContent = booking.date;
  $('booking-time').textContent = booking.time;
  $('booking-therapist').textContent = booking.therapist.name;
  $('booking-reference').textContent = booking.id;

  const booked = booking.status === 'booked';
  const panelOpen = booked && manage;
  $('manage-link').href = `/book.html?booking=${encodeURIComponent(booking.id)}&manage=1`;
  $('manage-link').hidden = !booked || panelOpen;
  $('book-again').hidden = booked;
  $('manage-panel').hidden = !panelOpen;
  $('cancel-button').hidden = !booking.canCancel;
  showMessage('cancel-notice', booking.cancelNotice);
  showOnly('booking-view');
}

async function showBooking(id, manage) {
  const { ok, data } = await api(`/api/bookings/${encodeURIComponent(id)}`);
  if (!ok) return showOnly('not-found-view');
  renderBooking(data, manage);

  $('cancel-button').onclick = async () => {
    showMessage('cancel-error', null);
    const result = await api(`/api/bookings/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
    if (!result.ok) {
      $('cancel-button').hidden = true;
      return showMessage('cancel-error', result.data.error);
    }
    history.replaceState(null, '', `/book.html?booking=${encodeURIComponent(id)}`);
    renderBooking(result.data, false);
  };
}

async function showDetailsForm(therapistId, start) {
  const { data: therapists } = await api('/api/therapists');
  const therapist = therapists.find((t) => t.id === therapistId);
  const date = fullDateLabel(start);
  if (!therapist || !date) return location.replace('/');

  $('change-time').href = `/slots.html?therapist=${encodeURIComponent(therapist.id)}`;
  $('summary-therapist').textContent = therapist.name;
  $('summary-date').textContent = date;
  $('summary-time').textContent = start.slice(11);
  showOnly('details-view');

  $('details-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    showMessage('booking-error', null);
    for (const field of FIELDS) {
      $(field).removeAttribute('aria-invalid');
      showMessage(`${field}-error`, null);
    }

    const body = { therapistId: therapist.id, start };
    for (const field of FIELDS) body[field] = $(field).value;
    const { ok, data } = await api('/api/bookings', { method: 'POST', body });
    if (ok) {
      history.replaceState(null, '', `/book.html?booking=${encodeURIComponent(data.id)}`);
      return renderBooking(data, false);
    }
    if (data.fields) {
      for (const [field, message] of Object.entries(data.fields)) {
        $(field).setAttribute('aria-invalid', 'true');
        showMessage(`${field}-error`, message);
      }
      return $(Object.keys(data.fields)[0]).focus();
    }
    showMessage('booking-error', data.error);
  });
}

if (params.has('booking')) {
  await showBooking(params.get('booking'), params.get('manage') === '1');
} else {
  await showDetailsForm(params.get('therapist'), params.get('start'));
}
