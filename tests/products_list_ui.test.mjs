import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCoverThumbLoader, resolveProductCoverSha256 } from '../shared/product_cover.js';
import { renderDamGallery } from '../dashboard/components/dam_gallery.js';
import {
  renderAssetStatsCell,
  renderPlatformPackCell,
  renderProductCoverThumb,
  renderProductMetaBadges,
  renderProductRowActions,
} from '../dashboard/dashboard.js';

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
    contains(target) {
      if (target === this) return true;
      return this.childNodes.some((c) => typeof c.contains === 'function' && c.contains(target));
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
      this.hidden = false;
      this.disabled = false;
    }
    setAttribute(name, val) {
      const s = String(val);
      this.attributes.set(name, s);
      if (name === 'class') this.className = s;
      if (name === 'hidden') this.hidden = true;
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
        key: ev.key,
        stopPropagation() {},
        preventDefault() {},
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
  const docListeners = new Map();
  globalThis.Node = FakeNode;
  globalThis.document = {
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeTextNode(text),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const arr = docListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchClick: (target) => {
      for (const fn of [...(docListeners.get('click') || [])]) {
        fn({ type: 'click', target });
      }
    },
  };

  return () => {
    globalThis.document = prevDoc;
    globalThis.Node = prevNode;
  };
}

test('首张主图方形图标：自动加载首图、复用缓存、支持点击预览与无图占位', async () => {
  const restore = installDomShim();
  try {
    const fetchCalls = [];
    const loader = createCoverThumbLoader({
      fetchFile: async (sha256, width) => {
        fetchCalls.push({ sha256, width });
        return { ok: true, data: { base64: Buffer.from('img').toString('base64'), contentType: 'image/jpeg' } };
      },
      createObjectUrl: () => 'blob:cover-main-01',
    });

    assert.equal(resolveProductCoverSha256({ cover_sha256: 'sha_main_01' }), 'sha_main_01');

    let previewed = null;
    const prod = {
      core_id: 'tb_1001',
      title: '示例品牌折叠车前包',
      cover_sha256: 'sha_main_01',
    };

    const thumb = renderProductCoverThumb(prod, {
      thumbLoader: loader,
      onPreview: (sha, p) => {
        previewed = { sha, id: p.core_id };
      },
    });
    assert.match(thumb.className, /dash-prod-thumb/);
    assert.match(thumb.className, /is-previewable/);

    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fetchCalls.length, 1);
    assert.deepEqual(fetchCalls[0], { sha256: 'sha_main_01', width: 120 });

    const imgs = thumb.findAll((n) => n.tagName === 'IMG');
    assert.equal(imgs.length, 1);
    assert.equal(imgs[0].getAttribute('src'), 'blob:cover-main-01');
    assert.equal(imgs[0].className, 'dash-prod-thumb-img');

    // 点击缩略图触发预览回调
    thumb.click();
    assert.deepEqual(previewed, { sha: 'sha_main_01', id: 'tb_1001' });

    // 二次渲染直接命中缓存，不重复请求
    const thumb2 = renderProductCoverThumb(prod, { thumbLoader: loader });
    assert.equal(thumb2.findAll((n) => n.tagName === 'IMG').length, 1);
    assert.equal(fetchCalls.length, 1);

    // 无主图时显示「无图」占位
    const emptyThumb = renderProductCoverThumb({ core_id: 'tb_empty', title: '无图商品' }, { thumbLoader: loader });
    assert.equal(emptyThumb.textContent, '无图');
    assert.equal(emptyThumb.findAll((n) => n.tagName === 'IMG').length, 0);
  } finally {
    restore();
  }
});

test('平台表头纯中文与精简状态文案：去除「已保存 · 」等冗余废词', () => {
  const restore = installDomShim();
  try {
    const unloaded = renderPlatformPackCell({ packs: {} }, 'pdd');
    assert.equal(unloaded.textContent, '未整理');

    const missing = renderPlatformPackCell({ packs: { pdd: { blocking_count: 2 } } }, 'pdd');
    assert.equal(missing.textContent, '缺 2 项');
    assert.equal(missing.textContent.includes('已保存'), false);

    const ready = renderPlatformPackCell({ packs: { tb: { blocking_count: 0, ready: true } } }, 'tb');
    assert.equal(ready.textContent, '已就绪');
    assert.equal(ready.textContent.includes('已保存'), false);

    // 原始资料变更（未上传但资料包落后）时不再显示绿色「已就绪」，改为简洁「待更新」标签（悬停看明细）
    const detailStale = renderPlatformPackCell(
      {
        revision: 3,
        packs: { tb: { blocking_count: 0, ready: true, core_revision: 2 } },
        platform_sync: {
          tb: {
            has_uploaded: false,
            needs_update: false,
            pack_stale: true,
            badge_text: '待更新',
            summary_text: '原始资料有更新：详情图更新（新增 1）',
          },
        },
      },
      'tb',
    );
    assert.equal(detailStale.textContent, '待更新');
    assert.equal(detailStale.getAttribute('title'), '原始资料有更新：详情图更新（新增 1）');
    assert.equal(detailStale.className.includes('tag-sync-alert'), true);

    // 既有更新又缺必填项时同时展示两者
    const staleAndMissing = renderPlatformPackCell(
      {
        revision: 4,
        packs: { pdd: { blocking_count: 2, ready: false, core_revision: 2 } },
      },
      'pdd',
    );
    assert.equal(staleAndMissing.textContent.includes('待更新'), true);
    assert.equal(staleAndMissing.textContent.includes('缺 2 项'), true);

    // 服务端明确返回 pack_stale: false 时，不被旧 pack.core_revision 误判为待同步
    const serverExplicitSynced = renderPlatformPackCell(
      {
        revision: 4,
        packs: { tb: { blocking_count: 0, ready: true, core_revision: 2 } },
        platform_sync: {
          tb: {
            has_uploaded: true,
            needs_update: false,
            pack_stale: false,
            summary_text: '已同步（共 1 次上传）',
          },
        },
      },
      'tb',
    );
    assert.equal(serverExplicitSynced.textContent, '已就绪');

    // 无已编译资料包但存在待同步上传记录时，不应被「未整理」吞掉提醒
    const uploadedWithoutPack = renderPlatformPackCell(
      {
        packs: {},
        platform_sync: {
          jd: {
            has_uploaded: true,
            needs_update: true,
            badge_text: '待更新',
            summary_text: '上传后有更新：SKU 更新（新增 1）、详情图更新（新增 1）',
          },
        },
      },
      'jd',
    );
    assert.equal(uploadedWithoutPack.textContent, '待更新');
    assert.equal(uploadedWithoutPack.className.includes('tag-sync-alert'), true);

    const statsEl = renderAssetStatsCell({ main: 5, sku: 2, detail: 23, video: 1 });
    assert.equal(statsEl.className.includes('dash-asset-stats'), true);
    assert.equal(statsEl.textContent, '主5SKU2详23视1');

    const dashSrc = fs.readFileSync(path.join(EXT_ROOT, 'dashboard/dashboard.js'), 'utf8');
    assert.equal(dashSrc.includes("el('th', { className: 'col-stats' }, '素材统计')"), true);
    assert.equal(dashSrc.includes("el('th', { className: 'col-plat' }, '拼多多')"), true);
    assert.equal(dashSrc.includes("el('th', { className: 'col-plat' }, '淘宝')"), true);
    assert.equal(dashSrc.includes("el('th', { className: 'col-plat' }, '京东')"), true);
    assert.equal(dashSrc.includes('拼多多 (PDD)'), false);
    assert.equal(dashSrc.includes('淘宝/千牛 (TB)'), false);
    assert.equal(dashSrc.includes('京东 (JD)'), false);
    assert.equal(dashSrc.includes('已保存 · 就绪'), false);
    assert.equal(dashSrc.includes('原始素材统计'), false);
  } finally {
    restore();
  }
});

test('标题下标签直接展示店铺名与具体型号，不再带「店铺」「具体型号」冗余前缀', () => {
  const restore = installDomShim();
  try {
    const meta = renderProductMetaBadges(
      {
        core_id: 'tb_1',
        source_shop_name: 'DemoBrand旗舰店',
        specific_model: 'BCT0208',
        dify_kb_status: { bound: true, status: 'synced' },
      },
      { resolvedBrand: { brand_id: 'b1', name: '示例品牌', color: '#2563eb' } },
    );

    const badges = meta.findAll((n) => n.className.includes('dash-meta-badge'));
    const texts = badges.map((b) => b.textContent);
    assert.equal(texts.includes('DemoBrand旗舰店'), true);
    assert.equal(texts.includes('BCT0208'), true);
    assert.equal(meta.textContent.includes('店铺 '), false);
    assert.equal(meta.textContent.includes('具体型号'), false);

    // 未填具体型号时显示「型号待补」而非无上下文的裸「待补」
    const emptyModelMeta = renderProductMetaBadges({
      core_id: 'tb_2',
      source_shop_name: '峻途户外专营店',
      specific_model: '',
    });
    assert.equal(emptyModelMeta.textContent.includes('峻途户外专营店'), true);
    assert.equal(emptyModelMeta.textContent.includes('型号待补'), true);
    assert.equal(emptyModelMeta.textContent.includes('具体型号'), false);
  } finally {
    restore();
  }
});

test('右侧操作列一行展示「维护」「删除」，额外按钮统一收纳至「更多」下拉菜单', async () => {
  const restore = installDomShim();
  try {
    const calls = [];
    const prod = { core_id: 'tb_1', title: '测试商品' };

    // 1. 仅维护与删除：一行展示，不渲染多余的空「更多」按钮
    const baseActions = renderProductRowActions(prod, {
      onMaintain: () => calls.push('maintain'),
      onDelete: () => calls.push('delete'),
    });
    assert.match(baseActions.className, /dash-table-row-actions/);
    const directBtns = baseActions.findAll((n) => n.tagName === 'BUTTON');
    assert.deepEqual(
      directBtns.map((b) => b.textContent),
      ['维护', '删除'],
    );
    directBtns[0].click();
    directBtns[1].click();
    assert.deepEqual(calls, ['maintain', 'delete']);

    // 2. 新增其他操作按钮时：外层仍仅展示「维护」「删除」「更多 ▾」，其余统一收纳进下拉菜单
    const withMore = renderProductRowActions(prod, {
      onMaintain: () => calls.push('maintain2'),
      onDelete: () => calls.push('delete2'),
      extraActions: [
        { label: 'AI 助手', onClick: () => calls.push('ai') },
        { label: '同步知识库', onClick: () => calls.push('sync') },
      ],
    });
    const moreWrap = withMore.findAll((n) => n.className.includes('dash-more-wrap'))[0];
    assert.ok(moreWrap, '存在额外操作时应渲染「更多」收纳容器');
    const trigger = moreWrap.findAll((n) => n.className.includes('dash-more-trigger'))[0];
    const menu = moreWrap.findAll((n) => n.className.includes('dash-more-menu'))[0];
    assert.equal(trigger.textContent, '更多 ▾');
    assert.equal(menu.hidden, true);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');

    const menuItems = menu.findAll((n) => n.className.includes('dash-more-item'));
    assert.deepEqual(
      menuItems.map((m) => m.textContent),
      ['AI 助手', '同步知识库'],
    );

    // 点击触发按钮展开菜单
    trigger.click();
    assert.equal(menu.hidden, false);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');

    // 点击菜单项执行回调并自动收起
    menuItems[1].click();
    assert.equal(menu.hidden, true);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(calls.at(-1), 'sync');

    // 再次展开并点击菜单外部自动收起
    trigger.click();
    assert.equal(menu.hidden, false);
    await new Promise((r) => setTimeout(r, 10));
    document.dispatchClick(document.createElement('div'));
    assert.equal(menu.hidden, true);
  } finally {
    restore();
  }
});

test('DAM SKU 图弃用联动：点击「弃用→补充」或「留档」同步停用关联 SKU，不再冒出空「无图 SKU」占位卡；点「移回」可恢复', async () => {
  const restore = installDomShim();
  try {
    let savedAssets = null;
    let savedSkus = null;
    const root = renderDamGallery({
      product: {
        core_id: 'tb_bct0212',
        skus: [
          { sku_id: 's1', spec: '岩石灰车头包;17L', merchant_code: 'BCT0212-GY', stock: 10, enabled: true },
          { sku_id: 's2', spec: 'SK7092猪鼻扣;17L', merchant_code: 'SK7092', stock: 20, enabled: true },
          { sku_id: 's3', spec: '金属猪鼻扣【红色】;17L', merchant_code: 'SK7092-RD', stock: 20, enabled: true },
        ],
        assets: [
          { asset_id: 'a1', role: 'sku', position: 1, filename: 'BCT0212_SKU图_01_岩石灰.jpg', sku_spec: '岩石灰车头包;17L', width: 1000, height: 1000 },
          { asset_id: 'a2', role: 'sku', position: 2, filename: 'BCT0212_SKU图_02_猪鼻扣.jpg', sku_spec: 'SK7092猪鼻扣;17L', width: 1000, height: 1000 },
          { asset_id: 'a3', role: 'sku', position: 3, filename: 'BCT0212_SKU图_03_红猪鼻扣.jpg', sku_spec: '金属猪鼻扣【红色】;17L', width: 1000, height: 1000 },
        ],
      },
      onSaveAssets: async (payload) => {
        savedAssets = payload.assets;
        return payload.assets;
      },
      onSaveSkus: async (nextSkus) => {
        savedSkus = nextSkus;
      },
    });

    // 1. 弃用第 2 张 SKU 图（SK7092猪鼻扣）→ 移入空间补充区并同步停用对应 SKU，不产生无图 SKU 占位
    const discardBtns = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '弃用→补充');
    assert.equal(discardBtns.length, 3);
    discardBtns[1].click();

    assert.equal(root.textContent.includes('无图 SKU'), false, '弃用 SKU 图后绝不能在原位冒出「无图 SKU」空卡');
    assert.equal(root.textContent.includes('暂无 SKU 图'), false);
    assert.equal(root.textContent.includes('2 图 / 2 SKU'), true);

    // 2. 将第 3 张 SKU 图点「留档」→ 移入本地留档区并同步停用对应 SKU，同时提示条提供一键「撤销」
    const skuSection = root.findAll((n) => n.tagName === 'SECTION')[0];
    const archiveBtns = skuSection.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '留档');
    assert.equal(archiveBtns.length, 2);
    archiveBtns[1].click();

    assert.equal(root.textContent.includes('无图 SKU'), false, '留档 SKU 图后也绝不能冒出「无图 SKU」空卡');
    assert.equal(root.textContent.includes('1 图 / 1 SKU'), true);

    // 3. 保存：资产移区 + 两个被弃用的 SKU 均以 enabled=false 同步落盘
    const saveBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('保存变更并同步文件名'))[0];
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 15));

    assert.ok(savedAssets && savedSkus);
    const skuById = new Map(savedSkus.map((s) => [s.sku_id, s]));
    assert.equal(skuById.get('s1').enabled, true);
    assert.equal(skuById.get('s2').enabled, false);
    assert.equal(skuById.get('s3').enabled, false);

    // 4. 再次弃用 s1 后点提示条的「撤销」→ 立即恢复 SKU 图与启用状态
    const remainDiscard = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '弃用→补充')[0];
    assert.ok(remainDiscard);
    remainDiscard.click();
    assert.equal(root.textContent.includes('0 图 / 0 SKU'), true);
    const undoBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '撤销')[0];
    assert.ok(undoBtn, '弃用 SKU 图后提示条应提供快捷撤销按钮');
    undoBtn.click();
    assert.equal(root.textContent.includes('1 图 / 1 SKU'), true);
    assert.equal(root.textContent.includes('恢复启用关联 SKU'), true);
  } finally {
    restore();
  }
});

test('历史残留的多个无图 SKU 以紧凑条展示（无大块空白卡），支持一键清理全部无图 SKU', () => {
  const restore = installDomShim();
  try {
    const root = renderDamGallery({
      product: {
        core_id: 'tb_legacy_orphans',
        skus: [
          { sku_id: 's1', spec: '岩石灰车头包;17L', enabled: true },
          { sku_id: 's2', spec: 'SK7092猪鼻扣;17L', enabled: true },
          { sku_id: 's3', spec: '金属猪鼻扣【红色】;17L', enabled: true },
        ],
        assets: [
          { asset_id: 'a1', role: 'sku', position: 1, filename: 'BCT0212_SKU图_01_岩石灰.jpg', sku_spec: '岩石灰车头包;17L' },
        ],
      },
    });

    assert.equal(root.findAll((n) => n.className.includes('dam-card-sku-empty')).length, 0, '不得在图片网格中渲染大块空白占位卡');
    assert.equal(root.findAll((n) => n.className.includes('dam-imageless-bar')).length, 1);
    assert.equal(root.findAll((n) => n.className.includes('dam-imageless-row')).length, 2);

    const clearAllBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('一键清理全部无图 SKU'))[0];
    assert.ok(clearAllBtn, '多个无图 SKU 时应提供一键清理按钮');
    clearAllBtn.click();

    assert.equal(root.findAll((n) => n.className.includes('dam-imageless-bar')).length, 0);
    assert.equal(root.textContent.includes('待删除 SKU（2 个）'), true);
  } finally {
    restore();
  }
});

test('DAM 点击「留档」时原子替换 DOM 并锚定当前分区保持视口不跳动', () => {
  const restore = installDomShim();
  const prevWindow = globalThis.window;
  try {
    let curScrollY = 1800;
    const scrollCalls = [];
    globalThis.window = {
      get scrollX() {
        return 0;
      },
      get scrollY() {
        return curScrollY;
      },
      innerHeight: 900,
      scrollTo(x, y) {
        curScrollY = y;
        scrollCalls.push({ x, y });
      },
    };

    const root = renderDamGallery({
      product: {
        core_id: 'tb_scroll_lock',
        assets: [
          { asset_id: 'sup1', role: 'supplement', position: 1, filename: 'BCT0212_补充图_05.jpg', width: 1440, height: 1440 },
          { asset_id: 'sup2', role: 'supplement', position: 2, filename: 'BCT0212_补充图_06.jpg', width: 1440, height: 1440 },
        ],
      },
    });

    // 为 FakeElement 补挂 querySelector / replaceChildren / getBoundingClientRect 模拟真实浏览器行为
    let replaceChildrenCalls = 0;
    let noticeVisible = false;
    root.getBoundingClientRect = () => ({ top: -curScrollY, bottom: 3000 - curScrollY, height: 3000 });
    root.replaceChildren = (...nodes) => {
      replaceChildrenCalls += 1;
      root.childNodes = [];
      for (const n of nodes) root.append(n);
      noticeVisible = root.findAll((n) => n.className.includes('dash-notice')).length > 0;
    };
    root.querySelector = (sel) => {
      const m = sel.match(/data-dam-section="([^"]+)"/);
      if (!m) return null;
      const sec = root.findAll((n) => n.getAttribute('data-dam-section') === m[1])[0] || null;
      if (sec) {
        // 当顶部新增 statusNotice（+52px）时，空间补充区在文档中的位置下移 52px
        sec.getBoundingClientRect = () => {
          const docTop = 1900 + (noticeVisible ? 52 : 0);
          return { top: docTop - curScrollY, bottom: docTop + 300 - curScrollY, height: 300 };
        };
      }
      return sec;
    };

    const supSection = root.querySelector('[data-dam-section="supplement"]');
    assert.ok(supSection);
    const beforeViewportTop = supSection.getBoundingClientRect().top; // 1900 - 1800 = 100px

    const moveSelect = supSection.findAll((n) => n.tagName === 'SELECT' && n.className.includes('dam-promote-select'))[0];
    assert.ok(moveSelect);
    moveSelect.value = 'backup';
    moveSelect.dispatchEvent({ type: 'change' });

    assert.equal(replaceChildrenCalls, 1, '应使用 replaceChildren 原子替换 DOM，不经 0 高度塌陷');
    assert.ok(scrollCalls.length > 0, '重渲染后必须恢复滚动位置');
    const afterViewportTop = root.querySelector('[data-dam-section="supplement"]').getBoundingClientRect().top;
    assert.equal(afterViewportTop, beforeViewportTop, '点击迁往留档区后「空间补充区」在视口中的纵坐标应保持纹丝不动');
    assert.equal(curScrollY, 1852, 'scrollY 应精确补偿顶部 statusNotice 带来的 +52px 位移');
  } finally {
    globalThis.window = prevWindow;
    restore();
  }
});

test('留档/补充区卡片收纳为单一「移至...」下拉（无 SKU 选项、无重复按钮），替换 SKU 图统一在 SKU 区「换图」完成', async () => {
  const restore = installDomShim();
  try {
    let savedAssets = null;
    const root = renderDamGallery({
      product: {
        core_id: 'tb_sku_replace',
        skus: [
          { sku_id: 's1', spec: '岩石灰车头包;17L', merchant_code: 'BCT0212-GY', enabled: true },
        ],
        assets: [
          { asset_id: 'sku_old', role: 'sku', position: 1, filename: 'BCT0212_SKU图_01_岩石灰.jpg', sku_spec: '岩石灰车头包;17L' },
          { asset_id: 'bak_new', role: 'backup', position: 1, filename: '新实拍岩石灰.jpg' },
          { asset_id: 'sup_extra', role: 'supplement', position: 1, filename: 'BCT0212_补充图_01.jpg' },
        ],
      },
      onSaveAssets: async (payload) => {
        savedAssets = payload.assets;
        return payload.assets;
      },
    });

    // 1. 留档区与补充区卡片均不得暴露独立的「→补充区」「移回」「留档」按钮，且下拉框不得包含 SKU 项
    const backupSec = root.findAll((n) => n.getAttribute('data-dam-section') === 'backup')[0];
    const supSec = root.findAll((n) => n.getAttribute('data-dam-section') === 'supplement')[0];
    for (const sec of [backupSec, supSec]) {
      const btnTexts = sec.findAll((n) => n.tagName === 'BUTTON').map((b) => b.textContent.trim());
      assert.equal(btnTexts.includes('→补充区'), false, '不应再独立暴露「→补充区」按钮');
      assert.equal(btnTexts.includes('移回'), false, '不应再独立暴露「移回」按钮');
      assert.equal(btnTexts.includes('留档'), false, '补充区不应再独立暴露「留档」按钮');
      const sel = sec.findAll((n) => n.tagName === 'SELECT' && n.className.includes('dam-promote-select'))[0];
      assert.ok(sel, '应提供单一的「移至...」下拉框');
      const optTexts = sel.findAll((n) => n.tagName === 'OPTION').map((o) => o.textContent);
      assert.equal(optTexts[0], '移至...');
      assert.equal(optTexts.some((t) => t.includes('SKU')), false, '非 SKU 区下拉框绝不能包含 SKU 选项');
    }

    // 2. 在 SKU 图卡片上点「换图」→ 弹窗列出补充区与留档区候选图 → 点「新实拍岩石灰.jpg」替换
    const skuSec = root.findAll((n) => n.getAttribute('data-dam-section') === 'sku')[0];
    const replaceBtn = skuSec.findAll((n) => n.tagName === 'BUTTON' && n.textContent.trim() === '换图')[0];
    assert.ok(replaceBtn, 'SKU 图卡片应提供「换图」入口');
    replaceBtn.click();

    const pickCards = root.findAll((n) => n.className.includes('dam-sku-pick-card'));
    assert.equal(pickCards.length, 2, '替换弹窗应展示补充区与留档区的全部候选图');
    const targetCard = pickCards.find((c) => c.textContent.includes('新实拍岩石灰.jpg'));
    assert.ok(targetCard);
    targetCard.click();

    // 保存并核对：新图接替该 SKU，旧图自动移入空间补充区且清空 sku_spec（绝无重复 SKU 图）
    const saveBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('保存变更并同步文件名'))[0];
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 15));

    const byId = new Map(savedAssets.map((a) => [a.asset_id, a]));
    assert.equal(byId.get('bak_new').role, 'sku');
    assert.equal(byId.get('bak_new').sku_spec, '岩石灰车头包;17L');
    assert.equal(byId.get('sku_old').role, 'supplement', '被替换的旧 SKU 图应自动退回空间补充区保护');
    assert.equal(byId.get('sku_old').sku_spec, null);
    assert.equal(savedAssets.filter((a) => a.role === 'sku').length, 1, '替换后同 SKU 只能有一张图，绝不重复');
  } finally {
    restore();
  }
});

test('DAM 同区域图片与视频支持拖拽换位并移除左右切换按钮；支持低频「备份到留档区」与留档区行内改名', async () => {
  const restore = installDomShim();
  try {
    let savedAssets = null;
    const backupCalls = [];
    const root = renderDamGallery({
      product: {
        core_id: 'tb_drag_backup_rename',
        assets: [
          { asset_id: 'm1', role: 'main', position: 1, filename: 'BCT0212_主图1-1_01.jpg', width: 800, height: 800 },
          { asset_id: 'm2', role: 'main', position: 2, filename: 'BCT0212_主图1-1_02.jpg', width: 800, height: 800 },
          { asset_id: 'v1', role: 'video', position: 1, filename: 'BCT0212_主图视频_1.mp4', mime_type: 'video/mp4' },
          { asset_id: 'v2', role: 'video', position: 2, filename: 'BCT0212_主图视频_2.mp4', mime_type: 'video/mp4' },
          { asset_id: 's1', role: 'supplement', position: 1, filename: '安装 演示.mp4', mime_type: 'video/mp4' },
          { asset_id: 'b1', role: 'backup', position: 1, filename: '旧留档参考.jpg', width: 1000, height: 1000 },
        ],
      },
      onBackupAsset: async ({ asset_id }) => {
        backupCalls.push(asset_id);
        return {
          asset_id: `bak_copy_${asset_id}`,
          sha256: 'a'.repeat(64),
          role: 'backup',
          position: 2,
          filename: asset_id === 'v1' ? 'BCT0212_主图视频_1_备份.mp4' : 'BCT0212_主图1-1_01_备份.jpg',
          mime_type: asset_id === 'v1' ? 'video/mp4' : 'image/jpeg',
        };
      },
      onSaveAssets: async (payload) => {
        savedAssets = payload.assets;
        return payload.assets;
      },
    });

    // 1. 不再渲染左右切换按钮（← / →），每张卡片提供拖拽把手
    const arrowBtns = root.findAll((n) => n.tagName === 'BUTTON' && (n.textContent === '←' || n.textContent === '→'));
    assert.equal(arrowBtns.length, 0, '应完全移除左右切换按钮');
    const handles = root.findAll((n) => n.className.includes('dam-drag-handle'));
    assert.equal(handles.length, 6, '所有图片与视频卡片均应带拖拽排序把手');

    // 2. 同区域视频拖拽换位：拖动 v2 到 v1 位置
    const videoCards = root
      .findAll((n) => n.getAttribute('data-dam-section') === 'video')[0]
      .findAll((n) => Boolean(n.getAttribute('data-asset-id')));
    assert.deepEqual(videoCards.map((c) => c.getAttribute('data-asset-id')), ['v1', 'v2']);
    const dt = {
      data: {},
      setData(k, v) {
        this.data[k] = v;
      },
      getData(k) {
        return this.data[k] || '';
      },
    };
    videoCards[1].dispatchEvent({ type: 'dragstart', dataTransfer: dt });
    videoCards[0].dispatchEvent({ type: 'dragover', dataTransfer: dt });
    videoCards[0].dispatchEvent({ type: 'drop', dataTransfer: dt });

    const reorderedVideoCards = root
      .findAll((n) => n.getAttribute('data-dam-section') === 'video')[0]
      .findAll((n) => Boolean(n.getAttribute('data-asset-id')));
    assert.deepEqual(
      reorderedVideoCards.map((c) => c.getAttribute('data-asset-id')),
      ['v2', 'v1'],
      '同区域视频拖动后应成功交换顺序',
    );

    // 3. 低频「⋯」菜单备份主图 m1 到本地留档区（原主图保留不动）
    const mainSec = root.findAll((n) => n.getAttribute('data-dam-section') === 'main')[0];
    const moreTrigger = mainSec.findAll((n) => n.className.includes('dam-card-more-trigger'))[0];
    assert.ok(moreTrigger, '非留档区卡片应提供低频「⋯」收纳入口');
    moreTrigger.click();
    const backupItem = mainSec.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '备份到留档区')[0];
    assert.ok(backupItem);
    backupItem.click();
    await new Promise((r) => setTimeout(r, 15));

    assert.deepEqual(backupCalls, ['m1']);
    assert.equal(
      root
        .findAll((n) => n.getAttribute('data-dam-section') === 'main')[0]
        .findAll((n) => Boolean(n.getAttribute('data-asset-id'))).length,
      2,
      '备份后原主图仍留在 1:1 主图区',
    );
    const backupSec = root.findAll((n) => n.getAttribute('data-dam-section') === 'backup')[0];
    assert.equal(backupSec.textContent.includes('BCT0212_主图1-1_01_备份.jpg'), true);

    // 4. 本地留档区支持行内编辑名称（自动保留 .jpg 扩展名并提交保存）
    const renameBtn = backupSec.findAll((n) => n.className.includes('dam-rename-btn'))[0];
    assert.ok(renameBtn, '本地留档区卡片应提供名称编辑入口');
    renameBtn.click();

    const renameInput = root.findAll((n) => n.className.includes('dam-rename-input'))[0];
    assert.ok(renameInput);
    renameInput.value = '车前包支架实拍';
    renameInput.dispatchEvent({ type: 'input' });
    const confirmRenameBtn = root.findAll((n) => n.className.includes('dam-rename-action') && n.textContent === '✓')[0];
    assert.ok(confirmRenameBtn);
    confirmRenameBtn.click();
    await new Promise((r) => setTimeout(r, 15));

    assert.ok(savedAssets, '编辑已落盘留档素材名称后应立即调用 onSaveAssets 落盘');
    assert.equal(savedAssets[0].asset_id, 'b1');
    assert.equal(savedAssets[0].filename, '车前包支架实拍.jpg');
    assert.equal(root.textContent.includes('车前包支架实拍.jpg'), true);

    // 5. 空间补充区同样支持自由行内编辑名称（核心发布区不展示编辑按钮）
    const mainSecNow = root.findAll((n) => n.getAttribute('data-dam-section') === 'main')[0];
    assert.equal(mainSecNow.findAll((n) => n.className.includes('dam-rename-btn')).length, 0, '核心发布区不应展示自由改名按钮');
    savedAssets = null;
    const suppSec = root.findAll((n) => n.getAttribute('data-dam-section') === 'supplement')[0];
    const suppRenameBtn = suppSec.findAll((n) => n.className.includes('dam-rename-btn'))[0];
    assert.ok(suppRenameBtn, '空间补充区卡片应提供名称编辑入口');
    suppRenameBtn.click();

    const suppRenameInput = root.findAll((n) => n.className.includes('dam-rename-input'))[0];
    assert.ok(suppRenameInput);
    suppRenameInput.value = '车把快拆 实拍（竖版）';
    suppRenameInput.dispatchEvent({ type: 'input' });
    const suppConfirmBtn = root.findAll((n) => n.className.includes('dam-rename-action') && n.textContent === '✓')[0];
    assert.ok(suppConfirmBtn);
    suppConfirmBtn.click();
    await new Promise((r) => setTimeout(r, 15));

    assert.ok(savedAssets, '编辑已落盘补充素材名称后应立即调用 onSaveAssets 落盘');
    assert.equal(savedAssets[0].asset_id, 's1');
    assert.equal(savedAssets[0].role, 'supplement');
    assert.equal(savedAssets[0].filename, '车把快拆 实拍（竖版）.mp4');
    assert.equal(root.textContent.includes('车把快拆 实拍（竖版）.mp4'), true);

    // 6. 从核心区刚移入空间补充区（尚未落盘）的素材行内改名应暂存，点击底部保存时随 filename 一并提交
    savedAssets = null;
    const discardMainBtn = root
      .findAll((n) => n.getAttribute('data-dam-section') === 'main')[0]
      .findAll((n) => n.tagName === 'BUTTON' && n.textContent.trim() === '弃用→补充')[0];
    discardMainBtn.click();
    const movedCard = root
      .findAll((n) => n.getAttribute('data-dam-section') === 'supplement')[0]
      .findAll((n) => n.getAttribute('data-asset-id') === 'm1')[0];
    movedCard.findAll((n) => n.className.includes('dam-rename-btn'))[0].click();
    const stagedInput = root.findAll((n) => n.className.includes('dam-rename-input'))[0];
    stagedInput.value = '主图备用 自由名';
    stagedInput.dispatchEvent({ type: 'input' });
    root.findAll((n) => n.className.includes('dam-rename-action') && n.textContent === '✓')[0].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(savedAssets, null, '未落盘移入补充区的素材改名应先暂存');
    const saveAllBtn = root.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('保存变更并同步文件名'))[0];
    saveAllBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    const savedM1 = savedAssets?.find((a) => a.asset_id === 'm1');
    assert.equal(savedM1?.role, 'supplement');
    assert.equal(savedM1?.filename, '主图备用 自由名.jpg');
  } finally {
    restore();
  }
});
