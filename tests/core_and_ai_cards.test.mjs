import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  bridgeOriginPattern,
  buildBridgeHeaders,
  createBridgeClient,
  isLoopbackBridgeUrl,
  normalizeBridgeUrl,
  parseSseChunk,
} from '../background/bridge_client.js';
import {
  CARD_KINDS,
  classifyDiffCard,
  createDiffSelectionState,
  getCardVisualMeta,
  isCardSelectable,
  renderAiDiffCards,
} from '../dashboard/components/ai_diff_cards.js';
import {
  COLLECT_STATES,
  DEFAULT_COLLECT_SCOPE,
  createTbCollector,
  detectTbRiskReason,
  extractTbItemId,
  hasAnyCollectScope,
  hasUsableDescLayout,
  interpretDescCapture,
  normalizeCollectScope,
  stripDescSignature,
  summarizeContextFacts,
} from '../content/collect/tb_collector.js';
import { createShadowBar } from '../content/shadow_bar.js';
import { renderDamGallery } from '../dashboard/components/dam_gallery.js';
import { renderPlatformPacks } from '../dashboard/components/platform_packs.js';
import {
  addPathToList,
  filterCategoryTree,
  parseCategoryTreeText,
  parsePathsToTree,
  serializeTreeToPaths,
} from '../dashboard/components/category_tree.js';
import { renderAiChat } from '../dashboard/components/ai_chat.js';
import {
  filterModelEntries,
  normalizeModelList,
  renderAiCenter,
} from '../dashboard/components/ai_center.js';
import {
  createBrandSelect,
  describeBrandPublishBehavior,
  renderBrandBadge,
} from '../dashboard/components/brand_select.js';
import {
  renderBatchAssignModal,
  renderBrandSuggestModal,
} from '../dashboard/components/brand_batch.js';
import {
  renderHighlightedText,
  renderSafeMarkdown,
} from '../dashboard/components/kb_reader.js';
import { renderKbQaDrawer } from '../dashboard/components/kb_qa.js';
import { renderKbWorkbench } from '../dashboard/components/kb_workbench.js';
import { GLOBAL_KB_PARTITION_ID, MSG } from '../shared/protocol.js';
import { RiskGate } from '../shared/risk_gate.js';
import {
  createCoverThumbLoader,
  renderLibraryProductItem,
  resolveProductCoverSha256,
} from '../sidepanel/sidepanel.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXT_ROOT = path.resolve(__dirname, '..');

/**
 * 轻量级纯 JS DOM Shim（用于离线验证 el()、ShadowBar 与 AI 对比卡片渲染，
 * 同时显式禁止任何 innerHTML 写入）。
 */
function installDomShim() {
  class FakeNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.childNodes = [];
      this.parentNode = null;
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n === null || n === undefined) continue;
        const child = n instanceof FakeNode ? n : new FakeTextNode(String(n));
        child.parentNode = this;
        this.childNodes.push(child);
      }
    }
    appendChild(child) {
      this.append(child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    get textContent() {
      return this.childNodes.map((c) => c.textContent).join('');
    }
    set textContent(val) {
      this.childNodes = [];
      if (val !== undefined && val !== null && val !== '') {
        this.append(new FakeTextNode(String(val)));
      }
    }
  }

  class FakeTextNode extends FakeNode {
    constructor(text) {
      super(3);
      this._text = String(text);
    }
    get textContent() {
      return this._text;
    }
    set textContent(val) {
      this._text = String(val);
    }
  }

  class FakeElement extends FakeNode {
    constructor(tagName) {
      super(1);
      this.tagName = String(tagName).toUpperCase();
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this.className = '';
      this.checked = false;
      this.disabled = false;
      this.value = '';
      this.shadowRoot = null;
    }
    set innerHTML(_v) {
      throw new Error('TEST GUARD: 严禁使用 innerHTML');
    }
    get id() {
      return this.attributes.get('id') || '';
    }
    set id(v) {
      this.attributes.set('id', String(v));
    }
    setAttribute(k, v) {
      if (k === 'class') this.className = String(v);
      this.attributes.set(k, String(v));
    }
    getAttribute(k) {
      if (k === 'class') return this.className;
      return this.attributes.get(k) ?? null;
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    dispatchEvent(evt) {
      const list = this.listeners.get(evt.type) || [];
      for (const fn of list) fn({ ...evt, target: this });
      return true;
    }
    click() {
      this.dispatchEvent({ type: 'click' });
    }
    attachShadow() {
      this.shadowRoot = new FakeElement('#shadow-root');
      return this.shadowRoot;
    }
    findAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const child of this.childNodes) {
        if (child instanceof FakeElement) child.findAll(predicate, out);
      }
      return out;
    }
  }

  const docEl = new FakeElement('html');
  const bodyEl = new FakeElement('body');
  docEl.append(bodyEl);

  const fakeDocument = {
    documentElement: docEl,
    body: bodyEl,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeTextNode(text),
    getElementById: (id) => docEl.findAll((el) => el.id === id)[0] || null,
  };

  const prev = {
    document: globalThis.document,
    Node: globalThis.Node,
  };
  globalThis.document = fakeDocument;
  globalThis.Node = FakeNode;

  return {
    document: fakeDocument,
    restore() {
      globalThis.document = prev.document;
      globalThis.Node = prev.Node;
    },
  };
}

// =========================================================================
// 1. bridge_client.js 测试：Header X-Ext-Token & SSE 解析
// =========================================================================

test('bridge_client: normalizeBridgeUrl & X-Ext-Token header attachment', () => {
  assert.equal(normalizeBridgeUrl('http://127.0.0.1:8000///'), 'http://127.0.0.1:8000');
  assert.equal(normalizeBridgeUrl(''), 'http://127.0.0.1:8000');
  assert.equal(normalizeBridgeUrl('not-a-url'), 'http://127.0.0.1:8000');
  assert.equal(normalizeBridgeUrl('javascript:alert(1)'), 'http://127.0.0.1:8000');
  assert.equal(
    normalizeBridgeUrl('https://nas-lib.tail1234.ts.net/pdd///'),
    'https://nas-lib.tail1234.ts.net/pdd',
  );
  assert.equal(normalizeBridgeUrl('http://192.168.1.50:8000/'), 'http://192.168.1.50:8000');

  assert.equal(isLoopbackBridgeUrl('http://127.0.0.1:8000'), true);
  assert.equal(isLoopbackBridgeUrl('http://localhost:8000'), true);
  assert.equal(isLoopbackBridgeUrl('http://192.168.1.50:8000'), false);
  assert.equal(isLoopbackBridgeUrl('https://nas-lib.tail1234.ts.net'), false);

  assert.equal(bridgeOriginPattern('http://192.168.1.50:8000/api'), 'http://192.168.1.50/*');
  assert.equal(bridgeOriginPattern('https://nas-lib.tail1234.ts.net:8443/pdd'), 'https://nas-lib.tail1234.ts.net/*');
  assert.equal(bridgeOriginPattern('ftp://nas.local'), '');

  const withToken = buildBridgeHeaders({ token: 'secret-token-123' });
  assert.equal(withToken['X-Ext-Token'], 'secret-token-123');
  assert.equal(withToken['Content-Type'], 'application/json');
  assert.equal(withToken.Accept, 'application/json');

  const withoutToken = buildBridgeHeaders({ token: '   ', contentType: '' });
  assert.equal('X-Ext-Token' in withoutToken, false);
  assert.equal('Content-Type' in withoutToken, false);
});

test('bridge_client: parseSseChunk handles incremental chunks, CRLF, comments, and multi-line data', () => {
  const chunk1 = [
    ': keepalive comment',
    'event: progress',
    'id: 1',
    'data: {"status":"RUNNING","percent":40}',
    '',
    'event: log',
    'data: line1',
    'data: line2',
    '',
    'event: progress',
    'data: {"status":"COMP',
  ].join('\r\n');

  const first = parseSseChunk(chunk1);
  assert.equal(first.events.length, 2);
  assert.equal(first.events[0].event, 'progress');
  assert.equal(first.events[0].id, '1');
  assert.deepEqual(first.events[0].data, { status: 'RUNNING', percent: 40 });
  assert.equal(first.events[1].event, 'log');
  assert.equal(first.events[1].data, 'line1\nline2');
  assert.match(first.remainder, /"status":"COMP$/);

  const second = parseSseChunk(`${first.remainder}LETE","percent":100}\n\n`);
  assert.equal(second.events.length, 1);
  assert.deepEqual(second.events[0].data, { status: 'COMPLETE', percent: 100 });
  assert.equal(second.remainder, '');
});

test('bridge_client: createBridgeClient attaches X-Ext-Token on JSON & SSE fetch', async () => {
  const calls = [];
  const encoder = new TextEncoder();

  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.includes('/events')) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('event: progress\ndata: {"percent":50}\n\n'));
          controller.enqueue(encoder.encode('event: done\ndata: {"status":"COMPLETE","percent":100}\n\n'));
          controller.close();
        },
      });
      return { ok: true, status: 200, body: stream };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, version: 'v1' }),
    };
  };

  const client = createBridgeClient({
    getConfig: async () => ({
      bridgeUrl: 'http://127.0.0.1:8000/',
      bridgeToken: 'pair-tok-xyz',
    }),
    fetchImpl: mockFetch,
  });

  const health = await client.requestJson('/api/ext/v1/health');
  assert.deepEqual(health, { ok: true, version: 'v1' });
  assert.equal(calls[0].init.headers['X-Ext-Token'], 'pair-tok-xyz');

  const received = [];
  await client.subscribeSse('/api/ext/v1/jobs/job-1/events', {
    onEvent: (evt) => received.push(evt),
  });
  assert.equal(calls[1].init.headers['X-Ext-Token'], 'pair-tok-xyz');
  assert.equal(calls[1].init.headers.Accept, 'text/event-stream');
  assert.equal(received.length, 2);
  assert.equal(received[1].data.status, 'COMPLETE');
});

// =========================================================================
// 2. ai_diff_cards.js 测试：显著视觉分类、硬拦截禁选、精准确认载荷与 DOM 渲染
// =========================================================================

test('ai_diff_cards: classification, visual metadata, and strict blocking of RULE_BLOCKED/NEEDS_HUMAN', () => {
  const cards = [
    {
      card_id: 'c_add',
      op: 'ADD',
      title: '补充类目属性：材质',
      after: '304不锈钢',
      rationale: '符合拼多多类目必填属性规范',
    },
    {
      card_id: 'c_replace',
      op: 'REPLACE',
      title: '优化平台标题',
      before: '【限时抢购包邮】原淘宝标题',
      after: '示例品牌 RH-M12 不锈钢精密测量尺',
      before_media: { url: 'https://img.example.com/old.jpg', width: 800, height: 800 },
      after_media: { url: 'https://img.example.com/new.jpg', width: 1000, height: 1000 },
      rationale: '移除违禁促销词并突出型号材质',
    },
    {
      card_id: 'c_exclude',
      op: 'EXCLUDE',
      title: '排除含牛皮癣水印主图',
      before: 'main_04.jpg',
      rationale: '包含平台禁止的“全网最低价”角标',
    },
    {
      card_id: 'c_human',
      op: 'NEEDS_HUMAN',
      title: '需人工填写 SKU-03 商家编码',
      rationale: '严禁 AI 编造真实商家编码',
    },
    {
      card_id: 'c_blocked_explicit',
      op: 'RULE_BLOCKED',
      title: '尝试修改 SKU 价格',
      block_reason: '越权字段：严禁 AI 修改真实价格',
    },
    {
      card_id: 'c_blocked_by_validator',
      op: 'REPLACE',
      title: '选用低分辨率图片作为主图',
      rule_check: { passed: false, reason: '图片分辨率 600x600 < 800px，触发硬规范拦截' },
    },
  ];

  assert.equal(classifyDiffCard(cards[0]), CARD_KINDS.ADD);
  assert.equal(classifyDiffCard(cards[1]), CARD_KINDS.REPLACE);
  assert.equal(classifyDiffCard(cards[2]), CARD_KINDS.EXCLUDE);
  assert.equal(classifyDiffCard(cards[3]), CARD_KINDS.NEEDS_HUMAN);
  assert.equal(classifyDiffCard(cards[4]), CARD_KINDS.RULE_BLOCKED);
  assert.equal(classifyDiffCard(cards[5]), CARD_KINDS.RULE_BLOCKED);

  assert.equal(isCardSelectable(cards[0]), true);
  assert.equal(isCardSelectable(cards[1]), true);
  assert.equal(isCardSelectable(cards[2]), true);
  assert.equal(isCardSelectable(cards[3]), false);
  assert.equal(isCardSelectable(cards[4]), false);
  assert.equal(isCardSelectable(cards[5]), false);

  assert.equal(getCardVisualMeta(CARD_KINDS.ADD).pillText, '+ 新增');
  assert.equal(getCardVisualMeta(CARD_KINDS.REPLACE).pillText, '⇄ 替换');
  assert.equal(getCardVisualMeta(CARD_KINDS.EXCLUDE).pillText, '− 排除');
  assert.equal(getCardVisualMeta(CARD_KINDS.NEEDS_HUMAN).pillText, '! 人工必填');
  assert.equal(getCardVisualMeta(CARD_KINDS.RULE_BLOCKED).pillText, '⛔ 规则拦截');

  const state = createDiffSelectionState(cards, { preselectSelectable: true });
  assert.deepEqual(state.getSelectedIds(), ['c_add', 'c_replace', 'c_exclude']);

  // 试图强行勾选 RULE_BLOCKED 和 NEEDS_HUMAN 必须被忽略
  assert.equal(state.toggle('c_human', true), false);
  assert.equal(state.toggle('c_blocked_explicit', true), false);
  assert.equal(state.toggle('c_blocked_by_validator', true), false);
  state.selectAll();
  assert.deepEqual(state.getSelectedIds(), ['c_add', 'c_replace', 'c_exclude']);

  // 取消勾选排除项后验证汇总与确认载荷
  state.toggle('c_exclude', false);
  const summary = state.getSummary();
  assert.equal(summary.selectedCount, 2);
  assert.equal(summary.selectableCount, 3);
  assert.equal(summary.addCount, 1);
  assert.equal(summary.replaceCount, 1);
  assert.equal(summary.excludeCount, 0);
  assert.equal(summary.humanCount, 1);
  assert.equal(summary.blockedCount, 2);
  assert.equal(summary.summaryText, '已勾选 2/3 项变更（新增 1 · 替换 1 · 排除 0）');

  const payload = state.buildConfirmPayload('prop_2026_01');
  assert.deepEqual(payload, {
    proposal_id: 'prop_2026_01',
    confirmed_card_ids: ['c_add', 'c_replace'],
  });
});

test('ai_diff_cards: DOM render displays prominent ADD/REPLACE/EXCLUDE/BLOCKED cards without innerHTML and emits confirmed ids', async () => {
  const shim = installDomShim();
  try {
    let confirmedPayload = null;
    const proposal = {
      proposal_id: 'prop_dom_1',
      platform: 'pdd',
      skill_name: '三平台资料包规范整理',
      model: 'gpt-4o-mini',
      cards: [
        { card_id: 'add_1', op: 'ADD', title: '新增属性', after: '材质：铝合金', rationale: '规范补全' },
        {
          card_id: 'rep_1',
          op: 'REPLACE',
          title: '替换主图与标题',
          before: '旧标题含包邮',
          after: '新合规标题',
          before_media: { url: 'https://cdn.example.com/a.jpg', width: 800, height: 800 },
          after_media: { url: 'https://cdn.example.com/b.jpg', width: 1000, height: 1000 },
          rationale: '主图更清晰',
        },
        { card_id: 'exc_1', op: 'EXCLUDE', title: '排除低质图', before: 'detail_09.jpg', rationale: '有水印' },
        { card_id: 'hum_1', op: 'NEEDS_HUMAN', title: '补填商家编码', rationale: '必须人工填写' },
        { card_id: 'blk_1', op: 'RULE_BLOCKED', title: '禁止改价', block_reason: '严禁AI改价' },
      ],
    };

    const view = renderAiDiffCards({
      proposal,
      onConfirm: async (payload) => {
        confirmedPayload = payload;
      },
    });

    const root = view.element;
    const articles = root.findAll((el) => el.tagName === 'ARTICLE');
    assert.equal(articles.length, 5);
    assert.match(articles[0].className, /ai-card-add/);
    assert.match(articles[1].className, /ai-card-replace/);
    assert.match(articles[2].className, /ai-card-exclude/);
    assert.match(articles[3].className, /ai-card-human/);
    assert.match(articles[4].className, /ai-card-blocked/);

    // REPLACE 卡片必须有双栏视觉对比（原内容 / 替换后新内容）与缩略图
    const replacePanels = articles[1].findAll((el) =>
      el.className.split(/\s+/).includes('ai-diff-panel'),
    );
    assert.equal(replacePanels.length, 2);
    assert.match(articles[1].textContent, /原内容/);
    assert.match(articles[1].textContent, /替换后新内容/);
    const replaceImgs = articles[1].findAll((el) => el.tagName === 'IMG');
    assert.equal(replaceImgs.length, 2);

    // EXCLUDE 卡片必须展示「原件保留不删」
    assert.match(articles[2].textContent, /原件保留不删/);

    // 只有 ADD/REPLACE/EXCLUDE 有 checkbox；NEEDS_HUMAN & RULE_BLOCKED 绝对不能有 checkbox
    const checkboxes = root.findAll((el) => el.tagName === 'INPUT' && el.getAttribute('type') === 'checkbox');
    assert.equal(checkboxes.length, 3);
    assert.deepEqual(
      checkboxes.map((cb) => cb.dataset.cardId),
      ['add_1', 'rep_1', 'exc_1'],
    );
    assert.equal(articles[3].findAll((el) => el.tagName === 'INPUT').length, 0);
    assert.equal(articles[4].findAll((el) => el.tagName === 'INPUT').length, 0);

    // 取消勾选 exc_1 并点击确认按钮
    const excCheckbox = checkboxes[2];
    excCheckbox.checked = false;
    excCheckbox.dispatchEvent({ type: 'change' });

    const confirmBtn = root.findAll((el) => el.className.includes('ai-confirm-btn'))[0];
    assert.ok(confirmBtn);
    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 0));

    assert.deepEqual(confirmedPayload, {
      proposal_id: 'prop_dom_1',
      confirmed_card_ids: ['add_1', 'rep_1'],
    });
  } finally {
    shim.restore();
  }
});

// =========================================================================
// 3. tb_collector.js 测试：URL 提取、f= 剥离、风控路由与状态机
// =========================================================================

test('tb_collector: extractTbItemId & stripDescSignature', () => {
  assert.equal(
    extractTbItemId('https://detail.tmall.com/item.htm?id=789123456789&skuId=111'),
    '789123456789',
  );
  assert.equal(
    extractTbItemId('https://item.taobao.com/item.htm?spm=a1&id=12345678'),
    '12345678',
  );
  assert.equal(extractTbItemId('https://mms.pinduoduo.com/goods?id=12345678'), null);
  assert.equal(extractTbItemId('https://item.taobao.com/item.htm?id=123'), null);

  assert.equal(
    stripDescSignature('//h5api.m.tmall.com/h5/mtop.taobao.detail.getdesc/7.0/?f=abc123&id=789&type=1'),
    'https://h5api.m.tmall.com/h5/mtop.taobao.detail.getdesc/7.0/?id=789&type=1',
  );
  assert.equal(
    stripDescSignature('https://h5api.m.tmall.com/desc?f=onlysig'),
    'https://h5api.m.tmall.com/desc',
  );
});

test('tb_collector: detectTbRiskReason aligns with platforms/tb/material/risk.py', () => {
  assert.match(
    detectTbRiskReason({ url: 'https://login.taobao.com/member/login.jhtml', title: '', hit_selectors: [] }) || '',
    /登录态失效/,
  );
  assert.match(
    detectTbRiskReason({ url: 'https://detail.tmall.com/item.htm?x5sec=abc', title: '', hit_selectors: [] }) || '',
    /风控处罚/,
  );
  assert.match(
    detectTbRiskReason({ url: 'https://detail.tmall.com/item.htm?id=12345678', title: '安全验证', hit_selectors: [] }) || '',
    /页面标题出现风控提示/,
  );
  assert.match(
    detectTbRiskReason({
      url: 'https://detail.tmall.com/item.htm?id=12345678',
      title: '商品页',
      hit_selectors: ['#nc_1_wrapper'],
    }) || '',
    /滑块\/验证码/,
  );
  // context_ready=true 时忽略正文中的词（防商品介绍误报）
  assert.equal(
    detectTbRiskReason({
      url: 'https://detail.tmall.com/item.htm?id=12345678',
      title: '正常商品',
      context_ready: true,
      body_text: '请完成验证',
      hit_selectors: [],
    }),
    null,
  );
  // context_ready=false 时命中正文风控提示
  assert.match(
    detectTbRiskReason({
      url: 'https://detail.tmall.com/item.htm?id=12345678',
      title: '加载中',
      context_ready: false,
      body_text: '为了您的账户安全，请拖动滑块',
      hit_selectors: [],
    }) || '',
    /正文出现风控提示/,
  );
});

test('tb_collector: blocks immediately on risk signal and never starts ingest', async () => {
  const sent = [];
  const collector = createTbCollector({
    sendMessage: async (msg) => {
      sent.push(msg);
      if (msg.type === MSG.RISK_GET_STATE) return { ok: true, data: { breaks: {} } };
      return { ok: true, data: {} };
    },
    probeFn: async () => ({
      risk: {
        url: 'https://detail.tmall.com/item.htm?id=789123456789',
        title: '滑动验证',
        context_ready: false,
        hit_selectors: ['#nc_1_wrapper'],
        body_text: '',
      },
      contextJson: null,
      videoUrls: [],
    }),
    getPageUrl: () => 'https://detail.tmall.com/item.htm?id=789123456789',
  });

  const finalState = await collector.startCollect({ itemId: '789123456789' });
  assert.equal(finalState.status, COLLECT_STATES.BLOCKED);
  assert.ok(sent.some((m) => m.type === MSG.RISK_TRIGGER_BREAK));
  assert.equal(sent.some((m) => m.type === MSG.COLLECT_TB_START), false);
});

test('tb_collector: clean collect streams SSE progress to COMPLETE without auto-packing', async () => {
  const sent = [];
  const sampleContext = JSON.stringify({
    loaderData: {
      home: {
        data: {
          res: {
            item: {
              itemId: '789123456789',
              title: '测试不锈钢尺',
              images: ['https://img.alicdn.com/1.jpg'],
              pcADescUrl: '//h5api.m.tmall.com/desc?f=dropme&id=789123456789',
            },
            seller: { shopName: '测试店' },
            skuBase: { skus: [{ skuId: '1001' }] },
          },
        },
      },
    },
  });

  let fetchedDescUrl = '';
  const collector = createTbCollector({
    sendMessage: async (msg) => {
      sent.push(msg);
      if (msg.type === MSG.RISK_GET_STATE) return { ok: true, data: { breaks: {} } };
      if (msg.type === MSG.CHECK_TB_LOGIN_COOKIES) return { ok: true, data: { logged: true, matchedNames: ['unb'] } };
      if (msg.type === MSG.COLLECT_TB_START) return { ok: true, data: { job_id: 'job_99', core_id: 'core_789' } };
      return { ok: true, data: {} };
    },
    probeFn: async () => ({
      risk: {
        url: 'https://detail.tmall.com/item.htm?id=789123456789',
        title: '测试不锈钢尺-tmall.com',
        context_ready: true,
        hit_selectors: [],
        body_text: '',
      },
      contextJson: sampleContext,
      videoUrls: ['https://video.alicdn.com/v1.mp4'],
    }),
    fetchDescFn: async (descUrl) => {
      fetchedDescUrl = stripDescSignature(descUrl);
      return { ok: true, payload: 'mtopjsonp1({"data":{}})', riskReason: null };
    },
    getPageUrl: () => 'https://detail.tmall.com/item.htm?id=789123456789',
  });

  const started = await collector.startCollect({ itemId: '789123456789', includeVideos: true });
  assert.equal(started.status, COLLECT_STATES.COLLECTING);
  assert.equal(started.jobId, 'job_99');
  assert.equal(fetchedDescUrl, 'https://h5api.m.tmall.com/desc?id=789123456789');

  const mid = collector.handleProgressMessage({
    type: MSG.COLLECT_JOB_PROGRESS,
    job_id: 'job_99',
    status: 'RUNNING',
    percent: 60,
    stats: { main: 5, sku: 4, detail: 10, video: 0 },
    stage: '下载详情图',
  });
  assert.equal(mid.percent, 60);
  assert.equal(mid.counts.detail, 10);

  const done = collector.handleProgressMessage({
    type: MSG.COLLECT_JOB_PROGRESS,
    job_id: 'job_99',
    status: 'COMPLETE',
    core_id: 'core_789',
    stats: { main: 5, sku: 4, detail: 18, video: 1 },
  });
  assert.equal(done.status, COLLECT_STATES.COMPLETE);
  assert.equal(done.percent, 100);
  assert.equal(done.counts.video, 1);
  // 严禁采集完成后自动触发三平台打包
  assert.equal(sent.some((m) => m.type === MSG.PACK_COMPILE), false);
});

test('tb_collector: checkDedupe refreshes unreachable/failed state back to connected IDLE', async () => {
  let online = false;
  const states = [];
  const collector = createTbCollector({
    sendMessage: async (msg) => {
      if (msg.type === MSG.COLLECT_CHECK) {
        if (!online) return { ok: false, error: '无法连接本地服务' };
        return { ok: true, data: { exists: true, revision: 2, core_id: 'core_916' } };
      }
      if (msg.type === MSG.RISK_GET_STATE) return { ok: true, data: { breaks: {} } };
      if (msg.type === MSG.PROBE_TB_MAIN_WORLD) return { ok: false, error: 'probe_failed' };
      return { ok: true, data: {} };
    },
    onStateChange: (s) => states.push({ ...s }),
    getPageUrl: () => 'https://detail.tmall.com/item.htm?id=916678331337',
  });

  const first = await collector.checkDedupe('916678331337');
  assert.equal(first.checking, false);
  assert.equal(first.dedupe?.status, 'unreachable');
  assert.ok(states.some((s) => s.checking === true));

  online = true;
  const refreshed = await collector.checkDedupe('916678331337');
  assert.equal(refreshed.checking, false);
  assert.equal(refreshed.dedupe?.exists, true);
  assert.equal(refreshed.coreId, 'core_916');
});

test('tb_collector: default probe uses SW PROBE_TB_MAIN_WORLD (chrome.scripting MAIN world)', async () => {
  const sent = [];
  const sampleContext = JSON.stringify({
    loaderData: {
      home: {
        data: {
          res: {
            item: {
              itemId: '916678331337',
              title: '主世界探针商品',
              images: ['https://img.alicdn.com/a.jpg'],
            },
            seller: { shopName: '测试旗舰店' },
            skuBase: { skus: [] },
          },
        },
      },
    },
  });

  const collector = createTbCollector({
    sendMessage: async (msg) => {
      sent.push(msg);
      if (msg.type === MSG.RISK_GET_STATE) return { ok: true, data: { breaks: {} } };
      if (msg.type === MSG.PROBE_TB_MAIN_WORLD) {
        return {
          ok: true,
          data: {
            risk: {
              url: 'https://detail.tmall.com/item.htm?id=916678331337',
              title: '主世界探针商品-tmall.com',
              context_ready: true,
              hit_selectors: [],
              body_text: '',
            },
            contextJson: sampleContext,
            videoUrls: [],
          },
        };
      }
      if (msg.type === MSG.CHECK_TB_LOGIN_COOKIES) return { ok: true, data: { logged: true, matchedNames: ['unb'] } };
      if (msg.type === MSG.COLLECT_TB_START) return { ok: true, data: { job_id: 'job_main_1', core_id: 'core_916' } };
      return { ok: true, data: {} };
    },
    getPageUrl: () => 'https://detail.tmall.com/item.htm?id=916678331337',
  });

  const started = await collector.startCollect({ itemId: '916678331337' });
  assert.equal(started.status, COLLECT_STATES.COLLECTING);
  assert.equal(started.jobId, 'job_main_1');
  assert.ok(sent.some((m) => m.type === MSG.PROBE_TB_MAIN_WORLD));
});

test('tb_collector: interpretDescCapture blocks on risk payload and passes clean getdesc JSON', () => {
  assert.equal(interpretDescCapture({ ok: true, payload: '{"ret":["RGV587_ERROR::SM"]}' }).riskReason !== null, true);
  assert.match(interpretDescCapture({ riskReason: '详情页被跳转到登录页' }).riskReason, /登录页/);
  const clean = interpretDescCapture({ ok: true, payload: '{"ret":["SUCCESS::调用成功"],"data":{}}' });
  assert.equal(clean.ok, true);
  assert.equal(clean.riskReason, null);
  const timeout = interpretDescCapture({ ok: false, error: '详情页加载超时' });
  assert.equal(timeout.ok, false);
  assert.equal(timeout.riskReason, null);
  assert.match(timeout.error, /超时/);
});

function makeDescCollector({ captureResponse }) {
  const sent = [];
  const contextJson = JSON.stringify({
    loaderData: {
      home: {
        data: {
          res: {
            item: {
              itemId: '916678331337',
              title: '详情捕获商品',
              images: ['https://img.alicdn.com/a.jpg'],
              pcADescUrl:
                '//market.m.taobao.com/app/detail-project/desc/index.html?id=916678331337&descVersion=7.0&type=1&f=desc/sig&sellerType=B',
            },
            seller: { shopName: '测试旗舰店' },
            skuBase: { skus: [] },
          },
        },
      },
    },
  });
  const collector = createTbCollector({
    sendMessage: async (msg) => {
      sent.push(msg);
      if (msg.type === MSG.RISK_GET_STATE) return { ok: true, data: { breaks: {} } };
      if (msg.type === MSG.CHECK_TB_LOGIN_COOKIES) return { ok: true, data: { logged: true, matchedNames: ['unb'] } };
      if (msg.type === MSG.COLLECT_TB_DESC_CAPTURE) return { ok: true, data: captureResponse };
      if (msg.type === MSG.COLLECT_TB_START) return { ok: true, data: { job_id: 'job_desc', core_id: 'core_916' } };
      return { ok: true, data: {} };
    },
    probeFn: async () => ({
      risk: { url: 'https://detail.tmall.com/item.htm?id=916678331337', title: 'ok', context_ready: true, hit_selectors: [], body_text: '' },
      contextJson,
      videoUrls: [],
    }),
    descGate: new RiskGate({ jitterMinMs: 0, jitterMaxMs: 0 }),
    getPageUrl: () => 'https://detail.tmall.com/item.htm?id=916678331337',
  });
  return { collector, sent };
}

test('tb_collector: default desc path asks SW to capture page getdesc with f= stripped (L2 gated)', async () => {
  const payload = '{"ret":["SUCCESS::调用成功"],"data":{"components":{"layout":[],"componentData":{}}}}';
  const { collector, sent } = makeDescCollector({ captureResponse: { ok: true, payload } });
  const started = await collector.startCollect({ itemId: '916678331337' });
  assert.equal(started.status, COLLECT_STATES.COLLECTING);

  const captureMsg = sent.find((m) => m.type === MSG.COLLECT_TB_DESC_CAPTURE);
  assert.ok(captureMsg, '必须经 SW 后台详情页捕获');
  assert.equal(
    captureMsg.payload.desc_url,
    'https://market.m.taobao.com/app/detail-project/desc/index.html?id=916678331337&descVersion=7.0&type=1&sellerType=B',
  );
  const ingest = sent.find((m) => m.type === MSG.COLLECT_TB_START);
  assert.equal(ingest.payload.desc_payload, payload);
  assert.equal(ingest.payload.desc_error, '');
});

test('tb_collector: desc capture timeout keeps main/SKU collect going and reports desc_error', async () => {
  const { collector, sent } = makeDescCollector({
    captureResponse: { ok: false, payload: null, riskReason: null, error: '详情页加载超时，未捕获到 getdesc 响应' },
  });
  const started = await collector.startCollect({ itemId: '916678331337' });
  assert.equal(started.status, COLLECT_STATES.COLLECTING);
  const ingest = sent.find((m) => m.type === MSG.COLLECT_TB_START);
  assert.equal(ingest.payload.desc_payload, null);
  assert.match(ingest.payload.desc_error, /超时/);
});

test('tb_collector: desc page redirected to login triggers global risk break, no ingest', async () => {
  const { collector, sent } = makeDescCollector({
    captureResponse: { ok: false, payload: null, riskReason: '详情页被跳转到登录页（登录态失效）' },
  });
  const state = await collector.startCollect({ itemId: '916678331337' });
  assert.equal(state.status, COLLECT_STATES.BLOCKED);
  assert.ok(sent.some((m) => m.type === MSG.RISK_TRIGGER_BREAK));
  assert.equal(sent.some((m) => m.type === MSG.COLLECT_TB_START), false);
});

test('tb_collector: summarizeContextFacts prefers headImageVO.images and hasUsableDescLayout validates layout', () => {
  const summary = summarizeContextFacts({
    loaderData: {
      home: {
        data: {
          res: {
            item: {
              itemId: '916678331337',
              title: '挂包',
              images: ['https://img.alicdn.com/3x4_1.png'],
            },
            componentsVO: {
              headImageVO: {
                images: [
                  'https://img.alicdn.com/1x1_1.jpg',
                  'https://img.alicdn.com/1x1_2.png',
                  'https://img.alicdn.com/1x1_3.png',
                ],
              },
            },
            seller: { sellerNick: '示例品牌旗舰店' },
            skuBase: { skus: [] },
          },
        },
      },
    },
  });
  assert.equal(summary.mainImageCount, 3);
  assert.equal(hasUsableDescLayout('{"data":{"components":{"layout":[{"ID":"p1","key":"desc_single_image"}]}}}'), true);
  assert.equal(hasUsableDescLayout('mtopjsonp7({"data":{"components":{"layout":[{"ID":"p1"}]}}});'), true);
  assert.equal(hasUsableDescLayout('{"data":{"components":{"layout":[]}}}'), false);
  assert.equal(hasUsableDescLayout('not-json'), false);
});

test('tb_collector: reuses same-page passive getdesc without opening background tab (0 extra Taobao calls)', async () => {
  const sent = [];
  const inlinePayload =
    '{"ret":["SUCCESS::调用成功"],"data":{"components":{"layout":[{"ID":"p1","key":"desc_single_image"}],"componentData":{"p1":{"model":{"picUrl":"https://img.alicdn.com/d1.jpg"}}}}}}';
  const contextJson = JSON.stringify({
    loaderData: {
      home: {
        data: {
          res: {
            item: {
              itemId: '916678331337',
              title: '同页复用详情商品',
              images: ['https://img.alicdn.com/3x4.png'],
              pcADescUrl: '//market.m.taobao.com/app/detail-project/desc/index.html?id=916678331337&f=sig',
            },
            componentsVO: {
              headImageVO: { images: ['https://img.alicdn.com/1x1.jpg'] },
            },
            seller: { shopName: '测试旗舰店' },
            skuBase: { skus: [] },
          },
        },
      },
    },
  });
  const collector = createTbCollector({
    sendMessage: async (msg) => {
      sent.push(msg);
      if (msg.type === MSG.RISK_GET_STATE) return { ok: true, data: { breaks: {} } };
      if (msg.type === MSG.CHECK_TB_LOGIN_COOKIES) return { ok: true, data: { logged: true, matchedNames: ['unb'] } };
      if (msg.type === MSG.COLLECT_TB_START) return { ok: true, data: { job_id: 'job_inline', core_id: 'core_916' } };
      return { ok: true, data: {} };
    },
    probeFn: async () => ({
      risk: { url: 'https://detail.tmall.com/item.htm?id=916678331337', title: 'ok', context_ready: true, hit_selectors: [], body_text: '' },
      contextJson,
      videoUrls: [],
      descPayload: inlinePayload,
    }),
    descGate: new RiskGate({ jitterMinMs: 0, jitterMaxMs: 0 }),
    getPageUrl: () => 'https://detail.tmall.com/item.htm?id=916678331337',
  });

  const started = await collector.startCollect({ itemId: '916678331337' });
  assert.equal(started.status, COLLECT_STATES.COLLECTING);
  assert.equal(
    sent.some((m) => m.type === MSG.COLLECT_TB_DESC_CAPTURE),
    false,
    '同页已捕获到有效详情 layout 时严禁再开后台详情页',
  );
  const ingest = sent.find((m) => m.type === MSG.COLLECT_TB_START);
  assert.equal(ingest.payload.desc_payload, inlinePayload);
  assert.equal(ingest.payload.desc_error, '');
});

test('tb_collector: same-page passive getdesc risk blocks immediately without fallback tab', async () => {
  const sent = [];
  const contextJson = JSON.stringify({
    loaderData: {
      home: {
        data: {
          res: {
            item: {
              itemId: '916678331337',
              title: '同页风控商品',
              images: ['https://img.alicdn.com/a.jpg'],
              pcADescUrl: '//market.m.taobao.com/app/detail-project/desc/index.html?id=916678331337',
            },
            seller: { shopName: '测试旗舰店' },
            skuBase: { skus: [] },
          },
        },
      },
    },
  });
  const collector = createTbCollector({
    sendMessage: async (msg) => {
      sent.push(msg);
      if (msg.type === MSG.RISK_GET_STATE) return { ok: true, data: { breaks: {} } };
      if (msg.type === MSG.CHECK_TB_LOGIN_COOKIES) return { ok: true, data: { logged: true, matchedNames: ['unb'] } };
      return { ok: true, data: {} };
    },
    probeFn: async () => ({
      risk: { url: 'https://detail.tmall.com/item.htm?id=916678331337', title: 'ok', context_ready: true, hit_selectors: [], body_text: '' },
      contextJson,
      videoUrls: [],
      descPayload: '{"ret":["RGV587_ERROR::SM"]}',
    }),
    descGate: new RiskGate({ jitterMinMs: 0, jitterMaxMs: 0 }),
    getPageUrl: () => 'https://detail.tmall.com/item.htm?id=916678331337',
  });

  const state = await collector.startCollect({ itemId: '916678331337' });
  assert.equal(state.status, COLLECT_STATES.BLOCKED);
  assert.ok(sent.some((m) => m.type === MSG.RISK_TRIGGER_BREAK));
  assert.equal(sent.some((m) => m.type === MSG.COLLECT_TB_DESC_CAPTURE), false);
  assert.equal(sent.some((m) => m.type === MSG.COLLECT_TB_START), false);
});

test('tb_collector: falls back to background desc capture when same-page passive getdesc has empty layout', async () => {
  const sent = [];
  const fallbackPayload =
    '{"ret":["SUCCESS::调用成功"],"data":{"components":{"layout":[{"ID":"p1","key":"desc_single_image"}],"componentData":{"p1":{"model":{"picUrl":"https://img.alicdn.com/d1.jpg"}}}}}}';
  const contextJson = JSON.stringify({
    loaderData: {
      home: {
        data: {
          res: {
            item: {
              itemId: '916678331337',
              title: '空layout回退商品',
              images: ['https://img.alicdn.com/a.jpg'],
              pcADescUrl: '//market.m.taobao.com/app/detail-project/desc/index.html?id=916678331337&f=drop',
            },
            seller: { shopName: '测试旗舰店' },
            skuBase: { skus: [] },
          },
        },
      },
    },
  });
  const collector = createTbCollector({
    sendMessage: async (msg) => {
      sent.push(msg);
      if (msg.type === MSG.RISK_GET_STATE) return { ok: true, data: { breaks: {} } };
      if (msg.type === MSG.CHECK_TB_LOGIN_COOKIES) return { ok: true, data: { logged: true, matchedNames: ['unb'] } };
      if (msg.type === MSG.COLLECT_TB_DESC_CAPTURE) return { ok: true, data: { ok: true, payload: fallbackPayload } };
      if (msg.type === MSG.COLLECT_TB_START) return { ok: true, data: { job_id: 'job_fb', core_id: 'core_916' } };
      return { ok: true, data: {} };
    },
    probeFn: async () => ({
      risk: { url: 'https://detail.tmall.com/item.htm?id=916678331337', title: 'ok', context_ready: true, hit_selectors: [], body_text: '' },
      contextJson,
      videoUrls: [],
      descPayload: '{"ret":["SUCCESS::调用成功"],"data":{"components":{"layout":[],"componentData":{}}}}',
    }),
    descGate: new RiskGate({ jitterMinMs: 0, jitterMaxMs: 0 }),
    getPageUrl: () => 'https://detail.tmall.com/item.htm?id=916678331337',
  });

  const state = await collector.startCollect({ itemId: '916678331337' });
  assert.equal(state.status, COLLECT_STATES.COLLECTING);
  assert.ok(sent.some((m) => m.type === MSG.COLLECT_TB_DESC_CAPTURE));
  const ingest = sent.find((m) => m.type === MSG.COLLECT_TB_START);
  assert.equal(ingest.payload.desc_payload, fallbackPayload);
});

// =========================================================================
// 4. shadow_bar.js 共享契约测试
// =========================================================================

test('shadow_bar: satisfies shared contract (setBadge/setMidContent/setActions/toggleDrawer/setCollapsed/destroy)', () => {
  const shim = installDomShim();
  try {
    const collapseEvents = [];
    const bar = createShadowBar({
      id: 'test-bar',
      title: '测试顶条',
      badgeText: '待命',
      badgeTone: 'neutral',
      onCollapseChange: (collapsed) => collapseEvents.push(collapsed),
    });

    assert.ok(bar.host);
    assert.ok(bar.shadow);
    assert.ok(bar.barEl);
    assert.ok(bar.drawerEl);

    bar.setBadge('采集中 50%', 'primary');
    assert.match(bar.barEl.textContent, /采集中 50%/);

    bar.setMidContent(document.createElement('span'), '进度信息');
    assert.match(bar.barEl.textContent, /进度信息/);

    bar.setActions(document.createElement('button'));
    bar.setDrawerContent('抽屉明细');
    assert.equal(bar.toggleDrawer(true), true);
    assert.match(bar.drawerEl.className, /is-open/);
    assert.equal(bar.toggleDrawer(), false);

    assert.equal(bar.setCollapsed(true), true);
    assert.equal(bar.setCollapsed(false), false);
    assert.deepEqual(collapseEvents, [true, false]);

    bar.destroy();
    assert.equal(document.getElementById('test-bar'), null);
  } finally {
    shim.restore();
  }
});

test('shadow_bar: supports independent corner dock, wide/compact size, live ticker, alert badge, and user-close respect', () => {
  const shim = installDomShim();
  try {
    const drawerEvents = [];
    let sidePanelClicks = 0;
    const bar = createShadowBar({
      id: 'test-dock-bar',
      title: '拼多多 素材空间',
      badgeText: '就绪',
      badgeTone: 'success',
      drawerTitle: '拼多多 上传日志',
      onDrawerChange: (open) => drawerEvents.push(open),
      onOpenSidePanel: () => {
        sidePanelClicks += 1;
      },
    });

    // 浮窗独立于顶部条外壳，默认右下角紧凑尺寸
    assert.match(bar.drawerEl.className, /dock-br/);
    assert.match(bar.drawerEl.className, /size-compact/);
    assert.equal(bar.isDrawerOpen(), false);

    // 停靠角与宽窄态切换
    assert.equal(bar.setDockPosition('tr'), 'tr');
    assert.match(bar.drawerEl.className, /dock-tr/);
    assert.match(bar.tickerEl.className, /dock-tr/);
    assert.equal(bar.setDrawerSize('wide'), 'wide');
    assert.match(bar.drawerEl.className, /size-wide/);

    // 抽屉关闭时设置 Live Ticker 立即展示，且异常计数递增
    bar.setLiveTicker('批次 4 · 正在上传 SK502_主图视频_1.mp4', 'warn');
    assert.match(bar.tickerEl.className, /is-visible/);
    assert.match(bar.tickerEl.className, /tone-warn/);
    assert.match(bar.tickerEl.textContent, /SK502_主图视频_1\.mp4/);
    assert.equal(bar.incrementAlertCount(), 1);
    assert.equal(bar.incrementAlertCount(), 2);
    assert.equal(bar.getAlertCount(), 2);

    // 打开抽屉后：隐藏 Live Ticker、清零未读异常计数、通知 onDrawerChange
    assert.equal(bar.toggleDrawer(true, { userInitiated: true }), true);
    assert.equal(bar.isDrawerOpen(), true);
    assert.equal(bar.getAlertCount(), 0);
    assert.doesNotMatch(bar.tickerEl.className, /is-visible/);

    // 点击控制栏的「侧边栏」按钮触发回调
    const findNode = (root, pred) => {
      if (!root) return null;
      if (pred(root)) return root;
      for (const ch of root.childNodes || []) {
        const hit = findNode(ch, pred);
        if (hit) return hit;
      }
      return null;
    };
    const sideBtn = findNode(bar.drawerEl, (n) => n.getAttribute?.('data-role') === 'open-sidepanel');
    assert.ok(sideBtn);
    sideBtn.click();
    assert.equal(sidePanelClicks, 1);

    // 点击控制栏停靠切换按钮：tr -> bl
    const dockBtn = findNode(bar.drawerEl, (n) => n.getAttribute?.('data-role') === 'dock-switch');
    assert.ok(dockBtn);
    dockBtn.click();
    assert.match(bar.drawerEl.className, /dock-bl/);

    // 用户手动关闭浮窗后：Live Ticker 恢复展示，且非强制后台调用不会打扰式弹开
    assert.equal(bar.toggleDrawer(false, { userInitiated: true }), false);
    assert.match(bar.tickerEl.className, /is-visible/);
    assert.equal(bar.toggleDrawer(true), false, '用户关闭后非强制调用不得反复弹开');
    assert.equal(bar.toggleDrawer(true, { force: true }), true, '风控/Diff 等强制模式可展开浮窗');
    assert.deepEqual(drawerEvents, [true, false, true]);

    bar.clearLiveTicker();
    bar.toggleDrawer(false, { userInitiated: true });
    assert.doesNotMatch(bar.tickerEl.className, /is-visible/);

    bar.destroy();
  } finally {
    shim.restore();
  }
});

// =========================================================================
// 5. manifest.json 结构与全扩展零 innerHTML 安全审计
// =========================================================================

test('manifest.json: valid MV3 structure and permissions', () => {
  const manifestPath = path.join(EXT_ROOT, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background?.service_worker, 'background/service_worker.js');
  assert.equal(manifest.background?.type, 'module');
  assert.equal(manifest.side_panel?.default_path, 'sidepanel/index.html');
  assert.equal(manifest.options_page, 'dashboard/index.html');

  for (const perm of ['sidePanel', 'storage', 'cookies', 'tabs', 'scripting']) {
    assert.ok(manifest.permissions.includes(perm), `缺少权限: ${perm}`);
  }
  assert.equal(manifest.optional_host_permissions, undefined, '固定绑定后端 API 模式下不声明动态 optional_host_permissions');
  assert.ok(
    Array.isArray(manifest.host_permissions) && manifest.host_permissions.includes('http://127.0.0.1/*'),
    '开发态默认静态 host_permissions 应包含 http://127.0.0.1/*',
  );
  assert.ok(
    manifest.content_scripts.some((cs) => cs.js.includes('content/collect/collector_bar.js')),
    'content_scripts 必须包含 collector_bar.js',
  );
  assert.ok(
    Array.isArray(manifest.web_accessible_resources) && manifest.web_accessible_resources.length > 0,
    '必须声明 web_accessible_resources 供动态 ESM 导入',
  );
});

test('security audit: zero innerHTML usage across Track 3 JS modules', () => {
  const ownedJsFiles = [
    'background/bridge_client.js',
    'background/service_worker.js',
    'content/shadow_bar.js',
    'content/collect/main_world_probe.js',
    'content/collect/tb_collector.js',
    'content/collect/collector_bar.js',
    'sidepanel/sidepanel.js',
    'dashboard/dashboard.js',
    'dashboard/components/ai_diff_cards.js',
    'dashboard/components/dam_gallery.js',
    'dashboard/components/platform_packs.js',
    'dashboard/components/category_tree.js',
    'dashboard/components/ai_center.js',
    'dashboard/components/ai_chat.js',
    'dashboard/components/brand_select.js',
    'dashboard/components/brand_batch.js',
    'dashboard/components/kb_reader.js',
    'dashboard/components/kb_qa.js',
    'dashboard/components/kb_workbench.js',
  ];

  for (const rel of ownedJsFiles) {
    const content = fs.readFileSync(path.join(EXT_ROOT, rel), 'utf-8');
    assert.equal(
      /\.innerHTML\s*=/.test(content),
      false,
      `${rel} 违反安全红线：禁止使用 innerHTML`,
    );
  }
});

test('dam_gallery: Scheme A two zones (空间补充区上传 + 本地留档区不上传), default discard to supplement, video support & save rename', async () => {
  const shim = installDomShim();
  try {
    let savedPayload = null;
    const root = renderDamGallery({
      product: {
        core_id: 'tb_916678331337',
        assets: [
          { asset_id: 'a1', role: 'main', position: 1, filename: 'main_1.png', width: 750, height: 1000, size_bytes: 102400 },
          { asset_id: 'a2', role: 'sku', position: 1, filename: 'sku_1.png', width: 800, height: 800, size_bytes: 204800, source_text: '颜色分类：黑色' },
          { asset_id: 'a3', role: 'detail', position: 1, filename: 'detail_1.jpg', width: 790, height: 1200, size_bytes: 150000 },
          { asset_id: 'a4', sha256: '4'.repeat(64), role: 'supplement', position: 1, filename: 'BCT0208_补充视频_01.mp4', mime_type: 'video/mp4', size_bytes: 300000 },
        ],
      },
      onSaveAssets: async (payload) => {
        savedPayload = payload;
        return payload.assets.map((item) =>
          item.asset_id === 'a1' ? { ...item, filename: 'BCT0208_补充图_01.png' } : item,
        );
      },
    });

    const walk = (node, acc = []) => {
      acc.push(node);
      for (const c of node.childNodes || []) walk(c, acc);
      return acc;
    };
    const allNodes = walk(root);
    const sections = allNodes.filter((n) => n.tagName === 'SECTION' && String(n.className).includes('dam-section'));
    assert.equal(sections.length, 6, '全部素材下必须按 主图/SKU/详情图/视频/空间补充区（上传）/本地留档区（不上传）分区展示');
    assert.ok(root.textContent.includes('空间补充区（上传）'));
    assert.ok(root.textContent.includes('本地留档区（不上传）'));
    assert.equal(
      allNodes.some((n) => String(n.className || '').includes('dam-meta') || String(n.className || '').includes('dam-text')),
      false,
      '卡片名称下方不得展示大小/ID 或无来源文字块',
    );
    assert.equal(root.textContent.includes('无来源文字'), false);
    assert.equal(root.textContent.includes('KB'), false);

    // 验证空间补充区的视频卡片渲染为 <video>（而非 <img>）
    const videoNodes = allNodes.filter((n) => n.tagName === 'VIDEO');
    assert.equal(videoNodes.length, 1, '空间补充区视频必须渲染为可播放 <video> 节点');

    // 核心区默认弃用按钮：弃用→补充；另有「留档」按钮移入本地留档区
    const discardBtn = allNodes.find((n) => n.tagName === 'BUTTON' && n.textContent === '弃用→补充');
    const archiveBtn = allNodes.find((n) => n.tagName === 'BUTTON' && n.textContent === '留档');
    assert.ok(discardBtn, '核心区卡片应提供默认「弃用→补充」按钮');
    assert.ok(archiveBtn, '核心区卡片应提供「留档」按钮');

    // 把 a1 弃用移入空间补充区（默认），把 a2 移入本地留档区
    discardBtn.dispatchEvent({ type: 'click' });
    const skuArchiveBtn = walk(root)
      .filter((n) => n.tagName === 'BUTTON' && n.textContent === '留档')[0];
    skuArchiveBtn.dispatchEvent({ type: 'click' });

    const saveBtn = walk(root).find((n) => n.tagName === 'BUTTON' && n.textContent.includes('保存变更并同步文件名'));
    assert.ok(saveBtn, '必须提供显式「保存变更并同步文件名」按钮');
    saveBtn.dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 15));

    assert.ok(savedPayload, '点击保存后应提交更新载荷');
    const movedToSup = savedPayload.assets.find((a) => a.asset_id === 'a1');
    const movedToBackup = savedPayload.assets.find((a) => a.asset_id === 'a2');
    assert.equal(movedToSup.role, 'supplement');
    assert.equal(movedToBackup.role, 'backup');
    assert.ok(root.textContent.includes('BCT0208_补充图_01.png'), '保存成功后应回显规范化后的新文件名');
  } finally {
    shim.restore();
  }
});

test('dam_gallery: shows 1:1 and 3:4 main sections conditionally (有则展示 无则隐藏)', () => {
  const shim = installDomShim();
  try {
    const walk = (node, acc = []) => {
      acc.push(node);
      for (const c of node.childNodes || []) walk(c, acc);
      return acc;
    };
    const sectionTitles = (root) =>
      walk(root)
        .filter((n) => n.tagName === 'H3' && String(n.className).includes('dam-section-title'))
        .map((n) => n.textContent);
    const tabLabels = (root) =>
      walk(root)
        .filter((n) => n.tagName === 'BUTTON' && String(n.className).includes('dash-pill-btn'))
        .map((n) => n.textContent);

    // 1. 同时有 1:1 与 3:4 主图 → 两个主图区与标签都展示
    const bothRoot = renderDamGallery({
      product: {
        core_id: 'tb_both',
        assets: [
          { asset_id: 'm1', role: 'main', position: 1, filename: '主图1-1_01.jpg', width: 800, height: 800 },
          { asset_id: 'v1', role: 'main_3x4', position: 1, filename: '主图3-4_01.png', width: 750, height: 1000 },
        ],
      },
    });
    assert.deepEqual(sectionTitles(bothRoot).slice(0, 2), ['1:1 主图', '3:4 主图']);
    assert.ok(tabLabels(bothRoot).some((t) => t.startsWith('1:1 主图')));
    assert.ok(tabLabels(bothRoot).some((t) => t.startsWith('3:4 主图')));

    // 2. 仅有 1:1 主图 → 隐藏 3:4 主图区与标签
    const onlySquareRoot = renderDamGallery({
      product: {
        core_id: 'tb_1x1',
        assets: [{ asset_id: 'm1', role: 'main', position: 1, filename: '主图1-1_01.jpg', width: 800, height: 800 }],
      },
    });
    assert.equal(sectionTitles(onlySquareRoot).includes('1:1 主图'), true);
    assert.equal(sectionTitles(onlySquareRoot).includes('3:4 主图'), false);
    assert.equal(tabLabels(onlySquareRoot).some((t) => t.startsWith('3:4 主图')), false);

    // 3. 仅有 3:4 主图 → 隐藏 1:1 主图区与标签
    const onlyVerticalRoot = renderDamGallery({
      product: {
        core_id: 'tb_3x4',
        assets: [{ asset_id: 'v1', role: 'main_3x4', position: 1, filename: '主图3-4_01.png', width: 750, height: 1000 }],
      },
    });
    assert.equal(sectionTitles(onlyVerticalRoot).includes('1:1 主图'), false);
    assert.equal(sectionTitles(onlyVerticalRoot).includes('3:4 主图'), true);
    assert.equal(tabLabels(onlyVerticalRoot).some((t) => t.startsWith('1:1 主图')), false);

    // 4. 两者都无 → 两个主图区均隐藏
    const neitherRoot = renderDamGallery({
      product: { core_id: 'tb_none', assets: [] },
    });
    assert.equal(sectionTitles(neitherRoot).includes('1:1 主图'), false);
    assert.equal(sectionTitles(neitherRoot).includes('3:4 主图'), false);
  } finally {
    shim.restore();
  }
});

test('ai_chat: renders diff cards and applies only confirmed PASS actions', async () => {
  const shim = installDomShim();
  try {
    let appliedReq = null;
    const chatState = {
      coreId: 'tb_916678331337',
      messages: [
        {
          id: 'a_1',
          role: 'assistant',
          content: '已分析商品资料，建议如下：',
          batchId: 'chat_batch_1',
          actions: [
            {
              action_id: 'act_1',
              op: 'MOVE_BACKUP',
              core_id: 'tb_916678331337',
              title: '将主图 #1 移入备用区',
              before_value: '主图 #1',
              after_value: '移入备用资源区',
              validator_status: 'PASS',
              selectable: true,
              applied: false,
            },
            {
              action_id: 'act_blocked',
              op: 'REPLACE',
              core_id: 'tb_916678331337',
              title: '修改价格（拦截）',
              before_value: '182.1',
              after_value: '9.9',
              validator_status: 'RULE_BLOCKED',
              validator_reason: '严禁修改价格',
              selectable: false,
              applied: false,
            },
          ],
          selectedIds: new Set(['act_1']),
        },
      ],
      sending: false,
      applyingBatchId: null,
      error: '',
    };

    const root = renderAiChat({
      products: [{ core_id: 'tb_916678331337', title: '示例品牌自行车包' }],
      aiConfig: { base_url: 'https://api.example.com/v1', text_model: 'deepseek-chat' },
      chatState,
      onApplyActions: async (req) => {
        appliedReq = req;
        return { applied_ids: ['act_1'], applied_count: 1 };
      },
    });

    const walk = (node, acc = []) => {
      acc.push(node);
      for (const c of node.childNodes || []) walk(c, acc);
      return acc;
    };
    const nodes = walk(root);
    const checkboxes = nodes.filter((n) => n.tagName === 'INPUT' && n.getAttribute('type') === 'checkbox');
    assert.equal(checkboxes.length, 1, '仅 PASS 可执行卡片渲染勾选框，RULE_BLOCKED 不应出现勾选框');
    assert.equal(checkboxes[0].disabled, false);

    const applyBtn = nodes.find((n) => n.tagName === 'BUTTON' && n.textContent.includes('确认执行所选变更'));
    assert.ok(applyBtn);
    applyBtn.dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 10));

    assert.deepEqual(appliedReq, {
      batch_id: 'chat_batch_1',
      confirmed_action_ids: ['act_1'],
    });
  } finally {
    shim.restore();
  }
});

test('ai_chat: NEEDS_HUMAN cards render amber guidance without checkboxes or empty before/after diff grid and route to core tab', () => {
  const shim = installDomShim();
  try {
    const opened = [];
    const chatState = {
      coreId: 'tb_989219564050',
      messages: [
        {
          id: 'a_human',
          role: 'assistant',
          content: '已生成两张人工补填提醒，未修改任何字段。',
          batchId: 'chat_batch_human',
          actions: [
            {
              action_id: 'act_h1',
              op: 'NEEDS_HUMAN',
              target_scope: 'product_core',
              core_id: 'tb_989219564050',
              target_key: 'sku.merchant_code',
              title: '核对并补填咖啡色 SKU 的商家编码',
              rationale: '当前咖啡色 SKU 的商家编码为空；用户清单中「咖色」对应 BCT0208BN。',
              before_value: '',
              after_value: '',
              validator_status: 'NEEDS_HUMAN',
              validator_reason: '需人工在资料库中核对或补填',
              selectable: false,
              applied: false,
            },
            {
              action_id: 'act_h2',
              op: 'NEEDS_HUMAN',
              target_scope: 'product_core',
              core_id: 'tb_989219564050',
              target_key: 'sku.merchant_code',
              title: '核对并补填慵懒黑 SKU 的商家编码',
              rationale: '请核实「慵懒黑」与「黑色」是否为同一规格。',
              before_value: '慵懒黑 · 当前商家编码为空',
              after_value: 'BCT0208BK',
              validator_status: 'NEEDS_HUMAN',
              validator_reason: '需人工在资料库中核对或补填',
              selectable: false,
              applied: false,
            },
          ],
          selectedIds: new Set(),
        },
      ],
      sending: false,
      applyingBatchId: null,
      error: '',
    };

    const root = renderAiChat({
      products: [{ core_id: 'tb_989219564050', title: '示例品牌折叠自行车包' }],
      aiConfig: { base_url: 'https://api.example.com/v1', text_model: 'gpt-6.2-sol' },
      chatState,
      onOpenProduct: (coreId, tab, platform) => opened.push({ coreId, tab, platform }),
    });

    const walk = (node, acc = []) => {
      acc.push(node);
      for (const c of node.childNodes || []) walk(c, acc);
      return acc;
    };
    const nodes = walk(root);
    const allText = root.textContent;

    const checkboxes = nodes.filter((n) => n.tagName === 'INPUT' && n.getAttribute('type') === 'checkbox');
    assert.equal(checkboxes.length, 0, 'NEEDS_HUMAN 卡片不应渲染禁用勾选框');
    assert.ok(!allText.includes('变更前 (Before)'), 'NEEDS_HUMAN 卡片不应渲染空的 Before/After 双栏对比框');
    assert.ok(!allText.includes('人工确认后生效'), '纯 NEEDS_HUMAN 批次标题不应误导提示「人工确认后生效」');
    assert.ok(allText.includes('需人工核对与补填提醒'));
    assert.ok(allText.includes('BCT0208BK'), '有参考值时应展示在参考核对条中');

    const gotoBtn = nodes.find((n) => n.tagName === 'BUTTON' && n.textContent.includes('去资料库补填'));
    assert.ok(gotoBtn, '应提供「去资料库补填」按钮');
    gotoBtn.dispatchEvent({ type: 'click' });
    assert.deepEqual(opened, [{ coreId: 'tb_989219564050', tab: 'core', platform: '' }]);
  } finally {
    shim.restore();
  }
});

test('ai_center: fetches models, hydrates cache, filters, switches models, toggles manual input, and reports failed probe', async () => {
  const shim = installDomShim();
  try {
    const normalized = normalizeModelList([
      { id: 'deepseek-chat', owned_by: 'deepseek', is_vision_candidate: false },
      { id: 'deepseek-chat', owned_by: 'dup' },
      'qwen-vl-max',
    ]);
    assert.equal(normalized.length, 2);
    assert.equal(filterModelEntries(normalized, 'vl').length, 1);

    const fetchCalls = [];
    const savedCalls = [];
    const cacheReads = [];

    const root = renderAiCenter({
      loadConfig: async () => ({
        base_url: 'https://api.deepseek.com/v1',
        has_api_key: true,
        api_key_masked: 'sk-••••9999',
        text_model: 'deepseek-chat',
        vision_model: '',
        timeout_seconds: 45,
      }),
      loadCachedModels: async (query) => {
        cacheReads.push(query);
        return {
          base_url: 'https://api.deepseek.com/v1',
          models: [
            { id: 'deepseek-chat', owned_by: 'deepseek', is_vision_candidate: false },
            { id: 'deepseek-reasoner', owned_by: 'deepseek', is_vision_candidate: false },
            { id: 'qwen-vl-max', owned_by: 'alibaba', is_vision_candidate: true },
          ],
          model_count: 3,
          fetched_at: '2026-11-19T10:00:00+00:00',
          from_cache: true,
          stale: false,
        };
      },
      fetchModels: async (payload) => {
        fetchCalls.push(payload);
        return {
          base_url: payload.base_url,
          models: [
            { id: 'deepseek-chat', owned_by: 'deepseek', is_vision_candidate: false },
            { id: 'deepseek-reasoner', owned_by: 'deepseek', is_vision_candidate: false },
            { id: 'gpt-4o-mini', owned_by: 'openai', is_vision_candidate: true },
            { id: 'qwen-vl-max', owned_by: 'alibaba', is_vision_candidate: true },
          ],
          model_count: 4,
          fetched_at: '2026-11-19T10:05:00+00:00',
          from_cache: false,
          stale: false,
          latency_ms: 88,
        };
      },
      saveConfig: async (payload) => {
        savedCalls.push(payload);
        return {
          base_url: 'https://api.deepseek.com/v1',
          api_key_masked: 'sk-••••9999',
          has_api_key: true,
          text_model: payload.text_model ?? 'deepseek-chat',
          vision_model: payload.vision_model ?? '',
        };
      },
      testConnection: async () => ({
        ok: false,
        latency_ms: 120,
        model: 'deepseek-reasoner',
        error: 'HTTP 401: invalid key',
      }),
      loadSkills: async () => ({ skills: [], rulebooks: { pdd: '', tb: '', jd: '' } }),
    });

    await new Promise((r) => setTimeout(r, 15));

    // 1. 初始化自动从本地缓存加载模型，渲染下拉框而非手动文本框
    assert.equal(cacheReads.length, 1);
    assert.equal(cacheReads[0].base_url, 'https://api.deepseek.com/v1');
    const textSelect = root.findAll((n) => n.tagName === 'SELECT' && n.dataset.modelField === 'text')[0];
    const visionSelect = root.findAll((n) => n.tagName === 'SELECT' && n.dataset.modelField === 'vision')[0];
    assert.ok(textSelect, '命中缓存后文本模型应渲染为下拉选择器');
    assert.ok(visionSelect, '命中缓存后视觉模型应渲染为下拉选择器');
    assert.equal(textSelect.value, 'deepseek-chat');

    // 2. 关键词筛选就地更新下拉选项且不丢失当前已选值
    const filterInput = root.findAll((n) => n.tagName === 'INPUT' && n.dataset.field === 'model_filter')[0];
    assert.ok(filterInput);
    filterInput.value = 'vl';
    filterInput.dispatchEvent({ type: 'input' });
    const filteredTextOptions = textSelect.findAll((n) => n.tagName === 'OPTION');
    assert.ok(filteredTextOptions.some((o) => o.getAttribute('value') === 'deepseek-chat'));
    assert.ok(filteredTextOptions.some((o) => o.getAttribute('value') === 'qwen-vl-max'));
    assert.equal(filteredTextOptions.some((o) => o.getAttribute('value') === 'deepseek-reasoner'), false);

    // 清空筛选
    filterInput.value = '';
    filterInput.dispatchEvent({ type: 'input' });

    // 3. 点击「刷新模型缓存」应携带 force_refresh: true 并更新到 4 个模型
    const refreshBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.dataset.action === 'fetch_models')[0];
    assert.ok(refreshBtn);
    assert.match(refreshBtn.textContent, /刷新模型缓存/);
    refreshBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].force_refresh, true);
    assert.match(root.textContent, /已缓存 4 个模型/);

    // 4. 在已保存端点上直接下拉切换文本模型 -> 自动保存新模型
    const textSelectAfter = root.findAll((n) => n.tagName === 'SELECT' && n.dataset.modelField === 'text')[0];
    textSelectAfter.value = 'deepseek-reasoner';
    textSelectAfter.dispatchEvent({ type: 'change' });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(savedCalls.length, 1);
    assert.deepEqual(savedCalls[0], { text_model: 'deepseek-reasoner' });
    assert.match(root.textContent, /已切换文本模型为 deepseek-reasoner/);

    // 5. 支持一键切换为手动输入模式并切回从缓存选择
    const toggleBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.dataset.toggleField === 'text')[0];
    assert.ok(toggleBtn);
    toggleBtn.click();
    const manualInput = root.findAll((n) => n.tagName === 'INPUT' && n.dataset.modelField === 'text')[0];
    assert.ok(manualInput, '点击手动输入后应切换为文本输入框');
    assert.equal(manualInput.getAttribute('value'), 'deepseek-reasoner');

    // 6. 测试连通性返回 ok: false 时应展示失败提示而非连通成功
    const testBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.dataset.action === 'test_conn')[0];
    assert.ok(testBtn);
    testBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.match(root.textContent, /连通失败：HTTP 401: invalid key/);
    assert.equal(root.textContent.includes('连通成功'), false);
  } finally {
    shim.restore();
  }
});

test('category_tree: parses, filters, adds, and serializes hierarchical category paths', () => {
  const paths = parseCategoryTreeText(`
    # 注释行应忽略
    自行车/骑行装备/零配件 > 自行车/单车装备 > 自行车包/车架包/三角包
    自行车/骑行装备/零配件 ＞ 自行车/单车装备 ＞ 自行车手机架
    五金工具 > 测量工具 > 卷尺/卡尺/直尺
  `);
  assert.equal(paths.length, 3);
  assert.equal(paths[1], '自行车/骑行装备/零配件 > 自行车/单车装备 > 自行车手机架');

  const tree = parsePathsToTree(paths);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].name, '自行车/骑行装备/零配件');
  assert.equal(tree[0].children[0].children.length, 2);
  assert.deepEqual(serializeTreeToPaths(tree), paths);

  const filtered = filterCategoryTree(tree, '手机架');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].children[0].children.length, 1);
  assert.equal(filtered[0].children[0].children[0].name, '自行车手机架');

  const added = addPathToList(paths, '五金工具 > 手动工具 > 螺丝刀');
  assert.equal(added.added, true);
  assert.equal(added.paths.length, 4);
  assert.equal(addPathToList(added.paths, '五金工具 > 手动工具 > 螺丝刀').added, false);
});

test('platform_packs: typing activity_price keeps input node intact (no focus loss) and category tree picker/editor work', async () => {
  const shim = installDomShim();
  try {
    let savedDraft = null;
    let savedCategoryPaths = null;
    const initialPaths = [
      '自行车/骑行装备/零配件 > 自行车/单车装备 > 自行车包/车架包/三角包',
      '五金工具 > 测量工具 > 卷尺/卡尺/直尺',
    ];

    const root = renderPlatformPacks({
      product: { core_id: 'tb_916678331337', title: '示例品牌自行车挂包' },
      initialPlatform: 'pdd',
      initialMode: 'edit',
      loadLatestPack: async () => null,
      loadMappings: async () => [],
      loadCategoryPaths: async () => initialPaths,
      saveCategoryPaths: async (next) => {
        savedCategoryPaths = next;
        return next;
      },
      onSaveDraft: async (_coreId, _plat, draft) => {
        savedDraft = { ...draft };
      },
    });
    await new Promise((r) => setTimeout(r, 15));

    // 1. 定价参考连续输入多位数字：绝不销毁重建输入框节点，同时实时刷新拼多多红线试算
    const priceInputBefore = root.findAll((n) => n.tagName === 'INPUT' && n.getAttribute('type') === 'number')[0];
    assert.ok(priceInputBefore, '应存在独立定价参考输入框');

    priceInputBefore.value = '1';
    priceInputBefore.dispatchEvent({ type: 'input' });
    const priceInputAfter1 = root.findAll((n) => n.tagName === 'INPUT' && n.getAttribute('type') === 'number')[0];
    assert.equal(priceInputAfter1, priceInputBefore, '输入第 1 个字符后必须是同一个 DOM 节点（不丢焦点）');

    priceInputBefore.value = '100';
    priceInputBefore.dispatchEvent({ type: 'input' });
    const priceInputAfter2 = root.findAll((n) => n.tagName === 'INPUT' && n.getAttribute('type') === 'number')[0];
    assert.equal(priceInputAfter2, priceInputBefore, '继续输入后必须仍是同一个 DOM 节点（不丢焦点）');
    assert.match(root.textContent, /参考活动价：¥100\.00/);
    assert.match(root.textContent, /建议划线参考：¥115\.00/);
    assert.match(root.textContent, /红线保底参考（90%）：¥90\.00/);

    // 2. 打开类目树形选择器 -> 展开并点选叶子节点 -> 回填完整类目路径
    const pickBtn = root.findAll((n) => n.tagName === 'BUTTON' && String(n.className).includes('cat-toggle-btn'))[0];
    assert.ok(pickBtn);
    pickBtn.click();

    const searchInput = root.findAll((n) => n.tagName === 'INPUT' && String(n.className).includes('cat-search-input'))[0];
    assert.ok(searchInput);
    searchInput.value = '车架包';
    searchInput.dispatchEvent({ type: 'input' });
    // 搜索也不重建搜索框本身
    assert.equal(
      root.findAll((n) => n.tagName === 'INPUT' && String(n.className).includes('cat-search-input'))[0],
      searchInput,
    );

    const leafBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '自行车包/车架包/三角包')[0];
    assert.ok(leafBtn, '树形筛选后应展示匹配的叶子类目');
    leafBtn.click();

    const catInput = root.findAll((n) => n.tagName === 'INPUT' && String(n.className).includes('cat-path-input'))[0];
    assert.equal(catInput.value, '自行车/骑行装备/零配件 > 自行车/单车装备 > 自行车包/车架包/三角包');

    // 3. 手动编辑类目树数据并保存
    const editBtn = root.findAll((n) => n.tagName === 'BUTTON' && String(n.className).includes('cat-edit-btn'))[0];
    assert.ok(editBtn);
    editBtn.click();

    const textarea = root.findAll((n) => n.tagName === 'TEXTAREA' && String(n.className).includes('cat-editor-textarea'))[0];
    assert.ok(textarea);
    textarea.value = `${initialPaths.join('\n')}\n运动户外 > 骑行包 > 上管包`;
    const saveTreeBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '保存类目树')[0];
    assert.ok(saveTreeBtn);
    saveTreeBtn.click();
    await new Promise((r) => setTimeout(r, 10));

    assert.ok(Array.isArray(savedCategoryPaths));
    assert.ok(savedCategoryPaths.includes('运动户外 > 骑行包 > 上管包'));

    // 4. 整页仅保留底部悬浮确认栏唯一保存入口，点击后同步保存类目路径与定价草稿并生成资料包
    assert.equal(
      root.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '保存草稿配置').length,
      0,
      '区块 1 不再保留冗余的局部保存按钮',
    );
    const floatingConfirmBtn = root.findAll(
      (n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-floating-confirm-btn'),
    )[0];
    assert.ok(floatingConfirmBtn);
    floatingConfirmBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(savedDraft.category, '自行车/骑行装备/零配件 > 自行车/单车装备 > 自行车包/车架包/三角包');
    assert.equal(savedDraft.activity_price, '100');
  } finally {
    shim.restore();
  }
});

test('ai_diff_cards: collapses image review into bottom yellow line and renders editable original-vs-current SKU/price review with manual confirm', async () => {
  const shim = installDomShim();
  try {
    let savedReview = null;
    const proposal = {
      proposal_id: 'prop_sku_review_1',
      platform: 'pdd',
      skill_id: 'pack_organize_pdd.v1',
      cards: [
        {
          card_id: 'c_img_review',
          op: 'NEEDS_HUMAN',
          target_scope: 'assets',
          target_key: 'detail_and_sku_visual_review',
          title: '复核其余详情图及 SKU 图的画面',
          rationale: '元数据无法确认水印、买家秀或杂乱拼接。请逐张查看剩余 22 张详情图。',
          validator_status: 'NEEDS_HUMAN',
          selectable: false,
        },
        {
          card_id: 'c_price_sku',
          op: 'NEEDS_HUMAN',
          target_scope: 'pricing',
          target_key: 'sku_price',
          title: '核对两款 SKU 的价格',
          rationale: '咖啡色和慵懒黑缺少平台售价。',
          validator_status: 'NEEDS_HUMAN',
          selectable: false,
        },
        {
          card_id: 'c_stock_sku',
          op: 'NEEDS_HUMAN',
          target_scope: 'inventory',
          target_key: 'sku_stock',
          title: '核对两款 SKU 的实际库存',
          rationale: '请核对两款 SKU 的实际库存。',
          validator_status: 'NEEDS_HUMAN',
          selectable: false,
        },
        {
          card_id: 'c_code_sku',
          op: 'NEEDS_HUMAN',
          target_scope: 'merchant_code',
          target_key: 'sku_merchant_code',
          title: '补填商家编码',
          rationale: '咖啡色和慵懒黑缺少商家编码。',
          validator_status: 'NEEDS_HUMAN',
          selectable: false,
        },
      ],
    };

    const product = {
      core_id: 'tb_989219564050',
      title: '示例品牌折叠自行车包',
      skus: [
        {
          sku_id: 'sku_bn',
          spec: '咖啡色',
          merchant_code: '',
          source_current_price: '129.00',
          source_original_price: '159.00',
          stock: 80,
          enabled: true,
        },
        {
          sku_id: 'sku_bk',
          spec: '慵懒黑',
          merchant_code: '',
          source_current_price: '129.00',
          source_original_price: '159.00',
          stock: 60,
          enabled: true,
        },
      ],
    };

    const view = renderAiDiffCards({
      proposal,
      product,
      draft: { skus: [] },
      platform: 'pdd',
      onSaveSkuReview: async (payload) => {
        savedReview = payload;
      },
    });

    const elRoot = view.element;
    // 1. 图片复核大卡片不应出现在主卡片列表，应降噪为底部一行小黄字
    const articles = elRoot.findAll((n) => n.tagName === 'ARTICLE');
    assert.equal(articles.length, 1, '图片复核卡片不应占大卡片位，仅保留价格/SKU核对卡');
    const yellowHint = elRoot.findAll((n) => String(n.className).includes('ai-bottom-yellow-hint'));
    assert.equal(yellowHint.length, 1, '应有且仅有一行底部小黄字提示');
    assert.match(yellowHint[0].textContent, /复核其余详情图及 SKU 图的画面/);

    // 2. 价格/SKU 核对表应明确展示 原始资料 vs 当前资料，且允许直接修改不丢焦点
    assert.match(elRoot.textContent, /原始资料（来源采集）/);
    assert.match(elRoot.textContent, /当前资料（可直接修改）/);
    assert.match(elRoot.textContent, /咖啡色/);
    assert.match(elRoot.textContent, /慵懒黑/);
    assert.match(elRoot.textContent, /现价 ¥129\.00/);

    const codeInputs = elRoot.findAll(
      (n) => n.tagName === 'INPUT' && n.dataset?.field === 'merchant_code',
    );
    const priceInputs = elRoot.findAll(
      (n) => n.tagName === 'INPUT' && n.dataset?.field === 'price',
    );
    const stockInputs = elRoot.findAll(
      (n) => n.tagName === 'INPUT' && n.dataset?.field === 'stock',
    );
    assert.equal(codeInputs.length, 2);
    assert.equal(priceInputs[0].value, '', '绝不可将淘宝采集价自动预填进拼多多售价框');

    codeInputs[0].value = 'BCT0208BN';
    codeInputs[0].dispatchEvent({ type: 'input' });
    assert.equal(
      elRoot.findAll((n) => n.tagName === 'INPUT' && n.dataset?.field === 'merchant_code')[0],
      codeInputs[0],
      '输入商家编码不重建 DOM，不丢焦点',
    );
    priceInputs[0].value = '119.00';
    priceInputs[0].dispatchEvent({ type: 'input' });
    stockInputs[0].value = '50';
    stockInputs[0].dispatchEvent({ type: 'input' });

    codeInputs[1].value = 'BCT0208BK';
    codeInputs[1].dispatchEvent({ type: 'input' });
    priceInputs[1].value = '119.00';
    priceInputs[1].dispatchEvent({ type: 'input' });
    stockInputs[1].value = '40';
    stockInputs[1].dispatchEvent({ type: 'input' });

    // 3. 用户手动点击「手动确认并保存核对」
    const confirmSkuBtn = elRoot.findAll(
      (n) => n.tagName === 'BUTTON' && String(n.className).includes('ai-sku-confirm-btn'),
    )[0];
    assert.ok(confirmSkuBtn);
    confirmSkuBtn.click();
    await new Promise((r) => setTimeout(r, 15));

    assert.ok(savedReview, '点击手动确认后应触发保存');
    assert.equal(savedReview.platform, 'pdd');
    assert.deepEqual(savedReview.rows[0], {
      sku_id: 'sku_bn',
      spec: '咖啡色',
      merchant_code: 'BCT0208BN',
      price: '119.00',
      single_price: '',
      stock: '50',
    });
    assert.deepEqual(savedReview.rows[1], {
      sku_id: 'sku_bk',
      spec: '慵懒黑',
      merchant_code: 'BCT0208BK',
      price: '119.00',
      single_price: '',
      stock: '40',
    });
    assert.match(elRoot.textContent, /已人工确认并保存/);
  } finally {
    shim.restore();
  }
});

test('platform_packs: renders sections in Info(required/optional) -> Main/SKU -> Detail order and isolates AI proposals per platform', async () => {
  const shim = installDomShim();
  try {
    let savedCoreSkus = null;
    let savedDraftPayload = null;
    const root = renderPlatformPacks({
      product: {
        core_id: 'tb_989219564050',
        title: '示例品牌折叠自行车包',
        specific_model: 'BCT0208',
        skus: [
          { sku_id: 's1', spec: '咖啡色', merchant_code: '', source_current_price: '147', stock: 24, enabled: true },
          { sku_id: 's2', spec: '慵懒黑', merchant_code: '', source_current_price: '147', stock: 22, enabled: true },
        ],
        assets: [
          { asset_id: 'm1', role: 'main', position: 1, filename: 'main1.jpg', width: 1000, height: 1000, disposition: 'use' },
          { asset_id: 'sk1', role: 'sku', position: 1, sku_spec: '咖啡色', filename: 'sku1.jpg', width: 1000, height: 1000, disposition: 'use' },
          { asset_id: 'd1', role: 'detail', position: 1, filename: 'det1.jpg', width: 1000, height: 660, disposition: 'use' },
        ],
      },
      initialPlatform: 'pdd',
      initialMode: 'edit',
      loadLatestPack: async () => null,
      loadMappings: async () => [],
      loadCategoryPaths: async () => ['自行车/骑行装备/零配件 > 自行车/单车装备 > 自行车包/车架包/三角包'],
      onSaveCoreSkus: async (_cid, skus) => {
        savedCoreSkus = skus;
      },
      onSaveDraft: async (_cid, plat, draft) => {
        savedDraftPayload = { plat, draft: { ...draft } };
      },
      onCreateAiProposal: async ({ platform }) => ({
        proposal_id: `prop_${platform}`,
        platform,
        skill_id: `pack_organize_${platform}.v1`,
        cards: [],
      }),
    });
    await new Promise((r) => setTimeout(r, 15));

    // 1. 验证三大区块严格按 资料 -> 主图/SKU图与SKU资料 -> 详情图 顺序渲染
    const sections = root.findAll((n) => n.tagName === 'SECTION' && n.dataset?.section);
    assert.deepEqual(
      sections.map((s) => s.dataset.section),
      ['info', 'main_and_sku', 'detail_images'],
    );
    assert.match(sections[0].textContent, /必填/);
    assert.match(sections[0].textContent, /选填/);
    assert.match(sections[1].textContent, /1:1 主图 \(1\)/);
    assert.match(sections[1].textContent, /SKU 图与 SKU 资料 \(2\)/);
    assert.match(sections[2].textContent, /详情图 \(1\)/);

    // 2. 在工作区 SKU 表中直接填写商家编码/售价/库存，并点击底部唯一保存确认按钮统一落盘
    const codeIn = root.findAll((n) => n.tagName === 'INPUT' && n.dataset?.packSkuField === 'merchant_code')[0];
    const priceIn = root.findAll((n) => n.tagName === 'INPUT' && n.dataset?.packSkuField === 'price')[0];
    const stockIn = root.findAll((n) => n.tagName === 'INPUT' && n.dataset?.packSkuField === 'stock')[0];
    codeIn.value = 'BCT0208BN';
    codeIn.dispatchEvent({ type: 'input' });
    priceIn.value = '158';
    priceIn.dispatchEvent({ type: 'input' });
    stockIn.value = '30';
    stockIn.dispatchEvent({ type: 'input' });

    const floatingSaveBtn = root.findAll((n) => n.tagName === 'BUTTON' && String(n.className).includes('packs-floating-confirm-btn'))[0];
    assert.ok(floatingSaveBtn, '应通过底部悬浮确认按钮统一保存 SKU 与商品资料');
    floatingSaveBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(savedCoreSkus[0].merchant_code, 'BCT0208BN');
    assert.equal(savedDraftPayload.plat, 'pdd');
    assert.equal(savedDraftPayload.draft.sku_prices.s1, '158');
    assert.equal(savedDraftPayload.draft.sku_stocks.s1, 30);

    // 3. 重新进入编辑态，在 PDD 生成提案后切换到 TB，绝不串显 PDD 的 AI 提案抽屉
    const reEditBtn = root.findAll((n) => n.tagName === 'BUTTON' && String(n.className).includes('packs-enter-edit-btn'))[0];
    reEditBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    const aiBtn = root.findAll((n) => n.tagName === 'BUTTON' && String(n.className).includes('dash-btn-ai'))[0];
    aiBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(root.findAll((n) => String(n.className).includes('packs-ai-drawer')).length, 1);

    const tbTab = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('淘宝/千牛'))[0];
    tbTab.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(
      root.findAll((n) => String(n.className).includes('packs-ai-drawer')).length,
      0,
      '切换到淘宝/千牛后不应串显拼多多的 AI 提案抽屉',
    );
  } finally {
    shim.restore();
  }
});

test('platform_packs: renders playable video section right under SKU and supports click-to-zoom lightbox on images & video', async () => {
  const shim = installDomShim();
  try {
    const localBlobCalls = [];
    const root = renderPlatformPacks({
      product: {
        core_id: 'tb_989219564050',
        title: '示例品牌折叠自行车包',
        skus: [
          { sku_id: 's1', spec: '咖啡色', merchant_code: 'BCT0208BN', source_current_price: '147', stock: 24, enabled: true },
        ],
        assets: [
          { asset_id: 'm1', role: 'main', position: 1, filename: 'main1.jpg', source_url: 'https://img.example.com/m1.jpg', width: 1000, height: 1000, disposition: 'use' },
          { asset_id: 'm2', role: 'main', position: 2, filename: 'main2.jpg', source_url: 'https://img.example.com/m2.jpg', width: 1000, height: 1000, disposition: 'use' },
          { asset_id: 'sk1', role: 'sku', position: 1, sku_spec: '咖啡色', filename: 'sku1.jpg', source_url: 'https://img.example.com/sk1.jpg', width: 1000, height: 1000, disposition: 'use' },
          { asset_id: 'v1', role: 'video', position: 1, filename: 'demo.mp4', sha256: 'sha_video_01', size_bytes: 2 * 1024 * 1024, disposition: 'use' },
          { asset_id: 'd1', role: 'detail', position: 1, filename: 'det1.jpg', source_url: 'https://img.example.com/d1.jpg', width: 1000, height: 660, disposition: 'use' },
        ],
      },
      initialPlatform: 'pdd',
      loadLatestPack: async () => null,
      loadMappings: async () => [],
      loadCategoryPaths: async () => ['自行车/骑行装备/零配件 > 自行车/单车装备 > 自行车包/车架包/三角包'],
      loadLocalMediaUrl: async (sha) => {
        localBlobCalls.push(sha);
        return `blob:mock/${sha}`;
      },
    });
    await new Promise((r) => setTimeout(r, 20));

    // 1. 视频区必须位于 SKU 区块之后（同一大区块内）
    const mainSkuSection = root.findAll((n) => n.tagName === 'SECTION' && n.dataset?.section === 'main_and_sku')[0];
    assert.ok(mainSkuSection);
    const skuBlockIdx = mainSkuSection.childNodes.findIndex((n) => String(n.className).includes('packs-sku-block'));
    const videoBlockIdx = mainSkuSection.childNodes.findIndex((n) => String(n.className).includes('packs-video-block'));
    assert.ok(skuBlockIdx >= 0 && videoBlockIdx > skuBlockIdx, '视频区应位于 SKU 区域下方');

    // 2. 视频播放器应存在且自动通过本地桥接回退加载 blob URL
    const inlineVideos = mainSkuSection.findAll((n) => n.tagName === 'VIDEO');
    assert.equal(inlineVideos.length, 1);
    assert.ok(inlineVideos[0].controls === true || inlineVideos[0].getAttribute('controls') !== null);
    assert.ok(localBlobCalls.includes('sha_video_01'), '无 source_url 的本地视频应自动加载 blob URL');
    assert.equal(inlineVideos[0].src, 'blob:mock/sha_video_01');

    // 3. 点击主图缩略图打开放大灯箱并可切换下一张、关闭
    const thumbCards = mainSkuSection.findAll((n) => String(n.className).includes('packs-thumb-card'));
    assert.equal(thumbCards.length, 2);
    thumbCards[0].click();

    const lbBackdrops = document.body.findAll((n) => String(n.className).includes('media-lb-backdrop'));
    assert.equal(lbBackdrops.length, 1, '点击主图应弹出放大灯箱');
    const lbImg1 = lbBackdrops[0].findAll((n) => n.tagName === 'IMG')[0];
    assert.equal(lbImg1.getAttribute('src') || lbImg1.src, 'https://img.example.com/m1.jpg');

    const nextBtn = lbBackdrops[0].findAll((n) => n.tagName === 'BUTTON' && String(n.className).includes('is-next'))[0];
    assert.ok(nextBtn);
    nextBtn.click();
    const lbImg2 = lbBackdrops[0].findAll((n) => n.tagName === 'IMG')[0];
    assert.equal(lbImg2.getAttribute('src') || lbImg2.src, 'https://img.example.com/m2.jpg');

    const closeBtn = lbBackdrops[0].findAll((n) => n.tagName === 'BUTTON' && String(n.className).includes('media-lb-close'))[0];
    closeBtn.click();
    assert.equal(document.body.findAll((n) => String(n.className).includes('media-lb-backdrop')).length, 0);

    // 4. 点击视频「放大播放」在灯箱中播放视频
    const zoomVideoBtn = mainSkuSection.findAll((n) => n.tagName === 'BUTTON' && String(n.className).includes('packs-video-zoom-btn'))[0];
    assert.ok(zoomVideoBtn);
    zoomVideoBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    const lbVideoBackdrops = document.body.findAll((n) => String(n.className).includes('media-lb-backdrop'));
    assert.equal(lbVideoBackdrops.length, 1);
    const lbVideo = lbVideoBackdrops[0].findAll((n) => n.tagName === 'VIDEO')[0];
    assert.ok(lbVideo);
    assert.equal(lbVideo.src, 'blob:mock/sha_video_01');
  } finally {
    shim.restore();
  }
});

test('ai_chat: supports image attachments, FIFO queue sending while busy, and preserves textarea node without focus loss', async () => {
  const shim = installDomShim();
  try {
    const sentPayloads = [];
    const resolvers = [];
    const chatState = {
      coreId: 'tb_989219564050',
      messages: [],
      sending: false,
      applyingBatchId: null,
      error: '',
      queue: [],
      queuePaused: false,
      pendingImages: [
        {
          id: 'img_1',
          name: 'shot.png',
          mime_type: 'image/png',
          data_url: 'data:image/png;base64,AAAA',
        },
      ],
      draftInput: '请看下这张主图',
    };

    const root = renderAiChat({
      products: [{ core_id: 'tb_989219564050', title: '示例品牌折叠自行车包', specific_model: 'BCT0208' }],
      aiConfig: { base_url: 'https://api.example.com/v1', text_model: 'gpt-4o' },
      chatState,
      onSendChat: (payload) =>
        new Promise((resolve) => {
          sentPayloads.push(payload);
          resolvers.push(resolve);
        }),
    });

    // 1. 初始已附带 1 张图片缩略图
    const attachChips = root.findAll((n) => String(n.className).includes('chat-attach-chip'));
    assert.equal(attachChips.length, 1);

    const textareaBefore = root.findAll((n) => n.tagName === 'TEXTAREA')[0];
    const sendBtn = root.findAll((n) => n.tagName === 'BUTTON' && String(n.className).includes('chat-send-btn'))[0];
    assert.ok(textareaBefore && sendBtn);

    // 2. 发送第 1 条（带图片消息）-> 进入 sending 状态，但输入框不禁用、不重建
    sendBtn.click();
    assert.equal(chatState.sending, true);
    assert.equal(sentPayloads.length, 1);
    assert.equal(sentPayloads[0].messages[0].content, '请看下这张主图');
    assert.deepEqual(sentPayloads[0].messages[0].images, [
      { data_url: 'data:image/png;base64,AAAA', name: 'shot.png' },
    ]);
    assert.equal(root.findAll((n) => String(n.className).includes('chat-msg-thumb')).length, 1);
    assert.equal(root.findAll((n) => n.tagName === 'TEXTAREA')[0], textareaBefore, '发送中绝不重建 textarea');

    // 3. AI 回复中继续输入第 2 条、第 3 条消息 -> 自动进入待发送队列
    textareaBefore.value = '第2条排队消息';
    textareaBefore.dispatchEvent({ type: 'input' });
    assert.match(sendBtn.textContent, /加入队列/);
    sendBtn.click();

    textareaBefore.value = '第3条将被取消';
    textareaBefore.dispatchEvent({ type: 'input' });
    sendBtn.click();

    assert.equal(chatState.queue.length, 2);
    assert.equal(sentPayloads.length, 1, '第 1 条未返回前不得并发发送第 2 条');
    assert.equal(root.findAll((n) => String(n.className).includes('chat-queue-item')).length, 2);

    // 取消队列中的第 3 条
    const delBtns = root.findAll((n) => n.tagName === 'BUTTON' && String(n.className).includes('chat-queue-del'));
    assert.equal(delBtns.length, 2);
    delBtns[1].click();
    assert.equal(chatState.queue.length, 1);

    // 4. 第 1 条回复完成后，自动 FIFO 取出并发送第 2 条
    resolvers[0]({ reply: '第1条已收到', actions: [], model_used: 'gpt-4o', latency_ms: 210 });
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(sentPayloads.length, 2, '第 1 条结束后应自动发送队列中的第 2 条');
    assert.equal(sentPayloads[1].messages.at(-1).content, '第2条排队消息');
    assert.equal(chatState.queue.length, 0);

    resolvers[1]({ reply: '第2条已收到', actions: [], model_used: 'gpt-4o', latency_ms: 180 });
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(chatState.sending, false);
    assert.equal(chatState.messages.length, 4);
    assert.equal(root.findAll((n) => n.tagName === 'TEXTAREA')[0], textareaBefore, '队列全部完成后仍保持同一 textarea 节点');
  } finally {
    shim.restore();
  }
});

test('platform_packs: shows core-staleness banner when product.revision > pack.core_revision and edits folder manually (v2 button removed)', async () => {
  const shim = installDomShim();
  try {
    let savedDraft = null;
    const mappingQueries = [];
    const root = renderPlatformPacks({
      product: {
        core_id: 'tb_989219564050',
        title: '示例品牌车前包',
        model_code: '车前包',
        specific_model: 'BCT0208',
        revision: 4,
        skus: [{ sku_id: 's1', spec: '黑色', merchant_code: 'BCT0208-BK', stock: 50, enabled: true }],
        assets: [],
      },
      initialPlatform: 'pdd',
      initialMode: 'edit',
      loadLatestPack: async () => ({
        pack: {
          pack_id: 'pk_1',
          version: 2,
          shop_id: 'shop_1',
          pack: {
            core_revision: 2,
            folder_name: '示例品牌 > 示例品牌车前包BCT0208',
          },
        },
        draft: {
          shop_id: 'shop_1',
          draft: {
            folder_name: '示例品牌 > 示例品牌车前包BCT0208',
          },
        },
      }),
      loadMappings: async (q) => {
        mappingQueries.push(q);
        return [];
      },
      onSaveDraft: async (cid, plat, patch) => {
        savedDraft = { cid, plat, patch };
      },
    });

    await new Promise((r) => setTimeout(r, 20));
    assert.ok(root.textContent.includes('待更新'), '应显示简洁的待更新标签');
    assert.equal(root.findAll((n) => String(n.className || '').includes('packs-upload-alert')).length, 0, '不应渲染大面积提醒横幅');
    assert.equal(root.textContent.includes('r4 > r2'), false, '不应向用户暴露内部 rN 版本号');
    assert.equal(mappingQueries[0]?.folder_name, '示例品牌 > 示例品牌车前包BCT0208', '加载映射应携带当前核心目录');

    const v2Btn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '切换 v2 目录')[0];
    assert.equal(v2Btn, undefined, '已移除「切换 v2 目录」按钮');

    const folderInput = root.findAll((n) => n.tagName === 'INPUT' && String(n.className || '').includes('packs-folder-input'))[0];
    assert.ok(folderInput, '应保留手动编辑目录输入框');
    folderInput.value = '示例品牌 > BCT0208-新款';
    folderInput.dispatchEvent({ type: 'input', target: folderInput });
    folderInput.dispatchEvent({ type: 'blur', target: folderInput });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(savedDraft?.patch?.folder_name, '示例品牌 > BCT0208-新款');
  } finally {
    shim.restore();
  }
});

test('dam_gallery: supports adding and deleting SKUs and syncing them on save', async () => {
  const shim = installDomShim();
  try {
    let savedAssetsPayload = null;
    let savedSkusHistory = [];
    const root = renderDamGallery({
      product: {
        core_id: 'tb_sku_sync',
        skus: [
          { sku_id: 's1', spec: '黑色', merchant_code: 'BCT0210-BK', stock: 50, enabled: true },
          { sku_id: 's2', spec: '车把转换座', merchant_code: 'BCT0210-AD', stock: 20, enabled: true },
        ],
        assets: [
          { asset_id: 'a_sku1', role: 'sku', position: 1, filename: 'BCT0210_SKU图_01_黑色.jpg', sku_spec: '黑色', width: 800, height: 800 },
          { asset_id: 'a_sku2', role: 'sku', position: 2, filename: 'BCT0210_SKU图_02_车把转换座.jpg', sku_spec: '车把转换座', width: 1440, height: 1440 },
        ],
      },
      onSaveAssets: async (payload) => {
        savedAssetsPayload = payload;
        return payload.assets;
      },
      onSaveSkus: async (nextSkus) => {
        savedSkusHistory.push(nextSkus.map((s) => ({ sku_id: s.sku_id, spec: s.spec, merchant_code: s.merchant_code })));
      },
    });

    const walk = (node, acc = []) => {
      acc.push(node);
      for (const c of node.childNodes || []) walk(c, acc);
      return acc;
    };

    // 1. 新增 SKU（军绿色）
    const addSkuBtn = walk(root).find((n) => n.tagName === 'BUTTON' && n.textContent === '+ 新增 SKU');
    assert.ok(addSkuBtn, 'SKU 图区必须提供「+ 新增 SKU」按钮');
    addSkuBtn.dispatchEvent({ type: 'click' });

    const inputs = walk(root).filter((n) => n.tagName === 'INPUT');
    const getPh = (n) => String(n.getAttribute?.('placeholder') || n.placeholder || '');
    const specInput = inputs.find((n) => getPh(n).includes('新增 SKU'));
    const codeInput = inputs.find((n) => getPh(n).includes('商家编码'));
    assert.ok(specInput && codeInput);
    specInput.value = '军绿色';
    specInput.dispatchEvent({ type: 'input' });
    codeInput.value = 'BCT0210-GR';
    codeInput.dispatchEvent({ type: 'input' });

    const confirmAddBtn = walk(root).find((n) => n.tagName === 'BUTTON' && n.textContent === '确认新增 SKU');
    confirmAddBtn.dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(savedSkusHistory.length, 1);
    assert.equal(savedSkusHistory[0].some((s) => s.spec === '军绿色' && s.merchant_code === 'BCT0210-GR'), true);
    assert.ok(root.textContent.includes('无图 SKU'), '未传图的新增 SKU 应在 SKU 区展示无图占位卡');

    // 2. 删除第二个 SKU（车把转换座），验证其图片移入空间补充区且点击保存后同步删除 SKU
    const delBtns = walk(root).filter((n) => n.tagName === 'BUTTON' && n.textContent === '删SKU');
    assert.ok(delBtns.length >= 2);
    delBtns[1].dispatchEvent({ type: 'click' });
    assert.ok(root.textContent.includes('待删除 SKU'), '删除 SKU 应先展示待删除提示与撤销按钮');

    const saveBtn = walk(root).find((n) => n.tagName === 'BUTTON' && n.textContent.includes('保存变更并同步文件名'));
    saveBtn.dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 15));

    assert.ok(savedAssetsPayload);
    const movedAdapterImg = savedAssetsPayload.assets.find((a) => a.asset_id === 'a_sku2');
    assert.equal(movedAdapterImg.role, 'supplement', '删除 SKU 时原图应保留并移入空间补充区');
    assert.equal(movedAdapterImg.sku_spec, null);
    assert.equal(savedSkusHistory.length, 2);
    assert.deepEqual(
      savedSkusHistory[1].map((s) => s.spec),
      ['黑色', '军绿色'],
      '保存后核心 SKU 列表应同步移除「车把转换座」并保留其余 SKU',
    );
  } finally {
    shim.restore();
  }
});

test('platform_packs: AI pre-organize auto-fills collected merchant_code, original_price, and stock without overwriting manual edits', async () => {
  const shim = installDomShim();
  try {
    const savedDrafts = [];
    let aiProposalCalledAfterDraftSave = false;
    const root = renderPlatformPacks({
      product: {
        core_id: 'tb_1013910074678',
        title: '示例品牌折叠车篮包',
        model_code: '车篮包',
        specific_model: 'BCT0210',
        skus: [
          {
            sku_id: 's1',
            spec: '黑色BCT0210BK',
            merchant_code: 'BCT0210BK',
            source_current_price: 206,
            source_original_price: 229,
            stock: 8,
            enabled: true,
          },
          {
            sku_id: 's2',
            spec: '卡其BCT0210KH',
            merchant_code: 'BCT0210KH',
            source_current_price: 206,
            source_original_price: 229,
            stock: 4,
            enabled: true,
          },
        ],
        assets: [],
      },
      initialPlatform: 'tb',
      initialMode: 'edit',
      loadLatestPack: async () => ({
        pack: null,
        draft: {
          shop_id: 'default',
          draft: {
            skus: [{ sku_id: 's1', spec: '黑色BCT0210BK', stock: 43 }],
            sku_stocks: { s1: 43 },
          },
        },
      }),
      loadMappings: async () => [],
      onSaveDraft: async (cid, plat, draft) => {
        savedDrafts.push({ cid, plat, draft: JSON.parse(JSON.stringify(draft)) });
      },
      onCreateAiProposal: async () => {
        aiProposalCalledAfterDraftSave = savedDrafts.length > 0;
        return { proposal_id: 'prop_test', platform: 'tb', cards: [] };
      },
    });

    await new Promise((r) => setTimeout(r, 20));
    const aiBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('AI 预整理'))[0];
    assert.ok(aiBtn);
    aiBtn.click();
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(aiProposalCalledAfterDraftSave, true, 'AI 提案请求前应先落盘已采集编码/原价/库存');
    const saved = savedDrafts[0].draft;
    assert.equal(saved.sku_merchant_codes.s1, 'BCT0210BK');
    assert.equal(saved.sku_prices.s1, '229', '应优先填入采集原价 229');
    assert.equal(saved.sku_stocks.s1, 43, '已手改的库存 43 不得被覆盖');
    assert.equal(saved.sku_merchant_codes.s2, 'BCT0210KH');
    assert.equal(saved.sku_prices.s2, '229');
    assert.equal(saved.sku_stocks.s2, 4, '空白库存应自动填入采集原库存 4');
  } finally {
    shim.restore();
  }
});

test('ai_diff_cards & platform_packs: hide SKU whose SKU image is excluded in DAM', async () => {
  const shim = installDomShim();
  try {
    const product = {
      core_id: 'tb_1013910074678',
      title: '示例品牌折叠车篮包',
      skus: [
        { sku_id: 's1', spec: '黑色L号', merchant_code: 'BCT0210BK', source_original_price: 229, stock: 8, enabled: true },
        { sku_id: 's2', spec: 'SK7092猪鼻扣具', merchant_code: '', source_original_price: 39, stock: 200, enabled: true },
      ],
      assets: [
        { asset_id: 'a1', role: 'sku', disposition: 'use', sku_spec: '黑色L号', filename: 'bk.jpg' },
        { asset_id: 'a2', role: 'sku', disposition: 'exclude', sku_spec: 'SK7092猪鼻扣具', filename: 'ad.jpg' },
      ],
    };
    const view = renderAiDiffCards({
      proposal: {
        proposal_id: 'prop_excl',
        platform: 'pdd',
        cards: [
          {
            card_id: 'c_sku',
            op: 'NEEDS_HUMAN',
            target_scope: 'pricing',
            target_key: 'sku_code_price_stock',
            title: '核对 SKU 商家编码、价格与库存',
            rationale: '请核对',
            validator_status: 'NEEDS_HUMAN',
            selectable: false,
          },
        ],
      },
      product,
      draft: { skus: [{ sku_id: 's1', spec: '黑色L号', price: '229', stock: 8 }] },
      platform: 'pdd',
    });
    assert.ok(view.element.textContent.includes('黑色L号'));
    assert.equal(view.element.textContent.includes('SK7092猪鼻扣具'), false, '已排除 SKU 图的规格不得再出现在 AI 提案核对表中');
  } finally {
    shim.restore();
  }
});

test('save button placement & dirty emphasis: DAM & platform_packs place save buttons at bottom-right and highlight when modified', async () => {
  const shim = installDomShim();
  try {
    // 1. DAM 原始素材库：保存按钮在底部 .dam-sticky-save-bar，未改时无强调色，改动后自动高亮 dash-btn-save-dirty
    const damRoot = renderDamGallery({
      product: {
        core_id: 'tb_dirty_ui',
        assets: [
          { asset_id: 'a1', role: 'main', position: 1, filename: 'm1.jpg', width: 800, height: 800 },
        ],
      },
      onSaveAssets: async (p) => p.assets,
    });
    const walk = (node, acc = []) => {
      acc.push(node);
      for (const c of node.childNodes || []) walk(c, acc);
      return acc;
    };
    const saveBarBefore = walk(damRoot).find((n) => String(n.className || '').includes('dam-sticky-save-bar'));
    assert.ok(saveBarBefore, 'DAM 保存栏必须置于内容底部');
    const damSaveBtnBefore = walk(saveBarBefore).find((n) => n.tagName === 'BUTTON' && n.textContent.includes('保存变更并同步文件名'));
    assert.ok(damSaveBtnBefore);
    assert.equal(String(damSaveBtnBefore.className).includes('dash-btn-save-dirty'), false, '未修改时不应显示强调色');

    const discardBtn = walk(damRoot).find((n) => n.tagName === 'BUTTON' && n.textContent === '弃用→补充');
    discardBtn.dispatchEvent({ type: 'click' });

    const saveBarAfter = walk(damRoot).find((n) => String(n.className || '').includes('dam-sticky-save-bar'));
    const damSaveBtnAfter = walk(saveBarAfter).find((n) => n.tagName === 'BUTTON' && n.textContent.includes('保存变更并同步文件名'));
    assert.equal(String(saveBarAfter.className).includes('is-dirty'), true);
    assert.equal(String(damSaveBtnAfter.className).includes('dash-btn-save-dirty'), true, '修改后保存按钮必须切换强调色');

    // 2. 平台资料包（编辑页）：移除区块内局部保存按钮，统一收口到底部悬浮确认栏；修改标题/SKU 实时高亮底部确认按钮，且点击底部一次保存商品资料 + SKU 价库
    let savedPackDraft = null;
    let compiledPayload = null;
    const packsRoot = renderPlatformPacks({
      product: {
        core_id: 'tb_dirty_ui',
        title: '原标题',
        skus: [{ sku_id: 's1', spec: '黑色', merchant_code: 'M01', price: '99', stock: 10 }],
        assets: [],
      },
      initialPlatform: 'pdd',
      initialMode: 'edit',
      loadLatestPack: async () => ({ pack: null, draft: null }),
      loadMappings: async () => [],
      onSaveDraft: async (_cid, _plat, d) => {
        savedPackDraft = JSON.parse(JSON.stringify(d));
      },
      onCompilePack: async (_cid, _plat, d) => {
        compiledPayload = JSON.parse(JSON.stringify(d));
        return { version: 1, core_revision: 1 };
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    const infoSection = packsRoot.findAll((n) => n.tagName === 'SECTION' && n.dataset?.section === 'info')[0];
    assert.equal(
      infoSection.findAll((n) => String(n.className || '').includes('dash-section-save-bar')).length,
      0,
      '商品资料区不再展示局部保存条',
    );
    assert.equal(
      packsRoot.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('保存 SKU')).length,
      0,
      'SKU 区块不再展示局部保存按钮',
    );

    const titleInput = infoSection.findAll((n) => n.tagName === 'INPUT' && String(n.getAttribute?.('placeholder') || n.placeholder || '').includes('商品标题'))[0];
    titleInput.value = '修改后的拼多多标题';
    titleInput.dispatchEvent({ type: 'input' });

    const skuPriceInput = packsRoot.findAll((n) => n.tagName === 'INPUT' && n.dataset?.packSkuField === 'price')[0];
    assert.ok(skuPriceInput, '应渲染 SKU 售价输入框');
    skuPriceInput.value = '128';
    skuPriceInput.dispatchEvent({ type: 'input' });

    // 3. 平台资料包整包保存确认位于底部悬浮栏 .packs-floating-compile-bar，且 PDD / 淘宝千牛 / 京东京麦均一致
    const topActionBar = packsRoot.findAll((n) => String(n.className || '').includes('packs-action-bar'))[0];
    assert.equal(
      topActionBar.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('资料包')).length,
      0,
      '顶部栏不再放置生成资料包按钮，避免与底部悬浮确认栏重复',
    );
    const floatingBar = packsRoot.findAll((n) => String(n.className || '').includes('packs-floating-compile-bar'))[0];
    assert.ok(floatingBar, '窗口底部必须存在悬浮确认条 .packs-floating-compile-bar');
    const floatingConfirmBtn = floatingBar.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-floating-confirm-btn'))[0];
    assert.ok(floatingConfirmBtn);
    assert.match(floatingConfirmBtn.textContent, /确认保存并生成 拼多多 资料包/);
    assert.equal(String(floatingConfirmBtn.className).includes('dash-btn-save-dirty'), true, '未生成或有未落盘改动时底部悬浮确认按钮应高亮强调色');

    // 点击底部唯一保存按钮：同时把修改后的标题与 SKU 价格一起落盘并编译生成资料包
    floatingConfirmBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(savedPackDraft?.title, '修改后的拼多多标题');
    assert.equal(savedPackDraft?.sku_prices?.s1, '128', '点击底部唯一保存必须自动提交未保存的 SKU 价库修改');
    assert.equal(compiledPayload?.sku_prices?.s1, '128');

    // 切回编辑模式再验证 淘宝/千牛 与 京东/京麦 底部悬浮确认栏同步切换对应平台
    const reEditBtn = packsRoot.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-enter-edit-btn'))[0];
    reEditBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    const subtabs = packsRoot.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-subtab'));
    subtabs[1].click();
    await new Promise((r) => setTimeout(r, 20));
    const tbBtn = packsRoot.findAll((n) => String(n.className || '').includes('packs-floating-confirm-btn'))[0];
    assert.match(tbBtn.textContent, /确认保存并生成 淘宝\/千牛 资料包/);

    const subtabs2 = packsRoot.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-subtab'));
    subtabs2[2].click();
    await new Promise((r) => setTimeout(r, 20));
    const jdBtn = packsRoot.findAll((n) => String(n.className || '').includes('packs-floating-confirm-btn'))[0];
    assert.match(jdBtn.textContent, /确认保存并生成 京东\/京麦 资料包/);
  } finally {
    shim.restore();
  }
});

test('platform_packs: defaults to read-only info view and navigates to edit page on clicking 编辑', async () => {
  const shim = installDomShim();
  try {
    const navEvents = [];
    const sampleProduct = {
      core_id: 'tb_1013910074678',
      title: 'DemoBrand示例自行车包小布折叠车收纳包',
      specific_model: 'BCT0210 BCT0211',
      skus: [
        { sku_id: 's1', spec: '黑色', merchant_code: 'BCT0210BK', source_original_price: 229, stock: 8, enabled: true },
      ],
      assets: [
        { asset_id: 'm1', role: 'main', position: 1, filename: 'm1.jpg', source_url: 'https://img.example.com/m1.jpg', width: 1000, height: 1000, disposition: 'use' },
      ],
    };
    const latestResp = {
      pack: {
        pack_id: 'pk_v2',
        version: 2,
        pack: {
          title: 'DemoBrand示例自行车包小布折叠车收纳包',
          category: '自行车/骑行装备/零配件 > 自行车/单车装备 > 自行车包/车架包/三角包',
          folder_name: 'BCT0210_BCT0211_tb_1013910074678',
          attributes: { 品牌: 'DemoBrand', 型号: 'BCT0210 BCT0211' },
        },
      },
      draft: {
        shop_id: 'default',
        draft: {
          title: 'DemoBrand示例自行车包小布折叠车收纳包',
          category: '自行车/骑行装备/零配件 > 自行车/单车装备 > 自行车包/车架包/三角包',
          attributes: { 品牌: 'DemoBrand', 型号: 'BCT0210 BCT0211' },
          skus: [{ sku_id: 's1', spec: '黑色', merchant_code: 'BCT0210BK', price: '229', stock: 8 }],
          sku_prices: { s1: '229' },
          sku_merchant_codes: { s1: 'BCT0210BK' },
          sku_stocks: { s1: 8 },
        },
      },
    };

    // 1. 默认挂载（不传 initialMode）必须是纯信息浏览页
    const root = renderPlatformPacks({
      product: sampleProduct,
      initialPlatform: 'pdd',
      loadLatestPack: async () => latestResp,
      loadMappings: async () => [],
    });
    await new Promise((r) => setTimeout(r, 20));

    assert.match(root.className, /is-view-mode/);
    assert.equal(root.findAll((n) => n.tagName === 'INPUT').length, 0, '默认信息浏览页不得展示表单输入框');
    assert.equal(root.findAll((n) => n.tagName === 'SELECT').length, 0, '默认信息浏览页不得展示下拉选择框');
    assert.equal(
      root.findAll((n) => String(n.className || '').includes('packs-floating-compile-bar')).length,
      0,
      '默认信息浏览页不得展示底部悬浮保存确认栏',
    );
    assert.match(root.textContent, /DemoBrand示例自行车包小布折叠车收纳包/);
    assert.match(root.textContent, /BCT0210BK/);
    assert.match(root.textContent, /¥229/);
    assert.match(root.textContent, /素材空间上传/);
    assert.match(root.textContent, /发布页填充/);
    assert.equal(
      root.findAll((n) => String(n.className || '').includes('packs-readiness-strip')).length,
      0,
      '无缺口浏览态不应再堆叠冗余的第二张就绪白卡',
    );

    // 2. 点击「✏️ 编辑」切换到编辑页面
    const editEntryBtn = root.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-enter-edit-btn'))[0];
    assert.ok(editEntryBtn, '信息浏览页必须提供「编辑」入口按钮');
    editEntryBtn.click();
    await new Promise((r) => setTimeout(r, 10));

    assert.match(root.className, /is-edit-mode/);
    assert.ok(root.findAll((n) => n.tagName === 'INPUT').length > 0, '进入编辑页后应渲染可编辑表单');
    assert.equal(
      root.findAll((n) => String(n.className || '').includes('packs-floating-compile-bar')).length,
      1,
      '进入编辑页后应渲染底部悬浮保存确认栏',
    );

    // 3. 点击「← 返回信息浏览」回到只读浏览页
    const backBtn = root.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-back-view-btn'))[0];
    assert.ok(backBtn, '编辑页应提供「返回信息浏览」按钮');
    backBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.match(root.className, /is-view-mode/);
    assert.equal(root.findAll((n) => n.tagName === 'INPUT').length, 0);

    // 4. 传入路由回调 onNavigateMode 时，点击「编辑」触发跳转编辑页路由
    const routedRoot = renderPlatformPacks({
      product: sampleProduct,
      initialPlatform: 'pdd',
      onNavigateMode: (plat, nextMode) => navEvents.push({ plat, nextMode }),
      loadLatestPack: async () => latestResp,
      loadMappings: async () => [],
    });
    await new Promise((r) => setTimeout(r, 15));
    const routedEditBtn = routedRoot.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-enter-edit-btn'))[0];
    routedEditBtn.click();
    assert.deepEqual(navEvents, [{ plat: 'pdd', nextMode: 'edit' }]);

    // 5. 编辑页点击「确认保存并生成 拼多多 资料包」后应自动回到查看页面，且不显示快照 v2/v3
    let compileCalls = 0;
    const saveReturnRoot = renderPlatformPacks({
      product: sampleProduct,
      initialPlatform: 'pdd',
      initialMode: 'edit',
      loadLatestPack: async () => latestResp,
      loadMappings: async () => [],
      onCompilePack: async () => {
        compileCalls += 1;
        return {
          pack_id: 'ppk-pdd-tb_1013910074678',
          version: 1,
          pack: latestResp.pack.pack,
          diagnostics: { ready: true, blocking: [], warnings: [] },
        };
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.match(saveReturnRoot.className, /is-edit-mode/);
    assert.doesNotMatch(saveReturnRoot.textContent, /快照 v/);
    assert.match(saveReturnRoot.textContent, /已保存/);

    const confirmSaveBtn = saveReturnRoot.findAll(
      (n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-floating-confirm-btn'),
    )[0];
    confirmSaveBtn.click();
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(compileCalls, 1);
    assert.match(saveReturnRoot.className, /is-view-mode/, '保存成功后应自动返回查看页面');
    assert.equal(saveReturnRoot.findAll((n) => n.tagName === 'INPUT').length, 0, '返回查看页后不得渲染编辑输入框');
    assert.match(saveReturnRoot.textContent, /已保存 拼多多 资料包/);
    assert.doesNotMatch(saveReturnRoot.textContent, /快照 v/);

    // 6. 若传入路由回调 onNavigateMode，编辑页点击保存后触发回到 view 模式路由
    const saveNavEvents = [];
    const routedEditRoot = renderPlatformPacks({
      product: sampleProduct,
      initialPlatform: 'pdd',
      initialMode: 'edit',
      onNavigateMode: (plat, nextMode, opts) => saveNavEvents.push({ plat, nextMode, notice: opts?.notice || null }),
      loadLatestPack: async () => latestResp,
      loadMappings: async () => [],
      onCompilePack: async () => ({
        pack_id: 'ppk-pdd-tb_1013910074678',
        version: 1,
        pack: latestResp.pack.pack,
      }),
    });
    await new Promise((r) => setTimeout(r, 20));
    const routedConfirmBtn = routedEditRoot.findAll(
      (n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-floating-confirm-btn'),
    )[0];
    routedConfirmBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(saveNavEvents, [
      { plat: 'pdd', nextMode: 'view', notice: { tone: 'ok', text: '已保存 拼多多 资料包' } },
    ]);
  } finally {
    shim.restore();
  }
});

test('bridge_client: requestBinaryBase64 appends thumbnail query parameters (e.g. w=120)', async () => {
  const seenUrls = [];
  const client = createBridgeClient({
    getConfig: async () => ({ bridgeUrl: 'http://127.0.0.1:8000', bridgeToken: 'tok-thumb' }),
    fetchImpl: async (url, init) => {
      seenUrls.push({ url, token: init.headers['X-Ext-Token'] });
      const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      return {
        ok: true,
        status: 200,
        headers: new Map([
          ['content-type', 'image/jpeg'],
          ['x-asset-filename', 'main_01.jpg'],
        ]),
        arrayBuffer: async () => bytes.buffer,
      };
    },
  });

  const file = await client.requestBinaryBase64('/api/ext/v1/materials/file/abcd', {
    query: { w: 120 },
  });
  assert.equal(seenUrls.length, 1);
  assert.equal(seenUrls[0].url, 'http://127.0.0.1:8000/api/ext/v1/materials/file/abcd?w=120');
  assert.equal(seenUrls[0].token, 'tok-thumb');
  assert.equal(file.contentType, 'image/jpeg');
  assert.ok(file.base64.length > 0);
});

test('sidepanel quick library: renders first main image thumbnail with caching and placeholder fallback', async () => {
  const shim = installDomShim();
  try {
    // 1. resolveProductCoverSha256 优先使用 cover_sha256，否则取首张有效 1:1 主图 -> 3:4 主图
    assert.equal(resolveProductCoverSha256({ cover_sha256: 'sha_direct' }), 'sha_direct');
    assert.equal(
      resolveProductCoverSha256({
        assets: [
          { role: 'main_3x4', position: 1, disposition: 'use', sha256: 'sha_3x4' },
          { role: 'main', position: 1, disposition: 'exclude', sha256: 'sha_main_excluded' },
          { role: 'main', position: 2, disposition: 'use', sha256: 'sha_main_2' },
        ],
      }),
      'sha_main_2',
    );
    assert.equal(
      resolveProductCoverSha256({
        assets: [{ role: 'main_3x4', position: 1, disposition: 'use', sha256: 'sha_3x4_only' }],
      }),
      'sha_3x4_only',
    );
    assert.equal(resolveProductCoverSha256({}), '');

    // 2. 渲染快捷资料条目：按 cover_sha256 拉取缩略图并缓存复用
    const fetchCalls = [];
    const loader = createCoverThumbLoader({
      fetchFile: async (sha256, width) => {
        fetchCalls.push({ sha256, width });
        return {
          ok: true,
          data: {
            base64: Buffer.from([1, 2, 3, 4]).toString('base64'),
            contentType: 'image/jpeg',
          },
        };
      },
      createObjectUrl: () => 'blob:http://localhost/cover-1',
    });

    const opened = [];
    const prodWithCover = {
      core_id: 'tb_1001',
      title: 'DemoBrand示例自行车包',
      source_shop_name: 'DemoBrand旗舰店',
      specific_model: 'BCT0210',
      cover_sha256: 'sha_cover_01',
      packs: { pdd: { version: 1, ready: true } },
    };

    const itemNode = renderLibraryProductItem(prodWithCover, {
      onOpen: (hash) => opened.push(hash),
      thumbLoader: loader,
    });
    await new Promise((r) => setTimeout(r, 15));

    const imgs = itemNode.findAll((n) => n.tagName === 'IMG' && n.className === 'sp-item-thumb-img');
    assert.equal(imgs.length, 1, '有主图时应渲染缩略图 img');
    assert.equal(imgs[0].getAttribute('src'), 'blob:http://localhost/cover-1');
    assert.equal(imgs[0].getAttribute('alt'), 'DemoBrand示例自行车包');
    assert.deepEqual(fetchCalls, [{ sha256: 'sha_cover_01', width: 120 }]);

    // 第二次渲染应直接命中缓存，不再重复请求 SW
    const itemNodeCached = renderLibraryProductItem(prodWithCover, {
      onOpen: (hash) => opened.push(hash),
      thumbLoader: loader,
    });
    const cachedImgs = itemNodeCached.findAll((n) => n.tagName === 'IMG' && n.className === 'sp-item-thumb-img');
    assert.equal(cachedImgs.length, 1, '缓存命中时应同步渲染 img');
    assert.equal(cachedImgs[0].getAttribute('src'), 'blob:http://localhost/cover-1');
    assert.equal(fetchCalls.length, 1, '同一 sha256 不应重复拉取');

    // 点击条目仍正常打开商品详情
    itemNode.click();
    assert.deepEqual(opened, ['#product/tb_1001']);

    // 3. 无主图时展示「无图」占位且不发请求
    const noCoverNode = renderLibraryProductItem(
      { core_id: 'tb_1002', title: '无主图商品' },
      { onOpen: () => {}, thumbLoader: loader },
    );
    assert.equal(noCoverNode.findAll((n) => n.tagName === 'IMG').length, 0);
    assert.match(noCoverNode.textContent, /无图/);
    assert.equal(fetchCalls.length, 1);
  } finally {
    shim.restore();
  }
});

test('tb_collector: selective collect scopes default all-on, skip desc when detail unchecked, and reject empty selection', async () => {
  assert.deepEqual(DEFAULT_COLLECT_SCOPE, { main: true, sku: true, detail: true, video: true });
  assert.deepEqual(normalizeCollectScope(), { main: true, sku: true, detail: true, video: true });
  assert.equal(hasAnyCollectScope({ main: false, sku: false, detail: false, video: false }), false);
  assert.equal(hasAnyCollectScope({ main: true, sku: false, detail: false, video: false }), true);

  let descFetchCalls = 0;
  let ingestPayloads = [];
  const sampleContext = JSON.stringify({
    loaderData: {
      home: {
        data: {
          res: {
            item: {
              itemId: '989341665810',
              title: '测试车头包',
              images: ['https://img.alicdn.com/m1.jpg'],
              pcADescUrl: 'https://market.m.taobao.com/app/detail-project/desc/index.html?id=989341665810',
            },
          },
        },
      },
    },
  });

  const collector = createTbCollector({
    getPageUrl: () => 'https://item.taobao.com/item.htm?id=989341665810',
    probeFn: async () => ({
      risk: { url: 'https://item.taobao.com/item.htm?id=989341665810', title: '测试车头包', context_ready: true, hit_selectors: [] },
      contextJson: sampleContext,
      videoUrls: ['https://cloud.video.taobao.com/v1.mp4'],
      descPayload: null,
    }),
    fetchDescFn: async () => {
      descFetchCalls += 1;
      return { ok: true, payload: '{"data":{"components":{"layout":[{"ID":"1"}]}}}' };
    },
    sendMessage: async ({ type, payload }) => {
      if (type === MSG.RISK_GET_STATE) return { ok: true, data: { breaks: {} } };
      if (type === MSG.CHECK_TB_LOGIN_COOKIES) return { ok: true, data: { logged: true, matchedNames: ['unb'] } };
      if (type === MSG.COLLECT_TB_START) {
        ingestPayloads.push(payload);
        return { ok: true, data: { job_id: 'job_scope_1', status: 'RUNNING' } };
      }
      return { ok: true, data: {} };
    },
  });

  // 1. 全部取消勾选：直接拦截失败，不触发探针或详情请求
  const emptyState = await collector.startCollect({
    itemId: '989341665810',
    scopes: { main: false, sku: false, detail: false, video: false },
  });
  assert.equal(emptyState.status, COLLECT_STATES.FAILED);
  assert.match(emptyState.reason, /至少勾选/);
  assert.equal(descFetchCalls, 0);
  assert.equal(ingestPayloads.length, 0);

  // 2. 仅勾选 主图 + SKU（不勾选 详情 与 视频）：跳过详情捕获，video_urls 置空，透传勾选标志
  const partialState = await collector.startCollect({
    itemId: '989341665810',
    scopes: { main: true, sku: true, detail: false, video: false },
  });
  assert.equal(partialState.status, COLLECT_STATES.COLLECTING);
  assert.equal(descFetchCalls, 0, '未勾选「详情」时不得触发详情页抓取');
  assert.equal(ingestPayloads.length, 1);
  assert.equal(ingestPayloads[0].include_main, true);
  assert.equal(ingestPayloads[0].include_sku, true);
  assert.equal(ingestPayloads[0].include_detail, false);
  assert.equal(ingestPayloads[0].include_videos, false);
  assert.equal(ingestPayloads[0].desc_payload, null);
  assert.deepEqual(ingestPayloads[0].video_urls, []);

  // 3. 默认全选：4 项均为 true，正常触发详情捕获并携带视频地址
  const fullState = await collector.startCollect({ itemId: '989341665810' });
  assert.equal(fullState.status, COLLECT_STATES.COLLECTING);
  assert.equal(descFetchCalls, 1, '默认勾选「详情」时应抓取详情数据');
  assert.equal(ingestPayloads.length, 2);
  assert.equal(ingestPayloads[1].include_main, true);
  assert.equal(ingestPayloads[1].include_sku, true);
  assert.equal(ingestPayloads[1].include_detail, true);
  assert.equal(ingestPayloads[1].include_videos, true);
  assert.deepEqual(ingestPayloads[1].video_urls, ['https://cloud.video.taobao.com/v1.mp4']);
});

test('dam_gallery: promotes video and image assets from supplement & backup zones into core material zones with safety locks', async () => {
  const shim = installDomShim();
  try {
    let savedPayload = null;
    const root = renderDamGallery({
      product: {
        core_id: 'tb_bct0207',
        skus: [
          { sku_id: 's1', spec: '黑色', merchant_code: 'BCT0207BK', enabled: true },
        ],
        assets: [
          {
            asset_id: 'sup_vid',
            sha256: '1'.repeat(64),
            role: 'supplement',
            ordinal: 1,
            filename: 'BCT0207_补充视频_01.mp4',
            mime_type: 'video/mp4',
            disposition: 'use',
          },
          {
            asset_id: 'bak_img',
            sha256: '2'.repeat(64),
            role: 'backup',
            ordinal: 1,
            filename: '参考图_正面.jpg',
            mime_type: 'image/jpeg',
            width: 800,
            height: 800,
            disposition: 'exclude',
          },
          {
            asset_id: 'bak_img2',
            sha256: '3'.repeat(64),
            role: 'backup',
            ordinal: 2,
            filename: '黑色款式图.jpg',
            mime_type: 'image/jpeg',
            width: 800,
            height: 800,
            disposition: 'use',
          },
        ],
      },
      onSaveAssets: async (payload) => {
        savedPayload = payload;
        return payload.assets;
      },
    });

    // 1. 补充区视频应通过统一的「移至...」下拉框迁入主图视频且自动采用
    const allSelects = root.findAll(
      (n) => n.tagName === 'SELECT' && String(n.className || '').includes('dam-promote-select'),
    );
    assert.equal(allSelects.length, 3, '补充区视频与两张留档区图片均应提供统一的「移至...」下拉框');
    allSelects[0].value = 'video';
    allSelects[0].dispatchEvent({ type: 'change' });

    // 2. 留档区图片下拉框只允许迁往主图/详情/补充区，绝不暴露 SKU 选项；第一张加入 1:1 主图
    const backupSelects = root.findAll(
      (n) => n.tagName === 'SELECT' && String(n.className || '').includes('dam-promote-select'),
    );
    assert.equal(backupSelects.length, 2);
    assert.equal(backupSelects[0].textContent.includes('SKU'), false, '留档区下拉框严禁暴露 SKU 选项');
    backupSelects[0].value = 'main';
    backupSelects[0].dispatchEvent({ type: 'change' });

    // 3. SKU 配图统一从上方「SKU 图」区发起：点击无图 SKU「黑色」的「选图」按钮并选用留档区图片
    const pickBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.trim() === '选图')[0];
    assert.ok(pickBtn, '无图 SKU 行应提供「选图」入口');
    pickBtn.click();
    const pickCards = root.findAll((n) => String(n.className || '').includes('dam-sku-pick-card'));
    assert.equal(pickCards.length, 1, '弹窗应列出留档区剩余可选图片');
    pickCards[0].click();

    // 4. 点击保存并验证提交的角色、采用状态与 SKU 规格绑定
    const saveBtn = root.findAll(
      (n) => n.tagName === 'BUTTON' && n.textContent.includes('保存变更'),
    )[0];
    assert.ok(saveBtn);
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 10));

    assert.ok(savedPayload, '应调用 onSaveAssets 保存角色迁移');
    const byId = new Map(savedPayload.assets.map((a) => [a.asset_id, a]));
    assert.equal(byId.get('sup_vid').role, 'video');
    assert.equal(byId.get('sup_vid').disposition, 'use');
    assert.equal(byId.get('bak_img').role, 'main');
    assert.equal(byId.get('bak_img').disposition, 'use', '留档区已排除图片加入主图后应自动恢复采用');
    assert.equal(byId.get('bak_img2').role, 'sku');
    assert.equal(byId.get('bak_img2').sku_spec, '黑色');
  } finally {
    shim.restore();
  }
});

test('dam_gallery: no adopt/exclude toggle — not adopting means moving zones, legacy excluded assets auto-migrate to supplement/backup', async () => {
  const shim = installDomShim();
  try {
    let savedPayload = null;
    const root = renderDamGallery({
      product: {
        core_id: 'tb_legacy',
        skus: [],
        assets: [
          { asset_id: 'm1', sha256: 'a'.repeat(64), role: 'main', ordinal: 1, filename: 'X_主图1-1_01.jpg', mime_type: 'image/jpeg', disposition: 'use' },
          { asset_id: 'm2', sha256: 'b'.repeat(64), role: 'main', ordinal: 2, filename: 'X_主图1-1_02.jpg', mime_type: 'image/jpeg', disposition: 'exclude', exclude_reason: '含水印' },
          { asset_id: 's1', sha256: 'c'.repeat(64), role: 'supplement', ordinal: 1, filename: 'X_补充视频_01.mp4', mime_type: 'video/mp4', disposition: 'exclude' },
        ],
      },
      onSaveAssets: async (payload) => {
        savedPayload = payload;
        return payload.assets;
      },
    });

    const allButtons = root.findAll((n) => n.tagName === 'BUTTON').map((n) => n.textContent.trim());
    assert.equal(allButtons.some((t) => t === '✓ 采用' || t === '已排除'), false, '不得再展示「采用 / 已排除」状态按钮');
    assert.equal(
      root.findAll((n) => String(n.className || '').includes('dam-reason-input')).length,
      0,
      '不得再展示排除原因输入框',
    );
    assert.match(root.textContent, /历史「已排除」素材/);

    // 核心区仍提供「弃用→补充」作为默认不采用操作
    const discardBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '弃用→补充')[0];
    assert.ok(discardBtn);
    discardBtn.click();

    const saveBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('保存变更'))[0];
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 10));

    const byId = new Map(savedPayload.assets.map((a) => [a.asset_id, a]));
    assert.equal(byId.get('m1').role, 'supplement', '点击弃用→补充后应移入空间补充区');
    assert.equal(byId.get('m2').role, 'supplement', '历史已排除的核心区素材应迁移到空间补充区');
    assert.equal(byId.get('s1').role, 'backup', '历史已排除的补充区素材应迁移到本地留档区（保持不上传）');
    for (const a of savedPayload.assets) {
      assert.equal(a.disposition, 'use');
      assert.equal(a.exclude_reason, '');
    }
  } finally {
    shim.restore();
  }
});

test('platform_packs: exposes PDD >20-char SKU spec error upfront in browse & edit views and saves shortened display_name', async () => {
  const shim = installDomShim();
  try {
    let savedDraft = null;
    const longSpec = 'RK5110【10L】黑色＋SK502尾架';
    const root = renderPlatformPacks({
      product: {
        core_id: 'tb_1096012435550',
        title: '示例品牌大尾包',
        skus: [
          { sku_id: 's6', spec: longSpec, merchant_code: 'RK5110BK-SK502', source_original_price: 247, stock: 12, enabled: true },
        ],
        assets: [],
      },
      initialPlatform: 'pdd',
      loadLatestPack: async () => ({
        pack: { pack_id: 'pk1', version: 1, pack: { title: '示例品牌大尾包' } },
        draft: {
          shop_id: 'default',
          draft: {
            skus: [{ sku_id: 's6', spec: longSpec, price: '247', stock: 12, merchant_code: 'RK5110BK-SK502' }],
          },
        },
      }),
      loadMappings: async () => [],
      onSaveDraft: async (_cid, _plat, draft) => {
        savedDraft = JSON.parse(JSON.stringify(draft));
      },
    });
    await new Promise((r) => setTimeout(r, 20));

    // 1. 信息浏览页立即暴漏拼多多禁用字符【】与 20 字硬上限阻塞提示
    assert.match(root.textContent, /包含拼多多禁用字符【】/);
    assert.match(root.textContent, /超出拼多多 20 字硬上限/);
    assert.match(root.textContent, /含禁用字符【】/);

    // 2. 点击「编辑」进入编辑页：先直接点底部保存应被拼多多规格校验阻断且不丢失输入，再点击「一键去除【】」并微调至 ≤20 字后统一保存
    const editBtn = root.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-enter-edit-btn'))[0];
    editBtn.click();
    await new Promise((r) => setTimeout(r, 15));

    const floatingConfirmBtn = root.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-floating-confirm-btn'))[0];
    assert.ok(floatingConfirmBtn, '编辑页应提供底部悬浮统一保存按钮');
    floatingConfirmBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(savedDraft, null, '规格含【】/超20字时底部统一保存必须拦截提交');
    assert.match(root.textContent, /包含拼多多禁用字符【】/);

    const stripBtn = root.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-strip-brackets-btn'))[0];
    assert.ok(stripBtn, '存在含【】规格时拼多多编辑页应提供「一键去除【】」按钮');
    stripBtn.click();

    const dispInput = root.findAll((n) => n.tagName === 'INPUT' && n.dataset?.packSkuField === 'display_name')[0];
    assert.ok(dispInput, '拼多多编辑页应提供独立的拼多多规格名输入框');
    assert.equal(/[【】]/.test(dispInput.value), false, '点击一键去除【】后输入框不应再含【】');
    dispInput.value = 'RK5110-10L黑+SK502尾架';
    dispInput.dispatchEvent({ type: 'input' });

    floatingConfirmBtn.click();
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(savedDraft.skus[0].spec, longSpec, '保留核心原规格名用于匹配 SKU 图');
    assert.equal(savedDraft.skus[0].display_name, 'RK5110-10L黑+SK502尾架');
  } finally {
    shim.restore();
  }
});

test('dam_gallery: supports deleting single assets and clearing zones in supplement & backup with confirmation modal, while protecting core zones', async () => {
  const shim = installDomShim();
  try {
    const deleteCalls = [];
    const saveCalls = [];
    const root = renderDamGallery({
      product: {
        core_id: 'tb_del_zones',
        skus: [],
        assets: [
          { asset_id: 'm1', sha256: '1'.repeat(64), role: 'main', ordinal: 1, filename: 'BCT0213_主图1-1_01.jpg', width: 800, height: 800 },
          { asset_id: 's1', sha256: '2'.repeat(64), role: 'supplement', ordinal: 1, filename: 'BCT0213_补充图_01.jpg', width: 800, height: 800 },
          { asset_id: 's2', sha256: '3'.repeat(64), role: 'supplement', ordinal: 2, filename: 'BCT0213_补充图_02.jpg', width: 800, height: 800 },
          { asset_id: 'b1', sha256: '4'.repeat(64), role: 'backup', ordinal: 1, filename: '1.尺寸.jpg', width: 800, height: 800 },
          { asset_id: 'b2', sha256: '5'.repeat(64), role: 'backup', ordinal: 2, filename: '2.单手开合.jpg', width: 800, height: 800 },
          { asset_id: 'b3', sha256: '6'.repeat(64), role: 'backup', ordinal: 3, filename: 'BCT0213.mp4', mime_type: 'video/mp4' },
        ],
      },
      onSaveAssets: async (payload) => {
        saveCalls.push(payload);
        return payload.assets;
      },
      onDeleteAsset: async (spec) => {
        deleteCalls.push(spec);
        if (spec.asset_id === 's1') {
          return {
            deleted: true,
            deleted_ids: ['s1'],
            removed_files: ['catalog/default/tb_del_zones/supplements/s1.jpg'],
            assets: [
              { asset_id: 'm1', role: 'main', filename: 'BCT0213_主图1-1_01.jpg' },
              { asset_id: 's2', role: 'supplement', filename: 'BCT0213_补充图_01.jpg' },
              { asset_id: 'b1', role: 'backup', filename: '1.尺寸.jpg' },
              { asset_id: 'b2', role: 'backup', filename: '2.单手开合.jpg' },
              { asset_id: 'b3', role: 'backup', filename: 'BCT0213.mp4' },
            ],
          };
        }
        return {
          deleted: true,
          deleted_ids: spec.asset_ids || [spec.asset_id],
          removed_files: spec.delete_file ? (spec.asset_ids || [spec.asset_id]) : [],
          assets: [],
        };
      },
    });

    // 1. 核心区卡片不应展示「删除」按钮，仅空间补充区（2 张）与本地留档区（3 项）卡片展示「删除」按钮
    const cardDeleteBtns = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.trim() === '删除');
    assert.equal(cardDeleteBtns.length, 5, '仅空间补充区（2）与本地留档区（3）的 5 张卡片应展示「删除」按钮');
    assert.ok(
      root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.trim() === '清空补充区').length === 1,
      '有素材时空间补充区顶部应提供「清空补充区」按钮',
    );
    assert.ok(
      root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.trim() === '清空留档区').length === 1,
      '有素材时本地留档区顶部应提供「清空留档区」按钮',
    );

    // 2. 删除空间补充区第 1 张（默认勾选删除本地磁盘文件），验证确认弹窗与顺延重命名回显
    cardDeleteBtns[0].click();
    assert.ok(root.textContent.includes('确认删除该素材？'), '点击删除应打开确认弹窗');
    const confirmBtn1 = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.trim() === '确认删除')[0];
    assert.ok(confirmBtn1);
    confirmBtn1.click();
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(deleteCalls.length, 1);
    assert.deepEqual(deleteCalls[0], { asset_id: 's1', delete_file: true });
    assert.equal(root.textContent.includes('BCT0213_补充图_02.jpg'), false, '剩余补充图应自动回显顺延后的规范文件名');
    assert.ok(root.textContent.includes('BCT0213_补充图_01.jpg'));

    // 3. 取消勾选「同时删除本地磁盘文件」后清空本地留档区全部 3 项素材
    const clearBackupBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.trim() === '清空留档区')[0];
    clearBackupBtn.click();
    assert.ok(root.textContent.includes('确认清空「本地留档区（不上传）」？'));
    const checkbox = root.findAll(
      (n) => n.tagName === 'INPUT' && (n.type === 'checkbox' || n.getAttribute?.('type') === 'checkbox'),
    )[0];
    assert.ok(checkbox);
    checkbox.checked = false;
    checkbox.dispatchEvent({ type: 'change' });

    const confirmBtn2 = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.trim() === '确认删除')[0];
    confirmBtn2.click();
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(deleteCalls.length, 2);
    assert.deepEqual(deleteCalls[1], { asset_ids: ['b1', 'b2', 'b3'], delete_file: false });
    assert.equal(root.textContent.includes('1.尺寸.jpg'), false);
    assert.equal(root.textContent.includes('2.单手开合.jpg'), false);
    assert.equal(root.textContent.includes('BCT0213.mp4'), false);
    assert.equal(
      root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.trim() === '清空留档区').length,
      0,
      '留档区清空后不再展示「清空留档区」按钮',
    );

    // 4. 将核心主图 m1 暂存移入补充区后立即删除：应先落盘其分区变更再调用删除接口
    const discardBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.trim() === '弃用→补充')[0];
    assert.ok(discardBtn);
    discardBtn.click();
    const movedMainCard = root
      .findAll((n) => String(n.className || '').includes('dam-card'))
      .find((card) => card.textContent.includes('BCT0213_主图1-1_01.jpg'));
    assert.ok(movedMainCard, '移入补充区后应能找到 m1 卡片');
    const movedMainDelBtn = movedMainCard.findAll((n) => n.tagName === 'BUTTON' && n.textContent.trim() === '删除')[0];
    assert.ok(movedMainDelBtn);
    movedMainDelBtn.click();
    assert.ok(root.textContent.includes('刚从核心发布区移入本区尚未保存'), '未保存移入的素材应在确认弹窗给出显著提示');
    const confirmBtn3 = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.trim() === '确认删除')[0];
    confirmBtn3.click();
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(saveCalls.length, 1, '删除未保存移入补充区的核心素材前应先同步其分区角色');
    assert.equal(saveCalls[0].assets[0].asset_id, 'm1');
    assert.equal(saveCalls[0].assets[0].role, 'supplement');
    assert.equal(deleteCalls.length, 3);
    assert.deepEqual(deleteCalls[2], { asset_id: 'm1', delete_file: true });
  } finally {
    shim.restore();
  }
});

test('brand_select: renders badge, searchable dropdown, inline brand creation & 409 conflict switch', async () => {
  const shim = installDomShim();
  try {
    const brands = [
      {
        brand_id: 'br_demo',
        kind: 'brand',
        name: '示例品牌',
        publish_name: 'DemoBrand/示例品牌',
        aliases: ['DemoBrand', '示例品牌'],
        status: 'active',
        product_count: 12,
      },
      {
        brand_id: 'br_topeak',
        kind: 'brand',
        name: '拓步',
        publish_name: 'TOPEAK/拓步',
        aliases: ['TOPEAK'],
        status: 'active',
        product_count: 2,
      },
    ];
    const selectedHistory = [];
    const createdPayloads = [];

    const ctrl = createBrandSelect({
      brands,
      value: '',
      allowUnset: true,
      onChange: (id, obj) => selectedHistory.push({ id, name: obj?.name || '' }),
      onCreateBrand: async (payload) => {
        createdPayloads.push(payload);
        if (payload.name === 'DemoBrand') {
          const err = new Error('品牌名称与已有品牌「示例品牌」冲突');
          err.payload = { conflict: brands[0] };
          throw err;
        }
        return {
          brand_id: 'br_rockbros',
          kind: 'brand',
          name: payload.name,
          publish_name: payload.publish_name || payload.name,
          aliases: [],
          status: 'active',
          product_count: 0,
        };
      },
    });

    // 1. 默认未设置且关闭态不含输入框
    assert.match(ctrl.element.textContent, /未设置/);
    assert.equal(ctrl.element.findAll((n) => n.tagName === 'INPUT').length, 0);

    // 2. 展开弹窗，按别名搜索「DemoBrand」命中「示例品牌」
    const trigger = ctrl.element.findAll((n) => n.className.includes('brand-select-trigger'))[0];
    trigger.click();
    const searchInput = ctrl.element.findAll(
      (n) => n.tagName === 'INPUT' && n.className.includes('brand-select-search'),
    )[0];
    assert.ok(searchInput);
    searchInput.value = 'DemoBrand';
    searchInput.dispatchEvent({ type: 'input' });
    assert.match(ctrl.element.textContent, /示例品牌/);

    // 3. 点击「新建品牌」提交重名 -> 触发 409 冲突提示与「改选「示例品牌」」按钮
    const createBrandBtn = ctrl.element.findAll((n) => n.dataset?.createKind === 'brand')[0];
    createBrandBtn.click();
    const submitBtn = ctrl.element.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('创建并选中'))[0];
    submitBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.match(ctrl.element.textContent, /改选「示例品牌」/);

    const pickConflictBtn = ctrl.element.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('改选「示例品牌」'))[0];
    pickConflictBtn.click();
    assert.equal(ctrl.getValue(), 'br_demo');
    assert.equal(selectedHistory[0].id, 'br_demo');

    // 4. 再次打开并新建品牌「洛克兄弟」
    trigger.click();
    const createAgainBtn = ctrl.element.findAll((n) => n.dataset?.createKind === 'brand')[0];
    createAgainBtn.click();
    const nameInput = ctrl.element.findAll((n) => n.tagName === 'INPUT')[0];
    nameInput.value = '洛克兄弟';
    nameInput.dispatchEvent({ type: 'input' });
    const submitNewBtn = ctrl.element.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('创建并选中'))[0];
    submitNewBtn.click();
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(createdPayloads.at(-1).kind, 'brand');
    assert.equal(createdPayloads.at(-1).publish_name, '洛克兄弟');
    assert.equal(ctrl.getValue(), 'br_rockbros');
    assert.match(describeBrandPublishBehavior({ brand_id: 'br_rockbros', kind: 'brand', name: '洛克兄弟', publish_name: 'ROCKBROS/洛克兄弟' }), /ROCKBROS\/洛克兄弟/);
    assert.match(renderBrandBadge(null).textContent, /未设置/);
  } finally {
    shim.restore();
  }
});

test('brand_batch & platform_packs: suggest modal applies confirmed items and platform_packs syncs shared brand on save', async () => {
  const shim = installDomShim();
  try {
    const brands = [
      {
        brand_id: 'br_demo',
        kind: 'brand',
        name: '示例品牌',
        publish_name: 'DemoBrand/示例品牌',
        aliases: ['DemoBrand'],
        status: 'active',
        product_count: 0,
      },
      {
        brand_id: 'br_topeak',
        kind: 'brand',
        name: '拓步',
        publish_name: 'TOPEAK/拓步',
        aliases: ['TOPEAK'],
        status: 'active',
        product_count: 0,
      },
    ];

    // 1. 品牌识别助手弹窗：高置信默认勾选，未命中项可一键套用后统一提交
    const appliedPayloads = [];
    const modal = renderBrandSuggestModal({
      brands,
      loadSuggest: async () => ({
        total: 2,
        recommended_count: 1,
        unmatched_count: 1,
        brands,
        items: [
          {
            core_id: 'tb_1',
            title: '车前包',
            source_shop_name: 'DemoBrand旗舰店',
            current_brand_id: '',
            suggested_brand_id: 'br_demo',
            suggested_brand_name: '示例品牌',
            confidence: 'high',
            selected_by_default: true,
            signals: [{ type: 'shop_name', weight: 'high', label: '店铺名含「DemoBrand」' }],
          },
          {
            core_id: 'tb_2',
            title: '户外驮包',
            source_shop_name: '峻途户外专营店',
            current_brand_id: '',
            suggested_brand_id: '',
            confidence: 'none',
            selected_by_default: false,
            signals: [],
          },
        ],
      }),
      onApplyBatch: async (payload) => {
        appliedPayloads.push(payload);
        return { batch_id: 'bb_1', updated_count: payload.items.length, can_undo: true };
      },
      onClose: () => {},
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.match(modal.textContent, /已勾选 1 款商品/);

    const quickApplyBtn = modal.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('套用到未勾选项'))[0];
    quickApplyBtn.click();
    assert.match(modal.textContent, /已勾选 2 款商品/);

    const confirmApplyBtn = modal.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('确认应用所选'))[0];
    confirmApplyBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(appliedPayloads[0], {
      items: [
        { core_id: 'tb_1', brand_id: 'br_demo' },
        { core_id: 'tb_2', brand_id: 'br_demo' },
      ],
    });

    // 2. 勾选批量确认弹窗
    const batchConfirmCalls = [];
    const batchModal = renderBatchAssignModal({
      brands,
      products: [{ core_id: 'tb_1', title: '车前包', brand_id: '' }],
      targetBrandId: 'br_topeak',
      onConfirm: async (ids, bid) => {
        batchConfirmCalls.push({ ids, bid });
        return { batch_id: 'bb_2', updated_count: 1, can_undo: true };
      },
      onClose: () => {},
    });
    const confirmBatchBtn = batchModal.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('确认写入'))[0];
    confirmBatchBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(batchConfirmCalls[0], { ids: ['tb_1'], bid: 'br_topeak' });

    // 3. platform_packs：浏览态零表单控件展示品牌徽章，编辑态下拉切其他品牌并在保存时同步核心
    const brandSyncCalls = [];
    const prod = {
      core_id: 'tb_pack_brand',
      title: '车前包',
      brand_id: 'br_demo',
      brand: brands[0],
      skus: [{ sku_id: 's1', spec: '黑色', merchant_code: 'BCT0210BK', stock: 10, enabled: true }],
      assets: [{ asset_id: 'm1', role: 'main', position: 1, filename: 'm1.jpg', width: 1000, height: 1000, disposition: 'use' }],
    };
    const rootView = renderPlatformPacks({
      product: prod,
      brands,
      initialPlatform: 'pdd',
      initialMode: 'view',
      loadLatestPack: async () => ({ pack: null, draft: null }),
      loadMappings: async () => [],
      onChangeProductBrand: async (cid, bid) => {
        brandSyncCalls.push({ cid, bid });
        return { ...prod, brand_id: bid, brand: brands.find((b) => b.brand_id === bid) || null };
      },
      onCompilePack: async () => ({ pack_id: 'pk1', version: 1, pack: { title: '车前包' } }),
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(rootView.findAll((n) => n.tagName === 'INPUT').length, 0);
    assert.equal(rootView.findAll((n) => n.tagName === 'SELECT').length, 0);
    assert.match(rootView.textContent, /DemoBrand\/示例品牌/);

    const editBtn = rootView.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-enter-edit-btn'))[0];
    editBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    const trigger = rootView.findAll((n) => String(n.className || '').includes('brand-select-trigger'))[0];
    assert.ok(trigger, '编辑态应渲染品牌下拉触发器');
    trigger.click();
    const topeakOpt = rootView.findAll((n) => n.dataset?.brandId === 'br_topeak')[0];
    assert.ok(topeakOpt);
    topeakOpt.click();
    assert.match(rootView.textContent, /TOPEAK\/拓步/);

    const saveCompileBtn = rootView.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-floating-confirm-btn'))[0];
    saveCompileBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(brandSyncCalls, [{ cid: 'tb_pack_brand', bid: 'br_topeak' }]);
  } finally {
    shim.restore();
  }
});

test('kb_reader: safe Markdown renderer supports tables/headings/code/lists and neutralizes unsafe links without innerHTML', () => {
  const shim = installDomShim();
  try {
    const md = [
      '# 示例品牌手册',
      '',
      '采用 **TPU防水** 与 `IPX6` 工艺，详见 [官网](https://example.com/demo) 与 [恶意链接](javascript:alert(1))。',
      '',
      '| 型号 | 容量 |',
      '| --- | --- |',
      '| BCT0210 | 4.5L |',
      '',
      '- 卖点一',
      '- 卖点二',
      '',
      '```txt',
      '防水测试通过',
      '```',
    ].join('\n');

    const rendered = renderSafeMarkdown(md);
    assert.equal(rendered.findAll((n) => n.tagName === 'H3').length, 1);
    assert.equal(rendered.findAll((n) => n.tagName === 'TABLE').length, 1);
    assert.equal(rendered.findAll((n) => n.tagName === 'LI').length, 2);
    assert.equal(rendered.findAll((n) => n.tagName === 'PRE').length, 1);
    assert.match(rendered.textContent, /BCT0210/);
    assert.match(rendered.textContent, /4\.5L/);

    const links = rendered.findAll((n) => n.tagName === 'A');
    assert.equal(links.length, 1, '仅放行 https 安全链接，javascript: 链接必须退化为纯文本');
    assert.equal(links[0].getAttribute('href'), 'https://example.com/demo');

    const hi = renderHighlightedText('采用IPX6防暴雨面料', ['防暴雨']);
    assert.equal(hi.findAll((n) => n.tagName === 'MARK').length, 1);
    assert.equal(hi.findAll((n) => n.tagName === 'MARK')[0].textContent, '防暴雨');
  } finally {
    shim.restore();
  }
});

test('kb_workbench: switches partitions, creates markdown doc, jumps to search hit chunk, toggles ai_access and rolls back', async () => {
  const shim = installDomShim();
  try {
    const partitionsData = {
      partitions: [
        { partition_id: GLOBAL_KB_PARTITION_ID, kind: 'global', name: '通用知识库', doc_count: 1, trashed_count: 0, read_only: false },
        { partition_id: 'br_demo', kind: 'brand', name: '示例品牌', doc_count: 1, trashed_count: 0, read_only: false },
      ],
      total_trashed: 0,
    };
    const docsDb = {
      kb_global1: {
        doc_id: 'kb_global1',
        partition_id: GLOBAL_KB_PARTITION_ID,
        partition_name: '通用知识库',
        category: 'platform_rules',
        category_label: '平台规则 / 违禁词',
        title: '三平台违禁词规范',
        doc_type: 'markdown',
        current_rev: 2,
        ai_access: 'allow',
        index_status: 'indexed',
        status: 'active',
        tags: ['违禁词'],
        chunk_count: 1,
        text_content: '# 违禁词\n\n禁止使用全网最低。',
        chunks: [{ chunk_id: 'kb_global1:r2:c1', ordinal: 1, heading_path: '违禁词', content: '禁止使用全网最低。' }],
        revisions: [
          { rev: 2, orig_filename: 'rules.md', size_bytes: 30, sha256: 'bbb', note: 'r2', has_text: true, created_at: '2026-11-23T00:00:00Z' },
          { rev: 1, orig_filename: 'rules.md', size_bytes: 20, sha256: 'aaa', note: 'r1', has_text: true, created_at: '2026-11-22T00:00:00Z' },
        ],
      },
      kb_demo1: {
        doc_id: 'kb_demo1',
        partition_id: 'br_demo',
        partition_name: '示例品牌',
        category: 'product_manual',
        category_label: '产品手册 / 参数表',
        title: '驮包参数手册',
        doc_type: 'markdown',
        current_rev: 1,
        ai_access: 'allow',
        index_status: 'indexed',
        status: 'active',
        tags: ['防水'],
        chunk_count: 1,
        text_content: '# 防水等级\n\n达到 IPX6 防暴雨标准。',
        chunks: [{ chunk_id: 'kb_demo1:r1:c1', ordinal: 1, heading_path: '防水等级', content: '达到 IPX6 防暴雨标准。' }],
        revisions: [
          { rev: 1, orig_filename: 'manual.md', size_bytes: 40, sha256: 'ccc', note: 'r1', has_text: true, created_at: '2026-11-23T00:00:00Z' },
        ],
      },
    };
    const updates = [];
    const created = [];
    const rollbacks = [];

    const wb = renderKbWorkbench({
      initialPartitionId: GLOBAL_KB_PARTITION_ID,
      loadPartitions: async () => partitionsData,
      loadDocuments: async (q) =>
        Object.values(docsDb).filter(
          (d) => d.status === (q.status || 'active') && (!q.partition_id || d.partition_id === q.partition_id),
        ),
      loadDocumentDetail: async (id) => docsDb[id],
      searchKb: async (q) => ({
        query: q.q,
        total: 1,
        hits: [
          {
            chunk_id: 'kb_demo1:r1:c1',
            doc_id: 'kb_demo1',
            partition_id: 'br_demo',
            partition_name: '示例品牌',
            is_global: false,
            title: '驮包参数手册',
            heading_path: '防水等级',
            snippet: '达到 IPX6 防暴雨标准。',
            matched_terms: ['防暴雨'],
            ai_access: 'allow',
          },
        ],
      }),
      onCreateMarkdown: async (payload) => {
        created.push(payload);
        const newDoc = {
          doc_id: 'kb_new1',
          partition_id: payload.partition_id,
          partition_name: '示例品牌',
          category: payload.category,
          category_label: '产品手册 / 参数表',
          title: payload.title,
          doc_type: 'markdown',
          current_rev: 1,
          ai_access: payload.ai_access,
          index_status: 'indexed',
          status: 'active',
          tags: [],
          chunk_count: 1,
          text_content: payload.content,
          chunks: [{ chunk_id: 'kb_new1:r1:c1', ordinal: 1, heading_path: '', content: payload.content }],
          revisions: [{ rev: 1, orig_filename: 'new.md', size_bytes: 10, sha256: 'ddd', note: 'init', has_text: true, created_at: '2026-11-23T00:00:00Z' }],
        };
        docsDb.kb_new1 = newDoc;
        return newDoc;
      },
      onUpdateDoc: async (docId, patch) => {
        updates.push({ docId, patch });
        Object.assign(docsDb[docId], patch);
        return docsDb[docId];
      },
      onRollbackRevision: async (docId, rev) => {
        rollbacks.push({ docId, rev });
        docsDb[docId].current_rev += 1;
        return docsDb[docId];
      },
      onMoveDoc: async (docId, target) => ({ ...docsDb[docId], partition_id: target }),
      onTrashDoc: async (docId) => {
        docsDb[docId].status = 'trashed';
        return docsDb[docId];
      },
      onRestoreDoc: async (docId) => {
        docsDb[docId].status = 'active';
        return docsDb[docId];
      },
      onPurgeDoc: async () => ({ purged: true }),
    });
    await new Promise((r) => setTimeout(r, 25));

    // 1. 展示三个分区与通用库文档
    assert.match(wb.textContent, /通用知识库/);
    assert.match(wb.textContent, /示例品牌/);
    assert.match(wb.textContent, /三平台违禁词规范/);

    // 2. 点击「三平台违禁词规范」-> 切换 ai_access -> 切到修订历史回滚到 r1
    const globalCard = wb.findAll((n) => n.dataset?.docId === 'kb_global1')[0];
    globalCard.click();
    await new Promise((r) => setTimeout(r, 20));
    const aiToggleBtn = wb.findAll((n) => String(n.className || '').includes('kb-ai-access-btn'))[0];
    assert.ok(aiToggleBtn);
    aiToggleBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(updates[0], { docId: 'kb_global1', patch: { ai_access: 'deny' } });

    const revTabBtn = wb.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('修订历史'))[0];
    revTabBtn.click();
    const rbBtn = wb.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('回滚到 r1'))[0];
    assert.ok(rbBtn);
    rbBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(rollbacks[0], { docId: 'kb_global1', rev: 1 });

    // 3. 切到「示例品牌」分区 -> 搜索「防暴雨」-> 点击命中片段高亮跳转
    const demoPartBtn = wb.findAll((n) => n.dataset?.partitionId === 'br_demo')[0];
    demoPartBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    const searchInput = wb.findAll((n) => n.tagName === 'INPUT' && String(n.className || '').includes('kb-search-input'))[0];
    searchInput.value = '防暴雨';
    searchInput.dispatchEvent({ type: 'input' });
    const searchBtn = wb.findAll((n) => n.tagName === 'BUTTON' && n.textContent.trim() === '搜索')[0];
    searchBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(wb.textContent, /命中 1 个片段/);

    const hitCard = wb.findAll((n) => String(n.className || '').includes('kb-doc-card'))[0];
    hitCard.click();
    await new Promise((r) => setTimeout(r, 20));
    const highlightedChunks = wb.findAll((n) => String(n.className || '').includes('kb-chunk-card') && String(n.className || '').includes('is-highlighted'));
    assert.equal(highlightedChunks.length, 1, '点击搜索命中后应高亮展示对应索引分段');

    // 4. 点击「＋ 新建 MD」创建新文档
    const newMdBtn = wb.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('新建 MD'))[0];
    newMdBtn.click();
    const modalTitleInput = wb.findAll((n) => n.tagName === 'INPUT' && String(n.getAttribute('placeholder') || '').includes('卖点话术'))[0];
    modalTitleInput.value = '新款车前包话术';
    modalTitleInput.dispatchEvent({ type: 'input' });
    const modalTextarea = wb.findAll((n) => n.tagName === 'TEXTAREA')[0];
    modalTextarea.value = '# 特点\n\n快拆设计。';
    modalTextarea.dispatchEvent({ type: 'input' });
    const submitCreateBtn = wb.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('创建并索引'))[0];
    submitCreateBtn.click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(created.length, 1);
    assert.equal(created[0].partition_id, 'br_demo');
    assert.equal(created[0].title, '新款车前包话术');
  } finally {
    shim.restore();
  }
});

test('kb_qa & ai_chat: Q&A drawer shows verified citations, unverified degradation, no-hit state, citation jump & ai_chat KB pills', async () => {
  const shim = installDomShim();
  try {
    const jumped = [];
    let callIdx = 0;
    const responses = [
      {
        answered: true,
        no_hit: false,
        answer: '防水等级为 **IPX6** [S1]。',
        verification_status: 'VERIFIED',
        verification_reason: '',
        citations: [
          {
            tag: 'S1',
            doc_id: 'kb_demo1',
            chunk_id: 'kb_demo1:r1:c1',
            partition_id: 'br_demo',
            partition_name: '示例品牌',
            is_global: false,
            title: '驮包参数手册',
            heading_path: '防水等级',
            snippet: '实测防水等级 IPX6',
          },
        ],
        retrieved_sources: [
          {
            tag: 'S1',
            doc_id: 'kb_demo1',
            chunk_id: 'kb_demo1:r1:c1',
            partition_id: 'br_demo',
            partition_name: '示例品牌',
            title: '驮包参数手册',
            heading_path: '防水等级',
            snippet: '实测防水等级 IPX6',
          },
        ],
        model_used: 'deepseek-chat',
        provider_host: 'https://api.deepseek.com',
        latency_ms: 120,
      },
      {
        answered: true,
        no_hit: false,
        answer: '编造引用 [S9]',
        verification_status: 'UNVERIFIED',
        verification_reason: '模型引用了未提供的来源编号（S9）',
        citations: [],
        retrieved_sources: [],
        model_used: 'deepseek-chat',
      },
      {
        answered: false,
        no_hit: true,
        answer: '知识库中未找到相关内容',
        verification_status: 'NO_HIT',
        citations: [],
        retrieved_sources: [],
      },
    ];

    const drawer = renderKbQaDrawer({
      partition: { partition_id: 'br_demo', kind: 'brand', name: '示例品牌' },
      products: [{ core_id: 'tb_1', title: '车前包', specific_model: 'BCT0210', brand_id: 'br_demo' }],
      onAsk: async () => responses[callIdx++],
      onJumpCitation: (cite) => jumped.push(cite),
    });

    assert.match(drawer.textContent, /示例品牌 \+ 🌐 通用知识库/);
    assert.match(drawer.textContent, /透明提示/);

    const textarea = drawer.findAll((n) => n.tagName === 'TEXTAREA')[0];
    const sendBtn = drawer.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('发送提问'))[0];

    // 1. 核验通过回答 + 点击 [S1] 引用胶囊跳转
    textarea.value = '防水等级是多少？';
    sendBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(drawer.textContent, /引用已核验/);
    const citeBtn = drawer.findAll((n) => String(n.className || '').includes('kb-cite-pill'))[0];
    assert.ok(citeBtn);
    citeBtn.click();
    assert.equal(jumped[0].doc_id, 'kb_demo1');
    assert.equal(jumped[0].chunk_id, 'kb_demo1:r1:c1');

    // 2. 伪造引用降级标示 UNVERIFIED
    textarea.value = '质保几年？';
    sendBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(drawer.textContent, /引用未通过核验（已降级）/);

    // 3. 无命中状态
    textarea.value = '不存在的问题';
    sendBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(drawer.textContent, /未检索到相关文档 · 未调用模型/);

    // 4. AI 资料库助手展示只读参考知识库胶囊并支持点击跳转
    const kbOpened = [];
    const chatState = {
      coreId: 'tb_1',
      messages: [],
      sending: false,
      applyingBatchId: null,
      error: '',
      queue: [],
      queuePaused: false,
      pendingImages: [],
      draftInput: '防水卖点怎么写',
    };
    const chatRoot = renderAiChat({
      products: [{ core_id: 'tb_1', title: '车前包', specific_model: 'BCT0210' }],
      aiConfig: { base_url: 'https://api.example.com/v1', text_model: 'mock' },
      chatState,
      onSendChat: async () => ({
        batch_id: 'chat_kb_1',
        reply: '主打 IPX6 防水 [S1]。',
        actions: [],
        knowledge_sources: [
          { tag: 'S1', doc_id: 'kb_demo1', partition_id: 'br_demo', title: '驮包参数手册', is_global: false },
        ],
      }),
      onApplyActions: async () => ({}),
      onOpenKbDoc: (src) => kbOpened.push(src),
    });
    const chatSend = chatRoot.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('chat-send-btn'))[0];
    chatSend.click();
    await new Promise((r) => setTimeout(r, 25));
    const chatKbPill = chatRoot.findAll((n) => String(n.className || '').includes('kb-cite-pill'))[0];
    assert.ok(chatKbPill, 'AI 助手回复下方应展示参考知识库胶囊');
    chatKbPill.click();
    assert.equal(kbOpened[0].doc_id, 'kb_demo1');
  } finally {
    shim.restore();
  }
});

test('platform_packs: renders per-platform update badges, detailed upload update alert, and upload history table', async () => {
  const shim = installDomShim();
  try {
    const sampleUploads = Array.from({ length: 6 }, (_, i) => ({
      upload_id: `upl_${i + 1}`,
      platform: 'pdd',
      upload_type: i === 0 ? 'publish_fill' : 'material_upload',
      upload_type_label: i === 0 ? '发布页填充' : '素材空间上传',
      shop_id: 'pdd_shop_1',
      shop_name: '拼多多演示店',
      folder_name: '演示 > BCT200',
      pack_id: 'ppk-pdd-tb_up1',
      core_revision: 1,
      pack_manifest_sha256: 'a1b2c3d4e5f60000111122223333444455556666777788889999aaaabbbbcccc',
      uploaded_count: i === 0 ? 3 : 5,
      total_count: i === 0 ? 3 : 5,
      failed_count: 0,
      status: 'completed',
      status_label: '已完成',
      summary: i === 0 ? '发布页按序填充：基础信息 / SKU与价库 / 空间选图' : `素材空间上传第 ${i} 次`,
      items: [{ role: 'main', filename: 'main1.png' }],
      created_at: `2026-12-01T0${i}:30:00+00:00`,
    }));

    const pddSyncStale = {
      platform: 'pdd',
      upload_count: 6,
      has_uploaded: true,
      needs_update: true,
      material_stale: true,
      publish_stale: true,
      current_core_revision: 3,
      last_upload: sampleUploads[0],
      changes: [
        { code: 'core_title', scope: 'core', category: 'info', stage: 'publish', label: '商品标题已修改' },
        { code: 'media_detail', scope: 'core', category: 'media', stage: 'both', label: '详情图变更（新增 1）' },
        { code: 'pack_sku_price', scope: 'pack', category: 'info', stage: 'publish', label: 'SKU 售价已调整（1 项）' },
      ],
      summary_text: '上传后有更新：商品标题已修改、详情图变更（新增 1）、SKU 售价已调整（1 项）',
    };
    const tbSyncOk = {
      platform: 'tb',
      upload_count: 2,
      has_uploaded: true,
      needs_update: false,
      material_stale: false,
      publish_stale: false,
      current_core_revision: 3,
      last_upload: { ...sampleUploads[1], platform: 'tb', core_revision: 3 },
      changes: [],
      summary_text: '已同步（共 2 次上传）',
    };
    const jdSyncNone = {
      platform: 'jd',
      upload_count: 0,
      has_uploaded: false,
      needs_update: false,
      material_stale: false,
      publish_stale: false,
      changes: [],
      summary_text: '',
    };

    const prod = {
      core_id: 'tb_up1',
      title: '折叠车前包（新版）',
      specific_model: 'BCT200',
      revision: 3,
      skus: [{ sku_id: 's1', spec: '黑色', merchant_code: 'BCT200-BK', stock: 50, enabled: true }],
      assets: [
        { asset_id: 'a1', role: 'main', position: 1, filename: 'main1.png', width: 1000, height: 1000, disposition: 'use' },
      ],
      packs: { pdd: { pack_id: 'ppk-pdd-tb_up1' }, tb: { pack_id: 'ppk-tb-tb_up1' }, jd: null },
      platform_uploads: { pdd: sampleUploads, tb: [], jd: [] },
      platform_sync: { pdd: pddSyncStale, tb: tbSyncOk, jd: jdSyncNone },
    };

    let currentPddSync = pddSyncStale;
    const syncLoadedCalls = [];
    const root = renderPlatformPacks({
      product: prod,
      initialPlatform: 'pdd',
      initialMode: 'view',
      onSyncStatusLoaded: (plat, syncSt, uploads) => {
        syncLoadedCalls.push({ plat, needs_update: syncSt?.needs_update, count: uploads?.length || 0 });
      },
      loadLatestPack: async (_cid, plat) => {
        if (plat === 'pdd') {
          return {
            pack: { pack_id: 'ppk-pdd-tb_up1', version: 1, pack: { core_revision: 3, title: prod.title, folder_name: '演示 > BCT200' } },
            draft: { shop_id: 'pdd_shop_1', draft: { title: prod.title, folder_name: '演示 > BCT200' } },
            uploads: sampleUploads,
            sync_status: currentPddSync,
          };
        }
        return {
          pack: { pack_id: 'ppk-tb-tb_up1', version: 1, pack: { core_revision: 3, title: prod.title } },
          draft: { shop_id: 'tb_shop_1', draft: { title: prod.title } },
          uploads: [],
          sync_status: tbSyncOk,
        };
      },
      loadMappings: async () => [],
    });
    await new Promise((r) => setTimeout(r, 25));

    // 1. 三平台子标签徽标：PDD 展示简洁「待更新」标签，TB 展示「已上传(2)」，JD 展示「未生成」
    const subtabs = root.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-subtab'));
    assert.equal(subtabs.length, 3);
    assert.match(subtabs[0].textContent, /拼多多/);
    assert.match(subtabs[0].textContent, /待更新/);
    assert.match(subtabs[1].textContent, /淘宝/);
    assert.match(subtabs[1].textContent, /已上传\(2\)/);
    assert.match(subtabs[2].textContent, /京东/);
    assert.match(subtabs[2].textContent, /未生成/);

    // 2. 不渲染大面积黄色提醒横幅，变动通过紧凑「待更新」标签展示
    assert.equal(root.findAll((n) => String(n.className || '').includes('packs-upload-alert')).length, 0);

    // 2b. 详情图分区标题也应高亮并展示「待更新」（悬停 title 保留明细）
    const detailSection = root.findAll((n) => n.dataset?.section === 'detail_images')[0];
    assert.ok(detailSection, '应渲染详情图分区');
    assert.ok(String(detailSection.className || '').includes('has-update-alert'));
    assert.match(detailSection.textContent, /待更新/);

    // 3. 平台上传记录表默认展示最近 5 条，点击「展开全部 (6)」显示全部 6 条
    const historyCard = root.findAll((n) => n.dataset?.card === 'upload_history')[0];
    assert.ok(historyCard, '应渲染平台上传记录卡片');
    assert.match(historyCard.textContent, /平台上传记录 \(6\)/);
    assert.match(historyCard.textContent, /待更新/);
    const initialRows = historyCard.findAll((n) => n.tagName === 'TBODY')[0].findAll((n) => n.tagName === 'TR');
    assert.equal(initialRows.length, 5);

    const expandBtn = historyCard.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('展开全部'))[0];
    assert.ok(expandBtn, '超过 5 条记录时应展示展开全部按钮');
    expandBtn.click();
    const expandedRows = root
      .findAll((n) => n.dataset?.card === 'upload_history')[0]
      .findAll((n) => n.tagName === 'TBODY')[0]
      .findAll((n) => n.tagName === 'TR');
    assert.equal(expandedRows.length, 6);

    // 4. 切换至已同步的 TB 子页后，onSyncStatusLoaded 回调正常通知上层刷新顶栏徽标
    const tbTab = root.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-subtab'))[1];
    tbTab.click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(root.findAll((n) => String(n.className || '').includes('packs-upload-alert')).length, 0);
    assert.ok(syncLoadedCalls.some((c) => c.plat === 'pdd' && c.needs_update === true));
    assert.ok(syncLoadedCalls.some((c) => c.plat === 'tb' && c.needs_update === false));

    // 5. 仅发布页落后时，无大面积横幅，但操作栏与子标签展示「待更新」且不暴露 rN
    const publishOnlyStaleRoot = renderPlatformPacks({
      product: {
        ...prod,
        platform_sync: {
          ...prod.platform_sync,
          pdd: {
            platform: 'pdd',
            upload_count: 2,
            has_uploaded: true,
            needs_update: true,
            material_stale: false,
            publish_stale: true,
            current_core_revision: 3,
            last_upload: { ...sampleUploads[1], upload_type: 'material_upload', upload_type_label: '素材空间上传', core_revision: 3 },
            last_material_upload: { ...sampleUploads[1], upload_type: 'material_upload', upload_type_label: '素材空间上传', core_revision: 3 },
            last_publish_upload: { ...sampleUploads[0], upload_type: 'publish_fill', upload_type_label: '发布页填充', core_revision: 1 },
            changes: [{ code: 'core_title', scope: 'core', category: 'info', stage: 'publish', label: '商品标题已修改' }],
          },
        },
      },
      initialPlatform: 'pdd',
      initialMode: 'view',
      loadLatestPack: async () => null,
      loadMappings: async () => [],
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(publishOnlyStaleRoot.findAll((n) => String(n.className || '').includes('packs-upload-alert')).length, 0);
    assert.match(publishOnlyStaleRoot.textContent, /待更新/);
    assert.equal(/基线 r\d+/.test(publishOnlyStaleRoot.textContent), false, '不应暴露内部基线修订号');

    // 6. pack_stale 场景：子标签与详情区块展示简洁「待更新」，无大面积横幅
    const packStaleRoot = renderPlatformPacks({
      product: {
        ...prod,
        revision: 4,
        packs: { pdd: { pack_id: 'ppk-pdd-tb_up1', core_revision: 3 }, tb: null, jd: null },
        platform_uploads: { pdd: [], tb: [], jd: [] },
        platform_sync: {
          pdd: {
            platform: 'pdd',
            upload_count: 0,
            has_uploaded: false,
            needs_update: false,
            pack_stale: true,
            material_stale: false,
            publish_stale: false,
            badge_text: '待更新',
            summary_text: '原始资料有更新：详情图更新（新增 2）',
            changes: [],
            pack_changes: [
              { code: 'media_detail', scope: 'core', category: 'media', short_label: '详情更新', label: '详情图更新（新增 2）' },
            ],
          },
          tb: jdSyncNone,
          jd: jdSyncNone,
        },
      },
      initialPlatform: 'pdd',
      initialMode: 'view',
      loadLatestPack: async () => null,
      loadMappings: async () => [],
    });
    await new Promise((r) => setTimeout(r, 20));
    const pddSubtab = packStaleRoot.findAll((n) => n.tagName === 'BUTTON' && String(n.className || '').includes('packs-subtab'))[0];
    assert.match(pddSubtab.textContent, /待更新/);
    assert.equal(packStaleRoot.findAll((n) => String(n.className || '').includes('packs-upload-alert')).length, 0);
  } finally {
    shim.restore();
  }
});

test('platform_packs: Taobao dual-space buttons, badges, video_folder_name input, and 0-video disabled state', async () => {
  const shim = installDomShim();
  try {
    const imgSha = '1'.repeat(64);
    const vidSha = '2'.repeat(64);
    const openedUrls = [];
    const mappingQueries = [];
    let savedDraft = null;

    const rootWithVideo = renderPlatformPacks({
      product: {
        core_id: 'tb_dual_1',
        title: '骑行车前包',
        model_code: 'BCT0208',
        revision: 2,
        skus: [{ sku_id: 's1', spec: '黑色', merchant_code: 'BCT0208-BK', stock: 50, enabled: true }],
        assets: [
          { asset_id: 'a1', role: 'main', sha256: imgSha, filename: 'm1.png', disposition: 'use', mime_type: 'image/png' },
          { asset_id: 'a2', role: 'video', sha256: vidSha, filename: 'v1.mp4', disposition: 'use', mime_type: 'video/mp4' },
        ],
      },
      initialPlatform: 'tb',
      initialMode: 'view',
      loadLatestPack: async () => ({
        pack: {
          pack_id: 'pk_tb_1',
          version: 1,
          shop_id: 'tb-shop-1',
          pack: {
            core_revision: 2,
            title: '骑行车前包',
            folder_name: '犀牛漫步 > BCT0208',
            video_folder_name: '骑行包视频',
            skus: [{ sku_id: 's1', spec: '黑色', merchant_code: 'BCT0208-BK', price: '129.00', stock: 50 }],
            media: {
              main: [{ sha256: imgSha, role: 'main', filename: 'm1.png', mime_type: 'image/png' }],
              sku: [],
              detail: [],
              video: [{ sha256: vidSha, role: 'video', filename: 'v1.mp4', mime_type: 'video/mp4' }],
              supplement: [],
            },
          },
        },
        draft: { shop_id: 'tb-shop-1', draft: { folder_name: '犀牛漫步 > BCT0208', video_folder_name: '骑行包视频' } },
        uploads: [],
        sync_status: {
          has_uploaded: true,
          upload_count: 2,
          needs_update: true,
          pack_stale: false,
          material_stale: true,
          publish_stale: false,
          badge_text: '视频更新，待同步',
          summary_text: '上传后有更新：商品视频更新（新增 1）',
          changes: [{ code: 'media_video', scope: 'core', category: 'media', short_label: '视频更新', label: '商品视频更新（新增 1）' }],
          spaces: {
            image: { status: 'synced', stale: false, partial: false },
            video: { status: 'stale', stale: true, partial: false },
          },
        },
      }),
      loadMappings: async (q) => {
        mappingQueries.push(q);
        return [{ local_sha256: imgSha, role: 'main', folder_name: '犀牛漫步 > BCT0208', media_scope: 'image', remote_id: 'p1' }];
      },
      onOpenExternalUrl: (u) => openedUrls.push(u),
    });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(mappingQueries[0]?.folder_name, '犀牛漫步 > BCT0208');
    assert.equal(mappingQueries[0]?.video_folder_name, '骑行包视频');

    const imgBadge = rootWithVideo.findAll((n) => n.dataset?.spaceBadge === 'image')[0];
    const vidBadge = rootWithVideo.findAll((n) => n.dataset?.spaceBadge === 'video')[0];
    assert.equal(imgBadge?.textContent, '图片 1/1 ✓');
    assert.equal(vidBadge?.textContent, '视频 0/1 待传');
    assert.ok(rootWithVideo.textContent.includes('图: 犀牛漫步 > BCT0208'));
    assert.ok(rootWithVideo.textContent.includes('视: 骑行包视频'));
    assert.equal(rootWithVideo.findAll((n) => String(n.className || '').includes('packs-upload-alert')).length, 0, '不应渲染顶部大面积提醒横幅');
    assert.ok(rootWithVideo.textContent.includes('待更新'), '操作栏与子标签应展示简洁待更新标签');

    const imgBtn = rootWithVideo.findAll((n) => n.dataset?.action === 'upload_images')[0];
    const vidBtn = rootWithVideo.findAll((n) => n.dataset?.action === 'upload_videos')[0];
    assert.ok(imgBtn && !imgBtn.disabled);
    assert.ok(vidBtn && !vidBtn.disabled);
    imgBtn.click();
    vidBtn.click();
    assert.equal(openedUrls[0], 'https://sucai.wangpu.taobao.com/?coreId=tb_dual_1');
    assert.equal(openedUrls[1], 'https://qn.taobao.com/home.htm/sucai-video/home?coreId=tb_dual_1');

    // 编辑态：提供独立 video_folder_name 输入框且无「切换 v2 目录」按钮
    const editRoot = renderPlatformPacks({
      product: {
        core_id: 'tb_dual_edit',
        title: '骑行车前包',
        model_code: 'BCT0208',
        revision: 1,
        skus: [],
        assets: [{ asset_id: 'a1', role: 'main', sha256: imgSha, filename: 'm1.png', disposition: 'use', mime_type: 'image/png' }],
      },
      initialPlatform: 'tb',
      initialMode: 'edit',
      loadLatestPack: async () => ({
        pack: null,
        draft: { shop_id: 'tb-shop-1', draft: { folder_name: '犀牛漫步 > BCT0208', video_folder_name: '' } },
      }),
      loadMappings: async () => [],
      onSaveDraft: async (cid, plat, patch) => {
        savedDraft = { cid, plat, patch };
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(editRoot.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '切换 v2 目录').length, 0);
    const vInput = editRoot.findAll((n) => n.dataset?.field === 'video_folder_name')[0];
    assert.ok(vInput);
    vInput.value = '品牌 > 新视频夹';
    vInput.dispatchEvent({ type: 'input', target: vInput });
    vInput.dispatchEvent({ type: 'blur', target: vInput });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(savedDraft?.patch?.video_folder_name, '新视频夹');

    // 无视频商品：浏览态显示「无视频」且「上传视频」按钮置灰禁用
    const noVideoRoot = renderPlatformPacks({
      product: {
        core_id: 'tb_no_vid',
        title: '纯图车包',
        model_code: 'BCT0209',
        revision: 1,
        skus: [],
        assets: [{ asset_id: 'a1', role: 'main', sha256: imgSha, filename: 'm1.png', disposition: 'use', mime_type: 'image/png' }],
      },
      initialPlatform: 'tb',
      initialMode: 'view',
      loadLatestPack: async () => ({ pack: null, draft: { shop_id: 'tb-shop-1', draft: {} } }),
      loadMappings: async () => [],
    });
    await new Promise((r) => setTimeout(r, 20));
    const disabledVidBtn = noVideoRoot.findAll((n) => n.dataset?.action === 'upload_videos')[0];
    assert.equal(Boolean(disabledVidBtn?.disabled), true);
    assert.equal(noVideoRoot.findAll((n) => n.dataset?.spaceBadge === 'video')[0]?.textContent, '无视频');

    // 仅视频/图片部分未传完时：不展示冗余大横幅，保留下方操作栏紧凑视频进度提醒
    const partialVideoRoot = renderPlatformPacks({
      product: {
        core_id: 'tb_partial_vid',
        title: '骑行车前包',
        model_code: 'BYM0101',
        revision: 2,
        skus: [],
        assets: [
          { asset_id: 'a1', role: 'video', sha256: vidSha, filename: 'v1.mp4', disposition: 'use', mime_type: 'video/mp4' },
          { asset_id: 'a2', role: 'video', sha256: '3'.repeat(64), filename: 'v2.mp4', disposition: 'use', mime_type: 'video/mp4' },
        ],
      },
      initialPlatform: 'tb',
      initialMode: 'view',
      loadLatestPack: async () => ({
        pack: {
          pack_id: 'pk_tb_partial',
          version: 1,
          shop_id: 'tb-shop-1',
          pack: {
            core_revision: 2,
            title: '骑行车前包',
            folder_name: 'BYM0101_tb_partial_vid',
            video_folder_name: 'BYM0101',
            skus: [],
            media: {
              main: [],
              sku: [],
              detail: [],
              video: [
                { sha256: vidSha, role: 'video', filename: 'v1.mp4', mime_type: 'video/mp4' },
                { sha256: '3'.repeat(64), role: 'video', filename: 'v2.mp4', mime_type: 'video/mp4' },
              ],
              supplement: [],
            },
          },
        },
        draft: { shop_id: 'tb-shop-1', draft: { folder_name: 'BYM0101_tb_partial_vid', video_folder_name: 'BYM0101' } },
        uploads: [],
        sync_status: {
          has_uploaded: true,
          upload_count: 1,
          needs_update: true,
          pack_stale: false,
          material_stale: true,
          publish_stale: false,
          badge_text: '视频未传完，待同步',
          summary_text: '上次视频未全部传完，请补传剩余',
          changes: [{ code: 'material_video_partial', scope: 'pack', category: 'media', short_label: '视频未传完', label: '上次视频未全部传完，请补传剩余' }],
          spaces: {
            image: { status: 'not_uploaded', stale: false, partial: false },
            video: { status: 'partial', stale: true, partial: true },
          },
        },
      }),
      loadMappings: async () => [
        { local_sha256: vidSha, role: 'video', folder_name: 'BYM0101', media_scope: 'video', remote_id: 'v1' },
      ],
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      partialVideoRoot.findAll((n) => String(n.className || '').includes('packs-upload-alert')).length,
      0,
      '淘宝仅部分视频未传完时不应展示顶部大横幅',
    );
    assert.equal(
      partialVideoRoot.findAll((n) => n.dataset?.spaceBadge === 'video')[0]?.textContent,
      '视频 1/2 待传',
    );
  } finally {
    shim.restore();
  }
});

test('platform_packs supports manually dismissing 待更新 badge via onAckPlatformSync', async () => {
  const shim = installDomShim();
  try {
    let ackedPlat = null;
    let syncedCallbackState = null;
    const product = {
      core_id: 'pdd_ack_demo',
      title: '犀牛折叠车装车袋',
      model_code: 'RK20',
      revision: 3,
      skus: [{ sku_id: 's1', spec: '黑色', merchant_code: 'RK20-B', stock: 100, enabled: true }],
      assets: [],
      platform_sync: {
        pdd: {
          has_uploaded: true,
          upload_count: 2,
          needs_update: true,
          pack_stale: false,
          material_stale: false,
          publish_stale: true,
          badge_text: '待更新',
          summary_text: '上传后有更新：标题更新',
          changes: [{ code: 'core_title', short_label: '标题更新', label: '商品标题已变更' }],
        },
      },
    };
    const root = renderPlatformPacks({
      product,
      initialPlatform: 'pdd',
      initialMode: 'view',
      loadLatestPack: async () => ({
        pack: {
          pack_id: 'pk_pdd_ack',
          version: 1,
          ready: true,
          shop_id: 'pdd-shop-1',
          pack: {
            core_revision: 3,
            title: '犀牛折叠车装车袋',
            folder_name: 'RK20',
            skus: [],
            media: { main: [], sku: [], detail: [], video: [], supplement: [] },
          },
        },
        draft: { shop_id: 'pdd-shop-1', draft: { folder_name: 'RK20' } },
        uploads: [],
        sync_status: product.platform_sync.pdd,
      }),
      loadMappings: async () => [],
      onSyncStatusLoaded: (plat, syncSt) => {
        syncedCallbackState = { plat, syncSt };
      },
      onAckPlatformSync: async (plat) => {
        ackedPlat = plat;
        return {
          acked_at: '2026-12-11T15:30:00+00:00',
          sync_status: {
            has_uploaded: true,
            upload_count: 2,
            needs_update: false,
            pack_stale: false,
            material_stale: false,
            publish_stale: false,
            manual_ack_at: '2026-12-11T15:30:00+00:00',
            badge_text: '',
            summary_text: '已同步（共 2 次上传）',
            changes: [],
          },
        };
      },
    });
    await new Promise((r) => setTimeout(r, 20));

    const dismissBtn = root.findAll((n) => n.dataset?.action === 'dismiss_sync_alert')[0];
    assert.ok(dismissBtn, '操作栏待更新徽标内应渲染手动移除按钮');
    assert.ok(
      root.findAll((n) => n.dataset?.action === 'dismiss_sync_alert_history').length === 1,
      '平台上传记录卡片标题旁应同时提供移除待更新按钮',
    );
    assert.ok(
      root.findAll((n) => String(n.className || '').includes('tag-sync-alert')).length >= 1,
      '移除前应展示待更新标识',
    );

    dismissBtn.dispatchEvent({ type: 'click', target: dismissBtn, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(ackedPlat, 'pdd');
    assert.equal(syncedCallbackState?.plat, 'pdd');
    assert.equal(syncedCallbackState?.syncSt?.needs_update, false);
    assert.equal(
      root.findAll((n) => String(n.className || '').includes('tag-sync-alert')).length,
      0,
      '手动移除后操作栏与上传记录区的待更新标识应全部消失',
    );
    assert.equal(
      root.findAll((n) => String(n.className || '').includes('packs-subtab-badge is-warn')).length,
      0,
      '平台子分栏的待更新角标应同步移除',
    );
    const syncedTags = root.findAll((n) => String(n.textContent || '').includes('已上传 2 次'));
    assert.ok(syncedTags.length >= 1, '移除待更新后应保留真实上传次数，不伪造新上传');
  } finally {
    shim.restore();
  }
});
