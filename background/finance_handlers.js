/**
 * 经营利润、退货分析与统一数据源采集 Service Worker 消息处理器。
 *
 * 权限隔离：
 * - 利润分析、成本配置与 AI 经营问答仅允许扩展自身页面（first-party）访问；
 * - 数据源覆盖查询（DATASOURCES_COVERAGE）、订单/售后文件导入（FINANCE_IMPORT_FILE）与
 *   打开已登记采集页（DATASOURCE_OPEN_PAGE）允许扩展自身页面或已登记的订单/售后页面调用；
 * - DATASOURCE_OPEN_PAGE 仅允许打开 registry.js 中登记的 entryUrl，绝不接受任意外部 URL。
 */

import { API_ENDPOINTS, MSG } from '../shared/protocol.js';
import { getDatasource, isFinanceDatasourcePageUrl } from '../shared/datasources/registry.js';

const FINANCE_QUERY_KEYS = Object.freeze(['platform', 'shop_key', 'start', 'end', 'include_pending']);
const REGION_QUERY_KEYS = Object.freeze([
  'shop_key',
  'start',
  'end',
  'include_pending',
  'level',
  'province',
  'city',
  'item_id',
]);
const COVERAGE_QUERY_KEYS = Object.freeze(['platform', 'shop_key', 'shop_id', 'shop_name']);

function pickQuery(payload = {}, keys = FINANCE_QUERY_KEYS) {
  const out = {};
  for (const key of keys) {
    const v = payload[key];
    if (v !== undefined && v !== null && String(v).trim() !== '') out[key] = String(v).trim();
  }
  return out;
}

export function isFirstPartyFinanceSender(sender, extensionPrefix) {
  const senderUrl = String(sender?.url || '');
  const tabUrl = String(sender?.tab?.url || '');
  return Boolean(extensionPrefix && senderUrl.startsWith(extensionPrefix) && (!tabUrl || tabUrl.startsWith(extensionPrefix)));
}

export function isTrustedDatasourceSender(sender, extensionPrefix) {
  if (isFirstPartyFinanceSender(sender, extensionPrefix)) return true;
  const tabUrl = String(sender?.tab?.url || '');
  const senderUrl = String(sender?.url || '');
  if (tabUrl) {
    if (senderUrl && !isFinanceDatasourcePageUrl(senderUrl)) return false;
    return isFinanceDatasourcePageUrl(tabUrl);
  }
  return isFinanceDatasourcePageUrl(senderUrl);
}

export function createFinanceMessageHandlers({
  bridge,
  openTab = (url) => chrome.tabs.create({ url, active: true }),
  getExtensionPrefix = () => (typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL('') : ''),
  onDataUpdated = () => {},
  onShopMerged = () => {},
  saveTargetHint = () => {},
} = {}) {
  if (!bridge) throw new Error('createFinanceMessageHandlers 需要 bridge');

  const assertFirstParty = (sender) => {
    if (!isFirstPartyFinanceSender(sender, getExtensionPrefix())) {
      throw new Error('仅允许扩展工作台访问经营利润数据');
    }
  };

  const assertDatasource = (sender) => {
    if (!isTrustedDatasourceSender(sender, getExtensionPrefix())) {
      throw new Error('仅允许扩展页面或已登记的订单/售后页访问数据采集接口');
    }
  };

  return {
    [MSG.FINANCE_OVERVIEW]: async (payload, sender) => {
      assertFirstParty(sender);
      return bridge.requestJson(API_ENDPOINTS.financeOverview, {
        method: 'GET',
        query: pickQuery(payload, FINANCE_QUERY_KEYS),
      });
    },
    [MSG.FINANCE_ANALYSIS]: async (payload, sender) => {
      assertFirstParty(sender);
      return bridge.requestJson(API_ENDPOINTS.financeAnalysis, {
        method: 'GET',
        query: pickQuery(payload, FINANCE_QUERY_KEYS),
      });
    },
    [MSG.FINANCE_REGIONS]: async (payload, sender) => {
      assertFirstParty(sender);
      return bridge.requestJson(API_ENDPOINTS.financeRegions, {
        method: 'GET',
        query: pickQuery(payload, REGION_QUERY_KEYS),
      });
    },
    [MSG.FINANCE_COSTS_LIST]: async (payload, sender) => {
      assertFirstParty(sender);
      return bridge.requestJson(API_ENDPOINTS.financeCosts, {
        method: 'GET',
        query: pickQuery(payload, FINANCE_QUERY_KEYS),
      });
    },
    [MSG.FINANCE_COST_CATALOG]: async (payload, sender) => {
      assertFirstParty(sender);
      return bridge.requestJson(API_ENDPOINTS.financeCostCatalog, {
        method: 'GET',
        query: pickQuery(payload, ['shop_key']),
      });
    },
    [MSG.FINANCE_COST_SAVE]: async (payload, sender) => {
      assertFirstParty(sender);
      return bridge.requestJson(API_ENDPOINTS.financeCosts, { method: 'POST', body: payload || {} });
    },
    [MSG.FINANCE_COST_DELETE]: async (payload, sender) => {
      assertFirstParty(sender);
      const costKey = String(payload?.cost_key || '').trim();
      if (!costKey) throw new Error('缺少 cost_key');
      return bridge.requestJson(API_ENDPOINTS.financeCosts, { method: 'DELETE', query: { cost_key: costKey } });
    },
    [MSG.FINANCE_SHOP_DEFAULTS_SAVE]: async (payload, sender) => {
      assertFirstParty(sender);
      return bridge.requestJson(API_ENDPOINTS.financeShopDefaults, { method: 'POST', body: payload || {} });
    },
    [MSG.FINANCE_SHOPS_MERGE]: async (payload, sender) => {
      assertFirstParty(sender);
      const sourceKey = String(payload?.source_shop_key || '').trim();
      const targetKey = String(payload?.target_shop_key || '').trim();
      const res = await bridge.requestJson(API_ENDPOINTS.financeShopsMerge, {
        method: 'POST',
        body: {
          source_shop_key: sourceKey,
          target_shop_key: targetKey,
        },
      });
      const platform = String(res?.target_shop?.platform || res?.source_shop?.platform || '').trim();
      const sourceShop = {
        shop_key: String(res?.source_shop?.shop_key || sourceKey).trim(),
        shop_name: String(res?.source_shop?.shop_name || '').trim(),
        shop_id: String(res?.source_shop?.shop_id || '').trim(),
      };
      const targetShop = {
        shop_key: String(res?.target_shop?.shop_key || targetKey).trim(),
        shop_name: String(res?.target_shop?.shop_name || '').trim(),
        shop_id: String(res?.target_shop?.shop_id || '').trim(),
      };
      // 先完成本地店铺锁定与补采提示迁移再广播，避免采集条先收到通知并读到合并前的已删店铺
      await onShopMerged({ platform, sourceShop, targetShop });
      void onDataUpdated({
        kind: 'merge',
        platform,
        shopKey: targetShop.shop_key,
        sourceShop,
        targetShop,
      });
      return res;
    },
    [MSG.DATASOURCES_COVERAGE]: async (payload, sender) => {
      assertDatasource(sender);
      return bridge.requestJson(API_ENDPOINTS.datasourcesCoverage, {
        method: 'GET',
        query: pickQuery(payload, COVERAGE_QUERY_KEYS),
      });
    },
    [MSG.DATASOURCE_OPEN_PAGE]: async (payload, sender) => {
      assertDatasource(sender);
      const sourceId = String(payload?.source_id || payload?.sourceId || '').trim();
      const ds = getDatasource(sourceId);
      if (!ds || !ds.entryUrl) {
        throw new Error('未登记的数据源采集页面');
      }
      const isoRe = /^\d{4}-\d{2}-\d{2}$/;
      const start = String(payload?.suggested_start || payload?.start || '').trim();
      const end = String(payload?.suggested_end || payload?.end || '').trim();
      if (isoRe.test(start) && isoRe.test(end) && start <= end) {
        await saveTargetHint({
          source_id: ds.id,
          platform: ds.platform,
          kind: ds.kind,
          start,
          end,
          shop_key: String(payload?.shop_key || '').trim().slice(0, 80),
          shop_name: String(payload?.shop_name || '').trim().slice(0, 80),
          shop_id: String(payload?.shop_id || '').trim().slice(0, 64),
          ts: Date.now(),
        });
      }
      const created = await openTab(ds.entryUrl, ds);
      return { tabId: created?.id ?? null, url: ds.entryUrl, source_id: ds.id };
    },
    [MSG.FINANCE_IMPORT_FILE]: async (payload, sender) => {
      assertDatasource(sender);
      const fileBase64 = String(payload?.fileBase64 || '').trim();
      const filename = String(payload?.filename || 'finance_report.xlsx').trim().slice(0, 180);
      if (!fileBase64) throw new Error('缺少报表文件内容');
      const shop = payload?.shop && typeof payload.shop === 'object' ? payload.shop : {};
      const isDryRun = Boolean(payload?.dry_run);
      const fields = {
        platform: String(payload?.platform || 'pdd'),
        dry_run: isDryRun ? 'true' : 'false',
      };
      const shopKey = payload?.shop_key || shop.shop_key;
      const shopId = payload?.shop_id || shop.shop_id;
      const shopName = payload?.shop_name || shop.shop_name;
      if (shopKey) fields.shop_key = String(shopKey).trim().slice(0, 80);
      if (shopId) fields.shop_id = String(shopId).trim().slice(0, 64);
      if (shopName) fields.shop_name = String(shopName).trim().slice(0, 80);
      if (payload?.kind) fields.kind = String(payload.kind).trim().slice(0, 32);
      const covStart = String(payload?.coverage_start || '').trim().slice(0, 16);
      const covEnd = String(payload?.coverage_end || '').trim().slice(0, 16);
      if (covStart) fields.coverage_start = covStart;
      if (covEnd) fields.coverage_end = covEnd;
      const res = await bridge.uploadMultipart(API_ENDPOINTS.financeImportFile, {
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
          kind: fields.kind || 'finance',
          platform: fields.platform,
          shopKey: res?.shop?.shop_key || fields.shop_key || '',
        });
      }
      return res;
    },
  };
}
