import '../route-shared.js';
export const { effectiveWildN, guard } = globalThis.PCLabRouteShared;
export const trainerKey = save => (save?.trainer?.since ?? '') + ':' + (save?.trainer?.id ?? '');
