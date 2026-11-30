/**
 * 【优先 1】拼多多（mms.pinduoduo.com）素材空间 + 发布页完整适配器
 *
 * - 素材空间：/material/*（商品专属文件夹门禁、建夹/切夹、L2 串行 DataTransfer 上传与远端映射记录）
 * - 发布页：/goods/goods_add/*（在售/审核中只读锁、L1 基础信息与 SKU 快填、L2 空间选图与视频注入、回读 Diff、被动回执提取）
 * - 绝对红线：严禁点击保存草稿、提交商品、立即发布或上架按钮。
 */

import { injectFilesToInput, setNativeInputValue } from '../../../shared/dom_primitives.js';
import {
  compactAssetNameKey,
  normalizeAssetNameKey,
  stripFileExt,
} from '../material_diff.js';
import {
  BasePlatformAdapter,
  LISTING_STATE,
  buildDiffReport,
  findClickableByText,
  formatItemNumberCode,
  indexMappingsBySha,
  isForbiddenSubmitElement,
  isRootOrDefaultFolder,
  normalizeFolderName,
  normalizePack,
  parseUrlParams,
  queryAllFirst,
  queryFirst,
  safeClick,
} from './base_adapter.js';

export const PDD_SELECTORS = Object.freeze({
  context: {
    shopName: [
      '[data-testid="shop-name"]',
      '.user-name-name .user-name-text',
      '.mms-shop-name',
      '.mall-name',
      '.header-mall-name',
      '.shop-info-name',
    ],
    shopIdAttr: ['[data-mall-id]', '[data-shop-id]'],
    statusBadges: [
      '[data-testid="goods-status"]',
      '.pdd-goods-status',
      '.goods-status-tag',
      '.goods-edit-status',
      '.status-badge',
      '.beast-tag',
      '.mms-goods-header-status',
    ],
    goodsIdNode: ['[data-goods-id]', 'input[name="goods_id"]', 'input[name="goodsId"]'],
    draftIdNode: ['[data-draft-id]', 'input[name="draft_id"]', 'input[name="draftId"]'],
  },
  material: {
    currentFolder: [
      '[data-testid="current-folder-name"]',
      '.pdd-folder-breadcrumb .is-active',
      '.pdd-folder-breadcrumb .active',
      '.material-folder-current',
      '.folder-tree .is-active',
      '.folder-tree .selected',
      '.ant-tree-node-selected',
      '.beast-breadcrumb-item:last-child',
    ],
    folderItems: [
      '[data-testid="folder-item"]',
      '.pdd-folder-item',
      '.folder-tree-item',
      '.material-folder-item',
      '.ant-tree-node-content-wrapper',
    ],
    createFolderBtn: [
      '[data-testid="create-folder-btn"]',
      '.pdd-create-folder-btn',
      '.create-folder-btn',
    ],
    folderNameInput: [
      '[data-testid="folder-name-input"]',
      '.pdd-folder-modal input',
      '.folder-name-input input',
      'input[placeholder*="文件夹"]',
      'input[placeholder*="分组名称"]',
    ],
    confirmFolderBtn: [
      '[data-testid="confirm-create-folder"]',
      '.pdd-folder-modal .confirm-btn',
      '.folder-modal-confirm',
    ],
    fileInput: [
      '[data-testid="material-file-input"]',
      'input[type="file"][accept*="image"]',
      'input[type="file"][accept*="video"]',
      'input[type="file"]',
    ],
    uploadedItems: [
      '[data-testid="material-item"]',
      '.pdd-material-card',
      '.material-card',
      '.image-space-item',
    ],
  },
  publish: {
    titleInput: [
      '[data-testid="goods-title-input"]',
      'input[name="goods_name"]',
      'input[placeholder*="商品标题"]',
      'input[placeholder*="请输入商品名称"]',
      '.goods-title input',
    ],
    brandInput: [
      '[data-testid="attr-brand-input"]',
      'input[name="brand"]',
      'input[placeholder*="品牌"]',
    ],
    modelInput: [
      '[data-testid="attr-model-input"]',
      'input[name="model"]',
      'input[placeholder*="型号"]',
    ],
    skuRows: [
      '[data-testid="sku-row"]',
      '.pdd-sku-table tbody tr',
      '.sku-table-row',
      'tr[data-sku-index]',
    ],
    skuGroupPrice: [
      'input[data-field="group_price"]',
      'input[name*="group_price"]',
      'input[placeholder*="拼单价"]',
      'input[placeholder*="团购价"]',
    ],
    skuSinglePrice: [
      'input[data-field="single_price"]',
      'input[name*="single_price"]',
      'input[placeholder*="单买价"]',
    ],
    skuStock: [
      'input[data-field="stock"]',
      'input[name*="quantity"]',
      'input[name*="stock"]',
      'input[placeholder*="库存"]',
    ],
    skuMerchantCode: [
      'input[data-field="merchant_code"]',
      'input[name*="out_sku_sn"]',
      'input[placeholder*="规格编码"]',
      'input[placeholder*="商家编码"]',
      'input[placeholder*="SKU编码"]',
    ],
    openMainImagePickerBtn: [
      '[data-testid="open-main-image-picker"]',
      '.main-images-section .open-space-btn',
      '.pdd-main-gallery .upload-from-space',
    ],
    openSkuImagePickerBtn: [
      '[data-testid="open-sku-image-picker"]',
      '.sku-image-cell .open-space-btn',
      '.pdd-sku-gallery .open-space-btn',
    ],
    openDetailImagePickerBtn: [
      '[data-testid="open-detail-image-picker"]',
      '.detail-images-section .open-space-btn',
      '.pdd-detail-gallery .upload-from-space',
    ],
    openVideoPickerBtn: [
      '[data-testid="open-video-picker"]',
      '.video-section .open-space-btn',
      '.pdd-video-gallery .upload-from-space',
    ],
    pickerModal: [
      '[data-testid="material-picker-modal"]',
      '.pdd-image-space-modal',
      '.material-picker-dialog',
    ],
    pickerFolderItems: [
      '[data-testid="picker-folder-item"]',
      '[data-testid="beast-core-tree-treeNode"]',
      '[class*="Tree_treeNode"]',
      '.picker-folder-item',
      '.folder-tree-item',
    ],
    pickerAssetItems: [
      '[data-testid="picker-asset-item"]',
      '[class*="cardBoxWrapperItem"]',
      '[data-testid="beast-core-card"]',
      '.picker-asset-item',
      '.material-card',
    ],
    pickerConfirmBtn: [
      '[data-testid="picker-confirm-btn"]',
      '.material-picker-dialog .confirm-btn',
      '.pdd-image-space-modal .confirm-btn',
    ],
    mainImageThumbs: [
      '[data-testid="main-image-thumb"]',
      '[class*="MaterialModalButton_v2_imgContainer"]',
      '.main-images-section .image-thumb',
      '.pdd-main-gallery img[src]',
    ],
    skuImageThumbs: [
      '[data-testid="sku-image-thumb"]',
      'td.sku-preview-cell [class*="MaterialModalButton_imgContainer"]',
      'td.sku-preview-cell img[src]',
      '.sku-table-row .sku-thumb',
      '.pdd-sku-table .sku-thumb img[src]',
    ],
    detailImageThumbs: [
      '[data-testid="detail-image-thumb"]',
      '.detail-images-section .image-thumb',
      '.pdd-detail-gallery img[src]',
    ],
    videoThumbs: [
      '[data-testid="video-thumb"]',
      '.video-section .video-preview-item',
      '.video-section video',
    ],
  },
});

const ONSALE_RE = /在售中|出售中|已上架|销售中|线上在售|在售商品|online_onsale|onsale/i;
const REVIEW_RE = /审核中|待审核|发布审核中|人工审核中|驳回审核中|under_review|auditing/i;
const DRAFT_RE = /草稿|编辑草稿|草稿箱|draft/i;
const BREADCRUMB_SEP_RE = /^[>›»/\\|·]+$/;
const BREADCRUMB_ROOT_LABELS = new Set(['全部文件', '全部图片', '全部素材', '默认文件夹', '默认分组']);
const BREADCRUMB_NOISE_RE = /^(上传文件|创建文件夹|新建文件夹|智能生成工具|默认排序|查询|全部|图片|视频|清空|刷新|移动|删除|该分组暂无文件|暂无文件|暂无素材|当前目录暂无文件)$/;

function parseTargetFolderInput(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { leaf: '', segments: [], path: '' };
  const segments = text
    .split(/[>›»/\\]+/)
    .map((part) => normalizeFolderName(part))
    .filter((part) => part && !BREADCRUMB_SEP_RE.test(part));
  return {
    leaf: segments[segments.length - 1] || '',
    segments,
    path: segments.join(' > '),
  };
}

function extractBreadcrumbSegments(container) {
  if (!container) return [];
  const children = Array.from(container.children || []);
  const rawParts = [];
  if (children.length >= 2) {
    for (const child of children) {
      const txt = normalizeFolderName(child.textContent || '');
      if (!txt || BREADCRUMB_SEP_RE.test(txt) || BREADCRUMB_NOISE_RE.test(txt)) continue;
      if (txt.length > 80) continue;
      for (const piece of txt.split(/[>›»]+/)) {
        const clean = normalizeFolderName(piece);
        if (clean && !BREADCRUMB_SEP_RE.test(clean) && !BREADCRUMB_NOISE_RE.test(clean)) {
          rawParts.push(clean);
        }
      }
    }
  } else {
    const full = normalizeFolderName(container.textContent || '');
    for (const piece of full.split(/[>›»]+/)) {
      const clean = normalizeFolderName(piece);
      if (clean && !BREADCRUMB_SEP_RE.test(clean) && !BREADCRUMB_NOISE_RE.test(clean)) {
        rawParts.push(clean);
      }
    }
  }
  const deduped = [];
  for (const part of rawParts) {
    if (deduped[deduped.length - 1] !== part) deduped.push(part);
  }
  return deduped;
}

function isInsideExtensionBar(node) {
  return Boolean(node?.closest?.('#sp-material-space-bar, #sp-publish-fill-bar'));
}

function detectPddCurrentFolderFromDom(doc, targetHint = '') {
  const directEl = queryFirst(doc, PDD_SELECTORS.material.currentFolder);
  if (directEl) {
    const directName = normalizeFolderName(directEl.textContent || directEl.value || '');
    if (directName) {
      return { currentFolder: directName, folderPath: directName, matchedBy: 'selector' };
    }
  }

  if (!doc || typeof doc.querySelectorAll !== 'function') {
    return { currentFolder: '', folderPath: '', matchedBy: 'none' };
  }

  const allNodes = Array.from(
    doc.querySelectorAll('span, a, div, li, p, b, strong, button, h1, h2, h3, h4') || [],
  ).filter((n) => !isInsideExtensionBar(n));

  // 策略 1：扫描全部「全部文件/全部图片」锚点（不因左侧导航第一个命中而提前退出），优先取含多级路径的最优面包屑
  let bestBreadcrumb = null;
  for (const node of allNodes) {
    const text = normalizeFolderName(node.textContent || '');
    if (!text || text.length > 16 || !BREADCRUMB_ROOT_LABELS.has(text)) continue;
    const hasSameChild = Array.from(node.children || []).some(
      (c) => normalizeFolderName(c.textContent || '') === text,
    );
    if (hasSameChild) continue;

    let cur = node.parentElement;
    for (let depth = 0; depth < 5 && cur; depth += 1) {
      const fullText = normalizeFolderName(cur.textContent || '');
      if (fullText.length > 260 || /素材名称/.test(fullText)) break;
      const segs = extractBreadcrumbSegments(cur);
      const rootIdx = segs.findIndex((s) => BREADCRUMB_ROOT_LABELS.has(s));
      if (rootIdx >= 0) {
        const sliced = segs.slice(rootIdx);
        if (
          sliced.length >= 2 &&
          (!bestBreadcrumb || sliced.length > bestBreadcrumb.length)
        ) {
          bestBreadcrumb = sliced;
        }
      }
      cur = cur.parentElement;
    }
  }

  if (bestBreadcrumb && bestBreadcrumb.length >= 2) {
    const currentFolder = bestBreadcrumb[bestBreadcrumb.length - 1];
    return {
      currentFolder,
      folderPath: bestBreadcrumb.slice(1).join(' / '),
      matchedBy: 'breadcrumb',
    };
  }

  // 策略 2：根据用户手输的目标文件夹名在页面主体面包屑/目录标题/高亮树节点中精准匹配
  const parsedTarget = parseTargetFolderInput(targetHint);
  if (parsedTarget.leaf && !isRootOrDefaultFolder(parsedTarget.leaf)) {
    const targetLeaf = parsedTarget.leaf;
    for (const node of allNodes) {
      const text = normalizeFolderName(node.textContent || '');
      if (!text || text.length > 120) continue;
      // 仅检查最内层精确命中目标名的节点（避免命中整棵左侧树或整张表格）
      if (text !== targetLeaf) continue;
      const hasSameChild = Array.from(node.children || []).some(
        (c) => normalizeFolderName(c.textContent || '') === targetLeaf,
      );
      if (hasSameChild) continue;

      // 判定是否为当前激活目录：
      // (a) 位于含「全部文件/全部图片」或分隔符的面包屑行中；
      // (b) 位于激活/选中态目录节点（active/selected/aria-selected/current）中；
      // (c) 紧邻面包屑末段（父级包含 > 或其他层级名且不含「素材名称」表头）
      let cur = node;
      let isActiveMatch = false;
      for (let depth = 0; depth < 4 && cur; depth += 1) {
        const cls = String(cur.className || '').toLowerCase();
        const ariaSel = String(cur.getAttribute?.('aria-selected') || '').toLowerCase();
        const ariaCur = String(cur.getAttribute?.('aria-current') || '').toLowerCase();
        if (
          ariaSel === 'true' ||
          ariaCur === 'page' ||
          ariaCur === 'location' ||
          /(active|selected|current|breadcrumb)/.test(cls)
        ) {
          isActiveMatch = true;
          break;
        }
        const parentText = normalizeFolderName(cur.parentElement?.textContent || '');
        if (
          parentText.length <= 260 &&
          !parentText.includes('素材名称') &&
          (parentText.includes('全部文件') ||
            parentText.includes('全部图片') ||
            /[>›»]/.test(parentText))
        ) {
          isActiveMatch = true;
          break;
        }
        cur = cur.parentElement;
      }

      if (isActiveMatch) {
        return {
          currentFolder: targetLeaf,
          folderPath: parsedTarget.segments.join(' / ') || targetLeaf,
          matchedBy: 'target_name',
        };
      }
    }
  }

  // 若页面存在「全部文件」锚点但无子级分段，明确返回根目录
  const hasRoot = allNodes.some((n) => BREADCRUMB_ROOT_LABELS.has(normalizeFolderName(n.textContent || '')));
  if (hasRoot) {
    return { currentFolder: '全部文件', folderPath: '全部文件', matchedBy: 'root_anchor' };
  }

  return { currentFolder: '', folderPath: '', matchedBy: 'none' };
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isDirectoryFileInput(input) {
  if (!input) return true;
  if (input.webkitdirectory === true || input.directory === true) return true;
  if (typeof input.hasAttribute === 'function') {
    if (input.hasAttribute('webkitdirectory') || input.hasAttribute('directory') || input.hasAttribute('mozdirectory')) {
      return true;
    }
  }
  if (typeof input.getAttribute === 'function') {
    if (input.getAttribute('webkitdirectory') !== null || input.getAttribute('directory') !== null) {
      return true;
    }
  }
  return false;
}

function findPddMediaFileInput(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const allInputs = Array.from(doc.querySelectorAll('input[type="file"]') || []).filter(
    (inp) => !isInsideExtensionBar(inp) && !inp.disabled && !isDirectoryFileInput(inp),
  );
  if (allInputs.length === 0) return null;
  // 优先精确测试标识或显式接受 image/video 的文件上传控件
  const preferred = allInputs.find((inp) => {
    const testId = String(inp.getAttribute?.('data-testid') || '');
    const accept = String(inp.getAttribute?.('accept') || inp.accept || '').toLowerCase();
    return testId === 'material-file-input' || accept.includes('image') || accept.includes('video');
  });
  return preferred || allInputs[0];
}

function isInputStillMounted(doc, input) {
  if (!doc || !input) return false;
  if (typeof doc.contains === 'function') {
    try {
      return doc.contains(input);
    } catch {
      // FakeDocument fallback
    }
  }
  const current = Array.from(doc.querySelectorAll?.('input[type="file"]') || []);
  return current.includes(input);
}

function inspectPddUploadDialogState(doc) {
  const mediaInput = findPddMediaFileInput(doc);
  if (!doc || typeof doc.querySelectorAll !== 'function') {
    return {
      mediaInput,
      hasDialog: false,
      hasReadyPrompt: false,
      hasProgressIndicator: false,
      ready: Boolean(mediaInput),
    };
  }

  let hasDialog = false;
  let hasReadyPrompt = false;
  let hasProgressIndicator = false;
  let hasDonePrompt = false;

  const progressNodes = Array.from(
    doc.querySelectorAll('[role="progressbar"], progress, [class*="progress-bar"], [class*="upload-progress"]') || [],
  ).filter((n) => !isInsideExtensionBar(n));
  if (progressNodes.length > 0) {
    hasProgressIndicator = true;
  }

  const textNodes = Array.from(
    doc.querySelectorAll('button, span, div, p, h1, h2, h3, h4') || [],
  ).filter((n) => !isInsideExtensionBar(n));

  for (const node of textNodes) {
    const raw = String(node.textContent || '').trim();
    if (!raw || raw.length > 60) continue;
    // 仅看最内层节点，防止大容器误命中
    const hasChildText = Array.from(node.children || []).some(
      (c) => String(c.textContent || '').trim() === raw,
    );
    if (hasChildText) continue;

    if (raw === '选择文件' || raw === '上传文件夹' || raw.includes('可将图片/视频直接拖拽到此处上传')) {
      hasDialog = true;
    }
    if (raw === '选择图片/视频' || raw.includes('可将图片/视频直接拖拽到此处上传')) {
      hasReadyPrompt = true;
    }
    if (/^(正在上传|上传中|排队中|等待上传|处理中)/.test(raw) || /上传进度|正在上传\s*\d+/.test(raw)) {
      hasProgressIndicator = true;
    }
    if (/^(上传成功|上传完成|全部上传完成|已上传完成)$/.test(raw)) {
      hasDonePrompt = true;
    }
  }

  const ready = hasDialog
    ? Boolean(mediaInput) && hasReadyPrompt && !hasProgressIndicator
    : Boolean(mediaInput) && !hasProgressIndicator;

  return {
    mediaInput,
    hasDialog,
    hasReadyPrompt,
    hasProgressIndicator,
    hasDonePrompt,
    ready,
  };
}

async function waitForPddUploadComplete(
  doc,
  injectedInput,
  {
    timeoutMs = 35000,
    enterObserveMs = 2000,
    pollIntervalMs = 200,
    settleMs = 350,
    hadDialogBefore = false,
    expectedFilenames = [],
    shouldStop = null,
    onPhase = null,
  } = {},
) {
  const startAt = Date.now();
  const enterDeadline = startAt + enterObserveMs;
  const hardDeadline = startAt + timeoutMs;
  const targetNames = (Array.isArray(expectedFilenames) ? expectedFilenames : []).filter(Boolean);

  let sawUploading = false;

  // 阶段 1：短窗观察拼多多是否切入进度条态（如控件卸载、「选择图片/视频」隐藏、或进度条出现）
  while (Date.now() < enterDeadline) {
    if (shouldStop?.()) return { completed: false, stopped: true };
    const snap = inspectPddUploadDialogState(doc);
    const inputDetached = !isInputStillMounted(doc, injectedInput) || snap.mediaInput !== injectedInput;
    if (snap.hasProgressIndicator || inputDetached || (hadDialogBefore && !snap.hasReadyPrompt)) {
      sawUploading = true;
      onPhase?.('uploading');
      break;
    }
    // 非真实弹窗环境（如纯离线 DOM 单元测试）无需空等完整 2 秒
    if (!hadDialogBefore && !snap.hasDialog) {
      return { completed: true, sawUploading: false };
    }
    await sleepMs(Math.min(120, pollIntervalMs));
  }

  // 若确认在弹窗中但 2 秒内既未出现进度条也未卸载控件（极小图片秒传完毕），做一次快速就绪确认即可放行
  if (!sawUploading) {
    const snap = inspectPddUploadDialogState(doc);
    if (snap.ready) {
      return { completed: true, sawUploading: false };
    }
    sawUploading = true;
    onPhase?.('uploading');
  }

  // 阶段 2：持续等待进度条彻底结束：
  // - 情况 A：弹窗切回「选择图片/视频」就绪态 + 有效 <input type="file"> 挂回 DOM；
  // - 情况 B：上传完成后拼多多自动关闭了上传弹窗（常见于视频上传完成）；
  // - 情况 C：无进度条且本批全部文件卡片已出现在当前目录 DOM 中（或显式出现「上传成功」提示）。
  let readySince = 0;
  let completedByCard = false;
  let dialogClosed = false;
  while (Date.now() < hardDeadline) {
    if (shouldStop?.()) return { completed: false, stopped: true };
    const snap = inspectPddUploadDialogState(doc);
    const closedAfterUpload = Boolean(hadDialogBefore && !snap.hasDialog && !snap.hasProgressIndicator);
    const allCardsMounted =
      !snap.hasProgressIndicator &&
      targetNames.length > 0 &&
      targetNames.every((fname) => Boolean(findPddMaterialCardByFilename(doc, fname)));
    const donePromptReady = Boolean(!snap.hasProgressIndicator && snap.hasDonePrompt);

    if (snap.ready || closedAfterUpload || allCardsMounted || donePromptReady) {
      if (!readySince) readySince = Date.now();
      if (allCardsMounted) completedByCard = true;
      if (closedAfterUpload) dialogClosed = true;
      if (Date.now() - readySince >= settleMs) {
        onPhase?.('ready');
        return { completed: true, sawUploading: true, verifiedByCard: completedByCard, dialogClosed };
      }
    } else {
      readySince = 0;
      completedByCard = false;
      dialogClosed = false;
    }
    await sleepMs(pollIntervalMs);
  }

  return { completed: false, timedOut: true, sawUploading };
}

/**
 * 在素材空间当前目录页中按文件名严格查找已存在的素材卡片（兼容 .jpg/.jpeg 与 -/_ 差异）。
 * 仅返回真实命中的卡片，找不到返回 null（绝不回退猜测）。
 */
function findPddMaterialCardByFilename(doc, filename) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const targetStem = stripFileExt(filename || '').toLowerCase();
  const targetNorm = normalizeAssetNameKey(filename || '');
  if (!targetStem || targetStem.length < 3) return null;
  const matchName = (name) => {
    const raw = String(name || '').trim();
    if (!raw) return false;
    const stem = stripFileExt(raw).toLowerCase();
    const norm = normalizeAssetNameKey(raw);
    return stem === targetStem || (targetNorm && norm === targetNorm);
  };

  const explicitCards = queryAllFirst(doc, PDD_SELECTORS.material.uploadedItems);
  const byExplicit = explicitCards.find((card) =>
    [
      getPddCardFilename(card),
      card.getAttribute?.('data-filename'),
      card.getAttribute?.('title'),
    ].some((candidate) => matchName(candidate)),
  );
  if (byExplicit) return byExplicit;

  // 兜底：真实拼多多素材空间卡片文件名位于 beast-core-ellipsis / elli_outerWrapper / [title] 节点
  // 必须同时检查 data-filename、title 与清洗后的 textContent，防止省略号截断 textContent 屏蔽完整的 title
  const nameNodes = Array.from(
    doc.querySelectorAll(
      '[data-testid="beast-core-ellipsis"], [class*="elli_outerWrapper"], [data-filename], [title], img[alt], video[title]',
    ) || [],
  ).filter((n) => !isInsideExtensionBar(n));
  for (const node of nameNodes) {
    const candidates = [
      node.getAttribute?.('data-filename'),
      node.getAttribute?.('title'),
      node.getAttribute?.('alt'),
      node.getAttribute?.('aria-label'),
      String(node.textContent || '').replace(/\.[a-z0-9_-]+\s*\{[^}]*\}/gi, '').trim(),
    ];
    if (!candidates.some((label) => matchName(label))) continue;
    let card = node;
    for (let depth = 0; depth < 6 && card?.parentElement; depth += 1) {
      if (card.querySelector?.('img, video, [style*="background-image"]')) break;
      card = card.parentElement;
    }
    return card || node;
  }
  return null;
}

const MEDIA_FILENAME_EXT_RE = /\.(jpe?g|png|webp|gif|bmp|avif|mp4|mov|m4v|webm|avi|mkv)$/i;

function cleanPddScanFilename(raw) {
  return String(raw || '')
    .replace(/\.[a-z0-9_-]+\s*\{[^}]*\}/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isInsideNonMaterialUi(node) {
  if (!node) return true;
  if (isInsideExtensionBar(node)) return true;
  if (
    node.closest?.(
      'nav, header, [class*="pagination"], [class*="PGT_"], [class*="pager"], [class*="breadcrumb"], [data-testid="beast-core-tree"], [class*="Tree_"]',
    )
  ) {
    return true;
  }
  return false;
}

function extractPddCardRawName(card) {
  if (!card) return '';
  const isEllipsized = (s) => /\.{3}$|…$/.test(String(s || ''));
  const directAttr = cleanPddScanFilename(
    card.getAttribute?.('data-filename') || card.getAttribute?.('title') || '',
  );
  const outer = card.querySelector?.('[class*="elli_outerWrapper"]');
  if (outer) {
    const outerTitle = cleanPddScanFilename(outer.getAttribute?.('title') || '');
    const outerText = cleanPddScanFilename(outer.textContent || '');
    if (outerTitle && (!outerText || isEllipsized(outerText))) return outerTitle;
    if (outerText && !isEllipsized(outerText)) return outerText;
    if (directAttr && !isEllipsized(directAttr)) return directAttr;
    if (outerText) return outerText;
  }
  const ellipsisBox = card.querySelector?.('[data-testid="beast-core-ellipsis"]');
  if (ellipsisBox) {
    const boxTitle = cleanPddScanFilename(ellipsisBox.getAttribute?.('title') || '');
    const boxText = cleanPddScanFilename(ellipsisBox.innerText || ellipsisBox.textContent || '');
    if (boxTitle && (!boxText || isEllipsized(boxText))) return boxTitle;
    if (boxText && !isEllipsized(boxText)) return boxText;
    if (directAttr && !isEllipsized(directAttr)) return directAttr;
    if (boxText) return boxText;
  }
  const innerTitleNode = card.querySelector?.('[data-filename], [title]');
  const innerAttr = cleanPddScanFilename(
    innerTitleNode?.getAttribute?.('data-filename') || innerTitleNode?.getAttribute?.('title') || '',
  );
  return (
    directAttr ||
    innerAttr ||
    cleanPddScanFilename(card.querySelector?.('img')?.getAttribute?.('alt') || '') ||
    cleanPddScanFilename(getPddCardFilename(card))
  );
}

function extractPddMaterialPageItems(doc, pageNum = 1) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return [];
  const results = [];
  const seenCards = new Set();

  const pushCard = (card, fallbackName = '') => {
    if (!card || seenCards.has(card) || isInsideExtensionBar(card)) return;
    seenCards.add(card);
    const filename = cleanPddScanFilename(fallbackName) || extractPddCardRawName(card);
    if (!filename || BREADCRUMB_NOISE_RE.test(filename) || BREADCRUMB_ROOT_LABELS.has(filename)) return;
    const stem = stripFileExt(filename).toLowerCase();
    const normKey = normalizeAssetNameKey(filename);
    if (!stem) return;
    const remoteId = String(
      card.getAttribute?.('data-remote-id') || card.getAttribute?.('data-id') || '',
    ).trim();
    const remoteUrl = String(
      card.getAttribute?.('data-url') ||
        card.querySelector?.('img')?.getAttribute?.('src') ||
        card.querySelector?.('video')?.getAttribute?.('src') ||
        '',
    ).trim();
    results.push({
      filename,
      stem,
      normKey,
      remoteId,
      remoteUrl,
      page: pageNum,
    });
  };

  // 1. 优先提取显式素材卡片选择器（涵盖测试及常见素材网格结构）
  const explicitCards = queryAllFirst(doc, PDD_SELECTORS.material.uploadedItems).filter(
    (c) => !isInsideExtensionBar(c),
  );
  if (explicitCards.length > 0) {
    for (const card of explicitCards) {
      pushCard(card);
    }
    return results;
  }

  // 2. 真实拼多多素材空间卡片/表格行（[data-testid="beast-core-ellipsis"] / elli_outerWrapper / [data-filename] / [title]）
  const candidates = Array.from(
    doc.querySelectorAll(
      '[data-testid="beast-core-ellipsis"], [class*="elli_outerWrapper"], [data-filename], [title]',
    ) || [],
  ).filter((node) => !isInsideNonMaterialUi(node));

  for (const node of candidates) {
    const tag = String(node.tagName || '').toUpperCase();
    const hasDataFilename = Boolean(node.getAttribute?.('data-filename'));
    const isEllipsisNode =
      node.getAttribute?.('data-testid') === 'beast-core-ellipsis' ||
      /elli_outerWrapper/.test(String(node.className || ''));
    if (!hasDataFilename && !isEllipsisNode && (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT')) {
      continue;
    }

    const attrTitle = cleanPddScanFilename(
      node.getAttribute?.('data-filename') || node.getAttribute?.('title') || '',
    );
    const nodeText = cleanPddScanFilename(node.textContent || '');
    const isEllipsized = /\.{3}$|…$/.test(nodeText);
    const candidateName =
      (attrTitle && (!nodeText || isEllipsized || hasDataFilename)) ? attrTitle : (nodeText || attrTitle);
    if (!candidateName || candidateName.length > 200) continue;
    if (BREADCRUMB_NOISE_RE.test(candidateName) || BREADCRUMB_ROOT_LABELS.has(candidateName)) continue;

    // 向上定位最贴合的卡片/行容器以便去重并提取 remoteId / remoteUrl
    let card = node;
    let hasMediaAncestor = false;
    for (let depth = 0; depth < 6 && card?.parentElement; depth += 1) {
      const cardTag = String(card.tagName || '').toUpperCase();
      const cardTestId = String(card.getAttribute?.('data-testid') || '');
      const cardCls = String(card.className || '');
      if (
        cardTag === 'TR' ||
        cardTestId === 'beast-core-card' ||
        /cardBoxWrapperItem|material-card|image-space-item/i.test(cardCls) ||
        card.querySelector?.('img, video, [style*="background-image"]')
      ) {
        hasMediaAncestor = Boolean(
          card.querySelector?.('img, video, [style*="background-image"]') ||
            cardTag === 'TR' ||
            cardTestId === 'beast-core-card' ||
            /cardBoxWrapperItem|material-card|image-space-item/i.test(cardCls),
        );
        break;
      }
      card = card.parentElement;
    }

    // 仅由泛用 [title] 命中时，要求具有媒体文件后缀或处于含缩略图的卡片/行内，防止误抓页面无关提示 tooltip
    if (!hasDataFilename && !isEllipsisNode && !hasMediaAncestor && !MEDIA_FILENAME_EXT_RE.test(candidateName)) {
      continue;
    }
    pushCard(hasMediaAncestor ? card : node, candidateName);
  }

  return results;
}

function isPagerAlreadyOnLastPage(btnEl) {
  if (!btnEl) return false;
  const startNode = btnEl.parentElement || null;
  if (!startNode) return false;
  const pager =
    (typeof startNode.closest === 'function'
      ? startNode.closest('[class*="pagination"], [class*="PGT_"], [class*="pager"], nav[aria-label*="分页"]')
      : null) ||
    (/pagination|PGT_|pager/i.test(String(startNode.className || '')) ? startNode : null);
  if (!pager || typeof pager.querySelectorAll !== 'function') return false;
  const items = Array.from(pager.querySelectorAll('li, button, a, [role="button"]') || []);
  let activeNum = 0;
  let maxNum = 0;
  let hasEllipsisAfterActive = false;
  let seenActive = false;
  for (const item of items) {
    const raw = String(item.textContent || '').replace(/\s+/g, '').trim();
    const cls = String(item.className || '');
    const isActive =
      /active|current|selected|PGT_active|PGT_cur/i.test(cls) ||
      String(item.getAttribute?.('aria-current') || '').toLowerCase() === 'page';
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) {
        if (n > maxNum) maxNum = n;
        if (isActive) {
          activeNum = n;
          seenActive = true;
        }
      }
    } else if (seenActive && (/\.{2,}|…|•••/.test(raw) || /jump-next|ellipsis|more/i.test(cls))) {
      hasEllipsisAfterActive = true;
    }
  }
  return activeNum > 0 && maxNum > 0 && activeNum >= maxNum && !hasEllipsisAfterActive;
}

function isPaginationBtnDisabled(el) {
  if (!el) return true;
  if (el.disabled) return true;
  if (el.hidden || el.style?.display === 'none' || el.style?.visibility === 'hidden') return true;
  if (el.getAttribute?.('disabled') !== null && el.getAttribute?.('disabled') !== undefined) {
    return true;
  }
  if (String(el.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true') return true;
  if (/disabled/i.test(String(el.className || ''))) return true;
  if (typeof el.closest === 'function') {
    const disabledAnc = el.closest('[aria-disabled="true"], [disabled]');
    if (disabledAnc && disabledAnc !== el) return true;
  }
  const parent = el.parentElement;
  if (parent) {
    const pTag = String(parent.tagName || '').toUpperCase();
    const pCls = String(parent.className || '');
    if (
      (pTag === 'LI' || /pagination|PGT_|pager/i.test(pCls)) &&
      (/disabled/i.test(pCls) ||
        String(parent.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true')
    ) {
      return true;
    }
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const cs = window.getComputedStyle(el);
      if (cs && (cs.pointerEvents === 'none' || cs.cursor === 'not-allowed')) {
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

function findPddMaterialNextPageBtn(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const selectors = [
    '[data-testid="beast-core-pagination-next"]',
    '[class*="PGT_next"]',
    'li.ant-pagination-next button',
    'li.ant-pagination-next a',
    'li.ant-pagination-next',
    '[aria-label="下一页"]',
    'button[title="下一页"]',
    'a[title="下一页"]',
  ];
  for (const sel of selectors) {
    let nodes = [];
    try {
      nodes = Array.from(doc.querySelectorAll(sel) || []);
    } catch {
      nodes = [];
    }
    for (const node of nodes) {
      if (isInsideExtensionBar(node) || isForbiddenSubmitElement(node)) continue;
      if (isPaginationBtnDisabled(node) || isPagerAlreadyOnLastPage(node)) continue;
      return node;
    }
  }

  // 回退：仅在明确分页容器内匹配「下一页」「>」「›」，严禁误抓面包屑分隔符（如 全部文件 > 示例品牌）
  const clickables = Array.from(doc.querySelectorAll('button, a, [role="button"], li') || []);
  for (const node of clickables) {
    if (isInsideExtensionBar(node) || isForbiddenSubmitElement(node)) continue;
    if (typeof node.closest === 'function' && node.closest('[class*="breadcrumb"], [class*="BREAD"], [class*="crumb"]')) {
      continue;
    }
    if (isPaginationBtnDisabled(node) || isPagerAlreadyOnLastPage(node)) continue;
    const text = String(node.textContent || '').replace(/\s+/g, '').trim();
    const aria = String(node.getAttribute?.('aria-label') || '').trim();
    if (text === '下一页' || aria === '下一页') {
      return node;
    }
    if (text === '>' || text === '›') {
      const inPager = Boolean(
        typeof node.closest === 'function' &&
          node.closest('[class*="pagination"], [class*="PGT_"], [class*="pager"]'),
      );
      if (inPager) return node;
    }
  }
  return null;
}

function findPddMaterialPrevPageBtn(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const selectors = [
    '[data-testid="beast-core-pagination-prev"]',
    '[class*="PGT_prev"]',
    'li.ant-pagination-prev button',
    'li.ant-pagination-prev a',
    'li.ant-pagination-prev',
    '[aria-label="上一页"]',
    'button[title="上一页"]',
    'a[title="上一页"]',
  ];
  for (const sel of selectors) {
    let nodes = [];
    try {
      nodes = Array.from(doc.querySelectorAll(sel) || []);
    } catch {
      nodes = [];
    }
    for (const node of nodes) {
      if (isInsideExtensionBar(node) || isForbiddenSubmitElement(node)) continue;
      if (isPaginationBtnDisabled(node)) continue;
      return node;
    }
  }
  const clickables = Array.from(doc.querySelectorAll('button, a, [role="button"], li') || []);
  for (const node of clickables) {
    if (isInsideExtensionBar(node) || isForbiddenSubmitElement(node)) continue;
    if (isPaginationBtnDisabled(node)) continue;
    const text = String(node.textContent || '').replace(/\s+/g, '').trim();
    const aria = String(node.getAttribute?.('aria-label') || '').trim();
    if (text === '上一页' || aria === '上一页') return node;
  }
  return null;
}

function findPddMaterialFirstPageBtn(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const directSelectors = [
    '[data-testid="beast-core-pagination-item-1"]',
    'li.ant-pagination-item-1 button',
    'li.ant-pagination-item-1 a',
    'li.ant-pagination-item-1',
    '[data-page="1"]',
  ];
  for (const sel of directSelectors) {
    let nodes = [];
    try {
      nodes = Array.from(doc.querySelectorAll(sel) || []);
    } catch {
      nodes = [];
    }
    for (const node of nodes) {
      if (isInsideExtensionBar(node) || isForbiddenSubmitElement(node)) continue;
      if (isPaginationBtnDisabled(node)) continue;
      return node;
    }
  }
  // 在分页容器内查找文本精确为 "1" 的页码按钮
  const pagers = Array.from(
    doc.querySelectorAll(
      '[data-testid*="pagination"], [class*="PGT_"], [class*="pagination"], [class*="pager"], ul.ant-pagination',
    ) || [],
  ).filter((p) => !isInsideExtensionBar(p));
  for (const pager of pagers) {
    const items = Array.from(pager.querySelectorAll?.('li, button, a, [role="button"]') || []);
    for (const item of items) {
      if (isInsideExtensionBar(item) || isForbiddenSubmitElement(item)) continue;
      if (isPaginationBtnDisabled(item)) continue;
      const text = String(item.textContent || '').replace(/\s+/g, '').trim();
      if (text === '1') {
        const innerBtn = item.querySelector?.('button, a');
        return innerBtn && !isPaginationBtnDisabled(innerBtn) ? innerBtn : item;
      }
    }
  }
  return null;
}

function buildPageSignature(items) {
  return (Array.isArray(items) ? items : [])
    .map((it) => `${it.normKey || it.stem || it.filename}#${it.remoteId || ''}`)
    .filter(Boolean)
    .join('|');
}

function buildUploadedItemResult(doc, fileSpec, currentFolder) {
  const uploadedCards = queryAllFirst(doc, PDD_SELECTORS.material.uploadedItems);
  const targetNorm = normalizeAssetNameKey(fileSpec.filename || '');
  const matchedCard = uploadedCards.find((card) => {
    const cardName = getPddCardFilename(card) || String(card.getAttribute?.('data-filename') || card.textContent || '');
    if (!cardName) return false;
    if (fileSpec.filename && cardName.includes(fileSpec.filename)) return true;
    const cardNorm = normalizeAssetNameKey(cardName);
    return Boolean(targetNorm && cardNorm && (cardNorm === targetNorm || cardNorm.includes(targetNorm)));
  }) || findPddMaterialCardByFilename(doc, fileSpec.filename || '');

  const remoteName =
    (matchedCard ? getPddCardFilename(matchedCard) : '') ||
    matchedCard?.getAttribute?.('data-filename') ||
    fileSpec.filename ||
    'asset.jpg';
  const remoteId =
    matchedCard?.getAttribute?.('data-remote-id') ||
    matchedCard?.getAttribute?.('data-id') ||
    remoteName ||
    `pdd_local_${String(fileSpec.sha256 || '').slice(0, 12)}`;
  const remoteUrl =
    matchedCard?.getAttribute?.('data-url') ||
    matchedCard?.querySelector?.('img')?.getAttribute?.('src') ||
    '';

  return {
    ok: true,
    folderName: currentFolder,
    remoteId,
    remoteName,
    remoteUrl,
    sha256: fileSpec.sha256 || '',
    role: fileSpec.role || 'main',
  };
}

function isEditableTextInput(el) {
  if (!el || isInsideExtensionBar(el) || el.disabled) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false;
  const type = String(el.type || el.getAttribute?.('type') || 'text').toLowerCase();
  if (['file', 'radio', 'checkbox', 'hidden', 'submit', 'button'].includes(type)) return false;
  if (String(el.className || '').includes('mms-header_search')) return false;
  return true;
}

function findPddLabeledInput(doc, selectors, labelPatterns) {
  const direct = queryFirst(doc, selectors);
  if (direct) return direct;
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;

  const patterns = Array.isArray(labelPatterns) ? labelPatterns : [labelPatterns];

  // 策略 0（最精准）：正向从标签文本节点（如「商品货号」「型号」「品牌」）找紧随其后的输入控件，天然支持拼多多一行多列属性网格
  const labelCandidates = Array.from(
    doc.querySelectorAll('label, span, div, p, th, td, dt') || [],
  ).filter((node) => !isInsideExtensionBar(node));
  for (const labelNode of labelCandidates) {
    const rawText = String(labelNode.textContent || '').replace(/\s+/g, '').replace(/[:：*]/g, '').trim();
    if (!rawText || rawText.length > 16) continue;
    const hasSameChild = Array.from(labelNode.children || []).some(
      (c) => String(c.textContent || '').replace(/\s+/g, '').replace(/[:：*]/g, '').trim() === rawText,
    );
    if (hasSameChild) continue;
    if (!patterns.some((re) => re.test(rawText))) continue;

    // 先找同级后续兄弟内的输入框，再逐层向上（最多 3 层）在包含该字段的独立格子内找唯一文本输入框
    let cur = labelNode;
    for (let depth = 0; depth < 4 && cur; depth += 1) {
      let sib = cur.nextElementSibling;
      while (sib) {
        if (isEditableTextInput(sib)) return sib;
        const sibInputs = Array.from(sib.querySelectorAll?.('input, textarea') || []).filter(isEditableTextInput);
        if (sibInputs.length === 1) return sibInputs[0];
        if (sibInputs.length > 1) break;
        sib = sib.nextElementSibling;
      }
      const parent = cur.parentElement;
      if (parent) {
        const parentInputs = Array.from(parent.querySelectorAll?.('input, textarea') || []).filter(isEditableTextInput);
        if (parentInputs.length === 1) return parentInputs[0];
        if (parentInputs.length > 1) break;
      }
      cur = parent;
    }
  }

  const inputs = Array.from(doc.querySelectorAll('input, textarea') || []).filter(isEditableTextInput);

  for (const input of inputs) {
    let cur = input;
    for (let depth = 0; depth < 6 && cur; depth += 1) {
      // 策略 A：检查当前节点或其祖先的「前一个兄弟节点」（拼多多属性区常见左右两栏布局：label div + input div）
      const prev = cur.previousElementSibling;
      if (prev) {
        const prevText = String(prev.textContent || '').replace(/\s+/g, ' ').trim();
        if (prevText && prevText.length <= 40 && patterns.some((re) => re.test(prevText))) {
          return input;
        }
      }
      // 策略 B：检查紧凑父容器自身文本（非整块大表单）
      const parent = cur.parentElement;
      if (parent) {
        const text = String(parent.textContent || '').replace(/\s+/g, ' ').trim();
        if (text && text.length <= 120 && !text.includes('商品标题组成') && patterns.some((re) => re.test(text))) {
          const siblingInputs = Array.from(parent.querySelectorAll?.('input, textarea') || []).filter(isEditableTextInput);
          if (siblingInputs.length === 1 && siblingInputs[0] === input) {
            return input;
          }
        }
      }
      cur = parent;
    }
  }
  return null;
}

function mapSkuColumnByHeaderText(headerText) {
  const t = String(headerText || '').replace(/\s+/g, '').trim();
  if (!t) return '';
  if (/拼单价|团购价|拼团价/.test(t)) return 'groupPrice';
  if (/单买价|单独购买价/.test(t)) return 'singlePrice';
  if (/库存/.test(t)) return 'stock';
  // 拼多多「规格编码」是逐行 SKU 编码（out_sku_sn），「商品编码」是商品级编码（out_goods_sn），严禁混填
  if (/规格编码|SKU编码|商家编码/.test(t)) return 'merchantCode';
  if (/商品编码|商家货号/.test(t)) return 'productCode';
  if (/预览图|规格图|SKU图/.test(t)) return 'skuImage';
  if (/^(颜色|尺码|规格|款式|型号|属性|规格值)/.test(t)) return 'skuName';
  return '';
}

/**
 * 规整拼多多单规格名称：把淘宝多属性拼接符 `;` / `；` 转为空格，避免被拼多多 setSpecValue 拒收并清空。
 */
function normalizePddSpecDisplayValue(raw) {
  return String(raw || '')
    .replace(/[;；]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findPddSpecTypeInputs(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return [];
  return Array.from(doc.querySelectorAll('input') || []).filter((el) => {
    if (isInsideExtensionBar(el) || !isEditableTextInput(el)) return false;
    const ph = String(el.placeholder || el.getAttribute?.('placeholder') || '').trim();
    return /^规格类型\d*$/.test(ph) || /规格类型/.test(ph);
  });
}

function findPddSpecNameInputs(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return [];
  return Array.from(doc.querySelectorAll('input') || []).filter((el) => {
    if (isInsideExtensionBar(el) || !isEditableTextInput(el)) return false;
    const ph = String(el.placeholder || el.getAttribute?.('placeholder') || '').trim();
    return /请输入规格名称|输入规格名称|规格名称|规格值/.test(ph);
  });
}

function findPddSpecSectionContainer(doc) {
  const anchor =
    findAddSpecTypeButton(doc) ||
    findPddSpecTypeInputs(doc)[0] ||
    findPddAddSpecImageCheckbox(doc) ||
    findPddSpecNameInputs(doc)[0] ||
    null;
  if (!anchor) return null;
  let cur = anchor.parentElement;
  let best = cur;
  for (let depth = 0; depth < 5 && cur; depth += 1) {
    const txt = String(cur.textContent || '');
    if (/商品规格|最多添加\d*个商品规格类型|删除规格类型|添加规格类型/.test(txt)) {
      best = cur;
      if (/商品规格|最多添加\d*个商品规格类型/.test(txt)) break;
    }
    cur = cur.parentElement;
  }
  return best;
}

/**
 * 全口径采集页面上已成功录入的拼多多规格值：
 * 1) 带「请输入规格名称」placeholder 的输入框；
 * 2) 商品规格区内所有已渲染的规格卡片输入框（拼多多确认规格后可能移除 placeholder 或切换为只读框）；
 * 3) 下方「价格及库存」表格已展开的规格列单元格文本。
 */
function findPddEnteredSpecValues(doc) {
  const values = new Set();
  if (!doc || typeof doc.querySelectorAll !== 'function') return values;

  const specTypeSet = new Set(findPddSpecTypeInputs(doc));
  for (const inp of findPddSpecNameInputs(doc)) {
    const v = String(inp.value || '').trim();
    if (v) values.add(v);
  }

  const section = findPddSpecSectionContainer(doc);
  if (section && typeof section.querySelectorAll === 'function') {
    for (const inp of Array.from(section.querySelectorAll('input') || [])) {
      if (isInsideExtensionBar(inp) || specTypeSet.has(inp)) continue;
      const type = String(inp.type || 'text').toLowerCase();
      if (type === 'checkbox' || type === 'radio' || type === 'file' || type === 'hidden') continue;
      const ph = String(inp.placeholder || inp.getAttribute?.('placeholder') || '').trim();
      if (/搜索|查询|库存|拼单价|单买价|规格编码|商品编码/.test(ph)) continue;
      const v = String(inp.value || '').trim();
      if (v) values.add(v);
    }
  }

  // 交叉检查下方「价格及库存」已展开的规格列文本
  const tableCtx = findPddSkuTableContext(doc);
  if (tableCtx.rows.length > 0 && tableCtx.colMap && typeof tableCtx.colMap.skuName === 'number') {
    const colIdx = tableCtx.colMap.skuName;
    for (const row of tableCtx.rows) {
      const cells = Array.from(row.querySelectorAll?.('td') || []);
      const cell = cells[colIdx];
      if (!cell) continue;
      const txt = String(cell.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt) values.add(txt);
    }
  }

  return values;
}

function hasEnteredPddSpecValue(doc, specValue) {
  const target = String(specValue || '').trim();
  if (!target) return false;
  return findPddEnteredSpecValues(doc).has(target);
}

function findAddSpecTypeButton(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const btns = Array.from(doc.querySelectorAll('button, [role="button"]') || []).filter(
    (el) => !isInsideExtensionBar(el) && !el.disabled,
  );
  return (
    btns.find((el) => {
      const txt = String(el.textContent || '').replace(/\s+/g, '').trim();
      return /添加规格类型/.test(txt) && !/AI添加规格/.test(txt);
    }) || null
  );
}

function findPddAddSpecImageCheckbox(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const checkboxes = Array.from(doc.querySelectorAll('input[type="checkbox"]') || []).filter(
    (el) => !isInsideExtensionBar(el) && !el.disabled,
  );
  for (const cb of checkboxes) {
    let cur = cb.parentElement;
    for (let depth = 0; depth < 4 && cur; depth += 1) {
      const txt = String(cur.textContent || '').replace(/\s+/g, '').trim();
      if (txt.length <= 24 && txt.includes('添加图片')) {
        return cb;
      }
      cur = cur.parentElement;
    }
  }
  return null;
}

function inferPreferredSpecTypeName(pack) {
  const skus = Array.isArray(pack?.skus) ? pack.skus : [];
  for (const sku of skus) {
    const label = String(sku.specLabel || '').trim();
    const m = label.match(/^([^:：]{1,12})[:：]/);
    if (m) {
      const axis = m[1].replace(/分类$/, '').trim();
      if (axis) return axis;
    }
  }
  const names = skus.map((s) => String(s.skuName || '')).join(' ');
  if (/色|黑|白|灰|红|蓝|绿|黄|粉|紫|棕|咖|银|金|卡其|米/.test(names)) return '颜色';
  if (/S|M|L|XL|XXL|码|cm|寸|升/i.test(names)) return '尺码';
  return '颜色';
}

function findVisibleBeastOption(doc, candidates) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const list = Array.from(
    doc.querySelectorAll('[role="option"], [class*="ST_item"], [class*="DDL_item"], [class*="option"], li') || [],
  ).filter((el) => {
    if (isInsideExtensionBar(el)) return false;
    if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return false;
    const txt = String(el.textContent || '').replace(/\s+/g, '').trim();
    return txt.length > 0 && txt.length <= 20;
  });
  for (const cand of candidates) {
    const exact = list.find((el) => String(el.textContent || '').replace(/\s+/g, '').trim() === cand);
    if (exact) return exact;
  }
  for (const cand of candidates) {
    const partial = list.find((el) => String(el.textContent || '').replace(/\s+/g, '').trim().includes(cand));
    if (partial) return partial;
  }
  return null;
}

async function ensurePddSpecTypesAndValues(doc, pack) {
  const hasSkuImages = Array.isArray(pack?.skuImages) && pack.skuImages.length > 0;
  const rawNames = (Array.isArray(pack?.skus) ? pack.skus : [])
    .map((s) => normalizePddSpecDisplayValue(s.skuName))
    .filter((v) => v && !/^SKU-\d+$/i.test(v));
  const uniqueSpecs = [...new Set(rawNames)];
  // 单规格即便未填具体规格名，但存在 SKU 图时也必须建一个规格值才能开启拼多多「添加图片」与 SKU 预览图入口
  if (uniqueSpecs.length === 0 && hasSkuImages && Array.isArray(pack?.skus) && pack.skus.length > 0) {
    const fallbackSpec = normalizePddSpecDisplayValue(pack.model || pack.itemNum || '') || '默认规格';
    uniqueSpecs.push(fallbackSpec);
  }
  if (uniqueSpecs.length === 0) {
    return { applied: false, addedSpecs: [], rejectedSpecs: [] };
  }

  let specTypeInputs = findPddSpecTypeInputs(doc);
  const addBtn = findAddSpecTypeButton(doc);
  // 拼多多单规格也必须建立规格类型并填入规格值，否则页面不会出现「添加图片」复选框与 SKU 预览图上传入口；
  // 仅当页面完全不存在规格类型输入框且无「+ 添加规格类型」按钮时才跳过。
  if (specTypeInputs.length === 0 && !addBtn) {
    return { applied: false, addedSpecs: [], rejectedSpecs: [] };
  }

  // 步骤 1：若页面尚未添加规格类型（0/2），先点击「+ 添加规格类型」
  const preferred = inferPreferredSpecTypeName(pack);
  const typeCandidates = [...new Set([preferred, '颜色', '款式', '规格', '型号', '尺码'])];

  if (specTypeInputs.length === 0 && addBtn) {
    safeClick(addBtn);
    let clickedPopupOption = false;
    const deadline = Date.now() + 1400;
    while (Date.now() < deadline) {
      await sleepMs(100);
      specTypeInputs = findPddSpecTypeInputs(doc);
      if (specTypeInputs.length > 0 || findPddSpecNameInputs(doc).length > 0) break;
      // 兼容点击「+ 添加规格类型」后直接弹出下拉选项列表的交互（先点选「颜色」才挂载规格类型1）
      if (!clickedPopupOption) {
        const popupOpt = findVisibleBeastOption(doc, typeCandidates);
        if (popupOpt) {
          safeClick(popupOpt);
          clickedPopupOption = true;
        }
      }
    }
  }

  // 步骤 2：若「规格类型1」为空，选择或写入规格类型名（如「颜色」）
  if (specTypeInputs.length > 0) {
    const typeInput = specTypeInputs[0];
    if (!String(typeInput.value || '').trim()) {
      try {
        typeInput.focus?.();
        safeClick(typeInput);
      } catch {
        // ignore
      }
      await sleepMs(120);
      const opt = findVisibleBeastOption(doc, typeCandidates);
      if (opt) {
        safeClick(opt);
        await sleepMs(150);
      }
      if (!String(typeInput.value || '').trim()) {
        await setNativeInputValue(typeInput, preferred, { settleMs: 60 });
        await sleepMs(120);
        const filteredOpt = findVisibleBeastOption(doc, [preferred]);
        if (filteredOpt) {
          safeClick(filteredOpt);
          await sleepMs(120);
        }
      }
    }

    // 等待「请输入规格名称」输入框出现
    const nameDeadline = Date.now() + 1000;
    while (Date.now() < nameDeadline) {
      if (findPddSpecNameInputs(doc).length > 0) break;
      await sleepMs(80);
    }
  }

  // 步骤 3：若资料包包含 SKU 图且存在「添加图片」复选框，则勾选以便后续空间选图
  if (Array.isArray(pack?.skuImages) && pack.skuImages.length > 0) {
    const addImgCb = findPddAddSpecImageCheckbox(doc);
    if (addImgCb && !addImgCb.checked) {
      safeClick(addImgCb);
      await sleepMs(80);
    }
  }

  // 步骤 4：逐个向「请输入规格名称」填入规格值（适配拼多多填一个自动冒出下一个空框 + 异步 setSpecValue 校验）
  const PDD_SPEC_MAX_LEN = 20;
  const PDD_SPEC_FORBIDDEN_RE = /[【】]/;
  const addedSpecs = [];
  const rejectedSpecs = [];
  for (const specValue of uniqueSpecs) {
    const specIssues = [];
    if (PDD_SPEC_FORBIDDEN_RE.test(specValue)) {
      specIssues.push('包含拼多多禁用字符【】');
    }
    if (specValue.length > PDD_SPEC_MAX_LEN) {
      specIssues.push(`超拼多多 ${PDD_SPEC_MAX_LEN} 字硬上限（当前 ${specValue.length}/${PDD_SPEC_MAX_LEN} 字）`);
    }
    if (specIssues.length > 0) {
      rejectedSpecs.push({
        spec: specValue,
        reason: `${specIssues.join('且')}（请在拼多多资料包修正规格名后重试）`,
      });
      continue;
    }

    if (hasEnteredPddSpecValue(doc, specValue)) {
      addedSpecs.push(specValue);
      continue;
    }

    let nameInputs = findPddSpecNameInputs(doc);
    let emptyInput = nameInputs.find((inp) => !String(inp.value || '').trim());
    if (!emptyInput) {
      const waitEnd = Date.now() + 1200;
      while (Date.now() < waitEnd) {
        await sleepMs(80);
        nameInputs = findPddSpecNameInputs(doc);
        emptyInput = nameInputs.find((inp) => !String(inp.value || '').trim());
        if (emptyInput) break;
      }
    }

    if (!emptyInput) {
      rejectedSpecs.push({ spec: specValue, reason: '未检测到可用规格输入框' });
      break;
    }

    await setNativeInputValue(emptyInput, specValue, { settleMs: 60 });
    // 拼多多 setSpecValue 异步校验时会先把原空框清空、150~400ms 后再将确认后的规格卡片插入列表并挂载新空框；
    // 绝不能在 100ms 看到空框刚清空时就过早 break 误判为拒绝！
    if (typeof window !== 'undefined') {
      const settleDeadline = Date.now() + 1400;
      while (Date.now() < settleDeadline) {
        await sleepMs(100);
        const persisted = hasEnteredPddSpecValue(doc, specValue);
        const curInputs = findPddSpecNameInputs(doc);
        const hasNextEmpty = curInputs.some((inp) => !String(inp.value || '').trim());
        if (persisted && hasNextEmpty) {
          // 留出短暂缓冲，避免连续触发多个异步 setSpecValue 接口导致顺序错乱
          await sleepMs(120);
          break;
        }
      }
    } else {
      const offlineDeadline = Date.now() + 300;
      while (Date.now() < offlineDeadline) {
        if (hasEnteredPddSpecValue(doc, specValue)) break;
        await sleepMs(30);
      }
    }

    if (hasEnteredPddSpecValue(doc, specValue)) {
      addedSpecs.push(specValue);
    } else {
      rejectedSpecs.push({
        spec: specValue,
        reason: '被拼多多规格校验拒绝并清空（请检查长度 ≤20 字及特殊字符）',
      });
    }
  }

  // 步骤 5：填入规格值后再次确认「添加图片」复选框（部分类目在录入首个规格值后才挂载该复选框）
  if (hasSkuImages && addedSpecs.length > 0) {
    const addImgCbAfter = findPddAddSpecImageCheckbox(doc);
    if (addImgCbAfter && !addImgCbAfter.checked) {
      safeClick(addImgCbAfter);
      await sleepMs(120);
    }
  }

  return { applied: true, addedSpecs, rejectedSpecs };
}

function matchPddSkuRow(rows, sku, fallbackIndex, usedRows, { strictBySpec = false } = {}) {
  const rawName = String(sku?.skuName || '').trim();
  const normName = normalizePddSpecDisplayValue(rawName);
  const candidates = [...new Set([rawName, normName].filter((v) => v && !/^SKU-\d+$/i.test(v)))];
  if (candidates.length > 0) {
    const byText = rows.find((r) => {
      if (usedRows.has(r)) return false;
      const text = String(r.textContent || '').replace(/\s+/g, ' ').trim();
      return candidates.some((cand) => text.includes(cand));
    });
    if (byText) return byText;
    if (strictBySpec) return null;
  }
  if (rows[fallbackIndex] && !usedRows.has(rows[fallbackIndex])) {
    return rows[fallbackIndex];
  }
  return rows.find((r) => !usedRows.has(r)) || null;
}

function findPddSkuTableContext(doc) {
  const explicitRows = queryAllFirst(doc, PDD_SELECTORS.publish.skuRows);
  if (explicitRows.length > 0) {
    return { rows: explicitRows, colMap: null, mode: 'selector' };
  }
  if (!doc || typeof doc.querySelectorAll !== 'function') {
    return { rows: [], colMap: null, mode: 'none' };
  }

  // 策略 1：匹配真实拼多多 <table>，通过表头动态映射拼单价/单买价/库存/规格编码/商品编码列索引
  const tables = Array.from(doc.querySelectorAll('table') || []).filter((t) => !isInsideExtensionBar(t));
  for (const table of tables) {
    const headerCells = Array.from(table.querySelectorAll('thead th, thead td') || []);
    const fallbackFirstRow =
      headerCells.length === 0 ? Array.from(table.querySelectorAll('tr')?.[0]?.children || []) : [];
    const headers = headerCells.length > 0 ? headerCells : fallbackFirstRow;
    const colMap = {};
    headers.forEach((cell, idx) => {
      const key = mapSkuColumnByHeaderText(cell.textContent || '');
      if (key && !(key in colMap)) colMap[key] = idx;
    });
    const matchedCols = Object.keys(colMap).filter((k) => k !== 'skuImage').length;
    if (matchedCols >= 2) {
      const bodyRows = Array.from(table.querySelectorAll('tbody tr') || []).filter((tr) => {
        const inputs = Array.from(tr.querySelectorAll('input') || []).filter(
          (i) => !['checkbox', 'radio', 'file', 'hidden'].includes(String(i.type || 'text').toLowerCase()),
        );
        return inputs.length >= 2;
      });
      if (bodyRows.length > 0) {
        return { rows: bodyRows, colMap, mode: 'table_header' };
      }
    }
  }

  // 策略 2：匹配拼多多 Beast 非 <table> SKU 行（实测默认行含「已启用」及 >=3 个文本输入框）
  const containers = Array.from(doc.querySelectorAll('tr, div') || []).filter((el) => !isInsideExtensionBar(el));
  const beastRows = [];
  for (const el of containers) {
    const txt = String(el.textContent || '');
    if (!txt.includes('已启用') || txt.length > 300) continue;
    const textInputs = Array.from(el.querySelectorAll('input') || []).filter((i) => {
      const tp = String(i.type || 'text').toLowerCase();
      return tp === 'text' || tp === 'number' || tp === '';
    });
    if (textInputs.length < 3 || textInputs.length > 10) continue;
    // 取最内层行容器（避免把外层大容器重复收入）
    const childHasSame = Array.from(el.children || []).some((ch) => {
      const chInputs = Array.from(ch.querySelectorAll?.('input') || []).filter((i) => {
        const tp = String(i.type || 'text').toLowerCase();
        return tp === 'text' || tp === 'number' || tp === '';
      });
      return chInputs.length >= 3 && String(ch.textContent || '').includes('已启用');
    });
    if (!childHasSame) {
      beastRows.push(el);
    }
  }
  if (beastRows.length > 0) {
    return {
      rows: beastRows,
      // 拼多多默认无规格单行标准列序：库存 / 拼单价 / 单买价 / 商家编码（若表头存在优先从上方最近表头读取）
      colMap: null,
      mode: 'beast_row',
    };
  }

  return { rows: [], colMap: null, mode: 'none' };
}

function getSkuRowInputForField(row, fieldKey, selectors, colMap) {
  const direct = queryFirst(row, selectors);
  if (direct) return direct;

  if (colMap && typeof colMap[fieldKey] === 'number') {
    const cells = Array.from(row.children || []);
    const targetCell = cells[colMap[fieldKey]];
    if (targetCell) {
      const inp = targetCell.querySelector?.('input[type="text"], input[type="number"], input:not([type])');
      if (inp) return inp;
    }
  }

  // 回退：检查行内 input 的上下文标签或 placeholder
  const textInputs = Array.from(row.querySelectorAll?.('input') || []).filter((i) => {
    const tp = String(i.type || 'text').toLowerCase();
    return !i.disabled && (tp === 'text' || tp === 'number' || tp === '');
  });
  const fieldRegex = {
    groupPrice: /拼单价|团购价/,
    singlePrice: /单买价/,
    stock: /库存/,
    merchantCode: /规格编码|商家编码|SKU编码/,
    productCode: /商品编码|商家货号/,
  }[fieldKey];
  if (fieldRegex) {
    for (const inp of textInputs) {
      const hint = `${inp.placeholder || ''} ${inp.name || ''} ${inp.parentElement?.textContent || ''}`;
      if (fieldRegex.test(hint)) return inp;
    }
  }
  // 拼多多默认单行（无表头文本时）按页面从左到右常见顺序：库存(0)、拼单价(1)、单买价(2)、商家编码(3)
  if (!colMap && textInputs.length >= 4) {
    const fallbackOrder = { stock: 0, groupPrice: 1, singlePrice: 2, merchantCode: 3 };
    const idx = fallbackOrder[fieldKey];
    if (typeof idx === 'number' && textInputs[idx]) {
      return textInputs[idx];
    }
  }
  return null;
}

function findPddSpacePickerButton(doc, role, fallbackSelectors) {
  const direct = queryFirst(doc, fallbackSelectors);
  if (direct) return direct;
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;

  // 实测拼多多发布页各素材槽位统一使用 <button>图片空间上传</button>
  const spaceBtns = Array.from(doc.querySelectorAll('button, [role="button"]') || []).filter((btn) => {
    if (isInsideExtensionBar(btn) || btn.disabled) return false;
    const txt = String(btn.textContent || '').replace(/\s+/g, '').trim();
    return txt === '图片空间上传' || txt === '从图片空间选择' || txt === '从视频空间选择';
  });

  if (spaceBtns.length === 0) return null;

  const getButtonMeta = (btn) => {
    let bestCtx = '';
    let formLabel = '';
    let cur = btn.parentElement;
    for (let depth = 0; depth < 12 && cur; depth += 1) {
      const tag = String(cur.tagName || '').toUpperCase();
      if (tag === 'BODY' || tag === 'FORM') break;
      const t = String(cur.textContent || '').replace(/\s+/g, ' ').trim();
      if (t.length > 900) break;

      if (!formLabel) {
        const lblNode = cur.querySelector?.('[class*="Form_itemLabel"], [class*="form-item-label"]');
        if (lblNode) {
          formLabel = String(lblNode.textContent || '').replace(/\s+/g, '').trim();
        }
      }
      if (
        /商品轮播图|白底图|AI智能做图|商品视频|商品讲解视频|商详视频|快捷编辑|0\/50张|\/50张|0\/10张|\/10张|图片要求|视频要求|商品详情|预览图|规格图|SKU/.test(
          t,
        )
      ) {
        bestCtx = t;
        // 拿到包含表单左侧标题（如 *商品轮播图 / 商品视频）或完整区域提示的最紧致祖先即停止
        if (formLabel || /商品轮播图|快捷编辑|白底图|查看图片示例|商品视频|商品讲解视频|商详视频|预览图/.test(t)) {
          break;
        }
      }
      cur = cur.parentElement;
    }
    return { btn, ctx: bestCtx, formLabel };
  };

  const tagged = spaceBtns.map(getButtonMeta);

  if (role === 'main') {
    const byLabel = tagged.find(
      ({ formLabel, ctx }) =>
        /商品轮播图/.test(formLabel) && !/白底图|辅助图|查看图片示例|视频要求/.test(ctx),
    );
    if (byLabel) return byLabel.btn;
    const byAiTool = tagged.find(
      ({ ctx }) =>
        /AI智能做图|商品轮播图|AI素材工具/.test(ctx) &&
        !/白底图|辅助图|视频要求|快捷编辑|50张|查看图片示例/.test(ctx),
    );
    if (byAiTool) return byAiTool.btn;
    const secondary = tagged.find(
      ({ ctx }) =>
        (/10张|图片要求/.test(ctx)) &&
        !/白底图|辅助图|视频要求|快捷编辑|50张|查看图片示例/.test(ctx),
    );
    return secondary?.btn || null;
  }

  if (role === 'detail') {
    const hit = tagged.find(({ ctx, formLabel }) => /快捷编辑|50张|商品详情/.test(`${formLabel} ${ctx}`));
    return hit?.btn || null;
  }

  if (role === 'video') {
    const byLabel = tagged.find(
      ({ formLabel }) => /^(\*?主图视频|\*?商品视频)$/.test(formLabel),
    );
    if (byLabel) return byLabel.btn;
    const hit = tagged.find(
      ({ ctx, formLabel }) =>
        !/商品讲解视频|商详视频|9:16|商详悬浮窗|图文详情顶部/.test(`${formLabel} ${ctx}`) &&
        (/时长60秒以内|商品轮播图位置首位/.test(ctx) || /视频要求/.test(ctx)),
    );
    return hit?.btn || null;
  }

  if (role === 'sku') {
    const hit = tagged.find(({ ctx, formLabel }) => /预览图|规格图|SKU/.test(`${formLabel} ${ctx}`));
    return hit?.btn || null;
  }

  return null;
}

function buildSearchFallbackKeywords(commonKw, roleKey = '', modelKeyword = '') {
  const out = [];
  const push = (val) => {
    const s = String(val || '').trim();
    if (s && s !== commonKw && !out.includes(s)) out.push(s);
  };
  const kw = String(commonKw || '').trim();
  // 拼多多图片空间上传时会自动剔除文件名中的空格（如 BCT0210 BCT0211_主图1-1 -> BCT0210BCT0211_主图1-1）
  if (kw && /\s/.test(kw)) {
    push(kw.replace(/\s+/g, ''));
  }
  const noSpaceKw = kw.replace(/\s+/g, '');
  if (noSpaceKw) {
    if (noSpaceKw.includes('_')) push(noSpaceKw.replace(/_/g, '-'));
    if (noSpaceKw.includes('-')) push(noSpaceKw.replace(/-/g, '_'));
  }
  // 提取前缀主型号作为安全兜底词（严禁裸搜「主图 / 详情 / sku」以免在拼多多全局搜出全店历史旧图）
  const modelPrefixMatch = noSpaceKw.match(/^([A-Za-z]{1,8}-?\d{2,}[A-Za-z0-9]*)/);
  if (modelPrefixMatch) {
    push(modelPrefixMatch[1]);
  }
  if (modelKeyword) {
    push(modelKeyword);
  }
  return out;
}

function isPddNewGoodsFirstStep(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return false;
  const hasNextStepBtn = Array.from(doc.querySelectorAll('button, [role="button"]') || []).some((btn) => {
    if (isInsideExtensionBar(btn)) return false;
    if (btn.style?.display === 'none' || btn.style?.visibility === 'hidden') return false;
    const t = String(btn.textContent || '').replace(/\s+/g, '').trim();
    return /下一步[，,]?完善商品信息/.test(t);
  });
  if (!hasNextStepBtn) return false;
  // 若规格区或 SKU 表格已渲染，说明已处于完整编辑页而非第一步前置页
  if (findAddSpecTypeButton(doc)) return false;
  if (findPddSpecTypeInputs(doc).length > 0) return false;
  if (findPddSkuTableContext(doc).rows.length > 0) return false;
  return true;
}

function normalizeImageUrlPath(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    return new URL(raw).pathname.replace(/\/+$/, '').toLowerCase();
  } catch {
    return raw.split('?')[0].toLowerCase();
  }
}

function computeLongestCommonPrefix(names) {
  const stems = (Array.isArray(names) ? names : [])
    .map((n) => stripFileExt(n))
    .filter((s) => s.length >= 2);
  if (stems.length === 0) return '';
  if (stems.length === 1) return stems[0];
  let prefix = stems[0];
  for (let i = 1; i < stems.length; i += 1) {
    const s = stems[i];
    let j = 0;
    while (j < prefix.length && j < s.length && prefix[j] === s[j]) {
      j += 1;
    }
    prefix = prefix.slice(0, j);
    if (!prefix) break;
  }
  // 仅剥离尾部序号及连接符（保留原文件名本身的 `-` 或 `_` 分隔符及 1-1 等比例段，不做任何写死替换）
  const cleaned = prefix.replace(/[-_\s]+\d*$/, '').replace(/[-_\s]+$/, '').trim();
  if (cleaned.length >= 3) return cleaned;
  return prefix.replace(/[-_\s]+$/, '').trim();
}

function computeCommonSearchKeyword(names, fallback = '') {
  const stems = (Array.isArray(names) ? names : [])
    .map((n) => stripFileExt(n))
    .filter((s) => s.length >= 2);
  if (stems.length === 0) return String(fallback || '').trim();
  // 完全数据驱动：单条目标直接搜它自己维护的精确文件名；多条目标直接取这批维护文件名的真实公共前缀
  // （自动保留原本的 型号-主图 或 型号_主图，绝不硬编码猜测分隔符）
  if (stems.length === 1) {
    return stems[0];
  }
  const lcp = computeLongestCommonPrefix(stems);
  if (lcp.length >= 3) return lcp;
  return String(fallback || stems[0] || '').trim();
}

function triggerPddInteractiveClick(el) {
  if (!el) return;
  if (typeof window !== 'undefined' && typeof el.dispatchEvent === 'function') {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      try {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
      } catch {
        // ignore
      }
    }
  }
  safeClick(el);
}

function findPddModalSearchControls(modal) {
  if (!modal || typeof modal.querySelectorAll !== 'function') {
    return { input: null, button: null };
  }
  const inputs = Array.from(modal.querySelectorAll('input') || []).filter(
    (el) => !isInsideExtensionBar(el) && isEditableTextInput(el),
  );
  const input =
    inputs.find((el) => {
      const ph = String(el.placeholder || el.getAttribute?.('placeholder') || '');
      return /图片名称|视频名称|素材名称|文件名称|关键词|搜索/.test(ph);
    }) || null;
  if (!input) return { input: null, button: null };

  const textBtnCandidates = Array.from(modal.querySelectorAll('button, div, span') || []).filter((el) => {
    if (isInsideExtensionBar(el)) return false;
    const t = String(el.textContent || '').replace(/\s+/g, '').trim();
    return t === '查询' || t === '搜索';
  });
  // 取最内层叶节点按钮，避免抓到包裹整个搜索栏的外层 div
  const innermostTextBtn =
    textBtnCandidates.find(
      (el) => !Array.from(el.children || []).some((ch) => /^(查询|搜索)$/.test(String(ch.textContent || '').replace(/\s+/g, '').trim())),
    ) ||
    textBtnCandidates[textBtnCandidates.length - 1] ||
    null;

  const suffixBtn = modal.querySelector?.('[class*="searchSuffix"]') || innermostTextBtn || null;
  return { input, button: suffixBtn };
}

function getPddCardFilename(card) {
  if (!card) return '';
  // 实测 [data-testid="beast-core-ellipsis"] 内部含内联 <style>.beast-core-ellipsis-1{...}</style>，
  // 必须优先读取不含 <style> 的内层 [class*="elli_outerWrapper"]，并对任何残留 CSS 规则文本做剔除
  const cleanCssText = (s) =>
    String(s || '')
      .replace(/\.[a-z0-9_-]+\s*\{[^}]*\}/gi, '')
      .replace(/\s+/g, '')
      .trim();

  const isEllipsized = (s) => /\.{3}$|…$/.test(String(s || ''));
  const attrName = cleanCssText(card.getAttribute?.('data-filename') || card.getAttribute?.('title') || '');

  const outerWrapper = card.querySelector?.('[class*="elli_outerWrapper"]');
  if (outerWrapper) {
    const outerTitle = cleanCssText(outerWrapper.getAttribute?.('title') || '');
    const raw = cleanCssText(outerWrapper.textContent || '');
    if (outerTitle && (!raw || isEllipsized(raw))) return outerTitle;
    if (raw && !isEllipsized(raw)) return raw;
    if (attrName && !isEllipsized(attrName)) return attrName;
    if (raw) return raw;
  }
  const ellipsisBox = card.querySelector?.('[data-testid="beast-core-ellipsis"]');
  if (ellipsisBox) {
    const boxTitle = cleanCssText(ellipsisBox.getAttribute?.('title') || '');
    const raw = cleanCssText(ellipsisBox.innerText || ellipsisBox.textContent || '');
    if (boxTitle && (!raw || isEllipsized(raw))) return boxTitle;
    if (raw && !isEllipsized(raw)) return raw;
    if (attrName && !isEllipsized(attrName)) return attrName;
    if (raw) return raw;
  }
  return cleanCssText(
    card.getAttribute?.('data-filename') ||
      card.getAttribute?.('title') ||
      card.querySelector?.('[title]')?.getAttribute?.('title') ||
      card.querySelector?.('img')?.getAttribute?.('alt') ||
      card.textContent ||
      '',
  );
}

function isPddCardChecked(card) {
  if (!card) return false;
  const cb = card.querySelector?.('input[type="checkbox"]');
  if (cb && cb.checked) return true;
  const innerCard = card.querySelector?.('[data-testid="beast-core-card"]');
  if (innerCard && /CAD_beastCardChecked|checked|selected/i.test(String(innerCard.className || ''))) {
    return true;
  }
  const checkNode = card.querySelector?.('[class*="checkBox"], [class*="CBX_"], [role="checkbox"]');
  if (checkNode) {
    const cls = String(checkNode.className || '');
    const aria = String(checkNode.getAttribute?.('aria-checked') || '');
    if (aria === 'true' || /CBX_checked|checked|selected|active/i.test(cls)) return true;
  }
  const cardCls = String(card.className || '');
  return /CAD_beastCardChecked|CBX_checked|checked|selected/i.test(cardCls);
}

function readPddModalSelectedState(modal) {
  if (!modal || typeof modal.querySelectorAll !== 'function') {
    return { selected: null, limit: null };
  }
  let selected = null;
  let limit = null;
  const nodes = Array.from(
    modal.querySelectorAll('[class*="footer"] *, [class*="Footer"] *, [class*="MDL_footer"] *, button, span, div') || [],
  );
  for (const el of nodes) {
    if (isInsideExtensionBar(el)) continue;
    const txt = String(el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!txt || txt.length > 80) continue;
    const ratioMatch = txt.match(/已选(?:择)?\s*(\d+)\s*\/\s*(\d+)/);
    if (ratioMatch) {
      const s = Number(ratioMatch[1]);
      const l = Number(ratioMatch[2]);
      if (Number.isFinite(s)) selected = s;
      if (Number.isFinite(l) && l > 0) limit = l;
      continue;
    }
    const limitMatch = txt.match(/(?:最多|上限|限选)[^\d]{0,6}(\d+)\s*(?:张|个|项)/);
    if (limitMatch) {
      const l = Number(limitMatch[1]);
      if (Number.isFinite(l) && l > 0) limit = l;
    }
    if (selected === null) {
      const selMatch =
        txt.match(/已选(?:择)?\s*(\d+)\s*(?:张|个|项)/) ||
        txt.match(/^(?:确认|确定|确认选择|使用选中|确认使用)\s*[（(]\s*(\d+)\s*[)）]$/);
      if (selMatch) {
        const s = Number(selMatch[1]);
        if (Number.isFinite(s)) selected = s;
      }
    }
  }
  return { selected, limit };
}

function hasPddLoadingIndicator(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return false;
  const selectors = [
    '[class*="SPIN_spinning"]',
    '[class*="SPIN_mask"]',
    '[class*="ant-spin-spinning"]',
    '[class*="loading-mask"]',
    '[class*="Loading_loading"]',
    '[aria-busy="true"]',
  ];
  for (const sel of selectors) {
    let nodes = [];
    try {
      nodes = Array.from(root.querySelectorAll(sel) || []);
    } catch {
      nodes = [];
    }
    for (const node of nodes) {
      if (isInsideExtensionBar(node)) continue;
      if (isElementVisible(node)) return true;
    }
  }
  return false;
}

async function waitForPddLoadingSettled(root, maxMs = 3000, pollMs = 100) {
  if (!root || !hasPddLoadingIndicator(root)) return;
  const effectivePollMs = typeof window !== 'undefined' ? Math.max(30, Number(pollMs) || 100) : Math.min(20, Number(pollMs) || 20);
  const deadline = Date.now() + Math.max(100, Number(maxMs) || 3000);
  while (Date.now() < deadline) {
    await sleepMs(effectivePollMs);
    if (!hasPddLoadingIndicator(root)) return;
  }
}

function detectPddCardDisabledReason(card) {
  if (!card) return '';
  const cb = card.querySelector?.('input[type="checkbox"]');
  const innerCard = card.querySelector?.('[data-testid="beast-core-card"]');
  const checkNode = card.querySelector?.('[class*="checkBox"], [role="checkbox"]');
  const combinedCls = [
    String(card.className || ''),
    String(innerCard?.className || ''),
    String(checkNode?.className || ''),
  ].join(' ');
  const cbDisabledAttr = cb?.getAttribute?.('disabled');
  const isDisabledAttr = Boolean(
    cb?.disabled ||
      (cbDisabledAttr !== null && cbDisabledAttr !== undefined && cbDisabledAttr !== false) ||
      String(card.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true' ||
      String(innerCard?.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true' ||
      String(checkNode?.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true' ||
      /disabled|not-allow|forbid|unselectable/i.test(combinedCls),
  );
  const rawText = String(card.textContent || '').replace(/\s+/g, ' ').trim();
  const reasonMatch = rawText.match(
    /(尺寸不符|比例不符|分辨率不足|分辨率不符|时长超限|时长不符|格式不支持|视频过大|转码中|转码失败|审核中|审核不通过|暂不可选|不可选|不支持该尺寸|不符合要求)/,
  );
  if (reasonMatch) return reasonMatch[1];
  if (isDisabledAttr) return '卡片被拼多多置灰禁选（常见为尺寸/比例/时长不符或转码未完成）';
  return '';
}

function describePddVideoDimensionIssue(asset) {
  const w = Number(asset?.width || 0);
  const h = Number(asset?.height || 0);
  if (!(w > 0 && h > 0)) return '';
  const minSide = Math.min(w, h);
  const ratio = w / h;
  if (minSide < 480) {
    return `实测分辨率 ${w}×${h}（短边不足 480px）`;
  }
  const fits1x1 = ratio >= 0.88 && ratio <= 1.14;
  const fits16x9 = ratio >= 1.62 && ratio <= 1.92;
  const fits3x4 = ratio >= 0.68 && ratio <= 0.82;
  if (!fits1x1 && !fits16x9 && !fits3x4) {
    return `实测尺寸 ${w}×${h}（画面比例 ${ratio.toFixed(2)}，可能不符合拼多多主图视频 1:1 / 16:9 比例要求）`;
  }
  return '';
}

function clickPddCardCheckbox(card, { interactive = false, clickWholeCard = false } = {}) {
  if (!card) return false;
  if (isPddCardChecked(card)) return true;
  const clickFn = interactive ? triggerPddInteractiveClick : safeClick;
  if (clickWholeCard) {
    clickFn(card);
    return true;
  }
  // 精准点击卡片右上角复选框，避免误触悬停层「预览」「裁剪」
  const checkTarget =
    card.querySelector?.('[class*="checkBox"]') ||
    card.querySelector?.('[class*="CBX_"]') ||
    card.querySelector?.('[role="checkbox"]') ||
    card.querySelector?.('input[type="checkbox"]');
  if (checkTarget) {
    clickFn(checkTarget);
    return true;
  }
  clickFn(card);
  return true;
}

function isElementVisible(el) {
  if (!el) return false;
  if (el.hidden || el.style?.display === 'none' || el.style?.visibility === 'hidden') return false;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    } catch {
      // ignore
    }
  }
  if (typeof window !== 'undefined' && typeof el.getBoundingClientRect === 'function') {
    try {
      const rect = el.getBoundingClientRect();
      if (rect && rect.width === 0 && rect.height === 0) return false;
    } catch {
      // ignore
    }
  }
  return true;
}

function findPddPopoverSpaceUploadOption(doc, roleKey = '', scopeRoot = null) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const patterns =
    roleKey === 'video'
      ? [/^视频空间上传$/, /^从视频空间选择$/, /^图片空间上传$/, /^素材空间上传$/]
      : [/^图片空间上传$/, /^从图片空间选择$/, /^素材空间上传$/];

  const isDetailStandaloneBtn = (el) => {
    if (roleKey === 'detail') return false;
    const vid = String(el.getAttribute?.('data-tracking-click-viewid') || '');
    if (vid === 'upload_image') return true;
    // 若该按钮位于详情「快捷编辑」区域，绝不可在主图/SKU 选图时误点
    let cur = el.parentElement;
    for (let depth = 0; depth < 6 && cur; depth += 1) {
      const t = String(cur.textContent || '');
      if (t.length <= 260 && (t.includes('快捷编辑') || t.includes('0/50张') || t.includes('/50张'))) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  };

  const scanRoot = (root) => {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    const candidates = Array.from(
      root.querySelectorAll('button, [role="button"], [role="menuitem"], li, div, span') || [],
    ).filter((el) => {
      if (isInsideExtensionBar(el) || el.disabled) return false;
      if (!isElementVisible(el)) return false;
      if (isDetailStandaloneBtn(el)) return false;
      const t = String(el.textContent || '').replace(/\s+/g, '').trim();
      if (!t || t.length > 12) return false;
      return patterns.some((re) => re.test(t));
    });
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      const el = candidates[i];
      const hasMatchingChild = Array.from(el.children || []).some((ch) => {
        const ct = String(ch.textContent || '').replace(/\s+/g, '').trim();
        return patterns.some((re) => re.test(ct));
      });
      if (!hasMatchingChild) return el;
    }
    return candidates[candidates.length - 1] || null;
  };

  // 1. 优先在触发区块内部找可见的「图片空间上传」
  if (scopeRoot) {
    const inside = scanRoot(scopeRoot);
    if (inside) return inside;
  }

  // 2. 在 Beast 气泡/浮层 Portal 中查找（排除已挂载在页面底部的详情图按钮）
  const popovers = Array.from(
    doc.querySelectorAll(
      '[class*="PT_outerWrapper"], [class*="popover"], [class*="Popover"], [class*="dropdown"], [role="menu"], [role="tooltip"]',
    ) || [],
  ).filter((p) => !isInsideExtensionBar(p) && isElementVisible(p));
  for (let i = popovers.length - 1; i >= 0; i -= 1) {
    const hit = scanRoot(popovers[i]);
    if (hit) return hit;
  }

  // 3. 兜底扫描文档（仍严格排除详情图按钮）
  return scanRoot(doc);
}

async function closePddPickerModal(doc, modal) {
  if (!modal || modal === doc) return;
  // 优先点击真正的 <button>「取消/关闭」（严禁优先点 <svg> 图标导致无 .click() 静默失败而留下双弹窗！）
  const cancelBtn = findClickableByText(modal, [/^取消$/, /^关闭$/]);
  if (cancelBtn) {
    try {
      safeClick(cancelBtn);
    } catch {
      // ignore
    }
  }

  if (typeof window !== 'undefined') {
    const firstWait = Date.now() + 800;
    while (Date.now() < firstWait) {
      await sleepMs(100);
      if (!hasAnyPddImageModalMounted(doc)) return;
    }
  }

  // 若仍未关闭，再补点右上角关闭图标（通过 safeClick 兼容 SVG MouseEvent）并派发 Escape
  const closeIcon =
    modal.querySelector?.('[data-testid="beast-core-modal-icon-close"]') ||
    modal.querySelector?.('[class*="MDL_headerCloseIcon"]');
  if (closeIcon) {
    try {
      safeClick(closeIcon);
    } catch {
      // ignore
    }
  }
  if (typeof window !== 'undefined' && typeof doc.dispatchEvent === 'function') {
    try {
      doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    } catch {
      // ignore
    }
    const deadline = Date.now() + 1800;
    while (Date.now() < deadline) {
      await sleepMs(100);
      if (!hasAnyPddImageModalMounted(doc)) break;
    }
  }
}

async function closeAllPddPickerModals(doc) {
  if (typeof window === 'undefined') return;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const existing = findPddPickerModal(doc);
    if (existing === doc && !hasAnyPddImageModalMounted(doc)) break;
    await closePddPickerModal(doc, existing !== doc ? existing : doc.querySelector?.('[class*="MDL_outerWrapper"]'));
  }
}

function dismissPddNoticeAlertIfPresent(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return false;
  const alerts = Array.from(
    doc.querySelectorAll('[class*="MDL_alert"], [class*="MDL_outerWrapper"]') || [],
  ).filter((el) => {
    if (isInsideExtensionBar(el) || !isElementVisible(el)) return false;
    const cls = String(el.className || '');
    const txt = String(el.textContent || '');
    // 实测首次点商详「图片空间上传」会先弹「商品详情图片规范」提示框（带 MDL_alert_5-194-0 + 「我知道了」按钮）
    return /MDL_alert/i.test(cls) && /规范|提示|我知道了/.test(txt);
  });
  for (const alertModal of alerts) {
    const okBtn = findClickableByText(alertModal, [/^我知道了$/, /^知道了$/, /^好的$/]);
    if (okBtn) {
      safeClick(okBtn);
      return true;
    }
  }
  return false;
}

function hasAnyPddImageModalMounted(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return false;
  if (findPddPickerModal(doc) !== doc) return true;
  const shells = Array.from(
    doc.querySelectorAll('[class*="MDL_outerWrapper"], [data-testid="beast-core-modal-innerWrapper"], [role="dialog"]') || [],
  ).filter((el) => {
    if (isInsideExtensionBar(el) || isNonModalButtonWrapper(el)) return false;
    // 排除「商品详情图片规范」等 alert 提示框
    if (/MDL_alert/i.test(String(el.className || ''))) return false;
    return true;
  });
  return shells.some((el) => {
    if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return false;
    return (
      Boolean(el.querySelector?.('[class*="MmsUiMaterialModal"]')) ||
      Boolean(el.querySelector?.('input[placeholder*="图片名称"], input[placeholder*="视频名称"]')) ||
      /图片空间|视频空间|全部文件|全部视频|选择视频/.test(String(el.textContent || ''))
    );
  });
}

async function openPddSpacePickerForRole(doc, roleKey, openBtnSelectors, customTriggerEl = null) {
  // 防双弹窗：若真实页面上存在前一次未关闭的图片空间弹窗，彻底清空直至 DOM 无残留
  await closeAllPddPickerModals(doc);

  if (customTriggerEl) {
    // 实测拼多多 SKU 表格点击 .sku-preview-img 直接弹出图片空间弹窗；
    // 先让前一个输入框失焦并滚入视口，只精准点一次 .sku-preview-img，绝不重复点击或点外层含 <input type="file"> 的容器！
    if (typeof window !== 'undefined') {
      try {
        if (doc.activeElement && doc.activeElement !== doc.body) {
          doc.activeElement.blur?.();
        }
        customTriggerEl.scrollIntoView?.({ block: 'center', behavior: 'instant' });
      } catch {
        // ignore
      }
      await sleepMs(150);
    }

    safeClick(customTriggerEl);
    return { ok: true };
  }

  // 1. 优先查显式配置选择器（兼容离线测试与旧结构）
  const direct = queryFirst(doc, openBtnSelectors);
  if (direct) {
    safeClick(direct);
    return { ok: true };
  }

  // 2. 真实拼多多 Beast 5-194 精准表单容器触发（#basic.carousel_gallery / #basic.carousel_video）：
  //    一旦命中区块容器，在此分支完整处理并返回，绝不穿透到 Step 4 造成二次点击！
  if (roleKey === 'main' || roleKey === 'video') {
    const containerId = roleKey === 'main' ? 'basic.carousel_gallery' : 'basic.carousel_video';
    const section =
      (typeof doc.getElementById === 'function' ? doc.getElementById(containerId) : null) ||
      Array.from(doc.querySelectorAll?.('[id]') || []).find((n) => n.id === containerId) ||
      null;
    if (section) {
      const findVisibleDirectSpaceBtn = () =>
        Array.from(section.querySelectorAll?.('button, [role="button"]') || []).find((b) => {
          if (isInsideExtensionBar(b) || b.disabled || !isElementVisible(b)) return false;
          const t = String(b.textContent || '').replace(/\s+/g, '').trim();
          return roleKey === 'video'
            ? /^视频空间上传$|^从视频空间选择$|^图片空间上传$|^素材空间上传$|^从素材空间选择$/.test(t)
            : /^图片空间上传$|^从图片空间选择$/.test(t);
        }) || null;

      const visibleSpaceBtn = findVisibleDirectSpaceBtn();
      if (visibleSpaceBtn) {
        safeClick(visibleSpaceBtn);
        return { ok: true };
      }

      const trigger = section.querySelector?.('.uploadImgEnter');
      if (trigger) {
        safeClick(trigger);
        if (typeof window !== 'undefined') {
          const waitPopEnd = Date.now() + 1000;
          while (Date.now() < waitPopEnd) {
            await sleepMs(80);
            if (hasAnyPddImageModalMounted(doc)) {
              return { ok: true };
            }
            const revealedBtn = findVisibleDirectSpaceBtn() || findPddPopoverSpaceUploadOption(doc, roleKey, section);
            if (revealedBtn) {
              safeClick(revealedBtn);
              return { ok: true };
            }
          }
          if (hasAnyPddImageModalMounted(doc)) {
            return { ok: true };
          }
          return { ok: false, needsHuman: true, reason: `点击「${roleKey}」上传区后未出现图片空间上传按钮` };
        }
        const revealedBtn = findVisibleDirectSpaceBtn() || findPddPopoverSpaceUploadOption(doc, roleKey, section);
        if (revealedBtn) {
          safeClick(revealedBtn);
          return { ok: true };
        }
        return { ok: false, needsHuman: true, reason: `点击「${roleKey}」上传区后未找到图片空间上传按钮` };
      }
    }
  }

  // 3. 商详图快捷编辑直出独立按钮
  if (roleKey === 'detail') {
    const detailBtn = doc.querySelector?.('button[data-tracking-click-viewid="upload_image"]');
    if (detailBtn && !isInsideExtensionBar(detailBtn) && !detailBtn.disabled) {
      safeClick(detailBtn);
      return { ok: true };
    }
  }

  // 4. 回退上下文文本匹配
  const openBtn = roleKey
    ? findPddSpacePickerButton(doc, roleKey, openBtnSelectors)
    : queryFirst(doc, openBtnSelectors);
  if (!openBtn) {
    const hint =
      roleKey === 'sku'
        ? '未找到「SKU图」选图入口（请先在「商品规格」勾选「添加图片」并录入规格值，或手工选图）'
        : `未找到「${roleKey}」图片空间上传按钮（请确认该区块已展开）`;
    return { ok: false, needsHuman: true, reason: hint };
  }
  safeClick(openBtn);
  return { ok: true };
}

function isNonModalButtonWrapper(el) {
  if (!el) return true;
  const cls = String(el.className || '');
  if (/MaterialModalButton|uploadImgEnter|Feedback_feedback-modal/i.test(cls)) return true;
  const txt = String(el.textContent || '').replace(/\s+/g, '').trim();
  if (!txt) return true;
  if (/^上传(图片|视频).*图片空间上传/.test(txt) && txt.length < 60) return true;
  return false;
}

function getElementByExactId(doc, targetId) {
  if (!doc || !targetId) return null;
  if (typeof doc.getElementById === 'function') {
    const byId = doc.getElementById(targetId);
    if (byId) return byId;
  }
  if (typeof doc.querySelectorAll === 'function') {
    return Array.from(doc.querySelectorAll('[id]') || []).find((n) => n.id === targetId) || null;
  }
  return null;
}

function countPddMainImages(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return 0;
  const section = getElementByExactId(doc, 'basic.carousel_gallery');
  if (section) {
    const thumbCount = Array.from(
      section.querySelectorAll?.('[class*="MaterialModalButton_v2_imgContainer"], [data-testid="main-image-thumb"]') || [],
    ).length;
    const textMatch = String(section.textContent || '').match(/已上传\s*(\d+)\s*\/\s*10\s*张/);
    const textCount = textMatch ? Number(textMatch[1]) : 0;
    return Math.max(thumbCount, Number.isFinite(textCount) ? textCount : 0);
  }
  return queryAllFirst(doc, PDD_SELECTORS.publish.mainImageThumbs).length;
}

function countPddSkuImages(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return 0;
  return queryAllFirst(doc, PDD_SELECTORS.publish.skuImageThumbs).length;
}

function countPddDetailImages(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return 0;
  const thumbCount = queryAllFirst(doc, PDD_SELECTORS.publish.detailImageThumbs).length;
  let textCount = 0;
  let textOnlyCardCount = 0;
  const nodes = Array.from(
    doc.querySelectorAll('[class*="quick_decoration"], .decoration-operate, div, span') || [],
  ).filter((el) => !isInsideExtensionBar(el));
  for (const el of nodes) {
    const txt = String(el.textContent || '').trim();
    if (!txt || txt.length > 220) continue;
    const m = txt.match(/已上传\s*(\d+)\s*\/\s*50\s*张/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > textCount) textCount = n;
    }
    if (
      txt === '文本暂无预览' &&
      !Array.from(el.children || []).some((ch) => String(ch.textContent || '').trim() === '文本暂无预览')
    ) {
      textOnlyCardCount += 1;
    }
  }
  const adjustedTextCount = textCount > 0 ? Math.max(0, textCount - textOnlyCardCount) : 0;
  return Math.max(thumbCount, adjustedTextCount);
}

function countPddVideoItems(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return 0;
  const thumbCount = queryAllFirst(doc, PDD_SELECTORS.publish.videoThumbs).length;
  const section = getElementByExactId(doc, 'basic.carousel_video');
  let sectionCount = 0;
  if (section) {
    const containers = Array.from(
      section.querySelectorAll?.('[class*="MaterialModalButton_v2_imgContainer"], [class*="video-preview"]') || [],
    );
    const videos = Array.from(section.querySelectorAll?.('video[src]') || []);
    sectionCount = containers.length > 0 ? containers.length : videos.length;
  }
  return Math.max(thumbCount, sectionCount);
}

function findPddPickerModal(doc) {
  const direct = queryFirst(doc, PDD_SELECTORS.publish.pickerModal);
  if (direct && !isNonModalButtonWrapper(direct) && isElementVisible(direct)) return direct;
  if (!doc || typeof doc.querySelectorAll !== 'function') return doc;

  // 仅匹配真正的对话框容器（严禁宽泛匹配 [class*="modal"] 误抓页面内联按钮壳，且排除 MDL_alert 规范提示框）
  const dialogs = Array.from(
    doc.querySelectorAll(
      '[role="dialog"], [class*="MDL_outerWrapper"], [data-testid="beast-core-modal-innerWrapper"], [class*="modal-dialog"]',
    ) || [],
  ).filter((el) => {
    if (isInsideExtensionBar(el) || isNonModalButtonWrapper(el)) return false;
    if (/MDL_alert/i.test(String(el.className || ''))) return false;
    if (!isElementVisible(el)) return false;
    if (typeof window !== 'undefined' && typeof el.getBoundingClientRect === 'function') {
      try {
        const rect = el.getBoundingClientRect();
        if (rect && (rect.width < 240 || rect.height < 180)) return false;
      } catch {
        // ignore
      }
    }
    return true;
  });

  // 取最顶层（最后一个）真正包含图片/素材空间内容的对话框
  for (let i = dialogs.length - 1; i >= 0; i -= 1) {
    const d = dialogs[i];
    if (
      d.querySelector?.('[class*="MmsUiMaterialModal"]') ||
      d.querySelector?.('input[placeholder*="图片名称"], input[placeholder*="视频名称"]') ||
      d.querySelector?.('[data-testid="beast-core-tree"]')
    ) {
      return d;
    }
    const txt = String(d.textContent || '');
    if (/全部文件|全部图片|全部视频|我的图片|我的视频|素材空间|视频空间|选择视频|确认选择|确认使用|使用选中/.test(txt)) {
      return d;
    }
    if (/图片空间/.test(txt) && /确定|确认/.test(txt)) {
      return d;
    }
  }
  return doc;
}

export class PddAdapter extends BasePlatformAdapter {
  constructor() {
    super('pdd');
    this.selectors = PDD_SELECTORS;
  }

  matchesUrl(url) {
    return /mms\.pinduoduo\.com/i.test(String(url || ''));
  }

  detectContext(doc, url = '') {
    const href = String(url || doc?.location?.href || '');
    const params = parseUrlParams(href);

    let pageType = 'unknown';
    if (/mms\.pinduoduo\.com\/material/i.test(href)) {
      pageType = 'material';
    } else if (/mms\.pinduoduo\.com\/goods\/(goods_add|category|goods_edit)/i.test(href)) {
      pageType = 'publish';
    }

    const shopNameEl = queryFirst(doc, PDD_SELECTORS.context.shopName);
    const shopName = String(shopNameEl?.textContent || '').trim() || '拼多多当前店铺';
    const shopIdEl = queryFirst(doc, PDD_SELECTORS.context.shopIdAttr);
    const shopId =
      params.get('mall_id') ||
      params.get('mallId') ||
      shopIdEl?.getAttribute?.('data-mall-id') ||
      shopIdEl?.getAttribute?.('data-shop-id') ||
      shopName ||
      'pdd_current_shop';

    const goodsIdNode = queryFirst(doc, PDD_SELECTORS.context.goodsIdNode);
    const draftIdNode = queryFirst(doc, PDD_SELECTORS.context.draftIdNode);
    const explicitGoodsId =
      params.get('goods_id') ||
      params.get('goodsId') ||
      goodsIdNode?.getAttribute?.('data-goods-id') ||
      goodsIdNode?.value ||
      '';
    const urlGenericId = params.get('id') || '';
    const goodsId = explicitGoodsId || urlGenericId || '';
    const draftId =
      params.get('draft_id') ||
      params.get('draftId') ||
      params.get('goods_commit_id') ||
      params.get('draft_goods_id') ||
      draftIdNode?.getAttribute?.('data-draft-id') ||
      draftIdNode?.value ||
      '';

    let listingState = LISTING_STATE.UNKNOWN;
    let lockReason = '';

    // 1. 先检查 URL 明确状态参数（在售 / 审核中最高优先级只读锁）
    const urlStatus = [
      params.get('goods_status'),
      params.get('status'),
      params.get('edit_type'),
      params.get('type'),
    ]
      .filter(Boolean)
      .join(' ');
    if (params.get('is_onsale') === '1' || ONSALE_RE.test(urlStatus)) {
      listingState = LISTING_STATE.ONSALE;
      lockReason = '检测到当前为拼多多在售商品，已锁定只读防止误改';
    } else if (params.get('audit_status') === '1' || REVIEW_RE.test(urlStatus)) {
      listingState = LISTING_STATE.UNDER_REVIEW;
      lockReason = '检测到当前为拼多多审核中商品，已锁定只读防止误改';
    }

    // 2. 检查 DOM 状态徽章与页头标题（只读检测，绝不削弱在售/审核中只读锁）
    if (listingState === LISTING_STATE.UNKNOWN) {
      const badges = queryAllFirst(doc, PDD_SELECTORS.context.statusBadges);
      const badgeText = badges.map((n) => String(n.textContent || '')).join(' ');
      const headerNodes =
        doc && typeof doc.querySelectorAll === 'function'
          ? Array.from(
              doc.querySelectorAll(
                'h1, h2, [class*="pageTitle"], [class*="page-title"], [class*="goods-add-title"], [class*="header-title"]',
              ) || [],
            ).filter((n) => !isInsideExtensionBar(n))
          : [];
      const headerText = [
        String(doc?.title || ''),
        ...headerNodes
          .map((n) => String(n.textContent || '').replace(/\s+/g, ' ').trim())
          .filter((t) => t && t.length <= 32),
      ]
        .filter(Boolean)
        .join(' ');

      if (ONSALE_RE.test(badgeText) || ONSALE_RE.test(headerText)) {
        listingState = LISTING_STATE.ONSALE;
        lockReason = '检测到当前为拼多多在售商品，已锁定只读防止误改';
      } else if (REVIEW_RE.test(badgeText) || REVIEW_RE.test(headerText)) {
        listingState = LISTING_STATE.UNDER_REVIEW;
        lockReason = '检测到当前为拼多多审核中商品，已锁定只读防止误改';
      } else if (
        DRAFT_RE.test(badgeText) ||
        DRAFT_RE.test(headerText) ||
        draftId ||
        params.get('is_draft') === '1' ||
        params.get('draft') === '1' ||
        /\/draft\b/i.test(href) ||
        DRAFT_RE.test(urlStatus)
      ) {
        listingState = LISTING_STATE.DRAFT;
      } else if (pageType === 'publish' && !goodsId) {
        listingState = LISTING_STATE.NEW;
      } else if (pageType === 'publish' && /mms\.pinduoduo\.com\/goods\/goods_add\b/i.test(href)) {
        // 拼多多新建页在保存草稿或从草稿箱进入时常带 ?id=xxx（无 goods_id），或页头明确为「发布新商品」
        if (/发布新商品/.test(headerText) && !/编辑商品/.test(headerText)) {
          listingState = urlGenericId || explicitGoodsId ? LISTING_STATE.DRAFT : LISTING_STATE.NEW;
        } else if (urlGenericId && !explicitGoodsId) {
          listingState = LISTING_STATE.DRAFT;
        }
      }
    }

    const readOnlyLocked =
      listingState === LISTING_STATE.ONSALE || listingState === LISTING_STATE.UNDER_REVIEW;

    return {
      platform: this.platform,
      pageType,
      shopId: String(shopId),
      shopName,
      listingState,
      goodsId: String(goodsId),
      draftId: String(draftId),
      readOnlyLocked,
      lockReason,
    };
  }

  checkMaterialFolder(doc, expectedFolder = '', { allowAnySubfolder = false } = {}) {
    const parsedTarget = parseTargetFolderInput(expectedFolder);
    const targetFolder = parsedTarget.leaf;
    const detected = detectPddCurrentFolderFromDom(doc, expectedFolder);
    const currentFolder = detected.currentFolder;
    const folderPath = detected.folderPath || currentFolder;

    if (isRootOrDefaultFolder(currentFolder)) {
      return {
        ok: false,
        isRoot: true,
        customFolder: false,
        currentFolder: currentFolder || '默认根目录',
        folderPath: currentFolder || '默认根目录',
        expectedFolder: targetFolder,
        reason: '当前处于拼多多素材空间默认根目录，严禁直接上传，请先进入商品专属文件夹',
      };
    }

    if (targetFolder && currentFolder !== targetFolder) {
      if (allowAnySubfolder) {
        return {
          ok: true,
          isRoot: false,
          customFolder: true,
          currentFolder,
          folderPath,
          expectedFolder: targetFolder,
          reason: '',
        };
      }
      return {
        ok: false,
        isRoot: false,
        customFolder: false,
        currentFolder,
        folderPath,
        expectedFolder: targetFolder,
        reason: `当前文件夹「${currentFolder}」与目标文件夹「${targetFolder}」不一致`,
      };
    }

    return {
      ok: true,
      isRoot: false,
      customFolder: false,
      currentFolder,
      folderPath,
      expectedFolder: targetFolder || currentFolder,
      reason: '',
    };
  }

  async ensureMaterialFolder(doc, expectedFolder, gate, shopKey = 'pdd') {
    const target = parseTargetFolderInput(expectedFolder).leaf;
    if (isRootOrDefaultFolder(target)) {
      return {
        ok: false,
        blocked: true,
        reason: '目标文件夹名不得为空或默认根目录名，必须使用商品专属文件夹名',
      };
    }

    const preCheck = this.checkMaterialFolder(doc, target);
    if (preCheck.ok) {
      return { ok: true, created: false, folder: target, currentFolder: preCheck.currentFolder };
    }

    return gate.runApiTrigger(shopKey, async () => {
      // 1. 查找是否已存在同名文件夹
      const folderNodes = queryAllFirst(doc, PDD_SELECTORS.material.folderItems);
      const existing = folderNodes.find(
        (node) => normalizeFolderName(node.textContent || node.getAttribute?.('data-folder-name') || '') === target,
      );
      if (existing) {
        safeClick(existing);
        const post = this.checkMaterialFolder(doc, target);
        return {
          ok: post.ok,
          created: false,
          folder: target,
          currentFolder: post.currentFolder,
          reason: post.reason,
        };
      }

      // 2. 不存在则触发新建文件夹流程
      const createBtn =
        queryFirst(doc, PDD_SELECTORS.material.createFolderBtn) ||
        findClickableByText(doc, [/新建文件夹/, /创建文件夹/, /新增分组/]);
      if (!createBtn) {
        return { ok: false, reason: '未找到拼多多素材空间「新建文件夹」按钮，请手动建夹后刷新检测' };
      }
      safeClick(createBtn);

      const nameInput = queryFirst(doc, PDD_SELECTORS.material.folderNameInput);
      if (!nameInput) {
        return { ok: false, reason: '未找到文件夹名称输入框，请手动输入商品专属文件夹名' };
      }
      await setNativeInputValue(nameInput, target, { settleMs: 20 });

      const confirmBtn =
        queryFirst(doc, PDD_SELECTORS.material.confirmFolderBtn) ||
        findClickableByText(doc, [/^确定$/, /^确认$/, /^创建$/]);
      if (!confirmBtn) {
        return { ok: false, reason: '未找到建夹确认按钮' };
      }
      safeClick(confirmBtn);

      // 若建夹后未自动进入，则尝试点击新节点
      const afterNodes = queryAllFirst(doc, PDD_SELECTORS.material.folderItems);
      const createdNode = afterNodes.find(
        (node) => normalizeFolderName(node.textContent || node.getAttribute?.('data-folder-name') || '') === target,
      );
      if (createdNode) safeClick(createdNode);

      const finalCheck = this.checkMaterialFolder(doc, target);
      return {
        ok: finalCheck.ok,
        created: true,
        folder: target,
        currentFolder: finalCheck.currentFolder,
        reason: finalCheck.reason,
      };
    });
  }

  async uploadMaterialBatch(doc, fileSpecs, gate, shopKey = 'pdd', options = {}) {
    const specs = Array.isArray(fileSpecs) ? fileSpecs.filter(Boolean) : [];
    if (specs.length === 0) {
      return { ok: true, items: [], processedCount: 0 };
    }
    const first = specs[0];
    const allowAnySubfolder = Boolean(options.allowAnySubfolder ?? first?.allowAnySubfolder);
    const expectedFolder = options.expectedFolder ?? first?.expectedFolder ?? '';
    const folderCheck = this.checkMaterialFolder(doc, expectedFolder, { allowAnySubfolder });
    if (!folderCheck.ok || folderCheck.isRoot) {
      return {
        ok: false,
        blocked: true,
        items: [],
        processedCount: 0,
        reason: folderCheck.reason || '未命中商品专属文件夹，已拦截上传',
      };
    }

    const shouldStop = typeof options.shouldStop === 'function' ? options.shouldStop : null;
    const onPhase = typeof options.onPhase === 'function' ? options.onPhase : null;
    const waitPollMs = Number(options.pollIntervalMs || 200);
    const settleMs = Number(options.settleMs ?? 350);
    const enterObserveMs = Number(options.enterObserveMs ?? 2000);

    return gate.runApiTrigger(shopKey, async () => {
      // 1. 寻找非目录的媒体 <input type="file">；若「选择文件」弹窗未打开则点击「上传文件」并等待就绪
      let snap = inspectPddUploadDialogState(doc);
      if (!snap.mediaInput) {
        const uploadTrigger = findClickableByText(doc, [/^上传文件$/, /^上传图片$/, /^本地上传$/]);
        if (uploadTrigger) {
          safeClick(uploadTrigger);
          const openDeadline = Date.now() + Number(options.openTimeoutMs ?? 5000);
          while (Date.now() < openDeadline) {
            if (shouldStop?.()) {
              return { ok: false, stopped: true, items: [], processedCount: 0, reason: '已手动停止上传' };
            }
            await sleepMs(Math.min(150, waitPollMs));
            snap = inspectPddUploadDialogState(doc);
            if (snap.ready || snap.mediaInput) break;
          }
        }
      }

      // 2. 若弹窗此时仍在上一轮上传进度条中，先等待它切回「选择图片/视频」就绪态
      if (snap.hasProgressIndicator || (snap.hasDialog && !snap.ready)) {
        onPhase?.('waiting_ready');
        const readyDeadline = Date.now() + Number(options.readyTimeoutMs ?? 30000);
        while (Date.now() < readyDeadline) {
          if (shouldStop?.()) {
            return { ok: false, stopped: true, items: [], processedCount: 0, reason: '已手动停止上传' };
          }
          await sleepMs(waitPollMs);
          snap = inspectPddUploadDialogState(doc);
          if (snap.ready) break;
        }
      }

      const fileInput = snap.mediaInput || findPddMediaFileInput(doc);
      if (!fileInput) {
        return {
          ok: false,
          items: [],
          processedCount: 0,
          reason: '未找到拼多多「选择图片/视频」上传控件 (<input type="file">)，请先打开「上传文件」弹窗后重试',
        };
      }

      // 若控件未声明 multiple（仅支持单选），自动降级本轮为 1 个文件，剩余文件由下一轮无缝继续
      const supportsMultiple =
        fileInput.multiple === true ||
        (typeof fileInput.hasAttribute === 'function' && fileInput.hasAttribute('multiple')) ||
        (typeof fileInput.getAttribute === 'function' && fileInput.getAttribute('multiple') !== null);
      const effectiveSpecs = specs.length > 1 && !supportsMultiple ? [specs[0]] : specs;

      const hadDialogBefore = snap.hasDialog || snap.hasReadyPrompt;
      const injectRes = injectFilesToInput(fileInput, effectiveSpecs);
      if (!injectRes.ok) {
        return {
          ok: false,
          items: [],
          processedCount: 0,
          reason: injectRes.reason || 'DataTransfer 批量文件注入失败',
        };
      }

      // 3. 闭环等待本批进度条完全走完并重新切回「选择图片/视频」就绪态（或弹窗关闭/卡片出现）
      const hasVideo = effectiveSpecs.some(
        (s) =>
          s.role === 'video' ||
          Boolean(s.isVideo) ||
          String(s.contentType || '').toLowerCase().startsWith('video/') ||
          /\.(mp4|mov|webm|m4v|avi)$/i.test(String(s.filename || '')),
      );
      const defaultTimeoutMs = hasVideo
        ? 60000 * effectiveSpecs.length + 15000
        : 15000 + effectiveSpecs.length * 8000;
      const waitRes = await waitForPddUploadComplete(doc, fileInput, {
        timeoutMs: Number(options.timeoutMs ?? defaultTimeoutMs),
        enterObserveMs,
        pollIntervalMs: waitPollMs,
        settleMs,
        hadDialogBefore,
        expectedFilenames: effectiveSpecs.map((s) => s.filename || '').filter(Boolean),
        shouldStop,
        onPhase,
      });

      if (waitRes.stopped) {
        return {
          ok: false,
          stopped: true,
          items: [],
          processedCount: 0,
          reason: '已手动停止上传（等待当前批次完成被中止）',
        };
      }

      if (!waitRes.completed) {
        // 视频上传后拼多多常长时间停留在「转码中/处理中」，进度态检测会超时；
        // 此时若当前目录页已能按文件名找到全部本批素材卡片，判定为真实上传成功并照常回填映射
        const verifiedCards = effectiveSpecs.map((spec) => findPddMaterialCardByFilename(doc, spec.filename || ''));
        if (waitRes.sawUploading && verifiedCards.every(Boolean)) {
          const verifiedItems = effectiveSpecs.map((spec) =>
            buildUploadedItemResult(doc, spec, folderCheck.currentFolder),
          );
          return {
            ok: true,
            folderName: folderCheck.currentFolder,
            items: verifiedItems,
            processedCount: effectiveSpecs.length,
            supportsMultiple,
            sawUploading: true,
            verifiedByCard: true,
          };
        }
        return {
          ok: false,
          timedOut: true,
          items: [],
          processedCount: 0,
          reason: `本批 ${effectiveSpecs.length} 项上传等待进度条结束超时，未标记为成功，请确认拼多多页面状态后重试（若已在目录中看到该文件，再次点「开始上传」会自动识别并补记，不会重复上传）`,
        };
      }

      const items = effectiveSpecs.map((spec) =>
        buildUploadedItemResult(doc, spec, folderCheck.currentFolder),
      );
      return {
        ok: true,
        folderName: folderCheck.currentFolder,
        items,
        processedCount: effectiveSpecs.length,
        supportsMultiple,
        sawUploading: waitRes.sawUploading,
      };
    });
  }

  /**
   * 全页只读差异扫描：遍历当前专属文件夹所有分页提取素材清单，扫描结束后尽量回到第 1 页。
   * 仅执行只读提取与分页点击（经 safeClick），绝不修改/删除/上传任何远端素材。
   */
  async scanMaterialFolderAssets(
    doc,
    {
      expectedFolder = '',
      allowAnySubfolder = true,
      maxPages = 20,
      shouldStop = null,
      onPage = null,
      pageTimeoutMs = 2000,
      pollIntervalMs = 80,
    } = {},
  ) {
    const folderCheck = this.checkMaterialFolder(doc, expectedFolder, { allowAnySubfolder });
    if (!folderCheck.ok || folderCheck.isRoot) {
      return {
        ok: false,
        empty: false,
        pagesScanned: 0,
        truncated: false,
        stopped: false,
        paginationStalled: false,
        items: [],
        folderPath: '',
        reason: folderCheck.reason || '当前处于默认根目录或未识别到商品专属子目录',
      };
    }

    const folderPath = folderCheck.folderPath || folderCheck.currentFolder || '';
    const effectiveMaxPages = Math.max(1, Number(maxPages) || 20);
    const isBrowserEnv = typeof window !== 'undefined';
    const effectiveTimeoutMs = isBrowserEnv
      ? Math.max(200, Number(pageTimeoutMs) || 4500)
      : Math.min(250, Number(pageTimeoutMs) || 250);
    const effectivePollMs = isBrowserEnv ? Math.max(30, Number(pollIntervalMs) || 80) : Math.min(15, Number(pollIntervalMs) || 15);

    // 刚切入目录或刚点扫描时，若存在拼多多加载转圈/遮罩则等其消失后再判空与读首屏，避免抢跑扫空/漏页（无转圈时 0ms 放行）
    await waitForPddLoadingSettled(doc, Math.min(3500, effectiveTimeoutMs), effectivePollMs);

    if (this.isMaterialFolderEmpty(doc)) {
      return {
        ok: true,
        empty: true,
        pagesScanned: 1,
        truncated: false,
        stopped: false,
        paginationStalled: false,
        items: [],
        folderPath,
      };
    }

    const allItems = [];
    const seenKeys = new Set();
    const appendItems = (pageItems) => {
      for (const it of pageItems) {
        const dedupKey = it.remoteId ? `id:${it.remoteId}` : `name:${it.normKey || it.stem}:${it.filename}`;
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);
        allItems.push(it);
      }
    };

    const waitForSignatureChange = async (prevSig, nextPageNum) => {
      let latestItems = extractPddMaterialPageItems(doc, nextPageNum);
      let latestSig = buildPageSignature(latestItems);
      if (latestSig && latestSig !== prevSig && !hasPddLoadingIndicator(doc)) {
        return { changed: true, items: latestItems, sig: latestSig };
      }
      const deadline = Date.now() + effectiveTimeoutMs;
      while (Date.now() < deadline) {
        if (shouldStop?.()) return { changed: false, stopped: true, items: latestItems, sig: latestSig };
        await sleepMs(effectivePollMs);
        if (hasPddLoadingIndicator(doc)) continue;
        latestItems = extractPddMaterialPageItems(doc, nextPageNum);
        latestSig = buildPageSignature(latestItems);
        if (latestSig && latestSig !== prevSig) {
          return { changed: true, items: latestItems, sig: latestSig };
        }
      }
      return { changed: false, items: latestItems, sig: latestSig };
    };

    let page1Items = extractPddMaterialPageItems(doc, 1);
    if (isBrowserEnv && page1Items.length === 0 && !this.isMaterialFolderEmpty(doc)) {
      const mountDeadline = Date.now() + Math.min(2500, effectiveTimeoutMs);
      while (Date.now() < mountDeadline) {
        if (shouldStop?.()) break;
        await sleepMs(effectivePollMs);
        if (this.isMaterialFolderEmpty(doc)) break;
        if (hasPddLoadingIndicator(doc)) continue;
        page1Items = extractPddMaterialPageItems(doc, 1);
        if (page1Items.length > 0) break;
      }
    }
    let pagesScanned = 1;
    let truncated = false;
    let stopped = false;
    let paginationStalled = false;
    let didPaginate = false;

    appendItems(page1Items);
    let prevSig = buildPageSignature(page1Items);
    onPage?.({ page: pagesScanned, pageItems: page1Items, totalItems: allItems.length, folderPath });

    while (true) {
      if (shouldStop?.()) {
        stopped = true;
        break;
      }
      const nextBtn = findPddMaterialNextPageBtn(doc);
      if (!nextBtn) {
        break;
      }
      if (pagesScanned >= effectiveMaxPages) {
        truncated = true;
        break;
      }

      const clickRes = safeClick(nextBtn);
      if (!clickRes?.ok) {
        paginationStalled = true;
        break;
      }
      didPaginate = true;

      const waitRes = await waitForSignatureChange(prevSig, pagesScanned + 1);
      if (waitRes.stopped) {
        stopped = true;
        break;
      }
      if (!waitRes.changed) {
        // 签名未变（已是末页或翻页控件未生效），立即结束循环避免死循环
        paginationStalled = true;
        break;
      }

      pagesScanned += 1;
      appendItems(waitRes.items);
      prevSig = waitRes.sig;
      onPage?.({ page: pagesScanned, pageItems: waitRes.items, totalItems: allItems.length, folderPath });
    }

    // 若实际翻过页且未被急停，尝试点回第 1 页以便用户停留在首页视图
    if (didPaginate && pagesScanned > 1 && !stopped) {
      const curSigBeforeReturn = buildPageSignature(extractPddMaterialPageItems(doc, pagesScanned));
      const firstBtn = findPddMaterialFirstPageBtn(doc);
      if (firstBtn) {
        try {
          safeClick(firstBtn);
          await waitForSignatureChange(curSigBeforeReturn, 1);
        } catch {
          // 忽略回首页非关键异常
        }
      } else {
        let backSig = curSigBeforeReturn;
        for (let step = 0; step < pagesScanned - 1; step += 1) {
          const prevBtn = findPddMaterialPrevPageBtn(doc);
          if (!prevBtn) break;
          try {
            safeClick(prevBtn);
          } catch {
            break;
          }
          const backRes = await waitForSignatureChange(backSig, Math.max(1, pagesScanned - 1 - step));
          if (!backRes.changed) break;
          backSig = backRes.sig;
        }
      }
    }

    return {
      ok: true,
      empty: allItems.length === 0,
      pagesScanned,
      truncated,
      stopped,
      paginationStalled,
      items: allItems,
      folderPath,
    };
  }

  /**
   * 只读核对：当前素材空间目录页中是否已存在同名素材（用于补记本地缺失的映射，避免重复上传）。
   * 仅在已命中商品专属目录（非根目录）时生效；找不到返回 null。
   */
  findExistingMaterial(doc, fileSpec, { expectedFolder = '', allowAnySubfolder = true } = {}) {
    const folderCheck = this.checkMaterialFolder(doc, expectedFolder, { allowAnySubfolder });
    if (!folderCheck.ok || folderCheck.isRoot) return null;
    const card = findPddMaterialCardByFilename(doc, fileSpec?.filename || '');
    if (!card) return null;
    return buildUploadedItemResult(doc, fileSpec, folderCheck.currentFolder);
  }

  isMaterialFolderEmpty(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return false;
    const nodes = Array.from(doc.querySelectorAll('div, p, span, td') || []);
    const hasEmptyHint = nodes.some((el) => {
      if (isInsideExtensionBar(el)) return false;
      if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return false;
      const txt = String(el.textContent || '').replace(/\s+/g, '').trim();
      return txt.length > 0 && txt.length <= 48 && /^(该分组暂无文件|暂无文件|暂无素材|当前目录暂无文件)/.test(txt);
    });
    if (!hasEmptyHint) return false;
    // 二次确认当前页没有实际素材缩略图卡片/行
    const hasAnyAssetRow = Array.from(
      doc.querySelectorAll('tbody tr img, [class*="material-card"] img, [class*="image-item"] img, [data-filename]') || [],
    ).some((el) => !isInsideExtensionBar(el));
    return !hasAnyAssetRow;
  }

  async uploadMaterialFile(doc, fileSpec, gate, shopKey = 'pdd', options = {}) {
    const batchRes = await this.uploadMaterialBatch(doc, [fileSpec], gate, shopKey, {
      ...options,
      expectedFolder: fileSpec?.expectedFolder || '',
      allowAnySubfolder: Boolean(fileSpec?.allowAnySubfolder),
    });
    if (!batchRes.ok || !batchRes.items?.length) {
      return {
        ok: false,
        blocked: Boolean(batchRes.blocked),
        stopped: Boolean(batchRes.stopped),
        timedOut: Boolean(batchRes.timedOut),
        reason: batchRes.reason || 'upload_failed',
      };
    }
    return batchRes.items[0];
  }

  async fillBasic(doc, rawPack, gate, shopKey = 'pdd') {
    const guard = this._guardWritable(doc);
    if (guard.locked) return guard.result;

    const pack = normalizePack(rawPack);
    return gate.runLocalDom(async () => {
      const steps = [];

      const fillField = async (field, label, selectors, value, { required = false, labelPatterns = null } = {}) => {
        if (!value) return;
        const input = labelPatterns
          ? findPddLabeledInput(doc, selectors, labelPatterns)
          : queryFirst(doc, selectors);
        if (!input) {
          steps.push({
            field,
            label,
            ok: !required,
            skipped: true,
            needsHuman: required,
            expected: value,
            actual: '',
            reason: required
              ? `未找到必填项「${label}」输入框（需人工补完）`
              : `当前类目页面未出现「${label}」输入框（已自动跳过）`,
          });
          return;
        }
        const res = await setNativeInputValue(input, value, { settleMs: 25 });
        steps.push({
          field,
          label,
          ok: res.ok,
          skipped: false,
          needsHuman: !res.ok && required,
          expected: res.expected,
          actual: res.actual,
          reason: res.reason,
        });
      };

      await fillField('title', '商品标题', PDD_SELECTORS.publish.titleInput, pack.title, {
        required: true,
        labelPatterns: [/商品标题|商品名称/],
      });
      await fillField('brand', '品牌', PDD_SELECTORS.publish.brandInput, pack.brand, {
        required: false,
        labelPatterns: [/^\*?品牌/],
      });
      const formattedItemNum = formatItemNumberCode(pack.itemNum || pack.model);
      await fillField('model', '型号/货号', PDD_SELECTORS.publish.modelInput, formattedItemNum, {
        required: false,
        labelPatterns: [/^(商品货号|货号|商品型号|型号)$/],
      });

      const allOk = steps.length > 0 && steps.every((s) => s.ok);
      return {
        ok: allOk,
        tier: 'LOCAL_DOM',
        platform: this.platform,
        steps,
      };
    }, shopKey);
  }

  async fillSkus(doc, rawPack, gate, shopKey = 'pdd') {
    const guard = this._guardWritable(doc);
    if (guard.locked) return guard.result;

    const pack = normalizePack(rawPack);
    if (isPddNewGoodsFirstStep(doc)) {
      return {
        ok: true,
        skipped: true,
        tier: 'LOCAL_DOM',
        platform: this.platform,
        addedSpecs: [],
        filledRows: 0,
        totalExpectedRows: pack.skus.length,
        rowResults: [],
        warnings: [],
        reason: '当前处于「发布新商品」第一步，请先点击「下一步，完善商品信息」后再填 SKU 与价库',
      };
    }
    return gate.runLocalDom(async () => {
      // 第一步：拼多多必须先在上方「商品规格」添加规格类型并逐个输入规格名称，下方「价格及库存」才会生成对应 SKU 行
      const specSetup = await ensurePddSpecTypesAndValues(doc, pack);
      const rejectedSpecs = Array.isArray(specSetup.rejectedSpecs) ? specSetup.rejectedSpecs : [];
      const addedSpecs = Array.isArray(specSetup.addedSpecs) ? specSetup.addedSpecs : [];

      // 关键保护：只要触发了上方「商品规格」建规格流程（含单规格与多规格），若没有任何规格成功铺开，严禁把数据误写入下方未展开的默认无规格行！
      if (specSetup.applied && addedSpecs.length === 0) {
        const rejectDetail = rejectedSpecs.map((r) => `「${r.spec}」${r.reason}`).join('；');
        const reason = rejectDetail
          ? `商品规格未成功铺开，已中止写入价库与编码（避免错填默认单行）：${rejectDetail}`
          : '商品规格未成功铺开，已中止写入价库与编码（请在「商品规格」录入规格值后重试）';
        return {
          ok: false,
          tier: 'LOCAL_DOM',
          platform: this.platform,
          addedSpecs: [],
          filledRows: 0,
          totalExpectedRows: pack.skus.length,
          rowResults: [],
          needsHuman: true,
          warnings: [reason],
          reason,
        };
      }

      const expectedExpandedCount = specSetup.applied ? Math.max(1, addedSpecs.length) : pack.skus.length;
      const hasAnyExpandedSpecRow = (ctx) => {
        if (!specSetup.applied || addedSpecs.length === 0) return ctx.rows.length > 0;
        return ctx.rows.some((r) => {
          const text = String(r.textContent || '').replace(/\s+/g, ' ').trim();
          return addedSpecs.some((sp) => sp && text.includes(sp));
        });
      };

      let tableCtx = findPddSkuTableContext(doc);
      if (
        specSetup.applied &&
        (tableCtx.rows.length < expectedExpandedCount || !hasAnyExpandedSpecRow(tableCtx))
      ) {
        const waitDeadline = Date.now() + 1800;
        while (Date.now() < waitDeadline) {
          await sleepMs(100);
          tableCtx = findPddSkuTableContext(doc);
          if (tableCtx.rows.length >= expectedExpandedCount && hasAnyExpandedSpecRow(tableCtx)) break;
        }
      }

      if (tableCtx.rows.length === 0) {
        return {
          ok: false,
          tier: 'LOCAL_DOM',
          platform: this.platform,
          filledRows: 0,
          totalExpectedRows: pack.skus.length,
          rowResults: [],
          needsHuman: true,
          reason: '未找到拼多多 SKU 表格行，请先选择规格后再重试',
        };
      }

      if (specSetup.applied && !hasAnyExpandedSpecRow(tableCtx)) {
        const reason = `规格「${addedSpecs.join('、')}」已填入上方，但下方「价格及库存」表尚未展开对应规格行，已中止写入（避免错填默认单行）`;
        return {
          ok: false,
          tier: 'LOCAL_DOM',
          platform: this.platform,
          addedSpecs,
          filledRows: 0,
          totalExpectedRows: pack.skus.length,
          rowResults: [],
          needsHuman: true,
          warnings: [reason],
          reason,
        };
      }

      const rowResults = [];
      const skippedSpecNames = [];
      const usedRows = new Set();
      const strictBySpec = Boolean(specSetup.applied && addedSpecs.length > 0);
      const productSn = formatItemNumberCode(pack.itemNum || pack.model);
      for (let i = 0; i < pack.skus.length; i += 1) {
        // 适配拼多多「填一行出来一行」的动态追加机制：每次重新扫描行并短暂等待新行挂载
        if (!strictBySpec && i >= tableCtx.rows.length) {
          const waitDeadline = Date.now() + 800;
          while (Date.now() < waitDeadline) {
            await sleepMs(100);
            tableCtx = findPddSkuTableContext(doc);
            if (tableCtx.rows.length > i) break;
          }
        }
        if (!strictBySpec && i >= tableCtx.rows.length) break;

        const sku = pack.skus[i];
        const row = matchPddSkuRow(tableCtx.rows, sku, i, usedRows, { strictBySpec });
        if (!row) {
          if (strictBySpec) {
            skippedSpecNames.push(sku.skuName || `SKU-${i + 1}`);
            continue;
          }
          break;
        }
        usedRows.add(row);
        const colMap = tableCtx.colMap;
        const fields = [];

        const writeCell = async (key, selectors, val) => {
          if (val === '' || val === undefined || val === null) return;
          const el = getSkuRowInputForField(row, key, selectors, colMap);
          if (!el) {
            fields.push({ field: key, ok: false, skipped: true, reason: 'selector_not_found' });
            return;
          }
          const res = await setNativeInputValue(el, val, { settleMs: 20 });
          fields.push({ field: key, ...res });
        };

        // 注意：规格名称已在上方「商品规格」输入，绝不误填进「规格编码」列；
        // 仅当表格自身确实存在可编辑的 skuName 列且未走上方规格区时才写入
        if (!specSetup.applied && colMap && typeof colMap.skuName === 'number' && sku.skuName) {
          const skuNameEl = getSkuRowInputForField(row, 'skuName', [], colMap);
          if (skuNameEl) {
            await writeCell('skuName', [], sku.skuName);
          }
        }
        await writeCell('groupPrice', PDD_SELECTORS.publish.skuGroupPrice, sku.groupPrice ?? sku.price);
        await writeCell('singlePrice', PDD_SELECTORS.publish.skuSinglePrice, sku.singlePrice);
        await writeCell('stock', PDD_SELECTORS.publish.skuStock, sku.stock);
        await writeCell('merchantCode', PDD_SELECTORS.publish.skuMerchantCode, sku.merchantCode);
        // 若表内同时存在「商品编码」列（如单 SKU 未展开态），仅写入商品级编码（如 BCT0207），绝不写入 SKU 规格编码
        if (productSn && colMap && typeof colMap.productCode === 'number') {
          const prodCodeEl = getSkuRowInputForField(row, 'productCode', [], colMap);
          if (prodCodeEl && isEditableTextInput(prodCodeEl)) {
            await setNativeInputValue(prodCodeEl, productSn, { settleMs: 20 });
          }
        }

        rowResults.push({
          index: i,
          skuName: sku.skuName,
          ok: fields.length > 0 && fields.every((f) => f.ok),
          fields,
        });

        // 填完当前行后短等并刷新一次，接住拼多多自动冒出的下一空行
        if (!strictBySpec && i + 1 < pack.skus.length && tableCtx.rows.length < pack.skus.length) {
          await sleepMs(100);
          tableCtx = findPddSkuTableContext(doc);
        }
      }

      // 若添加规格后「商品编码」移至表外 #out_goods_sn，顺手填入商品货号/型号（如 BCT0208）
      if (productSn && typeof doc.querySelectorAll === 'function') {
        const outSnContainer =
          (typeof doc.getElementById === 'function' ? doc.getElementById('out_goods_sn') : null) ||
          Array.from(doc.querySelectorAll('[id]') || []).find(
            (n) => n.id === 'out_goods_sn' || n.id === 'sku.out_goods_sn',
          ) ||
          null;
        const outSnInput = outSnContainer?.querySelector?.('input');
        if (outSnInput && isEditableTextInput(outSnInput)) {
          await setNativeInputValue(outSnInput, productSn, { settleMs: 20 });
        }
      }

      const finalRowCount = tableCtx.rows.length;
      const warnings = [];
      if (rejectedSpecs.length > 0) {
        const detail = rejectedSpecs.map((r) => `「${r.spec}」${r.reason}`).join('；');
        warnings.push(`部分规格被拼多多规则拦截：${detail}`);
      }
      if (rowResults.length < pack.skus.length) {
        const remainingNames =
          skippedSpecNames.length > 0
            ? skippedSpecNames.join('、')
            : pack.skus
                .slice(rowResults.length)
                .map((s) => s.skuName)
                .filter(Boolean)
                .join('、');
        warnings.push(
          `已填 ${rowResults.length}/${pack.skus.length} 行（页面当前共 ${finalRowCount} 行${remainingNames ? `，未填入规格：${remainingNames}` : ''}；请在拼多多资料包修正超长规格或于「商品规格」补录后重点「② SKU与价库」）`,
        );
      }

      return {
        ok: rowResults.length > 0 && rowResults.every((r) => r.ok) && warnings.length === 0,
        tier: 'LOCAL_DOM',
        platform: this.platform,
        addedSpecs: specSetup.addedSpecs,
        filledRows: rowResults.filter((r) => r.ok).length,
        totalExpectedRows: pack.skus.length,
        rowResults,
        warnings,
      };
    }, shopKey);
  }

  async _selectFromSpacePicker(
    doc,
    openBtnSelectors,
    assets,
    mappingsBySha,
    folderName,
    gate,
    shopKey,
    roleLabel,
    roleKey = '',
    { customTriggerEl = null, roleGroupNames = [] } = {},
  ) {
    const mapped = [];
    const missingMappings = [];
    for (const asset of assets) {
      const hit = mappingsBySha.get(String(asset.sha256 || '').toLowerCase());
      if (hit) {
        mapped.push({ asset, mapping: hit });
      } else {
        missingMappings.push(asset);
      }
    }

    const parsedFolder = parseTargetFolderInput(folderName);
    // 兼容「BCT0208_tb_989219564050」「BCT0210 BCT0211」及中文前缀目录名（如「示例品牌车前包BCT0208」），
    // 提取其中的型号码（如 BCT0208）供末级目录兜底匹配与关键词搜索（剔除 _tb_数字 尾巴）
    const leafWithoutTbId = String(parsedFolder.leaf || '').replace(/_tb_\d+$/i, '');
    const modelKeywordMatch =
      leafWithoutTbId.match(/^([A-Za-z]{1,8}[-_]?[0-9]{2,}[A-Za-z0-9]*)(?:[\s_-]|$)/i) ||
      leafWithoutTbId.match(/([A-Za-z]{1,8}[-_]?[0-9]{2,}[A-Za-z0-9]*)/i);
    const modelKeyword = modelKeywordMatch ? modelKeywordMatch[1] : '';

    const folderMatchable = Boolean(parsedFolder.leaf) && !isRootOrDefaultFolder(parsedFolder.leaf);

    // 本地未记录映射的素材（如手动上传、视频转码超时未补记）在已锁定商品目录内按文件名兜底匹配，命中后自动回填映射
    const folderFallbackTargets = folderMatchable
      ? missingMappings.map((asset) => ({
          asset,
          mapping: {
            sha256: String(asset.sha256 || '').toLowerCase(),
            remoteId: '',
            remoteName: asset.filename || '',
            folderName: parsedFolder.leaf,
          },
        }))
      : [];
    const targets = [...mapped, ...folderFallbackTargets];

    if (targets.length === 0) {
      return {
        ok: assets.length === 0,
        selectedCount: 0,
        missingMappings,
        skipped: assets.length > 0,
        reason: assets.length > 0 ? `${roleLabel} 尚未在素材空间找到远端映射，请先完成阶段一上传` : '',
      };
    }

    // 将单次弹窗打开 → 切目录 → 滚动/翻页勾选 → 确认关闭封装为单轮函数；
    // 当详情图/主图因拼多多弹窗单次最多选 N 张或翻页清空已选导致一轮未选完时，自动开启下一轮仅补选剩余未选图片
    const runSinglePickerRound = async (roundTargets) => {
      // 步骤 1: 打开素材空间选择器弹窗（兼容主图 .uploadImgEnter→气泡菜单、商详直出按钮、SKU 单元格触发）
      const openRes = await gate.runApiTrigger(shopKey, async () =>
        openPddSpacePickerForRole(doc, roleKey, openBtnSelectors, customTriggerEl),
      );
      if (!openRes.ok) {
        return { ok: false, selectedCount: 0, matchedMappings: [], incompatibleMatches: [], abortReason: openRes.reason };
      }

      // 步骤 2: 等待弹窗异步渲染，切文件夹/搜索框精准过滤并勾选复选框（绝不点裁剪/预览）
      return gate.runApiTrigger(shopKey, async () => {
      const queryPickerCandidates = (rootModal) => {
        const explicit = queryAllFirst(rootModal, PDD_SELECTORS.publish.pickerAssetItems);
        if (explicit.length > 0) return explicit;
        return Array.from(rootModal.querySelectorAll?.('[class*="item"], [class*="card"], li') || []).filter(
          (n) => Boolean(n.querySelector?.('img, video') || n.getAttribute?.('data-filename')),
        );
      };

      const queryPickerFolders = (rootModal) => {
        const explicit = queryAllFirst(rootModal, PDD_SELECTORS.publish.pickerFolderItems);
        if (explicit.length > 0) return explicit;
        return Array.from(rootModal.querySelectorAll?.('li, span, div, a') || []);
      };

      const runSearchInModal = async (rootModal, keyword) => {
        const kw = String(keyword || '').trim();
        if (!kw) return false;
        const { input, button } = findPddModalSearchControls(rootModal);
        if (!input) return false;
        await setNativeInputValue(input, kw, { settleMs: 30 });
        if (button) {
          triggerPddInteractiveClick(button);
        } else if (typeof input.dispatchEvent === 'function') {
          const KeyEvt = globalThis.KeyboardEvent || globalThis.Event;
          for (const type of ['keydown', 'keypress', 'keyup']) {
            try {
              input.dispatchEvent(
                new KeyEvt(type, {
                  key: 'Enter',
                  code: 'Enter',
                  keyCode: 13,
                  which: 13,
                  bubbles: true,
                  cancelable: true,
                }),
              );
            } catch {
              // ignore
            }
          }
        }
        if (typeof window !== 'undefined' && rootModal !== doc) {
          await sleepMs(450);
        }
        return true;
      };

      const findMatchingCard = (rootModal, asset, mapping, usedCardNodes = null) => {
        const cards = queryPickerCandidates(rootModal).filter(
          (node) => !usedCardNodes || !usedCardNodes.has(node),
        );
        const mappingUrlPath = normalizeImageUrlPath(mapping.remoteUrl || '');
        const assetStem = stripFileExt(asset.filename || '').toLowerCase();
        const remoteStem = stripFileExt(mapping.remoteName || '').toLowerCase();
        const assetNorm = normalizeAssetNameKey(asset.filename || '');
        const remoteNorm = normalizeAssetNameKey(mapping.remoteName || '');
        const assetCompact = compactAssetNameKey(asset.filename || '');
        const remoteCompact = compactAssetNameKey(mapping.remoteName || '');

        // 优先级 1：按已维护的远端 URL 路径 / remoteId / sha256 精确锁定（无视任何改名或符号差异）
        const byExactMeta = cards.find((node) => {
          const rid = String(node.getAttribute?.('data-remote-id') || '');
          const sha = String(node.getAttribute?.('data-sha256') || '').toLowerCase();
          if (mapping.remoteId && rid && rid === mapping.remoteId) return true;
          if (sha && sha === mapping.sha256) return true;
          if (mappingUrlPath) {
            const imgSrc = normalizeImageUrlPath(node.querySelector?.('img')?.getAttribute?.('src') || '');
            if (imgSrc && imgSrc === mappingUrlPath) return true;
          }
          const cardStem = stripFileExt(getPddCardFilename(node)).toLowerCase();
          return (
            (remoteStem && cardStem === remoteStem) ||
            (assetStem && cardStem === assetStem)
          );
        });
        if (byExactMeta) return byExactMeta;

        // 优先级 2：按分隔符归一化 + 紧凑去空格/符号归一化（兼容拼多多上传自动删空格及 - / _ 差异）
        return (
          cards.find((node) => {
            const cardFilename = getPddCardFilename(node);
            const cardNorm = normalizeAssetNameKey(cardFilename);
            const cardCompact = compactAssetNameKey(cardFilename);
            if (!cardNorm && !cardCompact) return false;
            return (
              (remoteNorm && cardNorm === remoteNorm) ||
              (assetNorm && cardNorm === assetNorm) ||
              (remoteCompact && cardCompact === remoteCompact) ||
              (assetCompact && cardCompact === assetCompact) ||
              (remoteNorm && remoteNorm.length >= 4 && cardNorm.includes(remoteNorm)) ||
              (assetNorm && assetNorm.length >= 4 && cardNorm.includes(assetNorm)) ||
              (remoteCompact && remoteCompact.length >= 4 && cardCompact.includes(remoteCompact)) ||
              (assetCompact && assetCompact.length >= 4 && cardCompact.includes(assetCompact))
            );
          }) || null
        );
      };

      const isModalReady = (rootModal) => {
        if (!rootModal || rootModal === doc) return false;
        if (findPddModalSearchControls(rootModal).input) return true;
        if (queryPickerCandidates(rootModal).length > 0) return true;
        if (queryAllFirst(rootModal, PDD_SELECTORS.publish.pickerFolderItems).length > 0) return true;
        return false;
      };

      const waitForAnyTargetMatch = async (rootModal, targetList, timeoutMs = 2800) => {
        if (typeof window === 'undefined' || rootModal === doc) {
          return targetList.some((t) => Boolean(findMatchingCard(rootModal, t.asset, t.mapping)));
        }
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const m = findPddPickerModal(doc);
          if (m !== doc && targetList.some((t) => Boolean(findMatchingCard(m, t.asset, t.mapping)))) {
            return true;
          }
          await sleepMs(150);
        }
        return false;
      };

      // 轮询等待真实弹窗挂载并完成搜索框/树/卡片渲染（离线 FakeDocument 立即命中则 0ms 不等）
      // 若首次点击详情「图片空间上传」先弹出了「商品详情图片规范」提示框（MDL_alert + 我知道了），自动点「我知道了」放行！
      dismissPddNoticeAlertIfPresent(doc);
      let modal = findPddPickerModal(doc);
      if (!isModalReady(modal)) {
        const modalDeadline = Date.now() + 5000;
        while (Date.now() < modalDeadline) {
          await sleepMs(150);
          dismissPddNoticeAlertIfPresent(doc);
          modal = findPddPickerModal(doc);
          if (isModalReady(modal)) break;
        }
      }
      if (typeof window !== 'undefined' && modal === doc) {
        return { ok: false, selectedCount: 0, reason: `点击「${roleLabel}」入口后未检测到图片空间弹窗打开` };
      }
      if (typeof window !== 'undefined' && modal !== doc) {
        await waitForPddLoadingSettled(modal, 3000, 100);
        modal = findPddPickerModal(doc);
      }

      const isTreeNodeElement = (el) => {
        if (!el) return false;
        const tid = String(el.getAttribute?.('data-testid') || '');
        if (tid === 'beast-core-tree-treeNode' || tid === 'picker-folder-item') return true;
        return /Tree_treeNode|picker-folder-item|folder-tree-item/i.test(String(el.className || ''));
      };

      // 判断子元素是否直接归属当前 treeNode（避免嵌套树结构中父节点误读子目录节点的选中态或折叠箭头）
      const belongsToOwnTreeNode = (el, ownerNode) => {
        if (!el || !ownerNode) return false;
        if (el === ownerNode) return true;
        let cur = el;
        while (cur && cur !== ownerNode) {
          if (isTreeNodeElement(cur)) return false;
          cur = cur.parentElement;
        }
        return cur === ownerNode;
      };

      const queryOwnInTreeNode = (node, selector) => {
        if (!node || typeof node.querySelectorAll !== 'function') return null;
        try {
          const list = Array.from(node.querySelectorAll(selector) || []);
          return list.find((el) => belongsToOwnTreeNode(el, node)) || null;
        } catch {
          return null;
        }
      };

      const getFolderNodeLabel = (node) => {
        if (!node) return '';
        const lbl =
          queryOwnInTreeNode(node, '[class*="Tree_labelWrapper"]') ||
          queryOwnInTreeNode(node, '[class*="Tree_title"], [class*="Tree_label"]');
        if (lbl) return normalizeFolderName(lbl.textContent || '');
        const attrName = node.getAttribute?.('data-folder-name');
        if (attrName) return normalizeFolderName(attrName);
        const contentRow = queryOwnInTreeNode(node, '[class*="Tree_contentWrapper"], [class*="Tree_nodeContent"]');
        return normalizeFolderName(contentRow?.textContent || node.textContent || '');
      };

      const isFolderNodeSelected = (node) => {
        if (!node) return false;
        if (/Tree_treeSelected|is-active|selected/i.test(String(node.className || ''))) return true;
        if (String(node.getAttribute?.('aria-selected') || '').toLowerCase() === 'true') return true;
        const ownSelected = queryOwnInTreeNode(
          node,
          '[class*="Tree_treeSelected"], [class*="Tree_selected"], [aria-selected="true"]',
        );
        return Boolean(ownSelected);
      };

      const clickFolderNode = (node, { useOuterRow = false } = {}) => {
        if (!node) return;
        const clickTarget = useOuterRow
          ? queryOwnInTreeNode(node, '[class*="Tree_contentWrapper"], [class*="Tree_nodeContent"], [class*="Tree_item"]') || node
          : queryOwnInTreeNode(node, '[class*="Tree_labelWrapper"]') ||
            queryOwnInTreeNode(node, '[class*="Tree_title"], [class*="Tree_label"]') ||
            node;
        triggerPddInteractiveClick(clickTarget);
      };

      const matchesFolderSeg = (label, seg, { allowModelFallback = false } = {}) => {
        if (!label) return false;
        if (label === seg) return true;
        const segCompact = compactAssetNameKey(seg);
        if (segCompact && compactAssetNameKey(label) === segCompact) return true;
        if (allowModelFallback && modelKeyword && label.length <= 40) {
          if (label.toUpperCase().includes(modelKeyword.toUpperCase())) return true;
        }
        return false;
      };

      const findTargetFolderNode = (rootModal, seg, { allowModelFallback = false } = {}) => {
        const folderList = queryPickerFolders(rootModal);
        let found = folderList.find((n) => getFolderNodeLabel(n) === seg);
        if (!found) {
          const segCompact = compactAssetNameKey(seg);
          if (segCompact) {
            found = folderList.find((n) => {
              const t = getFolderNodeLabel(n);
              return t && compactAssetNameKey(t) === segCompact;
            });
          }
        }
        if (!found && allowModelFallback && modelKeyword) {
          found = folderList.find((n) => {
            const t = getFolderNodeLabel(n);
            return t && t.length <= 40 && t.toUpperCase().includes(modelKeyword.toUpperCase());
          });
        }
        return found || null;
      };

      const findTreeScrollContainer = (rootModal) => {
        if (!rootModal || typeof rootModal.querySelector !== 'function') return null;
        const treeEl =
          rootModal.querySelector('[data-testid="beast-core-tree"]') ||
          rootModal.querySelector('[class*="Tree_treeWrapper"], [class*="folder-tree"], [class*="treeWrapper"]');
        if (!treeEl) return null;
        // 先检查树内部是否自带虚拟滚动/overflow 容器
        if (Number(treeEl.scrollHeight || 0) > Number(treeEl.clientHeight || 0) + 12) {
          return treeEl;
        }
        if (typeof treeEl.querySelectorAll === 'function') {
          const innerScrollable = Array.from(treeEl.querySelectorAll('div, ul') || []).find(
            (el) => Number(el.scrollHeight || 0) > Number(el.clientHeight || 0) + 12,
          );
          if (innerScrollable) return innerScrollable;
        }
        // 再向上查找外层滚动容器（不超过弹窗本身）
        let cur = treeEl.parentElement;
        for (let depth = 0; cur && cur !== rootModal && depth < 5; depth += 1) {
          if (Number(cur.scrollHeight || 0) > Number(cur.clientHeight || 0) + 12) {
            return cur;
          }
          cur = cur.parentElement;
        }
        return treeEl;
      };

      const scrollTreeAndFindFolder = async (rootModal, seg, { allowModelFallback = false } = {}) => {
        let found = findTargetFolderNode(rootModal, seg, { allowModelFallback });
        if (found) return found;
        if (typeof window === 'undefined' || rootModal === doc) return null;
        const scroller = findTreeScrollContainer(rootModal);
        if (!scroller) return null;
        const totalH = Number(scroller.scrollHeight || 0);
        const viewH = Number(scroller.clientHeight || 0);
        if (!(totalH > viewH + 12)) return null;

        const step = Math.max(120, Math.floor(viewH * 0.75));
        for (let pos = 0; pos <= totalH + step; pos += step) {
          scroller.scrollTop = Math.min(pos, totalH);
          await sleepMs(90);
          const freshModal = findPddPickerModal(doc);
          found = findTargetFolderNode(freshModal, seg, { allowModelFallback });
          if (found) return found;
          if (pos >= totalH) break;
        }
        return null;
      };

      const findExpandIconForNode = (node) => {
        if (!node || typeof node.querySelectorAll !== 'function') return null;
        return (
          queryOwnInTreeNode(node, '[class*="Tree_iconWrapper"]') ||
          queryOwnInTreeNode(node, '[class*="Tree_switcher"], [class*="switcher"], [data-testid*="switcher"]') ||
          queryOwnInTreeNode(node, 'svg[data-testid*="caret"], svg[class*="Tree_iconArrow"], svg[class*="Tree_"]')
        );
      };

      const isIconVisuallyExpanded = (icon) => {
        if (!icon) return false;
        const cls = String(icon.className || '');
        if (/open|expand|caret-down|rotate|down/i.test(cls)) return true;
        const svg = icon.tagName?.toUpperCase() === 'SVG' ? icon : icon.querySelector?.('svg');
        const svgCls = String(svg?.getAttribute?.('class') || svg?.className || '');
        if (/open|expand|caret-down|rotate|down/i.test(svgCls)) return true;
        if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
          for (const target of [icon, svg].filter(Boolean)) {
            try {
              const tf = String(window.getComputedStyle(target)?.transform || '').trim();
              if (tf && tf !== 'none' && tf !== 'matrix(1, 0, 0, 1, 0, 0)') {
                return true;
              }
            } catch {
              // ignore
            }
          }
        }
        return false;
      };

      const isFolderNodeCollapsed = (node) => {
        if (!node || typeof node.querySelectorAll !== 'function') return false;
        const ariaExpanded = String(node.getAttribute?.('aria-expanded') || '').toLowerCase();
        if (ariaExpanded === 'true') return false;
        if (ariaExpanded === 'false') return true;
        // 若当前节点内已经挂载了可见子节点树，说明已处于展开态，绝不误点收起
        if (typeof node.querySelectorAll === 'function') {
          const nestedChildren = Array.from(
            node.querySelectorAll('[data-testid="beast-core-tree-treeNode"], [class*="Tree_treeNode"]') || [],
          ).filter((ch) => ch !== node && isElementVisible(ch));
          if (nestedChildren.length > 0) return false;
        }
        if (queryOwnInTreeNode(node, '[data-testid="beast-core-icon-caret-down"]')) return false;
        const icon = findExpandIconForNode(node);
        if (!icon) return false;
        if (isIconVisuallyExpanded(icon)) return false;
        if (queryOwnInTreeNode(node, '[data-testid="beast-core-icon-caret-right"]')) return true;
        const cls = `${String(icon.className || '')} ${String(node.className || '')}`;
        return !/open|expand|caret-down|rotate/i.test(cls);
      };

      const expandSingleFolderNode = async (node, { force = false } = {}) => {
        if (!node || (!force && !isFolderNodeCollapsed(node))) return false;
        const icon = findExpandIconForNode(node);
        if (!icon) return false;
        const lbl = getFolderNodeLabel(node);
        const beforeCount = queryPickerFolders(modal).length;
        try {
          node.scrollIntoView?.({ block: 'center', behavior: 'instant' });
        } catch {
          // ignore
        }
        triggerPddInteractiveClick(icon);
        if (typeof window !== 'undefined' && modal !== doc) {
          const waitEnd = Date.now() + 500;
          while (Date.now() < waitEnd) {
            await sleepMs(100);
            modal = findPddPickerModal(doc);
            const curCount = queryPickerFolders(modal).length;
            if (curCount !== beforeCount) break;
          }
          const afterCount = queryPickerFolders(modal).length;
          // 自愈防误折叠：如果点击箭头反而导致目录总数变少，说明原本已展开被我们误收起了，立即点回展开！
          if (afterCount < beforeCount) {
            const freshNode = lbl ? findTargetFolderNode(modal, lbl) : null;
            const freshIcon = findExpandIconForNode(freshNode || node);
            if (freshIcon) {
              triggerPddInteractiveClick(freshIcon);
              await sleepMs(350);
              modal = findPddPickerModal(doc);
            }
            return false;
          }
          // 仅当第一次点击完全无变化时，补点内层 SVG 一次（绝不对已展开节点双击造成收起）
          if (afterCount === beforeCount) {
            const freshNode = lbl ? findTargetFolderNode(modal, lbl) : node;
            const freshIcon = findExpandIconForNode(freshNode || node) || icon;
            const innerSvg = freshIcon.querySelector?.('svg');
            if (innerSvg && innerSvg !== freshIcon && isFolderNodeCollapsed(freshNode || node)) {
              triggerPddInteractiveClick(innerSvg);
              await sleepMs(380);
              modal = findPddPickerModal(doc);
              if (queryPickerFolders(modal).length < beforeCount) {
                triggerPddInteractiveClick(innerSvg);
                await sleepMs(300);
                modal = findPddPickerModal(doc);
                return false;
              }
            }
          }
        }
        return true;
      };

      const expandCollapsedTreeParents = async (rootModal) => {
        if (typeof window === 'undefined' || rootModal === doc) return;
        const nodes = queryPickerFolders(rootModal);
        // 若根目录「全部文件」下已有其它可见目录，说明根节点早已展开，严禁再点击「全部文件」箭头将其折叠！
        const rootAlreadyExpanded = nodes.length > 1;
        for (const n of nodes) {
          const lbl = getFolderNodeLabel(n);
          if (!lbl) continue;
          if (rootAlreadyExpanded && isRootOrDefaultFolder(lbl)) continue;
          if (isFolderNodeCollapsed(n)) {
            await expandSingleFolderNode(n);
          }
        }
      };

      const getPageCardSignature = (rootModal) =>
        queryPickerCandidates(rootModal)
          .slice(0, 4)
          .map((c) => getPddCardFilename(c))
          .filter(Boolean)
          .join('|');

      const getActiveSelectedFolder = (rootModal) => {
        const selectedNodes = queryPickerFolders(rootModal).filter(isFolderNodeSelected);
        const node = selectedNodes[selectedNodes.length - 1] || null;
        return { node, label: getFolderNodeLabel(node) };
      };

      // 2.1 锁定目标商品专属文件夹（严禁切回或停留在「全部文件」/旧目录盲搜）
      const targetSegments = parsedFolder.segments.filter((s) => s && !isRootOrDefaultFolder(s));
      let matchedTargetLeaf = targetSegments.length === 0;
      let leafSelectionConfirmed = targetSegments.length === 0;
      if (targetSegments.length > 0) {
        // 弹窗刚挂载时，左侧目录树可能晚于搜索框异步渲染；先等待目录树就绪
        if (
          typeof window !== 'undefined' &&
          modal !== doc &&
          queryAllFirst(modal, PDD_SELECTORS.publish.pickerFolderItems).length === 0
        ) {
          const treeDeadline = Date.now() + 3500;
          while (Date.now() < treeDeadline) {
            await sleepMs(150);
            modal = findPddPickerModal(doc);
            if (
              !hasPddLoadingIndicator(modal) &&
              queryAllFirst(modal, PDD_SELECTORS.publish.pickerFolderItems).length > 0
            ) {
              break;
            }
          }
        }

        let clickedAnyFolder = false;
        let beforeLeafCardSig = '';
        for (let segIdx = 0; segIdx < targetSegments.length; segIdx += 1) {
          const seg = targetSegments[segIdx];
          const isLeafSeg = segIdx === targetSegments.length - 1;
          const allowModelFallback = isLeafSeg;
          let folderNode = await scrollTreeAndFindFolder(modal, seg, { allowModelFallback });
          if (!folderNode) {
            await expandCollapsedTreeParents(modal);
            modal = findPddPickerModal(doc);
            folderNode = await scrollTreeAndFindFolder(modal, seg, { allowModelFallback });
          }
          if (folderNode) {
            try {
              folderNode.scrollIntoView?.({ block: 'center', behavior: 'instant' });
            } catch {
              // ignore
            }
            if (!isLeafSeg) {
              // 非末级父目录（如「示例品牌」）：有折叠箭头且下级未可见时展开；无折叠箭头时点击节点本身切入
              const nextSeg = targetSegments[segIdx + 1];
              const nextAllowFallback = segIdx + 1 === targetSegments.length - 1;
              const hasExpandIcon = Boolean(findExpandIconForNode(folderNode));
              let nextVisible = nextSeg
                ? await scrollTreeAndFindFolder(modal, nextSeg, { allowModelFallback: nextAllowFallback })
                : null;
              if (!nextVisible) {
                const expandedViaIcon = await expandSingleFolderNode(folderNode);
                if (!expandedViaIcon) {
                  const forcedIcon = await expandSingleFolderNode(folderNode, { force: true });
                  if (!forcedIcon && !isFolderNodeSelected(folderNode)) {
                    clickFolderNode(folderNode);
                    clickedAnyFolder = true;
                  }
                }
                if (typeof window !== 'undefined' && modal !== doc && nextSeg) {
                  modal = findPddPickerModal(doc);
                  const childDeadline = Date.now() + 3200;
                  while (Date.now() < childDeadline) {
                    nextVisible = await scrollTreeAndFindFolder(modal, nextSeg, {
                      allowModelFallback: nextAllowFallback,
                    });
                    if (nextVisible) break;
                    await sleepMs(160);
                    modal = findPddPickerModal(doc);
                  }
                }
              } else if (!hasExpandIcon && !isFolderNodeSelected(folderNode)) {
                clickFolderNode(folderNode);
                clickedAnyFolder = true;
              }
            } else {
              matchedTargetLeaf = true;
              if (isFolderNodeSelected(folderNode)) {
                leafSelectionConfirmed = true;
              } else {
                beforeLeafCardSig = getPageCardSignature(modal);
                clickFolderNode(folderNode, { useOuterRow: false });
                clickedAnyFolder = true;
                if (typeof window !== 'undefined' && modal !== doc) {
                  // 等待选中态切到目标末级目录；若仅点 labelWrapper 未触发 React 选中，改点整行重试一次
                  const verifySelect = async (waitMs) => {
                    const end = Date.now() + waitMs;
                    while (Date.now() < end) {
                      await sleepMs(100);
                      modal = findPddPickerModal(doc);
                      const curActive = getActiveSelectedFolder(modal);
                      if (curActive.label && matchesFolderSeg(curActive.label, seg, { allowModelFallback: true })) {
                        return true;
                      }
                    }
                    return false;
                  };
                  leafSelectionConfirmed = await verifySelect(600);
                  if (!leafSelectionConfirmed) {
                    const freshLeaf = await scrollTreeAndFindFolder(modal, seg, { allowModelFallback: true });
                    if (freshLeaf) {
                      try {
                        freshLeaf.scrollIntoView?.({ block: 'center', behavior: 'instant' });
                      } catch {
                        // ignore
                      }
                      clickFolderNode(freshLeaf, { useOuterRow: true });
                      leafSelectionConfirmed = await verifySelect(700);
                    }
                  }
                } else {
                  leafSelectionConfirmed = true;
                }
              }
            }
          }
        }
        if (clickedAnyFolder && leafSelectionConfirmed && typeof window !== 'undefined' && modal !== doc) {
          await waitForPddLoadingSettled(modal, 3000, 100);
          modal = findPddPickerModal(doc);
          const loadDeadline = Date.now() + 4000;
          while (Date.now() < loadDeadline) {
            if (!hasPddLoadingIndicator(modal)) {
              const curCards = queryPickerCandidates(modal);
              const curSig = getPageCardSignature(modal);
              if (
                curCards.length > 0 &&
                (!beforeLeafCardSig || curSig !== beforeLeafCardSig || roundTargets.some((t) => Boolean(findMatchingCard(modal, t.asset, t.mapping))))
              ) {
                break;
              }
            }
            await sleepMs(150);
            modal = findPddPickerModal(doc);
          }
        }
      }

      const activeSelected = getActiveSelectedFolder(modal);
      const activeSelectedFolderNode = activeSelected.node;
      const activeFolderName = activeSelected.label || parsedFolder.leaf || '';

      // 严格目录门禁：真实弹窗存在目录树且指定了目标子目录时，必须真正切入并高亮目标子目录；
      // 哪怕在 DOM 中看到了目标目录但点击未生效（仍停留在「全部文件」或旧目录），也绝不在错误目录里盲搜！
      const hasTreeFolders =
        typeof window !== 'undefined' &&
        modal !== doc &&
        queryAllFirst(modal, PDD_SELECTORS.publish.pickerFolderItems).length > 0;
      if (hasTreeFolders && targetSegments.length > 0) {
        const expectedLeaf = targetSegments[targetSegments.length - 1];
        const actualMatchesLeaf =
          Boolean(activeSelectedFolderNode) &&
          matchesFolderSeg(activeFolderName, expectedLeaf, { allowModelFallback: true });
        if (!actualMatchesLeaf && (!matchedTargetLeaf || !leafSelectionConfirmed || Boolean(activeSelectedFolderNode))) {
          const visibleFolderSample = queryPickerFolders(modal)
            .map((n) => getFolderNodeLabel(n))
            .filter(Boolean)
            .slice(0, 8)
            .join('、');
          const failStage = matchedTargetLeaf
            ? `已找到目录节点但点击切换未生效`
            : `未能在图片空间目录树定位到目标目录`;
          await closeAllPddPickerModals(doc);
          const abortReason = `${failStage}「${parsedFolder.path || expectedLeaf}」（当前停留在「${activeFolderName || '根目录'}」${visibleFolderSample ? `，目录树可见示例：${visibleFolderSample}` : ''}），已中止在错误目录盲搜，请确认该目录已创建并已上传素材`;
          return {
            ok: false,
            selectedCount: 0,
            matchedMappings: [],
            incompatibleMatches: [],
            abortReason,
            reason: abortReason,
          };
        }
      }

      const recordMatchedCard = (target, matchNode) => {
        const remoteName = getPddCardFilename(matchNode) || target.asset.filename || '';
        const remoteUrl = String(
          matchNode.querySelector?.('img')?.getAttribute?.('src') ||
            matchNode.querySelector?.('video')?.getAttribute?.('src') ||
            '',
        );
        const remoteId =
          String(matchNode.getAttribute?.('data-remote-id') || '') ||
          remoteName ||
          target.mapping.remoteId ||
          String(target.asset.sha256 || '').slice(0, 16);
        // 优先保留完整层级目录路径（如「示例品牌 > BCT0207」），避免只存末级目录名导致精确路径查询丢记录
        const canonicalFolder =
          parsedFolder.path || activeFolderName || target.mapping.folderName || '';
        matchedMappings.push({
          sha256: String(target.asset.sha256 || '').toLowerCase(),
          role: roleKey || target.asset.role || 'main',
          folderName: canonicalFolder,
          remoteId,
          remoteName,
          remoteUrl,
        });
      };

      const findNextPageButton = (rootModal) => {
        if (!rootModal || typeof rootModal.querySelectorAll !== 'function') return null;
        // 复用全量分页识别（兼容 beast-core-pagination-next / PGT_next / ant-pagination-next / 下一页 / 分页容器内 >）
        const direct = findPddMaterialNextPageBtn(rootModal);
        if (direct) return direct;
        // 兜底：在分页条内寻找「当前页码 + 1」的数字按钮
        const pagers = Array.from(
          rootModal.querySelectorAll('[class*="PGT_"], [class*="pagination"], [class*="pager"]') || [],
        ).filter((p) => !isInsideExtensionBar(p));
        for (const pager of pagers) {
          const items = Array.from(pager.querySelectorAll?.('li, button, a, [role="button"]') || []);
          let activeNum = 0;
          const byNum = new Map();
          for (const item of items) {
            const raw = String(item.textContent || '').replace(/\s+/g, '').trim();
            if (!/^\d+$/.test(raw)) continue;
            const n = Number(raw);
            if (!Number.isFinite(n) || n <= 0) continue;
            byNum.set(n, item);
            const cls = String(item.className || '');
            if (
              /active|current|selected|PGT_active|PGT_cur/i.test(cls) ||
              String(item.getAttribute?.('aria-current') || '').toLowerCase() === 'page'
            ) {
              activeNum = n;
            }
          }
          if (activeNum > 0 && byNum.has(activeNum + 1)) {
            const nextNumNode = byNum.get(activeNum + 1);
            if (!isPaginationBtnDisabled(nextNumNode)) return nextNumNode;
          }
        }
        return null;
      };

      const findModalCardScrollContainer = (rootModal) => {
        if (!rootModal || typeof rootModal.querySelectorAll !== 'function') return null;
        const firstCard = queryPickerCandidates(rootModal)[0];
        if (!firstCard) return null;
        let cur = firstCard.parentElement;
        for (let depth = 0; cur && cur !== rootModal && depth < 6; depth += 1) {
          if (Number(cur.scrollHeight || 0) > Number(cur.clientHeight || 0) + 24) {
            return cur;
          }
          cur = cur.parentElement;
        }
        return null;
      };

      let selectedCount = 0;
      const matchedMappings = [];
      const incompatibleMatches = [];
      let batchCapHit = false;
      let seenCheckedSignal = false;
      const recordIncompatibleCard = (target, reason) => {
        const fname = target.mapping.remoteName || target.asset.filename || '';
        if (incompatibleMatches.some((x) => x.filename === fname && x.reason === reason)) return;
        incompatibleMatches.push({ filename: fname, reason });
      };
      let unmatchedTargets = [...roundTargets];

      const selectSingleCardVerified = async (rootModal, target, match, usedCardNodes) => {
        const disabledReason = detectPddCardDisabledReason(match);
        if (disabledReason) {
          recordIncompatibleCard(target, disabledReason);
          return 'incompatible';
        }
        const isBrowserModal = typeof window !== 'undefined' && rootModal !== doc;
        const beforeFooter = isBrowserModal ? readPddModalSelectedState(rootModal) : { selected: null, limit: null };
        if (
          isBrowserModal &&
          beforeFooter.limit > 0 &&
          beforeFooter.selected !== null &&
          beforeFooter.selected >= beforeFooter.limit
        ) {
          batchCapHit = true;
          return 'cap_hit';
        }

        clickPddCardCheckbox(match);

        if (isBrowserModal) {
          await sleepMs(35);
          let nowChecked = isPddCardChecked(match);
          let afterFooter = readPddModalSelectedState(rootModal);
          const footerIncreased =
            beforeFooter.selected !== null &&
            afterFooter.selected !== null &&
            afterFooter.selected > beforeFooter.selected;
          if (nowChecked) seenCheckedSignal = true;

          // 若模态框此前已出现勾选态或底部计数，但本次点击未生效，用完整交互事件重试一次；仍未生效则判定达到单次勾选上限
          if (!nowChecked && !footerIncreased && (seenCheckedSignal || afterFooter.selected !== null)) {
            clickPddCardCheckbox(match, { interactive: true });
            await sleepMs(45);
            nowChecked = isPddCardChecked(match);
            afterFooter = readPddModalSelectedState(rootModal);
            const retryIncreased =
              beforeFooter.selected !== null &&
              afterFooter.selected !== null &&
              afterFooter.selected > beforeFooter.selected;
            if (nowChecked) seenCheckedSignal = true;
            if (!nowChecked && !retryIncreased) {
              if (selectedCount > 0) {
                batchCapHit = true;
                return 'cap_hit';
              }
              recordIncompatibleCard(target, '勾选复选框未生效（可能尺寸/格式不符或达到单次勾选上限）');
              return 'unchecked';
            }
          }
          if (
            afterFooter.limit > 0 &&
            afterFooter.selected !== null &&
            afterFooter.selected >= afterFooter.limit
          ) {
            // 本张刚勾完刚好达到弹窗上限，允许记录本张后终止本轮继续勾选
            usedCardNodes.add(match);
            recordMatchedCard(target, match);
            selectedCount += 1;
            batchCapHit = true;
            return 'selected';
          }
        }

        usedCardNodes.add(match);
        recordMatchedCard(target, match);
        selectedCount += 1;
        return 'selected';
      };

      const scanAndSelectCurrentPage = async (rootModal, pendingList, sharedUsedNodes = null) => {
        const usedCardNodes = sharedUsedNodes || new Set();
        const stillMissing = [];
        for (const target of pendingList) {
          if (batchCapHit) {
            stillMissing.push(target);
            continue;
          }
          const match = findMatchingCard(rootModal, target.asset, target.mapping, usedCardNodes);
          if (match) {
            const status = await selectSingleCardVerified(rootModal, target, match, usedCardNodes);
            if (status !== 'selected') {
              stillMissing.push(target);
            }
          } else {
            stillMissing.push(target);
          }
        }
        return stillMissing;
      };

      // 先扫描当前首屏卡片；若仍有未匹配项且弹窗卡片区存在内部滚动（懒加载/虚拟滚动），逐段下拉并勾选新渲染卡片
      const scrollAndScanCurrentPage = async (pendingList) => {
        const usedCardNodes = new Set();
        let remaining = await scanAndSelectCurrentPage(modal, pendingList, usedCardNodes);
        if (remaining.length === 0 || batchCapHit || typeof window === 'undefined' || modal === doc) {
          return remaining;
        }
        const scroller = findModalCardScrollContainer(modal);
        if (!scroller) return remaining;
        const viewH = Number(scroller.clientHeight || 0);
        if (!(viewH > 20)) return remaining;
        const step = Math.max(180, Math.floor(viewH * 0.8));
        let prevScrollTop = -1;
        for (let iter = 0; iter < 15 && remaining.length > 0 && !batchCapHit; iter += 1) {
          const totalH = Number(scroller.scrollHeight || 0);
          const nextTop = Math.min(totalH, Math.max(0, Number(scroller.scrollTop || 0)) + step);
          if (nextTop === prevScrollTop || nextTop >= totalH && prevScrollTop >= totalH - 4) break;
          prevScrollTop = nextTop;
          scroller.scrollTop = nextTop;
          await sleepMs(120);
          modal = findPddPickerModal(doc);
          await waitForPddLoadingSettled(modal, 1500, 80);
          modal = findPddPickerModal(doc);
          remaining = await scanAndSelectCurrentPage(modal, remaining, usedCardNodes);
          if (nextTop >= Number(scroller.scrollHeight || 0)) break;
        }
        return remaining;
      };

      const advanceNextPageAndWait = async () => {
        const nextBtn = findNextPageButton(modal);
        if (!nextBtn) return false;
        const prevSig = getPageCardSignature(modal);
        const beforeFooter = typeof window !== 'undefined' && modal !== doc
          ? readPddModalSelectedState(modal)
          : { selected: null, limit: null };
        triggerPddInteractiveClick(nextBtn);
        let pageChanged = false;
        if (typeof window !== 'undefined' && modal !== doc) {
          const waitDeadline = Date.now() + 3500;
          while (Date.now() < waitDeadline) {
            await sleepMs(150);
            modal = findPddPickerModal(doc);
            if (hasPddLoadingIndicator(modal)) continue;
            const curSig = getPageCardSignature(modal);
            if (curSig && curSig !== prevSig) {
              pageChanged = true;
              break;
            }
          }
          if (!pageChanged) return false;
          // 检测拼多多翻页后是否清空了上一页已勾选记录：若清空，说明跨页无法保留，重置本轮统计交由后续轮次补选
          const afterFooter = readPddModalSelectedState(modal);
          if (beforeFooter.selected > 0 && afterFooter.selected === 0) {
            selectedCount = 0;
            matchedMappings.length = 0;
          }
        } else {
          await sleepMs(20);
          modal = findPddPickerModal(doc);
          const curSig = getPageCardSignature(modal);
          pageChanged = !prevSig || !curSig || curSig !== prevSig;
          if (!pageChanged) return false;
        }
        return true;
      };

      const commonKw = computeCommonSearchKeyword(
        roundTargets.map((t) => t.mapping.remoteName || t.asset.filename),
        modelKeyword,
        roleKey,
      );
      let usedSearchKw = commonKw;
      let ranAnySearch = false;

      // 2.2 首轮按带型号前缀的精准公共前缀搜索（如 BCT0210_主图1-1；严禁裸搜「主图」污染全店旧图）
      if (commonKw && findPddModalSearchControls(modal).input) {
        const searched = await runSearchInModal(modal, commonKw);
        if (searched) {
          ranAnySearch = true;
          modal = findPddPickerModal(doc);
          if (typeof window !== 'undefined' && modal !== doc) {
            await waitForPddLoadingSettled(modal, 2500, 100);
            modal = findPddPickerModal(doc);
          }
          const firstHit = await waitForAnyTargetMatch(modal, unmatchedTargets, 3200);
          modal = findPddPickerModal(doc);
          if (!firstHit) {
            const fallbackKeywords = buildSearchFallbackKeywords(commonKw, roleKey, modelKeyword);
            for (const fbKw of fallbackKeywords) {
              const okSearch = await runSearchInModal(modal, fbKw);
              if (!okSearch) break;
              usedSearchKw = fbKw;
              modal = findPddPickerModal(doc);
              if (typeof window !== 'undefined' && modal !== doc) {
                await waitForPddLoadingSettled(modal, 2000, 100);
                modal = findPddPickerModal(doc);
              }
              const hit = await waitForAnyTargetMatch(modal, unmatchedTargets, 2200);
              modal = findPddPickerModal(doc);
              if (hit) break;
            }
          }
        }
      }

      unmatchedTargets = await scrollAndScanCurrentPage(unmatchedTargets);

      // 若结果跨多页（如 23 张详情图分布在 2 页），顺着结果翻页勾选（达单次上限则立即止步提交本轮）
      if (unmatchedTargets.length > 0 && !batchCapHit) {
        for (let page = 0; page < 10 && unmatchedTargets.length > 0 && !batchCapHit; page += 1) {
          const moved = await advanceNextPageAndWait();
          if (!moved) break;
          unmatchedTargets = await scrollAndScanCurrentPage(unmatchedTargets);
        }
      }

      // 2.3 实时专属目录列表兜底扫描（应对拼多多刚上传 30s 内搜索索引延迟导致精准搜 0 命中的场景）：
      // 若本轮已命中单次勾选上限，则直接提交本轮，不再清空搜索以免丢失已选卡片
      if (unmatchedTargets.length > 0 && ranAnySearch && !batchCapHit && selectedCount === 0) {
        const { input: searchInput, button: searchBtn } = findPddModalSearchControls(modal);
        if (searchInput && String(searchInput.value || '').trim()) {
          await setNativeInputValue(searchInput, '', { settleMs: 30 });
          if (searchBtn) {
            triggerPddInteractiveClick(searchBtn);
          }
          if (typeof window !== 'undefined' && modal !== doc) {
            await sleepMs(350);
            modal = findPddPickerModal(doc);
            await waitForPddLoadingSettled(modal, 2500, 100);
            modal = findPddPickerModal(doc);
          }
        }
        const leafSeg = targetSegments[targetSegments.length - 1] || '';
        let resetReady = !hasTreeFolders || !leafSeg;
        if (leafSeg) {
          const leafNode = await scrollTreeAndFindFolder(modal, leafSeg, { allowModelFallback: true });
          if (leafNode) {
            const beforeResetSig = getPageCardSignature(modal);
            if (!isFolderNodeSelected(leafNode)) {
              clickFolderNode(leafNode, { useOuterRow: false });
              if (typeof window !== 'undefined' && modal !== doc) {
                await sleepMs(250);
                modal = findPddPickerModal(doc);
                const curAct = getActiveSelectedFolder(modal);
                if (!curAct.label || !matchesFolderSeg(curAct.label, leafSeg, { allowModelFallback: true })) {
                  const retryLeaf = await scrollTreeAndFindFolder(modal, leafSeg, { allowModelFallback: true });
                  if (retryLeaf) clickFolderNode(retryLeaf, { useOuterRow: true });
                }
              }
            }
            if (typeof window !== 'undefined' && modal !== doc) {
              await waitForPddLoadingSettled(modal, 2500, 100);
              modal = findPddPickerModal(doc);
              const resetDeadline = Date.now() + 3000;
              while (Date.now() < resetDeadline) {
                await sleepMs(150);
                modal = findPddPickerModal(doc);
                if (hasPddLoadingIndicator(modal)) continue;
                const curCards = queryPickerCandidates(modal);
                const curSig = getPageCardSignature(modal);
                if (curCards.length > 0 && (!beforeResetSig || curSig !== beforeResetSig)) break;
              }
            }
            const afterResetActive = getActiveSelectedFolder(modal);
            resetReady =
              !hasTreeFolders ||
              !afterResetActive.node ||
              matchesFolderSeg(afterResetActive.label, leafSeg, { allowModelFallback: true });
          }
        }
        usedSearchKw = '';
        if (resetReady) {
          unmatchedTargets = await scrollAndScanCurrentPage(unmatchedTargets);
          for (let page = 0; page < 10 && unmatchedTargets.length > 0 && !batchCapHit; page += 1) {
            const moved = await advanceNextPageAndWait();
            if (!moved) break;
            unmatchedTargets = await scrollAndScanCurrentPage(unmatchedTargets);
          }
        }
      }

      // 2.4 若首轮未命中（或未达上限且仍有个别遗漏），对剩余少量项做精确文件名 / 同角色公共前缀补搜
      if (
        unmatchedTargets.length > 0 &&
        !batchCapHit &&
        selectedCount === 0 &&
        unmatchedTargets.length <= 3 &&
        findPddModalSearchControls(modal).input
      ) {
        const roleGroupLcp = computeLongestCommonPrefix(roleGroupNames);
        const stillMissing = [];
        for (const target of unmatchedTargets) {
          if (batchCapHit) {
            stillMissing.push(target);
            continue;
          }
          const singleStem = stripFileExt(target.mapping.remoteName || target.asset.filename || '');
          const noSpaceStem = singleStem.replace(/\s+/g, '');
          const altHyphen = noSpaceStem.includes('_') ? noSpaceStem.replace(/_/g, '-') : noSpaceStem.replace(/-/g, '_');
          const retryCandidates = [
            ...new Set([roleGroupLcp, noSpaceStem, singleStem, altHyphen].filter((q) => q && q !== usedSearchKw)),
          ];
          let matchedThis = false;
          for (const retryKw of retryCandidates) {
            await runSearchInModal(modal, retryKw);
            await waitForAnyTargetMatch(modal, [target], 1800);
            modal = findPddPickerModal(doc);
            const match = findMatchingCard(modal, target.asset, target.mapping);
            if (match) {
              const status = await selectSingleCardVerified(modal, target, match, new Set());
              if (status === 'selected') {
                matchedThis = true;
              }
              break;
            }
          }
          if (!matchedThis) stillMissing.push(target);
        }
        unmatchedTargets = stillMissing;
      }

      // 在关闭弹窗前采集当前页卡片示例（供未命中时精准定位）
      const sampleCards =
        selectedCount === 0 || unmatchedTargets.length > 0
          ? queryPickerCandidates(modal)
              .slice(0, 3)
              .map((c) => getPddCardFilename(c))
              .filter(Boolean)
              .join('、')
          : '';

      const confirmBtn =
        queryFirst(modal, PDD_SELECTORS.publish.pickerConfirmBtn) ||
        findClickableByText(modal, [
          /^确认$/,
          /^确定$/,
          /^确认\s*[（(]\d+[)）]$/,
          /^确定\s*[（(]\d+[)）]$/,
          /^确认选择/,
          /^使用选中/,
          /^确认使用/,
        ]);
      if (confirmBtn && selectedCount > 0) {
        triggerPddInteractiveClick(confirmBtn);
        if (typeof window !== 'undefined' && modal !== doc) {
          const closeDeadline = Date.now() + 2500;
          while (Date.now() < closeDeadline) {
            await sleepMs(120);
            if (!hasAnyPddImageModalMounted(doc)) break;
          }
        }
      } else if (selectedCount === 0 && modal !== doc && typeof window !== 'undefined') {
        // 即使未匹配到图片也必须彻底关闭当前弹窗（先点<button>取消，严禁留下双弹窗）
        await closeAllPddPickerModals(doc);
      }

      return {
        ok: selectedCount > 0 && unmatchedTargets.length === 0,
        selectedCount,
        matchedMappings,
        incompatibleMatches,
        batchCapHit,
        activeFolderName,
        sampleCards,
        searchKw: usedSearchKw || commonKw || roleLabel,
        abortReason: '',
      };
      });
    };

    const MAX_ROUNDS = roleKey === 'detail' || roleKey === 'main' ? 5 : 1;
    let pendingTargets = [...targets];
    let totalSelected = 0;
    const allMatchedMappings = [];
    const allIncompatible = [];
    let lastActiveFolder = parsedFolder.leaf || '';
    let lastSampleCards = '';
    let lastSearchKw = roleLabel;
    let hardAbortReason = '';

    for (let round = 0; round < MAX_ROUNDS && pendingTargets.length > 0; round += 1) {
      const roundRes = await runSinglePickerRound(pendingTargets);
      totalSelected += roundRes.selectedCount || 0;
      if (Array.isArray(roundRes.matchedMappings)) {
        allMatchedMappings.push(...roundRes.matchedMappings);
      }
      for (const inc of roundRes.incompatibleMatches || []) {
        if (!allIncompatible.some((x) => x.filename === inc.filename && x.reason === inc.reason)) {
          allIncompatible.push(inc);
        }
      }
      if (roundRes.activeFolderName) lastActiveFolder = roundRes.activeFolderName;
      if (roundRes.sampleCards) lastSampleCards = roundRes.sampleCards;
      if (roundRes.searchKw) lastSearchKw = roundRes.searchKw;

      if (roundRes.abortReason) {
        hardAbortReason = roundRes.abortReason;
        break;
      }

      const roundMatchedShas = new Set(
        (Array.isArray(roundRes.matchedMappings) ? roundRes.matchedMappings : []).map((m) =>
          String(m?.sha256 || '').toLowerCase(),
        ),
      );
      const nextPending = pendingTargets.filter(
        (t) => !roundMatchedShas.has(String(t.asset.sha256 || '').toLowerCase()),
      );
      if ((roundRes.selectedCount || 0) <= 0 || nextPending.length >= pendingTargets.length) {
        break;
      }
      pendingTargets = nextPending;
      if (pendingTargets.length > 0 && typeof window !== 'undefined') {
        await sleepMs(450);
      }
    }

    let failReason = hardAbortReason;
    if (!failReason && pendingTargets.length > 0) {
      if (totalSelected === 0) {
        if (allIncompatible.length > 0) {
          const detailText = allIncompatible
            .slice(0, 2)
            .map((x) => `${x.filename}（${x.reason}）`)
            .join('、');
          failReason =
            roleKey === 'video'
              ? `在「${lastActiveFolder || '当前目录'}」命中 ${detailText}，但被拼多多主图视频弹窗禁用不可选；请确认视频满足 1:1 或 16:9 比例、≥480p、≤60s 且已转码完成后再重传`
              : `在「${lastActiveFolder || '当前目录'}」命中 ${detailText}，但被拼多多弹窗禁选，请检查素材尺寸/格式后人工补选`;
        } else if (roleKey === 'video') {
          const dimIssues = targets
            .map((t) => describePddVideoDimensionIssue(t.asset))
            .filter(Boolean);
          const dimHint =
            dimIssues.length > 0
              ? `；检测到本地视频${dimIssues[0]}，拼多多主图视频弹窗会自动过滤隐藏不合规尺寸的视频，请裁剪/转码为 1:1 或 16:9 后重传`
              : '；常见原因：视频尺寸/画面比例不符合拼多多主图视频要求（需 1:1 或 16:9、≥480p、≤60s）被弹窗自动过滤隐藏，或仍在转码/未上传至视频空间';
          failReason = `在「${lastActiveFolder || '当前目录'}」搜「${lastSearchKw}」未匹配到 ${roleLabel}${lastSampleCards ? `（当前页卡片示例：${lastSampleCards}）` : '（当前页卡片数 0）'}${dimHint}`;
        } else {
          failReason = `在「${lastActiveFolder || '当前目录'}」搜「${lastSearchKw}」未匹配到 ${roleLabel}${lastSampleCards ? `（当前页卡片示例：${lastSampleCards}）` : '（当前页卡片数 0）'}`;
        }
      } else {
        const missingSample = pendingTargets
          .slice(0, 3)
          .map((t) => t.mapping.remoteName || t.asset.filename)
          .filter(Boolean)
          .join('、');
        const incHint =
          allIncompatible.length > 0
            ? `；其中被拼多多禁选：${allIncompatible.slice(0, 2).map((x) => `${x.filename}（${x.reason}）`).join('、')}`
            : '';
        failReason = `仅注入 ${totalSelected}/${targets.length} 张 ${roleLabel}，仍有 ${pendingTargets.length} 张未选中${missingSample ? `（未命中示例：${missingSample}）` : ''}${incHint}`;
      }
    }

    const matchedShaSet = new Set(
      allMatchedMappings.map((m) => String(m?.sha256 || '').toLowerCase()),
    );
    const stillMissing = folderMatchable
      ? missingMappings.filter((a) => !matchedShaSet.has(String(a.sha256 || '').toLowerCase()))
      : missingMappings;

    const allTargetsComplete = pendingTargets.length === 0 && totalSelected > 0 && !hardAbortReason;
    return {
      ok: allTargetsComplete && (folderMatchable || missingMappings.length === 0),
      selectedCount: totalSelected,
      expectedCount: targets.length,
      matchedMappings: allMatchedMappings,
      missingMappings: stillMissing,
      needsHuman: !allTargetsComplete,
      reason: allTargetsComplete
        ? ''
        : (failReason || `未在素材空间弹窗「${parsedFolder.leaf || '当前目录'}」中完整匹配 ${roleLabel}（${totalSelected}/${targets.length}）`),
    };
  }

  _buildAlreadyFilledMappings(assets, bySha, folderName, roleKey) {
    const parsedFolder = parseTargetFolderInput(folderName);
    if (!parsedFolder.leaf || isRootOrDefaultFolder(parsedFolder.leaf)) return [];
    const canonicalFolder = parsedFolder.path || parsedFolder.leaf;
    const backfill = [];
    for (const asset of Array.isArray(assets) ? assets : []) {
      const sha = String(asset?.sha256 || '').trim().toLowerCase();
      if (!sha || bySha.has(sha)) continue;
      const fname = String(asset?.filename || '').trim();
      backfill.push({
        sha256: sha,
        role: roleKey || asset?.role || 'main',
        folderName: canonicalFolder,
        remoteId: fname || sha.slice(0, 16),
        remoteName: fname,
        remoteUrl: '',
      });
    }
    return backfill;
  }

  async injectImagesFromSpace(doc, rawPack, mappings, gate, shopKey = 'pdd') {
    const guard = this._guardWritable(doc);
    if (guard.locked) return guard.result;

    const pack = normalizePack(rawPack);
    const bySha = indexMappingsBySha(mappings);
    const steps = [];
    let mainRes = { ok: true, selectedCount: 0, missingMappings: [], matchedMappings: [] };
    let skuRes = { ok: true, selectedCount: 0, missingMappings: [], matchedMappings: [] };
    let detailRes = { ok: true, selectedCount: 0, missingMappings: [], matchedMappings: [] };

    const firstStepOnly = isPddNewGoodsFirstStep(doc);
    try {
      const existingMainCount = countPddMainImages(doc);
      if (pack.mainImages.length > 0 && existingMainCount === pack.mainImages.length) {
        mainRes = {
          ok: true,
          skipped: true,
          alreadyFilled: true,
          selectedCount: existingMainCount,
          missingMappings: [],
          matchedMappings: this._buildAlreadyFilledMappings(pack.mainImages, bySha, pack.folderName, 'main'),
          reason: `主图已存在且数量一致（${existingMainCount}/${pack.mainImages.length}），已跳过`,
        };
      } else if (pack.mainImages.length > 0) {
        mainRes = await this._selectFromSpacePicker(
          doc,
          PDD_SELECTORS.publish.openMainImagePickerBtn,
          pack.mainImages,
          bySha,
          pack.folderName,
          gate,
          shopKey,
          '主图',
          'main',
        );
      }
      steps.push({ role: 'main', ...mainRes });

      if (firstStepOnly) {
        if (pack.skuImages.length > 0) {
          steps.push({
            role: 'sku',
            ok: true,
            skipped: true,
            selectedCount: 0,
            missingMappings: [],
            matchedMappings: [],
            reason: '当前处于「发布新商品」第一步，请先点击「下一步，完善商品信息」后再注入 SKU 图',
          });
        }
        if (pack.detailImages.length > 0) {
          steps.push({
            role: 'detail',
            ok: true,
            skipped: true,
            selectedCount: 0,
            missingMappings: [],
            matchedMappings: [],
            reason: '当前处于「发布新商品」第一步，请先点击「下一步，完善商品信息」后再注入详情图',
          });
        }
      }

      if (!firstStepOnly && pack.skuImages.length > 0) {
        // 兜底检查：若「商品规格」已建好但「添加图片」复选框尚未勾选，则先勾选等待「预览图」列渲染
        let { rows } = findPddSkuTableContext(doc);
        const hasPreviewCell = rows.some((r) => r?.querySelector?.('td.sku-preview-cell, [class*="sku-preview"]'));
        if (!hasPreviewCell) {
          const addImgCb = findPddAddSpecImageCheckbox(doc);
          if (addImgCb && !addImgCb.checked) {
            safeClick(addImgCb);
            const waitEnd = Date.now() + 800;
            while (Date.now() < waitEnd) {
              await sleepMs(80);
              ({ rows } = findPddSkuTableContext(doc));
              if (rows.some((r) => r?.querySelector?.('td.sku-preview-cell, [class*="sku-preview"]'))) break;
            }
          }
        }
        // 优先适配拼多多真实 SKU 表格逐行「预览图」单元格（td.sku-preview-cell），按规格名精准绑定对应 SKU 图
        const rowPreviewPairs = [];
        let alreadyFilledSkuCount = 0;
        const usedRows = new Set();
        const skuGroupNames = pack.skuImages.map((img) => {
          const hit = bySha.get(String(img.sha256 || '').toLowerCase());
          return hit?.remoteName || img.filename || '';
        });

        for (let i = 0; i < pack.skus.length; i += 1) {
          const sku = pack.skus[i];
          const row = matchPddSkuRow(rows, sku, i, usedRows);
          if (!row) continue;
          const previewCell = row.querySelector?.('td.sku-preview-cell, [class*="sku-preview"]');
          if (!previewCell) continue;
          // 若该行已填好 SKU 预览图（.MaterialModalButton_imgContainer 带 background-image 或 img[src]），幂等跳过
          const existingThumb = previewCell.querySelector?.('[class*="MaterialModalButton_imgContainer"], img[src]');
          if (existingThumb) {
            usedRows.add(row);
            alreadyFilledSkuCount += 1;
            continue;
          }
          // 只精准选取 .sku-preview-img，严禁回退到含 <input type="file"> 的 .MaterialModalButton 容器！
          const trigger = previewCell.querySelector?.('.sku-preview-img');
          if (!trigger) continue;
          const asset =
            pack.skuImages.find(
              (img) => sku.imageSha256 && String(img.sha256 || '').toLowerCase() === sku.imageSha256.toLowerCase(),
            ) ||
            pack.skuImages.find(
              (img) => sku.skuName && String(img.filename || '').includes(sku.skuName),
            ) ||
            pack.skuImages[i] ||
            null;
          if (asset) {
            usedRows.add(row);
            rowPreviewPairs.push({ sku, asset, trigger });
          }
        }

        if (rowPreviewPairs.length === 0 && alreadyFilledSkuCount > 0 && alreadyFilledSkuCount === pack.skuImages.length) {
          skuRes = {
            ok: true,
            skipped: true,
            alreadyFilled: true,
            selectedCount: alreadyFilledSkuCount,
            missingMappings: [],
            matchedMappings: this._buildAlreadyFilledMappings(pack.skuImages, bySha, pack.folderName, 'sku'),
            reason: `SKU图已存在且数量一致（${alreadyFilledSkuCount}/${pack.skuImages.length}），已跳过`,
          };
        } else if (rowPreviewPairs.length > 0 || alreadyFilledSkuCount > 0) {
          let totalSkuSelected = alreadyFilledSkuCount;
          const skuMissing = [];
          const skuMatched = [];
          const skuReasons = [];
          let skuAnyFail = false;
          for (const pair of rowPreviewPairs) {
            const singleRes = await this._selectFromSpacePicker(
              doc,
              PDD_SELECTORS.publish.openSkuImagePickerBtn,
              [pair.asset],
              bySha,
              pack.folderName,
              gate,
              shopKey,
              `SKU图(${pair.sku.skuName || ''})`,
              'sku',
              { customTriggerEl: pair.trigger, roleGroupNames: skuGroupNames },
            );
            totalSkuSelected += singleRes.selectedCount || 0;
            if (Array.isArray(singleRes.missingMappings)) skuMissing.push(...singleRes.missingMappings);
            if (Array.isArray(singleRes.matchedMappings)) skuMatched.push(...singleRes.matchedMappings);
            if (!singleRes.ok) {
              skuAnyFail = true;
              if (singleRes.reason) skuReasons.push(singleRes.reason);
            }
          }
          skuRes = {
            ok: !skuAnyFail && totalSkuSelected > 0,
            selectedCount: totalSkuSelected,
            missingMappings: skuMissing,
            matchedMappings: skuMatched,
            needsHuman: skuAnyFail || totalSkuSelected === 0,
            reason: skuReasons.join('；'),
          };
        } else {
          const existingSkuCount = countPddSkuImages(doc);
          if (existingSkuCount === pack.skuImages.length) {
            skuRes = {
              ok: true,
              skipped: true,
              alreadyFilled: true,
              selectedCount: existingSkuCount,
              missingMappings: [],
              matchedMappings: this._buildAlreadyFilledMappings(pack.skuImages, bySha, pack.folderName, 'sku'),
              reason: `SKU图已存在且数量一致（${existingSkuCount}/${pack.skuImages.length}），已跳过`,
            };
          } else {
            skuRes = await this._selectFromSpacePicker(
              doc,
              PDD_SELECTORS.publish.openSkuImagePickerBtn,
              pack.skuImages,
              bySha,
              pack.folderName,
              gate,
              shopKey,
              'SKU图',
              'sku',
            );
          }
        }
        steps.push({ role: 'sku', ...skuRes });
      }

      if (!firstStepOnly && pack.detailImages.length > 0) {
        const existingDetailCount = countPddDetailImages(doc);
        if (existingDetailCount === pack.detailImages.length) {
          detailRes = {
            ok: true,
            skipped: true,
            alreadyFilled: true,
            selectedCount: existingDetailCount,
            missingMappings: [],
            matchedMappings: this._buildAlreadyFilledMappings(pack.detailImages, bySha, pack.folderName, 'detail'),
            reason: `详情图已存在且数量一致（${existingDetailCount}/${pack.detailImages.length}），已跳过`,
          };
        } else {
          detailRes = await this._selectFromSpacePicker(
            doc,
            PDD_SELECTORS.publish.openDetailImagePickerBtn,
            pack.detailImages,
            bySha,
            pack.folderName,
            gate,
            shopKey,
            '详情图',
            'detail',
          );
          // 真实浏览器中回读「快捷编辑」实际落地张数：杜绝弹窗确认后被拼多多截断/拒收却仍报绿色完成
          if (detailRes.ok && typeof window !== 'undefined') {
            const expectedAfter = existingDetailCount + (detailRes.selectedCount || 0);
            const verifyDeadline = Date.now() + 1200;
            let afterDetailCount = countPddDetailImages(doc);
            while (Date.now() < verifyDeadline && afterDetailCount > 0 && afterDetailCount < expectedAfter) {
              await sleepMs(150);
              afterDetailCount = countPddDetailImages(doc);
            }
            if (afterDetailCount > 0 && afterDetailCount < expectedAfter) {
              const actualAdded = Math.max(0, afterDetailCount - existingDetailCount);
              detailRes = {
                ...detailRes,
                ok: false,
                needsHuman: true,
                reason: `弹窗已确认 ${detailRes.selectedCount} 张详情图，但页面实际仅落地 ${actualAdded} 张（当前共 ${afterDetailCount}/${pack.detailImages.length} 张），可能部分图片被拼多多尺寸/体积限制拦截或单次上限截断，请检查补传`,
              };
            }
          }
        }
        steps.push({ role: 'detail', ...detailRes });
      }
    } finally {
      // 兜底保证退出「③ 空间选图」时绝不留下任何未关闭的图片空间弹窗
      await closeAllPddPickerModals(doc);
    }

    const missingMappings = [
      ...mainRes.missingMappings,
      ...skuRes.missingMappings,
      ...detailRes.missingMappings,
    ];
    const matchedMappings = [
      ...(mainRes.matchedMappings || []),
      ...(skuRes.matchedMappings || []),
      ...(detailRes.matchedMappings || []),
    ];
    const allAlreadyFilled = steps.length > 0 && steps.every((s) => Boolean(s.alreadyFilled));

    return {
      ok: steps.every((s) => s.ok),
      skipped: allAlreadyFilled,
      alreadyFilled: allAlreadyFilled,
      reason: allAlreadyFilled
        ? steps.map((s) => s.reason).filter(Boolean).join('；')
        : (firstStepOnly && mainRes.ok
            ? '主图已完成；请点击页面「下一步，完善商品信息」进入完整编辑页后再填 SKU、SKU 图与详情图'
            : ''),
      tier: 'API_TRIGGER',
      platform: this.platform,
      injected: {
        main: mainRes.selectedCount,
        sku: skuRes.selectedCount,
        detail: detailRes.selectedCount,
      },
      matchedMappings,
      missingMappings,
      steps,
    };
  }

  async injectVideosFromSpace(doc, rawPack, mappings, gate, shopKey = 'pdd') {
    const guard = this._guardWritable(doc);
    if (guard.locked) return guard.result;

    const pack = normalizePack(rawPack);
    if (pack.videos.length === 0) {
      return { ok: true, tier: 'API_TRIGGER', platform: this.platform, injected: 0, skipped: true, reason: '该资料包无主图视频' };
    }
    if (isPddNewGoodsFirstStep(doc)) {
      return {
        ok: true,
        tier: 'API_TRIGGER',
        platform: this.platform,
        injected: 0,
        skipped: true,
        reason: '当前处于「发布新商品」第一步，请先点击「下一步，完善商品信息」后再注入主图视频',
      };
    }
    const bySha = indexMappingsBySha(mappings);
    const existingVideoCount = countPddVideoItems(doc);
    if (existingVideoCount === pack.videos.length) {
      return {
        ok: true,
        tier: 'API_TRIGGER',
        platform: this.platform,
        injected: existingVideoCount,
        skipped: true,
        alreadyFilled: true,
        matchedMappings: this._buildAlreadyFilledMappings(pack.videos, bySha, pack.folderName, 'video'),
        missingMappings: [],
        reason: `主图视频已存在且数量一致（${existingVideoCount}/${pack.videos.length}），已跳过`,
      };
    }
    let res = null;
    try {
      res = await this._selectFromSpacePicker(
        doc,
        PDD_SELECTORS.publish.openVideoPickerBtn,
        pack.videos,
        bySha,
        pack.folderName,
        gate,
        shopKey,
        '主图视频',
        'video',
      );
    } finally {
      await closeAllPddPickerModals(doc);
    }
    return {
      ok: res.ok,
      tier: 'API_TRIGGER',
      platform: this.platform,
      injected: res.selectedCount,
      matchedMappings: res.matchedMappings || [],
      missingMappings: res.missingMappings,
      needsHuman: Boolean(res.needsHuman),
      reason: res.reason,
    };
  }

  readbackDiff(doc, rawPack) {
    const pack = normalizePack(rawPack);
    const titleEl = queryFirst(doc, PDD_SELECTORS.publish.titleInput);
    const title = String(titleEl?.value ?? '');

    const { rows, colMap } = findPddSkuTableContext(doc);
    const usedDiffRows = new Set();
    const orderedRows = [];
    for (let i = 0; i < pack.skus.length; i += 1) {
      const matched = matchPddSkuRow(rows, pack.skus[i], i, usedDiffRows);
      if (matched) {
        usedDiffRows.add(matched);
        orderedRows.push(matched);
      }
    }
    for (const r of rows) {
      if (!usedDiffRows.has(r)) orderedRows.push(r);
    }
    const skuRows = orderedRows.map((row) => ({
      groupPrice: String(getSkuRowInputForField(row, 'groupPrice', PDD_SELECTORS.publish.skuGroupPrice, colMap)?.value ?? ''),
      singlePrice: String(getSkuRowInputForField(row, 'singlePrice', PDD_SELECTORS.publish.skuSinglePrice, colMap)?.value ?? ''),
      stock: String(getSkuRowInputForField(row, 'stock', PDD_SELECTORS.publish.skuStock, colMap)?.value ?? ''),
      merchantCode: String(getSkuRowInputForField(row, 'merchantCode', PDD_SELECTORS.publish.skuMerchantCode, colMap)?.value ?? ''),
    }));

    const mainImageCount = countPddMainImages(doc);
    const skuImageCount = countPddSkuImages(doc);
    const detailImageCount = countPddDetailImages(doc);
    const videoCount = countPddVideoItems(doc);

    return buildDiffReport(
      pack,
      { title, skuRows, mainImageCount, skuImageCount, detailImageCount, videoCount },
      { includeSinglePrice: true },
    );
  }

  extractReceipt(doc, url = '') {
    const href = String(url || doc?.location?.href || '');
    const ctx = this.detectContext(doc, href);
    const params = parseUrlParams(href);
    const goodsId = ctx.goodsId || params.get('goods_id') || params.get('id') || '';
    const draftId = ctx.draftId || params.get('draft_id') || params.get('draftId') || '';

    return {
      platform: this.platform,
      shopId: ctx.shopId,
      shopName: ctx.shopName,
      goodsId,
      draftId,
      listingState: ctx.listingState,
      pageUrl: href,
      statusHint: draftId ? 'draft_saved' : (goodsId ? 'goods_recorded' : 'pending_manual_save'),
      extractedAt: new Date().toISOString(),
    };
  }
}

export function createPddAdapter() {
  return new PddAdapter();
}
