import test from 'node:test';
import assert from 'node:assert/strict';

import { renderBrandDifyModal } from '../dashboard/components/brand_dify_modal.js';
import { renderDifyConfigSection } from '../dashboard/components/dify_panel.js';

function createFakeDom() {
  class FakeNode {
    constructor(nodeType, tagName = '') {
      this.nodeType = nodeType;
      this.tagName = String(tagName || '').toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attributes = {};
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this.className = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.type = '';
      this._textContent = '';
    }
    get firstChild() {
      return this.children[0] || null;
    }
    get textContent() {
      if (this.nodeType === 3) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    }
    set textContent(val) {
      this._textContent = String(val ?? '');
      this.children = [];
    }
    appendChild(child) {
      if (!child) return child;
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...items) {
      for (const item of items) {
        if (item == null || item === false) continue;
        if (typeof item === 'string' || typeof item === 'number') {
          this.appendChild(createTextNode(String(item)));
        } else {
          this.appendChild(item);
        }
      }
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      return child;
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    }
    getAttribute(k) {
      return this.attributes[k] ?? null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(type, extra = {}) {
      const fns = this.listeners.get(type) || [];
      const evt = { type, target: this, currentTarget: this, preventDefault() {}, ...extra };
      for (const fn of fns) fn(evt);
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent('click');
    }
  }
  function createTextNode(text) {
    const n = new FakeNode(3);
    n._textContent = String(text ?? '');
    return n;
  }
  return {
    FakeNode,
    document: {
      createElement(tag) {
        return new FakeNode(1, tag);
      },
      createTextNode,
    },
  };
}

function walk(node, pred, out = []) {
  if (!node) return out;
  if (pred(node)) out.push(node);
  for (const ch of node.children || []) walk(ch, pred, out);
  return out;
}

function findOne(root, attr, val) {
  return walk(root, (n) => n.attributes?.[attr] === val)[0] || null;
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

test('brand_dify_modal: partition preview -> single doc AI polish compare -> stage & upload overrides', async () => {
  const prevDoc = globalThis.document;
  const prevNode = globalThis.Node;
  const fakeEnv = createFakeDom();
  globalThis.document = fakeEnv.document;
  globalThis.Node = fakeEnv.FakeNode;
  try {
    const uploadCalls = [];
    const organizeCalls = [];

    const modal = renderBrandDifyModal({
      mode: 'partition',
      partitionId: 'br_demo',
      partitionName: '示例品牌',
      onPreviewPartition: async () => ({
        partition_id: 'br_demo',
        partition_name: '示例品牌',
        is_global: false,
        binding: {
          partition_id: 'br_demo',
          partition_name: '示例品牌',
          bound: true,
          dataset_id: 'ds_demo',
          has_dataset_api_key: true,
          has_public_base_url: true,
          can_upload: true,
          reason: '已绑定',
        },
        documents: [
          {
            doc_id: 'kb_doc001',
            title: '品牌售后政策',
            category: 'service_faq',
            category_label: '客服 FAQ / 售后政策',
            doc_type: 'markdown',
            current_rev: 1,
            doc_name: '示例品牌_品牌文档_品牌售后政策.md',
            chunk_count: 2,
            char_count: 180,
            dify_sync: { status: 'pending', label: '待整理上传' },
            changed_since_sync: false,
            markdown: '## 示例品牌 品牌通用文档 · 品牌售后政策\n\n7天退换',
          },
        ],
        media_index: {
          enabled: true,
          media_count: 2,
          doc_name: '示例品牌_品牌媒体与视觉资源索引.md',
          chunk_count: 1,
          char_count: 240,
          requires_public_base_url: false,
        },
        skipped_denied: [{ doc_id: 'kb_sec001', title: '经销底价表' }],
      }),
      onOrganizeDoc: async (payload) => {
        organizeCalls.push(payload);
        return {
          doc_id: 'kb_doc001',
          partition_id: 'br_demo',
          partition_name: '示例品牌',
          title: '品牌售后政策',
          doc_name: '示例品牌_品牌文档_品牌售后政策.md',
          deterministic_markdown: '## 示例品牌 规范稿\n\n7天无理由退换',
          organized_markdown: payload.use_ai
            ? '## 示例品牌 AI润色稿\n\n- 7天无理由退换\n- 1年质保'
            : '## 示例品牌 规范稿\n\n7天无理由退换',
          validation: { ok: true, errors: [], warnings: [], chunk_count: 1, char_count: 42 },
          ai: payload.use_ai
            ? {
                used_ai: true,
                model_used: 'gpt-test',
                changes_summary: '已优化分段与客服检索词',
                suggested_keywords: ['售后', '质保'],
                latency_ms: 88,
              }
            : { used_ai: false },
          binding: {
            partition_id: 'br_demo',
            partition_name: '示例品牌',
            bound: true,
            dataset_id: 'ds_demo',
            has_dataset_api_key: true,
            has_public_base_url: true,
            can_upload: true,
          },
          dify_sync: { status: 'pending' },
        };
      },
      onUploadBrandDocs: async (payload) => {
        uploadCalls.push(payload);
        return { synced: 1, unchanged: 0, media_synced: 1, failed: 0 };
      },
    });

    await flushMicrotasks();
    assert.ok(modal.textContent.includes('品牌售后政策'));
    assert.ok(modal.textContent.includes('经销底价表'));
    assert.ok(modal.textContent.includes('品牌媒体与视觉资源索引.md'));

    // 钻取单篇 -> 触发 AI 润色 -> 展示显著对比视图
    const openDocBtn = findOne(modal, 'data-brand-dify-open-doc', 'kb_doc001');
    assert.ok(openDocBtn);
    openDocBtn.click();
    await flushMicrotasks();
    assert.equal(organizeCalls.length, 1);
    assert.equal(organizeCalls[0].use_ai, false);

    const aiBtn = findOne(modal, 'data-brand-dify-action', 'ai_polish');
    assert.ok(aiBtn);
    aiBtn.click();
    await flushMicrotasks();
    assert.equal(organizeCalls.length, 2);
    assert.equal(organizeCalls[1].use_ai, true);
    assert.ok(findOne(modal, 'data-brand-dify-compare', '1'), 'AI 润色后应展示显著对比面板');

    // 直接在单篇确认上传
    const uploadSingleBtn = findOne(modal, 'data-brand-dify-action', 'upload_single');
    assert.ok(uploadSingleBtn);
    uploadSingleBtn.click();
    await flushMicrotasks();
    assert.equal(uploadCalls.length, 1);
    assert.equal(uploadCalls[0].doc_id, 'kb_doc001');
    assert.ok(uploadCalls[0].markdown.includes('AI润色稿'));
  } finally {
    globalThis.document = prevDoc;
    globalThis.Node = prevNode;
  }
});

test('dify_panel: supports global_dataset_id mapping and independent syncBrands trigger', async () => {
  const prevDoc = globalThis.document;
  const prevNode = globalThis.Node;
  const fakeEnv = createFakeDom();
  globalThis.document = fakeEnv.document;
  globalThis.Node = fakeEnv.FakeNode;
  try {
    const serverCfg = {
      base_url: 'https://dify.example.com',
      public_base_url: 'https://api.example.com',
      has_dataset_api_key: true,
      dataset_api_key_masked: 'data...9999',
      brand_dataset_map: {},
      global_dataset_id: '',
      has_chat_app_api_key: false,
      chat_app_api_key_masked: '',
      auto_sync_enabled: true,
    };
    const syncBrandCalls = [];
    const syncProductCalls = [];

    const root = renderDifyConfigSection({
      brands: [{ brand_id: 'br_demo', name: '示例品牌', product_count: 3, status: 'active' }],
      loadConfig: async () => ({ ...serverCfg }),
      saveConfig: async (patch) => {
        Object.assign(serverCfg, patch);
        return { ...serverCfg };
      },
      testConnection: async () => ({ ok: true, dataset_ok: true, datasets: [] }),
      syncProducts: async (p) => {
        syncProductCalls.push(p);
        return { synced: 0, unchanged: 0, unbound: 0, failed: 0 };
      },
      syncBrands: async (p) => {
        syncBrandCalls.push(p);
        return { synced: 2, unchanged: 0, media_synced: 1, failed: 0 };
      },
    });
    await flushMicrotasks();

    const globalInput = findOne(root, 'data-dify-input', 'global_dataset_id');
    assert.ok(globalInput, '应渲染通用知识库独立 Dify Dataset 映射输入框');
    globalInput.value = 'ds_global_kb';
    globalInput.dispatchEvent('input');

    findOne(root, 'data-dify-save', 'brands').click();
    await flushMicrotasks();
    assert.equal(serverCfg.global_dataset_id, 'ds_global_kb');

    findOne(root, 'data-dify-action', 'sync_brands').click();
    await flushMicrotasks();
    assert.equal(syncBrandCalls.length, 1);
    assert.equal(syncProductCalls.length, 0, '同步品牌文档绝不触发单品同步');
    assert.ok(root.textContent.includes('品牌与通用知识库文档同步完成'));
  } finally {
    globalThis.document = prevDoc;
    globalThis.Node = prevNode;
  }
});
