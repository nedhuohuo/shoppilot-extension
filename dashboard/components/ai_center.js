/**
 * ✨ AI 能力与规范中心（OpenAI 兼容 BYOK + 模型拉取/本地缓存/快捷切换 + 固定 Skill 规范库 + 三平台 Rulebook）
 *
 * 原则：
 * - 首批专注 OpenAI 兼容协议（支持自定义 Base URL / API Key 加密保存 / 模型列表拉取与 SQLite 缓存 / 文本与视觉模型下拉切换与手动输入切换 / 测试连通性）；
 * - 固定 Skill 规范卡片清晰展示不可绕过的允许白名单与禁止红线；
 * - 三平台整理规范模板支持查看基线红线与编辑自定义业务口径；
 * - 零 innerHTML。
 */

import { PLATFORM_URLS } from '../../shared/protocol.js';
import { appendChildren, clearNode, el, replaceChildrenStable } from '../../shared/dom_primitives.js';
import { renderDifyConfigSection } from './dify_panel.js';
import {
  createSecretDraft,
  getSecretDisplayValue,
  handleSecretFocus,
  handleSecretInput,
  isSecretDraftDirty,
  resolveSecretForSave,
  resolveSecretForTest,
  syncSecretDraftSaved,
} from '../../shared/secret_input.js';

const AI_CENTER_TABS = Object.freeze([
  { key: 'models', label: '模型接口 (BYOK)' },
  { key: 'skills', label: 'Skill 与平台规范' },
  { key: 'dify', label: 'Dify 与工具接入' },
]);

const DEFAULT_FIXED_SKILLS = [
  {
    skill_id: 'pack_organize',
    name: '三平台基础资料规范整理',
    description: '聚焦基础资料调整与平台对应：依据标题、型号、品牌、SKU 规格与描述文本补齐商品属性、建议目标类目路径、规范化 SKU 展示名；不整理正常图片。',
    allowed_ops: ['ADD (属性补齐/目标类目建议)', 'REPLACE (属性纠偏/SKU展示名规范化)', 'NEEDS_HUMAN (价格/库存/编码人工核对)'],
    forbidden_paths: ['商品标题', '原始素材文件', '真实价格', '真实库存', '真实商家编码', '平台 SKU ID'],
  },
  {
    skill_id: 'media_audit',
    name: '素材合规体检',
    description: '检查主图分辨率（≥800px）、牛皮癣文案、水印风险与角色隔离情况，输出人工确认卡片。',
    allowed_ops: ['EXCLUDE (标记待排除素材与原因)', 'NEEDS_HUMAN (指出缺口或主图<800px低分辨率图)'],
    forbidden_paths: ['自动删除原件', 'AI 扩图/放大图片', '跨角色搬运 SKU 图至详情图'],
  },
];

const BASELINE_REDLINES = {
  pdd: [
    '主图分辨率须 800~1200px 且 ≤3MB（默认沿用原始主图顺序，严禁放大 <800px 图片或 AI 扩图）；详情图不限制高度 ≥800px。',
    'SKU 图与详情图角色严格隔离，严禁把 SKU 图放入详情图区。',
    '严禁 AI 编造价格、库存、真实商家编码；发布终态仅允许保存草稿，严禁自动上架。',
  ],
  tb: [
    '素材须先上传至千牛图片/视频空间商品专属文件夹，严禁直传根目录。',
    '所有 SKU 均需具备规范商家编码，原件只增不改。',
    '发布终态仅允许「保存草稿 / 放入仓库」，严禁立即上架。',
  ],
  jd: [
    '主图/SKU/详情图须符合京东素材中心规范并上传至专属文件夹。',
    '所有新增或替换建议均须经人工确认卡片勾选后方才生效。',
    '发布终态仅允许「保存草稿 / 提交暂不上架」，严禁自动上架。',
  ],
};

export function normalizeModelList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    let id = '';
    let ownedBy = '';
    let isVision = false;
    if (typeof item === 'string') {
      id = item.trim();
    } else if (item && typeof item === 'object') {
      id = String(item.id || item.name || item.model || '').trim();
      ownedBy = String(item.owned_by || item.provider || '').trim();
      isVision = Boolean(item.is_vision_candidate);
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      owned_by: ownedBy,
      is_vision_candidate: isVision,
    });
  }
  return out;
}

export function filterModelEntries(models, keyword) {
  const list = Array.isArray(models) ? models : [];
  const q = String(keyword || '').trim().toLowerCase();
  if (!q) return list;
  return list.filter((m) => {
    const id = String(m?.id || '').toLowerCase();
    const owner = String(m?.owned_by || '').toLowerCase();
    return id.includes(q) || owner.includes(q);
  });
}

export function formatCacheTimestamp(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatModelOptionLabel(model) {
  if (!model) return '';
  return model.owned_by ? `${model.id} (${model.owned_by})` : model.id;
}

export function renderAiCenter({
  loadConfig,
  saveConfig,
  testConnection,
  loadCachedModels,
  fetchModels,
  loadSkills,
  saveRulebook,
  difySection = null,
  difyConfig = null,
  initialTab = 'models',
} = {}) {
  let config = {
    protocol: 'openai_compatible',
    base_url: 'https://api.openai.com/v1',
    api_key_masked: '',
    has_api_key: false,
    text_model: 'gpt-4o-mini',
    vision_model: '',
    timeout_seconds: 180,
  };
  const apiKeyDraft = createSecretDraft(false);
  let apiKeyVisible = false;
  let activeTab = AI_CENTER_TABS.some((t) => t.key === initialTab) ? initialTab : 'models';
  let cachedDifySection = difySection || null;
  let savedBaseUrl = '';
  let cachedModels = [];
  let modelsMeta = {
    base_url: '',
    fetched_at: null,
    from_cache: false,
    stale: false,
    latency_ms: 0,
  };
  let modelFilter = '';
  let inputMode = { text: 'select', vision: 'select' };
  let fetchingModels = false;
  let modelsError = null;
  let switchingField = null;

  let skills = DEFAULT_FIXED_SKILLS;
  let rulebooks = { pdd: '', tb: '', jd: '' };
  let activeRulePlatform = 'pdd';
  let testing = false;
  let savingCfg = false;
  let savingRule = false;
  let testResult = null;
  let notice = null;

  let textSelectRef = null;
  let visionSelectRef = null;
  let filterCountRef = null;

  const root = el('div', { className: 'ai-center-root' });

  function applyModelsResponse(res) {
    if (!res || typeof res !== 'object') {
      cachedModels = [];
      modelsMeta = { base_url: '', fetched_at: null, from_cache: false, stale: false, latency_ms: 0 };
      return;
    }
    cachedModels = normalizeModelList(res.models);
    modelsMeta = {
      base_url: String(res.base_url || config.base_url || '').trim(),
      fetched_at: res.fetched_at || null,
      from_cache: Boolean(res.from_cache),
      stale: Boolean(res.stale),
      latency_ms: Number(res.latency_ms) || 0,
    };
  }

  async function refreshCachedModelsForUrl(targetUrl) {
    if (!loadCachedModels) return;
    const cleanUrl = String(targetUrl || '').trim();
    if (!cleanUrl) {
      applyModelsResponse(null);
      return;
    }
    try {
      const res = await loadCachedModels({ base_url: cleanUrl });
      applyModelsResponse(res);
    } catch {
      // 缓存读取失败不阻塞页面渲染
    }
  }

  async function init() {
    try {
      const [cfgRes, skillsRes] = await Promise.all([
        loadConfig ? loadConfig().catch(() => null) : null,
        loadSkills ? loadSkills().catch(() => null) : null,
      ]);
      if (cfgRes) {
        savedBaseUrl = String(cfgRes.base_url || '').trim();
        config = {
          ...config,
          base_url: cfgRes.base_url || config.base_url,
          text_model: cfgRes.text_model || config.text_model,
          vision_model: cfgRes.vision_model || '',
          timeout_seconds: cfgRes.timeout_seconds ?? 180,
          has_api_key: Boolean(cfgRes.has_api_key || cfgRes.api_key_masked),
          api_key_masked: cfgRes.api_key_masked || '',
        };
        syncSecretDraftSaved(apiKeyDraft, config.has_api_key);
      }
      if (skillsRes) {
        const list = Array.isArray(skillsRes) ? skillsRes : skillsRes.skills || [];
        if (list.length > 0) skills = list;
        if (skillsRes.rulebooks && typeof skillsRes.rulebooks === 'object') {
          rulebooks = { ...rulebooks, ...skillsRes.rulebooks };
        }
      }
      await refreshCachedModelsForUrl(config.base_url);
    } finally {
      render();
    }
  }

  async function handleBaseUrlChange() {
    modelsError = null;
    modelFilter = '';
    await refreshCachedModelsForUrl(config.base_url);
    render();
  }

  async function handleFetchModels({ forceRefresh = false } = {}) {
    const cleanUrl = config.base_url.trim();
    if (!cleanUrl) {
      modelsError = '请先填写 Base URL 后再拉取模型列表';
      render();
      return;
    }
    fetchingModels = true;
    modelsError = null;
    notice = null;
    render();
    try {
      const payload = {
        base_url: cleanUrl,
        timeout_seconds: Number(config.timeout_seconds) || 180,
        force_refresh: Boolean(forceRefresh),
      };
      const keyForFetch = resolveSecretForTest(apiKeyDraft);
      if (keyForFetch.mode === 'input') {
        payload.api_key = keyForFetch.value;
      } else if (keyForFetch.mode === 'empty') {
        payload.api_key = '';
      }
      const res = await fetchModels?.(payload);
      applyModelsResponse(res);
      if (cachedModels.length > 0) {
        inputMode = { text: 'select', vision: 'select' };
        if (!config.text_model.trim()) {
          config.text_model = cachedModels[0].id;
        }
        const sourceText = modelsMeta.from_cache
          ? '命中本地缓存'
          : `已实时拉取${modelsMeta.latency_ms ? ` (${modelsMeta.latency_ms}ms)` : ''}并缓存到本地`;
        notice = {
          tone: 'ok',
          text: `${sourceText}：共 ${cachedModels.length} 个可用模型，可在下方直接下拉切换`,
        };
      } else {
        notice = {
          tone: 'warn',
          text: '接口返回成功但模型列表为空，您可以继续手动输入模型名称',
        };
      }
    } catch (err) {
      modelsError = `拉取模型列表失败：${err?.message || err}`;
    } finally {
      fetchingModels = false;
      render();
    }
  }

  async function handleModelSwitch(field, nextValue) {
    const val = String(nextValue || '').trim();
    if (field === 'text') {
      config.text_model = val;
    } else {
      config.vision_model = val;
    }
    testResult = null;

    // 若接口地址与密钥无未保存改动，下拉切换模型直接自动落盘，省去重复点保存
    const canInstantSave =
      typeof saveConfig === 'function' &&
      Boolean(savedBaseUrl) &&
      config.base_url.trim() === savedBaseUrl &&
      !isSecretDraftDirty(apiKeyDraft);

    if (!canInstantSave) {
      notice = {
        tone: 'warn',
        text: `已选择${field === 'text' ? '文本' : '视觉'}模型：${val || '（留空降级）'}，请点击「保存配置」持久化`,
      };
      render();
      return;
    }

    switchingField = field;
    notice = null;
    render();
    try {
      const patch = field === 'text' ? { text_model: val } : { vision_model: val };
      const saved = await saveConfig(patch);
      if (saved && typeof saved === 'object') {
        if (saved.text_model !== undefined) config.text_model = saved.text_model || '';
        if (saved.vision_model !== undefined) config.vision_model = saved.vision_model || '';
      }
      notice = {
        tone: 'ok',
        text:
          field === 'text'
            ? `已切换文本模型为 ${config.text_model || '（未设置）'}（已自动保存）`
            : config.vision_model
              ? `已切换视觉模型为 ${config.vision_model}（已自动保存）`
              : '已清空视觉模型，将自动降级为纯元数据+规则模式（已自动保存）',
      };
    } catch (err) {
      notice = { tone: 'err', text: `切换模型保存失败：${err?.message || err}` };
    } finally {
      switchingField = null;
      render();
    }
  }

  async function handleTestConn() {
    testing = true;
    testResult = null;
    render();
    try {
      const payload = {
        base_url: config.base_url.trim(),
        text_model: config.text_model.trim(),
        vision_model: config.vision_model.trim(),
        timeout_seconds: Number(config.timeout_seconds) || 180,
      };
      const keyForTest = resolveSecretForTest(apiKeyDraft);
      if (keyForTest.mode === 'input') {
        payload.api_key = keyForTest.value;
      } else if (keyForTest.mode === 'empty') {
        payload.api_key = '';
      }
      const res = await testConnection?.(payload);
      if (res && res.ok === false) {
        testResult = {
          ok: false,
          text: `连通失败：${res.error || '未知错误'}${res?.latency_ms ? ` (${res.latency_ms}ms)` : ''}`,
        };
      } else {
        testResult = {
          ok: true,
          text: `连通成功${res?.latency_ms ? ` (${res.latency_ms}ms)` : ''} · 模型：${res?.model || config.text_model}`,
        };
      }
    } catch (err) {
      testResult = {
        ok: false,
        text: `连通失败：${err?.message || err}`,
      };
    } finally {
      testing = false;
      render();
    }
  }

  async function handleSaveConfig() {
    savingCfg = true;
    notice = null;
    render();
    try {
      const payload = {
        protocol: 'openai_compatible',
        base_url: config.base_url.trim(),
        text_model: config.text_model.trim(),
        vision_model: config.vision_model.trim(),
        timeout_seconds: Number(config.timeout_seconds) || 180,
      };
      const nextKey = resolveSecretForSave(apiKeyDraft);
      if (nextKey) {
        payload.api_key = nextKey;
      }
      const saved = await saveConfig?.(payload);
      if (saved && typeof saved === 'object') {
        if (saved.base_url !== undefined) config.base_url = String(saved.base_url || '').trim() || config.base_url;
        if (saved.text_model !== undefined) config.text_model = String(saved.text_model || '').trim();
        if (saved.vision_model !== undefined) config.vision_model = String(saved.vision_model || '').trim();
        if (saved.timeout_seconds !== undefined && saved.timeout_seconds !== null) {
          config.timeout_seconds = Number(saved.timeout_seconds) || config.timeout_seconds;
        }
        if (saved.has_api_key !== undefined || saved.api_key_masked !== undefined) {
          config.has_api_key = Boolean(saved.has_api_key || saved.api_key_masked);
          config.api_key_masked = String(saved.api_key_masked || '');
        }
      }
      savedBaseUrl = String(config.base_url || '').trim();
      syncSecretDraftSaved(apiKeyDraft, config.has_api_key);
      apiKeyVisible = false;
      notice = { tone: 'ok', text: 'AI 配置已加密保存至本地后端 data/local-secrets/（不会进入 Git）' };
    } catch (err) {
      notice = { tone: 'err', text: `保存 AI 配置失败：${err?.message || err}` };
    } finally {
      savingCfg = false;
      render();
    }
  }

  async function handleSaveRulebook() {
    savingRule = true;
    notice = null;
    render();
    try {
      await saveRulebook?.(activeRulePlatform, {
        custom_rules: rulebooks[activeRulePlatform] || '',
      });
      notice = {
        tone: 'ok',
        text: `${PLATFORM_URLS[activeRulePlatform].label} 自定义整理规范已保存`,
      };
    } catch (err) {
      notice = { tone: 'err', text: `保存规范失败：${err?.message || err}` };
    } finally {
      savingRule = false;
      render();
    }
  }

  function populateModelSelect(selectEl, field) {
    if (!selectEl) return;
    clearNode(selectEl);

    const filtered = filterModelEntries(cachedModels, modelFilter);
    const currentVal = field === 'text' ? config.text_model.trim() : config.vision_model.trim();
    const hasCurrentInFiltered = currentVal ? filtered.some((m) => m.id === currentVal) : false;

    if (field === 'vision') {
      appendChildren(
        selectEl,
        el(
          'option',
          { value: '', selected: currentVal === '' },
          '留空（自动降级为纯元数据+规则模式）',
        ),
      );
    } else if (!currentVal) {
      appendChildren(
        selectEl,
        el('option', { value: '', selected: true }, '请选择文本规则整理模型...'),
      );
    }

    if (currentVal && !hasCurrentInFiltered) {
      const inFullCache = cachedModels.some((m) => m.id === currentVal);
      appendChildren(
        selectEl,
        el(
          'option',
          { value: currentVal, selected: true },
          inFullCache ? `${currentVal}（当前已选）` : `${currentVal}（当前自定义配置）`,
        ),
      );
    }

    if (field === 'vision') {
      const visionCandidates = filtered.filter((m) => m.is_vision_candidate);
      const otherModels = filtered.filter((m) => !m.is_vision_candidate);
      if (visionCandidates.length > 0) {
        appendChildren(
          selectEl,
          el(
            'optgroup',
            { label: `推荐视觉 / 多模态模型 (${visionCandidates.length})` },
            ...visionCandidates.map((m) =>
              el(
                'option',
                { value: m.id, selected: currentVal === m.id },
                formatModelOptionLabel(m),
              ),
            ),
          ),
        );
        if (otherModels.length > 0) {
          appendChildren(
            selectEl,
            el(
              'optgroup',
              { label: `其他模型 (${otherModels.length})` },
              ...otherModels.map((m) =>
                el(
                  'option',
                  { value: m.id, selected: currentVal === m.id },
                  formatModelOptionLabel(m),
                ),
              ),
            ),
          );
        }
      } else {
        appendChildren(
          selectEl,
          ...filtered.map((m) =>
            el(
              'option',
              { value: m.id, selected: currentVal === m.id },
              formatModelOptionLabel(m),
            ),
          ),
        );
      }
    } else {
      appendChildren(
        selectEl,
        ...filtered.map((m) =>
          el(
            'option',
            { value: m.id, selected: currentVal === m.id },
            formatModelOptionLabel(m),
          ),
        ),
      );
    }

    selectEl.value = currentVal;
  }

  function updateFilteredSelectsInPlace() {
    const filtered = filterModelEntries(cachedModels, modelFilter);
    if (filterCountRef) {
      filterCountRef.textContent = modelFilter.trim()
        ? `匹配 ${filtered.length} / ${cachedModels.length}`
        : `共 ${cachedModels.length} 个模型`;
    }
    if (textSelectRef) populateModelSelect(textSelectRef, 'text');
    if (visionSelectRef) populateModelSelect(visionSelectRef, 'vision');
  }

  function renderModelField({ field, labelText, placeholder }) {
    const hasCache = cachedModels.length > 0;
    const useSelect = hasCache && inputMode[field] === 'select';
    const currentValue = field === 'text' ? config.text_model : config.vision_model;
    const isSwitching = switchingField === field;

    let controlEl;
    if (useSelect) {
      controlEl = el('select', {
        className: 'dash-select dash-mono',
        dataset: { modelField: field },
        disabled: isSwitching,
        onChange: (e) => {
          void handleModelSwitch(field, e.target.value);
        },
      });
      populateModelSelect(controlEl, field);
      if (field === 'text') textSelectRef = controlEl;
      else visionSelectRef = controlEl;
    } else {
      if (field === 'text') textSelectRef = null;
      else visionSelectRef = null;
      controlEl = el('input', {
        type: 'text',
        className: 'dash-input dash-mono',
        dataset: { modelField: field },
        placeholder,
        value: currentValue,
        onInput: (e) => {
          if (field === 'text') config.text_model = e.target.value;
          else config.vision_model = e.target.value;
        },
      });
    }

    return el(
      'div',
      { className: 'dash-field' },
      el(
        'div',
        { className: 'ai-field-head' },
        el('span', { className: 'dash-field-label' }, labelText),
        hasCache
          ? el(
              'button',
              {
                type: 'button',
                className: 'ai-inline-link-btn',
                dataset: { toggleField: field },
                onClick: () => {
                  inputMode[field] = useSelect ? 'manual' : 'select';
                  render();
                },
              },
              useSelect ? '手动输入' : '从缓存选择',
            )
          : null,
      ),
      controlEl,
    );
  }

  function findSiblingDifySection() {
    const parent = root.parentNode;
    if (!parent || !Array.isArray(parent.childNodes)) {
      const children = parent?.children ? Array.from(parent.children) : [];
      return children.find((n) => n !== root && n?.getAttribute?.('data-dify-config-section') === '1') || null;
    }
    return parent.childNodes.find((n) => n !== root && n?.getAttribute?.('data-dify-config-section') === '1') || null;
  }

  function syncSiblingDifyVisibility() {
    if (cachedDifySection || difyConfig) return;
    const sibling = findSiblingDifySection();
    if (!sibling || !sibling.style) return;
    sibling.style.display = activeTab === 'dify' ? '' : 'none';
    sibling.style.marginTop = '0';
  }

  function resolveEmbeddedDifySection() {
    if (!cachedDifySection && difyConfig && typeof difyConfig === 'object') {
      cachedDifySection = renderDifyConfigSection(difyConfig);
      if (cachedDifySection?.style) cachedDifySection.style.marginTop = '0';
    }
    return cachedDifySection;
  }

  function renderModelsSection({ hasCache, showFilter }) {
    const isSavedSentinel = !apiKeyDraft.touched && apiKeyDraft.hasSaved;
    const effectiveReveal = Boolean(apiKeyVisible && !isSavedSentinel && String(apiKeyDraft.value || '').length > 0);
    const apiKeyInput = el('input', {
      type: effectiveReveal ? 'text' : 'password',
      className: 'dash-input dash-mono',
      dataset: { field: 'api_key' },
      autocomplete: 'new-password',
      placeholder: config.has_api_key
        ? '已清空（测试将按空密钥试连；直接保存保留原密钥）'
        : 'sk-...',
      value: getSecretDisplayValue(apiKeyDraft),
      onFocus: (e) => {
        handleSecretFocus(apiKeyDraft, e.target);
      },
      onInput: (e) => {
        handleSecretInput(apiKeyDraft, e.target.value, e.target);
        if (!apiKeyDraft.value) {
          apiKeyVisible = false;
          apiKeyInput.type = 'password';
          apiKeyInput.setAttribute('type', 'password');
          apiKeyToggleBtn.textContent = '显示';
          apiKeyToggleBtn.setAttribute('aria-pressed', 'false');
        }
      },
    });
    const apiKeyToggleBtn = el(
      'button',
      {
        type: 'button',
        className: 'sp-pwd-toggle',
        'aria-pressed': effectiveReveal ? 'true' : 'false',
        'aria-label': effectiveReveal ? '隐藏 API Key' : '显示 API Key',
        title: isSavedSentinel ? '已加密保存的密钥不支持明文回显，输入新密钥后可切换显示' : '切换密钥显示/隐藏',
        onClick: (e) => {
          e.preventDefault?.();
          e.stopPropagation?.();
          if (!apiKeyDraft.touched && apiKeyDraft.hasSaved) {
            apiKeyVisible = false;
            notice = {
              tone: 'warn',
              text: '已加密保存的 API Key 不支持明文回显，如需更换请直接输入新密钥后再切换显隐。',
            };
            render();
            return;
          }
          if (!String(apiKeyDraft.value || '')) {
            apiKeyVisible = false;
            return;
          }
          apiKeyVisible = !apiKeyVisible;
          apiKeyInput.type = apiKeyVisible ? 'text' : 'password';
          apiKeyInput.setAttribute('type', apiKeyVisible ? 'text' : 'password');
          apiKeyToggleBtn.textContent = apiKeyVisible ? '隐藏' : '显示';
          apiKeyToggleBtn.setAttribute('aria-pressed', apiKeyVisible ? 'true' : 'false');
          apiKeyToggleBtn.setAttribute('aria-label', apiKeyVisible ? '隐藏 API Key' : '显示 API Key');
        },
      },
      effectiveReveal ? '隐藏' : '显示',
    );

    return el(
      'section',
      { className: 'dash-card' },
      el(
        'div',
        { className: 'dash-card-head-row' },
        el('h2', { className: 'dash-card-heading' }, '自定义模型接口（OpenAI 兼容协议 · BYOK）'),
        el('span', { className: 'dash-tag tag-ok' }, 'Fernet 本地加密存储'),
      ),
      el(
        'div',
        { className: 'dash-muted' },
        '支持任意 OpenAI 兼容服务（OpenAI / DeepSeek / 通义千问 / 硅基流动 / 本地 Ollama 等）。API Key 仅由本地 Python 后端加密落盘，绝不写进仓库或网页脚本。',
      ),
      el(
        'div',
        { className: 'dash-form-grid' },
        el(
          'label',
          { className: 'dash-field dash-field-full' },
          el('span', { className: 'dash-field-label' }, 'Base URL'),
          el('input', {
            type: 'url',
            className: 'dash-input dash-mono',
            dataset: { field: 'base_url' },
            placeholder: 'https://api.openai.com/v1',
            value: config.base_url,
            onInput: (e) => {
              config.base_url = e.target.value;
            },
            onChange: () => {
              void handleBaseUrlChange();
            },
          }),
        ),
        el(
          'label',
          { className: 'dash-field dash-field-full' },
          el(
            'span',
            { className: 'dash-field-label' },
            `API Key${config.has_api_key ? `（已加密保存：${config.api_key_masked || 'sk-***'}，未改动时显示加密符号并可直接测试）` : ''}`,
          ),
          el('div', { className: 'sp-pwd-wrap' }, apiKeyInput, apiKeyToggleBtn),
        ),
        // 模型列表拉取与本地缓存状态条
        el(
          'div',
          { className: 'dash-field dash-field-full ai-model-bar' },
          el(
            'div',
            { className: 'ai-model-bar-top' },
            el(
              'div',
              { className: 'ai-model-bar-meta' },
              hasCache
                ? el(
                    'span',
                    { className: `dash-tag ${modelsMeta.stale ? 'tag-warn' : 'tag-ok'}` },
                    `已缓存 ${cachedModels.length} 个模型`,
                  )
                : el('span', { className: 'dash-tag tag-neutral' }, '未拉取模型列表'),
              el(
                'span',
                { className: 'dash-muted' },
                fetchingModels
                  ? '正在请求 /models 拉取可用模型...'
                  : hasCache
                    ? `${modelsMeta.from_cache ? '本地缓存命中' : '已实时同步'}${modelsMeta.fetched_at ? ` · 更新于 ${formatCacheTimestamp(modelsMeta.fetched_at)}` : ''}${modelsMeta.stale ? '（建议刷新）' : ''}`
                    : '点击右侧按钮从接口拉取并缓存模型列表，或直接在下方手动输入模型名',
              ),
            ),
            el(
              'div',
              { className: 'ai-model-bar-actions' },
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm dash-btn-ai',
                  dataset: { action: 'fetch_models' },
                  disabled: fetchingModels,
                  onClick: () => void handleFetchModels({ forceRefresh: hasCache }),
                },
                fetchingModels
                  ? '正在拉取模型...'
                  : hasCache
                    ? '刷新模型缓存'
                    : '拉取可用模型',
              ),
            ),
          ),
          showFilter
            ? el(
                'div',
                { className: 'ai-model-filter-row' },
                el('input', {
                  type: 'search',
                  className: 'dash-input dash-mono ai-model-filter-input',
                  dataset: { field: 'model_filter' },
                  placeholder: '关键词筛选已缓存模型（例如 gpt / deepseek / qwen / vl）',
                  value: modelFilter,
                  onInput: (e) => {
                    modelFilter = e.target.value;
                    updateFilteredSelectsInPlace();
                  },
                }),
                filterCountRef,
              )
            : null,
          modelsError
            ? el('div', { className: 'dash-notice err ai-model-error' }, modelsError)
            : null,
        ),
        renderModelField({
          field: 'text',
          labelText: '文本规则整理模型 (text_model)',
          placeholder: 'gpt-4o-mini / deepseek-chat / qwen-plus',
        }),
        renderModelField({
          field: 'vision',
          labelText: '视觉审图模型 (vision_model，可选)',
          placeholder: '留空自动降级为纯元数据+规则模式',
        }),
        el(
          'label',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, '单次请求超时（秒，推理模型建议 120~300）'),
          el('input', {
            type: 'number',
            min: '10',
            max: '600',
            step: '10',
            className: 'dash-input dash-mono',
            dataset: { field: 'timeout_seconds' },
            value: String(config.timeout_seconds ?? 180),
            onInput: (e) => {
              config.timeout_seconds = Number(e.target.value) || 180;
            },
          }),
        ),
      ),
      testResult
        ? el('div', { className: `dash-notice ${testResult.ok ? 'ok' : 'err'}` }, testResult.text)
        : null,
      el(
        'div',
        { className: 'dash-form-actions' },
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn',
            dataset: { action: 'test_conn' },
            disabled: testing,
            onClick: () => void handleTestConn(),
          },
          testing ? '正在探测连通性...' : '测试连通性',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-primary',
            dataset: { action: 'save_config' },
            disabled: savingCfg,
            onClick: () => void handleSaveConfig(),
          },
          savingCfg ? '正在加密保存...' : '保存配置',
        ),
      ),
    );
  }

  function renderSkillsAndRulebookSections() {
    return [
      // 固定 Skill 规范库（锁定边界）
      el(
        'section',
        { className: 'dash-card' },
        el(
          'div',
          { className: 'dash-card-head-row' },
          el('h2', { className: 'dash-card-heading' }, '固定 Skill 规范库（边界已代码级锁定）'),
          el('span', { className: 'dash-tag' }, '确定性硬校验 + 卡片确认'),
        ),
        el(
          'div',
          { className: 'skill-grid' },
          ...skills.map((skill) =>
            el(
              'article',
              { className: 'skill-card' },
              el(
                'div',
                { className: 'skill-head' },
                el('strong', null, skill.name || skill.skill_id),
                el('span', { className: 'dash-mono dash-muted' }, skill.skill_id),
              ),
              el('div', { className: 'dash-muted' }, skill.description || ''),
              el(
                'div',
                { className: 'skill-bounds' },
                el('div', { className: 'skill-bound-label' }, '允许操作白名单：'),
                el(
                  'div',
                  { className: 'skill-pills' },
                  ...(skill.allowed_ops || []).map((op) =>
                    el('span', { className: 'dash-tag tag-ok' }, String(op)),
                  ),
                ),
              ),
              el(
                'div',
                { className: 'skill-bounds' },
                el('div', { className: 'skill-bound-label' }, '禁止越权红线（硬拦截）：'),
                el(
                  'div',
                  { className: 'skill-pills' },
                  ...(skill.forbidden_paths || []).map((p) =>
                    el('span', { className: 'dash-tag tag-danger' }, `⛔ ${p}`),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),

      // 三平台整理规范模板（Rulebook）
      el(
        'section',
        { className: 'dash-card' },
        el('h2', { className: 'dash-card-heading' }, '三平台资料包整理规范模板（Rulebook）'),
        el(
          'div',
          { className: 'dam-role-tabs' },
          ...(['pdd', 'tb', 'jd']).map((plat) =>
            el(
              'button',
              {
                type: 'button',
                className: `dash-pill-btn ${activeRulePlatform === plat ? 'is-active' : ''}`,
                onClick: () => {
                  activeRulePlatform = plat;
                  render();
                },
              },
              PLATFORM_URLS[plat].label,
            ),
          ),
        ),
        el(
          'div',
          { className: 'rulebook-baseline' },
          el('div', { className: 'dash-field-label' }, '不可覆盖的系统硬规范基线（只读）：'),
          el(
            'ul',
            { className: 'rulebook-list' },
            ...(BASELINE_REDLINES[activeRulePlatform] || []).map((line) => el('li', null, line)),
          ),
        ),
        el(
          'label',
          { className: 'dash-field dash-field-full' },
          el('span', { className: 'dash-field-label' }, `${PLATFORM_URLS[activeRulePlatform].label} 自定义业务补充口径`),
          el('textarea', {
            className: 'dash-textarea',
            rows: 5,
            placeholder: '例如：标题优先保留品牌+型号+核心材质；首图优先选白底正面图，排除带“限时抢购/包邮”牛皮癣角标的图片...',
            value: rulebooks[activeRulePlatform] || '',
            onInput: (e) => {
              rulebooks[activeRulePlatform] = e.target.value;
            },
          }),
        ),
        el(
          'div',
          { className: 'dash-form-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-primary',
              disabled: savingRule,
              onClick: () => void handleSaveRulebook(),
            },
            savingRule ? '保存中...' : `保存 ${PLATFORM_URLS[activeRulePlatform].label} 规范`,
          ),
        ),
      ),
    ];
  }

  function render() {
    textSelectRef = null;
    visionSelectRef = null;
    filterCountRef = null;

    const hasCache = cachedModels.length > 0;
    const showFilter = hasCache && (inputMode.text === 'select' || inputMode.vision === 'select');
    const filteredCount = filterModelEntries(cachedModels, modelFilter).length;

    if (showFilter) {
      filterCountRef = el(
        'span',
        { className: 'dash-muted dash-mono ai-model-filter-count' },
        modelFilter.trim()
          ? `匹配 ${filteredCount} / ${cachedModels.length}`
          : `共 ${cachedModels.length} 个模型`,
      );
    }

    const segTabs = el(
      'div',
      { className: 'dash-seg-tabs', role: 'tablist', 'aria-label': 'AI 能力与规范分区' },
      ...AI_CENTER_TABS.map((t) => {
        const active = activeTab === t.key;
        return el(
          'button',
          {
            type: 'button',
            role: 'tab',
            'aria-selected': active ? 'true' : 'false',
            className: `dash-seg-tab${active ? ' is-active' : ''}`,
            dataset: { aiTab: t.key },
            onClick: () => {
              activeTab = t.key;
              render();
            },
          },
          t.label,
        );
      }),
    );

    const embeddedDify = activeTab === 'dify' ? resolveEmbeddedDifySection() : null;
    const hasSiblingDify = Boolean(findSiblingDifySection());

    replaceChildrenStable(
      root,
      segTabs,
      notice ? el('div', { className: `dash-notice ${notice.tone}` }, notice.text) : null,
      activeTab === 'models' ? renderModelsSection({ hasCache, showFilter }) : null,
      activeTab === 'skills' ? renderSkillsAndRulebookSections() : null,
      activeTab === 'dify'
        ? embeddedDify ||
            (hasSiblingDify
              ? null
              : el(
                  'section',
                  { className: 'dash-card' },
                  el('div', { className: 'dash-muted' }, 'Dify 知识库与工具接入面板已就绪。'),
                ))
        : null,
    );
    syncSiblingDifyVisibility();
  }

  void init();
  if (typeof queueMicrotask === 'function') {
    queueMicrotask(syncSiblingDifyVisibility);
  } else {
    void Promise.resolve().then(syncSiblingDifyVisibility);
  }
  return root;
}
