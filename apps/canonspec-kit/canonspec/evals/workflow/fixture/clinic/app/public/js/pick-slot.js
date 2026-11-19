// BK-02 Pick a slot: the therapist's free slots, grouped by day.
import { api, el } from './api.js';

const therapistId = new URLSearchParams(location.search).get('therapist') ?? '';
const { ok, data } = await api(`/api/therapists/${encodeURIComponent(therapistId)}/slots`);

if (!ok) {
  location.replace('/');
} else {
  document.getElementById('therapist').textContent = `With ${data.therapist.name} · 30-minute appointments`;
  document.getElementById('no-times').hidden = data.days.length > 0;
  document.getElementById('days').replaceChildren(
    ...data.days.map((day) =>
      el('section', { class: 'day' }, [
        el('h2', {}, day.label),
        el(
          'div',
          { class: 'slots' },
          day.times.map((time) => {
            const query = new URLSearchParams({ therapist: therapistId, start: `${day.date}T${time}` });
            return el('a', { class: 'slot', href: `/book.html?${query}` }, time);
          }),
        ),
      ]),
    ),
  );
}
