/**
 * 全屏商品资料库与三平台发布工作台（Extension Dashboard）
 *
 * 页面结构：
 * - 左侧导航：商品资料总览 / 三平台发布台账 / ✨ AI 能力与规范中心 / 系统与连接设置
 * - 单品深度维护 4-Tab：原始素材 / 三方平台 / 核心事实与 SKU / 版本与发布回执
 * - 所有本地请求经 Service Worker 代理（绝不暴露 Token 给第三方网页）
 * - 零 innerHTML，纯 el() 构建。
 */

import {
  API_BASE_URL,
  APP_NAME,
  CHAT_STREAM_PORT,
  DEFAULT_BRIDGE_URL,
  FEATURE_KEYS,
  GLOBAL_KB_PARTITION_ID,
  MSG,
  PLATFORM_URLS,
  UNASSIGNED_SHOP_KEY,
  UNASSIGNED_SHOP_LABEL,
  UNSET_BRAND_ID,
  hasFeature,
} from '../shared/protocol.js';
import {
  getFirstAllowedDashboardHash,
  getGroupedDashboardNavItems,
  getVisibleDashboardNavItems,
  getVisibleFeatureSpecs,
  getWorkspaceSubtitle,
  isDashboardViewAllowed,
  resolveLandingDashboardHash,
} from '../shared/feature_gate.js';
import { svgIcon } from '../shared/icons.js';
import { formatStreamStatusEvent } from '../shared/dify_tool_labels.js';
import {
  appendChildren,
  clearNode,
  el,
  isImeComposing,
  replaceChildrenStable,
  withScrollPreservation,
} from '../shared/dom_primitives.js';
import { renderAuthGateView, renderMustChangePasswordModal } from './components/auth_gate.js';
import { renderAdminPanel } from './components/admin_panel.js';
import { createCoverThumbLoader, resolveProductCoverSha256 } from '../shared/product_cover.js';
import {
  findAnyPlatformPendingState,
  findPlatformPendingState,
} from '../shared/platform_sync_notice.js';
import { openMediaLightbox } from './components/media_lightbox.js';
import { createProfitAnalyticsState, renderProfitAnalyticsView } from './components/profit_analytics.js';
import {
  ANALYTICS_SCENES,
  computeQuickDateRange,
  createAnalyticsChatState,
  renderAnalyticsChatPanel,
} from './components/analytics_chat.js';
import { renderDamGallery } from './components/dam_gallery.js';
import { renderPlatformPacks } from './components/platform_packs.js';
import { renderAiCenter } from './components/ai_center.js';
import { renderAiChat } from './components/ai_chat.js';
import { renderKbWorkbench } from './components/kb_workbench.js';
import { formatReleaseSize, triggerBase64FileDownload } from '../shared/extension_update.js';
import {
  chooseDefaultMergeDirection,
  renderProductMergeModal,
} from './components/product_merge_modal.js';
import {
  createBrandSelect,
  describeBrandPublishBehavior,
  findBrandById,
  formatBrandLabel,
  renderBrandBadge,
  renderBrandManagerModal,
} from './components/brand_select.js';
import {
  renderBatchAssignModal,
  renderBrandSuggestModal,
} from './components/brand_batch.js';

const MERCHANT_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{1,63}$/;
const rootEl = typeof document !== 'undefined' ? document.getElementById('dash-root') : null;

export function isManualProduct(prod) {
  return String(prod?.source_platform || '').trim().toLowerCase() === 'manual';
}

export function renderManualProductBadge(prod, { tag = false } = {}) {
  if (!isManualProduct(prod)) return null;
  return el(
    'span',
    {
      className: tag ? 'dash-tag tag-manual' : 'dash-meta-badge is-manual',
      title: '手工新建产品文件夹（可直接上传本地素材，后续也可一对一关联淘宝商品链接）',
    },
    '手工新建',
  );
}

export function renderDifyKbStatusBadge(prod, { tag = false } = {}) {
  const kb = prod?.dify_kb_status;
  if (!kb || typeof kb !== 'object') return null;
  const coreId = prod?.core_id || prod?.id || '';
  if (!kb.bound) {
    const cls = tag
      ? 'dash-tag tag-kb-unbound dash-kb-badge-btn'
      : 'dash-meta-badge is-kb-unbound dash-kb-badge-btn';
    return el(
      'button',
      {
        type: 'button',
        className: cls,
        title: kb.reason || '尚未绑定 Dify 知识库，点击前往配置',
        onClick: (e) => {
          e.stopPropagation();
          if (kb.status === 'unbound_no_brand' && coreId) {
            if (state.view === 'product_detail' && state.selectedCoreId === coreId) {
              state.detailTab = 'core';
              state.detailMode = 'view';
              render();
            } else {
              navigateTo(`#product/${encodeURIComponent(coreId)}/core`);
            }
          } else {
            navigateTo('#ai');
          }
        },
      },
      kb.label || '未绑定知识库',
    );
  }
  if (kb.status === 'error') {
    return el(
      'button',
      {
        type: 'button',
        className: tag
          ? 'dash-tag tag-kb-error dash-kb-badge-btn'
          : 'dash-meta-badge is-kb-error dash-kb-badge-btn',
        title: kb.reason || 'Dify 同步异常，点击检查配置',
        onClick: (e) => {
          e.stopPropagation();
          navigateTo('#ai');
        },
      },
      '知识库同步异常',
    );
  }
  if (kb.status === 'synced') {
    return el(
      'span',
      {
        className: tag ? 'dash-tag tag-kb-synced' : 'dash-meta-badge is-kb-synced',
        title: kb.reason || '已同步至对应品牌 Dify 知识库',
      },
      '知识库已同步',
    );
  }
  return el(
    'span',
    {
      className: tag ? 'dash-tag tag-kb-pending' : 'dash-meta-badge is-kb-pending',
      title: kb.reason || '已绑定品牌知识库，待同步',
    },
    '知识库待同步',
  );
}

const state = {
  view: 'products', // 'products' | 'product_detail' | 'publications' | 'chat' | 'ai' | 'admin' | 'settings'
  detailTab: 'dam', // 'dam' | 'packs' | 'core' | 'history'
  detailPlatform: 'pdd',
  detailMode: 'view', // 'view' | 'edit' (三平台资料包默认信息浏览页，点击编辑跳转编辑页面)
  selectedCoreId: null,
  auth: {
    checking: true,
    authenticated: false,
    user: null,
    tenant: null,
    features: {},
    feature_catalog: [],
    must_change_password: false,
  },
  health: null,
  healthError: '',
  bridgeSettings: { bridgeUrl: DEFAULT_BRIDGE_URL, hasToken: false, tokenMasked: '' },
  riskBreaks: {},
  extensionUpdate: null,
  extensionReleases: [],
  products: [],
  shops: [],
  brands: [],
  productSearch: '',
  productFilter: 'all',
  productShopFilter: 'all',
  productBrandFilter: 'all',
  selectedProductIds: new Set(),
  batchTargetBrandId: UNSET_BRAND_ID,
  lastBrandBatch: null, // { batch_id, updated_count, targetLabel, can_undo }
  brandManagerOpen: false,
  brandSuggestOpen: false,
  brandBatchConfirm: null, // { products, targetBrandId }
  kbPartitionId: GLOBAL_KB_PARTITION_ID,
  kbDocId: '',
  kbAskOpen: false,
  currentProduct: null,
  coreDirty: false,
  publications: [],
  pubPlatformFilter: 'all',
  notice: null,
  pendingPackNotice: null,
  pendingDamNotice: null,
  aiConfig: null,
  chat: {
    coreId: '',
    messages: [],
    sending: false,
    applyingBatchId: null,
    error: '',
    queue: [],
    queuePaused: false,
    pendingImages: [],
    draftInput: '',
  },
  deleteModal: null, // { coreId, title, sourceItemId, totalAssets, deleteFiles, deleting, error }
  mergeModal: null, // { sourceCoreId, targetCoreId, assetRoleMode, merging, error }
  createProductModal: null, // { title, model_code, specific_model, brand_id, source_shop_name, creating, error }
  profit: createProfitAnalyticsState(),
  analytics: createAnalyticsChatState(),
};

function confirmAction(message) {
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
    return window.confirm(message);
  }
  return true;
}

function confirmDiscardCoreDirty() {
  if (!state.coreDirty) return true;
  const ok = confirmAction('核心档案与 SKU 有未保存的修改，切换或离开将丢失这些更改。确认放弃修改吗？');
  if (ok) {
    state.coreDirty = false;
  }
  return ok;
}

function sendSw(type, payload = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, payload }, (resp) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(resp || { ok: false, error: '后台无响应' });
    });
  });
}

async function swOrThrow(type, payload = {}) {
  const res = await sendSw(type, payload);
  if (!res.ok) {
    const err = new Error(res.error || `请求失败 (${type})`);
    err.code = res.code || 'SW_ERROR';
    err.status = res.status || 0;
    err.payload = res.payload || null;
    throw err;
  }
  return res.data;
}

const localBlobUrlCache = new Map();

async function loadLocalMediaUrl(sha256) {
  const key = String(sha256 || '').trim();
  if (!key) return '';
  if (localBlobUrlCache.has(key)) return localBlobUrlCache.get(key);
  const promise = swOrThrow(MSG.MATERIAL_FILE_FETCH, { sha256: key })
    .then((file) => {
      if (!file?.base64) return '';
      const bin = atob(file.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        bytes[i] = bin.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: file.contentType || 'application/octet-stream' });
      const blobUrl = URL.createObjectURL(blob);
      localBlobUrlCache.set(key, blobUrl);
      return blobUrl;
    })
    .catch(() => {
      localBlobUrlCache.delete(key);
      return '';
    });
  localBlobUrlCache.set(key, promise);
  return promise;
}

const dashboardCoverThumbLoader = createCoverThumbLoader({
  fetchFile: (sha256, width) => sendSw(MSG.MATERIAL_FILE_FETCH, { sha256, w: width }),
});

let closeOpenRowMoreMenu = null;

function dismissOpenRowMoreMenu() {
  if (typeof closeOpenRowMoreMenu === 'function') {
    const fn = closeOpenRowMoreMenu;
    closeOpenRowMoreMenu = null;
    fn();
  }
}

function parseHashRoute() {
  const hash = String(window.location.hash || '').replace(/^#/, '');
  if (!hash || hash === 'products') {
    state.view = 'products';
    state.selectedCoreId = null;
    return;
  }
  if (hash === 'publications') {
    state.view = 'publications';
    return;
  }
  if (hash === 'profit') {
    state.view = 'profit';
    return;
  }
  if (hash === 'kb' || hash.startsWith('kb/')) {
    state.view = 'kb';
    const kbDocMatch = hash.match(/^kb\/([^/]+)\/doc\/([^/]+)$/);
    const kbAskMatch = hash.match(/^kb\/([^/]+)\/ask$/);
    const kbPartMatch = hash.match(/^kb\/([^/]+)$/);
    if (kbDocMatch) {
      state.kbPartitionId = decodeURIComponent(kbDocMatch[1]);
      state.kbDocId = decodeURIComponent(kbDocMatch[2]);
      state.kbAskOpen = false;
    } else if (kbAskMatch) {
      state.kbPartitionId = decodeURIComponent(kbAskMatch[1]);
      state.kbDocId = '';
      state.kbAskOpen = true;
    } else if (kbPartMatch) {
      state.kbPartitionId = decodeURIComponent(kbPartMatch[1]);
      state.kbDocId = '';
      state.kbAskOpen = false;
    } else {
      state.kbPartitionId = GLOBAL_KB_PARTITION_ID;
      state.kbDocId = '';
      state.kbAskOpen = false;
    }
    return;
  }
  if (hash === 'chat' || hash.startsWith('chat/')) {
    state.view = 'chat';
    const chatMatch = hash.match(/^chat\/([^/]+)$/);
    if (chatMatch) {
      state.chat.coreId = decodeURIComponent(chatMatch[1]);
    }
    return;
  }
  if (hash === 'ai') {
    state.view = 'ai';
    return;
  }
  if (hash === 'admin') {
    state.view = 'admin';
    return;
  }
  if (hash === 'settings') {
    state.view = 'settings';
    return;
  }
  const prodMatch = hash.match(/^product\/([^/]+)(?:\/([^/]+)(?:\/([^/]+)(?:\/([^/]+))?)?)?$/);
  if (prodMatch) {
    state.view = 'product_detail';
    state.selectedCoreId = decodeURIComponent(prodMatch[1]);
    if (prodMatch[2] && ['dam', 'packs', 'core', 'history'].includes(prodMatch[2])) {
      state.detailTab = prodMatch[2];
    } else if (!prodMatch[2]) {
      state.detailTab = 'dam';
    }
    if (prodMatch[3] && ['pdd', 'tb', 'jd'].includes(prodMatch[3])) {
      state.detailPlatform = prodMatch[3];
    }
    state.detailMode =
      state.detailTab === 'packs' && prodMatch[4] === 'edit' ? 'edit' : 'view';
    return;
  }
  state.view = '__unknown__';
}

function navigateTo(hash) {
  window.location.hash = hash;
}

async function refreshSystemStatus() {
  const [healthRes, cfgRes, riskRes, authRes] = await Promise.all([
    sendSw(MSG.HEALTH_CHECK),
    sendSw(MSG.GET_BRIDGE_SETTINGS),
    sendSw(MSG.RISK_GET_STATE),
    sendSw(MSG.AUTH_REFRESH_ME),
  ]);

  if (healthRes.ok) {
    state.health = healthRes.data;
    state.healthError = '';
  } else {
    state.health = null;
    state.healthError = healthRes.error || '本地服务未启动';
  }
  if (cfgRes.ok && cfgRes.data) {
    state.bridgeSettings = cfgRes.data;
  }
  state.riskBreaks = riskRes.ok ? riskRes.data?.breaks || {} : {};
  if (authRes.ok && authRes.data) {
    state.auth = { checking: false, ...authRes.data };
  } else {
    state.auth = {
      checking: false,
      authenticated: false,
      user: null,
      tenant: null,
      features: {},
      feature_catalog: [],
      must_change_password: false,
    };
  }
  if (state.health?.ok && state.auth.authenticated && !state.auth.must_change_password) {
    const updRes = await sendSw(MSG.EXTENSION_CHECK_UPDATE, { force: false });
    if (updRes?.ok && updRes.data) {
      state.extensionUpdate = updRes.data;
    }
    if (state.auth.user?.role === 'admin') {
      const listRes = await sendSw(MSG.EXTENSION_RELEASES_LIST);
      if (listRes?.ok && Array.isArray(listRes.data?.releases)) {
        state.extensionReleases = listRes.data.releases;
      }
    }
  } else {
    state.extensionUpdate = null;
    state.extensionReleases = [];
  }
}

function deriveShopOptionsFromProducts(products) {
  const counts = new Map();
  let otherCount = 0;
  for (const prod of products || []) {
    const name = String(prod?.source_shop_name || '').trim();
    if (!name) {
      otherCount += 1;
    } else {
      counts.set(name, (counts.get(name) || 0) + 1);
    }
  }
  const items = Array.from(counts.entries())
    .sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'))
    .map(([name, count]) => ({ key: name, label: name, count, is_other: false }));
  items.push({
    key: UNASSIGNED_SHOP_KEY,
    label: UNASSIGNED_SHOP_LABEL,
    count: otherCount,
    is_other: true,
  });
  return items;
}

async function loadBrands() {
  const res = await sendSw(MSG.BRANDS_LIST, { include_archived: true });
  if (res.ok && Array.isArray(res.data)) {
    state.brands = res.data;
  }
}

async function handleCreateBrand(payload) {
  const created = await swOrThrow(MSG.BRAND_CREATE, payload);
  await loadBrands();
  return created;
}

async function handleUpdateBrand(payload) {
  const updated = await swOrThrow(MSG.BRAND_UPDATE, payload);
  await loadBrands();
  if (state.view === 'products') {
    await loadProducts();
  } else if (state.view === 'product_detail') {
    await loadCurrentProduct();
  }
  return updated;
}

async function handleDeleteBrand(brandId) {
  const removed = await swOrThrow(MSG.BRAND_DELETE, { brand_id: brandId });
  await loadBrands();
  return removed;
}

async function handleUndoBrandBatch() {
  const batchId = state.lastBrandBatch?.batch_id;
  if (!batchId) return;
  try {
    const undone = await swOrThrow(MSG.PRODUCT_BRAND_BATCH_UNDO, { batch_id: batchId });
    state.lastBrandBatch = null;
    state.notice = { tone: 'ok', text: `已撤销批量品牌修改，恢复 ${undone?.restored_count ?? 0} 款商品原品牌。` };
    await Promise.all([loadBrands(), loadProducts()]);
  } catch (err) {
    state.notice = { tone: 'err', text: `撤销失败：${err?.message || err}` };
  }
  render();
}

async function loadProducts() {
  const query = {
    search: state.productSearch.trim(),
    status: state.productFilter === 'all' ? '' : state.productFilter,
    shop: state.productShopFilter === 'all' ? '' : state.productShopFilter,
    brand: state.productBrandFilter === 'all' ? '' : state.productBrandFilter,
  };
  const [res, shopsRes, brandsRes] = await Promise.all([
    sendSw(MSG.PRODUCTS_LIST, query),
    sendSw(MSG.SHOPS_LIST),
    sendSw(MSG.BRANDS_LIST, { include_archived: true }),
  ]);
  if (res.ok) {
    const raw = res.data;
    state.products = Array.isArray(raw) ? raw : raw?.items || raw?.products || [];
    const visibleIds = new Set(state.products.map((p) => p.core_id || p.id));
    for (const cid of [...state.selectedProductIds]) {
      if (!visibleIds.has(cid)) state.selectedProductIds.delete(cid);
    }
  } else {
    state.products = [];
    state.selectedProductIds.clear();
  }
  if (shopsRes.ok && Array.isArray(shopsRes.data)) {
    state.shops = shopsRes.data;
  } else if (state.productShopFilter === 'all') {
    state.shops = deriveShopOptionsFromProducts(state.products);
  }
  if (brandsRes.ok && Array.isArray(brandsRes.data)) {
    state.brands = brandsRes.data;
  }
}

function authFingerprint(auth) {
  return JSON.stringify({
    a: Boolean(auth?.authenticated),
    u: auth?.user?.user_id || '',
    t: auth?.user?.tenant_id || '',
    r: auth?.user?.role || '',
    m: Boolean(auth?.must_change_password),
    f: auth?.features || {},
  });
}

function resetTenantUiState() {
  state.products = [];
  state.shops = [];
  state.brands = [];
  state.selectedProductIds = new Set();
  state.lastBrandBatch = null;
  state.brandManagerOpen = false;
  state.brandSuggestOpen = false;
  state.brandBatchConfirm = null;
  state.kbPartitionId = GLOBAL_KB_PARTITION_ID;
  state.kbDocId = '';
  state.kbAskOpen = false;
  state.currentProduct = null;
  state.coreDirty = false;
  state.publications = [];
  state.notice = null;
  state.pendingPackNotice = null;
  state.pendingDamNotice = null;
  state.aiConfig = null;
  state.difyChat = null;
  state.chat = {
    coreId: '',
    messages: [],
    sending: false,
    applyingBatchId: null,
    error: '',
    queue: [],
    queuePaused: false,
    pendingImages: [],
    draftInput: '',
  };
  state.deleteModal = null;
  state.mergeModal = null;
  state.createProductModal = null;
  state.profit = createProfitAnalyticsState();
  state.analytics = createAnalyticsChatState();
  for (const promise of localBlobUrlCache.values()) {
    void Promise.resolve(promise)
      .then((u) => {
        if (typeof u === 'string' && u.startsWith('blob:') && typeof URL !== 'undefined') {
          URL.revokeObjectURL(u);
        }
      })
      .catch(() => {});
  }
  localBlobUrlCache.clear();
  if (typeof dashboardCoverThumbLoader?.revokeAll === 'function') {
    dashboardCoverThumbLoader.revokeAll();
  }
}

function syncDetailPacksTabBadge() {
  if (typeof document === 'undefined') return;
  const tabBtn = document.querySelector('.dash-tab[data-tab-key="packs"]');
  if (!tabBtn) return;
  const pending = findAnyPlatformPendingState(state.currentProduct);
  tabBtn.classList?.toggle('has-update-alert', pending.needsSync);
  const existing = tabBtn.querySelector('.dash-tab-badge');
  if (pending.needsSync) {
    if (existing) {
      existing.textContent = pending.badgeText;
      existing.title = pending.summaryText;
    } else {
      tabBtn.appendChild(
        el(
          'span',
          { className: 'dash-tab-badge is-warn', title: pending.summaryText },
          pending.badgeText,
        ),
      );
    }
  } else if (existing) {
    existing.remove();
  }
}

let productLoadSeq = 0;

async function loadCurrentProduct() {
  const reqSeq = ++productLoadSeq;
  const reqCoreId = state.selectedCoreId;
  if (!reqCoreId) {
    state.currentProduct = null;
    return false;
  }
  const tasks = [sendSw(MSG.PRODUCT_DETAIL, { core_id: reqCoreId })];
  if (hasFeature(state.auth, FEATURE_KEYS.DATA_CAPTURE)) {
    tasks.push(loadBrands());
  }
  const [res] = await Promise.all(tasks);
  // 丢弃过期或跨商品切页后的慢响应，避免覆写当前详情态
  if (reqSeq !== productLoadSeq || state.selectedCoreId !== reqCoreId) {
    return false;
  }
  state.currentProduct = res.ok ? res.data : null;
  if (!res.ok) {
    state.notice = { tone: 'err', text: `加载商品详情失败：${res.error}` };
  }
  syncDetailPacksTabBadge();
  return true;
}

async function loadPublications() {
  const res = await sendSw(MSG.PUBLICATIONS_LIST, {
    platform: state.pubPlatformFilter === 'all' ? '' : state.pubPlatformFilter,
  });
  if (res.ok) {
    const raw = res.data;
    state.publications = Array.isArray(raw) ? raw : raw?.items || raw?.publications || [];
  } else {
    state.publications = [];
  }
}

async function loadAiConfig() {
  const res = await sendSw(MSG.AI_CONFIG_GET);
  state.aiConfig = res.ok ? res.data : null;
}

async function refreshRouteData() {
  state.notice = null;
  await refreshSystemStatus();
  if (!state.auth.authenticated || state.auth.must_change_password) {
    render();
    return;
  }
  // 首次进入、空路由、未知路由或当前路由未授权时，自动跳转到该用户的第一个已开通模块
  const landingHash = resolveLandingDashboardHash(state.view, window.location.hash, state.auth);
  if (landingHash) {
    if (window.location.hash !== landingHash) {
      if (window.history?.replaceState) {
        window.history.replaceState(null, '', landingHash);
        parseHashRoute();
      } else {
        navigateTo(landingHash);
        return;
      }
    } else if (!isDashboardViewAllowed(state.view, state.auth)) {
      parseHashRoute();
    }
  }
  if (!isDashboardViewAllowed(state.view, state.auth)) {
    render();
    return;
  }
  if (state.view === 'products') {
    await loadProducts();
  } else if (state.view === 'product_detail') {
    await loadCurrentProduct();
  } else if (state.view === 'publications') {
    await loadPublications();
  } else if (state.view === 'kb') {
    await Promise.all([loadBrands(), loadProducts()]);
  } else if (state.view === 'ai') {
    if (hasFeature(state.auth, FEATURE_KEYS.DATA_CAPTURE)) {
      await loadBrands();
    }
  } else if (state.view === 'chat') {
    const tasks = [loadAiConfig()];
    if (hasFeature(state.auth, FEATURE_KEYS.DATA_CAPTURE)) tasks.push(loadProducts());
    if (hasFeature(state.auth, FEATURE_KEYS.DATA_ANALYTICS)) tasks.push(loadAnalyticsContext());
    await Promise.all(tasks);
  } else if (state.view === 'profit') {
    await loadProfitData();
  }
  render();
}

function readDashboardFileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      const comma = s.indexOf(',');
      resolve(comma >= 0 ? s.slice(comma + 1) : s);
    };
    reader.onerror = () => reject(new Error('读取本地文件失败'));
    reader.readAsDataURL(file);
  });
}

let profitLoadSeq = 0;

async function loadProfitData() {
  const seq = ++profitLoadSeq;
  const ps = state.profit;
  ps.loading = true;
  ps.error = '';
  render();
  const [ovRes, costsRes] = await Promise.all([
    sendSw(MSG.FINANCE_OVERVIEW, {}),
    sendSw(MSG.FINANCE_COSTS_LIST, {}),
  ]);
  if (seq !== profitLoadSeq) return;
  if (ovRes.ok) {
    ps.overview = ovRes.data;
    const shops = (ovRes.data?.shops || []).filter(
      (s) => ps.platformFilter === 'all' || s.platform === ps.platformFilter,
    );
    if (!ps.shopKey || !shops.some((s) => s.shop_key === ps.shopKey)) {
      ps.shopKey = shops[0]?.shop_key || '';
      ps.defaultsDraft = null;
      ps.startDate = '';
      ps.endDate = '';
    }
    if (!ps.importShopKey && ps.shopKey) {
      const activeShop = shops.find((s) => s.shop_key === ps.shopKey);
      if (activeShop) {
        ps.importPlatform = activeShop.platform;
        ps.importShopKey = activeShop.shop_key;
      }
    }
  } else {
    ps.error = ovRes.error || '加载经营概览失败';
  }
  if (costsRes.ok && Array.isArray(costsRes.data)) {
    ps.costs = costsRes.data;
  }
  if (ps.shopKey) {
    const anRes = await sendSw(MSG.FINANCE_ANALYSIS, {
      shop_key: ps.shopKey,
      include_pending: ps.includePendingRefunds === false ? '0' : '1',
      ...(ps.startDate ? { start: ps.startDate } : {}),
      ...(ps.endDate ? { end: ps.endDate } : {}),
    });
    if (seq !== profitLoadSeq) return;
    if (anRes.ok) {
      ps.analysis = anRes.data;
      if (!ps.startDate && anRes.data?.range?.start) ps.startDate = anRes.data.range.start;
      if (!ps.endDate && anRes.data?.range?.end) ps.endDate = anRes.data.range.end;
      if (!ps.defaultsDraft && anRes.data?.shop_defaults) {
        ps.defaultsDraft = { ...anRes.data.shop_defaults };
      }
      const compRes = await sendSw(MSG.ANALYTICS_COMPLETENESS, {
        shop_key: ps.shopKey,
        start: ps.startDate || anRes.data?.range?.start || '',
        end: ps.endDate || anRes.data?.range?.end || '',
        scene: 'brief',
      });
      if (seq === profitLoadSeq) {
        ps.completeness = compRes.ok ? compRes.data : null;
      }
    } else {
      ps.analysis = null;
      ps.completeness = null;
      ps.error = anRes.error || '利润计算失败';
    }
  } else {
    ps.analysis = null;
    ps.completeness = null;
  }
  if (seq !== profitLoadSeq) return;
  ps.loading = false;
  render();
  if (isRegionSubViewActive(ps) && ps.shopKey) {
    void loadRegionData();
  }
  if (ps.tab === 'costs' && (ps.costCatalogShopKey || ps.shopKey)) {
    void loadCostCatalog(ps.costCatalogShopKey || ps.shopKey, { preserveSelection: true });
  }
}

function isRegionSubViewActive(ps) {
  return (
    ps.tab === 'region' ||
    (ps.tab === 'sales' && ps.salesSubTab === 'region') ||
    (ps.tab === 'aftersales' && ps.aftersalesSubTab === 'region')
  );
}

function isRegionDataStale(ps) {
  const rd = ps.regionData;
  if (!rd) return true;
  if (ps.startDate && rd.range?.start && rd.range.start !== ps.startDate) return true;
  if (ps.endDate && rd.range?.end && rd.range.end !== ps.endDate) return true;
  const wantPending = ps.includePendingRefunds !== false;
  if (rd.filter && typeof rd.filter.include_pending_refunds === 'boolean' && rd.filter.include_pending_refunds !== wantPending) {
    return true;
  }
  return false;
}

let costCatalogLoadSeq = 0;

function syncCostFormPricesFromSkus(ps, item, selectedKeys, { onlyWhenEmpty = false } = {}) {
  if (!item) return;
  if (onlyWhenEmpty && String(ps.costForm?.unit_cost ?? '').trim() !== '') return;
  const keySet = new Set(selectedKeys || []);
  const matched = (item.skus || []).filter((sk) => keySet.has(sk.cost_key));
  if (matched.length === 1 && matched[0].current_cost) {
    const cc = matched[0].current_cost;
    ps.costForm = {
      ...ps.costForm,
      unit_cost: cc.unit_cost ?? '',
      shipping_cost: cc.shipping_cost ?? '',
      platform_fee_rate: cc.platform_fee_rate ?? '',
    };
    return;
  }
  if (!onlyWhenEmpty) {
    ps.costForm = {
      ...ps.costForm,
      unit_cost: '',
      shipping_cost: '',
      platform_fee_rate: '',
    };
  }
}

function selectCatalogTarget(ps, { preferredItemId = '', preferredCostKey = '', preserveSelection = false } = {}) {
  const items = ps.costCatalog?.items || [];
  if (!items.length) {
    ps.costSelectedItemId = '';
    ps.costSelectedSkuKeys = [];
    return false;
  }
  let targetItem = null;
  if (preferredItemId) {
    targetItem = items.find((it) => it.item_id === preferredItemId) || null;
  }
  if (!targetItem && preferredCostKey) {
    targetItem = items.find((it) => (it.skus || []).some((sk) => sk.cost_key === preferredCostKey)) || null;
  }
  if (!targetItem && preserveSelection && ps.costSelectedItemId) {
    targetItem = items.find((it) => it.item_id === ps.costSelectedItemId) || null;
  }
  const exactMatched = Boolean(targetItem && (preferredItemId || preferredCostKey));
  if (!targetItem) {
    targetItem = items[0];
  }
  ps.costSelectedItemId = targetItem.item_id;
  const skus = targetItem.skus || [];
  const validSet = new Set(skus.map((sk) => sk.cost_key));

  if (preferredCostKey && validSet.has(preferredCostKey)) {
    ps.costSelectedSkuKeys = [preferredCostKey];
    syncCostFormPricesFromSkus(ps, targetItem, ps.costSelectedSkuKeys, { onlyWhenEmpty: false });
  } else if (preserveSelection) {
    const kept = (ps.costSelectedSkuKeys || []).filter((k) => validSet.has(k));
    if (kept.length) {
      ps.costSelectedSkuKeys = kept;
    } else {
      const missingKeys = skus.filter((sk) => !sk.configured).map((sk) => sk.cost_key);
      ps.costSelectedSkuKeys = missingKeys.length ? missingKeys : skus.slice(0, 1).map((sk) => sk.cost_key);
    }
  } else {
    const missingKeys = skus.filter((sk) => !sk.configured).map((sk) => sk.cost_key);
    ps.costSelectedSkuKeys = missingKeys.length ? missingKeys : skus.slice(0, 1).map((sk) => sk.cost_key);
    syncCostFormPricesFromSkus(ps, targetItem, ps.costSelectedSkuKeys, { onlyWhenEmpty: false });
  }
  return exactMatched;
}

async function loadCostCatalog(shopKey, { preferredItemId = '', preferredCostKey = '', preserveSelection = false } = {}) {
  const ps = state.profit;
  const targetShopKey = shopKey || ps.costCatalogShopKey || ps.shopKey || ps.overview?.shops?.[0]?.shop_key || '';
  ps.costCatalogShopKey = targetShopKey;
  if (!targetShopKey) {
    ps.costCatalog = null;
    ps.costCatalogLoading = false;
    ps.costCatalogError = '';
    ps.costSelectedItemId = '';
    ps.costSelectedSkuKeys = [];
    render();
    return false;
  }
  const seq = ++costCatalogLoadSeq;
  ps.costCatalogLoading = true;
  ps.costCatalogError = '';
  render();
  const res = await sendSw(MSG.FINANCE_COST_CATALOG, { shop_key: targetShopKey });
  if (seq !== costCatalogLoadSeq) return false;
  ps.costCatalogLoading = false;
  let matched = false;
  if (res.ok) {
    ps.costCatalog = res.data;
    ps.costCatalogError = '';
    matched = selectCatalogTarget(ps, { preferredItemId, preferredCostKey, preserveSelection });
  } else {
    ps.costCatalog = null;
    ps.costCatalogError = `加载店铺商品与 SKU 目录失败：${res.error || '未知错误'}`;
  }
  render();
  return matched;
}

let regionLoadSeq = 0;

async function loadRegionData() {
  const ps = state.profit;
  if (!ps.shopKey) {
    ps.regionData = null;
    ps.regionError = '';
    ps.regionLoading = false;
    render();
    return;
  }
  const seq = ++regionLoadSeq;
  ps.regionLoading = true;
  ps.regionError = '';
  render();
  const res = await sendSw(MSG.FINANCE_REGIONS, {
    shop_key: ps.shopKey,
    include_pending: ps.includePendingRefunds === false ? '0' : '1',
    level: ps.regionLevel || 'province',
    ...(ps.startDate ? { start: ps.startDate } : {}),
    ...(ps.endDate ? { end: ps.endDate } : {}),
    ...(ps.regionProvince ? { province: ps.regionProvince } : {}),
    ...(ps.regionCity ? { city: ps.regionCity } : {}),
    ...(ps.regionItemId ? { item_id: ps.regionItemId } : {}),
  });
  if (seq !== regionLoadSeq) return;
  ps.regionLoading = false;
  if (res.ok) {
    ps.regionData = res.data;
    ps.regionError = '';
  } else {
    ps.regionError = res.error || '地域数据加载失败';
  }
  render();
}

async function runFinanceFileImport({ dryRun }) {
  const ps = state.profit;
  if (!ps.importFile) return;
  if (!ps.importShopKey && !String(ps.importShopName || '').trim()) {
    ps.importError = '请先选择已有店铺，或输入归属店铺名称';
    render();
    return;
  }
  ps.importLoading = true;
  ps.importError = '';
  if (dryRun) ps.importResult = null;
  render();
  const res = await sendSw(MSG.FINANCE_IMPORT_FILE, {
    platform: ps.importPlatform,
    shop_key: ps.importShopKey,
    shop_name: ps.importShopKey ? '' : String(ps.importShopName || '').trim(),
    kind: ps.importKind,
    fileBase64: ps.importFile.fileBase64,
    filename: ps.importFile.filename,
    contentType: ps.importFile.contentType,
    dry_run: Boolean(dryRun),
    ...(!dryRun && ps.importCoverageStart ? { coverage_start: ps.importCoverageStart } : {}),
    ...(!dryRun && ps.importCoverageEnd ? { coverage_end: ps.importCoverageEnd } : {}),
  });
  ps.importLoading = false;
  if (!res.ok) {
    ps.importError = `导入失败：${res.error || '未知错误'}`;
    if (dryRun) ps.importPreview = null;
    render();
    return;
  }
  if (dryRun) {
    ps.importPreview = res.data;
    ps.importResult = null;
    const firstSheet = res.data?.sheets?.[0];
    ps.importCoverageStart = firstSheet?.date_start || '';
    ps.importCoverageEnd = firstSheet?.date_end || '';
    render();
  } else {
    ps.importResult = res.data;
    ps.importPreview = null;
    ps.importFile = null;
    ps.importCoverageStart = '';
    ps.importCoverageEnd = '';
    ps.aiSummary = null;
    if (res.data?.shop?.shop_key) {
      ps.shopKey = res.data.shop.shop_key;
      if (ps.platformFilter !== 'all' && res.data.platform && ps.platformFilter !== res.data.platform) {
        ps.platformFilter = res.data.platform;
      }
      ps.defaultsDraft = null;
      ps.startDate = '';
      ps.endDate = '';
    }
    await loadProfitData();
  }
}

let analyticsCompSeq = 0;
let analyticsChatSeq = 0;
let aiSummarySeq = 0;
let datasourceDirty = false;

async function saveShopGrossMarginRate(shopKey, pct) {
  if (!shopKey) return;
  const raw = String(pct ?? '').trim();
  if (!raw) return;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 100) return;
  const rate = Math.round(num * 100) / 10000;
  state.profit.defaultsSaving = true;
  state.analytics.marginSaving = true;
  render();
  const res = await sendSw(MSG.FINANCE_SHOP_DEFAULTS_SAVE, {
    shop_key: shopKey,
    default_gross_margin_rate: rate,
  });
  state.profit.defaultsSaving = false;
  state.analytics.marginSaving = false;
  if (!res.ok) {
    const msg = `保存默认毛利率失败：${res.error || '未知错误'}`;
    if (state.view === 'profit') state.profit.notice = { tone: 'err', text: msg };
    else state.analytics.error = msg;
    render();
    return;
  }
  state.analytics.defaultGrossMarginRate = Number(res.data?.default_gross_margin_rate ?? rate);
  state.analytics.conversationKey = '';
  state.profit.aiSummary = null;
  if (state.profit.shopKey === shopKey) {
    state.profit.defaultsDraft = { ...(state.profit.defaultsDraft || {}), ...res.data };
  }
  if (state.view === 'profit') {
    state.profit.notice = { tone: 'ok', text: `默认毛利率已更新为 ${(rate * 100).toFixed(0)}%，利润已自动重算` };
    await loadProfitData();
  } else {
    await loadAnalyticsContext();
    render();
  }
}

async function loadAnalyticsContext({ forceRefreshOverview = false } = {}) {
  const ana = state.analytics;
  if (forceRefreshOverview || !state.profit.overview) {
    const ovRes = await sendSw(MSG.FINANCE_OVERVIEW, {});
    if (ovRes.ok) state.profit.overview = ovRes.data;
  }
  const shops = state.profit.overview?.shops || [];
  if (!ana.shopKey || !shops.some((s) => s.shop_key === ana.shopKey)) {
    ana.shopKey = state.profit.shopKey || shops[0]?.shop_key || '';
  }
  const sameShopAsProfit = Boolean(ana.shopKey && state.profit.shopKey && ana.shopKey === state.profit.shopKey);
  if (sameShopAsProfit && !ana.startDate && state.profit.startDate) ana.startDate = state.profit.startDate;
  if (sameShopAsProfit && !ana.endDate && state.profit.endDate) ana.endDate = state.profit.endDate;
  if (!ana.shopKey) {
    ana.completeness = null;
    return;
  }
  const seq = ++analyticsCompSeq;
  ana.completenessLoading = true;
  ana.completenessError = '';
  const compRes = await sendSw(MSG.ANALYTICS_COMPLETENESS, {
    shop_key: ana.shopKey,
    ...(ana.startDate ? { start: ana.startDate } : {}),
    ...(ana.endDate ? { end: ana.endDate } : {}),
    scene: ana.scene || 'brief',
  });
  if (seq !== analyticsCompSeq) return;
  ana.completenessLoading = false;
  if (compRes.ok) {
    ana.completeness = compRes.data;
    if (!ana.startDate && compRes.data?.range_start) ana.startDate = compRes.data.range_start;
    if (!ana.endDate && compRes.data?.range_end) ana.endDate = compRes.data.range_end;
    if (typeof compRes.data?.default_gross_margin_rate === 'number') {
      ana.defaultGrossMarginRate = compRes.data.default_gross_margin_rate;
    }
  } else if (compRes.error !== 'route_not_found') {
    ana.completenessError = compRes.error || '数据完整性检查失败';
  }
}

let activeAnalyticsStreamStop = null;

function streamChatViaPort(channel, payload, { onEvent, onAbortHandle } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof chrome === 'undefined' || typeof chrome.runtime?.connect !== 'function') {
      reject(new Error('STREAM_PORT_UNAVAILABLE'));
      return;
    }
    const port = chrome.runtime.connect({ name: CHAT_STREAM_PORT });
    let settled = false;
    let lastDone = null;
    const finishOk = (val) => {
      if (settled) return;
      settled = true;
      try {
        port.disconnect();
      } catch {
        // ignore
      }
      resolve(val);
    };
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      try {
        port.disconnect();
      } catch {
        // ignore
      }
      reject(err instanceof Error ? err : new Error(String(err || '流式请求失败')));
    };

    onAbortHandle?.(() => {
      finishOk(lastDone || { aborted: true });
    });

    port.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'error') {
        finishErr(new Error(msg.message || '流式请求失败'));
        return;
      }
      if (msg.type === 'stream_closed') {
        finishOk(lastDone || {});
        return;
      }
      onEvent?.(msg);
      if (msg.type === 'done') {
        lastDone = msg;
        finishOk(msg);
      }
    });
    port.onDisconnect.addListener(() => {
      if (!settled) {
        finishOk(lastDone || {});
      }
    });
    port.postMessage({ channel, payload });
  });
}

function stopActiveAnalyticsStream() {
  if (activeAnalyticsStreamStop) {
    try {
      activeAnalyticsStreamStop();
    } catch {
      // ignore
    }
    activeAnalyticsStreamStop = null;
  }
  const ana = state.analytics;
  if (!ana) return;
  const last = ana.messages[ana.messages.length - 1];
  if (last && last.streaming) {
    last.streaming = false;
    last.streamStatus = '';
    if (!last.answer_md) last.answer_md = '（已手动停止生成）';
  }
  ana.sending = false;
  ana.streamStatus = '';
  render();
}

async function sendAnalyticsQuestion(questionText, sceneOverride = null) {
  const ana = state.analytics;
  const q = String(questionText ?? ana.draft ?? '').trim();
  if (!q || !ana.shopKey || ana.sending) return;
  const seq = ++analyticsChatSeq;
  const activeScene = sceneOverride || ana.scene || 'free';
  ana.scene = activeScene;
  const sceneObj = ANALYTICS_SCENES.find((s) => s.key === activeScene);
  ana.messages.push({ role: 'user', text: q, scene: activeScene, sceneLabel: sceneObj?.label || activeScene });
  ana.draft = '';
  ana.sending = true;
  ana.streamStatus = '正在连接经营分析…';
  ana.error = '';

  const history = ana.conversationKey
    ? ana.messages
        .slice(0, -1)
        .slice(-8)
        .map((m) => ({ role: m.role, content: m.role === 'user' ? m.text : m.answer_md || m.text || '' }))
    : [];

  const reqPayload = {
    shop_key: ana.shopKey,
    question: q,
    scene: activeScene,
    include_pending: Boolean(state.profit?.includePending),
    ...(ana.startDate ? { start: ana.startDate } : {}),
    ...(ana.endDate ? { end: ana.endDate } : {}),
    ...(ana.conversationKey ? { conversation_key: ana.conversationKey } : {}),
    history,
  };

  // 优先走 SSE 流式端口，不可用或老后端 404 时平滑回退原有非流式接口
  if (typeof chrome !== 'undefined' && typeof chrome.runtime?.connect === 'function') {
    const streamMsg = {
      role: 'assistant',
      answer_md: '',
      completeness: null,
      citations: [],
      tool_traces: [],
      violations: [],
      range: null,
      range_source: 'page',
      engine: 'byok',
      data_version: '',
      streaming: true,
      streamStatus: '正在连接经营分析…',
    };
    ana.messages.push(streamMsg);
    render();

    let receivedAny = false;
    try {
      await streamChatViaPort('analytics', reqPayload, {
        onAbortHandle: (fn) => {
          activeAnalyticsStreamStop = fn;
        },
        onEvent: (ev) => {
          if (seq !== analyticsChatSeq) return;
          receivedAny = true;
          if (ev.type === 'meta') {
            if (ev.completeness) ana.completeness = ev.completeness;
            if (ev.range) streamMsg.range = ev.range;
            if (ev.range_source) streamMsg.range_source = ev.range_source;
            if (ev.data_version) {
              ana.dataVersion = ev.data_version;
              streamMsg.data_version = ev.data_version;
            }
            render();
          } else if (ev.type === 'status') {
            ana.streamStatus = formatStreamStatusEvent(ev);
            streamMsg.streamStatus = ana.streamStatus;
            render();
          } else if (ev.type === 'tool_trace') {
            streamMsg.tool_traces.push(ev);
            render();
          } else if (ev.type === 'delta') {
            streamMsg.answer_md += String(ev.text || '');
            streamMsg.streamStatus = '流式生成中…';
            render();
          } else if (ev.type === 'replace') {
            streamMsg.answer_md = String(ev.text || '');
            render();
          } else if (ev.type === 'done') {
            if (ev.conversation_key) ana.conversationKey = ev.conversation_key;
            if (ev.data_version) ana.dataVersion = ev.data_version;
            if (ev.completeness) ana.completeness = ev.completeness;
            streamMsg.answer_md = ev.answer_md || streamMsg.answer_md;
            streamMsg.completeness = ev.completeness || streamMsg.completeness;
            streamMsg.citations = ev.citations || [];
            if (Array.isArray(ev.tool_traces) && ev.tool_traces.length) {
              streamMsg.tool_traces = ev.tool_traces;
            }
            streamMsg.violations = ev.violations || [];
            streamMsg.range = ev.range || streamMsg.range;
            streamMsg.range_source = ev.range_source || streamMsg.range_source;
            streamMsg.engine = ev.engine || streamMsg.engine;
            streamMsg.data_version = ev.data_version || streamMsg.data_version;
            streamMsg.streaming = false;
            streamMsg.streamStatus = '';
            render();
          }
        },
      });
      if (seq !== analyticsChatSeq) return;
      activeAnalyticsStreamStop = null;
      streamMsg.streaming = false;
      streamMsg.streamStatus = '';
      ana.sending = false;
      ana.streamStatus = '';
      render();
      return;
    } catch (streamErr) {
      activeAnalyticsStreamStop = null;
      if (seq !== analyticsChatSeq) return;
      if (receivedAny) {
        streamMsg.streaming = false;
        streamMsg.streamStatus = '';
        ana.sending = false;
        ana.streamStatus = '';
        ana.error = `分析流中断：${streamErr?.message || '未知错误'}`;
        render();
        return;
      }
      // 未收到任何数据（如旧版服务端未支持 /stream）：移除占位消息，平滑回退非流式接口
      const idx = ana.messages.indexOf(streamMsg);
      if (idx >= 0) ana.messages.splice(idx, 1);
    }
  }

  render();
  const res = await sendSw(MSG.ANALYTICS_CHAT, {
    ...reqPayload,
    include_pending: Boolean(state.profit?.includePending),
  });
  if (seq !== analyticsChatSeq) return;
  ana.sending = false;
  ana.streamStatus = '';
  if (!res.ok) {
    ana.error = `分析请求失败：${res.error || '未知错误'}`;
    render();
    return;
  }
  const data = res.data || {};
  if (data.conversation_key) ana.conversationKey = data.conversation_key;
  if (data.data_version) ana.dataVersion = data.data_version;
  if (data.completeness) ana.completeness = data.completeness;
  ana.messages.push({
    role: 'assistant',
    answer_md: data.answer_md || '',
    completeness: data.completeness || null,
    citations: data.citations || [],
    tool_traces: data.tool_traces || [],
    violations: data.violations || [],
    range: data.range || null,
    range_source: data.range_source || 'page',
    engine: data.engine || '',
    data_version: data.data_version || '',
  });
  render();
}

function handleFixAnalyticsGap(gap) {
  const srcId = String(gap?.action_source_id || '').trim();
  if (srcId === 'costs') {
    state.profit.tab = 'costs';
    if (state.view === 'profit') render();
    else navigateTo('#profit');
    if (state.profit.costCatalogShopKey || state.profit.shopKey) {
      void loadCostCatalog(state.profit.costCatalogShopKey || state.profit.shopKey, { preserveSelection: true });
    }
    return;
  }
  if (srcId) {
    const activeShopKey = state.view === 'profit' ? state.profit.shopKey : state.analytics.shopKey;
    const knownShops = state.profit.overview?.shops || [];
    const activeShop = knownShops.find((s) => s?.shop_key === activeShopKey) || null;
    void sendSw(MSG.DATASOURCE_OPEN_PAGE, {
      source_id: srcId,
      ...(gap?.suggested_start ? { suggested_start: gap.suggested_start } : {}),
      ...(gap?.suggested_end ? { suggested_end: gap.suggested_end } : {}),
      ...(activeShopKey ? { shop_key: activeShopKey } : {}),
      ...(activeShop?.shop_name ? { shop_name: activeShop.shop_name } : {}),
      ...(activeShop?.shop_id ? { shop_id: activeShop.shop_id } : {}),
    });
    return;
  }
  state.profit.tab = 'import';
  if (state.view === 'profit') render();
  else navigateTo('#profit');
}

function renderProfitView() {
  const ps = state.profit;
  return renderProfitAnalyticsView({
    state: ps,
    callbacks: {
      onTabChange: (tab) => {
        ps.tab = tab;
        ps.notice = null;
        if (tab === 'sales' && ps.salesSubTab === 'region') {
          ps.regionSortBy = 'effective_gmv';
          ps.regionQuickFilter = 'all';
        } else if (tab === 'aftersales' && ps.aftersalesSubTab === 'region') {
          ps.regionSortBy = 'post_ship_return_rate';
        }
        render();
        if (isRegionSubViewActive(ps) && ps.shopKey && isRegionDataStale(ps)) {
          void loadRegionData();
        }
        if (tab === 'costs' && (ps.costCatalogShopKey || ps.shopKey)) {
          void loadCostCatalog(ps.costCatalogShopKey || ps.shopKey, { preserveSelection: true });
        }
      },
      onSubTabChange: (parentTab, subKey) => {
        if (parentTab === 'sales') {
          ps.salesSubTab = subKey;
          if (subKey === 'region') {
            ps.regionSortBy = 'effective_gmv';
            ps.regionQuickFilter = 'all';
          }
        } else if (parentTab === 'aftersales') {
          ps.aftersalesSubTab = subKey;
          if (subKey === 'region') {
            ps.regionSortBy = 'post_ship_return_rate';
          }
        }
        render();
        if (isRegionSubViewActive(ps) && ps.shopKey && isRegionDataStale(ps)) {
          void loadRegionData();
        }
      },
      onAftersalesLocalChange: (patch) => {
        Object.assign(ps, patch || {});
        render();
      },
      onRegionQueryChange: (patch) => {
        Object.assign(ps, patch || {});
        void loadRegionData();
      },
      onRegionSearchOnly: (q) => {
        ps.regionSearch = String(q || '');
      },
      onRegionLocalChange: (patch) => {
        const p = patch || {};
        Object.assign(ps, p);
        const keys = Object.keys(p);
        const isSearchOnly = keys.length === 1 && keys[0] === 'regionSearch';
        if (
          isSearchOnly &&
          typeof document !== 'undefined' &&
          document.querySelector?.('input[data-region-search="1"]')
        ) {
          return;
        }
        render();
      },
      onSortChange: (sortBy) => {
        if (ps.sortBy === sortBy) {
          ps.sortDir = ps.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          ps.sortBy = sortBy;
          ps.sortDir = 'desc';
        }
        render();
      },
      onItemFilterChange: (filterKey, sortPatch) => {
        ps.itemFilter = filterKey || 'all';
        if (sortPatch?.sortBy) ps.sortBy = sortPatch.sortBy;
        if (sortPatch?.sortDir) ps.sortDir = sortPatch.sortDir;
        render();
      },
      onPromoSummaryLoaded: (summary, errMsg) => {
        ps.promoSummary = summary;
        ps.promoSummaryError = errMsg || '';
        render();
      },
      onFilterChange: (patch) => {
        Object.assign(ps, patch);
        aiSummarySeq += 1;
        ps.aiSummaryLoading = false;
        ps.aiSummary = null;
        ps.aiSummaryError = '';
        if ('shopKey' in patch || 'platformFilter' in patch) {
          ps.defaultsDraft = null;
          ps.regionData = null;
          regionLoadSeq += 1;
          ps.regionProvince = '';
          ps.regionCity = '';
          ps.regionItemId = '';
          if (ps.regionMode === 'drill') ps.regionLevel = 'province';
          if ('shopKey' in patch) {
            ps.startDate = '';
            ps.endDate = '';
            ps.costCatalogShopKey = patch.shopKey || '';
            ps.costCatalog = null;
            ps.costSelectedItemId = '';
            ps.costSelectedSkuKeys = [];
            ps.costItemSearch = '';
          }
        } else if ('startDate' in patch || 'endDate' in patch || 'includePendingRefunds' in patch) {
          ps.regionData = null;
          regionLoadSeq += 1;
        }
        void loadProfitData();
      },
      onRefresh: () => void loadProfitData(),
      onMergePanelChange: (patch) => {
        Object.assign(ps, patch || {});
        render();
      },
      onMergeShops: async (sourceKey, targetKey) => {
        if (!sourceKey || !targetKey || sourceKey === targetKey || ps.mergeLoading) return;
        ps.mergeLoading = true;
        ps.error = '';
        ps.notice = null;
        render();
        const res = await sendSw(MSG.FINANCE_SHOPS_MERGE, {
          source_shop_key: sourceKey,
          target_shop_key: targetKey,
        });
        ps.mergeLoading = false;
        if (!res.ok) {
          ps.error = `合并重复店铺失败：${res.error || '未知错误'}`;
          render();
          return;
        }
        const target = res.data?.target_shop || {};
        const merged = res.data?.merged || {};
        // 本地 promoShopOverride 与 datasourceTargetHint 已由 Service Worker 在广播前按 source_shop 精确迁移
        ps.mergeOpen = false;
        ps.mergeSourceKey = '';
        ps.mergeTargetKey = '';
        ps.shopKey = target.shop_key || targetKey;
        if (ps.importShopKey === sourceKey) ps.importShopKey = ps.shopKey;
        if (ps.costCatalogShopKey === sourceKey) ps.costCatalogShopKey = ps.shopKey;
        ps.startDate = '';
        ps.endDate = '';
        ps.defaultsDraft = null;
        ps.aiSummary = null;
        ps.notice = {
          tone: 'ok',
          text: `已无损合并至「${target.shop_name || target.shop_key}」：迁移推广 ${merged.promo_records_moved ?? 0} 条、订单 ${merged.orders_moved ?? 0} 行、售后 ${merged.refunds_moved ?? 0} 条。`,
        };
        await loadProfitData();
      },
      onQuickDatePreset: (days) => {
        const range = computeQuickDateRange(days, ps.overview?.today || '');
        ps.startDate = range.startDate;
        ps.endDate = range.endDate;
        ps.regionData = null;
        regionLoadSeq += 1;
        aiSummarySeq += 1;
        ps.aiSummaryLoading = false;
        ps.aiSummary = null;
        ps.aiSummaryError = '';
        void loadProfitData();
      },
      onMarginRateChange: (pct) => void saveShopGrossMarginRate(ps.shopKey, pct),
      onApplyOverlapRange: (overlap) => {
        if (!overlap?.start || !overlap?.end) return;
        ps.startDate = overlap.start;
        ps.endDate = overlap.end;
        ps.regionData = null;
        regionLoadSeq += 1;
        aiSummarySeq += 1;
        ps.aiSummaryLoading = false;
        ps.aiSummary = null;
        ps.aiSummaryError = '';
        void loadProfitData();
      },
      onFixGap: (gap) => handleFixAnalyticsGap(gap),
      onGenerateAiSummary: hasFeature(state.auth, FEATURE_KEYS.AI_CHAT)
        ? async () => {
            if (!ps.shopKey || ps.aiSummaryLoading) return;
            const seq = ++aiSummarySeq;
            ps.aiSummaryLoading = true;
            ps.aiSummaryError = '';
            render();
            const res = await sendSw(MSG.ANALYTICS_CHAT, {
              shop_key: ps.shopKey,
              scene: 'brief',
              include_pending: ps.includePendingRefunds !== false,
              question: '请用简洁要点总结本期全店利润、发货前秒退率、发货后真实退货率、推广费比与主要亏损单品，并给出优先人工调整建议。',
              ...(ps.startDate ? { start: ps.startDate } : {}),
              ...(ps.endDate ? { end: ps.endDate } : {}),
            });
            if (seq !== aiSummarySeq) return;
            ps.aiSummaryLoading = false;
            if (!res.ok) {
              ps.aiSummaryError = `生成 AI 总结失败：${res.error || '请确认已在「AI 与规范」中配置后端 AI 模型'}`;
            } else {
              ps.aiSummary = res.data;
              if (res.data?.completeness) ps.completeness = res.data.completeness;
            }
            render();
          }
        : null,
      onAskAiDetail: hasFeature(state.auth, FEATURE_KEYS.AI_CHAT)
        ? () => {
            if (!state.difyChat) {
              state.difyChat = { mode: 'analytics', conversationId: '', messages: [], sending: false, error: '' };
            }
            state.difyChat.mode = 'analytics';
            const shopChanged = state.analytics.shopKey && state.analytics.shopKey !== ps.shopKey;
            analyticsChatSeq += 1;
            state.analytics.sending = false;
            state.analytics.error = '';
            state.analytics.shopKey = ps.shopKey;
            state.analytics.startDate = ps.startDate || ps.analysis?.range?.start || '';
            state.analytics.endDate = ps.endDate || ps.analysis?.range?.end || '';
            state.analytics.scene = 'brief';
            state.analytics.conversationKey = '';
            if (shopChanged) {
              state.analytics.messages = [];
              state.analytics.expandedCitations = {};
            }
            navigateTo('#chat');
          }
        : null,
      onImportFieldChange: (patch) => {
        const { keepPreview, ...restPatch } = patch || {};
        const onlyShopName = Object.keys(restPatch).length === 1 && 'importShopName' in restPatch;
        Object.assign(ps, restPatch);
        ps.importError = '';
        if (!onlyShopName && !keepPreview) {
          ps.importPreview = null;
          ps.importResult = null;
          ps.importCoverageStart = '';
          ps.importCoverageEnd = '';
          render();
        } else if (keepPreview) {
          render();
        }
      },
      onPickFile: async (file) => {
        try {
          const fileBase64 = await readDashboardFileBase64(file);
          ps.importFile = { filename: file.name || 'report.xlsx', fileBase64, contentType: file.type || '' };
          ps.importCoverageStart = '';
          ps.importCoverageEnd = '';
          ps.importError = '';
          await runFinanceFileImport({ dryRun: true });
        } catch (err) {
          ps.importError = String(err?.message || err);
          render();
        }
      },
      onConfirmImport: () => void runFinanceFileImport({ dryRun: false }),
      onClearImport: () => {
        ps.importFile = null;
        ps.importPreview = null;
        ps.importCoverageStart = '';
        ps.importCoverageEnd = '';
        ps.importError = '';
        render();
      },
      onQuickEditCost: (item) => {
        const sku = item.sku_codes?.length === 1 ? item.sku_codes[0] : '';
        const targetCostKey = sku ? `sku:${sku}` : item.primary_cost_key || '';
        const existing = (ps.costs || []).find(
          (c) => (sku && c.cost_key === `sku:${sku}`) || c.cost_key === item.primary_cost_key,
        );
        ps.costForm = existing
          ? {
              ...existing,
              platform: existing.platform || ps.analysis?.platform || 'pdd',
              shipping_cost: existing.shipping_cost ?? '',
              platform_fee_rate: existing.platform_fee_rate ?? '',
              return_shipping_cost: existing.return_shipping_cost ?? '',
              return_loss_rate: existing.return_loss_rate ?? '',
            }
          : {
              cost_key: targetCostKey,
              platform: ps.analysis?.platform || 'pdd',
              item_id: sku ? '' : item.item_id,
              sku_code: sku,
              label: item.item_name || item.item_id,
              unit_cost: '',
              shipping_cost: '',
              platform_fee_rate: '',
              return_shipping_cost: '',
              return_loss_rate: '',
              note: '',
            };
        ps.costManualMode = false;
        ps.costCatalogShopKey = ps.shopKey || ps.costCatalogShopKey;
        ps.tab = 'costs';
        ps.notice = null;
        render();
        if (ps.costCatalogShopKey) {
          void loadCostCatalog(ps.costCatalogShopKey, {
            preferredItemId: item.item_id || '',
            preferredCostKey: targetCostKey,
          });
        }
      },
      onPickMissingCost: async (m) => {
        ps.costForm = {
          cost_key: m.cost_key || '',
          platform: m.platform || 'pdd',
          item_id: m.sku_code ? '' : m.item_id || '',
          sku_code: m.sku_code || '',
          label: m.label || '',
          unit_cost: '',
          shipping_cost: '',
          platform_fee_rate: '',
          return_shipping_cost: '',
          return_loss_rate: '',
          note: '',
        };
        const targetShop = ps.shopKey || ps.costCatalogShopKey;
        if (ps.costCatalog && ps.costCatalog.shop?.shop_key === targetShop) {
          const matched = selectCatalogTarget(ps, {
            preferredItemId: m.item_id || '',
            preferredCostKey: m.cost_key || '',
          });
          ps.costManualMode = !matched;
          render();
          return;
        }
        ps.costManualMode = false;
        const matched = await loadCostCatalog(targetShop, {
          preferredItemId: m.item_id || '',
          preferredCostKey: m.cost_key || '',
        });
        if (!matched) {
          ps.costManualMode = true;
          render();
        }
      },
      onEditExistingCost: async (c) => {
        ps.costForm = {
          ...c,
          platform: c.platform || ps.analysis?.platform || 'pdd',
          shipping_cost: c.shipping_cost ?? '',
          platform_fee_rate: c.platform_fee_rate ?? '',
          return_shipping_cost: c.return_shipping_cost ?? '',
          return_loss_rate: c.return_loss_rate ?? '',
        };
        const targetShop = ps.costCatalogShopKey || ps.shopKey;
        if (ps.costCatalog && ps.costCatalog.shop?.shop_key === targetShop) {
          const matched = selectCatalogTarget(ps, {
            preferredItemId: c.item_id || '',
            preferredCostKey: c.cost_key || '',
          });
          ps.costManualMode = !matched;
          render();
          return;
        }
        if (targetShop) {
          const matched = await loadCostCatalog(targetShop, {
            preferredItemId: c.item_id || '',
            preferredCostKey: c.cost_key || '',
          });
          ps.costManualMode = !matched;
          render();
          return;
        }
        ps.costManualMode = true;
        render();
      },
      onCostCatalogShopChange: (shopKey) => {
        ps.costCatalogShopKey = shopKey || '';
        ps.costSelectedItemId = '';
        ps.costSelectedSkuKeys = [];
        ps.costItemSearch = '';
        void loadCostCatalog(ps.costCatalogShopKey);
      },
      onCostItemSearchChange: (q) => {
        ps.costItemSearch = String(q || '');
      },
      onCostItemSelect: (itemId) => {
        const items = ps.costCatalog?.items || [];
        const item = items.find((it) => it.item_id === itemId);
        if (!item) return;
        ps.costSelectedItemId = item.item_id;
        const skus = item.skus || [];
        const missingKeys = skus.filter((sk) => !sk.configured).map((sk) => sk.cost_key);
        ps.costSelectedSkuKeys = missingKeys.length ? missingKeys : skus.slice(0, 1).map((sk) => sk.cost_key);
        syncCostFormPricesFromSkus(ps, item, ps.costSelectedSkuKeys, { onlyWhenEmpty: false });
        render();
      },
      onCostSkuToggle: (costKey) => {
        const cur = new Set(ps.costSelectedSkuKeys || []);
        if (cur.has(costKey)) cur.delete(costKey);
        else cur.add(costKey);
        ps.costSelectedSkuKeys = [...cur];
        const item = (ps.costCatalog?.items || []).find((it) => it.item_id === ps.costSelectedItemId);
        syncCostFormPricesFromSkus(ps, item, ps.costSelectedSkuKeys, { onlyWhenEmpty: true });
        render();
      },
      onCostSkuSelectBatch: (keys) => {
        ps.costSelectedSkuKeys = [...new Set(keys || [])];
        const item = (ps.costCatalog?.items || []).find((it) => it.item_id === ps.costSelectedItemId);
        syncCostFormPricesFromSkus(ps, item, ps.costSelectedSkuKeys, { onlyWhenEmpty: true });
        render();
      },
      onCostManualModeToggle: () => {
        ps.costManualMode = !ps.costManualMode;
        render();
        if (!ps.costManualMode && !ps.costCatalog && (ps.costCatalogShopKey || ps.shopKey)) {
          void loadCostCatalog(ps.costCatalogShopKey || ps.shopKey, { preserveSelection: true });
        }
      },
      onCostFormChange: (patch) => {
        ps.costForm = { ...ps.costForm, ...patch };
      },
      onSaveCost: async () => {
        let payload = ps.costForm;
        let batchCount = 1;
        if (!ps.costManualMode) {
          const item = (ps.costCatalog?.items || []).find((it) => it.item_id === ps.costSelectedItemId);
          const selectedSet = new Set(ps.costSelectedSkuKeys || []);
          const selectedSkus = (item?.skus || []).filter((sk) => selectedSet.has(sk.cost_key));
          if (!item || !selectedSkus.length) {
            ps.notice = { tone: 'err', text: '请先选择店铺、商品并勾选至少 1 个 SKU' };
            render();
            return;
          }
          if (String(ps.costForm?.unit_cost ?? '').trim() === '') {
            ps.notice = { tone: 'err', text: '请填写单件采购成本（元）' };
            render();
            return;
          }
          batchCount = selectedSkus.length;
          payload = {
            items: selectedSkus.map((sk) => ({
              cost_key: sk.cost_key,
              platform: item.platform || ps.costCatalog?.platform || ps.analysis?.platform || 'pdd',
              item_id: sk.is_item_level ? item.item_id : '',
              sku_code: sk.sku_code || '',
              label:
                sk.sku_spec && sk.sku_spec !== item.item_name
                  ? `${item.item_name} (${sk.sku_spec})`
                  : item.item_name || sk.sku_code || item.item_id,
              unit_cost: ps.costForm.unit_cost,
              shipping_cost: ps.costForm.shipping_cost,
              platform_fee_rate: ps.costForm.platform_fee_rate,
            })),
          };
        }
        ps.costSaving = true;
        ps.notice = null;
        render();
        const res = await sendSw(MSG.FINANCE_COST_SAVE, payload);
        ps.costSaving = false;
        if (!res.ok) {
          ps.notice = { tone: 'err', text: `保存成本失败：${res.error || '未知错误'}` };
          render();
          return;
        }
        const savedCount = Number(res.data?.saved_count || batchCount || 1);
        ps.notice = {
          tone: 'ok',
          text:
            savedCount > 1
              ? `已批量保存 ${savedCount} 个 SKU 的采购成本与运费，利润已自动重算`
              : `已保存成本配置：${res.data?.items?.[0]?.cost_key || res.data?.cost_key || ''}`,
        };
        await loadProfitData();
      },
      onDeleteCost: async (costKey) => {
        if (!confirmAction(`确认删除已配置成本「${costKey}」？删除后将按店铺默认规则重新计算利润。`)) {
          return;
        }
        const res = await sendSw(MSG.FINANCE_COST_DELETE, { cost_key: costKey });
        if (!res.ok) {
          ps.notice = { tone: 'err', text: `删除失败：${res.error}` };
          render();
          return;
        }
        ps.notice = { tone: 'ok', text: `已删除成本配置：${costKey}` };
        await loadProfitData();
      },
      onDefaultsChange: (patch) => {
        ps.defaultsDraft = { ...(ps.defaultsDraft || ps.analysis?.shop_defaults || {}), ...patch };
      },
      onSaveDefaults: async () => {
        if (!ps.shopKey) return;
        ps.defaultsSaving = true;
        ps.notice = null;
        render();
        const res = await sendSw(MSG.FINANCE_SHOP_DEFAULTS_SAVE, {
          shop_key: ps.shopKey,
          ...(ps.defaultsDraft || {}),
        });
        ps.defaultsSaving = false;
        if (!res.ok) {
          ps.notice = { tone: 'err', text: `保存店铺默认参数失败：${res.error || '未知错误'}` };
          render();
          return;
        }
        ps.defaultsDraft = { ...res.data };
        ps.notice = { tone: 'ok', text: '已保存店铺默认快递与费率，利润已自动重算' };
        await loadProfitData();
      },
    },
  });
}

function openCreateProductModal() {
  state.createProductModal = {
    title: '',
    model_code: '',
    specific_model: '',
    brand_id: UNSET_BRAND_ID,
    source_shop_name: '',
    creating: false,
    error: '',
  };
  render();
}

function closeCreateProductModal() {
  if (state.createProductModal?.creating) return;
  state.createProductModal = null;
  render();
}

async function confirmCreateProduct() {
  const modal = state.createProductModal;
  if (!modal || modal.creating) return;
  const cleanTitle = String(modal.title || '').trim();
  if (!cleanTitle) {
    modal.error = '请填写产品名称 / 标题（必填）';
    render();
    return;
  }
  modal.creating = true;
  modal.error = '';
  render();
  try {
    const created = await swOrThrow(MSG.PRODUCT_CREATE, {
      title: cleanTitle,
      model_code: String(modal.model_code || '').trim(),
      specific_model: String(modal.specific_model || '').trim(),
      brand_id: String(modal.brand_id || '').trim(),
      source_shop_name: String(modal.source_shop_name || '').trim(),
    });
    const createdCoreId = created?.core_id || created?.id;
    state.createProductModal = null;
    await loadProducts();
    if (createdCoreId) {
      navigateTo(`#product/${encodeURIComponent(createdCoreId)}/dam`);
    } else {
      state.notice = { tone: 'ok', text: `已新建产品文件夹「${cleanTitle}」` };
      render();
    }
  } catch (error) {
    modal.creating = false;
    modal.error = `新建失败：${error?.message || error}`;
    render();
  }
}

export function renderCreateProductModalView({
  modal,
  brands = [],
  shops = [],
  onCreateBrand = null,
  onSubmit = null,
  onClose = null,
} = {}) {
  if (!modal) return null;

  const shopNames = (Array.isArray(shops) ? shops : [])
    .filter((s) => s && !s.is_other && String(s.key || s.label || '').trim())
    .map((s) => String(s.label || s.key).trim());

  const brandHintEl = el(
    'div',
    { className: 'dash-muted packs-brand-hint' },
    describeBrandPublishBehavior(findBrandById(brands, modal.brand_id)),
  );
  const brandCtrl = createBrandSelect({
    brands,
    value: modal.brand_id || UNSET_BRAND_ID,
    allowUnset: true,
    disabled: Boolean(modal.creating),
    ariaLabel: '新建产品品牌',
    onCreateBrand,
    onChange: (nextId, nextBrand) => {
      modal.brand_id = nextId;
      brandHintEl.textContent = describeBrandPublishBehavior(nextBrand);
    },
  });

  const submitBtn = el(
    'button',
    {
      type: 'button',
      className: 'dash-btn dash-btn-primary',
      disabled: Boolean(modal.creating) || !String(modal.title || '').trim(),
      onClick: () => onSubmit?.(),
    },
    modal.creating ? '创建中...' : '创建并进入素材管理',
  );

  const shopInput = el('input', {
    type: 'text',
    className: 'dash-input',
    placeholder: '可选，输入店铺名或从右侧选择（留空归入「其他」）',
    value: modal.source_shop_name || '',
    disabled: Boolean(modal.creating),
    onInput: (e) => {
      modal.source_shop_name = e.target.value;
    },
  });

  const shopQuickSelect =
    shopNames.length > 0
      ? el(
          'select',
          {
            className: 'dash-select create-product-shop-preset',
            'aria-label': '快速选择已有店铺分组',
            disabled: Boolean(modal.creating),
            onChange: (e) => {
              const picked = e.target.value;
              modal.source_shop_name = picked;
              shopInput.value = picked;
            },
          },
          el('option', { value: '' }, '选择已有店铺...'),
          ...shopNames.map((name) =>
            el('option', { value: name, selected: modal.source_shop_name === name }, name),
          ),
        )
      : null;
  if (shopQuickSelect && shopNames.includes(modal.source_shop_name)) {
    shopQuickSelect.value = modal.source_shop_name;
  }

  return el(
    'div',
    {
      className: 'dash-modal-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': '新建产品文件夹',
      onClick: (e) => {
        if (e.target === e.currentTarget && !modal.creating) onClose?.();
      },
    },
    el(
      'div',
      { className: 'dash-modal' },
      el(
        'div',
        { className: 'dash-modal-header' },
        el(
          'div',
          null,
          el('h2', { className: 'dash-modal-heading' }, '新建产品文件夹'),
          el(
            'div',
            { className: 'dash-modal-subtitle' },
            '无需先采集淘宝链接，创建后即可直接上传本地素材、编辑 SKU 与配置，后续也可在淘宝页一对一关联补全。',
          ),
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-modal-close-btn',
            'aria-label': '关闭弹窗',
            disabled: Boolean(modal.creating),
            onClick: () => onClose?.(),
          },
          '×',
        ),
      ),
      el(
        'div',
        { className: 'dash-modal-body' },
        el(
          'div',
          { className: 'dash-form-grid' },
          el(
            'label',
            { className: 'dash-field dash-field-full' },
            el(
              'span',
              { className: 'dash-field-label' },
              '产品名称 / 标题',
              el('span', { className: 'dash-required-mark' }, ' *'),
            ),
            el('input', {
              type: 'text',
              className: 'dash-input',
              placeholder: '请输入产品名称或商品标题（必填）',
              value: modal.title || '',
              disabled: Boolean(modal.creating),
              onInput: (e) => {
                modal.title = e.target.value;
                submitBtn.disabled = Boolean(modal.creating) || !String(modal.title || '').trim();
              },
              onKeydown: (e) => {
                if (e.key === 'Enter' && !isImeComposing(e) && !modal.creating && String(modal.title || '').trim()) {
                  onSubmit?.();
                }
              },
            }),
          ),
          el(
            'label',
            { className: 'dash-field' },
            el('span', { className: 'dash-field-label' }, '主型号（可选）'),
            el('input', {
              type: 'text',
              className: 'dash-input dash-mono',
              placeholder: '例如：高原系列 / RH-M12',
              value: modal.model_code || '',
              disabled: Boolean(modal.creating),
              onInput: (e) => {
                modal.model_code = e.target.value;
              },
            }),
          ),
          el(
            'label',
            { className: 'dash-field' },
            el('span', { className: 'dash-field-label' }, '具体型号（可选）'),
            el('input', {
              type: 'text',
              className: 'dash-input dash-mono',
              placeholder: '例如：BCT0212',
              value: modal.specific_model || '',
              disabled: Boolean(modal.creating),
              onInput: (e) => {
                modal.specific_model = e.target.value;
              },
            }),
          ),
          el(
            'div',
            { className: 'dash-field dash-field-full' },
            el('span', { className: 'dash-field-label' }, '品牌选择（可选）'),
            brandCtrl.element,
            brandHintEl,
          ),
          el(
            'div',
            { className: 'dash-field dash-field-full' },
            el('span', { className: 'dash-field-label' }, '店铺分组（可选）'),
            el(
              'div',
              { className: 'create-product-shop-row' },
              shopInput,
              shopQuickSelect,
            ),
          ),
        ),
        modal.error ? el('div', { className: 'dash-notice err', style: { marginTop: '10px' } }, modal.error) : null,
      ),
      el(
        'div',
        { className: 'dash-modal-footer' },
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn',
            disabled: Boolean(modal.creating),
            onClick: () => onClose?.(),
          },
          '取消',
        ),
        submitBtn,
      ),
    ),
  );
}

function openDeleteConfirmModal(prod) {
  const coreId = prod?.core_id || prod?.id;
  if (!coreId) return;
  const totalAssets =
    typeof prod.total_assets === 'number'
      ? prod.total_assets
      : Array.isArray(prod.assets)
        ? prod.assets.length
        : 0;
  state.deleteModal = {
    coreId,
    title: prod.title || coreId,
    sourceItemId: prod.source_item_id || '',
    totalAssets,
    deleteFiles: false,
    deleting: false,
    error: '',
  };
  render();
}

function closeDeleteConfirmModal() {
  if (state.deleteModal?.deleting) return;
  state.deleteModal = null;
  render();
}

async function openMergeProductModal(seedProducts = []) {
  // 确保候选商品列表已加载（在直接通过链接打开商品详情页时尤为重要）
  if (!Array.isArray(state.products) || state.products.length < 2) {
    try {
      const res = await sendSw(MSG.PRODUCTS_LIST, {});
      if (res.ok) {
        const raw = res.data;
        state.products = Array.isArray(raw) ? raw : raw?.items || raw?.products || [];
      }
    } catch {
      // ignore
    }
  }
  const seeds = (Array.isArray(seedProducts) ? seedProducts : [seedProducts]).filter(Boolean);
  let sourceCoreId = '';
  let targetCoreId = '';
  if (seeds.length >= 2) {
    const picked = chooseDefaultMergeDirection(seeds[0], seeds[1]);
    sourceCoreId = picked.sourceCoreId;
    targetCoreId = picked.targetCoreId;
  } else if (seeds.length === 1) {
    const one = seeds[0];
    const cid = String(one.core_id || one.id || '').trim();
    if (isManualProduct(one)) {
      sourceCoreId = cid;
    } else {
      targetCoreId = cid;
    }
  }
  state.mergeModal = {
    sourceCoreId,
    targetCoreId,
    assetRoleMode: 'all_to_backup',
    merging: false,
    error: '',
  };
  render();
}

function closeMergeProductModal() {
  if (state.mergeModal?.merging) return;
  state.mergeModal = null;
  render();
}

async function confirmMergeProducts() {
  const modal = state.mergeModal;
  if (!modal || modal.merging) return;
  if (!modal.sourceCoreId || !modal.targetCoreId || modal.sourceCoreId === modal.targetCoreId) {
    modal.error = '请选择两个不同的商品档案进行合并';
    render();
    return;
  }
  modal.merging = true;
  modal.error = '';
  render();
  try {
    const res = await swOrThrow(MSG.PRODUCT_MERGE, {
      source_core_id: modal.sourceCoreId,
      target_core_id: modal.targetCoreId,
      asset_role_mode: modal.assetRoleMode || 'all_to_backup',
    });
    const targetId = res?.target_core_id || modal.targetCoreId;
    const removedId = res?.source_core_id || modal.sourceCoreId;
    const movedCnt = Number(res?.moved_assets ?? 0);
    const dupCnt = Number(res?.skipped_duplicate_assets ?? 0);
    state.mergeModal = null;
    state.selectedProductIds.delete(removedId);
    state.selectedProductIds.delete(targetId);
    if (state.chat.coreId === removedId) {
      state.chat.coreId = targetId;
    }
    state.notice = {
      tone: 'ok',
      text: `已将「${res?.source_title || removedId}」无损并入「${res?.target_title || targetId}」（移入 ${movedCnt} 项素材${dupCnt > 0 ? `，自动去重跳过 ${dupCnt} 项` : ''}，重复索引文档已自动清理并同步更新）。`,
    };
    await Promise.all([loadProducts(), loadBrands()]);
    if (state.view === 'product_detail') {
      state.selectedCoreId = targetId;
      await loadCurrentProduct();
      navigateTo(`#product/${encodeURIComponent(targetId)}/dam`);
    } else {
      render();
    }
  } catch (err) {
    modal.merging = false;
    modal.error = `合并失败：${err?.message || err}`;
    render();
  }
}

async function confirmDeleteProduct() {
  const modal = state.deleteModal;
  if (!modal || modal.deleting) return;
  modal.deleting = true;
  modal.error = '';
  render();
  try {
    const res = await swOrThrow(MSG.PRODUCT_DELETE, {
      core_id: modal.coreId,
      delete_files: Boolean(modal.deleteFiles),
    });
    const deletedTitle = res?.title || modal.title;
    const removedCoreId = modal.coreId;
    state.deleteModal = null;
    if (state.chat.coreId === removedCoreId) {
      state.chat.coreId = '';
    }
    if (state.view === 'product_detail' && state.selectedCoreId === removedCoreId) {
      state.selectedCoreId = null;
      state.currentProduct = null;
      navigateTo('#products');
    } else {
      await loadProducts();
    }
    state.notice = {
      tone: 'ok',
      text: `已删除商品资料「${deletedTitle}」(${removedCoreId})${modal.deleteFiles ? ' 并清理本地磁盘文件' : '（本地磁盘原件备份已保留）'}`,
    };
    render();
  } catch (error) {
    modal.deleting = false;
    modal.error = `删除失败：${error?.message || error}`;
    render();
  }
}

function renderSidebar() {
  const navGroups = getGroupedDashboardNavItems(state.auth);

  const activeBreaks = Object.values(state.riskBreaks || {}).filter((b) => b?.broken);
  const connected = Boolean(state.health);
  const user = state.auth?.user || null;

  return el(
    'aside',
    { className: 'dash-sidebar' },
    el(
      'div',
      { className: 'dash-brand' },
      el('div', { className: 'dash-brand-title' }, APP_NAME),
      el('div', { className: 'dash-brand-sub' }, getWorkspaceSubtitle(state.auth)),
    ),
    el(
      'nav',
      { className: 'dash-nav dash-nav-groups', 'aria-label': '工作台主导航' },
      ...navGroups.map((group) =>
        el(
          'div',
          {
            className: `dash-nav-group ${group.key === 'system' ? 'is-system' : ''}`,
            dataset: { navGroup: group.key },
          },
          el('div', { className: 'dash-nav-group-title' }, group.label),
          ...group.items.map((item) => {
            const isActive =
              state.view === item.key ||
              (item.key === 'products' && state.view === 'product_detail');
            return el(
              'button',
              {
                type: 'button',
                className: `dash-nav-item ${isActive ? 'is-active' : ''}`,
                dataset: { navKey: item.key },
                'aria-current': isActive ? 'page' : undefined,
                onClick: () => navigateTo(item.hash),
              },
              svgIcon(item.icon || 'box', { size: 15 }),
              el('span', null, item.label),
            );
          }),
        ),
      ),
    ),
    el(
      'div',
      { className: 'dash-sidebar-footer' },
      user
        ? el(
            'div',
            { className: 'dash-user-card' },
            el(
              'div',
              { className: 'dash-user-meta' },
              el('strong', null, user.display_name || user.username),
              el(
                'span',
                { className: `admin-pill ${user.role === 'admin' ? 'accent' : ''}` },
                user.role === 'admin' ? '管理员' : '成员',
              ),
            ),
            el(
              'div',
              {
                className: 'dash-user-sub dash-mono',
                title: `@${user.username} · ${user.tenant_id || 'default'}`,
              },
              `@${user.username} · ${user.tenant_id || 'default'}`,
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm dash-logout-btn',
                onClick: async () => {
                  await sendSw(MSG.AUTH_LOGOUT);
                  resetTenantUiState();
                  state.auth = {
                    checking: false,
                    authenticated: false,
                    user: null,
                    tenant: null,
                    features: {},
                    feature_catalog: [],
                    must_change_password: false,
                  };
                  render();
                },
              },
              '退出登录',
            ),
          )
        : null,
      el(
        'div',
        { className: 'dash-health-row' },
        el(
          'span',
          { className: 'dash-status-line' },
          el('span', { className: `dash-dot ${connected ? 'ok' : 'err'}`, 'aria-hidden': 'true' }),
          el('span', null, connected ? '服务在线' : '服务离线'),
        ),
        el(
          'span',
          { className: 'dash-status-line' },
          el('span', { className: `dash-dot ${activeBreaks.length > 0 ? 'err' : 'ok'}`, 'aria-hidden': 'true' }),
          el('span', null, activeBreaks.length > 0 ? `风控(${activeBreaks.length})` : '风控正常'),
        ),
      ),
    ),
  );
}

export function renderPlatformPackCell(prod, platform) {
  const info = prod?.packs?.[platform] || null;
  const blocking = info ? (info.blocking_count || info.gaps?.length || 0) : 0;
  const pending = findPlatformPendingState(prod, platform, { pack: info });
  if (pending.needsSync) {
    const alertTitle = blocking > 0
      ? `${pending.summaryText}；另缺少 ${blocking} 个必填项`
      : pending.summaryText;
    const alertTag = el(
      'span',
      { className: 'dash-tag tag-sync-alert', title: alertTitle },
      pending.badgeText,
    );
    if (blocking > 0) {
      return el(
        'div',
        { className: 'plat-cell-stack' },
        alertTag,
        el('span', { className: 'dash-tag tag-warn dash-mono', title: `资料包缺少 ${blocking} 个必填项` }, `缺 ${blocking} 项`),
      );
    }
    return alertTag;
  }
  if (!info) {
    return el('span', { className: 'dash-tag tag-neutral', title: '尚未整理该平台资料包' }, '未整理');
  }
  if (blocking > 0) {
    return el(
      'span',
      {
        className: 'dash-tag tag-warn dash-mono',
        title: `资料包缺少 ${blocking} 个必填项`,
      },
      `缺 ${blocking} 项`,
    );
  }
  return el('span', { className: 'dash-tag tag-ok', title: '该平台资料包已就绪' }, '已就绪');
}

export function renderProductCoverThumb(
  prod,
  { thumbLoader = dashboardCoverThumbLoader, onPreview = null } = {},
) {
  const title = prod?.title || prod?.core_id || prod?.id || '商品主图';
  const coverSha256 = resolveProductCoverSha256(prod);
  const canPreview = Boolean(coverSha256 && typeof onPreview === 'function');
  const thumbBox = el('div', {
    className: `dash-prod-thumb${canPreview ? ' is-previewable' : ''}`,
    title: canPreview ? '点击预览首张主图' : title,
    ...(canPreview
      ? {
          role: 'button',
          tabindex: '0',
          onClick: (e) => {
            e.stopPropagation();
            onPreview(coverSha256, prod);
          },
          onKeydown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              onPreview(coverSha256, prod);
            }
          },
        }
      : {}),
  });

  const mountPlaceholder = (label = '无图') => {
    clearNode(thumbBox);
    thumbBox.append(el('span', { className: 'dash-prod-thumb-placeholder' }, label));
  };

  const mountImage = (url) => {
    clearNode(thumbBox);
    thumbBox.append(
      el('img', {
        className: 'dash-prod-thumb-img',
        src: url,
        alt: title,
        loading: 'lazy',
        onError: () => mountPlaceholder('无图'),
      }),
    );
  };

  if (!coverSha256) {
    mountPlaceholder('无图');
    return thumbBox;
  }

  const cachedUrl = thumbLoader?.getCached?.(coverSha256);
  if (cachedUrl) {
    mountImage(cachedUrl);
    return thumbBox;
  }

  mountPlaceholder('');
  if (typeof thumbLoader?.load === 'function') {
    void thumbLoader.load(coverSha256).then((url) => {
      if (url) mountImage(url);
      else mountPlaceholder('无图');
    });
  }
  return thumbBox;
}

export function renderAssetStatsCell(stats = {}) {
  const st = stats && typeof stats === 'object' ? stats : {};
  const parts = [
    { key: '主', value: st.main ?? 0, title: `主图 ${st.main ?? 0}` },
    { key: 'SKU', value: st.sku ?? 0, title: `SKU 图 ${st.sku ?? 0}` },
    { key: '详', value: st.detail ?? 0, title: `详情图 ${st.detail ?? 0}` },
    { key: '视', value: st.video ?? 0, title: `主图视频 ${st.video ?? 0}` },
  ];
  if (Number(st.backup || 0) > 0) {
    parts.push({ key: '备', value: st.backup, title: `备用素材 ${st.backup}` });
  }
  return el(
    'div',
    { className: 'dash-asset-stats dash-mono' },
    ...parts.map((item) =>
      el(
        'span',
        { className: 'dash-stat-pair', title: item.title },
        el('span', { className: 'dash-stat-k' }, item.key),
        el('span', { className: 'dash-stat-v' }, String(item.value)),
      ),
    ),
  );
}

export function renderProductMetaBadges(prod, { resolvedBrand = null, showDifyBadge = true } = {}) {
  const shopDisplay = String(prod?.source_shop_name || '').trim() || UNASSIGNED_SHOP_LABEL;
  const specificModel = String(prod?.specific_model || '').trim();
  return el(
    'div',
    { className: 'dash-item-meta' },
    renderManualProductBadge(prod),
    renderBrandBadge(resolvedBrand, { compact: true }),
    showDifyBadge ? renderDifyKbStatusBadge(prod) : null,
    el(
      'span',
      {
        className: `dash-meta-badge ${shopDisplay === UNASSIGNED_SHOP_LABEL ? 'is-other' : 'is-shop'}`,
        title: `来源店铺：${shopDisplay}`,
      },
      shopDisplay,
    ),
    el(
      'span',
      {
        className: `dash-meta-badge dash-mono ${specificModel ? 'is-model' : 'is-empty'}`,
        title: specificModel ? `具体型号：${specificModel}` : '具体型号待补',
      },
      specificModel || '型号待补',
    ),
  );
}

export function renderProductRowActions(
  prod,
  { onMaintain = null, onDelete = null, extraActions = [] } = {},
) {
  const moreItems = (Array.isArray(extraActions) ? extraActions : []).filter(
    (item) => item && typeof item === 'object' && String(item.label || '').trim(),
  );

  let moreWrap = null;
  if (moreItems.length > 0) {
    let menuOpen = false;
    let outsideClickHandler = null;
    const menuEl = el('div', {
      className: 'dash-more-menu',
      role: 'menu',
      hidden: true,
    });
    const triggerBtn = el(
      'button',
      {
        type: 'button',
        className: 'dash-btn dash-btn-sm dash-more-trigger',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        title: '更多操作',
      },
      '更多 ▾',
    );

    const closeMenu = () => {
      menuOpen = false;
      menuEl.hidden = true;
      triggerBtn.setAttribute('aria-expanded', 'false');
      if (outsideClickHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('click', outsideClickHandler);
      }
      outsideClickHandler = null;
      if (closeOpenRowMoreMenu === closeMenu) {
        closeOpenRowMoreMenu = null;
      }
    };

    const openMenu = () => {
      dismissOpenRowMoreMenu();
      menuOpen = true;
      menuEl.hidden = false;
      triggerBtn.setAttribute('aria-expanded', 'true');
      closeOpenRowMoreMenu = closeMenu;
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        outsideClickHandler = (ev) => {
          if (moreWrap && typeof moreWrap.contains === 'function' && moreWrap.contains(ev.target)) {
            return;
          }
          closeMenu();
        };
        setTimeout(() => {
          if (menuOpen && outsideClickHandler) {
            document.addEventListener('click', outsideClickHandler);
          }
        }, 0);
      }
    };

    triggerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (menuOpen) closeMenu();
      else openMenu();
    });

    for (const item of moreItems) {
      menuEl.append(
        el(
          'button',
          {
            type: 'button',
            role: 'menuitem',
            className: `dash-more-item${item.danger ? ' is-danger' : ''}`,
            disabled: Boolean(item.disabled),
            title: item.title || item.label,
            onClick: (e) => {
              e.stopPropagation();
              closeMenu();
              item.onClick?.(prod);
            },
          },
          String(item.label),
        ),
      );
    }

    moreWrap = el('div', { className: 'dash-more-wrap' }, triggerBtn, menuEl);
  }

  return el(
    'div',
    { className: 'dash-row-actions dash-table-row-actions' },
    el(
      'button',
      {
        type: 'button',
        className: 'dash-btn dash-btn-sm',
        title: '进入单品维护',
        onClick: () => onMaintain?.(prod),
      },
      '维护',
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'dash-btn dash-btn-danger-soft dash-btn-sm',
        title: '删除商品',
        onClick: () => onDelete?.(prod),
      },
      '删除',
    ),
    moreWrap,
  );
}

function renderProductsView() {
  const canPublish = hasFeature(state.auth, FEATURE_KEYS.PLATFORM_PUBLISH);
  const canAi = hasFeature(state.auth, FEATURE_KEYS.AI_CHAT);
  const filterPills = [
    { key: 'all', label: '全部' },
    ...(canPublish
      ? [
          { key: 'unpacked', label: '待整理' },
          { key: 'incomplete', label: '有缺项' },
          { key: 'updated', label: '核心有更新' },
        ]
      : []),
    ...(canAi ? [{ key: 'unbound_kb', label: '未绑定知识库' }] : []),
  ];
  if (!filterPills.some((p) => p.key === state.productFilter)) {
    state.productFilter = 'all';
  }

  const resetAllFilters = () => {
    state.productSearch = '';
    state.productFilter = 'all';
    state.productShopFilter = 'all';
    state.productBrandFilter = 'all';
    void loadProducts().then(render);
  };

  const hasActiveFilter = Boolean(
    state.productSearch.trim() ||
    state.productFilter !== 'all' ||
    state.productShopFilter !== 'all' ||
    state.productBrandFilter !== 'all',
  );

  const searchInput = el('input', {
    type: 'search',
    className: 'dash-input',
    style: { maxWidth: '300px' },
    placeholder: '搜索标题 / 店铺 / 具体型号 / 型号 / item_id...',
    value: state.productSearch,
    onInput: (e) => {
      state.productSearch = e.target.value;
    },
    onSearch: (e) => {
      state.productSearch = e.target.value;
      void loadProducts().then(render);
    },
    onKeydown: (e) => {
      if (e.key === 'Enter' && !isImeComposing(e)) {
        void loadProducts().then(render);
      }
    },
  });

  const shopOptions = state.shops.length > 0 ? state.shops : deriveShopOptionsFromProducts(state.products);
  const totalShopProducts = shopOptions.reduce((sum, s) => sum + Number(s.count || 0), 0);
  const shopKeyValid =
    state.productShopFilter === 'all' || shopOptions.some((s) => s.key === state.productShopFilter);
  const effectiveShopKey = shopKeyValid ? state.productShopFilter : 'all';
  const shopSelect = el(
    'select',
    {
      className: 'dash-select dash-shop-select',
      'aria-label': '按店铺筛选',
      onChange: (e) => {
        state.productShopFilter = e.target.value || 'all';
        void loadProducts().then(render);
      },
    },
    el('option', { value: 'all', selected: effectiveShopKey === 'all' }, `全部店铺 (${totalShopProducts})`),
    ...shopOptions.map((shop) => {
      const label = shop.is_other
        ? `${shop.label}（未确定店铺） (${shop.count ?? 0})`
        : `${shop.label} (${shop.count ?? 0})`;
      return el(
        'option',
        { value: shop.key, selected: effectiveShopKey === shop.key },
        label,
      );
    }),
  );
  shopSelect.value = effectiveShopKey;

  const activeBrands = state.brands.filter((b) => b.status === 'active');
  const brandFilterValid =
    state.productBrandFilter === 'all' ||
    state.productBrandFilter === 'unset' ||
    state.brands.some((b) => b.brand_id === state.productBrandFilter);
  const effectiveBrandFilter = brandFilterValid ? state.productBrandFilter : 'all';
  const brandSelectFilter = el(
    'select',
    {
      className: 'dash-select dash-brand-filter-select',
      'aria-label': '按品牌筛选',
      onChange: (e) => {
        state.productBrandFilter = e.target.value || 'all';
        void loadProducts().then(render);
      },
    },
    el('option', { value: 'all', selected: effectiveBrandFilter === 'all' }, '全部品牌'),
    el('option', { value: 'unset', selected: effectiveBrandFilter === 'unset' }, '未设置品牌'),
    ...activeBrands.map((b) =>
      el(
        'option',
        { value: b.brand_id, selected: effectiveBrandFilter === b.brand_id },
        `${b.name} (${b.product_count ?? 0})`,
      ),
    ),
  );
  brandSelectFilter.value = effectiveBrandFilter;

  const activeFilterDesc = [];
  if (state.productSearch.trim()) activeFilterDesc.push(`关键词「${state.productSearch.trim()}」`);
  if (effectiveShopKey !== 'all') {
    const matchedShop = shopOptions.find((s) => s.key === effectiveShopKey);
    activeFilterDesc.push(`店铺「${matchedShop?.label || effectiveShopKey}」`);
  }
  if (effectiveBrandFilter !== 'all') {
    if (effectiveBrandFilter === 'unset') activeFilterDesc.push('品牌「未设置」');
    else {
      const mb = findBrandById(state.brands, effectiveBrandFilter);
      activeFilterDesc.push(`品牌「${mb?.name || effectiveBrandFilter}」`);
    }
  }
  if (state.productFilter !== 'all') {
    const matchedPill = filterPills.find((p) => p.key === state.productFilter);
    activeFilterDesc.push(`状态「${matchedPill?.label || state.productFilter}」`);
  }

  const selectedProducts = state.products.filter((p) => state.selectedProductIds.has(p.core_id || p.id));
  const allVisibleSelected =
    state.products.length > 0 && state.products.every((p) => state.selectedProductIds.has(p.core_id || p.id));
  const batchTargetCtrl =
    selectedProducts.length > 0
      ? createBrandSelect({
          brands: state.brands,
          value: state.batchTargetBrandId,
          allowUnset: true,
          compact: true,
          ariaLabel: '批量设置目标品牌',
          onCreateBrand: handleCreateBrand,
          onChange: (nextId) => {
            state.batchTargetBrandId = nextId;
          },
        })
      : null;

  return el(
    'div',
    { className: 'dash-main' },
    el(
      'div',
      { className: 'dash-page-header' },
      el('h1', { className: 'dash-page-title' }, '商品中心'),
      el(
        'div',
        { className: 'dash-row-actions' },
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-primary',
            onClick: openCreateProductModal,
          },
          svgIcon('plus', { size: 14 }),
          el('span', null, '新建产品'),
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn',
            onClick: () => {
              state.brandSuggestOpen = true;
              render();
            },
          },
          svgIcon('sparkles', { size: 14 }),
          el('span', null, '品牌识别'),
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn',
            onClick: () => {
              state.brandManagerOpen = true;
              render();
            },
          },
          '管理品牌',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn',
            onClick: () => void refreshRouteData(),
          },
          svgIcon('refresh', { size: 14 }),
          el('span', null, '刷新'),
        ),
      ),
    ),
    !state.health
      ? el(
          'div',
          { className: 'dash-notice err' },
          `后端服务暂未连接：${state.healthError || '连接超时'}。请先检查网络或在「系统设置」中确认服务连接状态。`,
        )
      : null,
    state.lastBrandBatch?.can_undo
      ? el(
          'div',
          { className: 'dash-notice ok brand-undo-banner' },
          el(
            'span',
            null,
            `已批量更新 ${state.lastBrandBatch.updated_count} 款商品的品牌（相关资料包已提示「核心有更新」，可按需手动重整）。`,
          ),
          el(
            'div',
            { style: { display: 'flex', gap: '8px' } },
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm',
                onClick: () => void handleUndoBrandBatch(),
              },
              '撤销本次',
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm',
                onClick: () => {
                  state.lastBrandBatch = null;
                  render();
                },
              },
              '知道了',
            ),
          ),
        )
      : null,
    state.notice
      ? el('div', { className: `dash-notice ${state.notice.tone}` }, state.notice.text)
      : null,
    el(
      'section',
      { className: 'dash-card' },
      el(
        'div',
        { className: 'dash-toolbar' },
        el(
          'div',
          { style: { display: 'flex', gap: '8px', alignItems: 'center', flex: '1', flexWrap: 'wrap' } },
          searchInput,
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn',
              onClick: () => void loadProducts().then(render),
            },
            '搜索',
          ),
          shopSelect,
          brandSelectFilter,
          hasActiveFilter
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn',
                  onClick: resetAllFilters,
                },
                '重置筛选',
              )
            : null,
        ),
        filterPills.length > 1
          ? el(
              'div',
              { className: 'dam-role-tabs' },
              ...filterPills.map((f) =>
                el(
                  'button',
                  {
                    type: 'button',
                    className: `dash-pill-btn ${state.productFilter === f.key ? 'is-active' : ''}`,
                    onClick: () => {
                      state.productFilter = f.key;
                      void loadProducts().then(render);
                    },
                  },
                  f.label,
                ),
              ),
            )
          : null,
      ),
      selectedProducts.length > 0 && batchTargetCtrl
        ? el(
            'div',
            { className: 'brand-selection-bar' },
            el('strong', null, `已勾选 ${selectedProducts.length} 款商品`),
            el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '批量设为：'),
            batchTargetCtrl.element,
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-primary dash-btn-sm',
                onClick: () => {
                  state.brandBatchConfirm = {
                    products: selectedProducts,
                    targetBrandId: state.batchTargetBrandId,
                  };
                  render();
                },
              },
              '预览并批量设置',
            ),
            selectedProducts.length === 2
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-sm',
                    title: '将手工档案与已采集 TB 档案无损合二为一（来源素材默认归入本地留档区）',
                    onClick: () => void openMergeProductModal(selectedProducts),
                  },
                  svgIcon('merge', { size: 14 }),
                  ' 合并这 2 款档案',
                )
              : null,
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm',
                onClick: () => {
                  state.selectedProductIds.clear();
                  render();
                },
              },
              '取消选择',
            ),
          )
        : null,
      state.products.length === 0
        ? el(
            'div',
            { className: 'dash-empty' },
            hasActiveFilter
              ? el(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' } },
                  el(
                    'span',
                    null,
                    `当前筛选条件（${activeFilterDesc.join(' · ')}）下暂无匹配商品。`,
                  ),
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'dash-btn dash-btn-sm',
                      onClick: resetAllFilters,
                    },
                    '重置全部筛选',
                  ),
                )
              : '暂无商品资料记录。可点击右上角「+ 新建产品文件夹」手工创建，或打开淘宝/天猫商品详情页通过悬浮采集条入库。',
          )
        : el(
            'div',
            { className: 'dash-table-scroll' },
            el(
              'table',
              { className: 'dash-table dash-table-products' },
              el(
                'thead',
                null,
                el(
                  'tr',
                  null,
                  el(
                    'th',
                    { className: 'col-check' },
                    el('input', {
                      type: 'checkbox',
                      'aria-label': '全选当前商品',
                      checked: allVisibleSelected,
                      onChange: (e) => {
                        if (e.target.checked) {
                          for (const p of state.products) state.selectedProductIds.add(p.core_id || p.id);
                        } else {
                          state.selectedProductIds.clear();
                        }
                        render();
                      },
                    }),
                  ),
                  el('th', { className: 'col-info' }, '商品信息'),
                  el('th', { className: 'col-stats' }, '素材统计'),
                  canPublish ? el('th', { className: 'col-plat' }, '拼多多') : null,
                  canPublish ? el('th', { className: 'col-plat' }, '淘宝') : null,
                  canPublish ? el('th', { className: 'col-plat' }, '京东') : null,
                  el('th', { className: 'col-actions' }, '操作'),
                ),
              ),
              el(
                'tbody',
                null,
                ...state.products.map((prod) => {
                  const coreId = prod.core_id || prod.id;
                  const st = prod.stats || prod.asset_counts || {};
                  const isSelected = state.selectedProductIds.has(coreId);
                  const resolvedBrand = prod.brand || findBrandById(state.brands, prod.brand_id);
                  const openPlatPack = (plat) => navigateTo(`#product/${encodeURIComponent(coreId)}/packs/${plat}`);
                  return el(
                    'tr',
                    { className: isSelected ? 'is-row-checked' : '' },
                    el(
                      'td',
                      { className: 'col-check' },
                      el('input', {
                        type: 'checkbox',
                        'aria-label': `选择 ${prod.title || coreId}`,
                        checked: isSelected,
                        onChange: (e) => {
                          if (e.target.checked) state.selectedProductIds.add(coreId);
                          else state.selectedProductIds.delete(coreId);
                          render();
                        },
                      }),
                    ),
                    el(
                      'td',
                      { className: 'col-info' },
                      el(
                        'div',
                        { className: 'dash-prod-cell' },
                        renderProductCoverThumb(prod, {
                          thumbLoader: dashboardCoverThumbLoader,
                          onPreview: (sha256, targetProd) => {
                            openMediaLightbox({
                              items: [
                                {
                                  type: 'image',
                                  sha256,
                                  title: targetProd?.title || coreId,
                                  subtitle: String(targetProd?.specific_model || '').trim() || '首张主图',
                                },
                              ],
                              startIndex: 0,
                              loadLocalMediaUrl,
                            });
                          },
                        }),
                        el(
                          'div',
                          { className: 'dash-prod-body' },
                          el(
                            'button',
                            {
                              type: 'button',
                              className: 'dash-prod-title dash-prod-title-btn',
                              title: prod.title || coreId,
                              onClick: () => navigateTo(`#product/${encodeURIComponent(coreId)}`),
                            },
                            prod.title || coreId,
                          ),
                          renderProductMetaBadges(prod, {
                            resolvedBrand,
                            showDifyBadge: false,
                          }),
                        ),
                      ),
                    ),
                    el('td', { className: 'col-stats' }, renderAssetStatsCell(st)),
                    canPublish
                      ? el(
                          'td',
                          {
                            className: 'col-plat is-clickable',
                            role: 'button',
                            tabindex: '0',
                            'aria-label': `查看 ${prod.title || coreId} 拼多多发布包`,
                            title: '点击直达拼多多发布包',
                            onClick: () => openPlatPack('pdd'),
                            onKeydown: (e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault?.();
                                openPlatPack('pdd');
                              }
                            },
                          },
                          renderPlatformPackCell(prod, 'pdd'),
                        )
                      : null,
                    canPublish
                      ? el(
                          'td',
                          {
                            className: 'col-plat is-clickable',
                            role: 'button',
                            tabindex: '0',
                            'aria-label': `查看 ${prod.title || coreId} 淘宝发布包`,
                            title: '点击直达淘宝发布包',
                            onClick: () => openPlatPack('tb'),
                            onKeydown: (e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault?.();
                                openPlatPack('tb');
                              }
                            },
                          },
                          renderPlatformPackCell(prod, 'tb'),
                        )
                      : null,
                    canPublish
                      ? el(
                          'td',
                          {
                            className: 'col-plat is-clickable',
                            role: 'button',
                            tabindex: '0',
                            'aria-label': `查看 ${prod.title || coreId} 京东发布包`,
                            title: '点击直达京东发布包',
                            onClick: () => openPlatPack('jd'),
                            onKeydown: (e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault?.();
                                openPlatPack('jd');
                              }
                            },
                          },
                          renderPlatformPackCell(prod, 'jd'),
                        )
                      : null,
                    el(
                      'td',
                      { className: 'col-actions' },
                      renderProductRowActions(prod, {
                        onMaintain: () => navigateTo(`#product/${encodeURIComponent(coreId)}`),
                        onDelete: () => openDeleteConfirmModal(prod),
                        extraActions: [],
                      }),
                    ),
                  );
                }),
              ),
            ),
          ),
    ),
  );
}

function renderCoreFactsTab(product) {
  const coreId = product.core_id || product.id;
  const form = {
    title: product.title || '',
    model_code: product.model_code || '',
    specific_model: product.specific_model || '',
    brand_id: product.brand_id || '',
    source_shop_name: product.source_shop_name || '',
    notes: product.notes || '',
    skus: (Array.isArray(product.skus) ? product.skus : []).map((s) => {
      const rawCurrent = s.current_price ?? s.source_current_price ?? '';
      const rawOriginal = s.original_price ?? s.source_original_price ?? '';
      return {
        ...s,
        sku_id: s.sku_id || s.source_sku_id || '',
        spec: s.spec || s.name || '',
        merchant_code: s.merchant_code || '',
        current_price: rawCurrent === null || rawCurrent === undefined ? '' : String(rawCurrent),
        original_price: rawOriginal === null || rawOriginal === undefined ? '' : String(rawOriginal),
        stock: s.stock ?? '',
        enabled: s.enabled !== false && s.disposition !== 'exclude',
        _isNew: false,
        _codeTouched: false,
      };
    }),
  };

  let saving = false;
  let coreDirty = false;
  let submittedOnce = false;
  state.coreDirty = false;
  let localNotice = null;
  const wrap = el('section', { className: 'dash-card' });

  function syncSkuCodeTag(sku, tagEl) {
    const ok = MERCHANT_CODE_RE.test(String(sku.merchant_code || '').trim());
    if (ok) {
      tagEl.className = 'dash-tag tag-ok';
      tagEl.textContent = '✓';
      return;
    }
    if (sku._isNew && !sku._codeTouched && !submittedOnce) {
      tagEl.className = 'dash-tag';
      tagEl.textContent = '待填写';
      return;
    }
    tagEl.className = 'dash-tag tag-danger';
    tagEl.textContent = '缺失/不规范';
  }

  function draw() {
    withScrollPreservation(wrap, () => {
      clearNode(wrap);
      const saveHintEl = el('span', { className: 'dash-save-hint' }, '');
    const saveCoreBtnEl = el(
      'button',
      {
        type: 'button',
        className: 'dash-btn',
        disabled: saving,
        onClick: async () => {
          submittedOnce = true;
          for (let i = 0; i < form.skus.length; i += 1) {
            const rawOp = String(form.skus[i].original_price ?? '').trim();
            if (rawOp !== '') {
              const numOp = Number(rawOp);
              if (!Number.isFinite(numOp) || numOp < 0 || !/^\d+(?:\.\d{1,2})?$/.test(rawOp)) {
                localNotice = {
                  tone: 'err',
                  text: `SKU「${form.skus[i].spec || `#${i + 1}`}」原价格式不正确，请输入非负数字（最多两位小数）`,
                };
                draw();
                return;
              }
            }
          }
          saving = true;
          localNotice = null;
          draw();
          try {
            const cleanSkus = form.skus.map(({ _isNew, _codeTouched, ...rest }) => {
              const rawOp = String(rest.original_price ?? '').trim();
              const parsedOp = rawOp === '' ? null : Number(Number(rawOp).toFixed(2));
              return {
                ...rest,
                original_price: parsedOp,
                source_original_price: parsedOp,
              };
            });
            await swOrThrow(MSG.PRODUCT_CORE_PATCH, {
              core_id: coreId,
              title: form.title.trim(),
              model_code: form.model_code.trim(),
              specific_model: form.specific_model.trim(),
              brand_id: form.brand_id,
              source_shop_name: form.source_shop_name.trim(),
              notes: form.notes.trim(),
              skus: cleanSkus,
            });
            for (const s of form.skus) {
              s._isNew = false;
            }
            coreDirty = false;
            state.coreDirty = false;
            localNotice = { tone: 'ok', text: '核心事实、品牌与 SKU 修订版已保存并同步三平台' };
            await loadCurrentProduct();
          } catch (err) {
            localNotice = { tone: 'err', text: `保存失败：${err.message}` };
          } finally {
            saving = false;
            draw();
          }
        },
      },
      '保存核心修订',
    );
    const syncCoreSaveUi = () => {
      saveCoreBtnEl.disabled = saving;
      saveCoreBtnEl.className = `dash-btn ${coreDirty ? 'dash-btn-save-dirty' : ''}`;
      saveCoreBtnEl.textContent = saving ? '保存中...' : '保存核心修订';
      saveHintEl.className = `dash-save-hint ${coreDirty ? 'is-dirty' : ''}`;
      saveHintEl.textContent = coreDirty
        ? '● 核心资料或 SKU 已修改，请点击右侧按钮保存并同步三平台'
        : '修改字段或增删 SKU 后，点击右侧按钮落盘';
    };
    const markCoreDirty = () => {
      coreDirty = true;
      state.coreDirty = true;
      syncCoreSaveUi();
    };
    syncCoreSaveUi();

    const coreBrandHintEl = el(
      'div',
      { className: 'dash-muted packs-brand-hint' },
      describeBrandPublishBehavior(findBrandById(state.brands, form.brand_id) || product.brand || null),
    );
    const coreBrandCtrl = createBrandSelect({
      brands: state.brands,
      value: form.brand_id,
      allowUnset: true,
      ariaLabel: '核心商品品牌',
      onCreateBrand: handleCreateBrand,
      onChange: (nextId, nextBrand) => {
        form.brand_id = nextId;
        coreBrandHintEl.textContent = describeBrandPublishBehavior(nextBrand);
        markCoreDirty();
      },
    });

    appendChildren(wrap,
      el('h3', { className: 'dash-card-heading' }, '核心商品事实与 SKU 商家编码维护'),
      el(
        'div',
        { className: 'dash-muted' },
        '修改保存后将生成不可变核心修订版（Core Revision）；商家编码须为 2~64 位字母数字及 . _ / - 组合。',
      ),
      localNotice ? el('div', { className: `dash-notice ${localNotice.tone}` }, localNotice.text) : null,
      el(
        'div',
        { className: 'dash-form-grid' },
        el(
          'label',
          { className: 'dash-field dash-field-full' },
          el('span', { className: 'dash-field-label' }, '核心商品标题'),
          el('input', {
            type: 'text',
            className: 'dash-input',
            value: form.title,
            onInput: (e) => {
              form.title = e.target.value;
              markCoreDirty();
            },
          }),
        ),
        el(
          'div',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, '品牌归属（三平台共用）'),
          coreBrandCtrl.element,
          coreBrandHintEl,
        ),
        el(
          'label',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, '商品型号归属 (model_code)'),
          el('input', {
            type: 'text',
            className: 'dash-input dash-mono',
            placeholder: '例如：高原系列 / RH-M12',
            value: form.model_code,
            onInput: (e) => {
              form.model_code = e.target.value;
              markCoreDirty();
            },
          }),
        ),
        el(
          'label',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, '商品具体型号 (specific_model)'),
          el('input', {
            type: 'text',
            className: 'dash-input dash-mono',
            placeholder: '例如：BCT0212',
            value: form.specific_model,
            onInput: (e) => {
              form.specific_model = e.target.value;
              markCoreDirty();
            },
          }),
        ),
        el(
          'label',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, '来源店铺名称（留空归入「其他」）'),
          el('input', {
            type: 'text',
            className: 'dash-input',
            placeholder: '例如：示例品牌旗舰店',
            value: form.source_shop_name,
            onInput: (e) => {
              form.source_shop_name = e.target.value;
              markCoreDirty();
            },
          }),
        ),
        el(
          'label',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, '内部备注'),
          el('input', {
            type: 'text',
            className: 'dash-input',
            value: form.notes,
            onInput: (e) => {
              form.notes = e.target.value;
              markCoreDirty();
            },
          }),
        ),
      ),
      el(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '14px', marginBottom: '6px' } },
        el('h4', { className: 'dash-sub-heading', style: { margin: '0' } }, `SKU 列表 (${form.skus.length})`),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm',
            onClick: () => {
              form.skus.push({
                sku_id: `sku_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                spec: `新规格 ${form.skus.length + 1}`,
                merchant_code: '',
                stock: 100,
                current_price: '',
                original_price: '',
                enabled: true,
                _isNew: true,
                _codeTouched: false,
              });
              coreDirty = true;
              state.coreDirty = true;
              draw();
            },
          },
          '+ 新增 SKU',
        ),
      ),
      form.skus.length === 0
        ? el('div', { className: 'dash-empty' }, '该商品暂无 SKU 记录，可点击右上角「+ 新增 SKU」。')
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
                  el('th', null, '采用'),
                  el('th', null, '规格名'),
                  el('th', null, '商家编码（实时校验）'),
                  el('th', null, '原价 (¥)'),
                  el('th', null, '操作'),
                ),
              ),
              el(
                'tbody',
                null,
                ...form.skus.map((sku, skuIdx) => {
                  const codeTagEl = el('span', { className: 'dash-tag' }, '');
                  syncSkuCodeTag(sku, codeTagEl);
                  return el(
                    'tr',
                    null,
                    el(
                      'td',
                      null,
                      el('input', {
                        type: 'checkbox',
                        'aria-label': `采用规格 ${sku.spec || `#${skuIdx + 1}`}`,
                        checked: sku.enabled,
                        onChange: (e) => {
                          sku.enabled = Boolean(e.target.checked);
                          markCoreDirty();
                        },
                      }),
                    ),
                    el(
                      'td',
                      null,
                      el('input', {
                        type: 'text',
                        className: 'dash-input',
                        'aria-label': `SKU ${skuIdx + 1} 规格名称`,
                        value: sku.spec,
                        onInput: (e) => {
                          sku.spec = e.target.value;
                          markCoreDirty();
                        },
                      }),
                    ),
                    el(
                      'td',
                      null,
                      el(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                        el('input', {
                          type: 'text',
                          className: 'dash-input dash-mono',
                          'aria-label': `SKU ${skuIdx + 1} 商家编码`,
                          placeholder: '必填商家编码',
                          value: sku.merchant_code,
                          onInput: (e) => {
                            sku.merchant_code = e.target.value;
                            syncSkuCodeTag(sku, codeTagEl);
                            markCoreDirty();
                          },
                          onBlur: () => {
                            if (!sku._codeTouched) {
                              sku._codeTouched = true;
                              syncSkuCodeTag(sku, codeTagEl);
                            }
                          },
                        }),
                        codeTagEl,
                      ),
                    ),
                    el(
                      'td',
                      null,
                      el(
                        'div',
                        { className: 'core-sku-price-cell' },
                        el('input', {
                          type: 'text',
                          inputmode: 'decimal',
                          className: 'dash-input dash-mono core-sku-price-input',
                          'aria-label': `SKU ${skuIdx + 1} 原价`,
                          placeholder: '如 128.00',
                          title:
                            sku.current_price !== ''
                              ? `设置 SKU 原价（采集现价参考：¥${sku.current_price}）`
                              : '设置 SKU 原价（保存后同步供三平台资料包预填参考）',
                          value: sku.original_price,
                          onInput: (e) => {
                            sku.original_price = e.target.value;
                            markCoreDirty();
                          },
                        }),
                        sku.current_price !== '' && String(sku.current_price) !== String(sku.original_price)
                          ? el(
                              'span',
                              { className: 'dash-muted dash-mono core-sku-ref-price', title: '采集来源现价参考' },
                              `现价 ¥${sku.current_price}`,
                            )
                          : null,
                      ),
                    ),
                    el(
                      'td',
                      null,
                      el(
                        'button',
                        {
                          type: 'button',
                          className: 'dash-btn dash-btn-sm dash-btn-danger-soft',
                          title: '删除该 SKU（点击「保存核心修订」后同步清理三平台）',
                          onClick: () => {
                            form.skus.splice(skuIdx, 1);
                            coreDirty = true;
                            state.coreDirty = true;
                            draw();
                          },
                        },
                        '删除',
                      ),
                    ),
                  );
                }),
              ),
            ),
          ),
      el(
        'div',
        { className: 'dash-form-actions' },
        saveHintEl,
        saveCoreBtnEl,
      ),
    );
    });
  }

  draw();
  return wrap;
}

function renderHistoryTab(product) {
  const revisions = Array.isArray(product.revisions) ? product.revisions : [];
  const receipts = Array.isArray(product.publications) ? product.publications : [];

  return el(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
    el(
      'section',
      { className: 'dash-card' },
      el('h3', { className: 'dash-card-heading' }, `核心修订与打包版本历史 (${revisions.length})`),
      revisions.length === 0
        ? el('div', { className: 'dash-muted' }, '当前为核心初始版本，后续每次采集更新、AI 确认采纳与打包都会留痕。')
        : el(
            'div',
            { className: 'dash-table-scroll' },
            el(
              'table',
              { className: 'dash-table dash-table-compact' },
              el(
                'thead',
                null,
                el('tr', null, el('th', null, '版本'), el('th', null, '类型'), el('th', null, '时间'), el('th', null, '摘要')),
              ),
              el(
                'tbody',
                null,
                ...revisions.map((r) =>
                  el(
                    'tr',
                    null,
                    el('td', { className: 'dash-mono' }, r.version || r.revision || '—'),
                    el('td', null, r.kind || r.event || '修订'),
                    el('td', { className: 'dash-mono dash-muted' }, r.created_at || '—'),
                    el('td', null, r.summary || r.note || '—'),
                  ),
                ),
              ),
            ),
          ),
    ),
    el(
      'section',
      { className: 'dash-card' },
      el('h3', { className: 'dash-card-heading' }, `三平台发布回执 (${receipts.length})`),
      receipts.length === 0
        ? el('div', { className: 'dash-muted' }, '暂无发布回执。您在三平台发布页人工保存草稿/放入仓库后，点击「记录草稿回执」即可归档。')
        : el(
            'div',
            { className: 'dash-table-scroll' },
            el(
              'table',
              { className: 'dash-table dash-table-compact' },
              el(
                'thead',
                null,
                el('tr', null, el('th', null, '平台'), el('th', null, '店铺'), el('th', null, '草稿/商品 ID'), el('th', null, '状态'), el('th', null, '记录时间')),
              ),
              el(
                'tbody',
                null,
                ...receipts.map((rec) =>
                  el(
                    'tr',
                    null,
                    el('td', null, PLATFORM_URLS[rec.platform]?.label || rec.platform),
                    el('td', { className: 'dash-mono', title: rec.shop_id || '' }, rec.shop_name || rec.shop_id || '—'),
                    el('td', { className: 'dash-mono' }, rec.draft_id || rec.remote_goods_id || '—'),
                    el('td', null, el('span', { className: 'dash-tag tag-ok' }, rec.status || '已保存草稿')),
                    el('td', { className: 'dash-mono dash-muted' }, rec.created_at || '—'),
                  ),
                ),
              ),
            ),
          ),
    ),
  );
}

function renderProductDetailView() {
  const canCapture = hasFeature(state.auth, FEATURE_KEYS.DATA_CAPTURE);
  const canPublish = hasFeature(state.auth, FEATURE_KEYS.PLATFORM_PUBLISH);
  const canAi = hasFeature(state.auth, FEATURE_KEYS.AI_CHAT);
  const backHash = canCapture ? '#products' : getFirstAllowedDashboardHash(state.auth);
  const product = state.currentProduct;
  if (!product) {
    return el(
      'div',
      { className: 'dash-main' },
      el(
        'div',
        { className: 'dash-page-header' },
        el('button', { type: 'button', className: 'dash-btn', onClick: () => navigateTo(backHash) }, '← 返回列表'),
      ),
      state.notice
        ? el('div', { className: `dash-notice ${state.notice.tone}` }, state.notice.text)
        : el('div', { className: 'dash-empty' }, '正在加载商品资料...'),
    );
  }

  const coreId = product.core_id || product.id;
  const anyPlatformPending = findAnyPlatformPendingState(product);
  const tabs = [
    ...(canCapture ? [{ key: 'core', label: '1. 核心档案与 SKU' }] : []),
    ...(canCapture ? [{ key: 'dam', label: '2. 图片素材（DAM）' }] : []),
    ...(canPublish
      ? [
          {
            key: 'packs',
            label: '3. 平台发布包',
            badge: anyPlatformPending.needsSync ? anyPlatformPending.badgeText : '',
            badgeTitle: anyPlatformPending.summaryText,
          },
        ]
      : []),
    ...(canPublish ? [{ key: 'history', label: '版本与回执' }] : []),
  ];
  if (tabs.length > 0 && !tabs.some((t) => t.key === state.detailTab)) {
    state.detailTab = tabs[0].key;
  }

  const isPackEditPage = state.detailTab === 'packs' && state.detailMode === 'edit';

  let tabContent = null;
  if (state.detailTab === 'packs') {
    const pendingNotice =
      state.pendingPackNotice && state.pendingPackNotice.platform === state.detailPlatform
        ? state.pendingPackNotice.notice
        : null;
    if (pendingNotice) state.pendingPackNotice = null;
    tabContent = renderPlatformPacks({
      product,
      initialPlatform: state.detailPlatform,
      initialMode: state.detailMode,
      initialNotice: pendingNotice,
      hideInlineBackBtn: isPackEditPage,
      onNavigateMode: (plat, nextMode, navOpts = {}) => {
        const cleanPlat = ['pdd', 'tb', 'jd'].includes(plat) ? plat : state.detailPlatform;
        const cleanMode = nextMode === 'edit' ? 'edit' : 'view';
        state.detailPlatform = cleanPlat;
        state.detailMode = cleanMode;
        state.pendingPackNotice = navOpts?.notice
          ? { platform: cleanPlat, notice: navOpts.notice }
          : null;
        const targetHash =
          cleanMode === 'edit'
            ? `#product/${encodeURIComponent(coreId)}/packs/${cleanPlat}/edit`
            : `#product/${encodeURIComponent(coreId)}/packs/${cleanPlat}`;
        if (window.location.hash !== targetHash) {
          navigateTo(targetHash);
        } else {
          render();
        }
      },
      loadLatestPack: (cid, plat, shopId = '') =>
        swOrThrow(MSG.PACK_LATEST, {
          core_id: cid,
          platform: plat,
          ...(shopId ? { shop_id: shopId } : {}),
        }),
      loadMappings: (query) => swOrThrow(MSG.MATERIAL_MAPPINGS_GET, query),
      loadPublishShops: (plat) =>
        swOrThrow(MSG.PUBLISH_SHOPS_LIST, plat ? { platform: plat } : {}),
      onCreatePublishShop: (payload) => swOrThrow(MSG.PUBLISH_SHOP_CREATE, payload),
      onUpdatePublishShop: (payload) => swOrThrow(MSG.PUBLISH_SHOP_UPDATE, payload),
      onMergePublishShops: (payload) => swOrThrow(MSG.PUBLISH_SHOPS_MERGE, payload),
      onClaimLegacyShops: (payload) => swOrThrow(MSG.PUBLISH_SHOPS_CLAIM_LEGACY, payload),
      onSaveShopBinding: (payload) => swOrThrow(MSG.PACK_SHOP_BINDING_SAVE, payload),
      onSyncStatusLoaded: (plat, syncSt, uploads, latestPack = null) => {
        if (state.currentProduct?.core_id === coreId) {
          state.currentProduct.platform_sync = {
            ...(state.currentProduct.platform_sync || {}),
            [plat]: syncSt,
          };
          if (latestPack && typeof latestPack === 'object') {
            state.currentProduct.packs = {
              ...(state.currentProduct.packs || {}),
              [plat]: latestPack,
            };
          }
          if (Array.isArray(uploads)) {
            state.currentProduct.platform_uploads = {
              ...(state.currentProduct.platform_uploads || {}),
              [plat]: uploads,
            };
          }
          syncDetailPacksTabBadge();
        }
      },
      onAckPlatformSync: async (plat, shopId = '') => {
        const res = await swOrThrow(MSG.PACK_SYNC_ACK, {
          core_id: coreId,
          platform: plat,
          ...(shopId ? { shop_id: shopId } : {}),
        });
        const nextSync = res?.sync_status || null;
        if (nextSync && state.currentProduct?.core_id === coreId) {
          state.currentProduct.platform_sync = {
            ...(state.currentProduct.platform_sync || {}),
            [plat]: nextSync,
          };
          const listIdx = Array.isArray(state.products)
            ? state.products.findIndex((p) => (p.core_id || p.id) === coreId)
            : -1;
          if (listIdx >= 0) {
            const target = state.products[listIdx];
            state.products[listIdx] = {
              ...target,
              platform_sync: {
                ...(target.platform_sync || {}),
                [plat]: {
                  ...(target.platform_sync?.[plat] || {}),
                  has_uploaded: Boolean(nextSync.has_uploaded),
                  upload_count: Number(nextSync.upload_count || 0),
                  needs_update: Boolean(nextSync.needs_update),
                  pack_stale: Boolean(nextSync.pack_stale),
                  material_stale: Boolean(nextSync.material_stale),
                  publish_stale: Boolean(nextSync.publish_stale),
                  manual_ack_at: nextSync.manual_ack_at || '',
                  badge_text: nextSync.badge_text || '',
                  summary_text: nextSync.summary_text || '',
                  changes: Array.isArray(nextSync.changes) ? nextSync.changes : [],
                  pack_changes: Array.isArray(nextSync.pack_changes) ? nextSync.pack_changes : [],
                  stale_shops: Array.isArray(nextSync.stale_shops) ? nextSync.stale_shops : [],
                  shops: Array.isArray(nextSync.shops) ? nextSync.shops : [],
                },
              },
            };
          }
          syncDetailPacksTabBadge();
        }
        return res;
      },
      onSaveDraft: (cid, plat, draft) =>
        swOrThrow(MSG.PACK_DRAFT_PATCH, { core_id: cid, platform: plat, ...draft }),
      onSaveCoreSkus: async (cid, skus) => {
        const updated = await swOrThrow(MSG.PRODUCT_CORE_PATCH, { core_id: cid, skus });
        if (updated && state.currentProduct?.core_id === cid) {
          state.currentProduct = updated;
          syncDetailPacksTabBadge();
        }
        return updated;
      },
      brands: state.brands,
      onChangeProductBrand: async (cid, nextBrandId) => {
        const updated = await swOrThrow(MSG.PRODUCT_CORE_PATCH, { core_id: cid, brand_id: nextBrandId });
        if (updated && state.currentProduct?.core_id === cid) {
          state.currentProduct = updated;
          syncDetailPacksTabBadge();
        }
        await loadBrands();
        return updated;
      },
      onCreateBrand: handleCreateBrand,
      onCompilePack: async (cid, plat, draft) => {
        const compiled = await swOrThrow(MSG.PACK_COMPILE, { core_id: cid, platform: plat, ...draft });
        await loadCurrentProduct();
        return compiled;
      },
      onCreateAiProposal: hasFeature(state.auth, FEATURE_KEYS.AI_CHAT)
        ? (payload) => swOrThrow(MSG.AI_PROPOSAL_CREATE, payload)
        : null,
      onConfirmAiProposal: hasFeature(state.auth, FEATURE_KEYS.AI_CHAT)
        ? (payload) => swOrThrow(MSG.AI_PROPOSAL_CONFIRM, payload)
        : null,
      onOpenExternalUrl: (url) => void sendSw(MSG.OPEN_URL_TAB, { url }),
      onOpenDam: canCapture ? () => navigateTo(`#product/${encodeURIComponent(coreId)}/dam`) : null,
      loadLocalMediaUrl,
      loadAiConfig: hasFeature(state.auth, FEATURE_KEYS.AI_CHAT)
        ? () => swOrThrow(MSG.AI_CONFIG_GET)
        : null,
      loadCachedAiModels: hasFeature(state.auth, FEATURE_KEYS.AI_CHAT)
        ? (query) => swOrThrow(MSG.AI_MODELS_GET, query || {})
        : null,
      onSwitchAiModel: hasFeature(state.auth, FEATURE_KEYS.AI_CHAT)
        ? (payload) => swOrThrow(MSG.AI_CONFIG_SAVE, payload)
        : null,
    });
  } else if (state.detailTab === 'dam') {
    const damInitialNotice =
      state.pendingDamNotice?.coreId === coreId ? state.pendingDamNotice.notice : null;
    if (damInitialNotice) state.pendingDamNotice = null;
    tabContent = renderDamGallery({
      product,
      initialNotice: damInitialNotice,
      loadLocalMediaUrl,
      onSaveAssets: async (payload) => {
        const updatedAssets = await swOrThrow(MSG.PRODUCT_ASSETS_PATCH, { core_id: coreId, ...payload });
        await loadCurrentProduct();
        return updatedAssets;
      },
      onDeleteAsset: async (deleteSpec) => {
        const res = await swOrThrow(MSG.PRODUCT_ASSET_DELETE, { core_id: coreId, ...deleteSpec });
        await loadCurrentProduct();
        return res;
      },
      onBackupAsset: async (backupSpec) => {
        const created = await swOrThrow(MSG.PRODUCT_ASSET_BACKUP, { core_id: coreId, ...backupSpec });
        await loadCurrentProduct();
        return created;
      },
      onAdaptVideo: async ({ asset_id, targets }) => {
        const res = await swOrThrow(MSG.PRODUCT_ASSET_ADAPT_VIDEO, {
          core_id: coreId,
          asset_id,
          targets,
        });
        await loadCurrentProduct();
        return res;
      },
      onSaveSkus: async (nextSkus) => {
        const updated = await swOrThrow(MSG.PRODUCT_CORE_PATCH, { core_id: coreId, skus: nextSkus });
        await loadCurrentProduct();
        return updated;
      },
      onUploadSupplement: async (uploadSpec) => {
        const { deferRefresh, ...payload } = uploadSpec || {};
        const uploaded = await swOrThrow(MSG.PRODUCT_ASSET_UPLOAD, { core_id: coreId, ...payload });
        if (!deferRefresh) {
          await loadCurrentProduct();
          render();
        }
        return uploaded;
      },
      onRefreshProduct: async (notice) => {
        await loadCurrentProduct();
        if (notice) state.pendingDamNotice = { coreId, notice };
        render();
      },
    });
  } else if (state.detailTab === 'core') {
    tabContent = renderCoreFactsTab(product);
  } else {
    tabContent = renderHistoryTab(product);
  }

  const detailTitleText = isPackEditPage
    ? `编辑 ${PLATFORM_URLS[state.detailPlatform]?.label || ''} 资料包 · ${product.title || coreId}`
    : product.title || coreId;
  const detailBrand = product.brand || findBrandById(state.brands, product.brand_id);

  let detailMoreWrap = null;
  if (!isPackEditPage && canCapture) {
    let detailMenuOpen = false;
    let detailOutsideHandler = null;
    const detailMenuEl = el('div', {
      className: 'dash-more-menu',
      role: 'menu',
      hidden: true,
    });
    const detailMoreTrigger = el(
      'button',
      {
        type: 'button',
        className: 'dash-btn dash-btn-sm dash-more-trigger',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        'aria-label': '更多商品操作',
        title: '更多操作',
      },
      '更多 ▾',
    );
    const closeDetailMenu = () => {
      detailMenuOpen = false;
      detailMenuEl.hidden = true;
      detailMoreTrigger.setAttribute('aria-expanded', 'false');
      if (detailOutsideHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('click', detailOutsideHandler);
      }
      detailOutsideHandler = null;
      if (closeOpenRowMoreMenu === closeDetailMenu) {
        closeOpenRowMoreMenu = null;
      }
    };
    const openDetailMenu = () => {
      dismissOpenRowMoreMenu();
      detailMenuOpen = true;
      detailMenuEl.hidden = false;
      detailMoreTrigger.setAttribute('aria-expanded', 'true');
      closeOpenRowMoreMenu = closeDetailMenu;
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        detailOutsideHandler = (ev) => {
          if (detailMoreWrap && typeof detailMoreWrap.contains === 'function' && detailMoreWrap.contains(ev.target)) {
            return;
          }
          closeDetailMenu();
        };
        setTimeout(() => {
          if (detailMenuOpen && detailOutsideHandler) {
            document.addEventListener('click', detailOutsideHandler);
          }
        }, 0);
      }
    };
    detailMoreTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      if (detailMenuOpen) closeDetailMenu();
      else openDetailMenu();
    });
    detailMenuEl.append(
      el(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          className: 'dash-more-item',
          title: canAi
            ? '与其他同型号或手工新建档案事后无损合并（保留留档素材并清理重复索引）'
            : '与其他同型号或手工新建档案事后无损合并（保留留档素材）',
          onClick: (e) => {
            e.stopPropagation();
            closeDetailMenu();
            void openMergeProductModal([product]);
          },
        },
        '合并档案',
      ),
      el(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          className: 'dash-more-item is-danger',
          title: '删除商品资料',
          onClick: (e) => {
            e.stopPropagation();
            closeDetailMenu();
            openDeleteConfirmModal(product);
          },
        },
        '删除商品',
      ),
    );
    detailMoreWrap = el('div', { className: 'dash-more-wrap' }, detailMoreTrigger, detailMenuEl);
  }

  return el(
    'div',
    { className: 'dash-main' },
    el(
      'div',
      { className: 'dash-page-header dash-detail-head-stack' },
      el(
        'div',
        { className: 'dash-detail-head-row' },
        el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '10px', minWidth: '0', flex: '1' } },
          isPackEditPage
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm packs-header-back-btn',
                  style: { flexShrink: '0' },
                  onClick: () => {
                    if (!confirmDiscardCoreDirty()) return;
                    navigateTo(`#product/${encodeURIComponent(coreId)}/packs/${state.detailPlatform}`);
                  },
                },
                '← 返回信息浏览',
              )
            : el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  style: { flexShrink: '0' },
                  onClick: () => {
                    if (!confirmDiscardCoreDirty()) return;
                    navigateTo(backHash);
                  },
                },
                '← 返回列表',
              ),
          el(
            'h1',
            {
              className: 'dash-page-title',
              title: product.title || coreId,
              style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: '0' },
            },
            detailTitleText,
          ),
        ),
        el(
          'div',
          { className: 'dash-row-actions', style: { flexShrink: '0' } },
          hasFeature(state.auth, FEATURE_KEYS.AI_CHAT)
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  onClick: () => navigateTo(`#chat/${encodeURIComponent(coreId)}`),
                },
                svgIcon('message', { size: 14 }),
                el('span', null, 'AI 助手'),
              )
            : null,
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              onClick: () => void loadCurrentProduct().then(render),
            },
            svgIcon('refresh', { size: 14 }),
            el('span', null, '刷新'),
          ),
          detailMoreWrap,
        ),
      ),
      el(
        'div',
        { className: 'dash-detail-meta-row' },
        renderManualProductBadge(product, { tag: true }),
        renderBrandBadge(detailBrand, {
          compact: true,
          title: detailBrand?.name ? `所属品牌：${detailBrand.name}` : '未设置品牌',
          onClick: null,
        }),
        el(
          'span',
          { className: 'dash-tag', title: '来源店铺' },
          String(product.source_shop_name || '').trim() || UNASSIGNED_SHOP_LABEL,
        ),
        product.specific_model
          ? el('span', { className: 'dash-tag dash-mono', title: '具体型号' }, product.specific_model)
          : null,
        null,
      ),
    ),
    !isPackEditPage
      ? el(
          'div',
          { className: 'dash-tabs' },
          ...tabs.map((t) =>
            el(
              'button',
              {
                type: 'button',
                className: `dash-tab ${state.detailTab === t.key ? 'is-active' : ''} ${t.badge ? 'has-update-alert' : ''}`,
                dataset: { tabKey: t.key },
                onClick: () => {
                  if (state.detailTab === t.key) return;
                  if (!confirmDiscardCoreDirty()) return;
                  state.detailTab = t.key;
                  state.detailMode = 'view';
                  if (typeof window !== 'undefined' && window.history?.replaceState) {
                    const nextHash = t.key === 'packs'
                      ? `#product/${encodeURIComponent(coreId)}/packs/${state.detailPlatform || 'pdd'}`
                      : `#product/${encodeURIComponent(coreId)}/${t.key}`;
                    window.history.replaceState(null, '', nextHash);
                  }
                  if (t.key === 'packs') {
                    // 立即切换视图并后台刷新最新上传同步态；仅在仍停留当前商品的三方平台页时重绘
                    render();
                    void loadCurrentProduct().then((applied) => {
                      if (applied && state.selectedCoreId === coreId && state.detailTab === 'packs') {
                        render();
                      }
                    });
                  } else {
                    render();
                  }
                },
              },
              t.label,
              t.badge
                ? el('span', { className: 'dash-tab-badge is-warn', title: t.badgeTitle || '' }, t.badge)
                : null,
            ),
          ),
        )
      : null,
    tabContent,
  );
}

function renderPublicationsView() {
  const filters = [
    { key: 'all', label: '全部平台' },
    { key: 'pdd', label: '拼多多' },
    { key: 'tb', label: '淘宝' },
    { key: 'jd', label: '京东' },
  ];

  return el(
    'div',
    { className: 'dash-main' },
    el(
      'div',
      { className: 'dash-page-header' },
      el('h1', { className: 'dash-page-title' }, '三平台发布台账'),
      el('button', { type: 'button', className: 'dash-btn', onClick: () => void loadPublications().then(render) }, '刷新台账'),
    ),
    el(
      'section',
      { className: 'dash-card' },
      el(
        'div',
        { className: 'dam-role-tabs' },
        ...filters.map((f) =>
          el(
            'button',
            {
              type: 'button',
              className: `dash-pill-btn ${state.pubPlatformFilter === f.key ? 'is-active' : ''}`,
              onClick: () => {
                state.pubPlatformFilter = f.key;
                void loadPublications().then(render);
              },
            },
            f.label,
          ),
        ),
      ),
      state.publications.length === 0
        ? el('div', { className: 'dash-empty' }, '暂无三平台发布回执记录。')
        : el(
            'div',
            { className: 'dash-table-scroll' },
            el(
              'table',
              { className: 'dash-table' },
              el(
                'thead',
                null,
                el(
                  'tr',
                  null,
                  el('th', null, '平台'),
                  el('th', null, '核心商品'),
                  el('th', null, '店铺'),
                  el('th', null, '草稿 / 仓库 ID'),
                  el('th', null, '状态'),
                  el('th', null, '时间'),
                ),
              ),
              el(
                'tbody',
                null,
                ...state.publications.map((pub) => {
                  const matchedProd = state.products.find((p) => (p.core_id || p.id) === pub.core_id);
                  const fullProdTitle = String(matchedProd?.title || '').trim();
                  const prodLabel = fullProdTitle
                    ? (fullProdTitle.length > 24 ? `${fullProdTitle.slice(0, 24)}…` : fullProdTitle)
                    : '查看商品';
                  return el(
                    'tr',
                    null,
                    el('td', null, PLATFORM_URLS[pub.platform]?.label || pub.platform),
                    el(
                      'td',
                      null,
                      el(
                        'button',
                        {
                          type: 'button',
                          className: 'dash-btn dash-btn-sm',
                          title: fullProdTitle || pub.core_id || '查看商品',
                          style: { maxWidth: '280px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                          onClick: () => navigateTo(`#product/${encodeURIComponent(pub.core_id || '')}`),
                        },
                        prodLabel,
                      ),
                    ),
                    el('td', { className: 'dash-mono', title: pub.shop_id || '' }, pub.shop_name || pub.shop_id || '—'),
                    el('td', { className: 'dash-mono' }, pub.draft_id || pub.remote_goods_id || '—'),
                    el('td', null, el('span', { className: 'dash-tag tag-ok' }, pub.status || '草稿已归档')),
                    el('td', { className: 'dash-mono dash-muted' }, pub.created_at || '—'),
                  );
                }),
              ),
            ),
          ),
    ),
  );
}

function renderAiView() {
  return el(
    'div',
    { className: 'dash-main' },
    el(
      'div',
      { className: 'dash-page-header' },
      el('h1', { className: 'dash-page-title' }, svgIcon('sparkles', { size: 18 }), ' AI 能力与规范中心'),
    ),
    renderAiCenter({
      loadConfig: () => swOrThrow(MSG.AI_CONFIG_GET),
      saveConfig: (payload) => swOrThrow(MSG.AI_CONFIG_SAVE, payload),
      testConnection: (payload) => swOrThrow(MSG.AI_TEST_CONN, payload),
      loadCachedModels: (query) => swOrThrow(MSG.AI_MODELS_GET, query || {}),
      fetchModels: (payload) => swOrThrow(MSG.AI_MODELS_FETCH, payload || {}),
      loadSkills: () => swOrThrow(MSG.AI_SKILLS_LIST),
      saveRulebook: (platform, body) => swOrThrow(MSG.AI_RULEBOOK_SAVE, { platform, ...body }),
    }),
  );
}

function renderSettingsView() {
  let statusMsg = null;
  let curPwd = '';
  let newPwd = '';
  let confirmPwd = '';
  let showCurPwd = false;
  let showNewPwd = false;
  let showConfirmPwd = false;
  let showTotpDisablePwd = false;
  let pwdBusy = false;
  let confirmResetRisk = false;
  let totpSetup = null; // { secret, otpauth_uri }
  let totpVerifyCode = '';
  let totpRecoveryCodes = [];
  let totpDisablePwd = '';
  let totpDisableCode = '';
  let totpBusy = false;
  let updateChecking = false;
  let updateDownloading = false;
  let updateDownloaded = false;
  let updateFeedback = null;

  const wrap = el('div', { className: 'dash-main' });

  function renderPasswordInput({ value, autocomplete, ariaLabel, isVisible, onToggleVisible, onInput }) {
    let visible = Boolean(isVisible);
    const inputEl = el('input', {
      type: visible ? 'text' : 'password',
      className: 'dash-input',
      autocomplete,
      'aria-label': ariaLabel,
      value,
      onInput,
    });
    const toggleBtn = el(
      'button',
      {
        type: 'button',
        className: 'sp-pwd-toggle',
        'aria-label': visible ? `隐藏${ariaLabel}` : `显示${ariaLabel}`,
        'aria-pressed': visible ? 'true' : 'false',
        title: visible ? '隐藏密码' : '显示密码',
        onClick: (e) => {
          e.preventDefault();
          visible = !visible;
          inputEl.type = visible ? 'text' : 'password';
          toggleBtn.textContent = visible ? '隐藏' : '显示';
          toggleBtn.setAttribute('aria-label', visible ? `隐藏${ariaLabel}` : `显示${ariaLabel}`);
          toggleBtn.setAttribute('aria-pressed', visible ? 'true' : 'false');
          toggleBtn.title = visible ? '隐藏密码' : '显示密码';
          onToggleVisible?.(visible);
        },
      },
      visible ? '隐藏' : '显示',
    );
    return el('div', { className: 'sp-pwd-wrap' }, inputEl, toggleBtn);
  }

  function draw() {
    const activeBreaks = Object.values(state.riskBreaks || {}).filter((b) => b?.broken);
    const user = state.auth?.user || null;
    const isAdmin = user?.role === 'admin';
    const canAi = hasFeature(state.auth, FEATURE_KEYS.AI_CHAT);
    const visibleFeatures = getVisibleFeatureSpecs(state.auth);

    replaceChildrenStable(
      wrap,
      el('div', { className: 'dash-page-header' }, el('h1', { className: 'dash-page-title' }, '系统与连接设置')),
      statusMsg ? el('div', { className: `dash-notice ${statusMsg.tone}` }, statusMsg.text) : null,
      user
        ? el(
            'section',
            { className: 'dash-card' },
            el('h3', { className: 'dash-card-heading' }, '当前账号与租户安全'),
            el(
              'div',
              { className: 'dash-muted' },
              `账号：${user.display_name || user.username} (@${user.username}) · 角色：${isAdmin ? '管理员' : '普通用户'} · 独立租户：${user.tenant_id || 'default'}`,
            ),
            visibleFeatures.length > 0
              ? el(
                  'div',
                  { className: 'admin-entry-tags', style: 'margin:10px 0 12px' },
                  ...visibleFeatures.map((spec) =>
                    el(
                      'span',
                      { className: `admin-pill ${hasFeature(state.auth, spec.key) ? 'ok' : 'muted'}` },
                      `${spec.label}：${hasFeature(state.auth, spec.key) ? '已开启' : '未开启'}`,
                    ),
                  ),
                )
              : null,
            el(
              'form',
              {
                className: 'dash-form-grid',
                onSubmit: async (e) => {
                  e.preventDefault();
                  if (pwdBusy) return;
                  if (!curPwd || newPwd.length < 8 || newPwd !== confirmPwd) {
                    statusMsg = { tone: 'err', text: '请确认当前密码、至少 8 位新密码且两次输入一致' };
                    draw();
                    return;
                  }
                  pwdBusy = true;
                  draw();
                  try {
                    const updated = await swOrThrow(MSG.AUTH_CHANGE_PASSWORD, {
                      current_password: curPwd,
                      new_password: newPwd,
                    });
                    state.auth = { checking: false, ...updated };
                    curPwd = '';
                    newPwd = '';
                    confirmPwd = '';
                    showCurPwd = false;
                    showNewPwd = false;
                    showConfirmPwd = false;
                    statusMsg = { tone: 'ok', text: '密码修改成功，其他终端会话已自动下线' };
                  } catch (err) {
                    statusMsg = { tone: 'err', text: err?.message || '修改密码失败' };
                  } finally {
                    pwdBusy = false;
                    draw();
                  }
                },
              },
              el(
                'label',
                { className: 'dash-field' },
                el('span', { className: 'dash-field-label' }, '当前密码'),
                renderPasswordInput({
                  value: curPwd,
                  autocomplete: 'current-password',
                  ariaLabel: '当前密码',
                  isVisible: showCurPwd,
                  onToggleVisible: (v) => { showCurPwd = v; },
                  onInput: (e) => { curPwd = e.target.value; },
                }),
              ),
              el(
                'label',
                { className: 'dash-field' },
                el('span', { className: 'dash-field-label' }, '新密码（至少 8 位）'),
                renderPasswordInput({
                  value: newPwd,
                  autocomplete: 'new-password',
                  ariaLabel: '新密码',
                  isVisible: showNewPwd,
                  onToggleVisible: (v) => { showNewPwd = v; },
                  onInput: (e) => { newPwd = e.target.value; },
                }),
              ),
              el(
                'label',
                { className: 'dash-field' },
                el('span', { className: 'dash-field-label' }, '确认新密码'),
                renderPasswordInput({
                  value: confirmPwd,
                  autocomplete: 'new-password',
                  ariaLabel: '确认新密码',
                  isVisible: showConfirmPwd,
                  onToggleVisible: (v) => { showConfirmPwd = v; },
                  onInput: (e) => { confirmPwd = e.target.value; },
                }),
              ),
              el(
                'div',
                { className: 'dash-form-actions' },
                el('button', { type: 'submit', className: 'dash-btn dash-btn-primary', disabled: pwdBusy }, pwdBusy ? '保存中...' : '修改密码'),
              ),
            ),
          )
        : null,
      user
        ? el(
            'section',
            { className: 'dash-card' },
            el('h3', { className: 'dash-card-heading' }, isAdmin ? '两步验证（TOTP 2FA · 强烈建议管理员开启）' : '两步验证（TOTP 2FA）'),
            el(
              'div',
              { className: 'dash-muted', style: 'margin-bottom:10px' },
              state.auth?.totp_enabled || user.totp_enabled
                ? '状态：已开启（每次新设备登录需验证 Google Authenticator / 1Password / iCloud 钥匙串 6 位动态码）。'
                : '状态：未开启。公网部署建议开启 TOTP 两步验证，即使密码泄露也无法登录后台。',
            ),
            totpRecoveryCodes.length > 0
              ? el(
                  'div',
                  { className: 'dash-notice ok', style: 'margin-bottom:10px' },
                  el('div', { style: 'font-weight:600;margin-bottom:6px' }, '请立即离线保存以下 8 个一次性恢复码（仅展示一次，丢失手机时可替代动态码登录）：'),
                  el('div', { className: 'dash-mono', style: 'word-break:break-all' }, totpRecoveryCodes.join('  ·  ')),
                )
              : null,
            !(state.auth?.totp_enabled || user.totp_enabled)
              ? el(
                  'div',
                  null,
                  !totpSetup
                    ? el(
                        'button',
                        {
                          type: 'button',
                          className: 'dash-btn dash-btn-primary',
                          disabled: totpBusy,
                          onClick: async () => {
                            totpBusy = true;
                            draw();
                            try {
                              totpSetup = await swOrThrow(MSG.AUTH_TOTP_SETUP);
                              totpVerifyCode = '';
                              statusMsg = { tone: 'ok', text: '已生成绑定密钥，请在验证器 App 中手动输入密钥或粘贴 otpauth 链接后输入 6 位动态码确认启用。' };
                            } catch (err) {
                              statusMsg = { tone: 'err', text: err?.message || '初始化 2FA 失败' };
                            } finally {
                              totpBusy = false;
                              draw();
                            }
                          },
                        },
                        totpBusy ? '生成中...' : '开启两步验证（生成密钥）',
                      )
                    : el(
                        'div',
                        { style: 'display:flex;flex-direction:column;gap:10px' },
                        el(
                          'div',
                          { className: 'dash-notice dash-mono', style: 'word-break:break-all' },
                          `1) 验证器密钥（Base32）：${totpSetup.secret}`,
                        ),
                        el(
                          'div',
                          { className: 'dash-muted dash-mono', style: 'font-size:12px;word-break:break-all' },
                          `otpauth 链接：${totpSetup.otpauth_uri}`,
                        ),
                        el(
                          'div',
                          { className: 'dash-form-grid' },
                          el(
                            'label',
                            { className: 'dash-field' },
                            el('span', { className: 'dash-field-label' }, '2) 输入验证器当前显示的 6 位动态码'),
                            el('input', {
                              type: 'text',
                              className: 'dash-input',
                              placeholder: '例如 123456',
                              autocomplete: 'one-time-code',
                              value: totpVerifyCode,
                              onInput: (e) => { totpVerifyCode = e.target.value; },
                            }),
                          ),
                          el(
                            'div',
                            { className: 'dash-form-actions' },
                            el(
                              'button',
                              {
                                type: 'button',
                                className: 'dash-btn dash-btn-primary',
                                disabled: totpBusy,
                                onClick: async () => {
                                  if (!totpVerifyCode.trim()) {
                                    statusMsg = { tone: 'err', text: '请输入 6 位动态码' };
                                    draw();
                                    return;
                                  }
                                  totpBusy = true;
                                  draw();
                                  try {
                                    const res = await swOrThrow(MSG.AUTH_TOTP_ENABLE, { code: totpVerifyCode.trim() });
                                    if (res?.auth) state.auth = { checking: false, ...res.auth };
                                    totpRecoveryCodes = Array.isArray(res?.recovery_codes) ? res.recovery_codes : [];
                                    totpSetup = null;
                                    totpVerifyCode = '';
                                    statusMsg = { tone: 'ok', text: '两步验证已开启！请务必妥善保存下方 8 个一次性恢复码。' };
                                  } catch (err) {
                                    statusMsg = { tone: 'err', text: err?.message || '验证失败，请重试' };
                                  } finally {
                                    totpBusy = false;
                                    draw();
                                  }
                                },
                              },
                              totpBusy ? '验证中...' : '验证并启用 2FA',
                            ),
                            el(
                              'button',
                              {
                                type: 'button',
                                className: 'dash-btn',
                                disabled: totpBusy,
                                onClick: () => {
                                  totpSetup = null;
                                  totpVerifyCode = '';
                                  draw();
                                },
                              },
                              '取消',
                            ),
                          ),
                        ),
                      ),
                )
              : el(
                  'form',
                  {
                    className: 'dash-form-grid',
                    onSubmit: async (e) => {
                      e.preventDefault();
                      if (totpBusy) return;
                      if (!totpDisablePwd || !totpDisableCode.trim()) {
                        statusMsg = { tone: 'err', text: '关闭 2FA 需校验当前密码与 6 位动态码（或恢复码）' };
                        draw();
                        return;
                      }
                      totpBusy = true;
                      draw();
                      try {
                        const updated = await swOrThrow(MSG.AUTH_TOTP_DISABLE, {
                          current_password: totpDisablePwd,
                          code: totpDisableCode.trim(),
                        });
                        state.auth = { checking: false, ...updated };
                        totpDisablePwd = '';
                        totpDisableCode = '';
                        showTotpDisablePwd = false;
                        totpRecoveryCodes = [];
                        statusMsg = { tone: 'ok', text: '已关闭当前账号的两步验证' };
                      } catch (err) {
                        statusMsg = { tone: 'err', text: err?.message || '关闭两步验证失败' };
                      } finally {
                        totpBusy = false;
                        draw();
                      }
                    },
                  },
                  el(
                    'label',
                    { className: 'dash-field' },
                    el('span', { className: 'dash-field-label' }, '当前密码'),
                    renderPasswordInput({
                      value: totpDisablePwd,
                      autocomplete: 'current-password',
                      ariaLabel: '关闭两步验证的当前密码',
                      isVisible: showTotpDisablePwd,
                      onToggleVisible: (v) => { showTotpDisablePwd = v; },
                      onInput: (e) => { totpDisablePwd = e.target.value; },
                    }),
                  ),
                  el(
                    'label',
                    { className: 'dash-field' },
                    el('span', { className: 'dash-field-label' }, '6 位动态码或恢复码'),
                    el('input', {
                      type: 'text',
                      className: 'dash-input',
                      autocomplete: 'one-time-code',
                      value: totpDisableCode,
                      onInput: (e) => { totpDisableCode = e.target.value; },
                    }),
                  ),
                  el(
                    'div',
                    { className: 'dash-form-actions' },
                    el('button', { type: 'submit', className: 'dash-btn dash-btn-danger', disabled: totpBusy }, totpBusy ? '处理中...' : '关闭两步验证'),
                  ),
                ),
          )
        : null,
      el(
        'section',
        { className: 'dash-card' },
        el('h3', { className: 'dash-card-heading' }, '服务连接状态（已固定绑定）'),
        el(
          'div',
          { className: 'dash-muted' },
          '本扩展已在发布构建阶段绑定固定后端 API 服务，无需手动填写服务端地址或配对口令；会话令牌仅存于扩展后台 Service Worker，绝不暴露给第三方电商网页。',
        ),
        el(
          'div',
          { className: `dash-notice ${state.health?.ok ? 'ok' : 'err'}`, style: 'margin-top:10px' },
          state.health?.ok
            ? `核心服务在线 · API ${state.health.api_version || 'v1'} · ${state.health.deployment_mode === 'remote' ? '远端服务模式' : '本机模式'}`
            : `核心服务离线：${state.healthError || '暂无法连接后端服务'}`,
        ),
        el(
          'div',
          { className: 'dash-form-actions', style: 'margin-top:10px' },
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn',
              onClick: async () => {
                try {
                  await refreshSystemStatus();
                  statusMsg = state.health?.ok
                    ? { tone: 'ok', text: '服务连接正常。' }
                    : { tone: 'err', text: state.healthError || '无法连接后端服务' };
                } catch (err) {
                  statusMsg = { tone: 'err', text: `连接检测失败：${err.message}` };
                }
                draw();
              },
            },
            '刷新服务连通状态',
          ),
        ),
      ),
      (() => {
        const localVer = (() => {
          try {
            return chrome.runtime?.getManifest?.().version || '1.0.0';
          } catch {
            return '1.0.0';
          }
        })();
        const extId = (() => {
          try {
            return state.extensionUpdate?.extensionId || chrome.runtime?.id || '';
          } catch {
            return state.extensionUpdate?.extensionId || '';
          }
        })();
        const upd = state.extensionUpdate;
        const latest = upd?.latest || null;
        const sizeLabel = latest ? formatReleaseSize(latest.size_bytes) : '';
        return el(
          'section',
          { className: 'dash-card' },
          el('h3', { className: 'dash-card-heading' }, '插件版本与 NAS 在线更新'),
          el(
            'div',
            { className: 'dash-muted' },
            `当前安装版本：v${localVer}${extId ? ` · 扩展 ID：${extId}` : ''}`,
          ),
          upd?.available && latest
            ? el(
                'div',
                {
                  className: `dash-notice ${upd.hasUpdate ? 'warn' : 'ok'}`,
                  style: 'margin-top:10px',
                },
                upd.hasUpdate
                  ? `发现新版本 v${latest.version}${sizeLabel ? ` (${sizeLabel})` : ''}${latest.published_at ? ` · 发布于 ${latest.published_at}` : ''}${upd.forceUpdate ? '（建议立即升级）' : ''}`
                  : `当前已是 NAS 托管的最新版本 v${latest.version}${latest.published_at ? ` · 发布于 ${latest.published_at}` : ''}`,
              )
            : el(
                'div',
                { className: 'dash-muted', style: 'margin-top:10px' },
                'NAS 后端暂未上传插件发行包；管理员可通过前端仓库 npm run release 打包并直传 NAS 后自动向全端分发。',
              ),
          latest?.changelog
            ? el(
                'div',
                {
                  className: 'dash-muted',
                  style: 'margin-top:8px;white-space:pre-wrap;line-height:1.5',
                },
                `更新说明：${latest.changelog}`,
              )
            : null,
          updateDownloaded
            ? el(
                'div',
                { className: 'dash-notice ok', style: 'margin-top:8px' },
                '更新包已开始下载：请解压并覆盖原插件目录，然后点击「打开扩展管理页」点一下刷新按钮（使用固定密钥打包时登录态与设置自动保留）。',
              )
            : null,
          updateFeedback
            ? el(
                'div',
                { className: `dash-notice ${updateFeedback.tone}`, style: 'margin-top:8px' },
                updateFeedback.text,
              )
            : null,
          el(
            'div',
            { className: 'dash-form-actions', style: 'margin-top:10px' },
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn',
                disabled: updateChecking,
                onClick: async () => {
                  updateChecking = true;
                  draw();
                  try {
                    const res = await sendSw(MSG.EXTENSION_CHECK_UPDATE, { force: true });
                    if (res?.ok && res.data) {
                      state.extensionUpdate = res.data;
                      updateFeedback = res.data.hasUpdate
                        ? { tone: 'ok', text: `检测到新版本 v${res.data.latest?.version}，可点击下载更新。` }
                        : res.data.available
                          ? { tone: 'ok', text: `当前 v${localVer} 已是最新版本。` }
                          : { tone: 'ok', text: 'NAS 后端暂未发布新版本压缩包。' };
                    } else {
                      updateFeedback = { tone: 'err', text: res?.error || '检查更新失败' };
                    }
                    if (isAdmin) {
                      const listRes = await sendSw(MSG.EXTENSION_RELEASES_LIST);
                      if (listRes?.ok && Array.isArray(listRes.data?.releases)) {
                        state.extensionReleases = listRes.data.releases;
                      }
                    }
                  } catch (err) {
                    updateFeedback = { tone: 'err', text: err?.message || '检查更新失败' };
                  } finally {
                    updateChecking = false;
                    draw();
                  }
                },
              },
              updateChecking ? '检查中...' : '检查更新',
            ),
            upd?.available && latest
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: `dash-btn ${upd.hasUpdate ? 'dash-btn-primary' : ''}`,
                    disabled: updateDownloading,
                    onClick: async () => {
                      updateDownloading = true;
                      draw();
                      try {
                        const res = await sendSw(MSG.EXTENSION_DOWNLOAD_UPDATE, {});
                        if (!res?.ok || !res.data?.base64) {
                          throw new Error(res?.error || '下载更新包失败');
                        }
                        triggerBase64FileDownload({
                          base64: res.data.base64,
                          filename: res.data.filename || latest.filename || 'shoppilot-extension.zip',
                          contentType: res.data.contentType || 'application/zip',
                        });
                        updateDownloaded = true;
                        updateFeedback = null;
                      } catch (err) {
                        updateFeedback = { tone: 'err', text: err?.message || '下载更新包失败' };
                      } finally {
                        updateDownloading = false;
                        draw();
                      }
                    },
                  },
                  updateDownloading ? '正在下载...' : `下载最新包 v${latest.version}`,
                )
              : null,
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn',
                onClick: () => { void sendSw(MSG.EXTENSION_OPEN_EXTENSIONS_PAGE); },
              },
              '打开扩展管理页',
            ),
            extId
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn',
                    onClick: async () => {
                      try {
                        await navigator.clipboard.writeText(extId);
                        updateFeedback = { tone: 'ok', text: `已复制扩展 ID：${extId}（可填入 NAS PDD_ALLOWED_EXTENSION_IDS）` };
                      } catch {
                        updateFeedback = { tone: 'err', text: '复制失败，请手动选中上方扩展 ID 复制' };
                      }
                      draw();
                    },
                  },
                  '复制扩展 ID',
                )
              : null,
          ),
          upd?.available && latest
            ? el(
                'div',
                {
                  style: {
                    marginTop: '12px',
                    padding: '12px 14px',
                    borderRadius: '10px',
                    border: '1px solid var(--sp-border-soft)',
                    background: 'var(--sp-bg-subtle, #f8fafc)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                  },
                },
                el(
                  'div',
                  { className: 'dash-field-label', style: { margin: '0' } },
                  'Chrome 后台静默自动更新（一次性配置，之后无需再手动下载拖动）',
                ),
                el(
                  'div',
                  { className: 'dash-muted', style: { fontSize: '12px', lineHeight: '1.6' } },
                  'macOS：下载描述文件后双击 →「系统设置 → 隐私与安全性 → 描述文件」点击安装 → 在扩展管理页移除旧的手动解压版本并重启 Chrome。之后发版将自动静默升级，或在扩展页点「更新」立即升级。',
                ),
                el(
                  'div',
                  { className: 'dash-row-actions', style: { flexWrap: 'wrap' } },
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'dash-btn dash-btn-sm',
                      disabled: updateDownloading,
                      onClick: async () => {
                        updateDownloading = true;
                        draw();
                        try {
                          const res = await sendSw(MSG.EXTENSION_DOWNLOAD_POLICY, { os: 'macos' });
                          if (!res?.ok || !res.data?.base64) {
                            throw new Error(res?.error || '下载 macOS 策略文件失败');
                          }
                          triggerBase64FileDownload({
                            base64: res.data.base64,
                            filename: res.data.filename || 'ShopPilot-Chrome-AutoUpdate.mobileconfig',
                            contentType: res.data.contentType || 'application/x-apple-aspen-config',
                          });
                          updateFeedback = {
                            tone: 'ok',
                            text: '已下载 ShopPilot-Chrome-AutoUpdate.mobileconfig，双击并在「系统设置 → 描述文件」安装后重启 Chrome 即可开启自动更新。',
                          };
                        } catch (err) {
                          updateFeedback = { tone: 'err', text: err?.message || '下载策略文件失败' };
                        } finally {
                          updateDownloading = false;
                          draw();
                        }
                      },
                    },
                    '下载 macOS 自动更新配置 (.mobileconfig)',
                  ),
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'dash-btn dash-btn-sm',
                      disabled: updateDownloading,
                      onClick: async () => {
                        updateDownloading = true;
                        draw();
                        try {
                          const res = await sendSw(MSG.EXTENSION_DOWNLOAD_POLICY, { os: 'windows' });
                          if (!res?.ok || !res.data?.base64) {
                            throw new Error(res?.error || '下载 Windows 注册表文件失败');
                          }
                          triggerBase64FileDownload({
                            base64: res.data.base64,
                            filename: res.data.filename || 'ShopPilot-Chrome-AutoUpdate.reg',
                            contentType: res.data.contentType || 'text/plain; charset=utf-8',
                          });
                          updateFeedback = {
                            tone: 'ok',
                            text: '已下载 ShopPilot-Chrome-AutoUpdate.reg，以管理员身份双击导入并重启 Chrome 即可开启自动更新。',
                          };
                        } catch (err) {
                          updateFeedback = { tone: 'err', text: err?.message || '下载注册表文件失败' };
                        } finally {
                          updateDownloading = false;
                          draw();
                        }
                      },
                    },
                    '下载 Windows 自动更新注册表 (.reg)',
                  ),
                ),
              )
            : null,
          isAdmin && Array.isArray(state.extensionReleases) && state.extensionReleases.length > 0
            ? el(
                'div',
                { style: 'margin-top:12px;border-top:1px solid var(--sp-border-soft);padding-top:10px' },
                el('div', { className: 'dash-field-label', style: 'margin-bottom:6px' }, 'NAS 已托管发行历史（管理员可见）'),
                ...state.extensionReleases.slice(0, 6).map((rel) =>
                  el(
                    'div',
                    { className: 'dash-muted', style: 'font-size:12px;margin-bottom:4px' },
                    `v${rel.version} · ${formatReleaseSize(rel.size_bytes) || `${rel.size_bytes || 0}B`} · ${rel.published_at || ''}${rel.changelog ? ` · ${rel.changelog}` : ''}`,
                  ),
                ),
              )
            : null,
        );
      })(),
      el(
        'section',
        { className: 'dash-card' },
        el('h3', { className: 'dash-card-heading' }, '全局风控熔断状态'),
        activeBreaks.length === 0
          ? el('div', { className: 'dash-notice ok' }, '当前所有平台与店铺均未触发风控熔断。')
          : el(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
              ...activeBreaks.map((b) =>
                el(
                  'div',
                  { className: 'dash-notice err' },
                  `${b.shopKey}（${b.platform}）：${b.reason} · 触发时间 ${b.triggeredAt}`,
                ),
              ),
              el(
                'div',
                { className: 'dash-form-actions' },
                confirmResetRisk
                  ? [
                      el(
                        'button',
                        {
                          type: 'button',
                          className: 'dash-btn dash-btn-danger',
                          onClick: async () => {
                            confirmResetRisk = false;
                            await sendSw(MSG.RISK_RESET_MANUAL, { all: true });
                            await refreshSystemStatus();
                            statusMsg = { tone: 'ok', text: '已人工解除全部风控熔断状态' };
                            draw();
                          },
                        },
                        '确认解除全部熔断',
                      ),
                      el(
                        'button',
                        {
                          type: 'button',
                          className: 'dash-btn',
                          onClick: () => {
                            confirmResetRisk = false;
                            draw();
                          },
                        },
                        '取消',
                      ),
                    ]
                  : el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-danger',
                        onClick: () => {
                          confirmResetRisk = true;
                          draw();
                        },
                      },
                      '人工处理完毕，解除全部熔断',
                    ),
              ),
            ),
      ),
    );
  }

  draw();
  return wrap;
}

function renderAiChatView() {
  const canCapture = hasFeature(state.auth, FEATURE_KEYS.DATA_CAPTURE);
  const canPublish = hasFeature(state.auth, FEATURE_KEYS.PLATFORM_PUBLISH);
  const canLocalAssistant = canCapture || canPublish;
  const canAnalytics = hasFeature(state.auth, FEATURE_KEYS.DATA_ANALYTICS);
  const defaultMode = canLocalAssistant ? 'local' : (canAnalytics ? 'analytics' : 'local');
  if (!state.difyChat) {
    state.difyChat = {
      mode: defaultMode,
      conversationId: '',
      messages: [],
      sending: false,
      error: '',
    };
  }
  if (state.difyChat.mode === 'dify') {
    state.difyChat.mode = defaultMode;
  }
  if (state.difyChat.mode === 'analytics' && !canAnalytics) {
    state.difyChat.mode = 'local';
  }
  if (state.difyChat.mode === 'local' && !canLocalAssistant && canAnalytics) {
    state.difyChat.mode = 'analytics';
  }
  const mode = state.difyChat.mode || defaultMode;

  return el(
    'div',
    { className: 'dash-main is-chat-view' },
    el(
      'div',
      { className: 'dash-segmented-bar', style: { display: 'flex', gap: '8px', marginBottom: '12px', alignItems: 'center', flexWrap: 'wrap' } },
      el(
        'div',
        { className: 'dash-seg-tabs', role: 'tablist', 'aria-label': 'AI 助手模式切换' },
        canLocalAssistant
          ? el(
              'button',
              {
                type: 'button',
                role: 'tab',
                'aria-selected': mode === 'local' ? 'true' : 'false',
                className: `dash-seg-tab${mode === 'local' ? ' is-active' : ''}`,
                onClick: () => {
                  state.difyChat.mode = 'local';
                  render();
                },
              },
              svgIcon('sparkles', { size: 14 }),
              el('span', null, canPublish ? ' 商品整理与发包提案' : ' 商品资料整理'),
            )
          : null,
        canAnalytics
          ? el(
              'button',
              {
                type: 'button',
                role: 'tab',
                'aria-selected': mode === 'analytics' ? 'true' : 'false',
                className: `dash-seg-tab${mode === 'analytics' ? ' is-active' : ''}`,
                onClick: () => {
                  state.difyChat.mode = 'analytics';
                  void loadAnalyticsContext().then(render);
                  render();
                },
              },
              svgIcon('chart', { size: 14 }),
              el('span', null, ' 店铺经营诊断'),
            )
          : null,
      ),
      canCapture
        ? el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              onClick: () => {
                state.kbAskOpen = true;
                navigateTo('#kb');
              },
            },
            svgIcon('book', { size: 14 }),
            el('span', null, ' 品牌知识库问答'),
          )
        : null,
    ),
    mode === 'analytics'
      ? renderAnalyticsChatPanel({
          analyticsState: state.analytics,
          shops: state.profit.overview?.shops || [],
          anchorToday: state.profit.overview?.today || '',
          onFilterChange: (patch) => {
            const shopChanged = 'shopKey' in patch && patch.shopKey !== state.analytics.shopKey;
            Object.assign(state.analytics, patch);
            analyticsChatSeq += 1;
            state.analytics.sending = false;
            state.analytics.error = '';
            state.analytics.conversationKey = '';
            if (shopChanged) {
              state.analytics.startDate = '';
              state.analytics.endDate = '';
              state.analytics.messages = [];
              state.analytics.expandedCitations = {};
            }
            void loadAnalyticsContext().then(render);
            render();
          },
          onSceneChange: (scene) => {
            state.analytics.scene = scene;
            void loadAnalyticsContext().then(render);
            render();
          },
          onQuickDatePreset: (days) => {
            const range = computeQuickDateRange(days, state.profit.overview?.today || '');
            state.analytics.startDate = range.startDate;
            state.analytics.endDate = range.endDate;
            analyticsChatSeq += 1;
            state.analytics.sending = false;
            state.analytics.conversationKey = '';
            void loadAnalyticsContext().then(render);
            render();
          },
          onMarginRateChange: (pct) => void saveShopGrossMarginRate(state.analytics.shopKey, pct),
          onApplyOverlapRange: (overlap) => {
            if (!overlap?.start || !overlap?.end) return;
            state.analytics.startDate = overlap.start;
            state.analytics.endDate = overlap.end;
            analyticsChatSeq += 1;
            state.analytics.sending = false;
            state.analytics.conversationKey = '';
            void loadAnalyticsContext().then(render);
            render();
          },
          onDraftChange: (draft) => {
            state.analytics.draft = draft;
          },
          onSend: () => void sendAnalyticsQuestion(state.analytics.draft),
          onStopStream: () => stopActiveAnalyticsStream(),
          onQuickPrompt: (qp) => void sendAnalyticsQuestion(qp.question, qp.scene),
          onResetConversation: () => {
            stopActiveAnalyticsStream();
            analyticsChatSeq += 1;
            state.analytics.sending = false;
            state.analytics.conversationKey = '';
            state.analytics.messages = [];
            state.analytics.expandedCitations = {};
            state.analytics.error = '';
            render();
          },
          onToggleCitations: (idx) => {
            state.analytics.expandedCitations[idx] = !state.analytics.expandedCitations[idx];
            render();
          },
          onFixGap: (gap) => handleFixAnalyticsGap(gap),
          onOpenProfitPage: () => navigateTo('#profit'),
          onOpenAiSettings: () => navigateTo('#ai'),
        })
      : renderAiChat({
          products: state.products,
          aiConfig: state.aiConfig,
          chatState: state.chat,
          onSendChat: (payload) => swOrThrow(MSG.AI_CHAT_SEND, payload),
          onRefreshContext: () => refreshRouteData(),
          onApplyActions: async (payload) => {
            const res = await swOrThrow(MSG.AI_CHAT_APPLY, payload);
            await loadProducts();
            if (state.selectedCoreId) {
              await loadCurrentProduct();
            }
            return res;
          },
          onOpenAiSettings: () => navigateTo('#ai'),
          onOpenProduct: canLocalAssistant
            ? (coreId, tab = 'core', platform = '') => {
                const safeTab = ['core', 'dam', 'packs', 'history'].includes(tab) ? tab : 'core';
                const platSuffix =
                  safeTab === 'packs' && ['pdd', 'tb', 'jd'].includes(platform) ? `/${platform}` : '';
                navigateTo(`#product/${encodeURIComponent(coreId)}/${safeTab}${platSuffix}`);
              }
            : null,
          onOpenKbDoc: canCapture
            ? (src) => {
                if (!src?.doc_id) return;
                const pid = src.partition_id || GLOBAL_KB_PARTITION_ID;
                navigateTo(`#kb/${encodeURIComponent(pid)}/doc/${encodeURIComponent(src.doc_id)}`);
              }
            : null,
        }),
  );
}

function renderDeleteConfirmModal() {
  const modal = state.deleteModal;
  if (!modal) return null;

  return el(
    'div',
    {
      className: 'dash-modal-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': '确认删除商品资料',
      onClick: (e) => {
        if (e.target === e.currentTarget) closeDeleteConfirmModal();
      },
    },
    el(
      'div',
      { className: 'dash-modal-card' },
      el('h2', { className: 'dash-modal-title' }, '确认删除商品资料？'),
      el(
        'div',
        { className: 'dash-modal-summary' },
        el('div', { style: { fontWeight: '600' } }, modal.title),
        el(
          'div',
          { className: 'dash-muted', style: { marginTop: '4px' } },
          `共 ${modal.totalAssets} 项素材索引`,
        ),
      ),
      el(
        'p',
        { className: 'dash-muted', style: { margin: '0', lineHeight: '1.5' } },
        '此操作将从本地 SQLite 资料库中移除该商品及其素材索引、三平台资料包草稿/快照和发布回执。',
      ),
      el(
        'label',
        { className: 'dash-modal-check' },
        el('input', {
          type: 'checkbox',
          checked: Boolean(modal.deleteFiles),
          disabled: Boolean(modal.deleting),
          onChange: (e) => {
            modal.deleteFiles = Boolean(e.target.checked);
          },
        }),
        el('span', null, '同时删除本地磁盘中的采集原件与衍生图文件（不可恢复；不勾选则保留磁盘备份）'),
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
            onClick: closeDeleteConfirmModal,
          },
          '取消',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-danger',
            disabled: Boolean(modal.deleting),
            onClick: () => void confirmDeleteProduct(),
          },
          modal.deleting ? '删除中...' : '确认删除',
        ),
      ),
    ),
  );
}

function renderBrandModals() {
  const nodes = [];
  if (state.brandManagerOpen) {
    nodes.push(
      renderBrandManagerModal({
        brands: state.brands,
        onCreateBrand: handleCreateBrand,
        onUpdateBrand: handleUpdateBrand,
        onDeleteBrand: handleDeleteBrand,
        onClose: () => {
          state.brandManagerOpen = false;
          render();
        },
      }),
    );
  }
  if (state.brandSuggestOpen) {
    nodes.push(
      renderBrandSuggestModal({
        loadSuggest: (opts) => swOrThrow(MSG.PRODUCT_BRAND_SUGGEST, opts),
        brands: state.brands,
        onCreateBrand: handleCreateBrand,
        onApplyBatch: (payload) => swOrThrow(MSG.PRODUCT_BRAND_BATCH, payload),
        onClose: async (result) => {
          state.brandSuggestOpen = false;
          if (result && Number(result.updated_count || 0) > 0) {
            state.lastBrandBatch = {
              batch_id: result.batch_id,
              updated_count: result.updated_count,
              can_undo: Boolean(result.can_undo),
            };
            state.selectedProductIds.clear();
            await loadProducts();
          }
          render();
        },
      }),
    );
  }
  if (state.brandBatchConfirm) {
    const confirmSpec = state.brandBatchConfirm;
    nodes.push(
      renderBatchAssignModal({
        products: confirmSpec.products,
        brands: state.brands,
        targetBrandId: confirmSpec.targetBrandId,
        onConfirm: (coreIds, targetBrandId) =>
          swOrThrow(MSG.PRODUCT_BRAND_BATCH, { core_ids: coreIds, brand_id: targetBrandId }),
        onClose: async (result) => {
          state.brandBatchConfirm = null;
          if (result && Number(result.updated_count || 0) > 0) {
            state.lastBrandBatch = {
              batch_id: result.batch_id,
              updated_count: result.updated_count,
              can_undo: Boolean(result.can_undo),
            };
            state.selectedProductIds.clear();
            await loadProducts();
          }
          render();
        },
      }),
    );
  }
  return nodes;
}

function renderKbView() {
  const canAi = hasFeature(state.auth, FEATURE_KEYS.AI_CHAT);
  return renderKbWorkbench({
    initialPartitionId: state.kbPartitionId || GLOBAL_KB_PARTITION_ID,
    initialDocId: state.kbDocId || '',
    initialAskOpen: canAi && Boolean(state.kbAskOpen),
    products: state.products,
    loadPartitions: () => swOrThrow(MSG.KB_PARTITIONS_LIST),
    loadDocuments: (query) => swOrThrow(MSG.KB_DOCUMENTS_LIST, query || {}),
    loadDocumentDetail: (docId) => swOrThrow(MSG.KB_DOCUMENT_GET, { doc_id: docId }),
    loadDocFile: (docId, rev) => swOrThrow(MSG.KB_DOCUMENT_FILE_FETCH, { doc_id: docId, rev }),
    loadDocText: (docId, rev) => swOrThrow(MSG.KB_DOCUMENT_TEXT_GET, { doc_id: docId, rev }),
    searchKb: (query) => swOrThrow(MSG.KB_SEARCH, query || {}),
    askKb: canAi ? (payload) => swOrThrow(MSG.KB_ASK, { ...(payload || {}), engine: 'local' }) : null,
    askKbStream:
      canAi && typeof chrome !== 'undefined' && typeof chrome.runtime?.connect === 'function'
        ? (payload, handlers) => streamChatViaPort('kb', { ...(payload || {}), engine: 'local' }, handlers)
        : null,
    onCreateMarkdown: (payload) => swOrThrow(MSG.KB_DOCUMENT_CREATE, payload),
    onUploadFile: (payload) => swOrThrow(MSG.KB_DOCUMENT_UPLOAD, payload),
    onUpdateDoc: (docId, patch) => swOrThrow(MSG.KB_DOCUMENT_UPDATE, { doc_id: docId, ...patch }),
    onRollbackRevision: (docId, rev) => swOrThrow(MSG.KB_DOCUMENT_ROLLBACK, { doc_id: docId, rev }),
    onMoveDoc: (docId, targetPart) => swOrThrow(MSG.KB_DOCUMENT_MOVE, { doc_id: docId, partition_id: targetPart }),
    onTrashDoc: (docId) => swOrThrow(MSG.KB_DOCUMENT_TRASH, { doc_id: docId }),
    onRestoreDoc: (docId) => swOrThrow(MSG.KB_DOCUMENT_RESTORE, { doc_id: docId }),
    onPurgeDoc: (docId) => swOrThrow(MSG.KB_DOCUMENT_PURGE, { doc_id: docId }),
    onSyncFolder: () => swOrThrow(MSG.KB_SYNC),
    onPreviewDifyPartition: null,
    onOrganizeDifyDoc: null,
    onUploadDifyBrands: null,
    onRemoveDifyBrandDoc: null,
    onOpenDifySettings: null,
    standalonePortalUrl: `${String(state.bridgeSettings?.bridgeUrl || DEFAULT_BRIDGE_URL).replace(/\/+$/, '')}/brands`,
    onOpenBrandManager: () => {
      state.brandManagerOpen = true;
      render();
    },
    onNavigate: (partId, docId) => {
      state.kbPartitionId = partId || GLOBAL_KB_PARTITION_ID;
      state.kbDocId = docId || '';
      const nextHash = docId
        ? `#kb/${encodeURIComponent(state.kbPartitionId)}/doc/${encodeURIComponent(docId)}`
        : `#kb/${encodeURIComponent(state.kbPartitionId)}`;
      if (window.location.hash !== nextHash && window.history?.replaceState) {
        window.history.replaceState(null, '', nextHash);
      }
    },
  });
}

function renderFeatureLockedView() {
  return el(
    'div',
    { className: 'dash-main' },
    el(
      'div',
      { className: 'dash-card', style: 'max-width:560px;margin:48px auto;text-align:center;padding:32px' },
      el('h2', null, '当前页面不可用'),
      el('p', { className: 'dash-muted' }, '请返回您当前账号已授权的工作台页面。'),
      el(
        'div',
        { style: 'margin-top:16px' },
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-primary',
            onClick: () => navigateTo(getFirstAllowedDashboardHash(state.auth)),
          },
          '返回可用页面',
        ),
      ),
    ),
  );
}

let lastRenderedRouteKey = '';

function render() {
  if (!rootEl) return;
  dismissOpenRowMoreMenu();
  const routeKey = `${state.view}|${state.selectedCoreId || ''}|${state.detailTab || ''}|${Boolean(state.auth?.authenticated)}|${Boolean(state.auth?.must_change_password)}`;
  const sameRoute = lastRenderedRouteKey !== '' && routeKey === lastRenderedRouteKey;
  lastRenderedRouteKey = routeKey;

  if (state.auth?.checking) {
    replaceChildrenStable(
      rootEl,
      el(
        'div',
        { className: 'auth-gate-wrap' },
        el(
          'div',
          { className: 'dash-card sp-skeleton-wrap', style: { width: '360px' } },
          el('div', { className: 'sp-skeleton-bar is-title' }),
          el('div', { className: 'sp-skeleton-bar' }),
          el('div', { className: 'sp-skeleton-bar is-short' }),
          el('div', { className: 'dash-muted' }, '正在检查登录状态...'),
        ),
      ),
    );
    return;
  }

  if (!state.auth?.authenticated) {
    replaceChildrenStable(
      rootEl,
      renderAuthGateView({
        health: state.health,
        healthError: state.healthError,
        onRefreshHealth: async () => {
          const h = await swOrThrow(MSG.HEALTH_CHECK);
          state.health = h;
          state.healthError = '';
          return h;
        },
        onLogin: async (creds) => {
          resetTenantUiState();
          const authData = await swOrThrow(MSG.AUTH_LOGIN, creds);
          state.auth = { checking: false, ...authData };
          await refreshRouteData();
        },
        onRegister: async (payload) => {
          resetTenantUiState();
          const authData = await swOrThrow(MSG.AUTH_REGISTER, payload);
          state.auth = { checking: false, ...authData };
          await refreshRouteData();
        },
      }),
    );
    return;
  }

  // 首次登录强制改密时直接短路，绝不在弹窗背后挂载业务视图（避免触发 403 刷新循环与表单清空）
  if (state.auth.must_change_password) {
    replaceChildrenStable(
      rootEl,
      renderMustChangePasswordModal({
        user: state.auth.user,
        onChangePassword: async (payload) => {
          const updated = await swOrThrow(MSG.AUTH_CHANGE_PASSWORD, payload);
          state.auth = { checking: false, ...updated };
          await refreshRouteData();
        },
        onLogout: async () => {
          await sendSw(MSG.AUTH_LOGOUT);
          resetTenantUiState();
          state.auth = {
            checking: false,
            authenticated: false,
            user: null,
            tenant: null,
            features: {},
            feature_catalog: [],
            must_change_password: false,
          };
          render();
        },
      }),
    );
    return;
  }

  withScrollPreservation(
    rootEl,
    () => {
      let mainView = null;
      if (!isDashboardViewAllowed(state.view, state.auth)) {
        mainView = renderFeatureLockedView();
      } else if (state.view === 'products') {
        mainView = renderProductsView();
      } else if (state.view === 'product_detail') {
        mainView = renderProductDetailView();
      } else if (state.view === 'profit') {
        mainView = renderProfitView();
      } else if (state.view === 'kb') {
        mainView = renderKbView();
      } else if (state.view === 'publications') {
        mainView = renderPublicationsView();
      } else if (state.view === 'chat') {
        mainView = renderAiChatView();
      } else if (state.view === 'ai') {
        mainView = renderAiView();
      } else if (state.view === 'admin') {
        mainView = el(
          'div',
          { className: 'dash-main' },
          renderAdminPanel({
            swOrThrow,
            currentUser: state.auth.user,
          }),
        );
      } else {
        mainView = renderSettingsView();
      }

      const createModalNode = renderCreateProductModalView({
        modal: state.createProductModal,
        brands: state.brands,
        shops: state.shops,
        onCreateBrand: handleCreateBrand,
        onSubmit: () => void confirmCreateProduct(),
        onClose: closeCreateProductModal,
      });

      const nextChildren = [
        renderSidebar(),
        mainView,
        createModalNode,
        renderDeleteConfirmModal(),
        renderProductMergeModal({
          modal: state.mergeModal,
          products: state.products,
          onUpdate: (patch) => {
            if (!state.mergeModal) return;
            Object.assign(state.mergeModal, patch, { error: '' });
            render();
          },
          onSwap: () => {
            if (!state.mergeModal) return;
            const prevSrc = state.mergeModal.sourceCoreId;
            state.mergeModal.sourceCoreId = state.mergeModal.targetCoreId;
            state.mergeModal.targetCoreId = prevSrc;
            state.mergeModal.error = '';
            render();
          },
          onConfirm: () => void confirmMergeProducts(),
          onClose: closeMergeProductModal,
        }),
        ...renderBrandModals(),
      ].filter((n) => n !== null && n !== undefined && n !== false);

      if (typeof rootEl.replaceChildren === 'function') {
        rootEl.replaceChildren(...nextChildren);
      } else {
        clearNode(rootEl);
        appendChildren(rootEl, ...nextChildren);
      }
    },
    { preserveScroll: sameRoute },
  );
  if (!sameRoute && typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo(0, 0);
  }
}

if (rootEl && typeof window !== 'undefined' && typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (closeOpenRowMoreMenu) {
        dismissOpenRowMoreMenu();
      } else if (state.createProductModal) {
        if (!state.createProductModal.creating) closeCreateProductModal();
      } else if (state.deleteModal) {
        if (!state.deleteModal.deleting) closeDeleteConfirmModal();
      } else if (state.mergeModal) {
        if (!state.mergeModal.merging) closeMergeProductModal();
      } else if (state.brandBatchConfirm) {
        const busyEl =
          typeof document !== 'undefined' &&
          document.querySelector?.('.dash-modal-backdrop[data-modal="brand-batch-confirm"][data-busy="true"]');
        if (!busyEl && !state.brandBatchConfirm.busy) {
          state.brandBatchConfirm = null;
          render();
        }
      } else if (state.brandSuggestOpen) {
        const busyEl =
          typeof document !== 'undefined' &&
          document.querySelector?.('.dash-modal-backdrop[data-modal="brand-suggest"][data-busy="true"]');
        if (!busyEl) {
          state.brandSuggestOpen = false;
          render();
        }
      } else if (state.brandManagerOpen) {
        const busyEl =
          typeof document !== 'undefined' &&
          document.querySelector?.('.dash-modal-backdrop[data-modal="brand-manager"][data-busy="true"]');
        if (!busyEl) {
          state.brandManagerOpen = false;
          render();
        }
      }
    }
  });

  window.addEventListener('hashchange', () => {
    parseHashRoute();
    void refreshRouteData();
  });

  const refreshActiveAnalyticsOrProfit = () => {
    datasourceDirty = false;
    aiSummarySeq += 1;
    state.profit.aiSummaryLoading = false;
    state.profit.aiSummary = null;
    state.profit.aiSummaryError = '';
    if (state.view === 'profit') {
      void loadProfitData();
    } else if (state.view === 'chat' && state.difyChat?.mode === 'analytics') {
      void loadAnalyticsContext({ forceRefreshOverview: true }).then(render);
    } else {
      state.profit.overview = null;
    }
  };

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === MSG.AUTH_STATE_CHANGED) {
      const nextAuth = { checking: false, ...(msg.auth || { authenticated: false, features: {} }) };
      const prevFp = authFingerprint(state.auth);
      const nextFp = authFingerprint(nextAuth);
      if (prevFp === nextFp) return;
      const prevUserId = state.auth?.user?.user_id || '';
      const nextUserId = nextAuth?.user?.user_id || '';
      const prevAuthed = Boolean(state.auth?.authenticated);
      if (!nextAuth.authenticated || (prevUserId && nextUserId && prevUserId !== nextUserId)) {
        resetTenantUiState();
      }
      state.auth = nextAuth;
      if (!state.auth.authenticated || state.auth.must_change_password) {
        render();
      } else if (!prevAuthed || prevUserId !== nextUserId || !isDashboardViewAllowed(state.view, state.auth)) {
        void refreshRouteData();
      } else {
        render();
      }
    } else if (msg?.type === MSG.RISK_STATE_CHANGED) {
      state.riskBreaks = msg.breaks || {};
      render();
    } else if (msg?.type === MSG.DATASOURCE_DATA_UPDATED) {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        datasourceDirty = true;
      } else {
        refreshActiveAnalyticsOrProfit();
      }
    }
  });

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && datasourceDirty) {
        refreshActiveAnalyticsOrProfit();
      }
    });
  }

  parseHashRoute();
  void refreshRouteData();
}
