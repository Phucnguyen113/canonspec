// BK-01 Pick therapist
import { api, el } from './api.js';

const { data: therapists } = await api('/api/therapists');

document.getElementById('therapists').replaceChildren(
  ...therapists.map((therapist) =>
    el('li', { class: 'card' }, [
      el('div', {}, [el('h3', {}, therapist.name), el('p', { class: 'muted' }, therapist.specialty)]),
      el('a', { class: 'button', href: `/slots.html?therapist=${encodeURIComponent(therapist.id)}` }, 'Choose'),
    ]),
  ),
);
