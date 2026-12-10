/**
 * 经营利润与退货分析（方案 C）扩展端单测：SW 权限隔离 + Dashboard 视图渲染 + 零 innerHTML 安全审计。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  }
  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }
  get textContent() {
    return this.childNodes.map((n) => n.textContent).join('');
  }
  setAttribute(k, v) {
    if (k === 'class') this.className = String(v);
    else this.attrs.set(k, String(v));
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

const { MSG, API_ENDPOINTS } = await import('../shared/protocol.js');
const { createFinanceMessageHandlers } = await import('../background/finance_handlers.js');
const { createProfitAnalyticsState, renderProfitAnalyticsView } = await import('../dashboard/components/profit_analytics.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');

test('SW 经营利润处理器：严禁第三方网页调用，正确转发查询、保存成本与文件导入', async () => {
  const calls = [];
  const uploads = [];
  const handlers = createFinanceMessageHandlers({
    bridge: {
      requestJson: async (p, o) => (calls.push([p, o]), { ok: true }),
      uploadMultipart: async (p, o) => (uploads.push([p, o]), { ok: true }),
    },
    getExtensionPrefix: () => 'chrome-extension://ext123/',
  });

  await assert.rejects(
    handlers[MSG.FINANCE_OVERVIEW]({}, { url: 'https://evil.example/', tab: { url: 'https://evil.example/' } }),
    /仅允许扩展工作台/,
  );

  const extSender = { url: 'chrome-extension://ext123/dashboard/dashboard.html' };
  await handlers[MSG.FINANCE_ANALYSIS]({ shop_key: 'pdd:1', start: '2026-11-21', end: '2026-11-27', evil: 'x' }, extSender);
  assert.equal(calls[0][0], API_ENDPOINTS.financeAnalysis);
  assert.deepEqual(calls[0][1].query, { shop_key: 'pdd:1', start: '2026-11-21', end: '2026-11-27' });

  await handlers[MSG.FINANCE_COST_DELETE]({ cost_key: 'sku:BCT0212/M' }, extSender);
  assert.equal(calls[1][0], API_ENDPOINTS.financeCosts);
  assert.equal(calls[1][1].method, 'DELETE');
  assert.deepEqual(calls[1][1].query, { cost_key: 'sku:BCT0212/M' });

  await handlers[MSG.FINANCE_IMPORT_FILE](
    { platform: 'pdd', shop_key: 'pdd:1', filename: 'orders.xlsx', fileBase64: 'UEsDBAo=', dry_run: true },
    extSender,
  );
  assert.equal(uploads[0][0], API_ENDPOINTS.financeImportFile);
  assert.equal(uploads[0][1].fields.dry_run, 'true');

  await assert.rejects(
    handlers[MSG.FINANCE_REGIONS]({ shop_key: 'pdd:1' }, { url: 'https://evil.example/' }),
    /仅允许扩展工作台/,
  );
  await handlers[MSG.FINANCE_REGIONS](
    { shop_key: 'pdd:1', start: '2026-12-01', end: '2026-12-08', level: 'city', province: '浙江省', item_id: '1031577400251', evil: 'x' },
    extSender,
  );
  assert.equal(calls[2][0], API_ENDPOINTS.financeRegions);
  assert.deepEqual(calls[2][1].query, {
    shop_key: 'pdd:1',
    start: '2026-12-01',
    end: '2026-12-08',
    level: 'city',
    province: '浙江省',
    item_id: '1031577400251',
  });
});

test('经营利润工作台视图：渲染 KPI、单品退货率与利润、缺成本提醒与快捷配成本回调', () => {
  let quickEdited = null;
  const ps = createProfitAnalyticsState({
    shopKey: 'pdd:n_abc',
    overview: {
      shops: [{ shop_key: 'pdd:n_abc', platform: 'pdd', shop_name: '千万里户外运动' }],
      imports: [],
    },
    analysis: {
      platform: 'pdd',
      range: { start: '2026-11-21', end: '2026-11-27' },
      summary: {
        total_orders: 10,
        shipped_orders: 8,
        gross_gmv: 1000,
        effective_gmv: 900,
        net_sales: 800,
        total_refund_amount: 200,
        total_refund_rate: 0.2,
        pre_ship_refund_orders: 1,
        pre_ship_refund_amount: 100,
        pre_ship_refund_rate: 0.1,
        post_ship_return_orders: 2,
        post_ship_completed_orders: 1,
        post_ship_pending_orders: 1,
        post_ship_pending_amount: 50,
        post_ship_return_amount: 100,
        post_ship_return_rate: 0.2222,
        include_pending_refunds: true,
        total_promo_cost: 160,
        item_promo_cost: 120,
        unallocated_promo_cost: 40,
        site_promo_ratio: 0.2,
        goods_cost: 300,
        estimated_profit: 290,
        profit_margin: 0.3625,
        missing_cost_count: 1,
        has_refund_table: true,
      },
      items: [
        {
          item_id: '1031577400251',
          item_name: '车前包',
          sku_codes: ['BCT0212-BK'],
          primary_cost_key: 'sku:BCT0212-BK',
          total_orders: 10,
          effective_orders: 9,
          net_qty: 7,
          gross_gmv: 1000,
          effective_gmv: 900,
          net_sales: 800,
          total_refund_amount: 200,
          pre_ship_refund_orders: 1,
          pre_ship_refund_rate: 0.1,
          post_ship_return_orders: 2,
          post_ship_completed_orders: 1,
          post_ship_pending_orders: 1,
          post_ship_return_amount: 100,
          post_ship_return_rate: 0.2222,
          promo_cost: 120,
          promo_roi: 5.0,
          site_promo_ratio: 0.15,
          goods_cost: 300,
          shipping_cost: 40,
          return_shipping_cost: 3,
          platform_fee: 8,
          estimated_profit: 329,
          profit_margin: 0.4112,
          breakeven_roi: 1.78,
          cost_complete: false,
        },
      ],
      missing_costs: [{ cost_key: 'sku:BCT0212-BK', label: '车前包', orders: 10, gross_gmv: 1000 }],
      top_refund_reasons: [{ reason: '尺寸不合适', count: 1 }],
    },
  });

  let marginSaved = null;
  let filterPatched = null;
  const view = renderProfitAnalyticsView({
    state: ps,
    callbacks: {
      onTabChange: () => {},
      onSortChange: () => {},
      onFilterChange: (patch) => (filterPatched = patch),
      onRefresh: () => {},
      onMarginRateChange: (pct) => (marginSaved = pct),
      onQuickEditCost: (it) => (quickEdited = it),
    },
  });
  const text = view.textContent;
  assert.match(text, /经营驾驶舱 · 利润与退货/);
  assert.match(text, /千万里户外运动/);
  assert.match(text, /22\.2%/);
  assert.match(text, /已退 1 \+ 在途 1/);
  assert.match(text, /已剔除秒退 1 单/);
  assert.match(text, /全站费比 20\.0%/);
  assert.match(text, /未拆分到单品的推广花费/);
  assert.match(text, /尺寸不合适/);
  assert.match(text, /按40%毛利估算/);
  const pendingCb = findAll(view, (n) => n.tagName === 'INPUT' && n.attrs.get('aria-label') === '含在途退货')[0];
  assert.ok(pendingCb, '应渲染含在途退货开关');
  pendingCb.checked = false;
  pendingCb.dispatch('change');
  assert.deepEqual(filterPatched, { includePendingRefunds: false });
  const marginInput = findAll(view, (n) => n.tagName === 'INPUT' && n.attrs.get('aria-label') === '默认毛利率百分比')[0];
  assert.equal(marginInput.attrs.get('value'), '40');
  // 清空输入框不应误保存为 0% 毛利
  marginInput.value = '';
  marginInput.dispatch('change');
  assert.equal(marginSaved, null);
  marginInput.value = '35';
  marginInput.dispatch('change');
  assert.equal(marginSaved, 35);
  const btn = findAll(view, (n) => n.tagName === 'BUTTON' && n.textContent === '配成本')[0];
  btn.dispatch('click');
  assert.equal(quickEdited?.item_id, '1031577400251');
});

test('经营利润工作台视图：时间选中强调色（快捷预设命中 vs 自定义区间）', () => {
  const baseOverview = {
    today: '2026-11-30',
    shops: [{ shop_key: 'pdd:n_abc', platform: 'pdd', shop_name: '千万里户外运动' }],
    imports: [],
  };
  const noopCallbacks = {
    onTabChange: () => {},
    onSortChange: () => {},
    onFilterChange: () => {},
    onRefresh: () => {},
    onQuickDatePreset: () => {},
  };

  // 1) 命中近14天预设
  const presetView = renderProfitAnalyticsView({
    state: createProfitAnalyticsState({
      shopKey: 'pdd:n_abc',
      startDate: '2026-11-16',
      endDate: '2026-11-29',
      overview: baseOverview,
    }),
    callbacks: noopCallbacks,
  });
  const btn14 = findAll(presetView, (n) => n.tagName === 'BUTTON' && n.textContent === '近14天')[0];
  const btn7 = findAll(presetView, (n) => n.tagName === 'BUTTON' && n.textContent === '近7天')[0];
  assert.ok(btn14.className.includes('is-active'), '近14天按钮应带 is-active 强调色');
  assert.equal(btn14.attrs.get('aria-pressed'), 'true');
  assert.ok(!btn7.className.includes('is-active'));
  const presetInputs = findAll(presetView, (n) => n.tagName === 'INPUT' && n.attrs.get('type') === 'date');
  assert.equal(presetInputs.length, 2);
  assert.ok(presetInputs.every((inp) => !inp.className.includes('is-active')));

  // 2) 自定义日期区间（如 08/30 ~ 11/29）
  const customView = renderProfitAnalyticsView({
    state: createProfitAnalyticsState({
      shopKey: 'pdd:n_abc',
      startDate: '2026-08-30',
      endDate: '2026-11-29',
      overview: baseOverview,
    }),
    callbacks: noopCallbacks,
  });
  const customBtns = findAll(customView, (n) => n.tagName === 'BUTTON' && n.className.includes('ana-preset-btn'));
  assert.equal(customBtns.length, 4);
  assert.ok(customBtns.every((b) => !b.className.includes('is-active') && b.attrs.get('aria-pressed') === 'false'));
  const customInputs = findAll(customView, (n) => n.tagName === 'INPUT' && n.attrs.get('type') === 'date');
  assert.equal(customInputs.length, 2);
  assert.ok(customInputs.every((inp) => inp.className.includes('is-active')), '自定义区间起止日期输入框应带 is-active 强调色');
});

test('经营利润工作台视图：待发单数展示、混合成本文案与跨天口径错配告警', () => {
  const ps = createProfitAnalyticsState({
    shopKey: 'pdd:n_abc',
    startDate: '2026-12-02',
    endDate: '2026-12-08',
    overview: {
      shops: [{ shop_key: 'pdd:n_abc', platform: 'pdd', shop_name: '千万里户外运动' }],
      imports: [],
    },
    completeness: {
      level: 'severe',
      range_start: '2026-12-02',
      range_end: '2026-12-08',
      blocking_reason: '核心数据源覆盖不足：订单数据覆盖率仅 43%',
      gaps: [
        {
          id: 'g1',
          source: 'orders',
          kind: 'orders_missing',
          missing_days: 4,
          text: '订单数据缺 2026-12-05 ~ 2026-12-08（共 4 天）',
          action_source_id: 'pdd.orders',
        },
      ],
    },
    analysis: {
      platform: 'pdd',
      range: { start: '2026-12-02', end: '2026-12-08' },
      summary: {
        total_orders: 10,
        effective_orders: 6,
        shipped_orders: 4,
        unshipped_orders: 2,
        pre_ship_refund_orders: 4,
        pre_ship_refund_rate: 0.4,
        effective_gmv: 1048.67,
        net_sales: 804.18,
        post_ship_return_orders: 1,
        post_ship_return_amount: 244.49,
        post_ship_return_rate: 0.25,
        total_promo_cost: 1539.8,
        item_promo_cost: 1539.8,
        site_promo_ratio: 1.915,
        goods_cost: 417,
        estimated_profit: -1215.17,
        profit_margin: -1.511,
        cost_mode: 'mixed',
        missing_cost_count: 2,
        default_gross_margin_rate: 0.4,
        has_refund_table: true,
      },
      items: [],
      missing_costs: [],
      top_refund_reasons: [],
    },
  });

  const view = renderProfitAnalyticsView({
    state: ps,
    callbacks: {
      onTabChange: () => {},
      onSortChange: () => {},
      onFilterChange: () => {},
      onRefresh: () => {},
    },
  });
  const text = view.textContent;
  assert.match(text, /有效 6 单（已发 4 \/ 待发 2）· 已剔除秒退 4 单/);
  assert.match(text, /采购 ¥417\.00（2 款按 40% 毛利估）/);
  assert.match(text, /口径错配·仅供参考/);
  assert.match(text, /缺 4 天订单，跨天核算仅供参考/);
  const badges = findAll(view, (n) => n.className === 'profit-kpi-badge');
  assert.equal(badges.length, 2, '推广费比与估算净利两张卡片应展示口径错配徽标');
});

test('地域分析 Tab：渲染省市区 KPI、双轨对比条、未识别地区汇总行与下钻/平铺交互', () => {
  let lastQueryPatch = null;
  let lastLocalPatch = null;
  const ps = createProfitAnalyticsState({
    tab: 'region',
    shopKey: 'pdd:n_abc',
    startDate: '2026-12-01',
    endDate: '2026-12-08',
    overview: {
      shops: [{ shop_key: 'pdd:n_abc', platform: 'pdd', shop_name: '千万里户外运动' }],
      imports: [],
    },
    regionData: {
      filter: { level: 'province', province: '', city: '', item_id: '' },
      coverage: {
        total_orders: 100,
        effective_orders: 90,
        matched_orders: 95,
        unmatched_orders: 5,
        coverage_rate: 0.95,
        provinces_count: 18,
        cities_count: 52,
        districts_count: 110,
      },
      kpis: {
        top_sales_region: { name: '浙江省', effective_gmv: 6200, sales_share: 0.31, effective_orders: 26 },
        high_return_count: 1,
        high_return_min_orders: 3,
        top_aov_region: { name: '上海市', avg_order_value: 268.5, effective_orders: 8 },
      },
      rows: [
        {
          region_key: '浙江省',
          name: '浙江省',
          province: '浙江省',
          city: '',
          district: '',
          level: 'province',
          drillable: true,
          child_count: 6,
          total_orders: 30,
          effective_orders: 26,
          shipped_orders: 25,
          unshipped_orders: 1,
          net_qty: 23,
          sales_share: 0.31,
          effective_gmv: 6200,
          net_sales: 5400,
          avg_order_value: 238.46,
          pre_ship_refund_orders: 4,
          pre_ship_refund_rate: 0.1333,
          pre_ship_refund_amount: 800,
          post_ship_return_orders: 5,
          post_ship_return_rate: 0.2,
          post_ship_return_amount: 800,
          top_refund_reason: { reason: '尺寸不合适', count: 3 },
          top_item: { item_id: '1031577400251', item_name: 'BCT0212车前包', effective_orders: 20, effective_gmv: 4889.8 },
        },
      ],
      unmatched_row: {
        region_key: '__unmatched__',
        name: '未识别地区',
        level: 'unmatched',
        drillable: false,
        child_count: 0,
        total_orders: 5,
        effective_orders: 5,
        shipped_orders: 5,
        net_qty: 5,
        sales_share: 0.05,
        effective_gmv: 1000,
        net_sales: 1000,
        pre_ship_refund_orders: 0,
        pre_ship_refund_rate: 0,
        pre_ship_refund_amount: 0,
        post_ship_return_orders: 0,
        post_ship_return_rate: 0,
        post_ship_return_amount: 0,
        top_refund_reason: null,
        top_item: null,
      },
      item_options: [{ item_id: '1031577400251', item_name: 'BCT0212车前包', effective_orders: 20, effective_gmv: 4889.8 }],
    },
  });

  const view = renderProfitAnalyticsView({
    state: ps,
    callbacks: {
      onTabChange: () => {},
      onSortChange: () => {},
      onFilterChange: () => {},
      onRefresh: () => {},
      onRegionQueryChange: (p) => (lastQueryPatch = p),
      onRegionLocalChange: (p) => (lastLocalPatch = p),
    },
  });
  const text = view.textContent;
  assert.match(text, /覆盖省 \/ 市 \/ 区/);
  assert.match(text, /18 省 · 52 市/);
  assert.match(text, /已识别地区订单 95\.0%/);
  assert.match(text, /浙江省/);
  assert.match(text, /尺寸不合适 \(3\)/);
  assert.match(text, /未识别地区/);

  const drillBtn = findAll(view, (n) => n.tagName === 'BUTTON' && n.className === 'region-drill-btn')[0];
  assert.ok(drillBtn, '省份行应支持点击下钻');
  drillBtn.dispatch('click');
  assert.deepEqual(lastQueryPatch, {
    regionMode: 'drill',
    regionLevel: 'city',
    regionProvince: '浙江省',
    regionCity: '',
  });

  const flatDistBtn = findAll(view, (n) => n.tagName === 'BUTTON' && n.textContent === '全量看区')[0];
  assert.ok(flatDistBtn, '应渲染全量看区按钮');
  flatDistBtn.dispatch('click');
  assert.deepEqual(lastQueryPatch, {
    regionMode: 'flat',
    regionLevel: 'district',
    regionProvince: '',
    regionCity: '',
  });

  const searchInp = findAll(view, (n) => n.tagName === 'INPUT' && n.attrs.get('aria-label') === '搜索省市区名称')[0];
  searchInp.value = '浙江';
  searchInp.dispatch('input');
  assert.deepEqual(lastLocalPatch, { regionSearch: '浙江' });
});

test('成本与费率 Tab：支持店铺 → 商品 → 多选 SKU 级联配置与手动模式切换', async () => {
  // 1) SW cost-catalog 处理器权限隔离与路径转发校验
  const calls = [];
  const handlers = createFinanceMessageHandlers({
    bridge: {
      requestJson: async (p, o) => {
        calls.push({ p, o });
        return { shop: { shop_key: 'pdd:n_abc' }, items: [] };
      },
      uploadMultipart: async () => ({}),
    },
    getExtensionPrefix: () => 'chrome-extension://ext123/',
  });
  await assert.rejects(
    handlers[MSG.FINANCE_COST_CATALOG]({ shop_key: 'pdd:n_abc' }, { url: 'https://evil.example/' }),
    /仅允许扩展工作台/,
  );
  const extSender = { url: 'chrome-extension://ext123/dashboard/dashboard.html' };
  const catRes = await handlers[MSG.FINANCE_COST_CATALOG]({ shop_key: 'pdd:n_abc', evil: 'x' }, extSender);
  assert.equal(catRes.shop.shop_key, 'pdd:n_abc');
  assert.equal(calls[0].p, API_ENDPOINTS.financeCostCatalog);
  assert.deepEqual(calls[0].o.query, { shop_key: 'pdd:n_abc' });

  // 2) 级联 UI 渲染与交互：选店 → 选品 → 多选 SKU → 设置成本与运费
  const ps = createProfitAnalyticsState({
    tab: 'costs',
    shopKey: 'pdd:n_abc',
    costCatalogShopKey: 'pdd:n_abc',
    costSelectedItemId: '1031577400251',
    costSelectedSkuKeys: ['sku:BCT0212-BK', 'sku:BCT0212-GN'],
    overview: {
      shops: [
        { shop_key: 'pdd:n_abc', platform: 'pdd', shop_name: '千万里户外运动' },
        { shop_key: 'tb:n_xyz', platform: 'tb', shop_name: '犀牛漫步骑行馆' },
      ],
      imports: [],
    },
    costCatalog: {
      shop: { shop_key: 'pdd:n_abc', platform: 'pdd', shop_name: '千万里户外运动', default_shipping_cost: 3 },
      platform: 'pdd',
      items: [
        {
          item_id: '1031577400251',
          item_name: 'Rhinowalk犀牛车前包',
          platform: 'pdd',
          orders: 12,
          gmv: 1200,
          sku_count: 3,
          configured_sku_count: 1,
          skus: [
            {
              cost_key: 'sku:BCT0212-BK',
              sku_code: 'BCT0212-BK',
              sku_spec: '黑色 1L',
              is_item_level: false,
              orders: 5,
              gmv: 500,
              configured: false,
              direct_configured: false,
              inherited_from_item: false,
              current_cost: null,
            },
            {
              cost_key: 'sku:BCT0212-GN',
              sku_code: 'BCT0212-GN',
              sku_spec: '绿色 1L',
              is_item_level: false,
              orders: 4,
              gmv: 400,
              configured: false,
              direct_configured: false,
              inherited_from_item: false,
              current_cost: null,
            },
            {
              cost_key: 'sku:BCT0212-KH',
              sku_code: 'BCT0212-KH',
              sku_spec: '卡其 1L',
              is_item_level: false,
              orders: 3,
              gmv: 300,
              configured: true,
              direct_configured: true,
              inherited_from_item: false,
              current_cost: { unit_cost: 45, shipping_cost: 7, platform_fee_rate: null },
            },
          ],
        },
      ],
    },
  });

  let pickedShop = null;
  let pickedItem = null;
  let toggledSku = null;
  let batchSelected = null;
  let manualToggled = false;
  let saveClicked = false;

  const view = renderProfitAnalyticsView({
    state: ps,
    callbacks: {
      onTabChange: () => {},
      onSortChange: () => {},
      onFilterChange: () => {},
      onRefresh: () => {},
      onDefaultsChange: () => {},
      onSaveDefaults: () => {},
      onCostFormChange: () => {},
      onCostCatalogShopChange: (v) => (pickedShop = v),
      onCostItemSelect: (v) => (pickedItem = v),
      onCostSkuToggle: (k) => (toggledSku = k),
      onCostSkuSelectBatch: (ks) => (batchSelected = ks),
      onCostManualModeToggle: () => (manualToggled = true),
      onSaveCost: () => (saveClicked = true),
    },
  });

  const text = view.textContent;
  assert.match(text, /选择店铺/);
  assert.match(text, /选择商品/);
  assert.match(text, /选择 SKU（支持多选批量写入）/);
  assert.match(text, /黑色 1L/);
  assert.match(text, /卡其 1L/);
  assert.match(text, /已配 ¥45\.00 · 运 ¥7\.00/);
  assert.match(text, /批量保存已选 2 个 SKU 的成本与运费/);

  const shopSelect = findAll(view, (n) => n.tagName === 'SELECT' && n.attrs.get('aria-label') === '成本配置店铺')[0];
  shopSelect.value = 'tb:n_xyz';
  shopSelect.dispatch('change');
  assert.equal(pickedShop, 'tb:n_xyz');

  const itemSelect = findAll(view, (n) => n.tagName === 'SELECT' && n.attrs.get('aria-label') === '选择商品')[0];
  itemSelect.value = '1031577400251';
  itemSelect.dispatch('change');
  assert.equal(pickedItem, '1031577400251');

  const allBtn = findAll(view, (n) => n.tagName === 'BUTTON' && n.textContent === '全选 (3)')[0];
  allBtn.dispatch('click');
  assert.deepEqual(batchSelected, ['sku:BCT0212-BK', 'sku:BCT0212-GN', 'sku:BCT0212-KH']);

  const missBtn = findAll(view, (n) => n.tagName === 'BUTTON' && n.textContent === '仅选未配置 (2)')[0];
  missBtn.dispatch('click');
  assert.deepEqual(batchSelected, ['sku:BCT0212-BK', 'sku:BCT0212-GN']);

  const firstCb = findAll(
    view,
    (n) => n.tagName === 'INPUT' && n.attrs.get('type') === 'checkbox' && String(n.attrs.get('aria-label') || '').startsWith('选择 SKU'),
  )[0];
  firstCb.dispatch('change');
  assert.equal(toggledSku, 'sku:BCT0212-BK');

  const saveBtn = findAll(view, (n) => n.tagName === 'BUTTON' && n.textContent.includes('批量保存已选 2 个 SKU'))[0];
  saveBtn.dispatch('click');
  assert.equal(saveClicked, true);

  const manualBtn = findAll(view, (n) => n.tagName === 'BUTTON' && n.textContent === '手动输入编码 / 商品 ID')[0];
  manualBtn.dispatch('click');
  assert.equal(manualToggled, true);
});

test('经营驾驶舱一级目录重构：总体/销售/售后三主目录 + 地域下沉为销售/售后二级专版 + 工具区分离', () => {
  const sharedOverview = {
    shops: [{ shop_key: 'pdd:n_abc', platform: 'pdd', shop_name: '千万里户外运动' }],
    imports: [],
  };
  const sharedAnalysis = {
    platform: 'pdd',
    range: { start: '2026-12-01', end: '2026-12-09' },
    summary: {
      total_orders: 100,
      effective_orders: 90,
      shipped_orders: 88,
      effective_gmv: 9000,
      net_sales: 7200,
      post_ship_return_orders: 18,
      post_ship_completed_orders: 16,
      post_ship_pending_orders: 2,
      post_ship_return_amount: 1800,
      post_ship_return_rate: 0.2045,
      pre_ship_refund_orders: 10,
      pre_ship_refund_rate: 0.1,
      total_promo_cost: 1500,
      item_promo_cost: 1200,
      unallocated_promo_cost: 300,
      site_promo_ratio: 0.2083,
      goods_cost: 3000,
      estimated_profit: 1200,
      profit_margin: 0.1667,
      missing_cost_count: 5,
      has_refund_table: true,
    },
    items: [
      {
        item_id: '1031577400251',
        item_name: 'BCT0212车前包',
        sku_codes: ['BCT0212-BK'],
        total_orders: 50,
        effective_orders: 45,
        net_qty: 35,
        gross_gmv: 5000,
        effective_gmv: 4500,
        net_sales: 3600,
        pre_ship_refund_orders: 5,
        pre_ship_refund_rate: 0.1,
        post_ship_return_orders: 10,
        post_ship_completed_orders: 9,
        post_ship_pending_orders: 1,
        post_ship_return_amount: 900,
        post_ship_return_rate: 0.2222,
        promo_cost: 800,
        promo_roi: 5.62,
        site_promo_ratio: 0.2222,
        goods_cost: 1500,
        shipping_cost: 135,
        return_shipping_cost: 30,
        platform_fee: 27,
        estimated_profit: 800,
        profit_margin: 0.2222,
        breakeven_roi: 2.1,
        cost_complete: false,
      },
    ],
    missing_costs: [],
    top_refund_reasons: [
      { reason: '尺寸不合适', count: 12 },
      { reason: '不想要了', count: 6 },
    ],
  };
  const sharedRegionData = {
    filter: { level: 'province', province: '', city: '', item_id: '' },
    coverage: {
      total_orders: 100,
      effective_orders: 90,
      matched_orders: 96,
      unmatched_orders: 4,
      coverage_rate: 0.96,
      provinces_count: 15,
      cities_count: 42,
      districts_count: 90,
    },
    kpis: {
      top_sales_region: { name: '浙江省', effective_gmv: 3200, sales_share: 0.3556, effective_orders: 32 },
      high_return_count: 1,
      high_return_min_orders: 3,
      top_aov_region: { name: '上海市', avg_order_value: 145, effective_orders: 10 },
    },
    rows: [
      {
        name: '浙江省',
        province: '浙江省',
        drillable: true,
        child_count: 6,
        effective_orders: 32,
        shipped_orders: 32,
        net_qty: 24,
        sales_share: 0.3556,
        effective_gmv: 3200,
        net_sales: 2400,
        avg_order_value: 100,
        pre_ship_refund_orders: 3,
        pre_ship_refund_rate: 0.0857,
        pre_ship_refund_amount: 300,
        post_ship_return_orders: 8,
        post_ship_return_rate: 0.25,
        post_ship_return_amount: 800,
        top_refund_reason: { reason: '尺寸不合适', count: 5 },
        top_item: { item_id: '1031577400251', item_name: 'BCT0212车前包', effective_orders: 20, effective_gmv: 2000 },
      },
    ],
    unmatched_row: null,
    item_options: [{ item_id: '1031577400251', item_name: 'BCT0212车前包', effective_orders: 45, effective_gmv: 4500 }],
  };

  let tabSwitched = null;
  let subSwitched = null;
  const cbs = {
    onTabChange: (t) => (tabSwitched = t),
    onSubTabChange: (p, k) => (subSwitched = [p, k]),
    onSortChange: () => {},
    onFilterChange: () => {},
    onRefresh: () => {},
    onQuickEditCost: () => {},
    onGenerateAiSummary: () => {},
    onAskAiDetail: () => {},
  };

  // 1) 总体情况：仅 3 个一级主目录（总体情况 / 销售情况 / 售后情况）+ 右侧工具按钮带待配角标 + 无 🤖 emoji
  const ovView = renderProfitAnalyticsView({
    state: createProfitAnalyticsState({
      tab: 'overview',
      shopKey: 'pdd:n_abc',
      overview: sharedOverview,
      analysis: sharedAnalysis,
    }),
    callbacks: cbs,
  });
  const primaryTabs = findAll(ovView, (n) => n.tagName === 'BUTTON' && n.className.includes('profit-primary-tab'));
  assert.deepEqual(
    primaryTabs.map((b) => b.textContent),
    ['总体情况', '销售情况', '售后情况'],
  );
  assert.doesNotMatch(ovView.textContent, /🤖/);
  const utilBadges = findAll(ovView, (n) => n.className === 'profit-util-badge');
  assert.equal(utilBadges[0]?.textContent, '5');
  primaryTabs[1].dispatch('click');
  assert.equal(tabSwitched, 'sales');

  // 2) 销售情况 -> 按省市区分布：聚焦销售占比与客单价，不混入售后高频退货原因列
  const salesRegionView = renderProfitAnalyticsView({
    state: createProfitAnalyticsState({
      tab: 'sales',
      salesSubTab: 'region',
      shopKey: 'pdd:n_abc',
      overview: sharedOverview,
      analysis: sharedAnalysis,
      regionData: sharedRegionData,
    }),
    callbacks: cbs,
  });
  const salesSubBtns = findAll(salesRegionView, (n) => n.className.includes('profit-sub-btn'));
  assert.deepEqual(
    salesSubBtns.map((b) => b.textContent),
    ['按商品销售', '按省市区分布', '推广日报诊断'],
  );
  salesSubBtns[2].dispatch('click');
  assert.deepEqual(subSwitched, ['sales', 'promo']);
  assert.match(salesRegionView.textContent, /省销售占比排行/);
  assert.match(salesRegionView.textContent, /均单客单价/);
  assert.doesNotMatch(salesRegionView.textContent, /高频退货原因/);

  // 3) 售后情况 -> 按省市区退货：展示横向退货原因分布条 + 售后专版省市区退货预警表
  const afterRegionView = renderProfitAnalyticsView({
    state: createProfitAnalyticsState({
      tab: 'aftersales',
      aftersalesSubTab: 'region',
      shopKey: 'pdd:n_abc',
      overview: sharedOverview,
      analysis: sharedAnalysis,
      regionData: sharedRegionData,
    }),
    callbacks: cbs,
  });
  const afterSubBtns = findAll(afterRegionView, (n) => n.className.includes('profit-sub-btn'));
  assert.deepEqual(
    afterSubBtns.map((b) => b.textContent),
    ['按商品退货', '按省市区退货'],
  );
  afterSubBtns[0].dispatch('click');
  assert.deepEqual(subSwitched, ['aftersales', 'items']);
  assert.match(afterRegionView.textContent, /主要退货原因分布/);
  assert.match(afterRegionView.textContent, /省发货后退货率预警排行/);
  assert.match(afterRegionView.textContent, /省售后退货明细/);
  assert.match(afterRegionView.textContent, /高频退货原因/);
});

test('经营利润模块静态安全检查：禁止 innerHTML 与 Token 泄露', () => {
  for (const rel of [
    'background/finance_handlers.js',
    'dashboard/components/profit_analytics.js',
    'dashboard/components/region_analytics.js',
  ]) {
    const src = fs.readFileSync(path.join(EXT_ROOT, rel), 'utf8');
    assert.ok(!/\.innerHTML\s*=/.test(src), `${rel} 不得使用 innerHTML`);
    assert.ok(!/X-Ext-Token|bridgeToken/.test(src), `${rel} 不得接触配对 Token`);
  }
});
