/**
 * 【优先 2】淘宝 / 千牛（sucai.wangpu.taobao.com & item.upload.taobao.com/sell/v2/publish.htm）适配器
 *
 * - 素材空间：商品专属文件夹门禁、L2 串行上传与远端映射记录
 * - 发布页：在售/审核中只读锁、L1 基础与 #sell-field-sku 快填、L2 图片/视频空间选图、回读 Diff、itemId/dbDraftId 回执提取
 * - 绝对红线：严禁点击「立即上架」「提交宝贝信息」「放入仓库」「保存草稿」等提交/发布按钮。
 */

import { injectFilesToInput, setNativeInputValue } from '../../../shared/dom_primitives.js';
import {
  findPageShopIdAttr,
  findPageShopName,
  isPlaceholderShopId,
} from '../../../shared/publish_shop.js';
import { MSG } from '../../../shared/protocol.js';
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
  isVideoAssetItem,
  normalizeFolderName,
  normalizeFolderPath,
  normalizePack,
  parseUrlParams,
  queryAllFirst,
  queryFirst,
  safeClick,
} from './base_adapter.js';

export const TB_SELECTORS = Object.freeze({
  context: {
    shopName: [
      '#qn_header [class*="UserArea_shopName"]',
      '[class*="UserArea_shopName"]',
      '[class*="shopName--"]',
      '#qn_header [class*="UserArea_userName"]',
      '[class*="UserArea_userName"]',
      '[class*="ShopInfo_shopName"]',
      '[data-testid="qn-shop-name"]',
      '.qn-header-shop-name',
      '.qn-shop-name',
      '.sucai-shop-name',
      '.J_ShopName',
      '.top-shop-name',
      '.shop-name',
      '.seller-nick',
      '.header-shop-name',
      '[class*="shop-name"]',
    ],
    shopIdAttr: ['[data-shop-id]', '[data-seller-id]', '[data-user-id]'],
    statusBadges: [
      '[data-testid="item-status"]',
      '.sell-status-tag',
      '.item-status-badge',
      '.publish-status-banner',
      '.next-tag',
    ],
    itemIdNode: ['[data-item-id]', 'input[name="itemId"]', 'input[name="item_id"]'],
    draftIdNode: ['[data-draft-id]', 'input[name="dbDraftId"]', 'input[name="draftId"]'],
  },
  material: {
    currentFolder: [
      '.con-header-bread .next-breadcrumb-text.activated',
      '#leftTree a.curSelectedNode',
      '[data-testid="current-folder-name"]',
      '.sucai-breadcrumb .active',
      '.folder-breadcrumb .current',
      '.qn-folder-current',
      '.next-tree-node-selected',
      '.next-breadcrumb-item:last-child',
    ],
    folderItems: [
      '#leftTree a[treenode_a]',
      '.block-mid .block-mid-lis .dragging[data-picturecategoryid]',
      '[data-testid="folder-item"]',
      '.sucai-folder-item',
      '.next-tree-node-label',
      '.folder-tree-item',
    ],
    createFolderBtn: [
      '[data-testid="create-folder-btn"]',
      '.sucai-create-folder-btn',
      '.create-folder-btn',
    ],
    folderNameInput: [
      '.fileCreat-dialog input[type="text"]',
      '.fileCreat-setting-panel-text-input input',
      'input[placeholder*="分组名称"]',
      '[data-testid="folder-name-input"]',
      '.sucai-folder-dialog input',
      'input[placeholder*="文件夹"]',
      'input[placeholder*="目录名称"]',
    ],
    confirmFolderBtn: [
      '.fileCreat-dialog button.btn-primary',
      '[data-testid="confirm-create-folder"]',
      '.sucai-folder-dialog .confirm-btn',
    ],
    fileInput: [
      '#drop-zoom input[type="file"][multiple]',
      '#drop-zoom input[type="file"]',
      '.up-pic-dialog input[type="file"]',
      '[data-testid="material-file-input"]',
      'input[type="file"][accept*="image"]',
      'input[type="file"][accept*="video"]',
      'input[type="file"]',
    ],
    uploadedItems: [
      '.block-mid .block-mid-lis',
      '[data-testid="material-item"]',
      '.sucai-material-card',
      '.material-card',
    ],
  },
  publish: {
    titleInput: [
      '#sell-field-title input[type="text"]',
      '#sell-field-title input',
      '#struct-title input',
      '#title input',
      '[data-testid="tb-title-input"]',
      'input[name="title"]',
      'input[placeholder*="最多允许输入30个汉字"]',
      'input[placeholder*="宝贝标题"]',
      'input[placeholder*="商品标题"]',
    ],
    brandContainer: [
      '[id="struct-p-20000"]',
      '[id="sell-field-p-20000"]',
    ],
    brandInput: [
      '[data-testid="attr-brand-input"]',
      'input[name="brand"]',
      'input[placeholder*="品牌"]',
      '[id="struct-p-20000"] input',
      '[id="sell-field-p-20000"] input',
    ],
    modelInput: [
      '[data-testid="attr-model-input"]',
      'input[name="p-20000~1"]',
      '[id="struct-p-20000~1"] input',
      '[id="sell-field-p-20000~1"] input',
      'input[name="model"]',
      'input[placeholder*="型号"]',
    ],
    itemNumInput: [
      '[data-testid="attr-itemnum-input"]',
      'input[name="p-13021751"]',
      '[id="struct-p-13021751"] input',
      '[id="sell-field-p-13021751"] input',
      'input[name="outerId"]',
      'input[placeholder*="货号"]',
      'input[placeholder*="商家编码"]',
    ],
    outerIdInput: [
      '#sell-field-outerId input',
      '#struct-outerId input',
      'input[name="outerId"]',
    ],
    singlePriceInput: [
      '#sell-field-price input',
      '#struct-price input',
    ],
    singleStockInput: [
      '#struct-quantity input',
      '#sell-field-quantity input',
    ],
    skuContainer: ['#sell-field-sku', '#struct-sku', '.sell-field-sku'],
    skuRows: [
      '#sell-field-sku tbody tr.sku-table-row',
      '#sell-field-sku table.sell-sku-body-table tbody tr',
      '#sell-field-sku tbody tr',
      '#struct-sku tbody tr',
      '#sell-field-sku [data-testid="sku-row"]',
      '[data-testid="sku-row"]',
      '.sku-table-row',
    ],
    skuPrice: [
      'input[data-field="price"]',
      'td.sell-sku-cell-money input',
      '.sell-sku-cell-money input',
      'input[name*="skuPrice"]',
      'input[name*="price"]',
      'input[placeholder*="价格"]',
    ],
    skuStock: [
      'input[data-field="stock"]',
      'td.sell-sku-cell-positiveNumber input',
      '.sell-sku-cell-positiveNumber input',
      'input[name*="skuQuantity"]',
      'input[name*="quantity"]',
      'input[placeholder*="数量"]',
      'input[placeholder*="库存"]',
    ],
    skuMerchantCode: [
      'input[data-field="merchant_code"]',
      'input[name*="skuOuterId"]',
      'input[name*="outerId"]',
      'input[placeholder*="商家编码"]',
    ],
    openMainImagePickerBtn: [
      '[data-testid="open-main-image-picker"]',
      '#sell-field-mainImagesGroup .sell-component-simply-images .empty-container',
      '#sell-field-mainImagesGroup .empty-container',
      '#sell-field-images .open-space-btn',
      '.main-images-section .open-space-btn',
    ],
    openSkuImagePickerBtn: [
      '[data-testid="open-sku-image-picker"]',
      '#sell-field-sku .sell-sku-cell-skuUniqueTitle .empty-container',
      '#sell-field-sku .open-space-btn',
    ],
    openDetailImagePickerBtn: [
      '[data-testid="open-detail-image-picker"]',
      '#sell-field-descRepublicOfSell [data-type="pic"]',
      '#sell-field-desc .open-space-btn',
      '.detail-images-section .open-space-btn',
    ],
    openVideoPickerBtn: [
      '[data-testid="open-video-picker"]',
      '#sell-field-auctionVideos .emptyVideo',
      '#sell-field-video .open-space-btn',
      '.video-section .open-space-btn',
    ],
    pickerModal: [
      '[data-testid="material-picker-modal"]',
      '#images-v2-media-popup-content',
      '[data-testid="images-v2-media-popup"]',
      '.sell-component-image-v2-media-popup',
      '.select_image-xcBCrk',
      '.wde-select-sucai',
      '.sucai-picker-dialog',
      '.material-picker-dialog',
    ],
    pickerFolderItems: [
      '[data-testid="picker-folder-item"]',
      '.picker-folder-item',
      '.sucai-folder-item',
    ],
    pickerAssetItems: [
      '[data-testid="picker-asset-item"]',
      '.picker-asset-item',
      '.sucai-material-card',
    ],
    pickerConfirmBtn: [
      '[data-testid="picker-confirm-btn"]',
      '.sucai-picker-dialog .confirm-btn',
      '.material-picker-dialog .confirm-btn',
    ],
    mainImageThumbs: [
      '[data-testid="main-image-thumb"]',
      '#sell-field-mainImagesGroup .sell-component-simply-images img',
      '#sell-field-images .image-thumb',
      '.main-images-section .image-thumb',
    ],
    skuImageThumbs: [
      '[data-testid="sku-image-thumb"]',
      '#sell-field-sku .sell-sku-cell-skuUniqueTitle img',
      '#sell-field-sku .sku-thumb',
    ],
    detailImageThumbs: [
      '[data-testid="detail-image-thumb"]',
      '#sell-field-desc .image-thumb',
      '.detail-images-section .image-thumb',
    ],
    videoThumbs: [
      '[data-testid="video-thumb"]',
      '#sell-field-auctionVideos video',
      '#sell-field-video .video-preview-item',
      '.video-section video',
    ],
  },
});

const ONSALE_RE = /出售中|在售中|已上架|销售中|在售宝贝|onsale/i;
const REVIEW_RE = /审核中|待审核|管控审核中|合规审核中|under_review|auditing/i;
const DRAFT_RE = /草稿|仓库中|待上架|draft/i;
const TB_EMPTY_HINT_RE = /^(暂无文件|暂无素材|暂无图片|暂无视频|暂时没有视频|该分组暂无文件|当前目录暂无文件|文件夹为空|没有找到相关素材|暂无数据|这里空空的|没有找到图片)/;
const TB_VIDEO_SPACE_URL_RE = /qn\.taobao\.com\/home\.htm\/sucai-video/i;
const TB_NON_VIDEO_SPACE_URL_RE = /(?:sucai\.wangpu\.taobao\.com|qn\.taobao\.com\/home\.htm\/material|item\.upload\.taobao\.com)/i;
const TB_VIDEO_SEARCH_BREAD_RE = /^相关[‘'"].*[’'"]的搜索结果$/;
// sucai-batch-upload 73344: 成功时「继续上传」在 2.5s 解锁（此时可能仍显示「封面图生成完成」，3s 后转为「发布成功」）；
// 任何异常均带 .next-icon-error、追加「：错误原因」或停留在其他中间态文案
const TB_VIDEO_SUCCESS_STATUS_SET = new Set(['发布成功', '封面图生成完成']);
const TB_VIDEO_TITLE_MAX_LEN = 20;
const TB_VIDEO_FOLDER_MAX_LEN = 30;

function isTbNodeHidden(node) {
  return Boolean(
    !node ||
      node.hidden ||
      node.style?.display === 'none' ||
      node.style?.visibility === 'hidden',
  );
}

function isTbVideoSpace(doc, url = '') {
  const href = String(url || doc?.location?.href || '');
  if (TB_VIDEO_SPACE_URL_RE.test(href)) return true;
  if (href && TB_NON_VIDEO_SPACE_URL_RE.test(href)) return false;
  if (!doc || typeof doc.querySelector !== 'function') return false;
  return Boolean(doc.querySelector('#qn-sucai-app [class*="VideoList_"], [class*="VideoList_videoItem__"]'));
}

// 千牛新版顶栏 .shopName--* 内嵌隐藏下拉菜单，优先读取直属文本节点避免拼接菜单项文案
function readTbShopNameText(el) {
  if (!el) return '';
  if (el.childNodes && el.childNodes.length > 0) {
    const directText = Array.from(el.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => String(n.textContent || '').trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (directText) return directText;
  }
  return (
    String(el.textContent || '')
      .split(/\n+/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .find(Boolean) || ''
  );
}

// 千牛视频空间仅支持单层扁平文件夹；直接按分隔符取末级，避免「品牌 > 默认文件夹」绕过根目录拦截
function extractTbLeafFolder(rawFolder) {
  const parts = String(rawFolder ?? '')
    .split(/[>›»/\\]+/)
    .map((p) => normalizeFolderName(p))
    .filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : '';
}

function findTbVideoFolderItems(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return [];
  return Array.from(doc.querySelectorAll('ul[class*="Menu_tree__"] li[role="option"]') || []).filter(
    (n) => !isInsideExtensionBar(n),
  );
}

function readTbVideoFolderOptionName(li) {
  if (!li) return '';
  const textEl = li.querySelector?.('.next-menu-item-text') || li;
  // 官方文件夹（如「官方 官方-客服视频」）内含 OfficeFolderTag_officialFolder* 徽章，剥离后与面包屑/DirSelect 对齐
  const badge = textEl.querySelector?.('[class*="officialFolder"]');
  if (badge) {
    const full = String(textEl.textContent || '').trim();
    const badgeTxt = String(badge.textContent || '').trim();
    if (badgeTxt && full.startsWith(badgeTxt)) {
      return normalizeFolderName(full.slice(badgeTxt.length));
    }
  }
  return normalizeFolderName(textEl.getAttribute?.('title') || textEl.textContent || '');
}

function readTbVideoSpaceFolder(doc) {
  if (!doc || typeof doc.querySelector !== 'function') {
    return { currentFolder: '', folderPath: '', isTrash: false };
  }
  const breadEl = queryFirst(doc, [
    '#qn-sucai-app .next-breadcrumb .next-breadcrumb-text.activated',
    'nav[aria-label="Breadcrumb"] .next-breadcrumb-text.activated',
  ]);
  const breadText =
    breadEl && !isInsideExtensionBar(breadEl)
      ? normalizeFolderName(breadEl.getAttribute?.('title') || breadEl.textContent || '')
      : '';
  if (breadText === '回收站') {
    return { currentFolder: '回收站', folderPath: '回收站', isTrash: true };
  }
  // 选中分组后执行搜索时，左侧 li.next-selected 仍高亮，必须优先拦截搜索态面包屑，严禁将搜索结果当成完整目录扫描
  if (breadText && TB_VIDEO_SEARCH_BREAD_RE.test(breadText)) {
    return { currentFolder: '', folderPath: '', isTrash: false };
  }

  const selected = findTbVideoFolderItems(doc).find(
    (li) =>
      /\bnext-selected\b/.test(String(li.className || '')) ||
      Boolean(li.querySelector?.('[aria-selected="true"]')),
  );
  if (selected) {
    const label = readTbVideoFolderOptionName(selected);
    if (label) {
      return { currentFolder: label, folderPath: label, isTrash: label === '回收站' };
    }
  }
  if (!breadText) {
    return { currentFolder: '', folderPath: '', isTrash: false };
  }
  return { currentFolder: breadText, folderPath: breadText, isTrash: false };
}

function extractTbVideoPageItems(doc, pageNum = 1) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return [];
  const cards = Array.from(doc.querySelectorAll('[class*="VideoList_videoItem__"]') || []).filter(
    (n) => !isInsideExtensionBar(n) && !isTbNodeHidden(n),
  );
  const items = [];
  if (cards.length > 0) {
    for (const card of cards) {
      const titleEl = card.querySelector?.('[class*="VideoList_itemTitleContent__"]');
      const imgEl = card.querySelector?.('img');
      const filename = String(
        titleEl?.getAttribute?.('title') ||
          titleEl?.textContent ||
          imgEl?.getAttribute?.('title') ||
          imgEl?.getAttribute?.('alt') ||
          '',
      )
        .replace(/\s+/g, ' ')
        .trim();
      if (!filename) continue;
      const stem = stripFileExt(filename).toLowerCase();
      if (!stem) continue;
      items.push({
        filename,
        stem,
        normKey: normalizeAssetNameKey(filename),
        remoteId: String(card.id || '').trim(),
        remoteUrl: String(imgEl?.getAttribute?.('src') || '').trim(),
        page: pageNum,
      });
    }
    return items;
  }

  // 兼容视频空间切换为列表/表格视图（listMode === 'list'）
  const rows = Array.from(doc.querySelectorAll('#qn-sucai-app .next-table-body tr.next-table-row') || []).filter(
    (n) => !isInsideExtensionBar(n) && !isTbNodeHidden(n),
  );
  for (const row of rows) {
    const nameEl = row.querySelector?.('p[class*="fileName"]');
    const imgEl = row.querySelector?.('img');
    const filename = String(
      nameEl?.getAttribute?.('title') ||
        nameEl?.textContent ||
        imgEl?.getAttribute?.('title') ||
        imgEl?.getAttribute?.('alt') ||
        '',
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (!filename) continue;
    const stem = stripFileExt(filename).toLowerCase();
    if (!stem) continue;
    const idHolder = row.id ? row : row.querySelector?.('div[class*="label"][id]');
    let remoteId = String(idHolder?.id || '').trim();
    // 审核中行 id 为空，但 nameInfo 内仍渲染「ID: <contentId>」复制按钮文本
    if (!remoteId) {
      const nameInfoText = String(row.querySelector?.('div[class*="nameInfo"]')?.textContent || '');
      const idMatch = nameInfoText.match(/ID[:：]\s*(\d+)/i);
      if (idMatch) remoteId = idMatch[1];
    }
    items.push({
      filename,
      stem,
      normKey: normalizeAssetNameKey(filename),
      remoteId,
      remoteUrl: String(imgEl?.getAttribute?.('src') || '').trim(),
      page: pageNum,
    });
  }
  return items;
}

function findTbVideoToolbarButton(doc, textPattern) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const re = textPattern instanceof RegExp ? textPattern : new RegExp(String(textPattern));
  const headBtns = Array.from(doc.querySelectorAll('[class*="HeadActions_buttons"] button') || []).filter(
    (n) => !isInsideExtensionBar(n) && !isForbiddenSubmitElement(n) && !isTbNodeHidden(n),
  );
  for (const btn of headBtns) {
    const txt = String(btn.textContent || '').replace(/\s+/g, '').trim();
    if (re.test(txt)) return btn;
  }
  return null;
}

function findTbVideoUploadDialog(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const dialogs = Array.from(doc.querySelectorAll('[role="dialog"], .next-dialog') || []);
  for (const dlg of dialogs) {
    if (isInsideExtensionBar(dlg) || isTbNodeHidden(dlg)) continue;
    if (
      dlg.querySelector?.(
        '[class*="Panel_uploadPanel"], [class*="VideoUploader_uploadBoard"], [class*="UploadList_uploadItemListContainer"]',
      )
    ) {
      return dlg;
    }
  }
  return null;
}

function findTbVideoCreateFolderDialog(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const uploadDlg = findTbVideoUploadDialog(doc);
  const dialogs = Array.from(doc.querySelectorAll('[role="dialog"], .next-dialog') || []);
  for (const dlg of dialogs) {
    if (dlg === uploadDlg || isInsideExtensionBar(dlg) || isTbNodeHidden(dlg)) continue;
    const headerText = String(dlg.querySelector?.('.next-dialog-header')?.textContent || '').trim();
    if (/新建文件/.test(headerText) || dlg.querySelector?.('input[placeholder*="文件名称"]')) {
      return dlg;
    }
  }
  return null;
}

// 仅读取 DirSelect 已选值 <em>，不回退 .next-select-inner 避免把占位符「请选择」误判为已加载目录
function readTbVideoUploadDialogDir(upDialog) {
  const valueEm = upDialog?.querySelector?.('[class*="DirSelect_uploadDirSelect"] .next-select-values em');
  if (!valueEm) return '';
  return normalizeFolderName(valueEm.getAttribute?.('title') || valueEm.textContent || '');
}

function findTbVideoUploadFileInput(upDialog) {
  if (!upDialog || typeof upDialog.querySelectorAll !== 'function') return null;
  const nodes = Array.from(
    upDialog.querySelectorAll('[class*="VideoUploader_uploadBoard"] input[type="file"]') || [],
  );
  return nodes.find((node) => isTbValidUploadFileInput(node)) || null;
}

function collectTbVideoUploadErrors(upDialog) {
  if (!upDialog || typeof upDialog.querySelectorAll !== 'function') {
    return ['未检测到千牛视频上传弹窗，无法确认上传结果'];
  }
  const statusNodes = Array.from(
    upDialog.querySelectorAll('[class*="UploadStatus_uploadStatus"]') || [],
  );
  // 严格 fail-closed：未匹配到任何状态节点时绝不静默判成功
  if (statusNodes.length === 0) {
    return ['未检测到千牛视频上传状态节点，无法确认上传是否成功'];
  }
  const errors = [];
  for (const node of statusNodes) {
    const text = String(node.textContent || '').replace(/\s+/g, ' ').trim();
    const hasErrorIcon = Boolean(node.querySelector?.('.next-icon-error'));
    if (hasErrorIcon || !text || !TB_VIDEO_SUCCESS_STATUS_SET.has(text)) {
      errors.push(text || '上传状态异常');
    }
  }
  return errors;
}

// sucai-batch-upload 发布视频时将 title 截断为 filename.slice(0, 20)，回读时兼容精确/截断匹配
function matchesTbVideoItemName(remoteItem, localFilename) {
  const local = String(localFilename || '').trim();
  if (!local || !remoteItem?.filename) return false;
  const targetStem = stripFileExt(local).toLowerCase();
  const targetNorm = normalizeAssetNameKey(local);
  if (
    remoteItem.filename.includes(local) ||
    (targetStem && remoteItem.stem === targetStem) ||
    (targetNorm && remoteItem.normKey === targetNorm)
  ) {
    return true;
  }
  if (local.length > TB_VIDEO_TITLE_MAX_LEN) {
    const truncated = local.slice(0, TB_VIDEO_TITLE_MAX_LEN).trim();
    const truncLower = truncated.toLowerCase();
    const remoteLower = remoteItem.filename.toLowerCase();
    if (remoteLower === truncLower || (truncated && normalizeAssetNameKey(truncated) === remoteItem.normKey)) {
      return true;
    }
  }
  return false;
}

function mapUploadedTbBatchResults(batchToInject, pageItems, folderLabel, { videoSpace = false, prevIds = null } = {}) {
  return batchToInject.map((spec) => {
    const targetStem = stripFileExt(spec.filename || '').toLowerCase();
    const targetNorm = normalizeAssetNameKey(spec.filename || '');
    const candidates = pageItems.filter((it) =>
      videoSpace
        ? matchesTbVideoItemName(it, spec.filename)
        : (spec.filename && it.filename.includes(spec.filename)) ||
          (targetStem && it.stem === targetStem) ||
          (targetNorm && it.normKey === targetNorm),
    );
    // 重传同名视频时优先取本轮新出现的 contentId，避免误命中旧卡片
    const matched =
      (prevIds ? candidates.find((it) => it.remoteId && !prevIds.has(it.remoteId)) : null) ||
      candidates[0] ||
      null;
    const defaultName = isVideoAssetItem(spec) ? 'asset.mp4' : 'asset.jpg';
    return {
      ok: true,
      folderName: folderLabel,
      remoteId: matched?.remoteId || `tb_local_${String(spec.sha256 || '').slice(0, 12)}`,
      remoteName: matched?.filename || spec.filename || defaultName,
      remoteUrl: matched?.remoteUrl || '',
      sha256: spec.sha256 || '',
      role: spec.role || (videoSpace ? 'video' : 'main'),
    };
  });
}

async function verifyTbVideoUploadDialogDir(upDialog, expectedFolderName, waitMs, pollMs) {
  // DirSelect 初始值为「未分组」(0)，随后异步拉取 mtop.taobao.seller.content.material.group.list 才渲染目标分组名；
  // 需等到与 expectedFolderName 一致或超时后再 fail-closed 判定
  await waitForTbCondition(() => {
    const cur = readTbVideoUploadDialogDir(upDialog);
    if (!cur) return false;
    return expectedFolderName ? cur === expectedFolderName : !isRootOrDefaultFolder(cur);
  }, waitMs, pollMs);

  const dialogDir = readTbVideoUploadDialogDir(upDialog);
  if (!dialogDir || isRootOrDefaultFolder(dialogDir)) {
    return {
      ok: false,
      blocked: true,
      reason: `千牛视频上传弹窗目标目录为「${dialogDir || '未知'}」（默认根目录），已拦截防止污染根目录，请先在弹窗「上传至」选择商品文件夹`,
    };
  }
  if (expectedFolderName && dialogDir !== expectedFolderName) {
    return {
      ok: false,
      blocked: true,
      reason: `千牛视频上传弹窗目标目录「${dialogDir}」与当前锁定目录「${expectedFolderName}」不一致，已拦截，请关闭弹窗重开或手动对齐「上传至」目录`,
    };
  }
  return { ok: true, dialog: upDialog };
}

async function openAndVerifyTbVideoUploadDialog(doc, expectedFolderName, waitMs, pollMs) {
  let upDialog = findTbVideoUploadDialog(doc);
  if (!upDialog) {
    const uploadBtn = findTbVideoToolbarButton(doc, /^上传文件$/);
    if (!uploadBtn) {
      return { ok: false, reason: '未找到千牛视频空间「上传文件」按钮' };
    }
    safeClick(uploadBtn);
    upDialog = await waitForTbCondition(() => findTbVideoUploadDialog(doc), waitMs, pollMs);
    if (!upDialog) {
      return { ok: false, reason: '点击「上传文件」后未检测到千牛视频上传弹窗' };
    }
  }
  return verifyTbVideoUploadDialogDir(upDialog, expectedFolderName, waitMs, pollMs);
}

/**
 * 千牛视频空间（qn.taobao.com/home.htm/sucai-video/*）上传执行器：
 * 点「上传文件」→ 等待并校验弹窗「上传至」目录 → 注入 <input type="file"> →
 * 等待 UploadList 出现并直至「继续上传」解锁（含封面生成、发布与 3s 分组移动）→
 * 校验状态无异常 → 等待 5s 状态回调/关闭弹窗触发列表刷新并回读 contentId（兼容 20 字符标题截断）。
 */
async function uploadTbVideoSpaceBatch(doc, specs, folderCheck, { shouldStop = null, onPhase = null } = {}) {
  const nonVideo = specs.find((spec) => !isVideoAssetItem(spec));
  if (nonVideo) {
    return {
      ok: false,
      blocked: true,
      processedCount: 0,
      items: [],
      reason: `千牛视频空间仅支持上传视频文件，已拦截非视频素材：${nonVideo.filename || 'unknown'}`,
    };
  }

  const isBrowserEnv = typeof window !== 'undefined';
  const waitMs = isBrowserEnv ? 3000 : 80;
  const pollMs = isBrowserEnv ? 100 : 10;
  const uploadPollMs = isBrowserEnv ? 250 : 10;
  const startTimeoutMs = isBrowserEnv ? 10000 : 80;
  const uploadTimeoutMs = isBrowserEnv ? 180000 : 200;
  const autoCloseWaitMs = isBrowserEnv ? 5500 : 15;
  const refreshWaitMs = isBrowserEnv ? 2500 : 20;

  let opened = await openAndVerifyTbVideoUploadDialog(doc, folderCheck.currentFolder, waitMs, pollMs);
  if (!opened.ok) {
    return { ok: false, blocked: Boolean(opened.blocked), processedCount: 0, items: [], reason: opened.reason };
  }
  let upDialog = opened.dialog;

  // 若弹窗停留在上一轮上传清单（UploadList），等「继续上传」解锁后重置回上传区
  if (upDialog.querySelector?.('[class*="UploadList_uploadItemListContainer"]')) {
    const initialContinue = findClickableByText(upDialog, [/^继续上传$/]);
    if (!initialContinue || isTbButtonDisabled(initialContinue)) {
      onPhase?.('waiting_ready');
    }
    const readyDeadline = Date.now() + uploadTimeoutMs;
    while (Date.now() < readyDeadline) {
      if (shouldStop?.()) {
        return { ok: false, stopped: true, processedCount: 0, items: [], reason: '已手动停止上传' };
      }
      const curDlg = findTbVideoUploadDialog(doc);
      if (!curDlg) {
        opened = await openAndVerifyTbVideoUploadDialog(doc, folderCheck.currentFolder, waitMs, pollMs);
        if (!opened.ok) {
          return { ok: false, blocked: Boolean(opened.blocked), processedCount: 0, items: [], reason: opened.reason };
        }
        upDialog = opened.dialog;
        break;
      }
      const continueBtn = findClickableByText(curDlg, [/^继续上传$/]);
      if (continueBtn && !isTbButtonDisabled(continueBtn)) {
        safeClick(continueBtn);
        upDialog = curDlg;
        break;
      }
      await sleepMs(uploadPollMs);
    }
    if (upDialog.querySelector?.('[class*="UploadList_uploadItemListContainer"]')) {
      const resetOk = await waitForTbCondition(() => findTbVideoUploadFileInput(upDialog), waitMs, pollMs);
      if (!resetOk) {
        return { ok: false, processedCount: 0, items: [], reason: '上一轮千牛视频上传尚未结束或未能切回上传区，请稍后重试' };
      }
    }
    // 等待期间用户可能改动过「上传至」下拉，注入前复核目录门禁
    const recheck = await verifyTbVideoUploadDialogDir(upDialog, folderCheck.currentFolder, waitMs, pollMs);
    if (!recheck.ok) {
      return { ok: false, blocked: Boolean(recheck.blocked), processedCount: 0, items: [], reason: recheck.reason };
    }
  }

  const fileInput = await waitForTbCondition(() => findTbVideoUploadFileInput(upDialog), waitMs, pollMs);
  if (!fileInput) {
    return {
      ok: false,
      processedCount: 0,
      items: [],
      reason: '未找到千牛视频空间上传控件（.VideoUploader_uploadBoard input[type="file"]）',
    };
  }

  const preItems = extractTbVideoPageItems(doc, 1);
  const prevIds = new Set(preItems.map((it) => it.remoteId).filter(Boolean));
  const supportsMultiple = Boolean(fileInput.multiple || fileInput.getAttribute?.('multiple') !== null);
  const batchToInject = supportsMultiple ? specs : specs.slice(0, 1);
  const prevMatchCount = preItems.filter((it) => matchesTbVideoItemName(it, batchToInject[0]?.filename)).length;

  // 异步等待弹窗与目录复核后、真正注入文件前再次检查风控熔断/急停
  if (shouldStop?.()) {
    return { ok: false, stopped: true, processedCount: 0, items: [], reason: '已手动停止上传' };
  }

  onPhase?.('uploading');
  const injectRes = injectFilesToInput(fileInput, batchToInject);
  if (!injectRes.ok) {
    return { ok: false, processedCount: 0, items: [], reason: injectRes.reason || '视频文件注入失败' };
  }

  // 确认上传组件确实切入 UploadList（弹窗提前关闭一律判失败，绝不静默假成功）
  let started = false;
  const startDeadline = Date.now() + startTimeoutMs;
  while (Date.now() <= startDeadline) {
    if (shouldStop?.()) {
      return { ok: false, stopped: true, processedCount: 0, items: [], reason: '已手动停止上传' };
    }
    const curDlg = findTbVideoUploadDialog(doc);
    if (!curDlg) {
      return { ok: false, processedCount: 0, items: [], reason: '千牛视频上传弹窗在任务启动前已关闭' };
    }
    if (curDlg.querySelector?.('[class*="UploadList_uploadItemListContainer"]')) {
      started = true;
      break;
    }
    await sleepMs(pollMs);
  }
  if (!started) {
    const toastNode = Array.from(
      doc.querySelectorAll?.('.next-message-error .next-message-content, .next-message.next-error') || [],
    ).find((n) => !isInsideExtensionBar(n) && !isTbNodeHidden(n) && String(n.textContent || '').trim());
    const toastMsg = String(toastNode?.textContent || '').replace(/\s+/g, ' ').trim();
    return {
      ok: false,
      processedCount: 0,
      items: [],
      reason: toastMsg
        ? `千牛视频上传未启动：${toastMsg}`
        : '文件注入后未检测到千牛视频上传任务启动，请检查视频格式或大小',
    };
  }

  // 等待「继续上传」解锁（autoClose 仅在解锁 5s 后触发，因此解锁前弹窗消失说明被提前关闭，必须报错）
  let finalDialog = null;
  const finishDeadline = Date.now() + uploadTimeoutMs;
  while (Date.now() <= finishDeadline) {
    if (shouldStop?.()) {
      return { ok: false, stopped: true, processedCount: 0, items: [], reason: '已手动停止上传' };
    }
    const curDlg = findTbVideoUploadDialog(doc);
    if (!curDlg) {
      return {
        ok: false,
        processedCount: 0,
        items: [],
        reason: '千牛视频上传弹窗在完成前已关闭，请在页面确认上传结果后重新扫描差异',
      };
    }
    const continueBtn = findClickableByText(curDlg, [/^继续上传$/]);
    if (continueBtn && !isTbButtonDisabled(continueBtn)) {
      finalDialog = curDlg;
      break;
    }
    await sleepMs(uploadPollMs);
  }
  if (!finalDialog) {
    return {
      ok: false,
      processedCount: 0,
      items: [],
      reason: '千牛视频上传等待超时，请在页面上传弹窗确认进度后重新扫描差异',
    };
  }

  const errTexts = collectTbVideoUploadErrors(finalDialog);
  if (errTexts.length > 0) {
    return {
      ok: false,
      processedCount: 0,
      items: [],
      reason: `千牛视频上传失败：${errTexts.join('；')}`,
    };
  }

  // sucai-batch-upload 需延迟 5s 上报 onGetUploadStatus，之后关闭弹窗才会触发 onAfterUpload 刷新列表
  const closeWaitDeadline = Date.now() + autoCloseWaitMs;
  while (Date.now() < closeWaitDeadline) {
    if (shouldStop?.() || !findTbVideoUploadDialog(doc)) break;
    await sleepMs(uploadPollMs);
  }
  const stillOpen = findTbVideoUploadDialog(doc);
  if (stillOpen && !shouldStop?.()) {
    const closeBtn = queryFirst(stillOpen, [
      'button.next-dialog-close',
      'a.next-dialog-close',
      '.next-dialog-close',
      'button[aria-label="关闭"]',
      'a[aria-label="关闭"]',
    ]);
    if (closeBtn && !isForbiddenSubmitElement(closeBtn)) {
      try {
        safeClick(closeBtn);
      } catch {
        // ignore
      }
    }
  }

  // 等待列表刷新出新增视频以回读真实 contentId（同名重传时要求出现新 id 或数量增加）
  const firstFilename = batchToInject[0]?.filename || '';
  if (firstFilename && !shouldStop?.()) {
    await waitForTbCondition(() => {
      const matched = extractTbVideoPageItems(doc, 1).filter((it) => matchesTbVideoItemName(it, firstFilename));
      return matched.length > prevMatchCount || matched.some((it) => it.remoteId && !prevIds.has(it.remoteId));
    }, refreshWaitMs, pollMs);
  }

  const pageItems = extractTbVideoPageItems(doc, 1);
  const results = mapUploadedTbBatchResults(
    batchToInject,
    pageItems,
    folderCheck.folderPath || folderCheck.currentFolder,
    { videoSpace: true, prevIds },
  );
  return {
    ok: true,
    processedCount: results.length,
    items: results,
  };
}

function isInsideExtensionBar(node) {
  return Boolean(node?.closest?.('#sp-material-space-bar, #sp-publish-fill-bar'));
}

function normalizeTbCompareText(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[\s·•・/\\_\-()（）]+/g, '')
    .trim();
}

function isTbUsableTextInput(el) {
  if (!el) return false;
  if (isInsideExtensionBar(el)) return false;
  if (el.disabled || el.hidden) return false;
  if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false;
  const type = String(el.getAttribute?.('type') || el.type || 'text').toLowerCase();
  if (['hidden', 'checkbox', 'radio', 'file', 'button', 'submit'].includes(type)) return false;
  return true;
}

function findTbQueryFirst(root, selectors) {
  if (!root || typeof root.querySelectorAll !== 'function') return queryFirst(root, selectors);
  for (const sel of selectors) {
    if (!sel) continue;
    let list = [];
    try {
      list = Array.from(root.querySelectorAll(sel) || []);
    } catch {
      list = [];
    }
    for (const node of list) {
      if (isInsideExtensionBar(node)) continue;
      const tag = String(node.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        if (!isTbUsableTextInput(node)) continue;
      }
      return node;
    }
  }
  return null;
}

function extractTbPropLabel(wrapper) {
  if (!wrapper) return '';
  const labelNode = queryFirst(wrapper, [
    'label',
    '.sell-component-info-wrapper-label',
    '[class*="info-wrapper-label"]',
    '[class*="label"]',
  ]);
  const raw = String(labelNode?.textContent || wrapper.textContent || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return '';
  // 去掉星号、重要徽章及尾部计数/提示（如 "*型号7/42" -> "型号", "货号0/128" -> "货号"）
  const cleaned = raw
    .replace(/^[*\s]+/, '')
    .replace(/\d+\s*\/\s*\d+.*$/, '')
    .replace(/(重要|请选择|请输入|请选单位).*$/, '')
    .trim();
  return cleaned;
}

function findTbCatPropInput(doc, labelPatterns) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const patterns = (Array.isArray(labelPatterns) ? labelPatterns : [labelPatterns]).map((p) =>
    p instanceof RegExp ? p : new RegExp(`^${String(p)}$`, 'i'),
  );
  const wrappers = Array.from(
    doc.querySelectorAll('.sell-component-item-prop-item, [id^="sell-field-p-"]') || [],
  ).filter((w) => !isInsideExtensionBar(w));

  for (const wrapper of wrappers) {
    const label = extractTbPropLabel(wrapper);
    if (!label) continue;
    if (!patterns.some((re) => re.test(label))) continue;
    const inputs = Array.from(wrapper.querySelectorAll?.('input, textarea') || []).filter((inp) => {
      if (!isTbUsableTextInput(inp)) return false;
      const ph = String(inp.getAttribute?.('placeholder') || inp.placeholder || '').trim();
      if (/^(请选择|请选单位)/.test(ph)) return false;
      return true;
    });
    if (inputs.length > 0) return inputs[0];
  }
  return null;
}

function detectTbPrefilledBrand(doc, expectedBrand) {
  const expectedNorm = normalizeTbCompareText(expectedBrand);
  if (!expectedNorm) return null;
  const container = findTbQueryFirst(doc, TB_SELECTORS.publish.brandContainer);
  if (!container) return null;
  const text = String(container.textContent || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const textNorm = normalizeTbCompareText(text);
  if (!textNorm) return null;
  const expectedParts = String(expectedBrand)
    .split(/[/\\|、，,\s]+/)
    .map((p) => normalizeTbCompareText(p))
    .filter((p) => p.length >= 2);
  const matched =
    textNorm.includes(expectedNorm) ||
    expectedNorm.includes(textNorm) ||
    (expectedParts.length > 0 && expectedParts.every((p) => textNorm.includes(p)));
  if (!matched) return null;
  return { matched: true, actual: text };
}

function findTbCreateSpecButton(doc) {
  const container = findTbQueryFirst(doc, TB_SELECTORS.publish.skuContainer);
  if (!container) return null;
  return findClickableByText(container, [/创建规格/, /添加规格/, /新增规格/]);
}

function getTbSkuRowSpecName(row) {
  if (!row) return '';
  if (typeof row.querySelectorAll === 'function') {
    const textareas = Array.from(
      row.querySelectorAll('td.sell-sku-cell-skuUniqueTitle textarea, .sku-unique-title-textarea textarea') || [],
    );
    for (const ta of textareas) {
      const val = String(ta.value ?? ta.textContent ?? '').trim();
      if (val) return val;
    }
    const specCell = row.querySelector?.('td.sell-sku-cell-skuUniqueTitle');
    if (specCell) {
      const cellTxt = String(specCell.textContent || '').replace(/\s+/g, ' ').trim();
      if (cellTxt) return cellTxt;
    }
  }
  return String(row.textContent || '').replace(/\s+/g, ' ').trim();
}

function resolveTbSkuTableContext(doc) {
  const rows = queryAllFirst(doc, TB_SELECTORS.publish.skuRows).filter((r) => !isInsideExtensionBar(r));
  const headerMap = { price: -1, stock: -1, merchantCode: -1 };
  const container = findTbQueryFirst(doc, TB_SELECTORS.publish.skuContainer);
  if (container && typeof container.querySelectorAll === 'function') {
    const virtualHeaders = Array.from(container.querySelectorAll('.sell-sku-table-header-common-new') || []);
    const headerNodes =
      virtualHeaders.length > 0
        ? virtualHeaders
        : Array.from(container.querySelectorAll('thead th, tr:first-child th') || []);
    headerNodes.forEach((hNode, idx) => {
      const textNode = hNode.querySelector?.('p.sell-sku-cell-text-content, .sell-sku-cell-text') || hNode;
      const t = String(textNode.textContent || '').replace(/\s+/g, '').trim();
      if (headerMap.price < 0 && /价格|一口价|售价/.test(t)) headerMap.price = idx;
      else if (headerMap.stock < 0 && /数量|库存/.test(t)) headerMap.stock = idx;
      else if (headerMap.merchantCode < 0 && /商家编码|商品编码|SKU编码/.test(t) && !/条形码/.test(t)) {
        headerMap.merchantCode = idx;
      }
    });
  }
  return {
    container,
    rows,
    headerMap,
    createSpecBtn: findTbCreateSpecButton(doc),
  };
}

function findTbRowCellInput(row, selectors, colIndex) {
  const bySel = findTbQueryFirst(row, selectors);
  if (bySel) return bySel;
  if (colIndex >= 0 && typeof row?.querySelectorAll === 'function') {
    const cells = Array.from(row.querySelectorAll('td') || []);
    const cell = cells[colIndex];
    if (cell) {
      const inp = findTbQueryFirst(cell, ['input[type="text"]', 'input[type="number"]', 'input']);
      if (inp) return inp;
    }
  }
  return null;
}

function isTbButtonDisabled(btn) {
  if (!btn) return true;
  if (btn.disabled) return true;
  const disAttr = btn.getAttribute?.('disabled');
  if (disAttr !== null && disAttr !== undefined) return true;
  if (String(btn.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true') return true;
  if (/\bdisabled\b|next-btn-disabled/i.test(String(btn.className || ''))) return true;
  return false;
}

function findTbSkuDrawer(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return null;
  const drawer = doc.querySelector('.sku-decouple-drawer');
  if (!drawer || isInsideExtensionBar(drawer)) return null;
  if (drawer.hidden || drawer.style?.display === 'none' || drawer.style?.visibility === 'hidden') return null;
  return drawer;
}

function getTbDrawerSpecInputs(drawer) {
  if (!drawer || typeof drawer.querySelectorAll !== 'function') return [];
  const primary = Array.from(
    drawer.querySelectorAll('ul.sell-color-item-container input[placeholder*="输入规格"]') || [],
  ).filter(isTbUsableTextInput);
  if (primary.length > 0) return primary;
  return Array.from(drawer.querySelectorAll('input[placeholder*="输入规格"]') || []).filter(isTbUsableTextInput);
}

function findTbDrawerAddSpecBtn(drawer) {
  if (!drawer || typeof drawer.querySelector !== 'function') return null;
  return (
    drawer.querySelector('ul.sell-color-item-container button.add') ||
    drawer.querySelector('button.add') ||
    null
  );
}

function commitTbDrawerInputBlur(inp, drawer) {
  if (!inp) return;
  try {
    inp.blur?.();
  } catch {
    // ignore
  }
  try {
    const FocusEvt = globalThis.FocusEvent || globalThis.Event;
    inp.dispatchEvent?.(new FocusEvt('focusout', { bubbles: true }));
    inp.dispatchEvent?.(new FocusEvt('blur', { bubbles: true }));
  } catch {
    // ignore
  }
  // 千牛单层规格输入需失焦才会提交并解锁「+」新增按钮，点抽屉标题区确保触发 React onBlur
  const titleEl = drawer?.querySelector?.('.drawer-title, .next-drawer-header');
  if (titleEl && !isForbiddenSubmitElement(titleEl)) {
    try {
      safeClick(titleEl);
    } catch {
      // ignore
    }
  }
}

async function waitForTbCondition(checkFn, timeoutMs, intervalMs) {
  const first = checkFn();
  if (first) return first;
  const deadline = Date.now() + Math.max(10, timeoutMs);
  while (Date.now() < deadline) {
    await sleepMs(intervalMs);
    const val = checkFn();
    if (val) return val;
  }
  return checkFn();
}

/**
 * 千牛新版 SKU 面板（.sell-sku-table-wrapper-new）自动建规：
 * 点「+ 创建规格」→ 切「单层展示·自定义填写规格」→ 逐条写入规格名并失焦提交 → 点「确认创建」等待 SKU 表格渲染。
 */
async function ensureTbSpecsCreated(doc, pack) {
  const desiredSpecs = [];
  const seen = new Set();
  for (const sku of pack.skus || []) {
    const name = String(sku.skuName || '').trim();
    const norm = normalizeTbCompareText(name);
    if (!name || !norm || seen.has(norm)) continue;
    seen.add(norm);
    desiredSpecs.push(name);
  }
  if (desiredSpecs.length === 0) {
    return { applied: false, ok: true, addedSpecs: [] };
  }

  const initialCtx = resolveTbSkuTableContext(doc);
  if (initialCtx.rows.length > 0) {
    return { applied: false, ok: true, addedSpecs: [] };
  }

  const createBtn = initialCtx.createSpecBtn;
  if (!createBtn) {
    return { applied: false, ok: true, addedSpecs: [] };
  }

  const isBrowserEnv = typeof window !== 'undefined';
  const waitLong = isBrowserEnv ? 2200 : 120;
  const waitMid = isBrowserEnv ? 1200 : 80;
  const pollMs = isBrowserEnv ? 60 : 10;

  let drawer = findTbSkuDrawer(doc);
  if (!drawer) {
    safeClick(createBtn);
    drawer = await waitForTbCondition(() => findTbSkuDrawer(doc), waitLong, pollMs);
  }
  if (!drawer) {
    return {
      applied: true,
      ok: false,
      addedSpecs: [],
      reason: '点击「+ 创建规格」后未检测到千牛规格抽屉（.sku-decouple-drawer）',
    };
  }

  // 切换至「单层展示·自定义填写规格」模式（支持任意自定义规格名）
  const modeWrappers = Array.from(
    drawer.querySelectorAll?.('.select-mode label.next-radio-wrapper, label.next-radio-wrapper') || [],
  );
  const singleLayerLabel = modeWrappers.find((lbl) => /单层展示/.test(String(lbl.textContent || '')));
  if (singleLayerLabel) {
    const radioInput = singleLayerLabel.querySelector?.('input[type="radio"]');
    const alreadyChecked =
      /\bchecked\b/i.test(String(singleLayerLabel.className || '')) || Boolean(radioInput?.checked);
    if (!alreadyChecked) {
      safeClick(singleLayerLabel);
      if (radioInput && !radioInput.checked) {
        try {
          safeClick(radioInput);
        } catch {
          // ignore
        }
      }
      await waitForTbCondition(() => getTbDrawerSpecInputs(drawer).length > 0, waitMid, pollMs);
    }
  }

  const initialInputs = await waitForTbCondition(() => {
    const list = getTbDrawerSpecInputs(drawer);
    return list.length > 0 ? list : null;
  }, waitMid, pollMs);
  if (!initialInputs || initialInputs.length === 0) {
    return {
      applied: true,
      ok: false,
      addedSpecs: [],
      reason: '千牛规格抽屉未能切换至「单层展示」并显示「输入规格」输入框',
    };
  }

  const addedSpecs = [];
  for (const specName of desiredSpecs) {
    const targetNorm = normalizeTbCompareText(specName);
    let inputs = getTbDrawerSpecInputs(drawer);
    const already = inputs.find((inp) => normalizeTbCompareText(inp.value) === targetNorm);
    if (already) {
      addedSpecs.push(specName);
      continue;
    }

    let emptyInp = inputs.find((inp) => !String(inp.value || '').trim());
    if (!emptyInp) {
      // 确保上一个输入框已失焦解锁新增按钮
      const lastFilled = inputs[inputs.length - 1];
      if (lastFilled) commitTbDrawerInputBlur(lastFilled, drawer);

      const addBtn = await waitForTbCondition(() => {
        const b = findTbDrawerAddSpecBtn(drawer);
        return b && !isTbButtonDisabled(b) ? b : null;
      }, waitMid, pollMs);
      if (!addBtn) {
        return {
          applied: true,
          ok: false,
          addedSpecs,
          reason: `千牛规格抽屉新增按钮未解锁，无法继续添加规格「${specName}」`,
        };
      }
      safeClick(addBtn);
      emptyInp = await waitForTbCondition(
        () => getTbDrawerSpecInputs(drawer).find((inp) => !String(inp.value || '').trim()) || null,
        waitMid,
        pollMs,
      );
    }

    if (!emptyInp) {
      return {
        applied: true,
        ok: false,
        addedSpecs,
        reason: `千牛规格抽屉中未找到空闲的「输入规格」输入框（待填：${specName}）`,
      };
    }

    await setNativeInputValue(emptyInp, specName, { settleMs: isBrowserEnv ? 40 : 10 });
    commitTbDrawerInputBlur(emptyInp, drawer);
    await sleepMs(isBrowserEnv ? 140 : 10);

    const committed = getTbDrawerSpecInputs(drawer).some(
      (inp) => normalizeTbCompareText(inp.value) === targetNorm,
    );
    if (committed) {
      addedSpecs.push(specName);
    }
  }

  if (addedSpecs.length === 0) {
    return {
      applied: true,
      ok: false,
      addedSpecs: [],
      reason: '未能成功在千牛规格抽屉中录入任何规格项',
    };
  }

  const confirmBtn =
    findClickableByText(drawer, [/^确认创建$/, /确认创建/]) ||
    drawer.querySelector?.('button.next-btn-primary');
  if (!confirmBtn || isTbButtonDisabled(confirmBtn)) {
    return {
      applied: true,
      ok: false,
      addedSpecs,
      reason: '千牛规格抽屉中未找到可用的「确认创建」按钮',
    };
  }
  safeClick(confirmBtn);

  const renderedRows = await waitForTbCondition(() => {
    const ctx = resolveTbSkuTableContext(doc);
    return ctx.rows.length >= addedSpecs.length ? ctx.rows : null;
  }, waitLong, pollMs);

  return {
    applied: true,
    ok: Boolean(renderedRows && renderedRows.length > 0),
    addedSpecs,
    reason: renderedRows && renderedRows.length > 0 ? '' : '点击「确认创建」后未检测到 SKU 表格行渲染',
  };
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTbPaginationBtnDisabled(el) {
  if (!el) return true;
  if (el.disabled) return true;
  if (el.hidden || el.style?.display === 'none' || el.style?.visibility === 'hidden') return true;
  if (el.getAttribute?.('disabled') !== null && el.getAttribute?.('disabled') !== undefined) return true;
  if (String(el.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true') return true;
  if (/disabled|disable1|\bcurrent\b/i.test(String(el.className || ''))) return true;
  const p = el.parentElement;
  if (p && (/disabled|disable1/i.test(String(p.className || '')) || String(p.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true')) {
    return true;
  }
  return false;
}

function parseTbDataPicture(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

function extractTbMaterialPageItems(doc, pageNum = 1) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return [];
  if (isTbVideoSpace(doc)) {
    return extractTbVideoPageItems(doc, pageNum);
  }
  const cards = queryAllFirst(doc, TB_SELECTORS.material.uploadedItems).filter((c) => !isInsideExtensionBar(c));
  const items = [];
  const seen = new Set();
  for (const card of cards) {
    if (seen.has(card)) continue;
    seen.add(card);

    // 旺铺素材中心 .block-mid-lis 同时渲染文件夹卡片和图片卡片，必须严格过滤文件夹卡片
    const picDrag = card.querySelector?.('.dragging[data-pictureid], .dragging[data-picture], [data-pictureid], [data-picture]');
    const folderDrag = card.querySelector?.('.dragging[data-picturecategoryid], [data-picturecategoryid]');
    if (folderDrag && !picDrag) continue;

    const picMeta = parseTbDataPicture(picDrag?.getAttribute?.('data-picture') || card.getAttribute?.('data-picture') || '');
    const nameEl = card.querySelector?.('.mid-lis-name[title], .mid-lis-name .name, .mid-lis-name');
    const filename = String(
      picMeta?.name ||
        card.getAttribute?.('data-filename') ||
        nameEl?.getAttribute?.('title') ||
        nameEl?.textContent ||
        card.getAttribute?.('title') ||
        card.querySelector?.('[title]')?.getAttribute?.('title') ||
        card.querySelector?.('img')?.getAttribute?.('alt') ||
        card.textContent ||
        '',
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (!filename) continue;
    const stem = stripFileExt(filename).toLowerCase();
    const normKey = normalizeAssetNameKey(filename);
    if (!stem) continue;
    const remoteId = String(
      picMeta?.pictureId ||
        picDrag?.getAttribute?.('data-pictureid') ||
        card.getAttribute?.('data-remote-id') ||
        card.getAttribute?.('data-id') ||
        '',
    ).trim();
    const remoteUrl = String(
      picMeta?.fullUrl ||
        card.getAttribute?.('data-url') ||
        card.querySelector?.('img.lis-imgBox-img')?.getAttribute?.('src') ||
        card.querySelector?.('img')?.getAttribute?.('src') ||
        card.querySelector?.('video')?.getAttribute?.('src') ||
        '',
    ).trim();
    items.push({
      filename,
      stem,
      normKey,
      remoteId,
      remoteUrl,
      page: pageNum,
    });
  }
  return items;
}

function findTbNextPageBtn(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const selectors = [
    '.itemList-bottom .ui-pagnation a.next',
    '.ui-pagnation a.next',
    '.next-pagination-next',
    'button.next-next',
    'li.ant-pagination-next button',
    'li.ant-pagination-next a',
    'li.ant-pagination-next',
    '[aria-label="下一页"]',
    'button[title="下一页"]',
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
      if (isTbPaginationBtnDisabled(node)) continue;
      return node;
    }
  }
  const clickables = Array.from(doc.querySelectorAll('button, a, [role="button"], li') || []);
  for (const node of clickables) {
    if (isInsideExtensionBar(node) || isForbiddenSubmitElement(node) || isTbPaginationBtnDisabled(node)) continue;
    const text = String(node.textContent || '').replace(/\s+/g, '').trim();
    if (text === '下一页' || text === '>' || text === '›') return node;
  }
  return null;
}

function findTbPrevPageBtn(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const selectors = [
    '.itemList-bottom .ui-pagnation a.prev',
    '.ui-pagnation a.prev',
    '.next-pagination-prev',
    'button.next-prev',
    'li.ant-pagination-prev button',
    'li.ant-pagination-prev',
    '[aria-label="上一页"]',
  ];
  for (const sel of selectors) {
    let nodes = [];
    try {
      nodes = Array.from(doc.querySelectorAll(sel) || []);
    } catch {
      nodes = [];
    }
    for (const node of nodes) {
      if (isInsideExtensionBar(node) || isForbiddenSubmitElement(node) || isTbPaginationBtnDisabled(node)) continue;
      return node;
    }
  }
  return null;
}

function findTbFirstPageBtn(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const uiNums = Array.from(doc.querySelectorAll('.ui-pagnation .pagnation-cols a.num') || []);
  for (const num of uiNums) {
    if (isInsideExtensionBar(num) || isForbiddenSubmitElement(num) || isTbPaginationBtnDisabled(num)) continue;
    if (String(num.textContent || '').replace(/\s+/g, '').trim() === '1') return num;
  }
  const selectors = ['li.ant-pagination-item-1 button', 'li.ant-pagination-item-1', '[data-page="1"]'];
  for (const sel of selectors) {
    let nodes = [];
    try {
      nodes = Array.from(doc.querySelectorAll(sel) || []);
    } catch {
      nodes = [];
    }
    for (const node of nodes) {
      if (isInsideExtensionBar(node) || isForbiddenSubmitElement(node) || isTbPaginationBtnDisabled(node)) continue;
      return node;
    }
  }
  const pagers = Array.from(doc.querySelectorAll('[class*="pagination"], [class*="pagnation"], [class*="pager"]') || []).filter(
    (p) => !isInsideExtensionBar(p),
  );
  for (const pager of pagers) {
    const btns = Array.from(pager.querySelectorAll?.('button, a, li') || []);
    for (const btn of btns) {
      if (isInsideExtensionBar(btn) || isForbiddenSubmitElement(btn) || isTbPaginationBtnDisabled(btn)) continue;
      if (String(btn.textContent || '').replace(/\s+/g, '').trim() === '1') return btn;
    }
  }
  return null;
}

function readTbCurrentFolderFromDom(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') {
    return { currentFolder: '', folderPath: '' };
  }
  // 1. 千牛视频空间（qn.taobao.com/home.htm/sucai-video/*）：严格优先且 fail-closed，避免 SPA 保活残留的 .con-header-bread 干扰
  if (isTbVideoSpace(doc)) {
    return readTbVideoSpaceFolder(doc);
  }

  // 2. 旺铺素材中心真实面包屑 (.con-header-bread .next-breadcrumb-text)
  const breadNodes = Array.from(
    doc.querySelectorAll('.con-header-bread .next-breadcrumb-text, .con-header-bread .next-breadcrumb-item') || [],
  ).filter((n) => !isInsideExtensionBar(n));
  if (breadNodes.length > 0) {
    const activated = doc.querySelector?.('.con-header-bread .next-breadcrumb-text.activated');
    const textNodes = Array.from(doc.querySelectorAll('.con-header-bread .next-breadcrumb-text') || []).filter(
      (n) => !isInsideExtensionBar(n),
    );
    const segments = (textNodes.length > 0 ? textNodes : breadNodes)
      .map((n) => normalizeFolderName(n.getAttribute?.('title') || n.textContent || ''))
      .filter(Boolean);
    const leaf = normalizeFolderName(
      activated?.getAttribute?.('title') || activated?.textContent || segments[segments.length - 1] || '',
    );
    const path = normalizeFolderPath(segments.join(' > ')) || leaf;
    if (leaf) {
      return { currentFolder: leaf, folderPath: path };
    }
  }

  // 3. 兜底左侧 zTree 选中节点 (#leftTree a.curSelectedNode)
  const treeSelected = doc.querySelector?.('#leftTree a.curSelectedNode');
  if (treeSelected && !isInsideExtensionBar(treeSelected)) {
    const leaf = normalizeFolderName(treeSelected.getAttribute?.('title') || treeSelected.textContent || '');
    if (leaf) {
      return { currentFolder: leaf, folderPath: leaf };
    }
  }

  // 3. 兼容旧/单测选择器
  const folderEl = queryFirst(doc, TB_SELECTORS.material.currentFolder);
  const currentFolder = normalizeFolderName(
    folderEl?.getAttribute?.('title') || folderEl?.textContent || folderEl?.value || '',
  );
  return { currentFolder, folderPath: normalizeFolderPath(currentFolder) || currentFolder };
}

function findTbToolbarButton(doc, textPattern) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const items = Array.from(doc.querySelectorAll('.itemList-head-btn-item') || []).filter(
    (n) => !isInsideExtensionBar(n) && !isForbiddenSubmitElement(n),
  );
  const re = textPattern instanceof RegExp ? textPattern : new RegExp(String(textPattern));
  for (const item of items) {
    const txt = String(item.textContent || '').replace(/\s+/g, '').trim();
    if (re.test(txt)) return item;
  }
  return null;
}

function isTbValidUploadFileInput(el) {
  if (!el || isInsideExtensionBar(el)) return false;
  if (el.disabled) return false;
  // 跳过旺铺页面默认隐藏的无属性 .aa input[type="file"] 以及目录上传控件
  if (el.closest?.('.aa')) return false;
  if (el.hasAttribute?.('webkitdirectory') || el.webkitdirectory) return false;
  return true;
}

function findTbUploadFileInput(doc, { preferDialog = true } = {}) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const dialogSelectors = [
    '.up-pic-dialog #drop-zoom input[type="file"][multiple]',
    '.up-pic-dialog #drop-zoom input[type="file"]',
    '#drop-zoom input[type="file"][multiple]',
    '#drop-zoom input[type="file"]',
    '.up-pic-dialog input[type="file"]',
  ];
  const fallbackSelectors = [
    '[data-testid="material-file-input"]',
    'input[type="file"][accept*="image"]',
    'input[type="file"][accept*="video"]',
    'input[type="file"]',
  ];
  const list = preferDialog ? [...dialogSelectors, ...fallbackSelectors] : fallbackSelectors;
  for (const sel of list) {
    let nodes = [];
    try {
      nodes = Array.from(doc.querySelectorAll(sel) || []);
    } catch {
      nodes = [];
    }
    for (const node of nodes) {
      if (isTbValidUploadFileInput(node)) return node;
    }
  }
  return null;
}

function defaultSendTbPickerRequest(payload) {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
      resolve({ ok: false, error: 'chrome_runtime_unavailable' });
      return;
    }
    try {
      chrome.runtime.sendMessage({ type: MSG.TB_PICKER_SELECT, ...payload }, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        // SW 包装为 { ok: true, data: <iframeResult> } 或直接返回结果
        if (resp?.ok && resp.data && typeof resp.data === 'object') {
          resolve(resp.data);
          return;
        }
        resolve(resp || { ok: false, error: 'empty_picker_bridge_response' });
      });
    } catch (err) {
      resolve({ ok: false, error: String(err?.message || err) });
    }
  });
}

function closeTbOverlayModal(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return;
  const backdrop = doc.querySelector('.next-overlay-wrapper.v2.opened .next-overlay-backdrop, .next-overlay-wrapper.opened .next-overlay-backdrop');
  if (backdrop && !isForbiddenSubmitElement(backdrop)) {
    try {
      safeClick(backdrop);
      return;
    } catch {
      // ignore
    }
  }
  const closeBtn = doc.querySelector('.next-overlay-wrapper.opened a.next-dialog-close, .next-overlay-wrapper.opened .next-dialog-close');
  if (closeBtn && !isForbiddenSubmitElement(closeBtn)) {
    try {
      safeClick(closeBtn);
    } catch {
      // ignore
    }
  }
}

export class TbAdapter extends BasePlatformAdapter {
  constructor({ sendPickerRequest = null } = {}) {
    super('tb');
    this.selectors = TB_SELECTORS;
    this._sendPickerRequest = typeof sendPickerRequest === 'function' ? sendPickerRequest : defaultSendTbPickerRequest;
  }

  matchesUrl(url) {
    return /(?:sucai\.wangpu\.taobao\.com|qn\.taobao\.com|item\.upload\.taobao\.com)/i.test(String(url || ''));
  }

  detectContext(doc, url = '') {
    const href = String(url || doc?.location?.href || '');
    const params = parseUrlParams(href);

    const videoSpace = isTbVideoSpace(doc, href);
    let pageType = 'unknown';
    if (/(?:sucai\.wangpu\.taobao\.com|qn\.taobao\.com\/home\.htm\/(?:material|sucai-video))/i.test(href)) {
      pageType = 'material';
    } else if (/item\.(?:upload|publish)\.taobao\.com/i.test(href)) {
      pageType = 'publish';
    }

    // 仅读取页面真实 DOM/平台参数店铺信息（屏蔽插件悬浮条，不将扩展导航 URL 的 shopId 误判为页面实测店铺）
    const detectedShopName = findPageShopName(doc, TB_SELECTORS.context.shopName, readTbShopNameText);
    const urlSellerId = String(params.get('sellerId') || params.get('seller_id') || '').trim();
    const domShopId = findPageShopIdAttr(
      doc,
      TB_SELECTORS.context.shopIdAttr,
      ['data-shop-id', 'data-seller-id', 'data-user-id'],
    );
    const platformShopId = (!isPlaceholderShopId(urlSellerId) ? urlSellerId : '') || domShopId;
    const shopDetected = Boolean(detectedShopName || platformShopId);
    const shopName = detectedShopName || '淘宝/千牛当前店铺';
    const shopId = platformShopId || detectedShopName || 'tb_current_shop';

    const itemIdNode = queryFirst(doc, TB_SELECTORS.context.itemIdNode);
    const draftIdNode = queryFirst(doc, TB_SELECTORS.context.draftIdNode);
    const goodsId =
      params.get('itemId') ||
      params.get('item_id') ||
      itemIdNode?.getAttribute?.('data-item-id') ||
      itemIdNode?.value ||
      '';
    const draftId =
      params.get('dbDraftId') ||
      params.get('draftId') ||
      draftIdNode?.getAttribute?.('data-draft-id') ||
      draftIdNode?.value ||
      '';

    let listingState = LISTING_STATE.UNKNOWN;
    let lockReason = '';

    const urlStatus = [params.get('saleStatus'), params.get('status'), params.get('itemStatus')]
      .filter(Boolean)
      .join(' ');
    if (ONSALE_RE.test(urlStatus)) {
      listingState = LISTING_STATE.ONSALE;
      lockReason = '检测到当前为淘宝/千牛出售中宝贝，已锁定只读防止误改';
    } else if (REVIEW_RE.test(urlStatus)) {
      listingState = LISTING_STATE.UNDER_REVIEW;
      lockReason = '检测到当前为淘宝/千牛审核中宝贝，已锁定只读防止误改';
    }

    if (listingState === LISTING_STATE.UNKNOWN) {
      const badges = queryAllFirst(doc, TB_SELECTORS.context.statusBadges);
      const badgeText = badges.map((n) => String(n.textContent || '')).join(' ');
      if (ONSALE_RE.test(badgeText)) {
        listingState = LISTING_STATE.ONSALE;
        lockReason = '检测到当前为淘宝/千牛出售中宝贝，已锁定只读防止误改';
      } else if (REVIEW_RE.test(badgeText)) {
        listingState = LISTING_STATE.UNDER_REVIEW;
        lockReason = '检测到当前为淘宝/千牛审核中宝贝，已锁定只读防止误改';
      } else if (DRAFT_RE.test(badgeText) || draftId) {
        listingState = LISTING_STATE.DRAFT;
      } else if (pageType === 'publish' && !goodsId) {
        listingState = LISTING_STATE.NEW;
      }
    }

    const readOnlyLocked =
      listingState === LISTING_STATE.ONSALE || listingState === LISTING_STATE.UNDER_REVIEW;

    return {
      platform: this.platform,
      pageType,
      mediaScope: videoSpace ? 'video' : (pageType === 'material' ? 'image' : 'all'),
      shopId: String(shopId),
      shopName,
      platformShopId,
      shopDetected,
      isPlaceholderShop: !shopDetected,
      listingState,
      goodsId: String(goodsId),
      draftId: String(draftId),
      readOnlyLocked,
      lockReason,
    };
  }

  checkMaterialFolder(doc, expectedFolder = '', { allowAnySubfolder = false } = {}) {
    const videoSpace = isTbVideoSpace(doc);
    const { currentFolder, folderPath, isTrash } = readTbCurrentFolderFromDom(doc);
    const targetFolder = videoSpace ? extractTbLeafFolder(expectedFolder) : normalizeFolderName(expectedFolder);

    if (isTrash || currentFolder === '回收站' || isRootOrDefaultFolder(currentFolder)) {
      const rootLabel = videoSpace ? '视频空间根目录' : '图片空间根目录';
      return {
        ok: false,
        isRoot: true,
        currentFolder: currentFolder || rootLabel,
        folderPath: currentFolder || rootLabel,
        expectedFolder: targetFolder,
        reason: videoSpace
          ? '当前处于千牛视频空间默认根目录（全部/未分组）或回收站，严禁直接上传，请先进入商品专属文件夹'
          : '当前处于千牛图片空间默认根目录，严禁直接上传，请先进入商品专属文件夹',
      };
    }

    if (targetFolder && currentFolder !== targetFolder) {
      if (allowAnySubfolder) {
        return {
          ok: true,
          isRoot: false,
          customFolder: true,
          currentFolder,
          folderPath: folderPath || currentFolder,
          expectedFolder: targetFolder,
          reason: '',
        };
      }
      return {
        ok: false,
        isRoot: false,
        currentFolder,
        folderPath: folderPath || currentFolder,
        expectedFolder: targetFolder,
        reason: `当前目录「${currentFolder}」与商品专属文件夹「${targetFolder}」不一致`,
      };
    }

    return {
      ok: true,
      isRoot: false,
      currentFolder,
      folderPath: folderPath || currentFolder,
      expectedFolder: targetFolder || currentFolder,
      reason: '',
    };
  }

  isMaterialFolderEmpty(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return false;
    const kongBox = doc.querySelector?.('.itemListBox-kong, .itemListBox-kong-dec, [class*="VideoList_empty__"]');
    let hasEmptyHint = Boolean(
      kongBox &&
        !isInsideExtensionBar(kongBox) &&
        kongBox.style?.display !== 'none' &&
        kongBox.style?.visibility !== 'hidden',
    );
    if (!hasEmptyHint) {
      const nodes = Array.from(doc.querySelectorAll('div, p, span, td') || []);
      hasEmptyHint = nodes.some((el) => {
        if (isInsideExtensionBar(el)) return false;
        if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return false;
        const txt = String(el.textContent || '').replace(/\s+/g, '').trim();
        return txt.length > 0 && txt.length <= 48 && TB_EMPTY_HINT_RE.test(txt);
      });
    }
    if (!hasEmptyHint) return false;
    if (extractTbMaterialPageItems(doc, 1).length > 0) return false;
    const hasNamed = Array.from(doc.querySelectorAll('[data-filename], [data-pictureid]') || []).some(
      (n) => !isInsideExtensionBar(n),
    );
    return !hasNamed;
  }

  findExistingMaterial(doc, fileSpec, { expectedFolder = '', allowAnySubfolder = true } = {}) {
    const folderCheck = this.checkMaterialFolder(doc, expectedFolder, { allowAnySubfolder });
    if (!folderCheck.ok || folderCheck.isRoot) return null;
    const targetStem = stripFileExt(fileSpec?.filename || '').toLowerCase();
    const targetNorm = normalizeAssetNameKey(fileSpec?.filename || '');
    const targetCompact = compactAssetNameKey(fileSpec?.filename || '');
    if (!targetStem) return null;
    const items = extractTbMaterialPageItems(doc, 1);
    const hit = items.find(
      (it) =>
        it.stem === targetStem ||
        (targetNorm && it.normKey === targetNorm) ||
        (targetCompact && targetCompact.length >= 3 && compactAssetNameKey(it.filename) === targetCompact),
    );
    if (!hit) return null;
    return {
      ok: true,
      folderName: folderCheck.currentFolder,
      remoteId: hit.remoteId || hit.filename || `tb_local_${String(fileSpec?.sha256 || '').slice(0, 12)}`,
      remoteName: hit.filename || fileSpec?.filename || 'asset.jpg',
      remoteUrl: hit.remoteUrl || '',
      sha256: fileSpec?.sha256 || '',
      role: fileSpec?.role || 'main',
    };
  }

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
        reason: folderCheck.reason || '当前处于千牛默认根目录或未识别到子目录',
      };
    }

    const folderPath = folderCheck.folderPath || folderCheck.currentFolder || '';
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

    const effectiveMaxPages = Math.max(1, Number(maxPages) || 20);
    const isBrowserEnv = typeof window !== 'undefined';
    const effectiveTimeoutMs = isBrowserEnv ? Math.max(200, Number(pageTimeoutMs) || 2000) : Math.min(250, Number(pageTimeoutMs) || 250);
    const effectivePollMs = isBrowserEnv ? Math.max(30, Number(pollIntervalMs) || 80) : Math.min(15, Number(pollIntervalMs) || 15);
    const sigOf = (list) => list.map((it) => `${it.normKey || it.stem}#${it.remoteId || ''}`).join('|');

    const allItems = [];
    const seenKeys = new Set();
    const appendItems = (list) => {
      for (const it of list) {
        const key = it.remoteId ? `id:${it.remoteId}` : `name:${it.normKey || it.stem}:${it.filename}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        allItems.push(it);
      }
    };

    const waitChange = async (prevSig, nextPageNum) => {
      let cur = extractTbMaterialPageItems(doc, nextPageNum);
      let sig = sigOf(cur);
      if (sig && sig !== prevSig) return { changed: true, items: cur, sig };
      const deadline = Date.now() + effectiveTimeoutMs;
      while (Date.now() < deadline) {
        if (shouldStop?.()) return { changed: false, stopped: true, items: cur, sig };
        await sleepMs(effectivePollMs);
        cur = extractTbMaterialPageItems(doc, nextPageNum);
        sig = sigOf(cur);
        if (sig && sig !== prevSig) return { changed: true, items: cur, sig };
      }
      return { changed: false, items: cur, sig };
    };

    const page1 = extractTbMaterialPageItems(doc, 1);
    appendItems(page1);
    let pagesScanned = 1;
    let truncated = false;
    let stopped = false;
    let paginationStalled = false;
    let didPaginate = false;
    let prevSig = sigOf(page1);
    onPage?.({ page: 1, pageItems: page1, totalItems: allItems.length, folderPath });

    while (true) {
      if (shouldStop?.()) {
        stopped = true;
        break;
      }
      const nextBtn = findTbNextPageBtn(doc);
      if (!nextBtn) break;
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
      const waitRes = await waitChange(prevSig, pagesScanned + 1);
      if (waitRes.stopped) {
        stopped = true;
        break;
      }
      if (!waitRes.changed) {
        paginationStalled = true;
        break;
      }
      pagesScanned += 1;
      appendItems(waitRes.items);
      prevSig = waitRes.sig;
      onPage?.({ page: pagesScanned, pageItems: waitRes.items, totalItems: allItems.length, folderPath });
    }

    if (didPaginate && pagesScanned > 1 && !stopped) {
      const curSig = sigOf(extractTbMaterialPageItems(doc, pagesScanned));
      const firstBtn = findTbFirstPageBtn(doc);
      if (firstBtn) {
        try {
          safeClick(firstBtn);
          await waitChange(curSig, 1);
        } catch {
          // ignore
        }
      } else {
        let backSig = curSig;
        for (let i = 0; i < pagesScanned - 1; i += 1) {
          const prevBtn = findTbPrevPageBtn(doc);
          if (!prevBtn) break;
          try {
            safeClick(prevBtn);
          } catch {
            break;
          }
          const backRes = await waitChange(backSig, Math.max(1, pagesScanned - 1 - i));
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

  async ensureMaterialFolder(doc, expectedFolder, gate, shopKey = 'tb') {
    const videoSpace = isTbVideoSpace(doc);
    const target = videoSpace ? extractTbLeafFolder(expectedFolder) : normalizeFolderName(expectedFolder);
    if (target === '回收站' || isRootOrDefaultFolder(target)) {
      return { ok: false, blocked: true, reason: '目标文件夹名不得为默认根目录' };
    }

    const pre = this.checkMaterialFolder(doc, target);
    if (pre.ok) return { ok: true, created: false, folder: target, currentFolder: pre.currentFolder };

    const isBrowserEnv = typeof window !== 'undefined';
    const waitMs = isBrowserEnv ? 1600 : 80;
    const pollMs = isBrowserEnv ? 60 : 10;

    return gate.runApiTrigger(shopKey, async () => {
      if (videoSpace) {
        const existingOpt = findTbVideoFolderItems(doc).find((li) => readTbVideoFolderOptionName(li) === target);
        if (existingOpt) {
          safeClick(existingOpt);
          await waitForTbCondition(() => this.checkMaterialFolder(doc, target).ok, waitMs, pollMs);
          const post = this.checkMaterialFolder(doc, target);
          return { ok: post.ok, created: false, folder: target, currentFolder: post.currentFolder, reason: post.reason };
        }

        if (target.length > TB_VIDEO_FOLDER_MAX_LEN) {
          return {
            ok: false,
            reason: `千牛视频空间文件夹名称最多 ${TB_VIDEO_FOLDER_MAX_LEN} 个字符（当前 ${target.length} 个），请缩短后重试`,
          };
        }

        const createBtn = findTbVideoToolbarButton(doc, /^新建文件夹$/);
        if (!createBtn) return { ok: false, reason: '未找到千牛视频空间「新建文件夹」按钮' };
        safeClick(createBtn);

        const dlg = await waitForTbCondition(() => findTbVideoCreateFolderDialog(doc), waitMs, pollMs);
        if (!dlg) return { ok: false, reason: '点击「新建文件夹」后未检测到千牛视频空间建夹弹窗' };
        const nameInput = await waitForTbCondition(
          () =>
            findTbQueryFirst(dlg, [
              'input[placeholder*="请输入文件名称"]',
              'input[placeholder*="文件名称"]',
              'input[type="text"]',
              'input',
            ]),
          waitMs,
          pollMs,
        );
        if (!nameInput) return { ok: false, reason: '未找到千牛视频空间文件夹名称输入框' };
        await setNativeInputValue(nameInput, target, { settleMs: 25 });

        const confirmBtn =
          findClickableByText(dlg, [/^确定$/, /^确认$/]) ||
          dlg.querySelector?.('button.next-btn-primary');
        if (!confirmBtn) return { ok: false, reason: '未找到千牛视频空间建夹确认按钮' };
        safeClick(confirmBtn);

        // 千牛视频空间新建分组后不会自动切换选中，需等待新分组出现在左侧菜单并点击进入
        const createdOpt = await waitForTbCondition(
          () => findTbVideoFolderItems(doc).find((li) => readTbVideoFolderOptionName(li) === target) || null,
          waitMs,
          pollMs,
        );
        if (createdOpt && !this.checkMaterialFolder(doc, target).ok) {
          safeClick(createdOpt);
          await waitForTbCondition(() => this.checkMaterialFolder(doc, target).ok, waitMs, pollMs);
        }
        const post = this.checkMaterialFolder(doc, target);
        return {
          ok: post.ok,
          created: Boolean(createdOpt),
          folder: target,
          currentFolder: post.currentFolder,
          reason: post.reason,
        };
      }

      const folderNodes = queryAllFirst(doc, TB_SELECTORS.material.folderItems).filter((n) => !isInsideExtensionBar(n));
      const existing = folderNodes.find((n) => {
        const cardNameEl = n.closest?.('.block-mid-lis')?.querySelector?.('.mid-lis-name[title], .mid-lis-name .name');
        const label =
          n.getAttribute?.('title') ||
          n.getAttribute?.('data-folder-name') ||
          cardNameEl?.getAttribute?.('title') ||
          cardNameEl?.textContent ||
          n.textContent ||
          '';
        return normalizeFolderName(label) === target;
      });
      if (existing) {
        safeClick(existing);
        await waitForTbCondition(() => this.checkMaterialFolder(doc, target).ok, waitMs, pollMs);
        const post = this.checkMaterialFolder(doc, target);
        return { ok: post.ok, created: false, folder: target, currentFolder: post.currentFolder, reason: post.reason };
      }

      const createBtn =
        queryFirst(doc, TB_SELECTORS.material.createFolderBtn) ||
        findTbToolbarButton(doc, /^新建文件夹$/) ||
        findClickableByText(doc, [/新建文件夹/, /创建文件夹/, /新建分类/]);
      if (!createBtn) return { ok: false, reason: '未找到千牛图片空间新建文件夹按钮' };
      safeClick(createBtn);

      const nameInput = await waitForTbCondition(
        () => findTbQueryFirst(doc, TB_SELECTORS.material.folderNameInput),
        waitMs,
        pollMs,
      );
      if (!nameInput) return { ok: false, reason: '未找到千牛文件夹名称输入框' };
      await setNativeInputValue(nameInput, target, { settleMs: 25 });

      const dialogRoot = doc.querySelector?.('.fileCreat-dialog') || doc;
      const confirmBtn =
        queryFirst(dialogRoot, TB_SELECTORS.material.confirmFolderBtn) ||
        findClickableByText(dialogRoot, [/^确定$/, /^确认$/]);
      if (!confirmBtn) return { ok: false, reason: '未找到千牛建夹确认按钮' };
      safeClick(confirmBtn);

      await waitForTbCondition(() => this.checkMaterialFolder(doc, target).ok, waitMs, pollMs);
      const post = this.checkMaterialFolder(doc, target);
      return { ok: post.ok, created: true, folder: target, currentFolder: post.currentFolder, reason: post.reason };
    });
  }

  async uploadMaterialBatch(
    doc,
    fileSpecs,
    gate,
    shopKey = 'tb',
    { expectedFolder = '', allowAnySubfolder = true, shouldStop = null, onPhase = null } = {},
  ) {
    const specs = Array.isArray(fileSpecs) ? fileSpecs.filter(Boolean) : [];
    if (specs.length === 0) {
      return { ok: true, processedCount: 0, items: [] };
    }

    const folderCheck = this.checkMaterialFolder(
      doc,
      expectedFolder || specs[0]?.expectedFolder || '',
      { allowAnySubfolder },
    );
    if (!folderCheck.ok || folderCheck.isRoot) {
      return {
        ok: false,
        blocked: true,
        processedCount: 0,
        items: [],
        reason: folderCheck.reason || '未在商品专属文件夹内，禁止上传',
      };
    }

    const isBrowserEnv = typeof window !== 'undefined';
    const waitMs = isBrowserEnv ? 2200 : 80;
    const pollMs = isBrowserEnv ? 80 : 10;

    return gate.runApiTrigger(shopKey, async () => {
      if (shouldStop?.()) {
        return { ok: false, stopped: true, processedCount: 0, items: [], reason: '已手动停止上传' };
      }

      if (isTbVideoSpace(doc)) {
        return uploadTbVideoSpaceBatch(doc, specs, folderCheck, { shouldStop, onPhase });
      }

      // 淘宝/千牛图片空间仅支持图片，拦截视频防止注入 .up-pic-dialog 伪成功并覆写视频映射
      const videoSpec = specs.find((spec) => isVideoAssetItem(spec));
      if (videoSpec) {
        return {
          ok: false,
          blocked: true,
          processedCount: 0,
          items: [],
          reason: `千牛图片空间不支持上传视频，已拦截：${videoSpec.filename || 'unknown'}（请前往千牛视频空间上传）`,
        };
      }

      // 若页面有旺铺「上传」工具栏按钮且尚未打开 .up-pic-dialog，则先点击打开上传弹窗
      let upDialog = doc.querySelector?.('.up-pic-dialog, .up-dialog');
      let fileInput = findTbUploadFileInput(doc, { preferDialog: true });
      const toolbarUploadBtn = findTbToolbarButton(doc, /^上传$/);
      if (!upDialog && toolbarUploadBtn && !doc.querySelector?.('[data-testid="material-file-input"]')) {
        safeClick(toolbarUploadBtn);
        upDialog = await waitForTbCondition(
          () => doc.querySelector?.('.up-pic-dialog, .up-dialog'),
          waitMs,
          pollMs,
        );
        fileInput = await waitForTbCondition(
          () => findTbUploadFileInput(doc, { preferDialog: true }),
          waitMs,
          pollMs,
        );
      }

      // 若上传弹窗内显式显示目标目录下拉且仍停在默认根目录（如「全部图片」），严禁上传至根目录
      if (upDialog) {
        const dialogDirEl = upDialog.querySelector?.('.opt-bar .next-select-inner');
        const dialogDir = normalizeFolderName(dialogDirEl?.textContent || '');
        if (dialogDir && isRootOrDefaultFolder(dialogDir)) {
          return {
            ok: false,
            blocked: true,
            processedCount: 0,
            items: [],
            reason: `千牛上传弹窗目标目录仍为「${dialogDir}」（默认根目录），已拦截防止污染根目录，请先在弹窗目录选择商品文件夹`,
          };
        }
      }

      if (!fileInput) {
        return { ok: false, processedCount: 0, items: [], reason: '未找到千牛素材空间上传控件 (#drop-zoom input[type="file"])' };
      }

      const supportsMultiple = Boolean(fileInput.multiple || fileInput.getAttribute?.('multiple') !== null);
      const batchToInject = supportsMultiple ? specs : specs.slice(0, 1);

      // 异步等待上传弹窗与控件后、真正注入文件前再次检查风控熔断/急停
      if (shouldStop?.()) {
        return { ok: false, stopped: true, processedCount: 0, items: [], reason: '已手动停止上传' };
      }

      onPhase?.('uploading');
      const injectRes = injectFilesToInput(fileInput, batchToInject);
      if (!injectRes.ok) {
        return { ok: false, processedCount: 0, items: [], reason: injectRes.reason || '文件注入失败' };
      }

      // 旺铺上传弹窗注入后等待进度条完成并点击「确定」(.drop-confirm)；超时未就绪必须判失败，绝不伪造成功映射
      if (upDialog) {
        await sleepMs(isBrowserEnv ? 350 : 15);
        const confirmBtn = await waitForTbCondition(() => {
          const btn = upDialog.querySelector?.('button.drop-confirm') || findClickableByText(upDialog, [/^确定$/]);
          return btn && !isTbButtonDisabled(btn) ? btn : null;
        }, isBrowserEnv ? 12000 : 120, pollMs);
        if (!confirmBtn || isTbButtonDisabled(confirmBtn)) {
          return {
            ok: false,
            processedCount: 0,
            items: [],
            reason: '千牛图片上传弹窗「确定」按钮超时未就绪，请检查文件格式、体积或网络后重试',
          };
        }
        safeClick(confirmBtn);
        await sleepMs(isBrowserEnv ? 350 : 15);
      }

      const pageItems = extractTbMaterialPageItems(doc, 1);
      const results = mapUploadedTbBatchResults(
        batchToInject,
        pageItems,
        folderCheck.folderPath || folderCheck.currentFolder,
      );

      return {
        ok: true,
        processedCount: results.length,
        items: results,
      };
    });
  }

  async uploadMaterialFile(doc, fileSpec, gate, shopKey = 'tb') {
    const batchRes = await this.uploadMaterialBatch(doc, [fileSpec], gate, shopKey, {
      expectedFolder: fileSpec?.expectedFolder || '',
      allowAnySubfolder: Boolean(fileSpec?.allowAnySubfolder),
    });
    if (!batchRes.ok) {
      return {
        ok: false,
        blocked: Boolean(batchRes.blocked),
        reason: batchRes.reason || 'upload_failed',
      };
    }
    return batchRes.items[0];
  }

  async fillBasic(doc, rawPack, gate, shopKey = 'tb') {
    const guard = this._guardWritable(doc);
    if (guard.locked) return guard.result;

    const pack = normalizePack(rawPack);
    return gate.runLocalDom(async () => {
      const steps = [];
      const fillField = async (field, label, input, value) => {
        if (!value) return;
        if (!input) {
          steps.push({ field, label, ok: false, skipped: true, needsHuman: true, expected: value, actual: '', reason: `未找到「${label}」输入框` });
          return;
        }
        const res = await setNativeInputValue(input, value, { settleMs: 25 });
        steps.push({ field, label, ...res, skipped: false });
      };

      const titleEl = findTbQueryFirst(doc, TB_SELECTORS.publish.titleInput);
      await fillField('title', '宝贝标题', titleEl, pack.title);

      if (pack.brand) {
        const prefilledBrand = detectTbPrefilledBrand(doc, pack.brand);
        if (prefilledBrand?.matched) {
          steps.push({
            field: 'brand',
            label: '品牌',
            ok: true,
            skipped: false,
            expected: pack.brand,
            actual: prefilledBrand.actual,
            reason: '千牛品牌已预选匹配',
          });
        } else {
          const brandEl = findTbQueryFirst(doc, TB_SELECTORS.publish.brandInput);
          await fillField('brand', '品牌', brandEl, pack.brand);
        }
      }

      if (pack.model) {
        const modelEl =
          findTbQueryFirst(doc, TB_SELECTORS.publish.modelInput) ||
          findTbCatPropInput(doc, [/^型号$/]);
        await fillField('model', '型号', modelEl, pack.model);
      }

      const formattedItemNum = formatItemNumberCode(pack.itemNum || pack.model);
      if (formattedItemNum) {
        const itemNumEl =
          findTbQueryFirst(doc, TB_SELECTORS.publish.itemNumInput) ||
          findTbCatPropInput(doc, [/^货号$/]);
        const outerIdEl = findTbQueryFirst(doc, TB_SELECTORS.publish.outerIdInput);
        if (itemNumEl) {
          await fillField('itemNum', '货号', itemNumEl, formattedItemNum);
          if (outerIdEl && outerIdEl !== itemNumEl) {
            await fillField('outerId', '商家编码', outerIdEl, formattedItemNum);
          }
        } else if (outerIdEl) {
          await fillField('itemNum', '货号/商家编码', outerIdEl, formattedItemNum);
        } else {
          await fillField('itemNum', '货号/商家编码', null, formattedItemNum);
        }
      }

      return { ok: steps.length > 0 && steps.every((s) => s.ok), tier: 'LOCAL_DOM', platform: this.platform, steps };
    }, shopKey);
  }

  async fillSkus(doc, rawPack, gate, shopKey = 'tb') {
    const guard = this._guardWritable(doc);
    if (guard.locked) return guard.result;

    const pack = normalizePack(rawPack);
    return gate.runLocalDom(async () => {
      // 第一步：若千牛新版 SKU 面板尚未展开表格且存在「+ 创建规格」，先自动在抽屉（单层展示）创建规格
      const specSetup = await ensureTbSpecsCreated(doc, pack);
      const addedSpecs = Array.isArray(specSetup.addedSpecs) ? specSetup.addedSpecs : [];
      if (specSetup.applied && !specSetup.ok) {
        return {
          ok: false,
          tier: 'LOCAL_DOM',
          platform: this.platform,
          addedSpecs,
          filledRows: 0,
          totalExpectedRows: pack.skus.length,
          rowResults: [],
          needsHuman: true,
          warnings: [specSetup.reason || '千牛规格创建未完成'],
          reason: specSetup.reason || '千牛规格创建未完成',
        };
      }

      const tableCtx = resolveTbSkuTableContext(doc);
      const { rows, headerMap, createSpecBtn } = tableCtx;

      if (rows.length === 0) {
        // 单 SKU 且页面处于无「+ 创建规格」的一口价模式时，可直接写入顶层一口价/总库存/商家编码
        if (pack.skus.length === 1 && !createSpecBtn) {
          const singlePriceEl = findTbQueryFirst(doc, TB_SELECTORS.publish.singlePriceInput);
          const singleStockEl = findTbQueryFirst(doc, TB_SELECTORS.publish.singleStockInput);
          const singleOuterIdEl = findTbQueryFirst(doc, TB_SELECTORS.publish.outerIdInput);
          if (singlePriceEl || singleStockEl) {
            const sku = pack.skus[0];
            const fields = [];
            const writeTop = async (key, el, val) => {
              if (val === '' || val === undefined || val === null) return;
              if (!el) {
                fields.push({ field: key, ok: false, skipped: true, reason: 'selector_not_found' });
                return;
              }
              const res = await setNativeInputValue(el, val, { settleMs: 20 });
              fields.push({ field: key, ...res });
            };
            await writeTop('price', singlePriceEl, sku.price ?? sku.groupPrice);
            await writeTop('stock', singleStockEl, sku.stock);
            await writeTop('merchantCode', singleOuterIdEl, sku.merchantCode);
            const rowOk = fields.length > 0 && fields.every((f) => f.ok);
            return {
              ok: rowOk,
              tier: 'LOCAL_DOM',
              platform: this.platform,
              addedSpecs,
              filledRows: rowOk ? 1 : 0,
              totalExpectedRows: 1,
              rowResults: [{ index: 0, skuName: sku.skuName, ok: rowOk, fields }],
              warnings: [],
            };
          }
        }

        const specHint = pack.skus
          .map((s) => String(s.skuName || '').trim())
          .filter(Boolean)
          .join('、');
        const reason = createSpecBtn
          ? `未找到千牛 #sell-field-sku SKU 表格行（检测到「+ 创建规格」，请先创建规格${specHint ? `：${specHint}` : ''}后再填价库）`
          : '未找到千牛 #sell-field-sku SKU 表格行';

        return {
          ok: false,
          tier: 'LOCAL_DOM',
          platform: this.platform,
          addedSpecs,
          filledRows: 0,
          totalExpectedRows: pack.skus.length,
          rowResults: [],
          needsHuman: true,
          reason,
        };
      }

      const rowResults = [];
      const usedPackIndices = new Set();
      const pickSkuForRow = (row, rowIdx) => {
        const rowSpecNorm = normalizeTbCompareText(getTbSkuRowSpecName(row));
        if (rowSpecNorm) {
          for (let j = 0; j < pack.skus.length; j += 1) {
            if (usedPackIndices.has(j)) continue;
            const nameNorm = normalizeTbCompareText(pack.skus[j].skuName);
            if (nameNorm && (rowSpecNorm === nameNorm || rowSpecNorm.includes(nameNorm))) {
              usedPackIndices.add(j);
              return pack.skus[j];
            }
          }
        }
        if (rowIdx < pack.skus.length && !usedPackIndices.has(rowIdx)) {
          usedPackIndices.add(rowIdx);
          return pack.skus[rowIdx];
        }
        for (let j = 0; j < pack.skus.length; j += 1) {
          if (!usedPackIndices.has(j)) {
            usedPackIndices.add(j);
            return pack.skus[j];
          }
        }
        return null;
      };

      const count = Math.min(rows.length, pack.skus.length);
      for (let i = 0; i < count; i += 1) {
        const row = rows[i];
        const sku = pickSkuForRow(row, i);
        if (!sku) break;
        const fields = [];

        const writeCell = async (key, selectors, colIndex, val) => {
          if (val === '' || val === undefined || val === null) return;
          const el = findTbRowCellInput(row, selectors, colIndex);
          if (!el) {
            fields.push({ field: key, ok: false, skipped: true, reason: 'selector_not_found' });
            return;
          }
          const res = await setNativeInputValue(el, val, { settleMs: 20 });
          fields.push({ field: key, ...res });
        };

        await writeCell('price', TB_SELECTORS.publish.skuPrice, headerMap.price, sku.price ?? sku.groupPrice);
        await writeCell('stock', TB_SELECTORS.publish.skuStock, headerMap.stock, sku.stock);
        await writeCell('merchantCode', TB_SELECTORS.publish.skuMerchantCode, headerMap.merchantCode, sku.merchantCode);

        rowResults.push({
          index: i,
          skuName: sku.skuName,
          ok: fields.length > 0 && fields.every((f) => f.ok),
          fields,
        });
      }

      const warnings = [];
      if (rows.length !== pack.skus.length) {
        warnings.push(`千牛 SKU 行数 (${rows.length}) 与资料包 (${pack.skus.length}) 不一致`);
      }

      return {
        ok: rowResults.length > 0 && rowResults.every((r) => r.ok) && warnings.length === 0,
        tier: 'LOCAL_DOM',
        platform: this.platform,
        addedSpecs,
        filledRows: rowResults.filter((r) => r.ok).length,
        totalExpectedRows: pack.skus.length,
        rowResults,
        warnings,
      };
    }, shopKey);
  }

  _buildPickerTargets(assets, bySha, folderName) {
    const targets = [];
    const missingMappings = [];
    for (const asset of assets || []) {
      const sha = String(asset.sha256 || '').toLowerCase();
      const hit = bySha.get(sha);
      if (hit) {
        targets.push({
          sha256: sha,
          role: asset.role || hit.role || 'main',
          filename: asset.filename || hit.remoteName || '',
          skuName: asset.skuName || '',
          remoteId: hit.remoteId || '',
          remoteName: hit.remoteName || asset.filename || '',
          remoteUrl: hit.remoteUrl || '',
        });
      } else if (folderName && asset.filename) {
        // 允许在已进入/指定商品目录时按文件名兜底匹配并回填映射
        targets.push({
          sha256: sha,
          role: asset.role || 'main',
          filename: asset.filename,
          skuName: asset.skuName || '',
          remoteId: '',
          remoteName: asset.filename,
          remoteUrl: '',
          needsBackfill: true,
        });
      } else {
        missingMappings.push(asset);
      }
    }
    return { targets, missingMappings };
  }

  async _runCrossOriginPickerCall(
    doc,
    { openBtn, iframeSelectors, pickerType, targets, folderName, realTimeSelect, confirmRequired, maxSelect, roleLabel, gate, shopKey },
  ) {
    const isBrowserEnv = typeof window !== 'undefined';
    const waitMs = isBrowserEnv ? 3000 : 120;
    const pollMs = isBrowserEnv ? 80 : 10;

    const openRes = await gate.runApiTrigger(shopKey, async () => {
      if (!openBtn) return { ok: false, needsHuman: true, reason: `未找到千牛「${roleLabel}」图片/视频空间入口` };
      safeClick(openBtn);
      return { ok: true };
    });
    if (!openRes.ok) {
      return { ok: false, selectedCount: 0, selected: [], matchedMappings: [], needsHuman: true, reason: openRes.reason };
    }

    return gate.runApiTrigger(shopKey, async () => {
      const iframe = await waitForTbCondition(
        () => queryFirst(doc, iframeSelectors),
        waitMs,
        pollMs,
      );
      if (!iframe) {
        return {
          ok: false,
          selectedCount: 0,
          selected: [],
          matchedMappings: [],
          needsHuman: true,
          reason: `点击「${roleLabel}」入口后未检测到千牛素材弹窗 iframe`,
        };
      }

      // 给跨域 iframe 内的内容脚本一点注册/渲染缓冲
      await sleepMs(isBrowserEnv ? 350 : 15);
      const bridgeRes = await this._sendPickerRequest({
        pickerType,
        folderName,
        targets,
        realTimeSelect: Boolean(realTimeSelect),
        confirmRequired: Boolean(confirmRequired),
        maxSelect: Number(maxSelect || targets.length || 1),
      });

      if (realTimeSelect) {
        await sleepMs(isBrowserEnv ? 180 : 10);
        closeTbOverlayModal(doc);
      }

      const selected = Array.isArray(bridgeRes?.selected) ? bridgeRes.selected : [];
      const matchedMappings = selected
        .filter((s) => s.sha256)
        .map((s) => ({
          sha256: s.sha256,
          role: s.role || targets[0]?.role || 'main',
          folderName: s.folderName || folderName || '',
          remoteId: s.remoteId || s.remoteName || s.sha256.slice(0, 16),
          remoteName: s.remoteName || s.filename || '',
          remoteUrl: s.remoteUrl || '',
        }));

      if (!bridgeRes || bridgeRes.ok === false) {
        return {
          ok: false,
          selectedCount: Number(bridgeRes?.selectedCount || selected.length || 0),
          selected,
          matchedMappings,
          needsHuman: true,
          reason: bridgeRes?.reason || bridgeRes?.error || `千牛「${roleLabel}」跨域选图未完成`,
        };
      }

      return {
        ok: true,
        selectedCount: Number(bridgeRes.selectedCount || selected.length),
        selected,
        matchedMappings,
        needsHuman: false,
        reason: '',
      };
    });
  }

  async _selectFromSpacePicker(doc, openBtnSelectors, assets, bySha, folderName, gate, shopKey, roleLabel) {
    const mapped = [];
    const missingMappings = [];
    for (const asset of assets) {
      const hit = bySha.get(String(asset.sha256 || '').toLowerCase());
      if (hit) mapped.push({ asset, mapping: hit });
      else missingMappings.push(asset);
    }
    if (mapped.length === 0) {
      return { ok: assets.length === 0, selectedCount: 0, missingMappings, skipped: assets.length > 0, reason: assets.length > 0 ? `${roleLabel} 缺少素材空间映射` : '' };
    }

    const openRes = await gate.runApiTrigger(shopKey, async () => {
      const btn = queryFirst(doc, openBtnSelectors);
      if (!btn) return { ok: false, needsHuman: true, reason: `未找到千牛「${roleLabel}」图片空间按钮` };
      safeClick(btn);
      return { ok: true };
    });
    if (!openRes.ok) return { ok: false, selectedCount: 0, missingMappings, needsHuman: true, reason: openRes.reason };

    const pickRes = await gate.runApiTrigger(shopKey, async () => {
      const modal = queryFirst(doc, TB_SELECTORS.publish.pickerModal) || doc;
      const crossIframe = modal.querySelector?.('iframe[src*="market.m.taobao.com"], iframe[src*="sucai-selector"], iframe[src*="videoSelector"]');
      if (crossIframe) {
        const isVideo = /videoSelector/i.test(String(crossIframe.getAttribute?.('src') || ''));
        const bridgeRes = await this._sendPickerRequest({
          pickerType: isVideo ? 'video' : 'pic',
          folderName,
          targets: mapped.map(({ asset, mapping }) => ({
            sha256: String(asset.sha256 || '').toLowerCase(),
            role: asset.role || 'main',
            filename: asset.filename || '',
            remoteId: mapping.remoteId || '',
            remoteName: mapping.remoteName || asset.filename || '',
            remoteUrl: mapping.remoteUrl || '',
          })),
          confirmRequired: !/realTimeSelect=true/i.test(String(crossIframe.getAttribute?.('src') || '')),
          realTimeSelect: /realTimeSelect=true/i.test(String(crossIframe.getAttribute?.('src') || '')),
          maxSelect: mapped.length,
        });
        const selectedCount = Number(bridgeRes?.selectedCount || 0);
        return {
          ok: Boolean(bridgeRes?.ok && selectedCount > 0),
          selectedCount,
          needsHuman: !bridgeRes?.ok,
          reason: bridgeRes?.reason || bridgeRes?.error || '',
        };
      }
      if (folderName) {
        const folders = queryAllFirst(modal, TB_SELECTORS.publish.pickerFolderItems);
        const fNode = folders.find(
          (n) => normalizeFolderName(n.textContent || n.getAttribute?.('data-folder-name') || '') === normalizeFolderName(folderName),
        );
        if (fNode) safeClick(fNode);
      }

      const items = queryAllFirst(modal, TB_SELECTORS.publish.pickerAssetItems);
      let selectedCount = 0;
      for (const { asset, mapping } of mapped) {
        const hit = items.find((n) => {
          const rid = String(n.getAttribute?.('data-remote-id') || '');
          const sha = String(n.getAttribute?.('data-sha256') || '').toLowerCase();
          const fname = String(n.getAttribute?.('data-filename') || n.textContent || '');
          return (
            (mapping.remoteId && rid === mapping.remoteId) ||
            (sha && sha === mapping.sha256) ||
            (mapping.remoteName && fname.includes(mapping.remoteName)) ||
            (asset.filename && fname.includes(asset.filename))
          );
        });
        if (hit) {
          safeClick(hit);
          selectedCount += 1;
        }
      }

      const confirmBtn =
        queryFirst(modal, TB_SELECTORS.publish.pickerConfirmBtn) ||
        findClickableByText(modal, [/^确定$/, /^确认选择$/]);
      if (confirmBtn && selectedCount > 0) safeClick(confirmBtn);
      return { ok: selectedCount > 0, selectedCount };
    });

    return {
      ok: pickRes.ok && missingMappings.length === 0,
      selectedCount: pickRes.selectedCount,
      missingMappings,
      needsHuman: Boolean(pickRes.needsHuman),
      reason: pickRes.reason || '',
    };
  }

  async injectImagesFromSpace(doc, rawPack, mappings, gate, shopKey = 'tb') {
    const guard = this._guardWritable(doc);
    if (guard.locked) return guard.result;

    const pack = normalizePack(rawPack);
    const bySha = indexMappingsBySha(mappings);
    const steps = [];
    const matchedMappings = [];

    const hasRealMainGroup = Boolean(doc.querySelector?.('#sell-field-mainImagesGroup'));
    const hasRealDetailEditor = Boolean(doc.querySelector?.('#sell-field-descRepublicOfSell'));
    const hasLegacyMainBtn = Boolean(doc.querySelector?.('[data-testid="open-main-image-picker"], #sell-field-images .open-space-btn'));

    // 1. 1:1 主图（真实千牛为单槽位 realTimeSelect=true&max=1，逐槽位点击 .empty-container 触发跨域 iframe 选图）
    let mainRes = { ok: true, selectedCount: 0, missingMappings: [] };
    if (pack.mainImages.length > 0) {
      if (hasRealMainGroup && !hasLegacyMainBtn) {
        const existingMainImgs = Array.from(
          doc.querySelectorAll?.('#sell-field-mainImagesGroup .sell-component-simply-images img') || [],
        ).filter((n) => !isInsideExtensionBar(n));
        if (existingMainImgs.length >= pack.mainImages.length) {
          mainRes = { ok: true, selectedCount: existingMainImgs.length, missingMappings: [], alreadyFilled: true };
        } else {
          const { targets, missingMappings } = this._buildPickerTargets(pack.mainImages, bySha, pack.folderName);
          let selectedTotal = existingMainImgs.length;
          let lastError = '';
          for (let i = existingMainImgs.length; i < targets.length; i += 1) {
            const slotBtn = doc.querySelector?.('#sell-field-mainImagesGroup .sell-component-simply-images .empty-container, #sell-field-mainImagesGroup .empty-container');
            if (!slotBtn) {
              lastError = '1:1 主图空槽位不足，剩余图片需人工调整';
              break;
            }
            const oneRes = await this._runCrossOriginPickerCall(doc, {
              openBtn: slotBtn,
              iframeSelectors: [
                '#images-v2-media-popup-content iframe',
                '[data-testid="images-v2-media-popup"] iframe',
                'iframe#mainImagesGroup',
                'iframe[src*="sucai-selector-ng"]',
              ],
              pickerType: 'pic',
              targets: [targets[i]],
              folderName: pack.folderName,
              realTimeSelect: true,
              confirmRequired: false,
              maxSelect: 1,
              roleLabel: `主图(${i + 1})`,
              gate,
              shopKey,
            });
            matchedMappings.push(...oneRes.matchedMappings);
            if (oneRes.ok) {
              selectedTotal += oneRes.selectedCount;
            } else {
              lastError = oneRes.reason || lastError;
            }
          }
          mainRes = {
            ok: selectedTotal >= pack.mainImages.length && missingMappings.length === 0 && !lastError,
            selectedCount: selectedTotal,
            missingMappings,
            needsHuman: selectedTotal < pack.mainImages.length || Boolean(lastError),
            reason: lastError,
          };
        }
      } else {
        mainRes = await this._selectFromSpacePicker(doc, TB_SELECTORS.publish.openMainImagePickerBtn, pack.mainImages, bySha, pack.folderName, gate, shopKey, '主图');
      }
      steps.push({ role: 'main', ...mainRes });
    }

    // 2. SKU 规格图（逐行匹配 tr.sku-table-row 里的 td.sell-sku-cell-skuUniqueTitle .empty-container）
    let skuRes = { ok: true, selectedCount: 0, missingMappings: [] };
    if (pack.skuImages.length > 0) {
      const skuRows = queryAllFirst(doc, TB_SELECTORS.publish.skuRows).filter((r) => !isInsideExtensionBar(r));
      const hasRealSkuSlots = skuRows.some((r) => Boolean(r.querySelector?.('td.sell-sku-cell-skuUniqueTitle')));
      if (hasRealSkuSlots) {
        const { targets, missingMappings } = this._buildPickerTargets(pack.skuImages, bySha, pack.folderName);
        const targetBySha = new Map(targets.map((t) => [t.sha256, t]));
        let selectedTotal = 0;
        let lastError = '';
        for (let i = 0; i < skuRows.length; i += 1) {
          const row = skuRows[i];
          const specCell = row.querySelector?.('td.sell-sku-cell-skuUniqueTitle');
          if (!specCell) continue;
          const rowSpecName = getTbSkuRowSpecName(row);
          const rowSpecNorm = normalizeTbCompareText(rowSpecName);
          const matchedSku = pack.skus.find((s) => {
            const sn = normalizeTbCompareText(s.skuName);
            return sn && rowSpecNorm && (rowSpecNorm === sn || rowSpecNorm.includes(sn));
          }) || pack.skus[i];
          const target =
            (matchedSku?.imageSha256 && targetBySha.get(String(matchedSku.imageSha256).toLowerCase())) ||
            targets.find((t) => {
              const tn = normalizeTbCompareText(t.skuName || t.filename);
              return rowSpecNorm && tn && tn.includes(rowSpecNorm);
            }) ||
            targets[i];
          if (!target) continue;

          if (specCell.querySelector?.('img') && !specCell.querySelector?.('.empty-container')) {
            selectedTotal += 1;
            continue;
          }
          const slotBtn = specCell.querySelector?.('.empty-container');
          if (!slotBtn) continue;
          const oneRes = await this._runCrossOriginPickerCall(doc, {
            openBtn: slotBtn,
            iframeSelectors: [
              '#images-v2-media-popup-content iframe',
              '[data-testid="images-v2-media-popup"] iframe',
              'iframe[src*="sucai-selector-ng"]',
            ],
            pickerType: 'pic',
            targets: [target],
            folderName: pack.folderName,
            realTimeSelect: true,
            confirmRequired: false,
            maxSelect: 1,
            roleLabel: `SKU图(${rowSpecName || i + 1})`,
            gate,
            shopKey,
          });
          matchedMappings.push(...oneRes.matchedMappings);
          if (oneRes.ok) selectedTotal += oneRes.selectedCount;
          else lastError = oneRes.reason || lastError;
        }
        skuRes = {
          ok: selectedTotal >= Math.min(skuRows.length, pack.skuImages.length) && missingMappings.length === 0 && !lastError,
          selectedCount: selectedTotal,
          missingMappings,
          needsHuman: Boolean(lastError) || selectedTotal === 0,
          reason: lastError,
        };
      } else {
        skuRes = await this._selectFromSpacePicker(doc, TB_SELECTORS.publish.openSkuImagePickerBtn, pack.skuImages, bySha, pack.folderName, gate, shopKey, 'SKU图');
      }
      steps.push({ role: 'sku', ...skuRes });
    }

    // 3. 详情图（真实千牛 #sell-field-descRepublicOfSell [data-type="pic"] 一次多选 + 点「确定」）
    let detailRes = { ok: true, selectedCount: 0, missingMappings: [] };
    if (pack.detailImages.length > 0) {
      if (hasRealDetailEditor) {
        const { targets, missingMappings } = this._buildPickerTargets(pack.detailImages, bySha, pack.folderName);
        const openBtn = doc.querySelector?.('#sell-field-descRepublicOfSell [data-type="pic"]');
        if (targets.length === 0) {
          detailRes = { ok: false, selectedCount: 0, missingMappings, needsHuman: true, reason: '详情图缺少素材空间映射或目录' };
        } else {
          const batchPick = await this._runCrossOriginPickerCall(doc, {
            openBtn,
            iframeSelectors: [
              '.select_image-xcBCrk iframe',
              '.media-img-plug iframe',
              'iframe[src*="sucai-selector-ng"]',
            ],
            pickerType: 'pic',
            targets,
            folderName: pack.folderName,
            realTimeSelect: false,
            confirmRequired: true,
            maxSelect: targets.length,
            roleLabel: '详情图',
            gate,
            shopKey,
          });
          matchedMappings.push(...batchPick.matchedMappings);
          detailRes = {
            ok: batchPick.ok && missingMappings.length === 0,
            selectedCount: batchPick.selectedCount,
            missingMappings,
            needsHuman: batchPick.needsHuman || missingMappings.length > 0,
            reason: batchPick.reason,
          };
        }
      } else {
        detailRes = await this._selectFromSpacePicker(doc, TB_SELECTORS.publish.openDetailImagePickerBtn, pack.detailImages, bySha, pack.folderName, gate, shopKey, '详情图');
      }
      steps.push({ role: 'detail', ...detailRes });
    }

    return {
      ok: steps.every((s) => s.ok),
      tier: 'API_TRIGGER',
      platform: this.platform,
      injected: { main: mainRes.selectedCount, sku: skuRes.selectedCount, detail: detailRes.selectedCount },
      missingMappings: [...mainRes.missingMappings, ...skuRes.missingMappings, ...detailRes.missingMappings],
      matchedMappings,
      steps,
    };
  }

  async injectVideosFromSpace(doc, rawPack, mappings, gate, shopKey = 'tb') {
    const guard = this._guardWritable(doc);
    if (guard.locked) return guard.result;

    const pack = normalizePack(rawPack);
    if (pack.videos.length === 0) {
      return { ok: true, tier: 'API_TRIGGER', platform: this.platform, injected: 0, skipped: true };
    }
    const bySha = indexMappingsBySha(mappings);

    const hasRealVideoZone = Boolean(doc.querySelector?.('#sell-field-auctionVideos'));
    const hasLegacyVideoBtn = Boolean(doc.querySelector?.('[data-testid="open-video-picker"], #sell-field-video .open-space-btn'));
    if (hasRealVideoZone && !hasLegacyVideoBtn) {
      const existingVideos = Array.from(doc.querySelectorAll?.('#sell-field-auctionVideos video') || []).filter(
        (n) => !isInsideExtensionBar(n),
      );
      if (existingVideos.length >= pack.videos.length) {
        return {
          ok: true,
          skipped: true,
          alreadyFilled: true,
          tier: 'API_TRIGGER',
          platform: this.platform,
          injected: existingVideos.length,
          missingMappings: [],
          reason: `主图视频已存在 (${existingVideos.length})，自动跳过`,
        };
      }
      const videoFolder = pack.videoFolderName || pack.folderName;
      const { targets, missingMappings } = this._buildPickerTargets(pack.videos, bySha, videoFolder);
      const openBtn = doc.querySelector?.('#sell-field-auctionVideos .emptyVideo');
      const res = await this._runCrossOriginPickerCall(doc, {
        openBtn,
        iframeSelectors: [
          '.wde-select-sucai iframe.select-image-page',
          '.wde-select-sucai iframe',
          'iframe[src*="videoSelector.htm"]',
        ],
        pickerType: 'video',
        targets,
        folderName: videoFolder,
        realTimeSelect: false,
        confirmRequired: true,
        maxSelect: targets.length,
        roleLabel: '主图视频',
        gate,
        shopKey,
      });
      return {
        ok: res.ok && missingMappings.length === 0,
        tier: 'API_TRIGGER',
        platform: this.platform,
        injected: res.selectedCount,
        missingMappings,
        matchedMappings: res.matchedMappings,
        needsHuman: res.needsHuman,
        reason: res.reason,
      };
    }

    const videoFolder = pack.videoFolderName || pack.folderName;
    const res = await this._selectFromSpacePicker(doc, TB_SELECTORS.publish.openVideoPickerBtn, pack.videos, bySha, videoFolder, gate, shopKey, '主图视频');
    return {
      ok: res.ok,
      tier: 'API_TRIGGER',
      platform: this.platform,
      injected: res.selectedCount,
      missingMappings: res.missingMappings,
      needsHuman: res.needsHuman,
      reason: res.reason,
    };
  }

  readbackDiff(doc, rawPack) {
    const pack = normalizePack(rawPack);
    const title = String(findTbQueryFirst(doc, TB_SELECTORS.publish.titleInput)?.value ?? '');
    const { rows, headerMap } = resolveTbSkuTableContext(doc);
    let skuRows = rows.map((row) => ({
      price: String(findTbRowCellInput(row, TB_SELECTORS.publish.skuPrice, headerMap.price)?.value ?? ''),
      stock: String(findTbRowCellInput(row, TB_SELECTORS.publish.skuStock, headerMap.stock)?.value ?? ''),
      merchantCode: String(findTbRowCellInput(row, TB_SELECTORS.publish.skuMerchantCode, headerMap.merchantCode)?.value ?? ''),
    }));
    if (skuRows.length === 0 && pack.skus.length === 1) {
      const singlePriceEl = findTbQueryFirst(doc, TB_SELECTORS.publish.singlePriceInput);
      const singleStockEl = findTbQueryFirst(doc, TB_SELECTORS.publish.singleStockInput);
      const singleOuterIdEl = findTbQueryFirst(doc, TB_SELECTORS.publish.outerIdInput);
      if (singlePriceEl || singleStockEl) {
        skuRows = [
          {
            price: String(singlePriceEl?.value ?? ''),
            stock: String(singleStockEl?.value ?? ''),
            merchantCode: String(singleOuterIdEl?.value ?? ''),
          },
        ];
      }
    }

    return buildDiffReport(
      pack,
      {
        title,
        skuRows,
        mainImageCount: queryAllFirst(doc, TB_SELECTORS.publish.mainImageThumbs).length,
        skuImageCount: queryAllFirst(doc, TB_SELECTORS.publish.skuImageThumbs).length,
        detailImageCount: queryAllFirst(doc, TB_SELECTORS.publish.detailImageThumbs).length,
        videoCount: queryAllFirst(doc, TB_SELECTORS.publish.videoThumbs).length,
      },
      { includeSinglePrice: false },
    );
  }

  extractReceipt(doc, url = '') {
    const href = String(url || doc?.location?.href || '');
    const ctx = this.detectContext(doc, href);
    const params = parseUrlParams(href);
    const itemId = ctx.goodsId || params.get('itemId') || params.get('item_id') || '';
    const dbDraftId = ctx.draftId || params.get('dbDraftId') || params.get('draftId') || '';

    return {
      platform: this.platform,
      shopId: ctx.shopId,
      shopName: ctx.shopName,
      goodsId: itemId,
      itemId,
      draftId: dbDraftId,
      dbDraftId,
      listingState: ctx.listingState,
      pageUrl: href,
      statusHint: dbDraftId ? 'draft_saved' : (itemId ? 'item_recorded' : 'pending_manual_save'),
      extractedAt: new Date().toISOString(),
    };
  }
}

export function createTbAdapter(opts = {}) {
  return new TbAdapter(opts);
}
