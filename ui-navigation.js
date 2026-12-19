/* Ordinary chapter entry through the supported game's public Adventure API. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PCLabUINavigation = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  function aborted() { var error = new Error('已取消方案'); error.name = 'AbortError'; return error; }
  function create(options) {
    var doc = options.document, interval = options.setInterval || setInterval, clear = options.clearInterval || clearInterval;
    var waiters = new Set();
    function blocked() { return !!doc.querySelector('#modal-root.open, .capture-sequence'); }
    function api() {
      var runtime = typeof options.getRuntime === 'function' ? options.getRuntime() : null;
      if (!runtime || typeof runtime.Adventure?.setChapter !== 'function')
        throw new Error('游戏章节接口不可用，请重新检测游戏逻辑');
      return runtime.Adventure;
    }
    function waitUntilDue(hooks) {
      return new Promise(function (resolve, reject) {
        var timer, finished = false;
        function end(error) {
          if (finished) return;
          finished = true;
          if (timer != null) clear(timer);
          waiters.delete(inspect);
          hooks.signal?.removeEventListener('abort', cancel);
          if (error) reject(error); else resolve();
        }
        function cancel() { end(aborted()); }
        function inspect() {
          if (finished) return;
          try {
            if (hooks.signal?.aborted) throw aborted();
            hooks.check(false);
            api();
            if (!blocked() && hooks.due()) end();
          } catch (error) {
            if (error.code !== 'PCLP_WAIT') end(error);
          }
        }
        hooks.signal?.addEventListener('abort', cancel, { once: true });
        waiters.add(inspect);
        if (!options.externalPolling) timer = interval(inspect, 25);
        inspect();
      });
    }
    async function run(command, hooks) {
      if (!/^(kanto|johto|hoenn|sinnoh|unova|kalos)$/.test(command.reg) ||
          !Number.isSafeInteger(command.chapter) || command.chapter < 0) throw new Error('目标章节无效');
      if (hooks.signal?.aborted) throw aborted();
      hooks.check(false);
      api();
      if (typeof hooks.prepared === 'function') hooks.prepared();
      await waitUntilDue(hooks);
      if (hooks.signal?.aborted) throw aborted();
      // Keep the last guard, API call and exact route snapshot synchronous.
      var checked = hooks.check(true), adventure = api();
      if (blocked()) { var waiting = new Error('等待游戏弹窗结束'); waiting.code = 'PCLP_WAIT'; throw waiting; }
      hooks.beforeClick(null, checked);
      if (adventure.setChapter(command.chapter) !== true) throw new Error('游戏未接受目标章节，请检查解锁和当前状态');
      hooks.afterClick();
    }
    return { run: run, wake: function () { Array.from(waiters).forEach(function (inspect) { inspect(); }); } };
  }
  return { create: create };
});
