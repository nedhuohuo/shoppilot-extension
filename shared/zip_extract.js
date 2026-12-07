/**
 * 浏览器端纯原生 ESM ZIP 压缩包安全解压与扁平化媒体提取器（零依赖、零 innerHTML）。
 *
 * 规则：
 * - 仅提取具体的图片与视频文件，剥离所有目录层级，绝不产出文件夹或 .zip 文件；
 * - 自动过滤 __MACOSX、.DS_Store、._*、Thumbs.db、desktop.ini、隐藏目录与符号链接；
 * - 支持 Stored (0) 与 Deflate (8，基于原生 DecompressionStream('deflate-raw'))、ZIP64 与递归嵌套 ZIP；
 * - 兼容 UTF-8、Info-ZIP Unicode Path (0x7075) 与中文 Windows GB18030/GBK 文件名；
 * - 严格按真实解压字节流执行体积与数量预算，防范 ZIP 炸弹。
 */

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

const IGNORED_DIRS = new Set(['__macosx', '.git', '.svn']);
const IGNORED_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);
const IMAGE_ONLY_ROLES = new Set(['main', 'main_3x4', 'sku', 'detail']);

const IMAGE_MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.heic': 'image/heic',
  '.avif': 'image/avif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
};

const VIDEO_MIME_BY_EXT = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.flv': 'video/x-flv',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t',
};

export const MAX_ZIP_UNCOMPRESSED_BYTES = 500 * 1024 * 1024;
export const MAX_ZIP_ENTRY_COUNT = 500;
export const MAX_ZIP_DEPTH = 3;

class ArchiveLimitError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ArchiveLimitError';
  }
}

function splitPathSegments(raw) {
  return String(raw || '').trim().split(/[/\\]+/).filter(Boolean);
}

function getLeafName(raw) {
  const parts = splitPathSegments(raw);
  return parts.length > 0 ? parts[parts.length - 1] : '';
}

function getExtLower(filename) {
  const leaf = getLeafName(filename);
  const idx = leaf.lastIndexOf('.');
  if (idx <= 0 || idx === leaf.length - 1) return '';
  return leaf.slice(idx).toLowerCase();
}

function isIgnoredArchivePath(entryPath) {
  const parts = splitPathSegments(entryPath);
  if (parts.length === 0) return true;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i];
    if (seg === '.') continue;
    if (IGNORED_DIRS.has(seg.toLowerCase()) || seg.startsWith('.')) return true;
  }
  const leaf = parts[parts.length - 1];
  const lower = leaf.toLowerCase();
  return leaf === '.' || leaf === '..' || leaf.startsWith('.') || IGNORED_FILES.has(lower);
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function parseExtraFieldUnicodePath(extraBytes, originalNameBytes) {
  if (!extraBytes || extraBytes.length < 9) return '';
  const view = new DataView(extraBytes.buffer, extraBytes.byteOffset, extraBytes.byteLength);
  let pos = 0;
  while (pos + 4 <= extraBytes.length) {
    const headerId = view.getUint16(pos, true);
    const dataSize = view.getUint16(pos + 2, true);
    pos += 4;
    if (pos + dataSize > extraBytes.length) break;
    // Info-ZIP Unicode Path Extra Field (0x7075): version(1) + nameCrc32(4) + utf8Name(...)
    if (headerId === 0x7075 && dataSize >= 5 && extraBytes[pos] === 1) {
      const expectedCrc = view.getUint32(pos + 1, true);
      if (expectedCrc === crc32(originalNameBytes)) {
        const utf8Bytes = extraBytes.subarray(pos + 5, pos + dataSize);
        try {
          return new TextDecoder('utf-8', { fatal: true }).decode(utf8Bytes);
        } catch {
          // ignore malformed unicode extra field
        }
      }
    }
    pos += dataSize;
  }
  return '';
}

export function decodeZipEntryName(nameBytes, flags = 0, extraBytes = null) {
  if (!(flags & 0x0800) && extraBytes) {
    const fromUnicodeExtra = parseExtraFieldUnicodePath(extraBytes, nameBytes);
    if (fromUnicodeExtra) return fromUnicodeExtra;
  }
  if (flags & 0x0800) {
    return new TextDecoder('utf-8', { fatal: false }).decode(nameBytes);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
  } catch {
    try {
      return new TextDecoder('gb18030', { fatal: false }).decode(nameBytes);
    } catch {
      return new TextDecoder('utf-8', { fatal: false }).decode(nameBytes);
    }
  }
}

function parseZip64ExtraField(extraBytes, { needUncomp, needComp, needOffset }) {
  const result = {};
  if (!extraBytes || extraBytes.length < 4) return result;
  const view = new DataView(extraBytes.buffer, extraBytes.byteOffset, extraBytes.byteLength);
  let pos = 0;
  while (pos + 4 <= extraBytes.length) {
    const headerId = view.getUint16(pos, true);
    const dataSize = view.getUint16(pos + 2, true);
    pos += 4;
    if (pos + dataSize > extraBytes.length) break;
    if (headerId === 0x0001) {
      let cur = pos;
      const end = pos + dataSize;
      if (needUncomp && cur + 8 <= end) {
        result.uncompSize = Number(view.getBigUint64(cur, true));
        cur += 8;
      }
      if (needComp && cur + 8 <= end) {
        result.compSize = Number(view.getBigUint64(cur, true));
        cur += 8;
      }
      if (needOffset && cur + 8 <= end) {
        result.localHeaderOffset = Number(view.getBigUint64(cur, true));
      }
      return result;
    }
    pos += dataSize;
  }
  return result;
}

export function detectImageFormatFromBytes(bytes) {
  if (!bytes || bytes.length < 4) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: '.png' };
  }
  // GIF87a / GIF89a
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return { mime: 'image/gif', ext: '.gif' };
  }
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mime: 'image/webp', ext: '.webp' };
  }
  // BMP: 42 4D
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return { mime: 'image/bmp', ext: '.bmp' };
  }
  // TIFF: II*\0 or MM\0*
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
    (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)
  ) {
    return { mime: 'image/tiff', ext: '.tif' };
  }
  return null;
}

function classifyExtractedMedia(leafName, data) {
  const ext = getExtLower(leafName);
  if (ext && VIDEO_MIME_BY_EXT[ext]) {
    return { kind: 'video', contentType: VIDEO_MIME_BY_EXT[ext], filename: leafName };
  }
  if (ext && IMAGE_MIME_BY_EXT[ext]) {
    return { kind: 'image', contentType: IMAGE_MIME_BY_EXT[ext], filename: leafName };
  }
  const magic = detectImageFormatFromBytes(data);
  if (magic) {
    const fixedName = ext ? leafName : `${leafName}${magic.ext}`;
    return { kind: 'image', contentType: magic.mime, filename: fixedName };
  }
  return null;
}

function roleAcceptsMedia(role, kind) {
  if (role === 'video') return kind === 'video';
  if (IMAGE_ONLY_ROLES.has(role)) return kind === 'image';
  return kind === 'image' || kind === 'video';
}

function findEocdOffset(bytes) {
  if (!bytes || bytes.length < 22) return -1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minOffset = Math.max(0, bytes.length - 22 - 65535);
  for (let offset = bytes.length - 22; offset >= minOffset; offset -= 1) {
    if (view.getUint32(offset, true) === EOCD_SIG) {
      const commentLen = view.getUint16(offset + 20, true);
      if (offset + 22 + commentLen === bytes.length) {
        return offset;
      }
    }
  }
  return -1;
}

function parseCentralDirectory(bytes) {
  const eocdOffset = findEocdOffset(bytes);
  if (eocdOffset < 0) {
    throw new Error('不是有效的 ZIP 压缩包（未找到中央目录结束标记）');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let entryCount = view.getUint16(eocdOffset + 10, true);
  let cdSize = view.getUint32(eocdOffset + 12, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);

  // 检查 ZIP64 EOCD Locator（位于 EOCD 前 20 字节）
  if (eocdOffset >= 20 && view.getUint32(eocdOffset - 20, true) === ZIP64_LOCATOR_SIG) {
    const zip64EocdOffset = Number(view.getBigUint64(eocdOffset - 12, true));
    if (
      zip64EocdOffset >= 0 &&
      zip64EocdOffset + 56 <= bytes.length &&
      view.getUint32(zip64EocdOffset, true) === ZIP64_EOCD_SIG
    ) {
      entryCount = Number(view.getBigUint64(zip64EocdOffset + 32, true));
      cdSize = Number(view.getBigUint64(zip64EocdOffset + 40, true));
      cdOffset = Number(view.getBigUint64(zip64EocdOffset + 48, true));
    }
  }

  if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > bytes.length) {
    throw new Error('ZIP 中央目录偏移损坏，无法读取');
  }

  const entries = [];
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  while (pos < cdEnd && entries.length < entryCount) {
    if (pos + 46 > cdEnd || view.getUint32(pos, true) !== CD_SIG) {
      throw new Error('ZIP 中央目录条目损坏');
    }
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    let compSize = view.getUint32(pos + 20, true);
    let uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const externalAttr = view.getUint32(pos + 38, true);
    let localHeaderOffset = view.getUint32(pos + 42, true);

    const nameStart = pos + 46;
    const extraStart = nameStart + nameLen;
    const nextPos = extraStart + extraLen + commentLen;
    if (nextPos > cdEnd) {
      throw new Error('ZIP 中央目录条目越界');
    }

    const nameBytes = bytes.subarray(nameStart, extraStart);
    const extraBytes = extraLen > 0 ? bytes.subarray(extraStart, extraStart + extraLen) : null;
    if (uncompSize === 0xffffffff || compSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      const z64 = parseZip64ExtraField(extraBytes, {
        needUncomp: uncompSize === 0xffffffff,
        needComp: compSize === 0xffffffff,
        needOffset: localHeaderOffset === 0xffffffff,
      });
      if (z64.uncompSize !== undefined) uncompSize = z64.uncompSize;
      if (z64.compSize !== undefined) compSize = z64.compSize;
      if (z64.localHeaderOffset !== undefined) localHeaderOffset = z64.localHeaderOffset;
    }

    const name = decodeZipEntryName(nameBytes, flags, extraBytes);
    entries.push({
      name,
      flags,
      method,
      compSize,
      uncompSize,
      externalAttr,
      localHeaderOffset,
    });
    pos = nextPos;
  }

  return entries;
}

async function inflateRawBounded(compressedBytes, budget) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('当前浏览器环境不支持原生 ZIP 解压（缺少 DecompressionStream）');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  const chunks = [];
  let totalLen = 0;
  let limitErr = null;

  const writePromise = (async () => {
    try {
      await writer.write(compressedBytes);
      await writer.close();
    } catch (err) {
      // 若读取侧因体积超限主动中止，忽略写入侧伴随抛出的 abort 错误
      if (!limitErr) throw err;
    }
  })();

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        budget.bytesUsed += value.byteLength;
        if (budget.bytesUsed > budget.maxBytes) {
          limitErr = new ArchiveLimitError(
            `ZIP 压缩包解压体积超过安全上限（最大 ${Math.round(budget.maxBytes / (1024 * 1024))}MB），已拒绝导入`,
          );
          await reader.cancel(limitErr).catch(() => {});
          throw limitErr;
        }
        chunks.push(value);
        totalLen += value.byteLength;
      }
    }
    await writePromise;
  } catch (err) {
    await writePromise.catch(() => {});
    if (err instanceof ArchiveLimitError) throw err;
    throw new Error(`ZIP 条目解压失败：${err?.message || err}`);
  }

  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readEntryBytes(bytes, entry, budget) {
  if (entry.flags & 0x0001) {
    throw new Error('暂不支持加密 ZIP 压缩包，请先在本地解密后上传');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lfh = entry.localHeaderOffset;
  if (lfh < 0 || lfh + 30 > bytes.length || view.getUint32(lfh, true) !== LFH_SIG) {
    throw new Error(`ZIP 条目「${getLeafName(entry.name)}」文件头损坏`);
  }
  const localNameLen = view.getUint16(lfh + 26, true);
  const localExtraLen = view.getUint16(lfh + 28, true);
  const dataStart = lfh + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compSize;
  if (dataStart < 0 || dataEnd > bytes.length) {
    throw new Error(`ZIP 条目「${getLeafName(entry.name)}」数据越界`);
  }
  const slice = bytes.subarray(dataStart, dataEnd);

  if (entry.method === 0) {
    budget.bytesUsed += slice.byteLength;
    if (budget.bytesUsed > budget.maxBytes) {
      throw new ArchiveLimitError(
        `ZIP 压缩包解压体积超过安全上限（最大 ${Math.round(budget.maxBytes / (1024 * 1024))}MB），已拒绝导入`,
      );
    }
    return slice.slice();
  }
  if (entry.method === 8) {
    return inflateRawBounded(slice, budget);
  }
  throw new Error(
    `ZIP 条目「${getLeafName(entry.name)}」使用了暂不支持的压缩方式 (method=${entry.method})，请转为标准 ZIP 后重试`,
  );
}

function compareNaturalPaths(a, b) {
  return String(a || '').localeCompare(String(b || ''), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

async function extractRecursive(bytes, { role, depth, maxDepth, budget, items, skippedFiles }) {
  const entries = parseCentralDirectory(bytes);
  entries.sort((a, b) => compareNaturalPaths(a.name, b.name));

  for (const entry of entries) {
    const rawName = String(entry.name || '');
    const unixMode = (entry.externalAttr >>> 16) & 0o170000;
    const isUnixDir = unixMode === 0o040000;
    const isUnixSymlink = unixMode === 0o120000;
    const isDosDir = (entry.externalAttr & 0x10) !== 0 && entry.uncompSize === 0;
    if (rawName.endsWith('/') || rawName.endsWith('\\') || isUnixDir || isDosDir || isUnixSymlink) {
      continue;
    }
    if (isIgnoredArchivePath(rawName)) {
      continue;
    }

    const leafName = getLeafName(rawName);
    if (!leafName) continue;

    budget.entries += 1;
    if (budget.entries > budget.maxEntries) {
      throw new ArchiveLimitError(
        `ZIP 压缩包内文件数量超过上限（最多 ${budget.maxEntries} 个），请分批上传`,
      );
    }

    const data = await readEntryBytes(bytes, entry, budget);
    if (!data || data.byteLength === 0) continue;

    if (getExtLower(leafName) === '.zip') {
      if (depth >= maxDepth) {
        skippedFiles.push(leafName);
        continue;
      }
      try {
        await extractRecursive(data, {
          role,
          depth: depth + 1,
          maxDepth,
          budget,
          items,
          skippedFiles,
        });
      } catch (err) {
        if (err instanceof ArchiveLimitError) throw err;
        skippedFiles.push(leafName);
      }
      continue;
    }

    const media = classifyExtractedMedia(leafName, data);
    if (!media || !roleAcceptsMedia(role, media.kind)) {
      skippedFiles.push(leafName);
      continue;
    }

    items.push({
      filename: media.filename,
      data,
      contentType: media.contentType,
      kind: media.kind,
    });
  }
}

/**
 * 从 ZIP 字节流中安全解压并扁平提取合法的图片/视频素材。
 * 严禁返回文件夹或 .zip 文件本身。
 */
export async function extractMediaFromZipBytes(
  zipBytes,
  {
    role = 'backup',
    maxBytes = MAX_ZIP_UNCOMPRESSED_BYTES,
    maxEntries = MAX_ZIP_ENTRY_COUNT,
    maxDepth = MAX_ZIP_DEPTH,
  } = {},
) {
  const bytes = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes || []);
  if (bytes.byteLength === 0) {
    throw new Error('ZIP 压缩包为空');
  }
  const items = [];
  const skippedFiles = [];
  const budget = {
    bytesUsed: 0,
    maxBytes,
    entries: 0,
    maxEntries,
  };
  await extractRecursive(bytes, {
    role,
    depth: 0,
    maxDepth,
    budget,
    items,
    skippedFiles,
  });
  return { items, skippedFiles };
}

/** 将 Uint8Array 分块编码为 Base64，避免大文件触发参数栈溢出。 */
export function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const chunkSize = 0x8000;
  const parts = [];
  for (let i = 0; i < arr.length; i += chunkSize) {
    const sub = arr.subarray(i, Math.min(i + chunkSize, arr.length));
    let bin = '';
    for (let j = 0; j < sub.length; j += 1) {
      bin += String.fromCharCode(sub[j]);
    }
    parts.push(bin);
  }
  return btoa(parts.join(''));
}
