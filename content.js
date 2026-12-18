/* Isolated-world relay. Game control stays in this document's MAIN bridge. */
(function () {
  'use strict';
  var CHANNEL = 'pclab-shiny-standalone-v1';
  var port = null, reconnectTimer = null, reconnectDelay = 250, stopped = false;
  function scheduleReconnect() {
    if (stopped || reconnectTimer != null) return;
    reconnectTimer = setTimeout(function () {
      reconnectTimer = null;
      connect();
    }, reconnectDelay);
    reconnectDelay = Math.min(2000, reconnectDelay * 2);
  }
  function connect() {
    if (stopped || port) return port;
    try {
      var connected = chrome.runtime.connect({ name: 'save' }); port = connected;
      connected.onDisconnect.addListener(function () {
        void chrome.runtime.lastError;
        if (port !== connected) return;
        port = null; scheduleReconnect();
      });
      connected.onMessage.addListener(function (reply) {
        if (port !== connected || stopped) return;
        if (reply && (reply.kind === 'hello' || reply.kind === 'command' || reply.kind === 'verification' || reply.kind === 'source-grant' || reply.kind === 'source-revoke')) {
          reconnectDelay = 250;
          window.postMessage(Object.assign({}, reply, { channel: CHANNEL }), location.origin);
        }
      });
      connected.postMessage({ type: 'hello' });
      // Ask this same document for fresh observation. Never replay an action or
      // its result after reconnecting, and never recreate an old jump command.
      window.postMessage({ channel: CHANNEL, kind: 'hello' }, location.origin);
      return connected;
    } catch (error) { port = null; scheduleReconnect(); return null; }
  }
  function post(message) {
    if (stopped) return;
    var connected = port || connect();
    if (!connected) return;
    try { connected.postMessage(message); }
    catch (error) { if (port === connected) port = null; scheduleReconnect(); }
  }
  window.addEventListener('message', function (event) {
    if (event.source !== window || event.origin !== location.origin) return;
    var m = event.data;
    if (!m || m.channel !== CHANNEL) return;
    if (m.kind === 'snapshot' || m.kind === 'counter') {
      post(Object.assign({}, m, { type: m.kind }));
    } else if (m.kind === 'result') post(Object.assign({}, m, { type: 'result' }));
    else if (m.kind === 'source-observed' || m.kind === 'source-ack') post(Object.assign({}, m, { type: m.kind }));
  });
  window.addEventListener('pagehide', function () {
    stopped = true; clearTimeout(reconnectTimer); reconnectTimer = null;
    var connected = port; port = null;
    try { connected?.disconnect(); } catch (error) {}
  }, { once: true });
  connect();
})();
