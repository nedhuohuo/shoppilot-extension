import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { API_ENDPOINTS, MSG } from '../shared/protocol.js';
import { el } from '../shared/dom_primitives.js';
import {
  FALLBACK_SHOP_IDS,
  buildShopScopedUrl,
  createShopSwitcherController,
  extractActiveShopBinding,
  extractUrlShopHint,
  isConfirmedPublishShop,
  isPlaceholderShopId,
  normalizePromoCandidates,
  publishShopStorageKey,
  readLastConfirmedShop,
  resolveActivePublishShop,
  writeLastConfirmedShop,
} from '../shared/publish_shop.js';
import { createPddAdapter } from '../content/publish/adapters/pdd_adapter.js';
import { createTbAdapter } from '../content/publish/adapters/tb_adapter.js';
import { createJdAdapter } from '../content/publish/adapters/jd_adapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

class FakeNode {
  constructor(tag, attrs = {}, children = []) {
    this.nodeType = 1;
    this.tagName = String(tag || 'div').toUpperCase();
    this.attrs = {};
    this.children = [];
    this.childNodes = [];
    this.parentElement = null;
    this.style = {};
    this.className = '';
    this.id = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this._text = '';
    this.listeners = new Map();
    this.classList = {
      add: (...cls) => {
        const set = new Set(String(this.className || '').split(/\s+/).filter(Boolean));
        for (const c of cls) set.add(c);
        this.className = Array.from(set).join(' ');
      },
      remove: (...cls) => {
        const set = new Set(String(this.className || '').split(/\s+/).filter(Boolean));
        for (const c of cls) set.delete(c);
        this.className = Array.from(set).join(' ');
      },
      contains: (c) => String(this.className || '').split(/\s+/).includes(c),
    };

    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'className' || k === 'class') this.className = String(v);
      else if (k === 'id') this.id = String(v);
      else if (k === 'text') this._text = String(v);
      else if (k === 'hidden') this.hidden = Boolean(v);
      else if (k === 'value') this.value = String(v);
      else if (k === 'style' && typeof v === 'object') Object.assign(this.style, v);
      else this.attrs[k] = String(v);
    }
    for (const child of children || []) {
      this.append(child);
    }
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return [this._text, ...this.children.map((c) => c.textContent || '')].filter(Boolean).join('');
  }

  set textContent(v) {
    this._text = String(v ?? '');
    this.children = [];
    this.childNodes = [];
  }

  append(...nodes) {
    for (const item of nodes) {
      if (item == null || item === false) continue;
      if (typeof item === 'string') {
        const txt = { nodeType: 3, textContent: item, parentElement: this };
        this.childNodes.push(txt);
        this._text += item;
      } else if (item.nodeType === 3) {
        item.parentElement = this;
        this.childNodes.push(item);
        this._text += String(item.textContent || '');
      } else {
        item.parentElement = this;
        this.children.push(item);
        this.childNodes.push(item);
      }
    }
  }

  appendChild(node) {
    this.append(node);
    return node;
  }

  replaceChildren(...nodes) {
    this.children = [];
    this.childNodes = [];
    this._text = '';
    this.append(...nodes);
  }

  get firstChild() {
    return this.childNodes[0] || null;
  }

  removeChild(node) {
    this.children = this.children.filter((c) => c !== node);
    this.childNodes = this.childNodes.filter((c) => c !== node);
  }

  remove() {
    if (this.parentElement) {
      this.parentElement.removeChild(this);
      this.parentElement = null;
    }
  }

  setAttribute(k, v) {
    if (k === 'id') this.id = String(v);
    else if (k === 'class') this.className = String(v);
    else this.attrs[k] = String(v);
  }

  getAttribute(k) {
    if (k === 'id') return this.id || null;
    if (k === 'class') return this.className || null;
    return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
  }

  addEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  click() {
    if (this.disabled) return;
    for (const fn of this.listeners.get('click') || []) {
      fn({ target: this, currentTarget: this, preventDefault() {} });
    }
  }

  getBoundingClientRect() {
    return { left: 40, top: 20, bottom: 48, right: 160, width: 120, height: 28 };
  }

  closest(selectorList) {
    const ids = String(selectorList || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.startsWith('#'))
      .map((s) => s.slice(1));
    let cur = this;
    while (cur) {
      if (cur.id && ids.includes(cur.id)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  matchesSingle(sel) {
    const s = sel.trim();
    if (!s) return false;
    const tagAttrRe = /^([a-zA-Z0-9_-]+)?(?:#([a-zA-Z0-9_-]+))?((?:\.[a-zA-Z0-9_-]+)*)((?:\[[^\]]+\])*)$/;
    const m = s.match(tagAttrRe);
    if (!m) return false;
    const [, tag, id, classes, attrStr] = m;
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    if (id && this.id !== id) return false;
    if (classes) {
      const want = classes.split('.').filter(Boolean);
      const have = String(this.className || '').split(/\s+/).filter(Boolean);
      for (const c of want) {
        if (!have.includes(c)) return false;
      }
    }
    if (attrStr) {
      const attrRe = /\[([a-zA-Z0-9_-]+)(?:(\*?=)"([^"]*)")?\]/g;
      let am;
      while ((am = attrRe.exec(attrStr)) !== null) {
        const [, attrName, op, expected] = am;
        const actual = this.getAttribute(attrName);
        if (actual === null) return false;
        if (op === '=' && actual !== expected) return false;
        if (op === '*=' && !actual.includes(expected)) return false;
      }
    }
    return true;
  }

  matchesSelectorChain(selector) {
    const parts = selector.trim().split(/\s+/);
    if (parts.length === 1) return this.matchesSingle(parts[0]);
    if (!this.matchesSingle(parts[parts.length - 1])) return false;
    let cur = this.parentElement;
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      let found = false;
      while (cur) {
        if (cur.matchesSingle(parts[i])) {
          found = true;
          cur = cur.parentElement;
          break;
        }
        cur = cur.parentElement;
      }
      if (!found) return false;
    }
    return true;
  }

  querySelectorAll(selector) {
    const out = [];
    const selectors = String(selector || '').split(',').map((s) => s.trim()).filter(Boolean);
    const walk = (node) => {
      for (const child of node.children || []) {
        if (selectors.some((sel) => child.matchesSelectorChain(sel))) {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function createFakeDocument(url, children = []) {
  const root = new FakeNode('html', {}, [new FakeNode('body', {}, children)]);
  return {
    location: { href: url },
    title: '',
    body: root.children[0],
    createElement: (tag) => new FakeNode(tag),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt) }),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    querySelector: (sel) => root.querySelector(sel),
  };
}

function createMemoryStorage(initial = {}) {
  const store = { ...initial };
  return {
    store,
    async get(keys) {
      if (typeof keys === 'string') return { [keys]: store[keys] };
      const out = {};
      for (const k of Array.isArray(keys) ? keys : Object.keys(keys || {})) {
        out[k] = store[k];
      }
      return out;
    },
    async set(obj) {
      Object.assign(store, obj);
    },
  };
}

test('protocol & service_worker wire all multi-shop endpoints, MSG keys, and shop_id params', () => {
  assert.equal(API_ENDPOINTS.publishShops, '/api/ext/v1/publish-shops');
  assert.equal(API_ENDPOINTS.publishShopDetail('pdd:shop 1'), '/api/ext/v1/publish-shops/pdd%3Ashop%201');
  assert.equal(API_ENDPOINTS.publishShopsMerge, '/api/ext/v1/publish-shops/merge');
  assert.equal(API_ENDPOINTS.publishShopsClaimLegacy, '/api/ext/v1/publish-shops/claim-legacy');
  assert.equal(
    API_ENDPOINTS.packShopBinding('core_1', 'pdd'),
    '/api/ext/v1/products/core_1/packs/pdd/shop-binding',
  );

  assert.equal(MSG.PUBLISH_SHOPS_LIST, 'ext.publish_shops.list');
  assert.equal(MSG.PUBLISH_SHOP_CREATE, 'ext.publish_shops.create');
  assert.equal(MSG.PUBLISH_SHOP_UPDATE, 'ext.publish_shops.update');
  assert.equal(MSG.PUBLISH_SHOPS_MERGE, 'ext.publish_shops.merge');
  assert.equal(MSG.PUBLISH_SHOPS_CLAIM_LEGACY, 'ext.publish_shops.claim_legacy');
  assert.equal(MSG.PACK_SHOP_BINDING_SAVE, 'ext.pack.shop_binding.save');
  assert.equal(MSG.PACK_UPLOADS_LIST, 'ext.packs.uploads.list');

  const swSrc = fs.readFileSync(path.join(ROOT_DIR, 'background/service_worker.js'), 'utf8');
  assert.ok(swSrc.includes('case MSG.PUBLISH_SHOPS_LIST:'));
  assert.ok(swSrc.includes('case MSG.PUBLISH_SHOP_CREATE:'));
  assert.ok(swSrc.includes('case MSG.PUBLISH_SHOP_UPDATE:'));
  assert.ok(swSrc.includes('case MSG.PUBLISH_SHOPS_MERGE:'));
  assert.ok(swSrc.includes('case MSG.PUBLISH_SHOPS_CLAIM_LEGACY:'));
  assert.ok(swSrc.includes('case MSG.PACK_SHOP_BINDING_SAVE:'));
  assert.ok(swSrc.includes('case MSG.PACK_UPLOADS_LIST:'));
  assert.ok(swSrc.includes("method: 'PUT'"));
  assert.ok(swSrc.includes('API_ENDPOINTS.packShopBinding(coreId, platform)'));
  assert.ok(swSrc.includes('query: shopId ? { shop_id: shopId } : undefined'));
  assert.ok(swSrc.includes('body: shopId ? { shop_id: shopId } : {}'));
});

test('PDD / TB / JD adapters strengthen DOM shop detection, ignore extension bar text, and distinguish placeholders', () => {
  const pdd = createPddAdapter();
  const tb = createTbAdapter();
  const jd = createJdAdapter();

  // 1. PDD 识别 AccountNew_mallName 与 data-mall-id，同时忽略悬浮条内部伪 shopName
  const pddDoc = createFakeDocument('https://mms.pinduoduo.com/material/upload?coreId=c1&shopId=pdd:other', [
    new FakeNode('div', { id: 'sp-material-space-bar' }, [
      new FakeNode('span', { className: 'mall-name', text: '悬浮条自身误导文案' }),
    ]),
    new FakeNode('div', { className: 'AccountNew_mallName__ab12', text: '拼多多B店旗舰店' }),
    new FakeNode('div', { 'data-mall-id': '998877' }),
  ]);
  const pddCtx = pdd.detectContext(pddDoc, pddDoc.location.href);
  assert.equal(pddCtx.shopDetected, true);
  assert.equal(pddCtx.isPlaceholderShop, false);
  assert.equal(pddCtx.shopName, '拼多多B店旗舰店');
  assert.equal(pddCtx.platformShopId, '998877');

  // 2. PDD 页面无真实店铺元素时，即使 URL 带 shopId 提示也标记 shopDetected=false（防止导航提示伪装页面实测）
  const pddEmptyDoc = createFakeDocument('https://mms.pinduoduo.com/goods/goods_add/index?coreId=c1&shopId=pdd:shopA', [
    new FakeNode('div', { id: 'sp-publish-fill-bar' }, [
      new FakeNode('span', { 'data-part': 'mallName', text: '插件内误导文本' }),
    ]),
  ]);
  const pddEmptyCtx = pdd.detectContext(pddEmptyDoc, pddEmptyDoc.location.href);
  assert.equal(pddEmptyCtx.shopDetected, false);
  assert.equal(pddEmptyCtx.isPlaceholderShop, true);
  assert.equal(isPlaceholderShopId(pddEmptyCtx.shopId), true);

  // 3. TB 覆盖 sucai.wangpu.taobao.com 与 item.publish.taobao.com，且不把 URL shopId 误判为页面实测
  const tbPublishDoc = createFakeDocument('https://item.publish.taobao.com/sell/v2/publish.htm?coreId=c1&shopId=tb:shopA', [
    new FakeNode('div', { className: 'ShopInfo_shopName__x1', text: '淘宝B店运动馆' }),
    new FakeNode('div', { 'data-seller-id': '556677' }),
  ]);
  const tbCtx = tb.detectContext(tbPublishDoc, tbPublishDoc.location.href);
  assert.equal(tbCtx.pageType, 'publish');
  assert.equal(tbCtx.shopDetected, true);
  assert.equal(tbCtx.shopName, '淘宝B店运动馆');
  assert.equal(tbCtx.platformShopId, '556677');

  const tbSucaiEmptyDoc = createFakeDocument('https://sucai.wangpu.taobao.com/?coreId=c1&shopId=tb:shopA', []);
  const tbEmptyCtx = tb.detectContext(tbSucaiEmptyDoc, tbSucaiEmptyDoc.location.href);
  assert.equal(tbEmptyCtx.pageType, 'material');
  assert.equal(tbEmptyCtx.shopDetected, false);
  assert.equal(tbEmptyCtx.isPlaceholderShop, true);

  // 4. JD 识别 venderId 与忽略悬浮条
  const jdDoc = createFakeDocument('https://wares-jdm.jd.com/material?venderId=334455', [
    new FakeNode('span', { className: 'jdm-shop-name', text: '京东户外官方店' }),
  ]);
  const jdCtx = jd.detectContext(jdDoc, jdDoc.location.href);
  assert.equal(jdCtx.shopDetected, true);
  assert.equal(jdCtx.platformShopId, '334455');
  assert.equal(jdCtx.shopName, '京东户外官方店');
});

test('resolveActivePublishShop enforces DOM > URL hint > storage > blocked priority and anti-cross-shop warnings', async () => {
  const storage = createMemoryStorage();
  const shopA = { shop_id: 'pdd:1001', platform: 'pdd', platform_shop_id: '1001', shop_name: '拼多多A店' };
  const shopB = { shop_id: 'pdd:1002', platform: 'pdd', platform_shop_id: '1002', shop_name: '拼多多B店' };

  // 场景 A1：DOM 识别到 B 店，而 URL 提示为 A 店 -> 强制切换到 B 店并产生明确防跨店告警，且持久化 B 店
  const resMismatch = await resolveActivePublishShop({
    platform: 'pdd',
    detected: { shopDetected: true, platformShopId: '1002', shopName: '拼多多B店', shopId: '1002' },
    registeredShops: [shopA, shopB],
    urlHint: 'pdd:1001',
    saveLastConfirmed: (s) => writeLastConfirmedShop('pdd', s, storage),
  });
  assert.equal(resMismatch.shop.shop_id, 'pdd:1002');
  assert.equal(resMismatch.source, 'dom');
  assert.equal(resMismatch.mismatchWithUrlHint, true);
  assert.match(resMismatch.warning, /拼多多B店.*拼多多A店/);
  const persisted = await readLastConfirmedShop('pdd', storage);
  assert.equal(persisted.shop_id, 'pdd:1002');
  assert.equal(storage.store[publishShopStorageKey('pdd')].shop_id, 'pdd:1002');

  // 场景 A2：DOM 识别到未登记新店 C -> 自动调用 registerShop 获取规范 shop_id 并触发从 A 店切换告警
  const createdCalls = [];
  const resAutoReg = await resolveActivePublishShop({
    platform: 'pdd',
    detected: { shopDetected: true, platformShopId: '1003', shopName: '拼多多C店', shopId: '1003' },
    registeredShops: [shopA, shopB],
    prevActiveShop: shopA,
    registerShop: async (payload) => {
      createdCalls.push(payload);
      return { shop_id: 'pdd:1003', platform: 'pdd', platform_shop_id: '1003', shop_name: '拼多多C店' };
    },
    saveLastConfirmed: (s) => writeLastConfirmedShop('pdd', s, storage),
  });
  assert.equal(createdCalls.length, 1);
  assert.deepEqual(createdCalls[0], { platform: 'pdd', shop_name: '拼多多C店', platform_shop_id: '1003' });
  assert.equal(resAutoReg.autoRegistered, true);
  assert.equal(resAutoReg.switchedFromPrev, true);
  assert.equal(resAutoReg.shop.shop_id, 'pdd:1003');
  assert.match(resAutoReg.warning, /拼多多C店.*拼多多A店/);

  // 场景 B1：DOM 未识别 -> 匹配 URL shopId 提示（已登记）
  const resUrl = await resolveActivePublishShop({
    platform: 'pdd',
    detected: { shopDetected: false, shopId: 'pdd_current_shop', shopName: '拼多多当前店铺' },
    registeredShops: [shopA, shopB],
    urlHint: 'pdd:1001',
    lastConfirmed: shopB,
    saveLastConfirmed: (s) => writeLastConfirmedShop('pdd', s, storage),
  });
  assert.equal(resUrl.shop.shop_id, 'pdd:1001');
  assert.equal(resUrl.source, 'url_hint');

  // 场景 B2：DOM 未识别且无有效 URL 提示 -> 回退到已登记的浏览器配置上次确认店铺
  const resStorage = await resolveActivePublishShop({
    platform: 'pdd',
    detected: { shopDetected: false, shopId: 'pdd_current_shop', shopName: '拼多多当前店铺' },
    registeredShops: [shopA, shopB],
    urlHint: '',
    lastConfirmed: shopB,
  });
  assert.equal(resStorage.shop.shop_id, 'pdd:1002');
  assert.equal(resStorage.source, 'storage');

  // 场景 C：DOM 未识别、URL 提示无效且上次确认店铺已不存在于已登记列表 -> 返回 null（阻断所有写操作）
  const resBlocked = await resolveActivePublishShop({
    platform: 'pdd',
    detected: { shopDetected: false, shopId: 'pdd_current_shop', shopName: '拼多多当前店铺' },
    registeredShops: [shopA],
    urlHint: 'pdd_current_shop',
    lastConfirmed: { shop_id: 'pdd:deleted', shop_name: '已删店铺' },
  });
  assert.equal(resBlocked.shop, null);
  assert.equal(resBlocked.source, 'none');
});

test('extractActiveShopBinding isolates per-shop folders and never leaks other shop folders', () => {
  const packRespShopA = {
    ok: true,
    data: {
      pack: { pack_id: 'pk_1', folder_name: 'LegacyFolder' },
      draft: { draft: { folder_name: 'ShopAFolder', video_folder_name: 'ShopAVideo' } },
      shop_bindings: [
        { shop_id: 'tb:a', folder_name: 'ShopAFolder', video_folder_name: 'ShopAVideo' },
      ],
      active_shop_binding: { shop_id: 'tb:a', folder_name: 'ShopAFolder', video_folder_name: 'ShopAVideo' },
    },
  };
  const infoA = extractActiveShopBinding(packRespShopA, 'tb:a');
  assert.equal(infoA.hasBindingContract, true);
  assert.equal(infoA.folderName, 'ShopAFolder');
  assert.equal(infoA.videoFolderName, 'ShopAVideo');

  // B 店尚无绑定时 active_shop_binding=null，严禁继承 A 店或 draft 目录
  const packRespShopB = {
    ok: true,
    data: {
      pack: { pack_id: 'pk_1', folder_name: 'LegacyFolder' },
      draft: { draft: { folder_name: 'ShopAFolder', video_folder_name: 'ShopAVideo' } },
      shop_bindings: [
        { shop_id: 'tb:a', folder_name: 'ShopAFolder', video_folder_name: 'ShopAVideo' },
      ],
      active_shop_binding: null,
    },
  };
  const infoB = extractActiveShopBinding(packRespShopB, 'tb:b');
  assert.equal(infoB.hasBindingContract, true);
  assert.equal(infoB.folderName, '');
  assert.equal(infoB.videoFolderName, '');

  // URL 构造与提示解析：严禁拼接占位 shopId
  assert.equal(
    buildShopScopedUrl('https://mms.pinduoduo.com/goods/goods_add/index', {
      coreId: 'core_1',
      platform: 'pdd',
      shopId: 'pdd:1001',
    }),
    'https://mms.pinduoduo.com/goods/goods_add/index?coreId=core_1&platform=pdd&shopId=pdd%3A1001',
  );
  assert.equal(
    buildShopScopedUrl('https://mms.pinduoduo.com/goods/goods_add/index', {
      coreId: 'core_1',
      platform: 'pdd',
      shopId: '拼多多当前店铺',
    }),
    'https://mms.pinduoduo.com/goods/goods_add/index?coreId=core_1&platform=pdd',
  );
  assert.equal(extractUrlShopHint('https://mms.pinduoduo.com/material/upload?coreId=c1&shopId=pdd%3A1001'), 'pdd:1001');
  assert.equal(extractUrlShopHint('https://mms.pinduoduo.com/material/upload?shopId=pdd_current_shop'), '');

  for (const ph of FALLBACK_SHOP_IDS) {
    assert.equal(isPlaceholderShopId(ph), true);
    assert.equal(isConfirmedPublishShop({ shop_id: ph, shop_name: '真实店' }), false);
  }
});

test('PublishShopSwitcher renders unconfirmed badge, promo candidate import, and quick shop creation without innerHTML', async () => {
  const prevDoc = globalThis.document;
  const prevNode = globalThis.Node;
  const fakeDoc = createFakeDocument('https://mms.pinduoduo.com/material/upload');
  globalThis.document = fakeDoc;
  globalThis.Node = FakeNode;
  try {
    const shadow = new FakeNode('div');
    const selected = [];
    const imported = [];
    const created = [];
    const registered = [{ shop_id: 'pdd:1', platform: 'pdd', platform_shop_id: '1', shop_name: '拼多多主店' }];
    const candidates = normalizePromoCandidates(
      [
        { platform: 'pdd', shop_key: 'pdd:1', shop_id: '1', shop_name: '拼多多主店' },
        { platform: 'pdd', shop_key: 'pdd:2', shop_id: '2', shop_name: '拼多多副店' },
      ],
      registered,
      'pdd',
    );
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].shop_name, '拼多多副店');

    const switcher = createShopSwitcherController({
      shadow,
      el,
      platformLabel: '拼多多',
      getState: () => ({
        activeShop: null,
        publishShops: registered,
        promoCandidates: candidates,
        detectedShopName: '',
        shopSource: 'none',
      }),
      onSelectShop: async (s) => selected.push(s),
      onImportPromoCandidate: async (c) => imported.push(c),
      onCreateShop: async (payload) => created.push(payload),
    });

    const trigger = switcher.renderTrigger({ activeShop: null, shopSource: 'none' });
    assert.equal(trigger.getAttribute('data-shop-confirmed'), 'false');
    assert.match(trigger.textContent, /请先选择店铺/);

    trigger.click();
    const popover = shadow.querySelector('.sp-shop-popover');
    assert.equal(popover.classList.contains('is-open'), true);
    assert.match(popover.textContent, /拼多多主店/);
    assert.match(popover.textContent, /拼多多副店/);
    assert.match(popover.textContent, /\+ 新建店铺/);

    // 校验占位店铺名被拦截，绝不触发创建
    const inputs = popover.querySelectorAll('.sp-shop-create-input');
    const nameInput = inputs[0];
    const platIdInput = inputs[1];
    for (const fn of nameInput.listeners.get('input') || []) {
      fn({ target: { value: '拼多多当前店铺' } });
    }
    const submitBtn = popover.querySelectorAll('button').find((b) => b.textContent.includes('新建并切换'));
    submitBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(created.length, 0);
    assert.match(popover.textContent, /请输入真实店铺名称/);

    // 输入真实店铺名并提交创建
    const inputs2 = popover.querySelectorAll('.sp-shop-create-input');
    for (const fn of inputs2[0].listeners.get('input') || []) {
      fn({ target: { value: '拼多多新店' } });
    }
    for (const fn of inputs2[1].listeners.get('input') || []) {
      fn({ target: { value: '889900' } });
    }
    const submitBtn2 = popover.querySelectorAll('button').find((b) => b.textContent.includes('新建并切换'));
    submitBtn2.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(created.length, 1);
    assert.deepEqual(created[0], { shop_name: '拼多多新店', platform_shop_id: '889900' });

    // 重新打开弹窗并点击一键导入推广店铺
    trigger.click();
    const importBtn = popover.querySelectorAll('.sp-shop-item').find((b) => b.textContent.includes('拼多多副店'));
    assert.ok(importBtn);
    importBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(imported.length, 1);
    assert.equal(imported[0].shop_name, '拼多多副店');

    switcher.destroy();
  } finally {
    globalThis.document = prevDoc;
    globalThis.Node = prevNode;
  }
});

test('multi-shop publish bar & adapter source contracts and zero-innerHTML security check', () => {
  const files = [
    'shared/publish_shop.js',
    'content/publish/material_bar.js',
    'content/publish/publish_bar.js',
    'content/publish/adapters/pdd_adapter.js',
    'content/publish/adapters/tb_adapter.js',
    'content/publish/adapters/jd_adapter.js',
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    assert.equal(
      /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/.test(content),
      false,
      `${rel} 严禁出现 innerHTML / outerHTML / insertAdjacentHTML`,
    );
  }

  const matSrc = fs.readFileSync(path.join(ROOT_DIR, 'content/publish/material_bar.js'), 'utf8');
  assert.ok(matSrc.includes('MSG.PACK_SHOP_BINDING_SAVE'), 'material_bar 应通过 PACK_SHOP_BINDING_SAVE 按店铺写入目录绑定');
  assert.equal(matSrc.includes('MSG.PACK_DRAFT_PATCH'), false, 'material_bar 不应再通过共享 draft 全局覆写目录');
  assert.ok(matSrc.includes('请先选择店铺'), 'material_bar 未确认店铺时应显示请先选择店铺并阻断写操作');
  assert.ok(matSrc.includes('buildShopScopedUrl(platformInfo.publish'), '前往发布页填充应透传已确认 shopId');

  const pubSrc = fs.readFileSync(path.join(ROOT_DIR, 'content/publish/publish_bar.js'), 'utf8');
  assert.ok(pubSrc.includes('extractActiveShopBinding'), 'publish_bar 应优先读取 active_shop_binding');
  assert.ok(pubSrc.includes('请先选择店铺'), 'publish_bar 未确认店铺时应显示请先选择店铺并阻断填充/回执');
  assert.equal(pubSrc.includes('receipt.shopId || ctx.shopId'), false, 'publish_bar 回执严禁使用未确认占位 shopId');
  assert.ok(pubSrc.includes('shop_id: activeShopId'), 'publish_bar 所有映射/上传/回执请求必须携带已确认 shop_id');
});
