import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { normalizePack, isVideoAssetItem } from '../content/publish/adapters/base_adapter.js';
import { computeMaterialReadiness } from '../content/publish/publish_readiness.js';
import { renderDamGallery } from '../dashboard/components/dam_gallery.js';

class MockNode {
  constructor(tagName = 'div') {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.style = {};
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.listeners = {};
    const node = this;
    this.classList = {
      add(...cls) {
        const cur = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
        cls.forEach((c) => cur.add(c));
        node.className = Array.from(cur).join(' ');
      },
      remove(...cls) {
        const cur = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
        cls.forEach((c) => cur.delete(c));
        node.className = Array.from(cur).join(' ');
      },
      contains(c) {
        return String(node.className || '').split(/\s+/).includes(c);
      },
    };
  }
  get firstChild() {
    return this.children[0] || null;
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k === 'class') this.className = String(v);
  }
  getAttribute(k) {
    return this.attributes[k] ?? null;
  }
  append(...items) {
    for (const it of items) {
      if (it == null) continue;
      if (typeof it === 'string') this.textContent += it;
      else {
        it.parentNode = this;
        this.children.push(it);
      }
    }
  }
  appendChild(child) {
    if (!child) return child;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    this.children = this.children.filter((c) => c !== child);
    if (child && typeof child === 'object') child.parentNode = null;
    return child;
  }
  replaceChildren(...items) {
    this.children = [];
    this.textContent = '';
    this.append(...items);
  }
  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    }
  }
  addEventListener(type, fn) {
    this.listeners[type] = this.listeners[type] || [];
    this.listeners[type].push(fn);
  }
  removeEventListener(type, fn) {
    if (!this.listeners[type]) return;
    this.listeners[type] = this.listeners[type].filter((f) => f !== fn);
  }
  click() {
    for (const fn of this.listeners.click || []) {
      fn({ target: this, currentTarget: this, stopPropagation() {}, preventDefault() {} });
    }
  }
  findAll(pred) {
    const out = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (pred(n)) out.push(n);
      for (const c of n.children || []) walk(c);
    };
    walk(this);
    return out;
  }
}

function installDom() {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNode = globalThis.Node;
  const body = new MockNode('body');
  globalThis.Node = MockNode;
  globalThis.document = {
    body,
    documentElement: body,
    activeElement: null,
    createElement: (tag) => new MockNode(tag),
    createTextNode: (t) => String(t),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
  };
  return {
    body,
    restore() {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      globalThis.Node = prevNode;
    },
  };
}

test('base_adapter & publish_readiness: normalize video_explain into videoExplains and count in videos readiness', () => {
  assert.equal(isVideoAssetItem({ role: 'video_explain', filename: 'x.mp4' }), true);
  const pack = normalizePack({
    core_id: 'c1',
    media: {
      main: [{ sha256: 'a'.repeat(64), filename: 'm1.jpg', role: 'main' }],
      video: [{ sha256: 'b'.repeat(64), filename: 'BCT0212_主图视频_1.mp4', role: 'video' }],
      video_explain: [{ sha256: 'c'.repeat(64), filename: 'BCT0212_讲解视频_1.mp4', role: 'video_explain' }],
    },
  });
  assert.equal(pack.videos.length, 1);
  assert.equal(pack.videoExplains.length, 1);
  assert.equal(pack.allMaterials.length, 3);

  const readiness = computeMaterialReadiness(pack, new Map([
    ['a'.repeat(64), {}],
    ['b'.repeat(64), {}],
  ]));
  assert.equal(readiness.groups.videos.total, 2);
  assert.equal(readiness.groups.videos.ready, 1);
  assert.equal(readiness.groups.videos.missing, 1);
  assert.equal(readiness.missingByRole.video_explain, 1);
});

test('dam_gallery & video_adapt_modal: show video compliance, open modal, and submit one-source multi-slot targets', async () => {
  const dom = installDom();
  const submittedCalls = [];
  try {
    const root = renderDamGallery({
      product: {
        core_id: 'core_v1',
        assets: [
          {
            asset_id: 'vid_src',
            sha256: '1'.repeat(64),
            role: 'video',
            filename: 'demo_square.mp4',
            mime_type: 'video/mp4',
            width: 1080,
            height: 1080,
            duration_sec: 28,
            video_compliance: {
              probed: true,
              ratio_label: '1:1',
              duration_sec: 28,
              pdd_main: { ok: true, issues: [] },
              pdd_explain: { ok: false, issues: ['比例 1:1（需 9:16）'] },
            },
          },
        ],
      },
      onAdaptVideo: async (req) => {
        submittedCalls.push(req);
        return {
          created: [
            {
              asset_id: 'vid_exp_1',
              sha256: '2'.repeat(64),
              role: 'video_explain',
              position: 1,
              filename: 'BCT0212_讲解视频_1.mp4',
              mime_type: 'video/mp4',
              width: 1080,
              height: 1920,
              duration_sec: 28,
              video_compliance: {
                probed: true,
                ratio_label: '9:16',
                duration_sec: 28,
                pdd_main: { ok: false, issues: ['比例 9:16'] },
                pdd_explain: { ok: true, issues: [] },
              },
            },
          ],
          moved_to_backup: [],
        };
      },
    });
    dom.body.appendChild(root);

    const adaptBtn = root.findAll(
      (n) => n.tagName === 'BUTTON' && n.attributes['data-dam-adapt-video'] === 'vid_src',
    )[0];
    assert.ok(adaptBtn, '视频卡片应显示「适配模板」按钮');
    adaptBtn.click();

    const submitBtn = dom.body.findAll(
      (n) => n.tagName === 'BUTTON' && n.attributes['data-vadapt-submit'] === 'true',
    )[0];
    assert.ok(submitBtn, '点击后应弹出单视频模板适配工作台');
    submitBtn.click();
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(submittedCalls.length, 1);
    assert.equal(submittedCalls[0].asset_id, 'vid_src');
    // 源商品视频已合规时，智能预选「商品讲解视频 9:16」实现一源多出
    assert.equal(submittedCalls[0].targets.length, 1);
    assert.equal(submittedCalls[0].targets[0].template_id, 'pdd_explain_9x16');
    assert.equal(submittedCalls[0].targets[0].target_role, 'video_explain');

    // 生成后 DAM 列表中应立即出现新的「商品讲解视频」资产卡片
    const explainCard = root.findAll((n) => n.attributes['data-asset-id'] === 'vid_exp_1')[0];
    assert.ok(explainCard, '生成完成后应立即在商品讲解视频分区渲染新卡片');
  } finally {
    dom.restore();
  }
});

test('security: video_adapt_modal.js contains zero innerHTML usage', () => {
  const src = fs.readFileSync(
    path.resolve(process.cwd(), 'dashboard/components/video_adapt_modal.js'),
    'utf8',
  );
  assert.equal(/\.innerHTML\s*=/.test(src), false);
});
