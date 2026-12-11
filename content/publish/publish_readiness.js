/**
 * 三平台商品发布页（PDD / TB / JD）就绪度状态机、按钮门控与展示规格
 *
 * 纯 ES 模块：无 Chrome 运行时依赖、无全局副作用、严禁使用 innerHTML。
 */

import { isVideoAssetItem } from './adapters/base_adapter.js';

export const READINESS_STATUS = Object.freeze({
  UNSELECTED: 'unselected',
  LOADING: 'loading',
  FETCH_ERROR: 'fetch_error',
  PACK_MISSING: 'pack_missing',
  MATERIALS_EMPTY: 'materials_empty',
  MATERIALS_UNUPLOADED: 'materials_unuploaded',
  MATERIALS_PARTIAL: 'materials_partial',
  READY: 'ready',
});

/**
 * 判断 PACK_LATEST 响应是否包含已编译的平台资料包。
 * 对 HTTP 200 `{ ok: true, data: { pack: null, draft } }` 必须返回 false。
 */
export function hasCompiledPackResponse(packResp) {
  if (!packResp || typeof packResp !== 'object' || packResp.ok === false) {
    return false;
  }
  const rawPackPayload =
    packResp.data && typeof packResp.data === 'object' ? packResp.data : packResp;
  if (!rawPackPayload || typeof rawPackPayload !== 'object') {
    return false;
  }
  if ('pack' in rawPackPayload) {
    const inner = rawPackPayload.pack;
    return Boolean(
      inner &&
        typeof inner === 'object' &&
        !Array.isArray(inner) &&
        Object.keys(inner).length > 0,
    );
  }
  return Boolean(
    rawPackPayload.pack_id ||
      rawPackPayload.media ||
      rawPackPayload.materials ||
      rawPackPayload.main_images ||
      (Array.isArray(rawPackPayload.skus) && rawPackPayload.skus.length > 0) ||
      rawPackPayload.title,
  );
}

/**
 * 素材角色 → 发布动作分组：③ 空间选图（主图/SKU/详情）、④ 空间视频（主图视频）、补充区仅上传不填槽。
 */
const ROLE_GROUP = Object.freeze({
  main: 'images',
  main_3x4: 'images',
  sku: 'images',
  detail: 'images',
  video: 'videos',
  video_explain: 'videos',
  supplement: 'supplement',
});

export const MATERIAL_ROLE_LABELS = Object.freeze({
  main: '主图',
  main_3x4: '3:4主图',
  sku: 'SKU图',
  detail: '详情图',
  video: '主图视频',
  video_explain: '商品讲解视频',
  supplement: '补充素材',
});

const MISSING_ROLE_ORDER = ['main', 'main_3x4', 'sku', 'detail', 'video', 'video_explain', 'supplement'];

function emptyGroups() {
  return {
    images: { ready: 0, total: 0, missing: 0 },
    videos: { ready: 0, total: 0, missing: 0 },
    supplement: { ready: 0, total: 0, missing: 0 },
  };
}

/**
 * 统计资料包中 allMaterials 在素材空间映射表中的就绪数量（含按发布动作分组、按空间分组与按角色的缺失明细）。
 */
export function computeMaterialReadiness(pack, mappingsBySha) {
  const materials = Array.isArray(pack?.allMaterials) ? pack.allMaterials : [];
  const hasSha =
    mappingsBySha instanceof Map
      ? (sha) => mappingsBySha.has(sha)
      : mappingsBySha && typeof mappingsBySha === 'object'
        ? (sha) => Object.prototype.hasOwnProperty.call(mappingsBySha, sha)
        : () => false;

  const groups = emptyGroups();
  const spaces = {
    image: { ready: 0, total: 0, missing: 0 },
    video: { ready: 0, total: 0, missing: 0 },
  };
  const missingByRole = {};
  let ready = 0;
  for (const item of materials) {
    const sha = String(item?.sha256 || '').trim().toLowerCase();
    const role = String(item?.role || 'main');
    const groupKey = ROLE_GROUP[role] || 'images';
    const group = groups[groupKey];
    const space = (item?.isVideo === true || isVideoAssetItem(item)) ? spaces.video : spaces.image;
    group.total += 1;
    space.total += 1;
    if (sha && hasSha(sha)) {
      ready += 1;
      group.ready += 1;
      space.ready += 1;
    } else {
      group.missing += 1;
      space.missing += 1;
      missingByRole[role] = (missingByRole[role] || 0) + 1;
    }
  }
  const total = materials.length;
  return {
    ready,
    total,
    missing: Math.max(0, total - ready),
    groups,
    spaces,
    missingByRole,
  };
}

/**
 * 把按角色的缺失明细格式化为「主图视频 1、详情图 2」。
 */
export function formatMissingRoles(missingByRole) {
  const src = missingByRole && typeof missingByRole === 'object' ? missingByRole : {};
  const keys = [
    ...MISSING_ROLE_ORDER.filter((k) => src[k] > 0),
    ...Object.keys(src).filter((k) => !MISSING_ROLE_ORDER.includes(k) && src[k] > 0),
  ];
  return keys.map((k) => `${MATERIAL_ROLE_LABELS[k] || k} ${src[k]}`).join('、');
}

const ROOT_FOLDER_NAMES = new Set([
  '',
  '默认',
  '默认文件夹',
  '默认目录',
  '全部文件',
  '全部图片',
  '全部素材',
  '全部视频',
  '未分组',
  '根目录',
  '回收站',
]);

/**
 * 商品专属素材目录是否可用于「按目录 + 文件名」兜底匹配（非空、非根目录、非自动占位名）。
 */
export function isMatchableFolder(folderName) {
  const parts = String(folderName || '')
    .split(/[>›»/\\]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const leaf = parts[parts.length - 1] || '';
  if (ROOT_FOLDER_NAMES.has(leaf)) return false;
  if (/^[A-Za-z0-9_-]+_tb_\d+$/i.test(leaf)) return false;
  return true;
}

/**
 * 解析发布条当前综合就绪态。
 * - `ready` 仅在 `hasPack && !mappingsError && total > 0 && missing === 0` 时成立。
 * - 当资料包存在但 `videos: []` 时，只要其余 `allMaterials`（`total > 0`）均已映射，即为 `ready`。
 * - 当 `videos` 非空且未映射时，`missing > 0`，状态为 `materials_partial` 或 `materials_unuploaded`。
 */
export function resolvePublishReadiness({
  selectedCoreId = '',
  pack = null,
  packStatus = '',
  mappingsBySha = null,
  mappingsError = '',
  readOnlyLocked = false,
  riskBroken = false,
  running = false,
  paused = false,
  errorMessage = '',
} = {}) {
  const coreId = String(selectedCoreId || '').trim();
  const normalizedMappingsError = String(mappingsError || '').trim();
  const baseFlags = {
    readOnlyLocked: Boolean(readOnlyLocked),
    riskBroken: Boolean(riskBroken),
    running: Boolean(running),
    paused: Boolean(paused),
  };

  if (!coreId) {
    return {
      status: READINESS_STATUS.UNSELECTED,
      hasPack: false,
      materialsReady: false,
      ready: 0,
      total: 0,
      missing: 0,
      ...baseFlags,
      errorMessage: '',
    };
  }

  if (packStatus === READINESS_STATUS.LOADING) {
    return {
      status: READINESS_STATUS.LOADING,
      hasPack: false,
      materialsReady: false,
      ready: 0,
      total: 0,
      missing: 0,
      ...baseFlags,
      errorMessage: '',
    };
  }

  const hasPack = Boolean(
    pack &&
      typeof pack === 'object' &&
      packStatus !== READINESS_STATUS.PACK_MISSING &&
      packStatus !== READINESS_STATUS.UNSELECTED &&
      !(packStatus === READINESS_STATUS.FETCH_ERROR && !normalizedMappingsError),
  );

  if (packStatus === READINESS_STATUS.FETCH_ERROR && !hasPack) {
    return {
      status: READINESS_STATUS.FETCH_ERROR,
      hasPack: false,
      materialsReady: false,
      ready: 0,
      total: 0,
      missing: 0,
      ...baseFlags,
      errorMessage: String(errorMessage || '资料包加载失败'),
    };
  }

  if (!hasPack) {
    return {
      status: READINESS_STATUS.PACK_MISSING,
      hasPack: false,
      materialsReady: false,
      ready: 0,
      total: 0,
      missing: 0,
      ...baseFlags,
      errorMessage: '',
    };
  }

  const counts = computeMaterialReadiness(pack, mappingsBySha);

  if (normalizedMappingsError || packStatus === READINESS_STATUS.FETCH_ERROR) {
    return {
      status: READINESS_STATUS.FETCH_ERROR,
      hasPack: true,
      materialsReady: false,
      ready: 0,
      total: counts.total,
      missing: counts.total,
      ...baseFlags,
      errorMessage: String(normalizedMappingsError || errorMessage || '素材映射加载失败'),
    };
  }

  if (counts.total === 0) {
    return {
      status: READINESS_STATUS.MATERIALS_EMPTY,
      hasPack: true,
      materialsReady: false,
      ready: 0,
      total: 0,
      missing: 0,
      ...baseFlags,
      errorMessage: '',
    };
  }

  if (counts.ready === 0) {
    return {
      status: READINESS_STATUS.MATERIALS_UNUPLOADED,
      hasPack: true,
      materialsReady: false,
      ...counts,
      ...baseFlags,
      errorMessage: '',
    };
  }

  if (counts.missing > 0) {
    const imagesFolderMatchable = isMatchableFolder(pack?.folderName);
    const videosFolderMatchable = isMatchableFolder(pack?.videoFolderName || pack?.folderName);
    // 仅当存在缺失项的空间其目标目录均可匹配时，整体才提示「选图时按文件名匹配」
    const missingSpacesMatchable =
      (counts.spaces.image.missing === 0 || imagesFolderMatchable) &&
      (counts.spaces.video.missing === 0 || videosFolderMatchable);
    return {
      status: READINESS_STATUS.MATERIALS_PARTIAL,
      hasPack: true,
      materialsReady: false,
      ...counts,
      folderMatchable: missingSpacesMatchable,
      imagesFolderMatchable,
      videosFolderMatchable,
      ...baseFlags,
      errorMessage: '',
    };
  }

  return {
    status: READINESS_STATUS.READY,
    hasPack: true,
    materialsReady: true,
    ...counts,
    ...baseFlags,
    errorMessage: '',
  };
}

/**
 * 计算发布条 7 个动作按钮的 disabled 布尔值。
 *
 * 按发布动作分组独立门控（缺视频不应连带锁死已上传完毕的图片）：
 * - ③ 空间选图：主图 / SKU 图 / 详情图 全部已映射即可启用；
 * - ④ 空间视频：主图视频全部已映射才启用；
 * - 部分已上传且商品专属目录明确时，本地未记录映射的分组同样启用：
 *   选图时在该目录内按文件名兜底匹配并自动回填映射（兼容手动上传 / 视频转码超时未记录）；
 * - 按序填充全部：③④ 至少一项可用即启用，执行时自动跳过未就绪步骤；
 * - 空间补充区素材只上传不填槽，不参与 ③④ 门控。
 */
export function getPublishActionStates(readiness) {
  const r = readiness || {};
  const blocked = Boolean(r.riskBroken || r.readOnlyLocked || r.running);
  const hasPack = Boolean(r.hasPack);
  const usable =
    hasPack &&
    (r.status === READINESS_STATUS.READY || r.status === READINESS_STATUS.MATERIALS_PARTIAL);
  const isPartial = r.status === READINESS_STATUS.MATERIALS_PARTIAL;
  const imagesFolderFallback = isPartial && Boolean(r.imagesFolderMatchable);
  const videosFolderFallback = isPartial && Boolean(r.videosFolderMatchable);
  const groups = r.groups || emptyGroups();
  const groupReady = (g, allowFallback) =>
    usable && Number(g?.total) > 0 && (Number(g?.missing) === 0 || allowFallback);
  const imagesDisabled = blocked || !groupReady(groups.images, imagesFolderFallback);
  const videosDisabled = blocked || !groupReady(groups.videos, videosFolderFallback);

  return {
    basic: blocked || !hasPack,
    skus: blocked || !hasPack,
    images: imagesDisabled,
    videos: videosDisabled,
    runAll: blocked || (imagesDisabled && videosDisabled),
    diff: Boolean(r.riskBroken) || !hasPack,
    receipt: Boolean(r.riskBroken) || Boolean(r.readOnlyLocked) || !hasPack,
  };
}

function findMissingTargetSpace(readiness) {
  const spaces = readiness?.spaces;
  const imgMissing = Number(spaces?.image?.missing || 0);
  const vidMissing = Number(spaces?.video?.missing || 0);
  return vidMissing > 0 && imgMissing === 0 ? 'video' : 'image';
}

/**
 * 构建中段状态胶囊（readiness pill）的纯数据规格。
 */
export function buildReadinessBadgeSpec(readiness, { platformLabel = '', hasVideoSpace = false } = {}) {
  const r = readiness || {};
  const label = String(platformLabel || '').trim();
  const targetSpace = findMissingTargetSpace(r);
  const spaceActionText = hasVideoSpace
    ? (targetSpace === 'video' ? '去视频空间上传' : '去图片空间上传')
    : '去上传';

  switch (r.status) {
    case READINESS_STATUS.UNSELECTED:
      return {
        kind: 'span',
        tone: 'neutral',
        text: '请先选择商品资料包',
        action: 'none',
      };
    case READINESS_STATUS.LOADING:
      return {
        kind: 'span',
        tone: 'neutral',
        text: '正在检查资料包与素材状态...',
        action: 'none',
      };
    case READINESS_STATUS.FETCH_ERROR:
      if (r.hasPack) {
        return {
          kind: 'button',
          tone: 'warn',
          text: '素材映射加载失败 · 点击重试',
          action: 'retry',
          title: r.errorMessage || '点击重试加载素材空间映射',
        };
      }
      return {
        kind: 'button',
        tone: 'danger',
        text: '资料包加载失败 · 点击重试',
        action: 'retry',
        title: r.errorMessage || '点击重试加载资料包',
      };
    case READINESS_STATUS.PACK_MISSING:
      return {
        kind: 'button',
        tone: 'danger',
        text: `未生成${label}资料包 · 去整理`,
        action: 'open_dashboard',
        title: `点击前往资料库手动整理 ${label || '当前平台'} 资料包`,
      };
    case READINESS_STATUS.MATERIALS_EMPTY:
      return {
        kind: 'button',
        tone: 'warn',
        text: '资料包无可用素材 0/0（未就绪）· 去核对',
        action: 'open_dashboard',
        title: '当前资料包无有效素材，请前往资料库核对后重新整理',
      };
    case READINESS_STATUS.MATERIALS_UNUPLOADED:
      return {
        kind: 'button',
        tone: 'warn',
        text: `素材未上传 0/${r.total}（仅可填基础/SKU）· ${spaceActionText}`,
        action: 'open_material_space',
        targetSpace,
        title:
          hasVideoSpace && targetSpace === 'video'
            ? '点击新标签打开视频空间上传缺失视频（不影响先用 ①② 填充基础信息和 SKU）'
            : '点击新标签打开素材空间上传缺失素材（不影响先用 ①② 填充基础信息和 SKU）',
      };
    case READINESS_STATUS.MATERIALS_PARTIAL: {
      const groups = r.groups || emptyGroups();
      const missingText = formatMissingRoles(r.missingByRole);
      const imagesOk = Number(groups.images?.total) > 0 && Number(groups.images?.missing) === 0;
      const videosOk = Number(groups.videos?.total) > 0 && Number(groups.videos?.missing) === 0;
      if (r.folderMatchable) {
        return {
          kind: 'button',
          tone: 'warn',
          text: `缺 ${r.missing}/${r.total} 项上传记录${missingText ? `（${missingText}）` : ''} · 选图时按文件名匹配`,
          action: 'open_material_space',
          targetSpace,
          title: `本地未记录上传：${missingText || `${r.missing} 项`}。若已在${hasVideoSpace && targetSpace === 'video' ? '视频空间' : '素材空间'}商品目录中上传，③/④ 会在该目录内按文件名匹配并自动补记；若确实未上传，点击打开${hasVideoSpace && targetSpace === 'video' ? '视频空间' : (hasVideoSpace ? '图片空间' : '素材空间')}补传`,
        };
      }
      const usableSteps = ['①②', imagesOk ? '③ 空间选图' : '', videosOk ? '④ 空间视频' : '']
        .filter(Boolean)
        .join(' / ');
      return {
        kind: 'button',
        tone: 'warn',
        text: `缺 ${r.missing}/${r.total} 项未传${missingText ? `（${missingText}）` : ''} · ${spaceActionText}`,
        action: 'open_material_space',
        targetSpace,
        title: `未上传：${missingText || `${r.missing} 项`}。当前可用：${usableSteps}；点击新标签打开${hasVideoSpace && targetSpace === 'video' ? '视频空间' : (hasVideoSpace ? '图片空间' : '素材空间')}补传缺失素材`,
      };
    }
    case READINESS_STATUS.READY:
      if (r.hasPack && Number(r.total) > 0 && Number(r.missing) === 0) {
        return {
          kind: 'span',
          tone: 'ok',
          text: `素材空间 ${r.ready}/${r.total} 就绪`,
          action: 'none',
        };
      }
      return {
        kind: 'button',
        tone: 'warn',
        text: '资料包无可用素材 0/0（未就绪）· 去核对',
        action: 'open_dashboard',
        title: '当前资料包无有效素材，请前往资料库核对后重新整理',
      };
    default:
      return {
        kind: 'span',
        tone: 'neutral',
        text: '请先选择商品资料包',
        action: 'none',
      };
  }
}

/**
 * 构建顶部左侧状态徽标（bar.setBadge）的文本与色调。
 */
export function getTopBadgeSpec(readiness, { listingStateLabel = '发布页', riskReason = '' } = {}) {
  const r = readiness || {};
  const stateLabel = String(listingStateLabel || '发布页');

  if (r.riskBroken) {
    return {
      text: `风控熔断：${riskReason || '已触发保护'}`,
      tone: 'danger',
    };
  }
  if (r.readOnlyLocked) {
    return {
      text: '只读防误改锁',
      tone: 'danger',
    };
  }
  if (r.running) {
    return {
      text: r.paused ? '已暂停' : '填充执行中...',
      tone: 'warn',
    };
  }

  switch (r.status) {
    case READINESS_STATUS.UNSELECTED:
      return { text: stateLabel, tone: 'neutral' };
    case READINESS_STATUS.LOADING:
      return { text: '检查资料包...', tone: 'neutral' };
    case READINESS_STATUS.FETCH_ERROR:
      return { text: `${stateLabel} · 加载失败`, tone: 'danger' };
    case READINESS_STATUS.PACK_MISSING:
      return { text: `${stateLabel} · 未生成资料包`, tone: 'danger' };
    case READINESS_STATUS.MATERIALS_EMPTY:
      return { text: `${stateLabel} · 资料包无素材`, tone: 'warn' };
    case READINESS_STATUS.MATERIALS_UNUPLOADED:
      return { text: `${stateLabel} · 素材未就绪`, tone: 'warn' };
    case READINESS_STATUS.MATERIALS_PARTIAL:
      if (r.folderMatchable) {
        return { text: `${stateLabel} · 待同步 ${r.missing} 项`, tone: 'warn' };
      }
      return { text: `${stateLabel} · 素材未就绪`, tone: 'warn' };
    case READINESS_STATUS.READY:
      if (r.hasPack && Number(r.total) > 0 && Number(r.missing) === 0) {
        return { text: stateLabel, tone: 'success' };
      }
      return { text: `${stateLabel} · 资料包无素材`, tone: 'warn' };
    default:
      return { text: stateLabel, tone: 'neutral' };
  }
}

/**
 * 使用 dom_primitives.js 的 el() 渲染状态胶囊节点（供 publish_bar.js 与 DOM 测试共用）。
 */
export function renderReadinessPill(
  el,
  readiness,
  { platformLabel = '', hasVideoSpace = false, onRetry, onOpenDashboard, onOpenMaterialSpace } = {},
) {
  const spec = buildReadinessBadgeSpec(readiness, { platformLabel, hasVideoSpace });
  const toneClass = spec.tone && spec.tone !== 'neutral' ? ` ${spec.tone}` : '';
  const attrs = {
    className: `sp-pub-pill${toneClass}`,
    'data-role': 'readiness-pill',
    'data-readiness-state': String(readiness?.status || READINESS_STATUS.UNSELECTED),
  };
  if (spec.targetSpace) {
    attrs['data-target-space'] = spec.targetSpace;
  }
  if (spec.title) {
    attrs.title = spec.title;
  }
  if (spec.kind === 'button') {
    attrs.type = 'button';
    if (spec.action === 'retry' && typeof onRetry === 'function') {
      attrs.onClick = onRetry;
    } else if (spec.action === 'open_dashboard' && typeof onOpenDashboard === 'function') {
      attrs.onClick = onOpenDashboard;
    } else if (spec.action === 'open_material_space' && typeof onOpenMaterialSpace === 'function') {
      attrs.onClick = () => onOpenMaterialSpace(spec.targetSpace || 'image');
    }
  }
  return el(spec.kind, attrs, spec.text);
}
