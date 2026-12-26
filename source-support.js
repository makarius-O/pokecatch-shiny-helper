/* Verified builds for the current encounter model. Earlier pools are incompatible. */
(function (root) {
  'use strict';
  var builds = [
    { id: 'app.c66a5bfb29.js', hash: 'c66a5bfb2905558a9461b7262ca97c0689b6693031aa5c8d346c11de140b5734', build: 'e2057e16bb' }
  ];
  var approved = new Map();
  function builtIn(id) { return builds.some(function (entry) { return entry.id === id; }); }
  function approve(record) {
    if (!record || !/^app\.[a-f0-9]{10}\.js$/.test(record.sourceId) ||
        !/^[a-f0-9]{64}$/.test(record.sourceHash) || record.sourceId !== 'app.' + record.sourceHash.slice(0, 10) + '.js' ||
        record.baselineHash !== builds[0].hash || record.algorithm !== 'model-api-v6' ||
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
