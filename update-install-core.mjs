/** Local ZIP validation and File System Access writes for 寻闪助手.
 * The updater flow was reviewed against 蛛/updater.js; this stricter reader is
 * independently implemented and does not execute any downloaded package code.
 */
const APP = '寻闪助手';
const MAX_FILES = 500, MAX_TOTAL = 64 * 1024 * 1024, MAX_ARCHIVE = 96 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const preparedInfo = new WeakMap();
const fail = message => { throw new Error(message); };
const versionOk = value => typeof value === 'string' && /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){0,3}$/.test(value)
  && value.split('.').every(part => Number(part) <= 65535) && value.split('.').some(part => Number(part) > 0);

function checkManifest(value, expectedVersion, name = APP) {
  if (!value || value.name !== name) fail('安装包不是“' + name + '”');
  if (!versionOk(value.version) || expectedVersion != null && value.version !== expectedVersion) fail('安装包版本与待更新版本不一致');
  if (value.manifest_version !== 3 || value.background?.service_worker !== 'background.mjs') fail('安装包的扩展清单不符合寻闪助手格式');
  return value;
}
function parseManifest(bytes, expectedVersion, name = APP) {
  if (bytes.byteLength > 128 * 1024) fail('扩展清单过大');
  let value;
  try { value = JSON.parse(utf8.decode(bytes)); } catch { fail('manifest.json 无法解析'); }
  return checkManifest(value, expectedVersion, name);
}
function pathParts(path, directory = false) {
  if (typeof path !== 'string' || !path || path.length > 1024 || path.startsWith('/') || path.includes('\\')) fail('安装包含不安全路径');
  const normalized = directory && path.endsWith('/') ? path.slice(0, -1) : path;
  const parts = normalized.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.length > 255 || /[\u0000-\u001f\u007f<>:"|?*\\]/.test(part)
        || /[ .]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)(?:\..*)?$/i.test(part)) fail('安装包含不安全路径：' + path);
  }
  return parts;
}
function reservePath(nodes, parts, directory) {
  for (let i = 0; i < parts.length; i++) {
    const path = parts.slice(0, i + 1).join('/'), key = path.toLowerCase(), last = i === parts.length - 1;
    const kind = last && !directory ? 'file' : 'directory', old = nodes.get(key);
    if (old && (old.path !== path || old.kind !== kind || last && old.explicit)) fail('安装包有重复或冲突路径：' + path);
    if (old) { if (last) old.explicit = true; }
    else nodes.set(key, { path, kind, explicit: last });
  }
}
function extraFields(bytes, offset, length) {
  const end = offset + length, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (offset < end) {
    if (offset + 4 > end) fail('ZIP 扩展字段损坏');
    const id = view.getUint16(offset, true), size = view.getUint16(offset + 2, true);
    if (id === 1) fail('不支持 ZIP64 安装包');
    offset += 4 + size;
    if (offset > end) fail('ZIP 扩展字段越界');
  }
}
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let value = i;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ value >>> 1 : value >>> 1;
  return value >>> 0;
});
function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 255] ^ value >>> 8;
  return (value ^ 0xffffffff) >>> 0;
}
function equalBytes(a, b) { return a.length === b.length && a.every((value, i) => value === b[i]); }

function readEntries(buffer) {
  let input;
  if (buffer instanceof ArrayBuffer) input = new Uint8Array(buffer);
  else if (ArrayBuffer.isView(buffer)) input = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  else fail('安装包数据格式无效');
  if (input.length < 22 || input.length > MAX_ARCHIVE) fail('ZIP 安装包大小无效');
  const bytes = input.slice(), view = new DataView(bytes.buffer);
  let eocd = -1;
  for (let i = bytes.length - 22, low = Math.max(0, i - 65535); i >= low; i--) {
    if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) { eocd = i; break; }
  }
  if (eocd < 0) fail('下载的文件不是完整 ZIP');
  const count = view.getUint16(eocd + 10, true), size = view.getUint32(eocd + 12, true), start = view.getUint32(eocd + 16, true);
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff || eocd >= 20 && view.getUint32(eocd - 20, true) === 0x07064b50) fail('不支持 ZIP64 安装包');
  if (view.getUint16(eocd + 4, true) || view.getUint16(eocd + 6, true) || view.getUint16(eocd + 8, true) !== count) fail('不支持分卷 ZIP');
  if (!count || count > MAX_FILES || start + size !== eocd) fail('ZIP 中央目录或文件数量无效');
  const nodes = new Map(), entries = [], ranges = [];
  let cursor = start, total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > eocd || view.getUint32(cursor, true) !== 0x02014b50) fail('ZIP 中央目录损坏');
    const needed = view.getUint16(cursor + 6, true), flags = view.getUint16(cursor + 8, true), method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true), csize = view.getUint32(cursor + 20, true), usize = view.getUint32(cursor + 24, true);
    const nlen = view.getUint16(cursor + 28, true), elen = view.getUint16(cursor + 30, true), clen = view.getUint16(cursor + 32, true);
    const attributes = view.getUint32(cursor + 38, true), local = view.getUint32(cursor + 42, true), next = cursor + 46 + nlen + elen + clen;
    if (needed >= 45 || csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) fail('不支持 ZIP64 或高级 ZIP 格式');
    if (flags & 0x2041) fail('不支持加密 ZIP');
    if (flags & ~0x080e || method !== 0 && method !== 8) fail('不支持此 ZIP 压缩格式');
    if (view.getUint16(cursor + 34, true) || !nlen || next > eocd) fail('ZIP 条目越界或分卷');
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nlen);
    let name;
    try { name = utf8.decode(nameBytes); } catch { fail('ZIP 文件名编码无效'); }
    const directory = name.endsWith('/'), parts = pathParts(name, directory);
    reservePath(nodes, parts, directory);
    const fileType = attributes >>> 16 & 0xf000;
    if (fileType && fileType !== 0x8000 && fileType !== 0x4000 || fileType === 0x4000 && !directory || attributes & 0x10 && !directory) fail('安装包含不支持的文件类型');
    extraFields(bytes, cursor + 46 + nlen, elen);
    if (usize > MAX_TOTAL || (total += usize) > MAX_TOTAL || directory && usize !== 0) fail('安装包解压大小超出限制');
    if (local + 30 > start || view.getUint32(local, true) !== 0x04034b50) fail('ZIP 本地文件头损坏');
    const localNameLength = view.getUint16(local + 26, true), localExtraLength = view.getUint16(local + 28, true);
    const offset = local + 30 + localNameLength + localExtraLength, dataEnd = offset + csize;
    if (view.getUint16(local + 4, true) >= 45 || view.getUint16(local + 6, true) !== flags || view.getUint16(local + 8, true) !== method
        || offset > start || dataEnd > start || !equalBytes(nameBytes, bytes.subarray(local + 30, local + 30 + localNameLength))) fail('ZIP 文件头不一致或数据越界');
    extraFields(bytes, local + 30 + localNameLength, localExtraLength);
    const localCrc = view.getUint32(local + 14, true), localCsize = view.getUint32(local + 18, true), localUsize = view.getUint32(local + 22, true);
    let end = dataEnd;
    if (flags & 8) {
      if (localCrc && localCrc !== crc || localCsize && localCsize !== csize || localUsize && localUsize !== usize) fail('ZIP 本地大小字段不一致');
      if (end + 16 <= start && view.getUint32(end, true) === 0x08074b50 && view.getUint32(end + 4, true) === crc
          && view.getUint32(end + 8, true) === csize && view.getUint32(end + 12, true) === usize) end += 4;
      if (end + 12 > start || view.getUint32(end, true) !== crc || view.getUint32(end + 4, true) !== csize || view.getUint32(end + 8, true) !== usize) fail('ZIP 数据描述符损坏');
      end += 12;
    } else if (localCrc !== crc || localCsize !== csize || localUsize !== usize) fail('ZIP 文件大小或校验字段不一致');
    ranges.push([local, end]);
    entries.push({ name, parts, directory, method, crc, csize, usize, offset });
    cursor = next;
  }
  if (cursor !== eocd) fail('ZIP 中央目录长度不一致');
  ranges.sort((a, b) => a[0] - b[0]);
  if (ranges.some((range, i) => i && range[0] < ranges[i - 1][1])) fail('ZIP 条目数据互相重叠');
  return { bytes, entries };
}

async function extract(bytes, entry) {
  const raw = bytes.subarray(entry.offset, entry.offset + entry.csize);
  let out;
  if (entry.method === 0) {
    if (entry.csize !== entry.usize) fail('ZIP 未压缩条目的大小不一致');
    out = raw.slice();
  } else {
    let decompressor;
    try { decompressor = new DecompressionStream('deflate-raw'); } catch { fail('当前浏览器不支持 ZIP 解压，请下载压缩包手动更新'); }
    const reader = new Blob([raw]).stream().pipeThrough(decompressor).getReader(), chunks = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > entry.usize || length > MAX_TOTAL) fail('ZIP 实际解压大小超出声明');
        chunks.push(value);
      }
    } catch (error) { try { await reader.cancel(); } catch {} throw error; }
    finally { reader.releaseLock(); }
    out = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  }
  if (out.byteLength !== entry.usize || crc32(out) !== entry.crc) fail('ZIP 文件校验失败：' + entry.name);
  return out;
}

/** Validate and decompress everything before a destination directory is touched. */
export async function prepareZip(buffer, { expectedVersion, pluginName = APP } = {}) {
  if (!versionOk(expectedVersion)) fail('待更新版本号无效');
  const { bytes, entries } = readEntries(buffer);
  const manifests = entries.filter(entry => !entry.directory && entry.parts.at(-1).toLowerCase() === 'manifest.json');
  if (manifests.length !== 1 || manifests[0].parts.length > 2 || manifests[0].parts.at(-1) !== 'manifest.json') fail('安装包必须有唯一的根 manifest.json');
  const manifestEntry = manifests[0], prefix = manifestEntry.parts.length === 2 ? manifestEntry.parts[0] + '/' : '';
  const files = [];
  for (const entry of entries) {
    if (prefix && entry.name !== prefix && !entry.name.startsWith(prefix)) fail('安装包含插件根目录之外的文件');
    const data = await extract(bytes, entry);
    if (entry.directory) continue;
    const path = entry.name.slice(prefix.length);
    pathParts(path);
    files.push(Object.freeze({ path, bytes: data }));
  }
  if (!files.length || files.length > MAX_FILES) fail('安装包文件数量超出限制');
  const manifestFile = files.find(file => file.path === 'manifest.json');
  const manifest = parseManifest(manifestFile.bytes, expectedVersion, pluginName);
  if (!files.some(file => file.path === 'background.mjs')) fail('安装包缺少 background.mjs');
  const prepared = Object.freeze({ manifest, files: Object.freeze(files) });
  preparedInfo.set(prepared, { name: pluginName, version: expectedVersion, crc: files.map(file => crc32(file.bytes)) });
  return prepared;
}

/** Overwrite package files only; never remove destination files. */
export async function writePreparedPackage(dirHandle, prepared, onProgress) {
  const info = preparedInfo.get(prepared);
  if (!info || info.name !== APP || !dirHandle || dirHandle.kind && dirHandle.kind !== 'directory') fail('请先校验安装包并选择寻闪助手文件夹');
  // Keep all preflight checks ahead of the first createWritable call.
  const nodes = new Map();
  prepared.files.forEach((file, i) => {
    reservePath(nodes, pathParts(file.path), false);
    if (!(file.bytes instanceof Uint8Array) || crc32(file.bytes) !== info.crc[i]) fail('已校验的安装包数据发生变化');
  });
  parseManifest(prepared.files.find(file => file.path === 'manifest.json').bytes, info.version, APP);
  let installed;
  try {
    const handle = await dirHandle.getFileHandle('manifest.json'), file = await handle.getFile();
    if (file.size > 128 * 1024) fail('所选文件夹清单过大');
    installed = JSON.parse(await file.text());
  } catch { fail('请选择直接包含寻闪助手 manifest.json 的文件夹'); }
  checkManifest(installed, null, APP);
  const files = prepared.files.filter(file => file.path !== 'manifest.json').concat(prepared.files.filter(file => file.path === 'manifest.json'));
  let done = 0;
  for (const file of files) {
    const parts = pathParts(file.path); let dir = dirHandle;
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
    const handle = await dir.getFileHandle(parts.at(-1), { create: true });
    const writable = await handle.createWritable();
    try { await writable.write(file.bytes); await writable.close(); }
    catch (error) { try { await writable.abort(); } catch {} throw error; }
    done++;
    if (typeof onProgress === 'function') { try { onProgress({ done, total: files.length, path: file.path }); } catch {} }
  }
  return done;
}
