/* Verified builds sharing the same shiny, pool, evolution and capture model. */
(function (root) {
  'use strict';
  var builds = [
    { id: 'app.221fb9ce33.js', hash: '221fb9ce33bd6e94f736d38e7ee4d98aba1e1831a073b32209854db9a8624b99', build: '53e07250b5' },
    { id: 'app.95e43dca13.js', hash: '95e43dca13fd0cd7099bbf7bfc5fee3d5b0b2364a57b977dadff67fa67ac61f1', build: '2df7d0f5fb' },
    { id: 'app.5718a4349b.js', hash: '5718a4349b4ceb6f57aa773ea5ad700f62535f0b44668933f931273a72c2a52b', build: '5c4243f096' }
  ];
  builds.forEach(Object.freeze);
  root.PCLabSourceSupport = Object.freeze({
    builds: Object.freeze(builds), model: builds[2],
    supports: function (id) { return builds.some(function (entry) { return entry.id === id; }); },
    supportsHash: function (hash) { return builds.some(function (entry) { return entry.hash === hash; }); }
  });
})(globalThis);
