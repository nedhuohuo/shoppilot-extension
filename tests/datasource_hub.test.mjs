/**
 * Track 4 统一数据源注册表、订单/售后采集条与侧边栏数据采集中心单测：
 * - registry.js URL 精确匹配（与发布页/素材空间严格隔离）、流程链、文件名提示、覆盖区间预填；
 * - finance_handlers.js 权限隔离（订单/售后页仅允许导入与覆盖查询，利润/成本仍严格 first-party）、coverage_start/end 转发、仅打开已登记入口；
 * - service_worker.js classifyTabContext 分类；
 * - datasource_hub.js 渲染三类数据源（✓ / ● / ↻）、展开步骤链、可编辑覆盖日期试算与确认；
 * - manifest.json 精确注入校验（不碰撞发布页/素材空间）与零 innerHTML / Token 静态安全审计。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// 极简 DOM Shim
// ---------------------------------------------------------------------------
class FakeNode {}
class FakeText extends FakeNode {
  constructor(text) {
    super();
    this.nodeType = 3;
    this.data = String(text);
  }
  get textContent() {
    return this.data;
  }
}
class FakeElement extends FakeNode {
  constructor(tag) {
    super();
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.attrs = new Map();
    this.childNodes = [];
    this.className = '';
    this.style = {};
    this.dataset = {};
    this.listeners = {};
    this.disabled = false;
    this.checked = false;
    this.selected = false;
    this.value = '';
  }
  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }
  get textContent() {
    return this.childNodes.map((n) => n.textContent).join('');
  }
  setAttribute(k, v) {
    if (k === 'class') this.className = String(v);
    else if (k === 'value') {
      this.value = String(v);
      this.attrs.set(k, String(v));
    } else {
      this.attrs.set(k, String(v));
    }
  }
  getAttribute(k) {
    if (k === 'class') return this.className || null;
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  dispatch(type, ev = {}) {
    for (const fn of this.listeners[type] || []) fn({ target: this, ...ev });
  }
  append(...nodes) {
    for (const n of nodes) {
      this.childNodes.push(n instanceof FakeNode ? n : new FakeText(n));
    }
  }
}
globalThis.Node = FakeNode;
globalThis.document = {
  createElement: (t) => new FakeElement(t),
  createTextNode: (t) => new FakeText(t),
};

function findAll(root, pred, out = []) {
  for (const c of root.children || []) {
    if (pred(c)) out.push(c);
    findAll(c, pred, out);
  }
  return out;
}

/** 将 Chrome manifest match pattern 转为正则做精确匹配校验。 */
function matchChromePattern(pattern, url) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(url);
}

const { MSG, API_ENDPOINTS } = await import('../shared/protocol.js');
const registry = await import('../shared/datasources/registry.js');
const { computeFlowState } = await import('../shared/promo/page_specs.js');
const { createFinanceMessageHandlers, isFirstPartyFinanceSender, isTrustedDatasourceSender } = await import(
  '../background/finance_handlers.js'
);
const { classifyTabContext } = await import('../background/service_worker.js');
const {
  createDatasourceHubState,
  deriveBinarySourceBadge,
  renderDatasourceHubCard,
} = await import('../sidepanel/datasource_hub.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
test('registry.js: 覆盖全部 6 个数据源，URL 精确匹配且绝不误匹配拼多多发布页/素材空间', () => {
  assert.deepEqual(
    registry.DATASOURCE_REGISTRY.map((d) => d.id),
    ['pdd.promo', 'pdd.orders', 'pdd.refunds', 'tb.promo', 'tb.orders', 'tb.refunds'],
  );
  assert.equal(registry.listDatasources('pdd').length, 3);
  assert.equal(registry.listDatasources('tb').length, 3);

  // 精确匹配订单 / 售后页
  assert.equal(registry.matchDatasourceByUrl('https://mms.pinduoduo.com/orders/list?tab=0')?.id, 'pdd.orders');
  assert.equal(registry.matchDatasourceByUrl('https://mms.pinduoduo.com/orders/exportExcel')?.id, 'pdd.orders');
  assert.equal(
    registry.matchDatasourceByUrl('https://mms.pinduoduo.com/aftersales/aftersale_list?msfrom=mms_sidenav')?.id,
    'pdd.refunds',
  );
  assert.equal(
    registry.matchDatasourceByUrl('https://myseller.taobao.com/home.htm/trade-platform/tp/sold')?.id,
    'tb.orders',
  );
  assert.equal(
    registry.matchDatasourceByUrl('https://myseller.taobao.com/home.htm/trade-platform/tp/sold?tradeStatus=WAIT_SELLER_SEND_GOODS')?.id,
    'tb.orders',
  );
  assert.equal(
    registry.matchDatasourceByUrl('https://myseller.taobao.com/home.htm/trade-platform/refund-list')?.id,
    'tb.refunds',
  );
  assert.equal(
    registry.matchDatasourceByUrl('https://trade.taobao.com/trade/itemlist/list_sold_items.htm?page=1')?.id,
    'tb.orders',
  );
  assert.equal(registry.matchDatasourceByUrl('https://refund2.taobao.com/dispute/list.htm')?.id, 'tb.refunds');
  assert.equal(registry.getDatasource('tb.orders')?.entryUrl, 'https://myseller.taobao.com/home.htm/trade-platform/tp/sold');
  assert.equal(registry.getDatasource('tb.refunds')?.entryUrl, 'https://myseller.taobao.com/home.htm/trade-platform/refund-list');

  // 推广页归属 promo，不是 finance datasource
  assert.equal(registry.matchDatasourceByUrl('https://yingxiao.pinduoduo.com/tools/report/download')?.id, 'pdd.promo');
  assert.equal(registry.isFinanceDatasourcePageUrl('https://yingxiao.pinduoduo.com/tools/report/download'), false);
  assert.equal(registry.isFinanceDatasourcePageUrl('https://mms.pinduoduo.com/orders/list?tab=0'), true);
  assert.equal(registry.isFinanceDatasourcePageUrl('https://mms.pinduoduo.com/aftersales/aftersale_list'), true);
  assert.equal(registry.isFinanceDatasourcePageUrl('https://myseller.taobao.com/home.htm/trade-platform/tp/sold'), true);
  assert.equal(registry.isFinanceDatasourcePageUrl('https://myseller.taobao.com/home.htm/trade-platform/refund-list'), true);

  // 非匹配页（特别是同 host 的发布页与素材空间、查询串伪造、非 https、子域名伪造）必须返回 null
  for (const badUrl of [
    'https://mms.pinduoduo.com/goods/goods_add/index',
    'https://mms.pinduoduo.com/goods/goods_add/index?ref=mms.pinduoduo.com/orders/list',
    'https://mms.pinduoduo.com/goods/category',
    'https://mms.pinduoduo.com/material/upload',
    'https://mms.pinduoduo.com/home',
    'https://myseller.taobao.com/home.htm/qn-home',
    'https://myseller.taobao.com/home.htm/pbc-case-center/init',
    'http://mms.pinduoduo.com/orders/list?tab=0',
    'https://evil-mms.pinduoduo.com/orders/list?tab=0',
    'https://trade.taobao.com/trade/detail/trade_order_detail.htm',
    'https://evil.example/aftersales/aftersale_list',
  ]) {
    assert.equal(registry.matchDatasourceByUrl(badUrl), null, `不应匹配 ${badUrl}`);
    assert.equal(registry.isFinanceDatasourcePageUrl(badUrl), false, `不应判定为财务数据源页 ${badUrl}`);
  }
});

test('registry.js: 实测流程链、文件名温和提示与默认覆盖区间并集预填', () => {
  const pddOrders = registry.getDatasource('pdd.orders');
  const pddRefunds = registry.getDatasource('pdd.refunds');
  const tbOrders = registry.getDatasource('tb.orders');
  const tbRefunds = registry.getDatasource('tb.refunds');

  assert.equal(pddOrders.flow.length, 7);
  assert.equal(pddOrders.flow[0].detect, 'entry');
  assert.equal(pddOrders.flow[5].detect, 'import');
  assert.equal(pddOrders.flow[6].detect, 'confirm');
  assert.equal(pddRefunds.flow.length, 7);
  assert.equal(tbOrders.flow.length, 6);
  assert.equal(tbRefunds.flow.length, 6);
  assert.match(tbRefunds.limitsNote, /最近申请/);
  assert.match(tbRefunds.limitsNote, /售后状态.*全部/);
  assert.match(tbRefunds.flow[1].detail, /进行中的订单/);

  // computeFlowState 联动校验
  const previewState = computeFlowState(pddOrders.flow, { onEntryPage: true, hasPreview: true, needsCollect: true });
  assert.deepEqual(previewState.currentKeys, ['confirm']);
  const doneState = computeFlowState(pddOrders.flow, { onEntryPage: true, hasResult: true, needsCollect: true });
  assert.ok(doneState.steps.every((s) => s.status === 'done'));

  // 文件名温和提示
  assert.equal(registry.checkFilenameHint(pddOrders, 'orders_export_20261129.csv').ok, true);
  assert.equal(registry.checkFilenameHint(pddRefunds, '售后列表_20261129.xlsx').ok, true);
  const wrongInOrders = registry.checkFilenameHint(pddOrders, '售后列表_20261129.xlsx');
  assert.equal(wrongInOrders.ok, false);
  assert.match(wrongInOrders.warning, /售后/);
  const wrongInRefunds = registry.checkFilenameHint(pddRefunds, 'orders_export_20261129.csv');
  assert.equal(wrongInRefunds.ok, false);
  assert.match(wrongInRefunds.warning, /订单明细/);
  const badExt = registry.checkFilenameHint(pddOrders, 'orders.pdf');
  assert.equal(badExt.ok, false);
  assert.match(badExt.warning, /\.xlsx 或 \.csv/);

  // 覆盖区间预填：建议区间 ∪ 文件实际日期
  const union1 = registry.computeDefaultCoverageRange(
    { start: '2026-11-01', end: '2026-11-28' },
    { sheets: [{ rows_date_min: '2026-11-05', rows_date_max: '2026-11-20' }] },
  );
  assert.deepEqual(union1, { coverageStart: '2026-11-01', coverageEnd: '2026-11-28' });

  const union2 = registry.computeDefaultCoverageRange(
    { start: '2026-11-10', end: '2026-11-28' },
    { sheets: [{ date_start: '2026-10-20', date_end: '2026-11-25' }] },
  );
  assert.deepEqual(union2, { coverageStart: '2026-10-20', coverageEnd: '2026-11-28' });

  const fileOnly = registry.computeDefaultCoverageRange(null, {
    sheets: [{ date_start: '2026-11-02', date_end: '2026-11-18' }],
  });
  assert.deepEqual(fileOnly, { coverageStart: '2026-11-02', coverageEnd: '2026-11-18' });
});

test('finance_handlers.js: 权限分级隔离（订单/售后页仅允许导入与覆盖，利润分析/成本仍严格 first-party）与 coverage 字段转发', async () => {
  const calls = [];
  const uploads = [];
  const opened = [];
  const handlers = createFinanceMessageHandlers({
    bridge: {
      requestJson: async (p, o) => (calls.push([p, o]), { ok: true }),
      uploadMultipart: async (p, o) => (uploads.push([p, o]), { ok: true }),
    },
    openTab: async (url) => (opened.push(url), { id: 42 }),
    getExtensionPrefix: () => 'chrome-extension://ext123/',
  });

  const extSender = { url: 'chrome-extension://ext123/sidepanel/index.html' };
  const pddOrdersSender = {
    url: 'https://mms.pinduoduo.com/orders/list?tab=0',
    tab: { url: 'https://mms.pinduoduo.com/orders/list?tab=0' },
  };
  const pddRefundsSender = {
    url: 'https://mms.pinduoduo.com/aftersales/aftersale_list?msfrom=mms_sidenav',
    tab: { url: 'https://mms.pinduoduo.com/aftersales/aftersale_list?msfrom=mms_sidenav' },
  };
  const pddPublishSender = {
    url: 'https://mms.pinduoduo.com/goods/goods_add/index',
    tab: { url: 'https://mms.pinduoduo.com/goods/goods_add/index' },
  };
  const evilSender = { url: 'https://evil.example/', tab: { url: 'https://evil.example/' } };
  const evilIframeInOrders = {
    url: 'https://evil.example/iframe',
    tab: { url: 'https://mms.pinduoduo.com/orders/list?tab=0' },
  };

  assert.equal(isFirstPartyFinanceSender(pddOrdersSender, 'chrome-extension://ext123/'), false);
  assert.equal(isTrustedDatasourceSender(pddOrdersSender, 'chrome-extension://ext123/'), true);
  assert.equal(isTrustedDatasourceSender(pddRefundsSender, 'chrome-extension://ext123/'), true);
  assert.equal(isTrustedDatasourceSender(pddPublishSender, 'chrome-extension://ext123/'), false);
  assert.equal(isTrustedDatasourceSender(evilIframeInOrders, 'chrome-extension://ext123/'), false);

  // 1) DATASOURCES_COVERAGE 与 FINANCE_IMPORT_FILE 允许 first-party 与已登记订单/售后页
  await handlers[MSG.DATASOURCES_COVERAGE](
    { platform: 'pdd', shop_key: 'pdd:1', shop_name: '千万里户外运动', evil: 'drop' },
    pddOrdersSender,
  );
  assert.equal(calls[0][0], API_ENDPOINTS.datasourcesCoverage);
  assert.deepEqual(calls[0][1].query, { platform: 'pdd', shop_key: 'pdd:1', shop_name: '千万里户外运动' });

  await handlers[MSG.DATASOURCES_COVERAGE]({ platform: 'pdd' }, extSender);
  assert.equal(calls.length, 2);

  await handlers[MSG.FINANCE_IMPORT_FILE](
    {
      platform: 'pdd',
      shop_key: 'pdd:1',
      kind: 'refunds',
      filename: '售后列表.xlsx',
      fileBase64: 'UEsDBAo=',
      dry_run: false,
      coverage_start: '2026-11-01',
      coverage_end: '2026-11-28',
    },
    pddRefundsSender,
  );
  assert.equal(uploads[0][0], API_ENDPOINTS.financeImportFile);
  assert.equal(uploads[0][1].fields.kind, 'refunds');
  assert.equal(uploads[0][1].fields.coverage_start, '2026-11-01');
  assert.equal(uploads[0][1].fields.coverage_end, '2026-11-28');
  assert.equal(uploads[0][1].fields.dry_run, 'false');

  // 2) 拒绝第三方页面、发布页与订单页内的恶意 iframe
  for (const badSender of [evilSender, pddPublishSender, evilIframeInOrders]) {
    await assert.rejects(handlers[MSG.DATASOURCES_COVERAGE]({ platform: 'pdd' }, badSender), /仅允许扩展页面或已登记/);
    await assert.rejects(
      handlers[MSG.FINANCE_IMPORT_FILE]({ fileBase64: 'QQ==', filename: 'a.csv' }, badSender),
      /仅允许扩展页面或已登记/,
    );
  }

  // 3) 利润分析与成本配置在订单/售后页依然严格拒绝（仅限 first-party）
  for (const msgType of [
    MSG.FINANCE_OVERVIEW,
    MSG.FINANCE_ANALYSIS,
    MSG.FINANCE_COSTS_LIST,
    MSG.FINANCE_COST_SAVE,
    MSG.FINANCE_COST_DELETE,
    MSG.FINANCE_SHOP_DEFAULTS_SAVE,
    MSG.FINANCE_SHOPS_MERGE,
  ]) {
    await assert.rejects(handlers[msgType]({ cost_key: 'sku:1' }, pddOrdersSender), /仅允许扩展工作台/);
  }

  // 3b) first-party 调用 FINANCE_SHOPS_MERGE 正常转发，且严格先执行 onShopMerged 再广播 onDataUpdated
  const mergeEvents = [];
  const mergeHandlers = createFinanceMessageHandlers({
    bridge: {
      requestJson: async (endpoint, opts) => {
        mergeEvents.push(['bridge', endpoint, opts.body]);
        return {
          source_shop: { shop_key: 'tb:n_src', platform: 'tb', shop_name: '重复旧店', shop_id: 'old_1' },
          target_shop: { shop_key: 'tb:n_dst', platform: 'tb', shop_name: '旗舰主店', shop_id: 'main_1' },
          merged: { promo_records_moved: 3 },
        };
      },
    },
    getExtensionPrefix: () => 'chrome-extension://ext123/',
    onShopMerged: async (info) => {
      await new Promise((r) => setTimeout(r, 5));
      mergeEvents.push(['storage', info.platform, info.sourceShop.shop_key, info.targetShop.shop_key]);
    },
    onDataUpdated: (info) => {
      mergeEvents.push(['broadcast', info.kind, info.sourceShop.shop_name, info.targetShop.shop_name]);
    },
  });
  await mergeHandlers[MSG.FINANCE_SHOPS_MERGE](
    { source_shop_key: 'tb:n_src', target_shop_key: 'tb:n_dst' },
    extSender,
  );
  assert.deepEqual(mergeEvents, [
    ['bridge', API_ENDPOINTS.financeShopsMerge, { source_shop_key: 'tb:n_src', target_shop_key: 'tb:n_dst' }],
    ['storage', 'tb', 'tb:n_src', 'tb:n_dst'],
    ['broadcast', 'merge', '重复旧店', '旗舰主店'],
  ]);

  // 4) DATASOURCE_OPEN_PAGE 仅打开已登记入口 URL，忽略传入 url 并拒绝未知 ID
  const openRes = await handlers[MSG.DATASOURCE_OPEN_PAGE](
    { source_id: 'pdd.orders', url: 'https://evil.example/' },
    extSender,
  );
  assert.equal(openRes.url, 'https://mms.pinduoduo.com/orders/list?tab=0');
  assert.deepEqual(opened, ['https://mms.pinduoduo.com/orders/list?tab=0']);
  const openTbRefund = await handlers[MSG.DATASOURCE_OPEN_PAGE]({ source_id: 'tb.refunds' }, extSender);
  assert.equal(openTbRefund.url, 'https://myseller.taobao.com/home.htm/trade-platform/refund-list');
  const openTbOrders = await handlers[MSG.DATASOURCE_OPEN_PAGE]({ source_id: 'tb.orders' }, extSender);
  assert.equal(openTbOrders.url, 'https://myseller.taobao.com/home.htm/trade-platform/tp/sold');
  await assert.rejects(handlers[MSG.DATASOURCE_OPEN_PAGE]({ source_id: 'unknown.src' }, extSender), /未登记/);
});

test('service_worker.js: classifyTabContext 识别订单/售后页且保持发布页/素材空间/推广页原分类', () => {
  const pddOrders = classifyTabContext({ id: 1, url: 'https://mms.pinduoduo.com/orders/list?tab=0' });
  assert.equal(pddOrders.kind, 'datasource_page');
  assert.equal(pddOrders.platform, 'pdd');
  assert.equal(pddOrders.sourceId, 'pdd.orders');

  const pddRefunds = classifyTabContext({ id: 2, url: 'https://mms.pinduoduo.com/aftersales/aftersale_list?msfrom=mms_sidenav' });
  assert.equal(pddRefunds.kind, 'datasource_page');
  assert.equal(pddRefunds.sourceId, 'pdd.refunds');

  const tbOrders = classifyTabContext({ id: 3, url: 'https://myseller.taobao.com/home.htm/trade-platform/tp/sold' });
  assert.equal(tbOrders.kind, 'datasource_page');
  assert.equal(tbOrders.platform, 'tb');
  assert.equal(tbOrders.sourceId, 'tb.orders');

  const tbOrdersLegacy = classifyTabContext({ id: 31, url: 'https://trade.taobao.com/trade/itemlist/list_sold_items.htm' });
  assert.equal(tbOrdersLegacy.kind, 'datasource_page');
  assert.equal(tbOrdersLegacy.sourceId, 'tb.orders');

  const tbRefunds = classifyTabContext({ id: 4, url: 'https://myseller.taobao.com/home.htm/trade-platform/refund-list' });
  assert.equal(tbRefunds.kind, 'datasource_page');
  assert.equal(tbRefunds.platform, 'tb');
  assert.equal(tbRefunds.sourceId, 'tb.refunds');

  const tbRefundsLegacy = classifyTabContext({ id: 41, url: 'https://refund2.taobao.com/' });
  assert.equal(tbRefundsLegacy.kind, 'datasource_page');
  assert.equal(tbRefundsLegacy.sourceId, 'tb.refunds');

  assert.equal(classifyTabContext({ id: 5, url: 'https://mms.pinduoduo.com/goods/goods_add/index' }).kind, 'publish_page');
  assert.equal(classifyTabContext({ id: 6, url: 'https://mms.pinduoduo.com/material/upload' }).kind, 'material_space');
  const tbVideoSpace = classifyTabContext({
    id: 61,
    url: 'https://qn.taobao.com/home.htm/sucai-video/home?spm=a21dvs.23580594.0.0.3f062c1bOu9WdA',
  });
  assert.equal(tbVideoSpace.kind, 'material_space');
  assert.equal(tbVideoSpace.platform, 'tb');
  assert.equal(classifyTabContext({ id: 62, url: 'https://qn.taobao.com/home.htm/other/material-tip' }).kind, 'other');
  assert.equal(classifyTabContext({ id: 7, url: 'https://yingxiao.pinduoduo.com/tools/report/download' }).kind, 'promo_page');
});

test('datasource_hub.js: 渲染三类数据源（✓ / ● / ↻）、展开步骤链、打开入口与覆盖日期试算确认', () => {
  const opened = [];
  const toggled = [];
  const covChanges = [];
  let confirmed = 0;

  const hubState = createDatasourceHubState({
    platform: 'pdd',
    shopKey: 'pdd:n_1',
    expandedSourceId: 'pdd.orders',
    importSourceId: 'pdd.refunds',
    coverageStart: '2026-11-01',
    coverageEnd: '2026-11-28',
    data: {
      today: '2026-11-29',
      platform: 'pdd',
      shop_known: true,
      shops: [{ shop_key: 'pdd:n_1', platform: 'pdd', shop_name: '千万里户外运动' }],
      sources: [
        {
          id: 'pdd.promo',
          platform: 'pdd',
          kind: 'promo',
          label: '推广数据（汇总 + 商品）',
          settle_days: 15,
          scope: {
            today: '2026-11-29',
            status: 'up_to_date',
            missing_days: 0,
            stale_days: 0,
            fresh_unsettled_days: 7,
            recommended: null,
          },
          coverage: { days: 30, first_date: '2026-10-30', last_date: '2026-11-28', record_count: 120 },
        },
        {
          id: 'pdd.orders',
          platform: 'pdd',
          kind: 'orders',
          label: '订单明细（对账报表）',
          settle_days: 30,
          scope: {
            today: '2026-11-29',
            status: 'missing',
            missing_days: 5,
            stale_days: 0,
            recommended: { start: '2026-11-24', end: '2026-11-28', days: 5 },
          },
          coverage: { days: 23, first_date: '2026-11-01', last_date: '2026-11-23', record_count: 540 },
        },
        {
          id: 'pdd.refunds',
          platform: 'pdd',
          kind: 'refunds',
          label: '售后 / 退款明细',
          settle_days: 30,
          scope: {
            today: '2026-11-29',
            status: 'refresh',
            missing_days: 0,
            stale_days: 3,
            recommended: { start: '2026-11-26', end: '2026-11-28', days: 3 },
          },
          coverage: { days: 28, first_date: '2026-11-01', last_date: '2026-11-28', record_count: 42 },
        },
      ],
    },
    importPreview: {
      filename: '售后列表_20261129.xlsx',
      shop: { shop_name: '千万里户外运动' },
      totals: { received: 18, would_insert: 12, would_update: 6 },
      sheets: [
        {
          kind: 'refunds',
          kind_label: '售后/退款表',
          row_count: 18,
          would_insert: 12,
          would_update: 6,
          rows_date_min: '2026-11-05',
          rows_date_max: '2026-11-26',
        },
      ],
    },
  });

  const card = renderDatasourceHubCard({
    hubState,
    onOpenPage: (id) => opened.push(id),
    onToggleSteps: (id) => toggled.push(id),
    onCoverageChange: (k, v) => covChanges.push([k, v]),
    onConfirmImport: () => (confirmed += 1),
  });

  const text = card.textContent;
  assert.match(text, /📥 数据采集中心/);
  assert.match(text, /推广数据（汇总 \+ 商品）/);
  assert.match(text, /订单明细（对账报表）/);
  assert.match(text, /售后 \/ 退款明细/);
  // 三种明确二元状态徽标均出现
  assert.match(text, /✓ 无需采集/);
  assert.match(text, /● 需要采集/);
  assert.match(text, /↻ 需要刷新/);
  // 已有 / 需要明细
  assert.match(text, /已有：2026-11-01 ~ 2026-11-23（23 天 · 540 行）/);
  assert.match(text, /需要：建议 2026-11-24 ~ 2026-11-28（缺 5 天）/);
  // 展开的订单 7 步流程链与导出限制说明
  assert.match(text, /1 打开订单查询/);
  assert.match(text, /3 选时间与「对账报表」/);
  assert.match(text, /7 确认入库/);
  assert.match(text, /一次最多导出 3 个月/);
  // 财务试算区展示文件实际日期 + 可编辑覆盖区间
  assert.match(text, /文件日期 2026-11-05 ~ 2026-11-26/);
  assert.match(text, /本文件覆盖日期/);

  // 验证回调
  const openBtns = findAll(card, (n) => n.tagName === 'BUTTON' && n.textContent === '去采集');
  assert.equal(openBtns.length, 3);
  openBtns[1].dispatch('click');
  assert.deepEqual(opened, ['pdd.orders']);

  const collapseBtn = findAll(card, (n) => n.tagName === 'BUTTON' && n.textContent === '收起流程')[0];
  collapseBtn.dispatch('click');
  assert.deepEqual(toggled, ['']);

  const dateInputs = findAll(card, (n) => n.tagName === 'INPUT' && n.getAttribute('type') === 'date');
  assert.equal(dateInputs.length, 2);
  assert.equal(dateInputs[0].value, '2026-11-01');
  assert.equal(dateInputs[1].value, '2026-11-28');
  dateInputs[0].value = '2026-10-25';
  dateInputs[0].dispatch('change');
  assert.deepEqual(covChanges, [['coverageStart', '2026-10-25']]);

  const confirmBtn = findAll(card, (n) => n.tagName === 'BUTTON' && n.textContent === '确认入库 18 行')[0];
  confirmBtn.dispatch('click');
  assert.equal(confirmed, 1);

  assert.equal(deriveBinarySourceBadge(null).text, '待计算');
});

test('datasource_hub: 推广试算支持覆盖日期输入与 0 消耗空文件确认记录覆盖', () => {
  const covChanges = [];
  let confirmed = 0;
  const hubState = {
    platform: 'pdd',
    shopKey: 'pdd:shop1',
    shopMode: 'existing',
    manualShopName: '',
    importSourceId: 'pdd.promo',
    importMode: 'incremental',
    importLoading: false,
    importError: '',
    importPreview: {
      filename: '商品推广_分天数据_20261110至20261115.xlsx',
      shop: { shop_key: 'pdd:shop1', shop_name: '测试店' },
      totals: { accepted: 0, would_insert: 0, would_update: 0, skipped_settled: 0 },
      sheets: [{ dataset_label: '商品推广分天', summary: { would_insert: 0, would_update: 0, skipped_settled: 0 } }],
    },
    importResult: null,
    coverageStart: '2026-11-10',
    coverageEnd: '2026-11-15',
    data: {
      today: '2026-11-29',
      platform: 'pdd',
      shops: [{ shop_key: 'pdd:shop1', shop_name: '测试店' }],
      sources: [],
    },
  };
  const card = renderDatasourceHubCard({
    hubState,
    onCoverageChange: (k, v) => covChanges.push([k, v]),
    onConfirmImport: () => (confirmed += 1),
  });
  assert.match(card.textContent, /本文件覆盖日期（用于标记 0 消耗日已采）/);
  const dateInputs = findAll(card, (n) => n.tagName === 'INPUT' && n.getAttribute('type') === 'date');
  assert.equal(dateInputs.length, 2);
  assert.equal(dateInputs[0].value, '2026-11-10');
  assert.equal(dateInputs[1].value, '2026-11-15');
  dateInputs[0].value = '2026-11-08';
  dateInputs[0].dispatch('change');
  assert.deepEqual(covChanges, [['coverageStart', '2026-11-08']]);
  const confirmBtn = findAll(card, (n) => n.tagName === 'BUTTON' && n.textContent === '确认记录覆盖')[0];
  assert.ok(confirmBtn, '0 消耗推广文件填有覆盖区间时应允许确认记录覆盖');
  assert.equal(Boolean(confirmBtn.disabled), false);
  confirmBtn.dispatch('click');
  assert.equal(confirmed, 1);
});

test('finance_handlers: DATASOURCE_OPEN_PAGE saves target hint and commit notifies onDataUpdated', async () => {
  const hints = [];
  const updates = [];
  const bridge = {
    async requestJson() {
      return {};
    },
    async uploadMultipart(_p, opts) {
      return { shop: { shop_key: 'pdd:1' }, fields: opts.fields };
    },
  };
  const extSender = { url: 'chrome-extension://abcdefghijklmnop/dashboard/dashboard.html' };
  const handlers = createFinanceMessageHandlers({
    bridge,
    openTab: async (url) => ({ id: 9, url }),
    getExtensionPrefix: () => 'chrome-extension://abcdefghijklmnop/',
    saveTargetHint: async (h) => hints.push(h),
    onDataUpdated: async (u) => updates.push(u),
  });

  await handlers[MSG.DATASOURCE_OPEN_PAGE](
    {
      source_id: 'pdd.promo',
      suggested_start: '2026-10-31',
      suggested_end: '2026-11-20',
      shop_key: 'pdd:1',
      shop_name: '千万里户外运动',
    },
    extSender,
  );
  assert.equal(hints.length, 1);
  assert.equal(hints[0].source_id, 'pdd.promo');
  assert.equal(hints[0].start, '2026-10-31');
  assert.equal(hints[0].end, '2026-11-20');
  assert.equal(hints[0].shop_key, 'pdd:1');
  assert.equal(hints[0].shop_name, '千万里户外运动');

  // dry_run does NOT notify onDataUpdated
  await handlers[MSG.FINANCE_IMPORT_FILE](
    { platform: 'pdd', fileBase64: 'YWJj', filename: 'orders.csv', dry_run: true },
    extSender,
  );
  assert.equal(updates.length, 0);

  // real commit notifies onDataUpdated
  await handlers[MSG.FINANCE_IMPORT_FILE](
    { platform: 'pdd', fileBase64: 'YWJj', filename: 'orders.csv', kind: 'orders', dry_run: false },
    extSender,
  );
  assert.equal(updates.length, 1);
  assert.equal(updates[0].shopKey, 'pdd:1');
});

test('datasource_hub & finance_handlers: 淘宝千牛新路径可信发送方校验与万相台 4 天出数延迟提示渲染', () => {
  const prefix = 'chrome-extension://ext123/';
  assert.equal(
    isTrustedDatasourceSender(
      {
        url: 'https://myseller.taobao.com/home.htm/trade-platform/tp/sold',
        tab: { url: 'https://myseller.taobao.com/home.htm/trade-platform/tp/sold' },
      },
      prefix,
    ),
    true,
  );
  assert.equal(
    isTrustedDatasourceSender(
      {
        url: 'https://myseller.taobao.com/home.htm/trade-platform/refund-list',
        tab: { url: 'https://myseller.taobao.com/home.htm/trade-platform/refund-list' },
      },
      prefix,
    ),
    true,
  );
  assert.equal(
    isTrustedDatasourceSender(
      {
        url: 'https://myseller.taobao.com/home.htm/qn-home',
        tab: { url: 'https://myseller.taobao.com/home.htm/qn-home' },
      },
      prefix,
    ),
    false,
  );

  const hubState = createDatasourceHubState({
    platform: 'tb',
    shopKey: 'tb:n_1',
    data: {
      today: '2026-12-01',
      platform: 'tb',
      shop_known: true,
      shops: [{ shop_key: 'tb:n_1', platform: 'tb', shop_name: 'tb677295860823' }],
      sources: [
        {
          id: 'tb.promo',
          platform: 'tb',
          kind: 'promo',
          label: '推广数据（阿里妈妈万相台）',
          settle_days: 3,
          available_lag_days: 4,
          scope: {
            today: '2026-12-01',
            available_lag_days: 4,
            window: { start: '2026-10-29', end: '2026-11-27', days: 30 },
            status: 'up_to_date',
            missing_days: 0,
            stale_days: 0,
            fresh_unsettled_days: 0,
            recommended: null,
          },
          coverage: { days: 30, first_date: '2026-10-29', last_date: '2026-11-27', record_count: 60 },
        },
      ],
    },
  });
  const card = renderDatasourceHubCard({ hubState });
  assert.match(card.textContent, /✓ 无需采集/);
  assert.match(card.textContent, /平台延迟：最新可采至 2026-11-27，更近日期暂采不到属正常/);
});

test('manifest.json 与静态安全审计：source_bar 精确注入不碰撞发布/素材页，全模块零 innerHTML 与 Token 隔离', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, 'manifest.json'), 'utf8'));
  const sourceCs = manifest.content_scripts.find((cs) => cs.js.includes('content/datasource/source_bar.js'));
  assert.ok(sourceCs, 'manifest 应注册 content/datasource/source_bar.js');

  const mustMatch = [
    'https://mms.pinduoduo.com/orders/list?tab=0',
    'https://mms.pinduoduo.com/orders/exportExcel',
    'https://mms.pinduoduo.com/aftersales/aftersale_list?msfrom=mms_sidenav',
    'https://myseller.taobao.com/home.htm/trade-platform/tp/sold',
    'https://myseller.taobao.com/home.htm/trade-platform/tp/sold?tradeStatus=WAIT_SELLER_SEND_GOODS',
    'https://myseller.taobao.com/home.htm/trade-platform/refund-list',
    'https://trade.taobao.com/trade/itemlist/list_sold_items.htm',
    'https://refund2.taobao.com/index.htm',
  ];
  for (const url of mustMatch) {
    assert.ok(
      sourceCs.matches.some((p) => matchChromePattern(p, url)),
      `source_bar 应注入到 ${url}`,
    );
  }

  const mustNotMatch = [
    'https://mms.pinduoduo.com/goods/goods_add/index',
    'https://mms.pinduoduo.com/goods/category',
    'https://mms.pinduoduo.com/material/upload',
    'https://mms.pinduoduo.com/home',
    'https://myseller.taobao.com/home.htm/qn-home',
  ];
  for (const url of mustNotMatch) {
    assert.ok(
      !sourceCs.matches.some((p) => matchChromePattern(p, url)),
      `source_bar 严禁注入到 ${url}（避免与 publish_bar / material_bar 碰撞）`,
    );
  }

  const war = manifest.web_accessible_resources[0];
  assert.ok(war.resources.includes('shared/datasources/*.js'));
  assert.ok(war.resources.includes('content/datasource/*.js'));
  assert.ok(war.matches.includes('https://myseller.taobao.com/*'));
  assert.ok(war.matches.includes('https://trade.taobao.com/*'));
  assert.ok(war.matches.includes('https://refund2.taobao.com/*'));

  // 零 innerHTML 与 Token 隔离静态扫描（涵盖本次全部新增与修改 JS 文件）
  const files = [
    'shared/datasources/registry.js',
    'content/datasource/source_bar.js',
    'sidepanel/datasource_hub.js',
    'sidepanel/sidepanel.js',
    'shared/protocol.js',
    'background/finance_handlers.js',
    'background/service_worker.js',
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(EXT_ROOT, rel), 'utf8');
    assert.ok(!/\.innerHTML\s*=/.test(src), `${rel} 不得使用 innerHTML`);
    if (rel !== 'background/service_worker.js') {
      assert.ok(!/X-Ext-Token|bridgeToken/.test(src) || rel === 'shared/protocol.js', `${rel} 不得接触本地配对 Token`);
    }
  }
});
