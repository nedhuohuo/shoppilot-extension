/**
 * 三平台同步提醒的统一判断与白话文案格式化（单一前端规则真相）。
 *
 * 同时覆盖两类「待同步」场景：
 * 1. 已上传至平台后，原始资料或平台资料包发生变更（syncStatus.needs_update）；
 * 2. 已生成平台资料包但尚未上传，原始资料发生变更导致资料包落后（syncStatus.pack_stale 或 revision 领先）。
 *
 * 所有对外展示文案均面向运营人员，不暴露 rN 修订号、基线、重编或哈希等内部术语。
 */

const DEFAULT_PLATFORMS = ['pdd', 'tb', 'jd'];

const PLATFORM_LABELS = {
  pdd: '拼多多',
  tb: '淘宝',
  jd: '京东',
};

const CHANGE_SHORT_LABEL_BY_CODE = {
  core_title: '标题更新',
  pack_title: '标题更新',
  core_model: '型号更新',
  core_brand: '品牌更新',
  core_skus: 'SKU 更新',
  pack_sku_meta: 'SKU 更新',
  pack_sku_price: '价格更新',
  pack_sku_stock: '库存更新',
  pack_category: '类目更新',
  pack_attributes: '属性更新',
  pack_folder: '目录切换',
  pack_video_folder: '视频目录切换',
  pack_created: '新资料包',
  pack_superseded: '资料包更新',
  core_revision_updated: '资料更新',
  material_upload_partial: '素材未传完',
  material_image_partial: '图片未传完',
  material_video_partial: '视频未传完',
  publish_fill_partial: '发布页未填完',
  media_main: '主图更新',
  media_main_order: '主图更新',
  pack_media_main: '主图更新',
  media_main_3x4: '3:4 主图更新',
  media_main_3x4_order: '3:4 主图更新',
  pack_media_main_3x4: '3:4 主图更新',
  media_sku: 'SKU 图更新',
  media_sku_order: 'SKU 图更新',
  pack_media_sku: 'SKU 图更新',
  media_detail: '详情更新',
  media_detail_order: '详情更新',
  pack_media_detail: '详情更新',
  media_video: '视频更新',
  media_video_order: '视频更新',
  pack_media_video: '视频更新',
  media_supplement: '补充素材更新',
  media_supplement_order: '补充素材更新',
  pack_media_supplement: '补充素材更新',
  media_supplement_video: '补充视频更新',
  pack_media_supplement_video: '补充视频更新',
};

const SECTION_CHANGE_CODES = {
  info: new Set([
    'core_title',
    'core_model',
    'core_brand',
    'pack_title',
    'pack_category',
    'pack_attributes',
    'core_revision_updated',
  ]),
  main_and_sku: new Set([
    'core_skus',
    'pack_sku_price',
    'pack_sku_stock',
    'pack_sku_meta',
    'media_main',
    'media_main_order',
    'pack_media_main',
    'media_main_3x4',
    'media_main_3x4_order',
    'pack_media_main_3x4',
    'media_sku',
    'media_sku_order',
    'pack_media_sku',
    'media_video',
    'media_video_order',
    'pack_media_video',
  ]),
  detail_images: new Set([
    'media_detail',
    'media_detail_order',
    'pack_media_detail',
  ]),
};

/**
 * 提取单条变动项的短标签（优先后端 short_label，其次按契约 code 映射）。
 */
export function findChangeShortLabel(change) {
  if (!change || typeof change !== 'object') return '';
  const explicit = String(change.short_label || '').trim();
  if (explicit) return explicit;
  const code = String(change.code || '').trim();
  return CHANGE_SHORT_LABEL_BY_CODE[code] || '';
}

export const SYNC_PENDING_BADGE = '待更新';

/**
 * 统一返回简洁状态标签「待更新」（变动明细保存在 summaryText / changes 中供悬停提示查看）。
 */
export function formatSyncBadge() {
  return SYNC_PENDING_BADGE;
}

/**
 * 提取平台资料包记录的 core_revision（支持列表摘要与完整资料包结构）。
 */
function readPackCoreRevision(packRecord) {
  if (!packRecord || typeof packRecord !== 'object') return 0;
  const inner = packRecord.pack && typeof packRecord.pack === 'object' ? packRecord.pack : null;
  return Number(inner?.core_revision ?? packRecord.core_revision ?? 0) || 0;
}

/**
 * 收集待更新店铺列表中的唯一店铺名称（按原序去重）。
 */
function collectStaleShopNames(staleShops) {
  const names = [];
  const seen = new Set();
  for (const item of staleShops) {
    if (!item || typeof item !== 'object') continue;
    const label = String(item.shop_name || item.shop_id || '').trim();
    if (!label || seen.has(label)) continue;
    seen.add(label);
    names.push(label);
  }
  return names;
}

/**
 * 汇总多店铺待更新变动短标签（优先顶层 changes，再补充各店铺 changes，去重保序）。
 */
function collectStaleChangeLabels(uploadChanges, staleShops) {
  const labels = [];
  const seen = new Set();
  const sources = [uploadChanges];
  for (const shop of staleShops) {
    if (shop && Array.isArray(shop.changes)) {
      sources.push(shop.changes);
    }
  }
  for (const list of sources) {
    for (const change of list) {
      const label = findChangeShortLabel(change) || String(change?.label || '').trim();
      if (!label || seen.has(label)) continue;
      seen.add(label);
      labels.push(label);
    }
  }
  return labels;
}

/**
 * 格式化含具体待更新店铺清单的悬停提示文案（例如「待更新（A店、B店）：标题更新、主图更新」）。
 */
function formatStaleShopsSummary(staleShopNames, shortLabels, serverSummary) {
  const shopsText = staleShopNames.join('、');
  if (shortLabels.length > 0) {
    return `待更新（${shopsText}）：${shortLabels.join('、')}`;
  }
  if (serverSummary) {
    const includesAllShops = staleShopNames.every((name) => serverSummary.includes(name));
    return includesAllShops ? serverSummary : `待更新（${shopsText}）：${serverSummary}`;
  }
  return `待更新（${shopsText}）：上次上传后商品资料有更新，请重新同步`;
}

/**
 * 计算单个平台的待同步状态与展示文案。
 */
export function findPlatformPendingState(product, platform, { pack = null, syncStatus = null } = {}) {
  const effectivePack = pack || product?.packs?.[platform] || null;
  const sync = syncStatus || product?.platform_sync?.[platform] || null;
  const hasPack = Boolean(effectivePack);
  const currentCoreRev = Number(sync?.current_core_revision || product?.revision || 0) || 0;
  const packCoreRev = readPackCoreRevision(effectivePack);

  const shops = Array.isArray(sync?.shops) ? sync.shops : [];
  const staleShops = Array.isArray(sync?.stale_shops)
    ? sync.stale_shops.filter((item) => item && typeof item === 'object')
    : [];
  const staleShopNames = collectStaleShopNames(staleShops);

  const hasUploaded = Boolean(sync?.has_uploaded);
  const uploadCount = Number(sync?.upload_count || 0) || 0;
  const uploadNeedsSync = Boolean(sync?.needs_update) || staleShops.length > 0;
  const revisionBehind = Boolean(hasPack && currentCoreRev > 0 && packCoreRev > 0 && currentCoreRev > packCoreRev);
  // 服务端明确返回布尔 pack_stale 时以服务端为准，避免客户端旧 pack 缓存覆盖最新状态
  const packNeedsSync = typeof sync?.pack_stale === 'boolean' ? sync.pack_stale : revisionBehind;
  const needsSync = uploadNeedsSync || packNeedsSync;

  const uploadChanges = Array.isArray(sync?.changes) ? sync.changes : [];
  const packChanges = Array.isArray(sync?.pack_changes) ? sync.pack_changes : [];
  const changes = uploadNeedsSync ? uploadChanges : (packNeedsSync ? packChanges : []);

  const serverReportsStale = Boolean(sync?.needs_update || sync?.pack_stale || staleShops.length > 0);
  const badgeText = needsSync ? SYNC_PENDING_BADGE : '';

  const serverSummary = String(sync?.summary_text || '').trim();
  const detailLabels = changes
    .map((c) => String(c?.label || '').trim() || findChangeShortLabel(c))
    .filter(Boolean);
  let summaryText = '';
  if (needsSync) {
    if (staleShopNames.length > 0) {
      const staleChangeLabels = collectStaleChangeLabels(uploadChanges, staleShops);
      summaryText = formatStaleShopsSummary(staleShopNames, staleChangeLabels, serverSummary);
    } else {
      // 仅当服务端本身也判定待更新时才复用 summary_text，避免将「已同步（共 N 次上传）」显示在告警 tooltip 上
      summaryText = (serverReportsStale && serverSummary) || (
        detailLabels.length > 0
          ? `待更新：${detailLabels.join('、')}`
          : uploadNeedsSync
            ? '上次上传后商品资料有更新，请重新同步至该平台'
            : '原始资料已更新，请检查平台资料包'
      );
    }
  } else if (hasUploaded) {
    summaryText = serverSummary || `已同步（共 ${uploadCount} 次上传）`;
  }

  return {
    hasPack,
    hasUploaded,
    uploadCount,
    uploadNeedsSync,
    packNeedsSync,
    needsSync,
    materialStale: Boolean(sync?.material_stale),
    publishStale: Boolean(sync?.publish_stale),
    changes,
    staleShops,
    staleShopNames,
    shops,
    badgeText,
    summaryText,
  };
}

/**
 * 汇总三方平台任一待同步状态（用于商品详情页「三方平台」一级标签徽标）。
 */
export function findAnyPlatformPendingState(product, { platforms = DEFAULT_PLATFORMS } = {}) {
  const mergedChanges = [];
  const fallbackBadges = [];
  const tooltipLines = [];
  let pendingCount = 0;

  for (const plat of platforms) {
    const st = findPlatformPendingState(product, plat);
    if (!st.needsSync) continue;
    pendingCount += 1;
    for (const ch of st.changes) {
      mergedChanges.push(ch);
    }
    if (st.badgeText) {
      fallbackBadges.push(st.badgeText);
    }
    const platName = PLATFORM_LABELS[plat] || plat;
    tooltipLines.push(`${platName}：${st.summaryText || st.badgeText}`);
  }

  if (pendingCount === 0) {
    return { needsSync: false, pendingCount: 0, badgeText: '', summaryText: '' };
  }

  return {
    needsSync: true,
    pendingCount,
    badgeText: SYNC_PENDING_BADGE,
    summaryText: tooltipLines.join('\n'),
  };
}

/**
 * 筛选归属于平台资料包指定内容区块（info / main_and_sku / detail_images）的变动项。
 */
export function filterSectionChanges(changes, sectionKey) {
  const allowed = SECTION_CHANGE_CODES[sectionKey];
  if (!allowed || !Array.isArray(changes) || changes.length === 0) return [];
  return changes.filter((item) => item && typeof item === 'object' && allowed.has(String(item.code || '').trim()));
}
