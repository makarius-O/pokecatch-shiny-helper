import { prepareZip, writePreparedPackage } from './update-install-core.mjs';

const PLUGIN_NAME = '寻闪助手', DB_NAME = 'ShinyUpdaterDB', DB_STORE = 'kv', HANDLE_KEY = 'pluginDirHandle';
const $ = id => document.getElementById(id);
const canWriteDirectory = typeof window.showDirectoryPicker === 'function';
let currentVersion = '';
try { currentVersion = String(chrome.runtime.getManifest().version || ''); } catch { /* handled by the state request */ }
let state = null, dirHandle = null, dirInfo = null, directoryRemembered = false, busy = false, checking = false, completed = false, statePoll = null;
const blobUrls = new Set();

function errorText(error) { return error?.message || String(error || '未知错误'); }
function message(text = '', tone = '') { $('message').textContent = text; $('message').className = `message${tone ? ` ${tone}` : ''}`; $('message').hidden = !text; }
function log(text, tone = '') { const row = document.createElement('li'); row.textContent = text; if (tone) row.className = tone; $('log').append(row); $('log').scrollTop = $('log').scrollHeight; }
function progress(value, text) { $('progress').value = Math.max(0, Math.min(100, Number(value) || 0)); $('progress-label').textContent = text; }
function validVersion(value) { return typeof value === 'string' && /^\d+(?:\.\d+){2,3}$/.test(value); }
function compareVersions(a, b) {
  const left = String(a).split('.').map(Number), right = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) { const delta = (left[i] || 0) - (right[i] || 0); if (delta) return Math.sign(delta); }
  return 0;
}
function githubUrl(value) {
  try { const url = new URL(value); return url.protocol === 'https:' && url.hostname === 'github.com' && !url.username && !url.password && !url.port ? url.href : null; }
  catch { return null; }
}
function packageReady(value = state) {
  return value?.installReady === true && validVersion(value.latestVersion) && typeof value.tag === 'string' && value.tag.length > 0
    && typeof value.zipPath === 'string' && value.zipPath.length > 0 && typeof value.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(value.sha256);
}
function wouldDowngrade(value = state, directoryVersion = dirInfo?.version) {
  if (!validVersion(value?.latestVersion)) return false;
  return [currentVersion, directoryVersion].some(version => validVersion(version) && compareVersions(version, value.latestVersion) > 0);
}
function request(payload, timeout = 90000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('等待更新服务超时，请稍后重试')), timeout);
    try {
      chrome.runtime.sendMessage(payload, response => {
        clearTimeout(timer);
        const failure = chrome.runtime.lastError;
        if (failure) { reject(new Error(failure.message || '插件连接已中断，请重新打开更新页')); return; }
        if (response?.ok !== true) { reject(new Error(response?.message || response?.error || '更新服务没有确认操作')); return; }
        resolve(response);
      });
    } catch (error) { clearTimeout(timer); reject(error); }
  });
}

function openDb() {
  return new Promise((resolve, reject) => {
    const pending = indexedDB.open(DB_NAME, 1);
    pending.onupgradeneeded = () => { if (!pending.result.objectStoreNames.contains(DB_STORE)) pending.result.createObjectStore(DB_STORE); };
    pending.onsuccess = () => resolve(pending.result);
    pending.onerror = () => reject(pending.error || new Error('目录记忆不可用'));
  });
}
async function savedDirectory(write, value) {
  let db;
  try {
    db = await openDb();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(DB_STORE, write ? 'readwrite' : 'readonly'), store = transaction.objectStore(DB_STORE);
      const operation = write ? store.put(value, HANDLE_KEY) : store.get(HANDLE_KEY);
      let result = null; operation.onsuccess = () => { result = write ? true : operation.result || null; };
      transaction.oncomplete = () => resolve(result); transaction.onerror = () => reject(transaction.error || new Error('目录记忆失败'));
      transaction.onabort = () => reject(transaction.error || new Error('目录记忆已中断'));
    });
  } catch { return write ? false : null; }
  finally { db?.close(); }
}
async function permission(handle, ask = false) {
  let value = typeof handle.queryPermission === 'function' ? await handle.queryPermission({ mode: 'readwrite' }) : 'granted';
  if (value !== 'granted' && ask && typeof handle.requestPermission === 'function') value = await handle.requestPermission({ mode: 'readwrite' });
  return value;
}
async function verifyDirectory(handle) {
  const file = await (await handle.getFileHandle('manifest.json')).getFile();
  const manifest = JSON.parse(await file.text());
  if (manifest.name !== PLUGIN_NAME || !validVersion(manifest.version)) throw new Error('请选择寻闪助手的插件文件夹，所选目录的 manifest.json 不匹配');
  return { name: handle.name || PLUGIN_NAME, version: manifest.version };
}

function paint() {
  const latest = state?.latestVersion, ready = packageReady(), downgrade = wouldDowngrade(), blocked = busy || checking || completed;
  $('current-version').textContent = currentVersion ? `v${currentVersion}` : '—';
  $('latest-version').textContent = latest ? `v${latest}` : '—';
  $('latest-version').classList.toggle('has-update', !!latest && validVersion(currentVersion) && compareVersions(latest, currentVersion) > 0);
  const descriptions = { unconfigured: '尚未配置更新仓库', idle: '等待检查更新', checking: '正在检查更新…', latest: '已是最新正式版', available: '发现新版本，可一键安装', empty: '暂时没有正式发布版本', error: '更新检查失败，请稍后重试' };
  $('version-status').textContent = checking ? '正在检查更新…' : state?.message || state?.error || descriptions[state?.status] || '正在读取更新信息…';
  $('release-status').hidden = ready && !downgrade || !state || state.status === 'checking' || checking;
  $('release-status').textContent = downgrade ? '当前安装或所选目录的版本高于云端版本，已禁止降级覆盖。'
    : state?.status === 'unconfigured' ? '尚未配置更新仓库，暂时无法一键更新。' : '当前仓库尚未发布一键更新清单，请通过发布页手动更新。';
  const release = githubUrl(state?.releaseUrl);
  $('release-link').hidden = !release;
  if (release) $('release-link').href = release; else $('release-link').removeAttribute('href');
  let checked = '';
  if (Number.isFinite(state?.checkedAt) && state.checkedAt > 0) {
    try { checked = '上次检查：' + new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Hong_Kong', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(state.checkedAt)); } catch { /* unknown time */ }
  }
  $('checked-at').textContent = [checked, state?.mirrorLabel ? `检查节点：${state.mirrorLabel}` : ''].filter(Boolean).join(' · ');
  $('notes').textContent = typeof state?.notes === 'string' ? state.notes : '';
  $('release-notes').hidden = !$('notes').textContent;
  $('desktop-install').hidden = !canWriteDirectory;
  $('unsupported-note').hidden = canWriteDirectory;
  if (!canWriteDirectory) $('manual-install').open = true;
  $('folder-name').textContent = dirHandle ? `${directoryRemembered ? '已记住' : '已选择'}：${dirHandle.name || PLUGIN_NAME}${dirInfo?.version ? ` · v${dirInfo.version}` : ' · 安装时允许写入'}` : '尚未选择';
  $('folder-name').className = dirHandle ? 'muted picked' : 'muted';
  $('pick-folder').disabled = blocked || !canWriteDirectory;
  $('install-update').disabled = blocked || !canWriteDirectory || !dirHandle || !ready || downgrade;
  $('install-update').textContent = latest ? `${compareVersions(currentVersion, latest) === 0 ? '重新安装' : '一键安装更新'} v${latest}` : '一键安装更新';
  $('download-zip').disabled = blocked || !ready || downgrade;
  $('check-update').disabled = blocked;
  $('check-update').textContent = checking ? '检查中…' : '检查更新';
}
async function refreshState(force = false) {
  if (checking || busy || completed) return;
  clearTimeout(statePoll); checking = true; paint();
  try {
    let response = await request({ type: force ? 'SHINY_UPDATE_CHECK' : 'SHINY_UPDATE_STATE' });
    state = response.state || { status: 'idle' };
    if (!force && state.status === 'idle') { response = await request({ type: 'SHINY_UPDATE_CHECK' }); state = response.state || state; }
  } catch (error) { state = { ...state, status: 'error', installReady: false, message: errorText(error) }; }
  finally {
    checking = false; paint();
    if (state?.status === 'checking') statePoll = setTimeout(() => { void refreshState(); }, 1200);
  }
}
async function restoreDirectory() {
  if (!canWriteDirectory) return;
  const saved = await savedDirectory(false);
  if (!saved) return;
  try {
    dirHandle = saved;
    if (await permission(saved) === 'granted') dirInfo = await verifyDirectory(saved);
    directoryRemembered = true;
  } catch { dirHandle = null; dirInfo = null; directoryRemembered = false; message('已记住的目录无法使用，请重新选择插件文件夹。', 'warn'); }
  paint();
}
async function pickDirectory() {
  if (busy || completed || !canWriteDirectory) return;
  busy = true; paint();
  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' }), info = await verifyDirectory(handle);
    dirHandle = handle; dirInfo = info;
    directoryRemembered = await savedDirectory(true, handle);
    message(directoryRemembered ? '插件目录已记住，下次可直接安装更新。' : '目录已选好，本次可以安装；浏览器未能记住此目录。', directoryRemembered ? '' : 'warn');
  } catch (error) { if (error?.name !== 'AbortError') message('选择失败：' + errorText(error), 'error'); }
  finally { busy = false; paint(); }
}
async function downloadVerified(snapshot) {
  if (!packageReady(snapshot)) throw new Error('当前版本尚未提供可验证的一键更新安装包');
  const mirrors = globalThis.ShinyUpdateMirrors;
  if (typeof mirrors?.downloadZipWithMirrors !== 'function') throw new Error('镜像下载模块不可用，请重新打开更新页面');
  progress(10, '正在自动选择镜像下载…');
  const downloaded = await mirrors.downloadZipWithMirrors(snapshot.tag, snapshot.zipPath, snapshot.sha256, mirror => log(`尝试镜像：${mirror.label || mirror.id || '下载节点'}`));
  if (!downloaded?.buffer?.byteLength) throw new Error('下载的安装包为空');
  if (!globalThis.crypto?.subtle) throw new Error('此浏览器无法校验安装包，请使用支持 Web Crypto 的浏览器');
  const digest = await crypto.subtle.digest('SHA-256', downloaded.buffer);
  const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  if (actual !== snapshot.sha256.toLowerCase()) throw new Error('安装包 SHA-256 不一致，已停止更新');
  log(`下载并校验完成：${downloaded.mirror?.label || '镜像节点'} · ${downloaded.buffer.byteLength.toLocaleString()} 字节`, 'ok');
  return downloaded;
}
async function installUpdate() {
  if (busy || checking || completed || !dirHandle || !packageReady() || wouldDowngrade()) return;
  busy = true; clearTimeout(statePoll); $('log').replaceChildren(); message(); progress(0, '正在检查插件目录…'); paint();
  const snapshot = { ...state }, handle = dirHandle;
  let installToken = null, written = 0, filesComplete = false;
  try {
    if (await permission(handle, true) !== 'granted') throw new Error('没有获得目录写入权限，请重新选择并允许修改文件');
    dirInfo = await verifyDirectory(handle);
    if (wouldDowngrade(snapshot, dirInfo.version)) throw new Error('当前安装或目录版本高于云端版本，禁止降级覆盖');
    const downloaded = await downloadVerified(snapshot);
    progress(40, '正在解压并校验全部文件…');
    const prepared = await prepareZip(downloaded.buffer, { expectedVersion: snapshot.latestVersion, pluginName: PLUGIN_NAME });
    if (prepared?.manifest?.name !== PLUGIN_NAME || prepared.manifest.version !== snapshot.latestVersion) throw new Error('安装包名称或版本不匹配');
    log(`全部 ${prepared.files.length} 个文件校验完成。`, 'ok');
    // Downloading and validation leave the live game untouched. Stop its task
    // and background activity only when all bytes are ready to write.
    progress(50, '准备安装，正在停止目标和后台模式…');
    const preparedReply = await request({ type: 'SHINY_UPDATE_PREPARE', version: snapshot.latestVersion, sha256: snapshot.sha256 }, 20000);
    if (typeof preparedReply.installToken !== 'string' || !preparedReply.installToken) throw new Error('更新服务未确认安装锁');
    installToken = preparedReply.installToken;
    log('已停止目标和后台模式，开始覆盖文件；manifest.json 最后写入。');
    written = await writePreparedPackage(handle, prepared, info => {
      written = info.done;
      progress(52 + Math.round(info.done / Math.max(1, info.total) * 46), `写入 ${info.done} / ${info.total}：${info.path}`);
    });
    filesComplete = true; dirInfo.version = snapshot.latestVersion;
    progress(100, '文件已写入，正在重载插件并刷新游戏页…');
    log(`已写入 ${written} 个文件，正在自动重载。`, 'ok');
    message('安装完成，即将自动重载插件并刷新游戏页。');
    await request({ type: 'SHINY_UPDATE_FINISH', installToken, version: snapshot.latestVersion }, 20000);
    installToken = null; completed = true;
  } catch (error) {
    const detail = errorText(error); log('更新未完成：' + detail, 'error');
    message(filesComplete ? '文件已写入，但自动重载结果未确认。请在扩展管理里重新加载插件，再刷新游戏页。'
      : written > 0 ? `写入中断：${detail}。请留在本页重试，暂不要刷新或重载扩展。` : `安装未开始：${detail}`, 'error');
    progress(filesComplete ? 100 : 0, filesComplete ? '文件已写入，请手动重载插件' : '更新已停止，可重试');
  } finally {
    if (installToken) {
      try { await request({ type: 'SHINY_UPDATE_ABORT', installToken }, 10000); }
      catch { log('未能确认解除安装锁；若无法重试，请稍后重新打开更新页。', 'error'); }
    }
    busy = false; paint();
  }
}
async function downloadZip() {
  if (busy || checking || completed || !packageReady() || wouldDowngrade()) return;
  busy = true; $('log').replaceChildren(); message(); paint();
  const snapshot = { ...state };
  try {
    const downloaded = await downloadVerified(snapshot), blob = new Blob([downloaded.buffer], { type: 'application/zip' });
    const href = URL.createObjectURL(blob); blobUrls.add(href);
    const link = document.createElement('a'); link.href = href;
    link.download = typeof snapshot.zipName === 'string' && /^[^\\/\0:]{1,160}\.zip$/i.test(snapshot.zipName) ? snapshot.zipName : `${PLUGIN_NAME}-v${snapshot.latestVersion}.zip`;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => { URL.revokeObjectURL(href); blobUrls.delete(href); }, 60000);
    progress(100, 'ZIP 已下载，请到扩展管理安装');
    message('安装包已通过校验并开始下载，请到浏览器扩展管理中导入或解压加载。');
  } catch (error) { message('下载失败：' + errorText(error), 'error'); progress(0, '下载未完成，可重试'); }
  finally { busy = false; paint(); }
}
function openExtensions() {
  try {
    chrome.tabs.create({ url: 'chrome://extensions/' }, () => { if (chrome.runtime.lastError) message('请手动打开浏览器的“扩展程序”页面安装更新。', 'warn'); });
  } catch { message('请在地址栏输入 chrome://extensions，或打开浏览器的“扩展程序”页面。', 'warn'); }
}

$('check-update').addEventListener('click', () => { void refreshState(true); });
$('pick-folder').addEventListener('click', () => { void pickDirectory(); });
$('install-update').addEventListener('click', () => { void installUpdate(); });
$('download-zip').addEventListener('click', () => { void downloadZip(); });
$('open-extensions').addEventListener('click', openExtensions);
window.addEventListener('pagehide', () => { clearTimeout(statePoll); for (const href of blobUrls) URL.revokeObjectURL(href); blobUrls.clear(); }, { once: true });
paint();
void Promise.all([restoreDirectory(), refreshState()]);
