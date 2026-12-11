/**
 * 三平台（PDD / TB / JD）统一素材空间与发布页适配器契约与公共安全原语
 *
 * 绝对红线：
 * 1. 严禁自动点击任何保存草稿、提交商品、放入仓库、立即上架、立即发布或自动开售按钮；
 * 2. 在售（onsale）或审核中（under_review）商品一律锁定只读，拒绝写入；
 * 3. 素材空间严禁上传至默认根目录，必须校验商品专属文件夹；
 * 4. 表单本地写入走 L1 (gate.runLocalDom)，触发平台接口动作走 L2 (gate.runApiTrigger)。
 */

import { PLATFORM_URLS } from '../../../shared/protocol.js';

export const LISTING_STATE = Object.freeze({
  NEW: 'new',
  DRAFT: 'draft',
  ONSALE: 'onsale',
  UNDER_REVIEW: 'under_review',
  UNKNOWN: 'unknown',
});

export const FORBIDDEN_SUBMIT_PATTERN =
  /立即发布|立即上架|提交并上架|上架销售|发布商品|确认发布|立即开售|自动上架|提交宝贝信息|确认上架|保存并上架|提交发布|提交商品|提交审核|保存草稿|存入草稿|放入仓库|提交暂不上架|发布宝贝|立即销售|confirm[_\s-]?publish|auto[_\s-]?sale|submit[_\s-]?goods|save[_\s-]?draft/i;

export const DEFAULT_ROOT_FOLDERS = Object.freeze(new Set([
  '',
  '默认',
  '默认目录',
  '默认文件夹',
  '默认分组',
  '全部图片',
  '全部素材',
  '全部文件',
  '全部视频',
  '图片空间',
  '素材空间',
  '素材中心',
  '根目录',
  '我的图片',
  '未分组',
  '未分类',
  'root',
  'default',
  'all',
]));

export function isForbiddenSubmitElement(el) {
  if (!el) return false;
  const parts = [
    el.textContent,
    el.value,
    el.getAttribute?.('aria-label'),
    el.getAttribute?.('title'),
    el.getAttribute?.('data-testid'),
    el.getAttribute?.('data-action'),
    el.id,
  ].filter(Boolean);
  const combined = parts.join(' ').trim();
  return FORBIDDEN_SUBMIT_PATTERN.test(combined);
}

/**
 * 安全点击原语：任何适配器均须经此触发点击，杜绝误点保存/提交/发布/上架按钮。
 */
export function safeClick(el) {
  if (!el || (typeof el.click !== 'function' && typeof el.dispatchEvent !== 'function')) {
    return { ok: false, reason: 'element_not_clickable' };
  }
  if (isForbiddenSubmitElement(el)) {
    throw new Error(`SAFETY_BLOCK: 严禁自动点击保存/提交/发布/上架按钮 (${String(el.textContent || el.id || '').trim()})`);
  }
  if (typeof el.click === 'function') {
    el.click();
  } else if (typeof el.dispatchEvent === 'function') {
    const MouseEvt = globalThis.MouseEvent || globalThis.Event;
    el.dispatchEvent(new MouseEvt('click', { bubbles: true, cancelable: true }));
  }
  return { ok: true };
}

export function normalizeFolderName(raw) {
  return String(raw ?? '')
    .replace(/\s*[（(]\s*\d+\s*[)）]\s*$/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isRootOrDefaultFolder(folderName) {
  const normalized = normalizeFolderName(folderName);
  if (!normalized) return true;
  if (DEFAULT_ROOT_FOLDERS.has(normalized) || DEFAULT_ROOT_FOLDERS.has(normalized.toLowerCase())) {
    return true;
  }
  return /^(默认|全部|根|未分)(目录|文件夹|分组|图片|素材|文件|类)?$/i.test(normalized);
}

export function parseUrlParams(url) {
  const params = new Map();
  const str = String(url || '');
  try {
    const parsed = new URL(str, 'https://example.invalid');
    for (const [k, v] of parsed.searchParams.entries()) {
      params.set(k, v);
    }
    if (parsed.hash && parsed.hash.includes('?')) {
      const hashQuery = parsed.hash.slice(parsed.hash.indexOf('?') + 1);
      const hp = new URLSearchParams(hashQuery);
      for (const [k, v] of hp.entries()) {
        if (!params.has(k)) params.set(k, v);
      }
    }
  } catch {
    const qIdx = str.indexOf('?');
    if (qIdx >= 0) {
      const sp = new URLSearchParams(str.slice(qIdx + 1).split('#')[0]);
      for (const [k, v] of sp.entries()) params.set(k, v);
    }
  }
  return params;
}

export function queryFirst(root, selectors) {
  if (!root || typeof root.querySelector !== 'function') return null;
  for (const sel of selectors) {
    if (!sel) continue;
    try {
      const found = root.querySelector(sel);
      if (found) return found;
    } catch {
      // ignore unsupported selector
    }
  }
  return null;
}

export function queryAllFirst(root, selectors) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  for (const sel of selectors) {
    if (!sel) continue;
    try {
      const list = Array.from(root.querySelectorAll(sel) || []);
      if (list.length > 0) return list;
    } catch {
      // ignore unsupported selector
    }
  }
  return [];
}

export function findClickableByText(root, patterns) {
  if (!root || typeof root.querySelectorAll !== 'function') return null;
  const candidates = Array.from(
    root.querySelectorAll('button, a, [role="button"], .btn, [data-testid]') || [],
  );
  const regexList = (Array.isArray(patterns) ? patterns : [patterns]).map((p) =>
    p instanceof RegExp ? p : new RegExp(String(p), 'i'),
  );
  for (const node of candidates) {
    if (isForbiddenSubmitElement(node)) continue;
    const text = String(node.textContent || node.getAttribute?.('aria-label') || '').trim();
    if (!text) continue;
    if (regexList.some((re) => re.test(text))) {
      return node;
    }
  }
  return null;
}

export function normalizeText(val) {
  return String(val ?? '').trim();
}

export function normalizeNumericText(val) {
  const s = String(val ?? '').trim();
  if (!s) return '';
  const n = Number(s);
  if (Number.isFinite(n)) return String(n);
  return s;
}

/**
 * 兼容后端不同层级结构，将资料包规范化为统一结构。
 */
const VIDEO_FILE_EXT_RE = /\.(mp4|mov|m4v|webm|avi|mkv|flv|ts)$/i;
const FOLDER_PATH_SEP_RE = /[>›»/\\]+/;
const FOLDER_ROOT_SEGMENTS = new Set(['默认', '默认文件夹', '默认目录', '全部文件', '全部图片', '全部素材', '全部视频', '未分组', '根目录', '回收站']);
const GENERIC_VERSION_SEGMENT_RE = /^(?:v\d+|ver\d+|新版|旧版|备份|backup|new|old)$/i;

export const TB_VIDEO_FOLDER_MAX_LEN = 30;

export function normalizeFolderPath(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const parts = text
    .split(FOLDER_PATH_SEP_RE)
    .map((p) => p.trim())
    .filter(Boolean);
  while (parts.length > 1 && FOLDER_ROOT_SEGMENTS.has(parts[0])) {
    parts.shift();
  }
  if (parts.length === 0 || FOLDER_ROOT_SEGMENTS.has(parts[parts.length - 1])) {
    return '';
  }
  return parts.join(' > ');
}

/**
 * 规整千牛视频空间单层扁平目录名（取末级分段，根目录/未分组/回收站一律返回空串）。
 */
export function normalizeTbVideoFolder(raw) {
  const parts = String(raw ?? '')
    .split(FOLDER_PATH_SEP_RE)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';
  const leaf = parts[parts.length - 1];
  return FOLDER_ROOT_SEGMENTS.has(leaf) ? '' : leaf;
}

/**
 * 在 video_folder_name 未锁定时，根据图片目录非通用末级（或商品型号）生成 ≤30 字建议分组名。
 */
export function suggestTbVideoFolder(imageFolder, modelCode = '') {
  const parts = String(imageFolder ?? '')
    .split(FOLDER_PATH_SEP_RE)
    .map((p) => p.trim())
    .filter((p) => p && !FOLDER_ROOT_SEGMENTS.has(p));
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const seg = parts[i];
    if (seg.length >= 3 && !GENERIC_VERSION_SEGMENT_RE.test(seg) && !/^[A-Za-z0-9_-]+_tb_\d+$/i.test(seg)) {
      return seg.slice(0, TB_VIDEO_FOLDER_MAX_LEN).trim();
    }
  }
  const fallback = normalizeTbVideoFolder(modelCode);
  return fallback ? fallback.slice(0, TB_VIDEO_FOLDER_MAX_LEN).trim() : '';
}

export function isVideoAssetItem(item) {
  if (!item || typeof item !== 'object') return false;
  const role = String(item.role || '').toLowerCase();
  if (role === 'video' || role === 'video_explain') return true;
  const ct = String(item.contentType ?? item.content_type ?? item.mime_type ?? '').trim().toLowerCase();
  if (ct.startsWith('video/')) return true;
  const name = String(item.filename ?? item.name ?? '').trim();
  return VIDEO_FILE_EXT_RE.test(name);
}

/**
 * 规整商品货号/商品编码：多货号统一使用 `/` 拼接、剔除空格与多余中文词，
 * 避免拼多多「商品货号」校验报错（如 "BCT0210 BCT0211" -> "BCT0210/BCT0211"）。
 */
export function formatItemNumberCode(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const tokens = text
    .split(/[\s/\\,，、;；+&|]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return '';

  const alnumTokens = [];
  for (const tok of tokens) {
    if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tok) && /\d/.test(tok)) {
      if (!alnumTokens.includes(tok)) alnumTokens.push(tok);
    }
  }
  if (alnumTokens.length > 0) {
    return alnumTokens.join('/');
  }
  return [...new Set(tokens)].join('/');
}

export function normalizePack(rawPack) {
  const outerObj = rawPack?.data && typeof rawPack.data === 'object' ? rawPack.data : (rawPack ?? {});
  const draftWrap = outerObj?.draft && typeof outerObj.draft === 'object' ? outerObj.draft : null;
  const draftInner =
    draftWrap?.draft && typeof draftWrap.draft === 'object' ? draftWrap.draft : (draftWrap ?? {});
  let rootObj = outerObj;
  if (rootObj.pack && typeof rootObj.pack === 'object') {
    rootObj = rootObj.pack;
  }
  const pack = rootObj;
  const payload =
    pack.pack && typeof pack.pack === 'object'
      ? pack.pack
      : (pack.payload && typeof pack.payload === 'object' ? pack.payload : pack);
  const basic = payload.basic ?? payload;
  const aiAttrUpdates = draftInner?.ai_confirmed_patch?.attribute_updates;
  const flattenedAiAttrs = {};
  if (aiAttrUpdates && typeof aiAttrUpdates === 'object') {
    for (const [k, v] of Object.entries(aiAttrUpdates)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        Object.assign(flattenedAiAttrs, v);
      } else {
        flattenedAiAttrs[k] = v;
      }
    }
  }
  const attrs = {
    ...flattenedAiAttrs,
    ...(draftInner?.attributes && typeof draftInner.attributes === 'object' ? draftInner.attributes : {}),
    ...(pack.attributes && typeof pack.attributes === 'object' ? pack.attributes : {}),
    ...(payload.attributes && typeof payload.attributes === 'object' ? payload.attributes : {}),
  };

  const coreId = String(pack.core_id ?? pack.coreId ?? payload.core_id ?? '');
  const packId = String(pack.pack_id ?? pack.packId ?? payload.pack_id ?? '');
  const packVersion = Number(pack.version ?? pack.pack_version ?? payload.version ?? 1);
  const coreRevision =
    Number(payload.core_revision ?? pack.core_revision ?? payload.coreRevision ?? pack.coreRevision ?? 0) || 0;
  const manifestSha256 = String(
    pack.manifest_sha256 ?? pack.manifestSha256 ?? payload.manifest_sha256 ?? '',
  )
    .trim()
    .toLowerCase();
  const title = String(basic.title ?? payload.title ?? pack.title ?? draftInner.title ?? '');
  const rawBrandInfo =
    (payload.brand_info && typeof payload.brand_info === 'object' ? payload.brand_info : null) ??
    (pack.brand_info && typeof pack.brand_info === 'object' ? pack.brand_info : null) ??
    (payload.brandInfo && typeof payload.brandInfo === 'object' ? payload.brandInfo : null) ??
    (pack.brandInfo && typeof pack.brandInfo === 'object' ? pack.brandInfo : null);
  const explicitBrandMode = String(
    pack.brandMode ?? payload.brandMode ?? rawBrandInfo?.mode ?? '',
  )
    .trim()
    .toLowerCase();
  let brandMode = 'unset';
  let brand = '';
  if (explicitBrandMode === 'write' || rawBrandInfo?.kind === 'brand') {
    brandMode = 'write';
    brand = String(
      rawBrandInfo?.publish_name ??
        rawBrandInfo?.name ??
        attrs['品牌'] ??
        attrs.brand ??
        basic.brand ??
        payload.brand ??
        pack.brand ??
        '',
    );
  } else {
    brand = String(
      attrs['品牌'] ?? attrs.brand ?? basic.brand ?? payload.brand ?? pack.brand ?? '',
    );
    brandMode = brand ? 'write' : 'unset';
  }
  const model = String(
    attrs['型号'] ??
      attrs['具体型号'] ??
      attrs.model ??
      attrs.model_code ??
      payload.specific_model ??
      pack.specific_model ??
      basic.model ??
      basic.model_code ??
      payload.model_code ??
      pack.model_code ??
      '',
  );
  const rawItemNum = String(
    attrs['货号'] ?? attrs['商品货号'] ?? attrs.item_num ?? attrs.itemnum ?? basic.item_num ?? payload.item_num ?? pack.item_num ?? model,
  );
  const itemNum = formatItemNumberCode(rawItemNum);
  const folderName = String(
    pack.folderName ??
      payload.folderName ??
      draftInner.folder_name ??
      pack.folder_name ??
      pack.material_folder ??
      payload.folder_name ??
      payload.material_folder ??
      model ??
      '',
  );
  // 淘宝视频空间为独立单层分组；草稿显式清空（''）时不再回退旧 pack，未锁定时保持空串
  const rawVideoFolder =
    'video_folder_name' in draftInner
      ? draftInner.video_folder_name
      : (pack.videoFolderName ??
          payload.videoFolderName ??
          pack.video_folder_name ??
          payload.video_folder_name ??
          '');
  const videoFolderName = normalizeTbVideoFolder(rawVideoFolder);

  const draftSkusByKey = new Map();
  if (Array.isArray(draftInner.skus)) {
    for (const ds of draftInner.skus) {
      if (!ds || typeof ds !== 'object') continue;
      if (ds.sku_id) draftSkusByKey.set(String(ds.sku_id), ds);
      if (ds.spec) draftSkusByKey.set(String(ds.spec), ds);
    }
  }

  const rawSkus = Array.isArray(payload.skus)
    ? payload.skus
    : (Array.isArray(pack.skus) ? pack.skus : []);
  const skus = rawSkus.map((sku, idx) => {
    const draftSku =
      draftSkusByKey.get(String(sku.sku_id ?? '')) ||
      draftSkusByKey.get(String(sku.spec ?? sku.sku_name ?? '')) ||
      {};
    return {
      index: idx,
      skuName: String(sku.sku_name ?? sku.skuName ?? sku.name ?? sku.spec ?? `SKU-${idx + 1}`),
      specLabel: String(sku.spec_label ?? sku.specLabel ?? draftSku.spec_label ?? ''),
      merchantCode: String(sku.merchant_code ?? sku.merchantCode ?? sku.outer_id ?? sku.out_sku_sn ?? sku.code ?? draftSku.merchant_code ?? ''),
      groupPrice: sku.group_price ?? sku.groupPrice ?? sku.price ?? draftSku.price ?? '',
      singlePrice: sku.single_price ?? sku.singlePrice ?? sku.normal_price ?? draftSku.single_price ?? '',
      price: sku.price ?? sku.group_price ?? sku.groupPrice ?? draftSku.price ?? '',
      stock: sku.stock ?? sku.quantity ?? draftSku.stock ?? '',
      imageSha256: String(sku.image_sha256 ?? sku.imageSha256 ?? sku.sha256 ?? ''),
    };
  });
  const referencePrice = String(
    payload.reference_price ??
      payload.referencePrice ??
      pack.reference_price ??
      pack.referencePrice ??
      '',
  ).trim();

  const media = payload.media ?? pack.media ?? payload;
  const normAsset = (item, fallbackRole, idx) => {
    if (typeof item === 'string') {
      const filename = `${fallbackRole}_${idx + 1}.jpg`;
      return {
        sha256: item,
        filename,
        role: fallbackRole,
        contentType: fallbackRole === 'video' || fallbackRole === 'video_explain' ? 'video/mp4' : 'image/jpeg',
        isVideo: fallbackRole === 'video' || fallbackRole === 'video_explain',
      };
    }
    const sha256 = String(item?.sha256 ?? item?.local_sha256 ?? item?.digest ?? '');
    const role = String(item?.role ?? fallbackRole);
    const rawContentType = String(
      item?.content_type ?? item?.contentType ?? item?.mime_type ?? '',
    ).trim();
    const isVideo = isVideoAssetItem({
      role,
      contentType: rawContentType,
      filename: item?.filename ?? item?.name ?? '',
    });
    const filename = String(
      item?.filename ?? item?.name ?? `${role}_${idx + 1}.${isVideo ? 'mp4' : 'jpg'}`,
    );
    return {
      sha256,
      filename,
      role,
      skuName: item?.sku_name ?? item?.skuName ?? '',
      contentType: rawContentType || (isVideo ? 'video/mp4' : 'image/jpeg'),
      isVideo,
      width: Number(item?.width || 0) || 0,
      height: Number(item?.height || 0) || 0,
      durationSec: Number(item?.duration_sec ?? item?.durationSec ?? item?.duration ?? 0) || 0,
    };
  };

  const mainList =
    media.main_images ?? media.mainImages ?? media.main ?? pack.main_images ?? pack.main;
  const mainImages = (Array.isArray(mainList) ? mainList : []).map((it, i) =>
    normAsset(it, 'main', i),
  );

  const skuList =
    media.sku_images ?? media.skuImages ?? media.sku ?? pack.sku_images ?? pack.sku;
  const skuImages = (Array.isArray(skuList) ? skuList : []).map((it, i) =>
    normAsset(it, 'sku', i),
  );

  const detailList =
    media.detail_images ?? media.detailImages ?? media.detail ?? pack.detail_images ?? pack.detail;
  const detailImages = (Array.isArray(detailList) ? detailList : []).map((it, i) =>
    normAsset(it, 'detail', i),
  );

  const videoList =
    media.videos ?? media.video ?? pack.videos ?? pack.video;
  const videos = (Array.isArray(videoList) ? videoList : []).map((it, i) =>
    normAsset(it, 'video', i),
  );

  const videoExplainList =
    media.video_explain ?? media.videoExplain ?? pack.video_explain ?? pack.videoExplain;
  const videoExplains = (Array.isArray(videoExplainList) ? videoExplainList : []).map((it, i) =>
    normAsset(it, 'video_explain', i),
  );

  const supplementList =
    media.supplement ?? media.supplements ?? pack.supplement ?? pack.supplements;
  const supplementItems = (Array.isArray(supplementList) ? supplementList : []).map((it, i) =>
    normAsset(it, 'supplement', i),
  );

  const rawMaterials = Array.isArray(pack.materials ?? payload.materials)
    ? (pack.materials ?? payload.materials).map((it, i) => normAsset(it, it.role || 'main', i))
    : [...mainImages, ...skuImages, ...detailImages, ...videos, ...videoExplains, ...supplementItems];

  const seen = new Set();
  const allMaterials = [];
  for (const item of rawMaterials) {
    const key = `${item.sha256}:${item.role}`;
    if (!item.sha256 || seen.has(key)) continue;
    seen.add(key);
    allMaterials.push(item);
  }

  return {
    coreId,
    packId,
    packVersion,
    coreRevision,
    manifestSha256,
    title,
    brand,
    brandMode,
    brandInfo: rawBrandInfo || null,
    model,
    itemNum,
    folderName,
    videoFolderName,
    skus,
    referencePrice,
    mainImages,
    skuImages,
    detailImages,
    videos,
    videoExplains,
    supplementItems,
    allMaterials,
    raw: pack,
  };
}

export function indexMappingsBySha(mappings) {
  const list = Array.isArray(mappings)
    ? mappings
    : (Array.isArray(mappings?.mappings) ? mappings.mappings : (Array.isArray(mappings?.items) ? mappings.items : []));
  const bySha = new Map();
  for (const m of list) {
    const sha = String(m?.local_sha256 ?? m?.localSha256 ?? m?.sha256 ?? '').trim().toLowerCase();
    if (!sha) continue;
    bySha.set(sha, {
      sha256: sha,
      role: String(m?.role ?? ''),
      folderName: String(m?.folder_name ?? m?.folderName ?? ''),
      mediaScope: String(m?.media_scope ?? m?.mediaScope ?? '').trim().toLowerCase(),
      remoteId: String(m?.remote_id ?? m?.remoteId ?? ''),
      remoteName: String(m?.remote_name ?? m?.remoteName ?? m?.filename ?? ''),
      remoteUrl: String(m?.remote_url ?? m?.remoteUrl ?? ''),
    });
  }
  return bySha;
}

/**
 * 构建标准化回读 Diff 报告（纯只读对比）。
 */
export function buildDiffReport(expected, actual, { includeSinglePrice = false } = {}) {
  const items = [];
  const pushItem = (field, label, exp, act, { numeric = false } = {}) => {
    const expStr = numeric ? normalizeNumericText(exp) : normalizeText(exp);
    const actStr = numeric ? normalizeNumericText(act) : normalizeText(act);
    let status = 'match';
    if (!actStr && expStr) {
      status = 'missing';
    } else if (expStr !== actStr) {
      status = 'mismatch';
    }
    items.push({ field, label, expected: expStr, actual: actStr, status });
  };

  pushItem('title', '商品标题', expected.title, actual.title);
  pushItem('skuCount', 'SKU 行数', expected.skus.length, actual.skuRows.length, { numeric: true });

  const rowCount = Math.max(expected.skus.length, actual.skuRows.length);
  for (let i = 0; i < rowCount; i += 1) {
    const expSku = expected.skus[i] || {};
    const actSku = actual.skuRows[i] || {};
    const prefix = `SKU #${i + 1}${expSku.skuName ? ` (${expSku.skuName})` : ''}`;

    if (includeSinglePrice) {
      pushItem(`sku[${i}].groupPrice`, `${prefix} 拼单价`, expSku.groupPrice ?? expSku.price, actSku.groupPrice, { numeric: true });
      if (expSku.singlePrice !== '' && expSku.singlePrice !== undefined && expSku.singlePrice !== null) {
        pushItem(`sku[${i}].singlePrice`, `${prefix} 单买价`, expSku.singlePrice, actSku.singlePrice, { numeric: true });
      }
    } else {
      pushItem(`sku[${i}].price`, `${prefix} 价格`, expSku.price ?? expSku.groupPrice, actSku.price, { numeric: true });
    }
    pushItem(`sku[${i}].stock`, `${prefix} 库存`, expSku.stock, actSku.stock, { numeric: true });
    pushItem(`sku[${i}].merchantCode`, `${prefix} 商家编码`, expSku.merchantCode, actSku.merchantCode);
  }

  pushItem('mainImageCount', '主图数量', expected.mainImages.length, actual.mainImageCount, { numeric: true });
  if (expected.skuImages.length > 0 || actual.skuImageCount > 0) {
    pushItem('skuImageCount', 'SKU 图数量', expected.skuImages.length, actual.skuImageCount, { numeric: true });
  }
  pushItem('detailImageCount', '详情图数量', expected.detailImages.length, actual.detailImageCount, { numeric: true });
  pushItem('videoCount', '视频数量', expected.videos.length, actual.videoCount, { numeric: true });

  const matched = items.filter((it) => it.status === 'match').length;
  const mismatched = items.filter((it) => it.status === 'mismatch').length;
  const missing = items.filter((it) => it.status === 'missing').length;

  return {
    ok: mismatched === 0 && missing === 0,
    summary: {
      total: items.length,
      matched,
      mismatched,
      missing,
    },
    items,
  };
}

/**
 * 抽象基类：定义三平台适配器必须实现的标准接口。
 */
export class BasePlatformAdapter {
  constructor(platform) {
    this.platform = platform;
    this.meta = PLATFORM_URLS[platform] || { label: platform, materialSpace: '', publish: '', endpointNote: '' };
  }

  get platformLabel() {
    return this.meta.label;
  }

  isReadOnlyLocked(context) {
    return (
      context?.listingState === LISTING_STATE.ONSALE ||
      context?.listingState === LISTING_STATE.UNDER_REVIEW
    );
  }

  _guardWritable(doc, url) {
    const ctx = this.detectContext(doc, url || doc?.location?.href || '');
    if (this.isReadOnlyLocked(ctx)) {
      return {
        locked: true,
        context: ctx,
        result: {
          ok: false,
          locked: true,
          listingState: ctx.listingState,
          reason: ctx.lockReason || '检测到当前为在售/审核中商品，已锁定只读防止误改',
        },
      };
    }
    return { locked: false, context: ctx, result: null };
  }

  detectContext(_doc, _url) {
    throw new Error(`${this.platform}: detectContext() 未实现`);
  }

  checkMaterialFolder(_doc, _expectedFolder) {
    throw new Error(`${this.platform}: checkMaterialFolder() 未实现`);
  }

  async ensureMaterialFolder(_doc, _expectedFolder, _gate, _shopKey) {
    throw new Error(`${this.platform}: ensureMaterialFolder() 未实现`);
  }

  async uploadMaterialFile(_doc, _fileSpec, _gate, _shopKey) {
    throw new Error(`${this.platform}: uploadMaterialFile() 未实现`);
  }

  async fillBasic(_doc, _pack, _gate, _shopKey) {
    throw new Error(`${this.platform}: fillBasic() 未实现`);
  }

  async fillSkus(_doc, _pack, _gate, _shopKey) {
    throw new Error(`${this.platform}: fillSkus() 未实现`);
  }

  async injectImagesFromSpace(_doc, _pack, _mappings, _gate, _shopKey) {
    throw new Error(`${this.platform}: injectImagesFromSpace() 未实现`);
  }

  async injectVideosFromSpace(_doc, _pack, _mappings, _gate, _shopKey) {
    throw new Error(`${this.platform}: injectVideosFromSpace() 未实现`);
  }

  readbackDiff(_doc, _pack) {
    throw new Error(`${this.platform}: readbackDiff() 未实现`);
  }

  extractReceipt(_doc, _url) {
    throw new Error(`${this.platform}: extractReceipt() 未实现`);
  }
}
