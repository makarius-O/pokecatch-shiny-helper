import {SPECIES,EVO,REGIONS,NAMES} from './data.mjs';
const SEEDS=[24348,41597,15337,49222],PREV=EVO.prev||{},FWD=EVO.fwd||{};
const TIER_MIN = { 283: 1, 349: 2, 350: 2, 610: 2, 531: 2, 587: 2, 529: 2, 580: 2, 594: 2, 442: 2, 511: 2, 513: 2, 515: 2, 570: 2, 176: 2 };
function frac(key) {
  let a = 1779033703 ^ (SEEDS[0] << 16 | SEEDS[1]);
  let b = 3144134277 ^ (SEEDS[2] << 16 | SEEDS[3]);
  for (let i = 0; i < key.length; i++) { const c = key.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ a >>> 16, 2246822507) ^ Math.imul(b ^ b >>> 13, 3266489909);
  b = Math.imul(b ^ b >>> 16, 2246822507) ^ Math.imul(a ^ a >>> 13, 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)) / 9007199254740992;
}
const eggRoll = (seed, k, ch = 0) => frac(seed + '|egg|' + k + '|' + ch);
const wildRoll = (seed, n) => frac(seed + '|wild|' + n + '|0');

// 游戏 Hs()：一路退化到最初形态
function baseOf(id) {
  const seen = new Set();
  let x = +id;
  if (!SPECIES[x] && x >= 10000) x = Math.floor(x / 100);   // 形态 id → 本体

  while (PREV[x] != null && SPECIES[PREV[x]] && !seen.has(x)) { seen.add(x); x = PREV[x]; }
  return x;
}
const prevNonBaby = id => { const p = PREV[id]; return (p != null && SPECIES[p] && !SPECIES[p].baby) ? p : null; };

const TIER_CACHE = new Map();
function tierOf(id) {
  id = +id;
  if (TIER_CACHE.has(id)) return TIER_CACHE.get(id);
  const e = SPECIES[id];
  if (!e) return 0;
  let f;
  if (e.unique) f = 4;
  else if (e.leg || e.myth) f = 3;
  else {
    f = e.cr <= 45 ? 2 : e.cr <= 120 ? 1 : 0;
    if (!e.baby) {
      const da = prevNonBaby(id);
      const yt = (FWD[id] || []).some(t => SPECIES[t] && !SPECIES[t].leg && !SPECIES[t].myth);
      let es = 0;
      for (let c = da; c != null; c = prevNonBaby(c)) es++;
      if (da != null) f = Math.max(f, yt ? 1 : (es >= 2 ? 2 : 1));
      if (da != null || !yt) f = Math.max(f, e.total >= 500 ? 2 : e.total >= 450 ? 1 : 0);
      f = Math.max(f, TIER_MIN[id] ?? 0);
      if (da != null) f = Math.max(f, Math.min(2, tierOf(da)));
    }
  }
  TIER_CACHE.set(id, f);
  return f;
}

const nameOf=id=>NAMES[id]||SPECIES[id]?.name||'#'+id;
export {frac,wildRoll,nameOf,tierOf,REGIONS};
