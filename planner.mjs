import { getWildModel } from './engine/wild-model.mjs';
import * as roadmap from './engine/roadmap.mjs';
import { SPECIES, REGIONS, NAMES } from './engine/data.mjs';
import { buildRegionCatalog } from './engine/regional-plans.mjs';
import { estimateLanding } from './engine/forecast-landing.mjs';
import { effectiveWildN, guard } from './engine/route-context.mjs';
import './source-support.js';

const REGION_NAMES = { kanto: '关都', johto: '城都', hoenn: '丰缘', sinnoh: '神奥', unova: '合众', kalos: '卡洛斯' };
const RARITY_NAMES = { common: '普通', uncommon: '少见', rare: '稀有', legendary: '传说', unique: '唯一', mega: '至尊' };
const RARE_KEYS = new Set(['rare', 'legendary', 'unique', 'mega']);
const PRIORITY_EXCLUDED_SPECIES = new Set([63, 64, 65, 92, 93, 94, 129, 130]);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const seedOf = save => `${save?.trainer?.since ?? ''}:${save?.trainer?.id ?? ''}`;
const nameOf = id => {
  const entry = typeof NAMES === 'function' ? NAMES(id) : NAMES?.[id];
  return (typeof entry === 'string' ? entry : entry?.name ?? entry?.n) || SPECIES?.[id]?.name || `#${id}`;
};

/** Match the game's shiny Dex entries using historical registrations only. */
export function historicalShinyDexIds(save, forms = [], unownIds = []) {
  const recorded = new Set(Object.entries(save?.dex || {})
    .filter(([, entry]) => entry?.shiny)
    .map(([id]) => Number(id)).filter(id => Number.isSafeInteger(id) && id > 0));
  const ids = new Set(recorded);
  // A base Dex entry includes its non-Mega forms. A particular form does not
  // inherit another form's record, and evolution families remain separate.
  for (const form of forms) {
    if (!form.mega && form.base !== form.id && recorded.has(form.id)) ids.add(form.base);
  }
  if (unownIds.some(id => recorded.has(id))) ids.add(201);
  return ids;
}

/** Runs only an isolated official model. No live page, persistence or navigation. */
export async function createShinyPlanner() {
  const model = await getWildModel();
  const NO_SHINY = new Set([...model.ns.SPECIALS.ids]
    .filter(id => model.ns.SPECIALS.noShiny(id)).map(Number));
  const sourceHash = model.sourceHash;
  const sourceId = `app.${sourceHash.slice(0, 10)}.js`;
  let shinyDex = new Set();
  const load = (save, now) => {
    // Game.load may migrate old owned monsters into the isolated Dex. The
    // display must reflect the input Dex, without deriving history from mons.
    shinyDex = historicalShinyDexIds(save, model.ns.FORMS?.LIST, model.ns.UNOWN?.ids);
    roadmap.setRuntimeSave(save, now); model.setSave(save, now);
  };
  function rarityOf(id) {
    id = Number(id);
    if (!Number.isSafeInteger(id) || !model.G.DEX[id]) return { rarityKey: null, rarityIndex: null, rarityName: '未知', isRare: false };
    try {
      const index = model.G.tierIndex(id), tier = model.G.tierOf(id);
      if (!Number.isInteger(index) || !tier?.key) return { rarityKey: null, rarityIndex: null, rarityName: '未知', isRare: false };
      return { rarityKey: tier.key, rarityIndex: index, rarityName: RARITY_NAMES[tier.key] || tier.label || '未知',
        isRare: index >= 2 && RARE_KEYS.has(tier.key) };
    } catch {
      return { rarityKey: null, rarityIndex: null, rarityName: '未知', isRare: false };
    }
  }
  const familyCache = new Map();
  function familyMetadata(id) {
    id = Number(id);
    if (familyCache.has(id)) return familyCache.get(id);
    let members = [];
    if (Number.isSafeInteger(id) && model.G.DEX[id]) {
      try { members = model.G.familyOf(id); } catch { members = [id]; }
      if (!Array.isArray(members)) members = [id];
      members = [...new Set([...members, id].map(Number))].filter(member => Number.isSafeInteger(member) && model.G.DEX[member]);
    }
    // familyOf includes the complete evolution tree across regions. famIds
    // filters by the current region and would silently omit rare evolutions.
    const classified = members.map(member => ({ id: member, ...rarityOf(member) }));
    const highest = classified.slice().sort((a, b) => (b.rarityIndex ?? -1) - (a.rarityIndex ?? -1))[0];
    const rareMembers = classified.filter(member => member.isRare).map(member => member.id);
    const familyPriorityExcluded = [id, ...members].some(member =>
      PRIORITY_EXCLUDED_SPECIES.has(Number(model.ns.FORMS?.baseOf?.(member) ?? member)));
    const metadata = Object.freeze({ familyIds: Object.freeze(members), familyHasRare: rareMembers.length > 0,
      familyPriorityExcluded,
      familyRareMemberIds: Object.freeze(rareMembers), familyRarityKey: highest?.rarityKey ?? null,
      familyRarityIndex: highest?.rarityIndex ?? null, familyRarityName: highest?.rarityName ?? '未知' });
    familyCache.set(id, metadata);
    return metadata;
  }
  const speciesMetadata = id => ({ ...rarityOf(id), ...familyMetadata(id), shinyDexCaught: shinyDex.has(Number(id)) });
  function decorateCatalog(catalog) {
    return { ...catalog, targets: catalog.targets.map(target => {
      const rarity = speciesMetadata(target.id);
      const locations = target.locations.map(plan => ({ ...plan, ...rarity }));
      const index = target.locations.indexOf(target.plan || target.best);
      const plan = locations[Math.max(0, index)];
      return { ...target, ...rarity, locations, plan, best: plan };
    }) };
  }

  function captureSummary(save, n, rawId, forms, chapter, now) {
    const stages = (forms || []).filter(form => form.p > 0 && !NO_SHINY.has(Number(form.id)));
    const details = stages.map(form => {
      const result = model.captureAt(n, form.id, { chapterIdx: chapter });
      return { id: form.id, name: nameOf(form.id), p: form.p, ...speciesMetadata(form.id),
        captureProb: Number.isFinite(result.prob) ? result.prob : null,
        catchPct: Number.isFinite(result.prob) ? Math.round(result.prob * 1000) / 10 : null,
        catchBase: Number.isFinite(result.baseProb) ? Math.round(result.baseProb * 1000) / 10 : null,
        capMult: result.multiplier ?? null, catchOk: typeof result.ok === 'boolean' ? result.ok : null,
        requiredProbability: result.requiredProbability, shakes: result.shakes };
    });
    const primary = details.find(form => form.id === rawId) || details[0] || {};
    const active = primary.capMult > 1 && Number(save.buffs?.capture?.until) > now ? save.buffs.capture : null;
    const allPass = details.length > 0 && details.every(form => form.catchOk === true);
    const allFail = details.length > 0 && details.every(form => form.catchOk === false);
    return { ...primary, id: rawId, captureDetails: details,
      catchOk: allPass ? true : allFail ? false : null, captureMixed: details.length > 0 && !allPass && !allFail,
      captureCertain: allPass || allFail, capBerry: active?.key ?? null, capUntil: active?.until ?? null,
      capMinLeft: active ? Math.max(0, Math.ceil((active.until - now) / 60000)) : 0,
      capBerryName: active?.key === 'golden-razz-berry' ? '金色蔓莓果' : active?.key === 'razz-berry' ? '蔓莓果' : active?.key ?? null };
  }

  function header(save, region, now) {
    if (!region || !integer(region.nextIndex)) return null;
    const n = region.nextIndex, wildN = save.wildN, chapter = Number(save.adv?.chapter);
    const ch = roadmap.CHAPTERS_BY_PHASE[1].find(row => row.gameChIdx === chapter);
    const nodeNow = save.adv?.nodes?.[Number(save.adv?.node) || 0];
    const eligible = roadmap.eligibleWildNodes(save), mapped = eligible.find(row => row.wk === n);
    const exact = mapped ? roadmap.predictAtWk(save, n, { now }) : null;
    const out = { n, off: n - wildN, remaining: n - wildN + 1, den: 1 / region.rate,
      reg: region.key, regZh: region.name, certainty: 'estimate',
      chapterHere: ch ? `${region.name} · ${ch.zhName || ch.badgeZh || ch.name}` : null,
      currentStep: nodeNow?.name ? roadmap.stepZhOf(nodeNow.name) || nodeNow.name : null,
      nodeTable: { inTable: !!mapped, off: n - wildN, tableLen: eligible.length, nodeIdx: mapped?.idx ?? null } };
    let prediction = exact?.ok ? exact : null, landing = null;
    if (!prediction && ch) {
      landing = estimateLanding(save, ch, n, roadmap.eligibleWildNodes);
      if (landing.ok) prediction = roadmap.speciesInStep(seedOf(save), landing.step, ch.idx, n, roadmap.currentSlot(now));
    }
    if (prediction?.ok !== false && prediction?.id != null && prediction.canShiny !== false && !NO_SHINY.has(prediction.id)) {
      const actual = !!exact?.ok, id = prediction.id;
      out.certainty = actual ? 'exact' : 'estimate';
      out.nextHere = { id, species: nameOf(id), fin: nameOf(prediction.fin || id),
        step: actual ? roadmap.stepZhOf(exact.node?.name) || exact.node?.name : landing.step.zh || landing.step.name,
        lv: prediction.lv, lvMax: prediction.lvMax,
        forms: prediction.forms?.map(form => ({ ...form, ...speciesMetadata(form.id) })),
        certain: actual && prediction.certain === true, speciesCertain: actual && prediction.certain === true,
        viaNodeTable: actual, wk: n, poolSource: prediction.source,
        ...(actual ? {} : { projection: 'ordinary-loop', assumedNoExtraWild: true,
          remainingInLap: landing.remainingInLap, futureLap: landing.futureLap, assumption: landing.assumption }),
        ...captureSummary(save, n, id, prediction.forms, chapter, now), ...speciesMetadata(id) };
    } else out.nextHere = { certain: false, reason: save.adv?.zone || save.adv?.event
      ? '当前特殊区域不使用普通野遇编号。' : '当前落点无法预测。' };
    return out;
  }

  function plan(save, now = Date.now()) {
    const meta = { sourceId, sourceHash, observedAt: now };
    if (!save?.trainer || save.trainer.id == null || save.trainer.since == null || !integer(save.wildN))
      return { ...meta, ok: false, message: '尚未读到有效训练师和野遇计数', wildN: null,
        currentRegion: null, regions: [], regionPlans: [], nextShiny: null, guard: null };
    load(save, now);
    const wildN = save.wildN, currentKey = model.ST.regionOf(Number(save.adv?.chapter))?.key;
    const indicesByRate = new Map();
    function next(rate) {
      if (!indicesByRate.has(rate)) {
        let found = null;
        if (rate > 0) for (let n = wildN; n < wildN + 400000; n++) {
          if (model.G.fixedRoll('wild', n, 0) < rate) { found = n; break; }
        }
        indicesByRate.set(rate, found);
      }
      return indicesByRate.get(rate);
    }
    const regions = model.ST.REGIONS.filter(row => row.key && REGION_NAMES[row.key]).map(row => {
      const key = row.key, definition = REGIONS?.[key] || row;
      const dex = definition.dex || (Array.isArray(definition) ? definition.slice(0, 2) : row.dex);
      let have = 0, need = 0;
      if (Array.isArray(dex)) for (let id = dex[0]; id <= dex[1]; id++) { need++; if (save.dex?.[id]) have++; }
      const facts = model.shinyAt(0, model.ST.chaptersOf(key)[0]), nextIndex = next(facts.rate);
      return { key, name: REGION_NAMES[key], dex, have, need, done: facts.baseRate > 1 / 2048,
        baseRate: facts.baseRate, rate: facts.rate, shinyMult: facts.multiplier,
        shinyBuffKey: facts.multiplier > 1 ? save.buffs?.shiny?.key ?? null : null,
        shinyMinLeft: facts.multiplier > 1 ? Math.max(0, Math.ceil(((save.buffs?.shiny?.until || now) - now) / 60000)) : 0,
        nextIndex, next: nextIndex == null ? null : nextIndex - wildN, current: key === currentKey };
    });
    const optionsByIndex = new Map();
    const currentMult = model.G.buffMult('shiny');
    function optionsAt(n) {
      if (!optionsByIndex.has(n)) optionsByIndex.set(n, roadmap.optionsFor({ seed: seedOf(save), n, wildN,
        phase: roadmap.currentPhase(new Date(now)), slot: roadmap.currentSlot(now), shinyMult: currentMult }).map(row => {
        const chapter = row.gameChIdx ?? roadmap.MAP_RAW.chaptersIdx[row.chIdx];
        return { id: row.id, name: nameOf(row.id), fin: nameOf(row.fin), bst: row.bst,
          badge: `${REGION_NAMES[row.reg] || row.reg} · ${row.badge}`, step: row.step, stepRaw: row.stepRaw,
          chNo: row.chNo, chIdx: row.chIdx, gameChIdx: chapter, routeIndex: row.routeIndex, areasKey: row.areasKey,
          locationKey: [chapter, row.stepRaw, row.areasKey || '', row.routeIndex].join('|'),
          reg: row.reg, regZh: REGION_NAMES[row.reg], here: chapter === Number(save.adv?.chapter), n,
          k: row.k, enterAt: row.enterAt, entryFrom: row.entryFrom, entryUntil: row.entryUntil,
          weather: row.weather || null, shinyHere: row.shinyHere !== false, canShiny: row.canShiny !== false,
          share: row.share, forms: (row.forms || []).filter(form => !NO_SHINY.has(Number(form.id)))
            .map(form => ({ ...form, ...speciesMetadata(form.id) })),
          lvRolled: row.lvRolled, lvBand: row.lvBand, unreachable: !!row.unreachable,
          hasTown: row.hasTown, lapT: row.lapT, actualAligned: !!row.actualAligned,
          certain: row.certain === true, certainty: row.certainty || 'template-estimate', warnings: row.warnings || [],
          ...captureSummary(save, n, row.id, row.forms, chapter, now), ...speciesMetadata(row.id) };
      }));
      return optionsByIndex.get(n);
    }
    const regionPlans = regions.map(region => decorateCatalog(buildRegionCatalog(region,
      region.nextIndex == null ? [] : optionsAt(region.nextIndex).filter(row => row.reg === region.key), wildN, nameOf)));
    const current = regions.find(region => region.current);
    return { ...meta, ok: true, wildN, currentRegion: current ? { key: current.key, name: current.name } : null,
      regions, regionPlans, nextShiny: header(save, current, now), guard: guard(save, now) };
  }

  function verify(save, command, { entryN, now = Date.now() } = {}) {
    const fail = message => ({ aligned: false, message, entryN });
    if (!save || !command || seedOf(save) !== command.trainerKey) return fail('账号与所选方案不一致');
    if (!globalThis.PCLabSourceSupport.supports(command.sourceId) ||
      (command.sourceHash && !globalThis.PCLabSourceSupport.supportsHash(command.sourceHash))) return fail('游戏脚本构建与已核验的模型不一致');
    if (!integer(entryN) || !integer(command.n) || !integer(command.entryFrom) || !integer(command.entryUntil) ||
      entryN < command.entryFrom || entryN > command.entryUntil || save.wildN !== entryN || effectiveWildN(save) !== entryN)
      return fail('实际野遇计数已离开重进窗口');
    const chapter = command.chapter ?? command.gameChIdx;
    if (!integer(chapter) || Number(save.adv?.chapter) !== chapter || model.ST.regionOf(chapter)?.key !== command.reg)
      return fail('实际章节与所选方案不一致');
    let expected;
    try {
      expected = JSON.parse(command.guard);
      if (expected.link) expected.link.side = command.reg === expected.link.to ? 'to' : 'from';
    } catch { return fail('方案缺少有效的加成条件快照'); }
    if (guard(save, now) !== JSON.stringify(expected)) return fail('时段、加成或账号条件已变化');
    load(save, now);
    const mapped = roadmap.eligibleWildNodes(save).find(row => row.wk === command.n);
    const prediction = mapped ? roadmap.predictAtWk(save, command.n, { now }) : null;
    const targetId = Number(command.targetId ?? command.id);
    const targetProbability = (prediction?.forms || []).filter(form => Number(form.id) === targetId && form.p > 0 && !NO_SHINY.has(targetId))
      .reduce((sum, form) => sum + form.p, 0);
    if (!prediction?.ok || !mapped || mapped.node.name !== command.stepRaw ||
      (mapped.node.areas || []).join('+') !== (command.areasKey || '') || !(targetProbability > 0))
      return fail('实际生成路线未与目标对齐');
    return { aligned: true, entryN, wildN: save.wildN, chapter, n: command.n, targetId, targetProbability,
      certain: prediction.certain === true && targetProbability === 1,
      message: targetProbability < 1 ? '已跳转并对齐路线；最终形态仍有随机性' : '已跳转，并确认本趟路线对齐' };
  }

  function revalidate(save, command, { now = Date.now() } = {}) {
    const fail = message => ({ ok: false, message });
    if (!save || !command || seedOf(save) !== command.trainerKey) return fail('账号与所选目标不一致，方案已停止');
    if (!globalThis.PCLabSourceSupport.supports(command.sourceId) ||
      (command.sourceHash && !globalThis.PCLabSourceSupport.supportsHash(command.sourceHash)))
      return fail('游戏脚本构建与已核验的模型不一致');
    const chapter = command.chapter ?? command.gameChIdx, targetId = Number(command.targetId ?? command.id);
    const cursor = effectiveWildN(save), n = command.n;
    if (!integer(chapter) || !integer(n) || !integer(cursor) || !integer(targetId) || !targetId || NO_SHINY.has(targetId) ||
      !model.G.DEX[targetId] || typeof command.stepRaw !== 'string' || model.ST.regionOf(chapter)?.key !== command.reg)
      return fail('已选目标或地点无效，方案已停止');
    if (integer(save.adv?.unlocked) && chapter > save.adv.unlocked) return fail('目标章节尚未解锁，方案已停止');
    if (save.adv?.zone || save.adv?.event || save.adv?.league || save.adv?.tower || save.adv?.pending)
      return fail('当前特殊区域或待处理事件无法执行原重进方案');
    if (save.adv?.battle?.enemies?.some(enemy => enemy.shiny)) return fail('正在遇到闪光，请先处理当前战斗');
    if (cursor > n || save.wildN > n) return fail('目标闪号已到达或越过，旧重进方案已停止');
    let stableBefore, stableNow;
    const currentGuard = guard(save, now);
    try {
      stableBefore = JSON.parse(command.guard); stableNow = JSON.parse(currentGuard);
      // Hour changes require this recomputation. Every other guard remains a
      // condition of the user's original selection, including exact berry TTLs.
      delete stableBefore.hour; delete stableNow.hour;
    } catch { return fail('方案缺少有效的条件快照，请重新选择目标'); }
    if (JSON.stringify(stableBefore) !== JSON.stringify(stableNow))
      return fail('图鉴、树果、账号或任务条件已变化，请重新选择目标');
    model.setSave(save, now);
    if (!model.shinyAt(n, chapter).ok) return fail('原定闪号在目标地区已不满足闪光条件，方案已停止');
    const result = roadmap.targetOptionFor(save, command, { now, wildN: cursor });
    if (!result.ok) return fail(result.reason === 'route-unavailable'
      ? '当前时段、季节或潮汐下，已选路段不可用，方案已停止'
      : result.reason === 'actual-route-changed' ? '实际路线已变化，原目标不再对齐'
        : '当前环境下无法核验已选地点，方案已停止');
    const row = result.row;
    const probability = (row.forms || []).filter(form => Number(form.id) === targetId && form.p > 0)
      .reduce((sum, form) => sum + form.p, 0);
    if (!(probability > 0 && probability <= 1 + 1e-12))
      return fail('天气或时段变化后，已选地点不再对应' + nameOf(targetId) + '，方案已停止');
    if (!integer(row.entryFrom) || !integer(row.entryUntil) || row.entryFrom > row.entryUntil || row.entryUntil > n ||
      cursor > row.entryUntil || row.unreachable === true)
      return fail('重新核验后已错过该地点的重进窗口，方案已停止');
    const capture = captureSummary(save, n, row.pickId ?? row.id, row.forms, chapter, now);
    const detail = capture.captureDetails.find(form => Number(form.id) === targetId);
    const originalDetail = (command.captureDetails || []).find(form => Number(form.id) === targetId);
    if ((originalDetail?.catchOk === true || command.catchOk === true) && detail?.catchOk !== true)
      return fail('重新核验后，' + nameOf(targetId) + '的捕捉判定不再通过，方案已停止');
    const targetForm = row.forms.find(form => Number(form.id) === targetId);
    const updated = { ...command, ...row, ...capture, ...detail, id: command.id, targetId,
      name: command.targetName || command.name || nameOf(targetId), rawId: row.pickId ?? row.id,
      chapter, gameChIdx: chapter, n, targetProbability: Math.min(1, probability),
      forms: [{ ...targetForm, ...speciesMetadata(targetId), p: Math.min(1, probability) }],
      captureDetails: detail ? [{ ...detail, p: Math.min(1, probability) }] : [],
      captureMixed: false, captureCertain: typeof detail?.catchOk === 'boolean',
      actualAligned: command.actualAligned === true, available: true, unreachable: false,
      guard: currentGuard, checkedHour: Math.floor(now / 3600000) };
    const moved = command.entryFrom !== updated.entryFrom || command.entryUntil !== updated.entryUntil;
    return { ok: true, plan: updated, message: moved ? '整点核验通过，已更新重进窗口' : '整点核验通过，原目标与重进窗口仍有效' };
  }
  const hasShinyDex = (save, id) => historicalShinyDexIds(save, model.ns.FORMS?.LIST, model.ns.UNOWN?.ids).has(Number(id));
  return { plan, verify, revalidate, hasShinyDex };
}
