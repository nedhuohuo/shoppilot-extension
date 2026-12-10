/**
 * 通用图片与视频下载工具（零外部依赖，零 innerHTML，纯浏览器原生 Blob + STORE ZIP）。
 *
 * - 单文件下载：优先通过 authenticated 本地桥接 (loadLocalMediaUrl(sha256)) 拉取完整原件，
 *   构造同源 blob: URL 触发原生 <a download>（彻底规避跨域 URL 无法 download 改名的问题）。
 * - 批量下载：选中 >= 2 项时在前端瞬时打包为无压缩 STORE 模式 ZIP（UTF-8 文件名 + CRC32），
 *   避免触发浏览器连续多文件下载拦截，图片与视频均保持原始画质零重编码。
 */

const MIME_TO_EXT = Object.freeze({
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-m4v': '.m4v',
  'video/x-msvideo': '.avi',
  'video/x-matroska': '.mkv',
});

const KNOWN_MEDIA_EXT_RE = /\.(jpe?g|png|webp|gif|bmp|avif|svg|mp4|mov|webm|m4v|avi|mkv)$/i;

let crcTableCache = null;

function getCrc32Table() {
  if (crcTableCache) return crcTableCache;
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  crcTableCache = table;
  return table;
}

export function computeCrc32(bytes) {
  const table = getCrc32Table();
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function inferExtFromUrl(url) {
  const raw = String(url || '').trim();
  if (!raw || raw.startsWith('blob:') || raw.startsWith('data:')) return '';
  try {
    const clean = raw.split('?')[0].split('#')[0];
    const match = clean.match(KNOWN_MEDIA_EXT_RE);
    return match ? `.${match[1].toLowerCase().replace('jpeg', 'jpg')}` : '';
  } catch {
    return '';
  }
}

export function inferExtFromMime(mimeType, fallbackType = 'image') {
  const clean = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (clean && MIME_TO_EXT[clean]) return MIME_TO_EXT[clean];
  if (clean.startsWith('video/')) return '.mp4';
  if (clean.startsWith('image/')) return '.jpg';
  return fallbackType === 'video' ? '.mp4' : '.jpg';
}

export function sanitizeDownloadFilename(name, { mimeType = '', url = '', type = 'image' } = {}) {
  const raw = String(name || '')
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '');
  const base = raw || (type === 'video' ? 'video' : 'image');
  if (KNOWN_MEDIA_EXT_RE.test(base)) {
    return base;
  }
  const ext = inferExtFromUrl(url) || inferExtFromMime(mimeType, type);
  return `${base}${ext}`;
}

function dedupeEntryName(name, usedSet) {
  const clean = String(name || 'file');
  const key = clean.toLowerCase();
  if (!usedSet.has(key)) {
    usedSet.add(key);
    return clean;
  }
  const dotIdx = clean.lastIndexOf('.');
  const stem = dotIdx > 0 ? clean.slice(0, dotIdx) : clean;
  const ext = dotIdx > 0 ? clean.slice(dotIdx) : '';
  let n = 2;
  while (usedSet.has(`${stem} (${n})${ext}`.toLowerCase())) {
    n += 1;
  }
  const next = `${stem} (${n})${ext}`;
  usedSet.add(next.toLowerCase());
  return next;
}

function toDosTimeDate(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { dosTime, dosDate };
}

/**
 * 构建无压缩 STORE 模式标准 ZIP Blob（支持 UTF-8 中文文件名与自动防重名）。
 * @param {Array<{ name: string, bytes: Uint8Array }>} entries
 * @returns {Blob}
 */
export function buildStoreZipBlob(entries) {
  const encoder = new TextEncoder();
  const usedNames = new Set();
  const { dosTime, dosDate } = toDosTimeDate();

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries || []) {
    if (!entry || !(entry.bytes instanceof Uint8Array)) continue;
    const uniqueName = dedupeEntryName(entry.name || 'file', usedNames);
    const nameBytes = encoder.encode(uniqueName);
    const data = entry.bytes;
    const crc = computeCrc32(data);
    const size = data.length;

    // Local File Header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // signature
    lv.setUint16(4, 20, true); // version needed (2.0)
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // compression: STORE
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // extra length
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, data);

    // Central Directory Header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // signature
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 filename flag
    cv.setUint16(10, 0, true); // compression: STORE
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // extra length
    cv.setUint16(32, 0, true); // comment length
    cv.setUint16(34, 0, true); // disk start
    cv.setUint16(36, 0, true); // internal attrs
    cv.setUint32(38, 0, true); // external attrs
    cv.setUint32(42, offset, true); // local header offset
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + size;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, centralParts.length, true);
  ev.setUint16(10, centralParts.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, eocd], { type: 'application/zip' });
}

export function triggerAnchorDownload(href, filename, { revokeAfterMs = 0 } = {}) {
  if (typeof document === 'undefined' || !href) {
    throw new Error('当前环境不支持触发下载');
  }
  const link = document.createElement('a');
  link.href = href;
  link.download = filename || 'download';
  link.rel = 'noopener';
  if (link.style) {
    link.style.display = 'none';
  }
  const host = document.body || document.documentElement;
  host?.appendChild?.(link);
  link.click?.();
  link.remove?.();
  if (revokeAfterMs > 0 && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    const timer = setTimeout(() => {
      try {
        URL.revokeObjectURL(href);
      } catch {
        // ignore revoke failures
      }
    }, revokeAfterMs);
    timer?.unref?.();
  }
}

async function fetchBlobFromUrl(url) {
  if (!url || typeof fetch !== 'function') return null;
  try {
    const res = await fetch(url);
    if (!res?.ok) return null;
    return await res.blob();
  } catch {
    return null;
  }
}

/**
 * 解析媒体二进制 Blob（用于单文件下载兜底或批量打包 ZIP）。
 */
export async function resolveMediaBlob({
  sha256 = '',
  url = '',
  loadLocalMediaUrl = null,
  getCachedUrl = null,
} = {}) {
  const key = String(sha256 || '').trim();
  const cachedUrl = key && typeof getCachedUrl === 'function' ? String(getCachedUrl(key) || '').trim() : '';

  if (cachedUrl) {
    const blob = await fetchBlobFromUrl(cachedUrl);
    if (blob) return { blob, reusableBlobUrl: cachedUrl };
  }

  if (key && typeof loadLocalMediaUrl === 'function') {
    try {
      const localUrl = String((await loadLocalMediaUrl(key)) || '').trim();
      if (localUrl) {
        const blob = await fetchBlobFromUrl(localUrl);
        if (blob) return { blob, reusableBlobUrl: localUrl };
        return { blob: null, reusableBlobUrl: localUrl };
      }
    } catch {
      // fallback to remote url below
    }
  }

  const cleanUrl = String(url || '').trim();
  if (cleanUrl) {
    const blob = await fetchBlobFromUrl(cleanUrl);
    if (blob) return { blob, reusableBlobUrl: '' };
  }

  return { blob: null, reusableBlobUrl: '' };
}

/**
 * 下载单个图片或视频原件。
 */
export async function downloadMediaAsset({
  filename = '',
  sha256 = '',
  url = '',
  type = 'image',
  loadLocalMediaUrl = null,
  getCachedUrl = null,
  triggerDownload = triggerAnchorDownload,
} = {}) {
  const key = String(sha256 || '').trim();
  const cleanUrl = String(url || '').trim();

  // 1) 优先直接复用已有或新拉取的本地 blob: URL（零额外内存拷贝，大视频也能瞬时触发）
  let localBlobUrl = key && typeof getCachedUrl === 'function' ? String(getCachedUrl(key) || '').trim() : '';
  if (!localBlobUrl && key && typeof loadLocalMediaUrl === 'function') {
    try {
      localBlobUrl = String((await loadLocalMediaUrl(key)) || '').trim();
    } catch {
      localBlobUrl = '';
    }
  }

  if (localBlobUrl) {
    let mimeType = '';
    if (!KNOWN_MEDIA_EXT_RE.test(String(filename || ''))) {
      const probed = await fetchBlobFromUrl(localBlobUrl);
      mimeType = probed?.type || '';
    }
    const safeName = sanitizeDownloadFilename(filename, { mimeType, url: cleanUrl, type });
    triggerDownload(localBlobUrl, safeName, { revokeAfterMs: 0 });
    return { filename: safeName, source: 'local' };
  }

  // 2) 其次通过 fetch(url) 拉取 Blob 转同源 blob: URL，确保浏览器执行下载而非打开新标签页
  if (cleanUrl) {
    const blob = await fetchBlobFromUrl(cleanUrl);
    if (blob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const safeName = sanitizeDownloadFilename(filename, { mimeType: blob.type, url: cleanUrl, type });
      const objUrl = URL.createObjectURL(blob);
      triggerDownload(objUrl, safeName, { revokeAfterMs: 60_000 });
      return { filename: safeName, source: 'fetch' };
    }

    // 3) 兜底：跨域 CORS 拒绝 fetch 时回退直链触发
    const safeName = sanitizeDownloadFilename(filename, { url: cleanUrl, type });
    triggerDownload(cleanUrl, safeName, { revokeAfterMs: 0 });
    return { filename: safeName, source: 'direct' };
  }

  throw new Error('当前素材缺少可下载的文件地址');
}

/**
 * 批量下载图片与视频（1 项直接下载；>= 2 项打包为无压缩 ZIP 一次下载）。
 */
export async function downloadMediaBatch(
  items = [],
  {
    zipFilename = '素材批量下载.zip',
    loadLocalMediaUrl = null,
    getCachedUrl = null,
    onProgress = null,
    triggerDownload = triggerAnchorDownload,
    concurrency = 4,
  } = {},
) {
  const list = (Array.isArray(items) ? items : []).filter((it) => it && typeof it === 'object');
  if (list.length === 0) {
    throw new Error('请先选择要下载的图片或视频');
  }

  if (list.length === 1) {
    const one = list[0];
    onProgress?.({ done: 0, total: 1, currentName: one.filename || '' });
    const res = await downloadMediaAsset({
      filename: one.filename,
      sha256: one.sha256,
      url: one.url,
      type: one.type,
      loadLocalMediaUrl,
      getCachedUrl,
      triggerDownload,
    });
    onProgress?.({ done: 1, total: 1, currentName: res.filename });
    return { total: 1, succeeded: 1, failed: 0, filename: res.filename, mode: 'single' };
  }

  const total = list.length;
  const results = new Array(total);
  let nextIdx = 0;
  let completed = 0;

  async function worker() {
    while (nextIdx < total) {
      const idx = nextIdx;
      nextIdx += 1;
      const item = list[idx];
      try {
        const { blob } = await resolveMediaBlob({
          sha256: item.sha256,
          url: item.url,
          loadLocalMediaUrl,
          getCachedUrl,
        });
        if (!blob) {
          results[idx] = { ok: false, item };
        } else {
          const buf = await blob.arrayBuffer();
          const safeName = sanitizeDownloadFilename(item.filename, {
            mimeType: blob.type,
            url: item.url,
            type: item.type,
          });
          results[idx] = { ok: true, name: safeName, bytes: new Uint8Array(buf) };
        }
      } catch {
        results[idx] = { ok: false, item };
      } finally {
        completed += 1;
        onProgress?.({ done: completed, total, currentName: item.filename || '' });
      }
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, total));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const entries = results.filter((r) => r && r.ok);
  const failed = total - entries.length;
  if (entries.length === 0) {
    throw new Error('所选素材均未能读取到原始文件，无法打包下载');
  }

  const zipBlob = buildStoreZipBlob(entries);
  const safeZipBase = String(zipFilename || '素材批量下载.zip')
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_');
  const finalZipName = safeZipBase.toLowerCase().endsWith('.zip') ? safeZipBase : `${safeZipBase}.zip`;
  const zipUrl = URL.createObjectURL(zipBlob);
  triggerDownload(zipUrl, finalZipName, { revokeAfterMs: 60_000 });

  return {
    total,
    succeeded: entries.length,
    failed,
    filename: finalZipName,
    mode: 'zip',
  };
}
