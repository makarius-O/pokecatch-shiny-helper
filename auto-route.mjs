const randomUUID = () => crypto.randomUUID();

/** One explicit arm permits one chapter switch. No timers, I/O or game actions. */
export function createAutoRouteController({ clock = Date.now, id = () => randomUUID() } = {}) {
  const bridges = new Map(), liveMs = 3000, receiptMs = 5000;
  const integer = value => Number.isSafeInteger(value) && value >= 0;
  const clone = value => value == null ? value : structuredClone(value);
  const freeze = value => {
    if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
    return value;
  };
  const reject = (code, message) => { throw Object.assign(new Error(message), { code }); };
  let state = { status: 'idle', stage: 'idle', receivedAt: null, preparedAt: null, revalidationMessage: null,
    descriptor: null, plan: null, message: '未开启自动跳图' }, latestBridge = null;
  const activeState = () => state.status === 'armed' || state.status === 'dispatching';
  const counter = bridge => bridge?.effectiveWildN ?? bridge?.wildN;
  const fresh = (bridge, trainerKey) => !!bridge && bridge.ready === true && !bridge.error &&
    (!trainerKey || bridge.trainerKey === trainerKey) && integer(counter(bridge)) &&
    clock() - bridge.at >= 0 && clock() - bridge.at <= liveMs;
  const ownedBridge = () => state.descriptor ? bridges.get(state.descriptor.clientId) : latestBridge;
  const finish = (status, message, reason = null) => { state = { ...state, status,
    stage: status === 'dispatching' ? 'clicking' : status, message, reason }; };
  function refresh() {
    if (!activeState()) return;
    const command = state.descriptor, bridge = ownedBridge();
    if (state.status === 'armed' && state.receivedAt == null && state.preparedAt == null &&
      clock() - command.sentAt >= receiptMs)
      finish('failed', '游戏页未确认接收，未完成跳图，请重新设置', 'receipt-timeout');
    else if (state.status === 'armed' && bridge?.trainerKey === command.trainerKey &&
      integer(counter(bridge)) && (counter(bridge) > command.n ||
        command.checkedHour === Math.floor(clock() / 3600000) && counter(bridge) > command.entryUntil))
      finish('missed', '已错过重进窗口，未执行跳图', 'window-missed');
  }
  function view(wildN) {
    refresh();
    const command = state.descriptor, bridge = ownedBridge();
    const bridgeReady = fresh(bridge, command?.trainerKey);
    const current = integer(wildN) ? wildN : counter(bridge);
    const remaining = command && integer(current) ? Math.max(0, command.entryFrom - current) : null;
    return { status: state.status, stage: state.stage, receivedAt: state.receivedAt, preparedAt: state.preparedAt,
      revalidationMessage: state.revalidationMessage,
      id: command?.id ?? null, commandId: command?.id ?? null,
      targetId: command?.targetId ?? null, targetName: command?.targetName ?? null,
      regionName: command?.regionName ?? null, chapterLabel: command?.chapterLabel ?? null,
      chapter: command?.chapter ?? null, step: command?.stepRaw ?? null,
      routeIndex: command?.routeIndex ?? null,
      n: command?.n ?? null, entryFrom: command?.entryFrom ?? null, entryUntil: command?.entryUntil ?? null,
      revision: command?.revision ?? 0, checkedHour: command?.checkedHour ?? null,
      remaining, message: state.status === 'armed' && !bridgeReady ? '等待所选游戏页重新连接' : state.message,
      reason: state.reason ?? null, bridgeReady, bridgeAt: bridge?.at ?? null,
    };
  }
  function arm(plan, { trainerKey, clientId, context = null } = {}) {
    if (state.status === 'dispatching') reject('BUSY', '上一条跳图命令正在执行，请等待完成或先取消');
    if (typeof trainerKey !== 'string' || !trainerKey || typeof clientId !== 'string' || !clientId)
      reject('INVALID_OWNER', '缺少当前账号或游戏页标识');
    const bridge = bridges.get(clientId);
    if (!fresh(bridge, trainerKey)) reject('BRIDGE_NOT_READY', '所选游戏页尚未连接，或心跳已过期');
    if (!plan || plan.available !== true || (!plan.actualAligned && plan.unreachable === true) ||
      !integer(plan.n) || !integer(plan.entryFrom) || !integer(plan.entryUntil) ||
      plan.entryFrom > plan.entryUntil || plan.entryUntil > plan.n || !integer(plan.gameChIdx) ||
      !Number.isSafeInteger(plan.targetId ?? plan.id) || (plan.targetId ?? plan.id) <= 0)
      reject('INVALID_PLAN', '方案没有可执行的重进窗口');
    const at = clock(), commandId = id();
    if (typeof commandId !== 'string' || !commandId) reject('INVALID_ID', '无法创建跳图命令');
    const descriptor = freeze(clone({ id: commandId, clientId, trainerKey,
      targetId: plan.targetId ?? plan.id, targetName: plan.targetName ?? plan.name ?? `#${plan.id}`,
      reg: plan.reg ?? null, regionName: plan.regionName ?? plan.regZh ?? plan.reg ?? null,
      chapter: plan.gameChIdx, chapterLabel: plan.chapterLabel ?? plan.badge ?? plan.chapter ?? null,
      routeIndex: Number.isInteger(plan.routeIndex) ? plan.routeIndex : null,
      stepRaw: plan.stepRaw ?? plan.step ?? null, areasKey: plan.areasKey ?? null,
      n: plan.n, entryFrom: plan.entryFrom, entryUntil: plan.entryUntil,
      targetProbability: plan.targetProbability ?? null, armedAt: at, sentAt: at,
      revision: 0, checkedHour: integer(plan.checkedHour) ? plan.checkedHour : Math.floor(at / 3600000),
      guard: plan.guard ?? null, sourceId: plan.sourceId ?? null, context,
    }));
    state = { status: 'armed', stage: 'receiving', receivedAt: null, preparedAt: null, revalidationMessage: null,
      descriptor, plan: freeze(clone(plan)), reason: null, message: '正在发送目标，等待游戏页确认' };
    if (plan.actualAligned === true) finish('completed', '本趟已对齐目标，无需重新进入章节', 'already-aligned');
    return view();
  }
  function cancel(reason = '用户已取消') {
    if (state.status !== 'idle') finish('cancelled', typeof reason === 'string' ? reason : '自动跳图已取消', 'cancelled');
    return view();
  }
  function revise(plan) {
    const command = state.descriptor;
    const routeIndex = Number.isInteger(command?.routeIndex) ? command.routeIndex : state.plan?.routeIndex;
    if (state.status !== 'armed' || !command) reject('NOT_WAITING', '当前目标不在等待中，不能更新方案');
    if (!fresh(ownedBridge(), command.trainerKey)) reject('BRIDGE_NOT_READY', '实时连接已过期，不能更新方案');
    if (!plan || plan.available !== true || (!plan.actualAligned && plan.unreachable === true) ||
      Number(plan.targetId ?? plan.id) !== command.targetId || Number(plan.gameChIdx ?? plan.chapter) !== command.chapter ||
      plan.reg !== command.reg || (plan.stepRaw ?? plan.step) !== command.stepRaw || (plan.areasKey ?? '') !== (command.areasKey ?? '') ||
      (Number.isInteger(routeIndex) && plan.routeIndex !== routeIndex) ||
      plan.n !== command.n || !integer(plan.entryFrom) || !integer(plan.entryUntil) ||
      plan.entryFrom > plan.entryUntil || plan.entryUntil > command.n || !integer(plan.checkedHour) ||
      plan.checkedHour !== Math.floor(clock() / 3600000) || typeof plan.guard !== 'string')
      reject('INVALID_REVISION', '重新核验未得到同一目标和地点的有效方案');
    const current = counter(ownedBridge());
    if (integer(current) && current > plan.entryUntil) reject('WINDOW_MISSED', '重新核验时已错过重进窗口');
    state.descriptor = freeze(clone({ ...command, entryFrom: plan.entryFrom, entryUntil: plan.entryUntil,
      targetProbability: plan.targetProbability ?? command.targetProbability, guard: plan.guard,
      routeIndex: Number.isInteger(routeIndex) ? routeIndex : Number.isInteger(plan.routeIndex) ? plan.routeIndex : null,
      checkedHour: plan.checkedHour, revision: command.revision + 1, sentAt: clock() }));
    state.plan = freeze(clone({ ...state.plan, ...plan }));
    state.receivedAt = null; state.preparedAt = null; state.stage = 'receiving'; state.reason = null;
    state.revalidationMessage = typeof plan.reviewMessage === 'string' ? plan.reviewMessage.slice(0, 240) : '整点核验通过，继续等待目标';
    state.message = '整点核验通过，正在更新游戏页的等待方案';
    if (plan.actualAligned === true) finish('completed', '整点核验通过，本趟路线仍与目标对齐，无需重进', 'already-aligned');
    return view();
  }
  function heartbeat(info = {}) {
    if (typeof info.clientId !== 'string' || !info.clientId) return view();
    const bridge = { clientId: info.clientId, trainerKey: info.trainerKey,
      ready: info.ready === true, wildN: info.wildN, effectiveWildN: info.effectiveWildN,
      status: info.status, error: info.error || null, at: clock() };
    bridges.set(info.clientId, bridge); latestBridge = bridge;
    if (activeState() && state.descriptor.clientId === info.clientId &&
      state.descriptor.trainerKey !== info.trainerKey)
      finish('failed', '所选游戏页账号已变化，自动跳图已停止', 'trainer-changed');
    return view();
  }
  function command(clientId) {
    refresh();
    if (state.status !== 'armed' || clientId !== state.descriptor.clientId ||
      !fresh(ownedBridge(), state.descriptor.trainerKey)) return null;
    return state.descriptor;
  }
  function report(info = {}) {
    refresh();
    const command = state.descriptor;
    if (!activeState() || !command || (info.id ?? info.commandId) !== command.id ||
      info.clientId !== command.clientId || (info.trainerKey != null && info.trainerKey !== command.trainerKey) ||
      (info.revision != null && info.revision !== command.revision)) return view();
    if (info.status === 'rechecking') {
      if (state.status === 'armed') { state.stage = 'rechecking'; state.message = '已到整点，正在重新核验当前目标'; }
    } else if (info.status === 'accepted' || info.status === 'prepared') {
      if (state.status === 'armed' && fresh(ownedBridge(), command.trainerKey)) {
        const at = clock();
        if (state.receivedAt == null) state.receivedAt = at;
        if (info.status === 'prepared' && state.preparedAt == null) state.preparedAt = at;
        if (state.preparedAt != null) {
          state.stage = 'waiting'; state.message = '地图已准备，等待重进计数';
        } else {
          state.stage = 'preparing'; state.message = '游戏页已接收目标，正在准备地图';
        }
      }
    } else if (info.status === 'dispatching') {
      if (state.status === 'armed' && fresh(ownedBridge(), command.trainerKey)) {
        if (state.receivedAt == null) state.receivedAt = clock();
        finish('dispatching', '正在点击目标章节按钮');
      }
    } else if (info.status === 'completed') {
      const verified = info.chapter === command.chapter && integer(info.entryN) &&
        info.entryN >= command.entryFrom && info.entryN <= command.entryUntil &&
        integer(info.wildN) && info.wildN >= info.entryN && info.wildN <= command.n + 1 &&
        info.nodesVerified === true && info.aligned === true;
      finish(verified ? 'completed' : 'failed', verified ? '已进入目标章节，并确认本趟节点对齐' :
        '跳图回报未通过章节、计数或节点对齐核验', verified ? null : 'verification-failed');
    } else if (info.status === 'failed' || info.status === 'missed') {
      const message = String(info.message || info.error || (info.status === 'missed' ? '已错过重进窗口' : '游戏页跳图失败')).slice(0, 300);
      finish(info.status, message, info.reason ?? info.status);
    }
    return view();
  }
  function active() {
    refresh();
    return activeState() ? clone({ ...state.plan, ...state.descriptor, commandId: state.descriptor.id, status: state.status }) : null;
  }
  return { arm, revise, cancel, heartbeat, report, view, command, active };
}
