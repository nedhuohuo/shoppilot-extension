/**
 * 推广数据采集 Service Worker 消息处理器（从 service_worker.js 解耦出的独立模块）。
 *
 * - 仅做协议转发与发送方校验，不含业务规则（范围规划 / 去重 / 落盘均在本地核心服务）；
 * - PROMO_INGEST 只接受推广报表页 Content Script 或扩展自身页面；
 * - PROMO_OPEN_PAGE 只能打开注册表内登记的入口 URL，杜绝被利用打开任意链接。
 */

import { API_ENDPOINTS, MSG } from '../shared/protocol.js';
import { getPromoSpec, getPromoPlatform, isPromoPageUrl, matchPromoPlatform } from '../shared/promo/page_specs.js';
import { matchDatasourceByUrl } from '../shared/datasources/registry.js';

const QUERY_KEYS = Object.freeze([
  'platform',
  'dataset',
  'shop_key',
  'shop_id',
  'shop_name',
  'settle_days',
  'include_today',
  'start',
  'end',
  'limit',
]);

function pickQuery(payload = {}) {
  const out = {};
  for (const key of QUERY_KEYS) {
    const v = payload[key];
    if (v !== undefined && v !== null && String(v).trim() !== '') out[key] = String(v).trim();
  }
  return out;
}

export function isTrustedPromoSender(sender, extensionPrefix) {
  const senderUrl = String(sender?.url || '');
  const tabUrl = String(sender?.tab?.url || '');
  if (extensionPrefix && senderUrl.startsWith(extensionPrefix) && !tabUrl.startsWith('http')) return true;
  return isPromoPageUrl(tabUrl || senderUrl);
}

export function sanitizeIngestPayload(payload = {}) {
  const shop = payload.shop && typeof payload.shop === 'object' ? payload.shop : {};
  const page = payload.page && typeof payload.page === 'object' ? payload.page : {};
  return {
    platform: String(payload.platform || ''),
    dataset: String(payload.dataset || ''),
    shop: {
      shop_id: String(shop.shop_id || '').slice(0, 64),
      shop_name: String(shop.shop_name || '').slice(0, 80),
    },
    mode: payload.mode === 'overwrite' ? 'overwrite' : 'incremental',
    dry_run: Boolean(payload.dry_run),
    strategy: String(payload.strategy || 'dom_table'),
    ...(payload.settle_days !== undefined && payload.settle_days !== '' ? { settle_days: payload.settle_days } : {}),
    page: {
      url: String(page.url || '').slice(0, 500),
      title: String(page.title || '').slice(0, 200),
      spec_id: String(page.spec_id || '').slice(0, 64),
      headers: Array.isArray(page.headers) ? page.headers.slice(0, 80).map((h) => String(h).slice(0, 60)) : [],
      unmapped_headers: Array.isArray(page.unmapped_headers)
        ? page.unmapped_headers.slice(0, 80).map((h) => String(h).slice(0, 60))
        : [],
    },
    records: Array.isArray(payload.records) ? payload.records : [],
  };
}

export function createPromoMessageHandlers({
  bridge,
  openTab = (url) => chrome.tabs.create({ url, active: true }),
  executeScript = (options) => chrome.scripting.executeScript(options),
  getActiveTab = async () => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs?.[0] || null;
  },
  getExtensionPrefix = () => (typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL('') : ''),
  onDataUpdated = () => {},
} = {}) {
  if (!bridge) throw new Error('createPromoMessageHandlers 需要 bridge');
  return {
    [MSG.PROMO_DATASETS]: (payload) =>
      bridge.requestJson(API_ENDPOINTS.promoDatasets, { method: 'GET', query: pickQuery(payload) }),

    [MSG.PROMO_SHOPS]: (payload) =>
      bridge.requestJson(API_ENDPOINTS.promoShops, { method: 'GET', query: pickQuery(payload) }),

    [MSG.PROMO_PLAN]: (payload) =>
      bridge.requestJson(API_ENDPOINTS.promoPlan, { method: 'GET', query: pickQuery(payload) }),

    [MSG.PROMO_GUIDE]: (payload) =>
      bridge.requestJson(API_ENDPOINTS.promoGuide, { method: 'GET', query: pickQuery(payload) }),

    [MSG.PROMO_RECORDS]: (payload) =>
      bridge.requestJson(API_ENDPOINTS.promoRecords, { method: 'GET', query: pickQuery(payload) }),

    [MSG.PROMO_INGEST]: async (payload, sender) => {
      if (!isTrustedPromoSender(sender, getExtensionPrefix())) {
        throw new Error('仅允许推广报表页采集条或扩展页面提交推广数据');
      }
      const sanitized = sanitizeIngestPayload(payload);
      const res = await bridge.requestJson(API_ENDPOINTS.promoIngest, {
        method: 'POST',
        body: sanitized,
      });
      if (!sanitized.dry_run) {
        void onDataUpdated({
          kind: 'promo',
          platform: sanitized.platform,
          shopKey: res?.shop?.shop_key || '',
        });
      }
      return res;
    },

    [MSG.PROMO_IMPORT_FILE]: async (payload, sender) => {
      if (!isTrustedPromoSender(sender, getExtensionPrefix())) {
        throw new Error('仅允许推广报表页或扩展页面导入推广报表文件');
      }
      const fileBase64 = String(payload?.fileBase64 || '').trim();
      const filename = String(payload?.filename || 'promo_report.xlsx').trim().slice(0, 180);
      if (!fileBase64) throw new Error('缺少报表文件内容');
      const shop = payload?.shop && typeof payload.shop === 'object' ? payload.shop : {};
      const isDryRun = Boolean(payload?.dry_run);
      const fields = {
        platform: String(payload?.platform || 'pdd'),
        mode: payload?.mode === 'overwrite' ? 'overwrite' : 'incremental',
        dry_run: isDryRun ? 'true' : 'false',
      };
      if (shop.shop_key) fields.shop_key = String(shop.shop_key).trim().slice(0, 80);
      if (shop.shop_id) fields.shop_id = String(shop.shop_id).trim().slice(0, 64);
      if (shop.shop_name) fields.shop_name = String(shop.shop_name).trim().slice(0, 80);
      if (payload?.dataset) fields.dataset = String(payload.dataset).trim().slice(0, 64);
      if (payload?.settle_days !== undefined && payload?.settle_days !== '') {
        fields.settle_days = String(payload.settle_days);
      }
      if (payload?.page_url) fields.page_url = String(payload.page_url).slice(0, 500);
      const covStart = String(payload?.coverage_start || '').trim().slice(0, 16);
      const covEnd = String(payload?.coverage_end || '').trim().slice(0, 16);
      if (covStart) fields.coverage_start = covStart;
      if (covEnd) fields.coverage_end = covEnd;
      const res = await bridge.uploadMultipart(API_ENDPOINTS.promoImportFile, {
        fileBase64,
        filename,
        contentType:
          String(payload?.contentType || '') ||
          (filename.toLowerCase().endsWith('.csv')
            ? 'text/csv'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
        fields,
      });
      if (!isDryRun) {
        void onDataUpdated({
          kind: 'promo',
          platform: fields.platform,
          shopKey: res?.shop?.shop_key || fields.shop_key || '',
        });
      }
      return res;
    },

    [MSG.PROMO_DETECT_SHOP]: async (payload) => {
      const tab = await getActiveTab();
      const tabUrl = String(tab?.url || '');
      const ds = matchDatasourceByUrl(tabUrl);
      const platform = ds?.platform || matchPromoPlatform(tabUrl);
      if (!tab || typeof tab.id !== 'number' || !platform) {
        return { platform: null, shop_id: '', shop_name: '', source: 'none' };
      }
      if (payload?.platform && payload.platform !== platform) {
        return { platform, shop_id: '', shop_name: '', source: 'none' };
      }
      const meta = getPromoPlatform(platform);
      const selectors = ds?.shopSelectors || meta?.shopSelectors || { name: [], idAttrs: [] };
      try {
        const res = await executeScript({
          target: { tabId: tab.id },
          func: (sel) => {
            const firstLine = (t) =>
              String(t ?? '')
                .split(/\n+/)
                .map((s) => s.replace(/\s+/g, ' ').trim())
                .find(Boolean) || '';
            let shopId = '';
            let shopName = '';
            for (const [q, attr] of sel.idAttrs || []) {
              try {
                const n = document.querySelector(q);
                const v = String(n?.getAttribute?.(attr) || '').trim();
                if (/^[A-Za-z0-9_-]{2,64}$/.test(v)) {
                  shopId = v;
                  break;
                }
              } catch {
                // ignore
              }
            }
            for (const q of sel.name || []) {
              try {
                const n = document.querySelector(q);
                const text = firstLine(n?.innerText || n?.textContent || '');
                if (text && text.length <= 60) {
                  shopName = text;
                  break;
                }
              } catch {
                // ignore
              }
            }
            return { shop_id: shopId, shop_name: shopName, source: shopId || shopName ? 'dom' : 'none' };
          },
          args: [selectors],
        });
        const detected = res?.[0]?.result || { shop_id: '', shop_name: '', source: 'none' };
        return { platform, ...detected };
      } catch {
        return { platform, shop_id: '', shop_name: '', source: 'none' };
      }
    },

    [MSG.PROMO_OPEN_PAGE]: async (payload) => {
      const spec = getPromoSpec(String(payload.spec_id || payload.specId || ''));
      const platform = getPromoPlatform(spec?.platform || payload.platform);
      const url = spec?.entryUrl || platform?.homeUrl;
      if (!url) throw new Error('未登记的推广报表页');
      const created = await openTab(url);
      return { tabId: created?.id ?? null, url };
    },

    [MSG.PROMO_INJECT_CAPTURE]: async (_payload, sender) => {
      const tabId = sender?.tab?.id;
      const tabUrl = String(sender?.tab?.url || '');
      if (typeof tabId !== 'number' || !isPromoPageUrl(tabUrl)) {
        throw new Error('仅允许在推广报表页开启接口被动捕获');
      }
      await executeScript({
        target: { tabId, frameIds: [typeof sender.frameId === 'number' ? sender.frameId : 0] },
        world: 'MAIN',
        files: ['content/promo/promo_capture_main.js'],
      });
      return { injected: true };
    },
  };
}
