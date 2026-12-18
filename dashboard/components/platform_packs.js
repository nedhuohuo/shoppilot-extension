/**
 * 三平台资料包整理工作区（PDD → 淘宝/千牛 → 京东/京麦）
 *
 * 布局严格按上架操作流自上而下排列：
 * 1. 商品资料（必填资料 / 选填资料 分组）
 * 2. 主图、SKU 图与 SKU 资料（1:1 & 3:4 主图按原序预览 + SKU 图文与价格/库存/商家编码核对表）
 * 3. 详情图（按原序预览，严格与 SKU 图隔离）
 *
 * 原则：
 * - 显式手动触发「✨ AI 按规范预整理」与「手动整理并生成 [PDD/淘宝/京东] 资料包」，绝不自动生成；
 * - AI 提案按平台独立隔离，弹出 ai_diff_cards.js 显著对比卡片，仅在人工勾选确认后生效；
 * - 零 innerHTML。
 */

import { PLATFORM_URLS } from '../../shared/protocol.js';
import { appendChildren, clearNode, el, withScrollPreservation } from '../../shared/dom_primitives.js';
import { svgIcon } from '../../shared/icons.js';
import {
  TB_VIDEO_FOLDER_MAX_LEN,
  isVideoAssetItem,
  normalizeTbVideoFolder,
} from '../../content/publish/adapters/base_adapter.js';
import {
  filterSectionChanges,
  findChangeShortLabel,
  findPlatformPendingState,
  formatSyncBadge,
} from '../../shared/platform_sync_notice.js';
import { renderAiDiffCards } from './ai_diff_cards.js';
import { attachLocalMediaFallback, getCachedLocalMediaUrl, openMediaLightbox } from './media_lightbox.js';
import { downloadMediaAsset } from '../../shared/media_download.js';
import {
  DEFAULT_CATEGORY_PATHS,
  createCategoryTreeField,
  loadStoredCategoryPaths,
  saveStoredCategoryPaths,
} from './category_tree.js';
import {
  createBrandSelect,
  describeBrandPublishBehavior,
  findBrandById,
  renderBrandBadge,
} from './brand_select.js';
import {
  buildPublishJumpUrl,
  renderPublishShopBar,
  renderPublishShopManagerModal,
} from './publish_shop_bar.js';

const UPLOAD_ROLE_SET = new Set(['main', 'sku', 'detail', 'video', 'video_explain', 'supplement']);

/**
 * 提取资料包或商品核心库中的全部可上传素材列表（按 sha256 去重），用于统计单店铺已传 X/Y。
 */
function collectUploadableMaterials(packInner, product) {
  const media = packInner?.media && typeof packInner.media === 'object' ? packInner.media : null;
  const raw = media
    ? [
        ...(Array.isArray(media.main) ? media.main : []),
        ...(Array.isArray(media.sku) ? media.sku : []),
        ...(Array.isArray(media.detail) ? media.detail : []),
        ...(Array.isArray(media.video) ? media.video : []),
        ...(Array.isArray(media.video_explain) ? media.video_explain : []),
        ...(Array.isArray(media.supplement) ? media.supplement : []),
      ]
    : (Array.isArray(product?.assets) ? product.assets : []).filter(
        (a) => a && (a.disposition || 'use') === 'use' && UPLOAD_ROLE_SET.has(String(a.role || '')),
      );

  const seenShas = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const sha = String(item.sha256 || '').trim().toLowerCase();
    if (sha) {
      if (seenShas.has(sha)) continue;
      seenShas.add(sha);
    }
    out.push({ item, sha });
  }
  return out;
}

/**
 * 统计指定店铺当前映射覆盖的素材数量与总素材数。
 */
function summarizeShopMaterialCounts(packInner, product, mappings) {
  const materials = collectUploadableMaterials(packInner, product);
  const mappedShas = new Set();
  for (const m of Array.isArray(mappings) ? mappings : []) {
    const sha = String(m?.local_sha256 ?? m?.sha256 ?? '').trim().toLowerCase();
    if (sha) mappedShas.add(sha);
  }
  let uploaded = 0;
  for (const entry of materials) {
    if (entry.sha && mappedShas.has(entry.sha)) {
      uploaded += 1;
    }
  }
  return { uploaded, total: materials.length };
}

/**
 * 从 PUBLISH_SHOPS_LIST 响应提取指定平台的发布店铺、推广候选店铺与历史未归属数据汇总。
 */
function parsePlatformShopsResponse(resp, platform) {
  const allShops = Array.isArray(resp?.shops) ? resp.shops : [];
  const shops = allShops.filter((s) => s && (!s.platform || s.platform === platform));
  const allCandidates = Array.isArray(resp?.promo_candidates) ? resp.promo_candidates : [];
  const promoCandidates = allCandidates.filter((c) => c && (!c.platform || c.platform === platform));
  const rawLegacy = resp?.legacy_summary;
  const legacySummary =
    rawLegacy && typeof rawLegacy === 'object'
      ? (rawLegacy[platform] && typeof rawLegacy[platform] === 'object' ? rawLegacy[platform] : null)
      : null;
  return { shops, promoCandidates, legacySummary };
}

/**
 * 查找指定店铺在 PACK_LATEST 响应中的目录绑定记录。
 */
function findShopBindingRecord(latest, activeShopId, bindings) {
  if (!activeShopId) return null;
  if (
    latest?.active_shop_binding &&
    typeof latest.active_shop_binding === 'object' &&
    (!latest.active_shop_binding.shop_id || latest.active_shop_binding.shop_id === activeShopId)
  ) {
    return latest.active_shop_binding;
  }
  for (const b of Array.isArray(bindings) ? bindings : []) {
    if (b && String(b.shop_id || '') === activeShopId) return b;
  }
  return null;
}

/**
 * 查找指定店铺的独立同步状态（优先 active_shop_sync，其次 sync_status.shops 匹配项）。
 */
function findShopSyncRecord(syncStatus, activeShopId) {
  if (!syncStatus || typeof syncStatus !== 'object' || !activeShopId) return null;
  if (
    syncStatus.active_shop_sync &&
    typeof syncStatus.active_shop_sync === 'object' &&
    (!syncStatus.active_shop_sync.shop_id || syncStatus.active_shop_sync.shop_id === activeShopId)
  ) {
    return syncStatus.active_shop_sync;
  }
  if (Array.isArray(syncStatus.shops)) {
    return syncStatus.shops.find((s) => s && String(s.shop_id || '') === activeShopId) || null;
  }
  return null;
}

/**
 * 更新内存中的店铺目录绑定数组（同 shop_id 原地更新，不存在则追加）。
 */
function upsertLocalShopBinding(bindings, shopId, patch) {
  const list = Array.isArray(bindings) ? [...bindings] : [];
  const idx = list.findIndex((b) => b && String(b.shop_id || '') === shopId);
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...patch, shop_id: shopId };
    return list;
  }
  list.push({ shop_id: shopId, folder_name: '', video_folder_name: '', ...patch });
  return list;
}

/**
 * 统计淘宝图片空间与视频空间的分仓就绪数（单一前端口径，supplement 按 MIME/扩展名自动分仓）。
 */
function summarizeTbSpaceReadiness(packInner, product, mappings) {
  const media = packInner?.media && typeof packInner.media === 'object' ? packInner.media : null;
  const items = media
    ? [
        ...(Array.isArray(media.main) ? media.main.map((a) => ({ ...a, role: a?.role || 'main' })) : []),
        ...(Array.isArray(media.sku) ? media.sku.map((a) => ({ ...a, role: a?.role || 'sku' })) : []),
        ...(Array.isArray(media.detail) ? media.detail.map((a) => ({ ...a, role: a?.role || 'detail' })) : []),
        ...(Array.isArray(media.video) ? media.video.map((a) => ({ ...a, role: a?.role || 'video' })) : []),
        ...(Array.isArray(media.supplement) ? media.supplement.map((a) => ({ ...a, role: a?.role || 'supplement' })) : []),
      ]
    : (Array.isArray(product?.assets) ? product.assets : []).filter(
        (a) => a && (a.disposition || 'use') === 'use' && UPLOAD_ROLE_SET.has(String(a.role || '')),
      );

  // 结合资料包真实资产识别历史 media_scope='all' 的 20 字截断无后缀补充视频
  const packVideoShas = new Set(
    items
      .filter((item) => isVideoAssetItem(item))
      .map((item) => String(item?.sha256 || '').trim().toLowerCase())
      .filter(Boolean),
  );

  const imageShas = new Set();
  const videoShas = new Set();
  for (const m of Array.isArray(mappings) ? mappings : []) {
    const sha = String(m?.local_sha256 ?? m?.sha256 ?? '').trim().toLowerCase();
    if (!sha) continue;
    const scope = String(m?.media_scope ?? m?.mediaScope ?? '').trim().toLowerCase();
    if (scope === 'video') {
      videoShas.add(sha);
    } else if (scope === 'image') {
      imageShas.add(sha);
    } else if (packVideoShas.has(sha) || isVideoAssetItem({ role: m?.role, filename: m?.remote_name ?? m?.remoteName })) {
      videoShas.add(sha);
    } else {
      imageShas.add(sha);
    }
  }

  const image = { uploaded: 0, total: 0 };
  const video = { uploaded: 0, total: 0 };
  for (const item of items) {
    const sha = String(item?.sha256 || '').trim().toLowerCase();
    const isVid = isVideoAssetItem(item);
    const bucket = isVid ? video : image;
    bucket.total += 1;
    if (sha && (isVid ? videoShas.has(sha) : imageShas.has(sha))) {
      bucket.uploaded += 1;
    }
  }
  return { image, video };
}

const PLATFORM_ORDER = ['pdd', 'tb', 'jd'];
const MERCHANT_CODE_RE = /^[A-Za-z0-9._-]{2,64}$/;
const PDD_SKU_SPEC_MAX_LEN = 20;
const PDD_SKU_FORBIDDEN = '；;【】（），';
const PDD_SKU_FORBIDDEN_CHAR_RE = /[;；【】（），]/;

function pddSkuForbiddenHits(spec) {
  const text = String(spec || '');
  const hits = [];
  for (const ch of PDD_SKU_FORBIDDEN) {
    if (text.includes(ch)) hits.push(ch);
  }
  return hits;
}

function pddMoneyToCents(raw) {
  const text = String(raw ?? '').trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  const cents = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents) || cents <= 0) return null;
  return cents;
}

function pddCentsToMoney(cents) {
  const yuan = Math.trunc(cents / 100);
  const rem = Math.abs(cents % 100);
  return `${yuan}.${String(rem).padStart(2, '0')}`;
}

function pddMoneyPlusOne(raw) {
  const cents = pddMoneyToCents(raw);
  if (cents == null) return '';
  return pddCentsToMoney(cents + 100);
}

function pddReferencePricePreview(rows) {
  const centsList = [];
  for (const row of rows || []) {
    const explicit = String(row.single_price || '').trim();
    const single = explicit || pddMoneyPlusOne(row.price);
    const cents = pddMoneyToCents(single);
    if (cents != null) centsList.push(cents);
  }
  if (centsList.length === 0) return '';
  return pddCentsToMoney(Math.max(...centsList) + 100);
}

function stripPddSkuForbiddenChars(spec) {
  return String(spec || '')
    .replace(/[;；【】（），]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const INVENTORY_STRATEGY_LABELS = {
  fixed_100: '固定预设 100 件',
  fixed_50: '固定预设 50 件',
  manual_per_sku: '按 SKU 独立手工指定',
};

const OPTIONAL_ATTR_PRESETS = [
  { key: '材质', placeholder: '例如：防水涤纶 / 尼龙' },
  { key: '尺寸', placeholder: '例如：24×10×12cm' },
  { key: '容量', placeholder: '例如：2.5L' },
  { key: '适配范围', placeholder: '例如：折叠车 / 公路车 / 山地车' },
];

const UPLOAD_TYPE_LABELS = {
  material_upload: '素材空间上传',
  publish_fill: '发布页填充',
  publish_receipt: '发布回执',
};

const UPLOAD_STATUS_META = {
  completed: { label: '已完成', cls: 'tag-ok' },
  partial: { label: '部分完成', cls: 'tag-warn' },
  failed: { label: '失败', cls: 'tag-danger' },
};

function formatUploadTime(isoStr) {
  const raw = String(isoStr || '').trim();
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw.slice(0, 19).replace('T', ' ');
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatUploadItemsTooltip(record) {
  const items = Array.isArray(record?.items) ? record.items : [];
  if (items.length === 0) return String(record?.summary || '');
  const lines = items
    .slice(0, 12)
    .map((it) => {
      if (it?.filename) return `[${it.role || '素材'}] ${it.filename}`;
      if (it?.label || it?.step) return `${it.label || it.step}${it.status ? ` (${it.status})` : ''}`;
      return '';
    })
    .filter(Boolean);
  if (items.length > 12) lines.push(`... 共 ${items.length} 项`);
  return lines.join('\n');
}

function getAssetPreviewUrl(asset, resolveMediaUrl) {
  return (
    asset?.preview_url ||
    asset?.source_url ||
    (asset?.sha256 && typeof resolveMediaUrl === 'function' ? resolveMediaUrl(asset.sha256) : '') ||
    ''
  );
}

function getAssetDimText(asset) {
  if (asset?.role === 'video') return '视频';
  const w = Number(asset?.width) || 0;
  const h = Number(asset?.height) || 0;
  return w > 0 && h > 0 ? `${w}×${h}` : '尺寸未知';
}

function sortByPosition(list) {
  return [...list].sort(
    (a, b) => Number(a?.position ?? a?.ordinal ?? 0) - Number(b?.position ?? b?.ordinal ?? 0),
  );
}

/**
 * 在发生变更的平台内容区块标题旁展示简洁「待更新」标签（悬停查看明细）。
 */
function renderSectionUpdateTag(sectionChanges) {
  if (!Array.isArray(sectionChanges) || sectionChanges.length === 0) return null;
  const detailText = sectionChanges
    .map((c) => String(c.label || '').trim() || findChangeShortLabel(c))
    .filter(Boolean)
    .join('；');
  return el(
    'span',
    { className: 'dash-tag tag-sync-alert', title: detailText },
    formatSyncBadge(sectionChanges),
  );
}

export function renderPlatformPacks({
  product,
  initialPlatform = 'pdd',
  initialMode = 'view',
  initialNotice = null,
  onNavigateMode = null,
  hideInlineBackBtn = false,
  loadLatestPack,
  loadMappings,
  onSyncStatusLoaded = null,
  onAckPlatformSync = null,
  onSaveDraft,
  onSaveCoreSkus = null,
  onCompilePack,
  onCreateAiProposal,
  onConfirmAiProposal,
  onOpenExternalUrl,
  onOpenDam = null,
  resolveMediaUrl = null,
  loadLocalMediaUrl = null,
  loadAiConfig = null,
  loadCachedAiModels = null,
  onSwitchAiModel = null,
  loadCategoryPaths = null,
  saveCategoryPaths = null,
  brands = null,
  onChangeProductBrand = null,
  onCreateBrand = null,
  loadPublishShops = null,
  onCreatePublishShop = null,
  onUpdatePublishShop = null,
  onMergePublishShops = null,
  onClaimLegacyShops = null,
  onSaveShopBinding = null,
} = {}) {
  const coreId = product?.core_id || product?.id || '';
  const multiShopEnabled = Boolean(
    typeof loadPublishShops === 'function' ||
      typeof onCreatePublishShop === 'function' ||
      typeof onSaveShopBinding === 'function',
  );
  let brandList = Array.isArray(brands) ? [...brands] : [];
  let selectedBrandId = String(product?.brand_id || '').trim();
  let brandDirty = false;
  const brandRegistryEnabled = Array.isArray(brands) || typeof onChangeProductBrand === 'function';

  function resolveEffectiveBrand() {
    const found = findBrandById(brandList, selectedBrandId);
    if (found) return found;
    if (selectedBrandId && product?.brand && String(product.brand.brand_id || '') === selectedBrandId) {
      return product.brand;
    }
    return null;
  }
  let activePlatform = PLATFORM_ORDER.includes(initialPlatform) ? initialPlatform : 'pdd';
  let mode = initialMode === 'edit' ? 'edit' : 'view';

  function confirmDiscardUnsaved() {
    const hasUnsaved = Boolean(infoDirty || activeSkuIsDirty());
    if (!hasUnsaved) return true;
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      return window.confirm('当前编辑页有未保存的修改，切换或返回将丢失未保存内容。确认放弃修改吗？');
    }
    return true;
  }

  function switchMode(nextMode, targetPlat = activePlatform, { notice: nextNotice = null } = {}) {
    const cleanMode = nextMode === 'edit' ? 'edit' : 'view';
    const cleanPlat = PLATFORM_ORDER.includes(targetPlat) ? targetPlat : activePlatform;
    const platformChanged = cleanPlat !== activePlatform;
    activePlatform = cleanPlat;
    mode = cleanMode;
    infoDirty = false;
    brandDirty = false;
    selectedBrandId = String(product?.brand_id || '').trim();
    floatingError = '';
    notice = nextNotice;
    if (typeof onNavigateMode === 'function') {
      if (nextNotice) {
        onNavigateMode(cleanPlat, cleanMode, { notice: nextNotice });
      } else {
        onNavigateMode(cleanPlat, cleanMode);
      }
      return;
    }
    if (platformChanged) {
      void fetchPlatformData(cleanPlat);
    } else {
      render();
    }
  }

  const packCache = {};
  const mappingCache = {};
  const uploadCache = {};
  const syncCache = {};
  for (const plat of PLATFORM_ORDER) {
    if (Array.isArray(product?.platform_uploads?.[plat])) {
      uploadCache[plat] = product.platform_uploads[plat];
    }
    if (product?.platform_sync?.[plat] && typeof product.platform_sync[plat] === 'object') {
      syncCache[plat] = product.platform_sync[plat];
    }
  }
  const draftState = {};
  const proposalsByPlatform = {};
  const packPendingByPlatform = { pdd: false, tb: false, jd: false };
  const publishShopsByPlatform = { pdd: [], tb: [], jd: [] };
  const publishShopsLoaded = { pdd: false, tb: false, jd: false };
  const promoCandidatesByPlatform = { pdd: [], tb: [], jd: [] };
  const legacySummaryByPlatform = { pdd: null, tb: null, jd: null };
  const activeShopIdByPlatform = { pdd: '', tb: '', jd: '' };
  const shopBindingsByPlatform = { pdd: [], tb: [], jd: [] };
  const activeShopBindingByPlatform = { pdd: null, tb: null, jd: null };
  const mappedCountByPlatform = { pdd: {}, tb: {}, jd: {} };
  let platformLoadSeq = 0;
  let shopManagerOpen = false;
  let shopManagerDirty = false;
  let claimingLegacy = false;
  let loadingPack = false;
  let compiling = false;
  let runningAi = false;
  let ackingPlatform = '';
  let infoDirty = false;
  let floatingError = '';
  let activeNoticeSync = null;
  let activeFloatingSync = null;
  let activeSkuCommitter = null;
  let activeSkuIsDirty = () => false;
  let notice = initialNotice;
  let activeAiModel = '';
  let cachedAiModels = [];
  let switchingModel = false;
  let categoryPaths = [...DEFAULT_CATEGORY_PATHS];
  let activeCategoryField = null;
  let mappingsExpanded = false;
  let uploadsShowAll = false;

  async function initCategoryPaths() {
    try {
      const loaded = loadCategoryPaths
        ? await loadCategoryPaths()
        : await loadStoredCategoryPaths();
      if (Array.isArray(loaded) && loaded.length > 0) {
        categoryPaths = loaded;
        activeCategoryField?.setPaths(categoryPaths);
      }
    } catch {
      // 忽略读取异常，保留内置常用类目树
    }
  }

  async function loadAiModelContext() {
    if (!loadAiConfig && !loadCachedAiModels) return;
    try {
      const cfg = loadAiConfig ? await loadAiConfig().catch(() => null) : null;
      if (cfg && typeof cfg === 'object') {
        activeAiModel = String(cfg.text_model || '').trim();
      }
      if (loadCachedAiModels) {
        const res = await loadCachedAiModels(cfg?.base_url ? { base_url: cfg.base_url } : {}).catch(() => null);
        const list = Array.isArray(res?.models) ? res.models : [];
        cachedAiModels = list
          .map((m) => (typeof m === 'string' ? m.trim() : String(m?.id || '').trim()))
          .filter(Boolean);
      }
      render();
    } catch {
      // 忽略模型上下文加载失败
    }
  }

  async function handleQuickSwitchModel(nextModel) {
    const modelId = String(nextModel || '').trim();
    if (!modelId || modelId === activeAiModel || !onSwitchAiModel) return;
    switchingModel = true;
    render();
    try {
      const saved = await onSwitchAiModel({ text_model: modelId });
      activeAiModel = String(saved?.text_model || modelId).trim();
      notice = { tone: 'ok', text: `已切换 AI 整理模型为 ${activeAiModel}` };
    } catch (err) {
      notice = { tone: 'err', text: `切换模型失败：${err?.message || err}` };
    } finally {
      switchingModel = false;
      render();
    }
  }

  function normalizeAttributes(rawAttrs) {
    const attrs = rawAttrs && typeof rawAttrs === 'object' && !Array.isArray(rawAttrs) ? { ...rawAttrs } : {};
    if (attrs['型号'] === undefined) {
      const fallbackModel = String(product?.specific_model || product?.model_code || '').trim();
      if (fallbackModel) attrs['型号'] = fallbackModel;
    }
    return attrs;
  }

  let savedTbVideoFolder = '';
  let tbVideoFolderDirty = false;

  function buildDraftSavePayload(plat, draftObj) {
    const out = { ...(draftObj || {}) };
    if (multiShopEnabled) {
      // 多店铺模式下目录与 shop_id 归属于 platform_shop_bindings，严禁通过共享草稿覆盖其他店铺目录或写入占位 shop_id
      delete out.shop_id;
      delete out.folder_name;
      delete out.video_folder_name;
      return out;
    }
    if (plat !== 'tb') {
      delete out.video_folder_name;
    } else if (!tbVideoFolderDirty) {
      // 未在本页手动改动视频目录时省略该键，避免全量保存覆盖视频空间标签页刚锁定的目录
      delete out.video_folder_name;
    } else {
      out.video_folder_name = normalizeTbVideoFolder(out.video_folder_name || '');
    }
    return out;
  }

  function ensureDraft(platform) {
    if (!draftState[platform]) {
      const existingPack = packCache[platform] || product?.packs?.[platform] || {};
      const activeBinding = multiShopEnabled ? activeShopBindingByPlatform[platform] : null;
      const nextDraft = {
        shop_id: multiShopEnabled ? activeShopIdByPlatform[platform] || '' : (existingPack.shop_id || 'default'),
        folder_name: multiShopEnabled ? String(activeBinding?.folder_name || '') : (existingPack.folder_name || ''),
        category: existingPack.category || '',
        title: existingPack.title || product?.title || '',
        inventory_strategy: existingPack.inventory_strategy || 'fixed_100',
        base_price: existingPack.base_price ?? '',
        activity_price: existingPack.activity_price ?? '',
        notes: existingPack.notes || '',
        attributes: normalizeAttributes(existingPack.attributes),
        skus: Array.isArray(existingPack.skus) ? existingPack.skus : [],
        sku_prices:
          existingPack.sku_prices && typeof existingPack.sku_prices === 'object'
            ? { ...existingPack.sku_prices }
            : {},
        sku_merchant_codes:
          existingPack.sku_merchant_codes && typeof existingPack.sku_merchant_codes === 'object'
            ? { ...existingPack.sku_merchant_codes }
            : {},
        sku_stocks:
          existingPack.sku_stocks && typeof existingPack.sku_stocks === 'object'
            ? { ...existingPack.sku_stocks }
            : {},
      };
      if (platform === 'tb') {
        const initVfolder = normalizeTbVideoFolder(
          multiShopEnabled
            ? String(activeBinding?.video_folder_name || '')
            : (existingPack.video_folder_name || existingPack.pack?.video_folder_name || ''),
        );
        nextDraft.video_folder_name = initVfolder;
        savedTbVideoFolder = initVfolder;
        tbVideoFolderDirty = false;
      }
      draftState[platform] = nextDraft;
    }
    return draftState[platform];
  }

  const root = el('div', { className: 'packs-root' });

  async function persistShopFolderBinding(plat, shopId, patch) {
    await onSaveShopBinding?.({ core_id: coreId, platform: plat, shop_id: shopId, ...patch });
    shopBindingsByPlatform[plat] = upsertLocalShopBinding(shopBindingsByPlatform[plat], shopId, patch);
    activeShopBindingByPlatform[plat] = findShopBindingRecord(null, shopId, shopBindingsByPlatform[plat]);
  }

  async function refreshPublishShopsForPlatform(platform, { preferredShopId = '' } = {}) {
    if (typeof loadPublishShops !== 'function') return null;
    const shopsResp = await loadPublishShops(platform).catch(() => null);
    if (!shopsResp) return null;
    const parsed = parsePlatformShopsResponse(shopsResp, platform);
    publishShopsByPlatform[platform] = parsed.shops;
    promoCandidatesByPlatform[platform] = parsed.promoCandidates;
    legacySummaryByPlatform[platform] = parsed.legacySummary;
    publishShopsLoaded[platform] = true;

    const currentId = String(preferredShopId || activeShopIdByPlatform[platform] || '').trim();
    if (currentId && parsed.shops.some((s) => s.shop_id === currentId)) {
      activeShopIdByPlatform[platform] = currentId;
    } else {
      activeShopIdByPlatform[platform] = parsed.shops[0]?.shop_id || '';
    }
    return parsed;
  }

  async function fetchPlatformData(platform, { refreshShops = false, preserveSharedDraft = false } = {}) {
    const reqSeq = ++platformLoadSeq;
    loadingPack = true;
    render();
    try {
      if (typeof loadPublishShops === 'function' && (refreshShops || !publishShopsLoaded[platform])) {
        await refreshPublishShopsForPlatform(platform);
        if (reqSeq !== platformLoadSeq) return;
      }

      const activeShopId = multiShopEnabled ? activeShopIdByPlatform[platform] || '' : '';
      const latest = loadLatestPack
        ? await (activeShopId
            ? loadLatestPack(coreId, platform, activeShopId)
            : loadLatestPack(coreId, platform)
          ).catch(() => null)
        : null;
      if (reqSeq !== platformLoadSeq) return;

      if (latest) {
        const resolvedPack =
          latest.pack && typeof latest.pack === 'object'
            ? latest.pack
            : (latest.pack_id || latest.version ? latest : null);
        if (resolvedPack) packCache[platform] = resolvedPack;
        if (Array.isArray(latest.uploads)) {
          uploadCache[platform] = latest.uploads;
        }
        if (latest.sync_status && typeof latest.sync_status === 'object') {
          syncCache[platform] = latest.sync_status;
          onSyncStatusLoaded?.(platform, latest.sync_status, uploadCache[platform] || [], resolvedPack);
        }
        if (Array.isArray(latest.shop_bindings)) {
          shopBindingsByPlatform[platform] = latest.shop_bindings;
        }
        const activeBinding = multiShopEnabled
          ? findShopBindingRecord(latest, activeShopId, shopBindingsByPlatform[platform])
          : null;
        activeShopBindingByPlatform[platform] = activeBinding;

        const innerDraft =
          latest.draft?.draft && typeof latest.draft.draft === 'object'
            ? latest.draft.draft
            : (latest.draft && typeof latest.draft === 'object' ? latest.draft : {});
        const packBody = resolvedPack?.pack && typeof resolvedPack.pack === 'object' ? resolvedPack.pack : (resolvedPack || {});
        const rawCat = innerDraft.category ?? packBody.category;
        const catStr =
          typeof rawCat === 'string'
            ? rawCat
            : (rawCat && typeof rawCat === 'object' ? (rawCat.path || rawCat.name || '') : '');

        if (preserveSharedDraft && draftState[platform]) {
          // 切换店铺时仅刷新该店铺专属目录绑定，不覆写编辑态未保存的共享标题/属性/SKU
          draftState[platform].shop_id = activeShopId;
          draftState[platform].folder_name = String(activeBinding?.folder_name || '');
          if (platform === 'tb') {
            const boundVfolder = normalizeTbVideoFolder(activeBinding?.video_folder_name || '');
            draftState[platform].video_folder_name = boundVfolder;
            savedTbVideoFolder = boundVfolder;
            tbVideoFolderDirty = false;
          }
        } else {
          const nextDraftState = {
            shop_id: multiShopEnabled
              ? activeShopId
              : (latest.draft?.shop_id ||
                resolvedPack?.shop_id ||
                innerDraft.shop_id ||
                draftState[platform]?.shop_id ||
                'default'),
            folder_name: multiShopEnabled
              ? String(activeBinding?.folder_name || '')
              : (innerDraft.folder_name ||
                packBody.folder_name ||
                draftState[platform]?.folder_name ||
                ''),
            category: catStr,
            title: innerDraft.title || packBody.title || product?.title || '',
            inventory_strategy: innerDraft.inventory_strategy || 'fixed_100',
            base_price: innerDraft.base_price ?? '',
            activity_price: innerDraft.activity_price ?? '',
            notes: innerDraft.notes || '',
            attributes: normalizeAttributes(innerDraft.attributes || packBody.attributes || draftState[platform]?.attributes),
            skus: Array.isArray(innerDraft.skus)
              ? innerDraft.skus
              : Array.isArray(draftState[platform]?.skus)
                ? draftState[platform].skus
                : [],
            sku_prices:
              innerDraft.sku_prices && typeof innerDraft.sku_prices === 'object'
                ? { ...innerDraft.sku_prices }
                : draftState[platform]?.sku_prices || {},
            sku_merchant_codes:
              innerDraft.sku_merchant_codes && typeof innerDraft.sku_merchant_codes === 'object'
                ? { ...innerDraft.sku_merchant_codes }
                : draftState[platform]?.sku_merchant_codes || {},
            sku_stocks:
              innerDraft.sku_stocks && typeof innerDraft.sku_stocks === 'object'
                ? { ...innerDraft.sku_stocks }
                : draftState[platform]?.sku_stocks || {},
            ai_confirmed_patch:
              innerDraft.ai_confirmed_patch && typeof innerDraft.ai_confirmed_patch === 'object'
                ? innerDraft.ai_confirmed_patch
                : null,
          };
          if (platform === 'tb') {
            const loadedVfolder = multiShopEnabled
              ? normalizeTbVideoFolder(activeBinding?.video_folder_name || '')
              : normalizeTbVideoFolder(
                  Object.prototype.hasOwnProperty.call(innerDraft, 'video_folder_name')
                    ? innerDraft.video_folder_name
                    : (packBody.video_folder_name ?? draftState[platform]?.video_folder_name ?? ''),
                );
            nextDraftState.video_folder_name = loadedVfolder;
            savedTbVideoFolder = loadedVfolder;
            tbVideoFolderDirty = false;
          }
          draftState[platform] = nextDraftState;
        }
      }
      const currentDraft = ensureDraft(platform);
      if (multiShopEnabled && !activeShopId) {
        // 严格禁止向后端传递占位 shop_id 拉取映射
        mappingCache[platform] = [];
      } else {
        const mappings = loadMappings
          ? await loadMappings({
              platform,
              core_id: coreId,
              shop_id: multiShopEnabled ? activeShopId : currentDraft.shop_id,
              ...(currentDraft.folder_name ? { folder_name: currentDraft.folder_name } : {}),
              ...(platform === 'tb' && currentDraft.video_folder_name
                ? { video_folder_name: currentDraft.video_folder_name }
                : {}),
            }).catch(() => [])
          : [];
        if (reqSeq !== platformLoadSeq) return;
        const resolvedMappings = Array.isArray(mappings)
          ? mappings
          : mappings?.items || mappings?.mappings || [];
        mappingCache[platform] = resolvedMappings;
        if (multiShopEnabled && activeShopId) {
          const curPack = packCache[platform];
          const curPackInner = curPack?.pack && typeof curPack.pack === 'object' ? curPack.pack : (curPack || {});
          const counts = summarizeShopMaterialCounts(curPackInner, product, resolvedMappings);
          mappedCountByPlatform[platform][activeShopId] = counts.uploaded;
        }
      }
    } finally {
      if (reqSeq === platformLoadSeq) {
        loadingPack = false;
        render();
      }
    }
  }

  async function handleManualCompile() {
    compiling = true;
    notice = null;
    floatingError = '';
    activeNoticeSync?.();
    activeFloatingSync?.();
    try {
      const draft = ensureDraft(activePlatform);
      if (brandDirty && typeof onChangeProductBrand === 'function') {
        const updatedProd = await onChangeProductBrand(coreId, selectedBrandId);
        if (product && typeof product === 'object') {
          product.brand_id = selectedBrandId;
          product.brand = updatedProd?.brand ?? findBrandById(brandList, selectedBrandId);
        }
        const effBrand = resolveEffectiveBrand();
        if (!draft.attributes || typeof draft.attributes !== 'object') {
          draft.attributes = {};
        }
        if (effBrand?.brand_id) {
          draft.attributes['品牌'] = effBrand.publish_name || effBrand.name || '';
        } else {
          delete draft.attributes['品牌'];
          delete draft.attributes.brand;
        }
        brandDirty = false;
      }
      let savedDraftBySku = false;
      if (typeof activeSkuCommitter === 'function') {
        const skuCommit = await activeSkuCommitter();
        if (!skuCommit?.ok) {
          const errText = skuCommit?.error || 'SKU 资料校验未通过，请修正后再保存';
          notice = { tone: 'err', text: errText };
          floatingError = errText;
          compiling = false;
          activeNoticeSync?.();
          activeFloatingSync?.();
          return;
        }
        savedDraftBySku = Boolean(skuCommit.savedDraft);
      }
      if (multiShopEnabled && activeShopIdByPlatform[activePlatform] && onSaveShopBinding) {
        const boundShopId = activeShopIdByPlatform[activePlatform];
        const prevBoundFolder = String(activeShopBindingByPlatform[activePlatform]?.folder_name || '').trim();
        const nextFolder = String(draft.folder_name || '').trim();
        const bindingPatch = {};
        if (nextFolder !== prevBoundFolder) {
          bindingPatch.folder_name = nextFolder;
          draft.folder_name = nextFolder;
        }
        if (activePlatform === 'tb' && tbVideoFolderDirty) {
          const normalizedVfolder = normalizeTbVideoFolder(draft.video_folder_name || '');
          bindingPatch.video_folder_name = normalizedVfolder;
          draft.video_folder_name = normalizedVfolder;
          savedTbVideoFolder = normalizedVfolder;
          tbVideoFolderDirty = false;
        }
        if (Object.keys(bindingPatch).length > 0) {
          await persistShopFolderBinding(activePlatform, boundShopId, bindingPatch);
        }
      }
      if ((infoDirty || tbVideoFolderDirty || !savedDraftBySku) && onSaveDraft) {
        const draftPayload = buildDraftSavePayload(activePlatform, draft);
        await onSaveDraft(coreId, activePlatform, draftPayload);
        if (!multiShopEnabled && activePlatform === 'tb' && tbVideoFolderDirty) {
          savedTbVideoFolder = draftPayload.video_folder_name || '';
          tbVideoFolderDirty = false;
        }
      }
      infoDirty = false;
      const compilePayload = multiShopEnabled ? buildDraftSavePayload(activePlatform, draft) : draft;
      const compiled = await onCompilePack?.(coreId, activePlatform, compilePayload);
      if (compiled) packCache[activePlatform] = compiled;
      packPendingByPlatform[activePlatform] = false;
      const savedNotice = {
        tone: 'ok',
        text: `已保存 ${PLATFORM_URLS[activePlatform].label} 资料包`,
      };
      compiling = false;
      if (typeof onNavigateMode === 'function') {
        switchMode('view', activePlatform, { notice: savedNotice });
        return;
      }
      await fetchPlatformData(activePlatform);
      switchMode('view', activePlatform, { notice: savedNotice });
    } catch (err) {
      const errText = `保存并生成资料包失败：${err?.message || err}`;
      notice = { tone: 'err', text: errText };
      floatingError = errText;
      compiling = false;
      activeNoticeSync?.();
      activeFloatingSync?.();
    }
  }

  async function handleSaveSkuReview({ platform, rows } = {}) {
    const plat = PLATFORM_ORDER.includes(platform) ? platform : activePlatform;
    const list = Array.isArray(rows) ? rows : [];
    const draft = ensureDraft(plat);
    const byId = new Map(list.map((r) => [String(r.sku_id), r]));
    const bySpec = new Map(list.map((r) => [String(r.spec), r]));

    // 1. 同步人工确认的商家编码至商品核心库（不改动其他字段）
    if (Array.isArray(product?.skus) && product.skus.length > 0) {
      let coreChanged = false;
      const mergedCoreSkus = product.skus.map((raw) => {
        const matched = byId.get(String(raw?.sku_id || '')) || bySpec.get(String(raw?.spec || ''));
        if (!matched) return raw;
        const nextCode = String(matched.merchant_code || '').trim();
        if (nextCode !== String(raw.merchant_code || '').trim()) {
          coreChanged = true;
          return { ...raw, merchant_code: nextCode };
        }
        return raw;
      });
      if (coreChanged) {
        if (onSaveCoreSkus) {
          await onSaveCoreSkus(coreId, mergedCoreSkus);
        }
        product.skus = mergedCoreSkus;
      }
    }

    // 2. 写入当前平台独立草稿（价格/库存/商家编码严格平台隔离）
    const nextDraftSkus = [];
    const nextPrices = { ...(draft.sku_prices || {}) };
    const nextCodes = { ...(draft.sku_merchant_codes || {}) };
    const nextStocks = { ...(draft.sku_stocks || {}) };

    for (const r of list) {
      const skuId = String(r.sku_id || '');
      const entry = { sku_id: skuId, spec: r.spec };
      const dispName = String(r.display_name ?? '').trim();
      if (dispName && dispName !== String(r.spec || '').trim()) {
        entry.display_name = dispName;
      }
      const code = String(r.merchant_code || '').trim();
      if (code) {
        entry.merchant_code = code;
        nextCodes[skuId] = code;
      } else {
        delete nextCodes[skuId];
      }

      const pStr = String(r.price || '').trim();
      if (pStr) {
        entry.price = pStr;
        nextPrices[skuId] = pStr;
      } else {
        delete nextPrices[skuId];
      }

      const spStr = String(r.single_price || '').trim();
      if (spStr) {
        entry.single_price = spStr;
      }

      const stStr = String(r.stock ?? '').trim();
      if (stStr !== '') {
        const stInt = Number(stStr);
        entry.stock = Number.isInteger(stInt) ? stInt : stStr;
        nextStocks[skuId] = entry.stock;
      } else {
        delete nextStocks[skuId];
      }

      nextDraftSkus.push(entry);
    }

    draft.skus = nextDraftSkus;
    draft.sku_prices = nextPrices;
    draft.sku_merchant_codes = nextCodes;
    draft.sku_stocks = nextStocks;
    await onSaveDraft?.(coreId, plat, buildDraftSavePayload(plat, draft));
    packPendingByPlatform[plat] = true;
    activeFloatingSync?.();
  }

  function formatCollectedPrice(raw) {
    if (raw === null || raw === undefined || String(raw).trim() === '') return '';
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return '';
    return Number.isInteger(num) ? String(num) : String(num);
  }

  function formatCollectedStock(raw) {
    if (raw === null || raw === undefined || String(raw).trim() === '') return '';
    const num = Number(raw);
    if (!Number.isInteger(num) || num < 0) return '';
    return String(num);
  }

  function getExcludedSkuSpecs() {
    const allAssets = Array.isArray(product?.assets) ? product.assets : [];
    const useSpecs = new Set();
    const excludedSpecs = new Set();
    for (const a of allAssets) {
      if (!a || a.role !== 'sku') continue;
      const sp = String(a.sku_spec || a.spec || '').trim();
      if (!sp) continue;
      if (a.disposition === 'exclude') excludedSpecs.add(sp);
      else useSpecs.add(sp);
    }
    for (const sp of useSpecs) excludedSpecs.delete(sp);
    return excludedSpecs;
  }

  function getActiveCoreSkus() {
    const excludedSpecs = getExcludedSkuSpecs();
    return (Array.isArray(product?.skus) ? product.skus : []).filter((s) => {
      if (!s || typeof s !== 'object' || s.enabled === false) return false;
      const sp = String(s.spec || s.spec_label || '').trim();
      return !(sp && excludedSpecs.has(sp));
    });
  }

  /**
   * 将已采集到的真实 SKU 编码、原价、原库存自动填入当前平台草稿缺失项（绝不覆盖用户已手工修改的值）。
   */
  async function syncCollectedSkuFactsToDraft(targetPlatform) {
    const coreSkus = getActiveCoreSkus();
    if (coreSkus.length === 0) return { filledSkus: 0, filledFields: 0 };

    const draft = ensureDraft(targetPlatform);
    const draftSkus = Array.isArray(draft.skus) ? draft.skus : [];
    const draftByKey = new Map();
    for (const item of draftSkus) {
      if (!item || typeof item !== 'object') continue;
      if (item.sku_id) draftByKey.set(String(item.sku_id), item);
      if (item.spec) draftByKey.set(String(item.spec), item);
    }
    const rawPrices = draft.sku_prices && typeof draft.sku_prices === 'object' ? draft.sku_prices : {};
    const rawCodes =
      draft.sku_merchant_codes && typeof draft.sku_merchant_codes === 'object'
        ? draft.sku_merchant_codes
        : {};
    const rawStocks = draft.sku_stocks && typeof draft.sku_stocks === 'object' ? draft.sku_stocks : {};
    const nextPrices = {};
    const nextCodes = {};
    const nextStocks = {};
    const nextDraftSkus = [];

    let filledSkus = 0;
    let filledFields = 0;

    for (let idx = 0; idx < coreSkus.length; idx += 1) {
      const s = coreSkus[idx];
      const skuId = String(s.sku_id || `sku_${idx + 1}`);
      const spec = String(s.spec || s.spec_label || `规格 ${idx + 1}`).trim();
      const dEntry = draftByKey.get(skuId) || draftByKey.get(spec) || {};
      const entry = { ...dEntry, sku_id: skuId, spec };
      let touched = false;

      // 1. 已采集商家编码
      const curCode = String(entry.merchant_code ?? rawCodes[skuId] ?? '').trim();
      const colCode = String(s.merchant_code || '').trim();
      if (!curCode && colCode) {
        entry.merchant_code = colCode;
        nextCodes[skuId] = colCode;
        filledFields += 1;
        touched = true;
      } else if (curCode) {
        entry.merchant_code = curCode;
        nextCodes[skuId] = curCode;
      }

      // 2. 已采集原价（优先原价 source_original_price / original_price，缺失时回退采集现价）
      const curPrice = String(entry.price ?? rawPrices[skuId] ?? rawPrices[spec] ?? '').trim();
      const colPrice =
        formatCollectedPrice(s.source_original_price) ||
        formatCollectedPrice(s.original_price) ||
        formatCollectedPrice(s.source_current_price) ||
        formatCollectedPrice(s.current_price);
      if (!curPrice && colPrice) {
        entry.price = colPrice;
        nextPrices[skuId] = colPrice;
        filledFields += 1;
        touched = true;
      } else if (curPrice) {
        entry.price = curPrice;
        nextPrices[skuId] = curPrice;
      }

      // 3. 已采集原库存
      const curStock = String(entry.stock ?? rawStocks[skuId] ?? '').trim();
      const colStock = formatCollectedStock(s.stock);
      if (curStock === '' && colStock !== '') {
        entry.stock = Number(colStock);
        nextStocks[skuId] = Number(colStock);
        filledFields += 1;
        touched = true;
      } else if (curStock !== '') {
        const parsedSt = Number(curStock);
        entry.stock = Number.isInteger(parsedSt) ? parsedSt : curStock;
        nextStocks[skuId] = entry.stock;
      }

      if (touched) filledSkus += 1;
      nextDraftSkus.push(entry);
    }

    const pruned =
      nextDraftSkus.length !== draftSkus.length ||
      Object.keys(nextPrices).length !== Object.keys(rawPrices).length ||
      Object.keys(nextCodes).length !== Object.keys(rawCodes).length ||
      Object.keys(nextStocks).length !== Object.keys(rawStocks).length;

    if (filledFields > 0 || pruned) {
      draft.skus = nextDraftSkus;
      draft.sku_prices = nextPrices;
      draft.sku_merchant_codes = nextCodes;
      draft.sku_stocks = nextStocks;
      await onSaveDraft?.(coreId, targetPlatform, buildDraftSavePayload(targetPlatform, draft));
    }
    return { filledSkus, filledFields };
  }

  async function handleRunAiPreOrganize() {
    const targetPlatform = activePlatform;
    runningAi = true;
    notice = null;
    render();
    try {
      // 先将已采集到的编码 / 原价 / 库存自动写入当前平台草稿缺失项（不覆盖已手改项）
      const seeded = await syncCollectedSkuFactsToDraft(targetPlatform);
      const proposal = await onCreateAiProposal?.({
        core_id: coreId,
        platform: targetPlatform,
        skill_id: `pack_organize_${targetPlatform}.v1`,
      });
      proposalsByPlatform[targetPlatform] = proposal;
      if (seeded.filledFields > 0) {
        notice = {
          tone: 'ok',
          text: `AI 规范预整理完成，已自动写入 ${seeded.filledSkus} 条 SKU 的已采集编码/原价/库存（${seeded.filledFields} 项，已手改项保持不变）`,
        };
      }
    } catch (err) {
      notice = { tone: 'err', text: `AI 规范预整理失败：${err?.message || err}` };
    } finally {
      runningAi = false;
      render();
    }
  }

  function createPddPriceHelper(draft) {
    const activityEl = el('span', null, '');
    const guideEl = el('span', null, '');
    const redlineEl = el('span', { className: 'packs-redline' }, '');

    const update = (rawValue) => {
      const activity = Number(rawValue);
      const hasNum = String(rawValue ?? '').trim() !== '' && Number.isFinite(activity) && activity > 0;
      const redline = hasNum ? (activity * 0.9).toFixed(2) : '—';
      const guide = hasNum ? (activity * 1.15).toFixed(2) : '—';
      activityEl.textContent = `参考活动价：¥${hasNum ? activity.toFixed(2) : '—'}`;
      guideEl.textContent = `建议划线参考：¥${guide}`;
      redlineEl.textContent = `红线保底参考（90%）：¥${redline}`;
    };

    update(draft.activity_price);

    const element = el(
      'div',
      { className: 'packs-price-helper' },
      el('div', { className: 'dash-field-label' }, '拼多多红线价试算辅助（纯本地参考，不自动覆写 SKU 真实价）'),
      el('div', { className: 'packs-price-metrics dash-mono' }, activityEl, guideEl, redlineEl),
    );
    return { element, update };
  }

  /**
   * 区块 1（浏览态）：商品资料（纯只读信息展示，必填 / 选填分组）
   */
  function renderInfoViewSection(platInfo, draft, { sectionChanges = [] } = {}) {
    const attrs =
      draft.attributes && typeof draft.attributes === 'object' && !Array.isArray(draft.attributes)
        ? draft.attributes
        : normalizeAttributes(null);
    const titleVal = String(draft.title || '').trim();
    const catVal = String(draft.category || '').trim();
    const brandVal = String(attrs['品牌'] || '').trim();
    const modelVal = String(attrs['型号'] || '').trim();

    const presetKeys = new Set(['品牌', '型号', ...OPTIONAL_ATTR_PRESETS.map((p) => p.key)]);
    const extraAttrKeys = Object.keys(attrs).filter((k) => !presetKeys.has(k));

    const activityNum = Number(draft.activity_price);
    const hasActivityPrice =
      String(draft.activity_price ?? '').trim() !== '' && Number.isFinite(activityNum) && activityNum > 0;
    const activityDisplay = hasActivityPrice
      ? activePlatform === 'pdd'
        ? `¥${activityNum.toFixed(2)}（划线参考 ¥${(activityNum * 1.15).toFixed(2)} · 90% 红线 ¥${(activityNum * 0.9).toFixed(2)}）`
        : `¥${activityNum.toFixed(2)}`
      : '';

    const strategyDisplay =
      INVENTORY_STRATEGY_LABELS[draft.inventory_strategy] || String(draft.inventory_strategy || '固定预设 100 件');

    function kvItem(label, value, { full = false, mono = false, required = false, badge = '' } = {}) {
      const text = String(value ?? '').trim();
      const empty = !text;
      return el(
        'div',
        { className: `packs-kv-item ${full ? 'is-full' : ''}` },
        el(
          'div',
          { className: 'packs-kv-label' },
          el(
            'span',
            null,
            required ? el('span', { className: 'packs-star' }, '*') : null,
            label,
          ),
          badge ? el('span', { className: 'packs-char-count dash-mono' }, badge) : null,
        ),
        el(
          'div',
          {
            className: `packs-kv-value ${mono ? 'dash-mono' : ''} ${empty ? (required ? 'is-missing' : 'is-empty') : ''}`,
          },
          empty ? (required ? '未填写' : '—') : text,
        ),
      );
    }

    const effBrand = resolveEffectiveBrand();
    const brandViewNode = brandRegistryEnabled || effBrand
      ? el(
          'div',
          { className: 'packs-kv-item' },
          el(
            'div',
            { className: 'packs-kv-label' },
            el('span', null, '品牌'),
            el('span', { className: 'packs-char-count' }, '三平台共用'),
          ),
          el(
            'div',
            { className: 'packs-kv-value packs-brand-view-val' },
            renderBrandBadge(effBrand, { compact: true }),
            el(
              'span',
              { className: 'dash-muted', style: { fontSize: '12px' } },
              effBrand
                ? describeBrandPublishBehavior(effBrand)
                : (brandVal
                    ? `未关联品牌库 · 暂沿用草稿「${brandVal}」（打包仅黄色提示）`
                    : describeBrandPublishBehavior(null)),
            ),
          ),
        )
      : kvItem('品牌', brandVal, { required: true });

    const requiredGroup = el(
      'div',
      { className: 'packs-field-group is-required is-readonly' },
      el(
        'div',
        { className: 'packs-group-head' },
        el('span', { className: 'packs-req-badge is-req' }, '必填'),
        el('span', { className: 'packs-group-title' }, '核心上架必填资料'),
        el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '标题、类目与核心属性'),
      ),
      el(
        'div',
        { className: 'packs-kv-grid' },
        kvItem(`${platInfo.label} 专属标题`, titleVal, {
          full: true,
          required: true,
          badge: `${titleVal.length}/60 字`,
        }),
        kvItem('目标类目路径', catVal, { full: true, required: true }),
        brandViewNode,
        kvItem('型号 / 货号', modelVal, { required: true, mono: true }),
      ),
    );

    const optionalGroup = el(
      'div',
      { className: 'packs-field-group is-optional is-readonly' },
      el(
        'div',
        { className: 'packs-group-head' },
        el('span', { className: 'packs-req-badge is-opt' }, '选填'),
        el('span', { className: 'packs-group-title' }, '经营参考与类目扩展属性'),
        el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '定价参考、库存策略与类目扩展属性'),
      ),
      el(
        'div',
        { className: 'packs-kv-grid' },
        kvItem('独立定价参考（活动价）', activityDisplay, { mono: hasActivityPrice }),
        kvItem('库存策略', strategyDisplay),
        ...OPTIONAL_ATTR_PRESETS.map((preset) => kvItem(preset.key, attrs[preset.key] || '')),
        ...extraAttrKeys.map((attrKey) => kvItem(attrKey, attrs[attrKey] ?? '')),
        kvItem('平台备注', draft.notes || '', { full: true }),
      ),
    );

    const hasInfoUpdate = sectionChanges.length > 0;
    return el(
      'section',
      {
        className: `dash-card packs-section is-view-section ${hasInfoUpdate ? 'has-update-alert' : ''}`,
        dataset: { section: 'info' },
      },
      el(
        'div',
        { className: 'packs-section-header' },
        el(
          'div',
          { className: 'packs-section-title-wrap' },
          el('span', { className: 'packs-step-num' }, '1'),
          el('h3', { className: 'dash-card-heading' }, '商品资料'),
          renderSectionUpdateTag(sectionChanges),
          el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '信息浏览视图 · 必填项与选填项分离'),
        ),
      ),
      requiredGroup,
      optionalGroup,
    );
  }

  /**
   * 区块 1（编辑态）：商品资料（必填 / 选填）
   */
  function renderInfoSection(platInfo, draft, categoryField, pddPriceHelper, { sectionChanges = [] } = {}) {
    if (!draft.attributes || typeof draft.attributes !== 'object') {
      draft.attributes = normalizeAttributes(null);
    }

    const titleCountEl = el(
      'span',
      { className: 'packs-char-count dash-mono' },
      `${String(draft.title || '').length}/60 字`,
    );

    const presetKeys = new Set(['品牌', '型号', ...OPTIONAL_ATTR_PRESETS.map((p) => p.key)]);
    const extraAttrKeys = Object.keys(draft.attributes).filter((k) => !presetKeys.has(k));

    let customAttrKey = '';
    let customAttrVal = '';

    const markInfoDirty = () => {
      if (!infoDirty) {
        infoDirty = true;
      }
      floatingError = '';
      packPendingByPlatform[activePlatform] = true;
      activeFloatingSync?.();
    };
    if (categoryField) {
      categoryField._onDirty = markInfoDirty;
    }

    const brandHintEl = el(
      'div',
      { className: 'dash-muted packs-brand-hint' },
      describeBrandPublishBehavior(resolveEffectiveBrand()),
    );

    const brandFieldNode = brandRegistryEnabled
      ? (() => {
          const selectCtrl = createBrandSelect({
            brands: brandList,
            value: selectedBrandId,
            allowUnset: true,
            ariaLabel: '选择商品品牌（三平台共用）',
            onCreateBrand:
              typeof onCreateBrand === 'function'
                ? async (payload) => {
                    const created = await onCreateBrand(payload);
                    if (created?.brand_id && !brandList.some((b) => b.brand_id === created.brand_id)) {
                      brandList = [...brandList, created];
                    }
                    return created;
                  }
                : null,
            onChange: (nextId, nextBrand) => {
              selectedBrandId = String(nextId || '').trim();
              brandDirty = selectedBrandId !== String(product?.brand_id || '').trim();
              brandHintEl.textContent = describeBrandPublishBehavior(nextBrand);
              if (nextBrand?.brand_id) {
                draft.attributes['品牌'] = nextBrand.publish_name || nextBrand.name || '';
              } else {
                delete draft.attributes['品牌'];
                delete draft.attributes.brand;
              }
              markInfoDirty();
            },
          });
          return el(
            'div',
            { className: 'dash-field' },
            el(
              'span',
              { className: 'dash-field-label packs-label-row' },
              el('span', null, '品牌'),
              el('span', { className: 'packs-char-count' }, '三平台共用 · 同步核心'),
            ),
            selectCtrl.element,
            brandHintEl,
          );
        })()
      : el(
          'label',
          { className: 'dash-field' },
          el(
            'span',
            { className: 'dash-field-label' },
            el('span', { className: 'packs-star' }, '*'),
            '品牌',
          ),
          el('input', {
            type: 'text',
            className: 'dash-input',
            placeholder: '例如：DemoBrand / 示例品牌',
            value: draft.attributes['品牌'] || '',
            onInput: (e) => {
              draft.attributes['品牌'] = e.target.value;
              markInfoDirty();
            },
          }),
        );

    const requiredGroup = el(
      'div',
      { className: 'packs-field-group is-required' },
      el(
        'div',
        { className: 'packs-group-head' },
        el('span', { className: 'packs-req-badge is-req' }, '必填'),
        el('span', { className: 'packs-group-title' }, '核心上架必填资料'),
        el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '标题、类目与核心属性'),
      ),
      el(
        'div',
        { className: 'dash-form-grid' },
        el(
          'label',
          { className: 'dash-field dash-field-full' },
          el(
            'span',
            { className: 'dash-field-label packs-label-row' },
            el('span', null, el('span', { className: 'packs-star' }, '*'), `${platInfo.label} 专属标题`),
            titleCountEl,
          ),
          el('input', {
            type: 'text',
            className: 'dash-input',
            placeholder: `请输入 ${platInfo.label} 商品标题`,
            value: draft.title,
            onInput: (e) => {
              draft.title = e.target.value;
              titleCountEl.textContent = `${draft.title.length}/60 字`;
              markInfoDirty();
            },
          }),
        ),
        categoryField.element,
        brandFieldNode,
        el(
          'label',
          { className: 'dash-field' },
          el(
            'span',
            { className: 'dash-field-label' },
            el('span', { className: 'packs-star' }, '*'),
            '型号 / 货号',
          ),
          el('input', {
            type: 'text',
            className: 'dash-input dash-mono',
            placeholder: '例如：BCT0208',
            value: draft.attributes['型号'] || '',
            onInput: (e) => {
              draft.attributes['型号'] = e.target.value;
              markInfoDirty();
            },
          }),
        ),
      ),
    );

    const optionalGroup = el(
      'div',
      { className: 'packs-field-group is-optional' },
      el(
        'div',
        { className: 'packs-group-head' },
        el('span', { className: 'packs-req-badge is-opt' }, '选填'),
        el('span', { className: 'packs-group-title' }, '经营参考与类目扩展属性'),
        el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '按类目要求补充材质、尺寸、容量、适配范围等'),
      ),
      el(
        'div',
        { className: 'dash-form-grid' },
        el(
          'label',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, '独立定价参考（活动价）'),
          el('input', {
            type: 'number',
            step: '0.01',
            className: 'dash-input',
            placeholder: '手工填写，严禁 AI 编造',
            value: draft.activity_price,
            onInput: (e) => {
              draft.activity_price = e.target.value;
              if (pddPriceHelper) pddPriceHelper.update(draft.activity_price);
              markInfoDirty();
            },
          }),
        ),
        el(
          'label',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, '库存策略'),
          el(
            'select',
            {
              className: 'dash-select',
              value: draft.inventory_strategy,
              onChange: (e) => {
                draft.inventory_strategy = e.target.value;
                markInfoDirty();
              },
            },
            el('option', { value: 'fixed_100', selected: draft.inventory_strategy === 'fixed_100' }, '固定预设 100 件'),
            el('option', { value: 'fixed_50', selected: draft.inventory_strategy === 'fixed_50' }, '固定预设 50 件'),
            el('option', { value: 'manual_per_sku', selected: draft.inventory_strategy === 'manual_per_sku' }, '按 SKU 独立手工指定'),
          ),
        ),
        ...OPTIONAL_ATTR_PRESETS.map((preset) =>
          el(
            'label',
            { className: 'dash-field' },
            el('span', { className: 'dash-field-label' }, preset.key),
            el('input', {
              type: 'text',
              className: 'dash-input',
              placeholder: preset.placeholder,
              value: draft.attributes[preset.key] || '',
              onInput: (e) => {
                draft.attributes[preset.key] = e.target.value;
                markInfoDirty();
              },
            }),
          ),
        ),
        ...extraAttrKeys.map((attrKey) =>
          el(
            'div',
            { className: 'dash-field' },
            el(
              'span',
              { className: 'dash-field-label packs-label-row' },
              el('span', null, attrKey),
              el(
                'button',
                {
                  type: 'button',
                  className: 'packs-inline-del',
                  onClick: () => {
                    delete draft.attributes[attrKey];
                    infoDirty = true;
                    render();
                  },
                },
                '移除',
              ),
            ),
            el('input', {
              type: 'text',
              className: 'dash-input',
              value: String(draft.attributes[attrKey] ?? ''),
              onInput: (e) => {
                draft.attributes[attrKey] = e.target.value;
                markInfoDirty();
              },
            }),
          ),
        ),
        el(
          'label',
          { className: 'dash-field dash-field-full' },
          el('span', { className: 'dash-field-label' }, '平台备注'),
          el('input', {
            type: 'text',
            className: 'dash-input',
            placeholder: '选填：记录平台差异化说明或人工核对备注',
            value: draft.notes,
            onInput: (e) => {
              draft.notes = e.target.value;
              markInfoDirty();
            },
          }),
        ),
      ),
      pddPriceHelper ? pddPriceHelper.element : null,
      el(
        'div',
        { className: 'packs-add-attr-row' },
        el('input', {
          type: 'text',
          className: 'dash-input dash-input-sm',
          placeholder: '新增自定义属性名（如：防水等级）',
          onInput: (e) => {
            customAttrKey = e.target.value;
          },
        }),
        el('input', {
          type: 'text',
          className: 'dash-input dash-input-sm',
          placeholder: '属性值（如：防泼水）',
          onInput: (e) => {
            customAttrVal = e.target.value;
          },
        }),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm',
            onClick: () => {
              const k = String(customAttrKey || '').trim();
              if (!k) return;
              draft.attributes[k] = String(customAttrVal || '').trim();
              infoDirty = true;
              render();
            },
          },
          '+ 添加属性',
        ),
      ),
    );

    const hasInfoUpdate = sectionChanges.length > 0;
    return el(
      'section',
      {
        className: `dash-card packs-section ${hasInfoUpdate ? 'has-update-alert' : ''}`,
        dataset: { section: 'info' },
      },
      el(
        'div',
        { className: 'packs-section-header' },
        el(
          'div',
          { className: 'packs-section-title-wrap' },
          el('span', { className: 'packs-step-num' }, '1'),
          el('h3', { className: 'dash-card-heading' }, '商品资料'),
          renderSectionUpdateTag(sectionChanges),
          el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '必填项与选填项分离，按当前平台独立保存'),
        ),
      ),
      requiredGroup,
      optionalGroup,
    );
  }

  /**
   * 区块 2：主图、SKU 图与 SKU 资料（支持信息浏览态与编辑态）
   */
  function renderMainAndSkuSection(draft, { editable = true, sectionChanges = [] } = {}) {
    const allAssets = Array.isArray(product?.assets) ? product.assets : [];
    const activeAssets = allAssets.filter((a) => a && a.disposition !== 'exclude');

    const main1x1 = sortByPosition(activeAssets.filter((a) => a.role === 'main'));
    const main3x4 = sortByPosition(activeAssets.filter((a) => a.role === 'main_3x4'));
    const skuAssets = sortByPosition(activeAssets.filter((a) => a.role === 'sku'));
    const videoAssets = sortByPosition(activeAssets.filter((a) => a.role === 'video'));
    const videoExplainAssets = sortByPosition(activeAssets.filter((a) => a.role === 'video_explain'));

    const skuImgBySpec = new Map();
    for (const a of skuAssets) {
      const sp = String(a.sku_spec || a.spec || '').trim();
      if (sp && !skuImgBySpec.has(sp)) skuImgBySpec.set(sp, a);
    }

    function toLightboxItems(items, groupLabel) {
      return items.map((asset, idx) => ({
        type: asset.role === 'video' ? 'video' : 'image',
        url: getAssetPreviewUrl(asset, resolveMediaUrl),
        sha256: asset.sha256 || '',
        filename: asset.filename || '',
        title: `${groupLabel} #${idx + 1}${asset.filename ? ` · ${asset.filename}` : ''}`,
        subtitle: getAssetDimText(asset),
      }));
    }

    function renderThumbStrip(title, subtitle, items, { checkMainMin = false } = {}) {
      if (items.length === 0) return null;
      const lbItems = toLightboxItems(items, title);
      return el(
        'div',
        { className: 'packs-media-block' },
        el(
          'div',
          { className: 'packs-media-head' },
          el('strong', null, `${title} (${items.length})`),
          subtitle ? el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, subtitle) : null,
          el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '· 点击图片可放大查看'),
        ),
        el(
          'div',
          { className: 'packs-thumb-grid' },
          ...items.map((asset, idx) => {
            const url = getAssetPreviewUrl(asset, resolveMediaUrl);
            const w = Number(asset.width) || 0;
            const h = Number(asset.height) || 0;
            const tooSmall = checkMainMin && w > 0 && h > 0 && Math.min(w, h) < 800;
            const imgNode =
              url || asset.sha256
                ? el('img', {
                    ...(url ? { src: url } : {}),
                    alt: asset.filename || `#${idx + 1}`,
                    loading: 'lazy',
                  })
                : el('div', { className: 'packs-thumb-placeholder' }, `#${idx + 1}`);
            if (imgNode.tagName === 'IMG') {
              attachLocalMediaFallback(imgNode, {
                url,
                sha256: asset.sha256 || '',
                loadLocalMediaUrl,
              });
            }
            const openThumbLightbox = () =>
              openMediaLightbox({
                items: lbItems,
                startIndex: idx,
                loadLocalMediaUrl,
              });
            return el(
              'div',
              {
                className: `packs-thumb-card is-zoomable ${tooSmall ? 'is-warn' : ''}`,
                role: 'button',
                tabindex: '0',
                'aria-label': `放大查看 ${asset.filename || `${title} #${idx + 1}`}`,
                title: '点击放大查看',
                onClick: openThumbLightbox,
                onKeydown: (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault?.();
                    openThumbLightbox();
                  }
                },
              },
              el(
                'div',
                { className: 'packs-thumb-media' },
                imgNode,
                el('span', { className: 'packs-thumb-index dash-mono' }, `#${idx + 1}`),
              ),
              el(
                'div',
                { className: 'packs-thumb-meta dash-mono' },
                el('span', null, getAssetDimText(asset)),
                checkMainMin
                  ? el('span', { className: tooSmall ? 'packs-dim-bad' : 'packs-dim-ok' }, tooSmall ? '<800' : '✓')
                  : null,
              ),
            );
          }),
        ),
      );
    }

    // SKU 资料表（含 SKU 缩略图 + 原始资料 + 当前平台可修改资料 + 手动保存）
    const isPdd = activePlatform === 'pdd';
    const coreSkus = getActiveCoreSkus();
    const draftSkus = Array.isArray(draft.skus) ? draft.skus : [];
    const draftByKey = new Map();
    for (const item of draftSkus) {
      if (!item || typeof item !== 'object') continue;
      if (item.sku_id) draftByKey.set(String(item.sku_id), item);
      if (item.spec) draftByKey.set(String(item.spec), item);
    }
    const draftPrices = draft.sku_prices && typeof draft.sku_prices === 'object' ? draft.sku_prices : {};
    const draftCodes =
      draft.sku_merchant_codes && typeof draft.sku_merchant_codes === 'object'
        ? draft.sku_merchant_codes
        : {};
    const draftStocks = draft.sku_stocks && typeof draft.sku_stocks === 'object' ? draft.sku_stocks : {};

    const hasSpecTaggedSkuImgs = skuAssets.some((a) => String(a?.sku_spec || a?.spec || '').trim());
    const aiSkuDisplayMap =
      draft?.ai_confirmed_patch?.sku_display_updates &&
      typeof draft.ai_confirmed_patch.sku_display_updates === 'object'
        ? draft.ai_confirmed_patch.sku_display_updates
        : {};
    const skuRows = coreSkus.map((s, idx) => {
      const skuId = String(s.sku_id || `sku_${idx + 1}`);
      const spec = String(s.spec || s.spec_label || `规格 ${idx + 1}`);
      const dEntry = draftByKey.get(skuId) || draftByKey.get(spec) || {};
      const aiDisp = typeof aiSkuDisplayMap[skuId] === 'string'
        ? aiSkuDisplayMap[skuId].trim()
        : (typeof aiSkuDisplayMap[spec] === 'string' ? aiSkuDisplayMap[spec].trim() : '');
      const displayName = String(dEntry.display_name || aiDisp || spec).trim();
      const origCurrentPrice = s.source_current_price ?? s.current_price ?? '';
      const origOriginalPrice = s.source_original_price ?? s.original_price ?? '';
      const origStock = s.stock ?? '';
      const origCode = String(s.merchant_code || '').trim();
      const matchedImg =
        skuImgBySpec.get(spec) || (!hasSpecTaggedSkuImgs ? skuAssets[idx] || null : null);

      return {
        sku_id: skuId,
        spec,
        display_name: displayName,
        imgUrl: matchedImg ? getAssetPreviewUrl(matchedImg, resolveMediaUrl) : '',
        imgSha256: matchedImg?.sha256 || '',
        imgDim: matchedImg ? getAssetDimText(matchedImg) : '',
        imgFilename: matchedImg?.filename || '',
        origCurrentPrice: origCurrentPrice === null || origCurrentPrice === undefined ? '' : String(origCurrentPrice),
        origOriginalPrice: origOriginalPrice === null || origOriginalPrice === undefined ? '' : String(origOriginalPrice),
        origStock: origStock === null || origStock === undefined ? '' : String(origStock),
        origMerchantCode: origCode,
        merchant_code: String(dEntry.merchant_code ?? draftCodes[skuId] ?? origCode ?? '').trim(),
        price: String(dEntry.price ?? draftPrices[skuId] ?? draftPrices[spec] ?? ''),
        single_price: String(dEntry.single_price ?? ''),
        stock: String(dEntry.stock ?? draftStocks[skuId] ?? ''),
      };
    });

    let skuDirty = false;
    let skuMsg = '';
    let skuMsgTone = '';

    const skuStatusEl = el('div', { className: 'ai-sku-review-status', style: { display: 'none' } }, '');

    const syncSkuFooter = () => {
      if (skuDirty) {
        if (skuMsgTone !== 'err') {
          floatingError = '';
        }
        packPendingByPlatform[activePlatform] = true;
        activeFloatingSync?.();
      }
      if (skuMsgTone === 'err' && skuMsg) {
        skuStatusEl.style.display = 'block';
        skuStatusEl.className = 'ai-sku-review-status is-err';
        skuStatusEl.textContent = skuMsg;
      } else {
        skuStatusEl.style.display = 'none';
        skuStatusEl.textContent = '';
      }
    };

    const rowUpdaters = [];
    const displayNameInputs = [];

    async function commitSkuTable() {
      skuMsg = '';
      skuMsgTone = '';
      if (skuRows.length === 0) {
        syncSkuFooter();
        return { ok: true, savedDraft: false };
      }
      for (const r of skuRows) {
        if (isPdd) {
          const effSpec = String(r.display_name || r.spec || '').trim();
          const forbiddenHits = pddSkuForbiddenHits(effSpec);
          if (forbiddenHits.length > 0) {
            skuMsg = `规格「${effSpec}」包含拼多多禁用字符${forbiddenHits.join('')}（发布页会被拒绝清空），请移除这些字符后再保存`;
            skuMsgTone = 'err';
            syncSkuFooter();
            return { ok: false, error: skuMsg };
          }
          if (effSpec.length > PDD_SKU_SPEC_MAX_LEN) {
            skuMsg = `规格「${effSpec}」共 ${effSpec.length} 字，超出拼多多 ${PDD_SKU_SPEC_MAX_LEN} 字上限（发布页会被清空），请缩短至 ≤${PDD_SKU_SPEC_MAX_LEN} 字`;
            skuMsgTone = 'err';
            syncSkuFooter();
            return { ok: false, error: skuMsg };
          }
        }
        const code = String(r.merchant_code || '').trim();
        if (code && !MERCHANT_CODE_RE.test(code)) {
          skuMsg = `规格「${r.spec}」商家编码格式不规范（2~64 位字母/数字/._-）`;
          skuMsgTone = 'err';
          syncSkuFooter();
          return { ok: false, error: skuMsg };
        }
        const pRaw = String(r.price || '').trim();
        if (pRaw && (!Number.isFinite(Number(pRaw)) || Number(pRaw) <= 0)) {
          skuMsg = `规格「${r.spec}」售价必须为大于 0 的数字`;
          skuMsgTone = 'err';
          syncSkuFooter();
          return { ok: false, error: skuMsg };
        }
        const spRaw = String(r.single_price || '').trim();
        if (spRaw && (!Number.isFinite(Number(spRaw)) || Number(spRaw) <= 0)) {
          skuMsg = `规格「${r.spec}」单买价必须为大于 0 的数字`;
          skuMsgTone = 'err';
          syncSkuFooter();
          return { ok: false, error: skuMsg };
        }
        const stRaw = String(r.stock ?? '').trim();
        if (stRaw && (!Number.isInteger(Number(stRaw)) || Number(stRaw) < 0)) {
          skuMsg = `规格「${r.spec}」库存必须为非负整数`;
          skuMsgTone = 'err';
          syncSkuFooter();
          return { ok: false, error: skuMsg };
        }
      }
      await handleSaveSkuReview({ platform: activePlatform, rows: skuRows });
      for (let i = 0; i < skuRows.length; i += 1) {
        skuRows[i].origMerchantCode = String(skuRows[i].merchant_code || '').trim();
        rowUpdaters[i]?.();
      }
      skuDirty = false;
      syncSkuFooter();
      return { ok: true, savedDraft: true };
    }

    if (editable) {
      activeSkuCommitter = commitSkuTable;
      activeSkuIsDirty = () => skuDirty;
    }

    const skuLightboxItems = skuRows
      .filter((r) => r.imgUrl || r.imgSha256)
      .map((r) => ({
        type: 'image',
        url: r.imgUrl,
        sha256: r.imgSha256,
        filename: r.imgFilename || `${r.spec || 'sku'}.jpg`,
        title: `SKU 图 · ${r.spec}${r.imgFilename ? ` · ${r.imgFilename}` : ''}`,
        subtitle: r.imgDim,
      }));

    const skuTableBody = skuRows.map((row) => {
      const stateTagEl = el('span', { className: 'dash-tag' }, '');
      const origCodeEl = el('span', { className: 'ai-mono' }, '');
      const specNameEl = el('div', null, '');
      const specLenWarnEl = el('div', { className: 'dash-tag tag-err dash-mono', style: { marginTop: '3px' } }, '');
      const updateRow = () => {
        origCodeEl.textContent = row.origMerchantCode || '缺失';
        origCodeEl.className = row.origMerchantCode ? 'ai-mono' : 'ai-sku-missing';
        const effSpec = String(row.display_name || row.spec || '').trim();
        specNameEl.textContent = effSpec;
        const forbiddenHits = isPdd ? pddSkuForbiddenHits(effSpec) : [];
        const hasForbiddenBracket = forbiddenHits.length > 0;
        const specTooLong = isPdd && effSpec.length > PDD_SKU_SPEC_MAX_LEN;
        const specErrParts = [];
        if (hasForbiddenBracket) specErrParts.push(`含禁用字符${forbiddenHits.join('')}`);
        if (specTooLong) specErrParts.push(`超20字上限 (${effSpec.length}/${PDD_SKU_SPEC_MAX_LEN})`);
        if (specErrParts.length > 0) {
          specLenWarnEl.style.display = '';
          specLenWarnEl.textContent = `拼多多违规：${specErrParts.join(' · ')}`;
        } else {
          specLenWarnEl.style.display = 'none';
          specLenWarnEl.textContent = '';
        }
        const missing = [];
        if (hasForbiddenBracket) missing.push(`含${forbiddenHits.join('')}`);
        if (specTooLong) missing.push(`规格超${PDD_SKU_SPEC_MAX_LEN}字`);
        const code = String(row.merchant_code || '').trim();
        if (!code || !MERCHANT_CODE_RE.test(code)) missing.push('编码');
        const p = Number(row.price);
        if (String(row.price || '').trim() === '' || !Number.isFinite(p) || p <= 0) missing.push('售价');
        const st = String(row.stock ?? '').trim();
        if (st === '' || !Number.isInteger(Number(st)) || Number(st) < 0) missing.push('库存');
        const hasSpecErr = hasForbiddenBracket || specTooLong;
        stateTagEl.className = `dash-tag ${missing.length === 0 ? 'tag-ok' : (hasSpecErr ? 'tag-err' : 'tag-warn')}`;
        stateTagEl.textContent = missing.length === 0 ? '✓ 齐备' : `待处理：${missing.join('/')}`;
      };
      rowUpdaters.push(updateRow);
      updateRow();

      const priceParts = [];
      if (row.origCurrentPrice) priceParts.push(`现价 ¥${row.origCurrentPrice}`);
      if (row.origOriginalPrice && row.origOriginalPrice !== row.origCurrentPrice) {
        priceParts.push(`原价 ¥${row.origOriginalPrice}`);
      }

      const skuImgNode =
        row.imgUrl || row.imgSha256
          ? (() => {
              const openSkuThumbLightbox = () => {
                const lbIdx = skuLightboxItems.findIndex(
                  (it) =>
                    (row.imgSha256 && it.sha256 === row.imgSha256) ||
                    (row.imgUrl && it.url === row.imgUrl),
                );
                openMediaLightbox({
                  items: skuLightboxItems,
                  startIndex: lbIdx >= 0 ? lbIdx : 0,
                  loadLocalMediaUrl,
                });
              };
              const img = el('img', {
                ...(row.imgUrl ? { src: row.imgUrl } : {}),
                alt: row.spec,
                title: '点击放大查看 SKU 图',
                className: 'packs-sku-thumb is-zoomable',
                role: 'button',
                tabindex: '0',
                loading: 'lazy',
                onClick: openSkuThumbLightbox,
                onKeydown: (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault?.();
                    openSkuThumbLightbox();
                  }
                },
              });
              attachLocalMediaFallback(img, {
                url: row.imgUrl,
                sha256: row.imgSha256,
                loadLocalMediaUrl,
              });
              return img;
            })()
          : el('div', { className: 'packs-sku-thumb is-empty' }, '无图');

      return el(
        'tr',
        null,
        el('td', { className: 'packs-sku-img-cell' }, skuImgNode),
        el(
          'td',
          { className: 'ai-sku-spec-cell' },
          specNameEl,
          row.display_name && row.display_name !== row.spec
            ? el('div', { className: 'dash-muted', style: { fontSize: '12px' } }, `原规格：${row.spec}`)
            : null,
          specLenWarnEl,
          row.imgDim ? el('div', { className: 'dash-muted dash-mono', style: { fontSize: '12px' } }, row.imgDim) : null,
        ),
        el(
          'td',
          { className: 'ai-sku-orig-cell' },
          el(
            'div',
            { className: 'ai-sku-orig-line' },
            el('span', { className: 'ai-sku-orig-k' }, '采集价：'),
            el('span', { className: 'ai-mono' }, priceParts.length ? priceParts.join(' / ') : '—'),
          ),
          el(
            'div',
            { className: 'ai-sku-orig-line' },
            el('span', { className: 'ai-sku-orig-k' }, '原库存：'),
            el('span', { className: 'ai-mono' }, row.origStock || '—'),
          ),
          el(
            'div',
            { className: 'ai-sku-orig-line' },
            el('span', { className: 'ai-sku-orig-k' }, '库内编码：'),
            origCodeEl,
          ),
        ),
        editable
          ? el(
              'td',
              { className: 'ai-sku-edit-cell' },
              el(
                'div',
                { className: 'ai-sku-edit-grid' },
                isPdd
                  ? (() => {
                      const dispInp = el('input', {
                        type: 'text',
                        className: 'dash-input dash-input-sm',
                        placeholder: `去掉 ;；【】（）， 且不超过 ${PDD_SKU_SPEC_MAX_LEN} 字`,
                        value: row.display_name,
                        dataset: { packSkuField: 'display_name', skuSpec: row.spec },
                        onInput: (e) => {
                          row.display_name = e.target.value;
                          skuDirty = true;
                          skuMsgTone = '';
                          updateRow();
                          syncSkuFooter();
                        },
                      });
                      displayNameInputs.push({ row, input: dispInp, updateRow });
                      return el(
                        'label',
                        { className: 'ai-sku-field' },
                        el('span', { className: 'ai-sku-field-label' }, `拼多多规格名 (不含 ;；【】（），· ≤${PDD_SKU_SPEC_MAX_LEN}字) *`),
                        dispInp,
                      );
                    })()
                  : null,
                el(
                  'label',
                  { className: 'ai-sku-field' },
                  el('span', { className: 'ai-sku-field-label' }, '商家编码 *'),
                  el('input', {
                    type: 'text',
                    className: 'dash-input dash-input-sm dash-mono',
                    placeholder: '必填商家编码',
                    value: row.merchant_code,
                    dataset: { packSkuField: 'merchant_code', skuSpec: row.spec },
                    onInput: (e) => {
                      row.merchant_code = e.target.value;
                      skuDirty = true;
                      skuMsgTone = '';
                      updateRow();
                      syncSkuFooter();
                    },
                  }),
                ),
                el(
                  'label',
                  { className: 'ai-sku-field' },
                  el('span', { className: 'ai-sku-field-label' }, isPdd ? '拼单价 (¥) *' : '平台售价 (¥) *'),
                  el('input', {
                    type: 'text',
                    inputmode: 'decimal',
                    className: 'dash-input dash-input-sm dash-mono',
                    placeholder: '手工填写',
                    value: row.price,
                    dataset: { packSkuField: 'price', skuSpec: row.spec },
                    onInput: (e) => {
                      row.price = e.target.value;
                      skuDirty = true;
                      skuMsgTone = '';
                      updateRow();
                      syncSkuFooter();
                    },
                  }),
                ),
                isPdd
                  ? el(
                      'label',
                      { className: 'ai-sku-field' },
                      el('span', { className: 'ai-sku-field-label' }, '单买价 (¥)'),
                      el('input', {
                        type: 'text',
                        inputmode: 'decimal',
                        className: 'dash-input dash-input-sm dash-mono',
                        placeholder: '留空 = 拼单价 + 1',
                        value: row.single_price,
                        dataset: { packSkuField: 'single_price', skuSpec: row.spec },
                        onInput: (e) => {
                          row.single_price = e.target.value;
                          skuDirty = true;
                          skuMsgTone = '';
                          syncSkuFooter();
                        },
                      }),
                    )
                  : null,
                el(
                  'label',
                  { className: 'ai-sku-field' },
                  el('span', { className: 'ai-sku-field-label' }, '平台库存 *'),
                  el('input', {
                    type: 'text',
                    inputmode: 'numeric',
                    className: 'dash-input dash-input-sm dash-mono',
                    placeholder: '手工填写',
                    value: row.stock,
                    dataset: { packSkuField: 'stock', skuSpec: row.spec },
                    onInput: (e) => {
                      row.stock = e.target.value;
                      skuDirty = true;
                      skuMsgTone = '';
                      updateRow();
                      syncSkuFooter();
                    },
                  }),
                ),
              ),
            )
          : el(
              'td',
              { className: 'packs-sku-ro-cell' },
              el(
                'div',
                { className: 'packs-sku-ro-grid' },
                el(
                  'div',
                  { className: 'packs-sku-ro-item' },
                  el('span', { className: 'packs-sku-ro-k' }, '商家编码：'),
                  el(
                    'span',
                    { className: row.merchant_code ? 'ai-mono' : 'ai-sku-missing' },
                    row.merchant_code || '未填写',
                  ),
                ),
                el(
                  'div',
                  { className: 'packs-sku-ro-item' },
                  el('span', { className: 'packs-sku-ro-k' }, isPdd ? '拼单价：' : '平台售价：'),
                  el(
                    'span',
                    { className: row.price ? 'ai-mono' : 'ai-sku-missing' },
                    row.price ? `¥${row.price}` : '未填写',
                  ),
                ),
                isPdd && (row.single_price || pddMoneyPlusOne(row.price))
                  ? el(
                      'div',
                      { className: 'packs-sku-ro-item' },
                      el('span', { className: 'packs-sku-ro-k' }, '单买价：'),
                      el(
                        'span',
                        { className: 'ai-mono' },
                        row.single_price
                          ? `¥${row.single_price}`
                          : `¥${pddMoneyPlusOne(row.price)}（默认）`,
                      ),
                    )
                  : null,
                el(
                  'div',
                  { className: 'packs-sku-ro-item' },
                  el('span', { className: 'packs-sku-ro-k' }, '平台库存：'),
                  el(
                    'span',
                    { className: row.stock !== '' ? 'ai-mono' : 'ai-sku-missing' },
                    row.stock !== '' ? row.stock : '未填写',
                  ),
                ),
              ),
            ),
        el('td', { className: 'ai-sku-state-cell' }, stateTagEl),
      );
    });

    if (editable) {
      syncSkuFooter();
    }

    const hasMainSkuUpdate = sectionChanges.length > 0;
    return el(
      'section',
      {
        className: `dash-card packs-section ${hasMainSkuUpdate ? 'has-update-alert' : ''}`,
        dataset: { section: 'main_and_sku' },
      },
      el(
        'div',
        { className: 'packs-section-header' },
        el(
          'div',
          { className: 'packs-section-title-wrap' },
          el('span', { className: 'packs-step-num' }, '2'),
          el('h3', { className: 'dash-card-heading' }, '主图、SKU 图与 SKU 资料'),
          renderSectionUpdateTag(sectionChanges),
          el(
            'span',
            { className: 'dash-muted', style: { fontSize: '12px' } },
            editable
              ? '主图默认沿用原始顺序；SKU 图与价格/编码/库存逐行核对'
              : '主图与 SKU 图点击可放大预览；点击右上角「编辑」可修改价格、编码与库存',
          ),
        ),
        editable && onOpenDam
          ? el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm',
                onClick: () => onOpenDam(),
              },
              '管理原始素材 →',
            )
          : null,
      ),
      renderThumbStrip('1:1 主图', '按原始采集顺序，需 ≥800×800px', main1x1, { checkMainMin: true }),
      renderThumbStrip('3:4 主图', '按原始采集顺序', main3x4),
      main1x1.length === 0 && main3x4.length === 0
        ? el('div', { className: 'dash-empty', style: { padding: '14px' } }, '当前暂无在用主图，请前往原始素材库检查或补充上传。')
        : null,
      el(
        'div',
        { className: 'packs-sku-block' },
        el(
          'div',
          { className: 'packs-media-head' },
          el('strong', null, `SKU 图与 SKU 资料 (${skuRows.length})`),
          el(
            'span',
            { className: 'dash-muted', style: { fontSize: '12px' } },
            editable
              ? '点击 SKU 图可放大查看；AI 整理会自动将已采集编码/原价/库存写入空项（不覆盖已手改项）'
              : '点击 SKU 图可放大查看',
          ),
          editable && isPdd && skuRows.some((r) => PDD_SKU_FORBIDDEN_CHAR_RE.test(String(r.display_name || r.spec || '')))
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm packs-strip-brackets-btn',
                  style: { marginLeft: 'auto' },
                  title: '一键把拼多多规格名中的禁用字符 ;；【】（）， 改为空格，确认后点击保存生效',
                  onClick: () => {
                    let changed = 0;
                    for (const item of displayNameInputs) {
                      const raw = String(item.row.display_name || item.row.spec || '');
                      if (!PDD_SKU_FORBIDDEN_CHAR_RE.test(raw)) continue;
                      const cleaned = stripPddSkuForbiddenChars(raw);
                      item.row.display_name = cleaned;
                      item.input.value = cleaned;
                      item.updateRow();
                      changed += 1;
                    }
                    if (changed > 0) {
                      skuDirty = true;
                      skuMsgTone = '';
                      syncSkuFooter();
                    }
                  },
                },
                '一键去除禁用字符',
              )
            : null,
          editable && skuRows.length > 0
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  style:
                    isPdd && skuRows.some((r) => PDD_SKU_FORBIDDEN_CHAR_RE.test(String(r.display_name || r.spec || '')))
                      ? {}
                      : { marginLeft: 'auto' },
                  title: '将左栏已采集的编码、原价、原库存一键填入当前平台空白项（不覆盖已填项）',
                  onClick: async () => {
                    const seeded = await syncCollectedSkuFactsToDraft(activePlatform);
                    notice = seeded.filledFields > 0
                      ? { tone: 'ok', text: `已将 ${seeded.filledSkus} 条 SKU 的已采集编码/原价/库存填入当前平台草稿（共 ${seeded.filledFields} 项）` }
                      : { tone: 'ok', text: '当前平台 SKU 编码/售价/库存均已填写，无需重复填入' };
                    render();
                  },
                },
                '填入采集编码/原价/库存',
              )
            : null,
        ),
        isPdd
          ? el(
              'div',
              { className: 'dash-muted', style: { fontSize: '12px', margin: '4px 0 8px' } },
              `拼多多默认定价：单买价 = 拼单价 + 1；商品参考价 = 最高单买价 + 1${
                pddReferencePricePreview(skuRows) ? `（当前 ¥${pddReferencePricePreview(skuRows)}）` : ''
              }`,
            )
          : null,
        skuRows.length === 0
          ? el('div', { className: 'dash-empty', style: { padding: '14px' } }, '当前商品暂无启用中的 SKU。')
          : el(
              'div',
              { className: 'packs-sku-table-wrap' },
              el(
                'table',
                { className: 'dash-table dash-table-compact ai-sku-review-table' },
                el(
                  'thead',
                  null,
                  el(
                    'tr',
                    null,
                    el('th', null, 'SKU 图'),
                    el('th', null, '规格名'),
                    el('th', null, '原始资料（来源采集）'),
                    el('th', null, editable ? '当前平台资料（可直接修改）' : '当前平台资料'),
                    el('th', null, '状态'),
                  ),
                ),
                el('tbody', null, ...skuTableBody),
              ),
              editable ? skuStatusEl : null,
            ),
      ),
      // SKU 下方独立视频区域（拼多多支持双槽位：商品视频 + 商品讲解视频 9:16）
      el(
        'div',
        { className: 'packs-video-block', dataset: { block: 'video_area' } },
        el(
          'div',
          { className: 'packs-media-head' },
          el('strong', null, `商品视频 (${videoAssets.length})`),
          el(
            'span',
            { className: 'dash-muted', style: { fontSize: '12px' } },
            isPdd
              ? '轮播首位 · 时长 ≤60秒 · 比例 1:1 / 16:9 / 3:4（支持播放、下载与放大播放）'
              : '按本地库实有视频映射，支持直接播放与放大播放',
          ),
        ),
        videoAssets.length === 0
          ? el(
              'div',
              { className: 'packs-video-empty' },
              el('span', { className: 'dash-muted' }, '当前商品暂无视频素材（发布时将保持留空，绝不伪造）。'),
              editable && onOpenDam
                ? el(
                    'button',
                    {
                      type: 'button',
                      className: 'dash-btn dash-btn-sm',
                      onClick: () => onOpenDam(),
                    },
                    '去素材库上传视频 →',
                  )
                : null,
            )
          : el(
              'div',
              { className: 'packs-video-grid' },
              ...videoAssets.map((asset, idx) => {
                const url = getAssetPreviewUrl(asset, resolveMediaUrl);
                const sizeMb =
                  Number(asset.size_bytes) > 0
                    ? `${(Number(asset.size_bytes) / (1024 * 1024)).toFixed(2)} MB`
                    : '';
                const vcomp = asset.video_compliance || null;
                const pddMainOk = vcomp?.probed ? Boolean(vcomp.pdd_main?.ok) : null;
                const videoEl = el('video', {
                  ...(url ? { src: url } : {}),
                  controls: true,
                  playsinline: true,
                  preload: 'metadata',
                  className: 'packs-video-player',
                });
                attachLocalMediaFallback(videoEl, {
                  url,
                  sha256: asset.sha256 || '',
                  loadLocalMediaUrl,
                });
                const videoLbItems = toLightboxItems(videoAssets, '商品视频');
                return el(
                  'div',
                  { className: 'packs-video-card' },
                  videoEl,
                  el(
                    'div',
                    { className: 'packs-video-meta' },
                    el(
                      'div',
                      { className: 'packs-video-name' },
                      el('span', { className: 'dash-mono' }, `#${idx + 1}`),
                      el('span', { className: 'packs-video-fn', title: asset.filename || '' }, asset.filename || '商品视频'),
                      isPdd && pddMainOk !== null
                        ? el(
                            'span',
                            { className: `dash-tag ${pddMainOk ? 'tag-ok' : 'tag-warn'}` },
                            pddMainOk ? '合规 ✓' : `⚠ ${vcomp?.pdd_main?.issues?.[0] || '需适配'}`,
                          )
                        : null,
                      sizeMb ? el('span', { className: 'dash-muted dash-mono' }, sizeMb) : null,
                    ),
                    el(
                      'div',
                      { className: 'packs-video-actions' },
                      el(
                        'button',
                        {
                          type: 'button',
                          className: 'dash-btn dash-btn-sm packs-video-dl-btn',
                          title: `下载视频 ${asset.filename || ''}`,
                          onClick: async (e) => {
                            const btn = e?.currentTarget;
                            if (btn) btn.disabled = true;
                            try {
                              await downloadMediaAsset({
                                filename: asset.filename || `商品视频_${idx + 1}.mp4`,
                                sha256: asset.sha256 || '',
                                url,
                                type: 'video',
                                loadLocalMediaUrl,
                                getCachedUrl: getCachedLocalMediaUrl,
                              });
                            } finally {
                              if (btn) btn.disabled = false;
                            }
                          },
                        },
                        svgIcon('download', { size: 13 }),
                        el('span', null, '下载'),
                      ),
                      el(
                        'button',
                        {
                          type: 'button',
                          className: 'dash-btn dash-btn-sm packs-video-zoom-btn',
                          onClick: () =>
                            openMediaLightbox({
                              items: videoLbItems,
                              startIndex: idx,
                              loadLocalMediaUrl,
                            }),
                        },
                        '放大播放',
                      ),
                    ),
                  ),
                );
              }),
            ),
      ),
      isPdd
        ? el(
            'div',
            { className: 'packs-video-block', dataset: { block: 'video_explain_area' } },
            el(
              'div',
              { className: 'packs-media-head' },
              el('strong', null, `商品讲解视频 (${videoExplainAssets.length})`),
              el(
                'span',
                { className: 'dash-muted', style: { fontSize: '12px' } },
                '拼多多享流量位 · 时长 10秒~5分钟 · 严格 9:16 竖屏（可在素材库一键由主图视频衍生）',
              ),
            ),
            videoExplainAssets.length === 0
              ? el(
                  'div',
                  { className: 'packs-video-empty' },
                  el('span', { className: 'dash-muted' }, '尚未配置 9:16 商品讲解视频（可去素材库对任意视频点「适配模板」一键生成）。'),
                  editable && onOpenDam
                    ? el(
                        'button',
                        {
                          type: 'button',
                          className: 'dash-btn dash-btn-sm',
                          onClick: () => onOpenDam(),
                        },
                        '去素材库一键生成讲解视频 →',
                      )
                    : null,
                )
              : el(
                  'div',
                  { className: 'packs-video-grid' },
                  ...videoExplainAssets.map((asset, idx) => {
                    const url = getAssetPreviewUrl(asset, resolveMediaUrl);
                    const sizeMb =
                      Number(asset.size_bytes) > 0
                        ? `${(Number(asset.size_bytes) / (1024 * 1024)).toFixed(2)} MB`
                        : '';
                    const vcomp = asset.video_compliance || null;
                    const explainOk = vcomp?.probed ? Boolean(vcomp.pdd_explain?.ok) : null;
                    const videoEl = el('video', {
                      ...(url ? { src: url } : {}),
                      controls: true,
                      playsinline: true,
                      preload: 'metadata',
                      className: 'packs-video-player',
                    });
                    attachLocalMediaFallback(videoEl, {
                      url,
                      sha256: asset.sha256 || '',
                      loadLocalMediaUrl,
                    });
                    const explainLbItems = toLightboxItems(videoExplainAssets, '商品讲解视频');
                    return el(
                      'div',
                      { className: 'packs-video-card' },
                      videoEl,
                      el(
                        'div',
                        { className: 'packs-video-meta' },
                        el(
                          'div',
                          { className: 'packs-video-name' },
                          el('span', { className: 'dash-mono' }, `#${idx + 1}`),
                          el('span', { className: 'packs-video-fn', title: asset.filename || '' }, asset.filename || '商品讲解视频'),
                          explainOk !== null
                            ? el(
                                'span',
                                { className: `dash-tag ${explainOk ? 'tag-ok' : 'tag-warn'}` },
                                explainOk ? '9:16 合规 ✓' : `⚠ ${vcomp?.pdd_explain?.issues?.[0] || '需适配'}`,
                              )
                            : null,
                          sizeMb ? el('span', { className: 'dash-muted dash-mono' }, sizeMb) : null,
                        ),
                        el(
                          'div',
                          { className: 'packs-video-actions' },
                          el(
                            'button',
                            {
                              type: 'button',
                              className: 'dash-btn dash-btn-sm packs-video-dl-btn',
                              title: `下载讲解视频 ${asset.filename || ''}`,
                              onClick: async (e) => {
                                const btn = e?.currentTarget;
                                if (btn) btn.disabled = true;
                                try {
                                  await downloadMediaAsset({
                                    filename: asset.filename || `商品讲解视频_${idx + 1}.mp4`,
                                    sha256: asset.sha256 || '',
                                    url,
                                    type: 'video',
                                    loadLocalMediaUrl,
                                    getCachedUrl: getCachedLocalMediaUrl,
                                  });
                                } finally {
                                  if (btn) btn.disabled = false;
                                }
                              },
                            },
                            svgIcon('download', { size: 13 }),
                            el('span', null, '下载'),
                          ),
                          el(
                            'button',
                            {
                              type: 'button',
                              className: 'dash-btn dash-btn-sm packs-video-zoom-btn',
                              onClick: () =>
                                openMediaLightbox({
                                  items: explainLbItems,
                                  startIndex: idx,
                                  loadLocalMediaUrl,
                                }),
                            },
                            '放大播放',
                          ),
                        ),
                      ),
                    );
                  }),
                ),
          )
        : null,
    );
  }

  /**
   * 区块 3：详情图
   */
  function renderDetailSection({ editable = true, sectionChanges = [] } = {}) {
    const allAssets = Array.isArray(product?.assets) ? product.assets : [];
    const detailAll = allAssets.filter((a) => a && a.role === 'detail');
    const detailActive = sortByPosition(detailAll.filter((a) => a.disposition !== 'exclude'));
    const excludedCount = detailAll.length - detailActive.length;
    const hasDetailUpdate = sectionChanges.length > 0;

    return el(
      'section',
      {
        className: `dash-card packs-section ${hasDetailUpdate ? 'has-update-alert' : ''}`,
        dataset: { section: 'detail_images' },
      },
      el(
        'div',
        { className: 'packs-section-header' },
        el(
          'div',
          { className: 'packs-section-title-wrap' },
          el('span', { className: 'packs-step-num' }, '3'),
          el('h3', { className: 'dash-card-heading' }, `详情图 (${detailActive.length})`),
          renderSectionUpdateTag(sectionChanges),
          excludedCount > 0
            ? el('span', { className: 'dash-tag' }, `已排除 ${excludedCount} 张`)
            : null,
          el(
            'span',
            { className: 'dash-muted', style: { fontSize: '12px' } },
            activePlatform === 'pdd'
              ? '按原始顺序排布 · 不限制高度 ≥800px · 严禁混入 SKU 图'
              : '按原始顺序排布 · 严禁混入 SKU 图',
          ),
        ),
        editable && onOpenDam
          ? el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm',
                onClick: () => onOpenDam(),
              },
              '去素材库调整 →',
            )
          : null,
      ),
      detailActive.length === 0
        ? el('div', { className: 'dash-empty', style: { padding: '16px' } }, '当前暂无在用详情图。')
        : (() => {
            const detailLbItems = detailActive.map((asset, idx) => ({
              type: 'image',
              url: getAssetPreviewUrl(asset, resolveMediaUrl),
              sha256: asset.sha256 || '',
              filename: asset.filename || '',
              title: `详情图 #${idx + 1}${asset.filename ? ` · ${asset.filename}` : ''}`,
              subtitle: getAssetDimText(asset),
            }));
            return el(
              'div',
              { className: 'packs-thumb-grid packs-detail-grid' },
              ...detailActive.map((asset, idx) => {
                const url = getAssetPreviewUrl(asset, resolveMediaUrl);
                const imgNode =
                  url || asset.sha256
                    ? el('img', {
                        ...(url ? { src: url } : {}),
                        alt: asset.filename || `详情图 #${idx + 1}`,
                        loading: 'lazy',
                      })
                    : el('div', { className: 'packs-thumb-placeholder' }, `#${idx + 1}`);
                if (imgNode.tagName === 'IMG') {
                  attachLocalMediaFallback(imgNode, {
                    url,
                    sha256: asset.sha256 || '',
                    loadLocalMediaUrl,
                  });
                }
                const openDetailLightbox = () =>
                  openMediaLightbox({
                    items: detailLbItems,
                    startIndex: idx,
                    loadLocalMediaUrl,
                  });
                return el(
                  'div',
                  {
                    className: 'packs-thumb-card is-zoomable',
                    role: 'button',
                    tabindex: '0',
                    'aria-label': `放大查看 ${asset.filename || `详情图 #${idx + 1}`}`,
                    title: '点击放大查看',
                    onClick: openDetailLightbox,
                    onKeydown: (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault?.();
                        openDetailLightbox();
                      }
                    },
                  },
                  el(
                    'div',
                    { className: 'packs-thumb-media' },
                    imgNode,
                    el('span', { className: 'packs-thumb-index dash-mono' }, `#${idx + 1}`),
                  ),
                  el(
                    'div',
                    { className: 'packs-thumb-meta dash-mono' },
                    el('span', null, getAssetDimText(asset)),
                  ),
                );
              }),
            );
          })(),
    );
  }

  async function handleAckPlatformSync(plat) {
    if (typeof onAckPlatformSync !== 'function' || ackingPlatform) return;
    const platInfo = PLATFORM_URLS[plat] || { label: plat };
    const shopId = multiShopEnabled ? activeShopIdByPlatform[plat] || '' : '';
    const activeShop = shopId
      ? (publishShopsByPlatform[plat] || []).find((s) => s.shop_id === shopId)
      : null;
    const targetLabel = activeShop?.shop_name ? `${platInfo.label}（${activeShop.shop_name}）` : platInfo.label;
    ackingPlatform = plat;
    render();
    try {
      const res = shopId ? await onAckPlatformSync(plat, shopId) : await onAckPlatformSync(plat);
      const nextSync = res?.sync_status || (res && typeof res.needs_update === 'boolean' ? res : null);
      if (nextSync) {
        syncCache[plat] = nextSync;
        if (product && typeof product === 'object') {
          product.platform_sync = {
            ...(product.platform_sync || {}),
            [plat]: nextSync,
          };
        }
        onSyncStatusLoaded?.(plat, nextSync, uploadCache[plat], packCache[plat] || null);
      }
      notice = {
        tone: 'ok',
        text: `已手动移除 ${targetLabel} 待更新标识（后续修改资料仍会自动提醒）`,
      };
    } catch (err) {
      notice = {
        tone: 'err',
        text: `移除 ${targetLabel} 待更新标识失败：${err?.message || String(err)}`,
      };
    } finally {
      ackingPlatform = '';
      render();
    }
  }

  async function handleClaimLegacyForActivePlatform(targetShopId) {
    if (typeof onClaimLegacyShops !== 'function' || !targetShopId || claimingLegacy) return;
    const targetPlat = activePlatform;
    const platInfo = PLATFORM_URLS[targetPlat] || { label: targetPlat };
    const targetShop = (publishShopsByPlatform[targetPlat] || []).find((s) => s.shop_id === targetShopId);
    claimingLegacy = true;
    render();
    try {
      await onClaimLegacyShops({ platform: targetPlat, target_shop_id: targetShopId });
      activeShopIdByPlatform[targetPlat] = targetShopId;
      notice = {
        tone: 'ok',
        text: `已将 ${platInfo.label} 历史未归属数据归属至「${targetShop?.shop_name || targetShopId}」`,
      };
      await fetchPlatformData(targetPlat, {
        refreshShops: true,
        preserveSharedDraft: mode === 'edit',
      });
    } catch (err) {
      notice = { tone: 'err', text: `归属历史数据失败：${err?.message || err}` };
    } finally {
      claimingLegacy = false;
      render();
    }
  }

  function renderUploadHistorySection(platInfo, uploads, scopedPending, currentCoreRev, activeShopName = '') {
    const list = Array.isArray(uploads) ? uploads : [];
    const visibleList = uploadsShowAll ? list : list.slice(0, 5);
    const hasMore = list.length > 5;
    const isAcking = ackingPlatform === activePlatform;
    const headingText = activeShopName
      ? `平台上传记录 · ${activeShopName} (${list.length})`
      : `平台上传记录 (${list.length})`;

    return el(
      'section',
      { className: 'dash-card packs-uploads-card', dataset: { card: 'upload_history' } },
      el(
        'div',
        { className: 'packs-section-header', style: { marginBottom: list.length > 0 ? '10px' : '6px' } },
        el(
          'div',
          { className: 'packs-section-title-wrap' },
          el('h4', { className: 'dash-sub-heading', style: { margin: '0' } }, headingText),
          scopedPending.uploadNeedsSync || scopedPending.packNeedsSync
            ? el('span', { className: 'dash-tag tag-sync-alert', title: scopedPending.summaryText }, '待更新')
            : scopedPending.hasUploaded
              ? el('span', { className: 'dash-tag tag-ok' }, '已同步最新资料')
              : el('span', { className: 'dash-tag' }, '尚未上传'),
          (scopedPending.uploadNeedsSync || scopedPending.packNeedsSync) && typeof onAckPlatformSync === 'function'
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm packs-sync-dismiss-text-btn',
                  disabled: isAcking,
                  title: '确认当前店铺已是最新，手动移除待更新标识（后续改动仍会自动提醒）',
                  dataset: { action: 'dismiss_sync_alert_history' },
                  onClick: () => void handleAckPlatformSync(activePlatform),
                },
                isAcking ? '移除中...' : '移除待更新',
              )
            : null,
        ),
        hasMore
          ? el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm',
                onClick: () => {
                  uploadsShowAll = !uploadsShowAll;
                  render();
                },
              },
              uploadsShowAll ? '仅看最近 5 次' : `展开全部 (${list.length})`,
            )
          : null,
      ),
      list.length === 0
        ? el(
            'div',
            { className: 'dash-muted', style: { fontSize: '12px' } },
            `暂无 ${platInfo.label} 上传记录。在素材空间上传素材，或在发布页执行填充 / 记录草稿回执后，系统会自动记录上传时间与目录。`,
          )
        : el(
            'div',
            { className: 'dash-table-scroll' },
            el(
              'table',
              { className: 'dash-table dash-table-compact packs-uploads-table' },
              el(
                'thead',
                null,
                el(
                  'tr',
                  null,
                  el('th', null, '上传时间'),
                  el('th', null, '操作类型'),
                  el('th', null, '店铺 / 目录'),
                  el('th', null, '资料时效'),
                  el('th', null, '数量 / 摘要'),
                  el('th', null, '状态'),
                ),
              ),
              el(
                'tbody',
                null,
                ...visibleList.map((rec) => {
                  const typeLabel = rec.upload_type_label || UPLOAD_TYPE_LABELS[rec.upload_type] || rec.upload_type || '上传';
                  const statusMeta = UPLOAD_STATUS_META[rec.status] || {
                    label: rec.status_label || rec.status || '已完成',
                    cls: 'tag-ok',
                  };
                  const shopText = rec.shop_name || rec.shop_id || '';
                  const folderText = rec.folder_name || '';
                  const locText = [shopText, folderText].filter(Boolean).join(' · ') || '—';
                  const recRev = Number(rec.core_revision || 0);
                  const versionText =
                    recRev > 0 && currentCoreRev > 0
                      ? recRev >= currentCoreRev
                        ? '当前资料'
                        : '旧版资料'
                      : '—';
                  const versionTitle =
                    recRev > 0 && currentCoreRev > 0
                      ? recRev >= currentCoreRev
                        ? '本次上传时原始资料与当前一致'
                        : '本次上传后原始资料已有新改动'
                      : '';
                  const countText =
                    rec.summary ||
                    (rec.total_count > 0
                      ? `${rec.uploaded_count}/${rec.total_count} 项${rec.failed_count > 0 ? `（失败 ${rec.failed_count}）` : ''}`
                      : '—');
                  return el(
                    'tr',
                    null,
                    el('td', { className: 'dash-mono dash-muted' }, formatUploadTime(rec.created_at)),
                    el(
                      'td',
                      null,
                      el(
                        'span',
                        { className: `dash-tag packs-upload-type-${rec.upload_type || 'other'}` },
                        typeLabel,
                      ),
                    ),
                    el('td', { className: 'dash-mono', title: locText }, locText),
                    el(
                      'td',
                      {
                        className: recRev > 0 && currentCoreRev > 0 && recRev < currentCoreRev ? 'dash-muted' : '',
                        title: versionTitle,
                      },
                      versionText,
                    ),
                    el('td', { title: formatUploadItemsTooltip(rec) }, countText),
                    el('td', null, el('span', { className: `dash-tag ${statusMeta.cls}` }, statusMeta.label)),
                  );
                }),
              ),
            ),
          ),
    );
  }

  function render() {
    withScrollPreservation(root, () => {
      clearNode(root);
    const isEditMode = mode === 'edit';
    root.className = `packs-root ${isEditMode ? 'is-edit-mode' : 'is-view-mode'}`;

    const platInfo = PLATFORM_URLS[activePlatform];
    const draft = ensureDraft(activePlatform);
    const pack = packCache[activePlatform];
    const packInner = pack?.pack && typeof pack.pack === 'object' ? pack.pack : (pack || {});
    const diag = pack?.diagnostics && typeof pack.diagnostics === 'object' ? pack.diagnostics : {};
    const mappings = mappingCache[activePlatform] || [];
    const uploads = uploadCache[activePlatform] || product?.platform_uploads?.[activePlatform] || [];
    const syncStatus = syncCache[activePlatform] || product?.platform_sync?.[activePlatform] || null;
    const activeProposal = isEditMode ? proposalsByPlatform[activePlatform] || null : null;

    const passedChecks = pack?.passed_checks || diag.passed || [];
    const rawBlockingGaps = pack?.blocking_gaps || diag.blocking || diag.blocking_issues || pack?.gaps || [];
    // 实时暴漏拼多多 SKU 规格名禁用字符【】与超 20 字硬上限问题（无论是否已重新打包，在资料准备期立刻醒目提示）
    const livePddSpecGaps = [];
    if (activePlatform === 'pdd') {
      const draftSkus = Array.isArray(draft.skus) ? draft.skus : [];
      const draftByKey = new Map();
      for (const item of draftSkus) {
        if (!item || typeof item !== 'object') continue;
        if (item.sku_id) draftByKey.set(String(item.sku_id), item);
        if (item.spec) draftByKey.set(String(item.spec), item);
      }
      const aiDispMap =
        draft?.ai_confirmed_patch?.sku_display_updates &&
        typeof draft.ai_confirmed_patch.sku_display_updates === 'object'
          ? draft.ai_confirmed_patch.sku_display_updates
          : {};
      const existingGapSig = new Set(
        rawBlockingGaps
          .filter((g) => g && typeof g === 'object' && (g.code === 'pdd_sku_spec_too_long' || g.code === 'pdd_sku_spec_forbidden_chars'))
          .map((g) => `${g.code}:${String(g.sku_id || g.spec || '')}`),
      );
      for (let i = 0; i < getActiveCoreSkus().length; i += 1) {
        const s = getActiveCoreSkus()[i];
        const sid = String(s.sku_id || `sku_${i + 1}`);
        const origSpec = String(s.spec || s.spec_label || '').trim();
        const dEnt = draftByKey.get(sid) || draftByKey.get(origSpec) || {};
        const aiDisp =
          typeof aiDispMap[sid] === 'string'
            ? aiDispMap[sid].trim()
            : (typeof aiDispMap[origSpec] === 'string' ? aiDispMap[origSpec].trim() : '');
        const effSpec = String(dEnt.display_name || aiDisp || origSpec).trim();
        if (
          PDD_SKU_FORBIDDEN_CHAR_RE.test(effSpec) &&
          !existingGapSig.has(`pdd_sku_spec_forbidden_chars:${sid}`) &&
          !existingGapSig.has(`pdd_sku_spec_forbidden_chars:${effSpec}`)
        ) {
          livePddSpecGaps.push({
            code: 'pdd_sku_spec_forbidden_chars',
            sku_id: sid,
            spec: effSpec,
            message: `SKU 规格名「${effSpec}」包含拼多多禁用字符${pddSkuForbiddenHits(effSpec).join('')}（发布页录入会被拒绝清空），请移除这些字符`,
          });
        }
        if (
          effSpec.length > PDD_SKU_SPEC_MAX_LEN &&
          !existingGapSig.has(`pdd_sku_spec_too_long:${sid}`) &&
          !existingGapSig.has(`pdd_sku_spec_too_long:${effSpec}`)
        ) {
          livePddSpecGaps.push({
            code: 'pdd_sku_spec_too_long',
            sku_id: sid,
            spec: effSpec,
            message: `SKU 规格名「${effSpec}」共 ${effSpec.length} 字，超出拼多多 ${PDD_SKU_SPEC_MAX_LEN} 字硬上限（发布页录入会被清空），请缩短至 ≤${PDD_SKU_SPEC_MAX_LEN} 字`,
          });
        }
      }
    }
    const blockingGaps = [...rawBlockingGaps, ...livePddSpecGaps];
    const currentCoreRev = Number(syncStatus?.current_core_revision || product?.revision || 0);
    const activePending = findPlatformPendingState(product, activePlatform, { pack, syncStatus });
    const activeShops = multiShopEnabled ? publishShopsByPlatform[activePlatform] || [] : [];
    const activeShopId = multiShopEnabled ? activeShopIdByPlatform[activePlatform] || '' : '';
    const activeShop = activeShopId ? activeShops.find((s) => s.shop_id === activeShopId) || null : null;
    const activeShopName = activeShop?.shop_name || '';
    const activeShopBinding = multiShopEnabled ? activeShopBindingByPlatform[activePlatform] || null : null;
    const activeShopSync = multiShopEnabled ? findShopSyncRecord(syncStatus, activeShopId) : null;
    // 选中具体店铺时，同步徽标与移除待更新动作严格作用域到该店铺；该店无独立同步态时视为未上传，绝不回退平台汇总防跨店串显
    const scopedPending = multiShopEnabled && activeShopId
      ? (activeShopSync
          ? {
              ...activePending,
              hasUploaded: Boolean(activeShopSync.has_uploaded),
              uploadCount: Number(activeShopSync.upload_count || 0),
              uploadNeedsSync: Boolean(activeShopSync.needs_update),
              needsSync: Boolean(activeShopSync.needs_update) || activePending.packNeedsSync,
              summaryText:
                String(activeShopSync.summary_text || '').trim() ||
                (activeShopSync.needs_update ? activePending.summaryText : `已同步（共 ${Number(activeShopSync.upload_count || 0)} 次上传）`),
            }
          : {
              ...activePending,
              hasUploaded: false,
              uploadCount: 0,
              uploadNeedsSync: false,
              needsSync: activePending.packNeedsSync,
              summaryText: activePending.packNeedsSync ? activePending.summaryText : '',
            })
      : activePending;
    const isCoreStale = activePending.packNeedsSync;
    const infoSectionChanges = filterSectionChanges(activePending.changes, 'info');
    const mainSkuSectionChanges = filterSectionChanges(activePending.changes, 'main_and_sku');
    const detailSectionChanges = filterSectionChanges(activePending.changes, 'detail_images');
    const isTbPlatform = activePlatform === 'tb';
    const folderName = multiShopEnabled
      ? String(draft.folder_name || activeShopBinding?.folder_name || '').trim()
      : (draft.folder_name ||
        packInner?.folder_name ||
        pack?.folder_name ||
        pack?.material_folder ||
        `${product?.specific_model || product?.model_code || coreId}`);
    const videoFolderName = isTbPlatform
      ? normalizeTbVideoFolder(
          multiShopEnabled
            ? String(draft.video_folder_name || activeShopBinding?.video_folder_name || '')
            : (draft.video_folder_name || ''),
        )
      : '';
    const activeMaterialCounts = summarizeShopMaterialCounts(packInner, product, mappings);
    const tbSpaceReadiness = isTbPlatform
      ? summarizeTbSpaceReadiness(packInner, product, mappings)
      : null;
    const tbHasVideo = Boolean(tbSpaceReadiness && tbSpaceReadiness.video.total > 0);
    const tbImageSync = isTbPlatform
      ? (multiShopEnabled && activeShopId ? (activeShopSync?.spaces?.image || null) : (syncStatus?.spaces?.image || null))
      : null;
    const tbVideoSync = isTbPlatform
      ? (multiShopEnabled && activeShopId ? (activeShopSync?.spaces?.video || null) : (syncStatus?.spaces?.video || null))
      : null;
    const tbImageReady = Boolean(
      tbSpaceReadiness &&
        tbSpaceReadiness.image.total > 0 &&
        tbSpaceReadiness.image.uploaded === tbSpaceReadiness.image.total &&
        !tbImageSync?.stale &&
        !tbImageSync?.partial,
    );
    const tbVideoReady = Boolean(
      tbHasVideo &&
        tbSpaceReadiness.video.uploaded === tbSpaceReadiness.video.total &&
        !tbVideoSync?.stale &&
        !tbVideoSync?.partial,
    );

    let pddPriceHelper = null;
    let categoryField = null;
    if (isEditMode) {
      pddPriceHelper = activePlatform === 'pdd' ? createPddPriceHelper(draft) : null;
      categoryField = createCategoryTreeField({
        value: draft.category,
        paths: categoryPaths,
        onChange: (nextCategory) => {
          draft.category = nextCategory;
          categoryField._onDirty?.();
        },
        onSavePaths: async (nextPaths) => {
          categoryPaths = saveCategoryPaths
            ? await saveCategoryPaths(nextPaths)
            : await saveStoredCategoryPaths(nextPaths);
        },
      });
      categoryField.element.className = 'dash-field dash-field-full cat-field-root';
      activeCategoryField = categoryField;
    } else {
      activeCategoryField = null;
      activeFloatingSync = null;
      activeSkuCommitter = null;
      activeSkuIsDirty = () => false;
    }

    const noticeEl = el('div', { className: 'dash-notice', style: { display: 'none' } }, '');
    const syncNotice = () => {
      if (notice && notice.text) {
        noticeEl.className = `dash-notice ${notice.tone || ''}`;
        noticeEl.textContent = notice.text;
        noticeEl.style.display = '';
      } else {
        noticeEl.className = 'dash-notice';
        noticeEl.textContent = '';
        noticeEl.style.display = 'none';
      }
    };
    activeNoticeSync = syncNotice;
    syncNotice();

    appendChildren(
      root,
      ...[
        // 三平台子分栏（按 PDD → TB → JD 顺序）
        el(
          'div',
          { className: 'packs-subtabs' },
          ...PLATFORM_ORDER.map((plat, idx) => {
            const info = PLATFORM_URLS[plat];
            const platPack = packCache[plat] || product?.packs?.[plat] || null;
            const platSync = syncCache[plat] || product?.platform_sync?.[plat] || null;
            const platPending = findPlatformPendingState(product, plat, {
              pack: platPack,
              syncStatus: platSync,
            });
            const statusNode = platPending.needsSync
              ? el(
                  'span',
                  {
                    className: 'packs-subtab-badge is-warn',
                    title: platPending.summaryText,
                  },
                  platPending.badgeText,
                )
              : platPending.hasUploaded
                ? el(
                    'span',
                    {
                      className: 'packs-subtab-badge is-synced',
                      title: platPending.summaryText || `已上传 ${platPending.uploadCount} 次`,
                    },
                    `已上传(${platPending.uploadCount})`,
                  )
                : el('span', { className: 'dash-mono dash-muted' }, platPending.hasPack ? '已保存' : '未生成');
            return el(
              'button',
              {
                type: 'button',
                className: `packs-subtab ${activePlatform === plat ? 'is-active' : ''} ${platPending.needsSync ? 'has-update-alert' : ''}`,
                onClick: () => {
                  if (plat === activePlatform) return;
                  if (mode === 'edit' && !confirmDiscardUnsaved()) return;
                  uploadsShowAll = false;
                  if (typeof onNavigateMode === 'function') {
                    switchMode(mode, plat);
                    return;
                  }
                  activePlatform = plat;
                  infoDirty = false;
                  floatingError = '';
                  notice = null;
                  void fetchPlatformData(plat);
                },
              },
              el('span', { className: `plat-dot plat-${plat}`, 'aria-hidden': 'true' }),
              `${idx + 1}. ${info.label}`,
              statusNode,
            );
          }),
        ),

        noticeEl,

        // 多店铺发布总览条、店铺切换器与未归属历史数据认领横幅
        multiShopEnabled
          ? renderPublishShopBar({
              platform: activePlatform,
              platformInfo: platInfo,
              coreId,
              shops: activeShops,
              promoCandidates: promoCandidatesByPlatform[activePlatform] || [],
              legacySummary: legacySummaryByPlatform[activePlatform] || null,
              shopBindings: shopBindingsByPlatform[activePlatform] || [],
              syncShops: Array.isArray(syncStatus?.shops) ? syncStatus.shops : [],
              activeShopId,
              activeMappedCount: activeShopId ? activeMaterialCounts.uploaded : null,
              mappedCountByShopId: mappedCountByPlatform[activePlatform],
              totalMaterials: activeMaterialCounts.total,
              tbHasVideo,
              claimingLegacy,
              onSelectShop: (nextShopId) => {
                if (!nextShopId || nextShopId === activeShopIdByPlatform[activePlatform]) return;
                activeShopIdByPlatform[activePlatform] = nextShopId;
                uploadsShowAll = false;
                void fetchPlatformData(activePlatform, { preserveSharedDraft: mode === 'edit' });
              },
              onOpenExternalUrl,
              onOpenShopManager: () => {
                shopManagerOpen = true;
                shopManagerDirty = false;
                render();
              },
              onClaimLegacy: (targetShopId) => void handleClaimLegacyForActivePlatform(targetShopId),
            })
          : null,

        // 顶部工作区栏：拆分为上行（状态/动作）+ 下行（编辑态紧凑素材目录配置条）
        el(
          'div',
          { className: `packs-action-bar ${isEditMode ? 'is-edit' : 'is-view'}` },
          el(
            'div',
            { className: 'packs-action-top' },
            el(
              'div',
              { className: 'packs-action-left' },
              isEditMode && !hideInlineBackBtn
                ? el(
                    'button',
                    {
                      type: 'button',
                      className: 'dash-btn dash-btn-sm packs-back-view-btn',
                      onClick: () => {
                        if (!confirmDiscardUnsaved()) return;
                        switchMode('view', activePlatform);
                      },
                    },
                    '← 返回',
                  )
                : null,
              isEditMode
                ? el('span', { className: 'dash-tag packs-mode-tag' }, `编辑 ${platInfo.label}`)
                : null,
              blockingGaps.length > 0
                ? el(
                    'span',
                    { className: 'dash-tag tag-danger' },
                    `${blockingGaps.length} 项待补`,
                  )
                : pack
                  ? el(
                      'span',
                      {
                        className: 'dash-tag tag-ok',
                        title: passedChecks.length
                          ? `无阻塞性缺口（已通过 ${passedChecks.length} 项校验）`
                          : '无阻塞性缺口',
                      },
                      '✓ 就绪',
                    )
                  : el('span', { className: 'dash-tag' }, loadingPack ? '加载中...' : '未生成'),
              scopedPending.needsSync
                ? el(
                    'span',
                    {
                      className: `dash-tag tag-sync-alert${typeof onAckPlatformSync === 'function' ? ' is-dismissible' : ''}`,
                      title: scopedPending.summaryText,
                    },
                    el('span', { className: 'packs-sync-badge-label' }, scopedPending.badgeText),
                    typeof onAckPlatformSync === 'function'
                      ? el(
                          'button',
                          {
                            type: 'button',
                            className: 'packs-sync-dismiss-btn',
                            disabled: ackingPlatform === activePlatform,
                            'aria-label': `手动移除 ${activeShopName || platInfo.label} 待更新标识`,
                            title: '手动移除待更新标识（确认当前店铺已是最新，后续修改资料仍会自动提醒）',
                            dataset: { action: 'dismiss_sync_alert' },
                            onClick: (e) => {
                              e?.stopPropagation?.();
                              void handleAckPlatformSync(activePlatform);
                            },
                          },
                          ackingPlatform === activePlatform ? '…' : '×',
                        )
                      : null,
                  )
                : scopedPending.hasUploaded
                  ? el(
                      'span',
                      {
                        className: 'dash-tag tag-ok',
                        title: scopedPending.summaryText || `已上传 ${scopedPending.uploadCount} 次`,
                      },
                      `已上传 ${scopedPending.uploadCount} 次`,
                    )
                  : null,
              ...(isTbPlatform && tbSpaceReadiness
                ? [
                    tbSpaceReadiness.image.total > 0
                      ? el(
                          'span',
                          {
                            className: `dash-tag ${tbImageReady ? 'tag-ok' : (tbImageSync?.stale || tbImageSync?.partial ? 'tag-sync-alert' : '')}`,
                            title: `千牛图片空间目录：${folderName || '未设置'}`,
                            dataset: { spaceBadge: 'image' },
                          },
                          tbImageReady
                            ? `图片 ${tbSpaceReadiness.image.uploaded}/${tbSpaceReadiness.image.total} ✓`
                            : `图片 ${tbSpaceReadiness.image.uploaded}/${tbSpaceReadiness.image.total} 待传`,
                        )
                      : null,
                    tbHasVideo
                      ? el(
                          'span',
                          {
                            className: `dash-tag ${tbVideoReady ? 'tag-ok' : (tbVideoSync?.stale || tbVideoSync?.partial ? 'tag-sync-alert' : '')}`,
                            title: `千牛视频空间目录：${videoFolderName || '未锁定（前往视频空间锁定）'}`,
                            dataset: { spaceBadge: 'video' },
                          },
                          tbVideoReady
                            ? `视频 ${tbSpaceReadiness.video.uploaded}/${tbSpaceReadiness.video.total} ✓`
                            : `视频 ${tbSpaceReadiness.video.uploaded}/${tbSpaceReadiness.video.total} 待传`,
                        )
                      : el(
                          'span',
                          {
                            className: 'dash-tag',
                            title: '当前商品暂无视频素材',
                            dataset: { spaceBadge: 'video' },
                          },
                          '无视频',
                        ),
                  ]
                : []),
              ...(!isEditMode
                ? isTbPlatform
                  ? [
                      el(
                        'span',
                        {
                          className: 'packs-folder-readonly dash-mono',
                          title: folderName ? `千牛图片空间目录：${folderName}` : '尚未锁定千牛图片空间目录',
                        },
                        `图: ${folderName || '待锁定'}`,
                      ),
                      el(
                        'span',
                        {
                          className: 'packs-folder-readonly dash-mono',
                          title: videoFolderName
                            ? `千牛视频空间目录：${videoFolderName}`
                            : tbHasVideo
                              ? '尚未锁定视频空间分组（打开视频空间后点击「锁定当前目录」写入）'
                              : '当前商品暂无视频素材',
                          dataset: { folderReadonly: 'video' },
                        },
                        `视: ${videoFolderName || (tbHasVideo ? '待锁定' : '无')}`,
                      ),
                    ]
                  : [
                      el(
                        'span',
                        {
                          className: 'packs-folder-readonly dash-mono',
                          title: folderName ? `核心素材目录：${folderName}` : '尚未锁定素材目录',
                        },
                        folderName || '目录待锁定',
                      ),
                    ]
                : []),
            ),
            el(
              'div',
              { className: 'packs-action-btns' },
              ...(isEditMode
                ? [
                    cachedAiModels.length > 0 && onSwitchAiModel
                      ? (() => {
                          const opts = cachedAiModels.includes(activeAiModel)
                            ? cachedAiModels
                            : activeAiModel
                              ? [activeAiModel, ...cachedAiModels]
                              : cachedAiModels;
                          const sel = el(
                            'select',
                            {
                              className: 'dash-select dash-mono packs-model-select',
                              'aria-label': '选择 AI 文本整理模型',
                              title: '快捷切换已缓存的 AI 文本整理模型',
                              disabled: switchingModel || runningAi,
                              onChange: (e) => void handleQuickSwitchModel(e.target.value),
                            },
                            ...opts.map((id) =>
                              el('option', { value: id, selected: id === activeAiModel }, id),
                            ),
                          );
                          sel.value = activeAiModel;
                          return sel;
                        })()
                      : null,
                    typeof onCreateAiProposal === 'function'
                      ? el(
                          'button',
                          {
                            type: 'button',
                            className: 'dash-btn dash-btn-sm dash-btn-ai',
                            disabled: runningAi || compiling || switchingModel,
                            onClick: () => void handleRunAiPreOrganize(),
                          },
                          runningAi ? 'AI 整理中...' : [svgIcon('sparkles', { size: 14 }), ' AI 预整理'],
                        )
                      : null,
                  ]
                : [
                    ...(isTbPlatform && platInfo.videoSpace
                      ? [
                          el(
                            'button',
                            {
                              type: 'button',
                              className: 'dash-btn dash-btn-sm',
                              title: '打开千牛图片空间上传本商品图片素材',
                              dataset: { action: 'upload_images' },
                              onClick: () => {
                                onOpenExternalUrl?.(
                                  buildPublishJumpUrl(platInfo.materialSpace, coreId, multiShopEnabled ? activeShopId : ''),
                                );
                              },
                            },
                            '上传图片',
                          ),
                          el(
                            'button',
                            {
                              type: 'button',
                              className: 'dash-btn dash-btn-sm',
                              disabled: !tbHasVideo,
                              title: tbHasVideo
                                ? '打开千牛视频空间上传本商品视频素材'
                                : '当前商品暂无视频素材',
                              dataset: { action: 'upload_videos' },
                              onClick: () => {
                                if (!tbHasVideo) return;
                                onOpenExternalUrl?.(
                                  buildPublishJumpUrl(platInfo.videoSpace, coreId, multiShopEnabled ? activeShopId : ''),
                                );
                              },
                            },
                            '上传视频',
                          ),
                        ]
                      : [
                          el(
                            'button',
                            {
                              type: 'button',
                              className: 'dash-btn dash-btn-sm',
                              title: `打开 ${platInfo.label} 素材空间上传本商品素材`,
                              onClick: () => {
                                onOpenExternalUrl?.(
                                  buildPublishJumpUrl(platInfo.materialSpace, coreId, multiShopEnabled ? activeShopId : ''),
                                );
                              },
                            },
                            '素材空间上传',
                          ),
                        ]),
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm',
                        title: `打开 ${platInfo.label} 发布页填充（${platInfo.endpointNote}）`,
                        onClick: () => {
                          onOpenExternalUrl?.(
                            buildPublishJumpUrl(platInfo.publish, coreId, multiShopEnabled ? activeShopId : ''),
                          );
                        },
                      },
                      '发布页填充',
                    ),
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm dash-btn-primary packs-enter-edit-btn',
                        onClick: () => switchMode('edit', activePlatform),
                      },
                      '编辑',
                    ),
                  ]),
            ),
          ),
          isEditMode
            ? el(
                'div',
                { className: 'packs-action-dirs' },
                multiShopEnabled
                  ? el(
                      'span',
                      { className: 'dash-tag packs-dir-shop-tag' },
                      activeShopName ? `店铺：${activeShopName}` : '未选店铺（只读）',
                    )
                  : null,
                el(
                  'label',
                  { className: 'packs-dir-field' },
                  el('span', { className: 'packs-dir-label' }, isTbPlatform ? '图片目录' : '素材目录'),
                  el('input', {
                    type: 'text',
                    className: 'dash-input dash-input-sm packs-folder-input',
                    disabled: multiShopEnabled && !activeShopId,
                    placeholder: multiShopEnabled && !activeShopId ? '请先选择发布店铺' : (isTbPlatform ? '图片目录，如 品牌 > 型号' : '素材目录，如 品牌 > 型号'),
                    title: isTbPlatform ? '千牛图片空间目录' : '平台素材空间目录',
                    value: multiShopEnabled ? draft.folder_name || '' : (draft.folder_name || folderName || ''),
                    onInput: (e) => { draft.folder_name = e.target.value; },
                    onBlur: async () => {
                      const trimmed = String(draft.folder_name || '').trim();
                      draft.folder_name = trimmed;
                      if (multiShopEnabled) {
                        if (!activeShopId || trimmed === String(activeShopBinding?.folder_name || '').trim()) return;
                        await persistShopFolderBinding(activePlatform, activeShopId, { folder_name: trimmed });
                      } else {
                        if (trimmed === String(folderName || '').trim()) return;
                        await onSaveDraft?.(coreId, activePlatform, { folder_name: trimmed });
                        if (packCache[activePlatform]) packCache[activePlatform].folder_name = trimmed;
                      }
                      if (!loadMappings) return;
                      const nextMaps = await loadMappings({
                        platform: activePlatform,
                        core_id: coreId,
                        shop_id: multiShopEnabled ? activeShopId : draft.shop_id,
                        ...(trimmed ? { folder_name: trimmed } : {}),
                        ...(isTbPlatform && draft.video_folder_name ? { video_folder_name: draft.video_folder_name } : {}),
                      }).catch(() => null);
                      if (nextMaps !== null) {
                        const resolvedMaps = Array.isArray(nextMaps) ? nextMaps : nextMaps?.items || nextMaps?.mappings || [];
                        mappingCache[activePlatform] = resolvedMaps;
                        if (multiShopEnabled && activeShopId) {
                          mappedCountByPlatform[activePlatform][activeShopId] = summarizeShopMaterialCounts(packInner, product, resolvedMaps).uploaded;
                        }
                        render();
                      }
                    },
                  }),
                ),
                isTbPlatform
                  ? el(
                      'label',
                      { className: 'packs-dir-field' },
                      el('span', { className: 'packs-dir-label' }, '视频目录'),
                      el('input', {
                        type: 'text',
                        className: 'dash-input dash-input-sm packs-video-folder-input',
                        disabled: multiShopEnabled && !activeShopId,
                        maxLength: TB_VIDEO_FOLDER_MAX_LEN,
                        placeholder:
                          multiShopEnabled && !activeShopId
                            ? '请先选择发布店铺'
                            : '视频目录（单层，≤30字，留空待锁定）',
                        title: `该商品在千牛视频空间的独立单层分组名（≤${TB_VIDEO_FOLDER_MAX_LEN}字；视频空间点「锁定当前目录」会自动同步到此，与图片目录互不覆盖）`,
                        value: draft.video_folder_name || '',
                        dataset: { field: 'video_folder_name' },
                        onInput: (e) => {
                          draft.video_folder_name = e.target.value;
                          tbVideoFolderDirty = true;
                          if (!multiShopEnabled) infoDirty = true;
                        },
                        onBlur: async () => {
                          const normalized = normalizeTbVideoFolder(draft.video_folder_name || '');
                          draft.video_folder_name = normalized;
                          if (normalized === savedTbVideoFolder) {
                            tbVideoFolderDirty = false;
                            return;
                          }
                          if (multiShopEnabled) {
                            if (!activeShopId) return;
                            await persistShopFolderBinding(activePlatform, activeShopId, { video_folder_name: normalized });
                          } else {
                            await onSaveDraft?.(coreId, activePlatform, { video_folder_name: normalized });
                          }
                          savedTbVideoFolder = normalized;
                          tbVideoFolderDirty = false;
                          // 仅刷新远端映射，避免整包重载覆盖当前正在编辑的标题/属性/SKU 草稿
                          if (loadMappings) {
                            const nextMaps = await loadMappings({
                              platform: activePlatform,
                              core_id: coreId,
                              shop_id: multiShopEnabled ? activeShopId : draft.shop_id,
                              ...(draft.folder_name ? { folder_name: draft.folder_name } : {}),
                              ...(normalized ? { video_folder_name: normalized } : {}),
                            }).catch(() => null);
                            if (nextMaps !== null) {
                              const resolvedMaps = Array.isArray(nextMaps)
                                ? nextMaps
                                : nextMaps?.items || nextMaps?.mappings || [];
                              mappingCache[activePlatform] = resolvedMaps;
                              if (multiShopEnabled && activeShopId) {
                                const counts = summarizeShopMaterialCounts(packInner, product, resolvedMaps);
                                mappedCountByPlatform[activePlatform][activeShopId] = counts.uploaded;
                              }
                              render();
                            }
                          }
                        },
                      }),
                    )
                  : null,
              )
            : null,
        ),

        // 仅存在阻塞性缺口时才展示紧凑告警条（无缺口时零多余白卡）
        blockingGaps.length > 0
          ? el(
              'div',
              { className: 'packs-gaps-banner' },
              ...blockingGaps.map((gap) =>
                el(
                  'div',
                  { className: 'packs-diag-item is-block' },
                  `✗ ${typeof gap === 'string' ? gap : gap.message || gap.reason || JSON.stringify(gap)}`,
                ),
              ),
            )
          : null,

        // AI 显著对比确认卡片抽屉（仅编辑页展示，按当前平台隔离，避免跨平台串显）
        activeProposal
          ? el(
              'div',
              { className: 'packs-ai-drawer' },
              renderAiDiffCards({
                proposal: activeProposal,
                product,
                draft,
                platform: activePlatform,
                resolveMediaUrl,
                onSaveSkuReview: handleSaveSkuReview,
                onClose: () => {
                  delete proposalsByPlatform[activePlatform];
                  render();
                },
                onConfirm: async (confirmPayload) => {
                  await onConfirmAiProposal?.(confirmPayload);
                  delete proposalsByPlatform[activePlatform];
                  packPendingByPlatform[activePlatform] = true;
                  notice = {
                    tone: 'ok',
                    text: `已采纳您勾选的 ${confirmPayload.confirmed_card_ids.length} 项 AI 变更至草稿配置，请点击底部悬浮栏保存并生成最新资料包。`,
                  };
                  await fetchPlatformData(activePlatform);
                },
              }).element,
            )
          : null,

        // ① 商品资料（必填 / 选填）
        isEditMode
          ? renderInfoSection(platInfo, draft, categoryField, pddPriceHelper, { sectionChanges: infoSectionChanges })
          : renderInfoViewSection(platInfo, draft, { sectionChanges: infoSectionChanges }),

        // ② 主图、SKU 图与 SKU 资料
        renderMainAndSkuSection(draft, { editable: isEditMode, sectionChanges: mainSkuSectionChanges }),

        // ③ 详情图
        renderDetailSection({ editable: isEditMode, sectionChanges: detailSectionChanges }),

        // 平台每次上传记录（自动记录素材空间上传、发布页填充与草稿回执）
        renderUploadHistorySection(platInfo, uploads, scopedPending, currentCoreRev, activeShopName),

        // 底部轻量折叠区：素材空间远端映射
        el(
          'section',
          { className: 'dash-card packs-mappings-card' },
          el(
            'div',
            { className: 'packs-section-header', style: { marginBottom: mappingsExpanded ? '10px' : '0' } },
            el(
              'h4',
              { className: 'dash-sub-heading', style: { margin: '0' } },
              activeShopName
                ? `素材空间远端映射 · ${activeShopName} (${mappings.length})`
                : `素材空间远端映射 (${mappings.length})`,
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm',
                onClick: () => {
                  mappingsExpanded = !mappingsExpanded;
                  render();
                },
              },
              mappingsExpanded ? '收起' : '展开查看',
            ),
          ),
          mappingsExpanded
            ? mappings.length === 0
              ? el('div', { className: 'dash-muted', style: { fontSize: '12px' } }, '暂无远端素材映射记录。上传至商品专属文件夹后会自动回写映射实现幂等跳过。')
              : el(
                  'div',
                  { className: 'dash-table-scroll' },
                  el(
                    'table',
                    { className: 'dash-table dash-table-compact' },
                    el(
                      'thead',
                      null,
                      el(
                        'tr',
                        null,
                        el('th', null, '角色'),
                        el('th', null, '本地 SHA-256'),
                        el('th', null, '专属文件夹'),
                        el('th', null, '远端 ID'),
                      ),
                    ),
                    el(
                      'tbody',
                      null,
                      ...mappings.slice(0, 20).map((m) =>
                        el(
                          'tr',
                          null,
                          el(
                            'td',
                            null,
                            isTbPlatform && (m.media_scope === 'video' || m.media_scope === 'image')
                              ? `${m.role || '—'} (${m.media_scope === 'video' ? '视频' : '图片'})`
                              : (m.role || '—'),
                          ),
                          el('td', { className: 'dash-mono' }, String(m.local_sha256 || m.sha256 || '').slice(0, 10)),
                          el('td', { className: 'dash-mono' }, m.folder_name || '—'),
                          el('td', { className: 'dash-mono' }, m.remote_id || m.remote_name || '已上传'),
                        ),
                      ),
                    ),
                  ),
                )
            : null,
        ),

        // 窗口底部悬浮确认栏：仅在编辑页且 AI 提案抽屉未打开时展示，聚焦用户先完成 AI 提案采纳
        isEditMode && !activeProposal
          ? (() => {
              const floatingBarEl = el('div', { className: 'packs-floating-compile-bar' });
              const floatingHintEl = el('span', { className: 'dash-save-hint' }, '');
              const floatingBtnEl = el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-primary packs-floating-confirm-btn',
                  disabled: compiling || runningAi,
                  onClick: () => void handleManualCompile(),
                },
                '',
              );

              const syncFloating = () => {
                const hasUnsaved = Boolean(infoDirty || activeSkuIsDirty() || packPendingByPlatform[activePlatform]);
                const needsConfirm = Boolean(!pack || isCoreStale || hasUnsaved);
                floatingBarEl.className = `packs-floating-compile-bar ${needsConfirm ? 'is-dirty' : ''}`;
                floatingBtnEl.disabled = compiling || runningAi;
                floatingBtnEl.className = `dash-btn packs-floating-confirm-btn ${needsConfirm ? 'dash-btn-save-dirty' : 'dash-btn-primary'}`;
                floatingBtnEl.textContent = compiling
                  ? `正在保存并生成 ${platInfo.label} 资料包...`
                  : `确认保存并生成 ${platInfo.label} 资料包`;
                if (floatingError) {
                  floatingHintEl.className = 'dash-save-hint is-err';
                  floatingHintEl.textContent = floatingError;
                } else {
                  floatingHintEl.className = `dash-save-hint ${needsConfirm ? 'is-dirty' : ''}`;
                  floatingHintEl.textContent = !pack
                    ? `● 尚未生成 ${platInfo.label} 资料包，核对完资料后请点右侧确认生成`
                    : isCoreStale
                      ? `● ${activePending.badgeText}，请点击右侧保存并更新资料包`
                      : hasUnsaved
                        ? `● 有未保存修改，点击右侧统一保存商品资料、SKU 价库并生成资料包`
                        : `${platInfo.label} 资料包已就绪`;
                }
              };
              activeFloatingSync = syncFloating;
              syncFloating();

              floatingBarEl.append(
                el(
                  'div',
                  { className: 'packs-floating-left' },
                  el('span', { className: `plat-dot plat-${activePlatform}`, 'aria-hidden': 'true' }),
                  el('span', { className: 'packs-floating-title' }, `${platInfo.label} 资料包保存确认`),
                  pack
                    ? el('span', { className: 'dash-tag tag-ok' }, '已保存')
                    : el('span', { className: 'dash-tag tag-warn' }, '未生成'),
                  floatingHintEl,
                ),
                el(
                  'div',
                  { className: 'packs-floating-actions' },
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'dash-btn packs-floating-back-btn',
                      disabled: compiling,
                      onClick: () => {
                        if (!confirmDiscardUnsaved()) return;
                        switchMode('view', activePlatform);
                      },
                    },
                    '返回浏览',
                  ),
                  floatingBtnEl,
                ),
              );
              return floatingBarEl;
            })()
          : (() => {
              activeFloatingSync = null;
              return null;
            })(),

        // 发布店铺管理弹窗（新建 / 一键导入推广店铺 / 改名 / 无损合并）
        multiShopEnabled && shopManagerOpen
          ? renderPublishShopManagerModal({
              platform: activePlatform,
              platformLabel: platInfo.label,
              shops: activeShops,
              promoCandidates: promoCandidatesByPlatform[activePlatform] || [],
              onCreateShop: async (payload) => {
                const created = await onCreatePublishShop?.(payload);
                shopManagerDirty = true;
                const createdId = created?.shop_id || created?.shop?.shop_id || '';
                const refreshed = await refreshPublishShopsForPlatform(activePlatform, {
                  preferredShopId: activeShopIdByPlatform[activePlatform] || createdId,
                });
                return refreshed
                  ? { shops: refreshed.shops, promo_candidates: refreshed.promoCandidates }
                  : created;
              },
              onUpdateShop: async (payload) => {
                const updated = await onUpdatePublishShop?.(payload);
                shopManagerDirty = true;
                const refreshed = await refreshPublishShopsForPlatform(activePlatform);
                return refreshed
                  ? { shops: refreshed.shops, promo_candidates: refreshed.promoCandidates }
                  : updated;
              },
              onMergeShops: async (payload) => {
                const merged = await onMergePublishShops?.(payload);
                shopManagerDirty = true;
                const preferred =
                  activeShopIdByPlatform[activePlatform] === payload.source_shop_id
                    ? payload.target_shop_id
                    : activeShopIdByPlatform[activePlatform];
                const refreshed = await refreshPublishShopsForPlatform(activePlatform, {
                  preferredShopId: preferred,
                });
                return refreshed
                  ? { shops: refreshed.shops, promo_candidates: refreshed.promoCandidates }
                  : merged;
              },
              onClose: () => {
                shopManagerOpen = false;
                if (shopManagerDirty) {
                  shopManagerDirty = false;
                  void fetchPlatformData(activePlatform, {
                    refreshShops: true,
                    preserveSharedDraft: mode === 'edit',
                  });
                } else {
                  render();
                }
              },
            })
          : null,
      ].filter(Boolean),
    );
    });
  }

  void initCategoryPaths();
  void fetchPlatformData(activePlatform);
  void loadAiModelContext();
  return root;
}
