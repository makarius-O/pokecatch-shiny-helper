/* Verified builds for the current encounter model. Earlier pools are incompatible. */
(function (root) {
  'use strict';
  var builds = [
    { id: 'app.3e8639af06.js', hash: '3e8639af06550ec5b03af6c80d4e9af0a927f6b4a508e0dd8b318085b6e6d713', build: '921f27e475' }
  ];
  var approved = new Map();
  function builtIn(id) { return builds.some(function (entry) { return entry.id === id; }); }
  function approve(record) {
    if (!record || !/^app\.[a-f0-9]{10}\.js$/.test(record.sourceId) ||
        !/^[a-f0-9]{64}$/.test(record.sourceHash) || record.sourceId !== 'app.' + record.sourceHash.slice(0, 10) + '.js' ||
        record.baselineHash !== builds[0].hash || record.algorithm !== 'model-api-v3' ||
        !/^[a-f0-9]{64}$/.test(record.canonicalHash)) return false;
    approved.set(record.sourceId, Object.freeze({ id: record.sourceId, hash: record.sourceHash }));
    return true;
  }
  builds.forEach(Object.freeze);
  root.PCLabSourceSupport = Object.freeze({
    builds: Object.freeze(builds), model: builds[0],
    isBuiltIn: builtIn, approve: approve,
    supports: function (id) { return builtIn(id) || approved.has(id); },
    supportsHash: function (hash) { return builds.some(function (entry) { return entry.hash === hash; }) ||
      Array.from(approved.values()).some(function (entry) { return entry.hash === hash; }); }
  });
})(globalThis);
