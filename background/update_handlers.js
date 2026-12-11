/**
 * Background Service Worker 扩展更新检测与发行包下载处理器。
 *
 * 安全红线：
 * - 仅允许一等扩展页面（Dashboard / Sidepanel）触发更新检测、下载与打开扩展页；
 * - 下载请求由 Service Worker 携带 Authorization: Bearer 发起，绝不把令牌放进 URL。
 */

import { API_ENDPOINTS, MSG } from '../shared/protocol.js';
import { evaluateExtensionUpdate } from '../shared/extension_update.js';

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

export function createUpdateMessageHandlers({
  bridge,
  isFirstPartyExtensionSender,
  getLocalVersion = () => chrome.runtime.getManifest?.().version || '0.0.0',
  getExtensionId = () => chrome.runtime?.id || '',
  setBadge = async (hasUpdate) => {
    if (!chrome.action?.setBadgeText) return;
    try {
      await chrome.action.setBadgeText({ text: hasUpdate ? 'NEW' : '' });
      if (hasUpdate && chrome.action.setBadgeBackgroundColor) {
        await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
      }
    } catch {
      // ignore badge API errors
    }
  },
  openExtensionsPage = async () => {
    if (!chrome.tabs?.create) return { opened: false };
    const tab = await chrome.tabs.create({ url: 'chrome://extensions/', active: true });
    return { opened: true, tabId: tab?.id ?? null };
  },
  nowFn = () => Date.now(),
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
} = {}) {
  let cachedStatus = null;
  let cachedAtMs = 0;

  function assertFirstParty(sender, label = '此操作') {
    if (!isFirstPartyExtensionSender(sender)) {
      const err = new Error(`仅允许在扩展工作台或侧边栏执行${label}`);
      err.code = 'FORBIDDEN_SENDER';
      err.status = 403;
      throw err;
    }
  }

  function clearCache() {
    cachedStatus = null;
    cachedAtMs = 0;
  }

  const handlers = {
    async [MSG.EXTENSION_CHECK_UPDATE](payload = {}, sender) {
      assertFirstParty(sender, '检查扩展更新');
      const force = Boolean(payload?.force);
      const now = nowFn();
      if (!force && cachedStatus && now - cachedAtMs < cacheTtlMs) {
        return cachedStatus;
      }
      const localVersion = String(getLocalVersion() || '').trim();
      const extensionId = String(getExtensionId() || '').trim();
      const raw = await bridge.requestJson(API_ENDPOINTS.extensionLatest, {
        method: 'GET',
        query: localVersion ? { current_version: localVersion } : undefined,
      });
      const evaluated = evaluateExtensionUpdate(localVersion, raw, {
        extensionId,
        checkedAt: new Date(now).toISOString(),
      });
      cachedStatus = evaluated;
      cachedAtMs = now;
      await setBadge(Boolean(evaluated.hasUpdate));
      return evaluated;
    },

    async [MSG.EXTENSION_DOWNLOAD_UPDATE](payload = {}, sender) {
      assertFirstParty(sender, '下载扩展更新包');
      const version = String(payload?.version || '').trim();
      return bridge.requestBinaryBase64(API_ENDPOINTS.extensionDownload, {
        query: version ? { version } : undefined,
      });
    },

    async [MSG.EXTENSION_DOWNLOAD_POLICY](payload = {}, sender) {
      assertFirstParty(sender, '下载 Chrome 自动更新策略配置');
      const osType = String(payload?.os || 'macos').trim().toLowerCase() === 'windows' ? 'windows' : 'macos';
      const endpoint = osType === 'windows' ? API_ENDPOINTS.extensionPolicyWindows : API_ENDPOINTS.extensionPolicyMacos;
      return bridge.requestBinaryBase64(endpoint);
    },

    async [MSG.EXTENSION_RELEASES_LIST](_payload = {}, sender) {
      assertFirstParty(sender, '查看扩展历史发行包');
      return bridge.requestJson(API_ENDPOINTS.adminExtensionReleases, { method: 'GET' });
    },

    async [MSG.EXTENSION_OPEN_EXTENSIONS_PAGE](_payload = {}, sender) {
      assertFirstParty(sender, '打开浏览器扩展管理页');
      return openExtensionsPage();
    },
  };

  return {
    handlers,
    clearCache,
  };
}
