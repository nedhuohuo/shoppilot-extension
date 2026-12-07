import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RiskGate, RiskBreakerError, RISK_TIER } from '../shared/risk_gate.js';
import { detectDomRisk, detectHttpRisk, startRiskSentinel } from '../content/risk_sentinel.js';
import { LISTING_STATE, normalizePack, indexMappingsBySha, safeClick } from '../content/publish/adapters/base_adapter.js';
import { createPddAdapter } from '../content/publish/adapters/pdd_adapter.js';
import { createTbAdapter } from '../content/publish/adapters/tb_adapter.js';
import { runSucaiPicPicker, runSucaiVideoPicker } from '../content/publish/tb_picker_engine.js';
import { createJdAdapter } from '../content/publish/adapters/jd_adapter.js';
import { el } from '../shared/dom_primitives.js';
import { createShadowBar } from '../content/shadow_bar.js';
import {
  READINESS_STATUS,
  hasCompiledPackResponse,
  computeMaterialReadiness,
  resolvePublishReadiness,
  getPublishActionStates,
  buildReadinessBadgeSpec,
  getTopBadgeSpec,
  renderReadinessPill,
} from '../content/publish/publish_readiness.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');

// -------------------- 轻量纯 Node DOM 仿真工具 --------------------
if (typeof globalThis.Event === 'undefined') {
  globalThis.Event = class Event {
    constructor(type, opts = {}) {
      this.type = type;
      this.bubbles = Boolean(opts.bubbles);
    }
  };
}
if (typeof globalThis.InputEvent === 'undefined') {
  globalThis.InputEvent = class InputEvent extends globalThis.Event {};
}
if (typeof globalThis.File === 'undefined') {
  globalThis.File = class File {
    constructor(parts, name, opts = {}) {
      this.parts = parts;
      this.name = name;
      this.type = opts.type || '';
    }
  };
}
if (typeof globalThis.DataTransfer === 'undefined') {
  globalThis.DataTransfer = class DataTransfer {
    constructor() {
      const list = [];
      this.files = list;
      this.items = {
        add(file) {
          list.push(file);
        },
      };
    }
  };
}

class FakeElement {
  constructor(tag, attrs = {}, children = []) {
    this.tagName = String(tag).toUpperCase();
    this.attributes = new Map();
    this.className = '';
    this.id = '';
    this.value = '';
    this.style = {};
    this.hidden = false;
    this.files = [];
    this.children = [];
    this.parentElement = null;
    this._text = '';
    this._onClick = null;
    this.clickCount = 0;
    this.events = [];

    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'className' || k === 'class') {
        this.className = String(v);
      } else if (k === 'id') {
        this.id = String(v);
        this.attributes.set('id', this.id);
      } else if (k === 'value') {
        this.value = String(v);
      } else if (k === 'text') {
        this._text = String(v);
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(this.style, v);
      } else if (k === 'hidden') {
        this.hidden = Boolean(v);
      } else if (k === 'onClick') {
        this._onClick = v;
      } else {
        this.attributes.set(k, String(v));
      }
    }

    for (const child of children) {
      this.append(child);
    }
  }

  append(child) {
    if (child instanceof FakeElement) {
      child.parentElement = this;
      this.children.push(child);
    } else if (child !== null && child !== undefined) {
      this._text += String(child);
    }
    return child;
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return [this._text, ...this.children.map((c) => c.textContent)].filter(Boolean).join('');
  }

  set textContent(val) {
    this._text = String(val ?? '');
    this.children = [];
  }

  getAttribute(name) {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this.className || null;
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  setAttribute(name, val) {
    if (name === 'id') this.id = String(val);
    if (name === 'class') this.className = String(val);
    this.attributes.set(name, String(val));
  }

  focus() {}
  blur() {}
  select() {}

  click() {
    this.clickCount += 1;
    if (typeof this._onClick === 'function') {
      this._onClick(this);
    }
  }

  dispatchEvent(ev) {
    this.events.push(ev.type);
    return true;
  }

  _matchesSimple(sel) {
    const s = sel.trim();
    if (!s) return false;
    // 拆分 tag / #id / .class / [attr...] / :last-child
    let rest = s.replace(/:last-child$/, '');
    const attrMatches = [...rest.matchAll(/\[([^\]=*~^$|]+)(?:([*^$]?=)["']?([^"'\]]*)["']?)?\]/g)];
    rest = rest.replace(/\[[^\]]+\]/g, '');

    const idMatches = [...rest.matchAll(/#([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
    rest = rest.replace(/#[A-Za-z0-9_-]+/g, '');

    const classMatches = [...rest.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
    rest = rest.replace(/\.[A-Za-z0-9_-]+/g, '');

    const tag = rest.trim().toUpperCase();
    if (tag && tag !== '*' && this.tagName !== tag) return false;
    for (const id of idMatches) {
      if (this.id !== id) return false;
    }
    const classes = this.className.split(/\s+/).filter(Boolean);
    for (const cls of classMatches) {
      if (!classes.includes(cls)) return false;
    }
    for (const [, attrName, op, expected] of attrMatches) {
      const actual = this.getAttribute(attrName);
      if (!op) {
        if (actual === null) return false;
      } else if (op === '=') {
        if (actual !== expected) return false;
      } else if (op === '*=') {
        if (actual === null || !actual.includes(expected)) return false;
      } else if (op === '^=') {
        if (actual === null || !actual.startsWith(expected)) return false;
      } else if (op === '$=') {
        if (actual === null || !actual.endsWith(expected)) return false;
      }
    }
    return true;
  }

  _matchesComplex(selector) {
    const parts = selector.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return false;
    if (!this._matchesSimple(parts[parts.length - 1])) return false;
    let cur = this.parentElement;
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      let foundAncestor = false;
      while (cur) {
        if (cur._matchesSimple(parts[i])) {
          foundAncestor = true;
          cur = cur.parentElement;
          break;
        }
        cur = cur.parentElement;
      }
      if (!foundAncestor) return false;
    }
    return true;
  }

  _walk(out) {
    for (const child of this.children) {
      out.push(child);
      child._walk(out);
    }
  }

  querySelectorAll(selector) {
    const groups = String(selector).split(',').map((s) => s.trim()).filter(Boolean);
    const all = [];
    this._walk(all);
    return all.filter((node) => groups.some((g) => node._matchesComplex(g)));
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

class FakeDocument {
  constructor(url = 'https://example.invalid/', children = []) {
    this.location = { href: url };
    this.body = new FakeElement('body', {}, children);
    this.documentElement = this.body;
    this.defaultView = null;
  }

  querySelector(sel) {
    return this.body.querySelector(sel);
  }

  querySelectorAll(sel) {
    return this.body.querySelectorAll(sel);
  }
}

function h(tag, attrs = {}, children = []) {
  return new FakeElement(tag, attrs, children);
}

function createFakeGate({ startTime = 1_000_000, randomValues = [0.5] } = {}) {
  let now = startTime;
  let rIdx = 0;
  const sleeps = [];
  const gate = new RiskGate({
    nowFn: () => now,
    sleepFn: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    randomFn: () => {
      const v = randomValues[rIdx % randomValues.length];
      rIdx += 1;
      return v;
    },
  });
  return {
    gate,
    getNow: () => now,
    advance: (ms) => { now += ms; },
    sleeps,
  };
}

// ==================== 1. RiskGate 单元测试 ====================
describe('RiskGate 串行控制与被动风控熔断状态机', () => {
  it('runLocalDom 零限流等待且快速执行', async () => {
    const { gate, sleeps } = createFakeGate({ randomValues: [0] });
    for (let i = 0; i < 5; i += 1) {
      await gate.runApiTrigger('pdd:shop1', () => i);
    }
    const res = await gate.runLocalDom((ctx) => {
      assert.equal(ctx.tier, RISK_TIER.LOCAL_DOM);
      return 'fast-ok';
    }, 'pdd:shop1');
    assert.equal(res, 'fast-ok');
    assert.equal(sleeps.length, 0, '半自动模式下不得产生任何限流 sleep');
  });

  it('runApiTrigger 已移除主动限流（零抖动等待、无 10s/30s 窗口阻塞）', async () => {
    const { gate, sleeps, getNow } = createFakeGate({ startTime: 1000, randomValues: [0, 0.5, 1] });
    const triggerTimes = [];

    for (let i = 0; i < 12; i += 1) {
      await gate.runApiTrigger('pdd:shop1', ({ triggeredAt }) => {
        triggerTimes.push(triggeredAt);
      });
    }

    assert.deepEqual(sleeps, []);
    assert.equal(getNow(), 1000);
    assert.equal(triggerTimes.length, 12);
    assert.ok(triggerTimes.every((t) => t === 1000));

    const metrics = gate.getMetrics('pdd:shop1');
    assert.equal(metrics.cooldownMs, 0);
    assert.equal(metrics.last10sCount, 12);
    assert.equal(metrics.last30sCount, 12);
    assert.equal(metrics.broken, false);
  });

  it('同店铺严格串行排队，跨店铺互不干扰', async () => {
    let now = 0;
    const gate = new RiskGate({
      nowFn: () => now,
      sleepFn: async (ms) => {
        now += ms;
        await Promise.resolve();
      },
      randomFn: () => 0,
    });

    const events = [];
    const p1 = gate.runApiTrigger('pdd:shopA', async () => {
      events.push('A1-start');
      await Promise.resolve();
      events.push('A1-end');
      return 'A1';
    });
    const p2 = gate.runApiTrigger('pdd:shopA', async () => {
      events.push('A2-start');
      events.push('A2-end');
      return 'A2';
    });
    const pB = gate.runApiTrigger('pdd:shopB', async () => 'B1');

    const results = await Promise.all([p1, p2, pB]);
    assert.deepEqual(results, ['A1', 'A2', 'B1']);
    assert.deepEqual(events, ['A1-start', 'A1-end', 'A2-start', 'A2-end']);
    assert.equal(gate.getMetrics('pdd:shopA').last10sCount, 2);
    assert.equal(gate.getMetrics('pdd:shopB').last10sCount, 1);
  });

  it('tripBreaker 立即阻断排队任务与后续调用，且永不自动恢复，仅人工重置解除', async () => {
    let now = 0;
    const gate = new RiskGate({
      nowFn: () => now,
      sleepFn: async () => {},
      randomFn: () => 0.5,
    });

    let releaseFirst = null;
    const firstGate = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    let ranSecond = false;

    const pending1 = gate.runApiTrigger('pdd:shop1', async () => {
      await firstGate;
      return 'first-done';
    });
    const pending2 = gate.runApiTrigger('pdd:shop1', () => {
      ranSecond = true;
      return 'should-not-run-2';
    });

    await Promise.resolve();
    gate.tripBreaker('pdd:shop1', '命中滑块验证码');
    releaseFirst();

    assert.equal(await pending1, 'first-done');
    await assert.rejects(pending2, (err) => err instanceof RiskBreakerError && err.code === 'RISK_BREAKER_OPEN');
    assert.equal(ranSecond, false);

    // 即使时钟推进 1 小时，熔断绝不自动恢复
    now += 3_600_000;
    assert.equal(gate.getMetrics('pdd:shop1').broken, true);
    assert.equal(gate.getMetrics('pdd:shop1').breakReason, '命中滑块验证码');
    await assert.rejects(gate.runLocalDom(() => 'x', 'pdd:shop1'), RiskBreakerError);
    await assert.rejects(gate.runLocalDom(() => 'x'), RiskBreakerError);
    await assert.rejects(gate.runApiTrigger('pdd:shop1', () => 'y'), RiskBreakerError);

    // 仅人工显式重置后才恢复
    gate.resetBreakerManual('pdd:shop1');
    assert.equal(gate.getMetrics('pdd:shop1').broken, false);
    const localOk = await gate.runLocalDom(() => 'recovered', 'pdd:shop1');
    assert.equal(localOk, 'recovered');
  });
});

// ==================== 2. risk_sentinel.js 单元测试 ====================
describe('Passive Risk Sentinel DOM 与 HTTP 风控识别', () => {
  it('detectDomRisk 精准识别三平台滑块/弹窗/惩罚页与登录失效，并忽略隐藏节点', () => {
    const cleanDoc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', [
      h('div', { id: 'nc_1_wrapper', style: { display: 'none' } }),
      h('div', { className: 'normal-form' }),
    ]);
    assert.equal(detectDomRisk(cleanDoc, cleanDoc.location.href).hit, false);

    const sliderDoc = new FakeDocument('https://item.upload.taobao.com/sell/v2/publish.htm', [
      h('div', { id: 'nc_1_wrapper' }),
    ]);
    assert.equal(detectDomRisk(sliderDoc, sliderDoc.location.href).hit, true);

    const baxiaDoc = new FakeDocument('https://sucai.wangpu.taobao.com/', [
      h('div', { id: 'baxia-dialog-content' }),
    ]);
    assert.equal(detectDomRisk(baxiaDoc, baxiaDoc.location.href).hit, true);

    const pddVerifyDoc = new FakeDocument('https://mms.pinduoduo.com/material/upload', [
      h('div', { className: 'pdd-verify-modal-root' }),
    ]);
    assert.equal(detectDomRisk(pddVerifyDoc, pddVerifyDoc.location.href).hit, true);

    const jdCaptchaDoc = new FakeDocument('https://wares-jdm.jd.com/popPublish', [
      h('div', { id: 'JDJRV-wrap-loginsubmit' }),
    ]);
    assert.equal(detectDomRisk(jdCaptchaDoc, jdCaptchaDoc.location.href).hit, true);

    const punishUrlHit = detectDomRisk(null, 'https://sec.taobao.com/punish?x5secdata=abc');
    assert.equal(punishUrlHit.hit, true);

    const loginExpiredHit = detectDomRisk(null, 'https://login.taobao.com/member/login.jhtml');
    assert.equal(loginExpiredHit.hit, true);
  });

  it('detectHttpRisk 精准识别 429/403/x5sec/RGV587/FAIL_SYS_USER_VALIDATE/punish/tmd/login', () => {
    assert.equal(detectHttpRisk(200, 'https://mms.pinduoduo.com/api/ok', '{"ok":true}').hit, false);
    assert.equal(detectHttpRisk(429, 'https://mms.pinduoduo.com/api/upload', '').code, 'HTTP_429_RATE_LIMIT');
    assert.equal(detectHttpRisk(403, 'https://wares-jdm.jd.com/api', '').code, 'HTTP_403_FORBIDDEN');
    assert.equal(detectHttpRisk(200, 'https://h5api.m.taobao.com/h5', '{"ret":["RGV587_ERROR::SM"]}').code, 'HTTP_RGV587');
    assert.equal(detectHttpRisk(200, 'https://h5api.m.taobao.com/h5', 'FAIL_SYS_USER_VALIDATE').code, 'HTTP_USER_VALIDATE');
    assert.equal(detectHttpRisk(200, 'https://item.taobao.com/_____tmd_____/punish', '').hit, true);
    assert.equal(detectHttpRisk(200, 'https://example.com', 'window.x5sec = 1').code, 'HTTP_X5SEC');
    assert.equal(detectHttpRisk(302, 'https://login.taobao.com/jump', '').hit, true);
  });

  it('startRiskSentinel 命中即刻上报且不刷新不重试，支持人工 reset', () => {
    const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', []);
    let reloadCalled = false;
    const fakeWin = {
      location: {
        href: doc.location.href,
        reload() {
          reloadCalled = true;
        },
      },
      addEventListener() {},
      removeEventListener() {},
    };
    const hits = [];
    const sentinel = startRiskSentinel({
      doc,
      win: fakeWin,
      pollUrlIntervalMs: 0,
      onRiskHit: (hit) => hits.push(hit),
    });

    assert.equal(hits.length, 0);
    // 模拟风控弹窗插入并触发检查
    doc.body.append(h('div', { id: 'J_Punish' }));
    sentinel.checkNow();
    // 重复检查应去重，不会重复风暴上报
    sentinel.checkNow();

    assert.equal(hits.length, 1);
    assert.equal(hits[0].code, 'DOM_PUNISH');
    assert.equal(reloadCalled, false, '哨兵严禁刷新页面');

    sentinel.reset();
    sentinel.reportHttpResponse(429, 'https://mms.pinduoduo.com/api', '');
    assert.equal(hits.length, 2);
    sentinel.stop();
  });
});

// ==================== 3. 安全红线：safeClick 严禁点击发布/保存/上架 ====================
describe('BaseAdapter 安全红线：禁止自动点击任何保存/提交/发布/上架按钮', () => {
  it('safeClick 对所有高风险按钮抛出 SAFETY_BLOCK 且不触发 click()', () => {
    const forbiddenLabels = [
      '立即发布',
      '立即上架',
      '提交并上架',
      '提交宝贝信息',
      '保存草稿',
      '放入仓库',
      '提交暂不上架',
      '自动上架',
    ];
    for (const label of forbiddenLabels) {
      const btn = h('button', { text: label });
      assert.throws(() => safeClick(btn), /SAFETY_BLOCK/);
      assert.equal(btn.clickCount, 0);
    }
  });
});

// ==================== 4. 拼多多适配器（Priority 1）测试 ====================
describe('PddAdapter (Priority 1) — 只读锁、文件夹门禁、L1/L2填充、Diff 与回执', () => {
  const samplePack = {
    core_id: 'core_m12',
    version: 3,
    folder_name: 'RH-M12_core_m12',
    title: '示例品牌 RH-M12 静音桌面风扇',
    brand: '示例品牌',
    model_code: 'RH-M12',
    skus: [
      { sku_name: '象牙白', group_price: '69.9', single_price: '79.9', stock: '120', merchant_code: 'RH-M12-WHT' },
      { sku_name: '曜石黑', group_price: '72.9', single_price: '82.9', stock: '80', merchant_code: 'RH-M12-BLK' },
    ],
    main_images: [
      { sha256: 'a'.repeat(64), filename: 'main_01.jpg', role: 'main' },
      { sha256: 'b'.repeat(64), filename: 'main_02.jpg', role: 'main' },
    ],
    detail_images: [{ sha256: 'c'.repeat(64), filename: 'detail_01.jpg', role: 'detail' }],
    videos: [{ sha256: 'd'.repeat(64), filename: 'video_01.mp4', role: 'video' }],
  };

  it('拼多多默认定价：单买价留空按拼单价+1，参考价按最高单买价+1，手填值保留', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();
    const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', [
      h('div', {}, [
        h('span', { text: '商品参考价' }),
        h('input', { placeholder: '应高于商品最大单买价' }),
      ]),
      h('tr', { 'data-testid': 'sku-row' }, [
        h('input', { 'data-field': 'group_price' }),
        h('input', { 'data-field': 'single_price' }),
        h('input', { 'data-field': 'stock' }),
        h('input', { 'data-field': 'merchant_code' }),
      ]),
      h('tr', { 'data-testid': 'sku-row' }, [
        h('input', { 'data-field': 'group_price' }),
        h('input', { 'data-field': 'single_price' }),
        h('input', { 'data-field': 'stock' }),
        h('input', { 'data-field': 'merchant_code' }),
      ]),
    ]);
    const pack = {
      platform: 'pdd',
      skus: [
        { sku_name: '落叶黄', group_price: '140.42', stock: '20', merchant_code: 'BCT0201KH' },
        { sku_name: '慵懒黑', group_price: '150.00', single_price: '160.00', stock: '12', merchant_code: 'BCT0201BK' },
      ],
    };
    const res = await adapter.fillSkus(doc, pack, gate, 'pdd:s1');
    assert.equal(res.ok, true);
    const rows = doc.querySelectorAll('[data-testid="sku-row"]');
    assert.equal(rows[0].querySelector('[data-field="single_price"]').value, '141.42');
    assert.equal(rows[1].querySelector('[data-field="single_price"]').value, '160.00');
    assert.equal(doc.querySelector('input[placeholder="应高于商品最大单买价"]').value, '161.00');
    assert.equal(res.referencePrice.value, '161.00');

    const kept = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', [
      h('div', {}, [
        h('span', { text: '商品参考价' }),
        h('input', { placeholder: '应高于商品最大单买价' }),
      ]),
      h('tr', { 'data-testid': 'sku-row' }, [
        h('input', { 'data-field': 'group_price' }),
        h('input', { 'data-field': 'single_price' }),
        h('input', { 'data-field': 'stock' }),
        h('input', { 'data-field': 'merchant_code' }),
      ]),
    ]);
    const keptRes = await adapter.fillSkus(
      kept,
      { platform: 'pdd', reference_price: '199', skus: [{ sku_name: '默认', group_price: '159.00', stock: '1', merchant_code: 'RUN-2026-W' }] },
      gate,
      'pdd:s1',
    );
    assert.equal(keptRes.ok, true);
    assert.equal(kept.querySelector('[data-field="single_price"]').value, '160.00');
    assert.equal(kept.querySelector('input[placeholder="应高于商品最大单买价"]').value, '199');
  });

  it('识别在售与审核中商品并强制锁定只读，拒绝全部写入操作', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();

    const onsaleDoc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?goods_id=998877', [
      h('span', { 'data-testid': 'goods-status', text: '出售中' }),
      h('input', { 'data-testid': 'goods-title-input', value: '线上原标题' }),
    ]);
    const onsaleCtx = adapter.detectContext(onsaleDoc, onsaleDoc.location.href);
    assert.equal(onsaleCtx.listingState, LISTING_STATE.ONSALE);
    assert.equal(onsaleCtx.readOnlyLocked, true);

    const basicRes = await adapter.fillBasic(onsaleDoc, samplePack, gate, 'pdd:s1');
    assert.equal(basicRes.ok, false);
    assert.equal(basicRes.locked, true);
    assert.equal(onsaleDoc.querySelector('[data-testid="goods-title-input"]').value, '线上原标题');

    const reviewDoc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?goods_id=998878', [
      h('span', { 'data-testid': 'goods-status', text: '发布审核中' }),
    ]);
    const reviewCtx = adapter.detectContext(reviewDoc, reviewDoc.location.href);
    assert.equal(reviewCtx.listingState, LISTING_STATE.UNDER_REVIEW);
    assert.equal(reviewCtx.readOnlyLocked, true);
    const skuRes = await adapter.fillSkus(reviewDoc, samplePack, gate, 'pdd:s1');
    assert.equal(skuRes.locked, true);
  });

  it('素材空间严禁根目录上传，支持 L2 创建/进入专属文件夹与 DataTransfer 上传', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate({ randomValues: [0] });

    const currentFolderEl = h('span', { 'data-testid': 'current-folder-name', text: '默认文件夹' });
    const folderInput = h('input', { 'data-testid': 'folder-name-input' });
    const confirmFolderBtn = h('button', {
      'data-testid': 'confirm-create-folder',
      text: '确定',
      onClick: () => {
        currentFolderEl.textContent = folderInput.value;
      },
    });
    const fileInput = h('input', { 'data-testid': 'material-file-input', type: 'file' });

    const doc = new FakeDocument('https://mms.pinduoduo.com/material/upload', [
      currentFolderEl,
      h('button', { 'data-testid': 'create-folder-btn', text: '新建文件夹' }),
      folderInput,
      confirmFolderBtn,
      fileInput,
      h('div', { 'data-testid': 'material-item', 'data-filename': 'main_01.jpg', 'data-remote-id': 'pdd_img_101', 'data-url': 'https://img.pdd.com/101.jpg' }),
    ]);

    // 1. 根目录门禁必须拦截
    const rootCheck = adapter.checkMaterialFolder(doc, samplePack.folder_name);
    assert.equal(rootCheck.ok, false);
    assert.equal(rootCheck.isRoot, true);

    const blockedUpload = await adapter.uploadMaterialFile(
      doc,
      { sha256: 'a'.repeat(64), filename: 'main_01.jpg', base64: Buffer.from('img').toString('base64'), expectedFolder: samplePack.folder_name },
      gate,
      'pdd:s1',
    );
    assert.equal(blockedUpload.ok, false);
    assert.equal(blockedUpload.blocked, true);
    assert.equal(gate.getMetrics('pdd:s1').last10sCount, 0, '根目录拦截不应浪费 L2 配额');

    // 2. L2 创建并进入专属文件夹
    const ensureRes = await adapter.ensureMaterialFolder(doc, samplePack.folder_name, gate, 'pdd:s1');
    assert.equal(ensureRes.ok, true);
    assert.equal(ensureRes.created, true);
    assert.equal(adapter.checkMaterialFolder(doc, samplePack.folder_name).ok, true);
    assert.equal(gate.getMetrics('pdd:s1').last10sCount, 1);

    // 3. L2 上传文件并记录远端映射
    const upRes = await adapter.uploadMaterialFile(
      doc,
      { sha256: 'a'.repeat(64), filename: 'main_01.jpg', base64: Buffer.from('img').toString('base64'), expectedFolder: samplePack.folder_name },
      gate,
      'pdd:s1',
    );
    assert.equal(upRes.ok, true);
    assert.equal(upRes.remoteId, 'pdd_img_101');
    assert.equal(fileInput.files.length, 1);
    assert.equal(gate.getMetrics('pdd:s1').last10sCount, 2);
  });

  it('normalizePack 兼容后端 media.main/sku/detail/video 且识别拼多多真实多级面包屑子目录', async () => {
    // 1. 后端 pack_compiler 返回的真实嵌套结构：{ pack: { pack: { media: { main, sku, detail, video } } } }
    const normalized = normalizePack({
      ok: true,
      data: {
        pack: {
          core_id: 'tb_989219564050',
          version: 1,
          pack: {
            core_id: 'tb_989219564050',
            folder_name: 'BCT0208_tb_989219564050',
            media: {
              main: [{ sha256: '1'.repeat(64), filename: 'BCT0208_主图1-1_01.jpg', role: 'main' }],
              sku: [{ sha256: '2'.repeat(64), filename: 'BCT0208_SKU图_01.jpg', role: 'sku' }],
              detail: [{ sha256: '3'.repeat(64), filename: 'BCT0208_详情图_01.jpg', role: 'detail' }],
              video: [{ sha256: '4'.repeat(64), filename: 'BCT0208_主图视频_1.mp4', role: 'video' }],
            },
          },
        },
        draft: null,
      },
    });
    assert.equal(normalized.allMaterials.length, 4);
    assert.equal(normalized.mainImages.length, 1);
    assert.equal(normalized.skuImages.length, 1);
    assert.equal(normalized.detailImages.length, 1);
    assert.equal(normalized.videos.length, 1);

    // 2. 拼多多真实场景：左侧目录树先有一个「全部文件」干扰项，右侧主体才是「全部文件 > 示例品牌 > 示例品牌车前包BCT0208」
    const adapter = createPddAdapter();
    const sidebarNoise = h('div', { className: 'left-sidebar' }, [h('span', { text: '全部文件' })]);
    const breadcrumbRow = h('div', {}, [
      h('span', { text: '全部文件' }),
      h('span', { text: '>' }),
      h('span', { text: '示例品牌' }),
      h('span', { text: '>' }),
      h('span', { text: '示例品牌车前包BCT0208' }),
    ]);
    const subDoc = new FakeDocument('https://mms.pinduoduo.com/material/upload', [sidebarNoise, breadcrumbRow]);
    const customCheck = adapter.checkMaterialFolder(subDoc, '示例品牌车前包BCT0208', { allowAnySubfolder: true });
    assert.equal(customCheck.ok, true);
    assert.equal(customCheck.isRoot, false);
    assert.equal(customCheck.currentFolder, '示例品牌车前包BCT0208');

    // 2b. 手输带路径写法（如 示例品牌 > 示例品牌车前包BCT0208）在页面仅有激活目录节点时也能精准匹配
    const activeNodeDoc = new FakeDocument('https://mms.pinduoduo.com/material/upload', [
      h('div', { className: 'tree-node is-active' }, [h('span', { text: '示例品牌车前包BCT0208' })]),
    ]);
    const byTargetCheck = adapter.checkMaterialFolder(activeNodeDoc, '示例品牌 > 示例品牌车前包BCT0208', {
      allowAnySubfolder: true,
    });
    assert.equal(byTargetCheck.ok, true);
    assert.equal(byTargetCheck.currentFolder, '示例品牌车前包BCT0208');

    // 3. 仅有「全部文件」时即使 allowAnySubfolder=true 仍必须严格拦截
    const rootOnlyDoc = new FakeDocument('https://mms.pinduoduo.com/material/upload', [
      h('div', {}, [h('span', { text: '全部文件' })]),
    ]);
    const rootCheck = adapter.checkMaterialFolder(rootOnlyDoc, '示例品牌车前包BCT0208', { allowAnySubfolder: true });
    assert.equal(rootCheck.ok, false);
    assert.equal(rootCheck.isRoot, true);
  });

  it('批量上传跳过 webkitdirectory 控件，并等待拼多多进度条消失、切回「选择图片/视频」就绪态才结束', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate({ randomValues: [0] });

    const dirInput = h('input', { type: 'file', webkitdirectory: '' });
    const mediaInput1 = h('input', { type: 'file', accept: 'image/*,video/*', multiple: '' });
    const readyPrompt = h('div', {}, [
      h('button', { text: '选择图片/视频' }),
      h('button', { text: '上传文件夹' }),
      h('p', { text: '可将图片/视频直接拖拽到此处上传' }),
      dirInput,
      mediaInput1,
    ]);
    const dialogBody = h('div', { className: 'pdd-upload-dialog' }, [
      h('div', { text: '选择文件' }),
      readyPrompt,
    ]);
    const breadcrumbRow = h('div', {}, [
      h('span', { text: '全部文件' }),
      h('span', { text: '>' }),
      h('span', { text: '示例品牌' }),
      h('span', { text: '>' }),
      h('span', { text: '示例品牌车前包BCT0208' }),
    ]);

    const doc = new FakeDocument('https://mms.pinduoduo.com/material/upload', [breadcrumbRow, dialogBody]);

    let phaseLog = [];
    let progressFinished = false;
    const origDispatch = mediaInput1.dispatchEvent.bind(mediaInput1);
    mediaInput1.dispatchEvent = (ev) => {
      const ret = origDispatch(ev);
      if (ev.type === 'change') {
        // 模拟拼多多真实行为：开始上传时卸载「选择图片/视频」和旧 input，展示进度条
        const progressBox = h('div', { role: 'progressbar', text: '正在上传 3/3' });
        dialogBody.children = [h('div', { text: '选择文件' }), progressBox];
        progressBox.parentElement = dialogBody;
        setTimeout(() => {
          // 模拟上传完毕：进度条消失，重新切回「选择图片/视频」与新的 mediaInput
          const mediaInput2 = h('input', { type: 'file', accept: 'image/*,video/*', multiple: '' });
          const restoredPrompt = h('div', {}, [
            h('button', { text: '选择图片/视频' }),
            h('button', { text: '上传文件夹' }),
            h('p', { text: '可将图片/视频直接拖拽到此处上传' }),
            dirInput,
            mediaInput2,
          ]);
          dialogBody.children = [h('div', { text: '选择文件' }), restoredPrompt];
          restoredPrompt.parentElement = dialogBody;
          progressFinished = true;
        }, 60);
      }
      return ret;
    };

    const batchSpecs = [1, 2, 3].map((i) => ({
      sha256: String(i).repeat(64),
      filename: `BCT0208_详情图_0${i}.jpg`,
      base64: Buffer.from(`img-${i}`).toString('base64'),
      role: 'detail',
      expectedFolder: '示例品牌车前包BCT0208',
      allowAnySubfolder: true,
    }));

    const res = await adapter.uploadMaterialBatch(doc, batchSpecs, gate, 'pdd:s1', {
      pollIntervalMs: 15,
      settleMs: 25,
      enterObserveMs: 300,
      timeoutMs: 2000,
      onPhase: (p) => phaseLog.push(p),
    });

    assert.equal(res.ok, true);
    assert.equal(res.processedCount, 3);
    assert.equal(res.items.length, 3);
    assert.equal(res.sawUploading, true, '必须真实检测到进入上传进度条态');
    assert.equal(progressFinished, true, '必须等待进度条结束切回就绪态后才返回');
    assert.equal(dirInput.files?.length || 0, 0, '严禁误向 webkitdirectory 上传文件夹控件注入文件');
    assert.equal(mediaInput1.files.length, 3, '应一次性将 3 张图注入选择图片/视频控件');
    assert.ok(phaseLog.includes('uploading') && phaseLog.includes('ready'));
  });

  it('发布页 L1 填基础/SKU、L2 空间选图与视频、精确 Diff、回执提取且零提交点击', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate({ randomValues: [0] });

    const forbiddenPublishBtn = h('button', { text: '提交并上架' });
    const forbiddenDraftBtn = h('button', { text: '保存草稿' });
    const mainThumbsBox = h('div', { className: 'main-images-section' });
    const detailThumbsBox = h('div', { className: 'detail-images-section' });
    const videoThumbsBox = h('div', { className: 'video-section' });

    let activeSlot = null;
    const selectedAssets = [];
    const pickerConfirmBtn = h('button', {
      'data-testid': 'picker-confirm-btn',
      text: '确定',
      onClick: () => {
        for (const id of selectedAssets.splice(0)) {
          if (activeSlot === 'main') mainThumbsBox.append(h('img', { 'data-testid': 'main-image-thumb', src: id }));
          if (activeSlot === 'detail') detailThumbsBox.append(h('img', { 'data-testid': 'detail-image-thumb', src: id }));
          if (activeSlot === 'video') videoThumbsBox.append(h('div', { 'data-testid': 'video-thumb', text: id }));
        }
      },
    });

    const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?draft_id=D8899&goods_id=G7766', [
      h('span', { 'data-testid': 'goods-status', text: '草稿箱' }),
      h('input', { 'data-testid': 'goods-title-input' }),
      h('input', { 'data-testid': 'attr-brand-input' }),
      h('input', { 'data-testid': 'attr-model-input' }),
      h('tr', { 'data-testid': 'sku-row' }, [
        h('input', { 'data-field': 'group_price' }),
        h('input', { 'data-field': 'single_price' }),
        h('input', { 'data-field': 'stock' }),
        h('input', { 'data-field': 'merchant_code' }),
      ]),
      h('tr', { 'data-testid': 'sku-row' }, [
        h('input', { 'data-field': 'group_price' }),
        h('input', { 'data-field': 'single_price' }),
        h('input', { 'data-field': 'stock' }),
        h('input', { 'data-field': 'merchant_code' }),
      ]),
      h('button', { 'data-testid': 'open-main-image-picker', text: '选择主图', onClick: () => { activeSlot = 'main'; } }),
      h('button', { 'data-testid': 'open-detail-image-picker', text: '选择详情图', onClick: () => { activeSlot = 'detail'; } }),
      h('button', { 'data-testid': 'open-video-picker', text: '选择视频', onClick: () => { activeSlot = 'video'; } }),
      h('div', { 'data-testid': 'material-picker-modal' }, [
        h('div', { 'data-testid': 'picker-folder-item', text: 'RH-M12_core_m12' }),
        h('div', { 'data-testid': 'picker-asset-item', 'data-remote-id': 'rid_m1', onClick: () => selectedAssets.push('rid_m1') }),
        h('div', { 'data-testid': 'picker-asset-item', 'data-remote-id': 'rid_m2', onClick: () => selectedAssets.push('rid_m2') }),
        h('div', { 'data-testid': 'picker-asset-item', 'data-remote-id': 'rid_d1', onClick: () => selectedAssets.push('rid_d1') }),
        h('div', { 'data-testid': 'picker-asset-item', 'data-remote-id': 'rid_v1', onClick: () => selectedAssets.push('rid_v1') }),
        pickerConfirmBtn,
      ]),
      mainThumbsBox,
      detailThumbsBox,
      videoThumbsBox,
      forbiddenPublishBtn,
      forbiddenDraftBtn,
    ]);

    const mappings = [
      { local_sha256: 'a'.repeat(64), remote_id: 'rid_m1', role: 'main' },
      { local_sha256: 'b'.repeat(64), remote_id: 'rid_m2', role: 'main' },
      { local_sha256: 'c'.repeat(64), remote_id: 'rid_d1', role: 'detail' },
      { local_sha256: 'd'.repeat(64), remote_id: 'rid_v1', role: 'video' },
    ];

    // L1 填充不应消耗任何 L2 触发计数
    const basicRes = await adapter.fillBasic(doc, samplePack, gate, 'pdd:s1');
    const skuRes = await adapter.fillSkus(doc, samplePack, gate, 'pdd:s1');
    assert.equal(basicRes.ok, true);
    assert.equal(skuRes.ok, true);
    assert.equal(gate.getMetrics('pdd:s1').last10sCount, 0, 'L1 填充绝不应触发 L2 计数');

    // L2 选图与视频
    const imgRes = await adapter.injectImagesFromSpace(doc, samplePack, mappings, gate, 'pdd:s1');
    const vidRes = await adapter.injectVideosFromSpace(doc, samplePack, mappings, gate, 'pdd:s1');
    assert.equal(imgRes.ok, true);
    assert.equal(imgRes.injected.main, 2);
    assert.equal(imgRes.injected.detail, 1);
    assert.equal(vidRes.ok, true);
    assert.equal(vidRes.injected, 1);
    assert.ok(gate.getMetrics('pdd:s1').last10sCount > 0, 'L2 空间选图与视频必须经过 RiskGate');

    // 回读核对 Diff：全匹配
    const diffOk = adapter.readbackDiff(doc, samplePack);
    assert.equal(diffOk.ok, true);
    assert.equal(diffOk.summary.mismatched, 0);
    assert.equal(diffOk.summary.missing, 0);

    // 篡改一个 SKU 商家编码后再次 Diff，必须精准检出差异
    doc.querySelectorAll('[data-testid="sku-row"]')[1].querySelector('input[data-field="merchant_code"]').value = 'WRONG-CODE';
    const diffBad = adapter.readbackDiff(doc, samplePack);
    assert.equal(diffBad.ok, false);
    assert.equal(diffBad.summary.mismatched, 1);

    // 被动回执提取
    const receipt = adapter.extractReceipt(doc, doc.location.href);
    assert.equal(receipt.goodsId, 'G7766');
    assert.equal(receipt.draftId, 'D8899');
    assert.equal(receipt.statusHint, 'draft_saved');

    // 严禁点击任何提交/上架/保存按钮
    assert.equal(forbiddenPublishBtn.clickCount, 0);
    assert.equal(forbiddenDraftBtn.clickCount, 0);
  });

  it('兼容拼多多真实 Beast 5-194 发布页 DOM：动态表头 SKU、选填型号不阻断、图片空间上传按钮与按文件夹+文件名选图', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate({ randomValues: [0] });

    const titleInput = h('input', {
      type: 'text',
      className: 'IPT_input_5-194-0',
      placeholder: '商品标题组成：商品描述+规格，最多输入30个汉字（60个字符）',
    });
    // 拼多多真实「商品属性」多列布局：一行包含品牌+款式，下一行包含「商品货号」
    const goodsNoInput = h('input', {
      type: 'text',
      className: 'IPT_input_5-194-0',
      placeholder: '请输入',
    });
    const attrGrid = h('div', { className: 'goods-attrs-grid' }, [
      h('div', { className: 'attr-item' }, [
        h('div', { className: 'attr-label' }, [h('span', { text: '品牌' })]),
        h('div', { className: 'attr-ctrl' }, [h('input', { type: 'text', placeholder: '请输入品牌名称搜索' })]),
      ]),
      h('div', { className: 'attr-item' }, [
        h('div', { className: 'attr-label' }, [h('span', { text: '商品货号' })]),
        h('div', { className: 'attr-ctrl' }, [h('div', {}, [goodsNoInput])]),
      ]),
    ]);

    // 拼多多真实 SKU 表格（无 data-field，依靠 thead 表头动态定位）
    const stockInp = h('input', { type: 'text', className: 'IPT_input_5-194-0', placeholder: '请输入' });
    const groupInp = h('input', { type: 'text', className: 'IPT_input_5-194-0', placeholder: '请输入' });
    const singleInp = h('input', { type: 'text', className: 'IPT_input_5-194-0', placeholder: '请输入' });
    const codeInp = h('input', { type: 'text', className: 'IPT_input_5-194-0', placeholder: '请输入' });
    const skuTable = h('table', {}, [
      h('thead', {}, [
        h('tr', {}, [
          h('th', { text: '状态' }),
          h('th', { text: '库存' }),
          h('th', { text: '拼单价(元)' }),
          h('th', { text: '单买价(元)' }),
          h('th', { text: '商家编码' }),
        ]),
      ]),
      h('tbody', {}, [
        h('tr', {}, [
          h('td', { text: '已启用' }),
          h('td', {}, [stockInp]),
          h('td', {}, [groupInp]),
          h('td', {}, [singleInp]),
          h('td', {}, [codeInp]),
        ]),
      ]),
    ]);

    let openedRole = '';
    const clickedFolders = [];
    const selectedFiles = [];

    const mainSpaceBtn = h('button', {
      className: 'BTN_outerWrapper_5-194-0',
      text: '图片空间上传',
      onClick: () => {
        openedRole = 'main';
      },
    });
    const detailSpaceBtn = h('button', {
      className: 'BTN_outerWrapper_5-194-0',
      text: '图片空间上传',
      onClick: () => {
        openedRole = 'detail';
      },
    });

    const mainSection = h('div', {}, [
      h('div', { text: '图片要求：宽高比例为1:1或3:4，且宽高均大于480px，大小3M内。已上传0/10张，拖拽可调整顺序 AI素材工具' }),
      mainSpaceBtn,
    ]);
    const detailSection = h('div', {}, [
      h('div', { text: '快捷编辑 已上传0/50张 仅支持上传图片，拖拽可调整顺序' }),
      detailSpaceBtn,
    ]);

    const modal = h('div', { role: 'dialog', className: 'MDL_outerWrapper_5-194-0' }, [
      h('div', { text: '全部文件' }),
      h('li', {
        text: '示例品牌',
        onClick: () => clickedFolders.push('示例品牌'),
      }),
      h('li', {
        text: '示例品牌车前包BCT0208',
        onClick: () => clickedFolders.push('示例品牌车前包BCT0208'),
      }),
      h('div', {
        className: 'material-card-item',
        title: 'BCT0208_主图1-1_01.jpg',
        onClick: () => selectedFiles.push('BCT0208_主图1-1_01.jpg'),
      }, [h('img', { src: 'https://img.pdd.com/m1.jpg' })]),
      h('div', {
        className: 'material-card-item',
        title: 'BCT0208_详情图_01.jpg',
        onClick: () => selectedFiles.push('BCT0208_详情图_01.jpg'),
      }, [h('img', { src: 'https://img.pdd.com/d1.jpg' })]),
      h('button', { text: '确定' }),
    ]);

    const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', [
      titleInput,
      attrGrid,
      skuTable,
      mainSection,
      detailSection,
      modal,
    ]);

    const realPack = {
      core_id: 'tb_989219564050',
      folder_name: '示例品牌 > 示例品牌车前包BCT0208',
      title: '示例品牌折叠大行小布自行车包',
      model_code: 'BCT0208',
      skus: [{ sku_name: '默认', group_price: '129', single_price: '149', stock: '100', merchant_code: 'BCT0208-BLK' }],
      media: {
        main: [{ sha256: 'a'.repeat(64), filename: 'BCT0208_主图1-1_01.jpg', role: 'main' }],
        detail: [{ sha256: 'b'.repeat(64), filename: 'BCT0208_详情图_01.jpg', role: 'detail' }],
      },
    };

    // 1. 基础信息：精准填入标题，且从「商品货号」标签正向定位填入 BCT0208
    const basicRes = await adapter.fillBasic(doc, realPack, gate, 'pdd:s1');
    assert.equal(basicRes.ok, true);
    assert.equal(titleInput.value, '示例品牌折叠大行小布自行车包');
    assert.equal(goodsNoInput.value, 'BCT0208');

    // 2. SKU 表格：动态表头精准写入 4 列
    const skuRes = await adapter.fillSkus(doc, realPack, gate, 'pdd:s1');
    assert.equal(skuRes.ok, true);
    assert.equal(stockInp.value, '100');
    assert.equal(groupInp.value, '129');
    assert.equal(singleInp.value, '149');
    assert.equal(codeInp.value, 'BCT0208-BLK');

    // 3. 即使本地 mappings 为空，也能凭 folder_name + 文件名直接打开「图片空间上传」弹窗勾选
    const imgRes = await adapter.injectImagesFromSpace(doc, realPack, [], gate, 'pdd:s1');
    assert.equal(imgRes.ok, true);
    assert.equal(imgRes.injected.main, 1);
    assert.equal(imgRes.injected.detail, 1);
    assert.equal(openedRole, 'detail');
    assert.ok(clickedFolders.includes('示例品牌'));
    assert.ok(clickedFolders.includes('示例品牌车前包BCT0208'));
    assert.deepEqual(selectedFiles, ['BCT0208_主图1-1_01.jpg', 'BCT0208_详情图_01.jpg']);
  });

  it('多 SKU 自动先点击「添加规格类型(0/2)」并逐个输入规格名称，不误填「规格编码」且按行精准写入价格库存编码', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();

    const specArea = h('div', { className: 'spec-section' });
    const theadRow = h('tr', {}, [
      h('th', { text: '*库存' }),
      h('th', { text: '*拼单价(元)' }),
      h('th', { text: '*单买价(元)' }),
      h('th', { text: '规格编码' }),
      h('th', { text: '商品编码' }),
      h('th', { text: '状态' }),
    ]);
    const tbody = h('tbody', {}, [
      h('tr', {}, [
        h('td', {}, [h('input', { type: 'text', placeholder: '请输入' })]),
        h('td', {}, [h('input', { type: 'text', placeholder: '请输入' })]),
        h('td', {}, [h('input', { type: 'text', placeholder: '请输入' })]),
        h('td', {}, [h('input', { type: 'text', placeholder: '请输入' })]),
        h('td', {}, [h('input', { type: 'text', placeholder: '请输入' })]),
        h('td', { text: '已启用' }),
      ]),
    ]);
    const skuTable = h('table', {}, [h('thead', {}, [theadRow]), tbody]);

    const enteredSpecValues = [];
    const generatedRows = new Map();
    let addSpecImgCb = null;

    const rebuildSkuTableForSpecs = () => {
      // 清空表头与表体，模拟拼多多新增「颜色」列并按规格值生成对应行
      theadRow.children = [
        h('th', { text: '颜色' }),
        h('th', { text: '*库存' }),
        h('th', { text: '*拼单价(元)' }),
        h('th', { text: '*单买价(元)' }),
        h('th', { text: '规格编码' }),
        h('th', { text: '商品编码' }),
        h('th', { text: '状态' }),
      ];
      tbody.children = [];
      generatedRows.clear();
      for (const name of enteredSpecValues) {
        const stockEl = h('input', { type: 'text', placeholder: '请输入' });
        const groupEl = h('input', { type: 'text', placeholder: '请输入' });
        const singleEl = h('input', { type: 'text', placeholder: '请输入' });
        const specCodeEl = h('input', { type: 'text', placeholder: '请输入' });
        const merchantCodeEl = h('input', { type: 'text', placeholder: '请输入' });
        const tr = h('tr', {}, [
          h('td', { text: name }),
          h('td', {}, [stockEl]),
          h('td', {}, [groupEl]),
          h('td', {}, [singleEl]),
          h('td', {}, [specCodeEl]),
          h('td', {}, [merchantCodeEl]),
          h('td', { text: '已启用' }),
        ]);
        tr.parentElement = tbody;
        tbody.children.push(tr);
        generatedRows.set(name, { stockEl, groupEl, singleEl, specCodeEl, merchantCodeEl });
      }
    };

    const appendEmptySpecNameInput = () => {
      const inp = h('input', { type: 'text', placeholder: '请输入规格名称', className: 'IPT_input_5-194-0' });
      let committed = false;
      const origDispatch = inp.dispatchEvent.bind(inp);
      inp.dispatchEvent = (ev) => {
        const out = origDispatch(ev);
        if (ev?.type === 'change') {
          const v = String(inp.value || '').trim();
          if (v && !committed) {
            committed = true;
            enteredSpecValues.push(v);
            rebuildSkuTableForSpecs();
            appendEmptySpecNameInput();
          }
        }
        return out;
      };
      specArea.append(inp);
    };

    const addSpecTypeBtn = h('button', {
      text: '添加规格类型(0/2)',
      onClick: () => {
        addSpecTypeBtn.textContent = '添加规格类型(1/2)';
        const specTypeInput = h('input', {
          type: 'text',
          placeholder: '规格类型1',
          value: '颜色',
          className: 'IPT_input_5-194-0',
        });
        addSpecImgCb = h('input', {
          type: 'checkbox',
          className: 'CBX_input_5-194-0',
          onClick: () => {
            addSpecImgCb.checked = !addSpecImgCb.checked;
          },
        });
        addSpecImgCb.checked = false;
        specArea.append(specTypeInput);
        specArea.append(h('label', {}, [addSpecImgCb, h('span', { text: '添加图片' })]));
        appendEmptySpecNameInput();
      },
    });
    specArea.append(addSpecTypeBtn);

    const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', [
      h('input', { type: 'text', placeholder: '商品标题组成：商品描述+规格，最多输入30个汉字（60个字符）', value: '示例品牌折叠车头包' }),
      specArea,
      skuTable,
    ]);

    const multiSkuPack = {
      core_id: 'tb_989219564050',
      title: '示例品牌折叠车头包',
      model_code: 'BCT0208',
      skus: [
        { sku_name: '咖啡色', spec_label: '颜色分类：咖啡色', group_price: '168', single_price: '169', stock: '34', merchant_code: 'BCT0208AA' },
        { sku_name: '慵懒黑', spec_label: '颜色分类：慵懒黑', group_price: '168', single_price: '169', stock: '45', merchant_code: 'BCT0208BB' },
      ],
      media: {
        main: [],
        sku: [{ sha256: 'c'.repeat(64), filename: 'sku_coffee.jpg', role: 'sku' }],
        detail: [],
      },
    };

    const res = await adapter.fillSkus(doc, multiSkuPack, gate, 'pdd:s1');
    assert.equal(res.ok, true);
    assert.deepEqual(res.addedSpecs, ['咖啡色', '慵懒黑']);
    assert.equal(res.filledRows, 2);
    assert.equal(addSpecImgCb.checked, true, '有 SKU 图时自动勾选「添加图片」');

    const rowCoffee = generatedRows.get('咖啡色');
    const rowBlack = generatedRows.get('慵懒黑');
    assert.equal(rowCoffee.stockEl.value, '34');
    assert.equal(rowCoffee.groupEl.value, '168');
    assert.equal(rowCoffee.singleEl.value, '169');
    assert.equal(rowCoffee.specCodeEl.value, 'BCT0208AA', 'SKU 编码必须填入「规格编码」列');
    assert.equal(rowCoffee.merchantCodeEl.value, 'BCT0208', '「商品编码」列仅填商品型号而非 SKU 编码');

    assert.equal(rowBlack.stockEl.value, '45');
    assert.equal(rowBlack.groupEl.value, '168');
    assert.equal(rowBlack.singleEl.value, '169');
    assert.equal(rowBlack.specCodeEl.value, 'BCT0208BB', 'SKU 编码必须填入「规格编码」列');
    assert.equal(rowBlack.merchantCodeEl.value, 'BCT0208', '「商品编码」列仅填商品型号而非 SKU 编码');

    const diff = adapter.readbackDiff(doc, multiSkuPack);
    assert.equal(diff.items.filter((it) => it.field.startsWith('sku[') && it.status !== 'match').length, 0);
  });

  it('实测回归（SK502 单规格）：单 SKU 商品也必须先建规格并勾选「添加图片」，从而生成 SKU 预览图入口并成功选图', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();

    const specArea = h('div', { className: 'spec-section' });
    const theadRow = h('tr', {}, [
      h('th', { text: '*库存' }),
      h('th', { text: '*拼单价(元)' }),
      h('th', { text: '*单买价(元)' }),
      h('th', { text: '规格编码' }),
      h('th', { text: '商品编码' }),
      h('th', { text: '状态' }),
    ]);
    const tbody = h('tbody', {}, [
      h('tr', {}, [
        h('td', {}, [h('input', { type: 'text', placeholder: '请输入' })]),
        h('td', {}, [h('input', { type: 'text', placeholder: '请输入' })]),
        h('td', {}, [h('input', { type: 'text', placeholder: '请输入' })]),
        h('td', {}, [h('input', { type: 'text', placeholder: '请输入' })]),
        h('td', {}, [h('input', { type: 'text', placeholder: '请输入' })]),
        h('td', { text: '已启用' }),
      ]),
    ]);
    const skuTable = h('table', {}, [h('thead', {}, [theadRow]), tbody]);

    const enteredSpecValues = [];
    const generatedRows = new Map();
    let addSpecImgCb = null;
    let pickerModal = null;
    const selectedFiles = [];

    const removePickerModal = () => {
      if (!pickerModal) return;
      doc.body.children = doc.body.children.filter((c) => c !== pickerModal);
      pickerModal = null;
    };

    const openPickerModal = (skuCell) => {
      removePickerModal();
      const folderNode = h('span', { className: 'tree-node', text: '示例品牌尾包架SK502' });
      const cardCb = h('input', {
        type: 'checkbox',
        onClick: () => {
          cardCb.checked = true;
        },
      });
      const card = h('div', { className: 'material-card', title: 'SK502_SKU图_黑色.jpg' }, [
        cardCb,
        h('span', { text: 'SK502_SKU图_黑色.jpg' }),
      ]);
      const confirmBtn = h('button', {
        text: '使用选中图片',
        onClick: () => {
          if (cardCb.checked) {
            selectedFiles.push('SK502_SKU图_黑色.jpg');
            skuCell.append(h('div', { className: 'MaterialModalButton_imgContainer_1' }));
          }
          removePickerModal();
        },
      });
      pickerModal = h('div', { role: 'dialog', className: 'MDL_contentWrapper_5-194-0' }, [
        h('div', { text: '选择图片' }),
        folderNode,
        card,
        confirmBtn,
      ]);
      doc.body.append(pickerModal);
    };

    const rebuildSkuTableForSpecs = () => {
      const headers = [h('th', { text: '颜色' })];
      if (addSpecImgCb?.checked) {
        headers.push(h('th', { text: '预览图' }));
      }
      headers.push(
        h('th', { text: '*库存' }),
        h('th', { text: '*拼单价(元)' }),
        h('th', { text: '*单买价(元)' }),
        h('th', { text: '规格编码' }),
        h('th', { text: '状态' }),
      );
      theadRow.children = headers;
      tbody.children = [];
      generatedRows.clear();
      for (const name of enteredSpecValues) {
        const stockEl = h('input', { type: 'text', placeholder: '请输入' });
        const groupEl = h('input', { type: 'text', placeholder: '请输入' });
        const singleEl = h('input', { type: 'text', placeholder: '请输入' });
        const specCodeEl = h('input', { type: 'text', placeholder: '请输入' });
        const cells = [h('td', { text: name })];
        if (addSpecImgCb?.checked) {
          const previewCell = h('td', { className: 'sku-preview-cell' });
          const previewBtn = h('div', {
            className: 'sku-preview-img',
            onClick: () => openPickerModal(previewCell),
          });
          previewCell.append(previewBtn);
          cells.push(previewCell);
        }
        cells.push(
          h('td', {}, [stockEl]),
          h('td', {}, [groupEl]),
          h('td', {}, [singleEl]),
          h('td', {}, [specCodeEl]),
          h('td', { text: '已启用' }),
        );
        const tr = h('tr', {}, cells);
        tr.parentElement = tbody;
        tbody.children.push(tr);
        generatedRows.set(name, { stockEl, groupEl, singleEl, specCodeEl });
      }
    };

    const appendEmptySpecNameInput = () => {
      const inp = h('input', { type: 'text', placeholder: '请输入规格名称', className: 'IPT_input_5-194-0' });
      let committed = false;
      const origDispatch = inp.dispatchEvent.bind(inp);
      inp.dispatchEvent = (ev) => {
        const out = origDispatch(ev);
        if (ev?.type === 'change') {
          const v = String(inp.value || '').trim();
          if (v && !committed) {
            committed = true;
            enteredSpecValues.push(v);
            rebuildSkuTableForSpecs();
            appendEmptySpecNameInput();
          }
        }
        return out;
      };
      specArea.append(inp);
    };

    const addSpecTypeBtn = h('button', {
      text: '添加规格类型(0/2)',
      onClick: () => {
        addSpecTypeBtn.textContent = '添加规格类型(1/2)';
        const specTypeInput = h('input', {
          type: 'text',
          placeholder: '规格类型1',
          value: '颜色',
          className: 'IPT_input_5-194-0',
        });
        addSpecImgCb = h('input', {
          type: 'checkbox',
          className: 'CBX_input_5-194-0',
          onClick: () => {
            addSpecImgCb.checked = !addSpecImgCb.checked;
            if (enteredSpecValues.length > 0) rebuildSkuTableForSpecs();
          },
        });
        addSpecImgCb.checked = false;
        specArea.append(specTypeInput);
        specArea.append(h('label', {}, [addSpecImgCb, h('span', { text: '添加图片' })]));
        appendEmptySpecNameInput();
      },
    });
    specArea.append(addSpecTypeBtn);

    const outGoodsSnInput = h('input', { type: 'text', placeholder: '请输入商品编码' });
    const outGoodsSnBox = h('div', { id: 'out_goods_sn' }, [outGoodsSnInput]);

    const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', [
      h('input', { type: 'text', placeholder: '商品标题组成：商品描述+规格，最多输入30个汉字（60个字符）', value: 'DemoBrand示例自行车大尾包支架' }),
      specArea,
      skuTable,
      outGoodsSnBox,
    ]);

    const skuSha = 'd'.repeat(64);
    const singleSkuPack = {
      core_id: 'tb_972578639457',
      title: 'DemoBrand示例自行车大尾包支架',
      model_code: 'SK502',
      folder_name: '示例品牌 > 示例品牌尾包架SK502',
      skus: [
        {
          sku_name: '黑色',
          spec_label: '颜色分类：黑色',
          group_price: '59',
          single_price: '60',
          stock: '20',
          merchant_code: 'SK502B',
          image_sha256: skuSha,
        },
      ],
      media: {
        main: [],
        sku: [{ sha256: skuSha, filename: 'SK502_SKU图_黑色.jpg', role: 'sku' }],
        detail: [],
      },
    };

    const skuRes = await adapter.fillSkus(doc, singleSkuPack, gate, 'pdd:s1');
    assert.equal(skuRes.ok, true, '单规格建立规格并填写价库应成功');
    assert.deepEqual(skuRes.addedSpecs, ['黑色'], '单规格必须自动建立「黑色」规格值');
    assert.equal(addSpecImgCb.checked, true, '单规格含 SKU 图时必须勾选「添加图片」');
    assert.equal(skuRes.filledRows, 1);

    const blackRow = generatedRows.get('黑色');
    assert.ok(blackRow, '下方价格及库存表必须生成「黑色」规格行');
    assert.equal(blackRow.stockEl.value, '20');
    assert.equal(blackRow.groupEl.value, '59');
    assert.equal(blackRow.singleEl.value, '60');
    assert.equal(blackRow.specCodeEl.value, 'SK502B');
    assert.equal(outGoodsSnInput.value, 'SK502');

    const imgRes = await adapter.injectImagesFromSpace(
      doc,
      singleSkuPack,
      [{ sha256: skuSha, role: 'sku', folder_name: '示例品牌 > 示例品牌尾包架SK502', remote_name: 'SK502_SKU图_黑色.jpg' }],
      gate,
      'pdd:s1',
    );
    assert.equal(imgRes.ok, true, '单规格建完规格后应能找到 SKU 预览图入口并成功选图');
    assert.equal(imgRes.injected.sku, 1);
    assert.deepEqual(selectedFiles, ['SK502_SKU图_黑色.jpg']);
  });

  it('实测回归（BCT0210）：二次 normalizePack 保留 folderName、搜图自动去空格兜底匹配、且第一步前置页友好跳过未展开 SKU/详情/视频', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();

    const mainAssets = [1, 2, 3, 4, 5].map((n) => ({
      sha256: `${n}`.repeat(64),
      filename: `BCT0210 BCT0211_主图1-1_0${n}.jpg`,
      role: 'main',
    }));
    const skuSha = 'a'.repeat(64);
    const detailSha = 'b'.repeat(64);
    const videoSha = 'c'.repeat(64);

    // 模拟 publish_bar.js 归一化并覆写 state.pack.folderName 后，再传给 adapter（二次 normalizePack）
    const normalizedOnce = normalizePack({
      core_id: 'tb_1013910074678',
      title: 'DemoBrand示例自行车包小布折叠车收纳包前置挂包大行猪鼻骑行包',
      model_code: 'BCT0210 BCT0211',
      folder_name: 'BCT0210_BCT0211_tb_1013910074678',
      skus: [{ sku_name: '黑色BCT0210BK L号', group_price: '129', single_price: '130', stock: '10', merchant_code: 'BCT0210BK' }],
      media: {
        main: mainAssets,
        sku: [{ sha256: skuSha, filename: 'BCT0210 BCT0211_SKU图_01.jpg', role: 'sku' }],
        detail: [{ sha256: detailSha, filename: 'BCT0210 BCT0211_详情图_01.jpg', role: 'detail' }],
        video: [{ sha256: videoSha, filename: 'BCT0210 BCT0211_主图视频_1.mp4', role: 'video' }],
      },
    });
    normalizedOnce.folderName = '示例品牌 > 示例品牌车前包BCT0210-0211';

    // 二次 normalizePack 绝不能丢失驼峰 folderName 退化成 model
    const normalizedTwice = normalizePack(normalizedOnce);
    assert.equal(normalizedTwice.folderName, '示例品牌 > 示例品牌车前包BCT0210-0211');

    // 构造拼多多「发布新商品」第一步前置引导页 + 图片空间弹窗（拼多多上传后把空格删掉了，变成 BCT0210BCT0211_主图1-1_01.jpeg）
    const pddSpaceFiles = [
      'BCT0210BCT0211_详情图_01.jpeg',
      'BCT0210BCT0211_主图1-1_01.jpeg',
      'BCT0210BCT0211_主图1-1_02.jpeg',
      'BCT0210BCT0211_主图1-1_03.jpeg',
      'BCT0210BCT0211_主图1-1_04.jpeg',
      'BCT0210BCT0211_主图1-1_05.jpeg',
    ];
    const searchHistory = [];
    const clickedFolders = [];
    const selectedFiles = [];
    let pickerModal = null;

    const removePickerModal = () => {
      if (!pickerModal) return;
      doc.body.children = doc.body.children.filter((c) => c !== pickerModal);
      pickerModal = null;
    };

    const openMainSpaceModal = () => {
      removePickerModal();
      const cardContainer = h('div', { className: 'material-grid' });
      const activeFolderState = { current: 'Acme支架P33把立夹环' };

      const renderCards = (query = '') => {
        cardContainer.children = [];
        if (activeFolderState.current !== '示例品牌车前包BCT0210-0211') return;
        const matched = pddSpaceFiles.filter((f) => !query || f.toLowerCase().includes(query.toLowerCase()));
        for (const fname of matched) {
          const cb = h('input', {
            type: 'checkbox',
            onClick: () => {
              cb.checked = true;
            },
          });
          const card = h('div', { className: 'material-card', title: fname }, [cb, h('span', { text: fname })]);
          card._cb = cb;
          card._fname = fname;
          cardContainer.append(card);
        }
      };

      const oldFolder = h('div', { className: 'Tree_treeNode Tree_treeSelected' }, [
        h('span', { className: 'Tree_labelWrapper', text: 'Acme支架P33把立夹环' }),
      ]);
      const targetFolder = h('div', { className: 'Tree_treeNode' }, [
        h('span', {
          className: 'Tree_labelWrapper',
          text: '示例品牌车前包BCT0210-0211',
          onClick: () => {
            clickedFolders.push('示例品牌车前包BCT0210-0211');
            oldFolder.className = 'Tree_treeNode';
            targetFolder.className = 'Tree_treeNode Tree_treeSelected';
            activeFolderState.current = '示例品牌车前包BCT0210-0211';
            renderCards('');
          },
        }),
      ]);
      const parentFolder = h('div', { className: 'Tree_treeNode' }, [
        h('span', {
          className: 'Tree_labelWrapper',
          text: '示例品牌',
          onClick: () => {
            clickedFolders.push('示例品牌');
          },
        }),
      ]);

      const searchInput = h('input', { type: 'text', placeholder: '请输入图片名称搜索' });
      const searchBtn = h('button', {
        text: '搜索',
        onClick: () => {
          const kw = String(searchInput.value || '').trim();
          searchHistory.push(kw);
          renderCards(kw);
        },
      });
      const confirmBtn = h('button', {
        text: '确认',
        onClick: () => {
          for (const card of cardContainer.children) {
            if (card._cb?.checked) selectedFiles.push(card._fname);
          }
          removePickerModal();
        },
      });

      pickerModal = h('div', { role: 'dialog', className: 'MDL_contentWrapper_5-194-0' }, [
        h('div', { text: '图片空间' }),
        oldFolder,
        parentFolder,
        targetFolder,
        searchInput,
        searchBtn,
        cardContainer,
        confirmBtn,
      ]);
      doc.body.append(pickerModal);
    };

    const mainTriggerBtn = h('button', {
      className: 'open-space-btn',
      'data-testid': 'open-main-image-picker',
      text: '上传图片',
      onClick: openMainSpaceModal,
    });
    const nextStepBtn = h('button', { text: '下一步，完善商品信息' });

    const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', [
      h('div', { text: '*商品主图' }, [mainTriggerBtn]),
      h('input', { type: 'text', placeholder: '商品标题组成：商品描述+规格，最多输入30个汉字（60个字符）', value: '' }),
      nextStepBtn,
    ]);

    const mappings = mainAssets.map((a) => ({
      sha256: a.sha256,
      role: 'main',
      folder_name: '示例品牌 > 示例品牌车前包BCT0210-0211',
      remote_name: a.filename,
    }));

    // 1. 第一步前置页调用 fillSkus / injectVideosFromSpace 应友好跳过并指引点击「下一步，完善商品信息」
    const skuStepRes = await adapter.fillSkus(doc, normalizedOnce, gate, 'pdd:s1');
    assert.equal(skuStepRes.ok, true);
    assert.equal(skuStepRes.skipped, true);
    assert.match(skuStepRes.reason, /下一步，完善商品信息/);

    const videoStepRes = await adapter.injectVideosFromSpace(doc, normalizedOnce, mappings, gate, 'pdd:s1');
    assert.equal(videoStepRes.ok, true);
    assert.equal(videoStepRes.skipped, true);
    assert.match(videoStepRes.reason, /下一步，完善商品信息/);

    // 2. 第一步前置页调用 injectImagesFromSpace：切到真实目录 -> 直接在锁定目录实时列表去空格匹配命中 5 张主图（零全局搜索防串图）-> SKU/详情不报红错
    const imgRes = await adapter.injectImagesFromSpace(doc, normalizedOnce, mappings, gate, 'pdd:s1');
    assert.equal(imgRes.ok, true, `预期成功选主图并友好跳过未展开区块，实际：${JSON.stringify(imgRes.steps)}`);
    assert.ok(clickedFolders.includes('示例品牌车前包BCT0210-0211'), '应精准定位到目标子目录');
    assert.deepEqual(searchHistory, [], '已在目录树锁定目标目录时严禁触发弹窗全局搜索');
    assert.equal(imgRes.injected.main, 5);
    assert.equal(selectedFiles.length, 5);
    assert.match(imgRes.reason, /下一步，完善商品信息/);
  });

  it('素材空间空目录检测：识别「该分组暂无文件」支持清理旧映射一键重传，有素材行时不误判为空', () => {
    const adapter = createPddAdapter();
    const emptyDoc = new FakeDocument('https://mms.pinduoduo.com/goods/material/list', [
      h('div', { text: '该分组暂无文件' }),
      h('div', { text: '可以点击文件上传，或移动文件至该分组' }),
    ]);
    assert.equal(adapter.isMaterialFolderEmpty(emptyDoc), true);

    const nonEmptyDoc = new FakeDocument('https://mms.pinduoduo.com/goods/material/list', [
      h('div', { text: '该分组暂无文件' }),
      h('tbody', {}, [h('tr', {}, [h('td', {}, [h('img', { src: 'https://img.pddpic.com/a.jpeg' })])])]),
    ]);
    assert.equal(adapter.isMaterialFolderEmpty(nonEmptyDoc), false);
  });

  it('实测回归（刚上传新图搜索索引延迟）：精准搜索 0 命中时严禁裸搜「主图」，自动清空搜索框切回专属目录实时列表翻页全中', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();

    const mainAssets = [1, 2, 3, 4, 5].map((n) => ({
      sha256: `${n}`.repeat(64),
      filename: `BCT0210_主图1-1_0${n}.jpg`,
      role: 'main',
    }));
    const pack = {
      core_id: 'tb_1013910074678',
      title: 'DemoBrand示例自行车包小布折叠车收纳包前置挂包大行猪鼻骑行包',
      model_code: 'BCT0210 BCT0211',
      folderName: '示例品牌 > 示例品牌车前包BCT0210-0211',
      skus: [],
      media: { main: mainAssets, sku: [], detail: [], video: [] },
    };

    // 第 1 页是刚上传的详情图/补充图；第 2 页是 5 张主图；且模拟拼多多搜索索引尚未生效（带 BCT0210 搜索均返回 0 条）
    const page1Files = ['BCT0210_补充图_02.jpeg', 'BCT0210_详情图_20.jpeg', 'BCT0210_详情图_19.jpeg'];
    const page2Files = [1, 2, 3, 4, 5].map((n) => `BCT0210_主图1-1_0${n}.jpeg`);
    const searchHistory = [];
    const selectedFiles = [];
    let currentPage = 1;
    let pickerModal = null;

    const removePickerModal = () => {
      if (!pickerModal) return;
      doc.body.children = doc.body.children.filter((c) => c !== pickerModal);
      pickerModal = null;
    };

    const openModal = () => {
      removePickerModal();
      const cardContainer = h('div', { className: 'material-grid' });
      const nextBtn = h('button', {
        'data-testid': 'beast-core-pagination-next',
        text: '下一页',
        onClick: () => {
          if (currentPage === 1) {
            currentPage = 2;
            nextBtn.disabled = true;
            renderCards(page2Files);
          }
        },
      });

      const renderCards = (files) => {
        cardContainer.children = [];
        for (const fname of files) {
          const cb = h('input', {
            type: 'checkbox',
            onClick: () => {
              cb.checked = true;
            },
          });
          const card = h('div', { className: 'material-card', title: fname }, [cb, h('span', { text: fname })]);
          card._cb = cb;
          card._fname = fname;
          cardContainer.append(card);
        }
      };

      const targetFolder = h('div', { className: 'Tree_treeNode' }, [
        h('span', {
          className: 'Tree_labelWrapper',
          text: '示例品牌车前包BCT0210-0211',
          onClick: () => {
            targetFolder.className = 'Tree_treeNode Tree_treeSelected';
            currentPage = 1;
            nextBtn.disabled = false;
            renderCards(page1Files);
          },
        }),
      ]);
      const parentFolder = h('div', { className: 'Tree_treeNode' }, [
        h('span', { className: 'Tree_labelWrapper', text: '示例品牌' }),
      ]);

      const searchInput = h('input', { type: 'text', placeholder: '请输入图片名称搜索' });
      const searchBtn = h('button', {
        text: '搜索',
        onClick: () => {
          const kw = String(searchInput.value || '').trim();
          searchHistory.push(kw);
          if (!kw) {
            currentPage = 1;
            nextBtn.disabled = false;
            renderCards(page1Files);
          } else if (kw === '主图') {
            // 模拟拼多多裸搜「主图」把全店旧图搜出来
            nextBtn.disabled = true;
            renderCards(['主图_8.jpeg', '主图_3.jpeg', '主图_6.jpeg']);
          } else {
            // 模拟刚上传 30s 内搜索引擎尚未建好索引：搜 BCT0210 返回 0 条
            nextBtn.disabled = true;
            renderCards([]);
          }
        },
      });
      const confirmBtn = h('button', {
        text: '确认',
        onClick: () => {
          for (const card of cardContainer.children) {
            if (card._cb?.checked) selectedFiles.push(card._fname);
          }
          removePickerModal();
        },
      });

      pickerModal = h('div', { role: 'dialog', className: 'MDL_contentWrapper_5-194-0' }, [
        h('div', { text: '图片空间' }),
        parentFolder,
        targetFolder,
        searchInput,
        searchBtn,
        cardContainer,
        nextBtn,
        confirmBtn,
      ]);
      doc.body.append(pickerModal);
    };

    const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', [
      h('div', { text: '*商品主图' }, [
        h('button', {
          className: 'open-space-btn',
          'data-testid': 'open-main-image-picker',
          text: '上传图片',
          onClick: openModal,
        }),
      ]),
      h('button', { text: '下一步，完善商品信息' }),
    ]);

    const mappings = mainAssets.map((a) => ({
      sha256: a.sha256,
      role: 'main',
      folder_name: '示例品牌 > 示例品牌车前包BCT0210-0211',
      remote_name: a.filename,
    }));

    const imgRes = await adapter.injectImagesFromSpace(doc, pack, mappings, gate, 'pdd:s1');
    assert.equal(imgRes.ok, true);
    assert.equal(imgRes.injected.main, 5);
    assert.equal(selectedFiles.length, 5);
    assert.deepEqual(searchHistory, [], '已锁定目录直接翻页扫描实时列表，零搜索索引依赖且绝不触发全局搜索');
  });

  it('实测回归（拼多多异步清空原空框 + 无 placeholder 已确认规格卡片）：不再过早误报校验拒绝且精准写入 4 行价库', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();

    const enteredValues = [];
    const generatedRows = new Map();
    const specListWrap = h('div', { className: 'spec-values-wrap' });
    const emptySpecInput = h('input', { type: 'text', placeholder: '请输入规格名称', className: 'IPT_input_5-194-0' });

    const theadRow = h('tr', {}, [
      h('th', { text: '颜色' }),
      h('th', { text: '*库存' }),
      h('th', { text: '*拼单价(元)' }),
      h('th', { text: '*单买价(元)' }),
      h('th', { text: '规格编码' }),
      h('th', { text: '状态' }),
    ]);
    const tbody = h('tbody', {}, []);
    const skuTable = h('table', {}, [h('thead', {}, [theadRow]), tbody]);

    const rebuildRows = () => {
      tbody.children = [];
      generatedRows.clear();
      for (const name of enteredValues) {
        const stockEl = h('input', { type: 'text', placeholder: '请输入' });
        const groupEl = h('input', { type: 'text', placeholder: '请输入' });
        const singleEl = h('input', { type: 'text', placeholder: '请输入' });
        const specCodeEl = h('input', { type: 'text', placeholder: '请输入' });
        const tr = h('tr', {}, [
          h('td', { text: name }),
          h('td', {}, [stockEl]),
          h('td', {}, [groupEl]),
          h('td', {}, [singleEl]),
          h('td', {}, [specCodeEl]),
          h('td', { text: '已启用' }),
        ]);
        tr.parentElement = tbody;
        tbody.children.push(tr);
        generatedRows.set(name, { stockEl, groupEl, singleEl, specCodeEl });
      }
    };

    // 模拟真实拼多多交互：失焦/变更时立即清空空框，异步延迟 70ms 后在前方插入「不带 placeholder 的已确认规格框」并刷新 SKU 表
    const origDispatch = emptySpecInput.dispatchEvent.bind(emptySpecInput);
    emptySpecInput.dispatchEvent = (ev) => {
      const out = origDispatch(ev);
      if (ev?.type === 'change') {
        const val = String(emptySpecInput.value || '').trim();
        if (val) {
          emptySpecInput.value = '';
          setTimeout(() => {
            if (!enteredValues.includes(val)) {
              enteredValues.push(val);
              const confirmedInput = h('input', { type: 'text', value: val });
              specListWrap.append(h('div', { className: 'spec-tag-item' }, [confirmedInput, h('span', { text: '删除' })]));
              rebuildRows();
            }
          }, 70);
        }
      }
      return out;
    };

    const specSection = h('div', { className: 'spec-section' }, [
      h('div', { text: '商品规格 最多添加2个商品规格类型' }),
      h('input', { type: 'text', placeholder: '规格类型1', value: '颜色' }),
      specListWrap,
      emptySpecInput,
      h('button', { text: '+ 添加规格类型(1/2)' }),
    ]);

    const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', [specSection, skuTable]);
    const pack = {
      core_id: 'tb_1013910074678',
      title: 'DemoBrand示例自行车包',
      model_code: 'BCT0210 BCT0211',
      skus: [
        { sku_name: '黑色 L号', group_price: '129', single_price: '130', stock: '10', merchant_code: 'BCT0210BK' },
        { sku_name: '卡其 L号', group_price: '129', single_price: '130', stock: '12', merchant_code: 'BCT0210KH' },
        { sku_name: '黑色 XL号', group_price: '149', single_price: '150', stock: '15', merchant_code: 'BCT0211BK' },
        { sku_name: '卡其 XL号', group_price: '149', single_price: '150', stock: '18', merchant_code: 'BCT0211KH' },
      ],
      media: { main: [], sku: [], detail: [], video: [] },
    };

    const res = await adapter.fillSkus(doc, pack, gate, 'pdd:s1');
    assert.equal(res.ok, true, `预期 4 个异步落盘规格全部识别并填满价库，实际：${JSON.stringify(res)}`);
    assert.deepEqual(res.addedSpecs, ['黑色 L号', '卡其 L号', '黑色 XL号', '卡其 XL号']);
    assert.equal(res.filledRows, 4);
    assert.equal(generatedRows.get('黑色 L号').specCodeEl.value, 'BCT0210BK');
    assert.equal(generatedRows.get('卡其 XL号').groupEl.value, '149');

    // 二次点击 ② SKU与价库 时能直接识别已录入的无 placeholder 规格框，绝不重复录入
    const res2 = await adapter.fillSkus(doc, pack, gate, 'pdd:s1');
    assert.equal(res2.ok, true);
    assert.equal(enteredValues.length, 4);
    assert.equal(res2.filledRows, 4);
  });

  it('实测回归（商品多货号格式）：多货号自动使用 `/` 拼接填入商品货号与表外商品编码（如 BCT0210/BCT0211）', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();

    const titleInput = h('input', { type: 'text', placeholder: '商品标题组成：商品描述+规格，最多输入30个汉字（60个字符）', value: '' });
    const itemNumInput = h('input', { type: 'text', placeholder: '请输入' });
    const outGoodsSnInput = h('input', { type: 'text', placeholder: '请输入商品编码' });
    const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', [
      titleInput,
      h('div', { className: 'attr-row' }, [h('span', { text: '商品货号' }), itemNumInput]),
      h('div', { id: 'out_goods_sn' }, [outGoodsSnInput]),
      h('table', {}, [
        h('thead', {}, [
          h('tr', {}, [
            h('th', { text: '*库存' }),
            h('th', { text: '*拼单价(元)' }),
            h('th', { text: '*单买价(元)' }),
            h('th', { text: '规格编码' }),
          ]),
        ]),
        h('tbody', {}, [
          h('tr', {}, [
            h('td', {}, [h('input', { type: 'text' })]),
            h('td', {}, [h('input', { type: 'text' })]),
            h('td', {}, [h('input', { type: 'text' })]),
            h('td', {}, [h('input', { type: 'text' })]),
          ]),
        ]),
      ]),
    ]);

    const pack = {
      core_id: 'tb_1013910074678',
      title: 'DemoBrand示例自行车包小布折叠车收纳包前置挂包',
      model_code: 'BCT0210 BCT0211',
      skus: [{ sku_name: 'SKU-1', group_price: '129', single_price: '130', stock: '10', merchant_code: 'BCT0210BK' }],
      media: { main: [], sku: [], detail: [], video: [] },
    };

    const basicRes = await adapter.fillBasic(doc, pack, gate, 'pdd:s1');
    assert.equal(basicRes.ok, true);
    assert.equal(itemNumInput.value, 'BCT0210/BCT0211', '商品货号多型号必须用 / 拼接');

    const skuRes = await adapter.fillSkus(doc, pack, gate, 'pdd:s1');
    assert.equal(skuRes.ok, true);
    assert.equal(outGoodsSnInput.value, 'BCT0210/BCT0211', '表外商品编码多型号同样用 / 拼接');

    // 验证其他常见多货号分隔符与中文后缀规整
    assert.equal(normalizePack({ model_code: 'RK5110、RK5113，BHD0020' }).itemNum, 'RK5110/RK5113/BHD0020');
    assert.equal(normalizePack({ model_code: 'BCT0212 车前包' }).itemNum, 'BCT0212');
  });

  it('实测回归（BCT0207）：含分号规格自动规整铺开、编码精准写入「规格编码」而非「商品编码」，且铺开失败时绝不误填默认单行', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();

    // 场景 1：带分号的淘宝规格（慵懒黑;2.5L / 薰草紫;2.5L），模拟拼多多拒收 `;` 并清空输入框
    const specArea = h('div', { className: 'spec-section' });
    const theadRow = h('tr', {}, [
      h('th', { text: '*库存' }),
      h('th', { text: '*拼单价(元)' }),
      h('th', { text: '*单买价(元)' }),
      h('th', { text: '规格编码' }),
      h('th', { text: '商品编码' }),
      h('th', { text: '状态' }),
    ]);
    const defaultStock = h('input', { type: 'text', placeholder: '请输入' });
    const defaultGroup = h('input', { type: 'text', placeholder: '请输入' });
    const defaultSingle = h('input', { type: 'text', placeholder: '请输入' });
    const defaultSpecCode = h('input', { type: 'text', placeholder: '请输入' });
    const defaultGoodsCode = h('input', { type: 'text', placeholder: '请输入' });
    const tbody = h('tbody', {}, [
      h('tr', {}, [
        h('td', {}, [defaultStock]),
        h('td', {}, [defaultGroup]),
        h('td', {}, [defaultSingle]),
        h('td', {}, [defaultSpecCode]),
        h('td', {}, [defaultGoodsCode]),
        h('td', { text: '已启用' }),
      ]),
    ]);
    const skuTable = h('table', {}, [h('thead', {}, [theadRow]), tbody]);
    const outGoodsSnInput = h('input', { type: 'text', placeholder: '请输入' });
    const outGoodsSnBox = h('div', { id: 'out_goods_sn' }, [outGoodsSnInput]);

    const generatedRows = new Map();
    const enteredSpecs = [];
    const rebuildRows = () => {
      theadRow.children = [
        h('th', { text: '颜色' }),
        h('th', { text: '*库存' }),
        h('th', { text: '*拼单价(元)' }),
        h('th', { text: '*单买价(元)' }),
        h('th', { text: '规格编码' }),
        h('th', { text: '状态' }),
      ];
      tbody.children = [];
      generatedRows.clear();
      for (const name of enteredSpecs) {
        const stockEl = h('input', { type: 'text', placeholder: '请输入' });
        const groupEl = h('input', { type: 'text', placeholder: '请输入' });
        const singleEl = h('input', { type: 'text', placeholder: '请输入' });
        const specCodeEl = h('input', { type: 'text', placeholder: '请输入' });
        const tr = h('tr', {}, [
          h('td', { text: name }),
          h('td', {}, [stockEl]),
          h('td', {}, [groupEl]),
          h('td', {}, [singleEl]),
          h('td', {}, [specCodeEl]),
          h('td', { text: '已启用' }),
        ]);
        tr.parentElement = tbody;
        tbody.children.push(tr);
        generatedRows.set(name, { stockEl, groupEl, singleEl, specCodeEl });
      }
    };

    const appendSpecInput = () => {
      const inp = h('input', { type: 'text', placeholder: '请输入规格名称' });
      let committed = false;
      const origDispatch = inp.dispatchEvent.bind(inp);
      inp.dispatchEvent = (ev) => {
        const out = origDispatch(ev);
        if (ev?.type === 'blur') {
          const v = String(inp.value || '').trim();
          if (/[;；【】]/.test(v)) {
            // 模拟拼多多 setSpecValue 拒收分号并清空输入框
            inp.value = '';
          } else if (v && !committed) {
            committed = true;
            enteredSpecs.push(v);
            rebuildRows();
            appendSpecInput();
          }
        }
        return out;
      };
      specArea.append(inp);
    };

    specArea.append(h('input', { type: 'text', placeholder: '规格类型1', value: '颜色' }));
    appendSpecInput();

    const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', [
      h('input', { type: 'text', placeholder: '商品标题组成：商品描述+规格，最多输入30个汉字（60个字符）', value: '示例品牌自行车包水壶包' }),
      specArea,
      skuTable,
      outGoodsSnBox,
    ]);

    const packBct0207 = {
      core_id: 'tb_1095085661339',
      title: '示例品牌自行车包水壶包',
      model_code: 'BCT0207',
      skus: [
        { sku_name: '慵懒黑;2.5L', spec_label: '颜色：慵懒黑；容量：2.5L', group_price: '98', single_price: '99', stock: '62', merchant_code: 'BCT0207BK' },
        { sku_name: '薰草紫;2.5L', spec_label: '颜色：薰草紫；容量：2.5L', group_price: '98', single_price: '99', stock: '87', merchant_code: 'BCT0207PE' },
      ],
      media: { main: [], sku: [], detail: [] },
    };

    const res = await adapter.fillSkus(doc, packBct0207, gate, 'pdd:s1');
    assert.equal(res.ok, true);
    assert.deepEqual(res.addedSpecs, ['慵懒黑 2.5L', '薰草紫 2.5L'], '分号应自动规整为空格并通过拼多多校验');
    assert.equal(res.filledRows, 2);
    assert.equal(generatedRows.get('慵懒黑 2.5L').stockEl.value, '62');
    assert.equal(generatedRows.get('慵懒黑 2.5L').specCodeEl.value, 'BCT0207BK');
    assert.equal(generatedRows.get('薰草紫 2.5L').stockEl.value, '87');
    assert.equal(generatedRows.get('薰草紫 2.5L').specCodeEl.value, 'BCT0207PE');
    assert.equal(outGoodsSnInput.value, 'BCT0207');
    assert.equal(adapter.readbackDiff(doc, packBct0207).ok, true);

    // 场景 2：当规格全部被拼多多拒收导致未铺开时，严禁把第 1 条 SKU 数据错填进默认单行
    const failSpecArea = h('div', {}, [
      h('input', { type: 'text', placeholder: '规格类型1', value: '颜色' }),
      (() => {
        const inp = h('input', { type: 'text', placeholder: '请输入规格名称' });
        const orig = inp.dispatchEvent.bind(inp);
        inp.dispatchEvent = (ev) => {
          const out = orig(ev);
          if (ev?.type === 'blur') inp.value = ''; // 模拟全部被拼多多清空
          return out;
        };
        return inp;
      })(),
    ]);
    const untouchedStock = h('input', { type: 'text', placeholder: '请输入' });
    const untouchedGroup = h('input', { type: 'text', placeholder: '请输入' });
    const untouchedSingle = h('input', { type: 'text', placeholder: '请输入' });
    const untouchedSpecCode = h('input', { type: 'text', placeholder: '请输入' });
    const untouchedGoodsCode = h('input', { type: 'text', placeholder: '请输入' });
    const failTable = h('table', {}, [
      h('thead', {}, [
        h('tr', {}, [
          h('th', { text: '*库存' }),
          h('th', { text: '*拼单价(元)' }),
          h('th', { text: '*单买价(元)' }),
          h('th', { text: '规格编码' }),
          h('th', { text: '商品编码' }),
          h('th', { text: '状态' }),
        ]),
      ]),
      h('tbody', {}, [
        h('tr', {}, [
          h('td', {}, [untouchedStock]),
          h('td', {}, [untouchedGroup]),
          h('td', {}, [untouchedSingle]),
          h('td', {}, [untouchedSpecCode]),
          h('td', {}, [untouchedGoodsCode]),
          h('td', { text: '已启用' }),
        ]),
      ]),
    ]);
    const failDoc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', [
      failSpecArea,
      failTable,
    ]);
    const failRes = await adapter.fillSkus(failDoc, packBct0207, gate, 'pdd:s1');
    assert.equal(failRes.ok, false);
    assert.equal(failRes.filledRows, 0);
    assert.equal(failRes.needsHuman, true);
    assert.match(failRes.reason, /未成功铺开/);
    assert.equal(untouchedStock.value, '', '规格未铺开时绝不能误写默认单行库存');
    assert.equal(untouchedGroup.value, '', '规格未铺开时绝不能误写默认单行拼单价');
    assert.equal(untouchedSpecCode.value, '', '规格未铺开时绝不能误写默认单行规格编码');
    assert.equal(untouchedGoodsCode.value, '', '规格未铺开时绝不能误写默认单行商品编码');
  });

  it('实测回归：全角括号与中文逗号在录入前本地拒绝，不送给规格框，也不写默认单行', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();
    const specInput = h('input', { type: 'text', placeholder: '请输入规格名称' });
    const stock = h('input', { type: 'text', placeholder: '请输入' });
    const group = h('input', { type: 'text', placeholder: '请输入' });
    const specCode = h('input', { type: 'text', placeholder: '请输入' });
    const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', [
      h('div', { className: 'spec-section' }, [
        h('div', { text: '商品规格' }),
        h('input', { type: 'text', placeholder: '规格类型1', value: '颜色' }),
        specInput,
      ]),
      h('table', {}, [
        h('thead', {}, [
          h('tr', {}, [
            h('th', { text: '*库存' }),
            h('th', { text: '*拼单价(元)' }),
            h('th', { text: '规格编码' }),
          ]),
        ]),
        h('tbody', {}, [
          h('tr', {}, [
            h('td', {}, [stock]),
            h('td', {}, [group]),
            h('td', {}, [specCode]),
            h('td', { text: '已启用' }),
          ]),
        ]),
      ]),
    ]);
    const pack = {
      core_id: 'tb_leaf',
      title: '示例防雨罩',
      model_code: 'LEAF4L',
      skus: [
        {
          sku_name: '落叶黄4L（赠防雨罩，不含猪鼻架）',
          group_price: '89',
          single_price: '99',
          stock: '8',
          merchant_code: 'LEAF-YL',
        },
      ],
      media: { main: [], sku: [], detail: [], video: [] },
    };
    const res = await adapter.fillSkus(doc, pack, gate, 'pdd:s1');
    assert.equal(res.ok, false);
    assert.equal(res.filledRows, 0);
    assert.equal(res.needsHuman, true);
    assert.match(res.reason, /包含拼多多禁用字符（），/);
    assert.equal(specInput.value, '', '禁用字符不得写入规格输入框');
    assert.equal(stock.value, '');
    assert.equal(group.value, '');
    assert.equal(specCode.value, '');
  });

  it('实测 DOM 回归：深层嵌套的 *商品轮播图 按钮可精准命中且绝不把 MaterialModalButton 误判为弹窗', async () => {
    const adapter = createPddAdapter();
    const gate = new RiskGate({ sleepFn: async () => {}, randomFn: () => 0 });

    const openedLog = [];
    const selectedAssets = [];

    // 模拟点击「图片空间上传」后动态挂载的真实拼多多选图弹窗
    let activeModal = null;
    const mountRealPickerModal = (doc) => {
      if (activeModal) return;
      const folderNode = h('div', { class: 'folder-tree-item' }, ['示例品牌车前包BCT0208']);
      const mainAsset = h(
        'div',
        { class: 'material-card', 'data-filename': 'BCT0208_主图1-1_01.jpg', onClick: () => selectedAssets.push('main1') },
        ['BCT0208_主图1-1_01.jpg'],
      );
      const detailAsset = h(
        'div',
        { class: 'material-card', 'data-filename': 'BCT0208_详情图_01.jpg', onClick: () => selectedAssets.push('detail1') },
        ['BCT0208_详情图_01.jpg'],
      );
      const confirmBtn = h('button', {}, ['确定']);
      activeModal = h('div', { class: 'MDL_outerWrapper_5-194-0', role: 'dialog' }, [
        h('div', {}, ['全部文件 / 图片空间']),
        folderNode,
        mainAsset,
        detailAsset,
        confirmBtn,
      ]);
      activeModal.parentElement = doc.body;
      doc.body.children.push(activeModal);
    };

    let docRef = null;
    const mainSpaceBtn = h(
      'button',
      {
        class: 'BTN_outerWrapper_5-194-0',
        onClick: () => {
          openedLog.push('main');
          mountRealPickerModal(docRef);
        },
      },
      [h('span', {}, ['图片空间上传'])],
    );
    const whiteBgSpaceBtn = h(
      'button',
      { class: 'BTN_outerWrapper_5-194-0', onClick: () => openedLog.push('white_bg') },
      [h('span', {}, ['图片空间上传'])],
    );
    const detailSpaceBtn = h(
      'button',
      {
        class: 'BTN_outerWrapper_5-194-0',
        onClick: () => {
          openedLog.push('detail');
          mountRealPickerModal(docRef);
        },
      },
      [h('span', {}, ['图片空间上传'])],
    );

    // 深层嵌套（8 层）模拟真实拼多多 *商品轮播图 + MaterialModalButton_v2_materialContainer__3ut03
    const mainFormItem = h('div', { class: 'Form_item_5-194-0' }, [
      h('div', { class: 'Grid_col_5-194-0 Form_itemLabel_5-194-0' }, ['*商品轮播图']),
      h('div', { class: 'Grid_col_5-194-0' }, [
        h('div', {}, ['图片要求：宽高比例为1:1或3:4，且宽高均大于480px，大小3M内。已上传0/10张，拖拽可调整顺序AI素材工具新工具']),
        h('div', { class: 'wrap-l1' }, [
          h('div', { class: 'wrap-l2' }, [
            h('div', { class: 'MaterialModalButton_v2_materialContainer__3ut03' }, [
              h('div', { class: 'uploadImgEnter' }, ['上传图片']),
              h('div', { class: 'btn-group' }, [
                mainSpaceBtn,
                h('button', {}, ['本地上传']),
                h('button', {}, ['AI智能做图']),
              ]),
            ]),
          ]),
        ]),
      ]),
    ]);

    const whiteBgBlock = h('div', { class: 'goods-basic-materials-pic-wrapper-v2' }, [
      h('div', { class: 'MaterialModalButton_v2_materialContainer__3ut03' }, [
        '上传图片白底图',
        whiteBgSpaceBtn,
        h('button', {}, ['本地上传']),
      ]),
    ]);

    const detailBlock = h('div', { class: 'quick-edit-wrap' }, [
      h('div', { class: 'quick_decoration_v2_quickEditText__1jlY4' }, ['快捷编辑已上传0/50张仅支持上传图片，拖拽可调整顺序']),
      detailSpaceBtn,
      h('button', {}, ['本地上传']),
    ]);

    const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index', [
      mainFormItem,
      whiteBgBlock,
      detailBlock,
      h('div', { class: 'Feedback_feedback-modal__2jRX_' }, ['']),
    ]);
    docRef = doc;

    const res = await adapter.injectImagesFromSpace(
      doc,
      {
        core_id: 'tb_989219564050',
        folder_name: 'BCT0208_tb_989219564050',
        media: {
          main: [{ sha256: '1'.repeat(64), filename: 'BCT0208_主图1-1_01.jpg', role: 'main' }],
          sku: [],
          detail: [{ sha256: '2'.repeat(64), filename: 'BCT0208_详情图_01.jpg', role: 'detail' }],
        },
      },
      [],
      gate,
      'pdd:s1',
    );

    assert.equal(res.ok, true);
    assert.deepEqual(openedLog, ['main', 'detail'], '应精准点击商品轮播图与详情图按钮，绝不误点白底图');
    assert.deepEqual(selectedAssets, ['main1', 'detail1']);
  });

  it('真实 Beast 5-194 全流程回归：店铺名、表外商品编码+规格编码、主图气泡、弹窗搜索框搜 .jpeg、仅点复选框(零误点裁剪)与逐行 SKU 预览图', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();

    const headerShop = h('div', { className: 'user-name-name' }, [
      h('span', { className: 'user-name-text', text: '千万里户外运动' }),
    ]);

    // 有规格后真实表头：商品编码移至表外 #out_goods_sn，表内仅有「规格编码」与「预览图」
    const row1Stock = h('input', { type: 'text', placeholder: '请输入' });
    const row1Group = h('input', { type: 'text', placeholder: '请输入' });
    const row1Single = h('input', { type: 'text', placeholder: '请输入' });
    const row1SpecCode = h('input', { type: 'text', placeholder: '请输入' });
    const row2Stock = h('input', { type: 'text', placeholder: '请输入' });
    const row2Group = h('input', { type: 'text', placeholder: '请输入' });
    const row2Single = h('input', { type: 'text', placeholder: '请输入' });
    const row2SpecCode = h('input', { type: 'text', placeholder: '请输入' });

    const outGoodsSnInput = h('input', { type: 'text', placeholder: '请输入' });
    const outGoodsSnBox = h('div', { id: 'out_goods_sn' }, [outGoodsSnInput]);

    const searchQueries = [];
    const checkedFiles = [];
    let cropClicks = 0;
    let confirmClicks = 0;
    let docRef = null;
    let popoverNode = null;
    let modalNode = null;

    const allRemoteCards = [
      'BCT0208_主图1-1_01.jpeg',
      'BCT0208_主图1-1_02.jpeg',
      'BCT0208_SKU图_01_咖啡色.jpeg',
      'BCT0208_SKU图_02_慵懒黑.jpeg',
      'BCT0208_详情图_01.jpeg',
    ];

    const closeModal = () => {
      if (modalNode && docRef) {
        docRef.body.children = docRef.body.children.filter((c) => c !== modalNode);
        modalNode = null;
      }
      if (popoverNode && docRef) {
        docRef.body.children = docRef.body.children.filter((c) => c !== popoverNode);
        popoverNode = null;
      }
    };

    const openPickerModal = () => {
      closeModal();
      const cardContainer = h('div', { className: 'card-list' });
      const renderCards = (kw = '') => {
        cardContainer.children = [];
        const list = kw
          ? allRemoteCards.filter((f) => f.toLowerCase().includes(String(kw).toLowerCase()))
          : allRemoteCards;
        for (const fname of list) {
          const cb = h('span', {
            className: 'MmsUiMaterialModalV3___checkBox___36aMV2-163-0',
            onClick: () => {
              cb.setAttribute('aria-checked', 'true');
              checkedFiles.push(fname);
            },
          });
          const cropBtn = h('div', {
            className: 'MmsUiMaterialModalV3___preview___1qrWF2-163-0',
            text: '裁剪',
            onClick: () => {
              cropClicks += 1;
            },
          });
          const renderHighlightedName = (name, query) => {
            if (query && name.includes(query)) {
              const idx = name.indexOf(query);
              const parts = [];
              if (idx > 0) parts.push(h('span', { text: name.slice(0, idx) }));
              parts.push(h('span', { style: { color: '#407CFF' }, text: query }));
              if (idx + query.length < name.length) parts.push(h('span', { text: name.slice(idx + query.length) }));
              return h('span', {}, parts);
            }
            return h('span', { text: name });
          };
          const card = h('div', { className: 'MmsUiMaterialModalV3___cardBoxWrapperItem___FJwv_2-163-0' }, [
            h('div', { 'data-testid': 'beast-core-card', className: 'CAD_beastCard_5-194-0' }, [
              h('img', { src: `https://img.pddpic.com/${fname}` }),
              cb,
              cropBtn,
              h('div', { 'data-testid': 'beast-core-ellipsis' }, [
                h('style', { text: '.beast-core-ellipsis-1{-webkit-line-clamp:1;-webkit-box-orient:vertical;}' }),
                h('div', { className: 'elli_outerWrapper_5-194-0' }, [renderHighlightedName(fname, kw)]),
              ]),
            ]),
          ]);
          cardContainer.append(card);
        }
      };

      const searchInp = h('input', { type: 'text', placeholder: '请输入图片名称', className: 'IPT_input_5-194-0' });
      const searchBtn = h('div', {
        className: 'MmsUiMaterialModalV3___searchSuffix___2J3wQ2-163-0',
        text: '查询',
        onClick: () => {
          searchQueries.push(searchInp.value);
          renderCards(searchInp.value);
        },
      });
      const folderTree = h('div', { 'data-testid': 'beast-core-tree' }, [
        h('div', {
          'data-testid': 'beast-core-tree-treeNode',
          className: 'Tree_treeNode_5-194-0 Tree_treeSelected_5-194-0',
          text: '示例品牌车前包BCT0208',
        }),
      ]);
      const confirmBtn = h('button', {
        className: 'BTN_outerWrapper_5-194-0 BTN_primary_5-194-0',
        text: '确认',
        onClick: () => {
          confirmClicks += 1;
          closeModal();
        },
      });
      renderCards('');
      modalNode = h('div', { className: 'MDL_outerWrapper_5-194-0', role: 'dialog' }, [
        h('div', { className: 'MmsUiMaterialModalV3___title___331OB2-163-0', text: '图片空间' }),
        searchInp,
        searchBtn,
        folderTree,
        cardContainer,
        h('div', { className: 'MDL_footer_5-194-0' }, [confirmBtn]),
      ]);
      docRef.body.append(modalNode);
    };

    const mainSection = h('div', { id: 'basic.carousel_gallery' }, [
      h('div', {
        className: 'uploadImgEnter',
        text: '上传图片',
        onClick: () => {
          popoverNode = h('div', { className: 'popover-menu' }, [
            h('div', { text: '图片空间上传', onClick: () => openPickerModal() }),
            h('div', { text: '本地上传' }),
          ]);
          docRef.body.append(popoverNode);
        },
      }),
    ]);

    const skuRow1Preview = h('span', { className: 'sku-preview-img', onClick: () => openPickerModal() });
    const skuRow2Preview = h('span', { className: 'sku-preview-img', onClick: () => openPickerModal() });
    const skuTable = h('table', {}, [
      h('thead', {}, [
        h('tr', {}, [
          h('th', { text: '颜色' }),
          h('th', { text: '* 库存' }),
          h('th', { text: '* 拼单价(元)' }),
          h('th', { text: '* 单买价(元)' }),
          h('th', { text: '* 预览图' }),
          h('th', { text: '规格编码' }),
          h('th', { text: '状态' }),
        ]),
      ]),
      h('tbody', {}, [
        h('tr', {}, [
          h('td', { text: '咖啡色' }),
          h('td', {}, [row1Stock]),
          h('td', {}, [row1Group]),
          h('td', {}, [row1Single]),
          h('td', { className: 'sku-preview-cell' }, [skuRow1Preview]),
          h('td', {}, [row1SpecCode]),
          h('td', { text: '已启用' }),
        ]),
        h('tr', {}, [
          h('td', { text: '慵懒黑' }),
          h('td', {}, [row2Stock]),
          h('td', {}, [row2Group]),
          h('td', {}, [row2Single]),
          h('td', { className: 'sku-preview-cell' }, [skuRow2Preview]),
          h('td', {}, [row2SpecCode]),
          h('td', { text: '已启用' }),
        ]),
      ]),
    ]);

    const detailBtn = h('button', {
      'data-testid': 'beast-core-button',
      'data-tracking-click-viewid': 'upload_image',
      text: '图片空间上传',
      onClick: () => openPickerModal(),
    });

    docRef = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?type=add', [
      headerShop,
      mainSection,
      skuTable,
      outGoodsSnBox,
      detailBtn,
    ]);

    const ctx = adapter.detectContext(docRef, docRef.location.href);
    assert.equal(ctx.shopName, '千万里户外运动');

    const pack = {
      core_id: 'tb_989219564050',
      model_code: 'BCT0208',
      folder_name: '示例品牌车前包BCT0208',
      skus: [
        { sku_name: '咖啡色', group_price: '168', single_price: '169', stock: '34', merchant_code: 'BCT0208AA', image_sha256: 'a'.repeat(64) },
        { sku_name: '慵懒黑', group_price: '168', single_price: '169', stock: '45', merchant_code: 'BCT0208BB', image_sha256: 'b'.repeat(64) },
      ],
      media: {
        main: [
          { sha256: '1'.repeat(64), filename: 'BCT0208_主图1-1_01.jpg', role: 'main' },
          { sha256: '2'.repeat(64), filename: 'BCT0208_主图1-1_02.jpg', role: 'main' },
        ],
        sku: [
          { sha256: 'a'.repeat(64), filename: 'BCT0208_SKU图_01_咖啡色.jpg', role: 'sku' },
          { sha256: 'b'.repeat(64), filename: 'BCT0208_SKU图_02_慵懒黑.jpg', role: 'sku' },
        ],
        detail: [
          { sha256: '3'.repeat(64), filename: 'BCT0208_详情图_01.jpg', role: 'detail' },
        ],
      },
    };

    const skuRes = await adapter.fillSkus(docRef, pack, gate, 'pdd:s1');
    assert.equal(skuRes.ok, true);
    assert.equal(row1SpecCode.value, 'BCT0208AA');
    assert.equal(row2SpecCode.value, 'BCT0208BB');
    assert.equal(outGoodsSnInput.value, 'BCT0208');

    const imgRes = await adapter.injectImagesFromSpace(docRef, pack, [], gate, 'pdd:s1');
    assert.equal(imgRes.ok, true);
    assert.equal(imgRes.injected.main, 2);
    assert.equal(imgRes.injected.sku, 2);
    assert.equal(imgRes.injected.detail, 1);
    assert.equal(cropClicks, 0, '绝不得误点裁剪按钮');
    assert.equal(confirmClicks, 4, '主图(1) + SKU逐行(2) + 详情图(1) 均应点击「确认」');
    assert.deepEqual(searchQueries, [], '已锁定目录树节点时直接扫描当前目录卡片，绝不触发全局搜索');
    assert.deepEqual(checkedFiles, [
      'BCT0208_主图1-1_01.jpeg',
      'BCT0208_主图1-1_02.jpeg',
      'BCT0208_SKU图_01_咖啡色.jpeg',
      'BCT0208_SKU图_02_慵懒黑.jpeg',
      'BCT0208_详情图_01.jpeg',
    ]);
    assert.equal(imgRes.matchedMappings.length, 5, '选图命中后应返回远端映射供顶条自动回填 SQLite');
    assert.equal(imgRes.matchedMappings[0].folderName, '示例品牌车前包BCT0208');
    assert.equal(imgRes.matchedMappings[0].remoteName, 'BCT0208_主图1-1_01.jpeg', '不得混入 beast-core-ellipsis 内联 style 文本');
  });

  it('实测回归：详情首弹「商品详情图片规范」MDL_alert 自动点「我知道了」，且已填 SKU 预览图幂等跳过绝不触发外层 file 容器', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();

    let docRef = null;
    let fileContainerClicks = 0;
    let alertDismissed = false;
    let detailModalOpened = false;
    let detailConfirmed = false;

    const closeAllModals = () => {
      docRef.body.children = docRef.body.children.filter(
        (c) => !String(c.className || '').includes('MDL_outerWrapper'),
      );
    };

    const mountDetailImageSpaceModal = () => {
      closeAllModals();
      detailModalOpened = true;
      const cb = h('span', {
        className: 'MmsUiMaterialModalV3___checkBox___36aMV2-163-0',
        onClick: () => cb.setAttribute('aria-checked', 'true'),
      });
      const card = h('div', { className: 'MmsUiMaterialModalV3___cardBoxWrapperItem___FJwv_2-163-0' }, [
        h('div', { 'data-testid': 'beast-core-card', className: 'CAD_beastCard_5-194-0' }, [
          h('img', { src: 'https://img.pddpic.com/d1.jpeg' }),
          cb,
          h('div', { 'data-testid': 'beast-core-ellipsis' }, [
            h('div', { className: 'elli_outerWrapper_5-194-0' }, [h('span', { text: 'BCT0208_详情图_01.jpeg' })]),
          ]),
        ]),
      ]);
      const modal = h('div', { className: 'MDL_outerWrapper_5-194-0 MDL_modal_5-194-0', role: 'dialog' }, [
        h('div', { text: '图片空间' }),
        h('input', { type: 'text', placeholder: '请输入图片名称' }),
        h('div', { className: 'MmsUiMaterialModalV3___searchSuffix___2J3wQ2-163-0', text: '查询' }),
        card,
        h('button', {
          text: '确认',
          onClick: () => {
            detailConfirmed = true;
            closeAllModals();
          },
        }),
      ]);
      docRef.body.append(modal);
    };

    const mountDetailSpecAlert = () => {
      const alertNode = h('div', { className: 'MDL_outerWrapper_5-194-0 MDL_alert_5-194-0', role: 'dialog' }, [
        h('div', { text: '商品详情图片规范' }),
        h('button', {
          text: '我知道了',
          onClick: () => {
            alertDismissed = true;
            mountDetailImageSpaceModal();
          },
        }),
      ]);
      docRef.body.append(alertNode);
    };

    // Row 1 已有填好的 SKU 预览图（MaterialModalButton_imgContainer），Row 1 外层有 MaterialModalButton + file input
    const skuTable = h('table', {}, [
      h('thead', {}, [
        h('tr', {}, [
          h('th', { text: '颜色' }),
          h('th', { text: '* 库存' }),
          h('th', { text: '* 拼单价(元)' }),
          h('th', { text: '* 预览图' }),
        ]),
      ]),
      h('tbody', {}, [
        h('tr', {}, [
          h('td', { text: '咖啡色' }),
          h('td', {}, [h('input', { type: 'text', value: '34' })]),
          h('td', {}, [h('input', { type: 'text', value: '168' })]),
          h('td', { className: 'sku-preview-cell' }, [
            h('div', {
              className: 'MaterialModalButton_materialContainer__1r9sU',
              onClick: () => {
                fileContainerClicks += 1;
              },
            }, [
              h('input', { type: 'file' }),
              h('span', { className: 'MaterialModalButton_imgContainer__1jPlq' }),
            ]),
          ]),
        ]),
      ]),
    ]);

    const detailBtn = h('button', {
      'data-testid': 'beast-core-button',
      'data-tracking-click-viewid': 'upload_image',
      text: '图片空间上传',
      onClick: () => mountDetailSpecAlert(),
    });

    docRef = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?type=add', [
      skuTable,
      detailBtn,
    ]);

    const pack = {
      core_id: 'tb_989219564050',
      model_code: 'BCT0208',
      folder_name: '示例品牌车前包BCT0208',
      skus: [{ sku_name: '咖啡色', group_price: '168', stock: '34', image_sha256: 'a'.repeat(64) }],
      media: {
        main: [],
        sku: [{ sha256: 'a'.repeat(64), filename: 'BCT0208_SKU图_01_咖啡色.jpg', role: 'sku' }],
        detail: [{ sha256: '3'.repeat(64), filename: 'BCT0208_详情图_01.jpg', role: 'detail' }],
      },
    };

    const res = await adapter.injectImagesFromSpace(docRef, pack, [], gate, 'pdd:s1');
    assert.equal(res.ok, true);
    assert.equal(fileContainerClicks, 0, '已填 SKU 预览图时绝不得点击外层含 <input type=file> 的容器');
    assert.equal(alertDismissed, true, '应自动点「我知道了」放行商品详情图片规范弹窗');
    assert.equal(detailModalOpened, true);
    assert.equal(detailConfirmed, true);
    assert.equal(res.injected.sku, 1);
    assert.equal(res.injected.detail, 1);

    const diff = adapter.readbackDiff(docRef, pack);
    const skuImgDiff = diff.items.find((it) => it.field === 'skuImageCount');
    assert.equal(skuImgDiff.actual, '1', 'readbackDiff 应识别 MaterialModalButton_imgContainer 为已填 SKU 图');
  });

  it('完全数据驱动：按已维护的 型号-主图 remote_name 直接搜索并跨连字符/下划线精确匹配，且 SVG 无 click() 不阻塞弹窗关闭', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();

    const searchQueries = [];
    const checked = [];
    let docRef = null;
    let modalNode = null;

    const remoteFiles = ['BCT0208-主图-01.jpeg', 'BCT0208-主图-02.jpeg'];
    const openModal = () => {
      const listBox = h('div');
      const render = (kw = '') => {
        listBox.children = [];
        for (const f of remoteFiles.filter((x) => !kw || x.toLowerCase().includes(kw.toLowerCase()))) {
          const cb = h('span', {
            className: 'MmsUiMaterialModalV3___checkBox___36aMV2-163-0',
            onClick: () => {
              cb.setAttribute('aria-checked', 'true');
              checked.push(f);
            },
          });
          listBox.append(
            h('div', { className: 'MmsUiMaterialModalV3___cardBoxWrapperItem___FJwv_2-163-0' }, [
              h('div', { 'data-testid': 'beast-core-card', className: 'CAD_beastCard_5-194-0' }, [
                h('img', { src: `https://img.pddpic.com/${f}` }),
                cb,
                h('div', { 'data-testid': 'beast-core-ellipsis' }, [
                  h('div', { className: 'elli_outerWrapper_5-194-0' }, [h('span', { text: f })]),
                ]),
              ]),
            ]),
          );
        }
      };
      const inp = h('input', { type: 'text', placeholder: '请输入图片名称' });
      const btn = h('div', {
        className: 'MmsUiMaterialModalV3___searchSuffix___2J3wQ2-163-0',
        text: '查询',
        onClick: () => {
          searchQueries.push(inp.value);
          render(inp.value);
        },
      });
      render('');
      modalNode = h('div', { className: 'MDL_outerWrapper_5-194-0 MDL_modal_5-194-0', role: 'dialog' }, [
        h('div', { text: '图片空间' }),
        inp,
        btn,
        listBox,
        h('button', {
          text: '确认',
          onClick: () => {
            docRef.body.children = docRef.body.children.filter((c) => c !== modalNode);
          },
        }),
      ]);
      docRef.body.append(modalNode);
    };

    docRef = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?type=add', [
      h('button', { 'data-testid': 'open-main-image-picker', text: '图片空间上传', onClick: () => openModal() }),
    ]);

    const pack = {
      core_id: 'tb_989219564050',
      model_code: 'BCT0208',
      folder_name: '示例品牌车前包BCT0208',
      media: {
        main: [
          { sha256: '1'.repeat(64), filename: 'BCT0208_主图_01.jpg', role: 'main' },
          { sha256: '2'.repeat(64), filename: 'BCT0208_主图_02.jpg', role: 'main' },
        ],
      },
    };
    // 模拟 SQLite material_mappings 已维护真实上传后的 型号-主图 remote_name
    const mappings = [
      { local_sha256: '1'.repeat(64), role: 'main', folder_name: '示例品牌车前包BCT0208', remote_name: 'BCT0208-主图-01.jpeg', remote_url: 'https://img.pddpic.com/BCT0208-主图-01.jpeg' },
      { local_sha256: '2'.repeat(64), role: 'main', folder_name: '示例品牌车前包BCT0208', remote_name: 'BCT0208-主图-02.jpeg', remote_url: 'https://img.pddpic.com/BCT0208-主图-02.jpeg' },
    ];

    const res = await adapter.injectImagesFromSpace(docRef, pack, mappings, gate, 'pdd:s1');
    assert.equal(res.ok, true);
    assert.deepEqual(searchQueries, ['BCT0208-主图'], '应直接使用已维护的 型号-主图 前缀搜索，绝不硬编码下划线');
    assert.deepEqual(checked, ['BCT0208-主图-01.jpeg', 'BCT0208-主图-02.jpeg']);

    // 验证 safeClick 对无 .click() 的 SVG 元素仍正常派发 MouseEvent 而不抛异常
    const svgLike = h('svg', { 'data-testid': 'beast-core-modal-icon-close' });
    svgLike.click = undefined;
    const svgRes = safeClick(svgLike);
    assert.equal(svgRes.ok, true);
    assert.ok(svgLike.events.includes('click'));
  });

  it('normalizePack 纳入空间补充区图片与视频到上传队列，同时隔离发布槽位，并规范化多级目录路径', async () => {
    const { normalizePack, normalizeFolderPath } = await import('../content/publish/adapters/base_adapter.js');
    const pack = normalizePack({
      core_id: 'tb_989219564050',
      model_code: 'BCT0208',
      folder_name: '示例品牌 > 示例品牌车前包BCT0208 > v2',
      media: {
        main: [{ sha256: 'a'.repeat(64), filename: 'BCT0208_主图1-1_01.jpg', role: 'main' }],
        supplement: [
          { sha256: 'b'.repeat(64), filename: 'BCT0208_补充图_01.jpg', role: 'supplement', mime_type: 'image/jpeg' },
          { sha256: 'c'.repeat(64), filename: 'BCT0208_补充视频_01.mp4', role: 'supplement', mime_type: 'video/mp4' },
        ],
      },
    });
    assert.equal(pack.mainImages.length, 1);
    assert.equal(pack.videos.length, 0, '空间补充区视频不得混入主图视频发布槽位');
    assert.equal(pack.supplementItems.length, 2);
    assert.equal(pack.supplementItems[0].isVideo, false);
    assert.equal(pack.supplementItems[1].isVideo, true);
    assert.equal(pack.allMaterials.length, 3, '阶段一素材空间上传队列应包含主图与空间补充区（图+视频）');

    assert.equal(normalizeFolderPath('全部文件 / 示例品牌 / 示例品牌车前包BCT0208 / v2'), '示例品牌 > 示例品牌车前包BCT0208 > v2');
    assert.equal(normalizeFolderPath('全部文件'), '');
    assert.equal(normalizeFolderPath('默认文件夹'), '');
  });

  it('幂等绕过：主图/SKU图/详情图/视频已存在且数量一致时自动跳过，绝不重复打开图片空间弹窗', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();

    let mainClicks = 0;
    let detailClicks = 0;
    let videoClicks = 0;
    let skuClicks = 0;

    const mainSection = h('div', { id: 'basic.carousel_gallery' }, [
      h('div', { text: '已上传2/10张' }),
      h('span', { className: 'MaterialModalButton_v2_imgContainer__3qGOI' }),
      h('span', { className: 'MaterialModalButton_v2_imgContainer__3qGOI' }),
      h('div', { className: 'uploadImgEnter', text: '上传图片', onClick: () => { mainClicks += 1; } }),
    ]);
    const detailSection = h('div', { className: 'quick_decoration_v2_operateContainer__CzMej' }, [
      h('div', { text: '快捷编辑 已上传3/50张' }),
      h('button', {
        'data-tracking-click-viewid': 'upload_image',
        text: '图片空间上传',
        onClick: () => { detailClicks += 1; },
      }),
    ]);
    const videoSection = h('div', { id: 'basic.carousel_video' }, [
      h('span', { className: 'MaterialModalButton_v2_imgContainer__3qGOI' }),
      h('div', { className: 'uploadImgEnter', text: '上传视频', onClick: () => { videoClicks += 1; } }),
    ]);
    const skuTable = h('table', {}, [
      h('thead', {}, [
        h('tr', {}, [
          h('th', { text: '颜色' }),
          h('th', { text: '* 库存' }),
          h('th', { text: '* 拼单价(元)' }),
          h('th', { text: '* 预览图' }),
        ]),
      ]),
      h('tbody', {}, [
        h('tr', {}, [
          h('td', { text: '咖啡色' }),
          h('td', {}, [h('input', { type: 'text', value: '34' })]),
          h('td', {}, [h('input', { type: 'text', value: '168' })]),
          h('td', { className: 'sku-preview-cell' }, [
            h('span', { className: 'MaterialModalButton_imgContainer__1jPlq', onClick: () => { skuClicks += 1; } }),
          ]),
        ]),
      ]),
    ]);

    const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?type=add', [
      mainSection,
      skuTable,
      detailSection,
      videoSection,
    ]);

    const pack = {
      core_id: 'tb_989219564050',
      model_code: 'BCT0208',
      folder_name: '示例品牌车前包BCT0208',
      skus: [{ sku_name: '咖啡色', group_price: '168', stock: '34', image_sha256: 'a'.repeat(64) }],
      media: {
        main: [
          { sha256: '1'.repeat(64), filename: 'BCT0208_主图1-1_01.jpg', role: 'main' },
          { sha256: '2'.repeat(64), filename: 'BCT0208_主图1-1_02.jpg', role: 'main' },
        ],
        sku: [{ sha256: 'a'.repeat(64), filename: 'BCT0208_SKU图_01_咖啡色.jpg', role: 'sku' }],
        detail: [
          { sha256: '3'.repeat(64), filename: 'BCT0208_详情图_01.jpg', role: 'detail' },
          { sha256: '4'.repeat(64), filename: 'BCT0208_详情图_02.jpg', role: 'detail' },
          { sha256: '5'.repeat(64), filename: 'BCT0208_详情图_03.jpg', role: 'detail' },
        ],
        video: [{ sha256: '6'.repeat(64), filename: 'BCT0208_视频_1.mp4', role: 'video' }],
      },
    };

    const imgRes = await adapter.injectImagesFromSpace(doc, pack, [], gate, 'pdd:s1');
    assert.equal(imgRes.ok, true);
    assert.equal(imgRes.skipped, true);
    assert.equal(imgRes.alreadyFilled, true);
    assert.equal(mainClicks, 0, '主图数量 2===2 时应直接绕过');
    assert.equal(skuClicks, 0, 'SKU图数量 1===1 时应直接绕过');
    assert.equal(detailClicks, 0, '详情图数量 3===3 时应直接绕过');

    const vidRes = await adapter.injectVideosFromSpace(doc, pack, [], gate, 'pdd:s1');
    assert.equal(vidRes.ok, true);
    assert.equal(vidRes.skipped, true);
    assert.equal(vidRes.alreadyFilled, true);
    assert.equal(videoClicks, 0, '主图视频数量 1===1 时应直接绕过');

    // readbackDiff 也应准确读取主图 2、SKU 1、详情 3、视频 1，零差异
    const diff = adapter.readbackDiff(doc, pack);
    assert.equal(diff.items.find((it) => it.field === 'mainImageCount').status, 'match');
    assert.equal(diff.items.find((it) => it.field === 'skuImageCount').status, 'match');
    assert.equal(diff.items.find((it) => it.field === 'detailImageCount').status, 'match');
    assert.equal(diff.items.find((it) => it.field === 'videoCount').status, 'match');

    // 若资料包期望主图为 3 张（页面只有 2 张），数量不一致则不得绕过，会触发主图点击
    const packMoreMain = {
      ...pack,
      media: {
        ...pack.media,
        main: [
          ...pack.media.main,
          { sha256: '7'.repeat(64), filename: 'BCT0208_主图1-1_03.jpg', role: 'main' },
        ],
      },
    };
    await adapter.injectImagesFromSpace(doc, packMoreMain, [], gate, 'pdd:s1');
    assert.equal(mainClicks, 1, '主图数量 2!==3 时不得绕过，应触发主图选图入口');
    assert.equal(detailClicks, 0, '数量仍一致的详情图依然绕过');
  });

  it('状态与视频映射回归：goods_add 草稿/新建不误报状态待确认、弹窗关闭视频上传成功、截断卡片按 title 识别且已填视频回填完整目录映射', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();

    // 1. goods_add/index?id=xxx（拼多多草稿链接，无 goods_id 与在售徽章）识别为 DRAFT 而非 UNKNOWN（状态待确认）
    const draftDoc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?id=889900', [
      h('h1', { className: 'page-title', text: '发布新商品' }),
    ]);
    const draftCtx = adapter.detectContext(draftDoc, draftDoc.location.href);
    assert.equal(draftCtx.listingState, LISTING_STATE.DRAFT);
    assert.equal(draftCtx.readOnlyLocked, false);

    // 1b. goods_add/index?cat_id=123 无 id 识别为 NEW
    const newDoc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?cat_id=123', [
      h('h1', { className: 'page-title', text: '发布新商品' }),
    ]);
    const newCtx = adapter.detectContext(newDoc, newDoc.location.href);
    assert.equal(newCtx.listingState, LISTING_STATE.NEW);
    assert.equal(newCtx.readOnlyLocked, false);

    // 1c. 含在售/审核中徽章或页头时仍最高优先级锁定只读
    const lockedByHeader = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?id=889901', [
      h('h2', { className: 'header-title', text: '出售中商品' }),
    ]);
    const lockedCtx = adapter.detectContext(lockedByHeader, lockedByHeader.location.href);
    assert.equal(lockedCtx.listingState, LISTING_STATE.ONSALE);
    assert.equal(lockedCtx.readOnlyLocked, true);

    // 2. 素材空间视频卡片 textContent 被省略号截断但 title 完整时，findExistingMaterial 精准命中
    const matDoc = new FakeDocument('https://mms.pinduoduo.com/material/upload', [
      h('span', { 'data-testid': 'current-folder-name', text: '示例品牌车前包BCT0207' }),
      h('div', { className: 'card-wrap' }, [
        h('video', { src: 'https://video.pddpic.com/demo.mp4' }),
        h('span', {
          'data-testid': 'beast-core-ellipsis',
          title: 'BCT0207_主图视频_1.mp4',
          text: 'BCT0207_主图视...',
        }),
      ]),
    ]);
    const foundVideo = adapter.findExistingMaterial(
      matDoc,
      { sha256: 'e'.repeat(64), role: 'video', filename: 'BCT0207_主图视频_1.mp4' },
      { expectedFolder: '示例品牌 > 示例品牌车前包BCT0207', allowAnySubfolder: true },
    );
    assert.ok(foundVideo, '截断文案但带完整 title 的视频卡片应被精准识别');
    assert.equal(foundVideo.remoteName, 'BCT0207_主图视频_1.mp4');

    // 3. 视频上传过程中拼多多自动关闭上传弹窗时，uploadMaterialBatch 正常完成而不超时
    const progressEl = h('div', { role: 'progressbar', text: '正在上传 1/1' });
    const promptEl = h('div', { text: '选择图片/视频' });
    const dialogTitleEl = h('div', { text: '选择文件' });
    const fileInput = h('input', { type: 'file', accept: 'image/*,video/*', multiple: '' });
    const uploadDialog = h('div', { className: 'upload-modal' }, [dialogTitleEl, promptEl, fileInput]);
    const uploadDoc = new FakeDocument('https://mms.pinduoduo.com/material/upload', [
      h('span', { 'data-testid': 'current-folder-name', text: '示例品牌车前包BCT0207' }),
      uploadDialog,
    ]);
    const origVideoDispatch = fileInput.dispatchEvent.bind(fileInput);
    fileInput.dispatchEvent = (ev) => {
      const ret = origVideoDispatch(ev);
      if (ev.type === 'change') {
        // 模拟拼多多切入上传中状态，40ms 后自动关闭上传弹窗
        uploadDialog.children = [dialogTitleEl, progressEl];
        progressEl.parentElement = uploadDialog;
        setTimeout(() => {
          uploadDoc.body.children = uploadDoc.body.children.filter((n) => n !== uploadDialog);
        }, 40);
      }
      return ret;
    };
    const batchRes = await adapter.uploadMaterialBatch(
      uploadDoc,
      [
        {
          sha256: 'e'.repeat(64),
          role: 'video',
          filename: 'BCT0207_主图视频_1.mp4',
          contentType: 'video/mp4',
          base64: Buffer.from('fake-mp4').toString('base64'),
          expectedFolder: '示例品牌 > 示例品牌车前包BCT0207',
          allowAnySubfolder: true,
        },
      ],
      gate,
      'pdd:s1',
      { pollIntervalMs: 20, settleMs: 25, enterObserveMs: 120, timeoutMs: 1000 },
    );
    assert.equal(batchRes.ok, true, `弹窗自动关闭应判定视频上传成功: ${batchRes.reason || ''}`);
    assert.equal(batchRes.items.length, 1);

    // 4. 发布页主图视频已存在（alreadyFilled）但本地缺映射时，返回带完整目录路径的 matchedMappings 供回填
    const pubDoc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?cat_id=123', [
      h('div', { id: 'basic.carousel_video' }, [
        h('div', { className: 'MaterialModalButton_v2_imgContainer__v1' }, [
          h('video', { src: 'https://v/1.mp4' }),
        ]),
      ]),
    ]);
    const packWithFullFolder = {
      core_id: 'tb_1095085661339',
      model_code: 'BCT0207',
      folder_name: '示例品牌 > 示例品牌车前包BCT0207',
      skus: [],
      media: {
        video: [{ sha256: 'e'.repeat(64), filename: 'BCT0207_主图视频_1.mp4', role: 'video' }],
      },
    };
    const vidBackfill = await adapter.injectVideosFromSpace(pubDoc, packWithFullFolder, [], gate, 'pdd:s1');
    assert.equal(vidBackfill.ok, true);
    assert.equal(vidBackfill.alreadyFilled, true);
    assert.equal(vidBackfill.matchedMappings.length, 1);
    assert.equal(vidBackfill.matchedMappings[0].sha256, 'e'.repeat(64));
    assert.equal(vidBackfill.matchedMappings[0].folderName, '示例品牌 > 示例品牌车前包BCT0207');
  });

  it('主图视频尺寸不合适：弹窗卡片被置灰禁选或被拼多多过滤隐藏时明确报错原因，绝不误判为已选', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();
    const sha = 'f'.repeat(64);

    // 场景 A：拼多多主图视频弹窗显示该视频卡片，但标注「尺寸不符」且复选框禁用
    const disabledCard = h('div', { 'data-testid': 'picker-asset-item', 'data-filename': 'BCT0208_主图视频_1.mp4' }, [
      h('input', { type: 'checkbox', disabled: true }),
      h('span', { text: 'BCT0208_主图视频_1.mp4 尺寸不符' }),
    ]);
    const disabledModal = h('div', { 'data-testid': 'material-picker-modal' }, [
      disabledCard,
      h('button', { 'data-testid': 'picker-confirm-btn', text: '确认' }),
    ]);
    const docDisabled = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?cat_id=123', [
      h('button', { 'data-testid': 'open-video-picker', text: '视频空间' }),
      disabledModal,
    ]);
    const packDisabled = {
      core_id: 'tb_bct0208',
      model_code: 'BCT0208',
      folder_name: '示例品牌 > 示例品牌车前包BCT0208',
      skus: [],
      media: {
        video: [{ sha256: sha, filename: 'BCT0208_主图视频_1.mp4', role: 'video', width: 720, height: 1280 }],
      },
    };
    const resA = await adapter.injectVideosFromSpace(
      docDisabled,
      packDisabled,
      [{ sha256: sha, role: 'video', folder_name: '示例品牌 > 示例品牌车前包BCT0208', remote_name: 'BCT0208_主图视频_1.mp4' }],
      gate,
      'pdd:s1',
    );
    assert.equal(resA.ok, false, '被拼多多置灰禁选的视频卡片绝不能误算作成功选中');
    assert.match(resA.reason, /尺寸不符/);
    assert.match(resA.reason, /1:1 或 16:9/);

    // 场景 B：拼多多主图视频弹窗直接隐藏不合规的 9:16 竖屏视频，仅露出其他合规视频
    const otherVideoCard = h('div', { 'data-testid': 'picker-asset-item', 'data-filename': 'BCT0207_主图视频_1.mp4' }, [
      h('input', { type: 'checkbox' }),
      h('span', { text: 'BCT0207_主图视频_1.mp4' }),
    ]);
    const filteredModal = h('div', { 'data-testid': 'material-picker-modal' }, [
      otherVideoCard,
      h('button', { 'data-testid': 'picker-confirm-btn', text: '确认' }),
    ]);
    const docFiltered = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?cat_id=123', [
      h('button', { 'data-testid': 'open-video-picker', text: '视频空间' }),
      filteredModal,
    ]);
    const resB = await adapter.injectVideosFromSpace(
      docFiltered,
      packDisabled,
      [{ sha256: sha, role: 'video', folder_name: '示例品牌 > 示例品牌车前包BCT0208', remote_name: 'BCT0208_主图视频_1.mp4' }],
      gate,
      'pdd:s1',
    );
    assert.equal(resB.ok, false);
    assert.match(resB.reason, /720×1280/);
    assert.match(resB.reason, /自动过滤隐藏/);

    // 场景 C：素材空间页面刚切目录还在转圈（SPIN_spinning）时，scanMaterialFolderAssets 会等待 loading 结束后再读取首屏卡片，不抢跑扫空
    const spinNode = h('div', { className: 'SPIN_spinning_abc', text: '加载中...' });
    const listWrap = h('div', { className: 'material-list' }, [spinNode]);
    const loadingDoc = new FakeDocument('https://mms.pinduoduo.com/material/upload', [
      h('span', { 'data-testid': 'current-folder-name', text: '示例品牌车前包BCT0208' }),
      listWrap,
    ]);
    setTimeout(() => {
      const card = h('div', { className: 'card-item' }, [
        h('img', { src: 'https://img.pddpic.com/1.jpg' }),
        h('span', { 'data-testid': 'beast-core-ellipsis', title: 'BCT0208_主图1-1_01.jpg', text: 'BCT0208_主图1-1_01.jpg' }),
      ]);
      card.parentElement = listWrap;
      listWrap.children = [card];
    }, 35);
    const scanLoaded = await adapter.scanMaterialFolderAssets(loadingDoc, {
      expectedFolder: '示例品牌 > 示例品牌车前包BCT0208',
      allowAnySubfolder: true,
      pageTimeoutMs: 250,
      pollIntervalMs: 15,
    });
    assert.equal(scanLoaded.ok, true);
    assert.equal(scanLoaded.empty, false);
    assert.equal(scanLoaded.items.length, 1, '应等待拼多多 loading 转圈消失后再扫描首屏卡片');
    assert.equal(scanLoaded.items[0].filename, 'BCT0208_主图1-1_01.jpg');
  });

  it('详情图弹窗目录树防误折叠与切目录实效校验：不误折叠已展开「全部文件」、点 label 未生效改点整行、仍停留在「全部文件」时严禁盲搜', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();
    const sha = 'a'.repeat(64);
    const origWindow = globalThis.window;
    const origMouseEvent = globalThis.MouseEvent;

    try {
      globalThis.window = { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', transform: 'none' }) };
      globalThis.MouseEvent = class FakeMouseEvent extends globalThis.Event {
        constructor(type, opts = {}) {
          super(type, opts);
        }
      };

      // 场景 A：嵌套 Beast 树中「全部文件」已展开（含子目录「示例品牌」折叠箭头），点击「全部文件」不得误收起；
      // 且「示例品牌车前包BCT0208」的点击事件绑在 Tree_contentWrapper 整行上（点 Tree_labelWrapper 无效），应自动降级点整行切入成功
      let rootCaretClicks = 0;
      let parentExpanded = false;
      let selectedName = '全部文件';
      const searchBoxQueries = [];
      let modalClosed = false;

      const cardBox = h('div', { className: 'card-box' }, []);
      const renderCardsForFolder = () => {
        if (selectedName === '示例品牌车前包BCT0208') {
          const card = h('div', { 'data-testid': 'picker-asset-item', 'data-filename': 'BCT0208_详情图_01.jpg' }, [
            h('input', { type: 'checkbox' }),
            h('span', { text: 'BCT0208_详情图_01.jpg' }),
          ]);
          card.parentElement = cardBox;
          cardBox.children = [card];
        } else {
          const card = h('div', { 'data-testid': 'picker-asset-item', 'data-filename': 'YJ6HkMt.jpeg' }, [
            h('input', { type: 'checkbox' }),
            h('span', { text: 'YJ6HkMt.jpeg' }),
          ]);
          card.parentElement = cardBox;
          cardBox.children = [card];
        }
      };

      const leafContentRow = h(
        'div',
        {
          className: 'Tree_contentWrapper_5-194-0',
          onClick: () => {
            selectedName = '示例品牌车前包BCT0208';
            rootContentRow.className = 'Tree_contentWrapper_5-194-0';
            leafContentRow.className = 'Tree_contentWrapper_5-194-0 Tree_treeSelected_5-194-0';
            renderCardsForFolder();
          },
        },
        [h('span', { className: 'Tree_labelWrapper_5-194-0', text: '示例品牌车前包BCT0208' })],
      );
      const leafNode = h('div', { 'data-testid': 'beast-core-tree-treeNode', className: 'Tree_treeNode_5-194-0' }, [
        leafContentRow,
      ]);
      const parentChildrenWrap = h('div', { className: 'Tree_children_5-194-0' }, []);
      const parentCaretIcon = h(
        'span',
        {
          className: 'Tree_iconWrapper_5-194-0',
          onClick: () => {
            // 模拟点击箭头展开/收起（且故意不切到 caret-down，验证不会因双击把刚展开的目录又收起）
            parentExpanded = !parentExpanded;
            if (parentExpanded) {
              leafNode.parentElement = parentChildrenWrap;
              parentChildrenWrap.children = [leafNode];
            } else {
              parentChildrenWrap.children = [];
            }
          },
        },
        [h('svg', { 'data-testid': 'beast-core-icon-caret-right' })],
      );
      const parentNode = h('div', { 'data-testid': 'beast-core-tree-treeNode', className: 'Tree_treeNode_5-194-0' }, [
        h('div', { className: 'Tree_contentWrapper_5-194-0' }, [
          parentCaretIcon,
          h('span', { className: 'Tree_labelWrapper_5-194-0', text: '示例品牌' }),
        ]),
        parentChildrenWrap,
      ]);
      const rootContentRow = h('div', { className: 'Tree_contentWrapper_5-194-0 Tree_treeSelected_5-194-0' }, [
        h(
          'span',
          {
            className: 'Tree_iconWrapper_5-194-0',
            onClick: () => {
              rootCaretClicks += 1;
            },
          },
          [h('svg', { 'data-testid': 'beast-core-icon-caret-right' })],
        ),
        h('span', { className: 'Tree_labelWrapper_5-194-0', text: '全部文件' }),
      ]);
      const rootNode = h('div', { 'data-testid': 'beast-core-tree-treeNode', className: 'Tree_treeNode_5-194-0' }, [
        rootContentRow,
        h('div', { className: 'Tree_children_5-194-0' }, [parentNode]),
      ]);
      renderCardsForFolder();

      const searchInp = h('input', { type: 'text', placeholder: '请输入图片名称' });
      const searchBtn = h('button', {
        text: '查询',
        onClick: () => {
          searchBoxQueries.push(searchInp.value);
        },
      });
      const confirmBtn = h('button', {
        'data-testid': 'picker-confirm-btn',
        text: '确认',
        onClick: () => {
          modalClosed = true;
          docA.body.children = docA.body.children.filter((x) => x !== modalA);
        },
      });
      const modalA = h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
        h('div', { 'data-testid': 'beast-core-tree' }, [rootNode]),
        searchInp,
        searchBtn,
        cardBox,
        confirmBtn,
      ]);
      const docA = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?cat_id=123', [
        h('button', {
          'data-testid': 'open-detail-image-picker',
          text: '图片空间上传',
          onClick: () => {
            if (!docA.body.children.includes(modalA)) {
              modalA.parentElement = docA.body;
              docA.body.children.push(modalA);
            }
          },
        }),
      ]);
      const packDetail = {
        core_id: 'tb_989219564050',
        model_code: 'BCT0208',
        folder_name: '示例品牌 > 示例品牌车前包BCT0208',
        skus: [],
        media: {
          detail: [{ sha256: sha, filename: 'BCT0208_详情图_01.jpg', role: 'detail' }],
        },
      };
      const resA = await adapter.injectImagesFromSpace(
        docA,
        packDetail,
        [{ sha256: sha, role: 'detail', folder_name: '示例品牌 > 示例品牌车前包BCT0208', remote_name: 'BCT0208_详情图_01.jpg' }],
        gate,
        'pdd:s1',
      );
      assert.equal(rootCaretClicks, 0, '已展开的「全部文件」根节点严禁被误点收起');
      assert.equal(parentExpanded, true, '父目录「示例品牌」展开后绝不能被二次点击重新收起');
      assert.equal(selectedName, '示例品牌车前包BCT0208', '点 label 未生效时应自动改点整行切入目标目录');
      assert.equal(resA.ok, true, `切入目录后应成功选中详情图: ${resA.reason || ''}`);
      assert.equal(resA.injected.detail, 1);
      assert.equal(modalClosed, true);

      // 场景 B：目标目录节点在树中可见，但点击后高亮仍死锁停留在「全部文件」时，必须立即中止并报明原因，绝不在「全部文件」里盲搜
      let blindSearchCount = 0;
      const stuckRoot = h('div', { 'data-testid': 'beast-core-tree-treeNode', className: 'Tree_treeNode_5-194-0 Tree_treeSelected_5-194-0' }, [
        h('span', { className: 'Tree_labelWrapper_5-194-0', text: '全部文件' }),
      ]);
      const stuckLeaf = h('div', { 'data-testid': 'beast-core-tree-treeNode', className: 'Tree_treeNode_5-194-0' }, [
        h('span', { className: 'Tree_labelWrapper_5-194-0', text: '示例品牌车前包BCT0208' }),
      ]);
      const stuckSearchBtn = h('button', {
        text: '查询',
        onClick: () => {
          blindSearchCount += 1;
        },
      });
      const modalB = h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
        h('div', { 'data-testid': 'beast-core-tree' }, [stuckRoot, stuckLeaf]),
        h('input', { type: 'text', placeholder: '请输入图片名称' }),
        stuckSearchBtn,
        h('button', {
          text: '取消',
          onClick: () => {
            docB.body.children = docB.body.children.filter((x) => x !== modalB);
          },
        }),
      ]);
      const docB = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?cat_id=123', [
        h('button', {
          'data-testid': 'open-detail-image-picker',
          text: '图片空间上传',
          onClick: () => {
            if (!docB.body.children.includes(modalB)) {
              modalB.parentElement = docB.body;
              docB.body.children.push(modalB);
            }
          },
        }),
      ]);
      const resB = await adapter.injectImagesFromSpace(
        docB,
        packDetail,
        [{ sha256: sha, role: 'detail', folder_name: '示例品牌 > 示例品牌车前包BCT0208', remote_name: 'BCT0208_详情图_01.jpg' }],
        gate,
        'pdd:s1',
      );
      assert.equal(resB.ok, false);
      assert.equal(blindSearchCount, 0, '未真正切入目标目录时严禁在「全部文件」里触发盲搜');
      const detailStep = resB.steps.find((s) => s.role === 'detail');
      assert.match(detailStep.reason, /已找到目录节点但点击切换未生效/);
      assert.match(detailStep.reason, /全部文件/);
    } finally {
      globalThis.window = origWindow;
      globalThis.MouseEvent = origMouseEvent;
    }
  });

  it('详情图多轮补选与防少选伪成功：单次勾选上限自动分轮补齐 23/23、缺图严禁报绿完成、且剔除文本卡片误计数', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();
    const origWindow = globalThis.window;
    const origMouseEvent = globalThis.MouseEvent;

    try {
      globalThis.window = {
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', transform: 'none' }),
      };
      globalThis.MouseEvent = class FakeMouseEvent extends globalThis.Event {
        constructor(type, opts = {}) {
          super(type, opts);
        }
      };

      // 场景 A：23 张详情图，拼多多弹窗单次最多只允许选 16 张（第 17 张点击拒绝勾选且底部显示 已选 16/16），
      // 应自动第 1 轮确认 16 张、第 2 轮仅补选剩余 7 张，最终全部 23 张无重复落地
      const detailAssets = Array.from({ length: 23 }, (_, idx) => {
        const num = String(idx + 1).padStart(2, '0');
        return {
          sha256: `${num}${'b'.repeat(62)}`,
          filename: `BCT0208_详情图_${num}.jpg`,
          role: 'detail',
        };
      });
      const detailMappings = detailAssets.map((a) => ({
        sha256: a.sha256,
        role: 'detail',
        folder_name: '示例品牌 > 示例品牌车前包BCT0208',
        remote_name: a.filename,
      }));
      const confirmedFilenames = [];
      let modalOpenRounds = 0;
      let activeModal = null;
      const counterHeader = h('div', { className: 'quick_decoration_header', text: '快捷编辑 已上传 1/50 张' });
      const textOnlyBlock = h('div', { className: 'text-card' }, [h('span', { text: '文本暂无预览' })]);

      const openCappedModal = () => {
        modalOpenRounds += 1;
        const roundSelected = [];
        const footerCounter = h('span', { className: 'selected-counter', text: '已选 0/16' });
        const cards = detailAssets.map((asset) => {
          const cb = h('input', { type: 'checkbox' });
          const card = h('div', { 'data-testid': 'picker-asset-item', 'data-filename': asset.filename }, [
            cb,
            h('span', { text: asset.filename }),
          ]);
          cb._onClick = () => {
            if (cb.checked) return;
            if (roundSelected.length >= 16) {
              // 模拟拼多多单次最多选 16 张限制：第 17 张拒绝勾上
              return;
            }
            cb.checked = true;
            card.className = 'CAD_beastCardChecked';
            roundSelected.push(asset.filename);
            footerCounter.textContent = `已选 ${roundSelected.length}/16`;
          };
          return card;
        });
        const confirmBtn = h('button', {
          'data-testid': 'picker-confirm-btn',
          text: '确认',
          onClick: () => {
            confirmedFilenames.push(...roundSelected);
            counterHeader.textContent = `快捷编辑 已上传 ${1 + confirmedFilenames.length}/50 张`;
            docA.body.children = docA.body.children.filter((x) => x !== activeModal);
            activeModal = null;
          },
        });
        activeModal = h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
          h('div', { 'data-testid': 'beast-core-tree' }, [
            h('div', {
              'data-testid': 'beast-core-tree-treeNode',
              className: 'Tree_treeNode_5-194-0 Tree_treeSelected_5-194-0',
            }, [h('span', { className: 'Tree_labelWrapper_5-194-0', text: '示例品牌车前包BCT0208' })]),
          ]),
          ...cards,
          h('div', { className: 'MDL_footer' }, [footerCounter, confirmBtn]),
        ]);
        activeModal.parentElement = docA.body;
        docA.body.children.push(activeModal);
      };

      const docA = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?cat_id=123', [
        counterHeader,
        textOnlyBlock,
        h('button', {
          'data-testid': 'open-detail-image-picker',
          text: '图片空间上传',
          onClick: openCappedModal,
        }),
      ]);

      const pack23 = {
        core_id: 'tb_989219564050',
        model_code: 'BCT0208',
        folder_name: '示例品牌 > 示例品牌车前包BCT0208',
        skus: [],
        media: { detail: detailAssets },
      };

      const resA = await adapter.injectImagesFromSpace(docA, pack23, detailMappings, gate, 'pdd:s1');
      assert.equal(modalOpenRounds, 2, '单次 16 张上限时应自动分 2 轮补齐 23 张详情图');
      assert.equal(confirmedFilenames.length, 23, '2 轮合计应正好确认 23 张且零重复');
      assert.equal(new Set(confirmedFilenames).size, 23, '绝不重复勾选第一轮已选过的图片');
      assert.equal(resA.ok, true, `23/23 全部落地后应返回成功: ${resA.steps?.[0]?.reason || ''}`);
      assert.equal(resA.injected.detail, 23);

      // 同时验证 readbackDiff 扣除「文本暂无预览」卡片后精确读出 23 张（而非 24 张）
      const diffA = adapter.readbackDiff(docA, pack23);
      assert.equal(diffA.items.find((it) => it.field === 'detailImageCount').actual, '23');
      assert.equal(diffA.items.find((it) => it.field === 'detailImageCount').status, 'match');

      // 场景 B：目标 3 张详情图，但拼多多空间里只有前 2 张存在，第 3 张缺失 → 严禁报绿完成，必须返回 ok: false 并指出缺失张数与示例
      const partialAssets = detailAssets.slice(0, 3);
      const partialMappings = detailMappings.slice(0, 3);
      let partialModal = null;
      const docB = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?cat_id=123', [
        h('button', {
          'data-testid': 'open-detail-image-picker',
          text: '图片空间上传',
          onClick: () => {
            const existingCards = partialAssets.slice(0, 2).map((asset) => {
              const cb = h('input', { type: 'checkbox' });
              const card = h('div', { 'data-testid': 'picker-asset-item', 'data-filename': asset.filename }, [
                cb,
                h('span', { text: asset.filename }),
              ]);
              cb._onClick = () => {
                cb.checked = true;
                card.className = 'CAD_beastCardChecked';
              };
              return card;
            });
            partialModal = h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
              h('div', { 'data-testid': 'beast-core-tree' }, [
                h('div', {
                  'data-testid': 'beast-core-tree-treeNode',
                  className: 'Tree_treeNode_5-194-0 Tree_treeSelected_5-194-0',
                }, [h('span', { className: 'Tree_labelWrapper_5-194-0', text: '示例品牌车前包BCT0208' })]),
              ]),
              ...existingCards,
              h('button', {
                'data-testid': 'picker-confirm-btn',
                text: '确认',
                onClick: () => {
                  docB.body.children = docB.body.children.filter((x) => x !== partialModal);
                },
              }),
              h('button', {
                text: '取消',
                onClick: () => {
                  docB.body.children = docB.body.children.filter((x) => x !== partialModal);
                },
              }),
            ]);
            partialModal.parentElement = docB.body;
            docB.body.children.push(partialModal);
          },
        }),
      ]);
      const pack3 = { ...pack23, media: { detail: partialAssets } };
      const resB = await adapter.injectImagesFromSpace(docB, pack3, partialMappings, gate, 'pdd:s1');
      assert.equal(resB.ok, false, '仅选到 2/3 张时绝不能伪报绿色成功');
      const detailStepB = resB.steps.find((s) => s.role === 'detail');
      assert.equal(detailStepB.needsHuman, true);
      assert.match(detailStepB.reason, /仅注入 2\/3 张/);
      assert.match(detailStepB.reason, /BCT0208_详情图_03\.jpg/);
    } finally {
      globalThis.window = origWindow;
      globalThis.MouseEvent = origMouseEvent;
    }
  });

  it('同型号跨目录严格隔离：同名子目录按完整父路径定位、等待异步刷新不选旧目录同名脏卡片、且禁用全局搜索', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();
    const origWindow = globalThis.window;
    const origMouseEvent = globalThis.MouseEvent;

    try {
      globalThis.window = {
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', transform: 'none' }),
      };
      globalThis.MouseEvent = class FakeMouseEvent extends globalThis.Event {
        constructor(type, opts = {}) {
          super(type, opts);
        }
      };

      const sha = '1'.repeat(64);
      const pickedUrls = [];
      const searchQueries = [];
      let brandBExpanded = false;
      let activeModal = null;

      const makeCard = (fname, url) => {
        const cb = h('input', { type: 'checkbox' });
        const card = h('div', { 'data-testid': 'picker-asset-item', 'data-filename': fname }, [
          h('img', { src: url }),
          cb,
          h('span', { text: fname }),
        ]);
        cb._onClick = () => {
          cb.checked = true;
          card.className = 'CAD_beastCardChecked';
          pickedUrls.push(url);
        };
        return card;
      };

      const openModal = () => {
        const cardBox = h('div', { className: 'card-box' }, []);
        const mountCards = (list) => {
          for (const c of list) c.parentElement = cardBox;
          cardBox.children = list;
        };
        // 初始停留在「品牌A > BCT0208」，首屏含与品牌B完全同名的 BCT0208_主图1-1_01.jpeg
        mountCards([makeCard('BCT0208_主图1-1_01.jpeg', 'https://img.pddpic.com/brandA_old_01.jpeg')]);

        const leafAContent = h('div', { className: 'Tree_contentWrapper Tree_treeSelected' }, [
          h('span', { className: 'Tree_labelWrapper', text: 'BCT0208' }),
        ]);
        const leafANode = h('div', { 'data-testid': 'beast-core-tree-treeNode', className: 'Tree_treeNode' }, [leafAContent]);
        const brandANode = h('div', { 'data-testid': 'beast-core-tree-treeNode', className: 'Tree_treeNode' }, [
          h('div', { className: 'Tree_contentWrapper' }, [h('span', { className: 'Tree_labelWrapper', text: '品牌A' })]),
          h('div', { className: 'Tree_children' }, [leafANode]),
        ]);

        const leafBContent = h(
          'div',
          {
            className: 'Tree_contentWrapper',
            onClick: () => {
              leafAContent.className = 'Tree_contentWrapper';
              leafBContent.className = 'Tree_contentWrapper Tree_treeSelected';
              // 模拟真实接口延迟 180ms 才替换为品牌B卡片（期间 DOM 仍挂着品牌A同名旧卡片）
              setTimeout(() => {
                mountCards([makeCard('BCT0208_主图1-1_01.jpeg', 'https://img.pddpic.com/brandB_new_01.jpeg')]);
              }, 180);
            },
          },
          [h('span', { className: 'Tree_labelWrapper', text: 'BCT0208' })],
        );
        const leafBNode = h('div', { 'data-testid': 'beast-core-tree-treeNode', className: 'Tree_treeNode' }, [leafBContent]);
        const brandBChildren = h('div', { className: 'Tree_children' }, []);
        const brandBCaret = h(
          'span',
          {
            className: 'Tree_iconWrapper',
            onClick: () => {
              brandBExpanded = true;
              leafBNode.parentElement = brandBChildren;
              brandBChildren.children = [leafBNode];
            },
          },
          [h('svg', { 'data-testid': 'beast-core-icon-caret-right' })],
        );
        const brandBNode = h('div', { 'data-testid': 'beast-core-tree-treeNode', className: 'Tree_treeNode' }, [
          h('div', { className: 'Tree_contentWrapper' }, [
            brandBCaret,
            h('span', { className: 'Tree_labelWrapper', text: '品牌B' }),
          ]),
          brandBChildren,
        ]);
        const rootNode = h('div', { 'data-testid': 'beast-core-tree-treeNode', className: 'Tree_treeNode' }, [
          h('div', { className: 'Tree_contentWrapper' }, [h('span', { className: 'Tree_labelWrapper', text: '全部文件' })]),
          h('div', { className: 'Tree_children' }, [brandANode, brandBNode]),
        ]);

        const searchInp = h('input', { type: 'text', placeholder: '请输入图片名称' });
        const searchBtn = h('button', {
          text: '查询',
          onClick: () => {
            searchQueries.push(searchInp.value);
            // 若误触发全局搜索，返回品牌A旧图排在前面
            mountCards([
              makeCard('BCT0208_主图1-1_01.jpeg', 'https://img.pddpic.com/brandA_old_01.jpeg'),
              makeCard('BCT0208_主图1-1_01.jpeg', 'https://img.pddpic.com/brandB_new_01.jpeg'),
            ]);
          },
        });
        const confirmBtn = h('button', {
          'data-testid': 'picker-confirm-btn',
          text: '确认',
          onClick: () => {
            doc.body.children = doc.body.children.filter((x) => x !== activeModal);
            activeModal = null;
          },
        });

        activeModal = h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
          h('div', { 'data-testid': 'beast-core-tree' }, [rootNode]),
          searchInp,
          searchBtn,
          cardBox,
          confirmBtn,
        ]);
        activeModal.parentElement = doc.body;
        doc.body.children.push(activeModal);
      };

      const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?cat_id=123', [
        h('button', { 'data-testid': 'open-main-image-picker', text: '图片空间上传', onClick: openModal }),
      ]);
      const pack = {
        core_id: 'tb_brand_b',
        model_code: 'BCT0208',
        folder_name: '品牌B > BCT0208',
        media: { main: [{ sha256: sha, filename: 'BCT0208_主图1-1_01.jpg', role: 'main' }] },
      };

      // 故意不提供 remote_url，验证仅凭完整目录锁 + 等待刷新即可零串图
      const res = await adapter.injectImagesFromSpace(
        doc,
        pack,
        [{ sha256: sha, role: 'main', folder_name: '品牌B > BCT0208', remote_name: 'BCT0208_主图1-1_01.jpeg' }],
        gate,
        'pdd:s1',
      );
      assert.equal(brandBExpanded, true, '绝不能因品牌A下已有同名 BCT0208 而跳过展开品牌B');
      assert.deepEqual(searchQueries, [], '已锁定目录后严禁触发全局搜索');
      assert.equal(res.ok, true, res.steps?.[0]?.reason || '');
      assert.deepEqual(pickedUrls, ['https://img.pddpic.com/brandB_new_01.jpeg'], '必须等待品牌B异步卡片落地后选中品牌B图片');
    } finally {
      globalThis.window = origWindow;
      globalThis.MouseEvent = origMouseEvent;
    }
  });

  it('同型号不同目录名禁用型号模糊兜底、区分 .v1/.v2、缺失父目录或重名歧义一律中止，且绝不回退全局搜索', async () => {
    const adapter = createPddAdapter();
    const { gate } = createFakeGate();
    const sha = '2'.repeat(64);
    const makeTreeNode = (label, children = [], { selected = false, title = '' } = {}) => {
      const labelAttrs = { className: 'Tree_labelWrapper', text: label };
      if (title) labelAttrs.title = title;
      const labelSpan = h('span', labelAttrs);
      const content = h('div', { className: `Tree_contentWrapper${selected ? ' Tree_treeSelected' : ''}` }, [
        labelSpan,
      ]);
      const body = [content];
      if (children.length > 0) body.push(h('div', { className: 'Tree_children' }, children));
      return {
        node: h('div', { 'data-testid': 'beast-core-tree-treeNode', className: 'Tree_treeNode' }, body),
        content,
        label: labelSpan,
      };
    };

    const runWithModal = async (folderName, buildModal, { role = 'main', mappings = [] } = {}) => {
      let modal = null;
      const doc = new FakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?cat_id=123', [
        h('button', {
          'data-testid': role === 'video' ? 'open-video-picker' : 'open-main-image-picker',
          text: '打开空间',
          onClick: () => {
            modal = buildModal(() => {
              doc.body.children = doc.body.children.filter((x) => x !== modal);
            });
            modal.parentElement = doc.body;
            doc.body.children.push(modal);
          },
        }),
      ]);
      const asset = role === 'video'
        ? { sha256: sha, filename: 'BCT0208_主图视频_1.mp4', role: 'video' }
        : { sha256: sha, filename: 'BCT0208_主图1-1_01.jpg', role: 'main' };
      const pack = {
        core_id: 'tb_iso',
        model_code: 'BCT0208',
        folder_name: folderName,
        media: role === 'video' ? { video: [asset] } : { main: [asset] },
      };
      return role === 'video'
        ? adapter.injectVideosFromSpace(doc, pack, mappings, gate, 'pdd:s1')
        : adapter.injectImagesFromSpace(doc, pack, mappings, gate, 'pdd:s1');
    };

    // 场景 1：锁定「品牌B > 品牌B车前包BCT0208」不存在（已改名/删除），绝不能按型号 BCT0208 模糊误进「品牌A > 品牌A车前包BCT0208」
    let wrongClicks = 0;
    const res1 = await runWithModal('品牌B > 品牌B车前包BCT0208', (close) => {
      const wrongLeaf = makeTreeNode('品牌A车前包BCT0208');
      wrongLeaf.label._onClick = () => { wrongClicks += 1; };
      const brandA = makeTreeNode('品牌A', [wrongLeaf.node]);
      const brandB = makeTreeNode('品牌B', [makeTreeNode('品牌B其他包RK999').node]);
      const root = makeTreeNode('全部文件', [brandA.node, brandB.node], { selected: true });
      return h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
        h('div', { 'data-testid': 'beast-core-tree' }, [root.node]),
        h('div', { 'data-testid': 'picker-asset-item', 'data-filename': 'BCT0208_主图1-1_01.jpeg' }, [h('input', { type: 'checkbox' })]),
        h('button', { text: '取消', onClick: close }),
      ]);
    });
    assert.equal(res1.ok, false);
    assert.equal(wrongClicks, 0, '已锁定目录缺失时严禁模糊点击其他同型号目录');
    assert.match(res1.steps[0].reason, /未能在图片空间目录树定位到目标目录/);

    // 场景 2：缺失父目录「不存在品牌 > BCT0208」时严禁跳过父目录误选「品牌A > BCT0208」
    const res2 = await runWithModal('不存在品牌 > BCT0208', (close) => {
      const brandA = makeTreeNode('品牌A', [makeTreeNode('BCT0208').node]);
      const root = makeTreeNode('全部文件', [brandA.node], { selected: true });
      return h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
        h('div', { 'data-testid': 'beast-core-tree' }, [root.node]),
        h('button', { text: '取消', onClick: close }),
      ]);
    });
    assert.equal(res2.ok, false);
    assert.match(res2.steps[0].reason, /不存在品牌 > BCT0208/);

    // 场景 3：.v1 与 .v2 后缀目录必须严格区分（绝不误用 stripFileExt 剥离 .v1/.v2）
    let pickedVer = '';
    const res3 = await runWithModal('示例品牌 > BCT0208.v2', (close) => {
      const cardBox = h('div', {}, []);
      const v1 = makeTreeNode('BCT0208.v1');
      const v2 = makeTreeNode('BCT0208.v2');
      v1.label._onClick = () => {
        pickedVer = 'v1';
        root.content.className = 'Tree_contentWrapper';
        v1.content.className = 'Tree_contentWrapper Tree_treeSelected';
      };
      v2.label._onClick = () => {
        pickedVer = 'v2';
        root.content.className = 'Tree_contentWrapper';
        v2.content.className = 'Tree_contentWrapper Tree_treeSelected';
        const cb = h('input', { type: 'checkbox', onClick: () => { cb.checked = true; } });
        cardBox.children = [h('div', { 'data-testid': 'picker-asset-item', 'data-filename': 'BCT0208_主图1-1_01.jpeg' }, [cb])];
      };
      const parent = makeTreeNode('示例品牌', [v1.node, v2.node]);
      const root = makeTreeNode('全部文件', [parent.node], { selected: true });
      return h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
        h('div', { 'data-testid': 'beast-core-tree' }, [root.node]),
        cardBox,
        h('button', { 'data-testid': 'picker-confirm-btn', text: '确认', onClick: close }),
      ]);
    });
    assert.equal(res3.ok, true);
    assert.equal(pickedVer, 'v2');

    // 场景 4：已锁定目录内缺少目标文件时，严禁回退全局搜索把其他目录同名图拉进来
    let fallbackSearchCalls = 0;
    const res4 = await runWithModal('品牌B > BCT0208', (close) => {
      const leafB = makeTreeNode('BCT0208', [], { selected: true });
      const brandB = makeTreeNode('品牌B', [leafB.node]);
      const root = makeTreeNode('全部文件', [brandB.node]);
      const cardBox = h('div', {}, [h('div', { text: '该分组暂无文件' })]);
      return h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
        h('div', { 'data-testid': 'beast-core-tree' }, [root.node]),
        h('input', { type: 'text', placeholder: '请输入图片名称' }),
        h('button', {
          text: '查询',
          onClick: () => {
            fallbackSearchCalls += 1;
            cardBox.children = [h('div', { 'data-testid': 'picker-asset-item', 'data-filename': 'BCT0208_主图1-1_01.jpeg' }, [h('input', { type: 'checkbox' })])];
          },
        }),
        cardBox,
        h('button', { text: '取消', onClick: close }),
      ]);
    });
    assert.equal(res4.ok, false);
    assert.equal(fallbackSearchCalls, 0);
    assert.match(res4.steps[0].reason, /已禁用全局搜索以防同型号跨目录串图/);

    // 场景 5：单段目录名存在多个同名子目录（歧义）与未锁定占位目录命中多个同型号目录，均必须中止
    const res5a = await runWithModal('BCT0208', (close) => {
      const root = makeTreeNode('全部文件', [
        makeTreeNode('品牌A', [makeTreeNode('BCT0208').node]).node,
        makeTreeNode('品牌B', [makeTreeNode('BCT0208').node]).node,
      ], { selected: true });
      return h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
        h('div', { 'data-testid': 'beast-core-tree' }, [root.node]),
        h('button', { text: '取消', onClick: close }),
      ]);
    });
    assert.equal(res5a.ok, false);
    assert.match(res5a.steps[0].reason, /多个同名目录/);
    assert.match(res5a.steps[0].reason, /品牌A > BCT0208/);
    assert.match(res5a.steps[0].reason, /品牌B > BCT0208/);

    const res5b = await runWithModal('BCT0208_tb_989219564050', (close) => {
      const root = makeTreeNode('全部文件', [
        makeTreeNode('品牌A', [makeTreeNode('品牌A车前包BCT0208').node]).node,
        makeTreeNode('品牌B', [makeTreeNode('品牌B车前包BCT0208').node]).node,
      ], { selected: true });
      return h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
        h('div', { 'data-testid': 'beast-core-tree' }, [root.node]),
        h('button', { text: '取消', onClick: close }),
      ]);
    });
    assert.equal(res5b.ok, false);
    assert.match(res5b.steps[0].reason, /多个包含型号「BCT0208」的目录/);

    // 场景 5c：扁平列表中存在两个完全同名目录节点时，同样必须识别为歧义中止（绝不因 Set 去重漏判）
    const res5c = await runWithModal('BCT0208', (close) =>
      h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
        h('div', { 'data-testid': 'beast-core-tree' }, [
          makeTreeNode('BCT0208').node,
          makeTreeNode('BCT0208').node,
        ]),
        h('button', { text: '取消', onClick: close }),
      ]),
    );
    assert.equal(res5c.ok, false);
    assert.match(res5c.steps[0].reason, /多个同名目录/);

    // 场景 6：残留历史搜索词时先清空并在树被重置后重新锁定原目标目录
    let clearedAndRelocked = false;
    const res6 = await runWithModal('品牌B > BCT0208', (close) => {
      const cardBox = h('div', {}, []);
      const leafB = makeTreeNode('BCT0208', [], { selected: true });
      const brandB = makeTreeNode('品牌B', [leafB.node]);
      const root = makeTreeNode('全部文件', [brandB.node]);
      const inp = h('input', { type: 'text', placeholder: '请输入图片名称', value: '旧搜索词' });
      leafB.label._onClick = () => {
        root.content.className = 'Tree_contentWrapper';
        leafB.content.className = 'Tree_contentWrapper Tree_treeSelected';
        clearedAndRelocked = true;
        const cb = h('input', { type: 'checkbox', onClick: () => { cb.checked = true; } });
        cardBox.children = [h('div', { 'data-testid': 'picker-asset-item', 'data-filename': 'BCT0208_主图1-1_01.jpeg' }, [cb])];
      };
      return h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
        h('div', { 'data-testid': 'beast-core-tree' }, [root.node]),
        inp,
        h('button', {
          text: '查询',
          onClick: () => {
            if (!inp.value) {
              // 模拟清空搜索导致树高亮重置回「全部文件」
              leafB.content.className = 'Tree_contentWrapper';
              root.content.className = 'Tree_contentWrapper Tree_treeSelected';
            }
          },
        }),
        cardBox,
        h('button', { 'data-testid': 'picker-confirm-btn', text: '确认', onClick: close }),
      ]);
    });
    assert.equal(res6.ok, true);
    assert.equal(clearedAndRelocked, true);

    // 场景 6b（P0-5）：存在 beast-core-tree 容器但节点为空时，绝不跌入全局搜索分支
    let globalSearchTriggered = false;
    const res6b = await runWithModal('品牌B > BCT0208', (close) => {
      const inp = h('input', { type: 'text', placeholder: '请输入图片名称', value: '' });
      return h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
        h('div', { 'data-testid': 'beast-core-tree' }, []),
        inp,
        h('button', {
          text: '查询',
          onClick: () => {
            globalSearchTriggered = true;
          },
        }),
        h('button', { text: '取消', onClick: close }),
      ]);
    });
    assert.equal(res6b.ok, false);
    assert.equal(globalSearchTriggered, false, '检测到目录树容器时严禁回退全局搜索');

    // 场景 6c（P1-高）：ensureMaterialFolder 在多级面包屑下按完整路径校验，不误判不一致也不重复建夹
    let createFolderClicked = false;
    const multiBreadDoc = new FakeDocument('https://mms.pinduoduo.com/material/list', [
      h('div', { className: 'breadcrumb' }, [
        h('span', { text: '全部文件' }),
        h('span', { text: '品牌A' }),
        h('span', { text: 'BCT0208' }),
      ]),
      h('button', {
        text: '新建文件夹',
        onClick: () => {
          createFolderClicked = true;
        },
      }),
    ]);
    const ensureMulti = await adapter.ensureMaterialFolder(multiBreadDoc, '品牌A > BCT0208', gate, 'pdd:test');
    assert.equal(ensureMulti.ok, true);
    assert.equal(ensureMulti.created, false);
    assert.equal(createFolderClicked, false, '已在目标多级目录时绝不触发新建嵌套文件夹');

    // 场景 7：无目录树弹窗按优先级 1（remoteUrl 路径）优先于同名卡片，且精确 stem（_1）优先于包含（_10）
    const pickedFromFlat = [];
    const res7 = await runWithModal(
      '示例品牌车前包BCT0208',
      (close) => {
        const mk = (fname, url) => {
          const cb = h('input', {
            type: 'checkbox',
            onClick: () => {
              cb.checked = true;
              pickedFromFlat.push(url);
            },
          });
          return h('div', { 'data-testid': 'picker-asset-item', 'data-filename': fname }, [
            h('img', { src: url }),
            cb,
          ]);
        };
        return h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
          mk('BCT0208_主图1-1_010.jpeg', 'https://img.pddpic.com/ten.jpeg'),
          mk('BCT0208_主图1-1_01.jpeg', 'https://img.pddpic.com/wrong_old.jpeg'),
          mk('BCT0208_主图1-1_01.jpeg', 'https://img.pddpic.com/right_new.jpeg'),
          h('button', { 'data-testid': 'picker-confirm-btn', text: '确认', onClick: close }),
        ]);
      },
      {
        mappings: [
          {
            local_sha256: sha,
            role: 'main',
            folder_name: '示例品牌车前包BCT0208',
            remote_name: 'BCT0208_主图1-1_01.jpeg',
            remote_url: 'https://img.pddpic.com/right_new.jpeg?imageView2/2/w/200',
          },
        ],
      },
    );
    assert.equal(res7.ok, true);
    assert.deepEqual(pickedFromFlat, ['https://img.pddpic.com/right_new.jpeg']);

    // 场景 7b：无 remote_url 时精确 stem（_01）优先于 _010，且 _01 缺失时绝不误抢 _010
    const res7b = await runWithModal('示例品牌车前包BCT0208', (close) => {
      const cb = h('input', { type: 'checkbox', onClick: () => { cb.checked = true; } });
      return h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
        h('div', { 'data-testid': 'picker-asset-item', 'data-filename': 'BCT0208_主图1-1_010.jpeg' }, [cb]),
        h('button', { 'data-testid': 'picker-confirm-btn', text: '确认', onClick: close }),
      ]);
    });
    assert.equal(res7b.ok, false, '_01 缺失时绝不能误选 _010');

    // 场景 7c：无目录树弹窗使用占位目录且存在多张含同型号卡片时，绝不能把卡片 span 误判为多目录歧义
    const res7c = await runWithModal('BCT0208_tb_989219564050', (close) => {
      const cb1 = h('input', { type: 'checkbox', onClick: () => { cb1.checked = true; } });
      const cb2 = h('input', { type: 'checkbox', onClick: () => { cb2.checked = true; } });
      return h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
        h('div', { 'data-testid': 'picker-asset-item', 'data-filename': 'BCT0208_主图1-1_01.jpeg' }, [
          cb1,
          h('span', { text: 'BCT0208_主图1-1_01.jpeg' }),
        ]),
        h('div', { 'data-testid': 'picker-asset-item', 'data-filename': 'BCT0208_主图1-1_02.jpeg' }, [
          cb2,
          h('span', { text: 'BCT0208_主图1-1_02.jpeg' }),
        ]),
        h('button', { 'data-testid': 'picker-confirm-btn', text: '确认', onClick: close }),
      ]);
    });
    assert.equal(res7c.ok, true);

    // 场景 8：单层扁平视频空间（全部文件直接包裹单级子目录）与省略号 title 目录名精确匹配（含 title 挂在父节点）
    const res8 = await runWithModal(
      '示例品牌 > 示例品牌超长车前包目录BCT0208新款',
      (close) => {
        const vidLeaf = makeTreeNode('示例品牌超长车前包...', [], { selected: true });
        vidLeaf.content.setAttribute('title', '示例品牌超长车前包目录BCT0208新款');
        const root = makeTreeNode('全部文件', [vidLeaf.node]);
        const cb = h('input', { type: 'checkbox', onClick: () => { cb.checked = true; } });
        return h('div', { 'data-testid': 'material-picker-modal', role: 'dialog' }, [
          h('div', { 'data-testid': 'beast-core-tree' }, [root.node]),
          h('div', { 'data-testid': 'picker-asset-item', 'data-filename': 'BCT0208_主图视频_1.mp4' }, [cb]),
          h('button', { 'data-testid': 'picker-confirm-btn', text: '确认', onClick: close }),
        ]);
      },
      { role: 'video' },
    );
    assert.equal(res8.ok, true);

    // 场景 9：checkMaterialFolder 严格校验完整多级路径（含根级单层 BCT0208 vs 品牌B > BCT0208，以及前导「全部文件」）
    const matDocA = new FakeDocument('https://mms.pinduoduo.com/goods/material/list', [
      h('div', { className: 'breadcrumb' }, [
        h('span', { text: '全部文件' }),
        h('span', { text: '>' }),
        h('span', { text: '品牌A' }),
        h('span', { text: '>' }),
        h('span', { text: 'BCT0208' }),
      ]),
    ]);
    const strictCheck = adapter.checkMaterialFolder(matDocA, '品牌B > BCT0208', { allowAnySubfolder: false });
    assert.equal(strictCheck.ok, false);
    assert.match(strictCheck.reason, /品牌A > BCT0208/);
    assert.match(strictCheck.reason, /品牌B > BCT0208/);
    assert.equal(
      adapter.checkMaterialFolder(matDocA, '全部文件 > 品牌A > BCT0208', { allowAnySubfolder: false }).ok,
      true,
    );
    const matDocRootLeaf = new FakeDocument('https://mms.pinduoduo.com/goods/material/list', [
      h('div', { className: 'breadcrumb' }, [
        h('span', { text: '全部文件' }),
        h('span', { text: '>' }),
        h('span', { text: 'BCT0208' }),
      ]),
    ]);
    assert.equal(
      adapter.checkMaterialFolder(matDocRootLeaf, '品牌B > BCT0208', { allowAnySubfolder: false }).ok,
      false,
    );
  });
});

// ==================== 5. 淘宝/千牛适配器（Priority 2）测试 ====================
describe('TbAdapter (Priority 2 — 千牛) — 只读锁、目录门禁、#sell-field-sku 填充与回执', () => {
  const tbPack = {
    core_id: 'core_tb01',
    folder_name: 'RH-M12_tb01',
    title: '示例品牌 RH-M12 千牛专属版风扇',
    model_code: 'RH-M12',
    item_num: 'RH-M12',
    skus: [{ sku_name: '标准白', price: '75.0', stock: '50', merchant_code: 'TB-M12-W' }],
    main_images: [{ sha256: '1'.repeat(64), filename: 'tb_main.jpg', role: 'main' }],
    detail_images: [],
    videos: [],
  };

  it('在售商品锁定只读，拒绝写入', async () => {
    const adapter = createTbAdapter();
    const { gate } = createFakeGate();
    const doc = new FakeDocument('https://item.upload.taobao.com/sell/v2/publish.htm?itemId=667788&saleStatus=onsale', [
      h('span', { 'data-testid': 'item-status', text: '出售中' }),
    ]);
    const ctx = adapter.detectContext(doc, doc.location.href);
    assert.equal(ctx.readOnlyLocked, true);
    assert.equal((await adapter.fillBasic(doc, tbPack, gate, 'tb:s1')).locked, true);
  });

  it('根目录拦截 + #sell-field-sku L1 填充 + Diff + itemId/dbDraftId 回执 + 零自动上架', async () => {
    const adapter = createTbAdapter();
    const { gate } = createFakeGate({ randomValues: [0] });

    const matDoc = new FakeDocument('https://sucai.wangpu.taobao.com/', [
      h('span', { 'data-testid': 'current-folder-name', text: '全部图片' }),
    ]);
    assert.equal(adapter.checkMaterialFolder(matDoc, tbPack.folder_name).isRoot, true);

    const forbidGoLive = h('button', { text: '立即上架' });
    const forbidSubmit = h('button', { text: '提交宝贝信息' });
    const mainBox = h('div', { id: 'sell-field-images' });
    const doc = new FakeDocument('https://item.upload.taobao.com/sell/v2/publish.htm?itemId=112233&dbDraftId=DB4455', [
      h('span', { 'data-testid': 'item-status', text: '草稿' }),
      h('div', { id: 'title' }, [h('input', {})]),
      h('input', { 'data-testid': 'attr-model-input' }),
      h('input', { 'data-testid': 'attr-itemnum-input' }),
      h('div', { id: 'sell-field-sku' }, [
        h('tbody', {}, [
          h('tr', {}, [
            h('input', { 'data-field': 'price' }),
            h('input', { 'data-field': 'stock' }),
            h('input', { 'data-field': 'merchant_code' }),
          ]),
        ]),
      ]),
      h('button', { 'data-testid': 'open-main-image-picker', text: '图片空间' }),
      h('div', { 'data-testid': 'material-picker-modal' }, [
        h('div', { 'data-testid': 'picker-asset-item', 'data-remote-id': 'tb_r1' }),
        h('button', {
          'data-testid': 'picker-confirm-btn',
          text: '确定',
          onClick: () => mainBox.append(h('img', { 'data-testid': 'main-image-thumb', src: 'tb_r1' })),
        }),
      ]),
      mainBox,
      forbidGoLive,
      forbidSubmit,
    ]);

    assert.equal((await adapter.fillBasic(doc, tbPack, gate, 'tb:s1')).ok, true);
    assert.equal((await adapter.fillSkus(doc, tbPack, gate, 'tb:s1')).ok, true);
    assert.equal(gate.getMetrics('tb:s1').last10sCount, 0);

    const imgRes = await adapter.injectImagesFromSpace(
      doc,
      tbPack,
      [{ local_sha256: '1'.repeat(64), remote_id: 'tb_r1', role: 'main' }],
      gate,
      'tb:s1',
    );
    assert.equal(imgRes.ok, true);
    assert.equal(adapter.readbackDiff(doc, tbPack).ok, true);

    const receipt = adapter.extractReceipt(doc, doc.location.href);
    assert.equal(receipt.itemId, '112233');
    assert.equal(receipt.dbDraftId, 'DB4455');
    assert.equal(forbidGoLive.clickCount, 0);
    assert.equal(forbidSubmit.clickCount, 0);
  });

  it('实测 DOM 回归（千牛 sell-field-title / p-20000~1 / p-13021751 / outerId / 动态表头 SKU / +创建规格提示）', async () => {
    const adapter = createTbAdapter();
    const { gate } = createFakeGate();

    const titleInput = h('input', { type: 'text', placeholder: '最多允许输入30个汉字（60字符）' });
    const shoppingTitleInput = h('input', { type: 'text', placeholder: '最多输入30字符（15个汉字）' });
    const brandSearchInput = h('input', { type: 'text', value: '' });
    const modelInput = h('input', { type: 'text', name: 'p-20000~1', placeholder: '请输入', value: 'BCT0212' });
    const itemNumInput = h('input', { type: 'text', name: 'p-13021751', placeholder: '请输入', value: '' });
    const outerIdInput = h('input', { type: 'text', value: '' });
    const singlePriceInput = h('input', { type: 'text', value: '' });
    const singleQtyInput = h('input', { type: 'text', value: '1' });

    const docCollapsed = new FakeDocument(
      'https://item.upload.taobao.com/sell/v2/publish.htm?catId=50010621&fromAIPublish=true',
      [
        h('div', { id: 'sell-field-title' }, [titleInput]),
        h('div', { id: 'sell-field-shopping_title' }, [shoppingTitleInput]),
        h('div', { id: 'sell-field-catProp' }, [
          h('div', { id: 'sell-field-p-20000', className: 'sell-component-item-prop-item' }, [
            h('div', { id: 'struct-p-20000', text: 'DemoBrand/示例品牌' }, [brandSearchInput]),
          ]),
          h('div', { id: 'sell-field-p-20000~1', className: 'sell-component-item-prop-item', text: '*型号7/42' }, [
            h('div', { id: 'struct-p-20000~1' }, [modelInput]),
          ]),
          h('div', { id: 'sell-field-p-13021751', className: 'sell-component-item-prop-item', text: '货号0/128' }, [
            h('div', { id: 'struct-p-13021751' }, [itemNumInput]),
          ]),
        ]),
        h('div', { id: 'sell-field-sku' }, [
          h('button', { className: 'next-btn', text: '+ 创建规格' }),
        ]),
        h('div', { id: 'sell-field-price' }, [singlePriceInput]),
        h('div', { id: 'struct-quantity' }, [singleQtyInput]),
        h('div', { id: 'sell-field-outerId' }, [outerIdInput]),
      ],
    );

    const bctPack = {
      core_id: 'tb_989219564050',
      folder_name: 'BCT0208_tb_989219564050',
      title: '示例品牌折叠大行小布自行车包折叠车头包前把包自行车挂包骑行包',
      brand_info: { kind: 'brand', name: '示例品牌', publish_name: 'DemoBrand/示例品牌', mode: 'write' },
      model_code: 'BCT0208',
      skus: [
        { sku_name: '咖啡色', price: '168', stock: '43', merchant_code: 'BCT0208AA' },
        { sku_name: '慵懒黑', price: '168', stock: '23', merchant_code: 'BCT0208BB' },
      ],
    };

    const basicRes = await adapter.fillBasic(docCollapsed, bctPack, gate, 'tb:s2');
    assert.equal(basicRes.ok, true);
    assert.equal(titleInput.value, bctPack.title);
    assert.equal(shoppingTitleInput.value, ''); // 绝不误填导购标题
    assert.equal(brandSearchInput.value, ''); // 已预选匹配，不破坏 Fusion Select 搜索框
    assert.equal(modelInput.value, 'BCT0208');
    assert.equal(itemNumInput.value, 'BCT0208');
    assert.equal(outerIdInput.value, 'BCT0208');

    // 抽屉未弹出时（无 .sku-decouple-drawer），多 SKU 严禁误填顶层一口价，并返回 needsHuman
    const collapsedSkuRes = await adapter.fillSkus(docCollapsed, bctPack, gate, 'tb:s2');
    assert.equal(collapsedSkuRes.ok, false);
    assert.equal(collapsedSkuRes.needsHuman, true);
    assert.match(collapsedSkuRes.reason, /sku-decouple-drawer/);
    assert.equal(singlePriceInput.value, '');

    // 真实千牛新版 SKU 全链路：点「+ 创建规格」→ 切「单层展示」→ 失焦提交规格并解锁「+」→「确认创建」→ 14列虚拟表头写入价库与商家编码（不误写条形码）
    const skuSection = h('div', { id: 'sell-field-sku' });
    const builtRowInputs = [];
    const docRealNewSku = new FakeDocument('https://item.upload.taobao.com/sell/v2/publish.htm?catId=50010621', [
      h('div', { id: 'qn_header' }, [
        h('span', { className: 'UserArea_shopName__3xGhm', text: 'DemoBrand示例品牌骑行馆' }),
      ]),
      h('div', { id: 'sell-field-title' }, [h('input', { type: 'text', value: bctPack.title })]),
      skuSection,
    ]);

    const addBtn = h('button', { className: 'next-btn add', disabled: 'disabled', text: '' });
    addBtn.disabled = true;
    const specListUl = h('ul', { className: 'sell-color-item-container' }, [addBtn]);
    const specInputs = [];
    const appendSpecInput = () => {
      const inp = h('input', { type: 'text', placeholder: '输入规格', value: '' });
      const origDispatch = inp.dispatchEvent.bind(inp);
      inp.dispatchEvent = (ev) => {
        const res = origDispatch(ev);
        if ((ev.type === 'blur' || ev.type === 'focusout') && String(inp.value || '').trim()) {
          addBtn.disabled = false;
          addBtn.attributes.delete('disabled');
        }
        return res;
      };
      specInputs.push(inp);
      const li = h('li', { className: 'sell-component-common-sale-props-option-item has-upload-img' }, [inp]);
      specListUl.children.splice(specListUl.children.length - 1, 0, li);
      li.parentElement = specListUl;
      return inp;
    };
    addBtn._onClick = () => {
      if (addBtn.disabled) return;
      addBtn.disabled = true;
      addBtn.setAttribute('disabled', 'disabled');
      appendSpecInput();
    };

    const singleLayerRadio = h('input', { type: 'radio', className: 'next-radio-input' });
    const singleLayerLabel = h('label', { className: 'next-radio-wrapper', text: '单层展示·自定义填写规格' }, [
      singleLayerRadio,
    ]);
    singleLayerLabel._onClick = () => {
      singleLayerLabel.className = 'next-radio-wrapper checked';
      singleLayerRadio.checked = true;
      if (specInputs.length === 0) appendSpecInput();
    };
    const layeredLabel = h('label', { className: 'next-radio-wrapper checked', text: '分层展示·选择标准属性构建规格' }, [
      h('input', { type: 'radio', className: 'next-radio-input' }),
    ]);

    const confirmCreateBtn = h('button', {
      className: 'next-btn next-btn-primary',
      text: '确认创建',
      onClick: () => {
        const headers = [
          'SKU搜索主图', '商品规格', '价格', '数量', 'SKU分类', '容量',
          '包体外观尺寸', '净重', '颜色', '商家编码', '商品条形码', 'SKU搜索标题', '是否上架', '操作',
        ];
        const headerBar = h(
          'div',
          { className: 'sell-o-info' },
          headers.map((text) =>
            h('div', { className: 'sell-sku-table-header-common-new' }, [
              h('p', { className: 'sell-sku-cell-text-content short', text }),
            ]),
          ),
        );
        const tbody = h('tbody', {});
        // 故意倒序渲染行，验证按 textarea 规格名对齐
        for (const specVal of specInputs.map((i) => i.value).filter(Boolean).reverse()) {
          const priceInp = h('input', { type: 'text', value: '' });
          const qtyInp = h('input', { type: 'text', value: '0' });
          const codeInp = h('input', { type: 'text', value: '' });
          const barcodeInp = h('input', { type: 'text', value: '' });
          builtRowInputs.push({ specVal, priceInp, qtyInp, codeInp, barcodeInp });
          tbody.append(
            h('tr', { className: 'sku-table-row' }, [
              h('td', { className: 'sell-sku-cell sell-sku-cell-image' }),
              h('td', { className: 'sell-sku-cell is-sale-prop sell-sku-cell-skuUniqueTitle' }, [
                h('textarea', { value: specVal }),
              ]),
              h('td', { className: 'sell-sku-cell sell-sku-cell-money' }, [priceInp]),
              h('td', { className: 'sell-sku-cell sell-sku-cell-positiveNumber' }, [qtyInp]),
              h('td', { className: 'sell-sku-cell' }),
              h('td', { className: 'sell-sku-cell' }),
              h('td', { className: 'sell-sku-cell' }),
              h('td', { className: 'sell-sku-cell' }),
              h('td', { className: 'sell-sku-cell' }),
              h('td', { className: 'sell-sku-cell sell-sku-cell-input' }, [codeInp]),
              h('td', { className: 'sell-sku-cell sell-sku-cell-input' }, [barcodeInp]),
              h('td', { className: 'sell-sku-cell' }),
              h('td', { className: 'sell-sku-cell' }),
              h('td', { className: 'sell-sku-cell' }),
            ]),
          );
        }
        skuSection.append(headerBar);
        skuSection.append(h('table', { className: 'sell-sku-inner-table-new sell-sku-body-table' }, [tbody]));
        drawerEl.hidden = true;
      },
    });

    const drawerEl = h('div', { className: 'next-drawer sku-decouple-drawer', hidden: true }, [
      h('div', { className: 'drawer-title', text: '设置' }),
      h('div', { className: 'select-mode' }, [singleLayerLabel, layeredLabel]),
      specListUl,
      confirmCreateBtn,
    ]);
    const createSpecTrigger = h('button', {
      className: 'next-btn next-medium next-btn-normal',
      text: '+ 创建规格',
      onClick: () => {
        drawerEl.hidden = false;
      },
    });
    skuSection.append(createSpecTrigger);
    docRealNewSku.body.append(drawerEl);

    const ctxReal = adapter.detectContext(docRealNewSku, docRealNewSku.location.href);
    assert.equal(ctxReal.shopName, 'DemoBrand示例品牌骑行馆');

    const realSkuRes = await adapter.fillSkus(docRealNewSku, bctPack, gate, 'tb:s2');
    assert.equal(realSkuRes.ok, true);
    assert.deepEqual(realSkuRes.addedSpecs, ['咖啡色', '慵懒黑']);
    assert.equal(realSkuRes.filledRows, 2);

    const blackRow = builtRowInputs.find((r) => r.specVal === '慵懒黑');
    const coffeeRow = builtRowInputs.find((r) => r.specVal === '咖啡色');
    assert.equal(blackRow.priceInp.value, '168');
    assert.equal(blackRow.qtyInp.value, '23');
    assert.equal(blackRow.codeInp.value, 'BCT0208BB');
    assert.equal(blackRow.barcodeInp.value, ''); // 绝不误填商品条形码
    assert.equal(coffeeRow.priceInp.value, '168');
    assert.equal(coffeeRow.qtyInp.value, '43');
    assert.equal(coffeeRow.codeInp.value, 'BCT0208AA');
    assert.equal(coffeeRow.barcodeInp.value, '');

    // 展开 SKU 表格后，即使单元格 input 无 data-field/name，也能按表头列位 + 规格名精准写入
    const r1Price = h('input', { type: 'text' });
    const r1Stock = h('input', { type: 'text' });
    const r1Code = h('input', { type: 'text' });
    const r2Price = h('input', { type: 'text' });
    const r2Stock = h('input', { type: 'text' });
    const r2Code = h('input', { type: 'text' });
    const docExpanded = new FakeDocument('https://item.upload.taobao.com/sell/v2/publish.htm?catId=50010621', [
      h('div', { id: 'sell-field-title' }, [h('input', { type: 'text', value: bctPack.title })]),
      h('div', { id: 'sell-field-sku' }, [
        h('table', {}, [
          h('thead', {}, [
            h('tr', {}, [
              h('th', { text: '颜色分类' }),
              h('th', { text: '价格(元)' }),
              h('th', { text: '数量(件)' }),
              h('th', { text: '商家编码' }),
            ]),
          ]),
          h('tbody', {}, [
            h('tr', {}, [
              h('td', { text: '慵懒黑' }),
              h('td', {}, [r1Price]),
              h('td', {}, [r1Stock]),
              h('td', {}, [r1Code]),
            ]),
            h('tr', {}, [
              h('td', { text: '咖啡色' }),
              h('td', {}, [r2Price]),
              h('td', {}, [r2Stock]),
              h('td', {}, [r2Code]),
            ]),
          ]),
        ]),
      ]),
    ]);

    const expandedSkuRes = await adapter.fillSkus(docExpanded, bctPack, gate, 'tb:s2');
    assert.equal(expandedSkuRes.ok, true);
    assert.equal(expandedSkuRes.filledRows, 2);
    // 即使页面行顺序与资料包相反，仍按规格名对齐写入
    assert.equal(r1Price.value, '168');
    assert.equal(r1Stock.value, '23');
    assert.equal(r1Code.value, 'BCT0208BB');
    assert.equal(r2Price.value, '168');
    assert.equal(r2Stock.value, '43');
    assert.equal(r2Code.value, 'BCT0208AA');
  });

  it('实测 DOM 回归（旺铺素材中心 sucai.wangpu.taobao.com：面包屑门禁、文件夹/图片卡片隔离、#drop-zoom 批量上传与 data-picture 回读）', async () => {
    const adapter = createTbAdapter();
    const { gate } = createFakeGate();

    // 1. 根目录「全部图片」必须拦截；空目录 .itemListBox-kong 可正确识别
    const rootDoc = new FakeDocument('https://sucai.wangpu.taobao.com/#/?_k=1', [
      h('div', { className: 'con-header-bread' }, [
        h('div', { className: 'next-breadcrumb' }, [
          h('div', { className: 'next-breadcrumb-item' }, [
            h('a', { className: 'next-breadcrumb-text activated', title: '全部图片', text: '全部图片' }),
          ]),
        ]),
      ]),
    ]);
    assert.equal(adapter.checkMaterialFolder(rootDoc, 'BCT0208').isRoot, true);

    const emptySubDoc = new FakeDocument('https://sucai.wangpu.taobao.com/#/?_k=2', [
      h('div', { className: 'con-header-bread' }, [
        h('div', { className: 'next-breadcrumb-item' }, [
          h('a', { className: 'next-breadcrumb-text', title: '全部图片', text: '全部图片' }),
        ]),
        h('div', { className: 'next-breadcrumb-item' }, [
          h('span', { className: 'next-breadcrumb-text activated', title: 'BCT0208', text: 'BCT0208' }),
        ]),
      ]),
      h('div', { className: 'itemListBox-kong' }, [
        h('p', { className: 'itemListBox-kong-dec', text: '这里空空的，没有找到图片' }),
      ]),
    ]);
    assert.equal(adapter.checkMaterialFolder(emptySubDoc, 'BCT0208').ok, true);
    assert.equal(adapter.isMaterialFolderEmpty(emptySubDoc), true);

    // 2. 子目录内含文件夹卡片 + 图片卡片，扫描跳过文件夹卡片，且批量上传跳过 .aa 并走 #drop-zoom + drop-confirm
    const blockMid = h('div', { className: 'block-mid' }, [
      // 文件夹卡片（绝不能误认成图片）
      h('div', { className: 'block-mid-lis' }, [
        h('div', { className: 'mid-lis-img' }, [
          h('div', { className: 'dragging', 'data-picturecategoryid': '9001' }),
        ]),
        h('div', { className: 'mid-lis-name', title: '子目录A' }, [h('span', { className: 'name', text: '子目录A' })]),
      ]),
    ]);

    const hiddenAaInput = h('input', { type: 'file' });
    const dropZoomInput = h('input', {
      type: 'file',
      accept: 'image/jpeg,image/png',
      multiple: 'multiple',
    });
    dropZoomInput.multiple = true;

    const upDialog = h('div', { className: 'next-dialog up-dialog up-pic-dialog', hidden: true }, [
      h('div', { className: 'opt-bar' }, [
        h('span', { className: 'next-select-inner', text: 'BCT0208' }),
      ]),
      h('div', { id: 'drop-zoom' }, [
        h('div', { className: 'moxie-shim moxie-shim-html5' }, [dropZoomInput]),
      ]),
      h('div', { className: 'drop-footer' }, [
        h('button', {
          className: 'drop-confirm',
          text: '确定',
          onClick: () => {
            // 模拟上传完成后列表刷新出带 data-picture JSON 的图片卡片
            blockMid.append(
              h('div', { className: 'block-mid-lis' }, [
                h('div', { className: 'mid-lis-img' }, [
                  h('div', {
                    className: 'dragging',
                    'data-pictureid': '77889901',
                    'data-picture': JSON.stringify({
                      pictureId: 77889901,
                      name: 'BCT0208_主图1-1_01.jpg',
                      fullUrl: 'https://img.alicdn.com/bct0208_01.jpg',
                    }),
                  }),
                ]),
                h('div', { className: 'mid-lis-name', title: 'BCT0208_主图1-1_01.jpg' }, [
                  h('span', { className: 'name', text: 'BCT0208_主图1-1_01.jpg' }),
                ]),
              ]),
            );
            upDialog.hidden = true;
          },
        }),
      ]),
    ]);

    const matDoc = new FakeDocument('https://sucai.wangpu.taobao.com/#/?_k=3', [
      h('div', { className: 'con-header-bread' }, [
        h('div', { className: 'next-breadcrumb-item' }, [
          h('a', { className: 'next-breadcrumb-text', title: '全部图片', text: '全部图片' }),
        ]),
        h('div', { className: 'next-breadcrumb-item' }, [
          h('span', { className: 'next-breadcrumb-text activated', title: 'BCT0208', text: 'BCT0208' }),
        ]),
      ]),
      h('div', { className: 'aa' }, [hiddenAaInput]),
      h('div', {
        className: 'itemList-head-btn-item',
        text: '上传',
        onClick: () => {
          upDialog.hidden = false;
        },
      }),
      blockMid,
    ]);

    // 扫描时不应包含文件夹卡片
    const preScan = await adapter.scanMaterialFolderAssets(matDoc, { expectedFolder: 'BCT0208' });
    assert.equal(preScan.ok, true);
    assert.equal(preScan.items.length, 0);

    // 点击上传按钮才把弹窗挂入 DOM，验证自动打开弹窗与批量注入
    matDoc.querySelector('.itemList-head-btn-item')._onClick = () => {
      matDoc.body.append(upDialog);
      upDialog.hidden = false;
    };

    const batchRes = await adapter.uploadMaterialBatch(
      matDoc,
      [
        {
          sha256: 'a'.repeat(64),
          filename: 'BCT0208_主图1-1_01.jpg',
          role: 'main',
          base64: Buffer.from('fake-jpg').toString('base64'),
          contentType: 'image/jpeg',
          expectedFolder: 'BCT0208',
        },
      ],
      gate,
      'tb:s3',
      { expectedFolder: 'BCT0208' },
    );
    assert.equal(batchRes.ok, true);
    assert.equal(batchRes.processedCount, 1);
    assert.equal(hiddenAaInput.files.length, 0); // 绝不误注入 .aa 隐藏 input
    assert.equal(dropZoomInput.files.length, 1);
    assert.equal(batchRes.items[0].remoteId, '77889901');
    assert.equal(batchRes.items[0].remoteUrl, 'https://img.alicdn.com/bct0208_01.jpg');
  });

  it('实测 DOM 回归（千牛视频空间 qn.taobao.com/home.htm/sucai-video/home：manifest 匹配、店名提取、根目录/回收站门禁、建夹、扫描与弹窗视频上传）', async () => {
    const manifest = JSON.parse(await fs.readFile(path.join(EXT_ROOT, 'manifest.json'), 'utf8'));
    const matEntry = manifest.content_scripts.find((c) => (c.js || []).includes('content/publish/material_bar.js'));
    assert.ok(matEntry?.matches?.includes('https://qn.taobao.com/home.htm/sucai-video*'));

    const adapter = createTbAdapter();
    const { gate } = createFakeGate();
    const videoUrl = 'https://qn.taobao.com/home.htm/sucai-video/home?spm=a21dvs.23580594.0.0.3f062c1bOu9WdA';

    // 1. 店铺名提取剥离隐藏下拉菜单文案，且 detectContext 标记 mediaScope = 'video'
    const shopNameNode = h('div', { className: 'shopName--x6nyUylx', text: 'Rhinowalk犀牛漫步骑行馆' }, [
      h('div', { className: 'dialogHide--KaCVTHFs', text: '账号信息店铺信息页面设置退出当前账号' }),
    ]);
    shopNameNode.childNodes = [
      { nodeType: 3, textContent: 'Rhinowalk犀牛漫步骑行馆' },
      { nodeType: 1, textContent: '账号信息店铺信息页面设置退出当前账号' },
    ];
    const makeMenuOpt = (id, label, selected = false) =>
      h(
        'li',
        {
          role: 'option',
          id: String(id),
          className: `next-menu-item next-nav-item ${selected ? 'next-selected ' : ''}Menu_treeItem__1McsW`,
        },
        [
          h('div', { className: 'next-menu-item-inner' }, [
            h('span', { className: 'next-menu-item-text', 'aria-selected': selected ? 'true' : 'false' }, [
              h('span', { text: label }),
            ]),
          ]),
        ],
      );

    // 2. 根目录「全部」「未分组」与「回收站」均严格拦截
    for (const badFolder of ['全部', '未分组']) {
      const badDoc = new FakeDocument(videoUrl, [
        shopNameNode,
        h('div', { id: 'qn-sucai-app' }, [
          h('ul', { role: 'listbox', className: 'next-menu Menu_tree__8eD-h' }, [makeMenuOpt(0, badFolder, true)]),
          h('nav', { 'aria-label': 'Breadcrumb' }, [
            h('ul', { className: 'next-breadcrumb' }, [
              h('li', { className: 'next-breadcrumb-item' }, [
                h('span', { className: 'next-breadcrumb-text activated', text: badFolder }),
              ]),
            ]),
          ]),
        ]),
      ]);
      const ctx = adapter.detectContext(badDoc, videoUrl);
      assert.equal(ctx.pageType, 'material');
      assert.equal(ctx.mediaScope, 'video');
      assert.equal(ctx.shopName, 'Rhinowalk犀牛漫步骑行馆');
      assert.equal(ctx.shopId, 'Rhinowalk犀牛漫步骑行馆');
      assert.equal(adapter.checkMaterialFolder(badDoc, 'BYM0101').isRoot, true);
    }

    const trashDoc = new FakeDocument(videoUrl, [
      h('div', { id: 'qn-sucai-app' }, [
        h('ul', { role: 'listbox', className: 'next-menu Menu_tree__8eD-h' }, [makeMenuOpt(1292292687, 'BYM0101', true)]),
        h('nav', { 'aria-label': 'Breadcrumb' }, [
          h('ul', { className: 'next-breadcrumb' }, [
            h('li', { className: 'next-breadcrumb-item' }, [
              h('span', { className: 'next-breadcrumb-text activated', text: '回收站' }),
            ]),
          ]),
        ]),
      ]),
    ]);
    assert.equal(adapter.checkMaterialFolder(trashDoc, 'BYM0101').isRoot, true);

    // 2b. 回收站/未选分组下执行搜索时面包屑「相关‘xxx’的搜索结果」必须拦截；官方分组剥离「官方」徽章；多级路径末级为默认目录也拦截
    const trashSearchDoc = new FakeDocument(videoUrl, [
      h('div', { id: 'qn-sucai-app' }, [
        h('ul', { role: 'listbox', className: 'next-menu Menu_tree__8eD-h' }, [makeMenuOpt(1292292687, 'BYM0101', false)]),
        h('nav', { 'aria-label': 'Breadcrumb' }, [
          h('ul', { className: 'next-breadcrumb' }, [
            h('li', { className: 'next-breadcrumb-item' }, [
              h('span', { className: 'next-breadcrumb-text activated', text: '相关‘BYM’的搜索结果' }),
            ]),
          ]),
        ]),
      ]),
    ]);
    assert.equal(adapter.checkMaterialFolder(trashSearchDoc, 'BYM0101').isRoot, true);

    const officialDoc = new FakeDocument(videoUrl, [
      h('div', { id: 'qn-sucai-app' }, [
        h('ul', { role: 'listbox', className: 'next-menu Menu_tree__8eD-h' }, [
          h('li', { role: 'option', id: '1289908485', className: 'next-menu-item next-selected Menu_treeItem__1McsW' }, [
            h('span', { className: 'next-menu-item-text', 'aria-selected': 'true' }, [
              h('span', { className: 'OfficeFolderTag_officialFolderBK__Eup2A', text: '官方' }),
              h('span', { text: '官方-客服视频' }),
            ]),
          ]),
        ]),
      ]),
    ]);
    assert.equal(adapter.checkMaterialFolder(officialDoc, '官方-客服视频').currentFolder, '官方-客服视频');

    // 非视频空间 URL 即使存在 Menu_tree__ 也不误判为视频空间，且淘宝图片空间返回 mediaScope === 'image'
    const imgSpaceCtx = adapter.detectContext(
      new FakeDocument('https://qn.taobao.com/home.htm/material', [
        h('div', { id: 'qn-sucai-app' }, [h('ul', { className: 'Menu_tree__8eD-h' }, [])]),
      ]),
      'https://qn.taobao.com/home.htm/material',
    );
    assert.equal(imgSpaceCtx.mediaScope, 'image');

    // 图片空间上传批次拦截视频文件（防止注入 .up-pic-dialog 伪成功并覆写视频映射）
    const imgDocForBlock = new FakeDocument('https://sucai.wangpu.taobao.com/manage.htm', [
      h('div', { className: 'con-header-bread' }, [
        h('span', { className: 'next-breadcrumb-text', text: '全部图片' }),
        h('span', { className: 'next-breadcrumb-text activated', text: 'BYM0101' }),
      ]),
    ]);
    const blockedVidRes = await adapter.uploadMaterialBatch(
      imgDocForBlock,
      [{ filename: 'BYM0101_演示.mp4', role: 'video', mimeType: 'video/mp4', base64: 'AAAA', sha256: 'a'.repeat(64) }],
      gate,
      'tb:test',
      { expectedFolder: 'BYM0101' },
    );
    assert.equal(blockedVidRes.ok, false);
    assert.equal(blockedVidRes.blocked, true);

    // 视频空间选中分组后处于搜索态面包屑时必须 fail-closed 返回空目录；且忽略 SPA 保活残留的 .con-header-bread
    const videoSearchDoc = new FakeDocument(videoUrl, [
      h('div', { className: 'con-header-bread', hidden: true }, [
        h('span', { className: 'next-breadcrumb-text activated', text: 'STALE_IMG_DIR' }),
      ]),
      h('div', { id: 'qn-sucai-app' }, [
        h('div', { className: 'next-breadcrumb' }, [
          h('span', { className: 'next-breadcrumb-text activated', text: '相关‘BYM’的搜索结果' }),
        ]),
        h('ul', { role: 'listbox', className: 'next-menu Menu_tree__8eD-h' }, [makeMenuOpt(1292292687, 'BYM0101', true)]),
      ]),
    ]);
    const searchCheck = adapter.checkMaterialFolder(videoSearchDoc, 'BYM0101');
    assert.equal(searchCheck.ok, false);
    assert.equal(searchCheck.isRoot, true);
    assert.equal(searchCheck.currentFolder, '视频空间根目录');

    // 3. 空目录识别（.VideoList_empty__TScTD + 「暂时没有视频哦」）与多级目标路径取末级匹配
    const emptyDoc = new FakeDocument(videoUrl, [
      h('div', { id: 'qn-sucai-app' }, [
        h('ul', { role: 'listbox', className: 'next-menu Menu_tree__8eD-h' }, [makeMenuOpt(1292292687, 'BYM0101', true)]),
        h('div', { className: 'VideoList_empty__TScTD' }, [h('span', { text: '暂时没有视频哦' })]),
      ]),
    ]);
    assert.equal(adapter.checkMaterialFolder(emptyDoc, 'Rhinowalk > BYM0101').ok, true);
    assert.equal(adapter.isMaterialFolderEmpty(emptyDoc), true);

    // 4. 列表/表格视图（listMode === 'list'）扫描兼容，含审核中行 id 为空时从 nameInfo 提取 ID
    const tableDoc = new FakeDocument(videoUrl, [
      h('div', { id: 'qn-sucai-app' }, [
        h('ul', { role: 'listbox', className: 'next-menu Menu_tree__8eD-h' }, [makeMenuOpt(1292292687, 'BYM0101', true)]),
        h('div', { className: 'next-table-body' }, [
          h('table', {}, [
            h('tr', { className: 'next-table-row', id: '99887766' }, [
              h('td', {}, [
                h('img', { src: 'https://img.alicdn.com/cover_tbl.jpg', alt: 'BYM0101-展示.mp4' }),
                h('p', { className: 'Table_fileName__abc' }, [h('span', { text: 'BYM0101-展示.mp4' })]),
              ]),
            ]),
            h('tr', { className: 'next-table-row', id: '' }, [
              h('td', {}, [
                h('img', { src: 'https://img.alicdn.com/cover_rev.jpg', alt: 'BYM0101-审核中.mp4' }),
                h('div', { className: 'Table_nameInfo__xyz' }, [
                  h('p', { className: 'Table_fileName__abc' }, [h('span', { text: 'BYM0101-审核中.mp4' })]),
                  h('button', { text: 'ID: 77665544' }),
                ]),
              ]),
            ]),
          ]),
        ]),
      ]),
    ]);
    const tableScan = await adapter.scanMaterialFolderAssets(tableDoc, { expectedFolder: 'BYM0101' });
    assert.equal(tableScan.ok, true);
    assert.equal(tableScan.items.length, 2);
    assert.equal(tableScan.items[0].remoteId, '99887766');
    assert.equal(tableScan.items[0].filename, 'BYM0101-展示.mp4');
    assert.equal(tableScan.items[1].remoteId, '77665544');

    // 5. 建夹回归（点「新建文件夹」→「新建文件」弹窗 placeholder="请输入文件名称" → 选中新建分组）
    const menuTree = h('ul', { role: 'listbox', className: 'next-menu Menu_tree__8eD-h' }, [
      makeMenuOpt(0, '全部', true),
    ]);
    const selectOption = (opt) => {
      for (const child of menuTree.children) {
        child.className = 'next-menu-item next-nav-item Menu_treeItem__1McsW';
        const txt = child.querySelector('.next-menu-item-text');
        if (txt) txt.setAttribute('aria-selected', 'false');
      }
      opt.className = 'next-menu-item next-nav-item next-selected Menu_treeItem__1McsW';
      const txt = opt.querySelector('.next-menu-item-text');
      if (txt) txt.setAttribute('aria-selected', 'true');
    };
    const videoListEl = h('div', { className: 'VideoList_list__4rf9w' }, [
      h('div', { className: 'VideoList_videoItem__+R8HI', id: '4286040535128445' }, [
        h('img', {
          src: 'https://img.alicdn.com/bym0101_old.jpg',
          alt: 'BYM0101-车把包展示.mp4',
          title: 'BYM0101-车把包展示.mp4',
        }),
        h('p', { className: 'VideoList_itemTitle__w4NC2' }, [
          h('span', { className: 'VideoList_itemTitleContent__EYPGN', text: 'BYM0101-车把包展示.mp4' }),
        ]),
      ]),
    ]);
    let dialogDirLabel = 'BYM0101';
    let asyncDialogDirTarget = '';
    let uploadOutcome = 'success'; // 'success' | 'check_success' | 'error' | 'identify_error' | 'stuck_uploading' | 'close_early' | 'no_start'
    let nextRemoteId = '5566778899';
    let nextRemoteTitle = 'BYM0101-新主图视频.mp4';
    let activeDialog = null;

    const buildVideoUploadDialog = (docRef) => {
      const boardHost = h('div', { className: 'UploadBoard_uploadBoardFormItem__z9uj4' }, []);
      const mountInitialBoard = () => {
        boardHost.children = [];
        const fileInput = h('input', {
          type: 'file',
          name: 'file',
          accept: '.wmv,.avi,.mov,.mp4,.mkv',
          multiple: '',
        });
        fileInput.multiple = true;
        const origDispatch = fileInput.dispatchEvent.bind(fileInput);
        fileInput.dispatchEvent = (ev) => {
          origDispatch(ev);
          if (ev.type !== 'change' || uploadOutcome === 'no_start') return true;
          const continueBtn = h('button', {
            type: 'button',
            className: 'next-btn next-btn-primary',
            disabled: '',
            text: '继续上传',
            onClick: () => mountInitialBoard(),
          });
          const statusNode = h('div', { className: 'UploadStatus_uploadStatus__KfBmI', text: '等待中' });
          boardHost.children = [
            h('div', { className: 'UploadList_uploadItemListContainer__TPl-I' }, [statusNode, continueBtn]),
          ];
          boardHost.children[0].parentElement = boardHost;
          setTimeout(() => {
            if (uploadOutcome === 'close_early') {
              dlg.hidden = true;
              activeDialog = null;
              return;
            }
            if (uploadOutcome === 'error') {
              statusNode.textContent = '发布失败：编码不支持';
            } else if (uploadOutcome === 'identify_error') {
              statusNode.textContent = '生成封面图中：系统开小差了，请稍后再试';
            } else if (uploadOutcome === 'stuck_uploading') {
              statusNode.textContent = '上传成功';
            } else if (uploadOutcome === 'check_success') {
              statusNode.textContent = '封面图生成完成';
            } else {
              statusNode.textContent = '发布成功';
            }
            continueBtn.attributes.delete('disabled');
            continueBtn.disabled = false;
          }, 15);
          return true;
        };
        const board = h('div', { className: 'VideoUploader_uploadBoard__47jq+' }, [
          h('div', { className: 'next-upload next-upload-dragable' }, [
            h('div', { role: 'application', className: 'next-upload-inner' }, [fileInput]),
          ]),
        ]);
        boardHost.append(board);
      };
      mountInitialBoard();

      const dirEm = h('em', { title: dialogDirLabel, text: dialogDirLabel });
      if (asyncDialogDirTarget) {
        const targetText = asyncDialogDirTarget;
        setTimeout(() => {
          dirEm.setAttribute('title', targetText);
          dirEm.textContent = targetText;
        }, 20);
      }

      const closeBtn = h('button', {
        type: 'button',
        className: 'next-dialog-close',
        'aria-label': '关闭',
        onClick: () => {
          dlg.hidden = true;
          activeDialog = null;
          if (uploadOutcome === 'success' || uploadOutcome === 'check_success') {
            videoListEl.append(
              h('div', { className: 'VideoList_videoItem__+R8HI', id: nextRemoteId }, [
                h('img', {
                  src: 'https://img.alicdn.com/bym0101_new.jpg',
                  alt: nextRemoteTitle,
                  title: nextRemoteTitle,
                }),
                h('p', { className: 'VideoList_itemTitle__w4NC2' }, [
                  h('span', { className: 'VideoList_itemTitleContent__EYPGN', text: nextRemoteTitle }),
                ]),
              ]),
            );
          }
        },
      });
      const dlg = h('div', { role: 'dialog', className: 'next-dialog next-dialog-v2' }, [
        h('div', { className: 'next-dialog-header', text: '视频上传' }),
        h('div', { className: 'Panel_uploadPanel__gpa7q' }, [
          h('span', { className: 'next-select DirSelect_uploadDirSelect__y1OqW' }, [
            h('span', { className: 'next-select-inner' }, [
              h('span', { className: 'next-select-values' }, [dirEm]),
            ]),
          ]),
          boardHost,
        ]),
        closeBtn,
      ]);
      docRef.body.append(dlg);
      activeDialog = dlg;
      return dlg;
    };

    const pageDoc = new FakeDocument(videoUrl, [
      shopNameNode,
      h('div', { id: 'qn-sucai-app' }, [
        menuTree,
        h('div', { className: 'HeadActions_buttons__xVWwF' }, [
          h('button', {
            type: 'button',
            className: 'next-btn next-btn-primary HeadActions_actionButton__Oeg-+',
            text: '新建文件夹',
            onClick: () => {
              const nameInp = h('input', { type: 'text', placeholder: '请输入文件名称' });
              const disabledParent = h('input', { type: 'text', value: '全部' });
              disabledParent.disabled = true;
              const createDlg = h('div', { role: 'dialog', className: 'next-dialog next-dialog-v2' }, [
                h('div', { className: 'next-dialog-header', text: '新建文件' }),
                disabledParent,
                nameInp,
                h('button', {
                  type: 'button',
                  className: 'next-btn next-btn-primary',
                  text: '确定',
                  onClick: () => {
                    const newOpt = makeMenuOpt(1292292687, nameInp.value, false);
                    newOpt._onClick = () => selectOption(newOpt);
                    menuTree.append(newOpt);
                    createDlg.hidden = true;
                  },
                }),
              ]);
              pageDoc.body.append(createDlg);
            },
          }),
          h('button', {
            type: 'button',
            className: 'next-btn next-btn-primary HeadActions_actionButton__Oeg-+',
            text: '上传文件',
            onClick: () => buildVideoUploadDialog(pageDoc),
          }),
        ]),
        videoListEl,
      ]),
    ]);

    // 5b. 多级路径末级为默认目录与超 30 字符目录名均拦截
    const badLeaf = await adapter.ensureMaterialFolder(pageDoc, '品牌 > 默认文件夹', gate, 'tb:v1');
    assert.equal(badLeaf.ok, false);
    assert.equal(badLeaf.blocked, true);

    const tooLong = await adapter.ensureMaterialFolder(pageDoc, 'A'.repeat(31), gate, 'tb:v1');
    assert.equal(tooLong.ok, false);
    assert.match(tooLong.reason, /最多 30 个字符/);

    const ensured = await adapter.ensureMaterialFolder(pageDoc, 'Rhinowalk > BYM0101', gate, 'tb:v1');
    assert.equal(ensured.ok, true);
    assert.equal(ensured.created, true);
    assert.equal(ensured.currentFolder, 'BYM0101');

    // 扫描网格视频卡片
    const gridScan = await adapter.scanMaterialFolderAssets(pageDoc, { expectedFolder: 'BYM0101' });
    assert.equal(gridScan.ok, true);
    assert.equal(gridScan.items.length, 1);
    assert.equal(gridScan.items[0].remoteId, '4286040535128445');
    assert.equal(gridScan.items[0].filename, 'BYM0101-车把包展示.mp4');

    const videoSpec = {
      sha256: 'b'.repeat(64),
      filename: 'BYM0101-新主图视频.mp4',
      role: 'video',
      isVideo: true,
      base64: Buffer.from('fake-mp4').toString('base64'),
      contentType: 'video/mp4',
      expectedFolder: 'BYM0101',
    };

    // 6. 拦截非视频文件
    const imgBlocked = await adapter.uploadMaterialBatch(
      pageDoc,
      [{ sha256: 'c'.repeat(64), filename: 'main_01.jpg', role: 'main', base64: 'ZmFrZQ==', contentType: 'image/jpeg' }],
      gate,
      'tb:v1',
      { expectedFolder: 'BYM0101' },
    );
    assert.equal(imgBlocked.ok, false);
    assert.equal(imgBlocked.blocked, true);

    // 7. 拦截弹窗「上传至」停留在根目录「全部」或目录不一致
    dialogDirLabel = '全部';
    const rootDlgBlocked = await adapter.uploadMaterialBatch(pageDoc, [videoSpec], gate, 'tb:v1', { expectedFolder: 'BYM0101' });
    assert.equal(rootDlgBlocked.ok, false);
    assert.equal(rootDlgBlocked.blocked, true);
    if (activeDialog) {
      activeDialog.hidden = true;
      activeDialog = null;
    }

    dialogDirLabel = 'BYM0102';
    const mismatchDlgBlocked = await adapter.uploadMaterialBatch(pageDoc, [videoSpec], gate, 'tb:v1', { expectedFolder: 'BYM0101' });
    assert.equal(mismatchDlgBlocked.ok, false);
    assert.equal(mismatchDlgBlocked.blocked, true);
    if (activeDialog) {
      activeDialog.hidden = true;
      activeDialog = null;
    }

    // 8. 注入后未进入 UploadList 必须明确报错（绝不静默假成功）
    dialogDirLabel = 'BYM0101';
    uploadOutcome = 'no_start';
    const noStartRes = await adapter.uploadMaterialBatch(pageDoc, [videoSpec], gate, 'tb:v1', { expectedFolder: 'BYM0101' });
    assert.equal(noStartRes.ok, false);
    assert.match(noStartRes.reason, /未检测到千牛视频上传任务启动/);
    if (activeDialog) {
      activeDialog.hidden = true;
      activeDialog = null;
    }

    // 9. UploadList 报错（「发布失败」、无「失败」字的 identify 异常、停留在「上传成功」）均必须判失败，且支持点「继续上传」复位重传
    uploadOutcome = 'error';
    const failRes = await adapter.uploadMaterialBatch(pageDoc, [videoSpec], gate, 'tb:v1', { expectedFolder: 'BYM0101' });
    assert.equal(failRes.ok, false);
    assert.match(failRes.reason, /发布失败/);

    uploadOutcome = 'identify_error';
    const idFailRes = await adapter.uploadMaterialBatch(pageDoc, [videoSpec], gate, 'tb:v1', { expectedFolder: 'BYM0101' });
    assert.equal(idFailRes.ok, false);
    assert.match(idFailRes.reason, /系统开小差了/);

    uploadOutcome = 'stuck_uploading';
    const stuckRes = await adapter.uploadMaterialBatch(pageDoc, [videoSpec], gate, 'tb:v1', { expectedFolder: 'BYM0101' });
    assert.equal(stuckRes.ok, false);

    // 10. 未解锁「继续上传」前弹窗被提前关闭必须判失败（绝不假成功）
    uploadOutcome = 'close_early';
    const earlyCloseRes = await adapter.uploadMaterialBatch(pageDoc, [videoSpec], gate, 'tb:v1', { expectedFolder: 'BYM0101' });
    assert.equal(earlyCloseRes.ok, false);
    assert.match(earlyCloseRes.reason, /完成前已关闭/);

    // 11. 异步 DirSelect（初始「未分组」20ms 后切换为「BYM0101」）+ 正常上传成功并回读 contentId
    dialogDirLabel = '未分组';
    asyncDialogDirTarget = 'BYM0101';
    uploadOutcome = 'success';
    nextRemoteId = '5566778899';
    nextRemoteTitle = 'BYM0101-新主图视频.mp4';
    const okRes = await adapter.uploadMaterialBatch(pageDoc, [videoSpec], gate, 'tb:v1', { expectedFolder: 'BYM0101' });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.processedCount, 1);
    assert.equal(okRes.items[0].remoteId, '5566778899');
    assert.equal(okRes.items[0].remoteName, 'BYM0101-新主图视频.mp4');
    assert.equal(okRes.items[0].remoteUrl, 'https://img.alicdn.com/bym0101_new.jpg');

    // 12. 同名重传优先回读新 contentId（不返回旧卡片 5566778899），且兼容 supportUploadToDir 2.5s 态「封面图生成完成」
    dialogDirLabel = 'BYM0101';
    asyncDialogDirTarget = '';
    uploadOutcome = 'check_success';
    nextRemoteId = '6677889900';
    const reupRes = await adapter.uploadMaterialBatch(pageDoc, [videoSpec], gate, 'tb:v1', { expectedFolder: 'BYM0101' });
    assert.equal(reupRes.ok, true);
    assert.equal(reupRes.items[0].remoteId, '6677889900');

    // 13. 超过 20 字符的视频文件名按 filename.slice(0, 20) 回读真实截断标题与 contentId
    const longName = 'BYM0101-超长车把包户外骑行实拍展示视频.mp4';
    nextRemoteId = '8899001122';
    nextRemoteTitle = longName.slice(0, 20);
    uploadOutcome = 'success';
    const longRes = await adapter.uploadMaterialBatch(
      pageDoc,
      [{ ...videoSpec, sha256: 'd'.repeat(64), filename: longName }],
      gate,
      'tb:v1',
      { expectedFolder: 'BYM0101' },
    );
    assert.equal(longRes.ok, true);
    assert.equal(longRes.items[0].remoteId, '8899001122');
    assert.equal(longRes.items[0].remoteName, longName.slice(0, 20));
  });

  it('实测 DOM 回归（千牛跨域 sucai-selector-ng / videoSelector.htm 选图与选视频端到端桥接）', async () => {
    const { gate } = createFakeGate();

    // 构造模拟跨域图片选图 iframe DOM（sucai-selector-ng）
    const makePicIframeDoc = ({ multiSelect = false } = {}) => {
      const clickedCards = [];
      let confirmed = false;
      const makeCard = (fname, url, rid) => {
        const cb = multiSelect ? h('input', { type: 'checkbox' }) : null;
        if (cb) {
          cb._onClick = () => {
            cb.checked = !cb.checked;
            clickedCards.push(fname);
          };
        }
        const label = h(
          'label',
          {
            onClick: () => {
              if (!multiSelect) clickedCards.push(fname);
            },
          },
          [
            h('div', { className: 'PicList_pic_imgBox__c0HXw' }, [h('img', { src: url, alt: fname })]),
            ...(cb ? [cb] : []),
          ],
        );
        return h('div', { className: 'PicList_pic_background__pGTdV', 'data-remote-id': rid }, [
          label,
          h('div', { className: 'PicList_title_wrap__7URR4' }, [
            h('span', { className: 'PicList_tip_title__aQfti', title: fname, text: fname }),
          ]),
        ]);
      };

      const folderNode = h('div', { className: 'next-tree-node-inner', text: 'BCT0208' });
      folderNode._onClick = () => {
        folderNode.className = 'next-tree-node-inner next-selected';
      };

      const doc = new FakeDocument('https://market.m.taobao.com/app/crs-qn/sucai-selector-ng/index', [
        h('ul', { className: 'next-tree', 'data-ref': 'sucai_tu_selector' }, [
          h('li', { className: 'next-tree-node' }, [
            h('div', { className: 'next-tree-node-inner next-selected', text: '全部图片' }),
          ]),
          h('li', { className: 'next-tree-node' }, [folderNode]),
        ]),
        h('div', { id: 'sucai_tu_selector_scrollWrap' }, [
          makeCard('BCT0208_主图1-1_01.jpg', 'https://img.alicdn.com/m1.jpg', 'pic_m1'),
          makeCard('BCT0208_SKU_咖啡色.jpg', 'https://img.alicdn.com/sku1.jpg', 'pic_sku1'),
          makeCard('BCT0208_详情_01.jpg', 'https://img.alicdn.com/d1.jpg', 'pic_d1'),
          makeCard('BCT0208_详情_02.jpg', 'https://img.alicdn.com/d2.jpg', 'pic_d2'),
        ]),
        ...(multiSelect
          ? [
              h('div', { className: 'Footer_contain__g740-' }, [
                h('button', {
                  text: '确定',
                  onClick: () => {
                    confirmed = true;
                  },
                }),
              ]),
            ]
          : []),
      ]);
      return { doc, clickedCards, isConfirmed: () => confirmed };
    };

    // 构造模拟跨域视频选图 iframe DOM（videoSelector.htm）
    const makeVideoIframeDoc = () => {
      let confirmed = false;
      const vidCb = h('input', { type: 'checkbox', className: 'next-checkbox-input' });
      vidCb._onClick = () => {
        vidCb.checked = !vidCb.checked;
      };
      const groupLi = h('li', { className: 'ant-menu-item VideoGroupList--menu-item--ADKHXBX' }, [
        h('span', { className: 'groupName', title: 'BCT0208', text: 'BCT0208' }),
      ]);
      groupLi._onClick = () => {
        groupLi.className = 'ant-menu-item VideoGroupList--menu-item--ADKHXBX ant-menu-item-selected';
      };
      const doc = new FakeDocument('https://sucai.wangpu.taobao.com/videoSelector.htm?type=video', [
        h('ul', { className: 'ant-menu' }, [groupLi]),
        h('div', { className: 'VideoList--videoItem--keaGP5Z', 'data-id': 'vid_01' }, [
          h('img', { src: 'https://img.alicdn.com/v1_cover.jpg', title: 'BCT0208_主图视频.mp4' }),
          h('div', { className: 'VideoList--card-title--EezhJeI', text: 'BCT0208_主图视频.mp4' }),
          h('label', { className: 'VideoList--checkbox--BcFY4zc next-checkbox-wrapper' }, [vidCb]),
        ]),
        h('button', {
          text: '确认上传(1)',
          onClick: () => {
            confirmed = true;
          },
        }),
      ]);
      return { doc, isConfirmed: () => confirmed, vidCb };
    };

    const picRealtime = makePicIframeDoc({ multiSelect: false });
    const picDetail = makePicIframeDoc({ multiSelect: true });
    const vidPicker = makeVideoIframeDoc();

    // 通过 sendPickerRequest 注入模拟 SW -> iframe 桥接，端到端执行真实 tb_picker_engine.js
    const adapter = createTbAdapter({
      sendPickerRequest: async (req) => {
        if (req.pickerType === 'video') {
          return runSucaiVideoPicker(vidPicker.doc, req);
        }
        return runSucaiPicPicker(req.realTimeSelect ? picRealtime.doc : picDetail.doc, req);
      },
    });

    const mainList = h('div', { className: 'sell-component-simply-images' });
    const mainSlot = h('div', {
      className: 'empty-container',
      text: '上传图片',
      onClick: () => {
        publishDoc.body.append(
          h('div', { id: 'images-v2-media-popup-content' }, [
            h('iframe', { id: 'mainImagesGroup', src: 'https://market.m.taobao.com/app/crs-qn/sucai-selector-ng/index?realTimeSelect=true' }),
          ]),
        );
      },
    });
    mainList.append(mainSlot);

    const skuCell = h('td', { className: 'sell-sku-cell sell-sku-cell-skuUniqueTitle' }, [
      h('div', {
        className: 'empty-container',
        onClick: () => {
          publishDoc.body.append(
            h('div', { id: 'images-v2-media-popup-content' }, [
              h('iframe', { src: 'https://market.m.taobao.com/app/crs-qn/sucai-selector-ng/index?realTimeSelect=true' }),
            ]),
          );
        },
      }),
      h('textarea', { value: '咖啡色' }),
    ]);

    const publishDoc = new FakeDocument('https://item.upload.taobao.com/sell/v2/publish.htm?catId=50010621', [
      h('div', { id: 'sell-field-mainImagesGroup' }, [mainList]),
      h('div', { id: 'sell-field-sku' }, [
        h('table', { className: 'sell-sku-body-table' }, [
          h('tbody', {}, [h('tr', { className: 'sku-table-row' }, [skuCell])]),
        ]),
      ]),
      h('div', { id: 'sell-field-descRepublicOfSell' }, [
        h('div', {
          className: 'add_item-NH_hk3',
          'data-type': 'pic',
          text: '图片',
          onClick: () => {
            publishDoc.body.append(
              h('div', { className: 'select_image-xcBCrk' }, [
                h('iframe', { src: 'https://market.m.taobao.com/app/crs-qn/sucai-selector-ng/index?realTimeSelect=false&max=100' }),
              ]),
            );
          },
        }),
      ]),
      h('div', { id: 'sell-field-auctionVideos' }, [
        h('div', {
          className: 'emptyVideo',
          text: '上传视频',
          onClick: () => {
            publishDoc.body.append(
              h('div', { className: 'wde-select-sucai' }, [
                h('iframe', { className: 'select-image-page', src: 'https://sucai.wangpu.taobao.com/videoSelector.htm?type=video' }),
              ]),
            );
          },
        }),
      ]),
    ]);

    const pack = {
      core_id: 'tb_989219564050',
      folder_name: 'BCT0208',
      title: '示例品牌自行车包',
      skus: [{ sku_name: '咖啡色', price: '168', stock: '43', merchant_code: 'BCT0208AA', image_sha256: 'b'.repeat(64) }],
      main_images: [{ sha256: 'a'.repeat(64), filename: 'BCT0208_主图1-1_01.jpg', role: 'main' }],
      sku_images: [{ sha256: 'b'.repeat(64), filename: 'BCT0208_SKU_咖啡色.jpg', role: 'sku', sku_name: '咖啡色' }],
      detail_images: [
        { sha256: 'c'.repeat(64), filename: 'BCT0208_详情_01.jpg', role: 'detail' },
        { sha256: 'd'.repeat(64), filename: 'BCT0208_详情_02.jpg', role: 'detail' },
      ],
      videos: [{ sha256: 'e'.repeat(64), filename: 'BCT0208_主图视频.mp4', role: 'video' }],
    };

    // 即使本地映射为空，只要有 folder_name，仍可按目录+文件名匹配并产出 matchedMappings（与 PDD 适配器契约统一）
    const imgRes = await adapter.injectImagesFromSpace(publishDoc, pack, [], gate, 'tb:s3');
    assert.equal(imgRes.ok, true);
    assert.deepEqual(imgRes.injected, { main: 1, sku: 1, detail: 2 });
    assert.equal(picDetail.isConfirmed(), true);
    assert.equal(imgRes.matchedMappings.length, 4);

    const vidRes = await adapter.injectVideosFromSpace(publishDoc, pack, [], gate, 'tb:s3');
    assert.equal(vidRes.ok, true);
    assert.equal(vidRes.injected, 1);
    assert.equal(vidPicker.isConfirmed(), true);
    assert.equal(vidRes.matchedMappings.length, 1);
  });
});

// ==================== 6. 京东/京麦适配器（Priority 3）测试 ====================
describe('JdAdapter (Priority 3 — 京麦) — 只读锁、.shop-folder-selector 门禁、填充与回执', () => {
  const jdPack = {
    core_id: 'core_jd01',
    folder_name: 'RH-M12_jd01',
    title: '示例品牌 RH-M12 京东自研款静音风扇',
    model_code: 'RH-M12',
    item_num: 'JD-M12',
    skus: [{ sku_name: '标准白', price: '79', stock: '35', merchant_code: 'JD-SKU-01' }],
    main_images: [{ sha256: '2'.repeat(64), filename: 'jd_main.jpg', role: 'main' }],
    detail_images: [],
    videos: [],
  };

  it('在售/审核中只读锁定 & 识别 .shop-folder-selector__file-icon 根目录拦截', async () => {
    const adapter = createJdAdapter();
    const { gate } = createFakeGate();

    const lockedDoc = new FakeDocument('https://wares-jdm.jd.com/popPublish?wareId=556677&wareStatus=8', [
      h('span', { 'data-testid': 'ware-status', text: '在售商品' }),
    ]);
    assert.equal(adapter.detectContext(lockedDoc, lockedDoc.location.href).readOnlyLocked, true);
    assert.equal((await adapter.fillSkus(lockedDoc, jdPack, gate, 'jd:s1')).locked, true);

    // .shop-folder-selector__file-icon 处于默认文件夹时必须拦截
    const rootMatDoc = new FakeDocument('https://wares-jdm.jd.com/material', [
      h('div', { className: 'shop-folder-selector' }, [
        h('span', { text: '默认文件夹' }, [h('i', { className: 'shop-folder-selector__file-icon' })]),
      ]),
    ]);
    const checkRoot = adapter.checkMaterialFolder(rootMatDoc, jdPack.folder_name);
    assert.equal(checkRoot.ok, false);
    assert.equal(checkRoot.isRoot, true);
  });

  it('L1 标题/型号/货号/SKU 填充 + L2 选图 + Diff + 回执提取 + 零自动上架', async () => {
    const adapter = createJdAdapter();
    const { gate } = createFakeGate({ randomValues: [0] });

    const forbidAutoSale = h('button', { text: '自动上架' });
    const forbidPublish = h('button', { text: '立即上架' });
    const mainBox = h('div', { className: 'main-images-section' });

    const doc = new FakeDocument('https://wares-jdm.jd.com/popPublish?wareId=889900&draftId=JD_D01', [
      h('span', { 'data-testid': 'ware-status', text: '草稿' }),
      h('input', { 'data-testid': 'jd-title-input' }),
      h('input', { 'data-testid': 'attr-model-input' }),
      h('input', { 'data-testid': 'attr-itemnum-input' }),
      h('tr', { 'data-testid': 'sku-row' }, [
        h('input', { 'data-field': 'price' }),
        h('input', { 'data-field': 'stock' }),
        h('input', { 'data-field': 'merchant_code' }),
      ]),
      h('button', { 'data-testid': 'open-main-image-picker', text: '素材中心选图' }),
      h('div', { 'data-testid': 'material-picker-modal' }, [
        h('div', { 'data-testid': 'picker-asset-item', 'data-remote-id': 'jd_r1' }),
        h('button', {
          'data-testid': 'picker-confirm-btn',
          text: '确定',
          onClick: () => mainBox.append(h('img', { 'data-testid': 'main-image-thumb', src: 'jd_r1' })),
        }),
      ]),
      mainBox,
      forbidAutoSale,
      forbidPublish,
    ]);

    assert.equal((await adapter.fillBasic(doc, jdPack, gate, 'jd:s1')).ok, true);
    assert.equal((await adapter.fillSkus(doc, jdPack, gate, 'jd:s1')).ok, true);
    assert.equal(gate.getMetrics('jd:s1').last10sCount, 0);

    const imgRes = await adapter.injectImagesFromSpace(
      doc,
      jdPack,
      [{ local_sha256: '2'.repeat(64), remote_id: 'jd_r1', role: 'main' }],
      gate,
      'jd:s1',
    );
    assert.equal(imgRes.ok, true);
    assert.equal(adapter.readbackDiff(doc, jdPack).ok, true);

    const receipt = adapter.extractReceipt(doc, doc.location.href);
    assert.equal(receipt.wareId, '889900');
    assert.equal(receipt.draftId, 'JD_D01');
    assert.equal(forbidAutoSale.clickCount, 0);
    assert.equal(forbidPublish.clickCount, 0);
  });
});

// ==================== 7. 发布页就绪度状态机与两级按钮门控（PDD / TB / JD） ====================
function installPublishDomShim() {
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

  class FakeDomElement extends FakeNode {
    constructor(tagName) {
      super(1);
      this.tagName = String(tagName).toUpperCase();
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this.className = '';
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
      this.shadowRoot = new FakeDomElement('#shadow-root');
      return this.shadowRoot;
    }
    findAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const child of this.childNodes) {
        if (child instanceof FakeDomElement) child.findAll(predicate, out);
      }
      return out;
    }
  }

  const docEl = new FakeDomElement('html');
  const bodyEl = new FakeDomElement('body');
  docEl.append(bodyEl);

  const fakeDoc = {
    documentElement: docEl,
    body: bodyEl,
    createElement: (tag) => new FakeDomElement(tag),
    createTextNode: (text) => new FakeTextNode(text),
    getElementById: (id) => docEl.findAll((node) => node.id === id)[0] || null,
  };

  const prevDocument = globalThis.document;
  const prevNode = globalThis.Node;
  globalThis.document = fakeDoc;
  globalThis.Node = FakeNode;

  return {
    document: fakeDoc,
    restore() {
      globalThis.document = prevDocument;
      globalThis.Node = prevNode;
    },
  };
}

describe('PublishReadiness — 三平台发布条就绪状态与按钮门控', () => {
  const PLATFORMS = [
    { key: 'pdd', label: '拼多多' },
    { key: 'tb', label: '淘宝千牛' },
    { key: 'jd', label: '京东' },
  ];

  function makePackEnvelope(platform, { includeVideo = false, emptyMaterials = false } = {}) {
    const shaMain = '1'.repeat(64);
    const shaSku = '2'.repeat(64);
    const shaVideo = '3'.repeat(64);
    const packObj = {
      pack_id: `ppk-${platform}-001`,
      core_id: `core_${platform}_1`,
      platform,
      version: 1,
      folder_name: `示例品牌 > RH01 > ${platform}`,
      title: `测试商品-${platform}`,
      skus: [{ sku_id: 's1', spec: '黑色', merchant_code: 'MC-01', price: '89.00', stock: 10 }],
      media: emptyMaterials
        ? { main: [], sku: [], detail: [], video: [], supplement: [] }
        : {
            main: [{ sha256: shaMain, filename: 'main1.jpg', role: 'main' }],
            sku: [{ sha256: shaSku, filename: 'sku1.jpg', role: 'sku' }],
            detail: [],
            video: includeVideo ? [{ sha256: shaVideo, filename: 'v1.mp4', role: 'video' }] : [],
            supplement: [],
          },
    };
    return { ok: true, data: { pack: packObj, draft: { folder_name: packObj.folder_name } } };
  }

  it('hasCompiledPackResponse 正确识别未生成包(pack: null)与已编译包', () => {
    assert.equal(hasCompiledPackResponse(null), false);
    assert.equal(hasCompiledPackResponse(undefined), false);
    assert.equal(hasCompiledPackResponse({ ok: false, error: 'network_error' }), false);
    assert.equal(hasCompiledPackResponse({ ok: true, data: { pack: null, draft: null } }), false);
    assert.equal(
      hasCompiledPackResponse({ ok: true, data: { pack: null, draft: { folder_name: '示例品牌 > v1' } } }),
      false,
    );
    assert.equal(hasCompiledPackResponse({ ok: true, data: { pack: {}, draft: null } }), false);
    assert.equal(hasCompiledPackResponse(makePackEnvelope('pdd')), true);
    assert.equal(
      hasCompiledPackResponse({ pack_id: 'ppk-legacy', title: '旧格式包', main_images: [] }),
      true,
    );
  });

  for (const plat of PLATFORMS) {
    it(`[${plat.label}] 覆盖 unselected / loading / pack_missing / materials_unuploaded / partial / empty / fetch_error / ready 状态与门控`, () => {
      const coreId = `core_${plat.key}_1`;
      const normPack = normalizePack(makePackEnvelope(plat.key, { includeVideo: true }));
      const noVideoPack = normalizePack(makePackEnvelope(plat.key, { includeVideo: false }));
      const emptyMatPack = normalizePack(makePackEnvelope(plat.key, { emptyMaterials: true }));

      // 1. 未选商品
      const unselected = resolvePublishReadiness({ selectedCoreId: '', pack: null });
      assert.equal(unselected.status, READINESS_STATUS.UNSELECTED);
      assert.equal(unselected.hasPack, false);
      assert.deepEqual(getPublishActionStates(unselected), {
        basic: true,
        skus: true,
        images: true,
        videos: true,
        runAll: true,
        diff: true,
        receipt: true,
      });
      assert.equal(buildReadinessBadgeSpec(unselected, { platformLabel: plat.label }).tone, 'neutral');
      assert.equal(getTopBadgeSpec(unselected, { listingStateLabel: '新建态' }).tone, 'neutral');

      // 2. 加载中
      const loading = resolvePublishReadiness({
        selectedCoreId: coreId,
        pack: null,
        packStatus: READINESS_STATUS.LOADING,
      });
      assert.equal(loading.status, READINESS_STATUS.LOADING);
      assert.equal(getPublishActionStates(loading).basic, true);
      assert.equal(getTopBadgeSpec(loading, { listingStateLabel: '新建态' }).text, '检查资料包...');

      // 3. 未生成资料包（pack: null）— 绝不显示 0/0 就绪，全部 5 个填充按钮禁用
      const missingResp = { ok: true, data: { pack: null, draft: null } };
      assert.equal(hasCompiledPackResponse(missingResp), false);
      const packMissing = resolvePublishReadiness({
        selectedCoreId: coreId,
        pack: null,
        packStatus: READINESS_STATUS.PACK_MISSING,
      });
      assert.equal(packMissing.status, READINESS_STATUS.PACK_MISSING);
      assert.equal(packMissing.hasPack, false);
      assert.equal(packMissing.materialsReady, false);
      assert.deepEqual(getPublishActionStates(packMissing), {
        basic: true,
        skus: true,
        images: true,
        videos: true,
        runAll: true,
        diff: true,
        receipt: true,
      });
      const missingPill = buildReadinessBadgeSpec(packMissing, { platformLabel: plat.label });
      assert.equal(missingPill.kind, 'button');
      assert.equal(missingPill.tone, 'danger');
      assert.equal(missingPill.action, 'open_dashboard');
      assert.equal(missingPill.text.includes('0/0 就绪'), false);
      assert.match(missingPill.text, new RegExp(`未生成${plat.label}资料包`));
      assert.equal(getTopBadgeSpec(packMissing, { listingStateLabel: '新建态' }).tone, 'danger');

      // 4. 已生成包但素材空间未上传（0/3）— ①② 启用，③④按序全部 禁用（含 PDD 不允许因 folderName 绕过）
      const matUnuploaded = resolvePublishReadiness({
        selectedCoreId: coreId,
        pack: normPack,
        packStatus: 'ready',
        mappingsBySha: new Map(),
      });
      assert.equal(matUnuploaded.status, READINESS_STATUS.MATERIALS_UNUPLOADED);
      assert.equal(matUnuploaded.ready, 0);
      assert.equal(matUnuploaded.total, 3);
      assert.equal(matUnuploaded.missing, 3);
      assert.deepEqual(getPublishActionStates(matUnuploaded), {
        basic: false,
        skus: false,
        images: true,
        videos: true,
        runAll: true,
        diff: false,
        receipt: false,
      });
      const unupPill = buildReadinessBadgeSpec(matUnuploaded, { platformLabel: plat.label });
      assert.equal(unupPill.tone, 'warn');
      assert.equal(unupPill.action, 'open_material_space');
      assert.match(unupPill.text, /0\/3/);

      // 5. 已生成包但视频本地未记录上传（图片已全部记录 2/3）
      //    5a. 无明确商品目录：图片分组就绪，①②③ 与按序填充启用，仅 ④ 空间视频禁用
      const partialMappings = indexMappingsBySha([
        { local_sha256: '1'.repeat(64), remote_id: 'r1' },
        { local_sha256: '2'.repeat(64), remote_id: 'r2' },
      ]);
      const noFolderPack = { ...normPack, folderName: '' };
      const matPartial = resolvePublishReadiness({
        selectedCoreId: coreId,
        pack: noFolderPack,
        packStatus: 'ready',
        mappingsBySha: partialMappings,
      });
      assert.equal(matPartial.status, READINESS_STATUS.MATERIALS_PARTIAL);
      assert.equal(matPartial.ready, 2);
      assert.equal(matPartial.total, 3);
      assert.equal(matPartial.missing, 1);
      assert.equal(matPartial.folderMatchable, false);
      assert.deepEqual(matPartial.groups.images, { ready: 2, total: 2, missing: 0 });
      assert.deepEqual(matPartial.groups.videos, { ready: 0, total: 1, missing: 1 });
      assert.deepEqual(matPartial.missingByRole, { video: 1 });
      assert.deepEqual(getPublishActionStates(matPartial), {
        basic: false,
        skus: false,
        images: false,
        videos: true,
        runAll: false,
        diff: false,
        receipt: false,
      });
      const partialPill = buildReadinessBadgeSpec(matPartial, { platformLabel: plat.label });
      assert.equal(partialPill.tone, 'warn');
      assert.equal(partialPill.action, 'open_material_space');
      assert.match(partialPill.text, /缺 1\/3/);
      assert.match(partialPill.text, /主图视频 1/);
      assert.equal(partialPill.text.includes('仅可填基础/SKU'), false);
      assert.match(partialPill.title, /③ 空间选图/);

      //    5b. 有明确商品专属目录：视频已手动上传但未记录 → ④ 也启用，选图时在目录内按文件名匹配并自动补记
      const matPartialFolder = resolvePublishReadiness({
        selectedCoreId: coreId,
        pack: normPack,
        packStatus: 'ready',
        mappingsBySha: partialMappings,
      });
      assert.equal(matPartialFolder.status, READINESS_STATUS.MATERIALS_PARTIAL);
      assert.equal(matPartialFolder.folderMatchable, true);
      assert.deepEqual(getPublishActionStates(matPartialFolder), {
        basic: false,
        skus: false,
        images: false,
        videos: false,
        runAll: false,
        diff: false,
        receipt: false,
      });
      const folderPill = buildReadinessBadgeSpec(matPartialFolder, { platformLabel: plat.label });
      assert.match(folderPill.text, /缺 1\/3 项上传记录（主图视频 1）/);
      assert.match(folderPill.text, /按文件名匹配/);
      assert.equal(
        getTopBadgeSpec(matPartialFolder, { listingStateLabel: '新建态' }).text,
        '新建态 · 待同步 1 项',
      );
      assert.equal(
        getTopBadgeSpec(matPartial, { listingStateLabel: '新建态' }).text,
        '新建态 · 素材未就绪',
      );

      // 5c. 无目录时 SKU 图未记录、视频已记录 — 仅 ④ 空间视频可用，③ 空间选图禁用
      const videoOnlyMappings = indexMappingsBySha([
        { local_sha256: '1'.repeat(64), remote_id: 'r1' },
        { local_sha256: '3'.repeat(64), remote_id: 'r3' },
      ]);
      const matImgMissing = resolvePublishReadiness({
        selectedCoreId: coreId,
        pack: noFolderPack,
        packStatus: 'ready',
        mappingsBySha: videoOnlyMappings,
      });
      assert.equal(matImgMissing.status, READINESS_STATUS.MATERIALS_PARTIAL);
      assert.deepEqual(matImgMissing.missingByRole, { sku: 1 });
      const imgMissingStates = getPublishActionStates(matImgMissing);
      assert.equal(imgMissingStates.images, true);
      assert.equal(imgMissingStates.videos, false);
      assert.equal(imgMissingStates.runAll, false);
      assert.match(buildReadinessBadgeSpec(matImgMissing).text, /SKU图 1/);

      // 6. 已生成包但无素材（0/0）— 绝不判定为 ready
      const matEmpty = resolvePublishReadiness({
        selectedCoreId: coreId,
        pack: emptyMatPack,
        packStatus: 'ready',
        mappingsBySha: new Map(),
      });
      assert.equal(matEmpty.status, READINESS_STATUS.MATERIALS_EMPTY);
      assert.equal(matEmpty.materialsReady, false);
      assert.deepEqual(getPublishActionStates(matEmpty), {
        basic: false,
        skus: false,
        images: true,
        videos: true,
        runAll: true,
        diff: false,
        receipt: false,
      });
      const emptyPill = buildReadinessBadgeSpec(matEmpty, { platformLabel: plat.label });
      assert.equal(emptyPill.tone, 'warn');
      assert.match(emptyPill.text, /未就绪/);

      // 7. 加载失败（PACK_LATEST 失败 vs 仅 MAPPINGS 失败）
      const packErr = resolvePublishReadiness({
        selectedCoreId: coreId,
        pack: null,
        packStatus: READINESS_STATUS.FETCH_ERROR,
        errorMessage: 'bridge_down',
      });
      assert.equal(packErr.status, READINESS_STATUS.FETCH_ERROR);
      assert.equal(packErr.hasPack, false);
      assert.equal(getPublishActionStates(packErr).basic, true);
      assert.equal(buildReadinessBadgeSpec(packErr, { platformLabel: plat.label }).tone, 'danger');
      assert.equal(buildReadinessBadgeSpec(packErr, { platformLabel: plat.label }).action, 'retry');

      const mapErr = resolvePublishReadiness({
        selectedCoreId: coreId,
        pack: normPack,
        packStatus: 'ready',
        mappingsBySha: partialMappings,
        mappingsError: 'timeout',
      });
      assert.equal(mapErr.status, READINESS_STATUS.FETCH_ERROR);
      assert.equal(mapErr.hasPack, true);
      assert.equal(mapErr.materialsReady, false);
      assert.equal(getPublishActionStates(mapErr).basic, false);
      assert.equal(getPublishActionStates(mapErr).images, true);
      assert.equal(buildReadinessBadgeSpec(mapErr, { platformLabel: plat.label }).tone, 'warn');
      assert.equal(buildReadinessBadgeSpec(mapErr, { platformLabel: plat.label }).action, 'retry');

      // 8a. 全部素材（含视频 3/3）就绪 -> 全部 5 个填充按钮启用
      const fullMappings = indexMappingsBySha([
        { local_sha256: '1'.repeat(64), remote_id: 'r1' },
        { local_sha256: '2'.repeat(64), remote_id: 'r2' },
        { local_sha256: '3'.repeat(64), remote_id: 'r3' },
      ]);
      const readyAll = resolvePublishReadiness({
        selectedCoreId: coreId,
        pack: normPack,
        packStatus: 'ready',
        mappingsBySha: fullMappings,
      });
      assert.equal(readyAll.status, READINESS_STATUS.READY);
      assert.equal(readyAll.materialsReady, true);
      assert.deepEqual(getPublishActionStates(readyAll), {
        basic: false,
        skus: false,
        images: false,
        videos: false,
        runAll: false,
        diff: false,
        receipt: false,
      });
      const readyPill = buildReadinessBadgeSpec(readyAll, { platformLabel: plat.label });
      assert.equal(readyPill.tone, 'ok');
      assert.equal(readyPill.text, '素材空间 3/3 就绪');
      assert.equal(getTopBadgeSpec(readyAll, { listingStateLabel: '新建态' }).tone, 'success');

      // 8b. 资料包无视频（videos: []）且其余 2/2 素材均已映射 -> 就绪且全启用
      const readyNoVideo = resolvePublishReadiness({
        selectedCoreId: coreId,
        pack: noVideoPack,
        packStatus: 'ready',
        mappingsBySha: partialMappings,
      });
      assert.equal(readyNoVideo.status, READINESS_STATUS.READY);
      assert.equal(readyNoVideo.ready, 2);
      assert.equal(readyNoVideo.total, 2);
      assert.equal(getPublishActionStates(readyNoVideo).runAll, false);

      // 9. 只读锁（在售/审核中）与风控熔断优先级覆盖 ready 状态
      const lockedReady = resolvePublishReadiness({
        selectedCoreId: coreId,
        pack: normPack,
        packStatus: 'ready',
        mappingsBySha: fullMappings,
        readOnlyLocked: true,
      });
      assert.deepEqual(getPublishActionStates(lockedReady), {
        basic: true,
        skus: true,
        images: true,
        videos: true,
        runAll: true,
        diff: false,
        receipt: true,
      });
      assert.equal(getTopBadgeSpec(lockedReady, { listingStateLabel: '在售只读锁' }).tone, 'danger');

      const brokenReady = resolvePublishReadiness({
        selectedCoreId: coreId,
        pack: normPack,
        packStatus: 'ready',
        mappingsBySha: fullMappings,
        riskBroken: true,
      });
      assert.deepEqual(getPublishActionStates(brokenReady), {
        basic: true,
        skus: true,
        images: true,
        videos: true,
        runAll: true,
        diff: true,
        receipt: true,
      });
      assert.equal(
        getTopBadgeSpec(brokenReady, { listingStateLabel: '新建态', riskReason: '滑动验证码' }).tone,
        'danger',
      );
    });

    it(`[${plat.label}] ShadowBar DOM 渲染验证徽标、状态胶囊点击与按钮 disabled 属性`, () => {
      const shim = installPublishDomShim();
      try {
        const bar = createShadowBar({
          id: `sp-publish-test-${plat.key}`,
          title: `${plat.label} · 测试店铺`,
          badgeText: '新建态',
          badgeTone: 'neutral',
        });

        const normPack = normalizePack(makePackEnvelope(plat.key, { includeVideo: true }));
        const partialMappings = indexMappingsBySha([{ local_sha256: '1'.repeat(64), remote_id: 'r1' }]);
        const fullMappings = indexMappingsBySha([
          { local_sha256: '1'.repeat(64), remote_id: 'r1' },
          { local_sha256: '2'.repeat(64), remote_id: 'r2' },
          { local_sha256: '3'.repeat(64), remote_id: 'r3' },
        ]);

        const renderScenario = (readiness) => {
          const actions = getPublishActionStates(readiness);
          const topBadge = getTopBadgeSpec(readiness, { listingStateLabel: '新建态' });
          let clickedAction = '';
          bar.setBadge(topBadge.text, topBadge.tone);
          bar.setMidContent(
            el(
              'div',
              { className: 'sp-pub-row' },
              renderReadinessPill(el, readiness, {
                platformLabel: plat.label,
                onRetry: () => {
                  clickedAction = 'retry';
                },
                onOpenDashboard: () => {
                  clickedAction = 'open_dashboard';
                },
                onOpenMaterialSpace: () => {
                  clickedAction = 'open_material_space';
                },
              }),
            ),
          );
          bar.setActions(
            el('button', { className: 'sp-pub-btn', 'data-action': 'basic', disabled: actions.basic }, '① 基础信息'),
            el('button', { className: 'sp-pub-btn', 'data-action': 'skus', disabled: actions.skus }, '② SKU与价库'),
            el('button', { className: 'sp-pub-btn', 'data-action': 'images', disabled: actions.images }, '③ 空间选图'),
            el('button', { className: 'sp-pub-btn', 'data-action': 'videos', disabled: actions.videos }, '④ 空间视频'),
            el('button', { className: 'sp-pub-btn primary', 'data-action': 'run_all', disabled: actions.runAll }, '按序填充全部'),
            el('button', { className: 'sp-pub-btn', 'data-action': 'readback_diff', disabled: actions.diff }, '回读核对 Diff'),
            el('button', { className: 'sp-pub-btn', 'data-action': 'record_receipt', disabled: actions.receipt }, '记录草稿回执'),
          );
          const btnByAction = {};
          for (const btn of bar.shadow.findAll((n) => n.tagName === 'BUTTON' && n.getAttribute('data-action'))) {
            btnByAction[btn.getAttribute('data-action')] = btn;
          }
          const pill = bar.shadow.findAll((n) => n.getAttribute('data-role') === 'readiness-pill')[0];
          const badge = bar.shadow.findAll((n) => String(n.className).includes('sb-badge'))[0];
          return {
            badge,
            pill,
            btnByAction,
            getClickedAction: () => clickedAction,
          };
        };

        // 场景 A：未生成平台资料包
        const resMissing = renderScenario(
          resolvePublishReadiness({
            selectedCoreId: `core_${plat.key}_1`,
            pack: null,
            packStatus: READINESS_STATUS.PACK_MISSING,
          }),
        );
        assert.match(resMissing.badge.className, /tone-danger/);
        assert.equal(resMissing.pill.getAttribute('data-readiness-state'), 'pack_missing');
        assert.equal(resMissing.pill.textContent.includes('0/0 就绪'), false);
        resMissing.pill.click();
        assert.equal(resMissing.getClickedAction(), 'open_dashboard');
        assert.equal(resMissing.btnByAction.basic.disabled, true);
        assert.equal(resMissing.btnByAction.skus.disabled, true);
        assert.equal(resMissing.btnByAction.images.disabled, true);
        assert.equal(resMissing.btnByAction.videos.disabled, true);
        assert.equal(resMissing.btnByAction.run_all.disabled, true);

        // 场景 B：已生成包但素材本地记录不全（有明确商品目录 → ③④ 可在目录内按文件名兜底匹配）
        const resPartial = renderScenario(
          resolvePublishReadiness({
            selectedCoreId: `core_${plat.key}_1`,
            pack: normPack,
            packStatus: 'ready',
            mappingsBySha: partialMappings,
          }),
        );
        assert.match(resPartial.badge.className, /tone-warn/);
        assert.equal(resPartial.pill.getAttribute('data-readiness-state'), 'materials_partial');
        resPartial.pill.click();
        assert.equal(resPartial.getClickedAction(), 'open_material_space');
        assert.equal(resPartial.btnByAction.basic.disabled, false);
        assert.equal(resPartial.btnByAction.skus.disabled, false);
        assert.equal(resPartial.btnByAction.images.disabled, false);
        assert.equal(resPartial.btnByAction.videos.disabled, false);
        assert.equal(resPartial.btnByAction.run_all.disabled, false);

        // 场景 B2：记录不全且无明确商品目录 → 未全部记录的分组禁用
        const resPartialNoFolder = renderScenario(
          resolvePublishReadiness({
            selectedCoreId: `core_${plat.key}_1`,
            pack: { ...normPack, folderName: '' },
            packStatus: 'ready',
            mappingsBySha: partialMappings,
          }),
        );
        assert.equal(resPartialNoFolder.btnByAction.basic.disabled, false);
        assert.equal(resPartialNoFolder.btnByAction.images.disabled, true);
        assert.equal(resPartialNoFolder.btnByAction.videos.disabled, true);
        assert.equal(resPartialNoFolder.btnByAction.run_all.disabled, true);

        // 场景 C：素材全部就绪
        const resReady = renderScenario(
          resolvePublishReadiness({
            selectedCoreId: `core_${plat.key}_1`,
            pack: normPack,
            packStatus: 'ready',
            mappingsBySha: fullMappings,
          }),
        );
        assert.match(resReady.badge.className, /tone-success/);
        assert.equal(resReady.pill.getAttribute('data-readiness-state'), 'ready');
        assert.equal(resReady.pill.textContent, '素材空间 3/3 就绪');
        assert.equal(resReady.btnByAction.basic.disabled, false);
        assert.equal(resReady.btnByAction.skus.disabled, false);
        assert.equal(resReady.btnByAction.images.disabled, false);
        assert.equal(resReady.btnByAction.videos.disabled, false);
        assert.equal(resReady.btnByAction.run_all.disabled, false);
        assert.equal(resReady.btnByAction.readback_diff.disabled, false);
        assert.equal(resReady.btnByAction.record_receipt.disabled, false);

        bar.destroy();
      } finally {
        shim.restore();
      }
    });
  }
});

// ==================== 8. 品牌发布行为（三平台统一回写 / 未设置保持空） ====================
describe('三平台发布适配器 — 品牌统一回写', () => {
  it('normalizePack 解析已关联品牌三平台统一回写，未设置且无草稿品牌时为 unset', () => {
    const unsetRaw = {
      pack: {
        core_id: 'tb_unset_1',
        title: '骑行尾包',
        brand_info: {
          brand_id: '',
          kind: 'unset',
          name: '',
          publish_name: '',
          mode: 'unset',
        },
        attributes: { 型号: 'W01' },
      },
    };
    const normUnset = normalizePack(unsetRaw);
    assert.equal(normUnset.brandMode, 'unset');
    assert.equal(normUnset.brand, '');

    const demoRaw = {
      pack: {
        core_id: 'tb_demo_1',
        title: '示例品牌骑行车前包',
        brand_info: {
          brand_id: 'br_demo',
          kind: 'brand',
          name: '示例品牌',
          publish_name: 'DemoBrand/示例品牌',
          mode: 'write',
        },
        attributes: { 品牌: 'DemoBrand/示例品牌', 型号: 'BCT0210' },
      },
    };
    const normDemo = normalizePack(demoRaw);
    assert.equal(normDemo.brandMode, 'write');
    assert.equal(normDemo.brand, 'DemoBrand/示例品牌');
  });

  it('PDD / TB / JD 三个适配器遇到已关联品牌统一填入 DemoBrand/示例品牌', async () => {
    const cases = [
      {
        name: 'PDD',
        adapter: createPddAdapter(),
        url: 'https://mms.pinduoduo.com/goods/goods_add/index',
        titleAttrs: { 'data-testid': 'goods-title-input' },
      },
      {
        name: 'TB',
        adapter: createTbAdapter(),
        url: 'https://item.upload.taobao.com/sell/v2/publish.htm',
        titleAttrs: { 'data-testid': 'tb-title-input' },
      },
      {
        name: 'JD',
        adapter: createJdAdapter(),
        url: 'https://wares-jdm.jd.com/popPublish',
        titleAttrs: { 'data-testid': 'jd-title-input' },
      },
    ];

    for (const c of cases) {
      const { gate } = createFakeGate();

      const brandInputReg = h('input', { 'data-testid': 'attr-brand-input', value: '' });
      const titleInputReg = h('input', { ...c.titleAttrs, value: '' });
      const docReg = new FakeDocument(c.url, [titleInputReg, brandInputReg]);
      const resReg = await c.adapter.fillBasic(
        docReg,
        {
          core_id: 'tb_r',
          title: '示例品牌车包',
          brand_info: {
            brand_id: 'br_demo',
            kind: 'brand',
            name: '示例品牌',
            publish_name: 'DemoBrand/示例品牌',
            mode: 'write',
          },
          attributes: { 品牌: 'DemoBrand/示例品牌' },
        },
        gate,
        `${c.name}:s1`,
      );
      assert.equal(resReg.ok, true, `${c.name} 品牌填充应成功`);
      assert.equal(brandInputReg.value, 'DemoBrand/示例品牌', `${c.name} 应统一写入 DemoBrand/示例品牌`);
    }
  });

  it('normalizePack 透出 packId、coreRevision 与 manifestSha256 供上传留痕绑定基线', () => {
    const norm = normalizePack({
      ok: true,
      data: {
        pack: {
          pack_id: 'ppk-pdd-tb_123',
          core_id: 'tb_123',
          version: 1,
          manifest_sha256: 'ABCDEF'.repeat(10) + '1234',
          pack: {
            core_id: 'tb_123',
            core_revision: 4,
            title: '测试商品',
            folder_name: '品牌 > BCT01',
            media: { main: [], sku: [], detail: [], video: [], supplement: [] },
            skus: [],
          },
        },
        draft: null,
      },
    });
    assert.equal(norm.packId, 'ppk-pdd-tb_123');
    assert.equal(norm.coreRevision, 4);
    assert.equal(norm.manifestSha256, ('abcdef'.repeat(10) + '1234'));
  });
});

// ==================== 9. 安全静态审计：零 innerHTML ====================
describe('Track 4 扩展代码静态安全检查', () => {
  it('所有风控与发布填充脚本中绝不包含 innerHTML 赋值', async () => {
    const ownedFiles = [
      'shared/risk_gate.js',
      'content/risk_sentinel.js',
      'content/publish/adapters/base_adapter.js',
      'content/publish/adapters/pdd_adapter.js',
      'content/publish/adapters/tb_adapter.js',
      'content/publish/tb_picker_engine.js',
      'content/publish/tb_sucai_picker_frame.js',
      'content/publish/adapters/jd_adapter.js',
      'content/publish/material_bar.js',
      'content/publish/publish_readiness.js',
      'content/publish/publish_bar.js',
    ];
    for (const rel of ownedFiles) {
      const src = await fs.readFile(path.join(EXT_ROOT, rel), 'utf8');
      assert.equal(/\.innerHTML\s*=/.test(src), false, `检测到非法 innerHTML 写入: ${rel}`);
    }
  });
});
