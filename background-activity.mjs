/** Browser-level activity emulation. Never patches or calls the game runtime. */
const ORIGINS = new Set(['https://pokecatch-online.app', 'https://pokecatch-online.pages.dev', 'https://pokecatch-online.netlify.app']);
const FOCUS = 'Emulation.setFocusEmulationEnabled';
const OFF = '后台保持活跃未开启';
function isGameUrl(value) {
  try { return ORIGINS.has(new URL(value).origin); } catch { return false; }
}
function safeBrowserError(value) {
  return String(value || 'Chrome 未返回错误详情')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+/gi, '[网址已隐藏]')
    .replace(/\b(?:blob|data|about):[^\s<>"']+/gi, '[网址已隐藏]')
    .replace(/(?:\b[a-z]:[\\/]|\\\\)[^<>"'|]*/gi, '[本地路径已隐藏]')
    .replace(/(^|[\s"'(=\[{])\/(?!\/)[^<>"'|]*/g, '$1[本地路径已隐藏]')
    .replace(/\.{1,2}[\\/][^<>"'|]*/g, '[本地路径已隐藏]')
    .replace(/\s+/g, ' ').trim().slice(0, 240);
}
function attachFailure(error) {
  const raw = String(error?.message || error || 'Chrome 未返回错误详情');
  let errorCode = 'DEBUGGER_ATTACH_FAILED', message = '无法连接游戏页，请稍后重试；仍失败时导出执行日志';
  if (/\balready\s+attached\b/i.test(raw) && !/\bnot\s+already\s+attached\b/i.test(raw)) {
    errorCode = 'DEBUGGER_BUSY';
    message = '游戏页已有调试连接；请关闭该页开发者工具或其他调试连接后重试';
  } else if (/\bno\s+(?:tab|target|page)\b|\b(?:tab|target|page)\b[^\r\n]*(?:\bclosed\b|\bnot found\b|\bdoes not exist\b)|invalid tab\s*(?:id)?/i.test(raw)) {
    errorCode = 'DEBUGGER_TARGET_GONE';
    message = '游戏页已关闭或正在刷新，请等待页面恢复后重试';
  } else if (/cannot\s+access[\s\S]*chrome-extension:\/\/[\s\S]*different\s+extension/i.test(raw)) {
    errorCode = 'DEBUGGER_EXTENSION_FRAME';
    message = '游戏页嵌有其他扩展页面，Chrome 限制后台连接；请刷新游戏，并从浏览器工具栏使用其他插件，避免打开游戏内浮窗';
  } else if (/policy|permission|not permitted|not allowed|access denied|cannot\s+access|restricted|cannot be scripted/i.test(raw)) {
    errorCode = 'DEBUGGER_PERMISSION';
    message = 'Chrome 不允许连接该游戏页，请检查扩展权限或浏览器策略';
  } else if (/protocol[^\r\n]*(?:version|support)|version[^\r\n]*(?:protocol|not supported)/i.test(raw)) {
    errorCode = 'DEBUGGER_PROTOCOL';
    message = '浏览器调试协议不兼容，请更新 Chrome 后重试';
  }
  return Object.assign(new Error(message), { errorCode, errorStage: 'attach', browserError: safeBrowserError(raw) });
}

export function createBackgroundActivity(chrome, { onChange = () => {}, clock = Date.now } = {}) {
  const entries = new Map();
  let stopped = false;
  const initial = () => ({ enabled: false, status: 'off', message: OFF, at: clock() });
  function entryFor(tabId) {
    if (!Number.isSafeInteger(tabId) || tabId < 0) throw new Error('游戏标签页编号无效');
    if (!entries.has(tabId)) entries.set(tabId, { tabId, version: 0, want: false, owned: false,
      attaching: false, lostWhileAttaching: false, expectedDetach: false, originalDiscardable: null,
      discardChanged: false, queue: Promise.resolve(), state: initial() });
    return entries.get(tabId);
  }
  const view = tabId => ({ ...(entries.get(tabId)?.state || initial()) });
  function publish(entry, status, message, enabled = false, diagnostic = null) {
    entry.state = { enabled, status, message, at: clock() };
    if (status === 'error' && diagnostic) for (const key of ['errorCode', 'errorStage', 'browserError'])
      if (typeof diagnostic[key] === 'string') entry.state[key] = diagnostic[key];
    try { onChange(entry.tabId, view(entry.tabId)); } catch { /* UI observers cannot interrupt cleanup. */ }
  }
  async function actualTab(tabId) {
    if (!chrome.tabs?.get) throw new Error('浏览器无法读取游戏标签页，未开启后台模式');
    const tab = await chrome.tabs.get(tabId);
    let url = tab?.url;
    if (!url && chrome.debugger?.getTargets) {
      const targets = await chrome.debugger.getTargets();
      url = targets.find(target => target.tabId === tabId && target.type === 'page')?.url;
    }
    if (!isGameUrl(url)) throw new Error('只能为当前 PokeCatch 游戏页面开启后台模式');
    if (tab?.pendingUrl && !isGameUrl(tab.pendingUrl)) throw new Error('游戏页面正在跳往其他网站，未开启后台模式');
    return tab;
  }
  async function restoreDiscardable(entry) {
    if (!entry.discardChanged) return '';
    try {
      await chrome.tabs.update(entry.tabId, { autoDiscardable: entry.originalDiscardable });
      entry.discardChanged = false; entry.originalDiscardable = null;
      return '';
    } catch { return '未能恢复标签页回收设置'; }
  }
  async function cleanup(entry) {
    let detached = !entry.owned, unfocused = !entry.owned;
    if (entry.owned) {
      entry.expectedDetach = true;
      try { await chrome.debugger.sendCommand({ tabId: entry.tabId }, FOCUS, { enabled: false }); unfocused = true; } catch {}
      try { await chrome.debugger.detach({ tabId: entry.tabId }); entry.owned = false; detached = true; } catch {}
      entry.expectedDetach = false;
      detached ||= !entry.owned;
    }
    const discardError = await restoreDiscardable(entry);
    return { ok: detached || unfocused, warning: [!detached && '浏览器调试连接未完全释放', discardError].filter(Boolean).join('；') };
  }
  async function apply(entry, version, reason) {
    if (version !== entry.version) return;
    if (!entry.want || stopped) {
      const result = await cleanup(entry);
      if (version === entry.version) publish(entry, result.ok && !result.warning ? 'off' : 'error',
        result.ok && !result.warning ? reason || '后台保持活跃已关闭' : '后台模式关闭时遇到问题：' + (result.warning || '无法恢复页面状态'));
      return;
    }
    try {
      if (!chrome.debugger?.attach || !chrome.debugger?.sendCommand || !chrome.debugger?.detach)
        throw new Error('缺少 Chrome 调试权限，请重新加载扩展并允许新增权限');
      if (entry.owned) {
        await cleanup(entry);
        if (entry.owned) throw new Error('上次后台连接尚未释放，请关闭游戏页后重新开启');
      }
      const tab = await actualTab(entry.tabId);
      if (version !== entry.version) return;
      entry.attaching = true; entry.lostWhileAttaching = false;
      try { await chrome.debugger.attach({ tabId: entry.tabId }, '1.3'); }
      catch (error) { throw attachFailure(error); }
      finally { entry.attaching = false; }
      if (!entry.lostWhileAttaching) entry.owned = true;
      if (version !== entry.version) { await cleanup(entry); return; }
      await actualTab(entry.tabId);
      if (version !== entry.version) { await cleanup(entry); return; }
      await chrome.debugger.sendCommand({ tabId: entry.tabId }, FOCUS, { enabled: true });
      if (version !== entry.version) { await cleanup(entry); return; }
      let warning = '';
      if (typeof tab.autoDiscardable === 'boolean' && chrome.tabs?.update) {
        if (!entry.discardChanged) entry.originalDiscardable = tab.autoDiscardable;
        if (tab.autoDiscardable) {
          try { await chrome.tabs.update(entry.tabId, { autoDiscardable: false }); entry.discardChanged = true; }
          catch { warning = '未能阻止标签页回收'; }
        }
      } else warning = '未能确认标签页回收保护';
      if (version !== entry.version) { await cleanup(entry); return; }
      publish(entry, 'on', '后台保持活跃已开启' + (warning ? '；' + warning : ''), true);
    } catch (error) {
      await cleanup(entry);
      if (version === entry.version) {
        entry.want = false;
        publish(entry, 'error', String(error?.message || error).slice(0, 240), false, error);
      }
    }
  }
  function set(tabId, enabled, reason) {
    const entry = entryFor(tabId), desired = enabled === true;
    if (stopped && desired) { publish(entry, 'error', '后台模式已停止，请重新加载扩展'); return Promise.resolve(view(tabId)); }
    if (desired && entry.want && (entry.state.status === 'on' || entry.state.status === 'starting')) return entry.queue.then(() => view(tabId));
    if (!desired && !entry.want && !entry.owned && !entry.attaching && !entry.discardChanged && entry.state.status !== 'starting') {
      if (entry.state.status !== 'off') publish(entry, 'off', reason || '后台保持活跃已关闭');
      return entry.queue.then(() => view(tabId));
    }
    const version = ++entry.version;
    entry.want = desired;
    publish(entry, desired ? 'starting' : 'stopping', desired ? '正在让游戏页面保持活跃…' : reason || '正在关闭后台保持活跃…');
    entry.queue = entry.queue.catch(() => {}).then(() => apply(entry, version, reason));
    return entry.queue.then(() => view(tabId));
  }
  function release(tabId, reason = '后台保持活跃已关闭') { return set(tabId, false, reason); }
  function detached(source, reason) {
    const entry = entries.get(source?.tabId);
    if (!entry || !entry.owned && !entry.attaching) return;
    entry.owned = false;
    if (entry.expectedDetach) return;
    entry.lostWhileAttaching = true; entry.want = false; ++entry.version;
    publish(entry, 'error', reason === 'target_closed' ? '游戏页面已关闭，后台保持活跃已停止' : '后台保持活跃连接已断开，请重新开启；未自动重连', false,
      { errorCode: 'DEBUGGER_DETACHED', errorStage: 'detach', browserError: safeBrowserError(reason) });
    entry.queue = entry.queue.catch(() => {}).then(async () => {
      const warning = await restoreDiscardable(entry);
      if (warning && !entry.want) publish(entry, 'error', entry.state.message + '；' + warning);
    });
  }
  function updated(tabId, changes) {
    const entry = entries.get(tabId);
    if (entry && (entry.want || entry.owned || entry.attaching) &&
        (changes?.status === 'loading' || changes?.url && !isGameUrl(changes.url)))
      void release(tabId, '页面已刷新或跳转，后台模式已关闭；请重新开启');
  }
  function removed(tabId) {
    const entry = entries.get(tabId);
    if (entry) void release(tabId, '游戏页面已关闭，后台模式已停止');
  }
  chrome.debugger?.onDetach?.addListener(detached);
  chrome.tabs?.onUpdated?.addListener(updated);
  chrome.tabs?.onRemoved?.addListener(removed);
  async function stop() {
    stopped = true;
    chrome.debugger?.onDetach?.removeListener?.(detached);
    chrome.tabs?.onUpdated?.removeListener?.(updated);
    chrome.tabs?.onRemoved?.removeListener?.(removed);
    await Promise.all([...entries.keys()].map(tabId => release(tabId, '后台保持活跃已停止')));
  }
  return { set, view, release, stop };
}
