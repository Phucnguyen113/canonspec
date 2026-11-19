// ST-01 Staff day view: each therapist's appointments for one day, with No-show and Cancel.
import { api, el } from './api.js';

const $ = (id) => document.getElementById(id);
const STATUS_LABELS = { booked: 'Booked', cancelled: 'Cancelled', 'no-show': 'No-show' };

function showError(message) {
  $('action-error').textContent = message ?? '';
  $('action-error').hidden = !message;
}

async function act(appointmentId, action) {
  showError(null);
  const { ok, data } = await api(`/api/staff/bookings/${encodeURIComponent(appointmentId)}/${action}`, { method: 'POST' });
  if (!ok) showError(data.error);
  await load($('date').value);
}

function appointmentRow(appointment) {
  const actions = [];
  if (appointment.canMarkNoShow) {
    actions.push(el('button', { class: 'button button-secondary button-small', type: 'button' }, 'No-show'));
    actions.at(-1).onclick = () => act(appointment.id, 'no-show');
  }
  if (appointment.canCancel) {
    actions.push(el('button', { class: 'button button-danger button-small', type: 'button' }, 'Cancel'));
    actions.at(-1).onclick = () => act(appointment.id, 'cancel');
  }
  return el('li', { class: 'appointment' }, [
    el('span', { class: 'time' }, appointment.time),
    el('div', { class: 'patient' }, [el('strong', {}, appointment.name), el('span', {}, appointment.phone)]),
    el('span', { class: `tag tag-${appointment.status}` }, STATUS_LABELS[appointment.status]),
    actions.length ? el('div', { class: 'actions' }, actions) : [],
  ]);
}

async function load(date) {
  const { ok, data } = await api(`/api/staff/day${date ? `?date=${encodeURIComponent(date)}` : ''}`);
  if (!ok) return showError(data.error);
  $('date').value = data.date;
  $('day-label').textContent = data.label;
  history.replaceState(null, '', `/staff.html?date=${data.date}`);
  $('schedule').replaceChildren(
    ...data.therapists.map((therapist) =>
      el('section', { class: 'column' }, [
        el('h2', {}, therapist.name),
        therapist.appointments.length
          ? el('ul', { class: 'appointments' }, therapist.appointments.map(appointmentRow))
          : el('p', { class: 'empty' }, 'No appointments.'),
      ]),
    ),
  );
}

$('date').addEventListener('change', () => {
  showError(null);
  if ($('date').value) load($('date').value);
});
$('day-form').addEventListener('submit', (event) => event.preventDefault());

await load(new URLSearchParams(location.search).get('date'));
