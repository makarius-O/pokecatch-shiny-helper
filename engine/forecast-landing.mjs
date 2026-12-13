/** Estimate future landing from the real remaining table, without advancing it. */
export function estimateLanding(save, chapter, targetIndex, eligibleWildNodes) {
  const fail = reason => ({ ok: false, certain: false, reason });
  const wildN = save?.wildN;
  if (!Number.isSafeInteger(wildN) || wildN < 0 ||
      !Number.isSafeInteger(targetIndex) || targetIndex < wildN ||
      !Number.isSafeInteger(chapter?.T) || chapter.T <= 0 ||
      !Array.isArray(chapter.steps) || typeof eligibleWildNodes !== 'function') return fail('invalid-input');
  if (save?.adv?.zone || save?.adv?.event) return fail('special-run');
  let eligible;
  try { eligible = eligibleWildNodes(save); }
  catch { return fail('eligible-unavailable'); }
  if (!Array.isArray(eligible)) return fail('eligible-unavailable');
  const gap = targetIndex - wildN, remainingInLap = eligible.length;
  if (gap < remainingInLap) return fail('inside-actual-table');
  const futureOffset = gap - remainingInLap;
  const position = futureOffset % chapter.T;
  const step = chapter.steps.find(item =>
    Number.isSafeInteger(item?.start) && item.start >= 0 &&
    Number.isSafeInteger(item.wild) && item.wild > 0 &&
    position >= item.start && position < item.start + item.wild);
  if (!step) return fail('template-gap');
  return { ok: true, certain: false, certainty: 'template-estimate',
    step, position, remainingInLap, wildN, targetIndex, gap, futureOffset,
    futureLap: Math.floor(futureOffset / chapter.T) + 1,
    assumption: '普通模板，后续不新增随机野遇',
  };
}
