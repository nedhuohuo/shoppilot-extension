import test from 'node:test';
import assert from 'node:assert/strict';

import { renderDifyChatPanel, renderDifyConfigSection } from '../dashboard/components/dify_panel.js';
import { renderAiCenter } from '../dashboard/components/ai_center.js';
import { createBridgeClient } from '../background/bridge_client.js';
import {
  SECRET_MASK_SENTINEL,
  createSecretDraft,
  getSecretDisplayValue,
  handleSecretFocus,
  handleSecretInput,
  resolveSecretForSave,
  resolveSecretForTest,
  syncSecretDraftSaved,
} from '../shared/secret_input.js';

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
      if (k === 'value') this.value = String(v);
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
    findAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const child of this.childNodes) {
        if (child instanceof FakeElement) child.findAll(predicate, out);
      }
      return out;
    }
  }

  const prev = { document: globalThis.document, Node: globalThis.Node };
  globalThis.document = {
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeTextNode(text),
  };
  globalThis.Node = FakeNode;
  return {
    restore() {
      globalThis.document = prev.document;
      globalThis.Node = prev.Node;
    },
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function findOne(root, attr, val) {
  const found = root.findAll((el) => el.getAttribute(attr) === val);
  assert.equal(found.length, 1, `expected exactly one [${attr}="${val}"], found ${found.length}`);
  return found[0];
}

test('dify_panel: 4 functional modules save independently without clobbering other unsaved drafts', async () => {
  const dom = installDomShim();
  try {
    let serverCfg = {
      base_url: 'https://dify.example.com',
      public_base_url: '',
      has_dataset_api_key: false,
      dataset_api_key_masked: '',
      brand_dataset_map: {},
      has_chat_app_api_key: false,
      chat_app_api_key_masked: '',
      auto_sync_enabled: true,
      timeout_seconds: 30,
    };
    const saveCalls = [];
    const testCalls = [];
    const syncCalls = [];

    const root = renderDifyConfigSection({
      brands: [
        { brand_id: 'br_demo', name: '示例品牌', publish_name: 'DemoBrand', product_count: 3, status: 'active' },
        { brand_id: 'br_acme', name: 'AcmeBrand', product_count: 2, status: 'active' },
      ],
      loadConfig: async () => ({ ...serverCfg, brand_dataset_map: { ...serverCfg.brand_dataset_map } }),
      saveConfig: async (patch) => {
        saveCalls.push(patch);
        if ('public_base_url' in patch) serverCfg.public_base_url = patch.public_base_url;
        if ('base_url' in patch) serverCfg.base_url = patch.base_url || 'https://dify.example.com';
        if (patch.clear_dataset_api_key) {
          serverCfg.has_dataset_api_key = false;
          serverCfg.dataset_api_key_masked = '';
        } else if (patch.dataset_api_key) {
          serverCfg.has_dataset_api_key = true;
          serverCfg.dataset_api_key_masked = 'data...9999';
        }
        if (patch.clear_chat_app_api_key) {
          serverCfg.has_chat_app_api_key = false;
          serverCfg.chat_app_api_key_masked = '';
        } else if (patch.chat_app_api_key) {
          serverCfg.has_chat_app_api_key = true;
          serverCfg.chat_app_api_key_masked = 'app-...8888';
        }
        if ('brand_dataset_map' in patch) {
          serverCfg.brand_dataset_map = { ...patch.brand_dataset_map };
        }
        if ('auto_sync_enabled' in patch) {
          serverCfg.auto_sync_enabled = Boolean(patch.auto_sync_enabled);
        }
        return { ...serverCfg, brand_dataset_map: { ...serverCfg.brand_dataset_map } };
      },
      testConnection: async (payload) => {
        testCalls.push(payload);
        if (payload?.scope === 'dataset') {
          return {
            ok: true,
            scope: 'dataset',
            dataset_ok: true,
            datasets: [
              { id: 'ds_demo', name: '示例品牌知识库', document_count: 5 },
              { id: 'ds_acme', name: 'AcmeBrand', document_count: 2 },
            ],
            dataset_error: '',
            chat_ok: false,
            chat_error: '',
            latency_ms: 15,
          };
        }
        return {
          ok: true,
          scope: 'chat',
          dataset_ok: false,
          datasets: [],
          dataset_error: '',
          chat_ok: true,
          chat_error: '',
          latency_ms: 18,
        };
      },
      syncProducts: async (payload) => {
        syncCalls.push(payload);
        return { synced: 3, unchanged: 0, unbound: 2, failed: 0 };
      },
    });
    await flushMicrotasks();

    // 4 个独立模块均存在各自保存按钮
    assert.ok(findOne(root, 'data-dify-save', 'media'));
    assert.ok(findOne(root, 'data-dify-save', 'dataset'));
    assert.ok(findOne(root, 'data-dify-save', 'brands'));
    assert.ok(findOne(root, 'data-dify-save', 'chat'));

    // 在模块 1 填入未保存的外链域名，同时在模块 2 填入 Dataset Key 并先保存模块 2
    const mediaInput = findOne(root, 'data-dify-input', 'public_base_url');
    mediaInput.value = 'https://media.example.com';
    mediaInput.dispatchEvent({ type: 'input' });

    const dsKeyInput = findOne(root, 'data-dify-input', 'dataset_api_key');
    dsKeyInput.value = 'dataset-secret-9999';
    dsKeyInput.dispatchEvent({ type: 'input' });

    // 先不保存，用草稿直接测试知识库连通（仅测 dataset，不要求 chat key）
    findOne(root, 'data-dify-test', 'dataset').click();
    await flushMicrotasks();
    assert.equal(testCalls.length, 1);
    assert.deepEqual(testCalls[0], {
      scope: 'dataset',
      base_url: 'https://dify.example.com',
      dataset_api_key: 'dataset-secret-9999',
    });

    // 保存模块 2（知识库连接）——应只提交 base_url 与 dataset_api_key，且不丢失模块 1 的未保存外链草稿！
    findOne(root, 'data-dify-save', 'dataset').click();
    await flushMicrotasks();
    assert.equal(saveCalls.length, 1);
    assert.deepEqual(saveCalls[0], {
      base_url: 'https://dify.example.com',
      dataset_api_key: 'dataset-secret-9999',
    });
    assert.equal(findOne(root, 'data-dify-input', 'public_base_url').value, 'https://media.example.com');

    // 再单独保存模块 1（对外媒体直链域名）——只提交 public_base_url
    findOne(root, 'data-dify-save', 'media').click();
    await flushMicrotasks();
    assert.equal(saveCalls.length, 2);
    assert.deepEqual(saveCalls[1], { public_base_url: 'https://media.example.com' });

    // 在模块 3 按品牌名自动匹配并单独保存品牌映射，再同步（全程未配置 Chat App Key！）
    findOne(root, 'data-dify-action', 'auto_match').click();
    await flushMicrotasks();
    findOne(root, 'data-dify-save', 'brands').click();
    await flushMicrotasks();
    assert.equal(saveCalls.length, 3);
    assert.deepEqual(saveCalls[2], {
      brand_dataset_map: { br_demo: 'ds_demo', br_acme: 'ds_acme' },
      auto_sync_enabled: true,
    });

    findOne(root, 'data-dify-action', 'sync_products').click();
    await flushMicrotasks();
    assert.equal(syncCalls.length, 1);
    const brandsCard = findOne(root, 'data-dify-module', 'brands');
    assert.match(brandsCard.textContent, /同步 3 款/);

    // 模块 4 独立测试与保存聊天应用 Key，不触碰其他模块
    const chatKeyInput = findOne(root, 'data-dify-input', 'chat_app_api_key');
    chatKeyInput.value = 'app-secret-8888';
    chatKeyInput.dispatchEvent({ type: 'input' });

    findOne(root, 'data-dify-test', 'chat').click();
    await flushMicrotasks();
    assert.equal(testCalls.length, 2);
    assert.deepEqual(testCalls[1], {
      scope: 'chat',
      base_url: 'https://dify.example.com',
      chat_app_api_key: 'app-secret-8888',
    });

    findOne(root, 'data-dify-save', 'chat').click();
    await flushMicrotasks();
    assert.equal(saveCalls.length, 4);
    assert.deepEqual(saveCalls[3], { chat_app_api_key: 'app-secret-8888' });

    // 单独清除 Chat Key 只提交 clear_chat_app_api_key
    findOne(root, 'data-dify-clear', 'chat').click();
    await flushMicrotasks();
    assert.equal(saveCalls.length, 5);
    assert.deepEqual(saveCalls[4], { clear_chat_app_api_key: true });
    assert.equal(serverCfg.has_dataset_api_key, true);
    assert.equal(serverCfg.has_chat_app_api_key, false);
  } finally {
    dom.restore();
  }
});

test('dify_panel: invalid_ext_token error displays actionable settings guidance', async () => {
  const dom = installDomShim();
  try {
    const root = renderDifyConfigSection({
      brands: [],
      loadConfig: async () => ({
        base_url: 'https://dify.example.com',
        public_base_url: '',
        has_dataset_api_key: false,
        brand_dataset_map: {},
        has_chat_app_api_key: false,
        auto_sync_enabled: true,
      }),
      saveConfig: async () => {
        throw new Error('invalid_ext_token');
      },
      testConnection: async () => ({}),
      syncProducts: async () => ({}),
    });
    await flushMicrotasks();

    const mediaInput = findOne(root, 'data-dify-input', 'public_base_url');
    mediaInput.value = 'https://media.example.com';
    mediaInput.dispatchEvent({ type: 'input' });
    findOne(root, 'data-dify-save', 'media').click();
    await flushMicrotasks();

    const mediaCard = findOne(root, 'data-dify-module', 'media');
    assert.match(mediaCard.textContent, /invalid_ext_token/);
    assert.match(mediaCard.textContent, /系统与连接设置/);
  } finally {
    dom.restore();
  }
});

test('dify_panel: chat module can edit shared base_url inline & sync guards unsaved prerequisites', async () => {
  const dom = installDomShim();
  try {
    const saveCalls = [];
    let syncCount = 0;
    const root = renderDifyConfigSection({
      brands: [{ brand_id: 'br_1', name: '示例品牌', product_count: 1, status: 'active' }],
      bridgeBaseUrl: 'https://media.example.com',
      loadConfig: async () => ({
        base_url: 'https://dify.example.com',
        public_base_url: '',
        has_dataset_api_key: false,
        brand_dataset_map: {},
        has_chat_app_api_key: false,
        auto_sync_enabled: true,
      }),
      saveConfig: async (patch) => {
        saveCalls.push(patch);
        return {
          base_url: patch.base_url || 'https://dify.example.com',
          public_base_url: patch.public_base_url ?? '',
          has_dataset_api_key: false,
          brand_dataset_map: {},
          has_chat_app_api_key: Boolean(patch.chat_app_api_key),
          chat_app_api_key_masked: patch.chat_app_api_key ? 'app-...1111' : '',
          auto_sync_enabled: true,
        };
      },
      testConnection: async () => ({ ok: true, chat_ok: true }),
      syncProducts: async () => {
        syncCount += 1;
        return { synced: 1, unchanged: 0, unbound: 0 };
      },
    });
    await flushMicrotasks();

    // 1) 未保存外链域名时点同步应阻止同步并提示 404 风险
    findOne(root, 'data-dify-action', 'sync_products').click();
    await flushMicrotasks();
    assert.equal(syncCount, 0);
    assert.match(findOne(root, 'data-dify-module', 'brands').textContent, /对外媒体直链域名/);

    // 支持一键填入当前 NAS 服务地址并保存外链域名
    findOne(root, 'data-dify-action', 'fill_bridge_url').click();
    assert.equal(findOne(root, 'data-dify-input', 'public_base_url').value, 'https://media.example.com');
    findOne(root, 'data-dify-save', 'media').click();
    await flushMicrotasks();

    // 2) 已保存外链域名但未保存 Dataset Key 时点同步应给出 Dataset Key 提示且不发起同步
    findOne(root, 'data-dify-action', 'sync_products').click();
    await flushMicrotasks();
    assert.equal(syncCount, 0);
    assert.match(findOne(root, 'data-dify-module', 'brands').textContent, /Dataset Key/);

    // 3) 仅想用模块 4 问答应用时，可就地展开修改地址并一次性保存 base_url + chat_app_api_key
    findOne(root, 'data-dify-action', 'toggle_chat_base_url').click();
    const chatUrlInput = findOne(root, 'data-dify-input', 'chat_base_url');
    chatUrlInput.value = 'https://chat-only-dify.example.com';
    chatUrlInput.dispatchEvent({ type: 'input' });

    const chatKeyInput = findOne(root, 'data-dify-input', 'chat_app_api_key');
    chatKeyInput.value = 'app-standalone-1111';
    chatKeyInput.dispatchEvent({ type: 'input' });

    findOne(root, 'data-dify-save', 'chat').click();
    await flushMicrotasks();

    assert.equal(saveCalls.length, 2);
    assert.deepEqual(saveCalls[1], {
      chat_app_api_key: 'app-standalone-1111',
      base_url: 'https://chat-only-dify.example.com',
    });
    assert.equal(findOne(root, 'data-dify-input', 'base_url').value, 'https://chat-only-dify.example.com');
    // 保存后：非加密地址回显，加密 Key 显示加密占位符号，且依旧支持直接测试连通性
    assert.equal(findOne(root, 'data-dify-input', 'chat_app_api_key').value, SECRET_MASK_SENTINEL);
  } finally {
    dom.restore();
  }
});

test('dify_chat_panel: prefixes legacy relative /s/... links with mediaBaseUrl', () => {
  const dom = installDomShim();
  try {
    const chatEl = renderDifyChatPanel({
      mediaBaseUrl: 'https://media.example.com/',
      chatStore: {
        conversationId: 'c1',
        sending: false,
        error: '',
        messages: [
          {
            role: 'assistant',
            content: '视频链接：[在线播放](/s/potqIws3SbC01gCW)、[点击下载](/s/potqIws3SbC01gCW/raw?download=1)',
          },
        ],
      },
    });
    const links = chatEl.findAll((n) => n.tagName === 'A');
    assert.equal(links.length, 2);
    assert.equal(links[0].getAttribute('href'), 'https://media.example.com/s/potqIws3SbC01gCW');
    assert.equal(links[1].getAttribute('href'), 'https://media.example.com/s/potqIws3SbC01gCW/raw?download=1');
  } finally {
    dom.restore();
  }
});

test('secret_input: mask echo, sentinel stripping, explicit clear, and save/test resolution', () => {
  const draft = createSecretDraft(true);
  assert.equal(getSecretDisplayValue(draft), SECRET_MASK_SENTINEL);
  assert.deepEqual(resolveSecretForTest(draft), { mode: 'saved' });
  assert.equal(resolveSecretForSave(draft), undefined);

  // 聚焦自动选中，未编辑时保持 saved 模式
  let selected = false;
  handleSecretFocus(draft, { select: () => { selected = true; } });
  assert.equal(selected, true);
  assert.deepEqual(resolveSecretForTest(draft), { mode: 'saved' });

  // 在末尾直接粘贴/输入新密钥会自动剥离占位符号
  const fakeEl = { value: `${SECRET_MASK_SENTINEL}sk-new-key` };
  handleSecretInput(draft, fakeEl.value, fakeEl);
  assert.equal(fakeEl.value, 'sk-new-key');
  assert.deepEqual(resolveSecretForTest(draft), { mode: 'input', value: 'sk-new-key' });
  assert.equal(resolveSecretForSave(draft), 'sk-new-key');

  // 保存成功后重置为已保存加密符号状态
  syncSecretDraftSaved(draft, true);
  assert.equal(getSecretDisplayValue(draft), SECRET_MASK_SENTINEL);
  assert.deepEqual(resolveSecretForTest(draft), { mode: 'saved' });

  // 用户在占位符中按退格键 -> 显式清空输入，测试按空密钥而非旧密钥
  const fakeEl2 = { value: SECRET_MASK_SENTINEL.slice(0, -1) };
  handleSecretInput(draft, fakeEl2.value, fakeEl2);
  assert.equal(fakeEl2.value, '');
  assert.deepEqual(resolveSecretForTest(draft), { mode: 'empty', value: '' });
  assert.equal(resolveSecretForSave(draft), undefined);
});

test('dify_panel: saved secrets echo mask dots, keep testing working, and always test current inputs', async () => {
  const dom = installDomShim();
  try {
    const testCalls = [];
    const root = renderDifyConfigSection({
      brands: [],
      loadConfig: async () => ({
        base_url: 'https://dify.example.com',
        public_base_url: 'https://media.example.com',
        has_dataset_api_key: true,
        dataset_api_key_masked: 'data...9999',
        brand_dataset_map: {},
        has_chat_app_api_key: true,
        chat_app_api_key_masked: 'app-...bAE6',
        auto_sync_enabled: true,
      }),
      saveConfig: async (patch) => ({
        base_url: patch.base_url || 'https://dify.example.com',
        public_base_url: patch.public_base_url ?? 'https://media.example.com',
        has_dataset_api_key: !patch.clear_dataset_api_key,
        dataset_api_key_masked: 'data...9999',
        brand_dataset_map: {},
        has_chat_app_api_key: !patch.clear_chat_app_api_key,
        chat_app_api_key_masked: 'app-...bAE6',
        auto_sync_enabled: true,
      }),
      testConnection: async (payload) => {
        testCalls.push(payload);
        return { ok: true, scope: payload.scope, dataset_ok: true, chat_ok: true, datasets: [], latency_ms: 10 };
      },
      syncProducts: async () => ({}),
    });
    await flushMicrotasks();

    // 1) 加载后：非加密字段回显，加密字段回显加密占位符号
    assert.equal(findOne(root, 'data-dify-input', 'public_base_url').value, 'https://media.example.com');
    assert.equal(findOne(root, 'data-dify-input', 'base_url').value, 'https://dify.example.com');
    assert.equal(findOne(root, 'data-dify-input', 'dataset_api_key').value, SECRET_MASK_SENTINEL);
    assert.equal(findOne(root, 'data-dify-input', 'chat_app_api_key').value, SECRET_MASK_SENTINEL);

    // 2) 不改密文直接点测试连通 -> 仍可用已保存加密密钥测试成功
    findOne(root, 'data-dify-test', 'chat').click();
    await flushMicrotasks();
    assert.equal(testCalls.length, 1);
    assert.deepEqual(testCalls[0], { scope: 'chat', base_url: 'https://dify.example.com' });

    // 3) 修改上方 Dify 访问地址（不保存）-> 模块 4 问答测试也应立即使用当前输入的新地址
    const baseInput = findOne(root, 'data-dify-input', 'base_url');
    baseInput.value = 'https://dify-unsaved.example.com:8443';
    baseInput.dispatchEvent({ type: 'input' });

    findOne(root, 'data-dify-test', 'chat').click();
    await flushMicrotasks();
    assert.equal(testCalls.length, 2);
    assert.deepEqual(testCalls[1], { scope: 'chat', base_url: 'https://dify-unsaved.example.com:8443' });

    // 4) 用户手动清空聊天应用 Key 后点测试 -> 严格按空输入提示，不偷用旧 Key 发起成功测试
    const chatInput = findOne(root, 'data-dify-input', 'chat_app_api_key');
    chatInput.value = '';
    chatInput.dispatchEvent({ type: 'input' });
    findOne(root, 'data-dify-test', 'chat').click();
    await flushMicrotasks();
    assert.equal(testCalls.length, 2);
    assert.match(findOne(root, 'data-dify-module', 'chat').textContent, /当前未输入/);
  } finally {
    dom.restore();
  }
});

test('ai_center: echoes saved non-secret fields + masked API key and always tests current form inputs', async () => {
  const dom = installDomShim();
  try {
    const testCalls = [];
    const saveCalls = [];
    const root = renderAiCenter({
      loadConfig: async () => ({
        base_url: 'https://api.deepseek.com/v1',
        has_api_key: true,
        api_key_masked: 'sk-••••9999',
        text_model: 'deepseek-chat',
        vision_model: 'qwen-vl-max',
        timeout_seconds: 120,
      }),
      loadCachedModels: async () => ({ base_url: 'https://api.deepseek.com/v1', models: [] }),
      loadSkills: async () => ({ skills: [], rulebooks: { pdd: '', tb: '', jd: '' } }),
      testConnection: async (payload) => {
        testCalls.push(payload);
        return { ok: true, latency_ms: 42, model: payload.text_model };
      },
      saveConfig: async (payload) => {
        saveCalls.push(payload);
        return {
          base_url: payload.base_url,
          text_model: payload.text_model,
          vision_model: payload.vision_model,
          timeout_seconds: payload.timeout_seconds,
          has_api_key: true,
          api_key_masked: 'sk-••••7777',
        };
      },
    });
    await flushMicrotasks();

    const byField = (field) => root.findAll((el) => el.dataset?.field === field)[0];
    const byAction = (action) => root.findAll((el) => el.dataset?.action === action)[0];

    // 1) 加载后非加密字段回显、加密字段显示加密占位符号，且可直接测试连通性
    assert.equal(byField('base_url').value, 'https://api.deepseek.com/v1');
    assert.equal(byField('api_key').value, SECRET_MASK_SENTINEL);
    assert.equal(byField('timeout_seconds').value, '120');

    byAction('test_conn').click();
    await flushMicrotasks();
    assert.equal(testCalls.length, 1);
    assert.equal('api_key' in testCalls[0], false);
    assert.equal(testCalls[0].base_url, 'https://api.deepseek.com/v1');

    // 2) 输入未保存的新地址与新 Key -> 测试严格使用当前输入数据
    byField('base_url').value = 'https://draft-ai.example.com/v1';
    byField('base_url').dispatchEvent({ type: 'input' });
    byField('api_key').value = `${SECRET_MASK_SENTINEL}sk-draft-7777`;
    byField('api_key').dispatchEvent({ type: 'input' });

    byAction('test_conn').click();
    await flushMicrotasks();
    assert.equal(testCalls.length, 2);
    assert.equal(testCalls[1].base_url, 'https://draft-ai.example.com/v1');
    assert.equal(testCalls[1].api_key, 'sk-draft-7777');

    // 3) 保存后：非加密数据回显，加密数据恢复加密占位符号，并可继续直接测试
    byAction('save_config').click();
    await flushMicrotasks();
    assert.equal(saveCalls.length, 1);
    assert.equal(saveCalls[0].api_key, 'sk-draft-7777');
    assert.equal(byField('base_url').value, 'https://draft-ai.example.com/v1');
    assert.equal(byField('api_key').value, SECRET_MASK_SENTINEL);

    // 4) 手动清空 API Key 后点测试 -> 显式发送空 api_key:''（例如测试本地 Ollama 或检验空密钥）
    byField('api_key').value = '';
    byField('api_key').dispatchEvent({ type: 'input' });
    byAction('test_conn').click();
    await flushMicrotasks();
    assert.equal(testCalls.length, 3);
    assert.equal(testCalls[2].api_key, '');
  } finally {
    dom.restore();
  }
});

test('bridge_client: requestJson honors per-call overrides for connectivity test without mutating saved config', async () => {
  const seen = [];
  const client = createBridgeClient({
    getConfig: async () => ({
      bridgeUrl: 'http://127.0.0.1:8000',
      bridgeToken: 'saved-tok-123',
    }),
    fetchImpl: async (url, init) => {
      seen.push({ url, token: init.headers['X-Ext-Token'] });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, authenticated: Boolean(init.headers['X-Ext-Token']) }),
      };
    },
  });

  // 1) 未传 token override，仅改 URL -> 使用新 URL + 已保存 Token
  await client.requestJson('/api/ext/v1/health', {
    overrides: { bridgeUrl: 'https://nas.example.com:8443/' },
  });
  assert.deepEqual(seen[0], { url: 'https://nas.example.com:8443/api/ext/v1/health', token: 'saved-tok-123' });

  // 2) 传入当前新输入的 URL + Token -> 严格使用当前输入
  await client.requestJson('/api/ext/v1/health', {
    overrides: { bridgeUrl: 'https://nas.example.com:8443', bridgeToken: 'draft-tok-999' },
  });
  assert.deepEqual(seen[1], { url: 'https://nas.example.com:8443/api/ext/v1/health', token: 'draft-tok-999' });

  // 3) 显式传入空 Token override -> 不携带旧 Token 头
  await client.requestJson('/api/ext/v1/health', {
    overrides: { bridgeUrl: 'http://127.0.0.1:8000', bridgeToken: '' },
  });
  assert.deepEqual(seen[2], { url: 'http://127.0.0.1:8000/api/ext/v1/health', token: undefined });
});

test('bridge_client: subscribeSse supports POST JSON body and incremental SSE events', async () => {
  const seenReq = [];
  const encoder = new TextEncoder();
  const chunks = [
    encoder.encode('data: {"type":"status","label":"正在调用：searchKnowledgeBase"}\n\n'),
    encoder.encode('data: {"type":"delta","text":"BCT0212 "}\n\n'),
    encoder.encode('data: {"type":"done","answer":"BCT0212 国内专供"}\n\n'),
  ];
  let idx = 0;
  const client = createBridgeClient({
    getConfig: async () => ({ bridgeUrl: 'http://127.0.0.1:8000', bridgeToken: 'tok-sse' }),
    fetchImpl: async (url, init) => {
      seenReq.push({ url, method: init.method, headers: init.headers, body: init.body });
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: async () => (idx < chunks.length ? { done: false, value: chunks[idx++] } : { done: true, value: undefined }),
            releaseLock: () => {},
          }),
        },
      };
    },
  });
  const received = [];
  await client.subscribeSse('/api/ext/v1/dify/chat/stream', {
    method: 'POST',
    body: { query: 'BCT0212' },
    onEvent: (evt) => received.push(evt.data),
  });
  assert.equal(seenReq[0].method, 'POST');
  assert.equal(seenReq[0].headers['Content-Type'], 'application/json');
  assert.equal(seenReq[0].headers.Accept, 'text/event-stream');
  assert.deepEqual(JSON.parse(seenReq[0].body), { query: 'BCT0212' });
  assert.equal(received.length, 3);
  assert.equal(received[2].answer, 'BCT0212 国内专供');
});

test('dify_chat_panel: streams tokens and tool traces via onAskDifyStream', async () => {
  const dom = installDomShim();
  try {
    const store = { conversationId: '', messages: [], sending: false, error: '' };
    const chatEl = renderDifyChatPanel({
      chatStore: store,
      onAskDifyStream: async (payload, { onEvent }) => {
        assert.equal(payload.query, '查 BCT0212 规格');
        onEvent({ type: 'status', label: '正在调用：searchKnowledgeBase' });
        onEvent({ type: 'tool_trace', tool: 'searchKnowledgeBase' });
        onEvent({ type: 'delta', text: '尺寸 20×6.5×11cm' });
        onEvent({ type: 'done', conversation_id: 'conv-stream-1', answer: '尺寸 20×6.5×11cm，国内专供。' });
      },
    });
    const input = chatEl.findAll((n) => n.tagName === 'TEXTAREA' || n.tagName === 'INPUT')[0];
    input.value = '查 BCT0212 规格';
    const sendBtn = chatEl.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '发送')[0];
    sendBtn.click();
    await flushMicrotasks();
    assert.equal(store.conversationId, 'conv-stream-1');
    assert.equal(store.messages.length, 2);
    assert.equal(store.messages[1].content, '尺寸 20×6.5×11cm，国内专供。');
    assert.match(chatEl.textContent, /品牌知识库实时检索/);
  } finally {
    dom.restore();
  }
});

test('dify_panel: module 5 saves analytics_mode independently and module 1 exposes scoped OpenAPI & MCP copy buttons', async () => {
  const dom = installDomShim();
  const savedPayloads = [];
  let serverCfg = {
    base_url: 'https://dify.example.com',
    public_base_url: 'https://media.example.com',
    has_dataset_api_key: false,
    brand_dataset_map: {},
    global_dataset_id: '',
    has_chat_app_api_key: false,
    has_analytics_app_api_key: true,
    analytics_app_api_key_masked: 'app-...9999',
    analytics_mode: 'v2_fact_pack',
    auto_sync_enabled: true,
  };
  try {
    const root = renderDifyConfigSection({
      brands: [],
      loadConfig: async () => ({ ...serverCfg }),
      saveConfig: async (patch) => {
        savedPayloads.push(patch);
        serverCfg = { ...serverCfg, ...patch };
        return { ...serverCfg };
      },
      testConnection: async () => ({ ok: true }),
      syncProducts: async () => ({ synced: 0 }),
    });
    await flushMicrotasks();

    // 模块 1 同时暴露 MCP / OpenAPI 全量 / 仅经营 / 仅知识库 4 个快捷复制按钮
    assert.ok(findOne(root, 'data-dify-action', 'copy_mcp'));
    assert.ok(findOne(root, 'data-dify-action', 'copy_openapi'));
    assert.ok(findOne(root, 'data-dify-action', 'copy_openapi_analytics'));
    assert.ok(findOne(root, 'data-dify-action', 'copy_openapi_kb'));

    // 模块 5 切换 analytics_mode -> v3_agent 无需重填 Key 即可独立保存
    const modeSel = findOne(root, 'data-dify-input', 'analytics_mode');
    modeSel.value = 'v3_agent';
    modeSel.dispatchEvent({ type: 'change' });
    findOne(root, 'data-dify-save', 'analytics').click();
    await flushMicrotasks();

    assert.equal(savedPayloads.length, 1);
    assert.deepEqual(savedPayloads[0], { analytics_mode: 'v3_agent' });
    assert.match(findOne(root, 'data-dify-module', 'analytics').textContent, /v3 Agent/);
  } finally {
    dom.restore();
  }
});
