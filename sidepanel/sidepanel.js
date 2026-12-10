/**
 * Side Panel 轻入口控制台（380px 宽）
 *
 * 原则：
 * - 零 innerHTML，纯 el() 构建；
 * - 三平台打包必须由用户显式点击「整理 PDD 包 / 整理淘宝包 / 整理京东包」触发，绝不自动整理；
 * - AI 快捷入口直接打开全屏工作台对应技能确认卡片，不把侧边栏塞成臃肿聊天框。
 */

import {
  DEFAULT_BRIDGE_URL,
  FEATURE_KEYS,
  MSG,
  PLATFORM_URLS,
  hasFeature,
  isLoopbackBridgeUrl,
} from '../shared/protocol.js';
import {
  buildSidepanelIdleHint,
  getFirstAllowedDashboardHash,
} from '../shared/feature_gate.js';
import { clearNode, el, replaceChildrenStable } from '../shared/dom_primitives.js';
import { svgIcon } from '../shared/icons.js';
import { PLATFORM_LABELS } from '../shared/redparse/url.js';
import { buildDownloadFilename, sanitizeFilenamePart } from '../shared/redparse/filename.js';
import {
  COVER_THUMB_WIDTH,
  createCoverThumbLoader as createSharedCoverThumbLoader,
  resolveProductCoverSha256,
} from '../shared/product_cover.js';
import {
  DETECTED_SHOP_OPTION,
  MANUAL_SHOP_OPTION,
  createDatasourceHubState,
  renderDatasourceHubCard,
  resolveHubShopSelection,
} from './datasource_hub.js';
import {
  checkFilenameHint,
  computeDefaultCoverageRange,
  getDatasource,
} from '../shared/datasources/registry.js';
import {
  formatReleaseSize,
  triggerBase64FileDownload,
} from '../shared/extension_update.js';

const rootEl = typeof document !== 'undefined' ? document.getElementById('sp-root') : null;

export const SOCIAL_VIDEO_ROLE_OPTIONS = Object.freeze([
  { value: 'backup', label: '本地留档区（不上传）', buttonText: '解析并存入留档区' },
  { value: 'supplement', label: '空间补充区（上传）', buttonText: '解析并存入补充区' },
  { value: 'video', label: '主图视频', buttonText: '解析并存入主图视频' },
]);

export function createSocialVideoState(overrides = {}) {
  return {
    tabId: null,
    pageUrl: '',
    platform: null,
    inspecting: false,
    inspectError: '',
    parsed: null,
    selectedVariantId: '',
    filename: '',
    userEditedFilename: false,
    targetMode: 'existing', // 'existing' | 'new'
    productFilter: '',
    targetCoreId: '',
    newProductTitle: '',
    newProductModel: '',
    newProductShop: '',
    role: 'backup',
    importing: false,
    importError: '',
    importResult: null, // { core_id, created_product, fallback, role }
    ...overrides,
  };
}

const state = {
  bridgeUrl: DEFAULT_BRIDGE_URL,
  auth: {
    checking: true,
    authenticated: false,
    user: null,
    tenant: null,
    features: {},
    must_change_password: false,
  },
  loginDraft: { username: '', password: '', showPassword: false, busy: false, error: '' },
  health: null,
  healthError: '',
  tabContext: null,
  activeProduct: null,
  products: [],
  allProducts: [],
  searchQuery: '',
  refreshing: false,
  searching: false,
  compilingPlatform: null,
  actionNotice: null, // { tone: 'ok' | 'err', text: string }
  riskBreaks: {},
  activeJob: null,
  socialVideo: createSocialVideoState(),
  datasourceHub: createDatasourceHubState(),
  updateInfo: null,
  updateDownloading: false,
  updateDownloaded: false,
  updateDismissedVersion: '',
  updateError: '',
};

function getCurrentExtensionVersion() {
  try {
    return chrome.runtime?.getManifest?.().version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

function sendSw(type, payload = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, payload }, (resp) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(resp || { ok: false, error: '扩展后台无响应' });
    });
  });
}

function openDashboard(hash = '') {
  void sendSw(MSG.OPEN_DASHBOARD, { hash });
}

export { resolveProductCoverSha256 };

export function createCoverThumbLoader({
  fetchFile = (sha256, width) => sendSw(MSG.MATERIAL_FILE_FETCH, { sha256, w: width }),
  createObjectUrl = (blob) => URL.createObjectURL(blob),
  revokeObjectUrl = (url) => URL.revokeObjectURL(url),
  cache = new Map(),
} = {}) {
  return createSharedCoverThumbLoader({
    fetchFile,
    createObjectUrl,
    revokeObjectUrl,
    cache,
    thumbWidth: COVER_THUMB_WIDTH,
  });
}

const defaultCoverThumbLoader = createCoverThumbLoader();

function getPackBadgeStatus(product, platform) {
  const packInfo = product?.packs?.[platform] || product?.platform_packs?.[platform] || null;
  if (!packInfo) return { cls: '', title: `${platform.toUpperCase()} 未整理` };
  if (packInfo.ready || packInfo.status === 'ready' || packInfo.receipt_count > 0) {
    return { cls: 'ready', title: `${platform.toUpperCase()} 就绪` };
  }
  if (packInfo.blocking_count > 0 || packInfo.status === 'incomplete') {
    return { cls: 'warn', title: `${platform.toUpperCase()} 有缺项` };
  }
  return { cls: 'packed', title: `${platform.toUpperCase()} 已整理` };
}

function formatDurationMs(ms) {
  const totalSec = Math.round((Number(ms) || 0) / 1000);
  if (!totalSec) return '';
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatByteSize(bytes) {
  const n = Number(bytes) || 0;
  if (!n) return '';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.round(n / 1024)} KB`;
}

function formatBitrateBps(bps) {
  const n = Number(bps) || 0;
  if (!n) return '';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} Mbps`;
  return `${Math.round(n / 1000)} kbps`;
}

function getParsedDisplayTitle(parsed) {
  if (!parsed) return '';
  const itemLabel = parsed.platform === 'douyin' ? '视频' : '视频笔记';
  return (
    parsed.title ||
    (parsed.desc ? parsed.desc.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 60) : '') ||
    (parsed.author ? `${parsed.author} 的视频` : `${itemLabel} ${parsed.noteId || ''}`.trim())
  );
}

function sanitizeUserVideoFilename(rawName, parsed, variant) {
  const trimmed = String(rawName || '').trim();
  const fallbackExt = sanitizeFilenamePart(variant?.ext || 'mp4', 8).toLowerCase() || 'mp4';
  if (!trimmed) {
    return buildDownloadFilename(parsed, variant);
  }
  const dotIdx = trimmed.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < trimmed.length - 1) {
    const stem = sanitizeFilenamePart(trimmed.slice(0, dotIdx), 100);
    const ext = sanitizeFilenamePart(trimmed.slice(dotIdx + 1), 10).toLowerCase();
    if (stem && ext) return `${stem}.${ext}`;
  }
  const defaultStem = parsed?.platform === 'douyin' ? 'douyin_video' : 'xiaohongshu_video';
  const stem = sanitizeFilenamePart(trimmed, 100) || defaultStem;
  return `${stem}.${fallbackExt}`;
}

export function getSocialVideoVariants(parsed) {
  if (!parsed?.ok || !parsed?.supported || !Array.isArray(parsed?.assets) || !parsed.assets.length) {
    return [];
  }
  const first = parsed.assets[0];
  return Array.isArray(first?.variants) ? first.variants : [];
}

export function applySocialVideoParsed(socialState, { tabId = null, pageUrl = '', parsed = null, products = [] } = {}) {
  const variants = getSocialVideoVariants(parsed);
  const defaultVariant = variants.find((v) => v.recommended) || variants[0] || null;
  const availableProducts = Array.isArray(products) ? products : [];
  const existingCoreIds = new Set(availableProducts.map((p) => String(p?.core_id || p?.id || '')));
  const nextTargetCoreId =
    socialState.targetCoreId && existingCoreIds.has(socialState.targetCoreId)
      ? socialState.targetCoreId
      : String(availableProducts[0]?.core_id || availableProducts[0]?.id || '');

  const displayTitle = getParsedDisplayTitle(parsed);

  socialState.tabId = tabId;
  socialState.pageUrl = pageUrl || '';
  socialState.platform = parsed?.platform || socialState.platform || null;
  socialState.inspecting = false;
  socialState.inspectError = '';
  socialState.parsed = parsed;
  socialState.selectedVariantId = defaultVariant?.id || '';
  socialState.userEditedFilename = false;
  socialState.filename = defaultVariant ? buildDownloadFilename(parsed, defaultVariant) : '';
  socialState.targetCoreId = nextTargetCoreId;
  socialState.targetMode = availableProducts.length > 0 ? 'existing' : 'new';
  socialState.newProductTitle = displayTitle;
  socialState.newProductModel = '';
  socialState.newProductShop = '';
  socialState.role = socialState.role || 'backup';
  socialState.importError = '';
  socialState.importResult = null;
  return socialState;
}

export function selectSocialVideoVariant(socialState, variantId) {
  const variants = getSocialVideoVariants(socialState?.parsed);
  const target = variants.find((v) => v.id === variantId);
  if (!target) return null;
  socialState.selectedVariantId = target.id;
  if (!socialState.userEditedFilename) {
    socialState.filename = buildDownloadFilename(socialState.parsed, target);
  }
  return target;
}

export function filterSocialTargetProducts(products, query) {
  const list = Array.isArray(products) ? products : [];
  const q = String(query || '').trim().toLowerCase();
  if (!q) return list;
  return list.filter((prod) => {
    const haystack = [
      prod?.title,
      prod?.core_id,
      prod?.id,
      prod?.specific_model,
      prod?.model_code,
      prod?.source_shop_name,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function buildSocialVideoImportPayload(socialState) {
  const parsed = socialState?.parsed;
  const variants = getSocialVideoVariants(parsed);
  const selected = variants.find((v) => v.id === socialState.selectedVariantId) || variants[0];
  if (!selected) {
    return { error: '请先选择要导入的视频版本' };
  }

  const urls = [selected.url, ...(selected.backupUrls || [])].filter(
    (u) => typeof u === 'string' && /^https?:\/\//i.test(u),
  );
  if (!urls.length) {
    return { error: '当前视频版本缺少有效下载地址' };
  }

  const filename = sanitizeUserVideoFilename(socialState.filename, parsed, selected);
  const role = socialState.role || 'backup';
  const targetMode = socialState.targetMode === 'new' ? 'new' : 'existing';

  const payload = {
    platform: parsed?.platform || socialState.platform || 'xiaohongshu',
    tabId: socialState.tabId,
    urls,
    filename,
    role,
    page_url: socialState.pageUrl || '',
    note_id: parsed?.noteId || '',
    source_title: getParsedDisplayTitle(parsed),
    source_author: parsed?.author || '',
  };

  if (targetMode === 'existing') {
    const targetCoreId = String(socialState.targetCoreId || '').trim();
    if (!targetCoreId) {
      return { error: '请选择一个已有产品文件夹，或切换到「新建产品存入」' };
    }
    payload.target_core_id = targetCoreId;
  } else {
    const title = String(socialState.newProductTitle || '').trim();
    if (!title) {
      return { error: '请输入新建产品文件夹的名称/标题' };
    }
    const newProduct = { title };
    if (String(socialState.newProductModel || '').trim()) {
      newProduct.specific_model = String(socialState.newProductModel).trim();
    }
    if (String(socialState.newProductShop || '').trim()) {
      newProduct.source_shop_name = String(socialState.newProductShop).trim();
    }
    payload.new_product = newProduct;
  }

  return { payload, filename };
}

let refreshInFlight = 0;

async function refreshAll({ fromTabEvent = false } = {}) {
  if (fromTabEvent && state.socialVideo.importing) {
    return;
  }

  refreshInFlight += 1;
  state.refreshing = true;
  if (!fromTabEvent) render();

  try {
    const [healthRes, cfgRes, tabRes, riskRes, authRes] = await Promise.all([
      sendSw(MSG.HEALTH_CHECK),
      sendSw(MSG.GET_BRIDGE_SETTINGS),
      sendSw(MSG.GET_ACTIVE_TAB_CONTEXT),
      sendSw(MSG.RISK_GET_STATE),
      sendSw(MSG.AUTH_REFRESH_ME),
    ]);

    if (cfgRes.ok && cfgRes.data?.bridgeUrl) {
      state.bridgeUrl = cfgRes.data.bridgeUrl;
    }

    if (healthRes.ok) {
      state.health = healthRes.data;
      state.healthError = '';
    } else {
      state.health = null;
      state.healthError = healthRes.error || '后端核心服务未启动';
    }

    if (authRes.ok && authRes.data) {
      state.auth = { checking: false, ...authRes.data };
    } else {
      state.auth = {
        checking: false,
        authenticated: false,
        user: null,
        tenant: null,
        features: {},
        must_change_password: false,
      };
    }

    const prevCtx = state.tabContext;
    state.tabContext = tabRes.ok ? tabRes.data : null;
    state.riskBreaks = riskRes.ok ? riskRes.data?.breaks || {} : {};

    const authedReady = Boolean(state.health && state.auth.authenticated && !state.auth.must_change_password);
    const canCapture = authedReady && hasFeature(state.auth, FEATURE_KEYS.DATA_CAPTURE);
    const canAnalytics = authedReady && hasFeature(state.auth, FEATURE_KEYS.DATA_ANALYTICS);

    if (authedReady) {
      const isDsTab = state.tabContext?.kind === 'promo_page' || state.tabContext?.kind === 'datasource_page';
      if (canAnalytics && isDsTab && state.tabContext.platform && state.tabContext.platform !== state.datasourceHub.platform) {
        state.datasourceHub = createDatasourceHubState({
          platform: state.tabContext.platform,
          importSourceId: state.tabContext.sourceId || `${state.tabContext.platform}.promo`,
        });
      } else if (canAnalytics && isDsTab && !state.datasourceHub.importFile) {
        const targetId = state.tabContext.sourceId || `${state.tabContext.platform}.promo`;
        if (getDatasource(targetId)) state.datasourceHub.importSourceId = targetId;
      }
      const jobs = [];
      if (canCapture) {
        jobs.push(loadProducts(), loadAllProducts(), loadActiveTabProduct());
      } else {
        state.products = [];
        state.allProducts = [];
        state.activeProduct = null;
      }
      if (canAnalytics) {
        jobs.push(loadDatasourceHub());
      }
      if (jobs.length > 0) await Promise.all(jobs);
      if (!fromTabEvent) {
        void checkExtensionUpdate();
      }
    } else {
      state.products = [];
      state.allProducts = [];
      state.activeProduct = null;
    }

    const ctx = state.tabContext;
    if (canCapture && ctx?.kind === 'social_video') {
      const sameSocialTarget =
        state.socialVideo.tabId === ctx.tabId &&
        state.socialVideo.pageUrl === ctx.url &&
        (state.socialVideo.parsed !== null || state.socialVideo.inspecting);

      if (!sameSocialTarget || !fromTabEvent) {
        if (!state.socialVideo.importing) {
          void inspectSocialVideo(ctx);
        }
      } else if (state.allProducts.length > 0 && !state.socialVideo.targetCoreId) {
        state.socialVideo.targetCoreId = String(state.allProducts[0]?.core_id || state.allProducts[0]?.id || '');
      }
    } else if (prevCtx?.kind === 'social_video' && !state.socialVideo.importing) {
      state.socialVideo = createSocialVideoState();
    }
  } finally {
    refreshInFlight = Math.max(0, refreshInFlight - 1);
    state.refreshing = refreshInFlight > 0;
    render();
  }
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('读取本地报表文件失败'));
    reader.readAsDataURL(file);
  });
}

function synthesizePromoSourceFromGuide(platform, guide) {
  const datasets = Array.isArray(guide?.datasets) ? guide.datasets : [];
  if (!datasets.length) return null;
  const primary = datasets.find((d) => d?.scope?.recommended) || datasets[0];
  const spec = getDatasource(`${platform}.promo`);
  return {
    id: `${platform}.promo`,
    platform,
    kind: 'promo',
    label: spec?.label || '推广数据',
    settle_days: spec?.settleDays ?? primary?.scope?.settle_days ?? 15,
    scope: primary?.scope || null,
    coverage: primary?.coverage || {},
    datasets,
  };
}

let hubLoadSeq = 0;

async function loadDatasourceHub() {
  const seq = ++hubLoadSeq;
  const h = state.datasourceHub;
  h.loading = true;
  const detectRes = await sendSw(MSG.PROMO_DETECT_SHOP, { platform: h.platform });
  if (seq !== hubLoadSeq) return;
  if (detectRes.ok && detectRes.data?.source === 'dom' && (detectRes.data.shop_name || detectRes.data.shop_id)) {
    h.detectedShop = detectRes.data;
  } else if (detectRes.ok) {
    h.detectedShop = null;
  }

  const sel = resolveHubShopSelection(h);
  const query = { platform: h.platform };
  if (sel?.shop_key) query.shop_key = sel.shop_key;
  else if (sel?.shop_name || sel?.shop_id) {
    if (sel.shop_id) query.shop_id = sel.shop_id;
    if (sel.shop_name) query.shop_name = sel.shop_name;
  }

  const res = await sendSw(MSG.DATASOURCES_COVERAGE, query);
  if (seq !== hubLoadSeq) return;
  h.loading = false;
  if (res.ok) {
    h.data = res.data;
    h.error = '';
    h.fallbackNote = '';
    const shops = Array.isArray(res.data?.shops) ? res.data.shops : [];
    if (h.shopMode === 'auto' && !h.shopKey) {
      const matched = h.detectedShop?.shop_name
        ? shops.find((s) => s.shop_name === h.detectedShop.shop_name)
        : null;
      if (matched) {
        h.shopKey = matched.shop_key;
        const again = await sendSw(MSG.DATASOURCES_COVERAGE, { platform: h.platform, shop_key: h.shopKey });
        if (seq !== hubLoadSeq) return;
        if (again.ok) h.data = again.data;
      } else if (!h.detectedShop && shops.length) {
        h.shopKey = shops[0].shop_key;
        const again = await sendSw(MSG.DATASOURCES_COVERAGE, { platform: h.platform, shop_key: h.shopKey });
        if (seq !== hubLoadSeq) return;
        if (again.ok) h.data = again.data;
      }
    }
    return;
  }

  if (res.error === 'route_not_found') {
    // 兼容旧版后端：降级读取 /api/ext/v1/promo/guide 展示推广覆盖
    const legacyRes = await sendSw(MSG.PROMO_GUIDE, query);
    if (seq !== hubLoadSeq) return;
    if (legacyRes.ok) {
      const guide = legacyRes.data || {};
      const promoSrc = synthesizePromoSourceFromGuide(h.platform, guide);
      h.data = {
        today: guide.today || '',
        platform: h.platform,
        shop: guide.shop || null,
        shop_known: Boolean(guide.shop_known),
        shops: Array.isArray(guide.shops) ? guide.shops : [],
        sources: promoSrc ? [promoSrc] : [],
      };
      h.error = '';
      h.fallbackNote = '当前后端尚未包含统一覆盖接口，暂仅展示推广数据覆盖；重启或升级后端后自动显示订单与售后覆盖。';
      return;
    }
    h.error = '当前连接的后端服务版本过旧，尚未包含数据采集接口：本机服务请重启（./start.sh），Docker/NAS 服务请更新镜像并重建容器，然后点「刷新」';
    return;
  }

  h.error = `数据源覆盖读取失败：${res.error || '未知错误'}`;
}

async function runHubFileImport({ dryRun }) {
  const h = state.datasourceHub;
  if (!h.importFile) return;
  const shop = resolveHubShopSelection(h);
  if (!shop) {
    h.importError = '请先在上方选择已有店铺、打开采集页自动识别，或手动输入店铺名称';
    render();
    return;
  }
  const source = getDatasource(h.importSourceId) || getDatasource(`${h.platform}.promo`);
  const isFinance = source?.importer === 'finance';

  if (!dryRun && h.coverageStart && h.coverageEnd && h.coverageStart > h.coverageEnd) {
    h.importError = '本文件覆盖开始日期不能晚于结束日期';
    render();
    return;
  }

  h.importLoading = true;
  h.importError = '';
  if (dryRun) h.importResult = null;
  render();

  let res;
  if (isFinance) {
    const payload = {
      platform: h.platform,
      fileBase64: h.importFile.fileBase64,
      filename: h.importFile.filename,
      contentType: h.importFile.contentType,
      kind: source.kind,
      dry_run: Boolean(dryRun),
    };
    if (shop.shop_key) payload.shop_key = shop.shop_key;
    else {
      if (shop.shop_id) payload.shop_id = shop.shop_id;
      if (shop.shop_name) payload.shop_name = shop.shop_name;
    }
    if (!dryRun) {
      if (h.coverageStart) payload.coverage_start = h.coverageStart;
      if (h.coverageEnd) payload.coverage_end = h.coverageEnd;
    }
    res = await sendSw(MSG.FINANCE_IMPORT_FILE, payload);
  } else {
    const promoPayload = {
      platform: h.platform,
      fileBase64: h.importFile.fileBase64,
      filename: h.importFile.filename,
      contentType: h.importFile.contentType,
      shop,
      mode: h.importMode,
      dry_run: Boolean(dryRun),
      page_url: state.tabContext?.url || '',
    };
    if (!dryRun) {
      if (h.coverageStart) promoPayload.coverage_start = h.coverageStart;
      if (h.coverageEnd) promoPayload.coverage_end = h.coverageEnd;
    }
    res = await sendSw(MSG.PROMO_IMPORT_FILE, promoPayload);
  }

  h.importLoading = false;
  if (!res.ok) {
    h.importError = `报表导入失败：${res.error || '未知错误'}`;
    if (dryRun) h.importPreview = null;
    render();
    return;
  }

  if (dryRun) {
    h.importPreview = res.data;
    h.importResult = null;
    if (isFinance) {
      const srcEntry = (h.data?.sources || []).find((s) => s.id === source.id || s.kind === source.kind);
      const defaults = computeDefaultCoverageRange(srcEntry?.scope?.recommended || null, res.data);
      h.coverageStart = defaults.coverageStart;
      h.coverageEnd = defaults.coverageEnd;
    } else {
      const inferred = res.data?.inferred_coverage || res.data?.rows_date_range || null;
      h.coverageStart = inferred?.start || '';
      h.coverageEnd = inferred?.end || '';
    }
  } else {
    h.importResult = res.data;
    h.importPreview = null;
    h.importFile = null;
    h.filenameWarning = '';
    h.coverageStart = '';
    h.coverageEnd = '';
    if (res.data?.shop?.shop_key) {
      h.shopKey = res.data.shop.shop_key;
      h.shopMode = 'existing';
    }
    await loadDatasourceHub();
  }
  render();
}

async function handleHubPickFile(file) {
  const h = state.datasourceHub;
  const source = getDatasource(h.importSourceId) || getDatasource(`${h.platform}.promo`);
  const hint = checkFilenameHint(source, file?.name || '');
  if (!/\.(xlsx|csv)$/i.test(String(file?.name || ''))) {
    h.importError = hint.warning || '仅支持 .xlsx 或 .csv 报表文件';
    render();
    return;
  }
  h.filenameWarning = hint.ok ? '' : hint.warning;
  try {
    const fileBase64 = await readFileAsBase64(file);
    h.importFile = { filename: file.name || 'report.xlsx', fileBase64, contentType: file.type || '' };
    h.importError = '';
    await runHubFileImport({ dryRun: true });
  } catch (err) {
    h.importError = String(err?.message || err);
    render();
  }
}

function renderDatasourceHub() {
  const isOnDatasourcePage =
    state.tabContext?.kind === 'promo_page' || state.tabContext?.kind === 'datasource_page';
  return renderDatasourceHubCard({
    hubState: state.datasourceHub,
    connected: Boolean(state.health),
    isOnDatasourcePage,
    onPlatformChange: (platform) => {
      state.datasourceHub = createDatasourceHubState({ platform });
      render();
      void loadDatasourceHub().then(render);
    },
    onShopChange: (value) => {
      const h = state.datasourceHub;
      h.importPreview = null;
      h.importResult = null;
      h.importError = '';
      h.filenameWarning = '';
      if (value === MANUAL_SHOP_OPTION) {
        h.shopMode = 'manual';
        h.shopKey = '';
        if (!h.manualShopName && h.detectedShop?.shop_name) h.manualShopName = h.detectedShop.shop_name;
        render();
        return;
      }
      if (value === DETECTED_SHOP_OPTION || !value) {
        h.shopMode = 'auto';
        h.shopKey = '';
      } else {
        h.shopMode = 'existing';
        h.shopKey = value;
      }
      void loadDatasourceHub().then(render);
    },
    onManualShopNameChange: (name) => {
      state.datasourceHub.manualShopName = name;
    },
    onManualShopCommit: () => {
      const h = state.datasourceHub;
      h.manualShopName = String(h.manualShopName || '').trim();
      h.importFile = null;
      h.importPreview = null;
      h.importResult = null;
      h.importError = '';
      h.filenameWarning = '';
      void loadDatasourceHub().then(render);
    },
    onOpenPage: (sourceId) => void sendSw(MSG.DATASOURCE_OPEN_PAGE, { source_id: sourceId }),
    onToggleSteps: (sourceId) => {
      state.datasourceHub.expandedSourceId = sourceId;
      render();
    },
    onRefresh: () => {
      if (state.datasourceHub.loading) return;
      const p = loadDatasourceHub();
      render();
      void p.then(render);
    },
    onImportSourceChange: (sourceId) => {
      const h = state.datasourceHub;
      h.importSourceId = sourceId;
      h.importFile = null;
      h.importPreview = null;
      h.importResult = null;
      h.importError = '';
      h.filenameWarning = '';
      h.coverageStart = '';
      h.coverageEnd = '';
      render();
    },
    onPickFile: (file) => void handleHubPickFile(file),
    onConfirmImport: () => void runHubFileImport({ dryRun: false }),
    onClearImport: () => {
      const h = state.datasourceHub;
      h.importFile = null;
      h.importPreview = null;
      h.importError = '';
      h.filenameWarning = '';
      h.coverageStart = '';
      h.coverageEnd = '';
      render();
    },
    onImportModeChange: (mode) => {
      state.datasourceHub.importMode = mode === 'overwrite' ? 'overwrite' : 'incremental';
      if (state.datasourceHub.importFile) void runHubFileImport({ dryRun: true });
      else render();
    },
    onCoverageChange: (field, value) => {
      if (field === 'coverageStart' || field === 'coverageEnd') {
        state.datasourceHub[field] = value;
        render();
      }
    },
  });
}

async function loadProducts() {
  const res = await sendSw(MSG.PRODUCTS_LIST, {
    q: state.searchQuery.trim(),
    limit: 20,
  });
  if (res.ok) {
    const raw = res.data;
    state.products = Array.isArray(raw) ? raw : raw?.items || raw?.products || [];
  }
}

async function handleSearchProducts() {
  if (state.searching) return;
  state.searching = true;
  render();
  try {
    await loadProducts();
  } finally {
    state.searching = false;
    render();
  }
}

async function loadAllProducts() {
  const res = await sendSw(MSG.PRODUCTS_LIST, { limit: 100 });
  if (res.ok) {
    const raw = res.data;
    state.allProducts = Array.isArray(raw) ? raw : raw?.items || raw?.products || [];
  }
}

async function inspectSocialVideo(ctx = state.tabContext) {
  if (!ctx || ctx.kind !== 'social_video') return;
  if (state.socialVideo.importing) return;

  state.socialVideo = createSocialVideoState({
    tabId: ctx.tabId,
    pageUrl: ctx.url || '',
    platform: ctx.platform || null,
    inspecting: true,
    role: state.socialVideo.role || 'backup',
  });
  render();

  const res = await sendSw(MSG.SOCIAL_VIDEO_INSPECT, { tabId: ctx.tabId });
  if (state.tabContext?.tabId !== ctx.tabId && state.tabContext?.url !== ctx.url) {
    return;
  }

  if (!res.ok) {
    state.socialVideo.inspecting = false;
    state.socialVideo.inspectError = res.error || '页面解析失败，请刷新视频页后重试';
    render();
    return;
  }

  const data = res.data || {};
  if (data.ok === false && data.reason === 'UNSUPPORTED_PAGE') {
    state.socialVideo.inspecting = false;
    state.socialVideo.inspectError = '当前页面不是受支持的小红书或抖音页面';
    render();
    return;
  }

  const folderOptions = state.allProducts.length > 0 ? state.allProducts : state.products;
  applySocialVideoParsed(state.socialVideo, {
    tabId: data.tabId ?? ctx.tabId,
    pageUrl: data.pageUrl || ctx.url || '',
    parsed: data.parsed || null,
    products: folderOptions,
  });
  render();
}

async function handleSocialVideoImport() {
  if (state.socialVideo.importing) return;
  const built = buildSocialVideoImportPayload(state.socialVideo);
  if (built.error) {
    state.socialVideo.importError = built.error;
    state.socialVideo.importResult = null;
    render();
    return;
  }

  state.socialVideo.filename = built.filename;
  state.socialVideo.importing = true;
  state.socialVideo.importError = '';
  state.socialVideo.importResult = null;
  render();

  const res = await sendSw(MSG.SOCIAL_VIDEO_IMPORT, built.payload);
  state.socialVideo.importing = false;

  if (res.ok) {
    const data = res.data || {};
    const coreId = String(data.core_id || data.coreId || built.payload.target_core_id || '').trim();
    state.socialVideo.importResult = {
      core_id: coreId,
      created_product: Boolean(data.created_product),
      fallback: data.fallback || null,
      role: built.payload.role,
    };
    if (coreId) {
      state.socialVideo.targetCoreId = coreId;
    }
    await Promise.all([loadProducts(), loadAllProducts()]);
  } else {
    state.socialVideo.importError = res.error || '导入视频失败，请确认本地服务正常运行后重试';
  }
  render();
}

async function loadActiveTabProduct() {
  state.activeProduct = null;
  const ctx = state.tabContext;
  if (!ctx || ctx.kind !== 'tb_item' || !ctx.itemId) return;

  const checkRes = await sendSw(MSG.COLLECT_CHECK, {
    platform: 'tb',
    item_id: ctx.itemId,
  });
  const coreId = checkRes.ok ? checkRes.data?.core_id || checkRes.data?.coreId : null;
  if (!coreId) return;

  const detailRes = await sendSw(MSG.PRODUCT_DETAIL, { core_id: coreId });
  if (detailRes.ok) {
    state.activeProduct = detailRes.data;
  }
}

async function handleManualCompile(coreId, platform) {
  state.compilingPlatform = platform;
  state.actionNotice = null;
  render();

  const res = await sendSw(MSG.PACK_COMPILE, {
    core_id: coreId,
    platform,
  });

  state.compilingPlatform = null;
  if (res.ok) {
    const blocking = res.data?.blocking_gaps?.length || res.data?.gaps?.length || 0;
    state.actionNotice = {
      tone: 'ok',
      text: `${PLATFORM_URLS[platform]?.label || platform} 资料包已整理保存${blocking ? `（含 ${blocking} 项缺口待补）` : '（规则校验通过）'}`,
    };
    await Promise.all([loadProducts(), loadActiveTabProduct()]);
  } else {
    state.actionNotice = {
      tone: 'err',
      text: `整理失败：${res.error || '未知错误'}`,
    };
  }
  render();
}

async function handleResetRiskAll() {
  await sendSw(MSG.RISK_RESET_MANUAL, { all: true });
  const riskRes = await sendSw(MSG.RISK_GET_STATE);
  state.riskBreaks = riskRes.ok ? riskRes.data?.breaks || {} : {};
  render();
}

function formatBridgeHost(url) {
  try {
    return new URL(url || DEFAULT_BRIDGE_URL).host;
  } catch {
    return String(url || '127.0.0.1:8000');
  }
}

function renderHeader(tabsEl = null) {
  const connected = Boolean(state.health);
  const isRemote =
    state.health?.deployment_mode === 'remote' || !isLoopbackBridgeUrl(state.bridgeUrl);
  const libHint =
    state.health?.workspace || state.health?.data_dir || formatBridgeHost(state.bridgeUrl);
  const connLabel = connected
    ? isRemote
      ? '远端服务已连接'
      : '本地服务已连接'
    : isRemote
      ? '远端服务未连接'
      : '本地服务未连接';

  return el(
    'header',
    { className: 'sp-header' },
    el(
      'div',
      { className: 'sp-header-row' },
      el(
        'div',
        { className: 'sp-health', title: connected ? `${state.bridgeUrl}` : state.healthError },
        el('span', { className: `sp-dot ${connected ? 'ok' : 'err'}` }),
        el('span', { className: 'sp-health-text' }, connLabel),
      ),
      el(
        'div',
        { className: 'sp-header-actions' },
        el(
          'button',
          {
            type: 'button',
            className: 'sp-btn sp-btn-sm',
            disabled: Boolean(state.refreshing),
            onClick: () => void refreshAll(),
          },
          state.refreshing ? '刷新中…' : '刷新',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'sp-btn sp-btn-primary sp-btn-sm',
            onClick: () =>
              openDashboard(
                state.auth?.authenticated && !state.auth?.must_change_password
                  ? getFirstAllowedDashboardHash(state.auth)
                  : '',
              ),
          },
          '全屏工作台',
        ),
      ),
    ),
    connected
      ? el('div', { className: 'sp-muted sp-lib-hint', title: `已连接 · ${libHint}` }, `已连接 · ${libHint}`)
      : null,
    tabsEl,
  );
}

function renderDisconnectedGuide() {
  return el(
    'section',
    { className: 'sp-card sp-card-danger' },
    el('div', { className: 'sp-card-title' }, '后端服务暂未连通'),
    el('div', { className: 'sp-muted' }, state.healthError || '请检查网络连接或联系管理员确认服务运行状态。'),
    el(
      'div',
      { className: 'sp-ai-row' },
      el(
        'button',
        {
          type: 'button',
          className: 'sp-btn sp-btn-primary sp-btn-sm',
          onClick: () => void refreshAll(),
        },
        '重新检测',
      ),
    ),
  );
}

export function renderSocialVideoCard({
  tabContext,
  socialState,
  products = [],
  connected = true,
  onReinspect = () => {},
  onSelectVariant = () => {},
  onFilenameInput = () => {},
  onTargetModeChange = () => {},
  onProductFilterInput = () => {},
  onTargetCoreChange = () => {},
  onNewProductChange = () => {},
  onRoleChange = () => {},
  onImport = () => {},
  onOpenProduct = openDashboard,
} = {}) {
  const platform = socialState?.platform || tabContext?.platform || 'xiaohongshu';
  const platformLabel = PLATFORM_LABELS[platform] || '社媒视频';
  const parsed = socialState?.parsed || null;
  const variants = getSocialVideoVariants(parsed);
  const selectedVariant =
    variants.find((v) => v.id === socialState?.selectedVariantId) || variants[0] || null;
  const roleOption =
    SOCIAL_VIDEO_ROLE_OPTIONS.find((opt) => opt.value === (socialState?.role || 'backup')) ||
    SOCIAL_VIDEO_ROLE_OPTIONS[0];

  const headerRow = el(
    'div',
    { className: 'sp-card-title-row' },
    el(
      'div',
      { className: 'sp-social-head-left' },
      el('span', { className: `sp-social-badge ${platform}` }, platformLabel),
      el('span', { className: 'sp-card-title' }, '无水印视频解析'),
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'sp-btn sp-btn-sm sp-social-reinspect-btn',
        disabled: Boolean(socialState?.inspecting || socialState?.importing),
        onClick: () => onReinspect(),
      },
      socialState?.inspecting ? '解析中...' : '重新解析',
    ),
  );

  // 1. 解析中状态
  if (socialState?.inspecting) {
    return el(
      'section',
      { className: 'sp-card sp-social-card' },
      headerRow,
      el('div', { className: 'sp-social-state' }, '正在解析当前页面无水印视频流，请稍候...'),
    );
  }

  // 2. 解析异常
  if (socialState?.inspectError) {
    return el(
      'section',
      { className: 'sp-card sp-social-card' },
      headerRow,
      el('div', { className: 'sp-notice err', role: 'alert' }, socialState.inspectError),
    );
  }

  // 3. 尚未返回数据或解析未命中视频
  if (!parsed) {
    return el(
      'section',
      { className: 'sp-card sp-social-card' },
      headerRow,
      el('div', { className: 'sp-social-state sp-muted' }, '点击「重新解析」读取当前页面视频信息。'),
    );
  }

  if (!parsed.ok) {
    const emptyMsg =
      parsed.reason === 'NO_NOTE_DATA'
        ? platform === 'douyin'
          ? '未检测到当前视频。请打开具体抖音视频页，或在推荐流中定位到正在播放的视频后点击「重新解析」。'
          : '未检测到视频笔记。请先点开一篇具体的视频笔记（或刷新当前笔记页）后点击「重新解析」。'
        : `未能解析到${platformLabel}无水印视频流，请等待视频加载完成或刷新页面后重试。`;
    return el(
      'section',
      { className: 'sp-card sp-social-card' },
      headerRow,
      el('div', { className: 'sp-social-state sp-muted' }, emptyMsg),
    );
  }

  // 4. 图文或实况图友好提示
  if (!parsed.supported) {
    const imgCount = Number(parsed.meta?.imageCount || 0);
    const liveCount = Number(parsed.meta?.liveCount || 0);
    let hintText = '暂不支持该类型作品，请打开视频页面后再试。';
    if (parsed.noteType === 'live_photo') {
      hintText = `检测到实况图作品：共 ${imgCount} 张图片（含 ${liveCount} 张实况图）。当前仅支持视频无水印解析与入库。`;
    } else if (parsed.noteType === 'image') {
      hintText = `检测到图文作品：共 ${imgCount} 张图片。当前仅支持视频无水印解析与入库。`;
    }
    return el(
      'section',
      { className: 'sp-card sp-social-card' },
      headerRow,
      el('div', { className: 'sp-notice', role: 'status' }, hintText),
    );
  }

  // 5. 解析成功：渲染元信息、版本选择、文件名、目标文件夹、分区与导入按钮
  const displayTitle = getParsedDisplayTitle(parsed);
  const durationStr = formatDurationMs(parsed.assets?.[0]?.durationMs);
  const metaParts = [];
  if (parsed.author) metaParts.push(`作者：${parsed.author}`);
  if (durationStr) metaParts.push(`时长 ${durationStr}`);

  const variantNodes = variants.map((v) => {
    const isSelected = selectedVariant?.id === v.id;
    const specs = [
      v.dimensionsLabel,
      formatBitrateBps(v.bitrate),
      formatByteSize(v.sizeBytes),
      v.fps ? `${v.fps} fps` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    return el(
      'label',
      {
        className: `sp-variant-card${isSelected ? ' is-selected' : ''}`,
        dataset: { variantId: v.id },
      },
      el('input', {
        type: 'radio',
        name: 'sp-social-variant',
        value: v.id,
        checked: isSelected,
        disabled: Boolean(socialState.importing),
        onChange: () => onSelectVariant(v.id),
      }),
      el(
        'div',
        { className: 'sp-variant-body' },
        el(
          'div',
          { className: 'sp-variant-top' },
          el('span', { className: 'sp-variant-res' }, v.resolutionLabel || v.dimensionsLabel || '视频'),
          el(
            'span',
            { className: `sp-codec-badge${v.compatRank === 1 ? ' is-h264' : ''}` },
            v.codec || 'MP4',
          ),
          v.recommended
            ? el('span', { className: 'sp-rec-badge' }, '推荐 · 兼容性最好')
            : null,
        ),
        specs ? el('div', { className: 'sp-variant-specs' }, specs) : null,
        v.compatibilityNote && !v.recommended
          ? el('div', { className: 'sp-variant-note' }, v.compatibilityNote)
          : null,
      ),
    );
  });

  const filenameInput = el('input', {
    type: 'text',
    className: 'sp-input sp-social-filename-input',
    value: socialState.filename || (selectedVariant ? buildDownloadFilename(parsed, selectedVariant) : ''),
    placeholder: '保存文件名（含 .mp4 后缀）',
    disabled: Boolean(socialState.importing),
    onInput: (e) => onFilenameInput(e.target.value),
  });

  // 已有产品文件夹选择器（支持本地关键词筛选，局部更新选项不丢焦点）
  const selectEl = el('select', {
    className: 'sp-select sp-social-product-select',
    disabled: Boolean(socialState.importing),
    onChange: (e) => onTargetCoreChange(e.target.value),
  });

  const populateProductOptions = (filterText) => {
    clearNode(selectEl);
    const filtered = filterSocialTargetProducts(products, filterText);
    if (filtered.length === 0) {
      selectEl.append(
        el(
          'option',
          { value: '' },
          products.length === 0 ? '暂无已有产品文件夹，请切换到「新建」' : '无匹配产品文件夹',
        ),
      );
      selectEl.value = '';
      return;
    }
    let matchedCurrent = false;
    for (const prod of filtered) {
      const cid = String(prod.core_id || prod.id || '');
      const labelParts = [prod.title || cid];
      if (prod.specific_model) labelParts.push(prod.specific_model);
      if (prod.source_shop_name) labelParts.push(prod.source_shop_name);
      const opt = el(
        'option',
        { value: cid, selected: cid === socialState.targetCoreId },
        labelParts.join(' · '),
      );
      if (cid === socialState.targetCoreId) matchedCurrent = true;
      selectEl.append(opt);
    }
    if (!matchedCurrent && filtered[0]) {
      const firstId = String(filtered[0].core_id || filtered[0].id || '');
      selectEl.value = firstId;
      onTargetCoreChange(firstId, { silent: true });
    } else {
      selectEl.value = socialState.targetCoreId || '';
    }
  };
  populateProductOptions(socialState.productFilter);

  const existingFolderPanel = el(
    'div',
    { className: 'sp-social-folder-panel' },
    el('input', {
      type: 'search',
      className: 'sp-input sp-social-filter-input',
      placeholder: '关键词筛选产品文件夹（标题 / 型号 / 店铺）...',
      value: socialState.productFilter || '',
      disabled: Boolean(socialState.importing),
      onInput: (e) => {
        const val = e.target.value;
        onProductFilterInput(val);
        populateProductOptions(val);
      },
    }),
    selectEl,
  );

  const newFolderPanel = el(
    'div',
    { className: 'sp-social-folder-panel' },
    el(
      'div',
      { className: 'sp-field' },
      el('label', { className: 'sp-field-label' }, '产品名称 / 标题 *'),
      el('input', {
        type: 'text',
        className: 'sp-input sp-social-new-title',
        placeholder: '输入新建产品名称',
        value: socialState.newProductTitle || '',
        disabled: Boolean(socialState.importing),
        onInput: (e) => onNewProductChange('newProductTitle', e.target.value),
      }),
    ),
    el(
      'div',
      { className: 'sp-social-compact-grid' },
      el(
        'div',
        { className: 'sp-field' },
        el('label', { className: 'sp-field-label' }, '主型号（可选）'),
        el('input', {
          type: 'text',
          className: 'sp-input sp-social-new-model',
          placeholder: '如 RH-M12',
          value: socialState.newProductModel || '',
          disabled: Boolean(socialState.importing),
          onInput: (e) => onNewProductChange('newProductModel', e.target.value),
        }),
      ),
      el(
        'div',
        { className: 'sp-field' },
        el('label', { className: 'sp-field-label' }, '店铺分组（可选）'),
        el('input', {
          type: 'text',
          className: 'sp-input sp-social-new-shop',
          placeholder: '如 旗舰店',
          value: socialState.newProductShop || '',
          disabled: Boolean(socialState.importing),
          onInput: (e) => onNewProductChange('newProductShop', e.target.value),
        }),
      ),
    ),
  );

  const roleSelect = el(
    'select',
    {
      className: 'sp-select sp-social-role-select',
      disabled: Boolean(socialState.importing),
      onChange: (e) => onRoleChange(e.target.value),
    },
    ...SOCIAL_VIDEO_ROLE_OPTIONS.map((opt) =>
      el(
        'option',
        { value: opt.value, selected: (socialState.role || 'backup') === opt.value },
        opt.label,
      ),
    ),
  );
  roleSelect.value = socialState.role || 'backup';

  const resultNotice = socialState.importResult
    ? el(
        'div',
        { className: 'sp-notice ok sp-social-result-box', role: 'status' },
        el(
          'div',
          null,
          `视频已存入「${
            SOCIAL_VIDEO_ROLE_OPTIONS.find((o) => o.value === socialState.importResult.role)?.label ||
            socialState.importResult.role
          }」${socialState.importResult.created_product ? '（已新建产品文件夹）' : ''}${
            socialState.importResult.fallback === 'page' ? '（经页面通道拉取）' : ''
          }`,
        ),
        socialState.importResult.core_id
          ? el(
              'button',
              {
                type: 'button',
                className: 'sp-btn sp-btn-sm sp-social-open-folder-btn',
                onClick: () =>
                  onOpenProduct(`#product/${encodeURIComponent(socialState.importResult.core_id)}/dam`),
              },
              '打开产品文件夹',
            )
          : null,
      )
    : null;

  const safeSocialTitle = displayTitle || '未命名视频';

  return el(
    'section',
    { className: 'sp-card sp-social-card' },
    headerRow,
    el(
      'div',
      { className: 'sp-social-meta' },
      el('div', { className: 'sp-social-title', title: safeSocialTitle }, safeSocialTitle),
      metaParts.length ? el('div', { className: 'sp-muted' }, metaParts.join(' · ')) : null,
    ),
    el(
      'div',
      { className: 'sp-field' },
      el('div', { className: 'sp-field-label' }, `清晰度与编码（共 ${variants.length} 个版本）`),
      el('div', { className: 'sp-variant-list' }, ...variantNodes),
    ),
    el(
      'div',
      { className: 'sp-field' },
      el('label', { className: 'sp-field-label' }, '保存文件名'),
      filenameInput,
    ),
    el(
      'div',
      { className: 'sp-field' },
      el('div', { className: 'sp-field-label' }, '目标产品文件夹'),
      el(
        'div',
        { className: 'sp-seg-tabs' },
        el(
          'button',
          {
            type: 'button',
            className: `sp-seg-tab${socialState.targetMode !== 'new' ? ' is-active' : ''}`,
            dataset: { targetMode: 'existing' },
            disabled: Boolean(socialState.importing),
            onClick: () => onTargetModeChange('existing'),
          },
          '存入已有产品',
        ),
        el(
          'button',
          {
            type: 'button',
            className: `sp-seg-tab${socialState.targetMode === 'new' ? ' is-active' : ''}`,
            dataset: { targetMode: 'new' },
            disabled: Boolean(socialState.importing),
            onClick: () => onTargetModeChange('new'),
          },
          '新建产品存入',
        ),
      ),
      socialState.targetMode === 'new' ? newFolderPanel : existingFolderPanel,
    ),
    el(
      'div',
      { className: 'sp-field' },
      el('label', { className: 'sp-field-label' }, '存入分区'),
      roleSelect,
    ),
    !connected
      ? el('div', { className: 'sp-notice err', role: 'alert' }, '请先启动本地 Python 伴随服务后再导入视频。')
      : null,
    socialState.importError
      ? el('div', { className: 'sp-notice err', role: 'alert' }, socialState.importError)
      : null,
    resultNotice,
    el(
      'button',
      {
        type: 'button',
        className: 'sp-btn sp-btn-primary sp-social-import-btn',
        disabled: Boolean(!connected || socialState.importing || !selectedVariant),
        onClick: () => onImport(),
      },
      socialState.importing ? '正在下载并存入资料库...' : roleOption.buttonText,
    ),
  );
}

function renderActiveTabCard() {
  const ctx = state.tabContext;
  if (ctx?.kind === 'promo_page' || ctx?.kind === 'datasource_page') {
    const canAnalytics = hasFeature(state.auth, FEATURE_KEYS.DATA_ANALYTICS);
    return el(
      'section',
      { className: 'sp-card' },
      el(
        'div',
        { className: 'sp-card-title-row' },
        el('span', { className: 'sp-card-title' }, '经营数据报表页'),
        el('span', { className: 'sp-pill ok' }, '已识别'),
      ),
      el(
        'div',
        { className: 'sp-muted' },
        canAnalytics
          ? '当前为经营数据报表页，请在「数据采集」标签页执行一键采集或导入。'
          : '当前为经营数据报表页，当前账号暂未开通数据采集功能。',
      ),
      canAnalytics
        ? el(
            'div',
            { className: 'sp-ai-row' },
            el(
              'button',
              {
                type: 'button',
                className: 'sp-btn sp-btn-primary sp-btn-sm',
                onClick: () => {
                  state.activePanelTab = 'datasource';
                  render();
                },
              },
              '前往「数据采集」',
            ),
          )
        : null,
    );
  }
  if (!ctx || ctx.kind === 'other') {
    return el(
      'section',
      { className: 'sp-card' },
      el(
        'div',
        { className: 'sp-card-title-row' },
        el('span', { className: 'sp-card-title' }, '当前标签页'),
        el('span', { className: 'sp-pill' }, '未命中工作页'),
      ),
      el(
        'div',
        { className: 'sp-muted' },
        buildSidepanelIdleHint(state.auth),
      ),
    );
  }

  if (ctx.kind === 'social_video') {
    const folderOptions = state.allProducts.length > 0 ? state.allProducts : state.products;
    return renderSocialVideoCard({
      tabContext: ctx,
      socialState: state.socialVideo,
      products: folderOptions,
      connected: Boolean(state.health),
      onReinspect: () => void inspectSocialVideo(ctx),
      onSelectVariant: (variantId) => {
        selectSocialVideoVariant(state.socialVideo, variantId);
        render();
      },
      onFilenameInput: (val) => {
        state.socialVideo.filename = val;
        state.socialVideo.userEditedFilename = true;
      },
      onTargetModeChange: (mode) => {
        state.socialVideo.targetMode = mode === 'new' ? 'new' : 'existing';
        state.socialVideo.importError = '';
        render();
      },
      onProductFilterInput: (val) => {
        state.socialVideo.productFilter = val;
      },
      onTargetCoreChange: (coreId) => {
        state.socialVideo.targetCoreId = coreId;
      },
      onNewProductChange: (field, val) => {
        state.socialVideo[field] = val;
      },
      onRoleChange: (role) => {
        state.socialVideo.role = role || 'backup';
        render();
      },
      onImport: () => void handleSocialVideoImport(),
      onOpenProduct: openDashboard,
    });
  }

  if (ctx.kind === 'tb_item') {
    const product = state.activeProduct;
    const coreId = product?.core_id || product?.id || null;
    const stats = product?.stats || {};
    const tbTitle = product?.title || ctx.title || '当前商品';
    const tbMeta = [product?.source_shop_name, product?.specific_model].filter(Boolean).join(' · ');

    return el(
      'section',
      { className: 'sp-card' },
      el(
        'div',
        { className: 'sp-card-title-row' },
        el('span', { className: 'sp-card-title' }, '当前淘宝/天猫商品'),
        el('span', { className: `sp-pill ${coreId ? 'ok' : 'warn'}` }, coreId ? '已入核心库' : '未入库'),
      ),
      el(
        'div',
        null,
        el('div', { className: 'sp-item-title', title: tbTitle }, tbTitle),
        tbMeta
          ? el('div', { className: 'sp-muted sp-ellipsis', title: tbMeta }, tbMeta)
          : null,
      ),
      coreId
        ? el(
            'div',
            { className: 'sp-muted' },
            `原始素材：主图 ${stats.main ?? 0} · SKU ${stats.sku ?? 0} · 详情 ${stats.detail ?? 0} · 视频 ${stats.video ?? 0}`,
          )
        : el(
            'div',
            { className: 'sp-muted' },
            hasFeature(state.auth, FEATURE_KEYS.PLATFORM_PUBLISH)
              ? '请在页面顶部悬浮采集条点击「开始采集」，入库后可手动整理三平台包。'
              : '请在页面顶部悬浮采集条点击「开始采集」入库。',
          ),
      coreId && hasFeature(state.auth, FEATURE_KEYS.PLATFORM_PUBLISH)
        ? el(
            'div',
            null,
            el('div', { className: 'sp-muted', style: { marginBottom: '6px' } }, '手动触发三平台资料包整理（绝不自动整理）：'),
            el(
              'div',
              { className: 'sp-pack-grid' },
              ...(['pdd', 'tb', 'jd']).map((plat) => {
                const packInfo = product?.packs?.[plat] || product?.platform_packs?.[plat];
                const verLabel = packInfo ? '已保存' : '未生成';
                const labelMap = { pdd: '整理 PDD 包', tb: '整理淘宝包', jd: '整理京东包' };
                const busy = state.compilingPlatform === plat;
                return el(
                  'button',
                  {
                    type: 'button',
                    className: 'sp-pack-btn',
                    disabled: Boolean(state.compilingPlatform),
                    onClick: () => void handleManualCompile(coreId, plat),
                  },
                  el(
                    'span',
                    { className: 'sp-pack-btn-top' },
                    el('span', { className: `sp-plat-dot ${plat}` }),
                    busy ? '整理中...' : labelMap[plat],
                  ),
                  el('span', { className: 'sp-pack-ver' }, verLabel),
                );
              }),
            ),
          )
        : null,
      state.actionNotice
        ? el(
            'div',
            {
              className: `sp-notice ${state.actionNotice.tone}`,
              role: state.actionNotice.tone === 'err' ? 'alert' : 'status',
            },
            state.actionNotice.text,
          )
        : null,
      coreId
        ? el(
            'div',
            { className: 'sp-ai-row' },
            el(
              'button',
              {
                type: 'button',
                className: 'sp-btn sp-btn-sm',
                onClick: () => openDashboard(`#product/${encodeURIComponent(coreId)}`),
              },
              '进入深度维护',
            ),
            hasFeature(state.auth, FEATURE_KEYS.AI_CHAT) && hasFeature(state.auth, FEATURE_KEYS.PLATFORM_PUBLISH)
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'sp-btn sp-btn-sm',
                    onClick: () => openDashboard(`#product/${encodeURIComponent(coreId)}/packs/pdd`),
                  },
                  svgIcon('sparkles', { size: 14 }),
                  'AI 规范预整理',
                )
              : null,
          )
        : null,
    );
  }

  // 素材空间或发布页上下文
  const platInfo = PLATFORM_URLS[ctx.platform] || { label: ctx.platform || '电商平台' };
  const pageKindLabel =
    ctx.kind === 'material_space'
      ? ctx.mediaScope === 'video'
        ? '视频空间（阶段 A）'
        : ctx.mediaScope === 'image'
          ? '图片空间（阶段 A）'
          : '图片/素材空间（阶段 A）'
      : '商品发布编辑页（阶段 B）';
  return el(
    'section',
    { className: 'sp-card' },
    el(
      'div',
      { className: 'sp-card-title-row' },
      el('span', { className: 'sp-card-title' }, `${platInfo.label} · ${pageKindLabel}`),
      el('span', { className: 'sp-pill ok' }, '已识别'),
    ),
    el('div', { className: 'sp-muted' }, platInfo.endpointNote || '所有提交动作须由您人工点击确认。'),
    el(
      'div',
      { className: 'sp-ai-row' },
      el(
        'button',
        {
          type: 'button',
          className: 'sp-btn sp-btn-sm',
          onClick: () => openDashboard('#publications'),
        },
        '查看发布台账',
      ),
      hasFeature(state.auth, FEATURE_KEYS.DATA_CAPTURE)
        ? el(
            'button',
            {
              type: 'button',
              className: 'sp-btn sp-btn-sm',
              onClick: () => openDashboard('#products'),
            },
            '选择其他资料包',
          )
        : null,
    ),
  );
}

function renderAiShortcutCard() {
  const canPublish = hasFeature(state.auth, FEATURE_KEYS.PLATFORM_PUBLISH);
  return el(
    'section',
    { className: 'sp-card' },
    el(
      'div',
      { className: 'sp-card-title-row' },
      el(
        'span',
        { className: 'sp-card-title', style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
        svgIcon('sparkles', { size: 14 }),
        canPublish ? 'AI 固定技能快捷入口' : 'AI 助手快捷入口',
      ),
      el('span', { className: 'sp-pill' }, canPublish ? '人工卡片确认' : '智能问答'),
    ),
    el(
      'div',
      { className: 'sp-muted' },
      canPublish
        ? '所有 AI 新增/替换/排除建议均受固定 Skill 规范校验，并在全屏工作台以显著对比卡片供您逐项勾选确认。'
        : '进入全屏工作台即可使用 AI 智能问答与模型能力配置。',
    ),
    el(
      'div',
      { className: 'sp-ai-row' },
      canPublish
        ? el(
            'button',
            {
              type: 'button',
              className: 'sp-btn sp-btn-sm',
              onClick: () => {
                const coreId = state.activeProduct?.core_id || state.products[0]?.core_id;
                openDashboard(coreId ? `#product/${encodeURIComponent(coreId)}/packs/pdd` : '#ai');
              },
            },
            '按规范预整理资料包',
          )
        : el(
            'button',
            {
              type: 'button',
              className: 'sp-btn sp-btn-sm',
              onClick: () => openDashboard('#chat'),
            },
            '打开 AI 助手',
          ),
      el(
        'button',
        {
          type: 'button',
          className: 'sp-btn sp-btn-sm',
          onClick: () => openDashboard('#ai'),
        },
        '模型与规范中心',
      ),
    ),
  );
}

function renderProductThumb(prod, { thumbLoader = defaultCoverThumbLoader } = {}) {
  const title = prod?.title || prod?.core_id || prod?.id || '商品主图';
  const coverSha256 = resolveProductCoverSha256(prod);
  const thumbBox = el('div', { className: 'sp-item-thumb' });

  const mountPlaceholder = (label = '无图') => {
    clearNode(thumbBox);
    thumbBox.append(el('span', { className: 'sp-item-thumb-placeholder' }, label));
  };

  const mountImage = (url) => {
    clearNode(thumbBox);
    const img = el('img', {
      className: 'sp-item-thumb-img',
      src: url,
      alt: title,
      loading: 'lazy',
      onError: () => mountPlaceholder('无图'),
    });
    thumbBox.append(img);
  };

  if (!coverSha256) {
    mountPlaceholder('无图');
    return thumbBox;
  }

  const cachedUrl = thumbLoader.getCached(coverSha256);
  if (cachedUrl) {
    mountImage(cachedUrl);
    return thumbBox;
  }

  mountPlaceholder('');
  void thumbLoader.load(coverSha256).then((url) => {
    if (url) {
      mountImage(url);
    } else {
      mountPlaceholder('无图');
    }
  });
  return thumbBox;
}

export function renderLibraryProductItem(
  prod,
  { onOpen = openDashboard, thumbLoader = defaultCoverThumbLoader, showPackBadges = true } = {},
) {
  const coreId = prod.core_id || prod.id;
  const pBadge = showPackBadges ? getPackBadgeStatus(prod, 'pdd') : null;
  const tBadge = showPackBadges ? getPackBadgeStatus(prod, 'tb') : null;
  const jBadge = showPackBadges ? getPackBadgeStatus(prod, 'jd') : null;
  const openItem = () => onOpen(`#product/${encodeURIComponent(coreId)}`);
  const itemTitle = prod.title || coreId;
  const itemMeta = `${prod.source_shop_name || '其他'}${prod.specific_model ? ` · ${prod.specific_model}` : ''}`;
  return el(
    'div',
    {
      className: 'sp-item',
      role: 'button',
      tabindex: 0,
      onClick: openItem,
      onKeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openItem();
        }
      },
    },
    renderProductThumb(prod, { thumbLoader }),
    el(
      'div',
      { className: 'sp-item-info' },
      el('div', { className: 'sp-item-title', title: itemTitle }, itemTitle),
      el('div', { className: 'sp-muted sp-ellipsis', title: itemMeta }, itemMeta),
    ),
    showPackBadges
      ? el(
          'div',
          { className: 'sp-ptj' },
          el('span', { className: `sp-ptj-badge ${pBadge.cls}`, title: pBadge.title }, 'P'),
          el('span', { className: `sp-ptj-badge ${tBadge.cls}`, title: tBadge.title }, 'T'),
          el('span', { className: `sp-ptj-badge ${jBadge.cls}`, title: jBadge.title }, 'J'),
        )
      : null,
  );
}

function renderLibrarySearchCard() {
  const searchInput = el('input', {
    type: 'search',
    className: 'sp-input',
    placeholder: '搜索标题 / 核心 ID / 来源 ID / 型号...',
    value: state.searchQuery,
    onInput: (e) => {
      state.searchQuery = e.target.value;
    },
    onKeydown: (e) => {
      if (e.key === 'Enter') {
        void handleSearchProducts();
      }
    },
  });

  return el(
    'section',
    { className: 'sp-card' },
    el(
      'div',
      { className: 'sp-card-title-row' },
      el('span', { className: 'sp-card-title' }, '快捷资料库检索'),
      el('span', { className: 'sp-muted sp-mono' }, `${state.products.length} 件`),
    ),
    el(
      'div',
      { className: 'sp-search-row' },
      searchInput,
      el(
        'button',
        {
          type: 'button',
          className: 'sp-btn sp-btn-sm',
          disabled: Boolean(state.searching),
          onClick: () => void handleSearchProducts(),
        },
        state.searching ? '搜索中…' : '搜索',
      ),
    ),
    state.products.length === 0
      ? el('div', { className: 'sp-muted' }, state.health ? '暂无匹配商品资料，请先在淘宝/天猫商品页采集入库。' : '连接本地服务后显示商品列表。')
      : el(
          'div',
          { className: 'sp-list' },
          ...state.products.map((prod) =>
            renderLibraryProductItem(prod, {
              showPackBadges: hasFeature(state.auth, FEATURE_KEYS.PLATFORM_PUBLISH),
            }),
          ),
        ),
  );
}

function renderFooter() {
  const activeBreaks = Object.values(state.riskBreaks || {}).filter((b) => b?.broken);
  const broken = activeBreaks.length > 0;

  if (broken) {
    const summaryShops = activeBreaks.map((b) => b.shopKey || '未知店铺').join(' / ');
    const first = activeBreaks[0];
    return el(
      'footer',
      { className: 'sp-footer is-broken' },
      el(
        'div',
        { style: { minWidth: '0', flex: '1 1 180px' } },
        el('strong', null, `风控暂停 (${activeBreaks.length} 店)`),
        el(
          'div',
          {
            className: 'sp-muted',
            title: activeBreaks.map((b) => `${b.shopKey}: ${b.reason}`).join('\n'),
            style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
          },
          activeBreaks.length > 1 ? summaryShops : `${first.shopKey}: 检测到平台安全验证`,
        ),
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'sp-btn sp-btn-danger sp-btn-sm',
          onClick: () => void handleResetRiskAll(),
        },
        '已完成验证，恢复运行',
      ),
    );
  }

  return el(
    'footer',
    { className: 'sp-footer' },
    el(
      'div',
      { className: 'sp-health' },
      el('span', { className: 'sp-dot ok' }),
      el(
        'span',
        { className: 'sp-muted' },
        state.activeJob
          ? `采集中 ${state.activeJob.percent ?? 0}% · ${state.activeJob.stage || ''}`
          : '风控状态正常',
      ),
    ),
    el('span', { className: 'sp-mono sp-muted' }, `v${getCurrentExtensionVersion()}`),
  );
}

async function checkExtensionUpdate({ force = false } = {}) {
  try {
    const res = await sendSw(MSG.EXTENSION_CHECK_UPDATE, { force });
    if (res?.ok && res.data) {
      state.updateInfo = res.data;
      state.updateError = '';
      render();
    }
  } catch {
    // 静默忽略检查更新失败，不打断日常使用
  }
}

async function downloadExtensionUpdate() {
  if (state.updateDownloading) return;
  state.updateDownloading = true;
  state.updateError = '';
  render();
  try {
    const res = await sendSw(MSG.EXTENSION_DOWNLOAD_UPDATE, {});
    if (!res?.ok || !res.data?.base64) {
      throw new Error(res?.error || '下载更新包失败');
    }
    triggerBase64FileDownload({
      base64: res.data.base64,
      filename: res.data.filename || state.updateInfo?.latest?.filename || 'shoppilot-extension.zip',
      contentType: res.data.contentType || 'application/zip',
    });
    state.updateDownloaded = true;
  } catch (err) {
    state.updateError = err?.message || '下载更新包失败';
  } finally {
    state.updateDownloading = false;
    render();
  }
}

function renderUpdateBanner() {
  const info = state.updateInfo;
  if (!info || !info.hasUpdate || !info.latest?.version) return null;
  if (!info.forceUpdate && state.updateDismissedVersion === info.latest.version) return null;

  const sizeText = formatReleaseSize(info.latest.size_bytes);
  return el(
    'section',
    { className: `sp-card sp-update-banner ${info.forceUpdate ? 'is-force' : ''}` },
    el(
      'div',
      { className: 'sp-update-head' },
      el('div', { className: 'sp-update-title' }, `发现插件新版本 v${info.latest.version}`),
      el(
        'span',
        { className: 'sp-mono sp-update-ver' },
        `当前 v${info.localVersion || getCurrentExtensionVersion()}${sizeText ? ` · ${sizeText}` : ''}`,
      ),
    ),
    info.latest.changelog
      ? el('div', { className: 'sp-update-changelog' }, info.latest.changelog)
      : null,
    state.updateError
      ? el('div', { className: 'sp-update-err' }, state.updateError)
      : null,
    state.updateDownloaded
      ? el(
          'div',
          { className: 'sp-update-steps' },
          '已开始下载更新包：1. 解压并覆盖原插件目录；2. 点击下方「打开扩展页」点刷新即可生效（登录态自动保留）。',
        )
      : null,
    el(
      'div',
      { className: 'sp-update-actions' },
      el(
        'button',
        {
          type: 'button',
          className: 'sp-btn sp-btn-primary',
          disabled: state.updateDownloading,
          onClick: downloadExtensionUpdate,
        },
        state.updateDownloading ? '正在拉取更新包...' : state.updateDownloaded ? '重新下载更新包' : '一键下载更新包',
      ),
      state.updateDownloaded
        ? el(
            'button',
            {
              type: 'button',
              className: 'sp-btn',
              onClick: () => { void sendSw(MSG.EXTENSION_OPEN_EXTENSIONS_PAGE); },
            },
            '打开扩展页刷新',
          )
        : null,
      !info.forceUpdate
        ? el(
            'button',
            {
              type: 'button',
              className: 'sp-btn sp-btn-ghost',
              onClick: () => {
                state.updateDismissedVersion = info.latest.version;
                render();
              },
            },
            '稍后',
          )
        : null,
    ),
  );
}

function renderSidepanelAuthCard() {
  if (state.auth?.checking) {
    return el('section', { className: 'sp-card' }, el('div', { className: 'sp-muted' }, '正在检查登录状态...'));
  }
  if (state.auth?.authenticated && state.auth?.must_change_password) {
    return el(
      'section',
      { className: 'sp-card' },
      el(
        'div',
        { className: 'sp-card-title', style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
        svgIcon('lock', { size: 14 }),
        '请先修改初始密码',
      ),
      el(
        'div',
        { className: 'sp-muted', style: { margin: '6px 0 10px' } },
        `账号「${state.auth.user?.username || ''}」需在全屏工作台修改初始密码后才可启用侧边栏功能。`,
      ),
      el(
        'button',
        { type: 'button', className: 'sp-btn sp-btn-primary', onClick: () => openDashboard('') },
        '前往工作台修改密码',
      ),
    );
  }

  const ld = state.loginDraft;
  return el(
    'section',
    { className: 'sp-card' },
    el('div', { className: 'sp-card-title' }, '登录 ShopPilot 商翼工作台'),
    ld.error ? el('div', { className: 'sp-notice err', role: 'alert', style: { marginBottom: '8px' } }, ld.error) : null,
    el(
      'form',
      {
        style: { display: 'flex', flexDirection: 'column', gap: '8px' },
        onSubmit: async (e) => {
          e.preventDefault();
          if (ld.busy) return;
          if (!ld.username.trim() || !ld.password) {
            ld.error = '请输入用户名和密码';
            render();
            return;
          }
          ld.busy = true;
          ld.error = '';
          render();
          const res = await sendSw(MSG.AUTH_LOGIN, {
            username: ld.username.trim(),
            password: ld.password,
          });
          ld.busy = false;
          if (!res.ok) {
            ld.error = res.error || '登录失败';
            render();
            return;
          }
          ld.password = '';
          ld.showPassword = false;
          state.auth = { checking: false, ...res.data };
          await refreshAll();
        },
      },
      el(
        'div',
        { className: 'sp-field' },
        el('label', { className: 'sp-field-label', for: 'sp-login-username' }, '账号'),
        el('input', {
          id: 'sp-login-username',
          type: 'text',
          className: 'sp-input',
          autocomplete: 'username',
          placeholder: '用户名或邮箱账号',
          value: ld.username,
          onInput: (e) => { ld.username = e.target.value; },
        }),
      ),
      el(
        'div',
        { className: 'sp-field' },
        el('label', { className: 'sp-field-label', for: 'sp-login-password' }, '密码'),
        el(
          'div',
          { className: 'sp-pwd-wrap' },
          el('input', {
            id: 'sp-login-password',
            type: ld.showPassword ? 'text' : 'password',
            className: 'sp-input',
            autocomplete: 'current-password',
            placeholder: '登录密码',
            value: ld.password,
            onInput: (e) => { ld.password = e.target.value; },
          }),
          el(
            'button',
            {
              type: 'button',
              className: 'sp-pwd-toggle',
              'aria-label': ld.showPassword ? '隐藏密码' : '显示密码',
              'aria-pressed': ld.showPassword ? 'true' : 'false',
              onClick: () => {
                ld.showPassword = !ld.showPassword;
                render();
              },
            },
            ld.showPassword ? '隐藏' : '显示',
          ),
        ),
      ),
      el(
        'button',
        { type: 'submit', className: 'sp-btn sp-btn-primary', disabled: ld.busy },
        ld.busy ? '登录中...' : '登录',
      ),
    ),
    el(
      'div',
      { className: 'sp-ai-row', style: { marginTop: '8px' } },
      el(
        'button',
        { type: 'button', className: 'sp-btn sp-btn-sm', onClick: () => openDashboard('') },
        '使用邀请码注册新账号',
      ),
    ),
  );
}

function render() {
  if (!rootEl) return;
  const authedReady = Boolean(state.auth?.authenticated && !state.auth?.must_change_password);
  const canCapture = authedReady && hasFeature(state.auth, FEATURE_KEYS.DATA_CAPTURE);
  const canPublish = authedReady && hasFeature(state.auth, FEATURE_KEYS.PLATFORM_PUBLISH);
  const canAi = authedReady && hasFeature(state.auth, FEATURE_KEYS.AI_CHAT);
  const canAnalytics = authedReady && hasFeature(state.auth, FEATURE_KEYS.DATA_ANALYTICS);

  const ctxKind = state.tabContext?.kind;
  const activeCardAllowed =
    (ctxKind === 'social_video' && canCapture) ||
    (ctxKind === 'tb_item' && canCapture) ||
    ((ctxKind === 'material_space' || ctxKind === 'publish_page') && canPublish) ||
    ctxKind === 'promo_page' ||
    ctxKind === 'datasource_page' ||
    (!ctxKind || ctxKind === 'other');

  const onDatasourcePage =
    ctxKind === 'promo_page' || ctxKind === 'datasource_page';

  const spTabs = [];
  if (authedReady) {
    spTabs.push({ key: 'active', label: '当前页' });
    if (canAnalytics) spTabs.push({ key: 'datasource', label: '数据采集' });
    if (canCapture) spTabs.push({ key: 'library', label: '商品库' });
  }
  const defaultTab = onDatasourcePage && canAnalytics ? 'datasource' : 'active';
  if (!state.activePanelTab || !spTabs.some((t) => t.key === state.activePanelTab)) {
    state.activePanelTab = defaultTab;
  }
  const currentTab = state.activePanelTab;

  const tabsNav =
    authedReady && spTabs.length > 1
      ? el(
          'nav',
          { className: 'sp-tabs', 'aria-label': '侧边栏功能切换' },
          ...spTabs.map((t) =>
            el(
              'button',
              {
                type: 'button',
                className: `sp-tab-btn ${currentTab === t.key ? 'is-active' : ''}`,
                dataset: { spTab: t.key },
                onClick: () => {
                  state.activePanelTab = t.key;
                  render();
                },
              },
              t.label,
            ),
          ),
        )
      : null;

  replaceChildrenStable(
    rootEl,
    renderHeader(tabsNav),
    el(
      'main',
      { className: 'sp-main' },
      !state.health ? renderDisconnectedGuide() : null,
      !authedReady ? renderSidepanelAuthCard() : null,
      authedReady ? renderUpdateBanner() : null,
      authedReady && currentTab === 'active' && activeCardAllowed ? renderActiveTabCard() : null,
      authedReady && currentTab === 'active' && canAi ? renderAiShortcutCard() : null,
      authedReady && currentTab === 'datasource' && canAnalytics ? renderDatasourceHub() : null,
      authedReady && currentTab === 'library' && canCapture ? renderLibrarySearchCard() : null,
    ),
    renderFooter(),
  );
}

if (rootEl && typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', () => {
      defaultCoverThumbLoader.revokeAll();
    });
  }

  function sidepanelAuthFingerprint(auth) {
    return JSON.stringify({
      a: Boolean(auth?.authenticated),
      u: auth?.user?.user_id || '',
      t: auth?.user?.tenant_id || '',
      r: auth?.user?.role || '',
      m: Boolean(auth?.must_change_password),
      f: auth?.features || {},
    });
  }

  function resetTenantSidepanelState() {
    state.products = [];
    state.allProducts = [];
    state.activeProduct = null;
    state.actionNotice = null;
    state.activeJob = null;
    state.socialVideo = createSocialVideoState();
    state.datasourceHub = createDatasourceHubState();
    defaultCoverThumbLoader.revokeAll();
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === MSG.AUTH_STATE_CHANGED) {
      const nextAuth = { checking: false, ...(msg.auth || { authenticated: false, features: {} }) };
      const prevFp = sidepanelAuthFingerprint(state.auth);
      const nextFp = sidepanelAuthFingerprint(nextAuth);
      // 状态未变化时绝不触发 refreshAll()，彻底消除 AUTH_REFRESH_ME <-> AUTH_STATE_CHANGED 循环
      if (prevFp === nextFp) return;
      const prevUid = state.auth?.user?.user_id || '';
      const nextUid = nextAuth?.user?.user_id || '';
      if (!nextAuth.authenticated || (prevUid && nextUid && prevUid !== nextUid)) {
        resetTenantSidepanelState();
      }
      state.auth = nextAuth;
      if (nextAuth.authenticated && !nextAuth.must_change_password) {
        void refreshAll();
      } else {
        render();
      }
    } else if (msg?.type === MSG.RISK_STATE_CHANGED) {
      state.riskBreaks = msg.breaks || {};
      render();
    } else if (msg?.type === MSG.BRIDGE_SETTINGS_CHANGED) {
      void refreshAll();
    } else if (msg?.type === MSG.DATASOURCE_DATA_UPDATED) {
      if (state.auth?.authenticated && !state.auth?.must_change_password && hasFeature(state.auth, FEATURE_KEYS.DATA_ANALYTICS)) {
        void loadDatasourceHub().then(render);
      }
    } else if (msg?.type === MSG.COLLECT_JOB_PROGRESS) {
      const st = String(msg.status || '').toUpperCase();
      if (['COMPLETE', 'DONE', 'PARTIAL', 'SKIPPED', 'BLOCKED', 'FAILED', 'CANCELLED'].includes(st)) {
        state.activeJob = null;
        void refreshAll();
      } else {
        state.activeJob = {
          percent: msg.percent ?? 0,
          stage: msg.stage || '下载中',
        };
        render();
      }
    }
  });

  let tabRefreshTimer = null;
  const scheduleTabRefresh = () => {
    if (state.socialVideo.importing) return;
    if (tabRefreshTimer) clearTimeout(tabRefreshTimer);
    tabRefreshTimer = setTimeout(() => {
      tabRefreshTimer = null;
      if (!state.socialVideo.importing) {
        void refreshAll({ fromTabEvent: true });
      }
    }, 250);
  };

  if (chrome.tabs?.onActivated) {
    chrome.tabs.onActivated.addListener(() => {
      scheduleTabRefresh();
    });
  }

  if (chrome.tabs?.onUpdated) {
    chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
      if (!tab?.active) return;
      if (changeInfo?.url || changeInfo?.status === 'complete') {
        scheduleTabRefresh();
      }
    });
  }

  void refreshAll();
}
