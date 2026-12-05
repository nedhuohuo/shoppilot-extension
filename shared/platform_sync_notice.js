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
  pack_created: '新资料包',
  pack_superseded: '资料包更新',
  core_revision_updated: '资料更新',
  material_upload_partial: '素材未传完',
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

/**
 * 将一组变动项压缩为直白短标签，例如「详情更新，待同步」「主图、详情更新，待同步」。
 */
export function formatSyncBadge(changes, { defaultLabel = '资料更新', suffix = '，待同步' } = {}) {
  const labels = [];
  const seen = new Set();
  for (const item of Array.isArray(changes) ? changes : []) {
    const short = findChangeShortLabel(item);
    if (short && !seen.has(short)) {
      seen.add(short);
      labels.push(short);
    }
  }
  if (labels.length === 0) return `${defaultLabel}${suffix}`;
  if (labels.length === 1) return `${labels[0]}${suffix}`;
  if (labels.length === 2 && labels[0].endsWith('更新') && labels[1].endsWith('更新')) {
    return `${labels[0].slice(0, -2).trim()}、${labels[1].slice(0, -2).trim()}更新${suffix}`;
  }
  return `${labels[0]}等 ${labels.length} 项${suffix}`;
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
 * 计算单个平台的待同步状态与展示文案。
 */
export function findPlatformPendingState(product, platform, { pack = null, syncStatus = null } = {}) {
  const effectivePack = pack || product?.packs?.[platform] || null;
  const sync = syncStatus || product?.platform_sync?.[platform] || null;
  const hasPack = Boolean(effectivePack);
  const currentCoreRev = Number(sync?.current_core_revision || product?.revision || 0) || 0;
  const packCoreRev = readPackCoreRevision(effectivePack);

  const hasUploaded = Boolean(sync?.has_uploaded);
  const uploadCount = Number(sync?.upload_count || 0) || 0;
  const uploadNeedsSync = Boolean(sync?.needs_update);
  const revisionBehind = Boolean(hasPack && currentCoreRev > 0 && packCoreRev > 0 && currentCoreRev > packCoreRev);
  // 服务端明确返回布尔 pack_stale 时以服务端为准，避免客户端旧 pack 缓存覆盖最新状态
  const packNeedsSync = typeof sync?.pack_stale === 'boolean' ? sync.pack_stale : revisionBehind;
  const needsSync = uploadNeedsSync || packNeedsSync;

  const uploadChanges = Array.isArray(sync?.changes) ? sync.changes : [];
  const packChanges = Array.isArray(sync?.pack_changes) ? sync.pack_changes : [];
  const changes = uploadNeedsSync ? uploadChanges : (packNeedsSync ? packChanges : []);

  const serverReportsStale = Boolean(sync?.needs_update || sync?.pack_stale);
  const serverBadge = serverReportsStale ? String(sync?.badge_text || '').trim() : '';
  const badgeText = needsSync ? (serverBadge || formatSyncBadge(changes)) : '';

  const serverSummary = String(sync?.summary_text || '').trim();
  let summaryText = '';
  if (needsSync) {
    // 仅当服务端本身也判定待同步时才复用 summary_text，避免将「已同步（共 N 次上传）」显示在告警 tooltip 上
    summaryText = (serverReportsStale && serverSummary) || (
      uploadNeedsSync
        ? '上次上传后商品资料有更新，请同步至该平台'
        : '原始资料已更新，请重新保存资料包'
    );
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

  let badgeText = '';
  if (mergedChanges.length > 0) {
    badgeText = formatSyncBadge(mergedChanges);
  } else {
    const uniqueBadges = [...new Set(fallbackBadges)];
    badgeText = uniqueBadges.length === 1 ? uniqueBadges[0] : '资料更新，待同步';
  }

  return {
    needsSync: true,
    pendingCount,
    badgeText,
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
