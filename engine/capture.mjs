export function captureSummary(model, index, speciesId, forms, chapterIdx, names, now = Date.now()) {
  if (!model || !Number.isSafeInteger(index) || !speciesId) return {};
  const stages = Array.isArray(forms) && forms.length ? forms : [{ id: speciesId, p: 1 }];
  const rawBuff = model.G.S?.buffs?.capture || model.G.buff?.('capture');
  const details = stages.map(form => {
    const cap = model.captureAt(index, form.id, { chapterIdx });
    return { id: form.id, name: names(form.id), p: form.p,
      captureProb: cap.prob, catchPct: Math.round(cap.prob * 1000) / 10,
      catchBase: Math.round(cap.baseProb * 1000) / 10, capMult: cap.multiplier,
      catchOk: typeof cap.ok === 'boolean' ? cap.ok : null,
      requiredProbability: cap.requiredProbability, shakes: cap.shakes };
  });
  const primary = details.find(form => form.id === speciesId) || details[0];
  // The target chapter can be on a different linked side. captureAt has already
  // checked that side; use its multiplier to select the raw fruit metadata.
  const buff = primary.capMult > 1 && rawBuff?.until > now ? rawBuff : null;
  const capBerry = buff?.key || null;
  const capMinLeft = buff ? Math.max(0, Math.ceil((buff.until - now) / 60000)) : 0;
  const allPass = details.every(form => form.catchOk === true);
  const allFail = details.every(form => form.catchOk === false);
  return { ...primary, id: speciesId,
    catchOk: allPass ? true : allFail ? false : null,
    captureMixed: !allPass && !allFail, captureDetails: details,
    capBerry, capMinLeft, capUntil: Number(buff?.until) || null, capBerryName: capBerry === 'golden-razz-berry' ? '金色蔓莓果' : capBerry === 'razz-berry' ? '蔓莓果' : capBerry,
    captureCertain: allPass || allFail };
}
