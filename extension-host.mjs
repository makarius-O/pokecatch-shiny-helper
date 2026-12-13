import { createAutoRouteController } from './auto-route.mjs';
import { guard, effectiveWildN, trainerKey } from './engine/route-context.mjs';
import { createExecutionJournal, boundedHistory, executionSummary, executionLogExport, panelPosition as validPosition } from './execution-journal.mjs';
import { createBackgroundActivity } from './background-activity.mjs';
import './source-support.js';

const SOURCES = globalThis.PCLabSourceSupport;
const ORIGINS = new Set(['https://pokecatch-online.app', 'https://pokecatch-online.pages.dev', 'https://pokecatch-online.netlify.app']);
const gameUrl = value => { try { return ORIGINS.has(new URL(value).origin); } catch { return false; } };
const safePost = (port, message) => { try { port.postMessage(message); return true; } catch { return false; } };

/** In-extension transport only. No HTTP, disk saves, debugger or game APIs. */
export function installHost(chrome, plannerPromise, { clock = Date.now, interval = setInterval, clear = clearInterval, delay = setTimeout, journal = createExecutionJournal(), activityFactory = createBackgroundActivity } = {}) {
  const sessions = new Map(), panels = new Map();
  let planner = null, initError = null;
  let history = [], historyError = null, historyLoaded = false, interrupted = null;
  let panelPosition = null, panelPositionReady = false, positionGeneration = 0;
  const positionReady = Promise.resolve().then(() => journal.loadPosition?.()).then(value => {
    if (!positionGeneration) panelPosition = validPosition(value);
    panelPositionReady = true;
    for (const session of sessions.values()) publish(session, true);
  }).catch(() => { panelPositionReady = true; for (const session of sessions.values()) publish(session, true); });
  const activity = activityFactory(chrome, { clock, onChange: activityChanged });
  function backgroundView(session) {
    const value = activity.view(session.tabId);
    return session.backgroundFailure && !value.enabled && value.status === 'off'
      ? { ...value, status: 'error', message: session.backgroundFailure } : value;
  }
  function activityChanged(tabId, value) {
    const session = sessions.get(tabId);
    if (!session) return;
    const before = session.backgroundStatus;
    session.backgroundStatus = value.status;
    if (value.status === 'error') session.backgroundFailure = value.message;
    const interruptedMode = value.status === 'error' || value.status === 'off' && ['on', 'stopping'].includes(before);
    const active = interruptedMode && session.controller.active();
    if (active) session.controller.report({ id: active.id, clientId: active.clientId, status: 'failed',
      message: value.status === 'error' ? '后台活跃连接中断，重进目标已停止：' + value.message : '后台模式已关闭，旧目标已停止；请回到游戏页面后重新设置' });
    if (['on', 'off', 'error'].includes(value.status) && before !== value.status && !(value.status === 'off' && before == null)) {
      record(session, value.status === 'on' ? 'bg-enabled' : value.status === 'error' ? 'bg-error' : 'bg-disabled', value.message,
        { id: null, targetId: null, targetName: null, n: null, entryFrom: null, entryUntil: null, chapter: session.save?.adv?.chapter, stage: value.status });
    }
    observeRoute(session); bridge(session); publish(session, true);
  }
  function failBackground(session, message) {
    if (session.backgroundFailure) return;
    session.backgroundFailure = message;
    const active = session.controller.active();
    if (active) session.controller.report({ id: active.id, clientId: active.clientId, status: 'failed', message });
    record(session, 'bg-error', message, { id: null, targetId: null, targetName: null, n: null });
    void activity.release(session.tabId, message);
  }
  function storageFailed(error) {
    historyError = '执行记录无法保存；当前记录仅在本次连接中可用。' + String(error?.message || '').slice(0, 80);
    for (const session of sessions.values()) publish(session, true);
  }
  function persistHistory() {
    if (historyLoaded) Promise.resolve().then(() => journal.save(history)).catch(storageFailed);
  }
  function record(session, kind, message, fields = {}) {
    const view = session?.controller.view() || {};
    const entry = executionSummary({ ...view, step: view.step, wildN: counter(session).wildN,
      sourceId: session?.sourceId, ...fields, at: clock(), kind, message });
    if (!entry) return;
    history = boundedHistory([...history, entry]); persistHistory();
  }
  function observeRoute(session, fields = {}) {
    const view = session.controller.view();
    const key = JSON.stringify([view.id, view.status, view.stage, view.reason]);
    if (key === session.routeEventKey) return;
    session.routeEventKey = key;
    if (!view.id || view.status === 'idle') return;
    const kind = view.status === 'armed' ? view.stage === 'rechecking' ? 'rechecking'
      : view.preparedAt != null ? 'prepared' : view.receivedAt != null ? 'accepted' : 'armed' : view.status;
    record(session, kind, view.message, fields);
  }
  const historyReady = Promise.resolve().then(() => journal.load()).then(values => {
    const saved = boundedHistory(values), latest = new Map();
    for (const entry of saved) if (entry.id) latest.set(entry.id, entry);
    history = boundedHistory([...saved, ...history]);
    for (const entry of latest.values()) if (['armed', 'accepted', 'prepared', 'dispatching', 'rechecking', 'revalidated'].includes(entry.kind)) {
      const message = '上次任务因插件连接中断而结束，执行结果未确认；请重新设置目标。';
      history = boundedHistory([...history, { ...entry, kind: 'interrupted', at: clock(), message }]);
      interrupted = { action: 'RESTORE', code: 'INTERRUPTED', at: clock(), message, targetId: entry.targetId };
    }
    historyLoaded = true; persistHistory();
    for (const session of sessions.values()) {
      if (!session.actionTouched && !session.controller.active() && interrupted) session.actionError = interrupted;
      publish(session, true);
    }
  }).catch(error => { historyLoaded = true; storageFailed(error); });
  Promise.resolve(plannerPromise).then(value => { planner = value; for (const session of sessions.values()) schedule(session); })
    .catch(error => { initError = String(error?.message || error); for (const session of sessions.values()) publish(session); });

  function sessionFor(tabId) {
    if (!sessions.has(tabId)) sessions.set(tabId, { tabId, port: null, clientId: null, save: null, observedAt: 0, saveAt: 0, liveCounter: null,
      ready: false, sourceId: null, payload: null, key: '', timer: null,
      controller: createAutoRouteController({ clock }), verifications: new Map(), actionError: interrupted,
      actionTouched: false, actionResponses: new Map(), pendingActions: new Map(), routeEventKey: '',
      pageVisible: null, backgroundReady: false, backgroundFailure: null, backgroundStatus: null, backgroundGeneration: 0 });
    return sessions.get(tabId);
  }
  const fresh = session => session.ready && session.save && clock() - session.observedAt >= 0 && clock() - session.observedAt <= 1500;
  const counter = session => session.liveCounter || ({ wildN: session.save?.wildN ?? null,
    effectiveWildN: session.save ? effectiveWildN(session.save) : null, observedAt: session.observedAt });
  const snapshotFresh = session => fresh(session) && clock() - session.saveAt >= 0 && clock() - session.saveAt <= 1500 &&
    session.save.wildN === counter(session).wildN;
  function state(session) {
    return { type: 'STATE', payload: fresh(session) ? session.payload : null,
      counter: counter(session), autoRoute: session.controller.view(), actionError: session.actionError,
      history, historyError, backgroundActivity: backgroundView(session), panelPosition, panelPositionReady,
      status: initError || session.error ? 'error' : !planner ? 'loading' : fresh(session) ? 'live' :
        session.sourceId && !SOURCES.supports(session.sourceId) ? 'unsupported' : 'waiting',
      message: initError || session.error || (!planner ? '正在载入预测引擎' : fresh(session) ? '实时连接' :
        session.sourceId && !SOURCES.supports(session.sourceId) ? '游戏脚本构建尚未验证，已停止预测（' + session.sourceId + '）' : '请刷新游戏页，等待脚本识别和实时连接') };
  }
  function publish(session, counterOnly = false) {
    const message = state(session);
    const full = !counterOnly || session.publishedPayload !== message.payload || session.publishedStatus !== message.status;
    session.publishedPayload = message.payload; session.publishedStatus = message.status;
    if (!full) { message.type = 'COUNTER'; delete message.payload; }
    for (const [port, tabId] of panels) if (tabId === session.tabId) safePost(port, message);
  }
  function bridge(session) {
    const live = fresh(session), counts = counter(session);
    if (activity.view(session.tabId).enabled && (!live || session.pageVisible === false))
      failBackground(session, session.pageVisible === false ? '后台活跃未生效，游戏页面已隐藏，旧目标已停止' : '实时计数连接中断，后台活跃与旧目标已停止');
    session.controller.heartbeat({ clientId: session.clientId, trainerKey: trainerKey(session.save),
      ready: live, wildN: counts.wildN, effectiveWildN: counts.effectiveWildN });
    if (!live) {
      const active = session.controller.active();
      if (active) session.controller.report({ id: active.id, clientId: active.clientId,
        status: 'failed', message: active.status === 'dispatching' ? '游戏连接中断，跳图结果未确认；请重新设置目标' : '实时连接中断，方案已停止，请重新选择' });
    }
    observeRoute(session);
    if (session.port) safePost(session.port, { kind: 'command', command: session.controller.command(session.clientId),
      autoRoute: session.controller.view(), backgroundActivity: backgroundView(session) });
  }
  function planKey(save, now) {
    const adv = save.adv || {}, battle = adv.battle;
    return JSON.stringify([save.wildN, guard(save, now), save.dex, adv.chapter, adv.node, adv.nodes,
      adv.badges, adv.gifts, adv.unlocked, adv.capture, adv.zone, adv.event, adv.league, adv.tower,
      battle && [battle.kind, battle.wk, battle.enemies?.map(mon => [mon.id, mon.level, mon.shiny])],
      (save.mons || []).map(mon => [mon.id, mon.reg, mon.shiny, mon.rank]), Math.floor(now / 60000)]);
  }
  function calculate(session, force = false, allowArmed = false) {
    if (!planner || !snapshotFresh(session)) return false;
    const status = session.controller.view().status;
    if (!allowArmed && (status === 'armed' || status === 'dispatching')) return false;
    const key = planKey(session.save, clock());
    if (force || key !== session.key || !session.payload) {
      session.payload = planner.plan(session.save, clock()); session.key = key; session.error = null;
      return true;
    }
    return false;
  }
  function schedule(session) {
    if (session.timer != null) return;
    session.timer = delay(() => {
      session.timer = null;
      let changed = false;
      try { changed = calculate(session); } catch (error) { session.payload = null; session.error = String(error?.message || error); changed = true; }
      bridge(session); publish(session, !changed);
    }, 0);
  }
  function routeResult(session, message) {
    if (message.clientId !== session.clientId) return;
    const owner = session.controller.active();
    if (owner && owner.id === message.id && (message.revision != null || owner.revision > 0) && message.revision !== owner.revision) return;
    if (message.status === 'recheck') {
      if (!owner || owner.status !== 'armed' || owner.id !== message.id) return;
      if (!Number.isSafeInteger(message.revision) || message.revision !== owner.revision) return;
      try {
        if (typeof planner?.revalidate !== 'function') throw new Error('目标核验模块尚未就绪，旧方案已停止，请重新选择');
        if (!fresh(session) || message.sourceId !== session.sourceId || !SOURCES.supports(message.sourceId))
          throw new Error('整点核验时游戏连接或版本已变化，请重新选择目标');
        if (typeof message.text !== 'string' || message.text.length > 16 * 1024 * 1024 || !Number.isFinite(message.at) ||
          clock() - message.at < 0 || clock() - message.at > 1500) throw new Error('整点核验快照已过期，请重新选择目标');
        const captured = JSON.parse(message.text);
        if (trainerKey(captured) !== owner.trainerKey || !Number.isSafeInteger(captured.wildN) || captured.wildN < 0)
          throw new Error('整点核验账号或计数无效，请重新选择目标');
        if (message.at >= session.saveAt) {
          session.save = captured; session.saveAt = message.at;
          observeCounter(session, { ...message, wildN: captured.wildN, effectiveWildN: effectiveWildN(captured), ready: session.ready });
        }
        if (!snapshotFresh(session)) throw new Error('整点核验正在等待最新计数，请重新选择目标');
        session.controller.report({ id: owner.id, clientId: owner.clientId, revision: owner.revision, status: 'rechecking' });
        observeRoute(session); publish(session, true);
        const result = planner.revalidate(session.save, owner, { now: clock() });
        if (!result?.ok) throw new Error(result?.message || '整点后当前地点已无法获得目标，请重新选择方案');
        const revised = { ...result.plan, reviewMessage: result.message || '整点核验通过，继续等待' };
        session.controller.revise(revised);
        record(session, 'revalidated', revised.reviewMessage, { wildN: session.save.wildN, entryFrom: revised.entryFrom, entryUntil: revised.entryUntil });
        if (session.payload) session.payload = updateSelectedLocation(session.payload, owner, revised);
      } catch (error) {
        session.controller.report({ id: owner.id, clientId: owner.clientId, revision: owner.revision,
          status: 'failed', message: String(error?.message || error) });
      }
      observeRoute(session); bridge(session); publish(session); schedule(session); return;
    }
    let routeFacts = Number.isSafeInteger(message.wildN) ? { wildN: message.wildN } : {};
    if (message.status === 'verify') {
      const cached = session.verifications.get(message.id), active = session.controller.active();
      if (cached && session.controller.view().status !== 'cancelled') {
        safePost(session.port, { kind: 'verification', id: message.id, ...cached }); return;
      }
      let response = { ok: false, aligned: false, message: '目标已取消或命令已结束' };
      if (planner && active && active.id === message.id && active.clientId === message.clientId) {
        try {
          const save = JSON.parse(message.text), entryN = Number(message.entryN);
          routeFacts = { wildN: save.wildN };
          const verification = planner.verify(save, active, { entryN, now: clock() });
          response = { ok: true, ...verification };
          session.controller.report({ id: active.id, clientId: active.clientId,
            status: verification.aligned ? 'completed' : 'failed', chapter: Number(save.adv?.chapter),
            entryN, wildN: save.wildN, nodesVerified: verification.aligned, ...verification });
          session.verifications.set(message.id, response);
          if (session.verifications.size > 10) session.verifications.delete(session.verifications.keys().next().value);
        } catch (error) {
          response = { ok: false, aligned: false, message: '新地图快照无法核对：' + String(error?.message || error) };
          session.controller.report({ id: active.id, clientId: active.clientId, status: 'failed', message: response.message });
        }
      }
      safePost(session.port, { kind: 'verification', id: message.id, ...response });
    } else if (message.status === 'completed') {
      // A page message cannot certify its own alignment. Only the isolated
      // planner's verify result above may complete the one-shot controller.
      const active = session.controller.active();
      if (active?.id === message.id && !session.verifications.get(message.id)?.aligned)
        session.controller.report({ id: active.id, clientId: active.clientId, status: 'failed', message: '未经实际地图核对，方案不能标记完成' });
    } else session.controller.report(message);
    observeRoute(session, routeFacts); bridge(session); publish(session); schedule(session);
  }
  function updateSelectedLocation(payload, command, revised) {
    const regionPlans = payload.regionPlans.map(region => region.key !== command.reg ? region : { ...region,
      targets: region.targets.map(target => target.id !== command.targetId ? target : (() => {
        const bestIndex = target.locations.indexOf(target.plan || target.best);
        const locations = target.locations.map(location => location.gameChIdx === command.chapter && location.stepRaw === command.stepRaw &&
          (location.areasKey || '') === (command.areasKey || '') &&
          (!Number.isInteger(command.routeIndex) || location.routeIndex === command.routeIndex)
          ? { ...location, ...revised, id: target.id, targetId: target.id } : location);
        const plan = locations[Math.max(0, bestIndex)];
        return { ...target, locations, plan, best: plan };
      })()) });
    return { ...payload, regionPlans, observedAt: clock() };
  }
  function observeCounter(session, message) {
    const at = Number(message.at), wildN = message.wildN, effective = message.effectiveWildN;
    if (!Number.isFinite(at) || at < session.observedAt || !Number.isSafeInteger(wildN) || wildN < 0 ||
      !Number.isSafeInteger(effective) || effective < 0 || effective > wildN || wildN - effective > 1) return false;
    session.observedAt = at; session.sourceId = message.sourceId;
    session.ready = message.ready === true && SOURCES.supports(message.sourceId);
    if (typeof message.pageVisible === 'boolean') session.pageVisible = message.pageVisible;
    if (typeof message.backgroundReady === 'boolean') session.backgroundReady = message.backgroundReady;
    session.liveCounter = { wildN, effectiveWildN: effective, observedAt: at };
    return true;
  }
  function collect(port, message) {
    const session = sessionFor(port.sender.tab.id);
    if (message?.type === 'snapshot' && typeof message.text === 'string' && message.text.length <= 16 * 1024 * 1024) {
      let save; try { save = JSON.parse(message.text); } catch { return; }
      if (!save?.trainer || !Number.isSafeInteger(save.wildN) || save.wildN < 0 ||
        typeof message.clientId !== 'string' || trainerKey(save) !== message.trainerKey) return;
      if (session.clientId && session.clientId !== message.clientId) {
        ++session.backgroundGeneration;
        void activity.release(session.tabId, '游戏页已刷新，请重新开启后台保持活跃');
        session.controller.cancel('游戏页已刷新，旧方案已取消'); session.payload = null; session.key = '';
        session.observedAt = 0; session.saveAt = 0; session.liveCounter = null;
      }
      if (!Number.isFinite(Number(message.at)) || Number(message.at) < session.saveAt) return;
      session.port = port; session.clientId = message.clientId; session.save = save;
      session.saveAt = Number(message.at);
      observeCounter(session, { ...message, wildN: save.wildN, effectiveWildN: effectiveWildN(save) });
      bridge(session); schedule(session);
    } else if (message?.type === 'counter' && session.port === port && session.save &&
      message.clientId === session.clientId && message.trainerKey === trainerKey(session.save)) {
      if (!observeCounter(session, message)) return;
      bridge(session); publish(session, true);
      if (!['armed', 'dispatching'].includes(session.controller.view().status) && session.key &&
        session.save.wildN === counter(session).wildN) schedule(session);
    } else if (message?.type === 'result' && typeof message.id === 'string') routeResult(session, message);
  }
  async function ui(port, message) {
    const session = sessionFor(panels.get(port));
    const action = message?.type;
    if (action === 'EXPORT_HISTORY') {
      const requestId = typeof message.requestId === 'string' && message.requestId.length > 0 && message.requestId.length <= 160 ? message.requestId : null;
      if (!requestId) { safePost(port, { type: 'EXPORT_RESULT', ok: false, requestId, message: '导出请求无效，请重试' }); return; }
      try {
        await historyReady;
        const report = executionLogExport(history, { version: chrome.runtime.getManifest?.()?.version,
          now: clock(), warning: historyError });
        safePost(port, { type: 'EXPORT_RESULT', ok: true, requestId, report });
      } catch {
        safePost(port, { type: 'EXPORT_RESULT', ok: false, requestId, message: '执行记录导出失败，请重试' });
      }
      return;
    }
    if (action === 'PANEL_POSITION') {
      const position = message.position === null ? null : validPosition(message.position);
      if (message.position !== null && !position) {
        safePost(port, { type: 'POSITION_RESULT', ok: false, requestId: message.requestId, message: '面板位置无效' }); return;
      }
      const generation = ++positionGeneration;
      panelPosition = position; panelPositionReady = true;
      try {
        if (!journal.savePosition) throw new Error('本地位置保存不可用');
        await journal.savePosition(position);
        safePost(port, { type: 'POSITION_RESULT', ok: true, position, requestId: message.requestId });
      } catch {
        safePost(port, { type: 'POSITION_RESULT', ok: false, position, requestId: message.requestId, message: '位置暂未保存，本次仍可拖动；刷新后可能恢复默认位置' });
      }
      if (generation === positionGeneration) for (const current of sessions.values()) publish(current, true);
      return;
    }
    if (!['ARM', 'CANCEL', 'REFRESH', 'BACKGROUND'].includes(action)) return;
    const requestId = typeof message.requestId === 'string' && message.requestId.length <= 160 ? message.requestId : null;
    const prior = requestId && session.actionResponses.get(requestId);
    if (prior) { safePost(port, { ...prior, autoRoute: session.controller.view(),
      actionError: session.actionError, history, historyError, backgroundActivity: backgroundView(session) }); return; }
    const pending = requestId && session.pendingActions.get(requestId);
    if (pending) { pending.add(port); return; }
    const waitingPorts = new Set([port]);
    let backgroundGeneration = null;
    if (requestId) session.pendingActions.set(requestId, waitingPorts);
    function reply(ok, messageText) {
      const response = { type: 'ACTION_RESULT', requestId, action, ok, message: messageText,
        autoRoute: session.controller.view(), actionError: session.actionError, history, historyError,
        backgroundActivity: backgroundView(session) };
      if (requestId) {
        session.actionResponses.set(requestId, response);
        if (session.actionResponses.size > 50) session.actionResponses.delete(session.actionResponses.keys().next().value);
      }
      if (requestId) session.pendingActions.delete(requestId);
      for (const receiver of waitingPorts) safePost(receiver, response);
    }
    try {
      if (action === 'CANCEL') { session.actionTouched = true; session.actionError = null; interrupted = null; session.controller.cancel(); schedule(session); }
      else if (action === 'ARM') {
        session.actionTouched = true;
        if (!planner || !fresh(session)) throw new Error('实时连接尚未就绪，请刷新游戏页');
        if (!snapshotFresh(session)) throw new Error('正在同步最新计数，请稍后再选择目标');
        if (session.pageVisible != null && !session.backgroundReady)
          throw new Error('游戏正在离线结算或有待处理弹窗，请结束后重新选择目标');
        calculate(session, false, true);
        const region = session.payload?.regionPlans?.find(row => row.key === message.reg);
        const target = region?.targets?.find(row => row.id === Number(message.targetId));
        const plan = target?.locations?.find(row => row.locationKey === message.locationKey);
        if (!plan?.available || (message.n != null && message.n !== plan.n)) throw new Error('方案已变化，请重新选择目标');
        const current = plan.actualAligned ? effectiveWildN(session.save) : null;
        const previous = session.controller.active() ? session.controller.view() : null;
        session.controller.arm({ ...plan, ...(current == null ? {} : { entryFrom: current, entryUntil: current }),
          targetName: target.name, regionName: region.name, guard: guard(session.save, clock()), sourceId: session.sourceId },
        { trainerKey: trainerKey(session.save), clientId: session.clientId });
        if (previous) record(session, 'cancelled', '已改选其他目标，旧方案已停止', { ...previous, stage: 'cancelled' });
        session.actionError = null; interrupted = null;
      } else if (action === 'BACKGROUND') {
        if (typeof message.enabled !== 'boolean') throw new Error('后台模式参数无效');
        if (message.enabled && (!snapshotFresh(session) || session.pageVisible !== true || session.backgroundReady !== true))
          throw new Error('请先回到游戏页面，等待离线结算和弹窗结束，再开启后台保持活跃');
        backgroundGeneration = ++session.backgroundGeneration;
        const owner = session.clientId;
        session.backgroundFailure = null;
        const result = await activity.set(session.tabId, message.enabled);
        if (backgroundGeneration !== session.backgroundGeneration) { reply(false, '该后台操作已被更新的操作取代'); return; }
        if (message.enabled && (session.clientId !== owner || !fresh(session) || session.pageVisible !== true || !session.backgroundReady)) {
          const reason = session.backgroundFailure || '游戏状态已变化，后台模式未启用，请等待离线结算结束后重新开启';
          await activity.release(session.tabId, reason);
          if (backgroundGeneration !== session.backgroundGeneration) { reply(false, '该后台操作已被更新的操作取代'); return; }
          throw new Error(reason);
        }
        if (result.status === 'error' || result.enabled !== message.enabled)
          throw new Error(session.backgroundFailure || result.message || '后台模式未能切换');
      } else if (action === 'REFRESH') calculate(session, true);
      bridge(session); publish(session);
      reply(true, action === 'ARM' ? '目标已登记，正在等待游戏页确认。' : action === 'CANCEL' ? '已取消目标。'
        : action === 'BACKGROUND' ? backgroundView(session).message : '已重新计算。');
    } catch (error) {
      if (action === 'BACKGROUND' && backgroundGeneration != null && backgroundGeneration !== session.backgroundGeneration) {
        reply(false, '该后台操作已被更新的操作取代'); return;
      }
      const messageText = String(error?.message || error);
      if (action === 'BACKGROUND') {
        if (!session.backgroundFailure) {
          session.backgroundFailure = messageText;
          record(session, 'bg-error', messageText, { id: null, targetId: null, targetName: null, n: null });
        }
      }
      if (action === 'ARM' || action === 'CANCEL') {
        session.actionError = { requestId, action, at: clock(), targetId: Number(message.targetId) || null,
          code: error?.code || 'ACTION_REJECTED', message: messageText };
        record(session, 'rejected', messageText, { id: null, requestId, targetId: Number(message.targetId), targetName: null,
          chapter: null, chapterLabel: null, step: null, n: Number(message.n), entryFrom: null, entryUntil: null });
      }
      publish(session); reply(false, messageText);
    }
  }
  chrome.runtime.onConnect.addListener(port => {
    if (!port.sender?.tab || port.sender.frameId && port.sender.frameId !== 0 || !gameUrl(port.sender.url || port.sender.tab.url)) return;
    if (port.name === 'save') {
      port.onMessage.addListener(message => collect(port, message));
      port.onDisconnect.addListener(() => {
        const session = sessions.get(port.sender.tab.id);
        if (session?.port === port) { session.ready = false; bridge(session); session.port = null; publish(session); }
      });
    } else if (port.name === 'shiny-ui') {
      panels.set(port, port.sender.tab.id); publish(sessionFor(port.sender.tab.id));
      port.onMessage.addListener(message => { void ui(port, message); });
      port.onDisconnect.addListener(() => panels.delete(port));
    }
  });
  chrome.action?.onClicked.addListener(tab => { if (Number.isInteger(tab.id)) chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_PANEL' }).catch(() => {}); });
  chrome.tabs?.onRemoved?.addListener(tabId => {
    const session = sessions.get(tabId);
    void activity.release(tabId, '游戏页面已关闭');
    if (session?.controller.active()) { session.controller.cancel('游戏页已关闭，旧目标已停止'); observeRoute(session); }
    sessions.delete(tabId);
  });
  const timer = interval(() => { for (const session of sessions.values()) { bridge(session); publish(session, true); } }, 250);
  return { sessions, activity, historyReady, positionReady, history: () => history, stop() { clear(timer); return activity.stop(); } };
}
