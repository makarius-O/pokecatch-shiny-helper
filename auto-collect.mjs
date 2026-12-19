// Pure selection policy for continuous shiny Dex collection. No game actions.
const REGION_ORDER = ['kanto', 'johto', 'hoenn', 'sinnoh', 'unova', 'kalos'];
const number = value => typeof value === 'number' && Number.isFinite(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const locationKey = plan => plan?.locationKey || `${plan?.gameChIdx}|${plan?.stepRaw || plan?.step || ''}|${plan?.areasKey || ''}`;

const rareTarget = target => {
  if (target?.familyPriorityExcluded ?? target?.plan?.familyPriorityExcluded ?? target?.best?.familyPriorityExcluded) return false;
  const family = target?.familyHasRare ?? target?.plan?.familyHasRare ?? target?.best?.familyHasRare;
  if (typeof family === 'boolean') return family;
  const index = target?.rarityIndex ?? target?.plan?.rarityIndex ?? target?.best?.rarityIndex;
  if (Number.isInteger(index)) return index >= 2 && index <= 5;
  return ['rare', 'legendary', 'unique', 'mega'].includes(target?.rarityKey ?? target?.plan?.rarityKey ?? target?.best?.rarityKey);
};

function passingRoute(plan, target, entryCursor, rawCursor) {
  if (!plan || (plan.unreachable === true && plan.actualAligned !== true) || plan.available === false ||
      !number(plan.n) || !number(rawCursor) || plan.n < rawCursor) return false;
  const detail = (plan.captureDetails || []).find(item => Number(item.id) === Number(target.id));
  if (detail?.catchOk !== true) return false;
  const form = (plan.forms || []).find(item => Number(item.id) === Number(target.id));
  const probability = plan.targetProbability ?? detail.p ?? form?.p ?? target.targetProbability;
  if (!number(probability) || probability <= 0 || probability > 1 ||
      (number(detail.p) && detail.p <= 0) || (form && number(form.p) && form.p <= 0)) return false;
  if (plan.actualAligned === true) return true;
  const from = number(plan.entryFrom) ? plan.entryFrom : plan.enterAt;
  const until = number(plan.entryUntil) ? plan.entryUntil : from;
  return number(from) && number(until) && number(entryCursor) && plan.unreachable !== true &&
    Math.max(from, until) >= entryCursor && plan.n >= entryCursor;
}

/** Keep the panel's rare-family promotion and original row order. */
export function collectionTargets(region, entryCursor, rawCursor = entryCursor) {
  const seen = new Set(), promoted = [], ordinary = [];
  for (const target of region?.targets || []) {
    if (target.available === false || seen.has(String(target.id))) continue;
    seen.add(String(target.id));
    const best = target.plan || target.best || {};
    const passing = rareTarget(target) ? [best, ...(target.locations || [])]
      .find(plan => passingRoute(plan, target, entryCursor, rawCursor)) : null;
    const plan = passing || best;
    const view = { ...target, plan, best: plan,
      targetProbability: plan.targetProbability ?? target.targetProbability, priority: !!passing };
    (view.priority ? promoted : ordinary).push(view);
  }
  return [...promoted, ...ordinary];
}

/** Stable attempt identity, independent of subsequent list reordering. */
export function autoPlanKey({ region, target, plan } = {}) {
  return JSON.stringify([region?.key, Number(target?.id), plan?.n, locationKey(plan),
    plan?.entryFrom ?? plan?.enterAt, plan?.entryUntil ?? plan?.entryFrom ?? plan?.enterAt,
    plan?.actualAligned === true]);
}

/** Rare families first across all regions, then ordinary targets. */
export function selectAutoTarget(payload, { rawCursor = payload?.wildN,
  entryCursor = rawCursor, excluded = new Set() } = {}) {
  if (!integer(rawCursor) || !integer(entryCursor)) return null;
  const rare = [], ordinary = [];
  for (const key of REGION_ORDER) {
    const region = payload?.regionPlans?.find(item => item.key === key);
    for (const target of collectionTargets(region, entryCursor, rawCursor)) {
      // Unknown Dex state is never treated as an absent registration.
      if (target.shinyDexCaught !== false || !Number.isSafeInteger(target.id) || target.id <= 0) continue;
      (rareTarget(target) ? rare : ordinary).push({ region, target });
    }
  }
  // Each bucket retains region left-to-right and visible list top-to-bottom.
  for (const { region, target } of [...rare, ...ordinary]) {
    const seen = new Set();
    for (const plan of [target.plan || target.best, ...(target.locations || [])]) {
      const selection = { region, target, plan }, attempt = autoPlanKey(selection);
      if (seen.has(attempt)) continue;
      seen.add(attempt);
      if (excluded.has(attempt) || !passingRoute(plan, target, entryCursor, rawCursor) ||
          plan.available !== true || !integer(plan.n) || !integer(plan.gameChIdx)) continue;
      if (!plan.actualAligned && (!integer(plan.entryFrom) || !integer(plan.entryUntil) ||
          plan.entryFrom > plan.entryUntil || plan.entryUntil > plan.n)) continue;
      return { ...selection, key: attempt };
    }
  }
  return null;
}
