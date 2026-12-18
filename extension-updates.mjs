import './update-mirrors.js';

const CACHE_MS = 30 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 45 * 1000;
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_NOTES = 4000;

function versionOf(value) {
  if (typeof value !== 'string' || !/^v?(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){0,3}$/i.test(value)) return null;
  const version = value.replace(/^v/i, ''), parts = version.split('.').map(Number);
  return parts.every(n => n <= 65535) && parts.some(n => n > 0) ? { version, parts } : null;
}
function compareVersions(a, b) {
  for (let i = 0; i < 4; i++) {
    const diff = (a.parts[i] || 0) - (b.parts[i] || 0);
    if (diff) return Math.sign(diff);
  }
  return 0;
}
function repositoryOf(value) {
  const owner = typeof value?.owner === 'string' ? value.owner.trim() : '';
  const repo = typeof value?.repo === 'string' ? value.repo.trim() : '';
  if (!/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(owner) || !/^[a-z\d_.-]{1,100}$/i.test(repo) || /^\.{1,2}$/.test(repo)) return null;
  return { owner, repo };
}
function sameRepository(a, b) {
  return a && b && a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();
}
function githubUrl(value, repository, kind, tag, filename = null) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port || url.username || url.password || url.search || url.hash) return null;
    const parts = url.pathname.split('/').slice(1).map(decodeURIComponent);
    if (parts.some(part => !part || part === '.' || part === '..' || /[\\/\u0000-\u001f\u007f]/.test(part))) return null;
    if (parts[0]?.toLowerCase() !== repository.owner.toLowerCase() || parts[1]?.toLowerCase() !== repository.repo.toLowerCase() || parts[2] !== 'releases') return null;
    if (kind === 'release' && parts.length === 5 && parts[3] === 'tag' && parts[4] === tag) return url.href;
    if (kind === 'download' && parts.length === 6 && parts[3] === 'download' && parts[4] === tag && parts[5] === filename && /\.zip$/i.test(filename || '')) return url.href;
  } catch { /* An unrecognised URL is never exposed as a link. */ }
  return null;
}
const cleanNotes = value => typeof value === 'string'
  ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, MAX_NOTES) : '';
const blankRelease = () => ({ latestVersion: null, releaseUrl: null, downloadUrl: null, notes: '',
  tag: null, zipPath: null, zipName: null, sha256: null, releasedAt: null,
  mirrorId: null, mirrorLabel: null, installReady: false });
function successMessage(status, version, downloadUrl, currentVersion) {
  if (status === 'empty') return '未找到公开的稳定版本，请确认仓库和 Release 已发布';
  if (status === 'latest') return compareVersions(versionOf(version), versionOf(currentVersion)) < 0
    ? `无需更新（当前 ${currentVersion}，发布版 ${version}）` : `已是最新版本（${currentVersion}）`;
  return `发现新版本 ${version}${downloadUrl ? '' : '，发布页暂无 ZIP 安装包'}`;
}

async function readJson(response) {
  const length = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(length) && length > MAX_JSON_BYTES) throw new Error('GitHub 发布信息过大，无法读取');
  let text;
  if (response.body?.getReader) {
    const reader = response.body.getReader(), chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_JSON_BYTES) { await reader.cancel(); throw new Error('GitHub 发布信息过大，无法读取'); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    text = new TextDecoder().decode(bytes);
  } else {
    text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_JSON_BYTES) throw new Error('GitHub 发布信息过大，无法读取');
  }
  try { return JSON.parse(text); } catch { throw new Error('GitHub 返回的发布信息无法解析'); }
}

function checkedZipPath(value) {
  if (typeof value !== 'string' || !value || value.length > 500 || value.startsWith('/') || value.includes('..') || /[\\:\u0000-\u001f\u007f?#]/.test(value) || !/\.zip$/i.test(value)) return null;
  try {
    if (value.split('/').some(part => !part || part === '.' || /[\\/:\u0000-\u001f\u007f]/.test(decodeURIComponent(part)) || decodeURIComponent(part).includes('..'))) return null;
  } catch { return null; }
  return value;
}

/** Reads public update metadata. Download/install is a separate manual-page action. */
export function createPluginUpdater({ currentVersion, repository, clock = Date.now, fetcher = globalThis.fetch?.bind(globalThis),
  loadCache = async () => null, saveCache = async () => {}, onChange = () => {} } = {}) {
  const current = versionOf(currentVersion), repo = repositoryOf(repository);
  const mirrors = globalThis.ShinyUpdateMirrors;
  let state = { status: repo ? current ? 'idle' : 'error' : 'unconfigured', currentVersion: String(currentVersion || ''),
    ...blankRelease(), checkedAt: null, error: current || !repo ? null : '当前扩展版本号无效',
    message: !repo ? '尚未配置 GitHub 更新仓库' : !current ? '当前扩展版本号无效' : '尚未检查更新' };
  let stopped = false, inFlight = null, controller = null, lastRecord = null, lastAttemptAt = null, lastAttemptFailed = false;
  const now = () => Number(clock());
  const view = () => ({ ...state });
  function update(patch) {
    state = { ...state, ...patch };
    if (!stopped) try { onChange(view()); } catch { /* UI delivery cannot affect a check. */ }
  }
  function manifestRecord(manifest, mirror) {
    const version = versionOf(manifest?.version), tagVersion = versionOf(manifest?.tag);
    if (!version || !tagVersion || version.version !== tagVersion.version) throw new Error('更新清单版本号与标签不一致');
    const zipPath = checkedZipPath(manifest.zipPath), zipName = manifest.zipName || zipPath?.split('/').at(-1);
    if (!zipPath || typeof zipName !== 'string' || zipName !== zipPath.split('/').at(-1)) throw new Error('更新清单的 ZIP 路径无效');
    if (typeof manifest.sha256 !== 'string' || !/^[a-f\d]{64}$/i.test(manifest.sha256)) throw new Error('更新清单缺少有效的 SHA-256 校验值');
    const knownMirror = mirrors.MIRRORS.find(item => item.id === mirror?.id);
    if (!knownMirror) throw new Error('更新清单来源无法识别');
    const tag = manifest.tag;
    return { status: compareVersions(version, current) > 0 ? 'available' : 'latest', latestVersion: version.version,
      releaseUrl: `https://github.com/${repo.owner}/${repo.repo}/releases/tag/${encodeURIComponent(tag)}`,
      downloadUrl: `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${encodeURIComponent(tag)}/${zipPath.split('/').map(encodeURIComponent).join('/')}`,
      notes: cleanNotes(Array.isArray(manifest.changelog) ? manifest.changelog.filter(item => typeof item === 'string').join('\n') : manifest.changelog),
      tag, zipPath, zipName, sha256: manifest.sha256.toLowerCase(),
      releasedAt: typeof manifest.releasedAt === 'string' && Number.isFinite(Date.parse(manifest.releasedAt)) ? manifest.releasedAt : null,
      mirrorId: knownMirror.id, mirrorLabel: knownMirror.label, installReady: true };
  }
  function cachedRecord(value) {
    if (!value || value.schemaVersion !== 2 || value.currentVersion !== currentVersion || !sameRepository(repositoryOf(value.repository), repo)) return null;
    if (!Number.isFinite(value.checkedAt) || value.checkedAt < 0 || value.checkedAt > now() || now() - value.checkedAt >= CACHE_MS) return null;
    if (value.status === 'empty') return { status: 'empty', ...blankRelease(), checkedAt: value.checkedAt };
    const version = versionOf(value.tag);
    if (!version || version.version !== value.latestVersion || !['available', 'latest'].includes(value.status)) return null;
    const status = compareVersions(version, current) > 0 ? 'available' : 'latest';
    if (value.status !== status) return null;
    if (value.installReady === true) {
      try {
        const record = manifestRecord({ version: value.latestVersion, tag: value.tag, zipPath: value.zipPath, zipName: value.zipName,
          sha256: value.sha256, releasedAt: value.releasedAt, changelog: value.notes }, { id: value.mirrorId });
        if (value.releaseUrl !== record.releaseUrl || value.downloadUrl !== record.downloadUrl) return null;
        return { ...record, checkedAt: value.checkedAt };
      } catch { return null; }
    }
    if (value.installReady !== false || value.mirrorId !== 'releases-api') return null;
    const releaseUrl = githubUrl(value.releaseUrl, repo, 'release', value.tag);
    if (!releaseUrl) return null;
    let downloadUrl = null;
    if (value.downloadUrl != null) {
      let filename;
      try { filename = decodeURIComponent(new URL(value.downloadUrl).pathname.split('/').at(-1)); } catch { return null; }
      downloadUrl = githubUrl(value.downloadUrl, repo, 'download', value.tag, filename);
      if (!downloadUrl) return null;
    }
    return { ...blankRelease(), status, latestVersion: version.version, releaseUrl, downloadUrl, notes: cleanNotes(value.notes),
      checkedAt: value.checkedAt, tag: value.tag, mirrorId: 'releases-api', mirrorLabel: 'GitHub Releases' };
  }
  function exposeRecord(record) {
    let message = successMessage(record.status, record.latestVersion, record.downloadUrl, current.version);
    if (record.status === 'available' && !record.installReady) message = `发现新版本 ${record.latestVersion}，尚未发布自动更新清单`;
    update({ ...record, error: null, message });
  }
  const ready = (async () => {
    if (!repo || !current) return view();
    try {
      const record = cachedRecord(await loadCache());
      if (record && !stopped) { lastRecord = record; exposeRecord(record); }
    } catch { /* An unavailable cache does not prevent a network check. */ }
    return view();
  })();

  function check({ force = false } = {}) {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      await ready;
      if (stopped || !repo || !current) return view();
      if (!force && lastRecord && state.status !== 'error' && now() - lastRecord.checkedAt >= 0 && now() - lastRecord.checkedAt < CACHE_MS) return view();
      if (!force && lastAttemptFailed && lastAttemptAt != null && now() - lastAttemptAt >= 0 && now() - lastAttemptAt < RETRY_MS) return view();
      const previous = view();
      lastAttemptAt = now();
      update({ status: 'checking', error: null, message: '正在检查更新…' });
      controller = new AbortController();
      let timedOut = false;
      const timeout = setTimeout(() => { timedOut = true; controller?.abort(); }, TIMEOUT_MS);
      try {
        if (typeof fetcher !== 'function') throw new Error('浏览器不支持更新检查');
        if (!mirrors?.fetchUpdateManifest || !sameRepository({ owner: mirrors.REPO_OWNER, repo: mirrors.REPO_NAME }, repo)) throw new Error('更新镜像仓库与配置不一致');
        let mirrorHit, record;
        try { mirrorHit = await mirrors.fetchUpdateManifest({ signal: controller.signal, fetcher }); }
        catch (error) { if (controller.signal.aborted) throw error; }
        if (mirrorHit) record = manifestRecord(mirrorHit.manifest, mirrorHit.mirror);
        else {
        const apiController = new AbortController();
        const abortApi = () => apiController.abort();
        controller.signal.addEventListener('abort', abortApi, { once: true });
        const apiTimeout = setTimeout(() => { timedOut = true; apiController.abort(); }, 10000);
        try {
        const response = await fetcher(`https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/releases/latest`, {
          credentials: 'omit', cache: 'no-store', redirect: 'error', signal: apiController.signal,
          headers: { Accept: 'application/vnd.github+json' },
        });
        if (response.status === 404) record = { status: 'empty', ...blankRelease() };
        else {
          if (response.status === 429 || response.status === 403 && response.headers?.get?.('x-ratelimit-remaining') === '0')
            throw new Error('GitHub 查询次数已达限制，请稍后重试');
          if (!response.ok) throw new Error(`GitHub 查询失败（HTTP ${response.status}），请稍后重试`);
          const release = await readJson(response);
          if (!release || release.draft !== false || release.prerelease !== false) throw new Error('发布信息不是已公开的稳定版本');
          const version = versionOf(release.tag_name);
          if (!version) throw new Error('发布版本号无法识别，请使用 v1.0.25 这样的数字版本');
          const releaseUrl = githubUrl(release.html_url, repo, 'release', release.tag_name);
          if (!releaseUrl) throw new Error('发布页地址不属于配置的 GitHub 仓库');
          const zipAssets = (Array.isArray(release.assets) ? release.assets : []).filter(asset => typeof asset?.name === 'string' && /\.zip$/i.test(asset.name));
          let downloadUrl = null;
          for (const asset of zipAssets) {
            if (asset.state && asset.state !== 'uploaded') continue;
            downloadUrl = githubUrl(asset.browser_download_url, repo, 'download', release.tag_name, asset.name);
            if (downloadUrl) break;
          }
          if (zipAssets.length && !downloadUrl) throw new Error('ZIP 安装包地址不属于配置的 GitHub 仓库');
          record = { ...blankRelease(), status: compareVersions(version, current) > 0 ? 'available' : 'latest', latestVersion: version.version,
            releaseUrl, downloadUrl, notes: cleanNotes(release.body), tag: release.tag_name,
            mirrorId: 'releases-api', mirrorLabel: 'GitHub Releases' };
        }
        } finally { clearTimeout(apiTimeout); controller.signal.removeEventListener('abort', abortApi); }
        }
        if (stopped) return view();
        record.checkedAt = now();
        lastRecord = record; lastAttemptFailed = false;
        exposeRecord(record);
        try { await saveCache({ schemaVersion: 2, repository: { ...repo }, currentVersion, ...record }); } catch { /* A valid result is still usable without a cache. */ }
      } catch (error) {
        if (!stopped) {
          lastAttemptFailed = true;
          const message = timedOut ? '更新检查超时，请检查网络后重试' : error?.name === 'TypeError' || error?.name === 'AbortError'
            ? '无法连接更新源，请检查网络后重试' : error?.message || '更新检查失败，请稍后重试';
          update({ status: 'error', error: message, message });
        }
      } finally {
        clearTimeout(timeout); controller = null;
        if (stopped && state.status === 'checking') state = previous;
      }
      return view();
    })().finally(() => { inFlight = null; });
    return inFlight;
  }
  function stop() {
    stopped = true;
    controller?.abort();
  }
  return { ready, view, check, stop };
}
