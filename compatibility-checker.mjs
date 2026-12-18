/** Download and statically verify a public game bundle. Never executes its text. */
import { verifyCompatibilitySource, VERIFIER_ALGORITHM } from './compatibility-verifier.mjs';
import { BASELINE } from './compatibility-baseline.mjs';

const ORIGINS = new Set(['https://pokecatch-online.app', 'https://pokecatch-online.pages.dev', 'https://pokecatch-online.netlify.app']);
const SOURCE_ID = /^app\.([a-f0-9]{10})\.js$/;
const SHA256 = /^[a-f0-9]{64}$/;
export const CHECK_LIMITS = Object.freeze({ maxBytes: 8 * 1024 * 1024, timeoutMs: 15000 });
const failure = (code, message) => ({ ok: false, code, message });
const problem = (code, message) => Object.assign(new Error(message), { checkCode: code });

function targetUrl(sourceId, sourceUrl) {
  if (typeof sourceId !== 'string' || !SOURCE_ID.test(sourceId) || typeof sourceUrl !== 'string') return null;
  try {
    const url = new URL(sourceUrl);
    return ORIGINS.has(url.origin) && !url.username && !url.password && !url.search && !url.hash &&
      url.pathname === '/bundle/' + sourceId && url.href === sourceUrl && !/[?#]/.test(sourceUrl) ? url.href : null;
  } catch { return null; }
}

function validBaseline(value) {
  return value && value.schemaVersion === 1 && value.algorithm === VERIFIER_ALGORITHM &&
    typeof value.sourceHash === 'string' && SHA256.test(value.sourceHash) &&
    typeof value.canonicalHash === 'string' && SHA256.test(value.canonicalHash);
}

export function normalizeCompatibilityCertificate(value, baseline = BASELINE) {
  if (!validBaseline(baseline) || !value || !targetUrl(value.sourceId, value.sourceUrl) ||
      typeof value.sourceHash !== 'string' || !SHA256.test(value.sourceHash) ||
      !value.sourceHash.startsWith(SOURCE_ID.exec(value.sourceId)[1]) ||
      value.baselineHash !== baseline.sourceHash || value.canonicalHash !== baseline.canonicalHash ||
      value.algorithm !== baseline.algorithm || !Number.isFinite(value.verifiedAt) || value.verifiedAt < 0) return null;
  return Object.freeze({ sourceId: value.sourceId, sourceUrl: value.sourceUrl, sourceHash: value.sourceHash,
    baselineHash: value.baselineHash, canonicalHash: value.canonicalHash, algorithm: value.algorithm, verifiedAt: value.verifiedAt });
}

function matchesCertificate(value, { sourceId, sourceUrl, sourceHash, baseline }) {
  value = normalizeCompatibilityCertificate(value, baseline);
  return value && value.sourceId === sourceId && value.sourceUrl === sourceUrl && value.sourceHash === sourceHash &&
    value.baselineHash === baseline.sourceHash && value.canonicalHash === baseline.canonicalHash &&
    value.algorithm === baseline.algorithm && Number.isFinite(value.verifiedAt) && value.verifiedAt >= 0;
}

/** The caller binds this result to its current tab/document before activation. */
export async function checkCompatibilitySource({ sourceId, sourceUrl, cached, signal,
  fetcher = globalThis.fetch, now = Date.now, baseline = BASELINE, verifier = verifyCompatibilitySource } = {}) {
  const url = targetUrl(sourceId, sourceUrl);
  if (!url) return failure('CHECK_SOURCE_INVALID', '游戏脚本地址无效，未开始检测');
  if (!validBaseline(baseline)) return failure('CHECK_BASELINE_INVALID', '本地验证基线无效，请更新插件');
  if (typeof fetcher !== 'function' || typeof verifier !== 'function' ||
      signal && typeof signal.addEventListener !== 'function')
    return failure('CHECK_ARGUMENT_INVALID', '检测环境无效，请重新加载插件');
  if (signal?.aborted) return failure('CHECK_CANCELLED', '检测已取消');

  const controller = new AbortController();
  let timedOut = false, reader = null;
  const aborted = () => problem(timedOut ? 'CHECK_TIMEOUT' : 'CHECK_CANCELLED',
    timedOut ? '脚本下载超时，请稍后重试' : '检测已取消');
  const abortPromise = new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(aborted()), { once: true }));
  abortPromise.catch(() => {});
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) controller.abort();
  const guarded = async operation => {
    if (controller.signal.aborted) throw aborted();
    const result = await Promise.race([operation, abortPromise]);
    if (controller.signal.aborted) throw aborted();
    return result;
  };
  let timer = setTimeout(() => { timedOut = true; controller.abort(); }, CHECK_LIMITS.timeoutMs);
  const stopTimer = () => { if (timer != null) clearTimeout(timer); timer = null; };
  let stage = 'download';
  try {
    const response = await guarded(Promise.resolve().then(() => {
      if (controller.signal.aborted) throw aborted();
      return fetcher(url, {
        method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store',
        signal: controller.signal, headers: { Accept: 'application/javascript, text/javascript, */*;q=0.1' }
      });
    }));
    if (!response || response.status !== 200 || response.ok !== true)
      throw problem('CHECK_DOWNLOAD_FAILED', '无法下载游戏脚本，请检查网络后重试');
    if (response.redirected || response.url && response.url !== url)
      throw problem('CHECK_REDIRECT', '游戏脚本地址发生跳转，未放行该构建');
    const lengthHeader = response.headers?.get?.('content-length');
    if (typeof lengthHeader === 'string' && /^\d+$/.test(lengthHeader) && Number(lengthHeader) > CHECK_LIMITS.maxBytes)
      throw problem('CHECK_TOO_LARGE', '游戏脚本超过检测大小限制，请更新插件');
    if (!response.body || typeof response.body.getReader !== 'function')
      throw problem('CHECK_BODY_UNREADABLE', '无法安全读取游戏脚本，请稍后重试');
    reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    for (;;) {
      const part = await guarded(reader.read());
      if (part.done) break;
      if (!(part.value instanceof Uint8Array)) throw problem('CHECK_BODY_UNREADABLE', '游戏脚本响应格式无效');
      length += part.value.byteLength;
      if (length > CHECK_LIMITS.maxBytes) throw problem('CHECK_TOO_LARGE', '游戏脚本超过检测大小限制，请更新插件');
      chunks.push(part.value);
    }
    stopTimer();
    if (length === 0) throw problem('CHECK_DOWNLOAD_FAILED', '下载的游戏脚本为空，请稍后重试');
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    stage = 'hash';
    const digest = await guarded(crypto.subtle.digest('SHA-256', bytes));
    const sourceHash = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
    if (!sourceHash.startsWith(SOURCE_ID.exec(sourceId)[1]))
      throw problem('CHECK_HASH_MISMATCH', '脚本内容与构建编号不符，请刷新游戏后重试');
    const reused = !!matchesCertificate(cached, { sourceId, sourceUrl: url, sourceHash, baseline });
    if (!reused) {
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
      catch { throw problem('CHECK_INVALID_UTF8', '游戏脚本编码无效，未放行该构建'); }
      stage = 'verify';
      const result = await guarded(Promise.resolve().then(() => verifier(text, baseline, { expectedSourceId: sourceId })));
      if (result?.ok !== true) return failure(
        typeof result?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(result.code) ? result.code : 'CHECK_INCOMPATIBLE',
        typeof result?.message === 'string' ? result.message.slice(0, 300) : '预测相关逻辑未通过检测，请更新插件');
      if (result.sourceHash !== sourceHash || result.canonicalHash !== baseline.canonicalHash || result.algorithm !== baseline.algorithm)
        throw problem('CHECK_PROOF_MISMATCH', '检测证明与当前脚本不符，未放行该构建');
    }
    if (controller.signal.aborted) throw aborted();
    const verifiedAt = Number(typeof now === 'function' ? now() : now);
    if (!Number.isFinite(verifiedAt) || verifiedAt < 0) throw problem('CHECK_CLOCK_INVALID', '检测时间无效，请稍后重试');
    const certificate = Object.freeze({ sourceId, sourceUrl: url, sourceHash, baselineHash: baseline.sourceHash,
      canonicalHash: baseline.canonicalHash, algorithm: baseline.algorithm, verifiedAt });
    return { ok: true, code: 'COMPATIBLE', message: '逻辑检测通过，可使用当前预测模型', certificate, cached: reused };
  } catch (error) {
    const result = error?.checkCode ? failure(error.checkCode, error.message) : controller.signal.aborted
      ? failure(timedOut ? 'CHECK_TIMEOUT' : 'CHECK_CANCELLED', timedOut ? '脚本下载超时，请稍后重试' : '检测已取消')
      : failure(stage === 'verify' ? 'CHECK_VERIFY_FAILED' : stage === 'hash' ? 'CHECK_HASH_FAILED' : 'CHECK_DOWNLOAD_FAILED',
        stage === 'verify' ? '源码无法完成验证，请更新插件' : '无法下载或校验游戏脚本，请稍后重试');
    if (!controller.signal.aborted) controller.abort();
    if (reader) { try { Promise.resolve(reader.cancel()).catch(() => {}); } catch {} }
    return result;
  } finally {
    stopTimer();
    signal?.removeEventListener('abort', abort);
    try { reader?.releaseLock(); } catch {}
  }
}
