import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createAnalyticsMessageHandlers, isFirstPartyAnalyticsSender } from '../background/analytics_handlers.js';
import {
  computeQuickDateRange,
  createAnalyticsChatState,
  detectActiveDatePreset,
  renderAnalyticsChatPanel,
  renderCompletenessBanner,
  renderMarkdownBlocks,
} from '../dashboard/components/analytics_chat.js';
import { createProfitAnalyticsState, renderProfitAnalyticsView } from '../dashboard/components/profit_analytics.js';
import { MSG } from '../shared/protocol.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');

function installMiniDom() {
  class FakeNode {
    constructor(tag) {
      this.tagName = String(tag || '').toUpperCase();
      this.attributes = {};
      this.dataset = {};
      this.style = {};
      this.children = [];
      this.listeners = {};
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.disabled = false;
      this.checked = false;
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    }
    getAttribute(k) {
      return this.attributes[k] ?? null;
    }
    addEventListener(evt, fn) {
      this.listeners[evt] = this.listeners[evt] || [];
      this.listeners[evt].push(fn);
    }
    appendChild(child) {
      this.children.push(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) this.children.push(n);
    }
  }
  class FakeTextNode extends FakeNode {
    constructor(text) {
      super('#text');
      this.nodeType = 3;
      this.textContent = String(text);
    }
  }
  globalThis.Node = FakeNode;
  globalThis.document = {
    createElement: (tag) => new FakeNode(tag),
    createTextNode: (text) => new FakeTextNode(text),
  };
}

function collectText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.nodeType === 3) return node.textContent || '';
  return [node.textContent || '', ...(node.children || []).map(collectText)].join(' ');
}

function findNodes(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (pred(node)) out.push(node);
  for (const ch of node.children || []) findNodes(ch, pred, out);
  return out;
}

test('analytics_handlers enforces first-party extension-only sender policy', async () => {
  const prefix = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/';
  assert.equal(isFirstPartyAnalyticsSender({ url: `${prefix}dashboard/index.html` }, prefix), true);
  assert.equal(
    isFirstPartyAnalyticsSender({ url: 'https://mms.pinduoduo.com/orders/list', tab: { url: 'https://mms.pinduoduo.com/orders/list' } }, prefix),
    false,
  );
  assert.equal(isFirstPartyAnalyticsSender({ url: 'https://evil.example/page' }, prefix), false);

  const calls = [];
  const bridge = {
    requestJson: async (ep, opts) => {
      calls.push({ ep, opts });
      return { ok: true };
    },
  };
  const handlers = createAnalyticsMessageHandlers({ bridge, getExtensionPrefix: () => prefix });
  const extSender = { url: `${prefix}dashboard/index.html` };
  const thirdParty = { url: 'https://mms.pinduoduo.com/orders/list', tab: { url: 'https://mms.pinduoduo.com/orders/list' } };

  await handlers[MSG.ANALYTICS_COMPLETENESS]({ shop_key: 'pdd:1', start: '2026-11-01', end: '2026-11-27' }, extSender);
  await handlers[MSG.ANALYTICS_CHAT]({ shop_key: 'pdd:1', question: '总结利润', scene: 'brief' }, extSender);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].ep, '/api/ext/v1/analytics/completeness');
  assert.equal(calls[1].ep, '/api/ext/v1/analytics/chat');

  await assert.rejects(
    () => handlers[MSG.ANALYTICS_CHAT]({ shop_key: 'pdd:1', question: 'hi' }, thirdParty),
    /仅允许扩展工作台访问/,
  );
  await assert.rejects(
    () => handlers[MSG.ANALYTICS_COMPLETENESS]({ shop_key: 'pdd:1' }, thirdParty),
    /仅允许扩展工作台访问/,
  );
});

test('completeness banner is non-collapsible and lists every gap with action button', () => {
  installMiniDom();
  const fixed = [];
  const banner = renderCompletenessBanner(
    {
      level: 'partial',
      gaps: [
        { id: 'g1', text: '订单数据缺 2026-11-26 ~ 2026-11-27（共 2 天）', action_source_id: 'pdd.orders' },
        { id: 'g2', text: '有 3 个 SKU 未配置采购成本', action_source_id: 'costs' },
      ],
    },
    { onFixGap: (g) => fixed.push(g.id) },
  );
  const txt = collectText(banner);
  assert.match(txt, /数据部分缺失/);
  assert.match(txt, /订单数据缺 2026-11-26/);
  assert.match(txt, /未配置采购成本/);

  // Must NOT use collapsible <details>
  assert.equal(findNodes(banner, (n) => n.tagName === 'DETAILS').length, 0);

  const buttons = findNodes(banner, (n) => n.tagName === 'BUTTON');
  assert.equal(buttons.length, 2);
  buttons[0].listeners.click[0]();
  buttons[1].listeners.click[0]();
  assert.deepEqual(fixed, ['g1', 'g2']);
});

test('analytics chat panel renders messages with gap banner, warn badges, and citations', () => {
  installMiniDom();
  const st = createAnalyticsChatState({
    shopKey: 'pdd:1',
    startDate: '2026-11-21',
    endDate: '2026-11-27',
    completeness: {
      level: 'partial',
      gaps: [{ id: 'g1', text: '售后数据覆盖滞后', action_source_id: 'pdd.refunds' }],
    },
    messages: [
      { role: 'user', text: '总结本期利润和退货率', sceneLabel: '📋 经营总结 / 周报' },
      {
        role: 'assistant',
        engine: 'dify',
        range: { start: '2026-11-21', end: '2026-11-27' },
        range_source: 'page',
        completeness: {
          level: 'partial',
          gaps: [{ id: 'g1', text: '售后数据覆盖滞后', action_source_id: 'pdd.refunds' }],
        },
        answer_md: '- 全店净利 **¥4,228.58 ⚠（受第1项影响）**\n- 建议你在平台上手动调整预算',
        citations: [{ id: 'shop.estimated_profit', label: '店铺估算净利', formatted: '¥4,228.58', description: '估算净利' }],
        violations: [],
      },
    ],
    expandedCitations: { 1: true },
  });

  const panel = renderAnalyticsChatPanel({
    analyticsState: st,
    shops: [{ shop_key: 'pdd:1', platform: 'pdd', shop_name: '千万里户外运动' }],
  });
  const txt = collectText(panel);
  assert.match(txt, /千万里户外运动/);
  assert.match(txt, /售后数据覆盖滞后/);
  assert.match(txt, /¥4,228\.58/);
  assert.match(txt, /受第1项影响/);
  assert.match(txt, /shop\.estimated_profit/);
  assert.ok(findNodes(panel, (n) => n.className === 'ana-warn-mark').length >= 1);
});

test('profit analytics view renders completeness banner and inline AI summary card', () => {
  installMiniDom();
  let summarized = 0;
  let jumped = 0;
  const ps = createProfitAnalyticsState({
    shopKey: 'pdd:1',
    overview: { shops: [{ shop_key: 'pdd:1', platform: 'pdd', shop_name: '千万里户外运动' }] },
    completeness: {
      level: 'partial',
      gaps: [{ id: 'g1', text: '有 1 个 SKU 缺采购成本', action_source_id: 'costs' }],
    },
    analysis: {
      platform: 'pdd',
      range: { start: '2026-11-21', end: '2026-11-27' },
      summary: {
        total_orders: 10,
        shipped_orders: 9,
        gross_gmv: 1000,
        net_sales: 900,
        total_refund_amount: 100,
        total_refund_rate: 0.1,
        pre_ship_refund_orders: 1,
        pre_ship_refund_amount: 100,
        pre_ship_refund_rate: 0.1,
        post_ship_return_orders: 0,
        post_ship_return_amount: 0,
        post_ship_return_rate: 0,
        total_promo_cost: 150,
        item_promo_cost: 150,
        unallocated_promo_cost: 0,
        site_promo_ratio: 0.1667,
        goods_cost: 300,
        estimated_profit: 400,
        profit_margin: 0.4444,
        has_refund_table: true,
      },
      items: [],
      missing_costs: [],
      top_refund_reasons: [],
    },
    aiSummary: {
      engine: 'dify',
      answer_md: '- 本期全店估算净利 **¥400.00**',
      citations: [{ id: 'shop.estimated_profit', formatted: '¥400.00' }],
    },
  });
  const view = renderProfitAnalyticsView({
    state: ps,
    callbacks: {
      onTabChange: () => {},
      onFilterChange: () => {},
      onRefresh: () => {},
      onSortChange: () => {},
      onGenerateAiSummary: () => {
        summarized += 1;
      },
      onAskAiDetail: () => {
        jumped += 1;
      },
    },
  });
  const txt = collectText(view);
  assert.match(txt, /AI 利润与退货率总结/);
  assert.match(txt, /¥400\.00/);
  assert.match(txt, /有 1 个 SKU 缺采购成本/);
  const btns = findNodes(view, (n) => n.tagName === 'BUTTON');
  btns.find((b) => collectText(b).includes('重新生成 AI 总结')).listeners.click[0]();
  btns.find((b) => collectText(b).includes('进入 AI 深度追问')).listeners.click[0]();
  assert.equal(summarized, 1);
  assert.equal(jumped, 1);

  // When AI_CHAT is disabled (both AI callbacks null), AI summary card must be hidden completely
  const noAiView = renderProfitAnalyticsView({
    state: ps,
    callbacks: {
      onTabChange: () => {},
      onFilterChange: () => {},
      onRefresh: () => {},
      onSortChange: () => {},
      onGenerateAiSummary: null,
      onAskAiDetail: null,
    },
  });
  assert.doesNotMatch(collectText(noAiView), /AI 利润与退货率总结|生成本期 AI 总结|进入 AI 深度追问/);
});

test('new analytics JS modules contain zero innerHTML usage', () => {
  const files = [
    path.join(EXT_ROOT, 'background', 'analytics_handlers.js'),
    path.join(EXT_ROOT, 'dashboard', 'components', 'analytics_chat.js'),
    path.join(EXT_ROOT, 'dashboard', 'components', 'profit_analytics.js'),
    path.join(EXT_ROOT, 'dashboard', 'components', 'dify_panel.js'),
  ];
  for (const fp of files) {
    const src = fs.readFileSync(fp, 'utf-8');
    assert.equal(/\.innerHTML\b|outerHTML\b|insertAdjacentHTML\b/.test(src), false, `forbidden innerHTML in ${fp}`);
  }
});

test('renderMarkdownBlocks handles headings, lists, and blockquotes safely', () => {
  installMiniDom();
  const node = renderMarkdownBlocks('## 标题\n> 引用\n- 条目 **粗体**\n1. 步骤一');
  const txt = collectText(node);
  assert.match(txt, /标题/);
  assert.match(txt, /引用/);
  assert.match(txt, /条目/);
  assert.match(txt, /步骤一/);
});

test('typing in analytics textarea enables send button without full re-render', () => {
  installMiniDom();
  let draftVal = '';
  const st = createAnalyticsChatState({ shopKey: 'pdd:1', draft: '' });
  const panel = renderAnalyticsChatPanel({
    analyticsState: st,
    shops: [{ shop_key: 'pdd:1', platform: 'pdd', shop_name: '千万里户外运动' }],
    onDraftChange: (v) => {
      draftVal = v;
    },
  });
  const sendBtn = findNodes(panel, (n) => n.tagName === 'BUTTON' && collectText(n).includes('发送分析'))[0];
  const textarea = findNodes(panel, (n) => n.tagName === 'TEXTAREA')[0];
  assert.equal(sendBtn.disabled, true);
  textarea.listeners.input[0]({ target: { value: '总结近7天利润' } });
  assert.equal(draftVal, '总结近7天利润');
  assert.equal(sendBtn.disabled, false);
  textarea.listeners.input[0]({ target: { value: '   ' } });
  assert.equal(sendBtn.disabled, true);
});

test('analytics chat panel supports dynamic default gross margin, quick presets, and overlap jump button', () => {
  installMiniDom();
  let marginPct = null;
  let presetDays = null;
  let appliedOverlap = null;
  const st = createAnalyticsChatState({
    shopKey: 'pdd:1',
    startDate: '2026-10-31',
    endDate: '2026-11-29',
    completeness: {
      level: 'severe',
      range_start: '2026-10-31',
      range_end: '2026-11-29',
      blocking_reason: '推广覆盖不足',
      default_gross_margin_rate: 0.4,
      available_overlap: { start: '2026-11-21', end: '2026-11-29', days: 9 },
      gaps: [
        {
          id: 'g1',
          kind: 'promo_missing',
          text: '推广数据缺 2026-10-31 ~ 2026-11-20（共 21 天）',
          action_source_id: 'pdd.promo',
          suggested_start: '2026-10-31',
          suggested_end: '2026-11-20',
        },
      ],
    },
  });
  const panel = renderAnalyticsChatPanel({
    analyticsState: st,
    shops: [{ shop_key: 'pdd:1', platform: 'pdd', shop_name: '千万里户外运动' }],
    onMarginRateChange: (v) => {
      marginPct = v;
    },
    onQuickDatePreset: (d) => {
      presetDays = d;
    },
    onApplyOverlapRange: (ov) => {
      appliedOverlap = ov;
    },
  });
  const txt = collectText(panel);
  assert.match(txt, /改看已齐区间 11-21~11-29（9天）/);
  const marginInput = findNodes(panel, (n) => n.tagName === 'INPUT' && n.attributes?.['aria-label'] === '默认毛利率百分比')[0];
  assert.equal(marginInput.attributes.value, '40');
  // 清空输入框不应误保存为 0% 毛利
  marginInput.listeners.change[0]({ target: { value: '' } });
  assert.equal(marginPct, null);
  marginInput.listeners.change[0]({ target: { value: '35' } });
  assert.equal(marginPct, 35);

  const btn7 = findNodes(panel, (n) => n.tagName === 'BUTTON' && collectText(n).trim() === '近7天')[0];
  btn7.listeners.click[0]();
  assert.equal(presetDays, 7);

  const overlapBtn = findNodes(panel, (n) => n.tagName === 'BUTTON' && collectText(n).includes('改看已齐区间'))[0];
  overlapBtn.listeners.click[0]();
  assert.deepEqual(appliedOverlap, { start: '2026-11-21', end: '2026-11-29', days: 9 });
});

test('date range selection highlights matching quick preset or custom date inputs', () => {
  installMiniDom();
  const anchorToday = '2026-11-30';
  assert.deepEqual(computeQuickDateRange(7, anchorToday), { startDate: '2026-11-23', endDate: '2026-11-29' });
  assert.equal(detectActiveDatePreset('2026-11-23', '2026-11-29', anchorToday), 7);
  assert.equal(detectActiveDatePreset('2026-11-16', '2026-11-29', anchorToday), 14);
  assert.equal(detectActiveDatePreset('2026-10-31', '2026-11-29', anchorToday), 30);
  // 历史 7 天（非截止昨天）与自定义长区间不应误亮快捷预设
  assert.equal(detectActiveDatePreset('2026-11-01', '2026-11-07', anchorToday), null);
  assert.equal(detectActiveDatePreset('2026-08-30', '2026-11-29', anchorToday), null);

  // 1) 命中「近30天」预设：近30天按钮高亮，日期输入框保持常规样式
  const presetPanel = renderAnalyticsChatPanel({
    analyticsState: createAnalyticsChatState({
      shopKey: 'pdd:1',
      startDate: '2026-10-31',
      endDate: '2026-11-29',
    }),
    shops: [{ shop_key: 'pdd:1', platform: 'pdd', shop_name: '千万里户外运动' }],
    anchorToday,
    onQuickDatePreset: () => {},
  });
  const btn7 = findNodes(presetPanel, (n) => n.tagName === 'BUTTON' && collectText(n).trim() === '近7天')[0];
  const btn14 = findNodes(presetPanel, (n) => n.tagName === 'BUTTON' && collectText(n).trim() === '近14天')[0];
  const btn30 = findNodes(presetPanel, (n) => n.tagName === 'BUTTON' && collectText(n).trim() === '近30天')[0];
  assert.equal(btn7.className.includes('is-active'), false);
  assert.equal(btn7.attributes['aria-pressed'], 'false');
  assert.equal(btn14.className.includes('is-active'), false);
  assert.equal(btn30.className.includes('is-active'), true);
  assert.equal(btn30.attributes['aria-pressed'], 'true');
  const presetDateInputs = findNodes(presetPanel, (n) => n.tagName === 'INPUT' && n.attributes.type === 'date');
  assert.equal(presetDateInputs.length, 2);
  assert.equal(presetDateInputs.every((inp) => !inp.className.includes('is-active')), true);

  // 2) 自定义日期区间：快捷预设均不高亮，起止日期输入框高亮强调色
  const customPanel = renderAnalyticsChatPanel({
    analyticsState: createAnalyticsChatState({
      shopKey: 'pdd:1',
      startDate: '2026-08-30',
      endDate: '2026-11-29',
    }),
    shops: [{ shop_key: 'pdd:1', platform: 'pdd', shop_name: '千万里户外运动' }],
    anchorToday,
    onQuickDatePreset: () => {},
  });
  const customPresetBtns = findNodes(customPanel, (n) => n.tagName === 'BUTTON' && n.className.includes('ana-preset-btn'));
  assert.equal(customPresetBtns.length, 3);
  assert.equal(customPresetBtns.every((b) => !b.className.includes('is-active') && b.attributes['aria-pressed'] === 'false'), true);
  const customDateInputs = findNodes(customPanel, (n) => n.tagName === 'INPUT' && n.attributes.type === 'date');
  assert.equal(customDateInputs.length, 2);
  assert.equal(customDateInputs.every((inp) => inp.className.includes('is-active')), true);
});


