/** Group one region's own next-shiny options by the species that can actually appear. */
export function buildRegionCatalog(region, options, wildN, nameOf) {
  const nextIndex = region?.nextIndex;
  const validIndex = Number.isSafeInteger(nextIndex) && Number.isSafeInteger(wildN) && wildN >= 0 && nextIndex >= wildN;
  const rows = [], targets = new Map();
  const number = value => typeof value === 'number' && Number.isFinite(value);
  const available = row => row.actualAligned === true || (row.unreachable !== true &&
    number(row.entryUntil ?? row.enterAt) && (row.entryUntil ?? row.enterAt) >= wildN);
  const captureRank = row => row.catchOk === true ? 2 : row.catchOk === false ? 0 : 1;
  const latest = row => number(row.entryUntil ?? row.enterAt) ? (row.entryUntil ?? row.enterAt) : -Infinity;
  const compare = (a, b) => Number(b.actualAligned === true) - Number(a.actualAligned === true) ||
    Number(b.available) - Number(a.available) || captureRank(b) - captureRank(a) ||
    b.targetProbability - a.targetProbability || latest(b) - latest(a) ||
    String(a.gameChIdx ?? a.chIdx ?? '').localeCompare(String(b.gameChIdx ?? b.chIdx ?? '')) ||
    String(a.stepRaw ?? a.step ?? '').localeCompare(String(b.stepRaw ?? b.step ?? ''));
  const label = (id, fallback) => String((typeof nameOf === 'function' && nameOf(id)) || fallback || `#${id}`);
  if (validIndex && !(number(region?.rate) && region.rate <= 0)) for (const row of Array.isArray(options) ? options : []) {
    if (!row || row.shinyHere === false || row.canShiny === false ||
      (row.reg && row.reg !== region?.key) || (row.n != null && row.n !== nextIndex)) continue;
    const forms = new Map();
    for (const form of Array.isArray(row.forms) ? row.forms : []) {
      const id = Number(form?.id), probability = Number(form?.p);
      if (!Number.isSafeInteger(id) || id <= 0 || !(probability > 0 && probability <= 1) ||
        form.canShiny === false || form.noShiny === true) continue;
      const previous = forms.get(id);
      forms.set(id, { ...form, id, p: (previous?.p || 0) + probability });
    }
    for (const [id, form] of forms) if (form.p > 1 + 1e-12) forms.delete(id);
    if (!forms.size) continue;
    rows.push(row);
    for (const [id, form] of forms) {
      const probability = Math.min(1, form.p), name = label(id, form.name);
      const detail = (row.captureDetails || []).find(item => Number(item.id) === id);
      const capture = {};
      for (const key of ['captureProb', 'catchPct', 'catchBase', 'capMult', 'catchOk']) capture[key] = detail?.[key] ?? null;
      const fruit = capture.capMult > 1;
      const plan = { ...row, ...capture, id, name, fin: name, rawId: row.rawId ?? row.id, n: nextIndex,
        targetProbability: probability, forms: [{ ...form, id, name, p: probability }],
        captureDetails: detail ? [{ ...detail, id, name, p: probability }] : [],
        captureMixed: false, captureCertain: typeof capture.catchOk === 'boolean',
        capBerry: fruit ? detail?.capBerry ?? row.capBerry ?? null : null,
        capUntil: fruit ? detail?.capUntil ?? row.capUntil ?? null : null,
        capBerryName: fruit ? detail?.capBerryName ?? row.capBerryName ?? null : null,
        capMinLeft: fruit ? detail?.capMinLeft ?? row.capMinLeft ?? null : 0,
        certain: row.certain === true && probability === 1, available: available(row),
      };
      if (!targets.has(id)) targets.set(id, { id, name, locations: [] });
      targets.get(id).locations.push(plan);
    }
  }
  const list = [...targets.values()].map(target => {
    target.locations.sort(compare);
    const plan = target.locations[0];
    return { ...target, plan, best: plan, targetProbability: plan.targetProbability,
      locationCount: target.locations.length, available: target.locations.some(location => location.available) };
  });
  list.sort((a, b) => Number(b.available) - Number(a.available) || compare(a.plan, b.plan) || a.id - b.id);
  return { ...region, nextIndex, offset: validIndex ? nextIndex - wildN : null,
    remaining: validIndex ? nextIndex - wildN + 1 : null, targets: list,
    targetCount: list.filter(target => target.available).length, totalTargetCount: list.length,
    optionCount: rows.length, options: rows };
}
