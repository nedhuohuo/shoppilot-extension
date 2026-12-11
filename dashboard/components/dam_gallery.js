/**
 * 原始素材库（DAM）组件
 *
 * 规则：
 * - 按角色分区：核心发布区（1:1 主图 / 3:4 主图 / SKU 图 / 详情图 / 主图视频）+ 方案 A 双其他区：
 *   1) 空间补充区（上传，role='supplement'）：支持图片与视频，会上传至平台素材空间（不自动填主图/SKU/详情槽位），自由命名（同商品防重名）；
 *   2) 本地留档区（不上传，role='backup'）：支持图片与视频，仅留存本地永不上传、不打包，自由命名（同商品防重名）；
 * - 从核心发布区弃用素材时默认移入「空间补充区（上传）」，同时提供「本地留档」与两区互转/移回原区；
 * - 迁移、排序与处置在本地暂存，显式点击「保存变更并同步文件名」后一次性原子落盘并同步文件名；
 * - 严格禁止 SKU 图混入详情图；零 innerHTML。
 */

import { appendChildren, clearNode, el, isImeComposing } from '../../shared/dom_primitives.js';
import { svgIcon } from '../../shared/icons.js';
import { bytesToBase64, extractMediaFromZipBytes } from '../../shared/zip_extract.js';
import { downloadMediaAsset, downloadMediaBatch } from '../../shared/media_download.js';
import {
  attachLocalMediaFallback,
  getCachedLocalMediaUrl,
  openMediaLightbox,
} from './media_lightbox.js';
import { openVideoAdaptModal } from './video_adapt_modal.js';

const VIDEO_EXT_RE = /\.(mp4|mov|m4v|webm|avi|mkv|flv|ts)$/i;
const IMAGE_EXT_RE = /\.(jpg|jpeg|png|gif|webp|bmp|heic|avif|tif|tiff)$/i;
const ZIP_EXT_RE = /\.zip$/i;
const ZIP_MIME_SET = new Set([
  'application/zip',
  'application/x-zip-compressed',
  'application/x-zip',
  'multipart/x-zip',
]);
const IGNORED_IMPORT_DIRS = new Set(['__macosx', '.git', '.svn']);
const IGNORED_IMPORT_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);
const VIDEO_ONLY_ROLES = new Set(['video', 'video_explain']);
const IMAGE_ONLY_ROLES = new Set(['main', 'main_3x4', 'sku', 'detail']);
const MEDIA_FILE_ACCEPT = 'image/*,video/*,.zip,application/zip,application/x-zip-compressed';

/** 剥离所有文件夹路径段，确保上传文件名始终为平级文件名，绝不携带目录结构。 */
export function stripFolderPath(filename) {
  const parts = String(filename || '').trim().split(/[/\\]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

export function isZipFile(file) {
  if (!file) return false;
  const leaf = stripFolderPath(file.name);
  if (ZIP_EXT_RE.test(leaf)) return true;
  const mime = String(file.type || '').split(';', 1)[0].trim().toLowerCase();
  const hasExt = /\.[a-z0-9]{1,8}$/i.test(leaf);
  return ZIP_MIME_SET.has(mime) && !hasExt;
}

/** 过滤 macOS/Windows 系统元数据与隐藏目录，避免随文件夹或压缩包混入脏文件。 */
export function isIgnoredImportPath(pathOrName) {
  const parts = String(pathOrName || '').trim().split(/[/\\]+/).filter(Boolean);
  if (!parts.length) return true;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i];
    if (seg === '.') continue;
    if (IGNORED_IMPORT_DIRS.has(seg.toLowerCase()) || seg.startsWith('.')) return true;
  }
  const leaf = parts[parts.length - 1];
  const lower = leaf.toLowerCase();
  return leaf === '.' || leaf === '..' || leaf.startsWith('.') || IGNORED_IMPORT_FILES.has(lower);
}

/**
 * 归类待导入的本地文件：'zip' | 'media' | 'ignore' | 'unsupported'。
 * 0 字节条目（含部分浏览器拖拽文件夹产生的空占位对象）与系统垃圾文件直接归为 ignore。
 */
export function classifyLocalImportFile(file, targetRole, { allowZip = true } = {}) {
  if (!file || Number(file.size) <= 0) return 'ignore';
  const relOrName = String(file.webkitRelativePath || file._importRelPath || file.name || '');
  if (isIgnoredImportPath(relOrName)) return 'ignore';
  if (isZipFile(file)) return allowZip ? 'zip' : 'unsupported';

  const leaf = stripFolderPath(file.name);
  const mime = String(file.type || '').split(';', 1)[0].trim().toLowerCase();
  const isVideo = mime.startsWith('video/') || VIDEO_EXT_RE.test(leaf);
  const isImage =
    (!isVideo && mime.startsWith('image/') && mime !== 'image/svg+xml') || IMAGE_EXT_RE.test(leaf);

  if (VIDEO_ONLY_ROLES.has(targetRole)) return isVideo ? 'media' : 'unsupported';
  if (IMAGE_ONLY_ROLES.has(targetRole)) return isImage ? 'media' : 'unsupported';
  return isImage || isVideo ? 'media' : 'unsupported';
}

function compareImportOrder(a, b) {
  const pa = String(a?.webkitRelativePath || a?._importRelPath || a?.name || '');
  const pb = String(b?.webkitRelativePath || b?._importRelPath || b?.name || '');
  return pa.localeCompare(pb, undefined, { numeric: true, sensitivity: 'base' });
}

function readAllDirectoryEntries(dirEntry) {
  return new Promise((resolve) => {
    const reader = dirEntry.createReader();
    const collected = [];
    const readBatch = () => {
      reader.readEntries(
        (batch) => {
          if (!batch || batch.length === 0) {
            resolve(collected);
            return;
          }
          collected.push(...batch);
          readBatch();
        },
        () => resolve(collected),
      );
    };
    readBatch();
  });
}

async function flattenFileSystemEntry(entry, out) {
  if (!entry) return;
  const fullPath = String(entry.fullPath || entry.name || '');
  if (entry.isDirectory) {
    // 跳过隐藏/系统目录，递归展开合法目录，绝不将目录本身加入上传列表
    const dirName = stripFolderPath(fullPath);
    if (dirName && (IGNORED_IMPORT_DIRS.has(dirName.toLowerCase()) || dirName.startsWith('.'))) {
      return;
    }
    const children = await readAllDirectoryEntries(entry);
    for (const child of children) {
      await flattenFileSystemEntry(child, out);
    }
    return;
  }
  if (entry.isFile && typeof entry.file === 'function') {
    if (isIgnoredImportPath(fullPath)) return;
    const file = await new Promise((resolve) => {
      entry.file(
        (f) => resolve(f),
        () => resolve(null),
      );
    });
    if (file && Number(file.size) > 0) {
      if (!file.webkitRelativePath && fullPath) {
        try {
          Object.defineProperty(file, '_importRelPath', { value: fullPath, configurable: true });
        } catch {
          // 忽略不可扩展对象
        }
      }
      out.push(file);
    }
  }
}

/** 将拖入的文件、ZIP 包与任意嵌套文件夹统一扁平化为平级 File 列表（严禁包含文件夹）。 */
export async function collectDroppedFiles(dataTransfer) {
  if (!dataTransfer) return [];
  const items = Array.from(dataTransfer.items || []);
  // 必须在首个 await 之前同步抓取全部 webkitGetAsEntry 引用，避免 DataTransferItemList 被浏览器清空
  const entries = items
    .map((item) => (typeof item?.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null))
    .filter(Boolean);

  if (entries.length > 0) {
    const flatFiles = [];
    for (const entry of entries) {
      await flattenFileSystemEntry(entry, flatFiles);
    }
    flatFiles.sort(compareImportOrder);
    return flatFiles;
  }

  return Array.from(dataTransfer.files || [])
    .filter((f) => f && Number(f.size) > 0)
    .sort(compareImportOrder);
}

function hasExternalFiles(dataTransfer) {
  if (!dataTransfer) return false;
  const types = Array.from(dataTransfer.types || []);
  return types.includes('Files') || (dataTransfer.files && dataTransfer.files.length > 0);
}

const ROLE_TABS = [
  { key: 'all', label: '全部素材' },
  { key: 'main', label: '1:1 主图', hideWhenEmpty: true },
  { key: 'main_3x4', label: '3:4 主图', hideWhenEmpty: true },
  { key: 'sku', label: 'SKU 图' },
  { key: 'detail', label: '详情图' },
  { key: 'video', label: '主图视频' },
  { key: 'video_explain', label: '商品讲解视频', hideWhenEmpty: true },
  { key: 'supplement', label: '空间补充区（上传）' },
  { key: 'backup', label: '本地留档区（不上传）' },
];

const SECTION_SPECS = [
  { key: 'main', label: '1:1 主图', hint: '1:1 方图主图原件（默认用于三平台主图打包）', hideWhenEmpty: true },
  { key: 'main_3x4', label: '3:4 主图', hint: '3:4 竖版展示主图原件', hideWhenEmpty: true },
  { key: 'sku', label: 'SKU 图', hint: '各规格对应缩略图（严禁混入详情图）' },
  { key: 'detail', label: '详情图', hint: '商品详情页原图' },
  { key: 'video', label: '主图视频（商品视频）', hint: '时长 ≤60秒 · 宽高比 1:1 / 16:9 / 3:4（展示在轮播首位，三平台通用）' },
  {
    key: 'video_explain',
    label: '商品讲解视频（PDD 9:16）',
    hint: '时长 10秒~5分钟 · 宽高比 9:16（拼多多享流量卡位；可从任意视频点「适配模板」一键生成）',
    hideWhenEmpty: true,
  },
  {
    key: 'supplement',
    label: '空间补充区（上传）',
    hint: '支持图片与视频 · 会上传至平台素材空间（不自动填主图/SKU/详情槽位），自由命名（自动防重名）',
    alwaysShow: true,
    allowQuickUpload: true,
  },
  {
    key: 'backup',
    label: '本地留档区（不上传）',
    hint: '支持图片与视频 · 仅留存本地资料库，永不打包也不上传至平台空间，自由命名（自动防重名）',
    alwaysShow: true,
    allowQuickUpload: true,
  },
];

const ROLE_ORDER = ['main', 'main_3x4', 'sku', 'detail', 'video', 'video_explain', 'supplement', 'backup'];
// 空间补充区与本地留档区统一采用自由命名并支持行内改名
const FREE_NAME_ROLES = new Set(['supplement', 'backup']);

function isFreeNameRole(role) {
  return FREE_NAME_ROLES.has(role);
}

function getFreeNameLabel(role) {
  return role === 'backup' ? '留档素材' : '补充素材';
}

const ROLE_NAMES = {
  main: '1:1 主图',
  main_3x4: '3:4 主图',
  sku: 'SKU 图',
  detail: '详情图',
  video: '主图视频',
  video_explain: '商品讲解视频',
  supplement: '空间补充区（上传）',
  backup: '本地留档区（不上传）',
};

const CARD_ROLE_SHORT_LABELS = {
  main: '主图',
  main_3x4: '3:4',
  sku: 'SKU',
  detail: '详情',
  video: '商品视频',
  video_explain: '讲解视频',
  supplement: '补充',
  backup: '留档',
};

function isVideoAsset(asset) {
  if (!asset) return false;
  if (VIDEO_ONLY_ROLES.has(asset.role)) return true;
  const mime = String(asset.mime_type || asset.content_type || '').trim().toLowerCase();
  if (mime.startsWith('video/')) return true;
  return VIDEO_EXT_RE.test(String(asset.filename || '').trim());
}

function getSpecLabel(asset) {
  if (isVideoAsset(asset)) {
    const comp = asset.video_compliance || {};
    const ratio = String(comp.ratio_label || '');
    const dur = Number(asset.duration_sec ?? comp.duration_sec) || 0;
    const durText = dur > 0 ? `${dur.toFixed(1).replace(/\.0$/, '')}s` : '';
    if (ratio && durText) return `${ratio} · ${durText}`;
    if (ratio) return ratio;
    if (durText) return durText;
    return '视频';
  }
  const w = Number(asset.width) || 0;
  const h = Number(asset.height) || 0;
  return w > 0 && h > 0 ? `${w}×${h}` : '尺寸未知';
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function readFileAsBytes(file) {
  if (file instanceof Uint8Array) return file;
  if (file?._bytes instanceof Uint8Array) return file._bytes;
  if (typeof file?.arrayBuffer === 'function') {
    return new Uint8Array(await file.arrayBuffer());
  }
  const b64 = await readFileAsBase64(file);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function renderDamGallery({
  product,
  initialNotice = null,
  onSaveAssets,
  onDeleteAsset = null,
  onBackupAsset = null,
  onAdaptVideo = null,
  onSaveSkus = null,
  onUploadSupplement,
  onRefreshProduct = null,
  resolveAssetUrl = null,
  loadLocalMediaUrl = null,
} = {}) {
  const rawAssets = Array.isArray(product?.assets)
    ? product.assets
    : Array.isArray(product?.members)
      ? product.members
      : [];

  let assets = rawAssets.map((a, idx) => ({
    asset_id: a.asset_id || a.id || a.sha256 || `asset_${idx}`,
    sha256: a.sha256 || '',
    role: a.role || 'main',
    persisted_role: a.role || 'main',
    origin_role: a.role || 'main',
    ordinal: Number(a.ordinal ?? a.position ?? idx + 1),
    filename: a.filename || `asset_${idx + 1}`,
    mime_type: a.mime_type || a.content_type || '',
    width: a.width || null,
    height: a.height || null,
    duration_sec: a.duration_sec ?? null,
    video_compliance: a.video_compliance || null,
    size: a.size_bytes ?? a.size ?? a.bytes ?? 0,
    spec: a.spec || a.sku_spec || '',
    source_text: typeof a.source_text === 'string' ? a.source_text.trim() : '',
    disposition: a.disposition === 'exclude' ? 'exclude' : 'use',
    exclude_reason: a.exclude_reason || a.reason || '',
    preview_url: a.preview_url || a.source_url || (a.sha256 && resolveAssetUrl ? resolveAssetUrl(a.sha256) : ''),
  }));

  let skus = (Array.isArray(product?.skus) ? product.skus : []).map((s, idx) => ({
    ...s,
    sku_id: String(s?.sku_id || `sku_${idx + 1}`),
    spec: String(s?.spec || s?.spec_label || `规格 ${idx + 1}`).trim(),
    merchant_code: String(s?.merchant_code || '').trim(),
    stock: s?.stock ?? 100,
    enabled: s?.enabled !== false,
  }));
  let pendingDeletedSkus = [];
  let skusDirty = false;
  let showAddSkuForm = false;
  let addingSku = false;
  let newSkuSpec = '';
  let newSkuCode = '';
  let newSkuFile = null;

  const roleRank = (role) => {
    const idx = ROLE_ORDER.indexOf(role);
    return idx === -1 ? ROLE_ORDER.length : idx;
  };

  // 不再使用「采用 / 排除」状态：不采用 = 直接移动分区。
  // 历史已排除素材按新规则暂存迁移（核心区 → 空间补充区；补充区 → 本地留档区，保持“不上传”语义），保存后落盘。
  const legacyMigrated = [];
  for (const a of assets) {
    if (a.disposition !== 'exclude') continue;
    if (a.role === 'backup') {
      a.disposition = 'use';
      a.exclude_reason = '';
      continue;
    }
    const fromRole = a.role;
    const toRole = fromRole === 'supplement' ? 'backup' : 'supplement';
    if (fromRole !== 'supplement') a.origin_role = fromRole;
    if (fromRole === 'sku') {
      const legacySpec = String(a.spec || '').trim();
      if (legacySpec) {
        const lower = legacySpec.toLowerCase();
        const boundSku = skus.find((s) => s.enabled !== false && s.spec.toLowerCase() === lower);
        const hasOtherActive = assets.some(
          (x) =>
            x.asset_id !== a.asset_id &&
            x.role === 'sku' &&
            x.disposition !== 'exclude' &&
            String(x.spec || '').trim().toLowerCase() === lower,
        );
        if (boundSku && !hasOtherActive) {
          boundSku.enabled = false;
          a.origin_sku_id = boundSku.sku_id;
          a.origin_sku_spec = boundSku.spec;
          skusDirty = true;
        }
      }
      a.spec = '';
    }
    a.role = toRole;
    a.disposition = 'use';
    a.exclude_reason = '';
    legacyMigrated.push({ filename: a.filename, toRole });
  }
  assets.sort((x, y) => roleRank(x.role) - roleRank(y.role) || x.ordinal - y.ordinal);
  if (legacyMigrated.length > 0) {
    const counters = {};
    for (const item of assets) {
      counters[item.role] = (counters[item.role] || 0) + 1;
      item.ordinal = counters[item.role];
    }
  }

  let activeRole = 'all';
  let uploadRole = 'backup';
  let saving = false;
  let uploading = false;
  let uploadProgressText = '';
  let hasUnsavedChanges = legacyMigrated.length > 0;
  let statusNotice =
    legacyMigrated.length > 0
      ? {
          tone: 'ok',
          text: `检测到 ${legacyMigrated.length} 个历史「已排除」素材，已按新规则移入空间补充区 / 本地留档区（原件保留），点击「保存变更并同步文件名」后生效`,
        }
      : initialNotice;
  let draggingId = null;
  let backingUpAssetId = null;
  const downloadingAssetIds = new Set();
  let batchDownloading = false;
  let editingAssetId = null;
  let editingAssetStem = '';
  let renamingAsset = false;
  let closeOpenCardMoreMenu = null;
  let deleteModal = null; // { mode: 'single' | 'zone' | 'batch', role: 'supplement' | 'backup' | 'mixed', targets: [...], deleteFile: true, deleting: false, error: '' }
  let skuImageModal = null; // { skuId: string, skuSpec: string, currentAssetId: string | null }
  const selectedIds = new Set();
  let lastSelectedId = null;
  const videoNodeCache = new Map();
  const liveNoticeSlot = el('div', { className: 'dam-notice-slot' });
  let liveToolbarUploadBtn = null;
  let liveUploadBusyButtons = [];

  function syncNoticeSlotInPlace() {
    clearNode(liveNoticeSlot);
    if (!statusNotice) return;
    liveNoticeSlot.append(
      el(
        'div',
        { className: `dash-notice ${statusNotice.tone} dam-notice-row` },
        el('span', null, statusNotice.text),
        typeof statusNotice.onUndo === 'function'
          ? el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm',
                onClick: () => statusNotice.onUndo(),
              },
              statusNotice.undoLabel || '撤销',
            )
          : null,
      ),
    );
  }

  function syncUploadProgressInPlace() {
    syncNoticeSlotInPlace();
    if (liveToolbarUploadBtn) {
      liveToolbarUploadBtn.textContent = uploading ? (uploadProgressText || '导入中...') : '+ 本地上传';
    }
    for (const btn of liveUploadBusyButtons) {
      if (btn) btn.disabled = Boolean(uploading);
    }
  }

  function dismissOpenCardMoreMenu() {
    if (typeof closeOpenCardMoreMenu === 'function') {
      const fn = closeOpenCardMoreMenu;
      closeOpenCardMoreMenu = null;
      fn();
    }
  }

  function getDownloadZipPrefix() {
    const raw = String(
      product?.display_name ||
        product?.short_title ||
        product?.title ||
        product?.core_id ||
        '商品素材',
    ).trim();
    return raw.slice(0, 32) || '商品素材';
  }

  function handleOpenVideoAdapt(asset) {
    if (!asset || typeof onAdaptVideo !== 'function') {
      statusNotice = { tone: 'err', text: '当前环境未启用视频模板适配能力' };
      syncNoticeSlotInPlace();
      return;
    }
    openVideoAdaptModal({
      asset,
      loadLocalMediaUrl,
      onSubmit: async ({ asset_id, targets }) => {
        const res = await onAdaptVideo({ asset_id, targets });
        const createdList = Array.isArray(res?.created) ? res.created : [];
        const movedIds = new Set(Array.isArray(res?.moved_to_backup) ? res.moved_to_backup : []);
        if (movedIds.size > 0) {
          for (const item of assets) {
            if (movedIds.has(item.asset_id)) {
              item.role = 'backup';
              item.persisted_role = 'backup';
            }
          }
        }
        for (const c of createdList) {
          if (!c?.asset_id) continue;
          const existsIdx = assets.findIndex((a) => a.asset_id === c.asset_id);
          const normalized = {
            asset_id: c.asset_id,
            sha256: c.sha256 || '',
            role: c.role || 'video',
            persisted_role: c.role || 'video',
            origin_role: c.role || 'video',
            ordinal: Number(c.position ?? assets.length + 1),
            filename: c.filename || 'adapted.mp4',
            mime_type: c.mime_type || 'video/mp4',
            width: c.width || null,
            height: c.height || null,
            duration_sec: c.duration_sec ?? null,
            video_compliance: c.video_compliance || null,
            size: c.size_bytes ?? c.size ?? 0,
            spec: '',
            source_text: '',
            disposition: 'use',
            exclude_reason: '',
            preview_url: c.preview_url || (c.sha256 && resolveAssetUrl ? resolveAssetUrl(c.sha256) : ''),
          };
          if (existsIdx >= 0) assets[existsIdx] = normalized;
          else assets.push(normalized);
        }
        assets.sort((x, y) => roleRank(x.role) - roleRank(y.role) || x.ordinal - y.ordinal);
        const counters = {};
        for (const item of assets) {
          counters[item.role] = (counters[item.role] || 0) + 1;
          item.ordinal = counters[item.role];
        }
        const summaryNames = createdList
          .map((c) => `${ROLE_NAMES[c.role] || c.role}「${c.filename}」`)
          .join('、');
        statusNotice = {
          tone: 'ok',
          text:
            createdList.length > 0
              ? `视频适配完成，已生成 ${createdList.length} 项：${summaryNames}`
              : '视频适配已完成',
        };
        render();
      },
    });
  }

  async function handleDownloadSingleAsset(asset, triggerEl = null) {
    if (!asset || downloadingAssetIds.has(asset.asset_id)) return;
    downloadingAssetIds.add(asset.asset_id);
    if (triggerEl) {
      triggerEl.disabled = true;
      triggerEl.classList?.add?.('is-busy');
    }
    try {
      const res = await downloadMediaAsset({
        filename: asset.filename,
        sha256: asset.sha256,
        url: asset.preview_url,
        type: isVideoAsset(asset) ? 'video' : 'image',
        loadLocalMediaUrl,
        getCachedUrl: getCachedLocalMediaUrl,
      });
      statusNotice = { tone: 'ok', text: `已开始下载：${res.filename}` };
      syncNoticeSlotInPlace();
    } catch (err) {
      statusNotice = { tone: 'err', text: `下载失败：${err?.message || String(err)}` };
      syncNoticeSlotInPlace();
    } finally {
      downloadingAssetIds.delete(asset.asset_id);
      if (triggerEl) {
        triggerEl.disabled = false;
        triggerEl.classList?.remove?.('is-busy');
      }
    }
  }

  async function handleBatchDownload(selectedAssets, btnEl = null, labelEl = null) {
    if (batchDownloading || !Array.isArray(selectedAssets) || selectedAssets.length === 0) return;
    batchDownloading = true;
    const defaultLabel = `批量下载 (${selectedAssets.length})`;
    if (btnEl) btnEl.disabled = true;
    if (labelEl) labelEl.textContent = selectedAssets.length > 1 ? `打包中 0/${selectedAssets.length}...` : '下载中...';
    try {
      const res = await downloadMediaBatch(
        selectedAssets.map((a) => ({
          filename: a.filename,
          sha256: a.sha256,
          url: a.preview_url,
          type: isVideoAsset(a) ? 'video' : 'image',
        })),
        {
          zipFilename: `${getDownloadZipPrefix()}_已选素材_${selectedAssets.length}项.zip`,
          loadLocalMediaUrl,
          getCachedUrl: getCachedLocalMediaUrl,
          onProgress: ({ done, total }) => {
            if (labelEl && total > 1) {
              labelEl.textContent = `打包中 ${done}/${total}...`;
            }
          },
        },
      );
      if (res.mode === 'single') {
        statusNotice = { tone: 'ok', text: `已开始下载：${res.filename}` };
      } else if (res.failed > 0) {
        statusNotice = {
          tone: 'warn',
          text: `已打包下载 ${res.filename}（成功 ${res.succeeded} 项，${res.failed} 项未能读取已跳过）`,
        };
      } else {
        statusNotice = {
          tone: 'ok',
          text: `已打包下载 ${res.filename}（共 ${res.succeeded} 项原件）`,
        };
      }
      syncNoticeSlotInPlace();
    } catch (err) {
      statusNotice = { tone: 'err', text: `批量下载失败：${err?.message || String(err)}` };
      syncNoticeSlotInPlace();
    } finally {
      batchDownloading = false;
      if (btnEl) btnEl.disabled = false;
      if (labelEl) labelEl.textContent = defaultLabel;
    }
  }

  /**
   * 拆分上传按钮（Split Button）：
   * - 左侧主按钮直接触发文件/ZIP 选择；
   * - 右侧 ▾ 按钮展开轻量菜单，支持「上传文件夹」或「选择文件 / ZIP」。
   */
  function buildUploadSplitButton({
    targetKey = 'toolbar',
    label,
    fileTitle,
    folderTitle,
    small = false,
    disabled = false,
    onSelectFiles,
    onSelectFolder,
  }) {
    let menuOpen = false;
    let outsideClickHandler = null;
    let keydownHandler = null;
    let wrapEl = null;

    const btnSizeClass = small ? ' dash-btn-sm' : '';
    const menuEl = el('div', {
      className: 'dam-split-menu',
      role: 'menu',
      hidden: true,
    });
    const mainBtn = el(
      'button',
      {
        type: 'button',
        className: `dash-btn${btnSizeClass} dam-split-main`,
        'data-upload-action': 'files',
        disabled,
        title: fileTitle,
        onClick: () => {
          dismissOpenCardMoreMenu();
          onSelectFiles();
        },
      },
      label,
    );
    const toggleBtn = el(
      'button',
      {
        type: 'button',
        className: `dash-btn${btnSizeClass} dam-split-toggle`,
        'data-upload-action': 'menu',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        'aria-label': '展开更多上传方式（上传文件夹）',
        title: '展开更多上传方式（上传文件夹）',
        disabled,
      },
      '▾',
    );

    const closeMenu = () => {
      menuOpen = false;
      menuEl.hidden = true;
      toggleBtn.setAttribute('aria-expanded', 'false');
      if (outsideClickHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('click', outsideClickHandler);
      }
      if (keydownHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('keydown', keydownHandler);
      }
      outsideClickHandler = null;
      keydownHandler = null;
      if (closeOpenCardMoreMenu === closeMenu) closeOpenCardMoreMenu = null;
    };

    const openMenu = () => {
      dismissOpenCardMoreMenu();
      menuOpen = true;
      menuEl.hidden = false;
      toggleBtn.setAttribute('aria-expanded', 'true');
      closeOpenCardMoreMenu = closeMenu;
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        outsideClickHandler = (ev) => {
          if (wrapEl && typeof wrapEl.contains === 'function' && wrapEl.contains(ev.target)) return;
          closeMenu();
        };
        keydownHandler = (ev) => {
          if (ev?.key === 'Escape') closeMenu();
        };
        setTimeout(() => {
          if (menuOpen && outsideClickHandler) document.addEventListener('click', outsideClickHandler);
          if (menuOpen && keydownHandler) document.addEventListener('keydown', keydownHandler);
        }, 0);
      }
    };

    toggleBtn.addEventListener('click', (e) => {
      e?.stopPropagation?.();
      if (disabled) return;
      if (menuOpen) closeMenu();
      else openMenu();
    });

    menuEl.append(
      el(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          className: 'dash-more-item',
          'data-upload-mode': 'folder',
          disabled,
          title: folderTitle,
          onClick: (e) => {
            e?.stopPropagation?.();
            closeMenu();
            onSelectFolder();
          },
        },
        svgIcon('folder', { size: 14 }),
        ' 上传文件夹',
      ),
      el(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          className: 'dash-more-item',
          'data-upload-mode': 'files',
          disabled,
          title: fileTitle,
          onClick: (e) => {
            e?.stopPropagation?.();
            closeMenu();
            onSelectFiles();
          },
        },
        '选择文件 / ZIP',
      ),
    );

    wrapEl = el(
      'div',
      {
        className: 'dam-split-upload',
        'data-dam-upload-split': targetKey,
      },
      mainBtn,
      toggleBtn,
      menuEl,
    );
    liveUploadBusyButtons.push(mainBtn, toggleBtn);
    if (targetKey === 'toolbar') {
      liveToolbarUploadBtn = mainBtn;
    }
    return wrapEl;
  }

  function splitFilenameExt(filename) {
    const raw = String(filename || '').trim();
    const dotIdx = raw.lastIndexOf('.');
    if (dotIdx > 0 && dotIdx < raw.length - 1) {
      const ext = raw.slice(dotIdx);
      if (/^\.[a-zA-Z0-9]{1,8}$/.test(ext)) {
        return { stem: raw.slice(0, dotIdx), ext };
      }
    }
    return { stem: raw || 'asset', ext: '' };
  }

  async function handleBackupAsset(sourceAsset) {
    if (!sourceAsset || backingUpAssetId) return;
    if (!onBackupAsset) {
      statusNotice = { tone: 'err', text: '当前环境未挂载备份到本地留档区接口' };
      render({ anchorRole: sourceAsset.role });
      return;
    }
    backingUpAssetId = sourceAsset.asset_id;
    statusNotice = null;
    render({ anchorRole: sourceAsset.role });
    try {
      const created = await onBackupAsset({ asset_id: sourceAsset.asset_id });
      if (created && typeof created === 'object') {
        const nextEntry = {
          asset_id: created.asset_id || created.id || `bak_${Date.now().toString(36)}`,
          sha256: created.sha256 || sourceAsset.sha256 || '',
          role: 'backup',
          persisted_role: 'backup',
          origin_role: sourceAsset.role,
          ordinal: Number(created.position ?? created.ordinal ?? assets.filter((a) => a.role === 'backup').length + 1),
          filename: created.filename || `${splitFilenameExt(sourceAsset.filename).stem}_备份${splitFilenameExt(sourceAsset.filename).ext}`,
          mime_type: created.mime_type || sourceAsset.mime_type || '',
          width: created.width ?? sourceAsset.width ?? null,
          height: created.height ?? sourceAsset.height ?? null,
          size: created.size_bytes ?? sourceAsset.size ?? 0,
          spec: '',
          source_text: typeof created.source_text === 'string' ? created.source_text : (sourceAsset.source_text || ''),
          disposition: 'use',
          exclude_reason: '',
          preview_url:
            created.preview_url ||
            created.source_url ||
            sourceAsset.preview_url ||
            (created.sha256 && resolveAssetUrl ? resolveAssetUrl(created.sha256) : ''),
        };
        assets.push(nextEntry);
        assets.sort((x, y) => roleRank(x.role) - roleRank(y.role) || x.ordinal - y.ordinal);
        recomputeOrdinals(assets);
        statusNotice = {
          tone: 'ok',
          text: `已备份「${nextEntry.filename}」至「本地留档区（不上传）」（原素材保留在当前区域，可在留档区自由改名）`,
        };
      }
    } catch (error) {
      statusNotice = { tone: 'err', text: `备份失败：${error?.message || error}` };
    } finally {
      backingUpAssetId = null;
      render({ anchorRole: sourceAsset.role });
    }
  }

  function startAssetRename(asset) {
    if (!asset || !isFreeNameRole(asset.role) || saving || renamingAsset) return;
    const { stem } = splitFilenameExt(asset.filename);
    editingAssetId = asset.asset_id;
    editingAssetStem = stem;
    render({ anchorRole: asset.role });
  }

  function cancelAssetRename(anchorRole = '') {
    editingAssetId = null;
    editingAssetStem = '';
    render({ anchorRole });
  }

  async function commitAssetRename(asset) {
    if (!asset || !isFreeNameRole(asset.role) || renamingAsset) return;
    const targetRole = asset.role;
    const itemLabel = getFreeNameLabel(targetRole);
    const cleanStem = String(editingAssetStem || '').trim();
    if (!cleanStem) {
      statusNotice = { tone: 'err', text: `${itemLabel}名称不能为空` };
      render({ anchorRole: targetRole });
      return;
    }
    const { ext } = splitFilenameExt(asset.filename);
    const nextFilename =
      ext && cleanStem.toLowerCase().endsWith(ext.toLowerCase()) ? cleanStem : `${cleanStem}${ext}`;

    if (nextFilename === asset.filename) {
      editingAssetId = null;
      editingAssetStem = '';
      render({ anchorRole: targetRole });
      return;
    }

    if (asset.persisted_role === targetRole && onSaveAssets) {
      renamingAsset = true;
      statusNotice = null;
      render({ anchorRole: targetRole });
      try {
        const savedRes = await onSaveAssets({
          assets: [
            {
              asset_id: asset.asset_id,
              sha256: asset.sha256,
              role: targetRole,
              position: asset.ordinal,
              ordinal: asset.ordinal,
              disposition: 'use',
              exclude_reason: '',
              sku_spec: null,
              filename: nextFilename,
            },
          ],
        });
        const updatedList = Array.isArray(savedRes)
          ? savedRes
          : Array.isArray(savedRes?.assets)
            ? savedRes.assets
            : null;
        const fresh = updatedList?.find((u) => String(u.asset_id || u.id || '') === String(asset.asset_id));
        asset.filename = fresh?.filename || nextFilename;
        editingAssetId = null;
        editingAssetStem = '';
        statusNotice = { tone: 'ok', text: `已将${itemLabel}重命名为「${asset.filename}」` };
      } catch (error) {
        statusNotice = { tone: 'err', text: `重命名失败：${error?.message || error}` };
      } finally {
        renamingAsset = false;
        render({ anchorRole: targetRole });
      }
      return;
    }

    asset.filename = nextFilename;
    editingAssetId = null;
    editingAssetStem = '';
    hasUnsavedChanges = true;
    statusNotice = {
      tone: 'ok',
      text: `已暂存${itemLabel}名称「${nextFilename}」，点击「保存变更并同步文件名」落盘生效`,
    };
    render({ anchorRole: targetRole });
  }

  function openSkuImageModal({ sku = null, asset = null } = {}) {
    const resolvedSku = sku || (asset ? findBoundSkuForAsset(asset) : null);
    const skuSpec = String(resolvedSku?.spec || asset?.spec || '').trim();
    if (!skuSpec) return;
    skuImageModal = {
      skuId: String(resolvedSku?.sku_id || ''),
      skuSpec,
      currentAssetId: asset?.asset_id || null,
    };
    render({ anchorRole: 'sku' });
  }

  function closeSkuImageModal() {
    skuImageModal = null;
    render({ anchorRole: 'sku' });
  }

  function replaceSkuAssetWithExisting(modalSpec, candidateAsset) {
    if (!modalSpec || !candidateAsset) return;
    if (isVideoAsset(candidateAsset)) return;
    const skuSpec = String(modalSpec.skuSpec || '').trim();
    if (!skuSpec) return;

    const currentAsset = modalSpec.currentAssetId
      ? assets.find((a) => a.asset_id === modalSpec.currentAssetId && a.role === 'sku')
      : null;
    const targetOrdinal = currentAsset ? currentAsset.ordinal : assets.filter((a) => a.role === 'sku').length + 1;

    // 替换场景：旧 SKU 图安全退回空间补充区，避免一 SKU 出现多张重复图
    if (currentAsset && currentAsset.asset_id !== candidateAsset.asset_id) {
      currentAsset.origin_role = 'sku';
      currentAsset.role = 'supplement';
      currentAsset.spec = '';
      currentAsset.disposition = 'use';
      currentAsset.exclude_reason = '';
    }

    candidateAsset.role = 'sku';
    candidateAsset.spec = skuSpec;
    candidateAsset.disposition = 'use';
    candidateAsset.exclude_reason = '';
    candidateAsset.ordinal = targetOrdinal;

    const matchedSku =
      (modalSpec.skuId ? skus.find((s) => s.sku_id === modalSpec.skuId) : null) ||
      skus.find((s) => s.spec.toLowerCase() === skuSpec.toLowerCase()) ||
      null;
    if (matchedSku && matchedSku.enabled === false) {
      matchedSku.enabled = true;
      skusDirty = true;
    }

    assets.sort((x, y) => roleRank(x.role) - roleRank(y.role) || x.ordinal - y.ordinal);
    recomputeOrdinals(assets);
    hasUnsavedChanges = true;
    skuImageModal = null;
    statusNotice = {
      tone: 'ok',
      text: currentAsset
        ? `已将 SKU「${skuSpec}」图片替换为「${candidateAsset.filename}」（旧图已移至空间补充区保护），点击「保存变更并同步文件名」生效`
        : `已为 SKU「${skuSpec}」配图「${candidateAsset.filename}」，点击「保存变更并同步文件名」生效`,
    };
    render({ anchorRole: 'sku' });
  }

  function openDeleteModal({ mode = 'single', role = '', targets = [] } = {}) {
    const normalizedMode = mode === 'zone' ? 'zone' : mode === 'batch' ? 'batch' : 'single';
    if (normalizedMode !== 'batch' && role !== 'supplement' && role !== 'backup') return;
    const list = (Array.isArray(targets) ? targets : []).filter(
      (a) => a && (a.role === 'supplement' || a.role === 'backup'),
    );
    if (list.length === 0) return;
    const uniqueRoles = new Set(list.map((a) => a.role));
    const resolvedRole =
      normalizedMode === 'batch'
        ? uniqueRoles.size === 1
          ? Array.from(uniqueRoles)[0]
          : 'mixed'
        : role;
    deleteModal = {
      mode: normalizedMode,
      role: resolvedRole,
      targets: list,
      deleteFile: true,
      deleting: false,
      error: '',
    };
    render();
  }

  function closeDeleteModal() {
    if (deleteModal?.deleting) return;
    deleteModal = null;
    render();
  }

  async function handleConfirmDelete() {
    const modal = deleteModal;
    if (!modal || modal.deleting) return;
    if (!onDeleteAsset) {
      modal.error = '当前环境未挂载素材删除接口';
      render();
      return;
    }
    modal.deleting = true;
    modal.error = '';
    render();
    try {
      // 若目标素材刚从核心发布区移入补充区/留档区且尚未保存，先仅落盘这批素材的分区变更，确保服务端严格校验通过
      const unsavedCoreTargets = modal.targets.filter(
        (a) => a.persisted_role !== 'supplement' && a.persisted_role !== 'backup',
      );
      if (unsavedCoreTargets.length > 0 && onSaveAssets) {
        await onSaveAssets({
          assets: unsavedCoreTargets.map((a) => ({
            asset_id: a.asset_id,
            sha256: a.sha256,
            role: a.role,
            position: a.ordinal,
            ordinal: a.ordinal,
            disposition: 'use',
            exclude_reason: '',
            sku_spec: null,
          })),
        });
        for (const a of unsavedCoreTargets) {
          a.persisted_role = a.role;
        }
      }

      const targetIds = modal.targets.map((a) => a.asset_id);
      const deleteFile = Boolean(modal.deleteFile);
      const res =
        modal.mode === 'zone' || modal.mode === 'batch'
          ? await onDeleteAsset({ asset_ids: targetIds, delete_file: deleteFile })
          : await onDeleteAsset({ asset_id: targetIds[0], delete_file: deleteFile });

      const removedIdSet = new Set(targetIds);
      assets = assets.filter((a) => !removedIdSet.has(a.asset_id));
      for (const removedId of removedIdSet) {
        selectedIds.delete(removedId);
      }
      if (lastSelectedId && removedIdSet.has(lastSelectedId)) {
        lastSelectedId = null;
      }
      for (const entry of pendingDeletedSkus) {
        if (entry.assetId && removedIdSet.has(entry.assetId)) {
          entry.assetId = null;
        }
      }
      recomputeOrdinals(assets);

      const updatedList = Array.isArray(res?.assets) ? res.assets : null;
      if (updatedList) {
        const byId = new Map(updatedList.map((u) => [String(u.asset_id || u.id || ''), u]));
        for (const a of assets) {
          const fresh = byId.get(String(a.asset_id));
          if (fresh && fresh.role === a.role) {
            if (fresh.filename) a.filename = fresh.filename;
            if (fresh.mime_type) a.mime_type = fresh.mime_type;
          }
        }
      }

      const removedFileCount = Array.isArray(res?.removed_files) ? res.removed_files.length : 0;
      const roleLabel = ROLE_NAMES[modal.role] || modal.role;
      const singleTarget = modal.targets[0];
      deleteModal = null;
      const cleanupSuffix =
        removedFileCount > 0
          ? `，并清理 ${removedFileCount} 个本地磁盘文件`
          : deleteFile
            ? '（已移除索引）'
            : '（已保留本地磁盘文件）';
      statusNotice = {
        tone: 'ok',
        text:
          modal.mode === 'zone'
            ? `已清空「${roleLabel}」共 ${targetIds.length} 项素材${cleanupSuffix}`
            : modal.mode === 'batch'
              ? `已批量删除 ${targetIds.length} 项素材${cleanupSuffix}`
              : `已删除「${singleTarget?.filename || targetIds[0]}」${
                  removedFileCount > 0
                    ? '并清理本地磁盘文件'
                    : deleteFile
                      ? '（原文件仍被其他素材引用或不存在，已移除索引）'
                      : '（已保留本地磁盘文件）'
                }`,
      };
    } catch (error) {
      modal.deleting = false;
      modal.error = `删除失败：${error?.message || error}`;
    } finally {
      render({ anchorRole: modal.role === 'mixed' ? '' : modal.role });
    }
  }

  function findBoundSkuForAsset(asset) {
    if (!asset || asset.role !== 'sku') return null;
    const spec = String(asset.spec || '').trim();
    if (spec) {
      const exact = skus.find((s) => s.enabled !== false && s.spec === spec);
      if (exact) return exact;
      const lower = spec.toLowerCase();
      const ci = skus.find((s) => s.enabled !== false && s.spec.toLowerCase() === lower);
      if (ci) return ci;
    }
    const skuAssets = assets.filter((a) => a.role === 'sku');
    const activeSkus = skus.filter((s) => s.enabled !== false);
    const idx = skuAssets.findIndex((a) => a.asset_id === asset.asset_id);
    if (idx >= 0 && idx < activeSkus.length && !spec) {
      return activeSkus[idx];
    }
    return null;
  }

  function stageDeleteSku({ sku = null, asset = null } = {}) {
    const targetSku = sku || (asset ? findBoundSkuForAsset(asset) : null);
    const targetSpec = String(targetSku?.spec || asset?.spec || '').trim();
    if (targetSku) {
      skus = skus.filter((s) => s.sku_id !== targetSku.sku_id);
      pendingDeletedSkus.push({ sku: targetSku, assetId: asset?.asset_id || null, oldSpec: targetSpec });
      skusDirty = true;
    }
    // 关联的 SKU 图同步移出 SKU 区落入「空间补充区（上传）」（原件保留不删，清空 sku_spec）
    const matchedAssets = asset
      ? [asset]
      : targetSpec
        ? assets.filter((a) => a.role === 'sku' && String(a.spec || '').trim() === targetSpec)
        : [];
    for (const a of matchedAssets) {
      a.origin_role = 'sku';
      a.role = 'supplement';
      a.disposition = 'use';
      a.exclude_reason = '';
      a.spec = '';
    }
    if (matchedAssets.length > 0) {
      assets.sort((x, y) => roleRank(x.role) - roleRank(y.role) || x.ordinal - y.ordinal);
      recomputeOrdinals(assets);
    }
    hasUnsavedChanges = true;
    statusNotice = {
      tone: 'ok',
      text: targetSku
        ? `已标记删除 SKU「${targetSku.spec}」（原图已移至空间补充区保护），点击「保存变更并同步文件名」后同步更新三平台`
        : '已将 SKU 图移至空间补充区，点击「保存变更并同步文件名」生效',
    };
    render({ anchorRole: 'sku' });
  }

  function stageDeleteSkus(targetSkus = []) {
    const list = (Array.isArray(targetSkus) ? targetSkus : []).filter((s) => s && s.sku_id);
    if (list.length === 0) return;
    const idSet = new Set(list.map((s) => s.sku_id));
    skus = skus.filter((s) => !idSet.has(s.sku_id));
    for (const s of list) {
      pendingDeletedSkus.push({ sku: s, assetId: null, oldSpec: String(s.spec || '').trim() });
    }
    skusDirty = true;
    hasUnsavedChanges = true;
    statusNotice = {
      tone: 'ok',
      text: `已标记删除 ${list.length} 个无图 SKU，点击「立即保存并同步三平台」或底部保存按钮生效`,
    };
    render({ anchorRole: 'sku' });
  }

  function disableSingleSku(sku) {
    if (!sku || sku.enabled === false) return;
    sku.enabled = false;
    skusDirty = true;
    hasUnsavedChanges = true;
    statusNotice = {
      tone: 'ok',
      text: `已停用无图 SKU「${sku.spec}」（不再展示且不同步至三平台，可在「核心事实与 SKU」恢复），点击「保存变更并同步文件名」生效`,
    };
    render({ anchorRole: 'sku' });
  }

  function undoDeletePendingSkus() {
    if (pendingDeletedSkus.length === 0) return;
    for (const entry of pendingDeletedSkus) {
      if (entry.sku && !skus.some((s) => s.sku_id === entry.sku.sku_id)) {
        skus.push(entry.sku);
      }
      if (entry.assetId) {
        const a = assets.find((x) => x.asset_id === entry.assetId);
        if (a) {
          a.role = 'sku';
          a.spec = entry.oldSpec || entry.sku?.spec || '';
        }
      }
    }
    pendingDeletedSkus = [];
    skusDirty = false;
    assets.sort((x, y) => roleRank(x.role) - roleRank(y.role) || x.ordinal - y.ordinal);
    recomputeOrdinals(assets);
    statusNotice = { tone: 'ok', text: '已撤销待删除的 SKU' };
    render({ anchorRole: 'sku' });
  }

  async function handleConfirmAddSku() {
    const spec = String(newSkuSpec || '').trim();
    const merchantCode = String(newSkuCode || '').trim();
    if (!spec) {
      statusNotice = { tone: 'err', text: '请填写新增 SKU 的规格名称' };
      render();
      return;
    }
    if (skus.some((s) => s.enabled !== false && s.spec.toLowerCase() === spec.toLowerCase())) {
      statusNotice = { tone: 'err', text: `规格「${spec}」已存在，请更换规格名称` };
      render();
      return;
    }
    addingSku = true;
    statusNotice = null;
    render();
    try {
      const createdSku = {
        sku_id: `sku_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        spec,
        merchant_code: merchantCode,
        stock: 100,
        enabled: true,
      };
      const nextSkus = [...skus, createdSku];
      if (onSaveSkus) {
        await onSaveSkus(nextSkus);
      }
      skus = nextSkus;
      if (newSkuFile && onUploadSupplement) {
        const fileBase64 = await readFileAsBase64(newSkuFile);
        await onUploadSupplement({
          fileBase64,
          filename: newSkuFile.name,
          contentType: newSkuFile.type || 'image/jpeg',
          role: 'sku',
          sku_spec: spec,
        });
      }
      newSkuSpec = '';
      newSkuCode = '';
      newSkuFile = null;
      showAddSkuForm = false;
      statusNotice = {
        tone: 'ok',
        text: `已新增 SKU「${spec}」并同步至核心库与三平台工作区`,
      };
    } catch (error) {
      statusNotice = { tone: 'err', text: `新增 SKU 失败：${error?.message || error}` };
    } finally {
      addingSku = false;
      render({ anchorRole: 'sku' });
    }
  }

  const root = el('div', { className: 'dam-root' });

  let modalEscBound = false;
  const handleDamModalKeydown = (e) => {
    if (root.isConnected === false) {
      unbindDamModalEsc();
      return;
    }
    if (!deleteModal && !skuImageModal) {
      unbindDamModalEsc();
      return;
    }
    if (e?.key === 'Escape') {
      if (deleteModal) {
        e.preventDefault?.();
        e.stopPropagation?.();
        if (!deleteModal.deleting) closeDeleteModal();
        return;
      }
      if (skuImageModal) {
        e.preventDefault?.();
        e.stopPropagation?.();
        closeSkuImageModal();
      }
    }
  };

  function bindDamModalEsc() {
    if (modalEscBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    window.addEventListener('keydown', handleDamModalKeydown);
    modalEscBound = true;
  }

  function unbindDamModalEsc() {
    if (!modalEscBound || typeof window === 'undefined' || typeof window.removeEventListener !== 'function') return;
    window.removeEventListener('keydown', handleDamModalKeydown);
    modalEscBound = false;
  }

  function recomputeOrdinals(list) {
    const counters = {};
    for (const item of list) {
      counters[item.role] = (counters[item.role] || 0) + 1;
      item.ordinal = counters[item.role];
    }
  }

  function toggleSelectAsset(assetId, { shiftKey = false, scopeItems = null, anchorRole = '' } = {}) {
    if (!assetId) return;
    if (shiftKey && lastSelectedId && Array.isArray(scopeItems)) {
      const idxA = scopeItems.findIndex((a) => a.asset_id === lastSelectedId);
      const idxB = scopeItems.findIndex((a) => a.asset_id === assetId);
      if (idxA >= 0 && idxB >= 0) {
        const start = Math.min(idxA, idxB);
        const end = Math.max(idxA, idxB);
        for (let i = start; i <= end; i += 1) {
          selectedIds.add(scopeItems[i].asset_id);
        }
        lastSelectedId = assetId;
        render({ anchorRole });
        return;
      }
    }
    if (selectedIds.has(assetId)) {
      selectedIds.delete(assetId);
      if (lastSelectedId === assetId) lastSelectedId = null;
    } else {
      selectedIds.add(assetId);
      lastSelectedId = assetId;
    }
    render({ anchorRole });
  }

  function toggleSelectZone(zoneRole) {
    const zoneItems = assets.filter((a) => a.role === zoneRole);
    if (zoneItems.length === 0) return;
    const allSelected = zoneItems.every((a) => selectedIds.has(a.asset_id));
    if (allSelected) {
      for (const a of zoneItems) selectedIds.delete(a.asset_id);
      if (lastSelectedId && !selectedIds.has(lastSelectedId)) lastSelectedId = null;
    } else {
      for (const a of zoneItems) selectedIds.add(a.asset_id);
      lastSelectedId = zoneItems[zoneItems.length - 1].asset_id;
    }
    render({ anchorRole: zoneRole });
  }

  function clearSelection() {
    if (selectedIds.size === 0) return;
    selectedIds.clear();
    lastSelectedId = null;
    render();
  }

  function moveSelectedAssetsToRole(nextRole) {
    if (!nextRole || selectedIds.size === 0) return;
    const targets = assets.filter((a) => selectedIds.has(a.asset_id));
    if (targets.length === 0) return;

    const isCoreImageRole = ['main', 'main_3x4', 'sku', 'detail'].includes(nextRole);
    let movedCount = 0;
    let sameRoleCount = 0;
    let skippedMediaCount = 0;
    let skippedSkuDetailCount = 0;
    const movedIds = [];
    const disabledSpecs = [];

    for (const target of targets) {
      if (target.role === nextRole) {
        sameRoleCount += 1;
        continue;
      }
      const isVideo = isVideoAsset(target);
      if (isVideo && isCoreImageRole) {
        skippedMediaCount += 1;
        continue;
      }
      if (!isVideo && VIDEO_ONLY_ROLES.has(nextRole)) {
        skippedMediaCount += 1;
        continue;
      }
      if ((target.role === 'sku' || target.origin_role === 'sku') && nextRole === 'detail') {
        skippedSkuDetailCount += 1;
        continue;
      }

      const prevRole = target.role;
      if (prevRole === 'sku' && (nextRole === 'supplement' || nextRole === 'backup')) {
        const boundSku = findBoundSkuForAsset(target);
        if (boundSku) {
          const boundLower = boundSku.spec.toLowerCase();
          const hasOtherSkuAsset = assets.some(
            (x) =>
              x.asset_id !== target.asset_id &&
              x.role === 'sku' &&
              !selectedIds.has(x.asset_id) &&
              String(findBoundSkuForAsset(x)?.spec || x.spec || '').trim().toLowerCase() === boundLower,
          );
          if (!hasOtherSkuAsset) {
            boundSku.enabled = false;
            target.origin_sku_id = boundSku.sku_id;
            target.origin_sku_spec = boundSku.spec;
            skusDirty = true;
            disabledSpecs.push(boundSku.spec);
          }
        }
      }

      target.role = nextRole;
      target.disposition = 'use';
      target.exclude_reason = '';
      if (nextRole !== 'sku') target.spec = '';
      target.ordinal = 999999 + movedCount;
      movedCount += 1;
      movedIds.push(target.asset_id);
    }

    if (movedCount === 0) {
      const reasons = [];
      if (sameRoleCount > 0) reasons.push(`${sameRoleCount} 项已在目标分区`);
      if (skippedMediaCount > 0) reasons.push(`${skippedMediaCount} 项媒体类型不匹配`);
      if (skippedSkuDetailCount > 0) reasons.push(`${skippedSkuDetailCount} 项 SKU 图禁止移入详情图`);
      statusNotice = {
        tone: 'warn',
        text: `未执行迁移：${reasons.join('，') || '无符合条件的可迁移素材'}`,
      };
      render();
      return;
    }

    assets.sort((x, y) => roleRank(x.role) - roleRank(y.role) || x.ordinal - y.ordinal);
    recomputeOrdinals(assets);
    hasUnsavedChanges = true;
    for (const id of movedIds) selectedIds.delete(id);
    if (lastSelectedId && !selectedIds.has(lastSelectedId)) lastSelectedId = null;

    const extras = [];
    if (disabledSpecs.length > 0) extras.push(`已停用关联 SKU：${disabledSpecs.join('、')}`);
    if (skippedMediaCount > 0) extras.push(`跳过 ${skippedMediaCount} 项媒体类型不符`);
    if (skippedSkuDetailCount > 0) extras.push(`跳过 ${skippedSkuDetailCount} 项 SKU 隔离锁定`);
    if (sameRoleCount > 0) extras.push(`${sameRoleCount} 项已在目标分区`);
    const extraText = extras.length > 0 ? `（${extras.join('；')}）` : '';

    statusNotice = {
      tone: 'ok',
      text: `已批量将 ${movedCount} 项素材移入「${ROLE_NAMES[nextRole] || nextRole}」${extraText}，点击下方「保存变更并同步文件名」生效`,
    };
    render({ anchorRole: nextRole });
  }

  function moveAssetToRole(assetId, nextRole, { skuSpec = '' } = {}) {
    const target = assets.find((a) => a.asset_id === assetId);
    if (!target || target.role === nextRole) return;
    const isVideo = isVideoAsset(target);
    const isCoreImageRole = ['main', 'main_3x4', 'sku', 'detail'].includes(nextRole);
    // 媒体类型校验：视频仅可进入主图视频/补充区/留档区，图片不可进入主图视频
    if (isVideo && isCoreImageRole) {
      statusNotice = {
        tone: 'err',
        text: '媒体类型锁定：视频素材仅支持加入「主图视频」、「商品讲解视频」、补充区或留档区',
      };
      render();
      return;
    }
    if (!isVideo && VIDEO_ONLY_ROLES.has(nextRole)) {
      statusNotice = {
        tone: 'err',
        text: `媒体类型锁定：图片素材不能加入「${ROLE_NAMES[nextRole] || nextRole}」区域`,
      };
      render();
      return;
    }
    // 强规则锁：严禁把 SKU 图移入详情图区域
    if ((target.role === 'sku' || target.origin_role === 'sku') && nextRole === 'detail') {
      statusNotice = {
        tone: 'err',
        text: '角色隔离锁定：严禁将「SKU 图」移入「详情图」区域',
      };
      render();
      return;
    }
    const prevRole = target.role;
    let disabledSkuSpec = '';
    let restoredSkuSpec = '';

    // SKU 图被弃用移入「空间补充区」或「本地留档区」时，同步停用其独享的关联 SKU，避免原地冒出空「无图 SKU」占位卡
    if (prevRole === 'sku' && (nextRole === 'supplement' || nextRole === 'backup')) {
      const boundSku = findBoundSkuForAsset(target);
      if (boundSku) {
        const boundLower = boundSku.spec.toLowerCase();
        const hasOtherSkuAsset = assets.some(
          (x) =>
            x.asset_id !== target.asset_id &&
            x.role === 'sku' &&
            String(findBoundSkuForAsset(x)?.spec || x.spec || '').trim().toLowerCase() === boundLower,
        );
        if (!hasOtherSkuAsset) {
          boundSku.enabled = false;
          target.origin_sku_id = boundSku.sku_id;
          target.origin_sku_spec = boundSku.spec;
          skusDirty = true;
          disabledSkuSpec = boundSku.spec;
        }
      }
    }

    if ((nextRole === 'supplement' || nextRole === 'backup') && prevRole !== 'supplement' && prevRole !== 'backup') {
      target.origin_role = prevRole;
    }
    if (editingAssetId === assetId && !isFreeNameRole(nextRole)) {
      editingAssetId = null;
      editingAssetStem = '';
    }
    target.role = nextRole;
    if (nextRole === 'sku') {
      const explicitSpec = String(skuSpec || '').trim();
      const candidateSpec = explicitSpec || String(target.origin_sku_spec || target.spec || '').trim();
      let matchedSku = null;
      if (explicitSpec) {
        const lower = explicitSpec.toLowerCase();
        matchedSku = skus.find((s) => s.spec.toLowerCase() === lower) || null;
      } else {
        if (target.origin_sku_id) {
          matchedSku = skus.find((s) => s.sku_id === target.origin_sku_id) || null;
        }
        if (!matchedSku && candidateSpec) {
          const lower = candidateSpec.toLowerCase();
          matchedSku = skus.find((s) => s.spec.toLowerCase() === lower) || null;
        }
      }
      if (matchedSku) {
        if (matchedSku.enabled === false) {
          matchedSku.enabled = true;
          skusDirty = true;
          restoredSkuSpec = matchedSku.spec;
        }
        target.spec = matchedSku.spec;
      } else if (explicitSpec) {
        target.spec = explicitSpec;
      }
    } else if (nextRole !== 'supplement' && nextRole !== 'backup') {
      target.spec = '';
    }
    // 分区即状态：任何分区迁移后素材均为正常可用（不再保留排除态）
    target.disposition = 'use';
    target.exclude_reason = '';
    assets.sort((x, y) => roleRank(x.role) - roleRank(y.role) || x.ordinal - y.ordinal);
    recomputeOrdinals(assets);
    hasUnsavedChanges = true;
    const renameHint =
      nextRole === 'backup'
        ? '点击「保存变更并同步文件名」落盘生效（本地留档区不上传，保持自由命名且自动防重名）'
        : nextRole === 'supplement'
          ? '点击「保存变更并同步文件名」落盘生效（空间补充区会随资料包上传，保持自由命名且自动防重名）'
          : '点击「保存变更并同步文件名」后将同步按型号规范重命名并落盘';
    const targetLabel =
      nextRole === 'sku' && target.spec
        ? `${ROLE_NAMES[nextRole] || nextRole}（${target.spec}）`
        : (ROLE_NAMES[nextRole] || nextRole);
    const disabledSkuId = disabledSkuSpec ? target.origin_sku_id : '';
    const skuSyncNote = disabledSkuSpec
      ? `并同步停用关联 SKU「${disabledSkuSpec}」，`
      : restoredSkuSpec
        ? `并恢复启用关联 SKU「${restoredSkuSpec}」，`
        : '，';
    statusNotice = {
      tone: 'ok',
      text: `已将「${target.filename}」移至「${targetLabel}」${skuSyncNote}${renameHint}`,
      ...(disabledSkuSpec
        ? {
            undoLabel: '撤销',
            onUndo: () => {
              moveAssetToRole(target.asset_id, 'sku', { skuSpec: disabledSkuSpec });
              if (disabledSkuId) {
                const s = skus.find((item) => item.sku_id === disabledSkuId);
                if (s) s.enabled = true;
              }
            },
          }
        : {}),
    };
    render({ anchorRole: prevRole });
  }

  function swapByDrag(sourceId, targetId) {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const idxA = assets.findIndex((a) => a.asset_id === sourceId);
    const idxB = assets.findIndex((a) => a.asset_id === targetId);
    if (idxA < 0 || idxB < 0) return;

    // 允许把素材拖到「空间补充区（上传）」/「本地留档区（不上传）」，也允许从补充区/留档区拖入核心发布区
    if (assets[idxA].role !== assets[idxB].role) {
      const fromOtherZone = assets[idxA].role === 'supplement' || assets[idxA].role === 'backup';
      const toOtherZone = assets[idxB].role === 'supplement' || assets[idxB].role === 'backup';
      if (toOtherZone || fromOtherZone) {
        moveAssetToRole(sourceId, assets[idxB].role);
        return;
      }
      statusNotice = {
        tone: 'err',
        text: `角色隔离锁定：严禁将「${ROLE_NAMES[assets[idxA].role] || assets[idxA].role}」拖入「${ROLE_NAMES[assets[idxB].role] || assets[idxB].role}」区域`,
      };
      render();
      return;
    }

    const copy = [...assets];
    const [moved] = copy.splice(idxA, 1);
    copy.splice(idxB, 0, moved);
    recomputeOrdinals(copy);
    assets = copy;
    hasUnsavedChanges = true;
    statusNotice = null;
    render({ anchorRole: moved.role });
  }

  async function handleSave() {
    saving = true;
    statusNotice = null;
    render();
    try {
      const payload = {
        assets: assets.map((a) => ({
          asset_id: a.asset_id,
          sha256: a.sha256,
          role: a.role,
          position: a.ordinal,
          ordinal: a.ordinal,
          disposition: 'use',
          exclude_reason: '',
          sku_spec: a.role === 'sku' ? (a.spec || null) : null,
          ...(isFreeNameRole(a.role) ? { filename: a.filename } : {}),
        })),
      };
      const savedRes = await onSaveAssets?.(payload);
      const updatedList = Array.isArray(savedRes)
        ? savedRes
        : (Array.isArray(savedRes?.assets) ? savedRes.assets : null);
      if (updatedList) {
        const byId = new Map(updatedList.map((u) => [String(u.asset_id || u.id || ''), u]));
        for (const a of assets) {
          const fresh = byId.get(String(a.asset_id));
          if (fresh?.filename) a.filename = fresh.filename;
          if (fresh?.mime_type) a.mime_type = fresh.mime_type;
          a.persisted_role = a.role;
        }
      } else {
        for (const a of assets) {
          a.persisted_role = a.role;
        }
      }
      const wasSkusDirty = skusDirty;
      if (skusDirty && onSaveSkus) {
        await onSaveSkus(skus);
      }
      const deletedCount = pendingDeletedSkus.length;
      pendingDeletedSkus = [];
      skusDirty = false;
      hasUnsavedChanges = false;
      statusNotice = {
        tone: 'ok',
        text: deletedCount > 0
          ? `已保存素材变更、同步规整文件名，并同步删除 ${deletedCount} 个 SKU 至三平台（原图均保留在补充区）`
          : wasSkusDirty
            ? '已保存素材分区、排序与 SKU 启用状态，并同步规整文件名与三平台'
            : '已保存素材分区、采用状态与排序，核心发布区已同步规范文件名（补充区/留档区保持自由命名，原件均完整保留）',
      };
    } catch (error) {
      statusNotice = { tone: 'err', text: `保存失败：${error?.message || error}` };
    } finally {
      saving = false;
      render();
    }
  }

  async function handleFileUpload(
    fileList,
    targetRole = uploadRole,
    targetSkuSpec = '',
    replaceAssetId = '',
    { notifyWhenEmpty = false } = {},
  ) {
    if (uploading) return;
    const rawFiles = Array.from(fileList || []).sort(compareImportOrder);
    if (rawFiles.length === 0) {
      if (notifyWhenEmpty) {
        statusNotice = {
          tone: 'warn',
          text: '所选文件夹或内容中未包含可导入的图片、视频或 ZIP 素材',
        };
        render({ anchorRole: targetRole });
      }
      return;
    }

    const allowZip = !targetSkuSpec && !replaceAssetId;
    const validFiles = [];
    let skippedCount = 0;
    for (const file of rawFiles) {
      const kind = classifyLocalImportFile(file, targetRole, { allowZip });
      if (kind === 'ignore') continue;
      if (kind === 'unsupported') {
        skippedCount += 1;
        continue;
      }
      validFiles.push({ file, isZip: kind === 'zip' });
    }

    const roleLabel = ROLE_NAMES[targetRole] || targetRole;
    if (validFiles.length === 0) {
      statusNotice = {
        tone: 'warn',
        text: skippedCount > 0
          ? `未找到可导入「${roleLabel}」的合法素材（已跳过 ${skippedCount} 个不兼容文件）`
          : '所选文件夹或内容中未包含可导入的图片、视频或 ZIP 素材',
      };
      render({ anchorRole: targetRole });
      return;
    }

    const hadSkuModal = Boolean(skuImageModal);
    uploading = true;
    uploadProgressText = `导入中 (0/${validFiles.length})...`;
    skuImageModal = null;
    statusNotice = null;
    if (hadSkuModal) {
      render({ anchorRole: targetRole });
    } else {
      syncUploadProgressInPlace();
    }

    let importedCount = 0;
    let extractedZipCount = 0;
    const failedItems = [];
    const deferRefresh = typeof onRefreshProduct === 'function';

    try {
      // 替换已有 SKU 图时，先将旧图安全移至空间补充区并落盘，避免新图上传后出现同 SKU 双图
      if (replaceAssetId && targetRole === 'sku') {
        const oldAsset = assets.find((a) => a.asset_id === replaceAssetId && a.role === 'sku');
        if (oldAsset) {
          oldAsset.origin_role = 'sku';
          oldAsset.role = 'supplement';
          oldAsset.spec = '';
          oldAsset.disposition = 'use';
          oldAsset.exclude_reason = '';
          if (onSaveAssets) {
            await onSaveAssets({
              assets: [
                {
                  asset_id: oldAsset.asset_id,
                  sha256: oldAsset.sha256,
                  role: 'supplement',
                  position: assets.filter((a) => a.role === 'supplement').length,
                  ordinal: assets.filter((a) => a.role === 'supplement').length,
                  disposition: 'use',
                  exclude_reason: '',
                  sku_spec: null,
                },
              ],
            });
            oldAsset.persisted_role = 'supplement';
          }
        }
      }

      // 第一阶段：在浏览器端直接解压所有 ZIP，确保上传队列仅包含具体图片与视频（绝不将 .zip 或文件夹上传入库）
      const concreteItems = [];
      for (let i = 0; i < validFiles.length; i += 1) {
        const { file, isZip } = validFiles[i];
        const leafName = stripFolderPath(file.name) || 'asset.bin';
        if (!isZip) {
          concreteItems.push({
            filename: leafName,
            contentType: file.type || 'application/octet-stream',
            readBase64: () => readFileAsBase64(file),
          });
          continue;
        }

        uploadProgressText = `解压 ZIP (${i + 1}/${validFiles.length})...`;
        statusNotice = {
          tone: 'info',
          text: `正在解压 ZIP 并提取图片/视频：${leafName}`,
        };
        syncUploadProgressInPlace();

        try {
          const zipBytes = await readFileAsBytes(file);
          const extracted = await extractMediaFromZipBytes(zipBytes, { role: targetRole });
          skippedCount += extracted.skippedFiles.length;
          if (!extracted.items.length) {
            const skipHint =
              extracted.skippedFiles.length > 0
                ? `已跳过 ${extracted.skippedFiles.length} 个不兼容文件`
                : '压缩包内无可用媒体';
            failedItems.push(`${leafName}（未找到可导入「${roleLabel}」的图片或视频，${skipHint}）`);
            continue;
          }
          extractedZipCount += 1;
          for (const item of extracted.items) {
            concreteItems.push({
              filename: item.filename,
              contentType: item.contentType,
              readBase64: async () => bytesToBase64(item.data),
            });
          }
        } catch (err) {
          failedItems.push(`${leafName}（${err?.message || err}）`);
        }
      }

      // 第二阶段：逐个上传具体图片与视频素材
      for (let i = 0; i < concreteItems.length; i += 1) {
        const item = concreteItems[i];
        uploadProgressText = `导入中 (${i + 1}/${concreteItems.length})...`;
        statusNotice = {
          tone: 'info',
          text: `正在导入 (${i + 1}/${concreteItems.length})：${item.filename}`,
        };
        syncUploadProgressInPlace();

        try {
          const fileBase64 = await item.readBase64();
          await onUploadSupplement?.({
            fileBase64,
            filename: item.filename,
            contentType: item.contentType,
            role: targetRole,
            ...(targetSkuSpec ? { sku_spec: targetSkuSpec } : {}),
            ...(deferRefresh ? { deferRefresh: true } : {}),
          });
          importedCount += 1;
        } catch (err) {
          failedItems.push(`${item.filename}（${err?.message || err}）`);
        }
      }

      const extras = [];
      if (extractedZipCount > 0) extras.push(`已解压 ${extractedZipCount} 个 ZIP`);
      if (skippedCount > 0) extras.push(`跳过 ${skippedCount} 个不兼容文件`);
      if (failedItems.length > 0) {
        extras.push(`失败 ${failedItems.length} 项：${failedItems.slice(0, 2).join('；')}`);
      }
      const extraSuffix = extras.length > 0 ? `（${extras.join('，')}）` : '';

      if (importedCount > 0) {
        statusNotice = {
          tone: failedItems.length > 0 ? 'warn' : 'ok',
          text: targetSkuSpec
            ? replaceAssetId
              ? `已为 SKU「${targetSkuSpec}」上传替换新图（旧图已保留在空间补充区）`
              : `已为 SKU「${targetSkuSpec}」上传 ${importedCount} 张 SKU 图${extraSuffix}`
            : `已导入 ${importedCount} 个素材至「${roleLabel}」${extraSuffix}`,
        };
      } else {
        statusNotice = {
          tone: 'err',
          text: `导入失败：${failedItems.slice(0, 3).join('；') || '未能导入任何素材'}`,
        };
      }
    } catch (error) {
      statusNotice = { tone: 'err', text: `导入失败：${error?.message || error}` };
    } finally {
      uploading = false;
      uploadProgressText = '';
      if (importedCount > 0 && deferRefresh) {
        try {
          await onRefreshProduct(statusNotice);
        } catch (refreshErr) {
          statusNotice = {
            tone: 'warn',
            text: `${statusNotice?.text || '导入完成'}（刷新列表失败：${refreshErr?.message || refreshErr}）`,
          };
          syncUploadProgressInPlace();
        }
      } else if (replaceAssetId) {
        render({ anchorRole: targetRole });
      } else {
        syncUploadProgressInPlace();
      }
    }
  }

  function renderAssetCard(asset, scopeItems = null) {
    const specLabel = getSpecLabel(asset);
    const isSupplement = asset.role === 'supplement';
    const isBackup = asset.role === 'backup';
    const isVideo = isVideoAsset(asset);
    const isSelected = selectedIds.has(asset.asset_id);
    const hasCoreOrigin =
      asset.origin_role && asset.origin_role !== 'backup' && asset.origin_role !== 'supplement';
    const shortRoleLabel = CARD_ROLE_SHORT_LABELS[asset.role] || ROLE_NAMES[asset.role] || asset.role;

    const selectCheckBtn = el(
      'button',
      {
        type: 'button',
        className: `dam-select-check ${isSelected ? 'is-checked' : ''}`,
        'data-select-asset': asset.asset_id,
        'aria-label': isSelected ? `取消选中 ${asset.filename}` : `选中 ${asset.filename}`,
        'aria-pressed': isSelected ? 'true' : 'false',
        title: isSelected ? '取消选中（支持 Shift 连续选择）' : '选中该素材（支持 Shift 连续选择）',
        onClick: (e) => {
          e?.stopPropagation?.();
          toggleSelectAsset(asset.asset_id, {
            shiftKey: Boolean(e?.shiftKey),
            scopeItems,
            anchorRole: asset.role,
          });
        },
      },
      isSelected ? '✓' : '',
    );

    const thumbDownloadBtn = el(
      'button',
      {
        type: 'button',
        className: 'dam-thumb-download-btn',
        'data-dam-thumb-download': asset.asset_id,
        'aria-label': `下载 ${asset.filename}`,
        title: isVideo ? `下载视频：${asset.filename}` : `下载图片：${asset.filename}`,
        onClick: (e) => {
          e?.stopPropagation?.();
          void handleDownloadSingleAsset(asset, e?.currentTarget || thumbDownloadBtn);
        },
      },
      svgIcon('download', { size: 13 }),
    );

    let previewNode;
    if (isVideo) {
      const resolvedUrl = getCachedLocalMediaUrl(asset.sha256) || asset.preview_url || '';
      const cacheKey = `${resolvedUrl}|${asset.sha256 || ''}`;
      const cachedVideo = videoNodeCache.get(asset.asset_id);
      let videoEl;
      if (cachedVideo && cachedVideo.key === cacheKey && cachedVideo.node) {
        videoEl = cachedVideo.node;
      } else {
        videoEl =
          resolvedUrl || asset.sha256
            ? el('video', {
                ...(resolvedUrl ? { src: resolvedUrl } : {}),
                controls: true,
                playsinline: true,
                preload: 'metadata',
                className: 'dam-video',
              })
            : el('span', { className: 'dash-muted' }, '视频原件');
        if (videoEl.tagName === 'VIDEO') {
          attachLocalMediaFallback(videoEl, {
            url: resolvedUrl,
            sha256: asset.sha256,
            loadLocalMediaUrl,
          });
          videoNodeCache.set(asset.asset_id, { key: cacheKey, node: videoEl });
        }
      }
      previewNode = el('div', { className: 'dam-thumb dam-video-box' }, selectCheckBtn, thumbDownloadBtn, videoEl);
    } else {
      const resolvedUrl = getCachedLocalMediaUrl(asset.sha256) || asset.preview_url || '';
      const imgEl =
        resolvedUrl || asset.sha256
          ? el('img', {
              ...(resolvedUrl ? { src: resolvedUrl } : {}),
              alt: asset.filename,
              loading: 'lazy',
              draggable: false,
            })
          : el('span', { className: 'dash-muted' }, asset.filename);
      if (imgEl.tagName === 'IMG') {
        attachLocalMediaFallback(imgEl, {
          url: resolvedUrl,
          sha256: asset.sha256,
          loadLocalMediaUrl,
        });
      }
      const openAssetLightbox = () => {
        const group = assets.filter((a) => a.role === asset.role && !isVideoAsset(a));
        const startIdx = Math.max(
          0,
          group.findIndex((a) => a.asset_id === asset.asset_id),
        );
        openMediaLightbox({
          items: group.map((a, idx) => ({
            type: 'image',
            url: a.preview_url,
            sha256: a.sha256,
            filename: a.filename,
            title: `${ROLE_NAMES[a.role] || a.role} #${idx + 1} · ${a.filename}`,
            subtitle: getSpecLabel(a),
          })),
          startIndex: startIdx,
          loadLocalMediaUrl,
        });
      };
      previewNode = el(
        'div',
        {
          className: 'dam-thumb is-zoomable',
          role: 'button',
          tabindex: '0',
          'aria-label': `放大查看 ${asset.filename}`,
          title: '点击放大查看（按住 Shift / Cmd 点击可多选）',
          onKeydown: (e) => {
            if (e?.target && e.target !== e.currentTarget && e.target.tagName === 'BUTTON') return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault?.();
              openAssetLightbox();
            }
          },
          onClick: (e) => {
            if (e?.shiftKey || e?.metaKey || e?.ctrlKey) {
              toggleSelectAsset(asset.asset_id, {
                shiftKey: Boolean(e?.shiftKey),
                scopeItems,
                anchorRole: asset.role,
              });
              return;
            }
            openAssetLightbox();
          },
        },
        selectCheckBtn,
        thumbDownloadBtn,
        imgEl,
      );
    }

    const buildZoneMoveSelect = () => {
      const tagOrigin = (roleKey, label) =>
        asset.origin_role === roleKey && roleKey !== asset.role ? `${label}（原区）` : label;

      const options = [el('option', { value: '', selected: true }, '移至...')];
      if (isVideo) {
        options.push(el('option', { value: 'video' }, tagOrigin('video', '→ 主图视频（商品视频）')));
        options.push(el('option', { value: 'video_explain' }, tagOrigin('video_explain', '→ 商品讲解视频（PDD 9:16）')));
        if (isBackup) {
          options.push(el('option', { value: 'supplement' }, tagOrigin('supplement', '→ 空间补充区（上传）')));
        } else {
          options.push(el('option', { value: 'backup' }, '→ 本地留档区（不上传）'));
        }
      } else {
        // 统一收纳非 SKU 迁移入口（SKU 配图/换图统一由上方「SKU 图」区发起，避免误替换或重复）
        if (isBackup) {
          options.push(el('option', { value: 'supplement' }, tagOrigin('supplement', '→ 空间补充区（上传）')));
        } else {
          options.push(el('option', { value: 'backup' }, '→ 本地留档区（不上传）'));
        }
        options.push(el('option', { value: 'main' }, tagOrigin('main', '→ 1:1 主图')));
        options.push(el('option', { value: 'main_3x4' }, tagOrigin('main_3x4', '→ 3:4 主图')));
        if (asset.origin_role !== 'sku') {
          options.push(el('option', { value: 'detail' }, tagOrigin('detail', '→ 详情图')));
        }
      }

      return el(
        'select',
        {
          className: 'dash-select dam-promote-select',
          'aria-label': '迁移素材分区',
          title: '选择要迁移到的目标区域（如需为 SKU 换图，请直接在上方「SKU 图」区点击「换图」）',
          onChange: (e) => {
            const nextRole = String(e.target.value || '').trim();
            if (!nextRole) return;
            moveAssetToRole(asset.asset_id, nextRole);
          },
        },
        ...options,
      );
    };

    const isOtherZoneCard = isBackup || isSupplement;
    const boundSkuForDisplay = asset.role === 'sku' ? findBoundSkuForAsset(asset) : null;
    const skuDisplaySpec = asset.role === 'sku' ? String(boundSkuForDisplay?.spec || asset.spec || '').trim() : '';

    const moveButtons = [];
    if (!isOtherZoneCard) {
      // 核心发布区：简洁扁平操作栏（左：高频动作；右：贴边 ⋯ 菜单）
      if (asset.role === 'sku') {
        moveButtons.push(
          el(
            'button',
            {
              type: 'button',
              className: 'dam-card-btn is-accent',
              disabled: uploading,
              title: skuDisplaySpec
                ? `更换 SKU「${skuDisplaySpec}」的图片（可上传本地新图，或从补充区/留档区选图替换）`
                : '更换该 SKU 图片',
              onClick: () => openSkuImageModal({ sku: boundSkuForDisplay, asset }),
            },
            '换图',
          ),
        );
      }
      moveButtons.push(
        el(
          'button',
          {
            type: 'button',
            className: 'dam-card-btn is-warn-hover',
            title: '不采用：从当前发布区移入「空间补充区（上传）」（保持自由命名，仍随资料包上传）',
            onClick: () => moveAssetToRole(asset.asset_id, 'supplement'),
          },
          '弃用→补充',
        ),
      );
      if (asset.role !== 'sku') {
        moveButtons.push(
          el(
            'button',
            {
              type: 'button',
              className: 'dam-card-btn',
              title: '移入「本地留档区（不上传）」（不参与平台打包也不上传）',
              onClick: () => moveAssetToRole(asset.asset_id, 'backup'),
            },
            '留档',
          ),
        );
      }
    }

    // 低频「更多」收纳菜单：含下载原件、备份到留档区，以及 SKU 卡的留档/删SKU（排序直接拖拽完成）
    const buildLowFreqMoreControl = () => {
      let menuOpen = false;
      let outsideHandler = null;
      let keydownHandler = null;
      const isBackingUp = backingUpAssetId === asset.asset_id;
      const menuEl = el('div', {
        className: 'dam-card-more-menu',
        role: 'menu',
        hidden: true,
      });
      const triggerBtn = el(
        'button',
        {
          type: 'button',
          className: 'dam-card-btn dam-card-more-trigger',
          'aria-haspopup': 'menu',
          'aria-expanded': 'false',
          'aria-label': '更多操作',
          title: '更多操作',
          disabled: Boolean(backingUpAssetId) || saving,
        },
        isBackingUp ? '备份中...' : '⋯',
      );
      let wrapEl = null;

      const closeMenu = () => {
        menuOpen = false;
        menuEl.hidden = true;
        triggerBtn.setAttribute('aria-expanded', 'false');
        if (outsideHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          document.removeEventListener('click', outsideHandler);
        }
        if (keydownHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          document.removeEventListener('keydown', keydownHandler);
        }
        outsideHandler = null;
        keydownHandler = null;
        if (closeOpenCardMoreMenu === closeMenu) closeOpenCardMoreMenu = null;
      };

      const openMenu = () => {
        dismissOpenCardMoreMenu();
        menuOpen = true;
        menuEl.hidden = false;
        triggerBtn.setAttribute('aria-expanded', 'true');
        closeOpenCardMoreMenu = closeMenu;
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          outsideHandler = (ev) => {
            if (wrapEl && typeof wrapEl.contains === 'function' && wrapEl.contains(ev.target)) return;
            closeMenu();
          };
          keydownHandler = (ev) => {
            if (ev?.key === 'Escape') closeMenu();
          };
          setTimeout(() => {
            if (menuOpen && outsideHandler) document.addEventListener('click', outsideHandler);
            if (menuOpen && keydownHandler) document.addEventListener('keydown', keydownHandler);
          }, 0);
        }
      };

      triggerBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (menuOpen) closeMenu();
        else openMenu();
      });

      const menuSections = [];

      const archiveItems = [
        ...(isVideo && typeof onAdaptVideo === 'function'
          ? [
              el(
                'button',
                {
                  type: 'button',
                  role: 'menuitem',
                  className: 'dam-menu-item',
                  'data-dam-adapt-menu': asset.asset_id,
                  disabled: saving || uploading,
                  title: '按拼多多商品视频 / 讲解视频模板一键转码适配（支持一源多出）',
                  onClick: (e) => {
                    e?.stopPropagation?.();
                    closeMenu();
                    handleOpenVideoAdapt(asset);
                  },
                },
                svgIcon('sparkles', { size: 13 }),
                el('span', null, '适配视频模板'),
              ),
            ]
          : []),
        el(
          'button',
          {
            type: 'button',
            role: 'menuitem',
            className: 'dam-menu-item',
            'data-dam-download-asset': asset.asset_id,
            disabled: downloadingAssetIds.has(asset.asset_id),
            title: isVideo ? '下载当前视频原件到本地' : '下载当前图片原件到本地',
            onClick: (e) => {
              e?.stopPropagation?.();
              closeMenu();
              void handleDownloadSingleAsset(asset);
            },
          },
          svgIcon('download', { size: 13 }),
          el('span', null, '下载原件'),
        ),
      ];
      if (asset.role === 'sku') {
        archiveItems.push(
          el(
            'button',
            {
              type: 'button',
              role: 'menuitem',
              className: 'dam-menu-item',
              disabled: saving,
              title: '移入「本地留档区（不上传）」（不参与平台打包也不上传）',
              onClick: (e) => {
                e?.stopPropagation?.();
                closeMenu();
                moveAssetToRole(asset.asset_id, 'backup');
              },
            },
            svgIcon('folder', { size: 13 }),
            el('span', null, '留档'),
          ),
        );
      }
      if (!isBackup) {
        archiveItems.push(
          el(
            'button',
            {
              type: 'button',
              role: 'menuitem',
              className: 'dam-menu-item',
              disabled: Boolean(backingUpAssetId) || saving,
              title: '复制一份备份到本地留档区（不上传），原素材留在当前位置不动',
              onClick: (e) => {
                e?.stopPropagation?.();
                closeMenu();
                void handleBackupAsset(asset);
              },
            },
            svgIcon('layers', { size: 13 }),
            el('span', null, '备份到留档区'),
          ),
        );
      }
      if (archiveItems.length > 0) {
        menuSections.push(el('div', { className: 'dam-menu-group' }, ...archiveItems));
      }

      if (asset.role === 'sku') {
        menuSections.push(
          el(
            'div',
            { className: 'dam-menu-group' },
            el(
              'button',
              {
                type: 'button',
                role: 'menuitem',
                className: 'dam-menu-item is-danger',
                disabled: saving,
                title: boundSkuForDisplay
                  ? `删除 SKU「${boundSkuForDisplay.spec}」（同步清理三平台，原图自动移入空间补充区保护）`
                  : '删除该 SKU 并将原图移入空间补充区',
                onClick: (e) => {
                  e?.stopPropagation?.();
                  closeMenu();
                  stageDeleteSku({ sku: boundSkuForDisplay, asset });
                },
              },
              svgIcon('ban', { size: 13 }),
              el('span', null, '删SKU'),
            ),
          ),
        );
      }

      if (menuSections.length === 0) return null;
      menuSections.forEach((sec, idx) => {
        if (idx > 0) menuEl.append(el('div', { className: 'dam-menu-sep', role: 'separator' }));
        menuEl.append(sec);
      });

      wrapEl = el('div', { className: 'dam-card-more-wrap' }, triggerBtn, menuEl);
      return wrapEl;
    };

    const moreControl = buildLowFreqMoreControl();

    const controlsEl = isOtherZoneCard
      ? el(
          'div',
          { className: 'dam-card-controls dam-zone-controls' },
          buildZoneMoveSelect(),
          el(
            'div',
            { className: 'dam-zone-row-actions' },
            el(
              'button',
              {
                type: 'button',
                className: 'dam-card-del-btn',
                title: isBackup ? '从本地留档区删除该素材（需确认）' : '从空间补充区删除该素材（需确认）',
                disabled: saving || uploading || Boolean(deleteModal?.deleting),
                onClick: () => openDeleteModal({ mode: 'single', role: asset.role, targets: [asset] }),
              },
              '删除',
            ),
            moreControl,
          ),
        )
      : el(
          'div',
          { className: 'dam-card-controls dam-core-controls' },
          el('div', { className: 'dam-card-action-group' }, ...moveButtons),
          moreControl,
        );

    const canFreeRename = isFreeNameRole(asset.role);
    const isEditingName = canFreeRename && editingAssetId === asset.asset_id;
    const renderFilenameNode = () => {
      if (!canFreeRename) {
        return el('div', { className: 'dam-filename dash-mono', title: asset.filename }, asset.filename);
      }
      const itemLabel = getFreeNameLabel(asset.role);
      if (isEditingName) {
        const { ext } = splitFilenameExt(asset.filename);
        const inputEl = el('input', {
          type: 'text',
          className: 'dash-input dam-rename-input',
          value: editingAssetStem,
          'aria-label': `编辑${itemLabel}名称`,
          placeholder: '输入名称',
          disabled: renamingAsset,
          onInput: (e) => {
            editingAssetStem = e.target.value;
          },
          onKeydown: (e) => {
            if (e.key === 'Enter') {
              if (isImeComposing(e)) return;
              e.preventDefault();
              void commitAssetRename(asset);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation?.();
              cancelAssetRename(asset.role);
            }
          },
        });
        setTimeout(() => {
          inputEl.focus?.();
          inputEl.select?.();
        }, 0);
        return el(
          'div',
          { className: 'dam-rename-row' },
          inputEl,
          ext ? el('span', { className: 'dam-rename-ext dash-mono' }, ext) : null,
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-primary dash-btn-sm dam-rename-action',
              'aria-label': '确认重命名',
              title: '保存名称',
              disabled: renamingAsset,
              onClick: () => void commitAssetRename(asset),
            },
            '✓',
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm dam-rename-action',
              'aria-label': '取消重命名',
              title: '取消',
              disabled: renamingAsset,
              onClick: () => cancelAssetRename(asset.role),
            },
            '✕',
          ),
        );
      }
      return el(
        'div',
        { className: 'dam-filename-row' },
        el(
          'span',
          {
            className: 'dam-filename dash-mono is-editable',
            title: `${asset.filename}（点击编辑名称）`,
            onClick: () => startAssetRename(asset),
          },
          asset.filename,
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dam-rename-btn',
            title: `重命名${itemLabel}`,
            'aria-label': `重命名 ${asset.filename}`,
            disabled: saving || renamingAsset,
            onClick: () => startAssetRename(asset),
          },
          '✎',
        ),
      );
    };

    const renderVideoComplianceRow = () => {
      if (!isVideo) return null;
      const comp = asset.video_compliance || null;
      let statusClass = 'is-neutral';
      let statusText = '点击适配拼多多视频位';
      let statusTitle = '支持一键生成商品视频（1:1/3:4/16:9 ≤60s）与商品讲解视频（9:16 10s~5分）';
      if (comp && comp.probed) {
        if (asset.role === 'video') {
          if (comp.pdd_main?.ok) {
            statusClass = 'is-ok';
            statusText = '商品视频 ✓';
            statusTitle = '已符合拼多多商品视频规范（≤60s · 1:1/16:9/3:4）';
          } else {
            statusClass = 'is-warn';
            statusText = `⚠ ${comp.pdd_main?.issues?.[0] || '规格不符'}`;
            statusTitle = `不符合拼多多商品视频规范（${(comp.pdd_main?.issues || []).join('；')}），上传后拼多多空间可能搜不到`;
          }
        } else if (asset.role === 'video_explain') {
          if (comp.pdd_explain?.ok) {
            statusClass = 'is-ok';
            statusText = '讲解视频 9:16 ✓';
            statusTitle = '已符合拼多多商品讲解视频规范（9:16 · 10秒~5分钟）';
          } else {
            statusClass = 'is-warn';
            statusText = `⚠ ${comp.pdd_explain?.issues?.[0] || '需 9:16'}`;
            statusTitle = `不符合拼多多商品讲解视频规范（${(comp.pdd_explain?.issues || []).join('；')}），上传后拼多多空间可能搜不到`;
          }
        } else {
          const okSlots = [];
          if (comp.pdd_main?.ok) okSlots.push('商品视频✓');
          if (comp.pdd_explain?.ok) okSlots.push('讲解✓');
          if (okSlots.length > 0) {
            statusClass = 'is-ok';
            statusText = okSlots.join(' ');
          } else {
            statusClass = 'is-warn';
            statusText = '⚠ 需适配模板';
          }
        }
      }
      return el(
        'div',
        { className: 'dam-video-adapt-row' },
        el('span', { className: `dam-video-status ${statusClass}`, title: statusTitle }, statusText),
        typeof onAdaptVideo === 'function'
          ? el(
              'button',
              {
                type: 'button',
                className: 'dam-card-btn is-accent dam-video-adapt-btn',
                'data-dam-adapt-video': asset.asset_id,
                disabled: saving || uploading,
                title: '打开单视频模板适配工作台（一源多出：商品视频 + 商品讲解视频 9:16）',
                onClick: () => handleOpenVideoAdapt(asset),
              },
              '适配模板',
            )
          : null,
      );
    };

    const cardEl = el(
      'div',
      {
        className: `dam-card ${isBackup ? 'is-backup' : ''} ${isSupplement ? 'is-supplement' : ''} ${isSelected ? 'is-selected' : ''}`,
        draggable: !isEditingName,
        'data-asset-id': asset.asset_id,
      },
      previewNode,
      el(
        'div',
        { className: 'dam-card-body' },
        el(
          'div',
          { className: 'dam-card-top' },
          el(
            'div',
            { className: 'dam-card-top-left' },
            el(
              'span',
              {
                className: 'dam-drag-handle',
                title: '按住拖动可调整同区域位置，或拖入补充区/留档区',
                'aria-label': '拖动排序',
              },
              '⋮⋮',
            ),
            el(
              'span',
              {
                className: `dash-tag dam-role-pill is-${asset.role}`,
                title: `${ROLE_NAMES[asset.role] || asset.role} #${asset.ordinal}`,
              },
              `${shortRoleLabel} #${asset.ordinal}`,
            ),
          ),
          el('span', { className: 'dam-spec dash-mono' }, specLabel),
        ),
        renderFilenameNode(),
        renderVideoComplianceRow(),
        skuDisplaySpec
          ? el(
              'div',
              { className: 'dam-sku-spec-line', title: `关联规格：${skuDisplaySpec}` },
              `规格：${skuDisplaySpec}${boundSkuForDisplay?.merchant_code ? ` · ${boundSkuForDisplay.merchant_code}` : ''}`,
            )
          : null,
        controlsEl,
      ),
    );

    cardEl.addEventListener('dragstart', (e) => {
      const targetTag = String(e.target?.tagName || '').toUpperCase();
      if (isEditingName || ['INPUT', 'SELECT', 'TEXTAREA', 'OPTION', 'BUTTON'].includes(targetTag)) {
        e.preventDefault();
        return;
      }
      draggingId = asset.asset_id;
      cardEl.classList?.add?.('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        try {
          e.dataTransfer.setData('text/plain', asset.asset_id);
        } catch {
          // ignore
        }
      }
    });
    cardEl.addEventListener('dragover', (e) => {
      const srcId = draggingId;
      if (!srcId || srcId === asset.asset_id) return;
      const srcAsset = assets.find((a) => a.asset_id === srcId);
      if (!srcAsset) return;
      const sameRole = srcAsset.role === asset.role;
      const crossOtherZone =
        srcAsset.role === 'supplement' ||
        srcAsset.role === 'backup' ||
        asset.role === 'supplement' ||
        asset.role === 'backup';
      if (!sameRole && !crossOtherZone) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      cardEl.classList?.add?.('is-drag-over');
    });
    cardEl.addEventListener('dragleave', () => {
      cardEl.classList?.remove?.('is-drag-over');
    });
    cardEl.addEventListener('dragend', () => {
      cardEl.classList?.remove?.('is-dragging');
      cardEl.classList?.remove?.('is-drag-over');
      draggingId = null;
    });
    cardEl.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      cardEl.classList?.remove?.('is-drag-over');
      const fallbackId = e.dataTransfer?.getData?.('text/plain') || '';
      const srcId = draggingId || fallbackId;
      draggingId = null;
      if (srcId && srcId !== asset.asset_id) {
        swapByDrag(srcId, asset.asset_id);
      }
    });

    return cardEl;
  }

  function renderImagelessSkusBar(imagelessSkus, triggerQuickUpload) {
    if (!Array.isArray(imagelessSkus) || imagelessSkus.length === 0) return null;
    return el(
      'div',
      { className: 'dam-imageless-bar' },
      el(
        'div',
        { className: 'dam-imageless-head' },
        el(
          'div',
          { className: 'dam-imageless-title-group' },
          el('span', { className: 'dash-tag tag-warn' }, `无图 SKU (${imagelessSkus.length})`),
          el('span', { className: 'dash-muted' }, '以下规格当前暂无 SKU 图，可补传图片、停用或删除'),
        ),
        imagelessSkus.length > 1
          ? el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm dash-btn-danger-soft',
                disabled: saving || uploading,
                onClick: () => {
                  const confirmed =
                    typeof window !== 'undefined' && typeof window.confirm === 'function'
                      ? window.confirm(
                          `确认清理全部 ${imagelessSkus.length} 个无图 SKU？清理后将标记为待删除，点击「保存变更并同步文件名」后同步至三平台。`,
                        )
                      : true;
                  if (!confirmed) return;
                  stageDeleteSkus(imagelessSkus);
                },
              },
              `一键清理全部无图 SKU (${imagelessSkus.length})`,
            )
          : null,
      ),
      el(
        'div',
        { className: 'dam-imageless-list' },
        ...imagelessSkus.map((sku) =>
          el(
            'div',
            { className: 'dam-imageless-row' },
            el(
              'div',
              { className: 'dam-imageless-info' },
              el('span', { className: 'dam-imageless-spec', title: sku.spec }, sku.spec),
              sku.merchant_code
                ? el('span', { className: 'dash-muted dash-mono' }, sku.merchant_code)
                : null,
            ),
            el(
              'div',
              { className: 'dam-imageless-actions' },
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  disabled: uploading,
                  title: '从补充区/留档区选图或上传本地新图作为该 SKU 图片',
                  onClick: () => openSkuImageModal({ sku }),
                },
                '选图',
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  disabled: uploading,
                  onClick: () => triggerQuickUpload('sku', sku.spec),
                },
                '+ 上传 SKU 图',
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  disabled: saving,
                  title: '停用该 SKU（不同步至三平台，后续可在核心事实页恢复）',
                  onClick: () => disableSingleSku(sku),
                },
                '停用',
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm dash-btn-danger-soft',
                  disabled: saving,
                  onClick: () => stageDeleteSku({ sku }),
                },
                '删SKU',
              ),
            ),
          ),
        ),
      ),
    );
  }

  function renderAddSkuPanel() {
    if (!showAddSkuForm) return null;
    const imgInput = el('input', {
      type: 'file',
      accept: 'image/*',
      'aria-label': '上传新增 SKU 图片',
      className: 'dash-input dash-input-sm',
      onChange: (e) => {
        newSkuFile = e.target.files?.[0] || null;
      },
    });
    return el(
      'div',
      { className: 'dam-add-sku-panel' },
      el('input', {
        type: 'text',
        className: 'dash-input dash-input-sm',
        'aria-label': '新增 SKU 规格名称',
        placeholder: '新增 SKU 规格名称 *（如：升级款黑色）',
        value: newSkuSpec,
        onInput: (e) => {
          newSkuSpec = e.target.value;
        },
      }),
      el('input', {
        type: 'text',
        className: 'dash-input dash-input-sm dash-mono',
        'aria-label': '新增 SKU 商家编码',
        placeholder: '商家编码（选填，如 BCT0210-BK）',
        value: newSkuCode,
        onInput: (e) => {
          newSkuCode = e.target.value;
        },
      }),
      imgInput,
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-primary dash-btn-sm',
          disabled: addingSku,
          onClick: () => void handleConfirmAddSku(),
        },
        addingSku ? '新增中...' : '确认新增 SKU',
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-sm',
          disabled: addingSku,
          onClick: () => {
            showAddSkuForm = false;
            newSkuSpec = '';
            newSkuCode = '';
            newSkuFile = null;
            render();
          },
        },
        '取消',
      ),
    );
  }

  function renderSectionedView(triggerQuickUpload, triggerFolderUpload, onlyRole = null) {
    const grouped = new Map(SECTION_SPECS.map((s) => [s.key, []]));
    for (const a of assets) {
      if (!grouped.has(a.role)) grouped.set(a.role, []);
      grouped.get(a.role).push(a);
    }

    const skuAssetsAll = grouped.get('sku') || [];
    const matchedSkuSpecs = new Set(
      skuAssetsAll.map((a) => String(findBoundSkuForAsset(a)?.spec || a.spec || '').trim().toLowerCase()).filter(Boolean),
    );
    const imagelessSkus = skus.filter(
      (s) => s.enabled !== false && s.spec && !matchedSkuSpecs.has(s.spec.toLowerCase()),
    );

    const targetSpecs = onlyRole ? SECTION_SPECS.filter((s) => s.key === onlyRole) : SECTION_SPECS;

    return el(
      'div',
      { className: 'dam-sections' },
      ...targetSpecs.map((spec) => {
        const items = grouped.get(spec.key) || [];
        if (spec.hideWhenEmpty && items.length === 0) {
          return null;
        }
        const isSkuSection = spec.key === 'sku';
        const isSupplementSection = spec.key === 'supplement';
        const isBackupSection = spec.key === 'backup';
        const isOtherZoneSection = isSupplementSection || isBackupSection;
        const allowExternalDrop = !isSkuSection;
        const sectionClass = isBackupSection
          ? 'dam-section dam-section-backup'
          : isSupplementSection
            ? 'dam-section dam-section-supplement'
            : 'dam-section';
        const skuCountLabel = isSkuSection
          ? `${items.length} 图 / ${skus.filter((s) => s.enabled !== false).length} SKU`
          : `${items.length} 项`;
        return el(
          'section',
          {
            className: sectionClass,
            'data-dam-section': spec.key,
            onDragover: (e) => {
              if (!draggingId) {
                if (allowExternalDrop && !uploading && hasExternalFiles(e.dataTransfer)) {
                  e.preventDefault();
                  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
                  e.currentTarget?.classList?.add?.('is-file-drop-over');
                }
                return;
              }
              const dragged = assets.find((a) => a.asset_id === draggingId);
              if (!dragged || dragged.role === spec.key) return;
              const fromOtherZone = dragged.role === 'supplement' || dragged.role === 'backup';
              if (isOtherZoneSection || fromOtherZone) {
                e.preventDefault();
              }
            },
            onDragleave: (e) => {
              if (!draggingId && (!e.relatedTarget || !e.currentTarget?.contains?.(e.relatedTarget))) {
                e.currentTarget?.classList?.remove?.('is-file-drop-over');
              }
            },
            onDrop: (e) => {
              e.currentTarget?.classList?.remove?.('is-file-drop-over');
              if (!draggingId) {
                if (allowExternalDrop && !uploading && hasExternalFiles(e.dataTransfer)) {
                  e.preventDefault();
                  void collectDroppedFiles(e.dataTransfer).then((dropped) =>
                    handleFileUpload(dropped, spec.key, '', '', { notifyWhenEmpty: true }),
                  );
                }
                return;
              }
              const dragged = assets.find((a) => a.asset_id === draggingId);
              if (!dragged || dragged.role === spec.key) return;
              const fromOtherZone = dragged.role === 'supplement' || dragged.role === 'backup';
              if (isOtherZoneSection || fromOtherZone) {
                e.preventDefault();
                moveAssetToRole(draggingId, spec.key);
                draggingId = null;
              }
            },
          },
          el(
            'div',
            { className: 'dam-section-header' },
            el(
              'div',
              { className: 'dam-section-title-group' },
              isSupplementSection || isBackupSection
                ? el('span', {
                    className: `dam-section-dot ${isBackupSection ? 'is-backup' : 'is-supplement'}`,
                    'aria-hidden': 'true',
                  })
                : null,
              el('h3', { className: 'dam-section-title' }, spec.label),
              el('span', { className: 'dash-tag dash-mono' }, skuCountLabel),
              el('span', { className: 'dash-muted dam-section-hint' }, spec.hint),
            ),
            (() => {
              const allZoneSelected =
                items.length > 0 && items.every((a) => selectedIds.has(a.asset_id));
              const selectedZoneCount = items.reduce(
                (acc, a) => acc + (selectedIds.has(a.asset_id) ? 1 : 0),
                0,
              );
              const selectZoneBtn =
                items.length > 0
                  ? el(
                      'button',
                      {
                        type: 'button',
                        className: `dash-btn dash-btn-sm dam-select-zone-btn ${allZoneSelected ? 'is-active' : ''}`,
                        'data-dam-select-zone': spec.key,
                        disabled: uploading,
                        title: allZoneSelected
                          ? `取消选中「${spec.label}」全部 ${items.length} 项`
                          : `全选「${spec.label}」全部 ${items.length} 项以批量迁移或删除`,
                        onClick: () => toggleSelectZone(spec.key),
                      },
                      allZoneSelected
                        ? `取消全选 (${items.length})`
                        : selectedZoneCount > 0
                          ? `全选本区 (${selectedZoneCount}/${items.length})`
                          : '全选',
                    )
                  : null;

              if (isSkuSection) {
                return el(
                  'div',
                  { className: 'dam-section-actions' },
                  selectZoneBtn,
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'dash-btn dash-btn-sm',
                      disabled: addingSku || uploading,
                      onClick: () => {
                        showAddSkuForm = !showAddSkuForm;
                        render();
                      },
                    },
                    showAddSkuForm ? '收起新增 SKU' : '+ 新增 SKU',
                  ),
                );
              }
              if (spec.allowQuickUpload) {
                return el(
                  'div',
                  { className: 'dam-section-actions' },
                  selectZoneBtn,
                  items.length > 0
                    ? el(
                        'button',
                        {
                          type: 'button',
                          className: 'dash-btn dash-btn-sm dash-btn-danger-soft',
                          disabled: saving || uploading || Boolean(deleteModal?.deleting),
                          title: `清空「${spec.label}」全部 ${items.length} 项素材（需确认）`,
                          onClick: () =>
                            openDeleteModal({ mode: 'zone', role: spec.key, targets: items }),
                        },
                        isBackupSection ? '清空留档区' : '清空补充区',
                      )
                    : null,
                  buildUploadSplitButton({
                    targetKey: spec.key,
                    label: isBackupSection ? '+ 上传到留档区' : '+ 上传到补充区',
                    fileTitle: `点击选择图片、视频或 ZIP 压缩包导入到${spec.label}（ZIP 自动解压，不保留文件夹）；点击右侧箭头可上传文件夹`,
                    folderTitle: `选择本地文件夹导入到${spec.label}（自动展开子目录与 ZIP 包，不保留文件夹）`,
                    small: true,
                    disabled: uploading,
                    onSelectFiles: () => triggerQuickUpload(spec.key),
                    onSelectFolder: () => triggerFolderUpload(spec.key),
                  }),
                );
              }
              return selectZoneBtn ? el('div', { className: 'dam-section-actions' }, selectZoneBtn) : null;
            })(),
          ),
          isSkuSection ? renderAddSkuPanel() : null,
          isSkuSection && pendingDeletedSkus.length > 0
            ? el(
                'div',
                { className: 'dash-notice warn dam-pending-del-bar' },
                el(
                  'span',
                  null,
                  `待删除 SKU（${pendingDeletedSkus.length} 个）：${pendingDeletedSkus.map((d) => d.sku?.spec || d.oldSpec).join('、')} · 需保存后同步三平台`,
                ),
                el(
                  'div',
                  { style: { display: 'inline-flex', gap: '6px', flexShrink: '0' } },
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'dash-btn dash-btn-primary dash-btn-sm',
                      disabled: saving,
                      onClick: () => void handleSave(),
                    },
                    saving ? '同步中...' : '立即保存并同步三平台',
                  ),
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'dash-btn dash-btn-sm',
                      disabled: saving,
                      onClick: () => undoDeletePendingSkus(),
                    },
                    '撤销删除',
                  ),
                ),
              )
            : null,
          items.length === 0 && (!isSkuSection || imagelessSkus.length === 0)
            ? el(
                'div',
                { className: 'dam-section-empty' },
                isBackupSection
                  ? '暂无本地留档素材（支持图片、视频、文件夹与 ZIP 自动解压，不保留文件夹）。仅留本地不上传，可拖入此区或点右侧按钮导入。'
                  : isSupplementSection
                    ? '暂无空间补充素材（支持图片、视频、文件夹与 ZIP 自动解压，不保留文件夹）。从上方弃用的素材会默认落入此区并随资料包上传，也可直接拖入此区导入。'
                    : isSkuSection
                      ? '当前暂无 SKU。可点击右上角「+ 新增 SKU」创建规格并同步至三平台。'
                      : `当前「${spec.label}」暂无素材。`,
              )
            : null,
          items.length > 0
            ? el('div', { className: 'dam-grid' }, ...items.map((item) => renderAssetCard(item, items)))
            : null,
          isSkuSection ? renderImagelessSkusBar(imagelessSkus, triggerQuickUpload) : null,
        );
      }),
    );
  }

  function renderDeleteAssetModal() {
    const modal = deleteModal;
    if (!modal) return null;
    const roleLabel = modal.role === 'mixed' ? '空间补充区 / 本地留档区' : ROLE_NAMES[modal.role] || modal.role;
    const isZone = modal.mode === 'zone';
    const isBatch = modal.mode === 'batch';
    const isMulti = isZone || isBatch;
    const single = modal.targets[0];
    const previewNames = modal.targets.slice(0, 3).map((a) => a.filename).join('、');
    const unsavedCoreCount = modal.targets.filter(
      (a) => a.persisted_role !== 'supplement' && a.persisted_role !== 'backup',
    ).length;
    const hasSupplementTarget = modal.targets.some((a) => a.role === 'supplement');

    const modalTitle = isZone
      ? `确认清空「${roleLabel}」？`
      : isBatch
        ? `确认批量删除已选 ${modal.targets.length} 项素材？`
        : '确认删除该素材？';

    return el(
      'div',
      {
        className: 'dash-modal-backdrop',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': modalTitle,
        onClick: (e) => {
          if (e.target === e.currentTarget) closeDeleteModal();
        },
      },
      el(
        'div',
        { className: 'dash-modal-card' },
        el(
          'div',
          {
            className: 'dash-modal-header',
            style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' },
          },
          el('h2', { className: 'dash-modal-title', style: { margin: '0' } }, modalTitle),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-modal-close-btn',
              'aria-label': '关闭弹窗',
              disabled: Boolean(modal.deleting),
              onClick: closeDeleteModal,
            },
            '×',
          ),
        ),
        el(
          'div',
          { className: 'dash-modal-summary' },
          isMulti
            ? el('div', { style: { fontWeight: '600' } }, `共 ${modal.targets.length} 项素材（${roleLabel}）`)
            : el('div', { className: 'dash-mono', style: { fontWeight: '600', wordBreak: 'break-all' } }, single?.filename || ''),
          el(
            'div',
            { className: 'dash-muted', style: { marginTop: '4px' } },
            isMulti
              ? `${previewNames}${modal.targets.length > 3 ? ` 等 ${modal.targets.length} 项` : ''}`
              : `${roleLabel} · ${getSpecLabel(single)}`,
          ),
        ),
        el(
          'p',
          { className: 'dash-muted', style: { margin: '0', lineHeight: '1.5' } },
          hasSupplementTarget
            ? '「空间补充区（上传）」的素材会随资料包上传；删除后其余素材名称保持不变，并提示三平台重新生成资料包。'
            : '「本地留档区（不上传）」仅留存本地，删除后不影响三平台已生成的资料包。',
        ),
        unsavedCoreCount > 0
          ? el(
              'div',
              { className: 'dash-notice warn' },
              `注意：其中 ${unsavedCoreCount} 项刚从核心发布区移入本区尚未保存，确认删除将同步移出核心区并永久移除。`,
            )
          : null,
        el(
          'label',
          { className: 'dash-modal-check' },
          el('input', {
            type: 'checkbox',
            checked: Boolean(modal.deleteFile),
            disabled: Boolean(modal.deleting),
            onChange: (e) => {
              modal.deleteFile = Boolean(e.target.checked);
            },
          }),
          el(
            'span',
            null,
            '同时删除本地磁盘文件（不可恢复；仅当无其他商品或素材引用该文件时物理删除，取消勾选则保留磁盘原件）',
          ),
        ),
        modal.error ? el('div', { className: 'dash-notice err' }, modal.error) : null,
        el(
          'div',
          { className: 'dash-modal-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn',
              disabled: Boolean(modal.deleting),
              onClick: closeDeleteModal,
            },
            '取消',
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-danger',
              disabled: Boolean(modal.deleting),
              onClick: () => void handleConfirmDelete(),
            },
            modal.deleting ? '删除中...' : '确认删除',
          ),
        ),
      ),
    );
  }

  function renderReplaceSkuImageModal(triggerQuickUpload) {
    const modal = skuImageModal;
    if (!modal) return null;
    const isReplace = Boolean(modal.currentAssetId);
    const candidates = assets.filter(
      (a) => (a.role === 'supplement' || a.role === 'backup') && !isVideoAsset(a),
    );

    return el(
      'div',
      {
        className: 'dash-modal-backdrop',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': isReplace ? '替换 SKU 图片' : '为 SKU 选择图片',
        onClick: (e) => {
          if (e.target === e.currentTarget) closeSkuImageModal();
        },
      },
      el(
        'div',
        { className: 'dash-modal-card dam-sku-pick-modal' },
        el(
          'div',
          { className: 'dam-sku-pick-head' },
          el(
            'div',
            null,
            el('h2', { className: 'dash-modal-title' }, isReplace ? '替换 SKU 图片' : '为 SKU 配图'),
            el(
              'div',
              { className: 'dash-muted', style: { marginTop: '2px' } },
              `目标规格：${modal.skuSpec}${isReplace ? '（替换后旧图自动移入空间补充区保留）' : ''}`,
            ),
          ),
          el(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-primary dash-btn-sm',
                disabled: uploading,
                onClick: () => triggerQuickUpload('sku', modal.skuSpec, modal.currentAssetId || ''),
              },
              isReplace ? '+ 上传本地新图替换' : '+ 上传本地 SKU 图',
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'dash-modal-close-btn',
                'aria-label': '关闭弹窗',
                onClick: closeSkuImageModal,
              },
              '×',
            ),
          ),
        ),
        candidates.length === 0
          ? el(
              'div',
              { className: 'dash-empty', style: { padding: '18px' } },
              '空间补充区与本地留档区暂无可选图片，可直接点击右上角上传本地新图。',
            )
          : el(
              'div',
              { className: 'dam-sku-pick-grid' },
              ...candidates.map((cand) => {
                const resolvedUrl = cand.preview_url || getCachedLocalMediaUrl(cand.sha256);
                const thumbImg =
                  resolvedUrl || cand.sha256
                    ? el('img', {
                        ...(resolvedUrl ? { src: resolvedUrl } : {}),
                        alt: cand.filename,
                        loading: 'lazy',
                      })
                    : el('span', { className: 'dash-muted' }, '图片');
                if (thumbImg.tagName === 'IMG') {
                  attachLocalMediaFallback(thumbImg, {
                    url: resolvedUrl,
                    sha256: cand.sha256,
                    loadLocalMediaUrl,
                  });
                }
                return el(
                  'button',
                  {
                    type: 'button',
                    className: 'dam-sku-pick-card',
                    title: `点击使用「${cand.filename}」${isReplace ? '替换当前 SKU 图' : '作为该 SKU 图'}`,
                    onClick: () => replaceSkuAssetWithExisting(modal, cand),
                  },
                  el('div', { className: 'dam-sku-pick-thumb' }, thumbImg),
                  el(
                    'div',
                    { className: 'dam-sku-pick-meta' },
                    el(
                      'span',
                      { className: `dash-tag ${cand.role === 'backup' ? 'tag-warn' : ''}` },
                      cand.role === 'backup' ? '留档区' : '补充区',
                    ),
                    el('span', { className: 'dam-sku-pick-name dash-mono', title: cand.filename }, cand.filename),
                  ),
                );
              }),
            ),
        el(
          'div',
          { className: 'dash-modal-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn',
              onClick: closeSkuImageModal,
            },
            '取消',
          ),
        ),
      ),
    );
  }

  function captureScrollAnchor(preferredRole = '') {
    if (typeof window === 'undefined') return null;
    const prevScrollX = Number(window.scrollX ?? window.pageXOffset ?? 0);
    const prevScrollY = Number(window.scrollY ?? window.pageYOffset ?? 0);
    const prevHeight =
      typeof root.getBoundingClientRect === 'function' ? root.getBoundingClientRect().height : 0;

    let anchorKey = '';
    let anchorBeforeTop = null;
    if (typeof root.querySelector === 'function') {
      let anchorEl = preferredRole
        ? root.querySelector(`[data-dam-section="${preferredRole}"]`)
        : null;
      if (!anchorEl && typeof root.querySelectorAll === 'function') {
        const viewH = Number(window.innerHeight || 900);
        const sections = Array.from(root.querySelectorAll('[data-dam-section]'));
        anchorEl =
          sections.find((sec) => {
            if (typeof sec.getBoundingClientRect !== 'function') return false;
            const r = sec.getBoundingClientRect();
            return r.bottom > 0 && r.top < viewH;
          }) || null;
      }
      if (anchorEl && typeof anchorEl.getBoundingClientRect === 'function') {
        anchorKey = String(anchorEl.getAttribute?.('data-dam-section') || preferredRole || '');
        anchorBeforeTop = anchorEl.getBoundingClientRect().top;
      }
    }
    return { prevScrollX, prevScrollY, prevHeight, anchorKey, anchorBeforeTop };
  }

  function restoreScrollAnchor(snap) {
    if (!snap || typeof window === 'undefined' || typeof window.scrollTo !== 'function') return;
    const currentScrollY = Number(window.scrollY ?? window.pageYOffset ?? snap.prevScrollY);
    let targetY = snap.prevScrollY;
    if (snap.anchorKey && snap.anchorBeforeTop !== null && typeof root.querySelector === 'function') {
      const nextAnchor = root.querySelector(`[data-dam-section="${snap.anchorKey}"]`);
      if (nextAnchor && typeof nextAnchor.getBoundingClientRect === 'function') {
        const afterTop = nextAnchor.getBoundingClientRect().top;
        targetY = Math.max(0, currentScrollY + (afterTop - snap.anchorBeforeTop));
      }
    }
    window.scrollTo(snap.prevScrollX, targetY);
  }

  function renderBatchActionBar(visibleAssets) {
    const selectedAssets = assets.filter((a) => selectedIds.has(a.asset_id));
    if (selectedAssets.length === 0) return null;

    const hasImage = selectedAssets.some((a) => !isVideoAsset(a));
    const hasVideo = selectedAssets.some((a) => isVideoAsset(a));
    const hasSkuOrigin = selectedAssets.some((a) => a.role === 'sku' || a.origin_role === 'sku');
    const allInRole = (roleKey) => selectedAssets.every((a) => a.role === roleKey);

    const moveOptions = [el('option', { value: '', selected: true }, '批量移至...')];
    if (!allInRole('supplement')) {
      moveOptions.push(el('option', { value: 'supplement' }, '→ 空间补充区（上传）'));
    }
    if (!allInRole('backup')) {
      moveOptions.push(el('option', { value: 'backup' }, '→ 本地留档区（不上传）'));
    }
    if (hasImage && !hasVideo) {
      if (!allInRole('main')) moveOptions.push(el('option', { value: 'main' }, '→ 1:1 主图'));
      if (!allInRole('main_3x4')) moveOptions.push(el('option', { value: 'main_3x4' }, '→ 3:4 主图'));
      if (!hasSkuOrigin && !allInRole('detail')) {
        moveOptions.push(el('option', { value: 'detail' }, '→ 详情图'));
      }
    } else if (hasVideo && !hasImage) {
      if (!allInRole('video')) moveOptions.push(el('option', { value: 'video' }, '→ 主图视频（商品视频）'));
      if (!allInRole('video_explain')) moveOptions.push(el('option', { value: 'video_explain' }, '→ 商品讲解视频（PDD 9:16）'));
    }

    const deletableTargets = selectedAssets.filter(
      (a) => a.role === 'supplement' || a.role === 'backup',
    );
    const protectedCount = selectedAssets.length - deletableTargets.length;
    const allVisibleSelected =
      visibleAssets.length > 0 && visibleAssets.every((a) => selectedIds.has(a.asset_id));

    return el(
      'div',
      { className: 'dam-batch-bar', role: 'region', 'aria-label': '批量操作栏' },
      el(
        'div',
        { className: 'dam-batch-left' },
        el('span', { className: 'dam-batch-count' }, `已选 ${selectedAssets.length} 项`),
        visibleAssets.length > 0
          ? el(
              'button',
              {
                type: 'button',
                className: 'dam-batch-ghost-btn',
                onClick: () => {
                  if (allVisibleSelected) {
                    clearSelection();
                  } else {
                    for (const a of visibleAssets) selectedIds.add(a.asset_id);
                    lastSelectedId = visibleAssets[visibleAssets.length - 1].asset_id;
                    render();
                  }
                },
              },
              allVisibleSelected ? '取消全选' : `全选全部 (${visibleAssets.length})`,
            )
          : null,
        el(
          'button',
          {
            type: 'button',
            className: 'dam-batch-ghost-btn',
            onClick: () => clearSelection(),
          },
          '清空已选',
        ),
      ),
      el(
        'div',
        { className: 'dam-batch-right' },
        (() => {
          const batchDownloadLabel = el('span', null, `批量下载 (${selectedAssets.length})`);
          const batchDownloadBtn = el(
            'button',
            {
              type: 'button',
              className: 'dam-batch-download-btn',
              'data-dam-batch-download': 'true',
              disabled: batchDownloading || uploading,
              title:
                selectedAssets.length === 1
                  ? '直接下载已选原件'
                  : `将已选 ${selectedAssets.length} 项图片/视频打包为 ZIP 一键下载（保持原始画质）`,
              onClick: () => void handleBatchDownload(selectedAssets, batchDownloadBtn, batchDownloadLabel),
            },
            svgIcon('download', { size: 13 }),
            batchDownloadLabel,
          );
          return batchDownloadBtn;
        })(),
        el(
          'select',
          {
            className: 'dash-select dam-batch-move-select',
            'data-dam-batch-move': 'true',
            'aria-label': '批量迁移已选素材',
            disabled: saving || uploading,
            onChange: (e) => {
              const nextRole = String(e.target.value || '').trim();
              e.target.value = '';
              if (!nextRole) return;
              moveSelectedAssetsToRole(nextRole);
            },
          },
          ...moveOptions,
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm dash-btn-danger dam-batch-del-btn',
            'data-dam-batch-delete': 'true',
            disabled:
              deletableTargets.length === 0 || saving || uploading || Boolean(deleteModal?.deleting),
            title:
              deletableTargets.length === 0
                ? '核心发布区原件受保护不可直接删除，请先批量移至补充区或留档区'
                : protectedCount > 0
                  ? `删除其中 ${deletableTargets.length} 项（其余 ${protectedCount} 项为核心区原件受保护不参与删除）`
                  : `批量删除已选 ${deletableTargets.length} 项素材（需确认）`,
            onClick: () => openDeleteModal({ mode: 'batch', targets: deletableTargets }),
          },
          protectedCount > 0 && deletableTargets.length > 0
            ? `批量删除可删项 (${deletableTargets.length})`
            : deletableTargets.length > 0
              ? `批量删除 (${deletableTargets.length})`
              : '批量删除',
        ),
      ),
    );
  }

  function render({ anchorRole = '', preserveScroll = true } = {}) {
    dismissOpenCardMoreMenu();
    const scrollSnap = preserveScroll ? captureScrollAnchor(anchorRole) : null;
    if (scrollSnap && scrollSnap.prevHeight > 0 && root.style) {
      root.style.minHeight = `${Math.ceil(scrollSnap.prevHeight)}px`;
    }

    const existingIdSet = new Set(assets.map((a) => a.asset_id));
    for (const id of Array.from(selectedIds)) {
      if (!existingIdSet.has(id)) selectedIds.delete(id);
    }
    for (const id of Array.from(videoNodeCache.keys())) {
      if (!existingIdSet.has(id)) videoNodeCache.delete(id);
    }
    if (lastSelectedId && !existingIdSet.has(lastSelectedId)) {
      lastSelectedId = null;
    }
    liveToolbarUploadBtn = null;
    liveUploadBusyButtons = [];
    root.className = selectedIds.size > 0 ? 'dam-gallery has-selection' : 'dam-gallery';

    const roleCounts = assets.reduce((acc, a) => {
      acc[a.role] = (acc[a.role] || 0) + 1;
      return acc;
    }, {});

    const activeTabSpec = ROLE_TABS.find((t) => t.key === activeRole);
    if (activeTabSpec?.hideWhenEmpty && !(roleCounts[activeRole] > 0)) {
      activeRole = 'all';
    }

    const visibleAssets =
      activeRole === 'all' ? assets : assets.filter((a) => a.role === activeRole);

    let pendingUploadRole = uploadRole;
    let pendingUploadSkuSpec = '';
    let pendingReplaceAssetId = '';
    const fileInput = el('input', {
      type: 'file',
      multiple: true,
      accept: MEDIA_FILE_ACCEPT,
      style: { display: 'none' },
      onChange: (e) => {
        void handleFileUpload(
          e.target.files,
          pendingUploadRole,
          pendingUploadSkuSpec,
          pendingReplaceAssetId,
        );
        e.target.value = '';
      },
    });
    const folderInput = el('input', {
      type: 'file',
      multiple: true,
      webkitdirectory: '',
      directory: '',
      style: { display: 'none' },
      onChange: (e) => {
        void handleFileUpload(e.target.files, pendingUploadRole, '', '');
        e.target.value = '';
      },
    });

    const triggerQuickUpload = (targetRole, targetSkuSpec = '', replaceAssetId = '') => {
      pendingUploadRole = targetRole;
      pendingUploadSkuSpec = targetSkuSpec || '';
      pendingReplaceAssetId = replaceAssetId || '';
      const isSingleSkuPick = Boolean(targetSkuSpec || replaceAssetId);
      fileInput.accept = isSingleSkuPick ? 'image/*' : MEDIA_FILE_ACCEPT;
      fileInput.multiple = !replaceAssetId;
      fileInput.click();
    };
    const triggerFolderUpload = (targetRole) => {
      pendingUploadRole = targetRole;
      pendingUploadSkuSpec = '';
      pendingReplaceAssetId = '';
      folderInput.click();
    };

    const roleSelect = el(
      'select',
      {
        className: 'dash-select',
        'aria-label': '选择上传目标分区',
        value: uploadRole,
        onChange: (e) => {
          uploadRole = e.target.value;
        },
      },
      el('option', { value: 'backup', selected: uploadRole === 'backup' }, '归类：本地留档区（不上传）'),
      el('option', { value: 'supplement', selected: uploadRole === 'supplement' }, '归类：空间补充区（上传）'),
      el('option', { value: 'main', selected: uploadRole === 'main' }, '归类：1:1 主图'),
      el('option', { value: 'main_3x4', selected: uploadRole === 'main_3x4' }, '归类：3:4 主图'),
      el('option', { value: 'sku', selected: uploadRole === 'sku' }, '归类：SKU 图'),
      el('option', { value: 'detail', selected: uploadRole === 'detail' }, '归类：详情图'),
      el('option', { value: 'video', selected: uploadRole === 'video' }, '归类：主图视频（商品视频）'),
      el('option', { value: 'video_explain', selected: uploadRole === 'video_explain' }, '归类：商品讲解视频（PDD 9:16）'),
    );
    roleSelect.value = uploadRole;

    const nextNodes = [
      el(
        'div',
        { className: 'dam-guard-banner' },
        el('span', null, '核心发布区原件受保护；分区调整或排序后点击底部「保存变更并同步文件名」生效。'),
        el(
          'details',
          { className: 'dam-guard-details' },
          el('summary', null, '查看分区与同步规则'),
          el(
            'ul',
            { className: 'dam-guard-rules' },
            el('li', null, '「空间补充区（上传）」：支持图片与视频，随平台资料包上传（不自动占主图/SKU/详情槽位），支持自由命名（自动防重名）与删除。'),
            el('li', null, '「本地留档区（不上传）」：支持图片与视频，仅保存在本地资料库，永不打包也不上传，支持自由命名（自动防重名）与删除。'),
            el('li', null, '安全隔离：SKU 图禁止移入详情图；视频仅支持主图视频、空间补充区与本地留档区。'),
          ),
        ),
      ),
      el(
        'div',
        { className: 'dam-toolbar' },
        el(
          'div',
          { className: 'dam-role-tabs' },
          ...ROLE_TABS.map((t) => {
            const cnt = t.key === 'all' ? assets.length : roleCounts[t.key] || 0;
            if (t.hideWhenEmpty && cnt === 0) return null;
            return el(
              'button',
              {
                type: 'button',
                className: `dash-pill-btn ${activeRole === t.key ? 'is-active' : ''}`,
                onClick: () => {
                  activeRole = t.key;
                  if (t.key !== 'all') {
                    uploadRole = t.key;
                  }
                  render({ preserveScroll: false });
                },
              },
              `${t.label} (${cnt})`,
            );
          }),
        ),
        el(
          'div',
          { className: 'dam-toolbar-right' },
          roleSelect,
          fileInput,
          folderInput,
          buildUploadSplitButton({
            targetKey: 'toolbar',
            label: uploading ? (uploadProgressText || '导入中...') : '+ 本地上传',
            fileTitle: '点击选择本地图片、视频或 ZIP 压缩包（ZIP 自动解压并扁平导入，不保留文件夹）；点击右侧箭头可上传文件夹',
            folderTitle: '选择本地文件夹，自动展开子目录与 ZIP 包，仅平级导入内部素材（不保留文件夹）',
            small: false,
            disabled: uploading,
            onSelectFiles: () => triggerQuickUpload(uploadRole),
            onSelectFolder: () => triggerFolderUpload(uploadRole),
          }),
        ),
      ),
      (() => {
        syncNoticeSlotInPlace();
        return liveNoticeSlot;
      })(),
      activeRole === 'all'
        ? renderSectionedView(triggerQuickUpload, triggerFolderUpload)
        : renderSectionedView(triggerQuickUpload, triggerFolderUpload, activeRole),
      // 底部悬浮停靠栏：上方为多选批量操作浮条，下方为保存同步条
      el(
        'div',
        { className: 'dam-bottom-dock' },
        renderBatchActionBar(visibleAssets),
        el(
          'div',
          { className: `dam-sticky-save-bar ${hasUnsavedChanges ? 'is-dirty' : ''}` },
          el(
            'span',
            { className: `dash-save-hint ${hasUnsavedChanges ? 'is-dirty' : ''}` },
            hasUnsavedChanges
              ? '● 有未保存的素材分区 / 排序 / SKU 变更，请点击右侧按钮落盘并同步文件名'
              : '所有素材分区、排序与文件名均已同步',
          ),
          el(
            'button',
            {
              type: 'button',
              className: `dash-btn ${hasUnsavedChanges ? 'dash-btn-save-dirty' : ''}`,
              disabled: saving,
              onClick: () => void handleSave(),
            },
            saving ? '保存并同步中...' : '保存变更并同步文件名',
          ),
        ),
      ),
      renderDeleteAssetModal(),
      renderReplaceSkuImageModal(triggerQuickUpload),
    ].filter((n) => n !== null && n !== undefined);

    if (deleteModal || skuImageModal) {
      bindDamModalEsc();
    } else {
      unbindDamModalEsc();
    }

    // 使用 replaceChildren 原子替换 DOM，避免 clearNode 瞬时塌陷高度触发浏览器滚动回弹
    if (typeof root.replaceChildren === 'function') {
      root.replaceChildren(...nextNodes);
    } else {
      clearNode(root);
      appendChildren(root, ...nextNodes);
    }

    if (scrollSnap) {
      restoreScrollAnchor(scrollSnap);
      if (root.style) {
        root.style.minHeight = '';
      }
      restoreScrollAnchor(scrollSnap);
    }
  }

  render({ preserveScroll: false });
  return root;
}
