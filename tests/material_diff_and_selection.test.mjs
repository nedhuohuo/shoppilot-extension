import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MATERIAL_DIFF_STATUS,
  stripFileExt,
  normalizeAssetNameKey,
  getMaterialItemKey,
  computeMaterialDiff,
  buildDefaultSelectedKeys,
  buildAllSelectedKeys,
  groupDiffItemsByRole,
  collectShasToClearForUpload,
} from '../content/publish/material_diff.js';
import { createPddAdapter } from '../content/publish/adapters/pdd_adapter.js';
import { createTbAdapter } from '../content/publish/adapters/tb_adapter.js';
import { createJdAdapter } from '../content/publish/adapters/jd_adapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');

// -------------------- 轻量纯 Node DOM 仿真工具 --------------------
class FakeElement {
  constructor(tag, attrs = {}, children = []) {
    this.tagName = String(tag).toUpperCase();
    this.attributes = new Map();
    this.className = '';
    this.id = '';
    this.value = '';
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.children = [];
    this.parentElement = null;
    this._text = '';
    this._onClick = null;
    this.clickCount = 0;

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
      } else if (k === 'disabled') {
        this.disabled = Boolean(v);
        if (v) this.attributes.set('disabled', '');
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

  setChildren(list) {
    this.children = [];
    for (const c of list) this.append(c);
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
    if (name === 'disabled') this.disabled = true;
    this.attributes.set(name, String(val));
  }

  removeAttribute(name) {
    if (name === 'disabled') this.disabled = false;
    this.attributes.delete(name);
  }

  click() {
    this.clickCount += 1;
    if (typeof this._onClick === 'function') {
      this._onClick(this);
    }
  }

  closest(selector) {
    const groups = String(selector).split(',').map((s) => s.trim()).filter(Boolean);
    let cur = this;
    while (cur) {
      if (groups.some((g) => cur._matchesComplex(g))) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  _matchesSimple(sel) {
    const s = sel.trim();
    if (!s) return false;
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
  constructor(url = 'https://mms.pinduoduo.com/material/upload', children = []) {
    this.location = { href: url };
    this.body = new FakeElement('body', {}, children);
    this.documentElement = this.body;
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

// ==================== 1. 纯差异对比算法与勾选逻辑测试 ====================
describe('computeMaterialDiff — 4 种差异状态、自动补记、截断保守策略与精准清映射', () => {
  const sha1 = '1'.repeat(64);
  const sha2 = '2'.repeat(64);
  const sha3 = '3'.repeat(64);
  const sha4 = '4'.repeat(64);
  const sha5 = '5'.repeat(64);
  const shaOld3 = '9'.repeat(64);

  const packMaterials = [
    { sha256: sha1, role: 'main', filename: 'BCT0208_主图1-1_01.jpg' },
    { sha256: sha2, role: 'main_3x4', filename: 'BCT0208_主图3-4_01.jpg' },
    { sha256: sha3, role: 'sku', filename: 'BCT0208_SKU图_01.jpg' },
    { sha256: sha4, role: 'detail', filename: 'BCT0208_详情图_01.jpg' },
    { sha256: sha5, role: 'video', filename: 'BCT0208_主图视频_01.mp4', isVideo: true },
  ];

  it('全页扫描完成时精准区分 missing_remote / deleted_remote / changed_local / synced(含 reconcilable)', () => {
    const mappingsBySha = new Map([
      // sha2 本地有映射，但远端全页找不到 -> deleted_remote
      [sha2, { sha256: sha2, role: 'main_3x4', folderName: '示例品牌 > BCT0208', remoteId: 'rid_2', remoteName: 'BCT0208_主图3-4_01.jpg' }],
      // shaOld3 曾占用过 BCT0208_SKU图_01.jpg，如今本地换成 sha3 -> changed_local
      [shaOld3, { sha256: shaOld3, role: 'sku', folderName: '示例品牌 > BCT0208', remoteId: 'rid_old3', remoteName: 'BCT0208_SKU图_01.jpg' }],
      // sha4 本地有映射且远端命中 -> synced (非 reconcilable)
      [sha4, { sha256: sha4, role: 'detail', folderName: '示例品牌 > BCT0208', remoteId: 'rid_4', remoteName: 'BCT0208_详情图_01.jpeg' }],
    ]);

    const remoteItems = [
      // sha3 同名文件在远端存在（原 shaOld3 占用）
      { filename: 'BCT0208_SKU图_01.jpg', stem: 'bct0208_sku图_01', normKey: 'bct0208-sku图-01', remoteId: 'rid_old3', remoteUrl: 'https://img.pdd.com/3.jpg', page: 1 },
      // sha4 远端存在（跨页、后缀 .jpeg 兼容 .jpg）
      { filename: 'BCT0208_详情图_01.jpeg', stem: 'bct0208_详情图_01', normKey: 'bct0208-详情图-01', remoteId: 'rid_4', remoteUrl: 'https://img.pdd.com/4.jpeg', page: 2 },
      // sha5 本地无映射，远端存在且无其他 sha 占用 -> synced + reconcilable: true
      { filename: 'BCT0208-主图视频-01.mp4', stem: 'bct0208-主图视频-01', normKey: 'bct0208-主图视频-01', remoteId: 'rid_5', remoteUrl: 'https://vid.pdd.com/5.mp4', page: 3 },
    ];

    const diff = computeMaterialDiff(packMaterials, remoteItems, mappingsBySha, {
      scanComplete: true,
      truncated: false,
      folderName: '示例品牌 > BCT0208',
    });

    const e1 = diff.byKey.get(`${sha1}:main`);
    const e2 = diff.byKey.get(`${sha2}:main_3x4`);
    const e3 = diff.byKey.get(`${sha3}:sku`);
    const e4 = diff.byKey.get(`${sha4}:detail`);
    const e5 = diff.byKey.get(`${sha5}:video`);

    // 1. missing_remote
    assert.equal(e1.status, MATERIAL_DIFF_STATUS.MISSING_REMOTE);
    assert.equal(e1.defaultSelected, true);
    assert.equal(e1.needsClearMapping, false);

    // 2. deleted_remote
    assert.equal(e2.status, MATERIAL_DIFF_STATUS.DELETED_REMOTE);
    assert.equal(e2.defaultSelected, true);
    assert.equal(e2.needsClearMapping, true);

    // 3. changed_local
    assert.equal(e3.status, MATERIAL_DIFF_STATUS.CHANGED_LOCAL);
    assert.equal(e3.defaultSelected, false);
    assert.equal(e3.conflictingMapping?.sha256, shaOld3);

    // 4a. synced (已有本地映射且远端命中)
    assert.equal(e4.status, MATERIAL_DIFF_STATUS.SYNCED);
    assert.equal(e4.defaultSelected, false);
    assert.equal(e4.reconcilable, false);

    // 4b. synced + reconcilable (本地无映射但远端命中且无冲突)
    assert.equal(e5.status, MATERIAL_DIFF_STATUS.SYNCED);
    assert.equal(e5.defaultSelected, false);
    assert.equal(e5.reconcilable, true);
    assert.equal(e5.remoteItem?.remoteId, 'rid_5');

    // 汇总与默认勾选集合
    assert.equal(diff.summary.missingRemote, 1);
    assert.equal(diff.summary.deletedRemote, 1);
    assert.equal(diff.summary.changedLocal, 1);
    assert.equal(diff.summary.synced, 2);
    assert.equal(diff.summary.reconcilable, 1);
    assert.equal(diff.summary.pendingDiffCount, 2);

    const defaultSelected = buildDefaultSelectedKeys(diff);
    assert.deepEqual([...defaultSelected].sort(), [`${sha1}:main`, `${sha2}:main_3x4`].sort());
    assert.equal(buildAllSelectedKeys(diff).size, 5);
  });

  it('扫描被截断 (truncated=true) 或未完成时保守保留本地映射，不误判 deleted_remote', () => {
    const mappingsBySha = new Map([
      [sha2, { sha256: sha2, role: 'main_3x4', folderName: 'BCT0208', remoteId: 'rid_2', remoteName: 'BCT0208_主图3-4_01.jpg' }],
    ]);

    const truncatedDiff = computeMaterialDiff(packMaterials, [], mappingsBySha, {
      scanComplete: true,
      truncated: true,
    });
    const e2 = truncatedDiff.byKey.get(`${sha2}:main_3x4`);
    assert.equal(e2.status, MATERIAL_DIFF_STATUS.SYNCED, '扫描截断时严禁将已映射素材误判为远端已删');
    assert.equal(e2.defaultSelected, false);
    assert.equal(e2.needsClearMapping, false);
    assert.equal(e2.uncertain, true);

    const unscannedDiff = computeMaterialDiff(packMaterials, null, mappingsBySha, {
      scanComplete: false,
      truncated: false,
    });
    assert.equal(unscannedDiff.byKey.get(`${sha2}:main_3x4`).status, MATERIAL_DIFF_STATUS.SYNCED);
    assert.equal(unscannedDiff.byKey.get(`${sha2}:main_3x4`).defaultSelected, false);
  });

  it('拼多多去空格文件名兼容匹配（BCT0210 BCT0211_主图_01.jpg <-> BCT0210BCT0211_主图_01.jpg）', () => {
    const item = { sha256: sha1, role: 'main', filename: 'BCT0210 BCT0211_主图_01.jpg' };
    const remote = [{ filename: 'BCT0210BCT0211_主图_01.jpg', remoteId: 'rid_sp', page: 1 }];
    const diff = computeMaterialDiff([item], remote, new Map(), { scanComplete: true });
    const entry = diff.items[0];
    assert.equal(entry.status, MATERIAL_DIFF_STATUS.SYNCED);
    assert.equal(entry.reconcilable, true);
  });

  it('groupDiffItemsByRole 按固定角色顺序分组并隐藏空分组', () => {
    const items = [
      { sha256: sha5, role: 'supplement', filename: 'sup_01.jpg' },
      { sha256: sha1, role: 'main', filename: 'main_01.jpg' },
      { sha256: sha2, role: 'main_3_4', filename: 'main34_01.jpg' },
      { sha256: sha4, role: 'detail', filename: 'detail_01.jpg' },
    ];
    const diff = computeMaterialDiff(items, [], new Map(), { scanComplete: true });
    const groups = groupDiffItemsByRole(diff.items);
    assert.deepEqual(
      groups.map((g) => g.label),
      ['1:1 主图', '3:4 主图', '详情图', '空间补充区'],
    );
    assert.equal(groups.some((g) => g.role === 'sku' || g.role === 'video'), false);
  });

  it('collectShasToClearForUpload 仅清理已勾选文件的旧映射，绝不误清未勾选文件映射', () => {
    const mappingsBySha = new Map([
      [sha2, { sha256: sha2, role: 'main_3x4', folderName: 'BCT0208', remoteId: 'r2', remoteName: 'BCT0208_主图3-4_01.jpg' }],
      [shaOld3, { sha256: shaOld3, role: 'sku', folderName: 'BCT0208', remoteId: 'rold3', remoteName: 'BCT0208_SKU图_01.jpg' }],
      [sha4, { sha256: sha4, role: 'detail', folderName: 'BCT0208', remoteId: 'r4', remoteName: 'BCT0208_详情图_01.jpg' }],
    ]);
    const remoteItems = [
      { filename: 'BCT0208_SKU图_01.jpg', remoteId: 'rold3', page: 1 },
      { filename: 'BCT0208_详情图_01.jpg', remoteId: 'r4', page: 1 },
    ];
    const diff = computeMaterialDiff(packMaterials, remoteItems, mappingsBySha, {
      scanComplete: true,
      folderName: 'BCT0208',
    });

    // 场景 1：仅勾选 sha1(missing_remote) 与 sha2(deleted_remote)，不勾选 sha4(synced) 与 sha3(changed_local)
    const sel1 = [diff.byKey.get(`${sha1}:main`), diff.byKey.get(`${sha2}:main_3x4`)];
    const toClear1 = collectShasToClearForUpload(sel1, mappingsBySha, packMaterials);
    assert.deepEqual(toClear1, [sha2], '只应清理已勾选的 deleted_remote(sha2)，绝不清理未勾选的 sha4 或 shaOld3');

    // 场景 2：用户手动勾选强行重传 sha4(synced) 与 sha3(changed_local)
    const sel2 = [diff.byKey.get(`${sha3}:sku`), diff.byKey.get(`${sha4}:detail`)];
    const toClear2 = collectShasToClearForUpload(sel2, mappingsBySha, packMaterials);
    assert.deepEqual(toClear2.sort(), [sha4, shaOld3].sort(), '手动勾选 synced 与 changed_local 时精准清理对应旧映射');
  });
});

// ==================== 2. PddAdapter 全页翻页扫描测试 ====================
describe('PddAdapter.scanMaterialFolderAssets — 全页翻页、根目录拦截、截断、急停与防死循环', () => {
  function createPaginatedPddDoc(pagesData, { useRealEllipsis = false, brokenNext = false } = {}) {
    let currentPage = 0;
    const breadcrumb = h('div', {}, [
      h('span', { text: '全部文件' }),
      h('span', { text: '>' }),
      h('span', { text: '示例品牌' }),
      h('span', { text: '>' }),
      h('span', { text: '示例品牌车前包BCT0208' }),
    ]);
    const listBox = h('div', { className: 'material-grid' });
    const page1Btn = h('li', {
      className: 'ant-pagination-item ant-pagination-item-1',
      text: '1',
      onClick: () => {
        currentPage = 0;
        renderPage();
      },
    });
    const nextBtn = h('button', {
      'data-testid': 'beast-core-pagination-next',
      text: '下一页',
      onClick: () => {
        if (brokenNext) return; // 模拟翻页失效，DOM 不变
        if (currentPage + 1 < pagesData.length) {
          currentPage += 1;
          renderPage();
        }
      },
    });
    const pager = h('ul', { className: 'ant-pagination' }, [page1Btn, nextBtn]);

    // 干扰：插件 Shadow Bar 内的节点绝不能被扫出
    const extBarNoise = h('div', { id: 'sp-material-space-bar' }, [
      h('div', { 'data-testid': 'material-item', 'data-filename': 'EXT_BAR_NOISE.jpg' }),
      h('button', { text: '下一页' }),
    ]);

    const renderPage = () => {
      const pageItems = pagesData[currentPage] || [];
      if (useRealEllipsis) {
        listBox.setChildren(
          pageItems.map((it) =>
            h('div', { 'data-testid': 'beast-core-card', 'data-remote-id': it.remoteId || '' }, [
              h('img', { src: it.remoteUrl || '' }),
              h('div', { 'data-testid': 'beast-core-ellipsis', title: it.filename }, [
                h('style', { text: '.beast-core-ellipsis-1{overflow:hidden;}' }),
                h('div', { className: 'elli_outerWrapper_5-194-0', title: it.filename, text: `${it.filename.slice(0, 8)}...` }),
              ]),
            ]),
          ),
        );
      } else {
        listBox.setChildren(
          pageItems.map((it) =>
            h('div', {
              'data-testid': 'material-item',
              'data-filename': it.filename,
              'data-remote-id': it.remoteId || '',
              'data-url': it.remoteUrl || '',
            }),
          ),
        );
      }
      if (!brokenNext && currentPage >= pagesData.length - 1) {
        nextBtn.disabled = true;
        nextBtn.setAttribute('aria-disabled', 'true');
        nextBtn.className = 'PGT_next_disabled';
      } else {
        nextBtn.disabled = false;
        nextBtn.removeAttribute('disabled');
        nextBtn.setAttribute('aria-disabled', 'false');
        nextBtn.className = 'PGT_next';
      }
    };

    renderPage();
    const doc = new FakeDocument('https://mms.pinduoduo.com/material/upload', [
      breadcrumb,
      listBox,
      pager,
      extBarNoise,
    ]);
    return {
      doc,
      getCurrentPage: () => currentPage + 1,
      nextBtn,
      page1Btn,
    };
  }

  it('根目录或未识别子目录时直接拦截返回 ok: false', async () => {
    const adapter = createPddAdapter();
    const rootDoc = new FakeDocument('https://mms.pinduoduo.com/material/upload', [
      h('div', {}, [h('span', { text: '全部文件' })]),
      h('div', { 'data-testid': 'material-item', 'data-filename': 'should_not_scan.jpg' }),
    ]);
    const res = await adapter.scanMaterialFolderAssets(rootDoc);
    assert.equal(res.ok, false);
    assert.deepEqual(res.items, []);
  });

  it('空目录快速返回 empty: true, pagesScanned: 1, items: []', async () => {
    const adapter = createPddAdapter();
    const emptyDoc = new FakeDocument('https://mms.pinduoduo.com/material/upload', [
      h('div', {}, [h('span', { text: '全部文件' }), h('span', { text: '>' }), h('span', { text: 'BCT0208' })]),
      h('div', { text: '该分组暂无文件' }),
    ]);
    const res = await adapter.scanMaterialFolderAssets(emptyDoc);
    assert.equal(res.ok, true);
    assert.equal(res.empty, true);
    assert.equal(res.pagesScanned, 1);
    assert.equal(res.truncated, false);
    assert.deepEqual(res.items, []);
    assert.equal(res.folderPath, 'BCT0208');
  });

  it('完整翻页扫描 3 页真实省略号卡片，提取完整 title、报告进度、排除插件条节点并自动回到第 1 页', async () => {
    const adapter = createPddAdapter();
    const { doc, getCurrentPage } = createPaginatedPddDoc(
      [
        [
          { filename: 'BCT0208_主图1-1_01.jpg', remoteId: 'p1_1', remoteUrl: 'https://img/1.jpg' },
          { filename: 'BCT0208_主图1-1_02.jpg', remoteId: 'p1_2', remoteUrl: 'https://img/2.jpg' },
        ],
        [
          { filename: 'BCT0208_SKU图_01.jpg', remoteId: 'p2_1', remoteUrl: 'https://img/3.jpg' },
          { filename: 'BCT0208_详情图_01.jpg', remoteId: 'p2_2', remoteUrl: 'https://img/4.jpg' },
        ],
        [
          { filename: 'BCT0208_主图视频_01.mp4', remoteId: 'p3_1', remoteUrl: 'https://vid/5.mp4' },
        ],
      ],
      { useRealEllipsis: true },
    );

    const progressPages = [];
    const res = await adapter.scanMaterialFolderAssets(doc, {
      onPage: (info) => progressPages.push({ page: info.page, total: info.totalItems }),
    });

    assert.equal(res.ok, true);
    assert.equal(res.empty, false);
    assert.equal(res.pagesScanned, 3);
    assert.equal(res.truncated, false);
    assert.equal(res.stopped, false);
    assert.equal(res.paginationStalled, false);
    assert.equal(res.items.length, 5);
    assert.equal(res.items.some((it) => it.filename.includes('EXT_BAR_NOISE')), false, '严禁扫入插件悬浮条内节点');
    assert.deepEqual(
      res.items.map((it) => ({ filename: it.filename, page: it.page, normKey: it.normKey })),
      [
        { filename: 'BCT0208_主图1-1_01.jpg', page: 1, normKey: 'bct0208-主图1-1-01' },
        { filename: 'BCT0208_主图1-1_02.jpg', page: 1, normKey: 'bct0208-主图1-1-02' },
        { filename: 'BCT0208_SKU图_01.jpg', page: 2, normKey: 'bct0208-sku图-01' },
        { filename: 'BCT0208_详情图_01.jpg', page: 2, normKey: 'bct0208-详情图-01' },
        { filename: 'BCT0208_主图视频_01.mp4', page: 3, normKey: 'bct0208-主图视频-01' },
      ],
    );
    assert.deepEqual(progressPages, [
      { page: 1, total: 2 },
      { page: 2, total: 4 },
      { page: 3, total: 5 },
    ]);
    assert.equal(getCurrentPage(), 1, '扫描结束后应自动点回第 1 页');
  });

  it('超过 maxPages 上限时截断并标记 truncated: true', async () => {
    const adapter = createPddAdapter();
    const pages = Array.from({ length: 5 }, (_, idx) => [
      { filename: `BCT0208_详情图_0${idx + 1}.jpg`, remoteId: `r_${idx + 1}` },
    ]);
    const { doc, getCurrentPage } = createPaginatedPddDoc(pages);

    const res = await adapter.scanMaterialFolderAssets(doc, { maxPages: 2 });
    assert.equal(res.ok, true);
    assert.equal(res.pagesScanned, 2);
    assert.equal(res.truncated, true);
    assert.equal(res.items.length, 2);
    assert.equal(getCurrentPage(), 1);
  });

  it('shouldStop() 急停立即中断翻页并标记 stopped: true', async () => {
    const adapter = createPddAdapter();
    const pages = Array.from({ length: 4 }, (_, idx) => [
      { filename: `BCT0208_详情图_0${idx + 1}.jpg`, remoteId: `s_${idx + 1}` },
    ]);
    const { doc } = createPaginatedPddDoc(pages);

    let stopFlag = false;
    const res = await adapter.scanMaterialFolderAssets(doc, {
      shouldStop: () => stopFlag,
      onPage: ({ page }) => {
        if (page === 2) stopFlag = true;
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.stopped, true);
    assert.equal(res.pagesScanned, 2);
    assert.equal(res.items.length, 2);
  });

  it('翻页控件未禁用但点击后签名未变时立即停止，防止死循环并标记 paginationStalled', async () => {
    const adapter = createPddAdapter();
    const { doc, nextBtn } = createPaginatedPddDoc(
      [[{ filename: 'BCT0208_主图_01.jpg', remoteId: 'only_1' }]],
      { brokenNext: true },
    );

    const res = await adapter.scanMaterialFolderAssets(doc, {
      maxPages: 10,
      pageTimeoutMs: 40,
      pollIntervalMs: 10,
    });
    assert.equal(res.ok, true);
    assert.equal(res.pagesScanned, 1);
    assert.equal(res.paginationStalled, true);
    assert.equal(nextBtn.clickCount, 1, '签名未变后应立即退出，不得反复点击死循环');
  });

  it('面包屑中的「>」分隔符与单页末页分页条不得误判为下一页导致「扫描不完整」', async () => {
    const adapter = createPddAdapter();
    const breadcrumbUl = h('ul', { className: 'BREAD_wrapper' }, [
      h('li', { text: '全部文件' }),
      h('li', { text: '>' }),
      h('li', { text: '示例品牌' }),
      h('li', { text: '>' }),
      h('li', { text: '示例品牌车前包BCT0208' }),
    ]);
    const listBox = h('div', { className: 'material-list' }, [
      h('div', { 'data-testid': 'material-item', 'data-filename': 'BCT0208_主图1-1_01.jpg', 'data-remote-id': 'r1' }),
    ]);
    const singlePagePager = h('ul', { className: 'PGT_wrapper_5-194-0' }, [
      h('li', { className: 'PGT_item PGT_active_5-194-0', text: '1' }),
      h('li', { className: 'PGT_next_5-194-0', text: '>' }),
    ]);
    const doc = new FakeDocument('https://mms.pinduoduo.com/material/upload', [
      h('span', { 'data-testid': 'current-folder-name', text: '示例品牌 > 示例品牌车前包BCT0208' }),
      breadcrumbUl,
      listBox,
      singlePagePager,
    ]);

    const res = await adapter.scanMaterialFolderAssets(doc, { maxPages: 10, pageTimeoutMs: 40, pollIntervalMs: 10 });
    assert.equal(res.ok, true);
    assert.equal(res.pagesScanned, 1);
    assert.equal(res.paginationStalled, false, '单页末页与面包屑 > 不得触发 paginationStalled（扫描不完整）');
    assert.equal(res.truncated, false);
    assert.equal(res.items.length, 1);
  });
});

// ==================== 3. TbAdapter & JdAdapter 补齐方法测试 ====================
describe('TbAdapter & JdAdapter — isMaterialFolderEmpty / findExistingMaterial / scanMaterialFolderAssets', () => {
  it('TbAdapter 支持空目录检测、单条已存在匹配与多页全页扫描', async () => {
    const tb = createTbAdapter();

    // 空目录
    const emptyDoc = new FakeDocument('https://sucai.wangpu.taobao.com/', [
      h('span', { 'data-testid': 'current-folder-name', text: 'BCT0208' }),
      h('div', { text: '暂无素材' }),
    ]);
    assert.equal(tb.isMaterialFolderEmpty(emptyDoc), true);
    const emptyScan = await tb.scanMaterialFolderAssets(emptyDoc);
    assert.equal(emptyScan.ok, true);
    assert.equal(emptyScan.empty, true);

    // 多页扫描 + findExistingMaterial
    let page = 0;
    const pages = [
      [{ filename: 'BCT0208_主图_01.jpg', remoteId: 'tb_1' }],
      [{ filename: 'BCT0208_详情_01.jpg', remoteId: 'tb_2' }],
    ];
    const grid = h('div', {});
    const page1Btn = h('button', { 'data-page': '1', text: '1', onClick: () => { page = 0; render(); } });
    const nextBtn = h('button', {
      className: 'next-pagination-next',
      text: '下一页',
      onClick: () => {
        if (page + 1 < pages.length) {
          page += 1;
          render();
        }
      },
    });
    const render = () => {
      grid.setChildren(
        pages[page].map((it) =>
          h('div', { 'data-testid': 'material-item', 'data-filename': it.filename, 'data-remote-id': it.remoteId }),
        ),
      );
      nextBtn.disabled = page >= pages.length - 1;
    };
    render();

    const doc = new FakeDocument('https://sucai.wangpu.taobao.com/', [
      h('span', { 'data-testid': 'current-folder-name', text: 'BCT0208' }),
      grid,
      page1Btn,
      nextBtn,
    ]);

    assert.equal(tb.isMaterialFolderEmpty(doc), false);
    const found = tb.findExistingMaterial(doc, { sha256: 'a'.repeat(64), filename: 'BCT0208_主图_01.jpeg', role: 'main' });
    assert.equal(found?.ok, true);
    assert.equal(found?.remoteId, 'tb_1');

    const scanRes = await tb.scanMaterialFolderAssets(doc);
    assert.equal(scanRes.ok, true);
    assert.equal(scanRes.pagesScanned, 2);
    assert.equal(scanRes.items.length, 2);
    assert.equal(page, 0, '千牛扫描结束后应回到第 1 页');
  });

  it('JdAdapter 支持空目录检测、单条已存在匹配、根目录拦截与多页全页扫描', async () => {
    const jd = createJdAdapter();

    // 根目录拦截
    const rootDoc = new FakeDocument('https://wares-jdm.jd.com/material', [
      h('div', {}, [h('span', { className: 'shop-folder-selector__file-icon' }), '默认文件夹']),
    ]);
    assert.equal((await jd.scanMaterialFolderAssets(rootDoc)).ok, false);
    assert.equal(jd.findExistingMaterial(rootDoc, { filename: 'x.jpg' }), null);

    // 空目录
    const emptyDoc = new FakeDocument('https://wares-jdm.jd.com/material', [
      h('span', { 'data-testid': 'current-folder-name', text: 'RH-M12' }),
      h('p', { text: '当前目录暂无文件' }),
    ]);
    assert.equal(jd.isMaterialFolderEmpty(emptyDoc), true);

    // 多页扫描
    let page = 0;
    const pages = [
      [{ filename: 'RH-M12_主图_01.jpg', remoteId: 'jd_1' }],
      [{ filename: 'RH-M12_视频_01.mp4', remoteId: 'jd_2' }],
    ];
    const grid = h('div', {});
    const page1Btn = h('button', { 'data-page': '1', text: '1', onClick: () => { page = 0; render(); } });
    const nextBtn = h('button', {
      className: 'jd-pagination-next',
      text: '下一页',
      onClick: () => {
        if (page + 1 < pages.length) {
          page += 1;
          render();
        }
      },
    });
    const render = () => {
      grid.setChildren(
        pages[page].map((it) =>
          h('div', { 'data-testid': 'material-item', 'data-filename': it.filename, 'data-remote-id': it.remoteId }),
        ),
      );
      nextBtn.disabled = page >= pages.length - 1;
    };
    render();

    const doc = new FakeDocument('https://wares-jdm.jd.com/material', [
      h('span', { 'data-testid': 'current-folder-name', text: 'RH-M12' }),
      grid,
      page1Btn,
      nextBtn,
    ]);

    const hit = jd.findExistingMaterial(doc, { sha256: 'b'.repeat(64), filename: 'RH-M12-主图-01.jpg', role: 'main' });
    assert.equal(hit?.remoteId, 'jd_1');

    const scanRes = await jd.scanMaterialFolderAssets(doc);
    assert.equal(scanRes.ok, true);
    assert.equal(scanRes.pagesScanned, 2);
    assert.equal(scanRes.items.length, 2);
    assert.equal(page, 0, '京麦扫描结束后应回到第 1 页');
  });
});

// ==================== 4. 安全红线与 material_bar.js 静态校验 ====================
describe('阶段二静态安全检查 — 零 innerHTML 与核心交互契约', () => {
  it('所有阶段二新增与修改文件均不含 innerHTML / outerHTML / insertAdjacentHTML', async () => {
    const files = [
      'content/publish/material_diff.js',
      'content/publish/material_bar.js',
      'content/publish/adapters/pdd_adapter.js',
      'content/publish/adapters/tb_adapter.js',
      'content/publish/adapters/jd_adapter.js',
    ];
    for (const rel of files) {
      const content = await fs.readFile(path.join(EXT_ROOT, rel), 'utf8');
      assert.equal(
        /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/.test(content),
        false,
        `${rel} 严禁出现 innerHTML / outerHTML / insertAdjacentHTML`,
      );
    }
  });

  it('material_bar.js 完整集成双 Tab、选文件、扫描差异、停止扫描、上传已选与精准清映射', async () => {
    const src = await fs.readFile(path.join(EXT_ROOT, 'content/publish/material_bar.js'), 'utf8');
    assert.ok(src.includes('content/publish/material_diff.js'), '应动态加载 material_diff.js');
    assert.ok(src.includes('scanMaterialFolderAssets'), '锁定目录与扫描按钮应调用 scanMaterialFolderAssets');
    assert.ok(src.includes('文件清单'), '抽屉应包含「文件清单」Tab');
    assert.ok(src.includes('上传日志'), '抽屉应包含「上传日志」Tab');
    assert.ok(src.includes('选文件 ('), '顶部条应包含「选文件 (已选/总数)」快捷按钮');
    assert.ok(src.includes('上传已选 ('), '顶部主上传按钮应为「上传已选 (N)」');
    assert.ok(src.includes('仅选差异项'), '文件清单应包含「仅选差异项」快捷按钮');
    assert.ok(src.includes('扫描不完整'), '截断/异常扫描时应明确提示用户扫描不完整并保守保留映射');
    assert.ok(src.includes('collectShasToClearForUpload'), '上传前应使用 collectShasToClearForUpload 精准清理已选旧映射');
    assert.ok(src.includes('sha256_list: shasToClear'), '清理映射应仅传勾选的 sha256_list');
    assert.ok(src.includes('__PDD_EXT_MATERIAL_BAR_MOUNTED__'), '应内置 SPA 重复注入幂等守卫');
    assert.ok(src.includes('detectMediaScopeFromUrl'), 'SPA 路由切换时应检测图片/视频空间作用域变更并重建');
    assert.ok(src.includes("ctx.mediaScope === 'video'"), '视频空间应按 mediaScope 仅比对与上传视频素材');
    assert.ok(src.includes("ctx.mediaScope === 'image'"), '淘宝图片空间应按 mediaScope 仅比对与上传非视频素材');
    assert.ok(src.includes('filterMappingsForScope'), '单类型空间差异比对必须按作用域过滤历史映射避免同名图片/视频冲突');
    assert.ok(src.includes('state.canonicalFolder'), '视频空间不得用扁平目录覆盖资料包规范目录');
    assert.ok(src.includes('isVideoAssetItem'), '视频空间过滤应复用 isVideoAssetItem');

    // 同 stem 图片（BYM0101.jpg）与视频（BYM0101.mp4）共存时，传入完整 allMaterials 绝不误清图片映射
    const imgSha = '1'.repeat(64);
    const vidSha = '2'.repeat(64);
    const allMats = [
      { sha256: imgSha, role: 'main', filename: 'BYM0101.jpg' },
      { sha256: vidSha, role: 'video', filename: 'BYM0101.mp4', isVideo: true },
    ];
    const imgMap = new Map([[imgSha, { sha256: imgSha, role: 'main', folderName: 'BYM0101', remoteId: 'pic1', remoteName: 'BYM0101.jpg' }]]);
    const vidDiff = computeMaterialDiff([allMats[1]], [{ filename: 'BYM0101.mp4', remoteId: 'vid1' }], new Map(), { scanComplete: true, folderName: 'BYM0101' });
    assert.equal(vidDiff.items[0].status, MATERIAL_DIFF_STATUS.SYNCED);
    assert.deepEqual(
      collectShasToClearForUpload(
        [{ key: `${vidSha}:video`, sha256: vidSha, status: MATERIAL_DIFF_STATUS.CHANGED_LOCAL, conflictingMapping: { sha256: imgSha } }],
        imgMap,
        allMats,
      ),
      [],
    );
    assert.equal(stripFileExt('a.jpg'), 'a');
    assert.equal(normalizeAssetNameKey('A_B C.png'), 'a-b-c');
    assert.equal(getMaterialItemKey({ sha256: 'ABCD', role: 'main' }), 'abcd:main');
  });
});
