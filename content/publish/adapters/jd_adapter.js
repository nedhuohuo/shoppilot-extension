/**
 * 【优先 3】京东 / 京麦（wares-jdm.jd.com/material & wares-jdm.jd.com/popPublish）适配器
 *
 * - 素材中心：商品专属文件夹门禁（兼容 .shop-folder-selector__file-icon，严禁默认根目录）、L2 串行上传与映射记录
 * - 发布页：在售/审核中只读锁、L1 标题/型号/货号/SKU 快填、L2 素材空间选图与视频注入、回读 Diff、回执提取
 * - 绝对红线：严禁点击立即上架、自动上架、提交并上架或保存按钮。
 */

import { injectFilesToInput, setNativeInputValue } from '../../../shared/dom_primitives.js';
import {
  findPageShopIdAttr,
  findPageShopName,
  isPlaceholderShopId,
} from '../../../shared/publish_shop.js';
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

export const JD_SELECTORS = Object.freeze({
  context: {
    shopName: [
      '[data-testid="jd-shop-name"]',
      '.jdm-shop-name',
      '.shop-name',
      '.header-shop-name',
      '[class*="shopName"]',
      '[class*="shop-name"]',
    ],
    shopIdAttr: ['[data-shop-id]', '[data-vender-id]'],
    statusBadges: [
      '[data-testid="ware-status"]',
      '.ware-status-tag',
      '.jd-ware-status',
      '.publish-status-tag',
      '.status-badge',
    ],
    wareIdNode: ['[data-ware-id]', 'input[name="wareId"]', 'input[name="ware_id"]'],
    draftIdNode: ['[data-draft-id]', 'input[name="draftId"]', 'input[name="draft_id"]'],
  },
  material: {
    currentFolder: [
      '[data-testid="current-folder-name"]',
      '.shop-folder-selector .is-active',
      '.shop-folder-selector .selected',
      '.shop-folder-selector__current',
      '.jd-folder-breadcrumb .active',
      '.folder-tree .is-active',
    ],
    folderIconSelector: ['.shop-folder-selector__file-icon'],
    folderItems: [
      '[data-testid="folder-item"]',
      '.shop-folder-selector__item',
      '.shop-folder-selector li',
      '.jd-folder-item',
      '.folder-tree-item',
    ],
    createFolderBtn: [
      '[data-testid="create-folder-btn"]',
      '.shop-folder-selector__create',
      '.jd-create-folder-btn',
      '.create-folder-btn',
    ],
    folderNameInput: [
      '[data-testid="folder-name-input"]',
      '.jd-folder-dialog input',
      'input[placeholder*="文件夹"]',
      'input[placeholder*="分组名称"]',
    ],
    confirmFolderBtn: [
      '[data-testid="confirm-create-folder"]',
      '.jd-folder-dialog .confirm-btn',
    ],
    fileInput: [
      '[data-testid="material-file-input"]',
      'input[type="file"][accept*="image"]',
      'input[type="file"][accept*="video"]',
      'input[type="file"]',
    ],
    uploadedItems: [
      '[data-testid="material-item"]',
      '.jd-material-card',
      '.material-card',
    ],
  },
  publish: {
    titleInput: [
      '[data-testid="jd-title-input"]',
      'input[name="wareTitle"]',
      'input[name="title"]',
      'input[placeholder*="商品名称"]',
      'input[placeholder*="商品标题"]',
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
    itemNumInput: [
      '[data-testid="attr-itemnum-input"]',
      'input[name="itemNum"]',
      'input[name="itemnum"]',
      'input[placeholder*="货号"]',
    ],
    skuRows: [
      '[data-testid="sku-row"]',
      '.jd-sku-table tbody tr',
      '.sku-table-row',
      'tr[data-sku-index]',
    ],
    skuPrice: [
      'input[data-field="price"]',
      'input[name*="jdPrice"]',
      'input[name*="price"]',
      'input[placeholder*="京东价"]',
      'input[placeholder*="价格"]',
    ],
    skuStock: [
      'input[data-field="stock"]',
      'input[name*="stockNum"]',
      'input[name*="stock"]',
      'input[placeholder*="库存"]',
    ],
    skuMerchantCode: [
      'input[data-field="merchant_code"]',
      'input[name*="outerId"]',
      'input[placeholder*="商家SKU"]',
      'input[placeholder*="商家编码"]',
    ],
    openMainImagePickerBtn: [
      '[data-testid="open-main-image-picker"]',
      '.main-images-section .open-space-btn',
      '.jd-main-gallery .open-space-btn',
    ],
    openSkuImagePickerBtn: [
      '[data-testid="open-sku-image-picker"]',
      '.sku-images-section .open-space-btn',
    ],
    openDetailImagePickerBtn: [
      '[data-testid="open-detail-image-picker"]',
      '.detail-images-section .open-space-btn',
      '.jd-detail-gallery .open-space-btn',
    ],
    openVideoPickerBtn: [
      '[data-testid="open-video-picker"]',
      '.video-section .open-space-btn',
    ],
    pickerModal: [
      '[data-testid="material-picker-modal"]',
      '.jd-material-picker',
      '.material-picker-dialog',
    ],
    pickerFolderItems: [
      '[data-testid="picker-folder-item"]',
      '.shop-folder-selector__item',
      '.picker-folder-item',
    ],
    pickerAssetItems: [
      '[data-testid="picker-asset-item"]',
      '.picker-asset-item',
      '.jd-material-card',
    ],
    pickerConfirmBtn: [
      '[data-testid="picker-confirm-btn"]',
      '.jd-material-picker .confirm-btn',
      '.material-picker-dialog .confirm-btn',
    ],
    mainImageThumbs: [
      '[data-testid="main-image-thumb"]',
      '.main-images-section .image-thumb',
      '.jd-main-gallery img[src]',
    ],
    skuImageThumbs: [
      '[data-testid="sku-image-thumb"]',
      '.sku-images-section .sku-thumb',
    ],
    detailImageThumbs: [
      '[data-testid="detail-image-thumb"]',
      '.detail-images-section .image-thumb',
      '.jd-detail-gallery img[src]',
    ],
    videoThumbs: [
      '[data-testid="video-thumb"]',
      '.video-section .video-preview-item',
      '.video-section video',
    ],
  },
});

const ONSALE_RE = /在售|已上架|上架销售|在售商品|onsale/i;
const REVIEW_RE = /审核中|待审核|合规审核中|系统审核中|under_review|auditing/i;
const DRAFT_RE = /草稿|待售|暂不上架|draft/i;
const JD_EMPTY_HINT_RE = /^(暂无文件|暂无素材|暂无图片|该分组暂无文件|当前目录暂无文件|文件夹为空|没有找到相关素材|暂无数据)/;

function isInsideExtensionBar(node) {
  return Boolean(node?.closest?.('#sp-material-space-bar, #sp-publish-fill-bar'));
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isJdPaginationBtnDisabled(el) {
  if (!el) return true;
  if (el.disabled) return true;
  if (el.hidden || el.style?.display === 'none' || el.style?.visibility === 'hidden') return true;
  if (el.getAttribute?.('disabled') !== null && el.getAttribute?.('disabled') !== undefined) return true;
  if (String(el.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true') return true;
  if (/disabled/i.test(String(el.className || ''))) return true;
  const p = el.parentElement;
  if (p && (/disabled/i.test(String(p.className || '')) || String(p.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true')) {
    return true;
  }
  return false;
}

function extractJdMaterialPageItems(doc, pageNum = 1) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return [];
  const cards = queryAllFirst(doc, JD_SELECTORS.material.uploadedItems).filter((c) => !isInsideExtensionBar(c));
  const items = [];
  const seen = new Set();
  for (const card of cards) {
    if (seen.has(card)) continue;
    seen.add(card);
    const filename = String(
      card.getAttribute?.('data-filename') ||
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
    items.push({
      filename,
      stem,
      normKey,
      remoteId: String(card.getAttribute?.('data-remote-id') || card.getAttribute?.('data-id') || '').trim(),
      remoteUrl: String(
        card.getAttribute?.('data-url') ||
          card.querySelector?.('img')?.getAttribute?.('src') ||
          card.querySelector?.('video')?.getAttribute?.('src') ||
          '',
      ).trim(),
      page: pageNum,
    });
  }
  return items;
}

function findJdNextPageBtn(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const selectors = [
    '.jd-pagination-next',
    '.el-pagination .btn-next',
    'button.btn-next',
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
      if (isJdPaginationBtnDisabled(node)) continue;
      return node;
    }
  }
  const clickables = Array.from(doc.querySelectorAll('button, a, [role="button"], li') || []);
  for (const node of clickables) {
    if (isInsideExtensionBar(node) || isForbiddenSubmitElement(node) || isJdPaginationBtnDisabled(node)) continue;
    const text = String(node.textContent || '').replace(/\s+/g, '').trim();
    if (text === '下一页' || text === '>' || text === '›') return node;
  }
  return null;
}

function findJdPrevPageBtn(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const selectors = [
    '.jd-pagination-prev',
    '.el-pagination .btn-prev',
    'button.btn-prev',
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
      if (isInsideExtensionBar(node) || isForbiddenSubmitElement(node) || isJdPaginationBtnDisabled(node)) continue;
      return node;
    }
  }
  return null;
}

function findJdFirstPageBtn(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const selectors = ['li.ant-pagination-item-1 button', 'li.ant-pagination-item-1', '[data-page="1"]'];
  for (const sel of selectors) {
    let nodes = [];
    try {
      nodes = Array.from(doc.querySelectorAll(sel) || []);
    } catch {
      nodes = [];
    }
    for (const node of nodes) {
      if (isInsideExtensionBar(node) || isForbiddenSubmitElement(node) || isJdPaginationBtnDisabled(node)) continue;
      return node;
    }
  }
  const pagers = Array.from(doc.querySelectorAll('[class*="pagination"], [class*="pager"]') || []).filter(
    (p) => !isInsideExtensionBar(p),
  );
  for (const pager of pagers) {
    const btns = Array.from(pager.querySelectorAll?.('button, a, li') || []);
    for (const btn of btns) {
      if (isInsideExtensionBar(btn) || isForbiddenSubmitElement(btn) || isJdPaginationBtnDisabled(btn)) continue;
      if (String(btn.textContent || '').replace(/\s+/g, '').trim() === '1') return btn;
    }
  }
  return null;
}

export class JdAdapter extends BasePlatformAdapter {
  constructor() {
    super('jd');
    this.selectors = JD_SELECTORS;
  }

  matchesUrl(url) {
    return /wares-jdm\.jd\.com/i.test(String(url || ''));
  }

  detectContext(doc, url = '') {
    const href = String(url || doc?.location?.href || '');
    const params = parseUrlParams(href);

    let pageType = 'unknown';
    if (/wares-jdm\.jd\.com\/material/i.test(href)) {
      pageType = 'material';
    } else if (/wares-jdm\.jd\.com\/popPublish/i.test(href)) {
      pageType = 'publish';
    }

    // 仅采集页面真实店铺标识（屏蔽插件悬浮条与扩展跳转 shopId 提示）
    const detectedShopName = findPageShopName(doc, JD_SELECTORS.context.shopName);
    const urlVenderId = String(params.get('venderId') || params.get('vender_id') || '').trim();
    const domShopId = findPageShopIdAttr(doc, JD_SELECTORS.context.shopIdAttr, ['data-shop-id', 'data-vender-id']);
    const platformShopId = (!isPlaceholderShopId(urlVenderId) ? urlVenderId : '') || domShopId;
    const shopDetected = Boolean(detectedShopName || platformShopId);
    const shopName = detectedShopName || '京东/京麦当前店铺';
    const shopId = platformShopId || detectedShopName || 'jd_current_shop';

    const wareIdNode = queryFirst(doc, JD_SELECTORS.context.wareIdNode);
    const draftIdNode = queryFirst(doc, JD_SELECTORS.context.draftIdNode);
    const goodsId =
      params.get('wareId') ||
      params.get('ware_id') ||
      wareIdNode?.getAttribute?.('data-ware-id') ||
      wareIdNode?.value ||
      '';
    const draftId =
      params.get('draftId') ||
      params.get('draft_id') ||
      draftIdNode?.getAttribute?.('data-draft-id') ||
      draftIdNode?.value ||
      '';

    let listingState = LISTING_STATE.UNKNOWN;
    let lockReason = '';

    const urlStatus = [params.get('wareStatus'), params.get('status')].filter(Boolean).join(' ');
    if (params.get('wareStatus') === '8' || ONSALE_RE.test(urlStatus)) {
      listingState = LISTING_STATE.ONSALE;
      lockReason = '检测到当前为京东在售商品，已锁定只读防止误改';
    } else if (REVIEW_RE.test(urlStatus)) {
      listingState = LISTING_STATE.UNDER_REVIEW;
      lockReason = '检测到当前为京东审核中商品，已锁定只读防止误改';
    }

    if (listingState === LISTING_STATE.UNKNOWN) {
      const badges = queryAllFirst(doc, JD_SELECTORS.context.statusBadges);
      const badgeText = badges.map((n) => String(n.textContent || '')).join(' ');
      if (ONSALE_RE.test(badgeText)) {
        listingState = LISTING_STATE.ONSALE;
        lockReason = '检测到当前为京东在售商品，已锁定只读防止误改';
      } else if (REVIEW_RE.test(badgeText)) {
        listingState = LISTING_STATE.UNDER_REVIEW;
        lockReason = '检测到当前为京东审核中商品，已锁定只读防止误改';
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

  _extractCurrentFolderName(doc) {
    const direct = queryFirst(doc, JD_SELECTORS.material.currentFolder);
    if (direct) {
      return normalizeFolderName(direct.textContent || direct.value || direct.getAttribute?.('data-folder-name') || '');
    }
    // 兼容京麦 .shop-folder-selector__file-icon 所在节点
    const icon = queryFirst(doc, JD_SELECTORS.material.folderIconSelector);
    if (icon) {
      const parentText = icon.parentElement?.textContent || icon.getAttribute?.('data-folder-name') || '';
      return normalizeFolderName(parentText);
    }
    return '';
  }

  checkMaterialFolder(doc, expectedFolder = '', { allowAnySubfolder = false } = {}) {
    const currentFolder = this._extractCurrentFolderName(doc);
    const targetFolder = normalizeFolderName(expectedFolder);

    if (isRootOrDefaultFolder(currentFolder)) {
      return {
        ok: false,
        isRoot: true,
        currentFolder: currentFolder || '京东素材中心根目录',
        folderPath: currentFolder || '京东素材中心根目录',
        expectedFolder: targetFolder,
        reason: '当前处于京东素材中心默认根目录，严禁直接上传，请先进入商品专属文件夹',
      };
    }

    if (targetFolder && currentFolder !== targetFolder) {
      if (allowAnySubfolder) {
        return {
          ok: true,
          isRoot: false,
          customFolder: true,
          currentFolder,
          folderPath: currentFolder,
          expectedFolder: targetFolder,
          reason: '',
        };
      }
      return {
        ok: false,
        isRoot: false,
        currentFolder,
        folderPath: currentFolder,
        expectedFolder: targetFolder,
        reason: `当前文件夹「${currentFolder}」与商品专属文件夹「${targetFolder}」不一致`,
      };
    }

    return {
      ok: true,
      isRoot: false,
      currentFolder,
      folderPath: currentFolder,
      expectedFolder: targetFolder || currentFolder,
      reason: '',
    };
  }

  isMaterialFolderEmpty(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return false;
    const nodes = Array.from(doc.querySelectorAll('div, p, span, td') || []);
    const hasEmptyHint = nodes.some((el) => {
      if (isInsideExtensionBar(el)) return false;
      if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return false;
      const txt = String(el.textContent || '').replace(/\s+/g, '').trim();
      return txt.length > 0 && txt.length <= 48 && JD_EMPTY_HINT_RE.test(txt);
    });
    if (!hasEmptyHint) return false;
    const cards = queryAllFirst(doc, JD_SELECTORS.material.uploadedItems).filter((c) => !isInsideExtensionBar(c));
    if (cards.length > 0) return false;
    const hasNamed = Array.from(doc.querySelectorAll('[data-filename]') || []).some((n) => !isInsideExtensionBar(n));
    return !hasNamed;
  }

  findExistingMaterial(doc, fileSpec, { expectedFolder = '', allowAnySubfolder = true } = {}) {
    const folderCheck = this.checkMaterialFolder(doc, expectedFolder, { allowAnySubfolder });
    if (!folderCheck.ok || folderCheck.isRoot) return null;
    const targetStem = stripFileExt(fileSpec?.filename || '').toLowerCase();
    const targetNorm = normalizeAssetNameKey(fileSpec?.filename || '');
    const targetCompact = compactAssetNameKey(fileSpec?.filename || '');
    if (!targetStem) return null;
    const items = extractJdMaterialPageItems(doc, 1);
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
      remoteId: hit.remoteId || hit.filename || `jd_local_${String(fileSpec?.sha256 || '').slice(0, 12)}`,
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
        reason: folderCheck.reason || '当前处于京东素材中心默认根目录或未识别到子目录',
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
      let cur = extractJdMaterialPageItems(doc, nextPageNum);
      let sig = sigOf(cur);
      if (sig && sig !== prevSig) return { changed: true, items: cur, sig };
      const deadline = Date.now() + effectiveTimeoutMs;
      while (Date.now() < deadline) {
        if (shouldStop?.()) return { changed: false, stopped: true, items: cur, sig };
        await sleepMs(effectivePollMs);
        cur = extractJdMaterialPageItems(doc, nextPageNum);
        sig = sigOf(cur);
        if (sig && sig !== prevSig) return { changed: true, items: cur, sig };
      }
      return { changed: false, items: cur, sig };
    };

    const page1 = extractJdMaterialPageItems(doc, 1);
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
      const nextBtn = findJdNextPageBtn(doc);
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
      const curSig = sigOf(extractJdMaterialPageItems(doc, pagesScanned));
      const firstBtn = findJdFirstPageBtn(doc);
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
          const prevBtn = findJdPrevPageBtn(doc);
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

  async ensureMaterialFolder(doc, expectedFolder, gate, shopKey = 'jd') {
    const target = normalizeFolderName(expectedFolder);
    if (isRootOrDefaultFolder(target)) {
      return { ok: false, blocked: true, reason: '目标文件夹名不得为默认根目录' };
    }

    const pre = this.checkMaterialFolder(doc, target);
    if (pre.ok) return { ok: true, created: false, folder: target, currentFolder: pre.currentFolder };

    return gate.runApiTrigger(shopKey, async () => {
      const folderNodes = queryAllFirst(doc, JD_SELECTORS.material.folderItems);
      const existing = folderNodes.find(
        (n) => normalizeFolderName(n.textContent || n.getAttribute?.('data-folder-name') || '') === target,
      );
      if (existing) {
        safeClick(existing);
        const post = this.checkMaterialFolder(doc, target);
        return { ok: post.ok, created: false, folder: target, currentFolder: post.currentFolder, reason: post.reason };
      }

      const createBtn =
        queryFirst(doc, JD_SELECTORS.material.createFolderBtn) ||
        findClickableByText(doc, [/新建文件夹/, /创建文件夹/, /新建分组/]);
      if (!createBtn) return { ok: false, reason: '未找到京东素材中心新建文件夹按钮' };
      safeClick(createBtn);

      const nameInput = queryFirst(doc, JD_SELECTORS.material.folderNameInput);
      if (!nameInput) return { ok: false, reason: '未找到京东文件夹名称输入框' };
      await setNativeInputValue(nameInput, target, { settleMs: 20 });

      const confirmBtn =
        queryFirst(doc, JD_SELECTORS.material.confirmFolderBtn) ||
        findClickableByText(doc, [/^确定$/, /^确认$/]);
      if (!confirmBtn) return { ok: false, reason: '未找到京东建夹确认按钮' };
      safeClick(confirmBtn);

      const post = this.checkMaterialFolder(doc, target);
      return { ok: post.ok, created: true, folder: target, currentFolder: post.currentFolder, reason: post.reason };
    });
  }

  async uploadMaterialFile(doc, fileSpec, gate, shopKey = 'jd') {
    const folderCheck = this.checkMaterialFolder(doc, fileSpec?.expectedFolder || '');
    if (!folderCheck.ok || folderCheck.isRoot) {
      return { ok: false, blocked: true, reason: folderCheck.reason || '未命中商品专属文件夹，禁止上传' };
    }

    return gate.runApiTrigger(shopKey, async () => {
      const fileInput = queryFirst(doc, JD_SELECTORS.material.fileInput);
      if (!fileInput) return { ok: false, reason: '未找到京东素材中心文件上传控件' };
      const injectRes = injectFilesToInput(fileInput, [fileSpec]);
      if (!injectRes.ok) return { ok: false, reason: injectRes.reason || '文件注入失败' };

      const cards = queryAllFirst(doc, JD_SELECTORS.material.uploadedItems);
      const matched = cards.find((c) => {
        const txt = String(c.getAttribute?.('data-filename') || c.textContent || '');
        return fileSpec.filename && txt.includes(fileSpec.filename);
      });

      return {
        ok: true,
        folderName: folderCheck.currentFolder,
        remoteId: matched?.getAttribute?.('data-remote-id') || `jd_local_${String(fileSpec.sha256 || '').slice(0, 12)}`,
        remoteName: fileSpec.filename || 'asset.jpg',
        remoteUrl: matched?.getAttribute?.('data-url') || '',
        sha256: fileSpec.sha256 || '',
        role: fileSpec.role || 'main',
      };
    });
  }

  async fillBasic(doc, rawPack, gate, shopKey = 'jd') {
    const guard = this._guardWritable(doc);
    if (guard.locked) return guard.result;

    const pack = normalizePack(rawPack);
    return gate.runLocalDom(async () => {
      const steps = [];
      const fillField = async (field, label, selectors, value) => {
        if (!value) return;
        const input = queryFirst(doc, selectors);
        if (!input) {
          steps.push({ field, label, ok: false, skipped: true, needsHuman: true, expected: value, actual: '', reason: `未找到「${label}」输入框` });
          return;
        }
        const res = await setNativeInputValue(input, value, { settleMs: 25 });
        steps.push({ field, label, ...res, skipped: false });
      };

      await fillField('title', '商品标题', JD_SELECTORS.publish.titleInput, pack.title);
      await fillField('brand', '品牌', JD_SELECTORS.publish.brandInput, pack.brand);
      await fillField('model', '型号', JD_SELECTORS.publish.modelInput, pack.model);
      await fillField('itemNum', '货号', JD_SELECTORS.publish.itemNumInput, pack.itemNum);

      return { ok: steps.length > 0 && steps.every((s) => s.ok), tier: 'LOCAL_DOM', platform: this.platform, steps };
    }, shopKey);
  }

  async fillSkus(doc, rawPack, gate, shopKey = 'jd') {
    const guard = this._guardWritable(doc);
    if (guard.locked) return guard.result;

    const pack = normalizePack(rawPack);
    return gate.runLocalDom(async () => {
      const rows = queryAllFirst(doc, JD_SELECTORS.publish.skuRows);
      if (rows.length === 0) {
        return {
          ok: false,
          tier: 'LOCAL_DOM',
          platform: this.platform,
          filledRows: 0,
          totalExpectedRows: pack.skus.length,
          rowResults: [],
          needsHuman: true,
          reason: '未找到京东 SKU 表格行',
        };
      }

      const rowResults = [];
      const count = Math.min(rows.length, pack.skus.length);
      for (let i = 0; i < count; i += 1) {
        const row = rows[i];
        const sku = pack.skus[i];
        const fields = [];

        const writeCell = async (key, selectors, val) => {
          if (val === '' || val === undefined || val === null) return;
          const el = queryFirst(row, selectors);
          if (!el) {
            fields.push({ field: key, ok: false, skipped: true, reason: 'selector_not_found' });
            return;
          }
          const res = await setNativeInputValue(el, val, { settleMs: 20 });
          fields.push({ field: key, ...res });
        };

        await writeCell('price', JD_SELECTORS.publish.skuPrice, sku.price ?? sku.groupPrice);
        await writeCell('stock', JD_SELECTORS.publish.skuStock, sku.stock);
        await writeCell('merchantCode', JD_SELECTORS.publish.skuMerchantCode, sku.merchantCode);

        rowResults.push({
          index: i,
          skuName: sku.skuName,
          ok: fields.length > 0 && fields.every((f) => f.ok),
          fields,
        });
      }

      const warnings = [];
      if (rows.length !== pack.skus.length) {
        warnings.push(`京东 SKU 行数 (${rows.length}) 与资料包 (${pack.skus.length}) 不一致`);
      }

      return {
        ok: rowResults.length > 0 && rowResults.every((r) => r.ok) && warnings.length === 0,
        tier: 'LOCAL_DOM',
        platform: this.platform,
        filledRows: rowResults.filter((r) => r.ok).length,
        totalExpectedRows: pack.skus.length,
        rowResults,
        warnings,
      };
    }, shopKey);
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
      if (!btn) return { ok: false, needsHuman: true, reason: `未找到京东「${roleLabel}」素材空间按钮` };
      safeClick(btn);
      return { ok: true };
    });
    if (!openRes.ok) return { ok: false, selectedCount: 0, missingMappings, needsHuman: true, reason: openRes.reason };

    const pickRes = await gate.runApiTrigger(shopKey, async () => {
      const modal = queryFirst(doc, JD_SELECTORS.publish.pickerModal) || doc;
      if (folderName) {
        const folders = queryAllFirst(modal, JD_SELECTORS.publish.pickerFolderItems);
        const fNode = folders.find(
          (n) => normalizeFolderName(n.textContent || n.getAttribute?.('data-folder-name') || '') === normalizeFolderName(folderName),
        );
        if (fNode) safeClick(fNode);
      }

      const items = queryAllFirst(modal, JD_SELECTORS.publish.pickerAssetItems);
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
        queryFirst(modal, JD_SELECTORS.publish.pickerConfirmBtn) ||
        findClickableByText(modal, [/^确定$/, /^确认选择$/]);
      if (confirmBtn && selectedCount > 0) safeClick(confirmBtn);
      return { ok: selectedCount > 0, selectedCount };
    });

    return { ok: pickRes.ok && missingMappings.length === 0, selectedCount: pickRes.selectedCount, missingMappings };
  }

  async injectImagesFromSpace(doc, rawPack, mappings, gate, shopKey = 'jd') {
    const guard = this._guardWritable(doc);
    if (guard.locked) return guard.result;

    const pack = normalizePack(rawPack);
    const bySha = indexMappingsBySha(mappings);
    const steps = [];

    const mainRes = await this._selectFromSpacePicker(doc, JD_SELECTORS.publish.openMainImagePickerBtn, pack.mainImages, bySha, pack.folderName, gate, shopKey, '主图');
    steps.push({ role: 'main', ...mainRes });

    let skuRes = { ok: true, selectedCount: 0, missingMappings: [] };
    if (pack.skuImages.length > 0) {
      skuRes = await this._selectFromSpacePicker(doc, JD_SELECTORS.publish.openSkuImagePickerBtn, pack.skuImages, bySha, pack.folderName, gate, shopKey, 'SKU图');
      steps.push({ role: 'sku', ...skuRes });
    }

    let detailRes = { ok: true, selectedCount: 0, missingMappings: [] };
    if (pack.detailImages.length > 0) {
      detailRes = await this._selectFromSpacePicker(doc, JD_SELECTORS.publish.openDetailImagePickerBtn, pack.detailImages, bySha, pack.folderName, gate, shopKey, '详情图');
      steps.push({ role: 'detail', ...detailRes });
    }

    return {
      ok: steps.every((s) => s.ok),
      tier: 'API_TRIGGER',
      platform: this.platform,
      injected: { main: mainRes.selectedCount, sku: skuRes.selectedCount, detail: detailRes.selectedCount },
      missingMappings: [...mainRes.missingMappings, ...skuRes.missingMappings, ...detailRes.missingMappings],
      steps,
    };
  }

  async injectVideosFromSpace(doc, rawPack, mappings, gate, shopKey = 'jd') {
    const guard = this._guardWritable(doc);
    if (guard.locked) return guard.result;

    const pack = normalizePack(rawPack);
    if (pack.videos.length === 0) {
      return { ok: true, tier: 'API_TRIGGER', platform: this.platform, injected: 0, skipped: true };
    }
    const bySha = indexMappingsBySha(mappings);
    const res = await this._selectFromSpacePicker(doc, JD_SELECTORS.publish.openVideoPickerBtn, pack.videos, bySha, pack.folderName, gate, shopKey, '主图视频');
    return { ok: res.ok, tier: 'API_TRIGGER', platform: this.platform, injected: res.selectedCount, missingMappings: res.missingMappings };
  }

  readbackDiff(doc, rawPack) {
    const pack = normalizePack(rawPack);
    const title = String(queryFirst(doc, JD_SELECTORS.publish.titleInput)?.value ?? '');
    const rows = queryAllFirst(doc, JD_SELECTORS.publish.skuRows);
    const skuRows = rows.map((row) => ({
      price: String(queryFirst(row, JD_SELECTORS.publish.skuPrice)?.value ?? ''),
      stock: String(queryFirst(row, JD_SELECTORS.publish.skuStock)?.value ?? ''),
      merchantCode: String(queryFirst(row, JD_SELECTORS.publish.skuMerchantCode)?.value ?? ''),
    }));

    return buildDiffReport(
      pack,
      {
        title,
        skuRows,
        mainImageCount: queryAllFirst(doc, JD_SELECTORS.publish.mainImageThumbs).length,
        skuImageCount: queryAllFirst(doc, JD_SELECTORS.publish.skuImageThumbs).length,
        detailImageCount: queryAllFirst(doc, JD_SELECTORS.publish.detailImageThumbs).length,
        videoCount: queryAllFirst(doc, JD_SELECTORS.publish.videoThumbs).length,
      },
      { includeSinglePrice: false },
    );
  }

  extractReceipt(doc, url = '') {
    const href = String(url || doc?.location?.href || '');
    const ctx = this.detectContext(doc, href);
    const params = parseUrlParams(href);
    const wareId = ctx.goodsId || params.get('wareId') || params.get('ware_id') || '';
    const draftId = ctx.draftId || params.get('draftId') || params.get('draft_id') || '';

    return {
      platform: this.platform,
      shopId: ctx.shopId,
      shopName: ctx.shopName,
      goodsId: wareId,
      wareId,
      draftId,
      listingState: ctx.listingState,
      pageUrl: href,
      statusHint: draftId ? 'draft_saved' : (wareId ? 'ware_recorded' : 'pending_manual_save'),
      extractedAt: new Date().toISOString(),
    };
  }
}

export function createJdAdapter() {
  return new JdAdapter();
}
