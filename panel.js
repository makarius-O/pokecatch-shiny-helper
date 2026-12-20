/* In-game shiny planner panel. Isolated world; all game actions go through the background port. */
(() => {
  'use strict';
  const REGION_NAMES = { kanto: '关都', johto: '城都', hoenn: '丰缘', sinnoh: '神奥', unova: '合众', kalos: '卡洛斯' };
  const number = value => typeof value === 'number' && Number.isFinite(value);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pct = value => number(value) ? `${Math.round(value * 10000) / 100}%` : '未知';
  const cursorOf = state => number(state.counter?.wildN) ? state.counter.wildN : state.payload?.wildN;
  const entryCursorOf = state => number(state.counter?.effectiveWildN) ? state.counter.effectiveWildN : cursorOf(state);
  const regionsOf = payload => Array.isArray(payload?.regionPlans) ? payload.regionPlans : [];
  const selectedRegion = state => {
    const regions = regionsOf(state.payload);
    return regions.find(region => region.key === state.regionKey) || regions.find(region => region.current)
      || regions.find(region => region.key === state.payload?.currentRegion?.key) || regions[0] || null;
  };
  const targetsOf = (region, query = '', hideRegistered = false) => {
    const needle = String(query).trim().toLocaleLowerCase();
    return (region?.targets || []).filter(target => target.available !== false && !(hideRegistered && target.shinyDexCaught === true) && (!needle
      || String(target.name || '').toLocaleLowerCase().includes(needle) || String(target.id) === needle.replace(/^#/, '')));
  };
  const boundsOf = plan => {
    const from = number(plan?.entryFrom) ? plan.entryFrom : plan?.enterAt;
    const until = number(plan?.entryUntil) ? plan.entryUntil : from;
    return number(from) && number(until) ? { from: Math.min(from, until), until: Math.max(from, until) } : null;
  };
  const entryStatus = (plan, cursor) => {
    const bounds = boundsOf(plan);
    if (plan?.actualAligned) return { text: '本趟已对齐', detail: '按当前路线继续', actionable: false };
    if (!bounds || !number(cursor)) return { text: '等待计数', detail: '重进窗口待确认', actionable: false };
    const detail = `${bounds.from}${bounds.until === bounds.from ? '' : `–${bounds.until}`} 重进`;
    if (plan?.unreachable || bounds.until < cursor || (number(plan?.n) && plan.n < cursor))
      return { text: '窗口已过', detail, actionable: false };
    return { text: cursor >= bounds.from ? '现在可重进' : `再打 ${bounds.from - cursor} 只重进`, detail, actionable: true };
  };
  const captureInfo = (plan, targetId) => {
    const detail = (plan?.captureDetails || []).find(item => Number(item.id) === Number(targetId));
    const hasDetails = !!plan?.captureDetails?.length;
    const probability = detail ? detail.captureProb : hasDetails ? null : plan?.captureProb;
    const percent = detail ? detail.catchPct : hasDetails ? null : plan?.catchPct;
    const ok = detail ? detail.catchOk : hasDetails ? null : plan?.catchOk;
    return { rate: number(probability) ? pct(probability) : number(percent) ? `${Math.round(percent * 100) / 100}%` : '未知',
      ok, text: ok === true ? '判定通过' : ok === false ? '判定失败' : '待确认',
      cls: ok === true ? 'pass' : ok === false ? 'fail' : 'unknown' };
  };
  const locationKey = plan => plan?.locationKey || `${plan?.gameChIdx}|${plan?.stepRaw || plan?.step || ''}|${plan?.areasKey || ''}`;
  const sameRoute = (a, b) => locationKey(a) === locationKey(b) && a.entryFrom === b.entryFrom
    && a.entryUntil === b.entryUntil && !!a.actualAligned === !!b.actualAligned;
  const alternativesOf = target => {
    const best = target.plan || target.best || {};
    let omitted = false;
    return (target.locations || []).filter(plan => {
      if (!omitted && sameRoute(plan, best)) { omitted = true; return false; }
      return true;
    });
  };
  const isRareTarget = target => {
    if (target?.familyPriorityExcluded ?? target?.plan?.familyPriorityExcluded ?? target?.best?.familyPriorityExcluded) return false;
    const family = target?.familyHasRare ?? target?.plan?.familyHasRare ?? target?.best?.familyHasRare;
    if (typeof family === 'boolean') return family;
    const index = target?.rarityIndex ?? target?.plan?.rarityIndex ?? target?.best?.rarityIndex;
    if (Number.isInteger(index)) return index >= 2 && index <= 5;
    return ['rare', 'legendary', 'unique', 'mega'].includes(target?.rarityKey ?? target?.plan?.rarityKey ?? target?.best?.rarityKey);
  };
  const priorityRoute = (plan, target, entryCursor, rawCursor) => {
    if (!plan || (plan.unreachable === true && plan.actualAligned !== true) || plan.available === false || !number(plan.n) || !number(rawCursor) || plan.n < rawCursor) return false;
    const detail = (plan.captureDetails || []).find(item => Number(item.id) === Number(target.id));
    if (detail?.catchOk !== true) return false;
    const form = (plan.forms || []).find(item => Number(item.id) === Number(target.id));
    const probability = plan.targetProbability ?? detail.p ?? form?.p ?? target.targetProbability;
    if (!number(probability) || probability <= 0 || probability > 1 || (number(detail.p) && detail.p <= 0) || (form && number(form.p) && form.p <= 0)) return false;
    return plan.actualAligned === true || entryStatus(plan, entryCursor).actionable;
  };
  const rankTargets = (region, query, entryCursor, rawCursor = entryCursor, hideRegistered = false) => {
    const seen = new Set(), promoted = [], ordinary = [];
    for (const target of targetsOf(region, query, hideRegistered)) {
      if (seen.has(String(target.id))) continue;
      seen.add(String(target.id));
      const best = target.plan || target.best || {};
      const passing = isRareTarget(target) ? [best, ...(target.locations || [])].find(plan => priorityRoute(plan, target, entryCursor, rawCursor)) : null;
      const plan = passing || best;
      const view = { ...target, plan, best: plan, targetProbability: plan.targetProbability ?? target.targetProbability, priority: !!passing };
      (view.priority ? promoted : ordinary).push(view);
    }
    return [...promoted, ...ordinary];
  };
  const targetViewKey = target => {
    const plan = target.plan || target.best || {};
    return JSON.stringify([target.id, !!target.priority, locationKey(plan), plan.n, plan.entryFrom, plan.entryUntil, !!plan.actualAligned, target.shinyDexCaught === true]);
  };
  const shinyDexHtml = value => value?.shinyDexCaught === true
    ? '<span class="dex-caught" title="闪光图鉴曾登记过此宝可梦；不代表当前仓库持有。">（已入图鉴）</span>' : '';
  function routeHtml(plan, target, region, cursor, enabled, alternative = false) {
    const status = entryStatus(plan, cursor), capture = captureInfo(plan, target.id);
    const chapter = String(plan.badge || plan.chapter || '').replace(/^[^·]*·\s*/, '');
    const probability = plan.targetProbability ?? target.targetProbability;
    const berry = plan.capBerryName || ({ 'razz-berry': '蔓莓果', 'golden-razz-berry': '金色蔓莓果', 'nanab-berry': '蕉香果', 'enigma-berry': '谜芝果' }[plan.capBerry]);
    const bounds = boundsOf(plan);
    return `<div class="route-content" data-entry-from="${esc(bounds?.from)}" data-entry-until="${esc(bounds?.until)}" data-n="${esc(plan.n)}" data-aligned="${!!plan.actualAligned}" data-unreachable="${!!plan.unreachable}"><div class="route-location"><strong>${esc(chapter || '章节待确认')}</strong><span>${esc(plan.step || plan.stepRaw || '路段待确认')}</span></div>`
      + `<div class="entry"><strong class="entry-text">${esc(status.text)}</strong><span class="entry-absolute">${esc(status.detail)}</span></div>`
      + `<div class="capture" title="捕捉判定按当前树果计算；仍需打赢战斗并满足游戏的捕捉设置。"><span>捕捉率 <b>${esc(capture.rate)}</b></span><span class="decision ${capture.cls}">${capture.text}</span></div>`
      + `<div class="route-note">${number(probability) && probability < 1 ? `形态 ${pct(probability)} · ` : ''}${plan.capMult > 1 ? `${esc(berry || '捕捉树果')} ×${esc(plan.capMult)}` : '无捕捉树果'}</div>`
      + (status.actionable ? `<button class="arm" type="button" data-action="arm" data-target="${esc(target.id)}" data-reg="${esc(region.key)}" data-n="${esc(plan.n)}" data-actionable="true" data-location="${esc(locationKey(plan))}"${enabled ? '' : ' disabled'}>${alternative ? '选此方案，到点重进' : '设为目标，到点重进'}</button>` : '') + '</div>';
  }
  function targetHtml(target, region, cursor, enabled, opened = new Set()) {
    const plan = target.plan || target.best || {}, alternatives = alternativesOf(target);
    const key = `${region.key}:${target.id}`;
    return `<article class="target${target.priority ? ' priority' : ''}" data-species="${esc(target.id)}"><div class="target-heading"><strong>${esc(target.name || `#${target.id}`)}${shinyDexHtml(target)}</strong><span class="target-meta">#${esc(target.id)} · ${plan.actualAligned ? '已对齐' : '预计'}</span></div>`
      + (target.priority ? '<div class="priority-badge">稀有家族·判定通过</div>' : '')
      + routeHtml(plan, target, region, cursor, enabled)
      + (alternatives.length ? `<details class="alternatives" data-route-details="${esc(key)}"${opened.has(key) ? ' open' : ''}><summary>其他方案（${alternatives.length}）</summary>${alternatives.map(other => `<div class="alternative">${routeHtml(other, target, region, cursor, enabled, true)}</div>`).join('')}</details>` : '')
      + '</article>';
  }
  const autoStatus = auto => {
    const a = auto || {}, status = a.status || 'idle';
    const labels = { idle: '未设置目标', cancelled: '已取消目标', armed: a.stage === 'waiting-link' ? '计数延迟，等待恢复' : a.stage === 'rechecking' ? '正在核验目标' : a.preparedAt != null ? '等待重进计数'
      : a.receivedAt != null ? '正在准备章节' : '等待游戏页确认', dispatching: '正在重进章节',
      completed: '已对齐路线', missed: '已错过窗口', failed: '本次重进失败' };
    return { status, label: labels[status] || status, canCancel: ['armed', 'dispatching', 'failed', 'missed'].includes(status),
      active: status === 'armed' || status === 'dispatching' };
  };
  const actionText = action => action === 'ARM' ? '设置目标' : action === 'CANCEL' ? '取消目标'
    : action === 'BACKGROUND' ? '切换后台模式' : action === 'AUTO_COLLECT' ? '切换自动追踪' : '重新计算';
  function beginAction(state, message, requestId, now) {
    return { ...state, busy: true, latestRequestId: requestId, unconfirmedRequest: null,
      pendingRequest: { requestId, action: message.type, at: now, targetId: message.targetId ?? null, enabled: message.enabled },
      message: `正在${actionText(message.type)}，等待确认…` };
  }
  function expireAction(state, now, reason) {
    const pending = state.pendingRequest;
    if (!pending || (!reason && now - pending.at < 10000)) return state;
    const message = reason || (pending.action === 'BACKGROUND' ? '切换后台模式结果未确认，请查看后台状态后重试。'
      : pending.action === 'AUTO_COLLECT' ? '自动追踪切换结果未确认，请核对开关状态后重试。' : `${actionText(pending.action)}结果未确认，请核对执行状态或取消后重选。`);
    return { ...state, busy: false, pendingRequest: null, unconfirmedRequest: pending,
      [pending.action === 'BACKGROUND' ? 'backgroundActionError' : pending.action === 'AUTO_COLLECT' ? 'autoCollectActionError' : 'localActionError']:
        { ...pending, code: reason ? 'CONNECTION_LOST' : 'ACK_TIMEOUT', at: now, message }, message };
  }
  function reduceMessage(state, message) {
    const result = message.type === 'ACTION_RESULT';
    const pending = state.pendingRequest || state.unconfirmedRequest;
    // Replies from an older operation must not replace a newer task or clear
    // its pending indicator. Normal live data is not an action acknowledgement.
    if (result && (!pending || message.requestId !== pending.requestId || message.action !== pending.action)) return state;
    const next = { ...state };
    if (message.type === 'STATE') {
      if (Object.prototype.hasOwnProperty.call(message, 'payload')) next.payload = message.payload;
      next.awaitingState = false;
    }
    if (message.connection && ['live', 'waiting'].includes(message.connection.status)) next.connection = message.connection;
    if (message.counter && (!state.counter || !number(state.counter.observedAt)
      || !number(message.counter.observedAt) || message.counter.observedAt >= state.counter.observedAt)) next.counter = message.counter;
    if (message.autoRoute) next.autoRoute = message.autoRoute;
    if (message.autoCollect && typeof message.autoCollect.enabled === 'boolean') {
      next.autoCollect = message.autoCollect;
      if (message.type === 'STATE' && ['CONNECTION_LOST', 'ACK_TIMEOUT'].includes(state.autoCollectActionError?.code)) next.autoCollectActionError = null;
    }
    const background = message.backgroundActivity;
    if (background && ['off', 'starting', 'on', 'stopping', 'error'].includes(background.status)
      && (message.type === 'STATE' || !number(state.backgroundActivity?.at) || !number(background.at) || background.at >= state.backgroundActivity.at)) {
      next.backgroundActivity = background;
      if (message.type === 'STATE' && ['CONNECTION_LOST', 'BACKGROUND_DISCONNECTED', 'ACK_TIMEOUT'].includes(state.backgroundActionError?.code)) next.backgroundActionError = null;
      if (background.status === 'error') next.backgroundActionError = { action: 'BACKGROUND', code: 'BACKGROUND_ERROR',
        at: background.at, message: background.message || '后台模式已停止，请重新开启。' };
    }
    if (message.status) next.status = message.status;
    if (message.compatibility && typeof message.compatibility.status === 'string') next.compatibility = message.compatibility;
    if (Array.isArray(message.history)) next.history = message.history;
    if (Object.prototype.hasOwnProperty.call(message, 'historyError')) next.historyError = message.historyError;
    if (message.actionError != null && (!state.pendingRequest || result
      || message.actionError?.requestId === state.pendingRequest.requestId)) {
      if (message.actionError.action === 'BACKGROUND') next.backgroundActionError = message.actionError;
      else if (message.actionError.action === 'AUTO_COLLECT') next.autoCollectActionError = message.actionError;
      else next.actionError = message.actionError;
    }
    if (result) {
      next.busy = false; next.pendingRequest = null; next.unconfirmedRequest = null;
      if (message.action === 'BACKGROUND') {
        if (message.ok === true) next.backgroundActionError = null;
        else next.backgroundActionError = message.actionError?.action === 'BACKGROUND' ? message.actionError : {
          ...pending, at: Date.now(), code: 'BACKGROUND_REJECTED', message: message.message || '后台模式切换失败，请重试。' };
      } else if (message.action === 'AUTO_COLLECT') {
        next.autoCollectActionError = message.ok === true ? null : message.actionError || {
          ...pending, at: Date.now(), code: 'AUTO_COLLECT_REJECTED', message: message.message || '自动追踪切换失败，请重试。' };
      } else if (message.ok === true && ['ARM', 'CANCEL'].includes(message.action)) {
        next.actionError = null; next.localActionError = null;
      } else if (message.ok !== true) {
        next.localActionError = null;
        next.actionError = message.actionError || { ...pending, at: Date.now(), code: 'REJECTED', message: message.message || `${actionText(message.action)}失败。` };
      }
    } else if (message.type === 'STATUS' && message.status === 'error' && message.message) {
      // Preserve errors from an older host until all tabs have been refreshed.
      next[state.pendingRequest?.action === 'AUTO_COLLECT' ? 'autoCollectActionError' : 'localActionError'] = { action: state.pendingRequest?.action || 'ARM', message: message.message, code: 'HOST_ERROR' };
    }
    next.message = next.busy ? state.message : message.message || '';
    return next;
  }
  function disconnectedState(state) {
    return { ...state, connected: false, awaitingState: true,
      connection: { ...state.connection, status: 'waiting', reason: 'ui-port-disconnected', message: '连接暂时中断，正在重连。' },
      message: '连接暂时中断，正在重连。' };
  }
  function executionView(state) {
    const auto = state.autoRoute || {}, a = autoStatus(auto);
    const error = [state.localActionError, state.actionError].find(item => item && !['BACKGROUND', 'AUTO_COLLECT'].includes(item.action));
    const pending = ['BACKGROUND', 'AUTO_COLLECT'].includes(state.pendingRequest?.action) ? null : state.pendingRequest;
    const routeFailure = ['failed', 'missed'].includes(a.status);
    const errorLabel = error?.action === 'RESTORE' || error?.code === 'INTERRUPTED' ? '上次任务中断'
      : error?.code === 'ACK_TIMEOUT' || error?.code === 'CONNECTION_LOST'
        ? `${actionText(error.action)}结果未确认` : `${actionText(error?.action)}失败`;
    const linkWaiting = a.active && (auto.stage === 'waiting-link' || state.connection?.status === 'waiting' || state.connected === false || state.awaitingState === true);
    const label = pending ? `正在${actionText(pending.action)}，等待确认` : error ? errorLabel : linkWaiting ? '计数延迟，等待恢复' : a.label;
    const message = pending ? state.message : linkWaiting ? `${state.connection?.message || auto.message || '计数连接暂时不可用。'} 目标保留，恢复后重新核对窗口。` : auto.message || (a.status === 'idle'
      ? '选定目标后，先确认游戏页已接收，再等待重进计数。' : !['live', 'ready'].includes(state.status) ? state.message : '');
    return { ...a, label, message, error: error?.message || (routeFailure ? auto.message || a.label : ''), errorLabel,
      canCancel: a.canCancel || !!error, cancelLabel: !a.active && error ? '清除提示' : '取消目标',
      previousTask: !!error && a.active,
      launcher: error ? `${errorLabel} · 请展开` : pending ? `正在${actionText(pending.action)}`
        : a.active ? `${auto.targetName || '目标'} · ${linkWaiting ? '等待计数恢复' : a.label}` : routeFailure ? `${a.label} · 请展开` : '' };
  }
  function backgroundView(state) {
    const value = state.backgroundActivity || { enabled: false, status: 'off' };
    const pending = state.pendingRequest?.action === 'BACKGROUND' ? state.pendingRequest : null;
    const changing = !!pending || ['starting', 'stopping'].includes(value.status);
    const on = value.enabled === true && value.status === 'on';
    const confirming = state.connected !== true || state.awaitingState === true;
    const waiting = confirming || state.connection?.status === 'waiting';
    const error = value.status === 'error' ? value.message || state.backgroundActionError?.message || '后台模式已停止，请重新开启。'
      : confirming ? '' : state.backgroundActionError?.message || '';
    const label = confirming ? '后台保活 · 状态待确认' : changing ? (pending ? pending.enabled ? '正在开启…' : '正在关闭…'
      : value.status === 'starting' ? '正在开启…' : '正在关闭…') : on ? '后台保持活跃 · 开' : '后台保持活跃 · 关';
    const message = error || (confirming ? '正在重连，后台状态待确认。' : changing ? pending ? `正在${pending.enabled ? '开启' : '关闭'}，请等待确认。` : value.message || '正在切换，请等待确认。'
      : on ? waiting ? '保活已开启 · 计数重连中' : '已启用，可在后台运行' : '最小化会停止跳图');
    return { on, label, message, error, changing, waiting, confirming, enabled: value.enabled === true,
      disabled: state.connected !== true || state.awaitingState === true || state.busy === true || changing };
  }
  function autoCollectView(state) {
    const value = state.autoCollect || { enabled: false, status: 'off' };
    const pending = state.pendingRequest?.action === 'AUTO_COLLECT' ? state.pendingRequest : null;
    const confirming = state.connected !== true || state.awaitingState === true;
    const enabled = value.enabled === true;
    const rounds = Number.isSafeInteger(value.rounds) && value.rounds > 0 ? value.rounds : 0;
    const error = confirming ? '' : state.autoCollectActionError?.message || (value.status === 'error' ? value.message || '自动追踪已暂停。' : '');
    const message = pending ? `正在${pending.enabled ? '开启' : '关闭'}自动追踪…`
      : confirming ? '正在重连，自动追踪状态待确认'
        : error || value.message || (enabled ? value.targetName ? `正在追踪${value.targetName}，入图鉴后继续下一轮` : '正在优先选择未入图鉴的稀有目标…' : '未入图鉴稀有优先，抓到后继续下一轮');
    return { enabled, confirming, error, message, rounds, changing: !!pending,
      disabled: state.connected !== true || state.awaitingState === true || state.busy === true,
      waiting: enabled && ['waiting-link', 'waiting-settings', 'retrying', 'empty'].includes(value.status),
      progress: rounds ? `已入图鉴 ${rounds} 只` : '',
      launcher: enabled ? value.targetName ? `自动追踪 · ${value.targetName}` : '自动追踪 · 等待方案' : '' };
  }
  function launcherView(state) {
    const execution = executionView(state), background = backgroundView(state), collector = autoCollectView(state);
    return { text: execution.error ? execution.launcher : background.error ? '后台模式异常 · 请展开'
      : collector.error ? '自动追踪异常 · 请展开' : execution.launcher ? execution.launcher + (background.confirming ? ' · 保活待确认' : background.on ? ' · 后台活跃' : '')
        : collector.enabled ? collector.launcher + (background.on ? ' · 后台活跃' : '') : background.confirming ? '正在重连 · 保活待确认' : background.changing ? '正在切换后台模式' : background.on ? background.waiting ? '保活已开启 · 计数重连中' : '后台活跃' : '',
    error: !!execution.error || !!background.error || !!collector.error || ['failed', 'missed'].includes(execution.status),
    active: execution.active || collector.enabled, backgroundOn: background.on };
  }
  const HISTORY_NAMES = { armed: '已设置目标', accepted: '游戏页已接收', prepared: '章节已就绪', dispatching: '正在重进章节',
    completed: '路线核对通过', failed: '重进失败', missed: '错过窗口', cancelled: '已取消', rejected: '设置失败', interrupted: '任务中断',
    'bg-enabled': '后台模式已开启', 'bg-disabled': '后台模式已关闭', 'bg-error': '后台模式异常',
    rechecking: '正在核验目标', revalidated: '目标核验通过', 'link-waiting': '计数延迟，等待恢复', 'link-restored': '计数连接已恢复' };
  function historyHtml(history, historyError) {
    const rows = (Array.isArray(history) ? history : []).map((row, index) => ({ row, index })).filter(item => item.row && typeof item.row === 'object')
      .sort((a, b) => (Number(b.row.at) || 0) - (Number(a.row.at) || 0) || b.index - a.index).slice(0, 10).map(item => item.row);
    const time = value => {
      try { return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Hong_Kong', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value)); }
      catch { return '时间未知'; }
    };
    return (historyError ? `<div class="history-warning" role="status">${esc(historyError)}</div>` : '')
      + (rows.length ? `<ol>${rows.map(row => `<li><div class="history-meta"><time>${esc(time(row.at))}</time><strong>${esc(Object.hasOwn(HISTORY_NAMES, row.kind) ? HISTORY_NAMES[row.kind] : '执行记录')}</strong></div>`
        + `<div>${esc([row.targetName || (number(row.targetId) ? `#${row.targetId}` : ''), number(row.n) ? `闪号 #${row.n}` : '',
          number(row.wildN) ? `计数 ${row.wildN}` : ''].filter(Boolean).join(' · '))}</div>`
        + (row.message ? `<div>${esc(row.message)}</div>` : '') + '</li>').join('')}</ol>` : '<div class="history-empty">暂无执行记录。</div>');
  }
  function exportFileName(at = Date.now()) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(at)).map(part => [part.type, part.value]));
    return `寻闪助手-执行记录-${parts.year}${parts.month}${parts.day}-${parts.hour}${parts.minute}${parts.second}.json`;
  }
  function githubUpdateUrl(value) {
    if (typeof value !== 'string' || !value) return null;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.hostname === 'github.com' && !url.username && !url.password && !url.port ? url.href : null;
    } catch { return null; }
  }
  function pluginUpdateView(value, currentVersion = '1.0.31') {
    const update = value || {}, status = ['unconfigured', 'idle', 'checking', 'latest', 'available', 'empty', 'error'].includes(update.status) ? update.status : 'idle';
    const current = String(update.currentVersion || currentVersion), latest = typeof update.latestVersion === 'string' ? update.latestVersion : '';
    const messages = { unconfigured: '尚未配置更新仓库', idle: '等待检查更新', checking: '正在检查更新…', latest: '已是最新正式版',
      available: '发现新版本，可下载后手动更新', empty: '暂时没有正式发布的版本', error: '检查失败，请稍后重试' };
    let checked = '尚未检查';
    if (number(update.checkedAt) && update.checkedAt > 0) {
      try { checked = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Hong_Kong', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(update.checkedAt)); }
      catch { /* leave the time unknown */ }
    }
    const releaseUrl = githubUpdateUrl(update.releaseUrl), downloadUrl = githubUpdateUrl(update.downloadUrl);
    const notes = typeof update.notes === 'string' ? update.notes.slice(0, 15000) : '';
    return { status, available: status === 'available', summary: `版本与更新 · v${current}${status === 'available' ? ' · 有新版' : ''}`,
      html: `<div class="update-versions"><span>当前 <b>v${esc(current)}</b></span><span>最新 <b>${latest ? `v${esc(latest)}` : '—'}</b></span></div>`
        + `<div class="update-status${status === 'error' ? ' has-error' : ''}" role="status">${esc(update.message || update.error || messages[status])}</div>`
        + `<div class="update-checked">检查时间：${esc(checked)}</div>`
        + `<div class="update-tools"><button type="button" class="update-install" data-action="open-updater">一键更新</button><button type="button" data-action="check-update">${status === 'checking' ? '检查中…' : '检查更新'}</button>`
        + (status === 'available' && downloadUrl ? `<a href="${esc(downloadUrl)}" target="_blank" rel="noopener noreferrer">下载新版</a>` : '')
        + (releaseUrl ? `<a href="${esc(releaseUrl)}" target="_blank" rel="noopener noreferrer">发布页</a>` : '') + '</div>'
        + (notes ? `<div class="update-notes"><strong>更新说明</strong><div>${esc(notes)}</div></div>` : '') };
  }
  const validPosition = value => value && number(value.x) && number(value.y) ? { x: value.x, y: value.y } : null;
  const clamp = (value, low, high) => Math.max(low, Math.min(Math.max(low, high), value));
  function restorePosition(previous, message) {
    if (previous.touched || previous.restored || message.panelPositionReady !== true) return previous;
    return { ...previous, restored: true, position: validPosition(message.panelPosition) };
  }
  function widgetLayout(position, viewport, sizes, open, locked = null) {
    const width = Math.max(1, Number(viewport.width) || 1024), height = Math.max(1, Number(viewport.height) || 768);
    const margin = Math.min(8, width / 4, height / 4), gap = 8;
    const launcherWidth = Math.min(Number(sizes.launcherWidth) || 180, width - margin * 2);
    const launcherHeight = Math.min(Number(sizes.launcherHeight) || 44, height - margin * 2);
    const panelWidth = Math.min(500, width - margin * 2);
    const initial = validPosition(position) || { x: width - launcherWidth - (width <= 520 ? 8 : 20),
      y: height - launcherHeight - (width <= 520 ? 12 : 18) };
    let x = clamp(initial.x, margin, width - launcherWidth - margin);
    let y = clamp(initial.y, margin, height - launcherHeight - margin);
    const above = Math.max(0, y - gap - margin), below = Math.max(0, height - y - launcherHeight - gap - margin);
    const direction = locked?.direction || (above >= below ? 'up' : 'down');
    const maxHeight = Math.max(0, height - launcherHeight - gap - margin * 2);
    const panelHeight = Math.min(locked?.height ?? Math.min(860, Math.max(above, below)), maxHeight);
    let panelLeft;
    if (open && locked) {
      const offset = clamp(locked.offsetX, -panelWidth + launcherWidth, 0);
      x = clamp(initial.x, margin - Math.min(0, offset), width - margin - Math.max(launcherWidth, offset + panelWidth));
      y = direction === 'up' ? clamp(initial.y, margin + panelHeight + gap, height - launcherHeight - margin)
        : clamp(initial.y, margin, height - launcherHeight - panelHeight - gap - margin);
      panelLeft = x + offset;
    } else panelLeft = clamp(x + launcherWidth - panelWidth, margin, width - panelWidth - margin);
    return { anchor: { x: Math.round(x), y: Math.round(y) }, launcher: { width: launcherWidth, height: launcherHeight },
      panel: { x: Math.round(panelLeft), y: Math.round(direction === 'up' ? y - gap - panelHeight : y + launcherHeight + gap),
        width: panelWidth, height: panelHeight }, direction };
  }
  const dragDistance = (start, current) => Math.hypot(current.x - start.x, current.y - start.y);
  const helpers = { cursorOf, entryCursorOf, selectedRegion, targetsOf, boundsOf, entryStatus, captureInfo, locationKey, alternativesOf, isRareTarget, priorityRoute, rankTargets, targetViewKey, shinyDexHtml, targetHtml, autoStatus, actionText, beginAction, expireAction, reduceMessage, disconnectedState, executionView, backgroundView, autoCollectView, launcherView, historyHtml, exportFileName, githubUpdateUrl, pluginUpdateView, validPosition, restorePosition, widgetLayout, dragDistance };
  if (typeof module !== 'undefined' && module.exports) module.exports = helpers;
  if (typeof document === 'undefined' || typeof chrome === 'undefined' || !chrome.runtime?.connect) return;
  if (document.getElementById('pokecatch-shiny-planner-host')) return;

  const host = document.createElement('div'); host.id = 'pokecatch-shiny-planner-host';
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('link'); style.rel = 'stylesheet'; style.href = chrome.runtime.getURL('panel.css');
  shadow.append(style);
  const surface = document.createElement('div');
  surface.innerHTML = `<button class="launcher" type="button" data-action="toggle" aria-expanded="true"><span>✦ 寻闪助手</span><span class="launcher-state"></span></button>
    <section class="panel" aria-label="寻闪助手"><header class="drag-handle" title="拖动标题可移动面板"><strong>寻闪助手</strong><div class="header-actions"><button type="button" data-action="position-reset" title="重置位置" aria-label="重置位置">归位</button><button type="button" data-action="refresh" title="重新计算" aria-label="重新计算">↻</button><button type="button" data-action="toggle" aria-label="收起寻闪助手">收起</button></div></header><div class="position-note" role="status" hidden></div>
    <div class="overview"><div class="status-row"><div class="connection" role="status"></div><div class="background-activity"><div class="background-row"><button type="button" class="background-toggle" data-action="background" aria-pressed="false" title="使用 Chrome 页面调试连接保持活跃；浏览器会显示正在调试提示，点击取消会关闭。">后台保持活跃 · 关</button><details class="background-help"><summary>说明</summary><p>先等显示“已启用”，再最小化。计数延迟或消息重连会暂停跳图，目标和保活会保留；恢复后重新核对窗口。执行结束或失败不关闭保活。手动关闭、刷新、离开页面或实际调试连接断开时才停止。Chrome 的“正在调试”提示中点“取消”也会关闭。电脑休眠时无法运行。</p></details></div><div class="background-status" role="status">最小化会停止跳图</div></div></div><div class="next-shiny"></div><div class="region-tabs" role="group" aria-label="选择地区"></div>
    <div class="compatibility"><button type="button" data-action="check-source">检测逻辑</button><span class="compatibility-note" role="status">等待识别游戏脚本</span></div></div>
    <div class="search"><label for="shiny-species-search">筛选目标</label><input id="shiny-species-search" type="search" placeholder="输入宝可梦名称或编号" autocomplete="off"><label class="dex-filter" title="隐藏闪光图鉴已登记的目标，不影响正在执行的目标。"><input id="shiny-hide-registered" type="checkbox">隐藏已入图鉴</label><span class="result-count"></span></div>
    <div class="auto-collect"><div class="auto-collect-row"><label class="auto-collect-switch" title="先从所有地区选择未入闪光图鉴且可捕捉的稀有家族，无可用稀有目标时再选普通目标；同一优先级按地区从左到右、列表从上到下。捕捉后自动选择下一轮，搜索和筛选不改变自动顺序。"><input id="shiny-auto-collect" type="checkbox" aria-describedby="shiny-auto-collect-status">自动追踪未入图鉴</label><span class="auto-collect-progress"></span></div><div id="shiny-auto-collect-status" class="auto-collect-status" role="status"></div></div>
    <div class="target-list"><div class="empty">等待游戏连接…</div></div><footer class="execution"><div class="execution-current" aria-live="polite"></div><details class="execution-history"><summary>执行记录</summary><div class="history-tools"><button class="history-export" type="button" data-action="export-history">导出日志</button><span>仅含执行摘要</span></div><div class="history-export-note" role="status" hidden></div><div class="history-list"></div></details><details class="plugin-updates"><summary>版本与更新</summary><div class="update-content"></div></details></footer></section>`;
  shadow.append(surface);
  let mountObserver = null;
  const mount = () => {
    const parent = document.body || document.documentElement;
    if (!parent) return false;
    parent.append(host); mountObserver?.disconnect(); return true;
  };
  if (!mount()) { mountObserver = new MutationObserver(mount); mountObserver.observe(document, { childList: true }); }
  const refs = Object.fromEntries(['panel', 'launcher', 'launcher-state', 'drag-handle', 'position-note', 'connection', 'background-toggle', 'background-status', 'background-activity', 'next-shiny', 'region-tabs', 'auto-collect', 'auto-collect-status', 'auto-collect-progress', 'target-list', 'result-count', 'execution', 'execution-current', 'execution-history', 'history-list', 'history-export', 'history-export-note', 'plugin-updates', 'update-content'].map(name => [name, shadow.querySelector(`.${name}`)]));
  const search = shadow.querySelector('#shiny-species-search'), hideRegisteredInput = shadow.querySelector('#shiny-hide-registered'), autoCollectInput = shadow.querySelector('#shiny-auto-collect');
  const HIDE_REGISTERED_KEY = 'shinyHideRegisteredV1';
  let hidePreferenceTouched = false, hideWritesPending = 0, hideWriteChain = Promise.resolve();
  let state = { payload: null, autoRoute: null, counter: null, regionKey: null, query: '', hideRegistered: false, limit: 8,
    open: true, connected: false, awaitingState: true, connection: { status: 'waiting' }, busy: false, status: 'connecting', message: '', opened: new Set(), pendingRequest: null,
    actionError: null, localActionError: null, autoCollect: { enabled: false, status: 'off' }, autoCollectActionError: null, backgroundActivity: { enabled: false, status: 'off' }, backgroundActionError: null,
    history: [], historyError: null };
  let port = null, reconnectTimer = null, actionTimer = null, destroyed = false, requestSequence = 0;
  let exportRequestId = null, exportTimer = null;
  let sourceRequestId = null, sourceTimer = null;
  let currentVersion = '1.0.31';
  try { currentVersion = chrome.runtime.getManifest?.().version || currentVersion; } catch { /* extension reload */ }
  let pluginUpdate = { status: 'idle', currentVersion }, updateContentKey = '';
  const exportUrls = new Map();
  let historyKey = '';
  let priorityView = null;
  let positionState = { position: null, restored: false, touched: false }, layoutLock = null, currentLayout = null;
  let dragging = null, suppressLauncherClick = false, positionRequestId = null, queuedPosition;
  let layoutFrame = null, launcherObserver = null;
  function positionNotice(message) {
    refs['position-note'].textContent = message || ''; refs['position-note'].hidden = !message;
  }
  function paintExport() {
    refs['history-export'].disabled = !state.connected || !!exportRequestId;
    refs['history-export'].textContent = exportRequestId ? '导出中…' : '导出日志';
  }
  function paintUpdates() {
    const view = pluginUpdateView(pluginUpdate, currentVersion), summary = refs['plugin-updates'].querySelector('summary');
    if (summary.textContent !== view.summary) summary.textContent = view.summary;
    refs['plugin-updates'].classList.toggle('has-update', view.available);
    if (updateContentKey !== view.html) { refs['update-content'].innerHTML = view.html; updateContentKey = view.html; }
    const check = refs['update-content'].querySelector('[data-action="check-update"]');
    if (check) check.disabled = !state.connected || view.status === 'checking' || view.status === 'unconfigured';
    const install = refs['update-content'].querySelector('[data-action="open-updater"]');
    if (install) install.disabled = !state.connected;
  }
  function requestPluginUpdate() {
    if (!port || !state.connected || pluginUpdate.status === 'checking' || pluginUpdate.status === 'unconfigured') return;
    pluginUpdate = { ...pluginUpdate, status: 'checking', message: '正在检查更新…', error: null }; paintUpdates();
    try { port.postMessage({ type: 'CHECK_UPDATE' }); }
    catch { pluginUpdate = { ...pluginUpdate, status: 'error', message: '连接中断，更新未检查，请稍后重试' }; paintUpdates(); }
  }
  function openPluginUpdater() {
    if (!port || !state.connected) return;
    try { port.postMessage({ type: 'OPEN_UPDATER' }); }
    catch { pluginUpdate = { ...pluginUpdate, status: 'error', message: '连接中断，更新页面未打开，请稍后重试' }; paintUpdates(); }
  }
  function exportNotice(message, error = false) {
    refs['history-export-note'].textContent = message || ''; refs['history-export-note'].hidden = !message;
    refs['history-export-note'].classList.toggle('has-error', error);
  }
  function failExport(message) {
    if (!exportRequestId) return;
    clearTimeout(exportTimer); exportTimer = null; exportRequestId = null;
    exportNotice(message, true); paintExport();
  }
  function requestExport() {
    if (exportRequestId) return;
    if (!port || !state.connected) { exportNotice('连接中断，请恢复连接后重试。', true); paintExport(); return; }
    const requestId = `export-${Date.now().toString(36)}-${(++requestSequence).toString(36)}`;
    exportRequestId = requestId; exportNotice('正在读取执行记录…'); paintExport();
    exportTimer = setTimeout(() => {
      if (exportRequestId === requestId) failExport('导出超时，请重试。');
    }, 10000);
    try { port.postMessage({ type: 'EXPORT_HISTORY', requestId }); }
    catch { failExport('导出失败，连接可能已中断，请重试。'); }
  }
  function finishExport(message) {
    if (!exportRequestId || message.requestId !== exportRequestId) return;
    clearTimeout(exportTimer); exportTimer = null; exportRequestId = null;
    if (message.ok !== true) { exportNotice(message.message || '导出失败，请重试。', true); paintExport(); return; }
    try {
      const report = message.report;
      if (!report || typeof report !== 'object' || !Array.isArray(report.records)) throw new Error('导出内容无效，请重试。');
      const blob = new Blob([JSON.stringify(report, null, 2) + '\n'], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      exportUrls.set(url, setTimeout(() => { URL.revokeObjectURL(url); exportUrls.delete(url); }, 30000));
      const link = document.createElement('a');
      link.href = url; link.download = exportFileName(); link.hidden = true;
      try { shadow.append(link); link.click(); }
      finally { link.remove(); }
      exportNotice(`已导出 ${report.records.length} 条记录。${report.warning ? '保存异常提示已包含在文件中。' : ''}`);
    } catch { exportNotice('日志下载失败，请重试。', true); }
    paintExport();
    paintUpdates();
  }
  function layoutPosition() {
    layoutFrame = null;
    if (destroyed || typeof refs.launcher.getBoundingClientRect !== 'function' || !refs.launcher.style) return;
    const rect = refs.launcher.getBoundingClientRect();
    const width = window.innerWidth || document.documentElement?.clientWidth || 1024;
    const height = window.innerHeight || document.documentElement?.clientHeight || 768;
    currentLayout = widgetLayout(positionState.position, { width, height },
      { launcherWidth: rect.width, launcherHeight: rect.height }, state.open, layoutLock);
    if (positionState.position) positionState.position = currentLayout.anchor;
    const launcherStyle = refs.launcher.style, panelStyle = refs.panel.style;
    launcherStyle.left = `${currentLayout.anchor.x}px`; launcherStyle.top = `${currentLayout.anchor.y}px`;
    launcherStyle.right = 'auto'; launcherStyle.bottom = 'auto';
    panelStyle.left = `${currentLayout.panel.x}px`; panelStyle.top = `${currentLayout.panel.y}px`;
    panelStyle.right = 'auto'; panelStyle.bottom = 'auto';
    panelStyle.width = `${currentLayout.panel.width}px`; panelStyle.height = `${currentLayout.panel.height}px`;
    panelStyle.minHeight = '0';
    refs.panel.classList.toggle('is-short', currentLayout.panel.height < 500);
  }
  function scheduleLayout() {
    if (layoutFrame != null || destroyed) return;
    if (typeof window.requestAnimationFrame === 'function') layoutFrame = window.requestAnimationFrame(layoutPosition);
    else layoutPosition();
  }
  function savePosition(position) {
    queuedPosition = position;
    if (!port || !state.connected) { positionNotice('位置暂未保存，连接恢复后会再保存。'); return; }
    positionRequestId = `position-${Date.now().toString(36)}-${(++requestSequence).toString(36)}`;
    try { port.postMessage({ type: 'PANEL_POSITION', position, requestId: positionRequestId }); }
    catch { positionNotice('位置暂未保存，本次位置仍会保留。'); }
  }
  function resetPosition() {
    if (dragging) finishDrag(true);
    positionState = { position: null, restored: true, touched: true }; layoutLock = null;
    positionNotice(''); layoutPosition(); savePosition(null);
  }
  function finishDrag(cancelled, event) {
    const drag = dragging; if (!drag || event && event.pointerId !== drag.pointerId) return;
    dragging = null;
    if (cancelled) { positionState = drag.previousPosition; layoutLock = drag.previousLock; layoutPosition(); }
    else if (drag.moved) {
      if (drag.kind === 'launcher') suppressLauncherClick = true;
      event?.preventDefault?.(); event?.stopPropagation?.();
      layoutPosition(); savePosition(currentLayout?.anchor || positionState.position);
    }
    refs['drag-handle'].classList.toggle('is-dragging', false); refs.launcher.classList.toggle('is-dragging', false);
    try { if (drag.capture.hasPointerCapture?.(drag.pointerId)) drag.capture.releasePointerCapture(drag.pointerId); } catch {}
  }
  shadow.addEventListener('pointerdown', event => {
    if (event.isPrimary === false || event.button != null && event.button !== 0 || dragging) return;
    suppressLauncherClick = false;
    const launcher = event.target.closest?.('.launcher');
    const handle = event.target.closest?.('.drag-handle');
    const kind = launcher && !state.open ? 'launcher' : handle && !event.target.closest?.('button,input,textarea,select,summary,details,a,[data-no-drag]') ? 'header' : null;
    if (!kind) return;
    layoutPosition(); if (!currentLayout) return;
    const capture = kind === 'launcher' ? refs.launcher : refs['drag-handle'];
    dragging = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, kind, capture, moved: false,
      anchor: currentLayout.anchor, previousPosition: positionState, previousLock: layoutLock,
      lock: state.open ? { direction: currentLayout.direction, height: currentLayout.panel.height,
        offsetX: currentLayout.panel.x - currentLayout.anchor.x } : null };
    try { capture.setPointerCapture?.(event.pointerId); } catch {}
    if (kind === 'header') event.preventDefault(); event.stopPropagation();
  });
  shadow.addEventListener('pointermove', event => {
    const drag = dragging; if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && dragDistance({ x: drag.x, y: drag.y }, { x: event.clientX, y: event.clientY }) <= 5) return;
    drag.moved = true; layoutLock = drag.lock;
    positionState = { position: { x: drag.anchor.x + event.clientX - drag.x, y: drag.anchor.y + event.clientY - drag.y }, restored: true, touched: true };
    refs['drag-handle'].classList.toggle('is-dragging', true); refs.launcher.classList.toggle('is-dragging', true);
    event.preventDefault(); event.stopPropagation(); layoutPosition();
  });
  shadow.addEventListener('pointerup', event => finishDrag(false, event));
  shadow.addEventListener('pointercancel', event => finishDrag(true, event));
  shadow.addEventListener('lostpointercapture', event => { if (dragging?.pointerId === event.pointerId) finishDrag(true, event); });
  shadow.addEventListener('click', event => {
    if (suppressLauncherClick && event.target.closest?.('.launcher') && event.detail !== 0) {
      suppressLauncherClick = false; event.preventDefault(); event.stopImmediatePropagation();
    }
  }, true);
  function isFresh() {
    const observed = state.counter?.observedAt ?? state.payload?.observedAt;
    return number(observed) && Date.now() - observed < 1500 && Date.now() - observed > -1000;
  }
  function canAct() { return state.connected && !state.awaitingState && state.connection?.status !== 'waiting' && !state.busy && isFresh() && state.localReady !== false
    && ['live', 'ready'].includes(state.status) && !!state.payload && state.payload.ok !== false; }
  function paintConnection() {
    const cursor = cursorOf(state), fresh = isFresh(), ready = !state.awaitingState && state.connection?.status !== 'waiting' && fresh && state.localReady !== false && ['live', 'ready'].includes(state.status);
    refs.connection.className = `connection ${state.connected && ready ? 'live' : 'waiting'}`;
    refs.connection.textContent = `${state.connected && ready ? '实时连接' : state.connected && !state.awaitingState ? '计数延迟，等待恢复' : '正在重连，等待确认'}${number(cursor) ? ` · 野遇计数 ${cursor}` : ''}`;
    refs.connection.title = state.connection?.message || state.message || (fresh ? '计数由游戏实时观察结果提供。' : '等待新数据期间暂停跳图，已有目标会保留。');
    shadow.querySelectorAll('.arm').forEach(button => {
      button.disabled = !canAct() || button.dataset.actionable !== 'true';
      button.title = state.autoCollect?.enabled === true ? '手动选择会关闭自动追踪。' : '';
    });
    const collector = autoCollectView(state);
    autoCollectInput.checked = collector.enabled;
    autoCollectInput.disabled = collector.disabled;
    autoCollectInput.setAttribute('aria-busy', String(collector.changing));
    if (refs['auto-collect-status'].textContent !== collector.message) refs['auto-collect-status'].textContent = collector.message;
    if (refs['auto-collect-progress'].textContent !== collector.progress) refs['auto-collect-progress'].textContent = collector.progress;
    refs['auto-collect'].classList.toggle('is-on', collector.enabled);
    refs['auto-collect'].classList.toggle('is-waiting', collector.waiting || collector.confirming);
    refs['auto-collect'].classList.toggle('has-error', !!collector.error);
    const cancel = shadow.querySelector('[data-action="cancel"]'); if (cancel) cancel.disabled = !state.connected || state.busy;
    const background = backgroundView(state);
    refs['background-toggle'].textContent = background.label;
    refs['background-toggle'].disabled = background.disabled;
    refs['background-toggle'].setAttribute('aria-pressed', String(background.on));
    refs['background-status'].textContent = background.message;
    refs['background-activity'].classList.toggle('is-on', background.on);
    refs['background-activity'].classList.toggle('is-waiting', background.waiting);
    refs['background-activity'].classList.toggle('has-error', !!background.error);
    paintExport();
    const sourceButton = shadow.querySelector('[data-action="check-source"]');
    const sourceNote = shadow.querySelector('.compatibility-note');
    const compatibility = state.compatibility || {};
    if (sourceButton) {
      sourceButton.disabled = !state.connected || !!sourceRequestId || ['checking', 'built-in', 'accepted'].includes(compatibility.status)
        || !compatibility.sourceId || autoStatus(state.autoRoute).active;
      sourceButton.textContent = sourceRequestId || compatibility.status === 'checking' ? '检测中…' : '检测逻辑';
    }
    if (sourceNote) sourceNote.textContent = compatibility.message || '等待识别游戏脚本';
    const sourceRow = shadow.querySelector('.compatibility');
    if (sourceRow) sourceRow.hidden = ['built-in', 'accepted'].includes(compatibility.status);
  }
  function paintExecution() {
    const auto = state.autoRoute || {}, a = executionView(state);
    const launcher = launcherView(state);
    const launcherChanged = refs['launcher-state'].textContent !== launcher.text;
    refs['launcher-state'].textContent = launcher.text;
    refs.launcher.classList.toggle('has-target', launcher.active || launcher.backgroundOn);
    refs.launcher.classList.toggle('has-error', launcher.error);
    const idle = !a.active && !a.error && !a.canCancel && (!state.pendingRequest || state.pendingRequest.action === 'AUTO_COLLECT') && ['idle', 'cancelled'].includes(a.status);
    refs.execution.classList.toggle('is-idle', idle);
    const html = `<div class="execution-heading"><strong>${esc(a.label)}</strong>${a.canCancel ? `<button type="button" data-action="cancel"${state.connected && !state.busy ? '' : ' disabled'}>${esc(a.cancelLabel)}</button>` : ''}</div>`
      + (a.error ? `<div class="action-error" role="alert">${esc(a.error)}</div>` : '')
      + (a.previousTask ? `<div class="execution-note">原目标仍在执行：${esc(autoStatus(auto).label)}</div>` : '')
      + (!idle && auto.targetName ? `<div class="execution-target">${esc(auto.targetName)}${auto.regionName ? ` · ${esc(auto.regionName)}` : ''}</div>` : '')
      + (!idle && (auto.chapterLabel || auto.step) ? `<div class="execution-note">${esc([auto.chapterLabel, auto.step].filter(Boolean).join(' · '))}</div>` : '')
      + (!idle ? `<div class="execution-note">${esc(a.message)}</div>` : '')
      + (!idle && auto.revalidationMessage ? `<div class="execution-note revalidation-note">${esc(auto.revalidationMessage)}</div>` : '')
      + (a.status === 'completed' ? '<div class="execution-note">仅确认本次路线，不代表已遇到或抓到目标。</div>' : '');
    if (refs['execution-current'].innerHTML !== html) refs['execution-current'].innerHTML = html;
    const nextHistoryKey = JSON.stringify([state.history, state.historyError]);
    if (nextHistoryKey !== historyKey) {
      historyKey = nextHistoryKey;
      refs['history-list'].innerHTML = historyHtml(state.history, state.historyError);
      refs['execution-history'].classList.toggle('has-warning', !!state.historyError);
      refs['execution-history'].querySelector('summary').textContent = state.historyError ? '执行记录 · 保存异常' : '执行记录';
    }
    if (launcherChanged) scheduleLayout();
  }
  function rememberTargetView(region, targets) {
    priorityView = { region, query: state.query, hideRegistered: state.hideRegistered, limit: state.limit, raw: cursorOf(state), entry: entryCursorOf(state),
      keys: targets.slice(0, state.limit).map(targetViewKey) };
  }
  function paintTargets(region) {
    const targets = rankTargets(region, state.query, entryCursorOf(state), cursorOf(state), state.hideRegistered);
    refs['result-count'].textContent = `${targets.length} 种`;
    refs['target-list'].innerHTML = region ? (targets.length ? targets.slice(0, state.limit).map(target => targetHtml(target, region, entryCursorOf(state), canAct(), state.opened)).join('')
        + (targets.length > state.limit ? `<button type="button" class="show-more" data-action="more">再显示 ${Math.min(8, targets.length - state.limit)} 种</button>` : '')
        : `<div class="empty">${state.hideRegistered ? (state.query ? '没有匹配目标；已隐藏入图鉴精灵。可关闭开关查看。' : '已隐藏入图鉴精灵，当前没有可见方案。可关闭开关查看。') : state.query ? '本地区下一闪没有匹配目标。试试其他地区。' : '当前暂无可用方案。'}</div>`) : '<div class="empty">等待游戏数据…</div>';
    rememberTargetView(region, targets);
  }
  function syncPriorityCards(region) {
    if (!region || !priorityView || priorityView.region !== region || priorityView.query !== state.query || priorityView.hideRegistered !== state.hideRegistered || priorityView.limit !== state.limit) return;
    if (priorityView.raw === cursorOf(state) && priorityView.entry === entryCursorOf(state)) return;
    const targets = rankTargets(region, state.query, entryCursorOf(state), cursorOf(state), state.hideRegistered);
    const visible = targets.slice(0, state.limit), keys = visible.map(targetViewKey);
    const previousKeys = priorityView.keys;
    rememberTargetView(region, targets);
    if (keys.length === previousKeys.length && keys.every((key, index) => key === previousKeys[index])) return;
    // Only changed cards are replaced. Existing cards move without rebuilding
    // the list, search input or unrelated disclosures on each counter tick.
    const list = refs['target-list'], cards = new Map();
    list.querySelectorAll('article.target').forEach(card => {
      cards.set(card.dataset.species, card);
      const disclosure = card.querySelector('details.alternatives'), key = `${region.key}:${card.dataset.species}`;
      if (disclosure?.open) state.opened.add(key); else state.opened.delete(key);
    });
    const previousById = new Map(previousKeys.map(key => [String(JSON.parse(key)[0]), key]));
    const desired = visible.map((target, index) => {
      const id = String(target.id), existing = cards.get(id);
      if (existing && previousById.get(id) === keys[index]) return existing;
      const template = document.createElement('template');
      template.innerHTML = targetHtml(target, region, entryCursorOf(state), canAct(), state.opened);
      const freshCard = template.content.firstElementChild;
      if (existing) existing.replaceWith(freshCard);
      return freshCard;
    });
    const keep = new Set(visible.map(target => String(target.id)));
    cards.forEach((card, id) => { if (!keep.has(id)) card.remove(); });
    let anchor = list.querySelector('.list-label');
    for (const card of desired) {
      const next = anchor ? anchor.nextElementSibling : list.firstElementChild;
      if (card !== next) list.insertBefore(card, next);
      anchor = card;
    }
  }
  function paintCounter() {
    const cursor = cursorOf(state), region = selectedRegion(state), remaining = number(region?.nextIndex) && number(cursor) ? region.nextIndex - cursor + 1 : region?.remaining;
    const countdown = shadow.querySelector('.countdown-value'), suffix = shadow.querySelector('.countdown-suffix');
    if (countdown) countdown.textContent = number(remaining) && remaining > 0 ? remaining : '—';
    if (suffix) suffix.textContent = number(remaining) && remaining > 0 ? '只野怪后' : '正在重算';
    shadow.querySelectorAll('.region-remaining').forEach(label => {
      const next = Number(label.dataset.next), left = number(cursor) && label.dataset.next !== '' ? next - cursor + 1 : null;
      label.textContent = number(left) && left > 0 ? `还要 ${left} 只` : '重算中';
    });
    syncPriorityCards(region);
    const dataNumber = value => value === '' || value == null ? null : Number(value);
    shadow.querySelectorAll('.route-content').forEach(route => {
      const plan = { n: dataNumber(route.dataset.n), entryFrom: dataNumber(route.dataset.entryFrom), entryUntil: dataNumber(route.dataset.entryUntil),
        actualAligned: route.dataset.aligned === 'true', unreachable: route.dataset.unreachable === 'true' };
      const status = entryStatus(plan, entryCursorOf(state)), text = route.querySelector('.entry-text'), absolute = route.querySelector('.entry-absolute'), arm = route.querySelector('.arm');
      if (text) text.textContent = status.text;
      if (absolute) absolute.textContent = status.detail;
      if (arm) arm.dataset.actionable = String(status.actionable);
    });
    paintExecution(); paintConnection();
  }
  function paint() {
    const payload = state.payload || {}, cursor = cursorOf(state), region = selectedRegion(state);
    refs.panel.hidden = !state.open;
    refs.launcher.setAttribute('aria-expanded', String(state.open));
    hideRegisteredInput.checked = state.hideRegistered;
    if (!region) refs['next-shiny'].innerHTML = `<div class="step-label">01 下一闪</div><div class="empty">${esc(payload.error || state.message || '打开游戏后开始计算')}</div>`;
    else {
      const n = region.nextIndex, remaining = number(n) && number(cursor) ? n - cursor + 1 : region.remaining;
      const here = region.current ? payload.nextShiny?.nextHere : null;
      refs['next-shiny'].innerHTML = `<div class="next-summary"><div class="countdown"><span class="next-region">${esc(region.name || REGION_NAMES[region.key] || region.key)}下一闪</span><b class="countdown-value">${number(remaining) && remaining > 0 ? remaining : '—'}</b><span class="countdown-suffix">${number(remaining) && remaining > 0 ? '只野怪后' : '正在重算'}</span></div><div class="next-meta"><span>${number(n) ? `闪号 #${n}` : '闪号待计算'}</span>`
        + `<span class="next-note">${region.done ? '图鉴已齐' : '图鉴未齐'}${region.shinyMult > 1 ? ` · 星桃果 ×${esc(region.shinyMult)}` : ' · 无闪率树果'}</span></div></div>`
        + (here?.species ? state.hideRegistered && here.shinyDexCaught === true ? '<div class="here-species">当前路线下一闪已入图鉴（已隐藏）</div>' : `<div class="here-species">当前路线${here.viaNodeTable ? '' : '预计'}：${esc(here.species)}${shinyDexHtml(here)}${here.forms?.length > 1 ? '（含进化形态）' : ''}</div>` : '');
    }
    refs['region-tabs'].innerHTML = regionsOf(payload).map(r => {
      const remaining = number(r.nextIndex) && number(cursor) ? r.nextIndex - cursor + 1 : r.remaining;
      return `<button type="button" data-action="region" data-reg="${esc(r.key)}" class="region-tab${r.key === region?.key ? ' selected' : ''}" aria-pressed="${r.key === region?.key}"${r.current ? ' title="当前所在地区"' : ''}><strong>${esc(r.name || REGION_NAMES[r.key] || r.key)}${r.current ? ' <i aria-label="当前地区">·</i>' : ''}</strong><span class="region-remaining" data-next="${esc(r.nextIndex)}">${number(remaining) && remaining > 0 ? `还要 ${remaining} 只` : '重算中'}</span></button>`;
    }).join('');
    paintTargets(region);
    paintCounter();
    scheduleLayout();
  }
  function send(message) {
    if (!port || !state.connected || state.busy) return;
    if (message.type === 'ARM' && !canAct()) return;
    if (message.type === 'BACKGROUND' && backgroundView(state).disabled) return;
    if (message.type === 'AUTO_COLLECT' && autoCollectView(state).disabled) return;
    const requestId = `${Date.now().toString(36)}-${(++requestSequence).toString(36)}`;
    message = { ...message, requestId };
    state = beginAction(state, message, requestId, Date.now());
    clearTimeout(actionTimer);
    actionTimer = setTimeout(() => {
      if (state.pendingRequest?.requestId !== requestId) return;
      state = expireAction(state, Date.now()); paintExecution(); paintConnection();
    }, 10000);
    paint();
    try { port.postMessage(message); } catch {
      state = disconnectedState(expireAction(state, Date.now(), `${actionText(message.type)}结果未确认：正在重新连接，请等待状态确认。`));
      clearTimeout(actionTimer); scheduleReconnect(); paint();
    }
  }
  function requestSourceCheck() {
    if (!port || !state.connected || sourceRequestId) return;
    const requestId = `source-${Date.now().toString(36)}-${(++requestSequence).toString(36)}`;
    sourceRequestId = requestId;
    state.compatibility = { ...state.compatibility, status: 'checking', message: '正在检测游戏逻辑…' };
    clearTimeout(sourceTimer);
    sourceTimer = setTimeout(() => {
      if (sourceRequestId !== requestId) return; sourceRequestId = null;
      state.compatibility = { ...state.compatibility, status: 'rejected', message: '检测结果未确认，请稍后重试' }; paintConnection();
    }, 45000);
    paintConnection();
    try { port.postMessage({ type: 'CHECK_SOURCE', requestId }); } catch {
      clearTimeout(sourceTimer); sourceRequestId = null;
      state.compatibility = { ...state.compatibility, status: 'rejected', message: '连接中断，检测未完成' }; paintConnection();
    }
  }
  shadow.addEventListener('click', event => {
    const button = event.target.closest?.('button[data-action]'); if (!button || button.disabled) return;
    const action = button.dataset.action;
    if (action === 'toggle') { state.open = !state.open; layoutLock = null; paint(); }
    else if (action === 'position-reset') resetPosition();
    else if (action === 'export-history') requestExport();
    else if (action === 'region') { state.regionKey = button.dataset.reg; state.limit = 8; refs['target-list'].scrollTop = 0; paint(); }
    else if (action === 'more') { state.limit += 8; paint(); }
    else if (action === 'arm') send({ type: 'ARM', targetId: Number(button.dataset.target), reg: button.dataset.reg, locationKey: button.dataset.location, n: Number(button.dataset.n) });
    else if (action === 'cancel') send({ type: 'CANCEL' });
    else if (action === 'refresh') send({ type: 'REFRESH' });
    else if (action === 'check-source') requestSourceCheck();
    else if (action === 'check-update') requestPluginUpdate();
    else if (action === 'open-updater') openPluginUpdater();
    else if (action === 'background') send({ type: 'BACKGROUND', enabled: !backgroundView(state).enabled });
  });
  shadow.addEventListener('toggle', event => {
    const key = event.target.dataset?.routeDetails; if (!key) return;
    if (event.target.open) state.opened.add(key); else state.opened.delete(key);
  }, true);
  search.addEventListener('input', () => { state.query = search.value; state.limit = 8; refs['target-list'].scrollTop = 0; paint(); });
  function applyHideRegistered(value) {
    if (destroyed || state.hideRegistered === value) return;
    state.hideRegistered = value; state.limit = 8; refs['target-list'].scrollTop = 0; paint();
  }
  function saveHideRegistered(value) {
    if (!chrome.storage?.local?.set) return;
    hideWritesPending++;
    hideWriteChain = hideWriteChain.then(() => new Promise(resolve => {
      const done = failed => {
        hideWritesPending--;
        hideRegisteredInput.closest('label').title = failed ? '筛选设置未保存，本次仍然有效。' : '隐藏闪光图鉴已登记的目标，不影响正在执行的目标。';
        resolve();
      };
      try { chrome.storage.local.set({ [HIDE_REGISTERED_KEY]: value }, () => done(!!chrome.runtime.lastError)); }
      catch { done(true); }
    }));
  }
  autoCollectInput.addEventListener('change', () => {
    const enabled = autoCollectInput.checked;
    autoCollectInput.checked = autoCollectView(state).enabled;
    send({ type: 'AUTO_COLLECT', enabled });
  });
  hideRegisteredInput.addEventListener('change', () => {
    hidePreferenceTouched = true; applyHideRegistered(hideRegisteredInput.checked); saveHideRegistered(state.hideRegistered);
  });
  const onHidePreferenceChanged = (changes, areaName) => {
    if (destroyed || areaName !== 'local' || hideWritesPending || !Object.hasOwn(changes, HIDE_REGISTERED_KEY)) return;
    const value = changes[HIDE_REGISTERED_KEY]?.newValue;
    if (typeof value !== 'boolean') return;
    hidePreferenceTouched = true; applyHideRegistered(value);
  };
  try {
    chrome.storage?.onChanged?.addListener(onHidePreferenceChanged);
    chrome.storage?.local?.get(HIDE_REGISTERED_KEY, result => {
      if (chrome.runtime.lastError || destroyed || hidePreferenceTouched || typeof result?.[HIDE_REGISTERED_KEY] !== 'boolean') return;
      applyHideRegistered(result[HIDE_REGISTERED_KEY]);
    });
  } catch { /* Storage is optional; the current page's switch keeps working. */ }
  ['click', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown', 'mousemove', 'mouseup', 'keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend'].forEach(type => shadow.addEventListener(type, event => event.stopPropagation()));
  shadow.addEventListener('wheel', event => event.stopPropagation(), { passive: true });
  chrome.runtime.onMessage.addListener(message => { if (message?.type === 'TOGGLE_PANEL') { state.open = !state.open; layoutLock = null; paint(); } });
  function connect() {
    if (destroyed) return;
    clearTimeout(reconnectTimer); reconnectTimer = null;
    try {
      const connectedPort = chrome.runtime.connect({ name: 'shiny-ui' }); port = connectedPort;
      state.connected = true; state.awaitingState = true; state.status = 'connecting';
      connectedPort.onMessage.addListener(message => {
        if (port !== connectedPort) return;
        if (message?.type === 'UPDATE_STATE') {
          if (message.pluginUpdate && typeof message.pluginUpdate === 'object') pluginUpdate = message.pluginUpdate;
          paintUpdates(); return;
        }
        if (message?.type === 'STATE' && message.pluginUpdate && typeof message.pluginUpdate === 'object') {
          pluginUpdate = message.pluginUpdate; paintUpdates();
        }
        if (message?.type === 'CHECK_SOURCE_RESULT') {
          if (message.requestId !== sourceRequestId) return;
          clearTimeout(sourceTimer); sourceTimer = null; sourceRequestId = null;
          if (message.code === 'STALE_SOURCE') { paintConnection(); return; }
          state.compatibility = { ...state.compatibility, status: message.ok ? 'accepted' : 'rejected', message: message.message || '检测未完成' };
          paintConnection(); return;
        }
        if (message?.type === 'EXPORT_RESULT') { finishExport(message); return; }
        if (message?.type === 'POSITION_RESULT') {
          if (message.requestId && message.requestId !== positionRequestId) return;
          if (message.ok === true) { queuedPosition = undefined; positionNotice(''); }
          else positionNotice(message.message || '位置保存失败，本次位置仍会保留。');
          scheduleLayout(); return;
        }
        if (!['STATE', 'STATUS', 'COUNTER', 'ACTION_RESULT'].includes(message?.type)) return;
        const restored = restorePosition(positionState, message);
        if (restored !== positionState) { positionState = restored; layoutLock = null; scheduleLayout(); }
        state = reduceMessage(state, message);
        if (!state.pendingRequest) clearTimeout(actionTimer);
        if (message.type === 'STATE') paint(); else paintCounter();
      });
      connectedPort.onDisconnect.addListener(() => {
        void chrome.runtime.lastError; if (port !== connectedPort) return; port = null;
        if (sourceRequestId) {
          clearTimeout(sourceTimer); sourceTimer = null; sourceRequestId = null;
          state.compatibility = { ...state.compatibility, status: 'rejected', message: '连接中断，检测未完成，请重试' };
        }
        failExport('连接中断，日志未导出，请恢复连接后重试。');
        state = disconnectedState(expireAction(state, Date.now(), '操作结果未确认：正在重连，恢复后核对执行状态。'));
        clearTimeout(actionTimer); paint(); scheduleReconnect();
      });
      send({ type: 'REFRESH' });
      if (queuedPosition !== undefined) savePosition(queuedPosition);
    } catch { port = null; state = disconnectedState(state); scheduleReconnect(); }
    paint();
  }
  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    if (!destroyed) reconnectTimer = setTimeout(connect, 1500);
  }
  window.addEventListener('message', event => {
    const m = event.data;
    if (event.source !== window || m?.channel !== 'pclab-shiny-standalone-v1' || !['snapshot', 'counter'].includes(m.kind) || !number(m.wildN) || !number(m.at)) return;
    const counter = { wildN: m.wildN, effectiveWildN: number(m.effectiveWildN) ? m.effectiveWildN : m.wildN, observedAt: m.at };
    if (number(state.counter?.observedAt) && state.counter.observedAt > counter.observedAt) return;
    state.counter = counter; state.localReady = m.ready === true; paintCounter();
  });
  const freshnessTimer = setInterval(paintConnection, 500);
  window.addEventListener('resize', () => { if (dragging) finishDrag(true); layoutLock = null; scheduleLayout(); });
  if (typeof ResizeObserver !== 'undefined') { launcherObserver = new ResizeObserver(scheduleLayout); launcherObserver.observe(refs.launcher); }
  window.addEventListener('pagehide', () => { destroyed = true; try { chrome.storage?.onChanged?.removeListener(onHidePreferenceChanged); } catch {} clearInterval(freshnessTimer); clearTimeout(reconnectTimer); clearTimeout(actionTimer); clearTimeout(exportTimer); clearTimeout(sourceTimer); sourceRequestId = null; exportRequestId = null; for (const [url, timer] of exportUrls) { clearTimeout(timer); URL.revokeObjectURL(url); } exportUrls.clear(); mountObserver?.disconnect(); launcherObserver?.disconnect(); if (layoutFrame != null) window.cancelAnimationFrame?.(layoutFrame); port?.disconnect(); }, { once: true });
  paint(); connect();
})();
