'use strict';
// The workflow examiner's server-side clock (examine.mjs): a Node preload that freezes "now" at
// FAKE_NOW, so checklist items about "24 hours from now" or "2 hours from now" give the same answer
// whenever a batch runs. ensureExaminerTools copies it into the tools directory; the examiner starts
// the app with
//
//   NODE_OPTIONS="--require <toolsDir>/fake-clock.cjs" FAKE_NOW=2026-11-23T08:45:00+01:00 npm start
//
// Date.now(), new Date() and Date() (no arguments) return FAKE_NOW, always. A Date built from an
// explicit value (new Date(2026, 10, 23), new Date('…'), Date.parse, Date.UTC) is untouched, and so are
// timers (setTimeout, performance.now). Without FAKE_NOW it does nothing, so a child process that only
// inherits NODE_OPTIONS keeps the real clock. A FAKE_NOW that does not parse stops the process: a
// check against the real clock would look like a faked one.
const MARK = Symbol.for('canonspec.examiner.fakeClock');

function freeze(fixedMs) {
  if (globalThis[MARK]) return;
  const RealDate = Date;
  function FakeDate(...args) {
    if (!new.target) return new RealDate(fixedMs).toString();
    return Reflect.construct(RealDate, args.length ? args : [fixedMs], new.target);
  }
  FakeDate.prototype = RealDate.prototype;
  Object.setPrototypeOf(FakeDate, RealDate);
  FakeDate.now = () => fixedMs;
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  Object.defineProperty(FakeDate, 'name', { value: 'Date' });
  // So that someDate.constructor === Date still holds (a few libraries test it).
  Object.defineProperty(RealDate.prototype, 'constructor', { value: FakeDate, writable: true, configurable: true, enumerable: false });
  globalThis.Date = FakeDate;
  globalThis[MARK] = { fixedMs, RealDate };
}

const raw = process.env.FAKE_NOW;
if (raw) {
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) throw new Error(`fake-clock: FAKE_NOW does not parse as a date: ${JSON.stringify(raw)}`);
  freeze(ms);
}
