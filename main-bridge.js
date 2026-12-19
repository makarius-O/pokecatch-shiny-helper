/* Live observation, ordinary chapter entry, and dismissal of game popups. */
(function () {
  'use strict';
  var CHANNEL = 'pclab-shiny-standalone-v1';
  var shared = globalThis.PCLabRouteShared, ui = globalThis.PCLabUINavigation;
  var runtime = null, plan = null, navigation = null, verifying = null, suspendedPlan = null;
  var clientId = crypto.randomUUID(), seen = new Set(), lastContact = 0;
  var hostConnectionLive = false;
  var lastSnapshot = 0, lastSnapshotKey = '', sourceCheckedAt = 0, observedSource = null, observedSourceUrl = null;
  var sourceGrant = null, lastSourceNotice = '', lastSourceNoticeAt = 0;
  var guardCache = { save: null, at: 0, value: null }, snapshotOwner = null;
  var lastCounterAt = 0, lastCounterKey = '', pollTimer = null, pollDue = null;
  var backgroundEnabled = false, lastActivityPulse = 0;
  var dismissedCollectionModals = new WeakSet();
  var nativeFreeze = Object.freeze, restoreTimer = null, notice = null;
  function send(kind, fields) {
    window.postMessage(Object.assign({ channel: CHANNEL, kind: kind, clientId: clientId }, fields), location.origin);
  }
  function sourceId() {
    var at = Date.now();
    if (at - sourceCheckedAt < 1000) return observedSource;
    sourceCheckedAt = at;
    var gameOrigins = ['https://pokecatch-online.app', 'https://pokecatch-online.pages.dev', 'https://pokecatch-online.netlify.app'];
    function bundleName(value, sameOrigin) {
      if (!value) return null;
      try {
        var url = new URL(value, location.href || location.origin + '/');
        if (gameOrigins.indexOf(url.origin) < 0 || sameOrigin && url.origin !== location.origin) return null;
        var match = /^\/bundle\/(app\.[a-f0-9]+\.js)$/i.exec(url.pathname);
        return match ? { id: match[1], url: url.href } : null;
      } catch (error) { return null; }
    }
    function uniqueNames(urls, sameOrigin) {
      var hits = urls.map(function (url) { return bundleName(url, sameOrigin); }).filter(Boolean);
      return Array.from(new Map(hits.map(function (hit) { return [hit.id + '|' + hit.url, hit]; })).values());
    }
    // An actual app script takes precedence over fetch/prefetch history. Never
    // choose a known older build merely because it also appears in that history.
    var urls = Array.from(document.scripts || []).map(function (script) { return script.src || ''; });
    var scripts = uniqueNames(urls, true);
    // Supported mirror pages can load their app from another explicit game origin.
    if (!scripts.length) scripts = uniqueNames(urls, false);
    if (scripts.length) {
      observedSource = scripts.length === 1 ? scripts[0].id : null;
      observedSourceUrl = scripts.length === 1 ? scripts[0].url : null;
      return observedSource;
    }
    // Blob bootstraps have no app script.src. Only one unambiguous /bundle/app
    // path from an explicit game origin may identify their source.
    var resources = [];
    try { resources = performance.getEntriesByType('resource').map(function (entry) { return entry.name; }); } catch (error) {}
    var names = uniqueNames(resources, false);
    observedSource = names.length === 1 ? names[0].id : null;
    observedSourceUrl = names.length === 1 ? names[0].url : null;
    return observedSource;
  }
  function state() { return runtime && runtime.Game.S; }
  function trainerKey(save) { return save && save.trainer ? String(save.trainer.since == null ? '' : save.trainer.since) + ':' + String(save.trainer.id == null ? '' : save.trainer.id) : null; }
  function ready(save) {
    var support = globalThis.PCLabSourceSupport;
    var source = sourceId(), builtIn = support && (support.isBuiltIn ? support.isBuiltIn(source) : support.supports(source));
    var granted = sourceGrant && sourceGrant.sourceId === source && sourceGrant.sourceUrl === observedSourceUrl &&
      sourceGrant.clientId === clientId;
    return !!(shared && ui && runtime && save && save.trainer && save.adv && Number.isSafeInteger(save.wildN) &&
      !(runtime.TabLock && runtime.TabLock.lost) && (builtIn || granted));
  }
  function currentGuard(save, at, force) {
    if (force || guardCache.save !== save || at - guardCache.at >= 100 || guardCache.value == null) {
      guardCache = { save: save, at: at, value: shared.guard(save, at) };
    }
    return guardCache.value;
  }
  function backgroundReady(save) {
    return ready(save) && !document.hidden && !(runtime.CatchUp && (runtime.CatchUp.busy || runtime.CatchUp.launching || runtime.CatchUp.held || runtime.CatchUp.pending)) &&
      !document.querySelector('#modal-root.open, .sleep-fx, .capture-sequence') && !document.documentElement.classList.contains('sleeping');
  }
  function dismissCollectionModal(request, save, at) {
    if (!request || request.clientId !== clientId || request.trainerKey !== trainerKey(save) ||
        request.sourceId !== sourceId() || !Number.isFinite(request.at) || at < request.at || at - request.at > 1500 ||
        !hostConnectionLive || !ready(save) || document.hidden ||
        runtime.CatchUp && (runtime.CatchUp.busy || runtime.CatchUp.launching) ||
        document.querySelector('.sleep-fx, .capture-sequence') || document.documentElement.classList.contains('sleeping')) return;
    var root = document.querySelector('#modal-root.open'), modal = root && root.querySelector(':scope > .modal');
    if (!modal || dismissedCollectionModals.has(modal)) return;
    var usable = function (button) {
      return button && button.isConnected !== false && !button.disabled && !button.hidden &&
        button.getAttribute('aria-disabled') !== 'true' && button.getClientRects().length;
    };
    var label = function (button) {
      return String(button.textContent || button.getAttribute('aria-label') || '').trim().toLocaleLowerCase()
        .replace(/\s+/g, ' ').replace(/[!！。.…]+$/g, '').trim();
    };
    var cancelLabel = /^(?:取消(?:操作)?|关闭|返回|稍后|暂不|不了|不|annuler|fermer|retour|plus tard|non|cancel|close|back|later|not now|no)$/;
    var closeLabel = /^(?:关闭|fermer|close|×|✕|✖|x)$/;
    var close = Array.from(modal.querySelectorAll('button.dc-x, button.modal-close, button[aria-label]'))
      .find(function (button) { return usable(button) && (button.classList.contains('dc-x') ||
        button.classList.contains('modal-close') || closeLabel.test(label(button))); });
    var actions = Array.from(modal.querySelectorAll('.modal-actions > button')).filter(usable);
    var cancel = actions.find(function (button) { return cancelLabel.test(label(button)); });
    if (close || cancel) (close || cancel).click();
    // The game's own backdrop handler dismisses ordinary modals without
    // accepting their action. It also covers languages without a close label.
    if (root.classList.contains('open') && root.contains(modal)) root.click();
    if (root.classList.contains('open') && root.contains(modal)) {
      // Mandatory save selection, purchases and destructive confirmations are
      // not acknowledgements. Never turn "dismiss" into such a decision.
      var ackLabel = /^(?:继续|确定|知道了|明白了|好的?|太棒了|完成|收到|continuer|compris|super|génial|légendaire|ok(?:ay)?|continue|got it|great|awesome|done)$/;
      var passiveCeremony = modal.querySelector('.badge-get, .hof');
      var decision = /(?:删除|销毁|购买|付款|支付|覆盖|替换|supprimer|détruire|acheter|payer|remplacer|delete|destroy|purchase|payment|overwrite|replace)/i.test(modal.textContent || '');
      if (actions.length !== 1 || modal.querySelector('input, select, textarea') ||
          modal.matches('.cl-modal, .up-modal, .tab-modal') ||
          decision || !(ackLabel.test(label(actions[0])) || passiveCeremony)) return;
      dismissedCollectionModals.add(modal);
      actions[0].click();
    } else dismissedCollectionModals.add(modal);
    counter(at); snapshot(true);
  }
  function counter(at) {
    var save = state(), source = sourceId(), live = ready(save);
    var sourceNotice = JSON.stringify([source, observedSourceUrl]);
    if (sourceNotice !== lastSourceNotice || at - lastSourceNoticeAt >= 1000) {
      lastSourceNotice = sourceNotice; lastSourceNoticeAt = at;
      send('source-observed', { sourceId: source, sourceUrl: observedSourceUrl, at: at });
    }
    var wildN = save ? save.wildN : null, effective = save && shared ? shared.effectiveWildN(save) : null;
    var available = backgroundReady(save);
    var trainer = trainerKey(save), key = JSON.stringify([trainer, source, live, wildN, effective, !document.hidden, available]);
    if (key === lastCounterKey && at - lastCounterAt < 250) return;
    lastCounterKey = key; lastCounterAt = at;
    send('counter', { trainerKey: trainer, ready: live, wildN: wildN, effectiveWildN: effective, sourceId: source, sourceUrl: observedSourceUrl, at: at,
      pageVisible: !document.hidden, backgroundReady: available });
  }
  function result(command, status, extras) {
    send('result', Object.assign({ id: command.id, revision: command.revision || 0, trainerKey: command.trainerKey,
      status: status, sourceId: sourceId(), execution: 'chapter-api' }, extras));
  }
  function showNotice(message) {
    if (!document.body) return;
    if (!notice) {
      notice = document.createElement('div'); notice.id = 'pclab-route-notice'; notice.setAttribute('role', 'alert');
      notice.style.cssText = 'position:fixed;left:16px;right:16px;bottom:18px;z-index:2147483647;max-width:600px;margin:auto;padding:12px 16px;border:1px solid #eab308;border-radius:8px;background:#17202c;color:#fff;font:14px/1.6 sans-serif;box-shadow:0 4px 20px #0008';
      document.body.appendChild(notice);
    }
    notice.textContent = message + ' 已停止跳图方案。';
  }
  function clearNotice() { if (notice) { notice.remove(); notice = null; } }
  function cancelNavigation() {
    var active = navigation; navigation = null; plan = null; suspendedPlan = null;
    if (active) active.controller.abort();
  }
  function fail(command, message) {
    seen.add(command.id); cancelNavigation(); verifying = null;
    result(command, 'failed', { message: message, aligned: false, nodesVerified: false }); showNotice(message);
  }
  function snapshot(force, capturedText, capturedAt) {
    var save = state(), at = capturedAt == null ? Date.now() : capturedAt, source = sourceId(), live = ready(save);
    var owner = live ? trainerKey(save) + '|' + source : null;
    if (owner && owner !== snapshotOwner) force = true;
    if (!force && at - lastSnapshot < 100) return;
    var battle = save && save.adv && save.adv.battle;
    var key = JSON.stringify([live, source, save && save.wildN, save && save.adv && save.adv.chapter,
      save && save.adv && save.adv.node, battle && battle.wk, battle && battle.kind,
      battle && battle.enemies && battle.enemies.map(function (enemy) { return [enemy.id, enemy.shiny]; }),
      live ? currentGuard(save, at, force) : '', plan && plan.id, verifying && verifying.command.id]);
    if (!force && key === lastSnapshotKey && at - lastSnapshot < 1000) return;
    var text = capturedText == null ? null : capturedText;
    if (text == null && save && save.trainer) { try { text = JSON.stringify(save); } catch (error) {} }
    lastSnapshot = at; lastSnapshotKey = key;
    if (text != null) snapshotOwner = owner;
    send('snapshot', { text: text, trainerKey: trainerKey(save), ready: live, wildN: save ? save.wildN : null,
      effectiveWildN: save && shared ? shared.effectiveWildN(save) : null, sourceId: source, sourceUrl: observedSourceUrl, at: at,
      pageVisible: !document.hidden, backgroundReady: backgroundReady(save) });
  }
  function validCommand(command, save) {
    return command && typeof command.id === 'string' && command.clientId === clientId &&
      command.trainerKey === trainerKey(save) && /^(kanto|johto|hoenn|sinnoh|unova|kalos)$/.test(command.reg) &&
      Number.isSafeInteger(command.chapter) && command.chapter >= 0 && Number.isSafeInteger(command.n) &&
      Number.isSafeInteger(command.checkedHour) && command.checkedHour >= 0 &&
      Number.isSafeInteger(command.revision) && command.revision >= 0 &&
      Number.isSafeInteger(command.entryFrom) && Number.isSafeInteger(command.entryUntil) && command.entryFrom >= 0 &&
      command.entryUntil >= command.entryFrom && command.n >= command.entryUntil && typeof command.guard === 'string';
  }
  function ownedCommand(command) {
    return command && typeof command.id === 'string' && command.id.length > 0 && command.clientId === clientId;
  }
  function rejectCommand(command, message) {
    seen.add(command.id);
    result(command, 'failed', { message: message, aligned: false, nodesVerified: false });
    showNotice(message);
  }
  function requireCurrentHour(command, token, save, at) {
    const hour = Math.floor(at / 3600000);
    if (command.checkedHour === hour) return;
    if (!token.rechecking) {
      token.rechecking = true; token.recheckAt = at;
      result(command, 'recheck', { text: JSON.stringify(save), wildN: save.wildN, at: at, currentHour: hour });
    }
    const error = new Error('整点核验中'); error.code = 'PCLP_RECHECK'; throw error;
  }
  function check(command, token, finalAction) {
    var save = state(), at = Date.now();
    if (navigation !== token || token.controller.signal.aborted) { var cancelled = new Error('已取消方案'); cancelled.name = 'AbortError'; throw cancelled; }
    if (!ready(save) || !validCommand(command, save)) throw new Error('实时连接或账号已变化，请重选方案');
    if (runtime.CatchUp && (runtime.CatchUp.busy || runtime.CatchUp.launching || runtime.CatchUp.held || runtime.CatchUp.pending))
      throw new Error('游戏正在离线结算或校验时间，旧目标已停止，请结束后重新选择');
    if (currentGuard(save, at, finalAction || !token.guardChecked) !== command.guard) throw new Error('图鉴、树果或时段已变化，请重选方案');
    token.guardChecked = true;
    var entry = shared.effectiveWildN(save), adv = save.adv;
    if (entry > command.entryUntil) throw new Error('已错过重进计数，请重选方案');
    if (finalAction && entry < command.entryFrom) throw new Error('尚未到重进计数');
    if (document.hidden || (runtime.TabLock && runtime.TabLock.lost)) throw new Error('游戏标签页未在运行，请重选方案');
    if (adv.event || adv.zone || adv.league || adv.tower || adv.pending || command.chapter > adv.unlocked) throw new Error('当前状态无法进入目标章节');
    if (adv.battle && adv.battle.enemies && adv.battle.enemies.some(function (enemy) { return enemy.shiny; })) throw new Error('正在遇到闪光，请先处理当前战斗');
    if (!hostConnectionLive || at - lastContact > 1500 || at < lastContact) {
      var waiting = new Error('等待实时计数恢复，暂不点击'); waiting.code = 'PCLP_WAIT'; throw waiting;
    }
    requireCurrentHour(command, token, save, at);
    return { save: save, entry: entry };
  }
  function start(command) {
    cancelNavigation(); clearNotice(); plan = command;
    var token = { command: command, controller: new AbortController(), before: null }; navigation = token;
    var navigator = ui.create({ document: document, getState: state, getRuntime: function () { return runtime; }, externalPolling: true }); token.navigator = navigator;
    navigator.run(command, {
      signal: token.controller.signal,
      check: function (finalAction) { return check(command, token, finalAction); },
      due: function () { return shared.effectiveWildN(state()) >= command.entryFrom; },
      prepared: function () {
        result(command, 'prepared', { chapter: command.chapter, wildN: state().wildN });
      },
      beforeClick: function (button, checked) {
        token.before = checked; seen.add(command.id); plan = null;
        result(command, 'dispatching', { chapter: command.chapter, entryN: token.before.entry, wildN: token.before.save.wildN });
      },
      afterClick: function () {
        var after = state(), before = token.before;
        if (!before || after !== before.save || after.adv.chapter !== command.chapter || after.adv.node !== 0 ||
            after.adv.battle || after.wildN !== before.entry || !Array.isArray(after.adv.nodes) || !after.adv.nodes.length) throw new Error('章节跳转结果与方案不同');
        // Capture the ordinary chapter API's synchronous result before the
        // next game tick can advance the generated route.
        var at = Date.now(), text = JSON.stringify(after); navigation = null; verifying = { command: command, at: at };
        result(command, 'verify', { chapter: after.adv.chapter, entryN: before.entry, wildN: after.wildN, text: text });
        counter(at); snapshot(true, text, at);
      }
    }).catch(function (error) {
      if (navigation !== token) return;
      if (error.code === 'PCLP_WAIT') { cancelNavigation(); suspendedPlan = command; }
      else if (error.code !== 'PCLP_RECHECK') fail(command, error.message || '章节跳转失败');
    });
    schedulePoll();
  }
  function tick() {
    if (verifying && Date.now() - verifying.at > 6000) fail(verifying.command, '落点核对超时');
    if (navigation && navigation.rechecking && Date.now() - navigation.recheckAt > 6000)
      fail(navigation.command, '整点核验结果未返回，旧目标已停止，请重新选择');
    if (suspendedPlan) {
      var save = state();
      if (!ready(save) || !validCommand(suspendedPlan, save)) fail(suspendedPlan, '实时连接或账号已变化，请重选方案');
      else if (shared.effectiveWildN(save) > suspendedPlan.entryUntil) fail(suspendedPlan, '已错过重进计数，请重选方案');
    }
    var due = navigation && plan && !navigation.rechecking && shared.effectiveWildN(state()) >= plan.entryFrom;
    if (navigation && plan && !navigation.rechecking) navigation.navigator.wake();
    // The awakened navigation resolves in the microtask queue. Let its final
    // guard and click finish before any full-save serialization can delay it.
    if (due && navigation && !navigation.rechecking && hostConnectionLive && Date.now() - lastContact <= 1500) return;
    var at = Date.now();
    if (backgroundEnabled && backgroundReady(state()) && at - lastActivityPulse >= 30000) {
      // A page event refreshes the game's AFK timer; it never moves the system
      // pointer, clicks a control, or changes the game's clock or save.
      lastActivityPulse = at;
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: false, cancelable: false, view: window }));
    }
    counter(at);
    snapshot(false);
  }
  function pollDelay() {
    var delay = 100;
    if (navigation && plan && !navigation.rechecking) {
      var remaining = plan.entryFrom - shared.effectiveWildN(state());
      delay = remaining <= 3 ? 8 : 25;
    }
    // One timer also services the lightweight heartbeat, without a separate
    // interval or an unbounded immediate-message loop.
    var heartbeatIn = lastCounterAt + 250 - Date.now();
    return heartbeatIn > 0 ? Math.min(delay, Math.max(4, heartbeatIn)) : delay;
  }
  function schedulePoll(delay) {
    delay = delay == null ? pollDelay() : delay;
    var due = Date.now() + delay;
    if (pollTimer != null && pollDue <= due) return;
    if (pollTimer != null) clearTimeout(pollTimer);
    pollDue = due;
    pollTimer = setTimeout(function () {
      pollTimer = null; pollDue = null;
      try { tick(); } catch (error) { if (plan || verifying) fail(plan || verifying.command, error.message || '实时连接异常'); }
      schedulePoll();
    }, delay);
  }
  window.addEventListener('message', function (event) {
    if (event.source !== window || event.origin !== location.origin) return;
    var m = event.data; if (!m || m.channel !== CHANNEL) return;
    if (m.kind === 'source-revoke') {
      if (m.clientId !== clientId) return;
      if (plan || suspendedPlan) seen.add((plan || suspendedPlan).id);
      sourceGrant = null; cancelNavigation(); verifying = null;
      counter(Date.now()); snapshot(true); return;
    }
    if (m.kind === 'source-grant') {
      sourceCheckedAt = 0; var actualSource = sourceId(), record = m.certificate;
      if (m.clientId !== clientId || m.sourceId !== actualSource || m.sourceUrl !== observedSourceUrl ||
          !record || record.sourceId !== actualSource || record.sourceUrl !== observedSourceUrl ||
          !globalThis.PCLabSourceSupport?.approve?.(record)) return;
      sourceGrant = { clientId: clientId, sourceId: actualSource, sourceUrl: observedSourceUrl };
      send('source-ack', { sourceId: actualSource, sourceUrl: observedSourceUrl, sourceHash: record.sourceHash, at: Date.now() });
      counter(Date.now()); snapshot(true); return;
    }
    if (m.kind === 'hello') { counter(Date.now()); snapshot(true); return; }
    if (m.kind === 'command') {
      lastContact = Date.now(); var command = m.command, save = state();
      hostConnectionLive = !!(m.connection && m.connection.status === 'live');
      backgroundEnabled = !!(m.backgroundActivity && m.backgroundActivity.enabled === true && m.backgroundActivity.status === 'on');
      if (!backgroundEnabled) lastActivityPulse = 0;
      dismissCollectionModal(m.collectionDismiss, save, lastContact);
      if (m.autoRoute && m.autoRoute.status === 'offline' && plan) fail(plan, '参谋台连接中断，请重选方案');
      if (!command) {
        if (m.connection && m.connection.status === 'waiting' && m.autoRoute && m.autoRoute.status === 'armed') {
          schedulePoll(0); return;
        }
        if (plan || suspendedPlan) seen.add((plan || suspendedPlan).id); cancelNavigation();
        if (m.autoRoute && (m.autoRoute.status === 'idle' || m.autoRoute.status === 'cancelled')) { verifying = null; clearNotice(); }
        return;
      }
      if (!ownedCommand(command) || seen.has(command.id) || (plan && plan.id === command.id &&
        (command.revision || 0) <= (plan.revision || 0)) ||
        verifying && verifying.command.id === command.id) return;
      if (!hostConnectionLive) return;
      if (!ready(save)) { rejectCommand(command, '游戏页尚未就绪或版本未适配，未执行跳图，请重新设置'); return; }
      if (!validCommand(command, save)) { rejectCommand(command, '目标、账号或重进计数无效，未执行跳图，请重新设置'); return; }
      if (verifying) { rejectCommand(command, '上一条跳图仍在核对，未接受新目标，请稍后重新设置'); return; }
      if (currentGuard(save, Date.now(), true) !== command.guard) {
        rejectCommand(command, '图鉴、树果或时段已变化，未执行跳图，请重选方案'); return;
      }
      result(command, 'accepted', { chapter: command.chapter, wildN: save.wildN });
      start(command);
    } else if (m.kind === 'verification' && verifying && m.id === verifying.command.id) {
      var completed = verifying.command; verifying = null;
      if (m.ok === true && m.aligned === true) {
        result(completed, 'completed', { aligned: true, nodesVerified: true, message: m.message || '已进入目标章节并核对闪光落点' });
        snapshot(true);
      } else fail(completed, m.message || '新地图落点未对齐');
    }
  });
  function restoreHook() { if (Object.freeze === captureFreeze) Object.freeze = nativeFreeze; if (restoreTimer) clearTimeout(restoreTimer); }
  function captureFreeze(value) {
    var frozen = Reflect.apply(nativeFreeze, this, arguments);
    try {
      // Observe the private registry before Game.load. Never invoke its APIs.
      if (value && typeof value.Game?.load === 'function' && typeof value.Game?.save === 'function' &&
          typeof value.Adventure?.setChapter === 'function' && Array.isArray(value.STORY?.CHAPTERS) &&
          value.CONFIG?.SAVE_KEY === 'gachamon-save-v1') { runtime = value; restoreHook(); }
    } catch (error) {}
    return frozen;
  }
  try { Object.freeze = captureFreeze; restoreTimer = setTimeout(restoreHook, 15000); } catch (error) { restoreHook(); }
  schedulePoll(0);
})();
