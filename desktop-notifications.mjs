/** System notices for a paused jump. Observing data never focuses a game tab. */
const PREFIX = 'shiny-counter-';
const ORIGINS = new Set(['https://pokecatch-online.app', 'https://pokecatch-online.pages.dev', 'https://pokecatch-online.netlify.app']);
const gameUrl = value => { try { return ORIGINS.has(new URL(value).origin); } catch { return false; } };
const text = value => String(value || '').slice(0, 180);

export function createDesktopNotifications(chrome) {
  const entries = new Map();
  let stopped = false;
  function entryFor(tabId) {
    if (!entries.has(tabId)) entries.set(tabId, { tabId, episode: null, generation: 0, queue: Promise.resolve() });
    return entries.get(tabId);
  }
  function enqueue(entry, operation) {
    const generation = entry.generation;
    entry.queue = entry.queue.catch(() => {}).then(() => {
      if (entries.get(entry.tabId) !== entry || entry.generation !== generation) return;
      return operation();
    }).catch(() => {}); // Notification permission failures must not affect gameplay.
  }
  function show(entry, title, message, persistent) {
    enqueue(entry, () => chrome.notifications?.create(PREFIX + entry.tabId, {
      type: 'basic', iconUrl: chrome.runtime.getURL('notification.png'), title,
      message, priority: 1, requireInteraction: persistent
    }));
  }
  function clear(entry) {
    enqueue(entry, () => chrome.notifications?.clear(PREFIX + entry.tabId));
  }
  function observe({ tabId, connection, route, backgroundEnabled }) {
    if (stopped || !Number.isInteger(tabId) || !chrome.notifications?.create) return;
    const existing = entries.get(tabId), episode = existing?.episode;
    const sameTask = episode && route?.id === episode.id;
    const waiting = connection?.status === 'waiting';
    if (episode && (!sameTask || ['idle', 'cancelled', 'completed'].includes(route?.status))) {
      existing.episode = null; clear(existing);
    }
    if (waiting && route?.status === 'armed' && route.id) {
      const entry = entryFor(tabId);
      if (entry.episode?.id === route.id) return;
      entry.episode = { id: route.id, name: text(route.targetName) || '所选目标' };
      show(entry, '寻闪助手：跳图已暂停', entry.episode.name + '：计数连接异常，正在等待恢复。'
        + (backgroundEnabled ? '后台保活仍开启。' : '') + '点击通知返回游戏。', true);
      return;
    }
    const entry = entries.get(tabId), paused = entry?.episode;
    if (!paused || paused.id !== route?.id) return;
    if (['failed', 'missed'].includes(route.status)) {
      entry.episode = null;
      show(entry, route.status === 'missed' ? '寻闪助手：已错过重进窗口' : '寻闪助手：目标已停止',
        paused.name + '：' + text(route.message || '请返回游戏重新选择方案。')
          + (backgroundEnabled ? '后台保活仍开启。' : ''), true);
    } else if (!waiting && route.status === 'armed') {
      entry.episode = null;
      show(entry, '寻闪助手：计数已恢复', paused.name + '：已恢复连接，继续核对并等待当前重进窗口。', false);
    }
  }
  function remove(tabId) {
    const entry = entries.get(tabId);
    if (!entry) return;
    ++entry.generation; entry.episode = null;
    // Serialize clearing after any create already in flight.
    entry.queue = entry.queue.catch(() => {}).then(() => chrome.notifications?.clear(PREFIX + tabId)).catch(() => {});
    entries.delete(tabId);
  }
  function clicked(id) {
    if (!id.startsWith(PREFIX) || !/^\d+$/.test(id.slice(PREFIX.length))) return;
    const tabId = Number(id.slice(PREFIX.length));
    const entry = entries.get(tabId);
    if (stopped || !entry) return;
    void (async () => {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (stopped || entries.get(tabId) !== entry || !gameUrl(tab?.url)) return;
        await chrome.tabs.update(tabId, { active: true });
        if (Number.isInteger(tab.windowId)) await chrome.windows?.update(tab.windowId, { focused: true });
        await chrome.notifications.clear(id);
      } catch { /* The user may have closed the tab before clicking. */ }
    })();
  }
  chrome.notifications?.onClicked?.addListener(clicked);
  return { observe, remove, stop() {
    stopped = true;
    chrome.notifications?.onClicked?.removeListener?.(clicked);
    for (const tabId of [...entries.keys()]) remove(tabId);
  } };
}
