// The init script of the layer-3 tripwire (render.ts): runs in every frame of the render context
// before the page's own scripts. Plain JavaScript in a string, never a function's toString(), so
// no build tool can rewrite it into something that fails in the page (see collect.ts).
//
// It takes the reporting binding into a closure and deletes the global (page code can neither
// call nor replace it), locks the APIs that can act without any request reaching the route, adds
// the in-page source of CSP violations, and only then reports TRIPWIRE_READY. The renderer
// refuses to collect or capture a page that never sent it: a script that failed to install is
// fail-closed, never a silent pass.
//
// Binding calls: (TRIPWIRE_READY) once installed; (TRIPWIRE_TRIP, what) for a trip.

export const TRIPWIRE_READY = 'ready';
export const TRIPWIRE_TRIP = 'trip';

/** A function expression taking the binding's name. */
export const TRIPWIRE_INIT_SOURCE = String.raw`function (binding) {
  var report = window[binding];
  delete window[binding];
  if (typeof report !== 'function' || window[binding] !== undefined) throw new Error('tripwire binding unavailable');
  var send = function (kind, what) {
    try { report(kind, what); } catch (e) {}
  };
  var blocked = function (what) {
    return function () {
      send('trip', what);
      throw new Error(what + ' is not available to designs');
    };
  };
  var lock = function (target, name, what) {
    Object.defineProperty(target, name, { value: blocked(what), writable: false, configurable: false });
  };
  lock(window, 'open', 'window.open');
  var names = ['WebSocket', 'EventSource', 'RTCPeerConnection', 'webkitRTCPeerConnection'];
  for (var i = 0; i < names.length; i++) lock(window, names[i], names[i]);
  if (window.ServiceWorkerContainer) {
    lock(window.ServiceWorkerContainer.prototype, 'register', 'navigator.serviceWorker.register');
  } else if (!('serviceWorker' in navigator)) {
    // On the about:blank page (opaque origin, not a secure context) the API does not exist; a
    // stand-in makes an attempt to register one visible instead of a silent TypeError.
    var stub = Object.freeze({ register: blocked('navigator.serviceWorker.register') });
    Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: function () { return stub; }, configurable: false });
  }
  // Second source for CSP violations (the first is the browser's own log). setContent goes through
  // document.open(), which erases every listener on the document; a MutationObserver survives it
  // and sees the new content arrive, so it puts the listener back (adding the same function again
  // is a no-op). Violation events are queued as tasks, after the observer's microtask.
  var onViolation = function (event) {
    send('trip', 'a CSP-blocked ' + event.effectiveDirective + ' (' + event.blockedURI + ')');
  };
  var listen = function () {
    document.addEventListener('securitypolicyviolation', onViolation, true);
  };
  listen();
  new MutationObserver(listen).observe(document, { childList: true, subtree: true });
  send('ready', '');
}`;
