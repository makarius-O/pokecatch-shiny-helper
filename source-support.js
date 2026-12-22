/* Verified builds for the current encounter model. Earlier pools are incompatible. */
(function (root) {
  'use strict';
  var builds = [
    { id: 'app.fc0cd17bac.js', hash: 'fc0cd17bacfd5ce2acdfc8567bafb323389ce8750d831a68425dcb721218c344', build: 'dcdf308f28' }
  ];
  var approved = new Map();
  function builtIn(id) { return builds.some(function (entry) { return entry.id === id; }); }
  function approve(record) {
    if (!record || !/^app\.[a-f0-9]{10}\.js$/.test(record.sourceId) ||
        !/^[a-f0-9]{64}$/.test(record.sourceHash) || record.sourceId !== 'app.' + record.sourceHash.slice(0, 10) + '.js' ||
        record.baselineHash !== builds[0].hash || record.algorithm !== 'model-api-v5' ||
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
