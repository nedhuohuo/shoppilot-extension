/**
 * 多店铺发布隔离 Dashboard UI 与同步提醒单元测试。
 *
 * 覆盖：
 * 1. shared/platform_sync_notice.js & dashboard.js 多店铺待更新摘要与悬停提示
 * 2. dashboard/components/publish_shop_bar.js 店铺总览条、历史数据认领横幅与店铺管理弹窗
 * 3. dashboard/components/platform_packs.js 店铺切换、按店目录绑定、映射/上传记录/sync-ack 隔离与共享资料包无污染
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  findAnyPlatformPendingState,
  findPlatformPendingState,
} from '../shared/platform_sync_notice.js';
import {
  buildPublishJumpUrl,
  findShopReadinessText,
  formatLegacyCountsText,
  renderPublishShopBar,
  renderPublishShopManagerModal,
} from '../dashboard/components/publish_shop_bar.js';
import { renderPlatformPacks } from '../dashboard/components/platform_packs.js';
import { renderPlatformPackCell } from '../dashboard/dashboard.js';
import { PLATFORM_URLS } from '../shared/protocol.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
      this.tagName = String(tagName || '').toUpperCase();
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = {};
      this.dataset = {};
      this.className = '';
      this.value = '';
      this.disabled = false;
      this.hidden = false;
      this.isConnected = true;
    }
    setAttribute(name, val) {
      const s = String(val);
      this.attributes.set(name, s);
      if (name === 'class') this.className = s;
      if (name === 'title') this.title = s;
      if (name === 'value') this.value = s;
    }
    getAttribute(name) {
      if (name === 'class') return this.className;
      return this.attributes.get(name) ?? null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const arr = this.listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    }
    dispatchEvent(ev) {
      const event = {
        type: ev.type,
        target: this,
        currentTarget: this,
        key: ev.key,
        stopPropagation() {},
        preventDefault() {},
        stopImmediatePropagation() {},
        ...ev,
      };
      for (const fn of [...(this.listeners.get(ev.type) || [])]) {
        fn(event);
      }
    }
    click() {
      this.dispatchEvent({ type: 'click' });
    }
    findAll(pred) {
      const out = [];
      const walk = (node) => {
        if (node instanceof FakeElement) {
          if (pred(node)) out.push(node);
          for (const c of node.childNodes) walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  const prevDoc = globalThis.document;
  const prevNode = globalThis.Node;
  globalThis.Node = FakeNode;
  globalThis.document = {
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeTextNode(text),
  };

  return {
    restore() {
      globalThis.document = prevDoc;
      globalThis.Node = prevNode;
    },
  };
}

test('platform_sync_notice & renderPlatformPackCell list specific stale shops in tooltip', () => {
  const shim = installDomShim();
  try {
    const product = {
      core_id: 'prod_ms_1',
      revision: 4,
      packs: {
        pdd: { pack_id: 'pk_pdd', blocking_count: 0, core_revision: 4 },
        tb: { pack_id: 'pk_tb', blocking_count: 0, core_revision: 4 },
        jd: null,
      },
      platform_sync: {
        pdd: {
          has_uploaded: true,
          upload_count: 4,
          needs_update: true,
          pack_stale: false,
          changes: [{ code: 'core_title', short_label: '标题更新', label: '商品标题已修改' }],
          stale_shops: [
            {
              shop_id: 'pdd:1001',
              shop_name: 'A店',
              changes: [{ code: 'core_title', short_label: '标题更新' }],
              summary_text: '标题更新',
            },
            {
              shop_id: 'pdd:1002',
              shop_name: 'B店',
              changes: [{ code: 'media_main', short_label: '主图更新' }],
              summary_text: '主图更新',
            },
          ],
          shops: [
            { shop_id: 'pdd:1001', shop_name: 'A店', has_uploaded: true, needs_update: true, upload_count: 2 },
            { shop_id: 'pdd:1002', shop_name: 'B店', has_uploaded: true, needs_update: true, upload_count: 2 },
            { shop_id: 'pdd:1003', shop_name: 'C店', has_uploaded: true, needs_update: false, upload_count: 1 },
          ],
        },
        tb: {
          has_uploaded: true,
          upload_count: 1,
          needs_update: false,
          pack_stale: false,
          stale_shops: [],
          shops: [{ shop_id: 'tb:2001', shop_name: '淘宝旗舰店', has_uploaded: true, needs_update: false, upload_count: 1 }],
        },
      },
    };

    const pddState = findPlatformPendingState(product, 'pdd');
    assert.equal(pddState.needsSync, true);
    assert.equal(pddState.badgeText, '待更新');
    assert.equal(pddState.summaryText, '待更新（A店、B店）：标题更新、主图更新');
    assert.deepEqual(pddState.staleShopNames, ['A店', 'B店']);

    const anyState = findAnyPlatformPendingState(product);
    assert.equal(anyState.needsSync, true);
    assert.equal(anyState.pendingCount, 1);
    assert.equal(anyState.badgeText, '待更新');
    assert.equal(anyState.summaryText, '拼多多：待更新（A店、B店）：标题更新、主图更新');

    const pddCell = renderPlatformPackCell(product, 'pdd');
    assert.equal(pddCell.textContent, '待更新');
    assert.equal(pddCell.getAttribute('title'), '待更新（A店、B店）：标题更新、主图更新');

    const tbCell = renderPlatformPackCell(product, 'tb');
    assert.equal(tbCell.textContent, '已就绪');

    // stale_shops 非空时即便顶层 needs_update 为 false 也必须判定待更新
    const staleOnlyState = findPlatformPendingState(
      {
        platform_sync: {
          jd: {
            has_uploaded: true,
            needs_update: false,
            stale_shops: [{ shop_id: 'jd:9', shop_name: '京东自营店', changes: [{ code: 'media_detail' }] }],
          },
        },
      },
      'jd',
    );
    assert.equal(staleOnlyState.needsSync, true);
    assert.equal(staleOnlyState.summaryText, '待更新（京东自营店）：详情更新');
  } finally {
    shim.restore();
  }
});

test('publish_shop_bar helpers, shop cards jump URLs, legacy claim banner, and manager modal', async () => {
  const shim = installDomShim();
  try {
    assert.equal(
      buildPublishJumpUrl('https://mms.pinduoduo.com/material/upload', 'core_1', 'pdd:101'),
      'https://mms.pinduoduo.com/material/upload?coreId=core_1&shopId=pdd%3A101',
    );
    assert.equal(
      buildPublishJumpUrl('https://example.com/page?tab=1', 'core_1', 'tb:202'),
      'https://example.com/page?tab=1&coreId=core_1&shopId=tb%3A202',
    );
    assert.equal(
      formatLegacyCountsText({ mappings_count: 5, draft_folders_count: 1, uploads_count: 0, receipts_count: 2 }),
      '素材映射 5 条、历史目录 1 个、发布回执 2 条',
    );
    assert.equal(
      findShopReadinessText({ shop_id: 'pdd:1' }, { activeShopId: 'pdd:1', activeMappedCount: 3, totalMaterials: 5 }),
      '已传 3/5',
    );

    const jumpedUrls = [];
    const claimedTargets = [];
    const selectedShops = [];
    const bar = renderPublishShopBar({
      platform: 'tb',
      platformInfo: PLATFORM_URLS.tb,
      coreId: 'tb_item_1',
      shops: [
        { shop_id: 'tb:1', platform: 'tb', shop_name: '犀牛旗舰店', platform_shop_id: '1' },
        { shop_id: 'tb:2', platform: 'tb', shop_name: '犀牛二店', platform_shop_id: '2' },
      ],
      promoCandidates: [{ platform: 'tb', shop_key: 'tb:3', shop_id: '3', shop_name: '犀牛三店' }],
      legacySummary: { has_legacy: true, mappings_count: 6, draft_folders_count: 1, uploads_count: 2, receipts_count: 0 },
      shopBindings: [
        { shop_id: 'tb:1', folder_name: '品牌 > A目录', video_folder_name: 'A视频' },
        { shop_id: 'tb:2', folder_name: '品牌 > B目录', video_folder_name: '' },
      ],
      syncShops: [
        { shop_id: 'tb:1', shop_name: '犀牛旗舰店', has_uploaded: true, needs_update: false, upload_count: 2 },
        { shop_id: 'tb:2', shop_name: '犀牛二店', has_uploaded: true, needs_update: true, upload_count: 1, summary_text: '主图更新' },
      ],
      activeShopId: 'tb:1',
      activeMappedCount: 4,
      totalMaterials: 4,
      tbHasVideo: true,
      onSelectShop: (sid) => selectedShops.push(sid),
      onOpenExternalUrl: (u) => jumpedUrls.push(u),
      onClaimLegacy: (sid) => claimedTargets.push(sid),
    });

    assert.match(bar.textContent, /检测到 淘宝\/千牛 存在未归属店铺的历史数据/);
    assert.match(bar.textContent, /素材映射 6 条、历史目录 1 个、上传记录 2 条/);
    assert.match(bar.textContent, /已传 4\/4/);
    assert.match(bar.textContent, /图: 品牌 > A目录/);
    assert.match(bar.textContent, /视: A视频/);

    // 切换店铺卡片
    const shop2Card = bar.findAll((n) => n.dataset?.shopCard === 'tb:2')[0];
    shop2Card.click();
    assert.deepEqual(selectedShops, ['tb:2']);

    // 卡片内直跳按钮携带 coreId 与对应 shopId
    const jumpImgBtn = bar.findAll((n) => n.dataset?.action === 'shop_jump_material' && n.dataset?.shopId === 'tb:2')[0];
    const jumpVidBtn = bar.findAll((n) => n.dataset?.action === 'shop_jump_video' && n.dataset?.shopId === 'tb:2')[0];
    const jumpPubBtn = bar.findAll((n) => n.dataset?.action === 'shop_jump_publish' && n.dataset?.shopId === 'tb:2')[0];
    jumpImgBtn.click();
    jumpVidBtn.click();
    jumpPubBtn.click();
    assert.equal(jumpedUrls[0], 'https://sucai.wangpu.taobao.com/?coreId=tb_item_1&shopId=tb%3A2');
    assert.equal(jumpedUrls[1], 'https://qn.taobao.com/home.htm/sucai-video/home?coreId=tb_item_1&shopId=tb%3A2');
    assert.equal(jumpedUrls[2], 'https://item.upload.taobao.com/sell/v2/publish.htm?coreId=tb_item_1&shopId=tb%3A2');

    // 选择目标店铺并点击归属历史数据
    const legacySelect = bar.findAll((n) => n.dataset?.field === 'legacy_target_shop')[0];
    legacySelect.value = 'tb:2';
    legacySelect.dispatchEvent({ type: 'change', target: legacySelect });
    const claimBtn = bar.findAll((n) => n.dataset?.action === 'claim_legacy')[0];
    claimBtn.click();
    assert.deepEqual(claimedTargets, ['tb:2']);

    // 店铺管理弹窗：新建、一键导入推广店铺、改名、无损合并
    const createdPayloads = [];
    const updatedPayloads = [];
    const mergedPayloads = [];
    let currentShops = [
      { shop_id: 'pdd:1', platform: 'pdd', shop_name: 'A店', platform_shop_id: '1' },
      { shop_id: 'pdd:2', platform: 'pdd', shop_name: '重复店', platform_shop_id: '' },
    ];
    let currentCandidates = [{ platform: 'pdd', shop_key: 'pdd:99', shop_id: '99', shop_name: '推广来的C店' }];

    const modal = renderPublishShopManagerModal({
      platform: 'pdd',
      platformLabel: '拼多多',
      shops: currentShops,
      promoCandidates: currentCandidates,
      onCreateShop: async (payload) => {
        createdPayloads.push(payload);
        const created = {
          shop_id: `pdd:${payload.platform_shop_id || 'new'}`,
          platform: 'pdd',
          shop_name: payload.shop_name,
          platform_shop_id: payload.platform_shop_id || '',
        };
        currentShops = [...currentShops, created];
        currentCandidates = currentCandidates.filter((c) => c.shop_name !== payload.shop_name);
        return { shops: currentShops, promo_candidates: currentCandidates };
      },
      onUpdateShop: async (payload) => {
        updatedPayloads.push(payload);
        currentShops = currentShops.map((s) => (s.shop_id === payload.shop_id ? { ...s, shop_name: payload.shop_name } : s));
        return { shops: currentShops, promo_candidates: currentCandidates };
      },
      onMergeShops: async (payload) => {
        mergedPayloads.push(payload);
        currentShops = currentShops.filter((s) => s.shop_id !== payload.source_shop_id);
        return { shops: currentShops, promo_candidates: currentCandidates };
      },
    });

    // 1) 一键导入推广店铺
    const importBtn = modal.findAll((n) => n.dataset?.action === 'import_promo_candidate')[0];
    importBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(createdPayloads[0], { platform: 'pdd', shop_name: '推广来的C店', platform_shop_id: '99' });
    assert.match(modal.textContent, /推广来的C店/);

    // 2) 新建店铺
    const nameInput = modal.findAll((n) => n.dataset?.field === 'create_shop_name')[0];
    const pidInput = modal.findAll((n) => n.dataset?.field === 'create_platform_shop_id')[0];
    nameInput.value = '手工新建D店';
    nameInput.dispatchEvent({ type: 'input', target: nameInput });
    pidInput.value = '888';
    pidInput.dispatchEvent({ type: 'input', target: pidInput });
    modal.findAll((n) => n.dataset?.action === 'create_shop_submit')[0].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(createdPayloads[1], { platform: 'pdd', shop_name: '手工新建D店', platform_shop_id: '888' });

    // 3) 改名
    modal.findAll((n) => n.dataset?.action === 'start_edit_shop' && n.dataset?.shopId === 'pdd:1')[0].click();
    const editInput = modal.findAll((n) => n.dataset?.field === 'edit_shop_name')[0];
    editInput.value = 'A店旗舰版';
    editInput.dispatchEvent({ type: 'input', target: editInput });
    modal.findAll((n) => n.dataset?.action === 'save_edit_shop' && n.dataset?.shopId === 'pdd:1')[0].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(updatedPayloads[0].shop_id, 'pdd:1');
    assert.equal(updatedPayloads[0].shop_name, 'A店旗舰版');

    // 4) 合并重复店铺
    modal.findAll((n) => n.dataset?.action === 'start_merge_shop' && n.dataset?.shopId === 'pdd:2')[0].click();
    modal.findAll((n) => n.dataset?.action === 'confirm_merge_shop' && n.dataset?.shopId === 'pdd:2')[0].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(mergedPayloads[0], { source_shop_id: 'pdd:2', target_shop_id: 'pdd:1' });
  } finally {
    shim.restore();
  }
});

test('platform_packs multi-shop isolation: switching shop scopes bindings, mappings, uploads, sync-ack, and protects shared pack', async () => {
  const shim = installDomShim();
  try {
    const sha1 = 'a'.repeat(64);
    const sha2 = 'b'.repeat(64);
    const latestCalls = [];
    const mappingCalls = [];
    const bindingSaves = [];
    const draftSaves = [];
    const compileCalls = [];
    const ackCalls = [];
    const claimCalls = [];
    const openedUrls = [];

    let legacyClaimed = false;
    const bindingsState = {
      'pdd:shopA': { shop_id: 'pdd:shopA', folder_name: 'A店专属目录' },
      'pdd:shopB': { shop_id: 'pdd:shopB', folder_name: 'B店专属目录' },
    };
    const syncShopsState = [
      { shop_id: 'pdd:shopA', shop_name: '拼多多A店', folder_name: 'A店专属目录', has_uploaded: true, needs_update: false, upload_count: 2, summary_text: '已同步' },
      { shop_id: 'pdd:shopB', shop_name: '拼多多B店', folder_name: 'B店专属目录', has_uploaded: true, needs_update: true, upload_count: 1, summary_text: '标题更新', changes: [{ code: 'core_title', short_label: '标题更新' }] },
    ];

    const product = {
      core_id: 'core_ms_9',
      title: '折叠车前包',
      model_code: 'BCT900',
      revision: 3,
      skus: [{ sku_id: 's1', spec: '黑色', merchant_code: 'BCT900-BK', stock: 50, enabled: true }],
      assets: [
        { asset_id: 'a1', role: 'main', sha256: sha1, filename: 'm1.jpg', disposition: 'use' },
        { asset_id: 'a2', role: 'detail', sha256: sha2, filename: 'd1.jpg', disposition: 'use' },
      ],
    };

    const root = renderPlatformPacks({
      product,
      initialPlatform: 'pdd',
      initialMode: 'view',
      loadPublishShops: async (plat) => ({
        shops:
          plat === 'pdd'
            ? [
                { shop_id: 'pdd:shopA', platform: 'pdd', shop_name: '拼多多A店', platform_shop_id: '101' },
                { shop_id: 'pdd:shopB', platform: 'pdd', shop_name: '拼多多B店', platform_shop_id: '202' },
              ]
            : [],
        promo_candidates: [],
        legacy_summary: {
          pdd: { has_legacy: !legacyClaimed, mappings_count: legacyClaimed ? 0 : 3, draft_folders_count: legacyClaimed ? 0 : 1, uploads_count: 0, receipts_count: 0 },
          tb: { has_legacy: false, mappings_count: 0, draft_folders_count: 0, uploads_count: 0, receipts_count: 0 },
          jd: { has_legacy: false, mappings_count: 0, draft_folders_count: 0, uploads_count: 0, receipts_count: 0 },
        },
      }),
      loadLatestPack: async (cid, plat, shopId) => {
        latestCalls.push({ cid, plat, shopId });
        const activeShopSync = syncShopsState.find((s) => s.shop_id === shopId) || null;
        return {
          pack: {
            pack_id: 'pk_shared_pdd',
            version: 1,
            pack: {
              core_revision: 3,
              title: '共享标题',
              media: {
                main: [{ sha256: sha1, role: 'main', filename: 'm1.jpg' }],
                sku: [],
                detail: [{ sha256: sha2, role: 'detail', filename: 'd1.jpg' }],
                video: [],
                supplement: [],
              },
            },
          },
          draft: { draft: { title: '共享标题' } },
          uploads:
            shopId === 'pdd:shopA'
              ? [{ upload_id: 'uA1', shop_id: 'pdd:shopA', shop_name: '拼多多A店', folder_name: 'A店专属目录', upload_type: 'material_upload', status: 'completed', core_revision: 3 }]
              : [{ upload_id: 'uB1', shop_id: 'pdd:shopB', shop_name: '拼多多B店', folder_name: 'B店专属目录', upload_type: 'material_upload', status: 'completed', core_revision: 2 }],
          sync_status: {
            has_uploaded: true,
            upload_count: 3,
            needs_update: syncShopsState.some((s) => s.needs_update),
            pack_stale: false,
            stale_shops: syncShopsState.filter((s) => s.needs_update),
            shops: syncShopsState,
            active_shop_sync: activeShopSync,
          },
          shop_bindings: Object.values(bindingsState),
          active_shop_binding: bindingsState[shopId] || null,
        };
      },
      loadMappings: async (q) => {
        mappingCalls.push(q);
        if (q.shop_id === 'pdd:shopA') {
          return [
            { local_sha256: sha1, role: 'main', folder_name: 'A店专属目录', remote_id: 'rA1' },
            { local_sha256: sha2, role: 'detail', folder_name: 'A店专属目录', remote_id: 'rA2' },
          ];
        }
        return [{ local_sha256: sha1, role: 'main', folder_name: 'B店专属目录', remote_id: 'rB1' }];
      },
      onSaveShopBinding: async (payload) => {
        bindingSaves.push(payload);
        bindingsState[payload.shop_id] = {
          ...(bindingsState[payload.shop_id] || { shop_id: payload.shop_id }),
          ...(payload.folder_name !== undefined ? { folder_name: payload.folder_name } : {}),
        };
        return bindingsState[payload.shop_id];
      },
      onSaveDraft: async (cid, plat, patch) => {
        draftSaves.push({ cid, plat, patch });
      },
      onCompilePack: async (cid, plat, payload) => {
        compileCalls.push({ cid, plat, payload });
        return { pack_id: 'pk_shared_pdd', version: 2, pack: { core_revision: 3, title: payload.title } };
      },
      onAckPlatformSync: async (plat, shopId) => {
        ackCalls.push({ plat, shopId });
        const target = syncShopsState.find((s) => s.shop_id === shopId);
        if (target) target.needs_update = false;
        return {
          sync_status: {
            has_uploaded: true,
            upload_count: 3,
            needs_update: syncShopsState.some((s) => s.needs_update),
            pack_stale: false,
            stale_shops: syncShopsState.filter((s) => s.needs_update),
            shops: [...syncShopsState],
            active_shop_sync: target ? { ...target } : null,
          },
        };
      },
      onClaimLegacyShops: async (payload) => {
        claimCalls.push(payload);
        legacyClaimed = true;
        return { ok: true };
      },
      onOpenExternalUrl: (u) => openedUrls.push(u),
    });

    await new Promise((r) => setTimeout(r, 30));

    // 1. 初始默认选中第一个店铺（拼多多A店，已同步，已传 2/2）
    assert.equal(latestCalls[0].shopId, 'pdd:shopA');
    assert.equal(mappingCalls[0].shop_id, 'pdd:shopA');
    assert.equal(mappingCalls[0].folder_name, 'A店专属目录');
    assert.match(root.textContent, /平台上传记录 · 拼多多A店 \(1\)/);
    assert.match(root.textContent, /素材空间远端映射 · 拼多多A店 \(2\)/);
    assert.equal(
      root.findAll((n) => n.dataset?.action === 'dismiss_sync_alert').length,
      0,
      'A店已同步，操作栏不应展示 A 店的移除待更新按钮',
    );
    // 顶部「素材空间上传」按钮自动携带当前选中的 shopId
    const topMatBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '素材空间上传')[0];
    topMatBtn.click();
    assert.equal(openedUrls[0], 'https://mms.pinduoduo.com/material/upload?coreId=core_ms_9&shopId=pdd%3AshopA');

    // 2. 认领历史未归属数据后横幅消失
    assert.equal(root.findAll((n) => n.dataset?.banner === 'legacy_claim').length, 1);
    root.findAll((n) => n.dataset?.action === 'claim_legacy')[0].click();
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(claimCalls[0], { platform: 'pdd', target_shop_id: 'pdd:shopA' });
    assert.equal(root.findAll((n) => n.dataset?.banner === 'legacy_claim').length, 0);

    // 3. 切换到 B 店：拉取 B 店专属映射/上传记录，并显示 B 店的待更新与移除待更新按钮
    root.findAll((n) => n.dataset?.shopCard === 'pdd:shopB')[0].click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(latestCalls.at(-1).shopId, 'pdd:shopB');
    assert.equal(mappingCalls.at(-1).shop_id, 'pdd:shopB');
    assert.equal(mappingCalls.at(-1).folder_name, 'B店专属目录');
    assert.match(root.textContent, /平台上传记录 · 拼多多B店 \(1\)/);
    assert.match(root.textContent, /素材空间远端映射 · 拼多多B店 \(1\)/);
    const bDismissBtn = root.findAll((n) => n.dataset?.action === 'dismiss_sync_alert')[0];
    assert.ok(bDismissBtn, '切换到待更新的 B 店后应展示移除待更新按钮');
    bDismissBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(ackCalls[0], { plat: 'pdd', shopId: 'pdd:shopB' });

    // 4. 进入编辑态修改 B 店目录 -> 调用 onSaveShopBinding 而非共享 onSaveDraft；
    //    保存共享资料包 -> onSaveDraft/onCompilePack 不含 shop_id 与 folder_name
    root.findAll((n) => String(n.className || '').includes('packs-enter-edit-btn'))[0].click();
    await new Promise((r) => setTimeout(r, 20));
    const folderInput = root.findAll((n) => String(n.className || '').includes('packs-folder-input'))[0];
    assert.equal(folderInput.value, 'B店专属目录');
    folderInput.value = 'B店新目录';
    folderInput.dispatchEvent({ type: 'input', target: folderInput });
    folderInput.dispatchEvent({ type: 'blur', target: folderInput });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(bindingSaves[0], {
      core_id: 'core_ms_9',
      platform: 'pdd',
      shop_id: 'pdd:shopB',
      folder_name: 'B店新目录',
    });
    assert.equal(draftSaves.length, 0, '修改单店目录不得写入共享草稿');

    root.findAll((n) => String(n.className || '').includes('packs-floating-confirm-btn'))[0].click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(compileCalls.length, 1);
    assert.equal('shop_id' in compileCalls[0].payload, false, '编译共享资料包不得透传 shop_id');
    assert.equal('folder_name' in compileCalls[0].payload, false, '编译共享资料包不得透传单店目录');
    if (draftSaves.length > 0) {
      assert.equal('shop_id' in draftSaves[0].patch, false);
      assert.equal('folder_name' in draftSaves[0].patch, false);
    }

    // 5. 切到尚无发布店铺的 TB 平台：严禁以占位 shop_id 调用 loadMappings
    const mappingCountBeforeTb = mappingCalls.length;
    const tbSubtab = root.findAll((n) => String(n.className || '').includes('packs-subtab'))[1];
    tbSubtab.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(mappingCalls.length, mappingCountBeforeTb, '未配置店铺时严禁用占位 shop_id 拉取映射');
  } finally {
    shim.restore();
  }
});

test('multi-shop regression: unuploaded shop never leaks stale badge, direct compile flushes dirty folder binding, and dashboard ack refreshes changes', async () => {
  const shim = installDomShim();
  try {
    const sha1 = 'c'.repeat(64);
    const bindingSaves = [];
    const compilePayloads = [];
    const bindingsState = {
      'tb:shopA': { shop_id: 'tb:shopA', folder_name: 'A图片夹', video_folder_name: 'A视频夹' },
      'tb:shopC': { shop_id: 'tb:shopC', folder_name: 'C旧图片夹', video_folder_name: 'C旧视频夹' },
    };

    const root = renderPlatformPacks({
      product: {
        core_id: 'tb_reg_1',
        title: '双仓测试包',
        revision: 2,
        skus: [],
        assets: [
          { asset_id: 'a1', role: 'main', sha256: sha1, filename: 'm1.jpg', disposition: 'use', mime_type: 'image/jpeg' },
        ],
      },
      initialPlatform: 'tb',
      initialMode: 'view',
      loadPublishShops: async () => ({
        shops: [
          { shop_id: 'tb:shopC', platform: 'tb', shop_name: '未上传C店' },
          { shop_id: 'tb:shopA', platform: 'tb', shop_name: '已传待更新A店' },
        ],
        promo_candidates: [],
        legacy_summary: { tb: { has_legacy: false, mappings_count: 0, draft_folders_count: 0, uploads_count: 0, receipts_count: 0 } },
      }),
      loadLatestPack: async (_cid, _plat, shopId) => ({
        pack: {
          pack_id: 'pk_tb_reg',
          version: 1,
          pack: {
            core_revision: 2,
            title: '双仓测试包',
            media: { main: [{ sha256: sha1, role: 'main', filename: 'm1.jpg', mime_type: 'image/jpeg' }], sku: [], detail: [], video: [], supplement: [] },
          },
        },
        draft: { draft: { title: '双仓测试包' } },
        uploads: [],
        sync_status: {
          has_uploaded: true,
          upload_count: 3,
          needs_update: true,
          pack_stale: false,
          spaces: { image: { status: 'stale', stale: true, partial: false } },
          stale_shops: [{ shop_id: 'tb:shopA', shop_name: '已传待更新A店', changes: [{ code: 'core_title' }] }],
          // shopC 从未上传，不在 sync_status.shops 中且 active_shop_sync 为 null
          shops: [{ shop_id: 'tb:shopA', shop_name: '已传待更新A店', has_uploaded: true, needs_update: true, upload_count: 3 }],
          active_shop_sync: shopId === 'tb:shopA' ? { shop_id: 'tb:shopA', has_uploaded: true, needs_update: true, upload_count: 3 } : null,
        },
        shop_bindings: Object.values(bindingsState),
        active_shop_binding: bindingsState[shopId] || null,
      }),
      loadMappings: async () => [],
      onSaveShopBinding: async (payload) => {
        bindingSaves.push(payload);
        bindingsState[payload.shop_id] = { ...(bindingsState[payload.shop_id] || { shop_id: payload.shop_id }), ...payload };
        return bindingsState[payload.shop_id];
      },
      onSaveDraft: async () => {},
      onCompilePack: async (_cid, _plat, payload) => {
        compilePayloads.push(payload);
        return { pack_id: 'pk_tb_reg', version: 2, pack: { core_revision: 2, title: payload.title } };
      },
      onAckPlatformSync: async () => ({}),
    });

    await new Promise((r) => setTimeout(r, 30));

    // 1. 默认选中未上传的 C 店（active_shop_sync === null）：绝不串显 A 店的「待更新」与图片空间 stale 告警
    assert.equal(root.findAll((n) => n.dataset?.action === 'dismiss_sync_alert').length, 0, '未上传店铺不得串显他店待更新徽标');
    const historyCard = root.findAll((n) => n.dataset?.card === 'upload_history')[0];
    assert.match(historyCard.textContent, /尚未上传/);
    const imgBadge = root.findAll((n) => n.dataset?.spaceBadge === 'image')[0];
    assert.equal(String(imgBadge?.className || '').includes('tag-sync-alert'), false, '未上传店铺不得串显平台级 image stale 告警');

    // 2. 进入编辑态修改 folder_name 与 video_folder_name 后不触发 blur 直接点「确认保存并生成资料包」
    root.findAll((n) => String(n.className || '').includes('packs-enter-edit-btn'))[0].click();
    await new Promise((r) => setTimeout(r, 20));
    const folderInput = root.findAll((n) => String(n.className || '').includes('packs-folder-input'))[0];
    const videoInput = root.findAll((n) => n.dataset?.field === 'video_folder_name')[0];
    folderInput.value = 'C未失焦新图片夹';
    folderInput.dispatchEvent({ type: 'input', target: folderInput });
    videoInput.value = 'C未失焦新视频夹';
    videoInput.dispatchEvent({ type: 'input', target: videoInput });

    root.findAll((n) => String(n.className || '').includes('packs-floating-confirm-btn'))[0].click();
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(bindingSaves.length, 1, '直接点击生成资料包应先通过 persistShopFolderBinding 保存未失焦的目录改动');
    assert.deepEqual(bindingSaves[0], {
      core_id: 'tb_reg_1',
      platform: 'tb',
      shop_id: 'tb:shopC',
      folder_name: 'C未失焦新图片夹',
      video_folder_name: 'C未失焦新视频夹',
    });
    assert.equal(compilePayloads.length, 1);
    assert.equal('folder_name' in compilePayloads[0], false);
    assert.equal('video_folder_name' in compilePayloads[0], false);

    // 3. dashboard.js 的 onAckPlatformSync 同步刷新列表缓存的 changes 与 pack_changes
    const dashSrc = fs.readFileSync(path.join(ROOT_DIR, 'dashboard/dashboard.js'), 'utf8');
    assert.match(dashSrc, /changes:\s*Array\.isArray\(nextSync\.changes\)\s*\?\s*nextSync\.changes\s*:\s*\[\]/);
    assert.match(dashSrc, /pack_changes:\s*Array\.isArray\(nextSync\.pack_changes\)\s*\?\s*nextSync\.pack_changes\s*:\s*\[\]/);
  } finally {
    shim.restore();
  }
});

test('multi-shop dashboard files keep zero innerHTML and no sub-12px font sizes', () => {
  for (const rel of [
    'shared/platform_sync_notice.js',
    'dashboard/components/publish_shop_bar.js',
    'dashboard/components/platform_packs.js',
    'dashboard/dashboard.js',
  ]) {
    const src = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    assert.doesNotMatch(src, /\.innerHTML\s*=/, `${rel} must not assign innerHTML`);
  }
  const css = fs.readFileSync(path.join(ROOT_DIR, 'dashboard/dashboard.css'), 'utf8');
  assert.doesNotMatch(css, /font-size:\s*(10(?:\.\d+)?|11(?:\.\d+)?)px/);
});
