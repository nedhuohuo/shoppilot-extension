/**
 * Chrome MV3 Background Service Worker（唯一可信本地服务代理）
 *
 * 职责与安全红线：
 * 1. 仅从 chrome.storage.local 读取 bridgeUrl 与 bridgeToken (X-Ext-Token)，绝不泄露给 Content Script；
 * 2. 代理所有 /api/ext/v1/* 请求、SSE 进度广播与素材文件拉取（base64）；
 * 3. 检查淘宝/天猫登录态时仅检查 Cookie 名称（unb/sgcookie/_l_g_/cookie2），严禁读取或回传 Cookie 值；
 * 4. 维护全局按店铺维度的风控熔断状态，任何页面命中风控时广播全扩展暂停。
 */

import {
  API_BASE_URL,
  API_ENDPOINTS,
  CHAT_STREAM_PORT,
  DEFAULT_BRIDGE_URL,
  MSG,
} from '../shared/protocol.js';
import {
  createBridgeClient,
  normalizeBridgeUrl,
} from './bridge_client.js';
import {
  detectPlatform,
  extractMediaIdFromUrl,
} from '../shared/redparse/url.js';
import { parseExtractedPage } from '../shared/redparse/parse.js';
import { extractXhsPageData } from '../shared/redparse/extract/xhs_extractor.js';
import { extractDouyinPageData } from '../shared/redparse/extract/douyin_extractor.js';
import { createPromoMessageHandlers } from './promo_handlers.js';
import { createFinanceMessageHandlers } from './finance_handlers.js';
import { createAnalyticsMessageHandlers } from './analytics_handlers.js';
import { createAuthMessageHandlers } from './auth_handlers.js';
import { createUpdateMessageHandlers } from './update_handlers.js';
import { matchPromoPlatform } from '../shared/promo/page_specs.js';
import { matchesShopIdentity, shopStorageKey } from '../content/promo/shop_context.js';
import { isFinanceDatasourcePageUrl, matchDatasourceByUrl } from '../shared/datasources/registry.js';

const STORAGE_KEYS = Object.freeze({
  BRIDGE_URL: 'bridgeUrl',
  BRIDGE_TOKEN: 'bridgeToken',
  AUTH_SESSION_TOKEN: 'authSessionToken',
  AUTH_PROFILE: 'authProfile',
  RISK_BREAKS: 'riskBreaks',
});

const TB_LOGIN_COOKIE_NAMES = new Set(['unb', 'sgcookie', '_l_g_', 'cookie2']);
const TERMINAL_JOB_STATUSES = new Set([
  'COMPLETE',
  'DONE',
  'PARTIAL',
  'SKIPPED',
  'BLOCKED',
  'FAILED',
  'CANCELLED',
]);

const activeJobStreams = new Map(); // jobId -> { controller, tabId }

async function getStoredBridgeConfig() {
  const data = await chrome.storage.local.get([
    STORAGE_KEYS.AUTH_SESSION_TOKEN,
  ]);
  return {
    bridgeUrl: normalizeBridgeUrl(API_BASE_URL),
    bridgeToken: '',
    sessionToken: String(data[STORAGE_KEYS.AUTH_SESSION_TOKEN] || '').trim(),
  };
}

async function getStoredAuthSession() {
  const data = await chrome.storage.local.get([
    STORAGE_KEYS.AUTH_SESSION_TOKEN,
    STORAGE_KEYS.AUTH_PROFILE,
  ]);
  return {
    bridgeUrl: normalizeBridgeUrl(API_BASE_URL),
    sessionToken: String(data[STORAGE_KEYS.AUTH_SESSION_TOKEN] || '').trim(),
    profile: data[STORAGE_KEYS.AUTH_PROFILE] || null,
  };
}

async function saveStoredAuthSession({ sessionToken, profile }) {
  const update = {
    [STORAGE_KEYS.AUTH_SESSION_TOKEN]: String(sessionToken || '').trim(),
    [STORAGE_KEYS.AUTH_PROFILE]: profile || null,
  };
  await chrome.storage.local.set(update);
  await chrome.storage.local.remove([STORAGE_KEYS.BRIDGE_TOKEN, STORAGE_KEYS.BRIDGE_URL]);
}

async function clearStoredAuthSession() {
  await chrome.storage.local.remove([
    STORAGE_KEYS.AUTH_SESSION_TOKEN,
    STORAGE_KEYS.AUTH_PROFILE,
    STORAGE_KEYS.BRIDGE_TOKEN,
    STORAGE_KEYS.BRIDGE_URL,
  ]);
}

function isFirstPartyExtensionSender(sender) {
  if (!sender) return false;
  const extPrefix = chrome.runtime.getURL('');
  const senderUrl = String(sender.url || '');
  return senderUrl.startsWith(extPrefix) && !sender.tab?.url?.startsWith('http');
}

function maskToken(token) {
  const s = String(token || '');
  if (!s) return '';
  if (s.length <= 6) return '******';
  return `${s.slice(0, 3)}***${s.slice(-3)}`;
}

const rawBridge = createBridgeClient({
  getConfig: getStoredBridgeConfig,
});

function unwrapEnvelope(payload) {
  if (payload && typeof payload === 'object' && payload.ok === true && 'data' in payload) {
    return payload.data;
  }
  return payload;
}

let authRuntime = null;

async function withAuthIntercept(path, fn) {
  try {
    return await fn();
  } catch (err) {
    if (authRuntime?.handleBridgeError) {
      await authRuntime.handleBridgeError(err, path);
    }
    throw err;
  }
}

const bridge = {
  async requestJson(path, options) {
    return withAuthIntercept(path, async () => unwrapEnvelope(await rawBridge.requestJson(path, options)));
  },
  requestBinaryBase64: (path, options) =>
    withAuthIntercept(path, () => rawBridge.requestBinaryBase64(path, options)),
  async uploadMultipart(path, options) {
    return withAuthIntercept(path, async () => unwrapEnvelope(await rawBridge.uploadMultipart(path, options)));
  },
  subscribeSse: (path, options) => rawBridge.subscribeSse(path, options),
};

async function mountSourceBarIfNeeded(tabId, url) {
  // 千牛 / 拼多多后台 SPA 菜单切换仅改变 pushState URL，不会重新触发 manifest content_scripts；
  // source_bar.js 内置 __PDD_EXT_SOURCE_BAR_MOUNTED__ 幂等守卫，重复注入安全无副作用
  if (typeof tabId !== 'number' || !isFinanceDatasourcePageUrl(url)) return;
  if (!chrome.scripting?.executeScript) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/datasource/source_bar.js'],
    });
  } catch {
    // 页面跳转中或无权限时忽略
  }
}

async function openOrFocusDatasourceTab(url, ds) {
  try {
    const tabs = await chrome.tabs.query({});
    const entryBase = String(url || '').split('?')[0];
    const hit = tabs.find((t) => {
      const tu = String(t?.url || '');
      if (!tu) return false;
      if (ds?.id && matchDatasourceByUrl(tu)?.id === ds.id) return true;
      return Boolean(entryBase && tu.startsWith(entryBase));
    });
    if (hit && typeof hit.id === 'number') {
      await chrome.tabs.update(hit.id, { active: true });
      if (typeof hit.windowId === 'number' && chrome.windows?.update) {
        await chrome.windows.update(hit.windowId, { focused: true }).catch(() => {});
      }
      if (ds?.importer === 'finance') {
        void mountSourceBarIfNeeded(hit.id, hit.url);
      }
      return hit;
    }
  } catch {
    // fallback to creating a new tab
  }
  return chrome.tabs.create({ url, active: true });
}

async function notifyDatasourceDataUpdated(info = {}) {
  await broadcastRuntimeAndTabs({
    type: MSG.DATASOURCE_DATA_UPDATED,
    ...info,
    ts: Date.now(),
  });
}

async function saveDatasourceTargetHint(hint) {
  try {
    await chrome.storage.local.set({ datasourceTargetHint: hint });
  } catch {
    // ignore
  }
  await broadcastRuntimeAndTabs({
    type: MSG.DATASOURCE_TARGET_HINT_UPDATED,
    hint,
  });
}

// 推广数据采集与经营利润分析消息处理器（独立模块，SW 仅做分发）
const promoHandlers = createPromoMessageHandlers({
  bridge,
  onDataUpdated: notifyDatasourceDataUpdated,
});
/** 仅当本地锁定项或补采提示指向已合并的 sourceShop 时才原子迁移，绝不误切同平台其他店铺。 */
async function syncMergedShopStorage({ platform, sourceShop, targetShop } = {}) {
  if (!platform || !sourceShop || !chrome.storage?.local) return;
  const ovKey = shopStorageKey(platform);
  try {
    const stored = await chrome.storage.local.get([ovKey, 'datasourceTargetHint']);
    const updates = {};
    const prevOverride = stored?.[ovKey];
    if (
      prevOverride &&
      matchesShopIdentity(prevOverride, sourceShop) &&
      (targetShop?.shop_name || targetShop?.shop_id)
    ) {
      updates[ovKey] = {
        shop_name: targetShop.shop_name || '',
        shop_id: targetShop.shop_id || '',
      };
    }
    const prevHint = stored?.datasourceTargetHint;
    if (
      prevHint &&
      (!prevHint.platform || prevHint.platform === platform) &&
      matchesShopIdentity(prevHint, sourceShop, { currentShopKey: prevHint.shop_key })
    ) {
      updates.datasourceTargetHint = null;
    }
    if (Object.keys(updates).length > 0) {
      await chrome.storage.local.set(updates);
    }
  } catch {
    // ignore storage errors
  }
}

const financeHandlers = createFinanceMessageHandlers({
  bridge,
  openTab: openOrFocusDatasourceTab,
  onDataUpdated: notifyDatasourceDataUpdated,
  onShopMerged: syncMergedShopStorage,
  saveTargetHint: saveDatasourceTargetHint,
});
const analyticsHandlers = createAnalyticsMessageHandlers({ bridge });
const updateRuntime = createUpdateMessageHandlers({
  bridge,
  isFirstPartyExtensionSender,
});
authRuntime = createAuthMessageHandlers({
  bridge,
  rawBridge,
  getStoredSession: getStoredAuthSession,
  saveSession: saveStoredAuthSession,
  clearSession: clearStoredAuthSession,
  isFirstPartyExtensionSender,
  broadcastAuthState: async (auth, reason = '') => {
    await broadcastRuntimeAndTabs({
      type: MSG.AUTH_STATE_CHANGED,
      auth,
      reason,
    });
  },
});

async function getRiskState() {
  const data = await chrome.storage.local.get(STORAGE_KEYS.RISK_BREAKS);
  const breaks = data[STORAGE_KEYS.RISK_BREAKS];
  return breaks && typeof breaks === 'object' ? breaks : {};
}

async function saveRiskState(breaks) {
  await chrome.storage.local.set({ [STORAGE_KEYS.RISK_BREAKS]: breaks });
  await broadcastRuntimeAndTabs({
    type: MSG.RISK_STATE_CHANGED,
    breaks,
  });
}

async function broadcastRuntimeAndTabs(message, preferredTabId = null) {
  try {
    await chrome.runtime.sendMessage(message);
  } catch {
    // 侧边栏或工作台未打开时忽略
  }

  if (typeof preferredTabId === 'number') {
    try {
      await chrome.tabs.sendMessage(preferredTabId, message);
    } catch {
      // ignore closed/unreachable tab
    }
    return;
  }

  try {
    const tabs = await chrome.tabs.query({});
    await Promise.allSettled(
      tabs
        .filter((t) => typeof t.id === 'number' && /^https?:\/\//i.test(t.url || ''))
        .map((t) => chrome.tabs.sendMessage(t.id, message)),
    );
  } catch {
    // ignore
  }
}

async function checkTbLoginCookies() {
  const [tbCookies, tmallCookies] = await Promise.all([
    chrome.cookies.getAll({ domain: 'taobao.com' }).catch(() => []),
    chrome.cookies.getAll({ domain: 'tmall.com' }).catch(() => []),
  ]);
  const matched = new Set();
  for (const cookie of [...tbCookies, ...tmallCookies]) {
    // 安全红线：仅读取 cookie.name，绝不读取或透传 cookie.value
    if (cookie?.name && TB_LOGIN_COOKIE_NAMES.has(cookie.name)) {
      matched.add(cookie.name);
    }
  }
  return {
    logged: matched.size > 0,
    matchedNames: [...matched],
  };
}

async function probeTbMainWorldInTab(tabId) {
  if (typeof tabId !== 'number') {
    throw new Error('缺少目标标签页 ID，无法读取页面上下文');
  }
  if (!chrome.scripting?.executeScript) {
    throw new Error('chrome.scripting API 不可用');
  }
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: () => {
      const riskSelectors = [
        '#nc_1_wrapper',
        '.nc-container',
        '#nocaptcha',
        '.nc_wrapper',
        '.nc_scale',
        '#baxia-dialog-content',
        '.baxia-dialog',
        '#J_Punish',
        'iframe[src*="punish"]',
        'iframe[src*="captcha"]',
        'iframe[src*="_____tmd_____"]',
      ];
      const isSelectorVisible = (selector) => {
        try {
          const nodes = document.querySelectorAll(selector);
          for (const node of nodes) {
            const rect = node.getBoundingClientRect?.();
            if (rect && rect.width > 0 && rect.height > 0) return true;
          }
          return false;
        } catch {
          return false;
        }
      };

      const ctx = window.__ICE_APP_CONTEXT__;
      const contextReady =
        typeof ctx === 'object' &&
        ctx !== null &&
        Boolean(ctx?.loaderData?.home?.data?.res);

      let contextJson = null;
      if (contextReady) {
        try {
          contextJson = JSON.stringify(ctx);
        } catch {
          contextJson = null;
        }
      }

      const videoSet = new Set();
      try {
        document.querySelectorAll('video').forEach((video) => {
          if (video.src) videoSet.add(video.src);
          video.querySelectorAll('source').forEach((source) => {
            if (source.src) videoSet.add(source.src);
          });
        });
      } catch {
        // ignore
      }

      const descPayload =
        typeof window.__PDD_EXT_DESC_CAPTURE__ === 'string' && window.__PDD_EXT_DESC_CAPTURE__.trim()
          ? window.__PDD_EXT_DESC_CAPTURE__
          : null;

      return {
        risk: {
          url: String(window.location?.href || ''),
          title: String(document.title || ''),
          context_ready: contextReady,
          body_text: String(document.body?.innerText || '').slice(0, 4000),
          hit_selectors: riskSelectors.filter(isSelectorVisible),
        },
        contextJson,
        videoUrls: [...videoSet],
        descPayload,
        capturedAt: new Date().toISOString(),
      };
    },
  });
  const snapshot = results?.[0]?.result;
  if (!snapshot || typeof snapshot !== 'object') {
    throw new Error('MAIN 世界探针未返回页面快照');
  }
  return snapshot;
}

// ---- 详情图：后台打开 pcADescUrl 详情 H5 页，由 desc_capture_main.js 被动捕获页面自身的 getdesc 响应 ----
const TB_DESC_CAPTURE_HOST = 'market.m.taobao.com';
const TB_DESC_CAPTURE_PATH = '/app/detail-project/desc/';
const TB_DESC_URL_RISK = [
  [/login\.(?:taobao|tmall)\.com|\/member\/login|passport\.(?:taobao|tmall)\.com/i, '详情页被跳转到登录页（登录态失效）'],
  [/sec\.(?:taobao|tmall)\.com|[?&]x5sec=|\/(?:punish|_____tmd_____)/i, '详情页被跳转到风控处罚/拦截页'],
];
let descCaptureChain = Promise.resolve();

function validateDescCaptureUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    throw new Error('详情地址无效');
  }
  if (u.protocol !== 'https:' || u.hostname !== TB_DESC_CAPTURE_HOST || !u.pathname.startsWith(TB_DESC_CAPTURE_PATH)) {
    throw new Error(`详情地址格式暂未适配（${u.hostname}${u.pathname}）`);
  }
  return u.toString();
}

function swSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function captureTbDescInBackgroundTab(rawUrl, sender, { timeoutMs = 20000, pollMs = 600 } = {}) {
  const url = validateDescCaptureUrl(rawUrl);
  const run = async () => {
    const createProps = { url, active: false };
    if (typeof sender?.tab?.windowId === 'number') createProps.windowId = sender.tab.windowId;
    if (typeof sender?.tab?.index === 'number') createProps.index = sender.tab.index + 1;
    const tab = await chrome.tabs.create(createProps);
    try {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await swSleep(pollMs);
        let snap = null;
        try {
          const results = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            world: 'MAIN',
            func: () => ({
              href: String(window.location?.href || ''),
              capture: window.__PDD_EXT_DESC_CAPTURE__ || null,
            }),
          });
          snap = results?.[0]?.result || null;
        } catch {
          continue; // 页面仍在加载或跳转中，下一轮再读
        }
        if (!snap) continue;
        for (const [pattern, reason] of TB_DESC_URL_RISK) {
          if (pattern.test(snap.href)) {
            return { ok: false, payload: null, riskReason: `${reason}（${snap.href}）` };
          }
        }
        if (typeof snap.capture === 'string' && snap.capture) {
          return { ok: true, payload: snap.capture, riskReason: null };
        }
      }
      return { ok: false, payload: null, riskReason: null, error: '详情页加载超时，未捕获到 getdesc 响应' };
    } finally {
      try {
        await chrome.tabs.remove(tab.id);
      } catch {
        // 用户已手动关闭
      }
    }
  };
  // 同一时间只开一个详情页（L2 单通道串行）
  const task = descCaptureChain.then(run, run);
  descCaptureChain = task.catch(() => {});
  return task;
}

export function classifyTabContext(tab) {
  const urlStr = String(tab?.url || '');
  const base = {
    tabId: tab?.id ?? null,
    url: urlStr,
    title: tab?.title || '',
    kind: 'other',
    platform: null,
    itemId: null,
  };
  if (!urlStr) return base;

  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();

    if (
      (host === 'detail.tmall.com' || host === 'item.taobao.com') &&
      path.includes('/item.htm')
    ) {
      const id = u.searchParams.get('id') || '';
      return {
        ...base,
        kind: 'tb_item',
        platform: 'tb',
        itemId: /^[0-9]{6,20}$/.test(id) ? id : null,
      };
    }

    if (host === 'mms.pinduoduo.com') {
      if (path.startsWith('/material')) return { ...base, kind: 'material_space', platform: 'pdd' };
      if (path.startsWith('/goods/goods_add') || path.startsWith('/goods/category')) {
        return { ...base, kind: 'publish_page', platform: 'pdd' };
      }
    }
    if (
      host === 'sucai.wangpu.taobao.com' ||
      (host === 'qn.taobao.com' &&
        (path.startsWith('/home.htm/material') || path.startsWith('/home.htm/sucai-video')))
    ) {
      const mediaScope =
        host === 'qn.taobao.com' && path.startsWith('/home.htm/sucai-video') ? 'video' : 'image';
      return { ...base, kind: 'material_space', platform: 'tb', mediaScope };
    }
    if (host === 'item.upload.taobao.com' && path.includes('publish')) {
      return { ...base, kind: 'publish_page', platform: 'tb' };
    }
    if (host === 'wares-jdm.jd.com') {
      if (path.includes('material')) return { ...base, kind: 'material_space', platform: 'jd' };
      if (path.includes('poppublish')) return { ...base, kind: 'publish_page', platform: 'jd' };
    }

    const promoPlatform = matchPromoPlatform(urlStr);
    if (promoPlatform) {
      return { ...base, kind: 'promo_page', platform: promoPlatform };
    }

    const datasource = matchDatasourceByUrl(urlStr);
    if (datasource && datasource.importer === 'finance') {
      return {
        ...base,
        kind: 'datasource_page',
        platform: datasource.platform,
        sourceId: datasource.id,
      };
    }

    const socialPlatform = detectPlatform(urlStr);
    if (socialPlatform) {
      return {
        ...base,
        kind: 'social_video',
        platform: socialPlatform,
        mediaId: extractMediaIdFromUrl(urlStr),
      };
    }
  } catch {
    // invalid URL
  }
  return base;
}

/**
 * 在抖音标签页 MAIN world 中直接拉取视频并转为 base64 的兜底函数（完全自包含）。
 * 当本地 Python 服务直连 CDN 受 403 防盗链限制失败时启用。
 */
async function pageFetchVideoBase64(urls) {
  const MAX_BYTES = 180 * 1024 * 1024;
  const FETCH_TIMEOUT_MS = 25000;
  const list = Array.isArray(urls) ? urls : [];
  let lastError = '页面通道拉取视频失败';

  for (const url of list) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) continue;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const resp = await fetch(url, {
        credentials: 'same-origin',
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!resp.ok) {
        lastError = `HTTP ${resp.status}`;
        continue;
      }

      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      if (contentType.startsWith('text/html') || contentType.startsWith('application/json')) {
        lastError = `返回内容非视频流 (${contentType})`;
        continue;
      }

      const contentLength = Number(resp.headers.get('content-length') || 0);
      if (contentLength > MAX_BYTES) {
        lastError = '视频体积超过 180MB 页面通道限制';
        continue;
      }

      const blob = await resp.blob();
      if (!blob || blob.size === 0) {
        lastError = '视频内容为空';
        continue;
      }
      if (blob.size > MAX_BYTES) {
        lastError = '视频体积超过 180MB 页面通道限制';
        continue;
      }

      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('FileReader 读取视频失败'));
        reader.readAsDataURL(blob);
      });
      const commaIdx = dataUrl.indexOf(',');
      const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
      if (!base64) {
        lastError = '视频编码 base64 失败';
        continue;
      }

      return {
        ok: true,
        base64,
        contentType: blob.type || contentType || 'video/mp4',
        size: blob.size,
        usedUrl: url,
      };
    } catch (err) {
      clearTimeout(timer);
      lastError = err?.name === 'AbortError' ? '连接超时' : (err?.message || String(err));
    }
  }

  return { ok: false, error: lastError };
}

async function resolveTargetSocialTab(payload = {}) {
  if (Number.isInteger(payload.tabId)) {
    try {
      const tab = await chrome.tabs.get(payload.tabId);
      if (tab?.id && tab?.url) return tab;
    } catch {
      // fallback to active tab
    }
  }
  const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return activeTab || null;
}

async function inspectSocialVideoTab(payload = {}) {
  const tab = await resolveTargetSocialTab(payload);
  if (!tab?.id || !tab?.url) {
    return { ok: false, reason: 'UNSUPPORTED_PAGE' };
  }
  const platform = detectPlatform(tab.url);
  if (!platform) {
    return { ok: false, reason: 'UNSUPPORTED_PAGE' };
  }
  if (!chrome.scripting?.executeScript) {
    throw new Error('chrome.scripting API 不可用');
  }

  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: 'MAIN',
    func: platform === 'douyin' ? extractDouyinPageData : extractXhsPageData,
  });

  const raw = results?.[0]?.result;
  const parsed = parseExtractedPage(raw);
  return {
    tabId: tab.id,
    pageUrl: tab.url,
    parsed,
  };
}

async function importSocialVideo(payload = {}) {
  const platform = payload.platform === 'douyin' ? 'douyin' : 'xiaohongshu';
  const tabId = Number.isInteger(payload.tabId) ? payload.tabId : null;
  const cleanUrls = Array.isArray(payload.urls)
    ? payload.urls.filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim())).map((u) => u.trim())
    : [];
  if (!cleanUrls.length) {
    throw new Error('缺少有效的视频下载地址');
  }

  const filename = String(payload.filename || '').trim() || (platform === 'douyin' ? 'douyin_video.mp4' : 'xiaohongshu_video.mp4');
  const role = String(payload.role || 'backup').trim() || 'backup';
  const targetCoreId = String(payload.target_core_id || '').trim();
  const newProduct = payload.new_product && typeof payload.new_product === 'object' ? payload.new_product : null;
  const pageUrl = String(payload.page_url || '').trim();
  const noteId = String(payload.note_id || '').trim();
  const sourceTitle = String(payload.source_title || '').trim();
  const sourceAuthor = String(payload.source_author || '').trim();

  const requestBody = {
    platform,
    urls: cleanUrls,
    filename,
    role,
    ...(targetCoreId ? { target_core_id: targetCoreId } : {}),
    ...(newProduct ? { new_product: newProduct } : {}),
    ...(pageUrl ? { page_url: pageUrl } : {}),
    ...(noteId ? { note_id: noteId } : {}),
    ...(sourceTitle ? { source_title: sourceTitle } : {}),
    ...(sourceAuthor ? { source_author: sourceAuthor } : {}),
  };

  try {
    return await bridge.requestJson(API_ENDPOINTS.mediaImportVideo, {
      method: 'POST',
      body: requestBody,
    });
  } catch (primaryErr) {
    const canFallback =
      platform === 'douyin' &&
      Number.isInteger(tabId) &&
      chrome.scripting?.executeScript &&
      primaryErr?.code !== 'NETWORK_UNREACHABLE' &&
      primaryErr?.status !== 401;

    if (!canFallback) {
      throw primaryErr;
    }

    const execRes = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: pageFetchVideoBase64,
      args: [cleanUrls],
    });
    const fetched = execRes?.[0]?.result;
    if (!fetched?.ok || !fetched.base64) {
      throw new Error(
        `直连导入失败（${primaryErr?.message || primaryErr}），页面通道兜底亦失败（${fetched?.error || '未知错误'}）`,
      );
    }

    let coreId = targetCoreId;
    let createdProduct = false;
    if (!coreId) {
      const createBody = {
        title: String(newProduct?.title || sourceTitle || '抖音视频素材').trim(),
        ...(newProduct?.model_code ? { model_code: String(newProduct.model_code).trim() } : {}),
        ...(newProduct?.specific_model ? { specific_model: String(newProduct.specific_model).trim() } : {}),
        ...(newProduct?.brand_id ? { brand_id: String(newProduct.brand_id).trim() } : {}),
        ...(newProduct?.source_shop_name ? { source_shop_name: String(newProduct.source_shop_name).trim() } : {}),
      };
      const created = await bridge.requestJson(API_ENDPOINTS.products, {
        method: 'POST',
        body: createBody,
      });
      coreId = String(created?.core_id || created?.id || '').trim();
      if (!coreId) {
        throw new Error('新建产品文件夹失败：未返回 core_id');
      }
      createdProduct = true;
    }

    const sourceText = [
      '抖音',
      sourceAuthor ? `作者:${sourceAuthor}` : '',
      sourceTitle || '',
    ]
      .filter(Boolean)
      .join(' · ');

    const asset = await bridge.uploadMultipart(API_ENDPOINTS.productAssetUpload(coreId), {
      fileBase64: fetched.base64,
      filename,
      contentType: fetched.contentType || 'video/mp4',
      fields: {
        role,
        source_url: pageUrl || fetched.usedUrl || '',
        source_text: sourceText,
      },
    });

    return {
      core_id: coreId,
      created_product: createdProduct,
      asset,
      used_url: fetched.usedUrl,
      fallback: 'page',
    };
  }
}

function startJobSseStream(jobId, tabId) {
  if (!jobId) return;
  const existing = activeJobStreams.get(jobId);
  if (existing) {
    existing.controller.abort();
    activeJobStreams.delete(jobId);
  }

  const controller = new AbortController();
  activeJobStreams.set(jobId, { controller, tabId });

  const forward = async (payload) => {
    const msg = {
      type: MSG.COLLECT_JOB_PROGRESS,
      job_id: jobId,
      ...payload,
    };
    await broadcastRuntimeAndTabs(msg, tabId);
    const status = String(payload?.status || '').toUpperCase();
    if (TERMINAL_JOB_STATUSES.has(status)) {
      controller.abort();
      activeJobStreams.delete(jobId);
    }
  };

  bridge
    .subscribeSse(API_ENDPOINTS.jobEvents(jobId), {
      signal: controller.signal,
      onEvent: (evt) => {
        const dataObj =
          evt.data && typeof evt.data === 'object'
            ? evt.data
            : { message: String(evt.data || '') };
        void forward({ event: evt.event, ...dataObj });
      },
      onError: (err) => {
        activeJobStreams.delete(jobId);
        void broadcastRuntimeAndTabs(
          {
            type: MSG.COLLECT_JOB_PROGRESS,
            job_id: jobId,
            status: 'FAILED',
            error: err?.message || 'SSE 连接中断',
          },
          tabId,
        );
      },
      onClose: () => {
        activeJobStreams.delete(jobId);
      },
    })
    .catch(() => {
      activeJobStreams.delete(jobId);
    });
}

async function openDashboardTab(hash = '') {
  const baseUrl = chrome.runtime.getURL('dashboard/index.html');
  const cleanHash = hash ? (hash.startsWith('#') ? hash : `#${hash}`) : '';
  const targetUrl = `${baseUrl}${cleanHash}`;

  const existingTabs = await chrome.tabs.query({ url: `${baseUrl}*` });
  if (existingTabs.length > 0 && typeof existingTabs[0].id === 'number') {
    const updateProps = cleanHash ? { active: true, url: targetUrl } : { active: true };
    await chrome.tabs.update(existingTabs[0].id, updateProps);
    if (typeof existingTabs[0].windowId === 'number') {
      await chrome.windows.update(existingTabs[0].windowId, { focused: true }).catch(() => {});
    }
    return { tabId: existingTabs[0].id, url: cleanHash ? targetUrl : existingTabs[0].url || targetUrl };
  }
  const created = await chrome.tabs.create({ url: targetUrl, active: true });
  return { tabId: created.id, url: targetUrl };
}

async function handleMessage(message, sender) {
  const { type, payload: nestedPayload, ...rest } = message || {};
  const payload =
    nestedPayload && typeof nestedPayload === 'object' ? nestedPayload : rest;

  if (Object.prototype.hasOwnProperty.call(authRuntime.handlers, type)) {
    return authRuntime.handlers[type](payload, sender);
  }
  if (Object.prototype.hasOwnProperty.call(updateRuntime.handlers, type)) {
    return updateRuntime.handlers[type](payload, sender);
  }
  if (Object.prototype.hasOwnProperty.call(promoHandlers, type)) {
    return promoHandlers[type](payload, sender);
  }
  if (Object.prototype.hasOwnProperty.call(financeHandlers, type)) {
    return financeHandlers[type](payload, sender);
  }
  if (Object.prototype.hasOwnProperty.call(analyticsHandlers, type)) {
    return analyticsHandlers[type](payload, sender);
  }

  switch (type) {
    case MSG.GET_BRIDGE_SETTINGS: {
      return {
        bridgeUrl: normalizeBridgeUrl(API_BASE_URL),
        locked: true,
        hasToken: false,
        tokenMasked: '',
      };
    }

    case MSG.SAVE_BRIDGE_SETTINGS: {
      throw new Error('后端 API 地址已固定绑定，不支持手动修改');
    }

    case MSG.HEALTH_CHECK: {
      return bridge.requestJson(API_ENDPOINTS.health, { method: 'GET' });
    }

    case MSG.OPEN_DASHBOARD:
      return openDashboardTab(payload.hash || (payload.coreId ? `#product/${encodeURIComponent(payload.coreId)}` : ''));

    case MSG.OPEN_SIDE_PANEL: {
      const windowId = sender?.tab?.windowId ?? payload.windowId;
      const tabId = sender?.tab?.id ?? payload.tabId;
      if (chrome.sidePanel?.open) {
        if (typeof windowId === 'number') {
          await chrome.sidePanel.open({ windowId });
        } else if (typeof tabId === 'number') {
          await chrome.sidePanel.open({ tabId });
        }
        return { opened: true };
      }
      return { opened: false, reason: 'sidePanel API unavailable' };
    }

    case MSG.OPEN_URL_TAB: {
      const target = String(payload.url || '').trim();
      if (!/^https?:\/\//i.test(target)) {
        throw new Error('仅允许打开 http/https 页面链接');
      }
      const created = await chrome.tabs.create({ url: target, active: payload.active !== false });
      return { tabId: created.id, url: target };
    }

    case MSG.CHECK_TB_LOGIN_COOKIES:
      return checkTbLoginCookies();

    case MSG.PROBE_TB_MAIN_WORLD: {
      const tabId = sender?.tab?.id ?? payload.tabId;
      return probeTbMainWorldInTab(tabId);
    }

    case MSG.COLLECT_TB_DESC_CAPTURE:
      return captureTbDescInBackgroundTab(payload.desc_url || payload.descUrl, sender);

    case MSG.COLLECT_CHECK:
      return bridge.requestJson(API_ENDPOINTS.collectCheck, {
        method: 'GET',
        query: {
          platform: payload.platform || 'tb',
          item_id: payload.item_id || payload.itemId,
        },
      });

    case MSG.COLLECT_TB_START: {
      const result = await bridge.requestJson(API_ENDPOINTS.collectTbIngest, {
        method: 'POST',
        body: payload,
      });
      const jobId = result?.job_id || result?.jobId;
      if (jobId) {
        startJobSseStream(jobId, sender?.tab?.id ?? null);
      }
      return result;
    }

    case MSG.COLLECT_JOB_CANCEL: {
      const jobId = payload.job_id || payload.jobId;
      if (!jobId) throw new Error('缺少 job_id');
      const stream = activeJobStreams.get(jobId);
      if (stream) {
        stream.controller.abort();
        activeJobStreams.delete(jobId);
      }
      return bridge.requestJson(API_ENDPOINTS.jobCancel(jobId), { method: 'POST' });
    }

    case MSG.SHOPS_LIST:
      return bridge.requestJson(API_ENDPOINTS.shops, {
        method: 'GET',
      });

    case MSG.PUBLISH_SHOPS_LIST:
      return bridge.requestJson(API_ENDPOINTS.publishShops, {
        method: 'GET',
        query: payload.platform ? { platform: payload.platform } : undefined,
      });

    case MSG.PUBLISH_SHOP_CREATE:
      return bridge.requestJson(API_ENDPOINTS.publishShops, {
        method: 'POST',
        body: payload,
      });

    case MSG.PUBLISH_SHOP_UPDATE: {
      const shopId = payload.shop_id || payload.shopId;
      if (!shopId) throw new Error('缺少 shop_id');
      const { shop_id: _a, shopId: _b, ...body } = payload;
      return bridge.requestJson(API_ENDPOINTS.publishShopDetail(shopId), {
        method: 'PATCH',
        body,
      });
    }

    case MSG.PUBLISH_SHOPS_MERGE:
      return bridge.requestJson(API_ENDPOINTS.publishShopsMerge, {
        method: 'POST',
        body: payload,
      });

    case MSG.PUBLISH_SHOPS_CLAIM_LEGACY:
      return bridge.requestJson(API_ENDPOINTS.publishShopsClaimLegacy, {
        method: 'POST',
        body: payload,
      });

    case MSG.BRANDS_LIST:
      return bridge.requestJson(API_ENDPOINTS.brands, {
        method: 'GET',
        query: payload.include_archived ? { include_archived: '1' } : undefined,
      });

    case MSG.BRAND_CREATE:
      return bridge.requestJson(API_ENDPOINTS.brands, {
        method: 'POST',
        body: payload,
      });

    case MSG.BRAND_UPDATE: {
      const brandId = payload.brand_id || payload.brandId;
      if (!brandId) throw new Error('缺少 brand_id');
      const { brand_id: _a, brandId: _b, ...body } = payload;
      return bridge.requestJson(API_ENDPOINTS.brandDetail(brandId), {
        method: 'PATCH',
        body,
      });
    }

    case MSG.BRAND_DELETE: {
      const brandId = payload.brand_id || payload.brandId;
      if (!brandId) throw new Error('缺少 brand_id');
      return bridge.requestJson(API_ENDPOINTS.brandDetail(brandId), {
        method: 'DELETE',
      });
    }

    case MSG.PRODUCT_BRAND_SUGGEST:
      return bridge.requestJson(API_ENDPOINTS.productBrandSuggest, {
        method: 'POST',
        body: payload,
      });

    case MSG.PRODUCT_BRAND_BATCH:
      return bridge.requestJson(API_ENDPOINTS.productBrandBatch, {
        method: 'POST',
        body: payload,
      });

    case MSG.PRODUCT_BRAND_BATCH_UNDO: {
      const batchId = payload.batch_id || payload.batchId;
      if (!batchId) throw new Error('缺少 batch_id');
      return bridge.requestJson(API_ENDPOINTS.productBrandBatchUndo(batchId), {
        method: 'POST',
      });
    }

    case MSG.KB_PARTITIONS_LIST:
      return bridge.requestJson(API_ENDPOINTS.kbPartitions, { method: 'GET' });

    case MSG.KB_LIBRARY_INFO:
      return bridge.requestJson(API_ENDPOINTS.kbLibraryInfo, { method: 'GET' });

    case MSG.KB_SYNC:
      return bridge.requestJson(API_ENDPOINTS.kbSync, { method: 'POST' });

    case MSG.KB_DOCUMENTS_LIST:
      return bridge.requestJson(API_ENDPOINTS.kbDocuments, {
        method: 'GET',
        query: payload,
      });

    case MSG.KB_DOCUMENT_GET: {
      const docId = payload.doc_id || payload.docId;
      if (!docId) throw new Error('缺少 doc_id');
      return bridge.requestJson(API_ENDPOINTS.kbDocumentDetail(docId), { method: 'GET' });
    }

    case MSG.KB_DOCUMENT_CREATE:
      return bridge.requestJson(API_ENDPOINTS.kbDocuments, {
        method: 'POST',
        body: payload,
      });

    case MSG.KB_DOCUMENT_UPLOAD:
      return bridge.uploadMultipart(API_ENDPOINTS.kbDocumentUpload, {
        fileBase64: payload.fileBase64,
        filename: payload.filename,
        contentType: payload.contentType,
        fields: {
          partition_id: payload.partition_id || '',
          title: payload.title || '',
          category: payload.category || 'other',
          tags: Array.isArray(payload.tags) ? payload.tags.join(',') : (payload.tags || ''),
          linked_core_ids: Array.isArray(payload.linked_core_ids)
            ? payload.linked_core_ids.join(',')
            : (payload.linked_core_ids || ''),
          ai_access: payload.ai_access || 'allow',
          note: payload.note || '',
          ...(payload.doc_id ? { doc_id: payload.doc_id } : {}),
          ...(payload.relative_path ? { relative_path: payload.relative_path } : {}),
        },
      });

    case MSG.KB_DOCUMENT_UPDATE: {
      const docId = payload.doc_id || payload.docId;
      if (!docId) throw new Error('缺少 doc_id');
      const { doc_id: _a, docId: _b, ...body } = payload;
      return bridge.requestJson(API_ENDPOINTS.kbDocumentDetail(docId), {
        method: 'PATCH',
        body,
      });
    }

    case MSG.KB_DOCUMENT_TRASH: {
      const docId = payload.doc_id || payload.docId;
      if (!docId) throw new Error('缺少 doc_id');
      return bridge.requestJson(API_ENDPOINTS.kbDocumentTrash(docId), { method: 'POST' });
    }

    case MSG.KB_DOCUMENT_RESTORE: {
      const docId = payload.doc_id || payload.docId;
      if (!docId) throw new Error('缺少 doc_id');
      return bridge.requestJson(API_ENDPOINTS.kbDocumentRestore(docId), { method: 'POST' });
    }

    case MSG.KB_DOCUMENT_PURGE: {
      const docId = payload.doc_id || payload.docId;
      if (!docId) throw new Error('缺少 doc_id');
      return bridge.requestJson(API_ENDPOINTS.kbDocumentDetail(docId), { method: 'DELETE' });
    }

    case MSG.KB_DOCUMENT_MOVE: {
      const docId = payload.doc_id || payload.docId;
      if (!docId) throw new Error('缺少 doc_id');
      return bridge.requestJson(API_ENDPOINTS.kbDocumentMove(docId), {
        method: 'POST',
        body: { partition_id: payload.partition_id || payload.target_partition_id || '' },
      });
    }

    case MSG.KB_DOCUMENT_ROLLBACK: {
      const docId = payload.doc_id || payload.docId;
      if (!docId) throw new Error('缺少 doc_id');
      return bridge.requestJson(API_ENDPOINTS.kbDocumentRollback(docId), {
        method: 'POST',
        body: { rev: payload.rev, note: payload.note || '' },
      });
    }

    case MSG.KB_DOCUMENT_FILE_FETCH: {
      const docId = payload.doc_id || payload.docId;
      if (!docId) throw new Error('缺少 doc_id');
      return bridge.requestBinaryBase64(API_ENDPOINTS.kbDocumentFile(docId), {
        query: payload.rev ? { rev: String(payload.rev) } : undefined,
      });
    }

    case MSG.KB_DOCUMENT_TEXT_GET: {
      const docId = payload.doc_id || payload.docId;
      if (!docId) throw new Error('缺少 doc_id');
      return bridge.requestJson(API_ENDPOINTS.kbDocumentText(docId), {
        method: 'GET',
        query: payload.rev ? { rev: String(payload.rev) } : undefined,
      });
    }

    case MSG.KB_SEARCH:
      return bridge.requestJson(API_ENDPOINTS.kbSearch, {
        method: 'GET',
        query: payload,
      });

    case MSG.KB_ASK:
      return bridge.requestJson(API_ENDPOINTS.kbAsk, {
        method: 'POST',
        body: payload,
      });

    case MSG.PRODUCTS_LIST:
      return bridge.requestJson(API_ENDPOINTS.products, {
        method: 'GET',
        query: payload,
      });

    case MSG.PRODUCT_CREATE:
      return bridge.requestJson(API_ENDPOINTS.products, {
        method: 'POST',
        body: payload,
      });

    case MSG.PRODUCT_DETAIL: {
      const coreId = payload.core_id || payload.coreId;
      if (!coreId) throw new Error('缺少 core_id');
      return bridge.requestJson(API_ENDPOINTS.productDetail(coreId), { method: 'GET' });
    }

    case MSG.PRODUCT_DELETE: {
      const coreId = payload.core_id || payload.coreId;
      if (!coreId) throw new Error('缺少 core_id');
      return bridge.requestJson(API_ENDPOINTS.productDetail(coreId), {
        method: 'DELETE',
        query: payload.delete_files ? { delete_files: '1' } : undefined,
      });
    }

    case MSG.PRODUCT_MERGE: {
      const sourceCoreId = String(payload.source_core_id || payload.sourceCoreId || '').trim();
      const targetCoreId = String(payload.target_core_id || payload.targetCoreId || '').trim();
      if (!sourceCoreId || !targetCoreId) throw new Error('缺少 source_core_id 或 target_core_id');
      return bridge.requestJson(API_ENDPOINTS.productsMerge, {
        method: 'POST',
        body: {
          source_core_id: sourceCoreId,
          target_core_id: targetCoreId,
          asset_role_mode: payload.asset_role_mode || payload.assetRoleMode || 'all_to_backup',
        },
      });
    }

    case MSG.PRODUCT_CORE_PATCH: {
      const coreId = payload.core_id || payload.coreId;
      if (!coreId) throw new Error('缺少 core_id');
      const { core_id: _a, coreId: _b, ...body } = payload;
      return bridge.requestJson(API_ENDPOINTS.productCorePatch(coreId), {
        method: 'PATCH',
        body,
      });
    }

    case MSG.PRODUCT_ASSETS_PATCH: {
      const coreId = payload.core_id || payload.coreId;
      if (!coreId) throw new Error('缺少 core_id');
      const { core_id: _a, coreId: _b, ...body } = payload;
      return bridge.requestJson(API_ENDPOINTS.productAssetsPatch(coreId), {
        method: 'PATCH',
        body,
      });
    }

    case MSG.PRODUCT_ASSET_DELETE: {
      const coreId = payload.core_id || payload.coreId;
      if (!coreId) throw new Error('缺少 core_id');
      const deleteFile = Boolean(payload.delete_file ?? payload.deleteFiles);
      const assetIds = Array.isArray(payload.asset_ids)
        ? payload.asset_ids.filter(Boolean)
        : Array.isArray(payload.assetIds)
          ? payload.assetIds.filter(Boolean)
          : null;
      if (assetIds && assetIds.length > 0) {
        return bridge.requestJson(API_ENDPOINTS.productAssetsDelete(coreId), {
          method: 'DELETE',
          body: { asset_ids: assetIds, delete_file: deleteFile },
        });
      }
      const assetId = payload.asset_id || payload.assetId;
      if (!assetId) throw new Error('缺少 asset_id');
      return bridge.requestJson(API_ENDPOINTS.productAssetDelete(coreId, assetId), {
        method: 'DELETE',
        query: deleteFile ? { delete_file: '1' } : undefined,
      });
    }

    case MSG.PRODUCT_ASSET_BACKUP: {
      const coreId = payload.core_id || payload.coreId;
      const assetId = payload.asset_id || payload.assetId;
      if (!coreId || !assetId) throw new Error('缺少 core_id 或 asset_id');
      const body = {};
      if (payload.filename) body.filename = String(payload.filename);
      return bridge.requestJson(API_ENDPOINTS.productAssetBackup(coreId, assetId), {
        method: 'POST',
        body,
      });
    }

    case MSG.VIDEO_TEMPLATES_LIST:
      return bridge.requestJson(API_ENDPOINTS.videoTemplates, { method: 'GET' });

    case MSG.PRODUCT_ASSET_ADAPT_VIDEO: {
      const coreId = payload.core_id || payload.coreId;
      const assetId = payload.asset_id || payload.assetId;
      if (!coreId || !assetId) throw new Error('缺少 core_id 或 asset_id');
      return bridge.requestJson(API_ENDPOINTS.productAssetAdaptVideo(coreId, assetId), {
        method: 'POST',
        body: {
          targets: Array.isArray(payload.targets) ? payload.targets : [],
        },
        timeoutMs: 240_000,
      });
    }

    case MSG.PRODUCT_ASSET_UPLOAD: {
      const coreId = payload.core_id || payload.coreId;
      if (!coreId) throw new Error('缺少 core_id');
      return bridge.uploadMultipart(API_ENDPOINTS.productAssetUpload(coreId), {
        fileBase64: payload.fileBase64,
        filename: payload.filename,
        contentType: payload.contentType,
        fields: {
          role: payload.role || 'supplement',
          note: payload.note || '',
          ...(payload.sku_spec ? { sku_spec: payload.sku_spec } : {}),
        },
      });
    }

    case MSG.PACK_COMPILE: {
      const coreId = payload.core_id || payload.coreId;
      const platform = payload.platform;
      if (!coreId || !platform) throw new Error('缺少 core_id 或 platform');
      const { core_id: _a, coreId: _b, platform: _p, ...body } = payload;
      return bridge.requestJson(API_ENDPOINTS.packCompile(coreId, platform), {
        method: 'POST',
        body,
      });
    }

    case MSG.PACK_LATEST: {
      const coreId = payload.core_id || payload.coreId;
      const platform = payload.platform;
      if (!coreId || !platform) throw new Error('缺少 core_id 或 platform');
      const shopId = String(payload.shop_id || payload.shopId || '').trim();
      return bridge.requestJson(API_ENDPOINTS.packLatest(coreId, platform), {
        method: 'GET',
        query: shopId ? { shop_id: shopId } : undefined,
      });
    }

    case MSG.PACK_DRAFT_PATCH: {
      const coreId = payload.core_id || payload.coreId;
      const platform = payload.platform;
      if (!coreId || !platform) throw new Error('缺少 core_id 或 platform');
      const { core_id: _a, coreId: _b, platform: _p, ...body } = payload;
      return bridge.requestJson(API_ENDPOINTS.packDraftPatch(coreId, platform), {
        method: 'PATCH',
        body,
      });
    }

    case MSG.PACK_SHOP_BINDING_SAVE: {
      const coreId = payload.core_id || payload.coreId;
      const platform = payload.platform;
      if (!coreId || !platform) throw new Error('缺少 core_id 或 platform');
      const { core_id: _a, coreId: _b, platform: _p, ...body } = payload;
      return bridge.requestJson(API_ENDPOINTS.packShopBinding(coreId, platform), {
        method: 'PUT',
        body,
      });
    }

    case MSG.PACK_UPLOADS_LIST: {
      const coreId = payload.core_id || payload.coreId;
      const platform = payload.platform;
      if (!coreId || !platform) throw new Error('缺少 core_id 或 platform');
      const shopId = String(payload.shop_id || payload.shopId || '').trim();
      return bridge.requestJson(API_ENDPOINTS.packUploads(coreId, platform), {
        method: 'GET',
        query: shopId ? { shop_id: shopId } : undefined,
      });
    }

    case MSG.PACK_UPLOAD_RECORD: {
      const coreId = payload.core_id || payload.coreId;
      const platform = payload.platform;
      if (!coreId || !platform) throw new Error('缺少 core_id 或 platform');
      const { core_id: _a, coreId: _b, platform: _p, ...body } = payload;
      return bridge.requestJson(API_ENDPOINTS.packUploads(coreId, platform), {
        method: 'POST',
        body,
      });
    }

    case MSG.PACK_SYNC_ACK: {
      const coreId = payload.core_id || payload.coreId;
      const platform = payload.platform;
      if (!coreId || !platform) throw new Error('缺少 core_id 或 platform');
      const shopId = String(payload.shop_id || payload.shopId || '').trim();
      return bridge.requestJson(API_ENDPOINTS.packSyncAck(coreId, platform), {
        method: 'POST',
        body: shopId ? { shop_id: shopId } : {},
      });
    }

    case MSG.MATERIAL_MAPPINGS_GET:
      return bridge.requestJson(API_ENDPOINTS.materialMappings, {
        method: 'GET',
        query: payload,
      });

    case MSG.MATERIAL_MAPPINGS_SAVE:
      return bridge.requestJson(API_ENDPOINTS.materialMappings, {
        method: 'POST',
        body: payload,
      });

    case MSG.MATERIAL_MAPPINGS_CLEAR:
      return bridge.requestJson(API_ENDPOINTS.materialMappingsClear, {
        method: 'POST',
        body: payload,
      });

    case MSG.MATERIAL_FILE_FETCH: {
      const sha256 = payload.sha256;
      if (!sha256) throw new Error('缺少 sha256');
      const width = Number(payload.w ?? payload.width ?? 0);
      const coreId = String(payload.core_id ?? payload.coreId ?? '').trim();
      const queryObj = {};
      if (Number.isFinite(width) && width > 0) queryObj.w = Math.round(width);
      if (coreId) queryObj.core_id = coreId;
      const query = Object.keys(queryObj).length > 0 ? queryObj : undefined;
      return bridge.requestBinaryBase64(API_ENDPOINTS.materialFile(sha256), { query });
    }

    case MSG.PUBLICATION_RECEIPT_SAVE:
      return bridge.requestJson(API_ENDPOINTS.publicationReceipt, {
        method: 'POST',
        body: payload,
      });

    case MSG.PUBLICATIONS_LIST:
      return bridge.requestJson(API_ENDPOINTS.publicationsList, {
        method: 'GET',
        query: payload,
      });

    case MSG.RISK_GET_STATE: {
      const breaks = await getRiskState();
      return { breaks };
    }

    case MSG.RISK_TRIGGER_BREAK: {
      const breaks = await getRiskState();
      const shopKey = String(payload.shopKey || payload.platform || 'global');
      breaks[shopKey] = {
        broken: true,
        shopKey,
        platform: payload.platform || 'unknown',
        reason: String(payload.reason || '命中风控拦截，已全局熔断'),
        source: String(payload.source || 'extension'),
        triggeredAt: new Date().toISOString(),
      };
      await saveRiskState(breaks);
      return { breaks };
    }

    case MSG.RISK_RESET_MANUAL: {
      const breaks = await getRiskState();
      if (payload.all) {
        await saveRiskState({});
        return { breaks: {} };
      }
      const shopKey = String(payload.shopKey || payload.platform || 'global');
      delete breaks[shopKey];
      await saveRiskState(breaks);
      return { breaks };
    }

    case MSG.AI_CONFIG_GET:
      return bridge.requestJson(API_ENDPOINTS.aiConfig, { method: 'GET' });

    case MSG.AI_CONFIG_SAVE:
      return bridge.requestJson(API_ENDPOINTS.aiConfig, {
        method: 'POST',
        body: payload,
      });

    case MSG.AI_TEST_CONN:
      return bridge.requestJson(API_ENDPOINTS.aiTest, {
        method: 'POST',
        body: payload,
      });

    case MSG.AI_MODELS_GET:
      return bridge.requestJson(API_ENDPOINTS.aiModels, {
        method: 'GET',
        query: payload,
      });

    case MSG.AI_MODELS_FETCH:
      return bridge.requestJson(API_ENDPOINTS.aiModelsFetch, {
        method: 'POST',
        body: payload,
      });

    case MSG.AI_SKILLS_LIST:
      return bridge.requestJson(API_ENDPOINTS.aiSkills, { method: 'GET' });

    case MSG.AI_RULEBOOK_SAVE: {
      const platform = payload.platform;
      if (!platform) throw new Error('缺少 platform');
      const { platform: _p, ...body } = payload;
      return bridge.requestJson(API_ENDPOINTS.aiRulebook(platform), {
        method: 'PUT',
        body,
      });
    }

    case MSG.AI_PROPOSAL_CREATE:
      return bridge.requestJson(API_ENDPOINTS.aiProposals, {
        method: 'POST',
        body: payload,
      });

    case MSG.AI_PROPOSAL_CONFIRM: {
      const proposalId = payload.proposal_id || payload.proposalId;
      if (!proposalId) throw new Error('缺少 proposal_id');
      return bridge.requestJson(API_ENDPOINTS.aiProposalConfirm(proposalId), {
        method: 'POST',
        body: {
          confirmed_card_ids: Array.isArray(payload.confirmed_card_ids)
            ? payload.confirmed_card_ids
            : [],
        },
      });
    }

    case MSG.AI_CHAT_SEND:
      return bridge.requestJson(API_ENDPOINTS.aiChat, {
        method: 'POST',
        body: {
          messages: Array.isArray(payload.messages) ? payload.messages : [],
          core_id: payload.core_id || payload.coreId || null,
        },
      });

    case MSG.AI_CHAT_APPLY:
      return bridge.requestJson(API_ENDPOINTS.aiChatApply, {
        method: 'POST',
        body: {
          batch_id: payload.batch_id || payload.batchId || '',
          confirmed_action_ids: Array.isArray(payload.confirmed_action_ids)
            ? payload.confirmed_action_ids
            : [],
        },
      });

    case MSG.SHARES_LIST:
      return bridge.requestJson(API_ENDPOINTS.shares, {
        method: 'GET',
        query: payload,
      });

    case MSG.SHARE_CREATE:
      return bridge.requestJson(API_ENDPOINTS.shares, {
        method: 'POST',
        body: payload,
      });

    case MSG.SHARE_REVOKE: {
      const sid = payload.share_id || payload.shareId;
      if (!sid) throw new Error('缺少 share_id');
      return bridge.requestJson(API_ENDPOINTS.shareRevoke(sid), { method: 'POST' });
    }

    case MSG.DIFY_CONFIG_GET:
      return bridge.requestJson(API_ENDPOINTS.difyConfig, { method: 'GET' });

    case MSG.DIFY_CONFIG_SAVE:
      return bridge.requestJson(API_ENDPOINTS.difyConfig, {
        method: 'POST',
        body: payload,
      });

    case MSG.DIFY_TEST:
      return bridge.requestJson(API_ENDPOINTS.difyTest, {
        method: 'POST',
        body: payload && typeof payload === 'object' ? payload : {},
      });

    case MSG.DIFY_DATASETS_LIST:
      return bridge.requestJson(API_ENDPOINTS.difyDatasets, { method: 'GET' });

    case MSG.DIFY_SYNC_STATUS:
      return bridge.requestJson(API_ENDPOINTS.difySyncStatus, { method: 'GET' });

    case MSG.DIFY_SYNC_PRODUCTS:
      return bridge.requestJson(API_ENDPOINTS.difySyncProducts, {
        method: 'POST',
        body: payload || {},
      });

    case MSG.DIFY_SYNC_BRANDS:
      return bridge.requestJson(API_ENDPOINTS.difySyncBrands, {
        method: 'POST',
        body: payload || {},
      });

    case MSG.DIFY_BRANDS_PREVIEW:
      return bridge.requestJson(API_ENDPOINTS.difyBrandsPreview, {
        method: 'GET',
        query: { partition_id: payload?.partition_id || '__global__' },
      });

    case MSG.DIFY_BRANDS_ORGANIZE:
      return bridge.requestJson(API_ENDPOINTS.difyBrandsOrganize, {
        method: 'POST',
        body: payload || {},
      });

    case MSG.DIFY_BRAND_DOC_REMOVE: {
      const did = payload?.doc_id || payload?.docId;
      if (!did) throw new Error('缺少 doc_id');
      return bridge.requestJson(API_ENDPOINTS.difyBrandDocRemove(did), { method: 'DELETE' });
    }

    case MSG.DIFY_PRODUCT_DOSSIER: {
      const cid = payload.core_id || payload.coreId;
      if (!cid) throw new Error('缺少 core_id');
      return bridge.requestJson(API_ENDPOINTS.difyProductDossier(cid), { method: 'GET' });
    }

    case MSG.DIFY_CHAT:
      return bridge.requestJson(API_ENDPOINTS.difyChat, {
        method: 'POST',
        body: payload,
      });

    case MSG.GET_ACTIVE_TAB_CONTEXT: {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      return classifyTabContext(activeTab);
    }

    case MSG.SOCIAL_VIDEO_INSPECT: {
      if (!isFirstPartyExtensionSender(sender)) {
        throw new Error('仅允许在扩展页面内解析社媒视频');
      }
      return inspectSocialVideoTab(payload);
    }

    case MSG.SOCIAL_VIDEO_IMPORT: {
      if (!isFirstPartyExtensionSender(sender)) {
        throw new Error('仅允许在扩展页面内导入社媒视频');
      }
      return importSocialVideo(payload);
    }

    case MSG.TB_PICKER_REGISTER: {
      const tabId = sender?.tab?.id;
      const frameId = sender?.frameId;
      const senderUrl = String(sender?.url || payload.url || '');
      if (typeof tabId !== 'number' || typeof frameId !== 'number' || frameId === 0) {
        return { registered: false, reason: 'not_subframe' };
      }
      if (!/^https:\/\/(?:market\.m\.taobao\.com\/app\/crs-qn\/sucai-selector-ng|sucai\.wangpu\.taobao\.com\/videoSelector\.htm)/i.test(senderUrl)) {
        throw new Error('仅允许千牛素材选图/选视频 iframe 注册桥接帧');
      }
      const pickerType = payload.pickerType === 'video' ? 'video' : 'pic';
      registerTbPickerFrame(tabId, pickerType, frameId, senderUrl);
      return { registered: true, tabId, frameId, pickerType };
    }

    case MSG.TB_PICKER_SELECT: {
      const tabId = sender?.tab?.id ?? payload.tabId;
      const senderUrl = String(sender?.url || sender?.tab?.url || '');
      if (typeof tabId !== 'number') {
        throw new Error('缺少发布页 tabId，无法转发至千牛选图帧');
      }
      if (!/^https:\/\/item\.upload\.taobao\.com\//i.test(senderUrl)) {
        throw new Error('仅允许淘宝/千牛发布页调用跨域选图桥接');
      }
      const pickerType = payload.pickerType === 'video' ? 'video' : 'pic';
      return forwardToTbPickerFrame(tabId, pickerType, {
        type: MSG.TB_PICKER_SELECT,
        pickerType,
        folderName: payload.folderName || '',
        targets: Array.isArray(payload.targets) ? payload.targets : [],
        confirmRequired: Boolean(payload.confirmRequired),
        realTimeSelect: Boolean(payload.realTimeSelect),
        maxSelect: Number(payload.maxSelect || 0),
      });
    }

    default:
      throw new Error(`未识别的消息类型: ${String(type)}`);
  }
}

// 维护每个发布页 tab 最新打开的千牛跨域素材选图/选视频 iframe（tabId -> { pic: {...}, video: {...} }）
const tbPickerFramesByTab = new Map();

function registerTbPickerFrame(tabId, pickerType, frameId, url) {
  const entry = tbPickerFramesByTab.get(tabId) || {};
  entry[pickerType] = { frameId, url, updatedAt: Date.now() };
  tbPickerFramesByTab.set(tabId, entry);
}

function sendTabFrameMessage(tabId, message, frameId = null) {
  return new Promise((resolve) => {
    try {
      const opts = typeof frameId === 'number' && frameId > 0 ? { frameId } : undefined;
      const cb = (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(resp || { ok: false, error: 'empty_picker_frame_response' });
      };
      if (opts) {
        chrome.tabs.sendMessage(tabId, message, opts, cb);
      } else {
        chrome.tabs.sendMessage(tabId, message, cb);
      }
    } catch (err) {
      resolve({ ok: false, error: String(err?.message || err) });
    }
  });
}

async function forwardToTbPickerFrame(tabId, pickerType, message) {
  const entry = tbPickerFramesByTab.get(tabId);
  const frameInfo = entry?.[pickerType];
  if (frameInfo && typeof frameInfo.frameId === 'number') {
    const direct = await sendTabFrameMessage(tabId, message, frameInfo.frameId);
    if (direct?.ok !== false || !/Receiving end does not exist|No frame with id/i.test(String(direct?.error || ''))) {
      return direct;
    }
    delete entry[pickerType];
  }
  // 兜底：若 SW 休眠重启丢失缓存帧 ID，则向该 tab 所有子帧广播一次，仅活跃匹配帧响应
  return sendTabFrameMessage(tabId, message, null);
}

if (typeof chrome !== 'undefined' && chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    tbPickerFramesByTab.delete(tabId);
  });
}

if (typeof chrome !== 'undefined' && chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    const nextUrl = changeInfo?.url || (changeInfo?.status === 'complete' ? tab?.url : '');
    if (!nextUrl) return;
    if (tab?.status === 'complete' && isFinanceDatasourcePageUrl(nextUrl)) {
      void mountSourceBarIfNeeded(tabId, nextUrl);
      return;
    }
    // 仅在千牛工作台页面已就绪（SPA pushState 切页时 tab.status === 'complete'）时补注 material_bar.js，
    // 避免整页 loading 阶段抢先在 document.body 之前注入导致 MutationObserver 失效
    if (
      tab?.status === 'complete' &&
      /^https:\/\/qn\.taobao\.com\/home\.htm\/(?:material|sucai-video)/i.test(nextUrl) &&
      chrome.scripting?.executeScript
    ) {
      chrome.scripting.executeScript({ target: { tabId }, files: ['content/publish/material_bar.js'] }).catch(() => {});
    }
  });
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    handleMessage(message, sender)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => {
        sendResponse({
          ok: false,
          error: error?.message || String(error),
          code: error?.code || 'SW_ERROR',
          status: error?.status || 0,
          payload: error?.payload || null,
        });
      });
    return true;
  });
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onConnect) {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== CHAT_STREAM_PORT) return;
    const extPrefix = chrome.runtime.getURL('');
    const senderUrl = String(port.sender?.url || '');
    const tabUrl = String(port.sender?.tab?.url || '');
    const isFirstParty = Boolean(
      extPrefix && senderUrl.startsWith(extPrefix) && (!tabUrl || tabUrl.startsWith(extPrefix)),
    );
    if (!isFirstParty) {
      try {
        port.postMessage({ type: 'error', message: '仅允许扩展工作台使用流式问答通道' });
        port.disconnect();
      } catch {
        // ignore
      }
      return;
    }

    let controller = null;
    let disconnected = false;
    const safePost = (msg) => {
      if (disconnected) return;
      try {
        port.postMessage(msg);
      } catch {
        disconnected = true;
      }
    };

    port.onDisconnect.addListener(() => {
      disconnected = true;
      if (controller) {
        try {
          controller.abort();
        } catch {
          // ignore
        }
      }
    });

    port.onMessage.addListener((req) => {
      const channel = String(req?.channel || '').trim();
      const payload = req?.payload && typeof req.payload === 'object' ? req.payload : {};
      let endpoint = '';
      if (channel === 'analytics') endpoint = API_ENDPOINTS.analyticsChatStream;
      else if (channel === 'dify') endpoint = API_ENDPOINTS.difyChatStream;
      else if (channel === 'kb') endpoint = API_ENDPOINTS.kbAskStream;
      else {
        safePost({ type: 'error', message: `不支持的流式通道: ${channel}` });
        return;
      }

      if (controller) {
        try {
          controller.abort();
        } catch {
          // ignore
        }
      }
      controller = new AbortController();
      bridge
        .subscribeSse(endpoint, {
          method: 'POST',
          body: payload,
          signal: controller.signal,
          onEvent: (evt) => {
            if (evt?.data && typeof evt.data === 'object') {
              safePost(evt.data);
            }
          },
          onError: (err) => {
            safePost({
              type: 'error',
              message: err?.message || '流式连接中断',
              status: err?.status || 0,
            });
          },
          onClose: () => {
            safePost({ type: 'stream_closed' });
          },
        })
        .catch(() => {
          // onError already notified port
        });
    });
  });
}

if (typeof chrome !== 'undefined' && chrome.sidePanel?.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onInstalled) {
  chrome.runtime.onInstalled.addListener((details) => {
    if (details?.reason === 'install') {
      void openDashboardTab('').catch(() => {});
    }
  });
}
