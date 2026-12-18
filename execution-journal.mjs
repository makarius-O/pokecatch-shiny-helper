/** Bounded execution summaries in the extension's own IndexedDB. No save data. */
const KINDS = new Set(['armed', 'accepted', 'prepared', 'dispatching', 'completed', 'failed', 'missed', 'cancelled', 'rejected', 'interrupted', 'bg-enabled', 'bg-disabled', 'bg-error', 'rechecking', 'revalidated', 'link-waiting', 'link-restored']);
const TEXT = ['message', 'targetName', 'chapterLabel', 'step', 'sourceId', 'requestId', 'id', 'stage', 'errorCode', 'errorStage', 'browserError'];
const NUMBERS = ['targetId', 'chapter', 'n', 'entryFrom', 'entryUntil', 'wildN', 'counterAgeMs', 'receivedAgeMs'];
const browserDiagnostic = value => value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '')
  .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+/gi, '[网址]')
  .replace(/\b(?:blob|data|about):[^\s<>"']+/gi, '[网址]')
  .replace(/(?:\b[a-z]:[\\/]|\\\\)[^<>"'|]*/gi, '[本地路径]')
  .replace(/(^|[\s"'(=\[{])\/(?!\/)[^<>"'|]*/g, '$1[本地路径]')
  .replace(/\.{1,2}[\\/][^<>"'|]*/g, '[本地路径]')
  .replace(/\s+/g, ' ').trim().slice(0, 240);
export function executionSummary(value) {
  if (!value || !KINDS.has(value.kind) || !Number.isFinite(value.at)) return null;
  const out = { at: value.at, kind: value.kind };
  for (const key of TEXT) if (typeof value[key] === 'string') out[key] = key === 'browserError' ? browserDiagnostic(value[key]) : value[key].slice(0, key === 'message' ? 300 : 160);
  for (const key of NUMBERS) if (Number.isSafeInteger(value[key]) && value[key] >= 0) out[key] = value[key];
  for (const key of ['ready', 'pageVisible', 'portConnected']) if (typeof value[key] === 'boolean') out[key] = value[key];
  return out;
}
export function boundedHistory(values, limit = 50) {
  return (Array.isArray(values) ? values : []).map(executionSummary).filter(Boolean).slice(-Math.min(50, Math.max(1, limit)));
}
export function executionLogExport(values, { version = 'unknown', now = Date.now(), warning } = {}) {
  const report = {
    schemaVersion: 1,
    plugin: { name: '寻闪助手', version: String(version).slice(0, 32) },
    exportedAt: new Date(now).toISOString(),
    timeZone: 'Asia/Hong_Kong',
    recordLimit: 50,
    records: boundedHistory(values)
  };
  if (warning) report.warning = String(warning).slice(0, 400);
  return report;
}
export function panelPosition(value) {
  return value && Number.isFinite(value.x) && Number.isFinite(value.y) && value.x >= 0 && value.y >= 0 && value.x <= 100000 && value.y <= 100000
    ? { x: value.x, y: value.y } : null;
}
export function createExecutionJournal({ indexedDB = globalThis.indexedDB, name = 'pokecatch-shiny-execution' } = {}) {
  let opening, writes = Promise.resolve();
  const available = !!indexedDB?.open;
  function open() {
    if (!available) return Promise.reject(new Error('当前环境无法保存执行记录'));
    if (!opening) opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('state')) request.result.createObjectStore('state');
      };
      request.onerror = () => reject(new Error('执行记录数据库无法打开'));
      request.onblocked = () => reject(new Error('执行记录数据库被其他页面占用'));
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = null; };
        resolve(db);
      };
    });
    return opening;
  }
  async function readStored(key) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('state', 'readonly'), request = tx.objectStore('state').get(key);
      let value;
      request.onsuccess = () => { value = request.result; };
      tx.oncomplete = () => resolve(value);
      tx.onerror = tx.onabort = () => reject(new Error('本地设置读取失败'));
    });
  }
  function writeStored(key, value) {
      writes = writes.catch(() => {}).then(async () => {
        const db = await open();
        return new Promise((resolve, reject) => {
          const tx = db.transaction('state', 'readwrite');
          tx.objectStore('state').put(value, key);
          tx.oncomplete = () => resolve();
          tx.onerror = tx.onabort = () => reject(new Error('本地设置保存失败'));
        });
      });
      return writes;
  }
  return {
    available,
    async load() { return boundedHistory(await readStored('history')); },
    save(values) { return writeStored('history', boundedHistory(values)); },
    async loadPosition() { return panelPosition(await readStored('panel-position')); },
    savePosition(value) { return writeStored('panel-position', panelPosition(value)); },
    async loadVerifiedBuilds() { const value = await readStored('verified-builds'); return Array.isArray(value) ? value.slice(-32) : []; },
    saveVerifiedBuilds(values) { return writeStored('verified-builds', Array.isArray(values) ? values.slice(-32) : []); },
    loadUpdateCache() { return readStored('plugin-update'); },
    saveUpdateCache(value) { return writeStored('plugin-update', value); }
  };
}
