import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { API_ENDPOINTS, MSG, UNSET_BRAND_ID } from '../shared/protocol.js';
import {
  ASSET_MERGE_MODES,
  COLLECT_STATES,
  createTbCollector,
  filterBindableManualFolders,
  matchRecommendedManualFolder,
} from '../content/collect/tb_collector.js';
import {
  isManualProduct,
  renderCreateProductModalView,
  renderManualProductBadge,
} from '../dashboard/dashboard.js';
import {
  chooseDefaultMergeDirection,
  renderProductMergeModal,
  sortMergeCandidates,
} from '../dashboard/components/product_merge_modal.js';
import { renderDamGallery } from '../dashboard/components/dam_gallery.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXT_ROOT = path.resolve(__dirname, '..');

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
    }
    set innerHTML(_v) {
      throw new Error('TEST GUARD: 严禁使用 innerHTML');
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
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      this.listeners.set(
        type,
        list.filter((f) => f !== fn),
      );
    }
    dispatchEvent(evt) {
      const list = this.listeners.get(evt.type) || [];
      for (const fn of list) {
        fn({
          preventDefault() {},
          stopPropagation() {},
          ...evt,
          target: evt.target ?? this,
          currentTarget: this,
        });
      }
      return true;
    }
    click() {
      this.dispatchEvent({ type: 'click' });
    }
    findAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const child of this.childNodes) {
        if (child instanceof FakeElement) child.findAll(predicate, out);
      }
      return out;
    }
  }

  const prevDoc = globalThis.document;
  const prevNode = globalThis.Node;
  const docListeners = new Map();
  globalThis.Node = FakeNode;
  globalThis.document = {
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (txt) => new FakeTextNode(txt),
    addEventListener: (type, fn) => {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener: (type, fn) => {
      const list = docListeners.get(type) || [];
      docListeners.set(
        type,
        list.filter((f) => f !== fn),
      );
    },
  };

  return () => {
    globalThis.document = prevDoc;
    globalThis.Node = prevNode;
  };
}

function sampleContextJson(itemId = '889900112233') {
  return JSON.stringify({
    loaderData: {
      home: {
        data: {
          res: {
            item: { itemId, title: '测试淘宝商品', images: ['https://img.alicdn.com/a.jpg'] },
            seller: { sellerNick: '测试店' },
            skuBase: { skus: [] },
          },
        },
      },
    },
  });
}

test('protocol 与 service_worker 完整声明 MSG.PRODUCT_CREATE 且不向 Content Script 泄露 Token', () => {
  assert.equal(MSG.PRODUCT_CREATE, 'ext.products.create');
  assert.equal(API_ENDPOINTS.products, '/api/ext/v1/products');

  const swSrc = fs.readFileSync(path.join(EXT_ROOT, 'background/service_worker.js'), 'utf8');
  assert.match(swSrc, /case\s+MSG\.PRODUCT_CREATE:/);
  assert.match(swSrc, /API_ENDPOINTS\.products/);

  // 零 innerHTML + Content Script 绝不接触 X-Ext-Token
  const checkedFiles = [
    'dashboard/dashboard.js',
    'content/collect/collector_bar.js',
    'content/collect/tb_collector.js',
    'background/service_worker.js',
    'shared/protocol.js',
  ];
  for (const rel of checkedFiles) {
    const src = fs.readFileSync(path.join(EXT_ROOT, rel), 'utf8');
    assert.doesNotMatch(src, /\.innerHTML\s*=/, `${rel} 严禁使用 innerHTML`);
  }
  for (const rel of ['content/collect/collector_bar.js', 'content/collect/tb_collector.js']) {
    const src = fs.readFileSync(path.join(EXT_ROOT, rel), 'utf8');
    assert.doesNotMatch(src, /X-Ext-Token|bridgeToken/, `${rel} 严禁接触本地配对 Token`);
  }
});

test('filterBindableManualFolders 仅保留尚未绑定 TB 商品的手工产品文件夹', () => {
  const list = [
    { core_id: 'man_001', title: '手工包A', source_platform: 'manual' },
    { core_id: 'tb_123456', title: '淘宝已抓包', source_platform: 'tb' },
    { core_id: 'man_002', title: '手工包B', source_platform: 'MANUAL' },
    { core_id: 'man_003', title: '已绑定TB的手工包', source_platform: 'tb', source_item_id: '999888777' },
    { title: '缺少core_id', source_platform: 'manual' },
  ];
  const filtered = filterBindableManualFolders(list);
  assert.deepEqual(
    filtered.map((x) => x.core_id),
    ['man_001', 'man_002'],
  );
});

test('tb_collector：未绑定 TB 商品时拉取手工文件夹列表、透传 target_core_id 与 merge_mode，并处理绑定完成与冲突错误', async () => {
  const sentCalls = [];
  let startResp = { job_id: 'job_target_1', status: 'RUNNING', core_id: 'man_001' };

  const collector = createTbCollector({
    getPageUrl: () => 'https://detail.tmall.com/item.htm?id=889900112233',
    probeFn: async () => ({
      risk: { url: 'https://detail.tmall.com/item.htm?id=889900112233', title: '测试', context_ready: true, hit_selectors: [] },
      contextJson: sampleContextJson('889900112233'),
      videoUrls: [],
      descPayload: null,
    }),
    sendMessage: async (msg) => {
      sentCalls.push(msg);
      if (msg.type === MSG.COLLECT_CHECK) {
        return { ok: true, data: { exists: false, platform: 'tb', item_id: '889900112233' } };
      }
      if (msg.type === MSG.PRODUCTS_LIST) {
        return {
          ok: true,
          data: [
            { core_id: 'man_001', title: '手工文件夹A', source_platform: 'manual', specific_model: 'BCT01' },
            { core_id: 'tb_555555', title: '已绑定TB商品', source_platform: 'tb', source_item_id: '555555' },
          ],
        };
      }
      if (msg.type === MSG.RISK_GET_STATE) {
        return { ok: true, data: { breaks: {} } };
      }
      if (msg.type === MSG.CHECK_TB_LOGIN_COOKIES) {
        return { ok: true, data: { logged: true, matchedNames: ['unb', 'cookie2'] } };
      }
      if (msg.type === MSG.COLLECT_TB_START) {
        return { ok: true, data: startResp };
      }
      return { ok: true, data: {} };
    },
  });

  // 1. 查重后自动拉取手工文件夹列表
  await collector.checkDedupe('889900112233');
  let st = collector.getState();
  assert.equal(st.manualFolders.length, 1);
  assert.equal(st.manualFolders[0].core_id, 'man_001');
  assert.equal(st.selectedTargetCoreId, '');
  assert.equal(st.assetMergeMode, ASSET_MERGE_MODES.APPEND);

  // 2. 选择手工文件夹（默认 append 模式）并启动采集
  collector.setTargetCoreId('man_001');
  assert.equal(collector.getState().selectedTargetCoreId, 'man_001');
  assert.equal(collector.getState().assetMergeMode, ASSET_MERGE_MODES.APPEND);

  await collector.startCollect({
    itemId: '889900112233',
    scopes: { main: true, sku: true, detail: false, video: false },
  });
  const firstStartCall = sentCalls.find((c) => c.type === MSG.COLLECT_TB_START);
  assert.equal(firstStartCall.payload.target_core_id, 'man_001');
  assert.equal(firstStartCall.payload.asset_merge_mode, 'append');

  // 3. 收到 COMPLETE 进度后自动转为一对一已绑定态，并从可选手工文件夹列表中移除
  collector.handleProgressMessage({
    type: MSG.COLLECT_JOB_PROGRESS,
    job_id: 'job_target_1',
    status: 'COMPLETE',
    core_id: 'man_001',
    counts: { main: 2, sku: 1, detail: 0, video: 0 },
  });
  st = collector.getState();
  assert.equal(st.status, COLLECT_STATES.COMPLETE);
  assert.equal(st.dedupe.exists, true);
  assert.equal(st.dedupe.core_id, 'man_001');
  assert.equal(st.dedupe.title, '手工文件夹A');
  assert.equal(st.selectedTargetCoreId, '');
  assert.equal(st.manualFolders.length, 0);

  // 4. 后端返回一对一冲突 FAILED 时，状态直接进入 FAILED 并保留清晰冲突原因
  const conflictCollector = createTbCollector({
    getPageUrl: () => 'https://detail.tmall.com/item.htm?id=889900112233',
    probeFn: async () => ({
      risk: { url: 'https://detail.tmall.com/item.htm?id=889900112233', title: '测试', context_ready: true, hit_selectors: [] },
      contextJson: sampleContextJson('889900112233'),
      videoUrls: [],
      descPayload: null,
    }),
    sendMessage: async (msg) => {
      if (msg.type === MSG.COLLECT_CHECK) return { ok: true, data: { exists: false } };
      if (msg.type === MSG.PRODUCTS_LIST) {
        return { ok: true, data: [{ core_id: 'man_002', title: '手工文件夹B', source_platform: 'manual' }] };
      }
      if (msg.type === MSG.RISK_GET_STATE) return { ok: true, data: { breaks: {} } };
      if (msg.type === MSG.CHECK_TB_LOGIN_COOKIES) return { ok: true, data: { logged: true, matchedNames: ['unb'] } };
      if (msg.type === MSG.COLLECT_TB_START) {
        assert.equal(msg.payload.target_core_id, 'man_002');
        assert.equal(msg.payload.asset_merge_mode, 'replace');
        return {
          ok: true,
          data: {
            status: 'FAILED',
            reason: '该淘宝商品（889900112233）已绑定到产品文件夹「手工文件夹A」（man_001），不允许重复绑定多个产品文件夹',
          },
        };
      }
      return { ok: true, data: {} };
    },
  });
  await conflictCollector.checkDedupe('889900112233');
  conflictCollector.setTargetCoreId('man_002');
  conflictCollector.setAssetMergeMode('replace');
  await conflictCollector.startCollect({
    itemId: '889900112233',
    scopes: { main: true, sku: false, detail: false, video: false },
  });
  assert.equal(conflictCollector.getState().status, COLLECT_STATES.FAILED);
  assert.match(conflictCollector.getState().reason, /不允许重复绑定多个产品文件夹/);
});

test('tb_collector：当前 TB 商品已绑定时锁定一对一，不拉取可选手工文件夹也不发送其他 target_core_id', async () => {
  const sentCalls = [];
  const collector = createTbCollector({
    getPageUrl: () => 'https://detail.tmall.com/item.htm?id=777766665555',
    probeFn: async () => ({
      risk: { url: 'https://detail.tmall.com/item.htm?id=777766665555', title: '测试', context_ready: true, hit_selectors: [] },
      contextJson: sampleContextJson('777766665555'),
      videoUrls: [],
      descPayload: null,
    }),
    sendMessage: async (msg) => {
      sentCalls.push(msg);
      if (msg.type === MSG.COLLECT_CHECK) {
        return {
          ok: true,
          data: { exists: true, core_id: 'man_bound_1', title: '已绑定文件夹', revision: 2 },
        };
      }
      if (msg.type === MSG.RISK_GET_STATE) return { ok: true, data: { breaks: {} } };
      if (msg.type === MSG.CHECK_TB_LOGIN_COOKIES) return { ok: true, data: { logged: true, matchedNames: ['unb'] } };
      if (msg.type === MSG.COLLECT_TB_START) return { ok: true, data: { job_id: 'job_2', status: 'RUNNING' } };
      return { ok: true, data: {} };
    },
  });

  await collector.checkDedupe('777766665555');
  assert.equal(sentCalls.some((c) => c.type === MSG.PRODUCTS_LIST), false);
  assert.deepEqual(collector.getState().manualFolders, []);

  // 即使尝试传入另一个 targetCoreId，因为已绑定，绝不会透传 target_core_id 破坏一对一
  await collector.startCollect({
    itemId: '777766665555',
    targetCoreId: 'man_other',
    scopes: { main: true, sku: false, detail: false, video: false },
  });
  const startCall = sentCalls.find((c) => c.type === MSG.COLLECT_TB_START);
  assert.equal('target_core_id' in startCall.payload, false);
});

test('dashboard 新建产品文件夹模态框与手工新建标识（零 innerHTML）', () => {
  const restore = installDomShim();
  try {
    assert.equal(isManualProduct({ source_platform: 'manual' }), true);
    assert.equal(isManualProduct({ source_platform: 'tb' }), false);

    const manualBadge = renderManualProductBadge({ source_platform: 'manual' });
    assert.ok(manualBadge);
    assert.equal(manualBadge.textContent, '手工新建');
    assert.match(manualBadge.className, /is-manual/);
    assert.equal(renderManualProductBadge({ source_platform: 'tb' }), null);

    let submitted = 0;
    let closed = 0;
    const modal = {
      title: '',
      model_code: '',
      specific_model: '',
      brand_id: UNSET_BRAND_ID,
      source_shop_name: '',
      creating: false,
      error: '',
    };
    const root = renderCreateProductModalView({
      modal,
      brands: [{ brand_id: 'brd_1', kind: 'brand', name: '示例品牌', publish_name: 'DemoBrand', status: 'active' }],
      shops: [
        { key: '示例旗舰店', label: '示例旗舰店', count: 3, is_other: false },
        { key: '__other__', label: '其他', count: 1, is_other: true },
      ],
      onSubmit: () => {
        submitted += 1;
      },
      onClose: () => {
        closed += 1;
      },
    });
    assert.ok(root);

    const buttons = root.findAll((el) => el.tagName === 'BUTTON');
    const submitBtn = buttons.find((b) => b.textContent.includes('创建并进入素材管理'));
    const cancelBtn = buttons.find((b) => b.textContent === '取消');
    assert.ok(submitBtn);
    assert.equal(submitBtn.disabled, true);

    // 输入必填标题后按钮可用
    const inputs = root.findAll((el) => el.tagName === 'INPUT');
    const titleInput = inputs[0];
    titleInput.value = '手工新建骑行包';
    titleInput.dispatchEvent({ type: 'input' });
    assert.equal(modal.title, '手工新建骑行包');
    assert.equal(submitBtn.disabled, false);

    // 选择已有店铺预设自动填入店铺名
    const selects = root.findAll((el) => el.tagName === 'SELECT');
    const shopPreset = selects.find((s) => s.getAttribute('aria-label') === '快速选择已有店铺分组');
    assert.ok(shopPreset);
    shopPreset.value = '示例旗舰店';
    shopPreset.dispatchEvent({ type: 'change' });
    assert.equal(modal.source_shop_name, '示例旗舰店');

    submitBtn.click();
    assert.equal(submitted, 1);

    cancelBtn.click();
    assert.equal(closed, 1);
  } finally {
    restore();
  }
});

test('tb_collector：自动按型号匹配推荐手工产品文件夹并预选绑定，且尊重用户手动切换', async () => {
  const manualList = [
    { core_id: 'man_other', source_platform: 'manual', title: '示例品牌尾包', specific_model: 'RK18500' },
    { core_id: 'man_299', source_platform: 'manual', title: '示例品牌前包预留视频', specific_model: 'BCT0299' },
    { core_id: 'tb_111', source_platform: 'tb', title: '已绑定 BCT0299', specific_model: 'BCT0299' },
  ];

  // 1) 纯函数匹配校验
  const hit = matchRecommendedManualFolder(manualList, {
    title: 'DemoBrand 示例品牌折叠车防水前包 BCT0299 骑行装备',
  });
  assert.ok(hit);
  assert.equal(hit.coreId, 'man_299');
  assert.equal(hit.matchedToken, 'BCT0299');

  // 2) 集成到 collector：首次 checkDedupe 自动预选 man_299，用户改回自动新建后再次刷新不覆盖用户选择
  const collector = createTbCollector({
    getPageUrl: () => 'https://detail.tmall.com/item.htm?id=9988776655',
    getPageHintText: () => ({ title: '示例品牌车前包 BCT0299 防水包', text: '' }),
    sendMessage: async (msg) => {
      if (msg.type === MSG.COLLECT_CHECK) return { ok: true, data: { exists: false } };
      if (msg.type === MSG.PRODUCTS_LIST) return { ok: true, data: manualList };
      return { ok: true, data: {} };
    },
  });

  await collector.checkDedupe('9988776655');
  assert.equal(collector.getState().recommendedManualMatch?.coreId, 'man_299');
  assert.equal(collector.getState().selectedTargetCoreId, 'man_299');
  assert.equal(collector.getState().assetMergeMode, ASSET_MERGE_MODES.APPEND);

  // 用户手动切回「自动新建文件夹」后再次刷新状态，尊重用户选择
  collector.setTargetCoreId('');
  await collector.checkDedupe('9988776655');
  assert.equal(collector.getState().selectedTargetCoreId, '');
  assert.equal(collector.getState().recommendedManualMatch?.coreId, 'man_299');
});

test('DAM 原始素材页默认上传分区为本地留档区（backup）且事后合并弹窗方向与默认归类正确', () => {
  const restore = installDomShim();
  try {
    // 1) DAM 上传下拉默认值为 backup（本地留档区）
    const damRoot = renderDamGallery({
      product: {
        core_id: 'man_test_1',
        title: '测试商品',
        specific_model: 'BCT0299',
        assets: [],
        skus: [],
      },
    });
    const damSelects = damRoot.findAll((n) => n.tagName === 'SELECT');
    const uploadRoleSelect = damSelects.find((s) =>
      s.childNodes.some((opt) => opt.textContent.includes('本地备份') || opt.textContent.includes('本地留档区')),
    );
    assert.ok(uploadRoleSelect, '应存在上传归类下拉框');
    assert.equal(uploadRoleSelect.value, 'backup', '默认上传归类必须是本地留档区 (backup)');
    assert.equal(
      uploadRoleSelect.childNodes[0].getAttribute('value'),
      'backup',
      '本地留档区选项应排在首位',
    );

    // 2) 事后合并方向推荐：手工档案自动作为 source，TB 采集档案作为 target
    const manProd = { core_id: 'man_299', source_platform: 'manual', title: '手工 BCT0299', specific_model: 'BCT0299', total_assets: 2 };
    const tbProd = { core_id: 'tb_9988', source_platform: 'tb', title: '淘宝 BCT0299', specific_model: 'BCT0299', total_assets: 12 };
    const otherProd = { core_id: 'tb_1111', source_platform: 'tb', title: '其他商品', specific_model: 'RK999', total_assets: 5 };

    const dir = chooseDefaultMergeDirection(tbProd, manProd);
    assert.deepEqual(dir, { sourceCoreId: 'man_299', targetCoreId: 'tb_9988' });

    const sorted = sortMergeCandidates([otherProd, manProd, tbProd], tbProd);
    assert.equal(sorted[0].core_id, 'man_299', '同型号手工档案应排在候选首位');

    let confirmed = 0;
    const mergeRoot = renderProductMergeModal({
      modal: {
        sourceCoreId: 'man_299',
        targetCoreId: 'tb_9988',
        assetRoleMode: 'all_to_backup',
        merging: false,
        error: '',
      },
      products: [manProd, tbProd, otherProd],
      onConfirm: () => {
        confirmed += 1;
      },
    });
    assert.ok(mergeRoot);
    assert.equal(API_ENDPOINTS.productsMerge, '/api/ext/v1/products/merge');
    const confirmBtn = mergeRoot.findAll((n) => n.tagName === 'BUTTON').find((b) => b.textContent.includes('确认无损合并'));
    assert.ok(confirmBtn);
    assert.equal(confirmBtn.disabled, false);
    confirmBtn.click();
    assert.equal(confirmed, 1);
  } finally {
    restore();
  }
});
