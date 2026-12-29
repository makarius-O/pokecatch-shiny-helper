/* Verified builds for the current encounter model. Earlier pools are incompatible. */
(function (root) {
  'use strict';
  var builds = [
    { id: 'app.a1d85fb417.js', hash: 'a1d85fb417e219a91033558c1585adf8fa86c87c79a43aa329e50549142d033f', build: '94ea9c5723' }
  ];
  var approved = new Map();
  function builtIn(id) { return builds.some(function (entry) { return entry.id === id; }); }
  function approve(record) {
    if (!record || !/^app\.[a-f0-9]{10}\.js$/.test(record.sourceId) ||
        !/^[a-f0-9]{64}$/.test(record.sourceHash) || record.sourceId !== 'app.' + record.sourceHash.slice(0, 10) + '.js' ||
        record.baselineHash !== builds[0].hash || record.algorithm !== 'model-api-v11' ||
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
