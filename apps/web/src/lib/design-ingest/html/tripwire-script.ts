// The in-page half of the layer-3 tripwire (render.ts). Plain JavaScript in a string, never a
// function's toString(), so no build tool can rewrite it into something that fails in the page
// (see collect.ts).
//
// How it reports, and why page code cannot interfere:
// - The channel is a raw CDP binding (Runtime.addBinding) under a random per-page name, not a
//   Playwright exposeBinding (whose wrapper looks up a page-visible controller on every call, so
//   page code could replace it and silence every trip). The script takes the native binding
//   function into its closure and deletes the global before any page script exists, and does not
//   finish installing if the global is still there afterwards.
// - Every report carries a random per-page secret that lives only in this closure. A binding
//   call without it (say, from a frame whose global was reached before its own copy of this
//   script ran) is itself a trip.
// - What the script calls after the page's scripts start (addEventListener, JSON.stringify) is
//   captured at install time and only ever applied to string primitives, so patching prototypes
//   or globals cannot make a report throw before it is sent.
// - Every report is a JSON object. The Playwright server in the renderer also sees each binding
//   call on the page and JSON.parses its payload outside any try: anything else would crash the
//   renderer process.
// - "Installed" is not a message the page could send: render.ts evaluates this script in the
//   main world of the still-empty page and reads TRIPWIRE_INSTALLED as its return value. A page
//   whose install did not return it is never collected or captured.
//
// It locks the APIs that can act without any request reaching the route (window.open,
// WebSocket, WebSocketStream, WebTransport, EventSource, RTCPeerConnection,
// serviceWorker.register) and adds the in-page source of CSP violations. The WebSocket family
// thus has two detectors of its own: this lock and CSP connect-src 'none'.

export const TRIPWIRE_INSTALLED = 'installed';

/** A function expression taking (bindingName, secret); returns TRIPWIRE_INSTALLED. */
export const TRIPWIRE_INIT_SOURCE = String.raw`function (binding, secret) {
  var report = window[binding];
  delete window[binding];
  if (typeof report !== 'function' || binding in window) throw new Error('tripwire binding unavailable');
  var defineProperty = Object.defineProperty;
  var apply = Reflect.apply;
  var addEventListener = EventTarget.prototype.addEventListener;
  var stringify = JSON.stringify;
  var send = function (what) {
    try { report('{"secret":' + stringify(secret) + ',"what":' + stringify('' + what) + '}'); } catch (e) {}
  };
  var blocked = function (what) {
    return function () {
      send(what);
      throw new Error(what + ' is not available to designs');
    };
  };
  var lock = function (target, name, what) {
    defineProperty(target, name, { value: blocked(what), writable: false, configurable: false });
  };
  lock(window, 'open', 'window.open');
  // Locked whether or not this page has them (WebTransport needs a secure context, which
  // about:blank is not): an attempt is then a trip instead of a silent ReferenceError.
  var names = ['WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'RTCPeerConnection', 'webkitRTCPeerConnection'];
  for (var i = 0; i < names.length; i++) lock(window, names[i], names[i]);
  if (window.ServiceWorkerContainer) {
    lock(window.ServiceWorkerContainer.prototype, 'register', 'navigator.serviceWorker.register');
  } else if (!('serviceWorker' in navigator)) {
    // On the about:blank page (opaque origin, not a secure context) the API does not exist; a
    // stand-in makes an attempt to register one visible instead of a silent TypeError.
    var stub = Object.freeze({ register: blocked('navigator.serviceWorker.register') });
    defineProperty(Navigator.prototype, 'serviceWorker', { get: function () { return stub; }, configurable: false });
  }
  // Second source for CSP violations (the first is the browser's own log). setContent goes through
  // document.open(), which erases every listener on the document; a MutationObserver survives it
  // and sees the new content arrive, so it puts the listener back (adding the same function again
  // is a no-op). Violation events are queued as tasks, after the observer's microtask.
  var onViolation = function (event) {
    var detail = '?';
    try { detail = '' + event.effectiveDirective + ' (' + event.blockedURI + ')'; } catch (e) {}
    send('a CSP-blocked ' + detail);
  };
  var listen = function () {
    apply(addEventListener, document, ['securitypolicyviolation', onViolation, true]);
  };
  listen();
  new MutationObserver(listen).observe(document, { childList: true, subtree: true });
  return 'installed';
}`;
