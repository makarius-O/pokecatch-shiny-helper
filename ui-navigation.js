/* Exact ordinary-chapter buttons from the supported official map UI. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PCLabUINavigation = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  function aborted() { var error = new Error('已取消方案'); error.name = 'AbortError'; return error; }
  function usable(element) {
    return !!(element && element.isConnected !== false && !element.disabled && !element.hidden &&
      element.getAttribute('aria-disabled') !== 'true' && element.getClientRects().length);
  }
  function create(options) {
    var doc = options.document, interval = options.setInterval || setInterval, clear = options.clearInterval || clearInterval;
    var Observer = options.MutationObserver || MutationObserver;
    var clock = options.now || Date.now, waiters = new Set();
    function modalOpen() { return !!doc.querySelector('#modal-root.open'); }
    function waitFor(predicate, signal, check, timeout, timeoutMessage) {
      return new Promise(function (resolve, reject) {
        var timer, observer, finished = false, elapsed = 0, lastInspect = clock(), paused = false;
        function end(error, value) {
          if (finished) return; finished = true;
          if (timer) clear(timer); if (observer) observer.disconnect();
          waiters.delete(inspect);
          if (signal) signal.removeEventListener('abort', cancel);
          if (error) reject(error); else resolve(value);
        }
        function cancel() { end(aborted()); }
        function inspect() {
          if (finished) return;
          try {
            if (signal && signal.aborted) throw aborted();
            check(false);
            var at = clock();
            if (!paused) elapsed += Math.max(0, at - lastInspect);
            lastInspect = at; paused = false;
            if (modalOpen()) throw new Error('游戏出现弹窗，请手动处理后重选方案');
            var value = predicate();
            if (value) return end(null, value);
            if (timeout && elapsed >= timeout) throw new Error(timeoutMessage || '未找到目标章节按钮，请打开游戏地图后重选方案');
          } catch (error) {
            if (error.code === 'PCLP_WAIT') { lastInspect = clock(); paused = true; return; }
            end(error);
          }
        }
        if (signal) signal.addEventListener('abort', cancel, { once: true });
        waiters.add(inspect);
        observer = new Observer(inspect); observer.observe(doc.documentElement, { childList: true, subtree: true, attributes: true,
          attributeFilter: ['class', 'disabled', 'hidden', 'aria-disabled', 'data-ch', 'data-rg', 'data-go', 'data-restart'] });
        if (!options.externalPolling) timer = interval(inspect, 25);
        inspect();
      });
    }
    function scope() { return doc.querySelector('#screen-map.active #map-root'); }
    function adventureActive() { return doc.querySelector('#screen-adventure.active'); }
    function mapEntry() {
      var tab = Array.from(doc.querySelectorAll('#tabs [data-screen="map"], #side [data-screen="map"]')).find(usable);
      if (tab) return { button: tab, viaAdventure: false };
      // These official controls open the chapter map from adventure. Outside
      // adventure, the side control first returns to that screen instead.
      if (adventureActive()) {
        var chapter = [doc.querySelector('#chapter-btn'), doc.querySelector('#side-chapter')].find(usable);
        return chapter ? { button: chapter, viaAdventure: false } : null;
      }
      var side = doc.querySelector('#side-chapter');
      return usable(side) ? { button: side, viaAdventure: true } : null;
    }
    function clickEntry(entry, check) {
      check(false);
      var current = mapEntry();
      if (modalOpen() || !current || current.button !== entry.button || current.viaAdventure !== entry.viaAdventure || !usable(entry.button))
        throw new Error('地图入口已变化，请打开地图后重选方案');
      entry.button.click();
    }
    function element(selector) { var root = scope(); return root && root.querySelector(selector); }
    function selected(command) {
      return usable(element('.rg.open.active[data-rg="' + command.reg + '"]')) &&
        !!element('.mp-row.sel[data-ch="' + command.chapter + '"]');
    }
    function action(command) {
      if (!selected(command)) return null;
      var save = options.getState(), current = save && save.adv && save.adv.chapter === command.chapter;
      var selector = current ? '.mp-restart[data-restart="' + command.chapter + '"]' : '.mp-go[data-go="' + command.chapter + '"]';
      var button = element('.pg-info .ch-det ' + selector);
      return usable(button) ? button : null;
    }
    async function run(command, hooks) {
      if (!/^(kanto|johto|hoenn|sinnoh|unova|kalos)$/.test(command.reg) || !Number.isSafeInteger(command.chapter)) throw new Error('目标章节无效');
      var signal = hooks.signal, check = hooks.check;
      check(false);
      if (!scope()) {
        var entry = await waitFor(mapEntry, signal, check, 3000, '未找到游戏地图入口，请先打开地图后重选方案');
        clickEntry(entry, check);
        if (entry.viaAdventure) {
          await waitFor(adventureActive, signal, check, 3000, '未能返回冒险页面，请先打开地图后重选方案');
          entry = await waitFor(mapEntry, signal, check, 3000, '未找到游戏地图入口，请先打开地图后重选方案');
          clickEntry(entry, check);
        }
        await waitFor(scope, signal, check, 3000, '游戏地图未打开，请手动打开地图后重选方案');
      }
      if (!usable(element('.rg.open.active[data-rg="' + command.reg + '"]'))) {
        var region = await waitFor(function () {
          var card = element('.rg.open[data-rg="' + command.reg + '"]'); return usable(card) ? card : null;
        }, signal, check, 3000);
        check(false); region.click();
      }
      var row = await waitFor(function () {
        var target = element('.mp-row[data-ch="' + command.chapter + '"]');
        return usable(target) && !target.classList.contains('locked') ? target : null;
      }, signal, check, 3000);
      check(false); row.click();
      // A temporary Mega raid can be the default chapter detail. Select the
      // ordinary chapter tab explicitly; never click a data-zone/raid action.
      var chapterTab = element('.pg-info .ch-det [data-ch-tab="chapter"]');
      if (usable(chapterTab) && !chapterTab.classList.contains('on')) { check(false); chapterTab.click(); }
      var preparedButton = await waitFor(function () { return action(command); }, signal, check, 3000);
      check(false);
      if (modalOpen() || preparedButton !== action(command) || !usable(preparedButton)) throw new Error('目标地图尚未准备，请重选方案');
      if (typeof hooks.prepared === 'function') hooks.prepared(preparedButton);
      var button = await waitFor(function () {
        if (!selected(command)) throw new Error('地图选择已变化，请重选方案');
        return hooks.due() ? action(command) : null;
      }, signal, check, 0);
      // Current source has no confirmation for these two ordinary buttons.
      // Never use a generic modal primary button or an internal API fallback.
      if (modalOpen() || button !== action(command) || !usable(button)) throw new Error('章节按钮已变化，请重选方案');
      // One fresh final check, immediately before the click. Its result is
      // passed through so the owner need not repeat a full guard calculation.
      var checked = check(true);
      hooks.beforeClick(button, checked);
      button.click();
      if (modalOpen()) throw new Error('游戏出现未识别确认弹窗，请手动处理');
      // Keep this synchronous: capture newly generated nodes before yielding
      // to any subsequent game tick. The server verifies this exact snapshot.
      hooks.afterClick();
    }
    return { run: run, wake: function () { Array.from(waiters).forEach(function (inspect) { inspect(); }); } };
  }
  return { create: create };
});
