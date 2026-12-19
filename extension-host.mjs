import { createAutoRouteController } from './auto-route.mjs';
import { selectAutoTarget } from './auto-collect.mjs';
import { guard, effectiveWildN, trainerKey } from './engine/route-context.mjs';
import { createExecutionJournal, boundedHistory, executionSummary, executionLogExport, panelPosition as validPosition } from './execution-journal.mjs';
import { createBackgroundActivity } from './background-activity.mjs';
import { checkCompatibilitySource, normalizeCompatibilityCertificate } from './compatibility-checker.mjs';
import { createDesktopNotifications } from './desktop-notifications.mjs';
import { createPluginUpdater } from './extension-updates.mjs';
import { UPDATE_REPOSITORY } from './update-config.mjs';
import './source-support.js';

const SOURCES = globalThis.PCLabSourceSupport;
const ORIGINS = new Set(['https://pokecatch-online.app', 'https://pokecatch-online.pages.dev', 'https://pokecatch-online.netlify.app']);
const gameUrl = value => { try { return ORIGINS.has(new URL(value).origin); } catch { return false; } };
const safePost = (port, message) => { try { port.postMessage(message); return true; } catch { return false; } };

/** Extension transport and static public-source checks; no game API calls. */
export function installHost(chrome, plannerPromise, { clock = Date.now, interval = setInterval, clear = clearInterval, delay = setTimeout, journal = createExecutionJournal(), activityFactory = createBackgroundActivity, compatibilityChecker = checkCompatibilitySource, updaterFactory = createPluginUpdater } = {}) {
  const sessions = new Map(), panels = new Map();
  const pluginUpdater = updaterFactory({
    currentVersion: chrome.runtime.getManifest?.()?.version || '0.0.0', repository: UPDATE_REPOSITORY, clock,
    loadCache: () => journal.loadUpdateCache?.(), saveCache: value => journal.saveUpdateCache?.(value),
    onChange: pluginUpdate => { for (const port of panels.keys()) safePost(port, { type: 'UPDATE_STATE', pluginUpdate }); }
  });
  const checkPluginUpdates = force => {
    void pluginUpdater.ready.then(() => pluginUpdater.check({ force })).catch(() => {});
  };
  let nextUpdatePoll = 0;
  let installLock = null;
  const updaterUrl = chrome.runtime.getURL?.('updater.html');
  const reloadKey = 'shinyUpdateReloadV1';
  async function openUpdater() {
    const tabs = await chrome.tabs.query({ url: updaterUrl });
    if (Number.isInteger(tabs?.[0]?.id)) await chrome.tabs.update(tabs[0].id, { active: true });
    else await chrome.tabs.create({ url: updaterUrl });
  }
  async function flushUpdateReload() {
    try {
      const storage = chrome.storage?.local;
      if (!storage) return;
      const flag = (await storage.get(reloadKey))?.[reloadKey];
      if (!flag) return;
      await storage.remove(reloadKey);
      if (!Number.isFinite(flag.at) || clock() < flag.at || clock() - flag.at > 180000 ||
          flag.version !== chrome.runtime.getManifest?.()?.version) return;
      const ids = new Set(Array.isArray(flag.tabs) ? flag.tabs.filter(Number.isInteger) : []);
      const tabs = await chrome.tabs.query({ url: [...ORIGINS].map(origin => `${origin}/*`) });
      for (const tab of tabs || []) if (Number.isInteger(tab.id) && (!ids.size || ids.has(tab.id)))
        await chrome.tabs.reload(tab.id).catch(() => {});
    } catch { /* A failed automatic refresh can be completed manually. */ }
  }
  const isUpdaterPage = sender => sender?.id === chrome.runtime.id && sender.url === updaterUrl;
  chrome.runtime.onMessage?.addListener((message, sender, sendResponse) => {
    if (!isUpdaterPage(sender) || !['SHINY_UPDATE_STATE', 'SHINY_UPDATE_CHECK', 'SHINY_UPDATE_PREPARE', 'SHINY_UPDATE_FINISH', 'SHINY_UPDATE_ABORT'].includes(message?.type)) return false;
    void (async () => {
      await pluginUpdater.ready;
      if (message.type === 'SHINY_UPDATE_STATE') return { ok: true, state: pluginUpdater.view() };
      if (message.type === 'SHINY_UPDATE_CHECK') return { ok: true, state: await pluginUpdater.check({ force: true }) };
      if (message.type === 'SHINY_UPDATE_PREPARE') {
        if (installLock) throw new Error('已有安装任务进行中，请先完成或关闭原更新任务');
        const release = pluginUpdater.view();
        if (!release.installReady || message.version !== release.latestVersion || message.sha256 !== release.sha256)
          throw new Error('发布清单已变化，请重新检查并下载安装包');
        const token = globalThis.crypto?.randomUUID?.() || `${clock()}-${Math.random()}`;
        installLock = { token, version: message.version, at: clock() };
        try {
          for (const session of sessions.values()) {
            stopCollection(session, '正在安装插件更新，自动追踪已关闭');
            stopSourceCheck(session);
            if (session.controller.active()) { session.controller.cancel('正在安装插件更新，目标已停止'); observeRoute(session); }
            await activity.release(session.tabId, '正在安装插件更新，后台模式已停止');
            publish(session, true);
          }
          return { ok: true, installToken: token };
        } catch (error) { installLock = null; throw error; }
      }
      if (!installLock || message.installToken !== installLock.token) throw new Error('安装会话已失效，请重新开始安装');
      if (message.type === 'SHINY_UPDATE_ABORT') { installLock = null; return { ok: true }; }
      if (message.version !== installLock.version) throw new Error('安装版本与已验证版本不一致');
      const installed = await fetch(`${chrome.runtime.getURL('manifest.json')}?updated=${clock()}`, { cache: 'no-store' }).then(response => response.json());
      if (installed.name !== '寻闪助手' || installed.version !== message.version)
        throw new Error('文件已写入，但所选文件夹不是当前加载的插件目录；请在扩展管理页加载已更新的文件夹');
      const storage = chrome.storage?.local;
      if (!storage?.set) throw new Error('无法保存重载状态，请手动重新加载扩展并刷新游戏');
      const tabs = await chrome.tabs.query({ url: [...ORIGINS].map(origin => `${origin}/*`) });
      await storage.set({ [reloadKey]: { version: message.version, at: clock(), tabs: (tabs || []).map(tab => tab.id).filter(Number.isInteger) } });
      delay(() => chrome.runtime.reload(), 850);
      return { ok: true };
    })().then(sendResponse).catch(error => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  });
  const desktopNotices = createDesktopNotifications(chrome);
  let planner = null, initError = null;
  let history = [], historyError = null, historyLoaded = false, interrupted = null;
  let panelPosition = null, panelPositionReady = false, positionGeneration = 0;
  let verifiedBuilds = [];
  const verifiedReady = Promise.resolve().then(() => journal.loadVerifiedBuilds?.()).then(records => {
    verifiedBuilds = Array.isArray(records) ? records.map(row => normalizeCompatibilityCertificate(row)).filter(Boolean).slice(-32) : [];
  }).catch(() => {});
  const sourceBuiltIn = id => SOURCES.isBuiltIn ? SOURCES.isBuiltIn(id) : SOURCES.supports(id);
  const certificateMatches = session => !!(session.sourceCertificate &&
    session.sourceCertificate.sourceId === session.sourceId && session.sourceCertificate.sourceUrl === session.sourceUrl &&
    session.sourceCertificate.clientId === session.clientId && session.sourceCertificate.port === session.port);
  const sourceAllowed = session => sourceBuiltIn(session.sourceId) || certificateMatches(session) && session.sourceAcknowledged === true;
  function revokeSource(session) {
    session.sourceCertificate = null; session.sourceAcknowledged = false;
    session.ready = false; session.payload = null; session.key = '';
    if (session.port && session.clientId) safePost(session.port, { kind: 'source-revoke', clientId: session.clientId });
  }
  function stopSourceCheck(session) {
    session.sourceGeneration = (session.sourceGeneration || 0) + 1;
    session.sourceJob?.controller.abort(); session.sourceJob = null; revokeSource(session);
    session.compatibility = null; session.cachedCheckKey = null;
  }
  function sourceObservation(session, port, message) {
    if (typeof message.clientId !== 'string' || message.clientId.length > 160 ||
        !/^app\.[a-f0-9]{10}\.js$/.test(message.sourceId || '')) return false;
    if (session.retiredClients?.has(message.clientId)) return false;
    const sourceUrl = typeof message.sourceUrl === 'string' ? message.sourceUrl : null;
    const documentId = typeof port.sender?.documentId === 'string' ? port.sender.documentId : null;
    const changedDocument = session.clientId && session.clientId !== message.clientId;
    const changedSource = session.sourceId && (session.sourceId !== message.sourceId ||
      session.sourceUrl !== sourceUrl);
    const changedBrowserDocument = session.documentId && documentId && session.documentId !== documentId;
    if (changedDocument || changedSource || changedBrowserDocument) {
      if (changedDocument) { session.retiredClients ||= new Set(); session.retiredClients.add(session.clientId); }
      ++session.backgroundGeneration;
      void activity.release(session.tabId, '游戏页面或脚本已变化，请重新开启后台保持活跃');
      stopSourceCheck(session); session.ready = false; session.payload = null; session.key = '';
      session.controller.cancel('游戏页面或脚本已变化，旧方案已取消');
      if (session.autoCollect.enabled) {
        session.autoCollect.resetRoute = true;
        collectionStatus(session, 'waiting-link', '页面已变化，等待新计数后继续自动追踪');
      }
      session.observedAt = 0; session.saveAt = 0; session.liveCounter = null;
      session.linkStatus = null; session.counterReceivedAt = 0;
    } else if (session.sourceCertificate && session.sourceCertificate.port !== port &&
        session.sourceCertificate.clientId === message.clientId && session.sourceCertificate.sourceId === message.sourceId &&
        session.sourceCertificate.sourceUrl === sourceUrl) {
      // A runtime port may reconnect without replacing its browser document.
      // Keep the proved document, and require MAIN's acknowledgement on the new port.
      session.sourceCertificate = { ...session.sourceCertificate, port };
      session.sourceAcknowledged = false;
    }
    session.port = port; session.clientId = message.clientId; session.sourceId = message.sourceId;
    session.sourceUrl = sourceUrl; session.documentId = documentId;
    return true;
  }
  function sendSourceGrant(session) {
    const record = session.sourceCertificate;
    if (!record || session.sourceAcknowledged || !certificateMatches(session)) return;
    const { port, clientId, ...certificate } = record;
    safePost(session.port, { kind: 'source-grant', clientId: session.clientId,
      sourceId: session.sourceId, sourceUrl: session.sourceUrl, certificate });
  }
  async function checkSource(session, { automatic = false } = {}) {
    if (sourceBuiltIn(session.sourceId)) return { ok: true, code: 'BUILT_IN', message: '当前构建已内置验证' };
    if (!session.port || !session.clientId || !session.sourceId || !session.sourceUrl)
      return { ok: false, code: 'NO_SOURCE', message: '尚未识别游戏脚本，请刷新游戏后重试' };
    if (session.sourceJob) return session.sourceJob.promise;
    if ([...sessions.values()].some(row => row.controller.active()))
      return { ok: false, code: 'TASK_ACTIVE', message: '请先结束所有游戏页面的重进目标，再检测新构建' };
    if ([...sessions.values()].some(row => { const mode = activity.view(row.tabId); return mode.enabled || ['starting', 'stopping'].includes(mode.status); }))
      return { ok: false, code: 'BACKGROUND_ACTIVE', message: '请先关闭后台保持活跃，再检测新构建' };
    if ([...sessions.values()].some(row => row.sourceJob))
      return { ok: false, code: 'CHECK_BUSY', message: '另一游戏页面正在检测，请等待完成后重试' };
    revokeSource(session);
    const generation = (session.sourceGeneration || 0) + 1; session.sourceGeneration = generation;
    const identity = { port: session.port, clientId: session.clientId, sourceId: session.sourceId, sourceUrl: session.sourceUrl };
    const controller = new AbortController();
    const current = () => sessions.get(session.tabId) === session && session.sourceGeneration === generation &&
      session.port === identity.port && session.clientId === identity.clientId &&
      session.sourceId === identity.sourceId && session.sourceUrl === identity.sourceUrl;
    session.compatibility = { status: 'checking', sourceId: identity.sourceId, message: automatic ? '正在核对已记住的构建…' : '正在下载并检测游戏逻辑…' };
    publish(session);
    const job = { controller, promise: null }; session.sourceJob = job;
    job.promise = (async () => {
      try {
        await verifiedReady;
        if (!current()) return { ok: false, code: 'STALE_SOURCE', message: '游戏页面已变化，请重新检测' };
        const cached = verifiedBuilds.find(row => row.sourceId === identity.sourceId && row.sourceUrl === identity.sourceUrl);
        const result = await compatibilityChecker({ sourceId: identity.sourceId, sourceUrl: identity.sourceUrl,
          cached, signal: controller.signal, now: clock });
        if (!current()) return { ok: false, code: 'STALE_SOURCE', message: '游戏页面已变化，未放行旧检测结果' };
        const certificate = normalizeCompatibilityCertificate(result.certificate);
        if (!result.ok || !certificate || certificate.sourceId !== identity.sourceId ||
            certificate.sourceUrl !== identity.sourceUrl || !SOURCES.approve?.(certificate)) {
          session.compatibility = { status: 'rejected', sourceId: identity.sourceId, code: result.code,
            message: result.message || '检测未通过，预测仍停止，请更新插件' };
          session.ready = false; publish(session); return { ...result, ok: false };
        }
        session.sourceCertificate = { ...certificate, port: identity.port, clientId: identity.clientId };
        session.compatibility = { status: 'accepted', sourceId: identity.sourceId,
          message: '检测通过，已适配此构建；请重新选择目标' };
        verifiedBuilds = [...verifiedBuilds.filter(row => row.sourceId !== certificate.sourceId || row.sourceUrl !== certificate.sourceUrl), certificate].slice(-32);
        try { await journal.saveVerifiedBuilds?.(verifiedBuilds); } catch {
          if (current()) session.compatibility.message = '本次检测通过；记录未保存，下次需重新检测';
        }
        if (!current()) return { ok: false, code: 'STALE_SOURCE', message: '游戏页面已变化，请重新检测' };
        sendSourceGrant(session); publish(session);
        return { ok: true, code: 'VERIFIED', message: session.compatibility.message };
      } catch (error) {
        if (current()) { session.ready = false; session.compatibility = { status: 'rejected', sourceId: identity.sourceId,
          message: controller.signal.aborted ? '检测已取消，预测仍停止' : '检测未完成，预测仍停止，请重试' }; publish(session); }
        return { ok: false, code: 'CHECK_FAILED', message: '检测未完成，预测仍停止，请重试' };
      } finally { if (session.sourceJob === job) session.sourceJob = null; }
    })();
    return job.promise;
  }
  function restoreSourceCheck(session) {
    if (sourceBuiltIn(session.sourceId) || session.sourceCertificate || session.sourceJob || !session.sourceUrl) return;
    const key = session.clientId + '|' + session.sourceUrl;
    if (session.cachedCheckKey === key) return; session.cachedCheckKey = key;
    void verifiedReady.then(() => {
      if (session.clientId + '|' + session.sourceUrl !== key || session.sourceJob || session.sourceCertificate) return;
      if (verifiedBuilds.some(row => row.sourceId === session.sourceId && row.sourceUrl === session.sourceUrl)) void checkSource(session, { automatic: true });
    });
  }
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
        { id: null, targetId: null, targetName: null, n: null, entryFrom: null, entryUntil: null, chapter: session.save?.adv?.chapter, stage: value.status,
          errorCode: value.errorCode, errorStage: value.errorStage, browserError: value.browserError });
    }
    observeRoute(session); bridge(session); publish(session, true);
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
    if (!sessions.has(tabId)) sessions.set(tabId, { tabId, port: null, documentId: null, clientId: null, save: null, observedAt: 0, counterReceivedAt: 0, saveAt: 0, liveCounter: null, linkStatus: null,
      ready: false, sourceId: null, sourceUrl: null, sourceCertificate: null, sourceAcknowledged: false,
      sourceGeneration: 0, sourceJob: null, compatibility: null, payload: null, key: '', timer: null,
      controller: createAutoRouteController({ clock }), verifications: new Map(), actionError: interrupted,
      actionTouched: false, actionResponses: new Map(), pendingActions: new Map(), routeEventKey: '',
      pageVisible: null, backgroundReady: false, backgroundFailure: null, backgroundStatus: null, backgroundGeneration: 0,
      autoCollect: { enabled: false, status: 'off', message: '自动追踪已关闭', rounds: 0, owner: null,
        current: null, excluded: new Set(), nextAttemptAt: 0, resetRoute: false } });
    return sessions.get(tabId);
  }
  const fresh = session => session.ready && session.save && clock() - session.observedAt >= 0 && clock() - session.observedAt <= 1500;
  function connectionView(session) {
    const now = clock(), ageMs = Number.isFinite(session.observedAt) ? Math.max(0, now - session.observedAt) : null;
    const receivedAgeMs = session.counterReceivedAt ? Math.max(0, now - session.counterReceivedAt) : null;
    const reason = !session.port ? 'PORT_DISCONNECTED' : !session.save ? 'WAITING_SNAPSHOT' :
      !sourceAllowed(session) ? 'SOURCE_UNVERIFIED' : !session.ready ? 'GAME_NOT_READY' :
      now < session.observedAt ? 'CLOCK_CHANGED' : ageMs > 1500 ? 'COUNTER_DELAYED' : session.pageVisible === false ? 'PAGE_HIDDEN' : null;
    return { status: reason ? 'waiting' : 'live', reason, ageMs, receivedAgeMs,
      message: reason ? (activity.view(session.tabId).enabled ? '计数暂未就绪，后台保活保持开启；跳图等待恢复' : '等待实时计数恢复') : '实时计数已连接' };
  }
  function routeView(session, connection) {
    const route = session.controller.view();
    return connection.status === 'waiting' && route.status === 'armed'
      ? { ...route, stage: 'waiting-link', message: connection.message } : route;
  }
  const counter = session => session.liveCounter || ({ wildN: session.save?.wildN ?? null,
    effectiveWildN: session.save ? effectiveWildN(session.save) : null, observedAt: session.observedAt });
  const snapshotFresh = session => fresh(session) && clock() - session.saveAt >= 0 && clock() - session.saveAt <= 1500 &&
    session.save.wildN === counter(session).wildN;
  function state(session) {
    const connection = connectionView(session);
    return { type: 'STATE', payload: fresh(session) ? session.payload : null,
      counter: counter(session), autoRoute: routeView(session, connection), autoCollect: collectionView(session), connection, actionError: session.actionError,
      history, historyError, backgroundActivity: backgroundView(session), panelPosition, panelPositionReady,
      pluginUpdate: pluginUpdater.view(),
      compatibility: session.compatibility || { status: sourceBuiltIn(session.sourceId) ? 'built-in' : session.sourceId ? 'unknown' : 'waiting',
        sourceId: session.sourceId, message: sourceBuiltIn(session.sourceId) ? '当前构建已内置验证' : session.sourceId ? '新构建尚未验证，可点击检测逻辑' : '等待识别游戏脚本' },
      status: initError || session.error ? 'error' : !planner ? 'loading' : fresh(session) ? 'live' :
        session.sourceId && !sourceAllowed(session) ? 'unsupported' : 'waiting',
      message: initError || session.error || (!planner ? '正在载入预测引擎' : fresh(session) ? '实时连接' :
        session.sourceId && !sourceAllowed(session) ? '游戏脚本构建尚未验证，已停止预测（' + session.sourceId + '）' : '请刷新游戏页，等待脚本识别和实时连接') };
  }
  function publish(session, counterOnly = false) {
    const message = state(session);
    const full = !counterOnly || session.publishedPayload !== message.payload || session.publishedStatus !== message.status;
    session.publishedPayload = message.payload; session.publishedStatus = message.status;
    if (!full) { message.type = 'COUNTER'; delete message.payload; delete message.pluginUpdate; }
    for (const [port, tabId] of panels) if (tabId === session.tabId) safePost(port, message);
  }
  function bridge(session) {
    sendSourceGrant(session);
    const connection = connectionView(session), live = connection.status === 'live', counts = counter(session);
    const activeBefore = session.controller.active();
    if (session.linkStatus && session.linkStatus !== connection.status && (activeBefore || activity.view(session.tabId).enabled)) {
      record(session, live ? 'link-restored' : 'link-waiting', live ? '实时计数已恢复，继续核对当前重进窗口' : connection.message,
        { errorCode: connection.reason || 'COUNTER_RECOVERED', counterAgeMs: connection.ageMs,
          receivedAgeMs: connection.receivedAgeMs, ready: session.ready === true,
          pageVisible: session.pageVisible, portConnected: !!session.port });
    }
    session.linkStatus = connection.status;
    session.controller.heartbeat({ clientId: session.clientId, trainerKey: trainerKey(session.save),
      ready: live, wildN: counts.wildN, effectiveWildN: counts.effectiveWildN });
    advanceCollection(session);
    observeRoute(session);
    desktopNotices.observe({ tabId: session.tabId, connection, route: session.controller.view(),
      backgroundEnabled: activity.view(session.tabId).enabled === true });
    if (session.port) safePost(session.port, { kind: 'command', command: session.controller.command(session.clientId),
      autoRoute: routeView(session, connection), connection, backgroundActivity: backgroundView(session),
      collectionDismiss: session.autoCollect.enabled && live && snapshotFresh(session) && sourceAllowed(session)
        ? { clientId: session.clientId, trainerKey: trainerKey(session.save), sourceId: session.sourceId, at: clock() } : null });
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
  function collectionView(session) {
    const mode = session.autoCollect;
    return { enabled: mode.enabled, status: mode.status, message: mode.message,
      targetName: mode.current?.name || null, rounds: mode.rounds };
  }
  function collectionStatus(session, status, message) {
    Object.assign(session.autoCollect, { status, message });
  }
  function stopCollection(session, message = '自动追踪已关闭') {
    const mode = session.autoCollect;
    if (mode.current?.commandId && session.controller.active()?.id === mode.current.commandId) {
      session.controller.cancel(message); observeRoute(session);
    }
    mode.enabled = false; mode.current = null; mode.resetRoute = false;
    mode.excluded.clear(); mode.nextAttemptAt = 0;
    collectionStatus(session, 'off', message);
  }
  function retryCollection(session, message, block = true) {
    const mode = session.autoCollect;
    if (block && mode.current?.key) mode.excluded.add(mode.current.key);
    while (mode.excluded.size > 256) mode.excluded.delete(mode.excluded.values().next().value);
    mode.current = null; mode.resetRoute = false; mode.nextAttemptAt = clock() + 2000;
    // A new snapshot must produce the next list, rather than reuse the consumed flash.
    session.key = '';
    collectionStatus(session, 'retrying', message);
  }
  function advanceCollection(session) {
    const mode = session.autoCollect;
    if (!mode.enabled || session.collectorBusy) return;
    session.collectorBusy = true;
    try {
      if (session.save && mode.owner && trainerKey(session.save) !== mode.owner) {
        stopCollection(session, '游戏账号已变化，自动追踪已关闭'); return;
      }
      if (installLock) { stopCollection(session, '正在安装插件更新，自动追踪已关闭'); return; }
      if (!planner || typeof planner.hasShinyDex !== 'function' ||
          !sourceAllowed(session) || connectionView(session).status !== 'live' || !snapshotFresh(session)) {
        collectionStatus(session, 'waiting-link', '等待实时计数恢复后继续自动追踪'); return;
      }
      mode.owner ||= trainerKey(session.save);
      const save = session.save, battle = save.adv?.battle;
      let current = mode.current;
      if (current && planner.hasShinyDex(save, current.id)) {
        if (session.controller.active()?.id === current.commandId) session.controller.cancel('目标已入图鉴，准备下一轮');
        ++mode.rounds;
        record(session, 'completed', `${current.name}已入闪光图鉴，准备追踪下一个目标`,
          { id: current.commandId, targetId: current.id, targetName: current.name, n: current.n, stage: 'dex-confirmed' });
        mode.current = current = null; mode.resetRoute = false; mode.excluded.clear(); mode.nextAttemptAt = 0;
        session.key = '';
      }
      const targetBattle = current && battle?.kind === 'wild' && Number(battle.wk) === current.n;
      if (current && (targetBattle || battle?.enemies?.some(enemy => enemy.shiny))) {
        collectionStatus(session, 'waiting-capture', `正在等待${current.name}的捕捉结果`); return;
      }
      if (session.backgroundReady !== true) {
        collectionStatus(session, 'waiting-link', '等待游戏弹窗或离线结算结束后继续'); return;
      }
      // A normal capture is synchronous with the battle settlement. The raw
      // counter alone cannot certify a catch while that battle is still active.
      if (current && save.wildN > current.n) {
        retryCollection(session, `${current.name}尚未入图鉴，正在按新计数重新选择`); return;
      }
      if (mode.resetRoute) {
        mode.resetRoute = false; mode.current = current = null; mode.nextAttemptAt = 0; session.key = '';
      }
      const capture = save.adv?.capture;
      if (capture?.on !== true || capture?.shiny !== true) {
        if (current && session.controller.active()?.id === current.commandId) {
          session.controller.cancel('游戏自动捕捉闪光已关闭，暂停追踪');
          mode.resetRoute = true;
        }
        collectionStatus(session, 'waiting-settings', '请在游戏中开启自动捕捉和闪光捕捉'); return;
      }
      if (battle?.enemies?.some(enemy => enemy.shiny)) {
        collectionStatus(session, 'waiting-capture', '先等待当前闪光的捕捉结果'); return;
      }
      if (current) {
        const route = session.controller.view();
        if (route.id !== current.commandId) { stopCollection(session, '目标已被手动修改，自动追踪已关闭'); return; }
        if (['failed', 'missed', 'cancelled'].includes(route.status)) {
          retryCollection(session, '上一方案未完成，正在重新选择可用目标'); return;
        }
        collectionStatus(session, route.status === 'completed' ? 'waiting-capture' : 'tracking',
          route.status === 'completed' ? `已对齐${current.name}，等待遇敌和捕捉` : `正在追踪${current.name}，到点重进`);
        return;
      }
      if ([...sessions.values()].some(row => row.sourceJob)) {
        collectionStatus(session, 'waiting-link', '游戏逻辑正在检测，完成后继续自动追踪'); return;
      }
      if (clock() < mode.nextAttemptAt) return;
      const active = session.controller.active();
      if (active) { stopCollection(session, '已有手动目标，自动追踪已关闭'); return; }
      const context = guard(save, clock()) + '|' + Math.floor(clock() / 3600000);
      if (mode.excludedContext !== context) { mode.excluded.clear(); mode.excludedContext = context; }
      for (const key of mode.excluded) {
        try { if (JSON.parse(key)[2] < save.wildN) mode.excluded.delete(key); } catch { mode.excluded.delete(key); }
      }
      calculate(session, false, true);
      // Re-scan immediately on a new counter/Dex/condition list, but avoid
      // sorting an unchanged empty catalog four times per second.
      if (mode.scanKey === session.key && mode.status === 'empty') return;
      mode.scanKey = session.key;
      const selection = selectAutoTarget(session.payload, { rawCursor: save.wildN,
        entryCursor: effectiveWildN(save), excluded: mode.excluded });
      if (!selection) { collectionStatus(session, 'empty', '暂无可捕捉的未入图鉴目标，等待新计数'); return; }
      const { region, target, plan, key } = selection;
      const cursor = plan.actualAligned ? effectiveWildN(save) : null;
      const route = session.controller.arm({ ...plan, ...(cursor == null ? {} : { entryFrom: cursor, entryUntil: cursor }),
        targetId: target.id, targetName: target.name, regionName: region.name,
        guard: guard(save, clock()), sourceId: session.sourceId },
      { trainerKey: mode.owner, clientId: session.clientId });
      mode.current = { id: target.id, name: target.name, n: plan.n, key, commandId: route.id };
      session.actionError = null; interrupted = null;
      collectionStatus(session, route.status === 'completed' ? 'waiting-capture' : 'tracking',
        route.status === 'completed' ? `已对齐${target.name}，等待遇敌和捕捉` : `正在追踪${target.name}，到点重进`);
    } catch (error) {
      if (mode.current) retryCollection(session, '自动追踪暂未完成，正在重新选择方案');
      else {
        mode.nextAttemptAt = clock() + 2000;
        collectionStatus(session, 'error', '自动追踪等待重试：' + String(error?.message || error).slice(0, 160));
      }
    } finally { session.collectorBusy = false; }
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
        if (!fresh(session) || message.sourceId !== session.sourceId || !sourceAllowed(session))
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
    session.counterReceivedAt = clock();
    session.ready = message.ready === true && sourceAllowed(session);
    if (typeof message.pageVisible === 'boolean') session.pageVisible = message.pageVisible;
    if (typeof message.backgroundReady === 'boolean') session.backgroundReady = message.backgroundReady;
    session.liveCounter = { wildN, effectiveWildN: effective, observedAt: at };
    return true;
  }
  function collect(port, message) {
    const session = sessionFor(port.sender.tab.id);
    if (message?.type === 'hello') { safePost(port, { kind: 'hello' }); return; }
    if (message?.type === 'source-observed') {
      if (message.sourceId == null && message.clientId === session.clientId && session.port === port) {
        ++session.backgroundGeneration;
        void activity.release(session.tabId, '游戏脚本来源已变化，后台模式已关闭');
        stopSourceCheck(session); session.sourceId = null; session.sourceUrl = null; session.ready = false;
        session.payload = null; session.controller.cancel('游戏脚本来源不明确，旧方案已取消');
        if (session.autoCollect.enabled) session.autoCollect.resetRoute = true;
        bridge(session); publish(session); return;
      }
      if (!sourceObservation(session, port, message)) return;
      restoreSourceCheck(session); bridge(session); publish(session); return;
    }
    if (message?.type === 'source-ack') {
      if (session.port === port && message.clientId === session.clientId && certificateMatches(session) &&
          message.sourceId === session.sourceId && message.sourceUrl === session.sourceUrl &&
          message.sourceHash === session.sourceCertificate.sourceHash) {
        session.sourceAcknowledged = true; publish(session);
      }
      return;
    }
    if (message?.type === 'snapshot' && typeof message.text === 'string' && message.text.length <= 16 * 1024 * 1024) {
      let save; try { save = JSON.parse(message.text); } catch { return; }
      if (!save?.trainer || !Number.isSafeInteger(save.wildN) || save.wildN < 0 ||
        typeof message.clientId !== 'string' || trainerKey(save) !== message.trainerKey) return;
      if (!sourceObservation(session, port, message)) return;
      if (!Number.isFinite(Number(message.at)) || Number(message.at) < session.saveAt) return;
      session.port = port; session.clientId = message.clientId; session.save = save;
      session.saveAt = Number(message.at);
      observeCounter(session, { ...message, wildN: save.wildN, effectiveWildN: effectiveWildN(save) });
      restoreSourceCheck(session);
      bridge(session); schedule(session);
    } else if (message?.type === 'counter' && session.port === port && session.save &&
      message.clientId === session.clientId && message.trainerKey === trainerKey(session.save)) {
      if (!sourceObservation(session, port, message)) return;
      if (!observeCounter(session, message)) return;
      bridge(session); publish(session, true);
      if (!['armed', 'dispatching'].includes(session.controller.view().status) && session.key &&
        session.save.wildN === counter(session).wildN) schedule(session);
    } else if (message?.type === 'result' && typeof message.id === 'string') routeResult(session, message);
  }
  async function ui(port, message) {
    const session = sessionFor(panels.get(port));
    const action = message?.type;
    if (action === 'CHECK_UPDATE') {
      checkPluginUpdates(true);
      safePost(port, { type: 'UPDATE_STATE', pluginUpdate: pluginUpdater.view() });
      return;
    }
    if (action === 'OPEN_UPDATER') {
      try { await openUpdater(); }
      catch { safePost(port, { type: 'UPDATE_STATE', pluginUpdate: { ...pluginUpdater.view(), error: '无法打开更新页面，请重试', message: '无法打开更新页面，请重试', status: 'error' } }); }
      return;
    }
    if (action === 'CHECK_SOURCE') {
      const requestId = typeof message.requestId === 'string' && message.requestId.length > 0 && message.requestId.length <= 160 ? message.requestId : null;
      if (!requestId) { safePost(port, { type: 'CHECK_SOURCE_RESULT', requestId, ok: false, message: '检测请求无效，请重试' }); return; }
      const result = await checkSource(session);
      safePost(port, { type: 'CHECK_SOURCE_RESULT', requestId, ok: result.ok === true, code: result.code, message: result.message });
      return;
    }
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
    if (!['ARM', 'CANCEL', 'REFRESH', 'BACKGROUND', 'AUTO_COLLECT'].includes(action)) return;
    const requestId = typeof message.requestId === 'string' && message.requestId.length <= 160 ? message.requestId : null;
    const prior = requestId && session.actionResponses.get(requestId);
    if (prior) { safePost(port, { ...prior, autoRoute: session.controller.view(),
      actionError: session.actionError, history, historyError, backgroundActivity: backgroundView(session), autoCollect: collectionView(session) }); return; }
    const pending = requestId && session.pendingActions.get(requestId);
    if (pending) { pending.add(port); return; }
    const waitingPorts = new Set([port]);
    let backgroundGeneration = null;
    if (requestId) session.pendingActions.set(requestId, waitingPorts);
    function reply(ok, messageText) {
      const response = { type: 'ACTION_RESULT', requestId, action, ok, message: messageText,
        autoRoute: session.controller.view(), actionError: session.actionError, history, historyError,
        backgroundActivity: backgroundView(session), autoCollect: collectionView(session) };
      if (requestId) {
        session.actionResponses.set(requestId, response);
        if (session.actionResponses.size > 50) session.actionResponses.delete(session.actionResponses.keys().next().value);
      }
      if (requestId) session.pendingActions.delete(requestId);
      for (const receiver of waitingPorts) safePost(receiver, response);
    }
    try {
      if (installLock && (action === 'ARM' || ['BACKGROUND', 'AUTO_COLLECT'].includes(action) && message.enabled === true))
        throw new Error('插件正在安装更新，完成后请重新选择目标和开启后台模式');
      if (action === 'ARM' || action === 'CANCEL') stopCollection(session, '已手动操作目标，自动追踪已关闭');
      if (action === 'AUTO_COLLECT') {
        if (typeof message.enabled !== 'boolean') throw new Error('自动追踪参数无效');
        session.actionTouched = true; session.actionError = null; interrupted = null;
        if (!message.enabled) stopCollection(session);
        else if (!session.autoCollect.enabled) {
          for (const other of sessions.values()) if (other !== session && other.autoCollect.enabled) {
            stopCollection(other, '已在另一游戏页面开启自动追踪'); publish(other, true);
          }
          if (session.controller.active()) {
            session.controller.cancel('已启用自动追踪，原手动目标已停止'); observeRoute(session);
          }
          Object.assign(session.autoCollect, { enabled: true, status: 'selecting', message: '正在优先选择未入图鉴的稀有目标',
            rounds: 0, owner: session.save ? trainerKey(session.save) : null, current: null,
            nextAttemptAt: 0, resetRoute: false, scanKey: null, excludedContext: null });
          session.autoCollect.excluded.clear();
          session.key = '';
        }
        schedule(session);
      } else if (action === 'CANCEL') { session.actionTouched = true; session.actionError = null; interrupted = null; session.controller.cancel(); schedule(session); }
      else if (action === 'ARM') {
        session.actionTouched = true;
        if ([...sessions.values()].some(row => row.sourceJob)) throw new Error('游戏逻辑正在检测，请完成后再设置目标');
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
        if (message.enabled && [...sessions.values()].some(row => row.sourceJob)) throw new Error('游戏逻辑正在检测，请完成后再开启后台保持活跃');
        if (message.enabled && (!session.save || !session.ready || !sourceAllowed(session) || session.pageVisible !== true || session.backgroundReady !== true))
          throw new Error('请先回到游戏页面，等待离线结算和弹窗结束，再开启后台保持活跃');
        backgroundGeneration = ++session.backgroundGeneration;
        const owner = session.clientId;
        const ownerSource = session.sourceId, ownerUrl = session.sourceUrl, ownerDocument = session.documentId;
        session.backgroundFailure = null;
        const result = await activity.set(session.tabId, message.enabled);
        if (backgroundGeneration !== session.backgroundGeneration) { reply(false, '该后台操作已被更新的操作取代'); return; }
        if (message.enabled && (session.clientId !== owner || session.sourceId !== ownerSource ||
            session.sourceUrl !== ownerUrl || session.documentId !== ownerDocument)) {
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
        : action === 'BACKGROUND' ? backgroundView(session).message : action === 'AUTO_COLLECT' ? collectionView(session).message : '已重新计算。');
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
        if (session?.port === port) {
          ++session.sourceGeneration; session.sourceJob?.controller.abort(); session.sourceJob = null;
          session.cachedCheckKey = null; session.ready = false; session.port = null;
          bridge(session); publish(session);
        }
      });
    } else if (port.name === 'shiny-ui') {
      panels.set(port, port.sender.tab.id); publish(sessionFor(port.sender.tab.id));
      checkPluginUpdates(false);
      port.onMessage.addListener(message => { void ui(port, message); });
      port.onDisconnect.addListener(() => panels.delete(port));
    }
  });
  chrome.action?.onClicked.addListener(tab => { if (Number.isInteger(tab.id)) chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_PANEL' }).catch(() => {}); });
  chrome.tabs?.onRemoved?.addListener(tabId => {
    desktopNotices.remove(tabId);
    const session = sessions.get(tabId);
    if (session) stopSourceCheck(session);
    void activity.release(tabId, '游戏页面已关闭');
    if (session?.controller.active()) { session.controller.cancel('游戏页已关闭，旧目标已停止'); observeRoute(session); }
    sessions.delete(tabId);
  });
  const timer = interval(() => {
    if (installLock && clock() - installLock.at > 300000) installLock = null;
    for (const session of sessions.values()) { bridge(session); publish(session, true); }
    if (panels.size && clock() >= nextUpdatePoll) {
      nextUpdatePoll = clock() + 60000; checkPluginUpdates(false);
    }
  }, 250);
  void flushUpdateReload();
  return { sessions, activity, historyReady, positionReady, history: () => history, stop() {
    clear(timer); pluginUpdater.stop(); desktopNotices.stop(); for (const session of sessions.values()) stopSourceCheck(session); return activity.stop();
  } };
}
