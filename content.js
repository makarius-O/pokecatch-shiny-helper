/* Isolated-world relay. Game control stays in this document's MAIN bridge. */
(function () {
  'use strict';
  var CHANNEL = 'pclab-shiny-standalone-v1';
  var port = null;
  function post(message) {
    try {
      if (!port) {
        port = chrome.runtime.connect({ name: 'save' });
        port.onDisconnect.addListener(function () { port = null; });
        port.onMessage.addListener(function (reply) {
          if (reply && (reply.kind === 'command' || reply.kind === 'verification')) {
            window.postMessage(Object.assign({}, reply, { channel: CHANNEL }), location.origin);
          }
        });
      }
      port.postMessage(message);
    } catch (error) { port = null; }
  }
  window.addEventListener('message', function (event) {
    if (event.source !== window || event.origin !== location.origin) return;
    var m = event.data;
    if (!m || m.channel !== CHANNEL) return;
    if (m.kind === 'snapshot' || m.kind === 'counter') {
      post(Object.assign({}, m, { type: m.kind }));
    } else if (m.kind === 'result') post(Object.assign({}, m, { type: 'result' }));
  });
  window.postMessage({ channel: CHANNEL, kind: 'hello' }, location.origin);
})();
