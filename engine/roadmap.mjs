import { frac, wildRoll, nameOf, tierOf, REGIONS } from './pclab.mjs';
import { getWildModel } from './wild-model.mjs';

// One isolated official engine supplies encounter weights, levels and evolution
// probabilities. It never runs the live game or advances the imported save.
const WILD_MODEL = getWildModel();
let RUNTIME_SAVE = null;
let RUNTIME_NOW = Date.now();
let RUNTIME_SIGNATURE = '';

import { MAP, SPECIES, EVO } from './data.mjs';
export const MAPDATA = MAP;
const RUNTIME_CHAPTER_INDEXES = [...MAP.chaptersIdx];
for (let i = 0; i < WILD_MODEL.ST.CHAPTERS.length; i++) {
  const c = WILD_MODEL.ST.CHAPTERS[i];
  if ((c.steps || []).some(s => s.kind === 'route' && s.wild > 0) && !RUNTIME_CHAPTER_INDEXES.includes(i)) RUNTIME_CHAPTER_INDEXES.push(i);
}

const gameChapterOf = mapIdx => RUNTIME_CHAPTER_INDEXES[Number(mapIdx)];
const jsonClone = value => JSON.parse(JSON.stringify(value));

/** Load a read-only snapshot before synchronous route calculations. */
export function setRuntimeSave(save, now = Date.now()) {
  RUNTIME_NOW = Number(now);
  RUNTIME_SAVE = jsonClone(save || {});
  WILD_MODEL.setSave(RUNTIME_SAVE, RUNTIME_NOW);
  // Rebuild on time/context changes, but keep array identities used by server.
  const activeBuffs = Object.fromEntries(Object.entries(RUNTIME_SAVE.buffs || {}).map(([key, value]) =>
    [key, { ...value, active: Number(value?.until) > RUNTIME_NOW }]));
  const sig = JSON.stringify([RUNTIME_SAVE.trainer, RUNTIME_SAVE.dex, activeBuffs,
    RUNTIME_SAVE.adv?.gifts, RUNTIME_SAVE.adv?.chapter, RUNTIME_SAVE.adv?.badges,
    RUNTIME_SAVE.adv?.unlocked, RUNTIME_SAVE.link, Math.floor(RUNTIME_NOW / 60000)]);
  if (sig !== RUNTIME_SIGNATURE) {
    RUNTIME_SIGNATURE = sig;
    const chapters = buildChapters(currentPhase(new Date(RUNTIME_NOW)));
    for (let phase = 0; phase < 3; phase++) CHAPTERS_BY_PHASE[phase].splice(0, CHAPTERS_BY_PHASE[phase].length, ...chapters);
  }
  return { signature: RUNTIME_SIGNATURE, source: 'official-runtime', now: RUNTIME_NOW };
}

const finCache = new Map();
// 段名消歧：mapdata.stepZh 有 16 处重名（Route 3 与 Route 3 (est) 都译成「3号道路」），
// 且有译文本身错的（Grotte Taupiqueur 被译成「11号道路」）。
// 这里不篡改数据，只保证「同名不同地」在界面上能分开。
const ZH_TAIL = { est: '东', ouest: '西', nord: '北', sud: '南', centre: '中央' };
const ZH_PLACE = {
  // 方位重名：同名不同段，补方位区分
  'Route 3 (est)': '3号道路（东）', 'Route 3': '3号道路',
  'Route 4 (nord)': '4号道路（北）', 'Route 4': '4号道路',
  'Route 6 (nord)': '6号道路（北）', 'Route 6': '6号道路',
  'Route 9 (est)': '9号道路（东）', 'Route 9': '9号道路',
  'Route 7 (nord)': '7号道路（北）', 'Route 7': '7号道路',
  'Route 205 (sud)': '205号道路（南）', 'Route 205 (est)': '205号道路（东）',
  'Route 212 (sud)': '212号道路（南）', 'Route 212 (nord)': '212号道路（北）',
  "Forêt d'Empoigne": '矢车森林', "Forêt d'Empoigne (est)": '矢车森林（东）',
  // 译文本身错的：这些区域根本不是"号道路"
  'Grotte Taupiqueur': '地鼠洞窟',
  'Puits Ramoloss': '呆呆兽之井',
  'Tunnel du Ruinemaniac': '遗迹迷隧道',
  'Grand Marais': '大湿地',
  'Jardin Trophée': '奖杯花园',
  'Grotte Cyclopéenne': '地底洞窟',
  'Mont Couronné (Route 211)': '天冠山（211号道路）',
  'Mont Couronné (Route 216)': '天冠山（216号道路）',
  'Route 216': '216号道路',
  'Route 211': '211号道路',
  'Route 214': '214号道路', 'Route 213': '213号道路',
  'Route 16': '16号道路', 'Route 33': '33号道路', 'Route 11': '11号道路',
  'Routes 7-8': '7-8号道路',
  'Repaire Rocket': '火箭队基地',
};
const CHECK_PHASE = null;

export function finalOf(id) {
  if (finCache.has(id)) return finCache.get(id);
  // 形态 id（47905 等）不在 SPECIES/EVOLUTIONS 里，先归一成本体再走进化链
  if (!SPECIES[+id] && +id >= 10000) { const f0 = finalOf(Math.floor(+id / 100)); finCache.set(id, f0); return f0; }

  const f = (EVO.fwd && EVO.fwd[id]) || [];
  let best = id;
  for (const e of f) {
    const t = finalOf(e.to ?? e);
    if ((SPECIES[t]?.total || 0) > (SPECIES[best]?.total || 0)) best = t;
  }
  finCache.set(id, best);
  return best;
}
export const bstOf = id => SPECIES[finalOf(id)]?.total || 0;

// 段名：优先人工消歧表，其次 mapdata.stepZh，最后原名
export function stepZhOf(raw) {
  if (!raw) return null;
  if (ZH_PLACE[raw]) return ZH_PLACE[raw];
  return (MAP && MAP.stepZh && MAP.stepZh[raw]) || null;
}

const baseCache = new Map();
export function baseOf(id) {
  if (baseCache.has(id)) return baseCache.get(id);
  let cur = id, guard = 0;
  while (EVO.prev && EVO.prev[cur] && guard++ < 6) {
    const nxt = EVO.prev[cur];
    if (SPECIES[nxt]?.baby) break;
    cur = nxt;
  }
  baseCache.set(id, cur);
  return cur;
}

// 室内区域：时段不影响权重（游戏里 P() 对室内直接返回原权重）
const TOWNS = new Set(MAP.towns || []);
const TOWN_EVENT = MAP.townEvent || { minMs: 120000, pickedMs: 600000 };
const INDOOR_RE = /cave|tunnel|tower|mansion|silph|power-plant|well|ruins|ice-path|whirl|mortar|falls|dragons-den|seafoam|mt-moon|victory-road|underground|dojo|rocket-hq|house|lab|department|game-corner|pokemon-center/;
const TIME_W = MAP.timeWeights || {};

const PHASE_NAME = ['清晨', '白天', '夜晚'];
const PHASE_KEY = ['morning', 'day', 'night'];
const HAB = MAP.habitats || {};

/** 栖息表合并：base + 匹配的时段/天气/季节变体（游戏的 We()） */
export function habitatWeights(nodeKey, phase, weather, season) {
  const h = HAB[nodeKey];
  if (!h || !h.base) return null;
  const out = { ...h.base };
  const apply = new Set();
  if (PHASE_KEY[phase]) apply.add(PHASE_KEY[phase]);
  if (PHASE_KEY[phase] === 'morning') apply.add('day');
  if (weather) apply.add(weather);
  if (season) apply.add(season);
  for (const [k, pool] of Object.entries(h)) {
    if (k === 'base' || !apply.has(k)) continue;
    for (const [id, v] of Object.entries(pool)) {
      if (v === 0) out[id] = 0;
      else out[id] = v;
    }
  }
  const list = Object.entries(out).filter(([, v]) => v > 0).map(([k, v]) => ({ id: +k, w: +v }));
  if (!list.length) return null;
  list.sort((a, b) => a.id - b.id);   // 游戏用 Object.entries（数字键升序），不是权重序
  return { pool: list, tot: list.reduce((a, b) => a + b.w, 0) };
}

// ============================================================================
// 当前节点精确池：直接移植游戏 bundle 的 Ke() / N() / na()
//   出处：2026-12-03 抓取的游戏 app.js：
//     996003  const Ke=i=>i?.habitat?i.habitat:i?.areas?.length?`${i.name}|${i.areas.join("+")}`…
//     997575  const f=(i,y)=>i===y||y?.startsWith(i+"|"), O={412:{cave:41201,mountain:41201,town:41202}};
//             function N(i){ …a.HABITATS[Ke(i)] 并入 DAILY_SPOTS / ZONE_EXTRAS… }
//     998285  function na(i,y,ae,Pe=null){ …base + 生效的时段/天气/季节变体 → 升序池… }
//     1001320 Aa=(i,y)=>{const ae=N(i);if(ae){const xe=na(ae,i,y).filter(La=>La.w>0);if(xe.length)return xe}
//                      if(i.special&&i.pool){…} if(de(i))return X(de(i),i,y) …
//                      const Pe=Te(i.areas,y,i.lv); return Pe.length?X(Pe,i,y):$a(y)}
//
// 关键：HABITATS 命中时**不乘** weatherMult、**不跑**条件野遇 X()（那是 ENCOUNTERS
// 回退路径的补偿），天气/时段只通过栖息表自己的 rain/storm/morning… 变体生效。
// 池子顺序 = Object.entries 的整数键序 = id 升序（游戏 _e() 就是按这个顺序累加）。
// ============================================================================

const DAILY = Array.isArray(MAP.dailySpots) ? MAP.dailySpots : [];
const ZEX = MAP.zoneExtras || {};
// mapdata 只抽了 zones；rare/gap/from/babies/honey 是每日轮换的元数据，按 bundle 原值补齐
// （extract-mapdata.mjs 不在本次改动范围，出处 app.js:653139 DAILY_SPOTS）
const DAILY_META = [
  null,
  null,
  { babies: true, honey: true, rare: [['Square Paisible'], ['Route 206', 'Route 211']], gap: [7, 14], from: '2026-11-02' },
];
const SEASON_CHOICES = ['spring', 'summer', 'autumn', 'winter'];
const MAX_LV = 100;
const WILD_EVOLVED_LEVELS = 2;      // 游戏 s.WILD_EVOLVED_LEVELS
const BURMY_FORM = { 412: { cave: 41201, mountain: 41201, town: 41202 } };   // 游戏 O
const PARIS_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });

/** 游戏 Ke()：节点 → 栖息表键。habitat 字段优先（传奇地带/缩放 areas 的节点靠它） */
export function habitatKeyOf(node) {
  if (!node) return null;
  if (node.habitat) return node.habitat;
  if (Array.isArray(node.areas) && node.areas.length) return node.name + '|' + node.areas.join('+');
  if (Array.isArray(node.species) && node.species.length) return node.name + '|species';
  return null;
}

// 游戏 DAYTIME.indoorArea 正则（bundle 678xxx）。注意和旧 INDOOR_RE 的差别：
// 游戏只认 ruins-of-alph-interior、还有 -b?\d+f\b 和 mt-silver-(?!outside)
const INDOOR_AREA_RE = /cave|tunnel|tower|mansion|silph|power-plant|well|ruins-of-alph-interior|ice-path|whirl|mortar|falls|dragons-den|seafoam|mt-moon|victory-road|-b?\d+f\b|underground|dojo|rocket-hq|house|lab|department|game-corner|pokemon-center|mt-silver-(?!outside)/;
const INDOOR_BG_RE = /^(cave|gym|pokecenter)/;

/** 游戏 DAYTIME.indoorNode()：显式 indoor → 场景 → bg/areas（场景表没抽，按 bg/areas 近似） */
export function indoorNodeOf(node) {
  if (!node) return false;
  if (node.type === 'heal' || node.kind === 'heal' || node.bg === 'pokecenter') return true;
  if (typeof node.indoor === 'boolean') return node.indoor;
  if (node.type === 'gift' || node.kind === 'gift' || INDOOR_BG_RE.test(node.bg || '')) return true;
  const areas = Array.isArray(node.areas) ? node.areas : [];
  return areas.length > 0 && areas.every(a => INDOOR_AREA_RE.test(a));
}

/** 游戏每日轮换用的「天」：Europe/Paris 日期（app.js 里的 Intl.DateTimeFormat） */
export function dayNumAt(ms = Date.now()) {
  const p = {};
  for (const x of PARIS_FMT.formatToParts(new Date(ms))) p[x.type] = x.value;
  return Date.UTC(+p.year, +p.month - 1, +p.day) / 86400000;
}

/** 游戏 j()：一次整数混淆 → [0,1) */
function rotHash(i) {
  i = Math.imul(i ^ i >>> 16, 2146121005);
  i = Math.imul(i ^ i >>> 15, 2221713035);
  return ((i ^ i >>> 16) >>> 0) / 4294967296;
}

/** 游戏 fa()/R()：今天这个每日点落在哪个 zone（rare 轮换按天确定性推进） */
function zoneOfDay(idx, day) {
  const spot = DAILY[idx];
  if (!spot) return null;
  const zones = spot.zones || [];
  if (!zones.length) return null;
  const meta = DAILY_META[idx] || null;
  const plain = () => zones[((Math.imul(day, 2654435761) >>> 0) % zones.length)];
  if (!meta || !meta.rare) return plain();
  const from = Math.floor(Date.parse(meta.from) / 86400000);
  if (!(day >= from)) return plain();
  const [gapLo, gapHi] = meta.gap;
  const common = zones.filter(z => !meta.rare.some(r => r.includes(z)));
  const at = meta.rare.map(() => 0);
  const next = meta.rare.map((_, i) => from + 2 + i * 3);
  const days = [];
  let round = [], seen = 0;
  while (days.length <= day - from) {
    const atDay = from + days.length;
    const ri = next.indexOf(atDay);
    if (ri >= 0) {
      const list = meta.rare[ri];
      const n = at[ri]++;
      days.push(list[n % list.length]);
      let v = atDay + gapLo + Math.floor(rotHash(ri * 7919 + n * 104729 + 1) * (gapHi - gapLo + 1));
      if (next.includes(v)) v += (v - atDay < gapHi ? 1 : -1);
      next[ri] = v;
    } else {
      if (!round.length) {
        const z = Math.floor(seen / Math.max(1, common.length));
        const arr = common.slice();
        for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rotHash(z * 31337 + i * 7 + 2) * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
        if (arr.length > 1 && arr[0] === days[days.length - 1]) [arr[0], arr[1]] = [arr[1], arr[0]];
        round = arr;
      }
      seen++;
      days.push(round.shift());
    }
  }
  return days[day - from];
}

/** 游戏 N()：栖息表 + 当天每日点 + 区域追加，合并进 base（返回 {…hab, base, allow}） */
export function habitatEntryOf(node, day = dayNumAt()) {
  const key = habitatKeyOf(node);
  const hab = key ? HAB[key] : null;
  if (!hab || !hab.base) return null;
  const hit = z => !!z && (z === key || key.startsWith(z + '|'));
  const extras = [];
  for (let i = 0; i < DAILY.length; i++) if (hit(zoneOfDay(i, day))) extras.push(DAILY[i]);
  for (const [z, ex] of Object.entries(ZEX)) if (hit(z)) extras.push(ex);
  if (!extras.length) return hab;
  const base = { ...hab.base };
  const baseSum = Object.values(hab.base).reduce((a, b) => a + (+b || 0), 0);
  const allow = [];
  for (const ex of extras) {
    const poolsrc = ex.pool || (ex.id != null ? { [ex.id]: 1 } : {});
    const psum = Object.values(poolsrc).reduce((a, b) => a + (+b || 0), 0) || 1;
    const inc = baseSum * (+ex.share || 0) / (1 - (+ex.share || 0));
    for (const [idS, w] of Object.entries(poolsrc)) {
      const form = BURMY_FORM[idS] && BURMY_FORM[idS][node.bg];
      const id = form ? String(form) : idS;
      base[id] = Math.round(((base[id] || 0) + inc * (+w || 0) / psum) * 100) / 100;
      if (ex.babies) allow.push(+id);
    }
  }
  return { ...hab, base, allow };
}

/** 进化深度：游戏 Pt()（一直退到不是幼体） */
function evoDepth(id) {
  let n = 0, x = +id, guard = 0;
  while (EVO.prev && EVO.prev[x] != null && !(SPECIES[EVO.prev[x]] || {}).baby && guard++ < 8) { x = EVO.prev[x]; n++; }
  return n;
}

const regionMaxOf = (chIdx) => {
  const ch = MAP.chapters[chIdx];
  const rg = ch && REGIONS && REGIONS[ch.reg];
  return (rg && Array.isArray(rg.dex) ? rg.dex[1] : null) || 151;
};

/** 游戏 Te() 的等级部分：这一段 areas 里各 id 的等级区间（band 有时整段覆盖） */
function areaLevels(areas, band) {
  const out = [];
  for (const a of areas || []) for (const e of (MAP.areas[a] || [])) {
    const [id, , lo, hi] = e;
    if (lo >= 100) continue;
    if (band) out.push({ id, min: band[0], max: band[1] });
    else out.push({ id, min: lo, max: (hi == null ? lo : hi) });
  }
  return out;
}

/**
 * 游戏 na()：栖息表 → 当前生效的池子（id 升序、已过滤 dex/传说/幼体）
 * @param node 存档里的节点（name/areas/bg/habitat/lv/dex）
 * @param chIdx mapdata 章节下标
 * @param opts {phase, weather, season, day, slot, now}
 */
export function habitatPoolFor(node, chIdx, opts = {}) {
  if (!habitatEntryOf(node, opts.day ?? dayNumAt(opts.now ?? RUNTIME_NOW))) return null;
  return poolForNode(node, chIdx, opts);
}

/** 游戏 _e()：rv×总重 落在哪一段就是谁（数组顺序即游戏累加顺序） */
export function pickByWeight(pool, rv) {
  const tot = pool.reduce((a, b) => a + b.w, 0);
  let x = rv * tot;
  for (const e of pool) { x -= e.w; if (x <= 0) return e; }
  return pool[0];
}

/** 游戏 Te()：ENCOUNTERS 回退池（含方法权重、时段权重、稀有追加、基种回填） */
function encounterPoolOf(areas, chIdx, band, phase) {
  const indoor = (areas || []).length > 0 && areas.every(a => INDOOR_AREA_RE.test(a));
  const w = {}, lvMin = {}, lvMax = {};
  for (const a of areas || []) for (const e of (MAP.areas[a] || [])) {
    const [id, ww, lo, hi, method] = e;
    if (lo >= 100) continue;
    let wAdj = ww;
    if (method) {
      const walk = /walk/.test(method);
      if (/rod/.test(method) && !walk && !/surf/.test(method)) wAdj *= 0.15;
      else if (/surf/.test(method) && !walk) wAdj *= 0.5;
      else if (/headbutt|rock-smash/.test(method) && !walk) wAdj *= 0.25;
    }
    const tw = TIME_W[id];
    w[id] = (w[id] || 0) + (indoor || !tw ? wAdj : wAdj * tw[phase]);
    const lmin = band ? band[0] : lo, lmax = band ? band[1] : (hi == null ? lo : hi);
    lvMin[id] = lvMin[id] == null ? lmin : Math.min(lvMin[id], lmin);
    lvMax[id] = lvMax[id] == null ? lmax : Math.max(lvMax[id], lmax);
  }
  let pool = Object.entries(w).map(([k, v]) => ({ id: +k, w: +v, min: lvMin[k], max: lvMax[k] })).filter(x => x.w > 0);
  if (!pool.length) return null;
  const tot = pool.reduce((a, b) => a + b.w, 0);
  for (const a of areas || []) for (const rr of (MAP.rare[a] || [])) {
    const share = rr.final ?? rr.share ?? MAP.rareShare;
    pool.push({ id: rr.id, w: tot * share, rare: true, min: band ? band[0] : 2, max: band ? band[1] : 5 });
  }
  // 基种回填（游戏 re()）：基础形态不在池里 → 本项减半并追加基础形态
  const seen = new Set(pool.map(x => x.id));
  const extra = [];
  for (const it of pool) {
    if (it.rare) continue;
    const b = baseOf(it.id);
    if (b === it.id || seen.has(b)) continue;
    seen.add(b);
    it.w /= 2;
    extra.push({ id: b, w: it.w, backfill: true, min: it.min, max: it.max });
  }
  return { pool: pool.concat(extra), tot: pool.concat(extra).reduce((a, b) => a + b.w, 0) };
}

/**
 * 游戏 Aa()：节点 → 池子（HABITATS 优先；没有才走 ENCOUNTERS / 节点自带池 / 整章）
 * 返回 {pool, tot, source, …}；source 说明这份池子是哪条路来的
 */
export function poolForNode(node, chIdx, opts = {}) {
  const gameChIdx = opts.gameChIdx ?? node.ch ?? gameChapterOf(chIdx);
  if (!Number.isInteger(Number(gameChIdx))) return null;
  const pool = officialPool({ ...node, ch: Number(gameChIdx) }, Number(gameChIdx));
  if (!pool.length) return null;
  return { pool, tot: pool.reduce((a, e) => a + e.w, 0), source: 'official-runtime',
    key: habitatKeyOf(node), indoor: !!WILD_MODEL.ns.DAYTIME?.indoorNode(node),
    phase: WILD_MODEL.ns.DAYTIME?.indexAt(new Date(RUNTIME_NOW)) ?? currentPhase(new Date(RUNTIME_NOW)),
    weather: WILD_MODEL.ns.WEATHER?.current({ ...node, ch: Number(gameChIdx) }) ?? null,
    season: WILD_MODEL.ns.DAYTIME?.season(new Date(RUNTIME_NOW))?.key ?? null,
  };
}

export function eligibleWildNodes(save, opts = {}) {
  const adv = (save && save.adv) || {};
  const nodes = Array.isArray(adv.nodes) ? adv.nodes : [];
  const cur = Math.max(0, Number(adv.node) || 0);
  const from = opts.from != null ? opts.from : (adv.battle ? cur + 1 : cur);
  const wildN = Number(save && save.wildN);
  const base = Number.isFinite(wildN) ? wildN : 0;
  // v0.6.01 审计修正（2026-12-08）：
  //   游戏 @1211452  const Pt = Ba || i.event || i.zone ? null : nextWild()
  //   → 只有「漫游兽(在场) / 整趟事件跑图 / 传说地带」不消耗编号；way、nd.event 都**照常消耗**。
  //   旧实现排掉了 way / nd.event（错），没排 roamer（也错）。
  if (adv.event || adv.zone) return [];      // 整趟事件 / 传说地带：本趟一个编号都不吃
  const out = [];
  for (let i = from; i < nodes.length; i++) {
    const nd = nodes[i];
    if (!nd || nd.type !== 'wild') continue;
    if (nd.roamer) continue;
    if (nd.megaRaid) continue;   /* mega 团战节点不吃 nextWild()，跳过后面的编号才对 */                 // 漫游兽分支：游戏不掷闪也不消耗
    out.push({ idx: i, node: nd, offset: out.length, wk: base + out.length });
  }
  return out;
}

/** 存档里的传奇地带（adv.zone）——这一段野遇走 Math.random，不可预测 */
export function zoneInfoOf(save) {
  const z = save && save.adv && save.adv.zone;
  if (!z || (!z.id && !z.foe)) return null;
  return { id: z.foe ?? z.id, zone: z.id ?? null, level: z.level ?? null, back: z.back ?? null };
}

/**
 * 某一个节点 + 某一个遇敌序号 → 会出什么（游戏野遇分支的完整复算）
 * @param save 存档
 * @param opts {now, node, chIdx, wk, phase, weather, season, slot, ctx, seed}
 */
/** v0.6.01 SPECIALS.noShiny：这些 id 任何路径都不会闪（bundle @708077，目前只有 90225） */
export const NO_SHINY_IDS = new Set([90225]);

export function currentNodePredict(save, opts = {}) {
  const now = opts.now ?? RUNTIME_NOW ?? Date.now();
  setRuntimeSave(save, now);
  const adv = save?.adv || {};
  const zone = zoneInfoOf(save);
  if ((adv.zone || adv.event) && !opts.node) return { ok: false, certain: false, certainty: 'random-path',
    reason: adv.zone ? 'legendary-zone' : 'event-run', zone, id: null, forms: [], poolTop: [] };
  const list = eligibleWildNodes(save);
  const hit = opts.node ? null : list[0];
  const node = opts.node || hit?.node;
  if (!node) return { ok: false, certain: false, certainty: 'unknown', reason: 'node-table-empty', forms: [] };
  const gameChIdx = opts.gameChIdx ?? (opts.chIdx != null ? gameChapterOf(opts.chIdx) : Number(node.ch ?? adv.chapter));
  if (!Number.isInteger(gameChIdx)) return { ok: false, certain: false, certainty: 'unknown', reason: 'no-chapter', forms: [] };
  const wk = Number(opts.wk ?? hit?.wk ?? save.wildN);
  const prediction = officialPrediction(opts.seed, node, gameChIdx, wk);
  const pool = officialPool(node, gameChIdx), total = pool.reduce((a, e) => a + e.w, 0);
  const randomPath = !!(node.event || node.roamer || node.phenom || node.way || node.megaRaid);
  const certain = prediction.certain === true && !randomPath;
  return { ...prediction, ok: !!prediction.ok && !randomPath, wk, zone,
    id: randomPath ? null : prediction.id,
    species: randomPath ? null : nameOf(prediction.id), finName: randomPath ? null : nameOf(prediction.fin),
    forms: randomPath ? [] : (prediction.forms || []),
    gameChIdx, chIdx: RUNTIME_CHAPTER_INDEXES.indexOf(gameChIdx),
    node: { name: node.name, type: node.type, ch: gameChIdx, habitat: habitatKeyOf(node), areas: node.areas || null, way: !!node.way },
    table: hit ? { idx: hit.idx, offset: 0, left: list.length } : null,
    poolTop: pool.slice().sort((a, b) => b.w - a.w).slice(0, 8).map(e => ({ id: e.id, name: nameOf(e.id), pct: total ? Math.round(e.w / total * 1000) / 10 : 0 })),
    poolSize: pool.length, source: 'official-runtime',
    certain, certainty: randomPath ? 'random-path' : certain ? 'game-node' : 'random-form',
    reason: randomPath ? 'event-roamer-phenomenon-or-special-path' : prediction.reason || null,
    weather: WILD_MODEL.ns.WEATHER?.current(node) ?? null,
  };
}

/** 目标遇敌序号 wk 落在本趟节点表里 → 用那个节点算；超出表 → null */
export function predictAtWk(save, wk, opts = {}) {
  const list = eligibleWildNodes(save);
  const wildN = Number(save && save.wildN);
  if (!Number.isFinite(wildN)) return null;
  const off = Number(wk) - wildN;
  if (!(off >= 0 && off < list.length)) return null;
  const hit = list[off];
  return currentNodePredict(save, { ...opts, node: hit.node, wk: Number(wk), chIdx: opts.chIdx != null ? opts.chIdx : RUNTIME_CHAPTER_INDEXES.indexOf(Number(hit.node.ch)) });
}

/** 按时段构建全部章节（池子权重随早/昼/夜变化，排序也会变） */
// 树果加成：游戏 ia() —— 每条池子权重 × Σ(进化形态权重 × ua(形态))，
// ua(id) = (稀有档 ? rareMult : 1) × (已捕获 ? 1 : dexMult)
const TIER_RARE = 2;
function buffMultOf(id, ctx) {
  if (!ctx) return 1;
  const rare = tierOf(id) === TIER_RARE ? (ctx.rareMult || 1) : 1;
  const dex = ctx.caught && ctx.caught.has(Number(id)) ? 1 : (ctx.dexMult || 1);
  return rare * dex;
}
function templateNode(step, gameChIdx, routeIndex, routeCount) {
  const node = { name: step.name, type: 'wild', ch: gameChIdx };
  for (const key of ['bg', 'fallback', 'scene', 'indoor', 'climate', 'habitat', 'loot', 'areas', 'species'])
    if (step[key] !== undefined) node[key] = jsonClone(step[key]);
  const band = step.lv || WILD_MODEL.ST.routeBand(gameChIdx, routeIndex, routeCount);
  if (band) node.lv = [...band];
  if (step.pool && !step.wild) node.pool = jsonClone(step.pool);
  if (step.tides || step.tide) node.tides = true;
  if (step.veil && !(RUNTIME_SAVE?.adv?.gifts || {})[step.veil.after]) {
    node.veil = step.veil.types || [];
    if (step.veil.ids) node.veilIds = step.veil.ids;
  }
  return node;
}

function officialPool(node, gameChIdx) {
  if (!RUNTIME_SAVE) return [];
  return WILD_MODEL.pool(node, gameChIdx).filter(e => e.w > 0).map(e => ({
    ...e, lv: e.min, lvMax: e.max,
  }));
}

function officialPrediction(seed, node, gameChIdx, wk, cachedPool = null) {
  if (!RUNTIME_SAVE) return { ok: false, reason: 'runtime-save-required', certain: false, forms: [] };
  const pred = WILD_MODEL.predict({ wk, chapterIdx: gameChIdx, node, seed, ...(cachedPool ? { pool: cachedPool } : {}) });
  if (!pred || pred.ok === false || pred.pickId == null) return { ...pred, ok: false, certain: false, forms: pred?.forms || [] };
  const pool = pred.pool || cachedPool || officialPool(node, gameChIdx);
  const tot = pred.total ?? pool.reduce((a, e) => a + e.w, 0);
  const picked = pred.selected || pool.find(e => e.id === pred.pickId);
  const forms = pred.forms || WILD_MODEL.forms(pred.pickId, pred.lv, gameChIdx, node);
  const fin = forms.reduce((best, e) => (SPECIES[e.id]?.total || 0) > (SPECIES[best]?.total || 0) ? e.id : best, forms[0]?.id ?? pred.pickId);
  const weather = WILD_MODEL.ns.WEATHER?.current(node) ?? null;
  return { ...pred, ok: true, id: pred.pickId, pickId: pred.pickId, forms,
    fin, bst: SPECIES[fin]?.total || 0, weather, lvMin: picked?.min ?? null,
    lvMax: picked?.max ?? null, share: picked && tot > 0 ? picked.w / tot : null,
    source: 'official-runtime', canShiny: forms.some(f => !NO_SHINY_IDS.has(f.id)),
    certain: pred.certain === true && forms.length === 1 && forms[0].p === 1,
  };
}

function buildOneChapter(gameChIdx, idx, phase) {
  const phaseKey = WILD_MODEL.ns.DAYTIME?.phase()?.key || PHASE_KEY[phase];
    const c = WILD_MODEL.ST.CHAPTERS[gameChIdx];
    const raw = MAP.chapters[MAP.chaptersIdx.indexOf(gameChIdx)] || {};
    const routes = (c.steps || []).filter(st => st.kind === 'route');
    const reg = WILD_MODEL.ST.regionOf(gameChIdx)?.key || c.reg || 'kanto';
    let cum = 0;
    const steps = [];
    for (let r = 0; r < routes.length; r++) {
      const st = routes[r];
      if (!(st.wild > 0)) continue;
      if ((st.night || st.day) && ((phaseKey === 'night') !== !!st.night)) continue;
      if (st.tide && ((st.tide === 'low') !== WILD_MODEL.ST.lowTide())) continue;
      const node = templateNode(st, gameChIdx, r, routes.length);
      const pool = officialPool(node, gameChIdx);
      const tot = pool.reduce((a, e) => a + e.w, 0);
      steps.push({ ...node, routeIndex: r, name: st.name, zh: stepZhOf(st.name), wild: Number(st.wild),
        node, pool, tot, start: cum, lvBand: node.lv || null,
        fromHabitat: !!MAP.habitats?.[habitatKeyOf(node)],
        source: 'official-runtime', conditional: !!(st.tide || st.tides || st.night || st.day),
        certain: false, certainty: 'template-estimate',
      });
      cum += Number(st.wild);
    }
    const badge = raw.badge || (c.name || '').replace(/^Badge\s*/, '').trim();
    const hasTown = (c.steps || []).some(st => WILD_MODEL.ST.TOWNS?.includes?.(st.name) || TOWNS.has(st.name));
    return { idx, gameChIdx, name: c.name, reg, badge, hasTown,
      chNo: WILD_MODEL.ST.chaptersOf(reg).indexOf(gameChIdx) + 1,
      badgeZh: MAP.badgeZh[badge] || null, zhName: MAP.chapterZh[c.name] || raw.zhName || null,
      steps, T: cum, source: 'official-runtime', certain: false, certainty: 'template-estimate',
    };
}

function buildChapters(phase) {
  return RUNTIME_CHAPTER_INDEXES.map((gameChIdx, idx) => buildOneChapter(gameChIdx, idx, phase));
}

export const CHAPTERS_BY_PHASE = [buildChapters(0), buildChapters(1), buildChapters(2)];

// 树果状态一变就重建（dex 果 ×3、rare 果 ×2 会改整池权重）
let BUFF_SIG = '';
let BUFF_CTX = null;              // 最近一次 setBuffContext 的快照：当前节点预测也要用同一份
export const buffContext = () => BUFF_CTX;
export function setBuffContext(ctx) {
  // Compatibility only: authoritative buffs/caughtHere are read by the official
  // engine from setRuntimeSave(), never from a second handwritten weighting rule.
  BUFF_CTX = ctx;
}

export const CHAPTERS = CHAPTERS_BY_PHASE[1];   // 兼容：默认按白天

const pick = (step, r) => {
  if (!step.pool || !step.pool.length) return null;   // 定点段无随机池
  let x = r * step.tot;
  for (const e of step.pool) { x -= e.w; if (x <= 0) return e.id; }
  return step.pool[0].id;
};

/** One ordinary template pass; random inserts can change this window. */
export function entryWindow(step, n, wildN, gap = 3) {
  const entryFrom = n - step.start - step.wild + 1;
  const entryUntil = n - step.start;
  let enterAt = Math.max(entryFrom, wildN + gap);
  if (enterAt > entryUntil) enterAt = Math.max(entryFrom, wildN);
  return { entryFrom, entryUntil, enterAt, unreachable: enterAt > entryUntil };
}

export function bestInChapter(ch, n, n0, rv) {
  let best = null;
  for (const step of ch.steps) {
    if (!step.pool?.length) continue;
    const sp = speciesInStep(null, step, ch.idx, n);
    if (!sp.id || sp.canShiny === false) continue;
    const window = entryWindow(step, n, n0);
    const candidate = { ...sp, ...window, step: step.zh || step.name,
      k: n0 - window.enterAt, id: sp.id, fin: sp.fin, bst: sp.bst };
    if (!best || (!candidate.unreachable && best.unreachable) ||
      (candidate.unreachable === best.unreachable && candidate.bst > best.bst)) best = candidate;
  }
  return best;
}

function effectiveDen(ch, shinyMult, rateOf) {
  const official = RUNTIME_SAVE && WILD_MODEL.shinyAt ? WILD_MODEL.shinyAt(0, ch.gameChIdx) : null;
  const currentMult = Number(WILD_MODEL.G.buffMult('shiny')) || 1;
  // Equal to the live multiplier means a live forecast; evaluate the target
  // region/link side. A different value is an explicitly requested fruit preview.
  const multiplier = shinyMult == null || Number(shinyMult) === currentMult
    ? (official?.multiplier || currentMult) : Number(shinyMult) || 1;
  const baseDen = official?.baseRate > 0 ? 1 / official.baseRate : Number(rateOf?.(ch.reg)) || 2048;
  return Math.max(2, baseDen / multiplier);
}

export function buildRoadmap({ seed, wildN, count = 3, scanLimit = 400000, rateOf, shinyMult = 1, phase = 1 }) {
  const chs = CHAPTERS_BY_PHASE[phase] || CHAPTERS_BY_PHASE[1];
  const chapterDens = new Map(chs.map(ch => [ch.gameChIdx, effectiveDen(ch, shinyMult, rateOf)]));
  const denFor = ch => chapterDens.get(ch.gameChIdx);
  const dens = [...new Set(chs.map(denFor))];
  const sets = new Map(dens.map(d => [d, []]));
  // Only scan enough distinct shiny indices for the requested preview.
  for (let n = wildN; n < wildN + scanLimit && [...sets.values()].some(a => a.length < count); n++) {
    const roll = frac(`${seed}|wild|${n}|0`);
    for (const den of dens) if (sets.get(den).length < count && roll < 1 / den) sets.get(den).push(n);
  }
  const out = [];
  for (const n of [...new Set([...sets.values()].flat())].sort((a, b) => a - b)) {
    let best = null;
    for (const ch of chs) {
      const den = denFor(ch);
      if (!sets.get(den).includes(n)) continue;
      const sp = bestInChapter(ch, n, wildN);
      if (!sp) continue;
      const row = { ...sp, n, off: n - wildN, den, reg: ch.reg,
        chapter: ch.zhName || ch.badgeZh || ch.name, chIdx: ch.idx, gameChIdx: ch.gameChIdx,
        certain: false, certainty: 'template-estimate', source: 'official-runtime' };
      if (!best || (row.bst || 0) > (best.bst || 0)) best = row;
    }
    if (best) out.push(best);
    if (out.length >= count) break;
  }
  return out;
}

/** Alternative locations for one shiny index. All future entry windows are estimates. */
export function optionsFor({ seed, n, wildN, phase = 1, slot = currentSlot(), rateOf = null, shinyMult = 1 }) {
  const chs = CHAPTERS_BY_PHASE[phase] || CHAPTERS_BY_PHASE[1];
  const roll = frac(`${seed}|wild|${n}|0`);
  const actual = RUNTIME_SAVE ? eligibleWildNodes(RUNTIME_SAVE).find(e => e.wk === n) : null;
  const out = [];
  for (const ch of chs) for (const st of ch.steps) {
    if (!st.pool?.length) continue;
    let sp = speciesInStep(seed, st, ch.idx, n, slot);
    if (!sp.id) continue;
    const window = entryWindow(st, n, wildN);
    const den = effectiveDen(ch, shinyMult, rateOf);
    let actualPrediction = null;
    if (actual && !actual.node.event && !actual.node.roamer && !actual.node.phenom && !actual.node.way && !actual.node.megaRaid &&
      Number(actual.node.ch ?? RUNTIME_SAVE.adv.chapter) === ch.gameChIdx && actual.node.name === st.name &&
      JSON.stringify(actual.node.areas || []) === JSON.stringify(st.areas || []))
      actualPrediction = officialPrediction(seed, actual.node, ch.gameChIdx, n);
    const actualAligned = !!actualPrediction?.ok;
    if (actualAligned) sp = actualPrediction;
    const certain = actualAligned && actualPrediction.certain === true;
    out.push({ ...sp, ...window, n, chNo: ch.chNo, chIdx: ch.idx, gameChIdx: ch.gameChIdx,
      routeIndex: st.routeIndex,
      stepRaw: st.name, areasKey: (st.areas || []).join('+'), lapT: ch.T, hasTown: ch.hasTown,
      badge: ch.zhName || ch.badgeZh || ch.name, reg: ch.reg, step: st.zh || st.name,
      k: wildN - window.enterAt, lv: sp.lvMin, lvBand: [sp.lvMin, sp.lvMax], lvRolled: sp.lvRolled ?? sp.lv,
      shinyHere: roll < 1 / den && sp.canShiny !== false,
      actualAligned, actualNodeIdx: actualAligned ? actual.idx : null,
      forms: actualAligned ? actualPrediction.forms : sp.forms,
      certain, certainty: certain ? 'game-node' : actualAligned ? 'random-form' : 'template-estimate',
      warnings: actualAligned ? (certain ? [] : ['进化、地区形态或群战含真实随机分支']) :
        ['普通单趟模板；城镇、现象、漫游、潮汐和时间变化可能改变节点与编号对应，进章后须重新核对'],
      tag: null, source: 'official-runtime',
    });
  }
  return out.sort((a, b) => Number(b.shinyHere) - Number(a.shinyHere) || b.bst - a.bst ||
    Number(a.unreachable) - Number(b.unreachable) || a.enterAt - b.enterAt);
}

/** Rebuild only the selected chapter from the new snapshot and current official context. */
export function targetOptionFor(save, command, { now = Date.now(), wildN = save?.wildN } = {}) {
  const gameChIdx = command?.chapter ?? command?.gameChIdx;
  const idx = RUNTIME_CHAPTER_INDEXES.indexOf(gameChIdx);
  if (idx < 0 || !Number.isSafeInteger(command?.n) || !Number.isSafeInteger(wildN))
    return { ok: false, reason: 'invalid-target' };
  RUNTIME_NOW = Number(now);
  RUNTIME_SAVE = jsonClone(save || {});
  WILD_MODEL.setSave(RUNTIME_SAVE, RUNTIME_NOW);
  // Do not update RUNTIME_SIGNATURE or the complete chapter tables: the next
  // regular plan must still rebuild them if its time or state changed.
  const ch = buildOneChapter(gameChIdx, idx, currentPhase(new Date(now)));
  const candidates = ch.steps.filter(step => step.name === command.stepRaw && (step.areas || []).join('+') === (command.areasKey || ''));
  let st = Number.isSafeInteger(command.routeIndex) ? candidates.find(step => step.routeIndex === command.routeIndex) : null;
  if (!Number.isSafeInteger(command.routeIndex)) {
    const exactWindow = candidates.filter(step => step.start === command.n - command.entryUntil &&
      step.wild === command.entryUntil - command.entryFrom + 1);
    const sameBand = candidates.filter(step => JSON.stringify(step.lvBand || null) === JSON.stringify(command.lvBand || null));
    st = exactWindow.length === 1 ? exactWindow[0] : sameBand.length === 1 ? sameBand[0] : candidates.length === 1 ? candidates[0] : null;
  }
  if (!st) return { ok: false, reason: 'route-unavailable' };
  let prediction = officialPrediction(seedOfSnapshot(save), st.node, gameChIdx, command.n);
  let actual = null;
  if (command.actualAligned === true) {
    actual = eligibleWildNodes(save).find(row => row.wk === command.n);
    if (!actual || Number(actual.node.ch ?? save.adv?.chapter) !== gameChIdx || actual.node.name !== st.name ||
      (actual.node.areas || []).join('+') !== (command.areasKey || '') ||
      actual.node.event || actual.node.roamer || actual.node.phenom || actual.node.way || actual.node.megaRaid)
      return { ok: false, reason: 'actual-route-changed' };
    prediction = officialPrediction(seedOfSnapshot(save), actual.node, gameChIdx, command.n);
  }
  if (!prediction?.ok) return { ok: false, reason: 'prediction-unavailable' };
  const window = command.actualAligned === true
    ? { entryFrom: command.entryFrom, entryUntil: command.entryUntil, enterAt: command.enterAt, unreachable: false }
    : entryWindow(st, command.n, wildN);
  return { ok: true, row: { ...prediction, ...window, n: command.n, chIdx: idx, gameChIdx,
    routeIndex: st.routeIndex,
    stepRaw: st.name, areasKey: (st.areas || []).join('+'), lapT: ch.T, hasTown: ch.hasTown,
    reg: ch.reg, step: st.zh || st.name, k: wildN - window.enterAt,
    lv: prediction.lvMin, lvBand: [prediction.lvMin, prediction.lvMax], lvRolled: prediction.lvRolled ?? prediction.lv,
    actualAligned: command.actualAligned === true,
    actualNodeIdx: actual?.idx ?? null, certain: command.actualAligned === true && prediction.certain === true,
    certainty: command.actualAligned === true ? 'game-node' : 'template-estimate', source: 'official-runtime' } };
}

const seedOfSnapshot = save => `${save?.trainer?.since ?? ''}:${save?.trainer?.id ?? ''}`;

// ---------------- 天气 ----------------
const WC = MAP.weatherCfg || {};
const SLOT_MS = WC.slotMs || 3600000;
const CHANCE = WC.chance ?? 0.54;
const TYPES = MAP.weatherTypes || {};

/** 游戏的 V()：FNV-1a + 三轮混合，返回 [0,1) */
export function fnv(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  h ^= h >>> 16; h = Math.imul(h, 2246822507);
  h ^= h >>> 13; h = Math.imul(h, 3266489909);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 这一段的地气候权重（区域偏移 + 地区权重） */
function climateOf(step, reg) {
  const base = WC.climates && WC.climates[step.bg];
  if (!base) return null;
  const w = { ...base };
  for (const k of (WC.regionOff && WC.regionOff[reg]) || []) delete w[k];
  const rw = (WC.regionWeights && WC.regionWeights[reg]) || null;
  if (rw) {
    for (const [k, v] of Object.entries(rw.all || {})) if (w[k]) w[k] *= v;
    for (const [k, v] of Object.entries(rw[step.bg] || {})) if (w[k]) w[k] *= v;
  }
  return Object.keys(w).length ? w : null;
}

/** 整章的合并气候（游戏里 z(ch)） */
const chapClimateCache = new Map();
function chapterClimate(chIdx) {
  if (chapClimateCache.has(chIdx)) return chapClimateCache.get(chIdx);
  const c = MAP.chapters[chIdx];
  const acc = {};
  // 游戏 WEATHER 的 F()：跳过 kind!=="route" 或**显式 indoor** 的步骤。mapdata 没抽 indoor 字段，
  // 所以这里不再按区域名猜室内 —— 之前用 INDOOR_RE 过滤会让章节气候权重和游戏不一致。
  if (c) for (const st of c.steps) {
    if (!st.bg) continue;
    if (st.indoor === true || st.kind && st.kind !== 'route') continue;
    for (const [k, v] of Object.entries(climateOf(st, c.reg) || {})) acc[k] = (acc[k] || 0) + v;
  }
  const res = Object.keys(acc).length ? acc : null;
  chapClimateCache.set(chIdx, res);
  return res;
}

const phaseAtSlot = (slot) => {
  const h = new Date(slot * SLOT_MS).getHours();
  return (h >= 20 || h < 8) ? 2 : (h >= 10 ? 1 : 0);
};

/** 某一小时的天气（游戏里 ta()）；返回天气 key 或 null */
export function weatherAt(step, chIdx, slot) {
  const node = step.node || { ...step, ch: step.ch ?? gameChapterOf(chIdx) };
  return WILD_MODEL.ns.WEATHER?.current(node) ?? null;
}

/** 天气对该物种的遇敌权重倍率（游戏里 je()） */
export function weatherMult(weather, id) {
  const t = TYPES[weather];
  if (!t) return 1;
  const sp = SPECIES[id];
  if (!sp) return 1;
  const types = Array.isArray(sp.types) ? sp.types : (typeof sp.types === 'string' ? sp.types.split(/[\/,\s]+/).filter(Boolean) : []);
  if (!types.length) return 1;
  return types.reduce((m, ty) => m * (t.enc[ty] ?? 1), 1);
}

export function currentSlot(now = Date.now()) { return Math.floor(now / SLOT_MS); }

/** 站在某一段时，第 n 次遇敌会出什么（含天气修正） */
// 野遇抽到物种后，游戏还会按等级再走一步（Ee）：把物种推进到进化形态，
// 权重 STAGE_ODDS=[70,25,5] 按链条归一化 —— 二段链 = 原种 73.7% / 进化 26.3%。
const STAGE_ODDS = [70, 25, 5];
export function formsOf(id, level, gameChIdx = Number(RUNTIME_SAVE?.adv?.chapter || 0), node = null) {
  return WILD_MODEL.forms(Number(id), Number(level), Number(gameChIdx), node || {});
}

export function speciesInStep(seed, step, chIdx, n, slot = currentSlot(), lvBand = null) {
  const gameChIdx = step.gameChIdx ?? step.node?.ch ?? gameChapterOf(chIdx);
  if (!Number.isInteger(gameChIdx)) return { id: null, fin: null, bst: 0, certain: false, reason: 'no-chapter' };
  const node = step.node || { ...step, type: 'wild', ch: gameChIdx };
  const sp = officialPrediction(seed, node, gameChIdx, n, step.pool);
  return { ...sp, certain: false, certainty: 'template-estimate',
    // Legacy lvbands are diagnostics only; they never override official node levels.
    levelBandMismatch: Array.isArray(lvBand) && (sp.lvMin !== lvBand[0] || sp.lvMax !== lvBand[1]),
  };
}

/** 站在某一段时，往后会落在这段的那几只闪分别是什么 */
export function shiniesInStep({ seed, wildN, chName, stepName, count = 5, den = 2048, shinyMult = null, phase = 1, slot = currentSlot(), scanLimit = 2000000 }) {
  const chs = CHAPTERS_BY_PHASE[phase] || CHAPTERS_BY_PHASE[1];
  const ch = chs.find(c => c.name === chName);
  const st = ch?.steps.find(s => s.name === stepName);
  if (!st) return [];
  const effectiveDen = Math.max(2, Math.round(den / (shinyMult ?? WILD_MODEL.G.buffMult('shiny') ?? 1)));
  const out = [];
  for (let n = wildN; n < wildN + scanLimit && out.length < count; n++) {
    if (frac(`${seed}|wild|${n}|0`) >= 1 / effectiveDen) continue;
    const sp = speciesInStep(seed, st, ch.idx, n, slot);
    if (!sp.id || !sp.canShiny) continue;
    const window = entryWindow(st, n, wildN);
    if (window.unreachable) continue;
    out.push({ ...sp, ...window, n, off: n - wildN, k: wildN - window.enterAt,
      chIdx: ch.idx, gameChIdx: ch.gameChIdx, certain: false, certainty: 'template-estimate' });
  }
  return out;
}

/** Current expanded save node, rather than indexing story steps by adv.node. */
export function locate(save) {
  const adv = save?.adv || {}, nodeIndex = Number(adv.node) || 0;
  const node = adv.nodes?.[nodeIndex];
  const gameChIdx = Number(node?.ch ?? adv.chapter);
  const chIdx = RUNTIME_CHAPTER_INDEXES.indexOf(gameChIdx);
  const ch = CHAPTERS_BY_PHASE[1][chIdx];
  if (!ch) return null;
  const stepIndex = node ? ch.steps.findIndex(s => s.name === node.name &&
    JSON.stringify(s.areas || []) === JSON.stringify(node.areas || [])) : -1;
  const inRoute = node?.type === 'wild' && stepIndex >= 0;
  return { chapter: ch.name, chapterZh: ch.zhName || ch.badgeZh || ch.name,
    node: nodeIndex, gameChIdx, chIdx, stepIndex, inRoute, stepName: inRoute ? node.name : null };
}
export const WEATHER_TYPES = TYPES;

/** 当前时段：0 清晨 / 1 白天 / 2 夜晚（与游戏 DAYTIME.phase 一致） */
export function currentPhase(now = new Date()) {
  const h = now.getHours();
  return (h >= 20 || h < 8) ? 2 : (h >= 10 ? 1 : 0);
}
export { PHASE_NAME };

// ---------------- 季节 ----------------
const SEASON_KEYS = ['spring', 'summer', 'autumn', 'winter'];
const SEASON_ZH = { spring: '春', summer: '夏', autumn: '秋', winter: '冬' };
export function currentSeason(now = new Date()) {
  const days = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000);
  // 游戏原式：SEASONS[Math.floor(days / 3) % 4] —— 每 3 天换一季
  const idx = ((Math.floor(days / 3) % 4) + 4) % 4;
  return SEASON_KEYS[idx];
}
export const seasonZh = k => SEASON_ZH[k] || k;
/** 距离换季还有几天 */
export function daysToNextSeason(now = new Date()) {
  const days = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000);
  return ((Math.floor(days / 3) + 1) * 3) - days;
}

/** 反查：想要某只精灵，最近的几次在哪一章哪一段、还差几次、压几格 */
export function findTarget({ seed, wildN, want, count = 4, phase = 1, slot = currentSlot(), scanLimit = 400000, rateOf, shinyMult = 1 }) {
  const chs = CHAPTERS_BY_PHASE[phase] || CHAPTERS_BY_PHASE[1];
  const dens = chs.map(ch => effectiveDen(ch, shinyMult, rateOf));
  const threshold = 1 / Math.min(...dens);
  const out = [];
  for (let n = wildN; n < wildN + scanLimit && out.length < count; n++) {
    if (frac(`${seed}|wild|${n}|0`) >= threshold) continue;
    const rows = optionsFor({ seed, n, wildN, phase, slot, rateOf, shinyMult });
    for (const row of rows) {
      if (!row.shinyHere || row.unreachable) continue;
      const probability = (row.forms || []).filter(f => f.id === Number(want) && !NO_SHINY_IDS.has(f.id)).reduce((a, f) => a + f.p, 0);
      if (!(probability > 0)) continue;
      out.push({ ...row, off: n - wildN, chapter: row.badge,
        name: nameOf(row.id), fin: nameOf(row.fin), targetId: Number(want), targetProbability: probability,
        certain: row.certain && probability === 1,
      });
    }
  }
  return out.sort((a, b) => a.n - b.n || b.targetProbability - a.targetProbability).slice(0, count);
}
export const MAP_RAW = { chapters: RUNTIME_CHAPTER_INDEXES.map(i => WILD_MODEL.ST.CHAPTERS[i]), chaptersIdx: RUNTIME_CHAPTER_INDEXES, statics: MAP.statics || [] };
export const MAP_META = { bundle: `app.${WILD_MODEL.sourceHash.slice(0, 10)}.js`, sourceHash: WILD_MODEL.sourceHash,
  sourceBuild: WILD_MODEL.sourceBuild, model: 'official-runtime', generated: MAP.generated,
  chapters: CHAPTERS.length, areas: Object.keys(MAP.areas).length, statics: (MAP.statics || []).length };
