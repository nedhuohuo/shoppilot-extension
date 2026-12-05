/**
 * 推广数据半自动采集（淘宝万相台 / 拼多多推广中心）插件端单测：
 * 指标解析、表格/接口行构建、页面规格识别、DOM 表格提取、店铺识别、SW 处理器、采集控制器与侧边栏向导。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// 极简 DOM Shim（支持 el()、querySelectorAll / closest 的简单选择器）
// ---------------------------------------------------------------------------
class FakeNode {}
class FakeText extends FakeNode {
  constructor(text) {
    super();
    this.nodeType = 3;
    this.data = String(text);
    this.parentNode = null;
  }
  get textContent() {
    return this.data;
  }
}
function parseSimple(sel) {
  const s = sel.trim();
  const m = s.match(/^([a-zA-Z0-9]*)((?:\[[^\]]+\]|\.[\w-]+)*)$/);
  if (!m) throw new Error(`unsupported selector ${sel}`);
  const parts = { tag: m[1] ? m[1].toUpperCase() : '', classes: [], attrs: [] };
  for (const tok of m[2].match(/\[[^\]]+\]|\.[\w-]+/g) || []) {
    if (tok.startsWith('.')) parts.classes.push(tok.slice(1));
    else {
      const am = tok.match(/^\[([\w-]+)(?:([*]?=)"([^"]*)")?\]$/);
      parts.attrs.push({ name: am[1], op: am[2] || '', value: am[3] ?? '' });
    }
  }
  return parts;
}
class FakeElement extends FakeNode {
  constructor(tag) {
    super();
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.attrs = new Map();
    this.childNodes = [];
    this.parentNode = null;
    this.className = '';
    this.style = {};
    this.dataset = {};
    this.listeners = {};
    this.disabled = false;
    this.checked = false;
    this.selected = false;
  }
  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  get textContent() {
    return this.childNodes.map((n) => n.textContent).join('');
  }
  set textContent(v) {
    this.childNodes = [new FakeText(v)];
  }
  setAttribute(k, v) {
    if (k === 'class') this.className = String(v);
    else this.attrs.set(k, String(v));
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
      const node = n instanceof FakeNode ? n : new FakeText(n);
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }
  removeChild(n) {
    this.childNodes = this.childNodes.filter((c) => c !== n);
  }
  matchesSimple(sel) {
    const p = parseSimple(sel);
    if (p.tag && p.tag !== this.tagName) return false;
    const classes = String(this.className || '').split(/\s+/);
    if (p.classes.some((c) => !classes.includes(c))) return false;
    for (const a of p.attrs) {
      const v = this.getAttribute(a.name);
      if (v === null) return false;
      if (a.op === '=' && v !== a.value) return false;
      if (a.op === '*=' && !v.includes(a.value)) return false;
    }
    return true;
  }
  matches(sel) {
    return sel.split(',').some((s) => this.matchesSimple(s));
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (node) => {
      for (const c of node.children) {
        if (c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
  closest(sel) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
}
globalThis.Node = FakeNode;
globalThis.document = {
  createElement: (t) => new FakeElement(t),
  createTextNode: (t) => new FakeText(t),
};

function h(tag, attrs = {}, ...children) {
  const node = new FakeElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
  node.append(...children.flat());
  return node;
}
function findAll(root, pred, out = []) {
  for (const c of root.children || []) {
    if (pred(c)) out.push(c);
    findAll(c, pred, out);
  }
  return out;
}

const { MSG, API_ENDPOINTS } = await import('../shared/protocol.js');
const metrics = await import('../shared/promo/metrics.js');
const builder = await import('../shared/promo/record_builder.js');
const specs = await import('../shared/promo/page_specs.js');
const scopeView = await import('../shared/promo/scope_view.js');
const tableX = await import('../content/promo/table_extractor.js');
const shopCtx = await import('../content/promo/shop_context.js');
const { createPromoMessageHandlers, sanitizeIngestPayload } = await import('../background/promo_handlers.js');
const { createPromoCollector, PROMO_STATES } = await import('../content/promo/promo_collector.js');
const { renderPromoGuideCard, createPromoGuideState } = await import('../sidepanel/promo_guide.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
test('指标数值与日期解析：千分位 / 货币 / 百分号 / 万 / 空值，不猜测', () => {
  assert.deepEqual(metrics.parseMetricNumber('1,234.5'), { value: 1234.5, isPercent: false, ok: true });
  assert.equal(metrics.parseMetricNumber('¥12.30').value, 12.3);
  assert.equal(metrics.parseMetricNumber('1.2万').value, 12000);
  assert.deepEqual(metrics.parseMetricNumber('--'), { value: null, isPercent: false, ok: true });
  assert.equal(metrics.parseMetricNumber('abc').ok, false);
  assert.equal(metrics.normalizeMetricValue('ctr', '3.21%').value, 0.0321);
  assert.equal(metrics.normalizeMetricValue('roi', '3.21').value, 3.21);
  assert.equal(metrics.matchMetricKey('花费(元)'), 'cost');
  assert.equal(metrics.matchMetricKey('点击率 ⓘ'), 'ctr');
  assert.equal(metrics.matchMetricKey('展现量\ue679'), 'impressions');
  assert.equal(metrics.matchMetricKey('净交易额(元)'), 'net_gmv');
  assert.equal(metrics.matchMetricKey('交易额结算率'), 'gmv_settle_rate');
  assert.equal(metrics.normalizeMetricValue('gmv_settle_rate', '94.58%').value, 0.9458);
  assert.equal(metrics.matchMetricKey('直接成交金额'), 'direct_gmv');
  assert.equal(metrics.matchMetricKey('千次展现花费'), null);
  // 严禁跨行/跨空格拼接两个数值，且周期对比单元格能准确提取本期主值
  assert.equal(metrics.parseMetricNumber('873\n873').ok, false);
  assert.equal(metrics.parseMetricNumber('10 20').ok, false);
  assert.equal(metrics.extractPrimaryMetricText('11,695+706%\n1,450'), '11,695');
  assert.equal(metrics.extractPrimaryMetricText('4.01%-24%\n5.29%'), '4.01%');
  assert.equal(metrics.extractPrimaryMetricText('1,234 ↑12%'), '1,234');
  assert.equal(metrics.extractPrimaryMetricText('1,234↓5.2%'), '1,234');
  assert.equal(metrics.extractPrimaryMetricText('873\n873'), '873');
  assert.equal(metrics.extractPrimaryMetricText('873\r873'), '873');
  assert.equal(metrics.extractPrimaryMetricText('0\n1'), '0');
  assert.equal(metrics.extractPrimaryMetricText('-12.5%'), '-12.5%');
  assert.equal(metrics.parseMetricNumber('¥\u00a012.30').value, 12.3);
  assert.equal(metrics.normalizeMetricValue('ctr', '12.3\u00a0%').value, 0.123);
  assert.equal(metrics.parseStatDate('2026/11/20 周五'), '2026-11-20');
  assert.equal(metrics.parseStatDate('20261120'), '2026-11-20');
  assert.equal(metrics.parseStatDate('2026年11月3日'), '2026-11-03');
  assert.equal(metrics.parseStatDate('11-20', { fallbackYear: 2026 }), '2026-11-20');
  assert.equal(metrics.parseStatDate('2026-02-30'), '');
});

test('表格行构建：日期 + 计划列、跳过合计行、单元格内 ID、缺日期需人工确认', () => {
  const table = {
    headers: ['日期', '计划名称', '展现量', '点击量', '花费(元)', '点击率', '总成交金额', '直接成交金额', '千次展现花费'],
    rows: [
      ['合计', '', '3,000', '30', '100.00', '1.00%', '500', '400', '33.3'],
      ['2026-11-20', '计划A\nID: 778899', '1,000', '10', '40.5', '1.00%', '200', '150', '40.5'],
      ['2026-11-21', '计划B', '2,000', '20', '-', '1.00%', '300', '250', '20.0'],
    ],
  };
  const res = builder.buildRecordsFromTable(table, { entityKind: 'campaign' });
  assert.equal(res.error, null);
  assert.equal(res.records.length, 2);
  assert.equal(res.skippedRows, 1);
  assert.deepEqual(res.records[0], {
    stat_date: '2026-11-20',
    entity_id: '778899',
    entity_name: '计划A',
    metrics: { impressions: 1000, clicks: 10, cost: 40.5, ctr: 0.01, gmv: 200, direct_gmv: 150 },
    extra: { 千次展现花费: '40.5' },
  });
  assert.equal(res.records[1].metrics.cost, null);
  assert.deepEqual(res.unmappedHeaders, ['千次展现花费']);

  const noDate = builder.buildRecordsFromTable({ headers: ['展现量', '花费'], rows: [['1', '2']] }, { entityKind: 'account' });
  assert.equal(noDate.error, builder.BUILD_ERRORS.NEED_DATE);
  const withFallback = builder.buildRecordsFromTable(
    { headers: ['展现量', '花费'], rows: [['1', '2']] },
    { entityKind: 'account', fallbackDate: '2026-11-25' },
  );
  assert.equal(withFallback.records[0].stat_date, '2026-11-25');
  const needEntity = builder.buildRecordsFromTable({ headers: ['日期', '花费'], rows: [['2026-11-20', '2']] }, { entityKind: 'item' });
  assert.equal(needEntity.error, builder.BUILD_ERRORS.NEED_ENTITY);
  assert.equal(builder.inferEntityKindFromHeaders(table.headers), 'campaign');
  assert.equal(builder.inferEntityKindFromHeaders(['日期', '商品名称', '花费', '计划名称']), 'item');
  assert.equal(builder.inferEntityKindFromHeaders(['日期', '花费', '点击量']), 'account');

  // 阿里妈妈万相台「周期对比」多行单元格：不拼接对比期数字、正确剥离 +706% / -24% 涨跌幅
  const alimamaCompare = builder.buildRecordsFromTable(
    {
      headers: ['日期', '展现量', '点击量', '花费(元)', '点击率', '总成交金额(元)', '总成交笔数'],
      rows: [
        ['2026-11-15', '11,695+706%\n1,450', '331+562%\n50', '111.44+96%\n56.59', '2.83%-17%\n3.45%', '245.55-44%\n439.47', '3+200%\n1'],
        ['2026-11-26', '873\n873', '36+2%\n35', '14.31+2%\n13.93', '4.12%+2%\n4.01%', '132.51\n0.00', '1\n0'],
        ['2026-11-28', '725-37%\n1,161', '42+5%\n40', '13.98+5%\n13.27', '5.79%+67%\n3.45%', '0.00\n61.41', '0\n1'],
      ],
    },
    { entityKind: 'account' },
  );
  assert.equal(alimamaCompare.error, null);
  assert.equal(alimamaCompare.records.length, 3);
  assert.deepEqual(alimamaCompare.warnings, []);
  assert.deepEqual(alimamaCompare.records[0].metrics, {
    impressions: 11695,
    clicks: 331,
    cost: 111.44,
    ctr: 0.0283,
    gmv: 245.55,
    orders: 3,
  });
  assert.equal(alimamaCompare.records[1].metrics.impressions, 873);
  assert.equal(alimamaCompare.records[1].metrics.orders, 1);
  assert.equal(alimamaCompare.records[2].metrics.orders, 0);
});

test('翻页累积去重与被动接口捕获 JSON 行构建', () => {
  const a = [{ stat_date: '2026-11-20', entity_id: '1', entity_name: 'A', metrics: { cost: 1 } }];
  const b = [
    { stat_date: '2026-11-20', entity_id: '1', entity_name: 'A', metrics: { cost: 2 } },
    { stat_date: '2026-11-20', entity_id: '', entity_name: 'B', metrics: { cost: 3 } },
  ];
  const merged = builder.mergeRecords(a, b, 'campaign');
  assert.equal(merged.records.length, 2);
  assert.equal(merged.added, 1);
  assert.equal(merged.records[0].metrics.cost, 2);

  const captures = [
    { url: 'https://one.alimama.com/x/static.js', text: 'not json' },
    {
      url: 'https://one.alimama.com/report/query.json',
      text: JSON.stringify({
        data: {
          list: [
            { thedate: '20261120', campaignId: 11, campaignName: '计划A', charge: 12.5, click: 3, adPv: 100 },
            { thedate: '20261121', campaignId: 11, campaignName: '计划A', charge: 8, click: 2, adPv: 80 },
          ],
        },
      }),
    },
  ];
  const net = builder.extractFromCaptures(captures, { entityKind: 'campaign' });
  assert.equal(net.records.length, 2);
  assert.deepEqual(net.records[0].metrics, { cost: 12.5, clicks: 3, impressions: 100 });
  assert.equal(net.records[0].entity_id, '11');
  assert.equal(net.source.path, 'data.list');
});

test('页面规格注册表：仅 https 精确 host、表头推断优先于路由', () => {
  assert.equal(specs.matchPromoPlatform('https://one.alimama.com/index.html#!/report/campaign'), 'tb');
  assert.equal(specs.matchPromoPlatform('https://yingxiao.pinduoduo.com/goods/report'), 'pdd');
  assert.equal(specs.matchPromoPlatform('http://one.alimama.com/'), null);
  assert.equal(specs.matchPromoPlatform('https://evil-one.alimama.com.attacker.cn/'), null);
  assert.equal(specs.matchPromoPlatform('https://mms.pinduoduo.com/goods/goods_add/index'), null);
  const byHeaders = specs.resolvePromoSpec('https://yingxiao.pinduoduo.com/plan', { headers: ['日期', '商品ID', '花费', '点击量'] });
  assert.equal(byHeaders.spec.id, 'pdd.goods_daily');
  assert.equal(byHeaders.reason, 'headers');
  const byRoute = specs.resolvePromoSpec('https://one.alimama.com/index.html#!/report/campaign', {});
  assert.equal(byRoute.spec.id, 'tb.campaign_daily');
  const preferred = specs.resolvePromoSpec('https://one.alimama.com/index.html#!/report/campaign', { preferredSpecId: 'tb.item_daily' });
  assert.equal(preferred.spec.id, 'tb.item_daily');
  // 采集流程：链式步骤 + 状态推导
  const pddFlow = specs.buildPromoFlow('pdd');
  assert.deepEqual(pddFlow.map((s) => s.title), ['打开报表下载页', '选分天数据和日期', '勾选商品推广', '生成并下载报表', '导入插件', '确认入库']);
  assert.equal(specs.isPromoEntryPage('pdd', 'https://yingxiao.pinduoduo.com/tools/report/download'), true);
  assert.equal(specs.isPromoEntryPage('pdd', 'https://yingxiao.pinduoduo.com/goods/report'), false);
  const offPage = specs.computeFlowState(pddFlow, { onEntryPage: false });
  assert.deepEqual(offPage.currentKeys, ['open']);
  const onPage = specs.computeFlowState(pddFlow, { onEntryPage: true });
  assert.deepEqual(onPage.currentKeys, ['date', 'scope', 'download', 'import']);
  const previewing = specs.computeFlowState(pddFlow, { onEntryPage: true, hasPreview: true });
  assert.deepEqual(previewing.currentKeys, ['confirm']);
  const finished = specs.computeFlowState(pddFlow, { hasResult: true });
  assert.ok(finished.steps.every((s) => s.status === 'done'));
  assert.equal(specs.computeFlowState(pddFlow, { needsCollect: false }).allIdle, true);
  // 与后端数据集 ID 一一对应
  assert.deepEqual(
    specs.PROMO_SPECS.map((s) => s.id).sort(),
    ['pdd.account_daily', 'pdd.goods_daily', 'tb.account_daily', 'tb.campaign_daily', 'tb.item_daily'],
  );
});

test('采集范围展示：短标签、缓冲覆盖进度、具体已有/需要视图与拼多多双表汇总', () => {
  const scope = {
    recommended: { start: '2026-11-21', end: '2026-11-27', days: 7 },
    missing: [{ start: '2026-11-22', end: '2026-11-22' }, { start: '2026-11-26', end: '2026-11-27' }],
    stale: [{ start: '2026-11-21', end: '2026-11-21' }],
    missing_days: 3,
    stale_days: 1,
  };
  assert.deepEqual(scopeView.describeScope(scope), { text: '建议 11-21~11-27 · 缺3天 · 刷新1天', tone: 'warn' });
  assert.equal(scopeView.describeScope({ recommended: null }).tone, 'success');
  assert.deepEqual(scopeView.describeScope({ recommended: null, fresh_unsettled_days: 7 }), { text: '无需采集 · 今日已完成', tone: 'success' });
  const progress = scopeView.computeScopeProgress(scope, [{ stat_date: '2026-11-22' }, { stat_date: '2026-11-26' }, { stat_date: '2026-11-10' }]);
  assert.deepEqual(progress, { needed: 4, covered: 2, remaining: ['2026-11-21', '2026-11-27'] });

  // 刚导完 11-21~11-27（今日已更新、未结算）+ 可选补历史
  const pddDatasets = [
    {
      dataset: { dataset_id: 'pdd.account_daily', label: '商品推广汇总 · 分日', entity_kind: 'account', settle_days: 15, max_lookback_days: 180 },
      scope: {
        today: '2026-11-28',
        status: 'up_to_date',
        settle_days: 15,
        missing: [],
        missing_days: 0,
        stale: [],
        stale_days: 0,
        fresh_unsettled: [{ start: '2026-11-21', end: '2026-11-27', days: 7 }],
        fresh_unsettled_days: 7,
        recommended: null,
        backfill_range: { start: '2026-10-29', end: '2026-11-20', days: 23 },
        max_lookback_start: '2026-06-01',
      },
      coverage: {
        days: 7,
        record_count: 7,
        entity_count: 1,
        first_date: '2026-11-21',
        last_date: '2026-11-27',
        last_collected_at: '2026-11-28T13:35:00+08:00',
        settled_days: 0,
        unsettled_days: 7,
        fresh_unsettled_days: 7,
        gaps: [],
      },
    },
    {
      dataset: { dataset_id: 'pdd.goods_daily', label: '推广商品 · 分日', entity_kind: 'item', settle_days: 15, max_lookback_days: 180 },
      scope: {
        today: '2026-11-28',
        status: 'up_to_date',
        settle_days: 15,
        missing: [],
        missing_days: 0,
        stale: [],
        stale_days: 0,
        fresh_unsettled: [{ start: '2026-11-21', end: '2026-11-27', days: 7 }],
        fresh_unsettled_days: 7,
        recommended: null,
        backfill_range: { start: '2026-10-29', end: '2026-11-20', days: 23 },
        max_lookback_start: '2026-06-01',
      },
      coverage: {
        days: 7,
        record_count: 56,
        entity_count: 8,
        first_date: '2026-11-21',
        last_date: '2026-11-27',
        last_collected_at: '2026-11-28T13:35:00+08:00',
        settled_days: 0,
        unsettled_days: 7,
        fresh_unsettled_days: 7,
        gaps: [],
      },
    },
  ];
  const goodsView = scopeView.buildDatasetStatusView(pddDatasets[1], { today: '2026-11-28' });
  assert.equal(goodsView.pill.text, '✓ 已完成（今日已更）');
  assert.match(goodsView.have.headline, /2026-11-21 ~ 2026-11-27（7 天 · 56 行 · 8 个商品）/);
  assert.match(goodsView.have.breakdown, /更新于 今日 13:35/);

  const action = scopeView.summarizeActionPlan({ datasets: pddDatasets, today: '2026-11-28', importRecommended: true });
  assert.equal(action.needsCollect, false);
  assert.equal(action.verdictState, 'done');
  assert.equal(action.verdictText, '✓ 无需采集 · 已完成');
  assert.equal(action.tone, 'success');
  assert.equal(action.copyDateText, '');
  assert.match(action.headline, /无需再次采集/);
  assert.equal(action.freshUnsettledDays, 7);
  assert.match(action.backfillHint, /2026-10-29 ~ 2026-11-20（23 天）/);

  // 淘宝侧边栏总览模式（无 activeSpecId）：首表已最新但其余表有缺失时不得误报绿灯
  const tbOverview = scopeView.summarizeActionPlan({
    datasets: [
      {
        dataset: { dataset_id: 'tb.account_daily', label: '账户整体 · 分日', entity_kind: 'account', settle_days: 3 },
        scope: { today: '2026-11-28', status: 'up_to_date', missing: [], missing_days: 0, stale: [], stale_days: 0, recommended: null },
        coverage: { days: 30, first_date: '2026-10-29', last_date: '2026-11-27', settled_days: 30, unsettled_days: 0 },
      },
      {
        dataset: { dataset_id: 'tb.campaign_daily', label: '推广计划 · 分日', entity_kind: 'campaign', settle_days: 3 },
        scope: { today: '2026-11-28', status: 'missing', missing: [{ start: '2026-10-29', end: '2026-11-27', days: 30 }], missing_days: 30, stale: [], stale_days: 0, recommended: { start: '2026-10-29', end: '2026-11-27', days: 30 } },
        coverage: { days: 0 },
      },
    ],
    today: '2026-11-28',
    importRecommended: false,
  });
  assert.equal(tbOverview.needsCollect, true);
  assert.equal(tbOverview.verdictState, 'collect');
  assert.equal(tbOverview.verdictText, '● 需要采集 · 未完成');
  assert.equal(tbOverview.tone, 'warn');
  assert.match(tbOverview.badgeText, /1\/2 张表待采/);
  assert.match(tbOverview.targetText, /推广计划 · 分日（需采集 · 缺 30 天）/);

  // 混合 stale + fresh_unsettled 同时展示，不漏算
  const mixedView = scopeView.buildDatasetStatusView(
    {
      dataset: { dataset_id: 'pdd.account_daily', label: '商品推广汇总 · 分日', entity_kind: 'account', settle_days: 15 },
      scope: { today: '2026-11-28', status: 'refresh', missing: [], missing_days: 0, stale: [{ start: '2026-11-21', end: '2026-11-25', days: 5 }], stale_days: 5, fresh_unsettled_days: 2, recommended: { start: '2026-11-21', end: '2026-11-25', days: 5 } },
      coverage: { days: 7, first_date: '2026-11-21', last_date: '2026-11-27', settled_days: 0, unsettled_days: 7, fresh_unsettled_days: 2 },
    },
    { today: '2026-11-28' },
  );
  assert.match(mixedView.have.breakdown, /待刷新 5 天/);
  assert.match(mixedView.have.breakdown, /今日已更 2 天/);
});

test('DOM 表格提取：多级表头、拆分表头表体、排除锁定列副本、role=grid', () => {
  const headerTable = h(
    'table',
    {},
    h(
      'thead',
      {},
      h('tr', {}, h('th', { rowspan: '2' }, '日期'), h('th', { rowspan: '2' }, '计划名称'), h('th', { colspan: '2' }, '基础数据')),
      h('tr', {}, h('th', {}, '展现量'), h('th', {}, '花费')),
    ),
  );
  const bodyTable = h(
    'table',
    {},
    h(
      'tbody',
      {},
      h('tr', { class: 'ant-table-measure-row', 'aria-hidden': 'true' }, h('td', {}, '')),
      h('tr', {}, h('td', {}, '2026-11-20'), h('td', {}, '计划A'), h('td', {}, '1,000'), h('td', {}, '12.5')),
      h('tr', {}, h('td', {}, '2026-11-21'), h('td', {}, '计划B'), h('td', {}, '2,000'), h('td', {}, '8')),
    ),
  );
  const lockCopy = h(
    'div',
    { class: 'next-table-lock-left' },
    h('table', {}, h('tbody', {}, h('tr', {}, h('td', {}, '2026-11-20'), h('td', {}, '计划A')))),
  );
  const wrapper = h('div', { class: 'next-table' }, h('div', { class: 'next-table-header' }, headerTable), h('div', { class: 'next-table-body' }, bodyTable), lockCopy);
  const doc = h('body', {}, h('div', { class: 'nav' }, h('table', {}, h('tr', {}, h('td', {}, '菜单')))), wrapper);
  const best = tableX.findBestTable(doc, ['.next-table', 'table']);
  assert.deepEqual(best.headers, ['日期', '计划名称', '展现量', '花费']);
  assert.equal(best.rows.length, 2);
  assert.deepEqual(best.rows[0], ['2026-11-20', '计划A', '1,000', '12.5']);
  assert.equal(best.selector, '.next-table');

  const grid = h(
    'div',
    { role: 'grid' },
    h('div', { role: 'row' }, h('div', { role: 'columnheader' }, '日期'), h('div', { role: 'columnheader' }, '花费')),
    h('div', { role: 'row' }, h('div', { role: 'gridcell' }, '2026-11-20'), h('div', { role: 'gridcell' }, '3')),
  );
  const g = tableX.readRoleGrid(grid);
  assert.deepEqual(g.headers, ['日期', '花费']);
  assert.deepEqual(g.rows, [['2026-11-20', '3']]);
});

test('店铺识别：支持拼多多 data-part=mallName、手动确认优先于页面自动识别，均缺失时要求填写', () => {
  const doc = h('body', {}, h('div', { class: 'header' }, h('span', { class: 'x-mallName-y', 'data-mall-id': '556677' }, '示例品牌旗舰店')));
  const detected = shopCtx.detectShopFromDom(doc, specs.getPromoPlatform('pdd'));
  assert.deepEqual(detected, { shop_id: '556677', shop_name: '示例品牌旗舰店', source: 'dom' });
  const pddDoc = h('body', {}, h('div', { class: 'AccountNew_mallName__4W7NQ', 'data-part': 'mallName' }, '千万里户外运动'));
  assert.deepEqual(shopCtx.detectShopFromDom(pddDoc, specs.getPromoPlatform('pdd')), {
    shop_id: '',
    shop_name: '千万里户外运动',
    source: 'dom',
  });
  const tbUser = h('div', { 'mx-view': 'cross-template/views/pages/layout/user?bizCode=universalBP' });
  tbUser.innerText = 'tb677295860823\nID：10913284842';
  const tbDoc = h('body', {}, tbUser);
  assert.deepEqual(shopCtx.detectShopFromDom(tbDoc, specs.getPromoPlatform('tb')), {
    shop_id: '',
    shop_name: 'tb677295860823',
    source: 'dom',
  });
  assert.equal(shopCtx.resolveShopContext({ override: { shop_name: '手填店' }, detected }).source, 'manual');
  assert.equal(shopCtx.resolveShopContext({ detected }).shop_id, '556677');
  assert.equal(shopCtx.hasShopIdentity(shopCtx.resolveShopContext({})), false);
});

test('SW 推广处理器：查询白名单、入库与文件导入校验、店铺探测、只打开注册入口、捕获注入限推广页', async () => {
  const calls = [];
  const uploads = [];
  const bridge = {
    requestJson: async (p, o) => (calls.push([p, o]), { ok: true }),
    uploadMultipart: async (p, o) => (uploads.push([p, o]), { ok: true }),
  };
  const opened = [];
  const injected = [];
  const handlers = createPromoMessageHandlers({
    bridge,
    openTab: async (url) => (opened.push(url), { id: 7 }),
    executeScript: async (o) => {
      injected.push(o);
      return [{ result: { shop_id: '', shop_name: '千万里户外运动', source: 'dom' } }];
    },
    getActiveTab: async () => ({ id: 9, url: 'https://yingxiao.pinduoduo.com/tools/report/download' }),
    getExtensionPrefix: () => 'chrome-extension://abc/',
  });
  await handlers[MSG.PROMO_PLAN]({ platform: 'tb', dataset: 'tb.campaign_daily', shop_name: '店', evil: 'x' });
  assert.equal(calls[0][0], API_ENDPOINTS.promoPlan);
  assert.deepEqual(calls[0][1].query, { platform: 'tb', dataset: 'tb.campaign_daily', shop_name: '店' });

  await assert.rejects(
    handlers[MSG.PROMO_INGEST]({ records: [] }, { tab: { url: 'https://www.taobao.com/' }, url: 'https://www.taobao.com/' }),
    /仅允许推广报表页/,
  );
  await handlers[MSG.PROMO_INGEST](
    { platform: 'pdd', dataset: 'pdd.goods_daily', shop: { shop_name: 'A', token: 'x' }, records: [{}], dry_run: 1 },
    { tab: { url: 'https://yingxiao.pinduoduo.com/report' } },
  );
  const body = calls[1][1].body;
  assert.deepEqual(body.shop, { shop_id: '', shop_name: 'A' });
  assert.equal(body.dry_run, true);
  assert.equal(sanitizeIngestPayload({ mode: 'weird' }).mode, 'incremental');

  // 文件导入校验与 multipart 转发
  await assert.rejects(
    handlers[MSG.PROMO_IMPORT_FILE]({ fileBase64: 'QQ==' }, { tab: { url: 'https://evil.example/' }, url: 'https://evil.example/' }),
    /仅允许推广报表页/,
  );
  await handlers[MSG.PROMO_IMPORT_FILE](
    {
      platform: 'pdd',
      fileBase64: 'UEsDBAoAAA==',
      filename: '商品推广_分天数据.xlsx',
      shop: { shop_name: '千万里户外运动' },
      dry_run: true,
    },
    { url: 'chrome-extension://abc/sidepanel/index.html' },
  );
  assert.equal(uploads[0][0], API_ENDPOINTS.promoImportFile);
  assert.equal(uploads[0][1].fields.shop_name, '千万里户外运动');
  assert.equal(uploads[0][1].fields.dry_run, 'true');

  // 自动识别当前推广页店铺
  const detectedShop = await handlers[MSG.PROMO_DETECT_SHOP]({ platform: 'pdd' });
  assert.deepEqual(detectedShop, { platform: 'pdd', shop_id: '', shop_name: '千万里户外运动', source: 'dom' });

  const res = await handlers[MSG.PROMO_OPEN_PAGE]({ spec_id: 'pdd.goods_daily', url: 'https://evil.example/' });
  assert.equal(res.url, 'https://yingxiao.pinduoduo.com/tools/report/download');
  assert.deepEqual(opened, ['https://yingxiao.pinduoduo.com/tools/report/download']);
  await assert.rejects(handlers[MSG.PROMO_OPEN_PAGE]({ spec_id: 'nope' }), /未登记/);

  await assert.rejects(handlers[MSG.PROMO_INJECT_CAPTURE]({}, { tab: { id: 1, url: 'https://www.taobao.com/' } }), /仅允许/);
  await handlers[MSG.PROMO_INJECT_CAPTURE]({}, { tab: { id: 3, url: 'https://one.alimama.com/index.html' }, frameId: 0 });
  assert.equal(injected[1].world, 'MAIN');
  assert.deepEqual(injected[1].target, { tabId: 3, frameIds: [0] });
});

function makeFakeBackend({ riskBroken = false } = {}) {
  const sent = [];
  const sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === MSG.RISK_GET_STATE) {
      return { ok: true, data: { breaks: riskBroken ? { 'tb:promo': { broken: true, reason: '滑块' } } : {} } };
    }
    if (msg.type === MSG.PROMO_PLAN) {
      return {
        ok: true,
        data: {
          shops: [],
          scope: {
            today: '2026-11-28',
            recommended: { start: '2026-11-20', end: '2026-11-21', days: 2 },
            missing: [{ start: '2026-11-20', end: '2026-11-21' }],
            stale: [],
            missing_days: 2,
            stale_days: 0,
            summary: '缺 2 天',
          },
        },
      };
    }
    if (msg.type === MSG.PROMO_INGEST) {
      const n = msg.payload.records.length;
      if (msg.payload.dry_run) {
        return { ok: true, data: { accepted: n, would_insert: n, would_update: 0, skipped_settled: 0, shop_known: false, shop: {} } };
      }
      return {
        ok: true,
        data: {
          accepted: n,
          inserted: n,
          updated: 0,
          skipped_settled: 0,
          snapshot_ref: 'promo/tb/x/tb.campaign_daily/a.json',
          shop: { shop_key: 'tb:n_x' },
          plan: { scope: { recommended: null, missing: [], stale: [], missing_days: 0, stale_days: 0, summary: '已最新' } },
        },
      };
    }
    return { ok: false, error: 'unexpected' };
  };
  return { sent, sendMessage };
}

test('采集控制器：范围规划 → 采集当前页（按表头校正报表）→ 试算 → 确认入库', async () => {
  const { sent, sendMessage } = makeFakeBackend();
  const states = [];
  let table = {
    headers: ['日期', '计划名称', '花费', '点击量'],
    rows: [['2026-11-20', '计划A', '10', '1']],
  };
  const collector = createPromoCollector({
    platform: 'tb',
    sendMessage,
    readPage: () => ({ url: 'https://one.alimama.com/index.html#!/report/index', title: 'r', table }),
    onStateChange: (s) => states.push(s.status),
    initialShop: { shop_id: '', shop_name: '示例店铺', source: 'dom' },
  });
  await collector.refreshPlan();
  assert.equal(collector.getState().status, PROMO_STATES.READY);
  assert.equal(collector.getState().specId, 'tb.account_daily');

  await collector.collectCurrentPage();
  let st = collector.getState();
  assert.equal(st.specId, 'tb.campaign_daily', '按表头自动校正为计划报表');
  assert.equal(st.buffer.length, 1);
  assert.equal(st.preview.would_insert, 1);
  assert.deepEqual(st.progress, { needed: 2, covered: 1, remaining: ['2026-11-21'] });

  // 翻页后再次采集：累积并去重
  table = { headers: table.headers, rows: [['2026-11-20', '计划A', '11', '1'], ['2026-11-21', '计划A', '12', '2']] };
  await collector.collectCurrentPage();
  st = collector.getState();
  assert.equal(st.buffer.length, 2);
  assert.equal(st.captureCount, 2);

  const ingestDry = sent.filter((m) => m.type === MSG.PROMO_INGEST);
  assert.ok(ingestDry.every((m) => m.payload.dry_run === true), '采集阶段只做试算，不落盘');

  const result = await collector.submit();
  assert.equal(result.inserted, 2);
  st = collector.getState();
  assert.equal(st.status, PROMO_STATES.DONE);
  assert.equal(st.buffer.length, 0);
  assert.equal(st.plan.scope.recommended, null);
  const real = sent.filter((m) => m.type === MSG.PROMO_INGEST && !m.payload.dry_run);
  assert.equal(real.length, 1);
  assert.equal(real[0].payload.dataset, 'tb.campaign_daily');
  assert.equal(real[0].payload.shop.shop_name, '示例店铺');
  assert.ok(states.includes(PROMO_STATES.EXTRACTING));
});

test('采集控制器：缺日期提示人工填写、未识别店铺不试算、风控熔断阻断', async () => {
  const { sendMessage, sent } = makeFakeBackend();
  const collector = createPromoCollector({
    platform: 'tb',
    sendMessage,
    readPage: () => ({ url: 'https://one.alimama.com/', table: { headers: ['展现量', '花费'], rows: [['1', '2']] } }),
  });
  await collector.collectCurrentPage();
  let st = collector.getState();
  assert.equal(st.needDate, true);
  assert.match(st.error, /日期/);
  collector.setFallbackDate('2026-11-25');
  await collector.collectCurrentPage();
  st = collector.getState();
  assert.equal(st.buffer.length, 1);
  assert.match(st.error, /店铺/);
  assert.equal(sent.filter((m) => m.type === MSG.PROMO_INGEST).length, 0, '无店铺身份不得提交');

  // 首次确认店铺时保留本页缓冲并自动试算；随后切换到另一店铺时必须清空缓冲防跨店混存
  await collector.setShop({ shop_name: '万相台旗舰店', source: 'manual' });
  st = collector.getState();
  assert.equal(st.buffer.length, 1, '首次确认店铺应保留当前页已缓冲行');
  assert.equal(st.preview?.would_insert, 1, '确认店铺后应自动触发试算');
  assert.equal(st.error, '');
  await collector.setShop({ shop_name: '另一家店铺', source: 'manual' });
  st = collector.getState();
  assert.equal(st.buffer.length, 0, '切换不同已确认店铺必须清空缓冲');
  assert.equal(st.preview, null);

  const blockedBackend = makeFakeBackend({ riskBroken: true });
  const c2 = createPromoCollector({
    platform: 'tb',
    sendMessage: blockedBackend.sendMessage,
    readPage: () => {
      throw new Error('熔断时不应读取页面');
    },
    initialShop: { shop_name: 'x' },
  });
  await c2.collectCurrentPage();
  assert.equal(c2.getState().status, PROMO_STATES.BLOCKED);
});

test('采集控制器边界保护：熔断不被切店解除、乱序响应不串店、失败后重试恢复、双击不重入', async () => {
  // 1. 熔断状态下调用 setShop 不得解除 BLOCKED 或清空原因，也不得触发试算
  const b1 = makeFakeBackend();
  const cBlocked = createPromoCollector({
    platform: 'tb',
    sendMessage: b1.sendMessage,
    readPage: () => ({
      url: 'https://one.alimama.com/index.html#!/report/account',
      table: { headers: ['日期', '展现量', '花费'], rows: [['2026-11-25', '100', '10']] },
    }),
  });
  await cBlocked.collectCurrentPage();
  cBlocked.block('命中滑块');
  await cBlocked.setShop({ shop_name: '店铺A', source: 'manual' });
  assert.equal(cBlocked.getState().status, PROMO_STATES.BLOCKED);
  assert.equal(cBlocked.getState().error, '命中滑块');
  assert.equal(b1.sent.filter((m) => m.type === MSG.PROMO_INGEST).length, 0);

  // 2. 快速切换店铺与并发试算乱序返回：旧店铺响应不得污染新店铺状态
  const pendingPlans = [];
  let resolveSlowPreview;
  const raceCollector = createPromoCollector({
    platform: 'tb',
    sendMessage: async (msg) => {
      if (msg.type === MSG.RISK_GET_STATE) return { ok: true, data: { breaks: {} } };
      if (msg.type === MSG.PROMO_PLAN) {
        return await new Promise((resolve) => pendingPlans.push({ shop: msg.payload.shop_name, resolve }));
      }
      if (msg.type === MSG.PROMO_INGEST) {
        return await new Promise((resolve) => {
          resolveSlowPreview = () => resolve({ ok: true, data: { accepted: 1, would_insert: 1, shop: { dir_name: msg.payload.shop.shop_name } } });
        });
      }
      return { ok: false, error: 'unexpected' };
    },
    readPage: () => ({
      url: 'https://one.alimama.com/index.html#!/report/account',
      table: { headers: ['日期', '展现量', '花费'], rows: [['2026-11-25', '100', '10']] },
    }),
    initialShop: { shop_name: '店铺A', source: 'manual' },
  });
  const pCollect = raceCollector.collectCurrentPage();
  await new Promise((r) => setTimeout(r, 0));
  const pSwitchB = raceCollector.setShop({ shop_name: '店铺B', source: 'manual' });
  const pSwitchC = raceCollector.setShop({ shop_name: '店铺C', source: 'manual' });
  // 先返回店铺C，再延迟返回旧的店铺B和店铺A试算
  const planC = pendingPlans.find((p) => p.shop === '店铺C');
  const planB = pendingPlans.find((p) => p.shop === '店铺B');
  planC.resolve({ ok: true, data: { shop: { shop_name: '店铺C' }, scope: { summary: 'C' } } });
  planB.resolve({ ok: true, data: { shop: { shop_name: '店铺B' }, scope: { summary: 'B' } } });
  resolveSlowPreview();
  await Promise.all([pCollect, pSwitchB, pSwitchC]);
  assert.equal(raceCollector.getState().shop.shop_name, '店铺C');
  assert.equal(raceCollector.getState().plan?.scope?.summary, 'C', '旧店铺 plan 不得覆盖当前店铺');
  assert.equal(raceCollector.getState().preview, null, '切店后旧店铺试算响应必须丢弃');

  // 3. 首次保存店铺时 plan 失败，恢复后重点保存同一店铺可自动补跑试算；同时清除 ERROR 状态
  let failPlan = true;
  const retryCollector = createPromoCollector({
    platform: 'tb',
    sendMessage: async (msg) => {
      if (msg.type === MSG.RISK_GET_STATE) return { ok: true, data: { breaks: {} } };
      if (msg.type === MSG.PROMO_PLAN) {
        if (failPlan) return { ok: false, error: 'network_down' };
        return { ok: true, data: { scope: { today: '2026-11-28', missing: [], stale: [], summary: 'ok' } } };
      }
      if (msg.type === MSG.PROMO_INGEST) {
        return { ok: true, data: { accepted: 1, would_insert: 1, would_update: 0, skipped_settled: 0 } };
      }
      return { ok: false, error: 'unexpected' };
    },
    readPage: () => ({
      url: 'https://one.alimama.com/index.html#!/report/account',
      table: { headers: ['日期', '展现量', '花费'], rows: [['2026-11-25', '100', '10']] },
    }),
  });
  await retryCollector.collectCurrentPage();
  await retryCollector.setShop({ shop_name: '重试店', source: 'manual' });
  assert.equal(retryCollector.getState().preview, null);
  failPlan = false;
  await retryCollector.setShop({ shop_name: '重试店', source: 'manual' });
  assert.equal(retryCollector.getState().preview?.would_insert, 1, '恢复后重试保存同一店铺应自动试算');
  assert.equal(retryCollector.getState().status, PROMO_STATES.READY);

  // 4. 快速双击「采集当前页」同步防重入，不重复计数或误报 repeatNote
  const b4 = makeFakeBackend();
  const dblCollector = createPromoCollector({
    platform: 'tb',
    sendMessage: async (msg) => {
      await new Promise((r) => setTimeout(r, 10));
      return b4.sendMessage(msg);
    },
    readPage: () => ({
      url: 'https://one.alimama.com/index.html#!/report/account',
      table: { headers: ['日期', '展现量', '花费'], rows: [['2026-11-25', '100', '10']] },
    }),
    initialShop: { shop_name: '双击店', source: 'dom' },
  });
  await Promise.all([dblCollector.collectCurrentPage(), dblCollector.collectCurrentPage()]);
  assert.equal(dblCollector.getState().captureCount, 1);
  assert.equal(dblCollector.getState().lastExtract?.added, 1);
});

test('侧边栏推广向导：展示覆盖 / 自动识别店铺与手动切换 / 导入试算确认 / 打开报表下载页回调', () => {
  const opened = [];
  let confirmed = 0;
  const guideState = createPromoGuideState({
    platform: 'pdd',
    detectedShop: { shop_name: '千万里户外运动', shop_id: '', source: 'dom' },
    data: {
      shops: [{ shop_key: 'pdd:1', shop_name: '店A' }],
      datasets: [
        {
          dataset: { dataset_id: 'pdd.goods_daily', label: '推广商品 · 分日' },
          scope: { status: 'missing', missing_days: 3, stale_days: 0, recommended: { start: '2026-11-25', end: '2026-11-27' } },
          coverage: { days: 20, first_date: '2026-11-01', last_date: '2026-11-24' },
        },
      ],
    },
    importPreview: {
      filename: '商品推广_分天数据.xlsx',
      shop: { shop_name: '千万里户外运动' },
      totals: { accepted: 63, would_insert: 63, would_update: 0, skipped_settled: 0 },
      sheets: [{ dataset_label: '推广商品 · 分日', summary: { would_insert: 56, would_update: 0, skipped_settled: 0 } }],
    },
  });
  const card = renderPromoGuideCard({
    guideState,
    onOpenPage: (id) => opened.push(id),
    onConfirmImport: () => (confirmed += 1),
  });
  const text = card.textContent;
  assert.match(text, /推广数据采集向导/);
  assert.match(text, /千万里户外运动（当前页自动识别）/);
  assert.match(text, /手动输入店铺名称/);
  assert.match(text, /缺 3 天/);
  assert.match(text, /已有：2026-11-01 ~ 2026-11-24（20 天）/);
  assert.match(text, /需要：建议 2026-11-25 ~ 2026-11-27（缺 3 天）/);
  assert.ok(!text.includes('（）'), '不得出现空括号');
  assert.match(text, /导入官方报表/);
  const openBtn = findAll(card, (n) => n.tagName === 'BUTTON' && n.textContent === '打开报表下载页')[0];
  openBtn.dispatch('click');
  assert.deepEqual(opened, ['pdd.goods_daily']);
  const confirmBtn = findAll(card, (n) => n.tagName === 'BUTTON' && n.textContent === '确认入库 63 行')[0];
  confirmBtn.dispatch('click');
  assert.equal(confirmed, 1);
});

test('scope_view: 透传平台出数延迟天数与最新可采日期', () => {
  const tbItem = {
    dataset: { dataset_id: 'tb.item_daily', label: '推广宝贝 · 分日', entity_kind: 'item', settle_days: 3, available_lag_days: 4 },
    scope: {
      today: '2026-12-01',
      settle_days: 3,
      available_lag_days: 4,
      window: { start: '2026-10-29', end: '2026-11-27', days: 30 },
      status: 'up_to_date',
      missing_days: 0,
      stale_days: 0,
      fresh_unsettled_days: 0,
      recommended: null,
    },
    coverage: { days: 30, first_date: '2026-10-29', last_date: '2026-11-27', record_count: 100 },
  };
  const view = scopeView.buildDatasetStatusView(tbItem, { today: '2026-12-01' });
  assert.equal(view.availableLagDays, 4);
  assert.equal(view.latestAvailableDate, '2026-11-27');
  const action = scopeView.summarizeActionPlan({ datasets: [tbItem], activeSpecId: 'tb.item_daily', today: '2026-12-01' });
  assert.equal(action.needsCollect, false);
  assert.equal(action.availableLagDays, 4);
  assert.equal(action.latestAvailableDate, '2026-11-27');
});

test('shop_context 与 record_builder：工作台目标店铺对齐、重复建店预警、万相台别名与策略扩展列保留', () => {
  const hint = shopCtx.parseTargetHint(
    {
      source_id: 'tb.promo',
      start: '2026-11-02',
      end: '2026-11-27',
      shop_key: 'tb:n_c701a17575b1',
      shop_name: 'Rhinowalk犀牛漫步骑行馆',
      ts: 1000,
    },
    'tb.promo',
    { now: 5000 },
  );
  assert.equal(hint.shop_key, 'tb:n_c701a17575b1');
  assert.equal(hint.shop_name, 'Rhinowalk犀牛漫步骑行馆');

  const resolvedFromKey = shopCtx.findTargetHintShop(
    { start: '2026-11-02', end: '2026-11-27', shop_key: 'tb:n_c701a17575b1', shop_name: '', shop_id: '' },
    [{ shop_key: 'tb:n_c701a17575b1', shop_name: 'Rhinowalk犀牛漫步骑行馆', shop_id: '' }],
  );
  assert.equal(resolvedFromKey.shop_name, 'Rhinowalk犀牛漫步骑行馆');

  // 仅自动识别到未知店铺名且同平台已有其他店铺时触发防分裂预警
  const splitWarn = shopCtx.findSplitShopWarning({
    shop: { shop_name: 'tb677295860823', shop_id: '', source: 'dom' },
    shopKnown: false,
    knownShops: [{ shop_key: 'tb:n_c701a17575b1', shop_name: 'Rhinowalk犀牛漫步骑行馆' }],
  });
  assert.ok(splitWarn);
  assert.equal(splitWarn.detectedLabel, 'tb677295860823');
  assert.equal(
    shopCtx.findSplitShopWarning({
      shop: { shop_name: 'Rhinowalk犀牛漫步骑行馆', shop_id: '', source: 'manual' },
      shopKnown: false,
      knownShops: [{ shop_key: 'tb:n_c701a17575b1', shop_name: 'Rhinowalk犀牛漫步骑行馆' }],
    }),
    null,
  );
  assert.equal(
    shopCtx.findSplitShopWarning({
      shop: { shop_name: 'tb677295860823', shop_id: '', source: 'dom' },
      shopKnown: true,
      knownShops: [{ shop_key: 'tb:n_a4577450c470', shop_name: 'tb677295860823' }],
    }),
    null,
  );

  // 万相台新增指标别名 + 跳过 50 个空列后依然完整保留推广策略扩展列
  const emptyHeaders = Array.from({ length: 50 }, (_, i) => `空白列${i}`);
  const built = builder.buildRecordsFromTable(
    {
      headers: ['日期', '宝贝ID', '宝贝名称', '花费', '直接成交金额', '总加购数', '宝贝收藏数', '成交转化率', ...emptyHeaders, '推广场景', '出价方式', '千次展现花费'],
      rows: [['2026-11-27', '1095083301283', '车头包', '48.00', '240.00', '15', '8', '8.33%', ...Array(50).fill('-'), '全站推广', '控投产比', '40.00']],
    },
    { entityKind: 'item' },
  );
  assert.equal(built.error, null);
  assert.equal(built.records[0].metrics.direct_gmv, 240);
  assert.equal(built.records[0].metrics.cart_adds, 15);
  assert.equal(built.records[0].metrics.favorites, 8);
  assert.equal(built.records[0].metrics.conversion_rate, 0.0833);
  assert.equal(built.records[0].extra['推广场景'], '全站推广');
  assert.equal(built.records[0].extra['出价方式'], '控投产比');
  assert.equal(built.records[0].extra['千次展现花费'], '40.00');
});

test('promo_collector (P0-3) & matchesShopIdentity (P0-2): 试算中切店/切表不卡死在 PREVIEWING，且合并仅匹配来源店', async () => {
  let resolveDryRun;
  const dryRunPromise = new Promise((resolve) => {
    resolveDryRun = resolve;
  });
  const collector = createPromoCollector({
    platform: 'tb',
    initialSpecId: 'tb.account_daily',
    initialShop: { shop_id: 's_a', shop_name: '店铺A', source: 'manual' },
    sendMessage: async (msg) => {
      if (msg.type === MSG.PROMO_PLAN) {
        return { ok: true, data: { dataset: msg.payload.dataset, missing_dates: [] } };
      }
      if (msg.type === MSG.RISK_GET_STATE) {
        return { ok: true, data: { breaks: {} } };
      }
      if (msg.type === MSG.PROMO_INGEST && msg.payload?.dry_run) {
        return dryRunPromise;
      }
      return { ok: true, data: {} };
    },
    readPage: async () => ({
      url: 'https://one.alimama.com/',
      title: '万相台',
      table: {
        headers: ['日期', '花费'],
        rows: [['2026-12-01', '10']],
      },
    }),
  });

  const collectTask = collector.collectCurrentPage();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(collector.getState().status, PROMO_STATES.PREVIEWING);

  // 试算在途期间切换店铺 -> 必须立即复位为 READY，旧试算返回后不得重新锁死
  await collector.setShop({ shop_id: 's_b', shop_name: '店铺B', source: 'manual' });
  assert.equal(collector.getState().status, PROMO_STATES.READY);
  resolveDryRun({ ok: true, data: { inserted: 1, updated: 0 } });
  await collectTask;
  assert.equal(collector.getState().status, PROMO_STATES.READY);
  assert.equal(collector.getState().preview, null);

  // matchesShopIdentity 精准区分来源店与同平台其他店
  const sourceShop = { shop_key: 'tb:dup', shop_id: 'old_1', shop_name: '犀牛重复店' };
  assert.equal(shopCtx.matchesShopIdentity({ shop_id: 'old_1', shop_name: '' }, sourceShop), true);
  assert.equal(shopCtx.matchesShopIdentity({ shop_id: '', shop_name: '犀牛重复店' }, sourceShop), true);
  assert.equal(shopCtx.matchesShopIdentity({ shop_id: 'other_2', shop_name: '无关B店' }, sourceShop), false);
  assert.equal(shopCtx.matchesShopIdentity({ shop_id: 'main_9', shop_name: '犀牛重复店' }, sourceShop), false);
  assert.equal(shopCtx.matchesShopIdentity({ shop_id: '', shop_name: '犀牛重复店' }, sourceShop, { currentShopKey: 'tb:main' }), false);
});

test('推广模块静态安全检查：禁止 innerHTML，manifest 已登记推广页注入', () => {
  const files = [
    'content/promo/promo_bar.js',
    'content/promo/promo_collector.js',
    'content/promo/table_extractor.js',
    'content/promo/shop_context.js',
    'content/promo/promo_capture_main.js',
    'sidepanel/promo_guide.js',
    'background/promo_handlers.js',
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(EXT_ROOT, rel), 'utf8');
    assert.ok(!/\.innerHTML\s*=/.test(src), `${rel} 不得使用 innerHTML`);
    assert.ok(!/X-Ext-Token|bridgeToken/.test(src) || rel.startsWith('background/'), `${rel} 不得接触配对 Token`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, 'manifest.json'), 'utf8'));
  const promoCs = manifest.content_scripts.find((cs) => cs.js.includes('content/promo/promo_bar.js'));
  assert.deepEqual(promoCs.matches, ['https://one.alimama.com/*', 'https://yingxiao.pinduoduo.com/*']);
  assert.ok(!manifest.content_scripts.some((cs) => cs.js.includes('content/promo/promo_capture_main.js')), '接口捕获默认不注入');
  const war = manifest.web_accessible_resources[0];
  for (const res of ['content/promo/*.js', 'shared/promo/*.js', 'shared/promo/specs/*.js']) assert.ok(war.resources.includes(res));
});
