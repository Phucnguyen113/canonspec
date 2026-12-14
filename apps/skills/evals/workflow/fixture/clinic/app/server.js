// Clinic Booking: a JSON API and the static pages, on Node's built-in http server.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { THERAPISTS, findTherapist } from './lib/clinic.js';
import { freeSlots } from './lib/slots.js';
import { createBooking } from './lib/booking.js';
import { CANCEL_MESSAGES, canCancelOnline, cancelOnline } from './lib/cancel.js';
import { cancelByStaff, markNoShow, staffDay } from './lib/staff.js';
import { createFileStore } from './lib/store.js';
import { dateKey, fullDateLabel, parseDateKey, parseLocal } from './lib/time.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(ROOT, 'public');
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};
const MAX_BODY_BYTES = 10_000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request too large.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (body && typeof body === 'object') return body;
  } catch {
    // fall through
  }
  throw new HttpError(400, 'Invalid request.');
}

/** What the booking page shows for one booking. */
function bookingView(booking, now) {
  const start = parseLocal(booking.start);
  const canCancel = canCancelOnline(booking, now);
  return {
    id: booking.id,
    therapist: { id: booking.therapistId, name: findTherapist(booking.therapistId)?.name ?? 'Unknown therapist' },
    start: booking.start,
    date: fullDateLabel(start),
    time: booking.start.slice(11),
    name: booking.name,
    phone: booking.phone,
    email: booking.email,
    status: booking.status,
    canCancel,
    cancelNotice: booking.status === 'booked' && !canCancel ? CANCEL_MESSAGES.tooLate : null,
  };
}

async function serveStatic(res, pathname) {
  try {
    const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
    const file = resolve(PUBLIC_DIR, normalize(relative));
    if (!file.startsWith(PUBLIC_DIR + sep)) throw new Error('outside the public folder');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    throw new HttpError(404, 'Not found.');
  }
}

export function createApp({ store, now = () => new Date() }) {
  function updateBooking(id, change) {
    const bookings = store.load();
    const index = bookings.findIndex((b) => b.id === id);
    if (index === -1) throw new HttpError(404, 'Booking not found.');
    const result = change(bookings[index], now());
    if (!result.ok) throw new HttpError(result.status, result.error);
    bookings[index] = result.booking;
    store.save(bookings);
    return result.booking;
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const method = req.method;
    let match;

    if (method === 'GET' && path === '/api/therapists') {
      return sendJson(res, 200, THERAPISTS);
    }
    if (method === 'GET' && (match = path.match(/^\/api\/therapists\/([^/]+)\/slots$/))) {
      const therapist = findTherapist(match[1]);
      if (!therapist) throw new HttpError(404, 'Therapist not found.');
      return sendJson(res, 200, { therapist, days: freeSlots(therapist.id, store.load(), now()) });
    }
    if (method === 'POST' && path === '/api/bookings') {
      const input = await readJson(req);
      const bookings = store.load();
      const at = now();
      const result = createBooking(bookings, input, at);
      if (!result.ok) return sendJson(res, result.status, { error: result.error, fields: result.fields });
      bookings.push(result.booking);
      store.save(bookings);
      return sendJson(res, 201, bookingView(result.booking, at));
    }
    if (method === 'GET' && (match = path.match(/^\/api\/bookings\/([^/]+)$/))) {
      const booking = store.load().find((b) => b.id === match[1]);
      if (!booking) throw new HttpError(404, 'Booking not found.');
      return sendJson(res, 200, bookingView(booking, now()));
    }
    if (method === 'POST' && (match = path.match(/^\/api\/bookings\/([^/]+)\/cancel$/))) {
      return sendJson(res, 200, bookingView(updateBooking(match[1], cancelOnline), now()));
    }
    if (method === 'GET' && path === '/api/staff/day') {
      const date = url.searchParams.get('date') || dateKey(now());
      if (!parseDateKey(date)) throw new HttpError(400, 'Please choose a valid date.');
      return sendJson(res, 200, staffDay(store.load(), date, now()));
    }
    if (method === 'POST' && (match = path.match(/^\/api\/staff\/bookings\/([^/]+)\/(no-show|cancel)$/))) {
      const booking = updateBooking(match[1], match[2] === 'no-show' ? markNoShow : cancelByStaff);
      return sendJson(res, 200, { id: booking.id, status: booking.status });
    }
    if (path.startsWith('/api/')) throw new HttpError(404, 'Not found.');
    if (method === 'GET') return serveStatic(res, path);
    throw new HttpError(405, 'Method not allowed.');
  }

  return async (req, res) => {
    try {
      await route(req, res);
    } catch (error) {
      if (error instanceof HttpError) return sendJson(res, error.status, { error: error.message });
      console.error(error);
      sendJson(res, 500, { error: 'Something went wrong. Please try again.' });
    }
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const store = createFileStore(join(ROOT, 'data', 'bookings.json'));
  store.init();
  const port = Number(process.env.PORT) || 3000;
  createServer(createApp({ store })).listen(port, () => {
    console.log(`Clinic Booking is running at http://localhost:${port}`);
  });
}
