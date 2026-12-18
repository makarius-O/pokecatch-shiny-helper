/* Shared, side-effect-free route checks. No game APIs or state are exposed. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PCLabRouteShared = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (!value || typeof value !== 'object') return value;
    var out = {};
    Object.keys(value).sort().forEach(function (key) { out[key] = canonical(value[key]); });
    return out;
  }
  function effectiveWildN(save) {
    var n = save && save.wildN, battle = save && save.adv && save.adv.battle;
    if (!Number.isSafeInteger(n) || n < 0) return null;
    return battle && battle.kind === 'wild' && Number.isSafeInteger(battle.wk) &&
      battle.wk >= 0 && n === battle.wk + 1 ? battle.wk : n;
  }
  function guard(save, now) {
    save = save || {};
    now = Number.isFinite(now) ? now : Date.now();
    var buffs = Object.keys(save.buffs || {}).sort().map(function (family) {
      var buff = save.buffs[family];
      return buff && Number(buff.until) > now ? [family, buff.key, Number(buff.until), buff.side == null ? null : buff.side] : null;
    }).filter(Boolean);
    return JSON.stringify(canonical({
      trainer: [save.trainer && save.trainer.id, save.trainer && save.trainer.since],
      dex: Object.keys(save.dex || {}).filter(function (id) { return !!save.dex[id]; }).map(Number).sort(function (a, b) { return a - b; }),
      buffs: buffs, link: save.link == null ? null : { from: save.link.from, to: save.link.to, side: save.link.side },
      flags: save.flags == null ? null : save.flags, quests: save.quests == null ? null : save.quests,
      weatherProgress: {
        unlocked: save.adv && save.adv.unlocked != null ? save.adv.unlocked : null,
        badges: save.adv && Array.isArray(save.adv.badges) ? save.adv.badges.slice().sort() : []
      }
    }));
  }
  return { effectiveWildN: effectiveWildN, guard: guard };
});
