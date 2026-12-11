import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  clearNode,
  replaceChildrenStable,
  withScrollPreservation,
} from '../shared/dom_primitives.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

test('withScrollPreservation & replaceChildrenStable prevent scroll jump to top during re-render', () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNode = globalThis.Node;

  let curScrollX = 0;
  let curScrollY = 920;
  const scrollToCalls = [];

  class FakeNode {
    constructor(tag) {
      this.tagName = tag;
      this.childNodes = [];
      this.parentNode = null;
      this.style = { minHeight: '' };
      this.scrollTop = 0;
      this.scrollLeft = 0;
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    append(...items) {
      for (const item of items) {
        item.parentNode = this;
        this.childNodes.push(item);
      }
    }
    appendChild(item) {
      this.append(item);
      return item;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      // 模拟浏览器：若未锁定 minHeight 且容器被清空，立即将窗口滚动位置夹回 0
      if (this.childNodes.length === 0 && !this.style.minHeight) {
        curScrollY = 0;
      }
    }
    getBoundingClientRect() {
      return { height: this.childNodes.length > 0 ? 1600 : 0 };
    }
  }

  try {
    globalThis.Node = FakeNode;
    globalThis.document = {
      body: new FakeNode('BODY'),
      documentElement: new FakeNode('HTML'),
      createTextNode: (t) => {
        const n = new FakeNode('#TEXT');
        n.textContent = String(t);
        return n;
      },
    };
    globalThis.window = {
      get scrollX() {
        return curScrollX;
      },
      get scrollY() {
        return curScrollY;
      },
      scrollTo(x, y) {
        curScrollX = x;
        curScrollY = y;
        scrollToCalls.push([x, y]);
      },
    };

    const scrollParent = new FakeNode('DIV');
    scrollParent.scrollTop = 340;
    const container = new FakeNode('DIV');
    scrollParent.append(container);
    container.append(new FakeNode('SECTION'));

    // 1. withScrollPreservation 锁定 minHeight，即便内部调用 clearNode 也不会跳回顶部，且恢复祖先 scrollTop
    let seenMinHeightDuringClear = '';
    withScrollPreservation(container, () => {
      clearNode(container);
      seenMinHeightDuringClear = container.style.minHeight;
      scrollParent.scrollTop = 0; // 模拟浏览器在重排中归零祖先 scrollTop
      curScrollY = 0; // 模拟浏览器在重排中归零 window.scrollY
      container.append(new FakeNode('SECTION'));
    });

    assert.equal(seenMinHeightDuringClear, '1600px', '重绘期间应锁定容器 minHeight 防止高度塌陷');
    assert.equal(container.style.minHeight, '', '重绘结束后应释放临时 minHeight');
    assert.equal(curScrollY, 920, 'window.scrollY 应完整恢复至 920');
    assert.equal(scrollParent.scrollTop, 340, '可滚动祖先容器的 scrollTop 应完整恢复至 340');
    assert.ok(scrollToCalls.length >= 1);

    // 2. replaceChildrenStable 优先调用原生 replaceChildren 并保持滚动位置
    let nativeReplaceCalled = 0;
    container.replaceChildren = (...nodes) => {
      nativeReplaceCalled += 1;
      curScrollY = 0;
      container.childNodes = [];
      container.append(...nodes);
    };
    const nextCard = new FakeNode('SECTION');
    replaceChildrenStable(container, nextCard, null, false);
    assert.equal(nativeReplaceCalled, 1, '存在原生 replaceChildren 时应优先原子替换');
    assert.equal(container.childNodes.length, 1);
    assert.equal(container.childNodes[0], nextCard);
    assert.equal(curScrollY, 920, '原子替换后 window.scrollY 应保持不变');
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.Node = prevNode;
  }
});

test('scroll stability contract: all major scrollable views use scroll-preserving re-renders', () => {
  const checkedFiles = [
    'dashboard/dashboard.js',
    'sidepanel/sidepanel.js',
    'dashboard/components/platform_packs.js',
    'dashboard/components/ai_center.js',
    'dashboard/components/dify_panel.js',
    'dashboard/components/admin_panel.js',
    'dashboard/components/kb_workbench.js',
    'dashboard/components/kb_reader.js',
    'dashboard/components/ai_diff_cards.js',
    'dashboard/components/ai_chat.js',
  ];

  for (const rel of checkedFiles) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.ok(
      src.includes('withScrollPreservation') || src.includes('replaceChildrenStable'),
      `${rel} 必须使用 withScrollPreservation 或 replaceChildrenStable 保护重绘滚动位置`,
    );
  }
});

test('ai_diff_cards toggling checkboxes updates selection in place without rebuilding list or resetting scrollTop', async () => {
  const { renderAiDiffCards } = await import('../dashboard/components/ai_diff_cards.js');
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNode = globalThis.Node;

  class MockNode {
    constructor(tag) {
      this.tagName = tag;
      this.className = '';
      this.style = {};
      this.dataset = {};
      this.attrs = {};
      this.childNodes = [];
      this.parentNode = null;
      this.listeners = {};
      this.scrollTop = 0;
      this.scrollLeft = 0;
      this.checked = false;
      this.disabled = false;
      this._text = '';
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get textContent() {
      if (this.tagName === '#TEXT') return this._text;
      if (this.childNodes.length === 0) return this._text;
      return this.childNodes.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this._text = String(v ?? '');
      this.childNodes = [];
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    }
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }
    dispatchEvent(evt) {
      for (const fn of this.listeners[evt.type] || []) fn(evt);
    }
    append(...items) {
      for (const item of items) {
        item.parentNode = this;
        this.childNodes.push(item);
      }
    }
    appendChild(item) {
      this.append(item);
      return item;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
    }
    replaceChildren(...items) {
      this.childNodes = [];
      this.append(...items);
    }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.childNodes) c.findAll?.(pred, out);
      return out;
    }
  }

  try {
    globalThis.Node = MockNode;
    globalThis.document = {
      body: new MockNode('BODY'),
      documentElement: new MockNode('HTML'),
      createElement: (tag) => new MockNode(String(tag).toUpperCase()),
      createElementNS: (_ns, tag) => new MockNode(String(tag).toUpperCase()),
      createTextNode: (t) => {
        const n = new MockNode('#TEXT');
        n._text = String(t);
        return n;
      },
    };
    globalThis.window = { scrollX: 0, scrollY: 0, scrollTo() {} };

    const view = renderAiDiffCards({
      proposal: {
        proposal_id: 'prop_scroll_1',
        platform: 'pdd',
        cards: [
          { card_id: 'c1', op: 'REPLACE', title: '规范规格1', before_value: 'A', after_value: 'B' },
          { card_id: 'c2', op: 'REPLACE', title: '规范规格2', before_value: 'C', after_value: 'D' },
        ],
      },
    });

    const listBefore = view.element.findAll((n) => n.className === 'ai-card-list')[0];
    assert.ok(listBefore);
    listBefore.scrollTop = 480;

    const cb2 = view.element.findAll((n) => n.tagName === 'INPUT' && n.dataset.cardId === 'c2')[0];
    assert.ok(cb2);
    cb2.checked = false;
    cb2.dispatchEvent({ type: 'change', target: cb2 });

    const listAfter = view.element.findAll((n) => n.className === 'ai-card-list')[0];
    assert.strictEqual(listAfter, listBefore, '勾选单张卡片不应销毁重建 .ai-card-list DOM');
    assert.equal(listAfter.scrollTop, 480, '勾选单张卡片后 .ai-card-list 的 scrollTop 必须保持不变');

    const summaryEl = view.element.findAll((n) => n.className === 'ai-diff-summary')[0];
    assert.match(summaryEl.textContent, /已勾选 1\/2 项变更/, '底部统计文案应原地刷新');

    const clearBtn = view.element.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '清空勾选')[0];
    clearBtn.dispatchEvent({ type: 'click', target: clearBtn });
    assert.strictEqual(view.element.findAll((n) => n.className === 'ai-card-list')[0], listBefore);
    assert.equal(listBefore.scrollTop, 480, '点击清空勾选后滚动位置也必须保持不变');
    assert.match(summaryEl.textContent, /已勾选 0\/2 项变更/);
    const confirmBtn = view.element.findAll((n) => String(n.className).includes('ai-confirm-btn'))[0];
    assert.equal(confirmBtn.disabled, true);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.Node = prevNode;
  }
});
