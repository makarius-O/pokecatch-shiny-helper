/** Shared verified official model. All state and storage are isolated copies. */
import { createGameRuntime } from './official-runtime.mjs';
import { frac } from './pclab.mjs';

export const SOURCE_HASH = 'a1d85fb417e219a91033558c1585adf8fa86c87c79a43aa329e50549142d033f';
export const SOURCE_BUILD = '94ea9c5723';
let singleton;
export function getWildModel() {
  if (!singleton) singleton = createWildModel();
  return singleton;
}
export function createWildModel() {
  const sourceHash=SOURCE_HASH;
  const runtime=createGameRuntime();
  const { ns } = runtime, { Game: G, Adventure: A, STORY: ST, CONFIG: C } = ns;
  let wire = null, modelNow = Date.now();
  const clone = value => JSON.parse(JSON.stringify(value));
  const nameOf = id => G.DEX[id]?.name || '#' + id;
  function setSave(value, now = Date.now()) {
    const next = typeof value === 'string' ? value : JSON.stringify(value);
    if (!next) throw new Error('缺少有效存档');
    modelNow = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    if (wire !== next) { runtime.setSave(JSON.parse(next), modelNow); wire = next; }
    else runtime.setNow(modelNow);
  }
  setSave({ trainer: { since: 0, id: '0' }, wildN: 0, mons: [], team: [], dex: {}, buffs: {}, items: {}, stats: {},
    adv: { chapter: 0, unlocked: 0, badges: [], gifts: {}, nodes: [], node: 0, layout: 6, capture: { on: true, target: 'new', shiny: true } } });
  function context(chapterIdx, node, callback) {
    const state = G.S, adv = state.adv || (state.adv = {});
    const keys = ['chapter', 'event', 'zone', 'league', 'tower'];
    const previous = Object.fromEntries(keys.map(key => [key, { own: Object.hasOwn(adv, key), value: adv[key] }]));
    const oldSide = state.link?.side;
    const candidate = Number.isInteger(chapterIdx) ? chapterIdx : node?.gameIdx ?? node?.ch ?? Number(adv.chapter);
    const ch = Number.isInteger(candidate) ? candidate : 0;
    adv.chapter = ch;
    for (const key of keys.slice(1)) adv[key] = null;
    if (state.link) state.link.side = ST.regionOf(ch)?.key === state.link.to ? 'to' : 'from';
    try { return callback(ch); }
    finally {
      for (const key of keys) if (previous[key].own) adv[key] = previous[key].value; else delete adv[key];
      if (state.link) { if (oldSide === undefined) delete state.link.side; else state.link.side = oldSide; }
    }
  }
  function normalizedNode(node, ch) {
    const out = { ...node, ch: node?.gameIdx ?? ch };
    if (node?.__template || node?.kind === 'route') {
      const real = ST.CHAPTERS[ch]?.steps?.find(step => step.name === node.name && JSON.stringify(step.areas || []) === JSON.stringify(node.areas || []));
      if (real?.pool) out.pool = real.pool; else delete out.pool;
    }
    return out;
  }
  function pool(node, chapterIdx) {
    return context(chapterIdx, node, ch => ST.CHAPTERS[ch]?.league ? [] : A.__pclpPool(normalizedNode(node, ch), ch)
      .filter(entry => Number(entry.w) > 0).map(entry => ({ ...entry })));
  }
  function finishForm(id, node, wk) {
    let out = A.__pclpForm(id, node || {});
    if (wk != null) {
      out = ns.FORMS?.vivillonHere?.(out, wk) ?? out;
      out = ns.FORMS?.femaleHere?.(out, wk) ?? out;
    }
    return out;
  }
  function formDistribution(id, level, ch, node = {}, noStage = false) {
    const distribution = noStage || node.event ? [{ id, p: 1 }] : node.way
      ? [{ id: A.__pclpWay(id, level, node.dexCh ?? ch), p: 1 }] : A.__pclpForms(id, level, ch);
    const merged = new Map();
    for (const entry of distribution) {
      const formId = finishForm(entry.id, node, node.wk);
      merged.set(formId, (merged.get(formId) || 0) + entry.p);
    }
    return [...merged].map(([formId, p]) => ({ id: formId, p, name: nameOf(formId), captureRate: G.DEX[formId]?.captureRate ?? null }));
  }
  function forms(id, level, chapterIdx, node = {}) {
    node ||= {};
    return context(chapterIdx, node, ch => formDistribution(Number(id), Number(level), ch, node));
  }
  function shinyAt(n, chapterIdx) {
    return context(chapterIdx, null, ch => {
      const region = ST.regionOf(ch)?.key, baseRate = G.shinyRate(region);
      const multiplier = G.buffMult('shiny'), rate = Math.min(1, baseRate * multiplier);
      const roll = G.fixedRoll('wild', Number(n));
      return { ok: roll < rate, roll, rate, baseRate, multiplier, region };
    });
  }
  const rateFor = chapterIdx => shinyAt(0, chapterIdx).rate;
  const finalStages = new Set(Object.values(ns.EVOLUTIONS || {}).flat().map(entry => Number(entry.to))
    .filter(id => !ns.EVOLUTIONS?.[id]));
  function templateNode(ch, step) {
    const routes = ST.CHAPTERS[ch]?.steps?.filter(entry => entry.kind === 'route') || [];
    const lv = step.lv || ST.routeBand(ch, routes.indexOf(step), routes.length);
    const out = { ...step, ch, type: 'wild', lv, __template: true };
    if (typeof out.phenom !== 'string') delete out.phenom;
    return out;
  }
  function findNode({ chapterIdx, nodeName, areas, node }) {
    if (node) {
      const ch = node.gameIdx ?? node.ch ?? chapterIdx ?? G.S.adv?.chapter ?? 0;
      return { node: normalizedNode(node, ch), ch };
    }
    const wanted = areas || [];
    const matches = ch => (ST.CHAPTERS[ch]?.steps || []).find(step =>
      (!nodeName || step.name === nodeName) && (!wanted.length || JSON.stringify(step.areas || []) === JSON.stringify(wanted)));
    if (Number.isInteger(chapterIdx)) {
      const step = matches(chapterIdx);
      if (step) return { node: templateNode(chapterIdx, step), ch: chapterIdx };
    }
    for (let ch = 0; ch < ST.CHAPTERS.length; ch++) {
      const step = matches(ch);
      if (step) return { node: templateNode(ch, step), ch };
    }
    return null;
  }
  function predict(options) {
    const hit = findNode(options), wk = Number(options.wk);
    if (!hit || !Number.isSafeInteger(wk) || wk < 0) return { ok: false, error: !hit ? 'node-not-found' : 'invalid-wk' };
    const { node, ch } = hit;
    if (ST.CHAPTERS[ch]?.league) return { ok: false, error: 'outside-ordinary-chapter', wk, chapterIdx: ch };
    if (node.megaRaid || (node.roamer && ns.Roaming?.free?.(node.roamer))) return { ok: false, error: 'unpredictable-special-encounter', node, wk };
    const roll = options.seed ? (scope, n, k = 0) => frac(`${options.seed}|${scope}|${n}|${k}`) : G.fixedRoll;
    return context(ch, node, () => {
      const rawPool = options.pool || pool(node, ch);
      if (!rawPool.length) return { ok: false, error: 'empty-pool', wk, chapterIdx: ch, nodeName: node.name };
      const reg = ST.regionOf(ch), hasMythical = !!reg?.mythical && !node.event && !node.way;
      const rv0 = roll('wildsp', wk, 0);
      let consumed = 0;
      const dice = () => roll('wildsp', wk, consumed++);
      let picked, rolledLevel, myth = false, localPhenom = false;
      if (node.phenom) {
        const result = A.__pclpPhenom(node, ch, dice);
        picked = { id: result.id, min: result.level, max: result.level, w: 0 };
        rolledLevel = result.level; localPhenom = !!result.local;
      } else if (hasMythical && dice() < ST.MEW_CHANCE) {
        myth = true; rolledLevel = ST.levelAt(ch, reg.mythical.level);
        picked = { id: reg.mythical.id, min: rolledLevel, max: rolledLevel, w: 0 };
      } else {
        const total = rawPool.reduce((sum, entry) => sum + entry.w, 0);
        let value = dice() * total;
        picked = rawPool.at(-1);
        for (const entry of rawPool) if ((value -= entry.w) <= 0) { picked = entry; break; }
        rolledLevel = picked.min + Math.floor(dice() * (picked.max - picked.min + 1));
      }
      const kSpecies = hasMythical ? 1 : 0, kLevel = kSpecies + 1;
      const distribution = formDistribution(picked.id, rolledLevel, ch, { ...node, wk }, myth || (!!node.phenom && !localPhenom));
      const representative = distribution[0]?.id ?? picked.id;
      const cap = !myth && !node.event ? G.capFor?.({ reg: reg?.key }) : 0;
      const lv = cap > 0 ? Math.min(rolledLevel, cap) : rolledLevel;
      const weather = ns.WEATHER.current(node), phase = ns.DAYTIME.phase().key;
      const buffSig = JSON.stringify(G.S.buffs || {}), total = rawPool.reduce((sum, entry) => sum + entry.w, 0);
      const ctx = { now: modelNow, phase, weather, season: ns.DAYTIME.season(modelNow).key, buffSig };
      const hordePossible = !myth && !node.phenom && !node.special && !node.event && !node.way &&
        !node.veil?.length && !!ST.regionUnlocked(C.HORDE.REGION, G.S.adv) && distribution.some(entry =>
          C.HORDE.ONLY.includes(entry.id) || !finalStages.has(ns.FORMS?.baseOf?.(entry.id) ?? entry.id));
      const certain = distribution.length === 1 && !node.phenom && !hordePossible;
      return { ok: true, source: 'official-current-game', sourceHash, wk, id: representative,
        chapterIdx: ch, nodeName: node.name, node, areas: node.areas || [], reg: reg?.key,
        pickId: picked.id, pickName: nameOf(picked.id), lv, level: lv, lvRolled: rolledLevel,
        min: picked.min, max: picked.max, lvMin: picked.min, lvMax: picked.max,
        formId: representative, formName: nameOf(representative), finalId: representative, finalName: nameOf(representative),
        forms: distribution, certain, hordePossible,
        certainty: certain ? 'exact-species' : hordePossible ? 'possible-horde-level' : 'species-probabilities',
        share: total ? picked.w / total : null, selected: { ...picked }, total, pool: rawPool,
        poolLen: rawPool.length, poolSize: rawPool.length, poolOrder: 'official-raw',
        poolTop: rawPool.slice(0, 8).map(entry => ({ ...entry, name: nameOf(entry.id) })),
        rv0, rv1: roll('wildsp', wk, kSpecies), rv2: roll('wildsp', wk, kLevel), weather, ctx,
        audit: { chapter: ch, nodeName: node.name, wk, kSpecies, kLevel, rv0,
          rv1: roll('wildsp', wk, kSpecies), rv2: roll('wildsp', wk, kLevel), consumed,
          pickId: picked.id, lv, lvRolled: rolledLevel, forms: distribution, phase, weather, buffSig } };
    });
  }
  function captureAt(n, speciesId, options = {}) {
    return context(options.chapterIdx, options.node, () => {
      const dex = G.DEX[Number(speciesId)];
      if (!dex || !Number.isSafeInteger(Number(n)) || Number(n) < 0) return { ok: false, error: 'invalid-capture-input', prob: null };
      const multiplier = Number(G.buffMult('capture')) || 1;
      const override = options.rateOverride;
      const rate = override != null ? Number(override) / 255 : dex.legendary || dex.mythical
        ? C.LEGENDARY_CAPTURE_RATE / 255 : dex.captureRate * C.CAPTURE_BONUS / 255;
      const baseProb = Math.min(C.CAPTURE_MAX, rate), prob = Math.min(C.CAPTURE_MAX * multiplier, rate * multiplier);
      const rolls = Array.from({ length: 4 }, (_, k) => G.fixedRoll('wildcatch', Number(n), k));
      const threshold = Math.pow(prob, 0.25);
      let passed = 0;
      for (const value of rolls) { if (value < threshold) passed++; else break; }
      return { ok: passed === 4, prob, baseProb, multiplier, shakes: Math.min(3, passed), passed,
        requiredProbability: Math.max(...rolls) ** 4, requiredComparison: 'strictly-greater', rolls,
        captureRate: dex.captureRate, ordinary: override == null && !dex.legendary && !dex.mythical };
    });
  }
  function captureDisposition(n, id, options = {}) {
    const capture = captureAt(n, id, options);
    if (capture.error) return capture;
    return context(options.chapterIdx, options.node, ch => {
      const reg = ST.regionOf(ch)?.key;
      const mon = { id: Number(id), shiny: options.shiny !== false, level: options.level || 1, uid: '__prediction__', reg };
      const settings = G.S.adv?.capture || {}, autoOn = !!settings.on;
      const duplicate = !!(G.isDup(mon, reg) || G.overRoom(mon, reg));
      const convertedToXP = autoOn && !options.force && duplicate;
      const allowed = !!options.force || (autoOn && (mon.shiny && settings.shiny ||
        !['new', 'missing'].includes(settings.target) || !G.ownsHere(mon.id) || G.fitsFamily(mon, reg)));
      const hasRoom = !!G.hasRoom(), captured = convertedToXP || (allowed && hasRoom && capture.ok), retained = captured && !convertedToXP;
      return { ...capture, diceProb: capture.prob, diceOk: capture.ok, prob: convertedToXP ? 1 : capture.prob,
        shakes: convertedToXP ? 3 : capture.shakes, ok: captured, captured, retained, keepOk: retained,
        dup: duplicate, convertedToXP, shortCircuit: convertedToXP, autoOn, allowed, hasRoom,
        reason: convertedToXP ? 'converted-to-family-xp' : !allowed ? 'capture-filter' : !hasRoom ? 'storage-full' : !capture.ok ? 'fixed-roll-failed' : null };
    });
  }
  function makeChapter(ch) {
    if (ST.CHAPTERS[ch]?.league) return [];
    const previous = clone(G.S);
    try { return A.setChapter(ch) ? clone(G.S.adv.nodes || []) : []; }
    finally { runtime.setSave(previous, modelNow); }
  }
  return { setSave, G, A, ST, C, ns, pool, forms, predict, captureAt, captureDisposition, rateFor, shinyAt,
    makeChapter, templateNode, nameOf, sourceHash, sourceBuild: SOURCE_BUILD, getNow: () => modelNow };
}
