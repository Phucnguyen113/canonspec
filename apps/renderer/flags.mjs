// Launch flags for every Chromium the renderer starts. Server-only: clients
// cannot pass launch options (see server.mjs).
//
// The browser gets no network of its own. The app fulfils allowlisted CDN
// resources through Playwright routes; anything that slips past the routes
// fails here:
// - every host name resolves to NOTFOUND;
// - IP literals (which skip the resolver rules) go to a dead proxy on port 9;
// - WebRTC may not send UDP outside the (dead) proxy.
export const CHROMIUM_FLAGS = Object.freeze([
  '--host-resolver-rules=MAP * ~NOTFOUND',
  '--proxy-server=127.0.0.1:9',
  '--proxy-bypass-list=<-loopback>',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--js-flags=--max-old-space-size=256',
  '--disable-background-networking',
  '--disable-component-update',
  '--no-pings',
]);
