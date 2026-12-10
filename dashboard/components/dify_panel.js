/**
 * 按品牌分库 Dify 知识库同步配置面板 & Dify 统一问答组件（零 innerHTML）。
 *
 * 按功能拆分为 4 个独立模块，各自独立保存、独立测试，联通哪一部分即可启用对应功能：
 * 1. 对外媒体直链域名（独立生效：公开分享外链与 Dify Tool OpenAPI 地址，无需任何 Dify Key）；
 * 2. Dify 知识库连接（Dataset API：联通后可拉取知识库列表并解锁单品文档同步）；
 * 3. 品牌 ↔ Dify 知识库映射与自动同步（按品牌分库增量同步单品资源文档，无需聊天应用 Key）；
 * 4. Dify 统一问答应用（Chat App API：独立可选，联通后启用工作台 Dify 对话问答）。
 */

import { appendChildren, clearNode, el, isImeComposing, replaceChildrenStable } from '../../shared/dom_primitives.js';
import { svgIcon } from '../../shared/icons.js';
import { formatDifyToolName, formatStreamStatusEvent } from '../../shared/dify_tool_labels.js';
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

const DEFAULT_DIFY_BASE_URL = '';

function normalizeMatchToken(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-—·()（）【】[\]]+/g, '');
}

function normalizeUrlCompare(raw) {
  return String(raw || '').trim().replace(/\/+$/, '');
}

function isNonLoopbackHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!/^https?:\/\//i.test(s)) return false;
  try {
    const host = new URL(s).hostname.toLowerCase();
    return host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]';
  } catch {
    return false;
  }
}

function normalizeBrandMap(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const bk = String(k || '').trim();
    const dv = String(v || '').trim();
    if (bk && dv) out[bk] = dv;
  }
  return out;
}

function sameStringMap(a, b) {
  const na = normalizeBrandMap(a);
  const nb = normalizeBrandMap(b);
  const ka = Object.keys(na);
  const kb = Object.keys(nb);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => na[k] === nb[k]);
}

function confirmClearSecret(message) {
  const confirmFn =
    typeof window !== 'undefined' && typeof window.confirm === 'function'
      ? window.confirm.bind(window)
      : typeof globalThis !== 'undefined' && typeof globalThis.confirm === 'function'
        ? globalThis.confirm.bind(globalThis)
        : null;
  if (confirmFn) {
    return Boolean(confirmFn(message));
  }
  return true;
}

function formatDifyError(actionLabel, err) {
  const raw = String(err?.message || err || '未知错误');
  if (raw.includes('invalid_ext_token')) {
    return `${actionLabel}失败：配对 Token 校验失败（invalid_ext_token），请先前往左侧「系统与连接设置」核对并保存 X-Ext-Token。`;
  }
  return `${actionLabel}失败：${raw}`;
}

function findMatchingDatasetForBrand(brand, datasets) {
  const candidates = [
    brand?.name,
    brand?.publish_name,
    ...(Array.isArray(brand?.aliases) ? brand.aliases : []),
  ]
    .map(normalizeMatchToken)
    .filter(Boolean);
  if (candidates.length === 0 || !Array.isArray(datasets) || datasets.length === 0) {
    return null;
  }
  // 1) 精确匹配（去除空格与常见标点）
  for (const ds of datasets) {
    const dsNorm = normalizeMatchToken(ds?.name);
    if (!dsNorm) continue;
    if (candidates.includes(dsNorm)) return ds;
  }
  // 2) 包含匹配（例如知识库名「示例品牌知识库」「示例品牌库B」包含品牌名）
  for (const ds of datasets) {
    const dsNorm = normalizeMatchToken(ds?.name);
    if (!dsNorm) continue;
    if (candidates.some((tok) => tok.length >= 2 && (dsNorm.includes(tok) || tok.includes(dsNorm)))) {
      return ds;
    }
  }
  return null;
}

/**
 * 挂载在「✨ AI 能力与规范中心」底部的按功能分块 Dify 配置卡片。
 */
export function renderDifyConfigSection({
  brands = [],
  loadConfig,
  saveConfig,
  testConnection,
  syncProducts,
  syncBrands = null,
  bridgeBaseUrl = 'http://127.0.0.1:8000',
} = {}) {
  const wrap = el('section', {
    className: 'dash-card',
    'data-dify-config-section': '1',
    style: { marginTop: '16px' },
  });

  const activeBrands = (Array.isArray(brands) ? brands : []).filter((b) => b && b.status !== 'archived');

  let savedCfg = {
    base_url: DEFAULT_DIFY_BASE_URL,
    public_base_url: '',
    has_dataset_api_key: false,
    dataset_api_key_masked: '',
    brand_dataset_map: {},
    global_dataset_id: '',
    has_chat_app_api_key: false,
    chat_app_api_key_masked: '',
    has_analytics_app_api_key: false,
    analytics_app_api_key_masked: '',
    analytics_mode: 'v2_fact_pack',
    auto_sync_enabled: true,
    timeout_seconds: 90,
  };

  // 各功能模块独立草稿：保存任意一个模块绝不覆盖其他模块尚未保存的输入
  let mediaDraft = {
    public_base_url: '',
  };
  let datasetDraft = {
    base_url: DEFAULT_DIFY_BASE_URL,
  };
  const datasetKeyDraft = createSecretDraft(false);
  let brandsDraft = {
    brand_dataset_map: {},
    global_dataset_id: '',
    auto_sync_enabled: true,
  };
  let chatDraft = {
    editBaseUrlOpen: false,
    base_url: DEFAULT_DIFY_BASE_URL,
  };
  const chatKeyDraft = createSecretDraft(false);
  const analyticsKeyDraft = createSecretDraft(false);
  let analyticsDraft = {
    analytics_mode: 'v2_fact_pack',
  };

  let datasets = [];
  let testState = {
    datasetOk: null,
    chatOk: null,
    analyticsOk: null,
  };
  let notices = {
    global: null,
    media: null,
    dataset: null,
    brands: null,
    chat: null,
    analytics: null,
  };
  let busyScope = '';
  const revealedSecrets = {
    dataset: false,
    chat: false,
    analytics: false,
  };

  // 轻量 DOM 引用，仅用于输入时无闪烁刷新脏状态提示与 OpenAPI 预览，绝不重建 DOM
  let moduleUiRefs = {};

  function applyLoadedConfig(loaded) {
    if (!loaded || typeof loaded !== 'object') return;
    savedCfg = {
      ...savedCfg,
      ...loaded,
      base_url: String(loaded.base_url || DEFAULT_DIFY_BASE_URL).trim() || DEFAULT_DIFY_BASE_URL,
      public_base_url: String(loaded.public_base_url || '').trim(),
      brand_dataset_map: normalizeBrandMap(loaded.brand_dataset_map),
      global_dataset_id: String(loaded.global_dataset_id || '').trim(),
      analytics_mode: loaded.analytics_mode === 'v3_agent' ? 'v3_agent' : 'v2_fact_pack',
      auto_sync_enabled: loaded.auto_sync_enabled !== undefined ? Boolean(loaded.auto_sync_enabled) : true,
    };
    mediaDraft = { public_base_url: savedCfg.public_base_url };
    datasetDraft = { base_url: savedCfg.base_url };
    syncSecretDraftSaved(datasetKeyDraft, Boolean(savedCfg.has_dataset_api_key));
    brandsDraft = {
      brand_dataset_map: { ...savedCfg.brand_dataset_map },
      global_dataset_id: savedCfg.global_dataset_id,
      auto_sync_enabled: savedCfg.auto_sync_enabled,
    };
    chatDraft = {
      editBaseUrlOpen: false,
      base_url: savedCfg.base_url,
    };
    syncSecretDraftSaved(chatKeyDraft, Boolean(savedCfg.has_chat_app_api_key));
    syncSecretDraftSaved(analyticsKeyDraft, Boolean(savedCfg.has_analytics_app_api_key));
    analyticsDraft = {
      analytics_mode: savedCfg.analytics_mode,
    };
  }

  function mergeSavedSnapshot(saved, updatedScope) {
    if (!saved || typeof saved !== 'object') return;
    const prevSavedBaseUrl = savedCfg.base_url;
    const datasetBaseWasClean = normalizeUrlCompare(datasetDraft.base_url) === normalizeUrlCompare(prevSavedBaseUrl);
    const chatBaseWasClean = normalizeUrlCompare(chatDraft.base_url) === normalizeUrlCompare(prevSavedBaseUrl);

    savedCfg = {
      ...savedCfg,
      ...saved,
      base_url: String(saved.base_url || savedCfg.base_url || DEFAULT_DIFY_BASE_URL).trim() || DEFAULT_DIFY_BASE_URL,
      public_base_url:
        saved.public_base_url !== undefined ? String(saved.public_base_url || '').trim() : savedCfg.public_base_url,
      brand_dataset_map:
        saved.brand_dataset_map !== undefined
          ? normalizeBrandMap(saved.brand_dataset_map)
          : savedCfg.brand_dataset_map,
      global_dataset_id:
        saved.global_dataset_id !== undefined
          ? String(saved.global_dataset_id || '').trim()
          : savedCfg.global_dataset_id,
      auto_sync_enabled:
        saved.auto_sync_enabled !== undefined ? Boolean(saved.auto_sync_enabled) : savedCfg.auto_sync_enabled,
      analytics_mode:
        saved.analytics_mode !== undefined
          ? (saved.analytics_mode === 'v3_agent' ? 'v3_agent' : 'v2_fact_pack')
          : savedCfg.analytics_mode,
    };

    if (updatedScope === 'media') {
      mediaDraft.public_base_url = savedCfg.public_base_url;
    } else if (updatedScope === 'dataset') {
      datasetDraft.base_url = savedCfg.base_url;
      syncSecretDraftSaved(datasetKeyDraft, Boolean(savedCfg.has_dataset_api_key));
      revealedSecrets.dataset = false;
      if (chatBaseWasClean) {
        chatDraft.base_url = savedCfg.base_url;
      }
    } else if (updatedScope === 'brands') {
      brandsDraft.brand_dataset_map = { ...savedCfg.brand_dataset_map };
      brandsDraft.global_dataset_id = savedCfg.global_dataset_id;
      brandsDraft.auto_sync_enabled = savedCfg.auto_sync_enabled;
    } else if (updatedScope === 'chat') {
      syncSecretDraftSaved(chatKeyDraft, Boolean(savedCfg.has_chat_app_api_key));
      revealedSecrets.chat = false;
      chatDraft.base_url = savedCfg.base_url;
      chatDraft.editBaseUrlOpen = false;
      if (datasetBaseWasClean) {
        datasetDraft.base_url = savedCfg.base_url;
      }
    } else if (updatedScope === 'analytics') {
      syncSecretDraftSaved(analyticsKeyDraft, Boolean(savedCfg.has_analytics_app_api_key));
      revealedSecrets.analytics = false;
      analyticsDraft.analytics_mode = savedCfg.analytics_mode;
    }
  }

  function isMediaDirty() {
    return normalizeUrlCompare(mediaDraft.public_base_url) !== normalizeUrlCompare(savedCfg.public_base_url);
  }

  function isDatasetDirty() {
    return (
      normalizeUrlCompare(datasetDraft.base_url || DEFAULT_DIFY_BASE_URL) !==
        normalizeUrlCompare(savedCfg.base_url || DEFAULT_DIFY_BASE_URL) ||
      isSecretDraftDirty(datasetKeyDraft)
    );
  }

  function isBrandsDirty() {
    return (
      !sameStringMap(brandsDraft.brand_dataset_map, savedCfg.brand_dataset_map) ||
      String(brandsDraft.global_dataset_id || '').trim() !== String(savedCfg.global_dataset_id || '').trim() ||
      Boolean(brandsDraft.auto_sync_enabled) !== Boolean(savedCfg.auto_sync_enabled)
    );
  }

  function isChatDirty() {
    return (
      isSecretDraftDirty(chatKeyDraft) ||
      (chatDraft.editBaseUrlOpen &&
        normalizeUrlCompare(chatDraft.base_url || DEFAULT_DIFY_BASE_URL) !==
          normalizeUrlCompare(savedCfg.base_url || DEFAULT_DIFY_BASE_URL))
    );
  }

  function isAnalyticsDirty() {
    return (
      isSecretDraftDirty(analyticsKeyDraft) ||
      String(analyticsDraft.analytics_mode || 'v2_fact_pack') !== String(savedCfg.analytics_mode || 'v2_fact_pack')
    );
  }

  function getModuleDirty(modKey) {
    if (modKey === 'media') return isMediaDirty();
    if (modKey === 'dataset') return isDatasetDirty();
    if (modKey === 'brands') return isBrandsDirty();
    if (modKey === 'chat') return isChatDirty();
    if (modKey === 'analytics') return isAnalyticsDirty();
    return false;
  }

  function computeOpenApiUrl(rawPublicUrl, scope = '') {
    const base = normalizeUrlCompare(rawPublicUrl || savedCfg.public_base_url || bridgeBaseUrl || 'http://127.0.0.1:8000');
    return scope ? `${base}/api/ext/v1/dify/openapi.json?scope=${encodeURIComponent(scope)}` : `${base}/api/ext/v1/dify/openapi.json`;
  }

  function computeMcpUrl(rawPublicUrl) {
    const base = normalizeUrlCompare(rawPublicUrl || savedCfg.public_base_url || bridgeBaseUrl || 'http://127.0.0.1:8000');
    return `${base}/api/ext/v1/dify/mcp`;
  }

  function syncModuleDirtyUi(modKey) {
    const refs = moduleUiRefs[modKey];
    if (!refs) return;
    const dirty = getModuleDirty(modKey);
    if (refs.saveBtn) {
      refs.saveBtn.className = dirty
        ? 'dash-btn dash-btn-sm dash-btn-save-dirty'
        : 'dash-btn dash-btn-sm';
    }
    if (refs.dirtyHint) {
      refs.dirtyHint.textContent = dirty ? '有未保存修改' : '';
      refs.dirtyHint.style.display = dirty ? '' : 'none';
    }
    if (modKey === 'media' && refs.openApiPreview) {
      refs.openApiPreview.textContent = computeOpenApiUrl(mediaDraft.public_base_url);
    }
    if (modKey === 'media' && refs.mcpPreview) {
      refs.mcpPreview.textContent = computeMcpUrl(mediaDraft.public_base_url);
    }
    if (modKey === 'dataset' && !chatDraft.editBaseUrlOpen && moduleUiRefs.chat?.sharedUrlSpan) {
      moduleUiRefs.chat.sharedUrlSpan.textContent = `当前共用 Dify 访问地址：${resolveChatBaseUrl() || '（未填写）'}`;
    }
  }

  function setBrandDataset(brandId, datasetId) {
    const map = { ...brandsDraft.brand_dataset_map };
    const clean = String(datasetId || '').trim();
    if (clean) map[brandId] = clean;
    else delete map[brandId];
    brandsDraft.brand_dataset_map = map;
  }

  async function init() {
    try {
      const loaded = await loadConfig?.();
      applyLoadedConfig(loaded);
      notices.global = null;
    } catch (err) {
      notices.global = { tone: 'err', text: formatDifyError('读取 Dify 配置', err) };
    }
    draw();
  }

  // ---- 模块 1：对外媒体直链域名 ----

  async function handleSaveMedia() {
    busyScope = 'media:save';
    notices.media = null;
    draw();
    try {
      const saved = await saveConfig({
        public_base_url: String(mediaDraft.public_base_url || '').trim(),
      });
      mergeSavedSnapshot(saved, 'media');
      const scheduled = Number(saved?.resync_scheduled_count || 0);
      const needed = Number(saved?.resync_needed_count || 0);
      let syncHint = '商品与品牌资料库分享短链已即时生效。';
      if (scheduled > 0) {
        syncHint = `已自动触发后台更新 ${scheduled} 款已同步 Dify 产品档案的外链域名（刷新后即可点击下载/播放）。`;
      } else if (needed > 0) {
        syncHint = `检测到已有 ${needed} 款产品曾同步到 Dify，请前往下方模块 3 点击「同步已绑定产品到 Dify」刷新为完整外链。`;
      }
      notices.media = savedCfg.public_base_url
        ? {
            tone: 'ok',
            text: `对外媒体直链域名已保存（${savedCfg.public_base_url}）。${syncHint}`,
          }
        : {
            tone: 'warn',
            text: '已清空对外媒体直链域名，当前分享链接回退为相对路径（/s/...）；重新填写并保存外链域名后方可同步至 Dify 知识库。',
          };
    } catch (err) {
      notices.media = { tone: 'err', text: formatDifyError('保存外链域名', err) };
    } finally {
      busyScope = '';
      draw();
    }
  }

  async function handleCopyToolUrl(kind = 'openapi_all') {
    let targetUrl = computeOpenApiUrl(mediaDraft.public_base_url);
    let label = 'OpenAPI 全量工具地址（12 个只读工具）';
    if (kind === 'mcp') {
      targetUrl = computeMcpUrl(mediaDraft.public_base_url);
      label = 'MCP Streamable HTTP 地址（Dify 1.20+ 推荐，Header 填 X-Ext-Token）';
    } else if (kind === 'openapi_analytics') {
      targetUrl = computeOpenApiUrl(mediaDraft.public_base_url, 'analytics');
      label = 'OpenAPI 经营分析与测算工具地址（9 个工具）';
    } else if (kind === 'openapi_kb') {
      targetUrl = computeOpenApiUrl(mediaDraft.public_base_url, 'kb');
      label = 'OpenAPI 商品与知识库工具地址（3 个工具）';
    }
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(targetUrl);
        notices.media = { tone: 'ok', text: `已复制 ${label}：${targetUrl}` };
      } else {
        notices.media = { tone: 'warn', text: `当前环境不支持自动剪贴板，请手动复制：${targetUrl}` };
      }
    } catch (err) {
      notices.media = { tone: 'err', text: `复制失败：${err?.message || err}` };
    }
    draw();
  }

  // ---- 模块 2：Dify 知识库连接（Dataset API） ----

  async function handleTestDataset() {
    const baseUrl = String(datasetDraft.base_url || '').trim();
    if (!baseUrl) {
      notices.dataset = { tone: 'warn', text: '请先输入 Dify 访问地址 (Base URL) 再测试连通。' };
      draw();
      return;
    }
    const keyForTest = resolveSecretForTest(datasetKeyDraft);
    if (keyForTest.mode === 'empty') {
      notices.dataset = { tone: 'warn', text: '当前未输入 Dify 知识库 API Key（Dataset Key），请输入后再测试连通。' };
      draw();
      return;
    }
    busyScope = 'dataset:test';
    notices.dataset = null;
    draw();
    try {
      const payload = { scope: 'dataset', base_url: baseUrl };
      if (keyForTest.mode === 'input') payload.dataset_api_key = keyForTest.value;
      const res = await testConnection(payload);
      datasets = Array.isArray(res?.datasets) ? res.datasets : [];
      const ok = Boolean(res?.dataset_ok ?? res?.ok);
      testState.datasetOk = ok;
      notices.dataset = ok
        ? {
            tone: 'ok',
            text: `知识库 API 连通（共拉取 ${datasets.length} 个知识库，${res?.latency_ms ?? 0}ms）${isDatasetDirty() ? '；当前为表单输入试连，请点击「保存知识库连接」持久化。' : '；下方品牌映射已更新为下拉选择。'}`,
          }
        : {
            tone: 'err',
            text: `知识库 API 未通：${res?.dataset_error || '请检查 Dify 地址与 Dataset Key'}（${res?.latency_ms ?? 0}ms）`,
          };
    } catch (err) {
      testState.datasetOk = false;
      notices.dataset = { tone: 'err', text: formatDifyError('测试知识库连接', err) };
    } finally {
      busyScope = '';
      draw();
    }
  }

  async function handleSaveDataset() {
    busyScope = 'dataset:save';
    notices.dataset = null;
    draw();
    try {
      const payload = {
        base_url: String(datasetDraft.base_url || '').trim(),
      };
      const nextKey = resolveSecretForSave(datasetKeyDraft);
      if (nextKey) {
        payload.dataset_api_key = nextKey;
      }
      const saved = await saveConfig(payload);
      mergeSavedSnapshot(saved, 'dataset');
      notices.dataset = savedCfg.has_dataset_api_key
        ? {
            tone: 'ok',
            text: `知识库连接已加密保存（${savedCfg.base_url} · Key ${savedCfg.dataset_api_key_masked}）。可立即点击「测试并拉取知识库」并在下方绑定品牌。`,
          }
        : {
            tone: 'ok',
            text: `Dify 访问地址已保存（${savedCfg.base_url}）；尚未保存知识库 API Key，填入后即可启用知识库同步。`,
          };
    } catch (err) {
      notices.dataset = { tone: 'err', text: formatDifyError('保存知识库连接', err) };
    } finally {
      busyScope = '';
      draw();
    }
  }

  async function handleClearDatasetKey() {
    if (!confirmClearSecret('确定要清除已加密保存的「Dify 知识库 API Key（Dataset Key）」吗？清除后将无法同步知识库，需重新填入 Key。')) {
      return;
    }
    busyScope = 'dataset:clear';
    notices.dataset = null;
    draw();
    try {
      const saved = await saveConfig({ clear_dataset_api_key: true });
      mergeSavedSnapshot(saved, 'dataset');
      testState.datasetOk = null;
      datasets = [];
      notices.dataset = {
        tone: 'warn',
        text: '已清除 Dify 知识库 API Key（不影响外链域名、品牌映射草稿与统一问答应用配置）。',
      };
    } catch (err) {
      notices.dataset = { tone: 'err', text: formatDifyError('清除知识库 Key', err) };
    } finally {
      busyScope = '';
      draw();
    }
  }

  // ---- 模块 3：品牌 ↔ Dify 知识库映射与同步 ----

  async function handleAutoMatchBrands() {
    if (datasets.length === 0) {
      const baseUrl = String(datasetDraft.base_url || '').trim();
      const keyForTest = resolveSecretForTest(datasetKeyDraft);
      if (!baseUrl || keyForTest.mode === 'empty') {
        notices.brands = {
          tone: 'warn',
          text: '请先在上方「2. Dify 知识库连接」填写访问地址与 Dataset Key，再执行自动匹配。',
        };
        draw();
        return;
      }
      busyScope = 'brands:match';
      notices.brands = null;
      draw();
      try {
        const payload = {
          scope: 'dataset',
          base_url: baseUrl,
        };
        if (keyForTest.mode === 'input') {
          payload.dataset_api_key = keyForTest.value;
        }
        const res = await testConnection(payload);
        datasets = Array.isArray(res?.datasets) ? res.datasets : [];
        testState.datasetOk = Boolean(res?.dataset_ok ?? res?.ok);
        if (!testState.datasetOk || datasets.length === 0) {
          notices.brands = {
            tone: 'warn',
            text: `未能拉取到可用知识库：${res?.dataset_error || '知识库列表为空'}`,
          };
          busyScope = '';
          draw();
          return;
        }
      } catch (err) {
        notices.brands = { tone: 'err', text: formatDifyError('拉取知识库列表', err) };
        busyScope = '';
        draw();
        return;
      } finally {
        busyScope = '';
      }
    }

    let matchedCount = 0;
    const matchedLabels = [];
    const globalMatch = findMatchingDatasetForBrand(
      { name: '通用知识库', aliases: ['通用', '公共知识库', '平台规则', 'global'] },
      datasets,
    );
    if (globalMatch) {
      brandsDraft.global_dataset_id = globalMatch.id;
      matchedCount += 1;
      matchedLabels.push(`通用知识库 → ${globalMatch.name}`);
    }
    for (const b of activeBrands) {
      const ds = findMatchingDatasetForBrand(b, datasets);
      if (ds) {
        setBrandDataset(b.brand_id, ds.id);
        matchedCount += 1;
        matchedLabels.push(`${b.name} → ${ds.name}`);
      }
    }
    notices.brands =
      matchedCount > 0
        ? {
            tone: 'ok',
            text: `已按品牌名匹配 ${matchedCount} 个知识库（${matchedLabels.join('；')}），请点击「保存品牌映射」生效。`,
          }
        : {
            tone: 'warn',
            text: '未找到名称相近的 Dify 知识库，请在下表手动下拉选择对应知识库。',
          };
    draw();
  }

  async function handleSaveBrands() {
    busyScope = 'brands:save';
    notices.brands = null;
    draw();
    try {
      const nextGlobalDs = String(brandsDraft.global_dataset_id || '').trim();
      const savePayload = {
        brand_dataset_map: normalizeBrandMap(brandsDraft.brand_dataset_map),
        auto_sync_enabled: Boolean(brandsDraft.auto_sync_enabled),
      };
      if (nextGlobalDs || nextGlobalDs !== String(savedCfg.global_dataset_id || '').trim()) {
        savePayload.global_dataset_id = nextGlobalDs;
      }
      const saved = await saveConfig(savePayload);
      mergeSavedSnapshot(saved, 'brands');
      const boundCount = activeBrands.filter((b) => Boolean(savedCfg.brand_dataset_map[b.brand_id])).length;
      const globalTag = savedCfg.global_dataset_id ? ' + 通用知识库已绑定' : '';
      notices.brands = {
        tone: 'ok',
        text: `品牌与通用知识库映射已保存（已绑定 ${boundCount} / ${activeBrands.length} 个品牌${globalTag}）。${savedCfg.has_dataset_api_key ? '可立即同步单品档案或前往「知识库」单独整理上传品牌文档。' : '在上方保存知识库 API Key 后即可执行同步。'}`,
      };
    } catch (err) {
      notices.brands = { tone: 'err', text: formatDifyError('保存品牌映射', err) };
    } finally {
      busyScope = '';
      draw();
    }
  }

  async function handleSyncBrandsDocs() {
    if (typeof syncBrands !== 'function') return;
    if (!savedCfg.has_dataset_api_key) {
      notices.brands = {
        tone: 'warn',
        text: '请先在上方「2. Dify 知识库连接」保存知识库 API Key（Dataset Key），再同步品牌文档。',
      };
      draw();
      return;
    }
    if (isBrandsDirty()) {
      notices.brands = {
        tone: 'warn',
        text: '当前知识库映射有未保存修改，请先点击「保存品牌映射」再同步品牌文档。',
      };
      draw();
      return;
    }
    const hasAnyTarget =
      Object.keys(savedCfg.brand_dataset_map || {}).length > 0 || Boolean(savedCfg.global_dataset_id);
    if (!hasAnyTarget) {
      notices.brands = {
        tone: 'warn',
        text: '当前尚未绑定任何品牌或通用知识库到 Dify，请至少选择一个目标知识库并保存。',
      };
      draw();
      return;
    }

    busyScope = 'brands:sync_docs';
    notices.brands = null;
    draw();
    try {
      const res = await syncBrands({ force: false });
      const parts = [
        `同步 ${res?.synced ?? 0} 篇`,
        `未变更 ${res?.unchanged ?? 0} 篇`,
      ];
      if (res?.media_synced) parts.push(`媒体索引 ${res.media_synced} 份`);
      if (res?.skipped_denied) parts.push(`隔离禁止AI ${res.skipped_denied} 篇`);
      if (res?.cleaned_stale_docs) parts.push(`清理旧文档 ${res.cleaned_stale_docs} 篇`);
      if (res?.failed) parts.push(`失败 ${res.failed} 项`);
      notices.brands = {
        tone: res?.failed ? 'warn' : 'ok',
        text: `品牌与通用知识库文档同步完成（不动单品档案）：${parts.join(' · ')}`,
      };
    } catch (err) {
      notices.brands = { tone: 'err', text: formatDifyError('同步品牌文档', err) };
    } finally {
      busyScope = '';
      draw();
    }
  }

  async function handleSyncProducts() {
    if (!savedCfg.public_base_url) {
      notices.brands = {
        tone: 'warn',
        text: String(mediaDraft.public_base_url || '').trim()
          ? '检测到模块 1「对外媒体直链域名」尚未保存，请先点击「保存外链域名」再同步，否则同步到 Dify 的 /s/... 相对链接会跳到 Dify 域名导致 404。'
          : '请先在模块 1「对外媒体直链域名」填写并保存完整外链域名（如 https://media.example.com），再同步到 Dify，否则聊天页点击链接会 404。',
      };
      draw();
      return;
    }
    if (isMediaDirty()) {
      notices.brands = {
        tone: 'warn',
        text: '模块 1「对外媒体直链域名」有未保存修改，请先点击「保存外链域名」再同步，确保写入 Dify 档案的链接使用最新域名。',
      };
      draw();
      return;
    }
    if (!savedCfg.has_dataset_api_key) {
      notices.brands = {
        tone: 'warn',
        text: '请先在上方「2. Dify 知识库连接」保存知识库 API Key（Dataset Key），再执行同步。',
      };
      draw();
      return;
    }
    if (isBrandsDirty()) {
      notices.brands = {
        tone: 'warn',
        text: '当前品牌映射或自动同步开关有未保存修改，请先点击「保存品牌映射」再执行同步。',
      };
      draw();
      return;
    }
    const savedBoundCount = Object.keys(savedCfg.brand_dataset_map || {}).length;
    if (savedBoundCount === 0) {
      notices.brands = {
        tone: 'warn',
        text: '当前尚未绑定任何品牌到 Dify 知识库，请至少为一个品牌选择目标知识库并保存。',
      };
      draw();
      return;
    }

    busyScope = 'brands:sync';
    notices.brands = null;
    draw();
    try {
      const res = await syncProducts({ force: false });
      const parts = [
        `同步 ${res?.synced ?? 0} 款${res?.models_total ? `（按型号聚合 ${res.models_total} 份档案）` : ''}`,
        `未变更 ${res?.unchanged ?? 0} 款`,
        `未绑定知识库 ${res?.unbound ?? 0} 款`,
      ];
      if (res?.failed) parts.push(`失败 ${res.failed} 款`);
      if (res?.cleaned_stale_docs) parts.push(`清理旧库 ${res.cleaned_stale_docs} 篇`);
      if (res?.manual_added) parts.push(`新发现手工留档 ${res.manual_added} 个`);
      notices.brands = {
        tone: res?.failed ? 'warn' : 'ok',
        text: `按品牌同步单品文档完成：${parts.join(' · ')}`,
      };
    } catch (err) {
      notices.brands = { tone: 'err', text: formatDifyError('同步产品文档', err) };
    } finally {
      busyScope = '';
      draw();
    }
  }

  // ---- 模块 4：Dify 统一问答应用（Chat App API） ----

  function resolveChatBaseUrl() {
    if (chatDraft.editBaseUrlOpen) {
      return String(chatDraft.base_url || '').trim();
    }
    return String(datasetDraft.base_url || '').trim();
  }

  async function handleTestChat() {
    const baseUrl = resolveChatBaseUrl();
    if (!baseUrl) {
      notices.chat = { tone: 'warn', text: '请先输入 Dify 访问地址 (Base URL) 再测试连通。' };
      draw();
      return;
    }
    const keyForTest = resolveSecretForTest(chatKeyDraft);
    if (keyForTest.mode === 'empty') {
      notices.chat = { tone: 'warn', text: '当前未输入 Dify 聊天应用 API Key（App Key），请输入后再测试连通。' };
      draw();
      return;
    }
    busyScope = 'chat:test';
    notices.chat = null;
    draw();
    try {
      const payload = {
        scope: 'chat',
        base_url: baseUrl,
      };
      if (keyForTest.mode === 'input') payload.chat_app_api_key = keyForTest.value;
      const res = await testConnection(payload);
      const ok = Boolean(res?.chat_ok ?? res?.ok);
      testState.chatOk = ok;
      const urlDiffersFromSaved =
        normalizeUrlCompare(baseUrl) !== normalizeUrlCompare(savedCfg.base_url || DEFAULT_DIFY_BASE_URL);
      notices.chat = ok
        ? {
            tone: 'ok',
            text: `聊天应用 API 连通（${res?.latency_ms ?? 0}ms）${isChatDirty() || urlDiffersFromSaved ? '；当前为表单输入试连，请点击「保存问答配置」生效。' : '；工作台「品牌知识问答」已就绪。'}`,
          }
        : {
            tone: 'err',
            text: `聊天应用 API 未通：${res?.chat_error || '请检查 Dify 地址与 App Key'}（${res?.latency_ms ?? 0}ms）`,
          };
    } catch (err) {
      testState.chatOk = false;
      notices.chat = { tone: 'err', text: formatDifyError('测试问答应用连接', err) };
    } finally {
      busyScope = '';
      draw();
    }
  }

  async function handleSaveChat() {
    const nextKey = resolveSecretForSave(chatKeyDraft);
    const editingUrl = Boolean(chatDraft.editBaseUrlOpen);
    if (!nextKey && !editingUrl) {
      if (savedCfg.has_chat_app_api_key) {
        syncSecretDraftSaved(chatKeyDraft, true);
        notices.chat = {
          tone: 'ok',
          text: `聊天应用 API Key 已加密保存（${savedCfg.chat_app_api_key_masked}），无需重复提交。`,
        };
      } else {
        notices.chat = { tone: 'warn', text: '请先输入 Dify 聊天应用 API Key（app-...）后再保存。' };
      }
      draw();
      return;
    }

    busyScope = 'chat:save';
    notices.chat = null;
    draw();
    try {
      const payload = {};
      if (nextKey) payload.chat_app_api_key = nextKey;
      if (editingUrl) payload.base_url = String(chatDraft.base_url || '').trim();
      const saved = await saveConfig(payload);
      mergeSavedSnapshot(saved, 'chat');
      notices.chat = savedCfg.has_chat_app_api_key
        ? {
            tone: 'ok',
            text: `统一问答应用配置已加密保存（${savedCfg.base_url} · Key ${savedCfg.chat_app_api_key_masked}）。现在可直接使用工作台「品牌知识问答」。`,
          }
        : {
            tone: 'ok',
            text: `Dify 访问地址已保存（${savedCfg.base_url}）；填入聊天应用 App Key 后即可启用统一问答。`,
          };
    } catch (err) {
      notices.chat = { tone: 'err', text: formatDifyError('保存问答配置', err) };
    } finally {
      busyScope = '';
      draw();
    }
  }

  async function handleClearChatKey() {
    if (!confirmClearSecret('确定要清除已加密保存的「Dify 聊天应用 API Key（App Key）」吗？清除后品牌问答将回退至本地知识库检索。')) {
      return;
    }
    busyScope = 'chat:clear';
    notices.chat = null;
    draw();
    try {
      const saved = await saveConfig({ clear_chat_app_api_key: true });
      mergeSavedSnapshot(saved, 'chat');
      testState.chatOk = null;
      notices.chat = {
        tone: 'warn',
        text: '已清除 Dify 聊天应用 API Key，品牌门户问答将自动回退本地知识库检索（不影响媒体外链与知识库同步）。',
      };
    } catch (err) {
      notices.chat = { tone: 'err', text: formatDifyError('清除问答 Key', err) };
    } finally {
      busyScope = '';
      draw();
    }
  }

  // ---- 模块 5：Dify 店铺经营分析应用（Analytics Chatflow API） ----

  async function handleTestAnalytics() {
    const baseUrl = resolveChatBaseUrl();
    if (!baseUrl) {
      notices.analytics = { tone: 'warn', text: '请先输入 Dify 访问地址 (Base URL) 再测试连通。' };
      draw();
      return;
    }
    const keyForTest = resolveSecretForTest(analyticsKeyDraft);
    if (keyForTest.mode === 'empty') {
      notices.analytics = { tone: 'warn', text: '当前未输入 Dify 经营分析 App API Key，请输入后再测试连通。' };
      draw();
      return;
    }
    busyScope = 'analytics:test';
    notices.analytics = null;
    draw();
    try {
      const payload = { scope: 'analytics', base_url: baseUrl };
      if (keyForTest.mode === 'input') payload.analytics_app_api_key = keyForTest.value;
      const res = await testConnection(payload);
      const ok = Boolean(res?.analytics_ok ?? res?.ok);
      testState.analyticsOk = ok;
      notices.analytics = ok
        ? {
            tone: 'ok',
            text: `经营分析应用 API 连通（${res?.latency_ms ?? 0}ms）${isAnalyticsDirty() ? '；请点击「保存分析配置」生效。' : '；「店铺经营分析」将优先使用 Dify 引擎。'}`,
          }
        : {
            tone: 'err',
            text: `经营分析应用 API 未通：${res?.analytics_error || '请检查 Dify 地址与 App Key'}（${res?.latency_ms ?? 0}ms）`,
          };
    } catch (err) {
      testState.analyticsOk = false;
      notices.analytics = { tone: 'err', text: formatDifyError('测试经营分析应用连接', err) };
    } finally {
      busyScope = '';
      draw();
    }
  }

  async function handleSaveAnalytics() {
    const nextKey = resolveSecretForSave(analyticsKeyDraft);
    const modeChanged =
      String(analyticsDraft.analytics_mode || 'v2_fact_pack') !== String(savedCfg.analytics_mode || 'v2_fact_pack');
    if (!nextKey && !modeChanged) {
      if (savedCfg.has_analytics_app_api_key) {
        syncSecretDraftSaved(analyticsKeyDraft, true);
        notices.analytics = {
          tone: 'ok',
          text: `经营分析配置已是最新（${savedCfg.analytics_app_api_key_masked} · ${savedCfg.analytics_mode === 'v3_agent' ? 'v3 自由测算 Agent' : 'v2 兼容模式'}），无需重复提交。`,
        };
      } else {
        notices.analytics = { tone: 'warn', text: '请先输入 Dify 经营分析应用 API Key（app-...）后再保存。' };
      }
      draw();
      return;
    }
    busyScope = 'analytics:save';
    notices.analytics = null;
    draw();
    try {
      const payload = { analytics_mode: analyticsDraft.analytics_mode };
      if (nextKey) payload.analytics_app_api_key = nextKey;
      const saved = await saveConfig(payload);
      mergeSavedSnapshot(saved, 'analytics');
      const modeLabel =
        savedCfg.analytics_mode === 'v3_agent'
          ? 'v3 自由测算 Agent（L0 轻上下文 + 工具回调 + SSE 流式）'
          : 'v2 兼容模式（推送事实包 + SSE 流式）';
      notices.analytics = {
        tone: 'ok',
        text: savedCfg.has_analytics_app_api_key
          ? `店铺经营分析配置已保存（${savedCfg.analytics_app_api_key_masked} · ${modeLabel}）。`
          : `运行模式已切换为「${modeLabel}」；填入经营分析 App Key 后即生效。`,
      };
    } catch (err) {
      notices.analytics = { tone: 'err', text: formatDifyError('保存经营分析配置', err) };
    } finally {
      busyScope = '';
      draw();
    }
  }

  async function handleClearAnalyticsKey() {
    if (!confirmClearSecret('确定要清除已加密保存的「Dify 经营分析 App API Key」吗？清除后经营分析将回退使用内置 AI 模型。')) {
      return;
    }
    busyScope = 'analytics:clear';
    notices.analytics = null;
    draw();
    try {
      const saved = await saveConfig({ clear_analytics_app_api_key: true });
      mergeSavedSnapshot(saved, 'analytics');
      testState.analyticsOk = null;
      notices.analytics = {
        tone: 'warn',
        text: '已清除经营分析 App API Key，「店铺经营分析」将自动回退使用内置 BYOK AI 模型。',
      };
    } catch (err) {
      notices.analytics = { tone: 'err', text: formatDifyError('清除经营分析 Key', err) };
    } finally {
      busyScope = '';
      draw();
    }
  }

  // ---- 渲染辅助 ----

  function renderGlobalKbMappingRow() {
    const currentDsId = String(brandsDraft.global_dataset_id || '').trim();
    const isBound = Boolean(currentDsId);

    let selectorEl;
    if (datasets.length > 0) {
      const hasCurrentInList = !currentDsId || datasets.some((d) => d.id === currentDsId);
      selectorEl = el(
        'select',
        {
          className: 'dash-select',
          'aria-label': '通用知识库对应 Dify 知识库',
          'data-dify-input': 'global_dataset_id',
          onChange: (e) => {
            brandsDraft.global_dataset_id = String(e.target.value || '').trim();
            draw();
          },
        },
        el('option', { value: '', selected: !currentDsId }, '— 未绑定通用 Dify 知识库（暂不同步通用文档）—'),
        !hasCurrentInList
          ? el('option', { value: currentDsId, selected: true }, `已填 Dataset ID：${currentDsId}`)
          : null,
        ...datasets.map((d) =>
          el(
            'option',
            { value: d.id, selected: currentDsId === d.id },
            `${d.name} (${d.document_count} 文档)`,
          ),
        ),
      );
      selectorEl.value = currentDsId;
    } else {
      selectorEl = el('input', {
        type: 'text',
        className: 'dash-input dash-mono',
        'aria-label': '通用知识库对应 Dify Dataset ID',
        'data-dify-input': 'global_dataset_id',
        placeholder: '留空即未绑定；用于单独同步「通用知识库」平台规则与通用文档',
        value: currentDsId,
        onInput: (e) => {
          brandsDraft.global_dataset_id = String(e.target.value || '').trim();
          syncModuleDirtyUi('brands');
        },
      });
    }

    return el(
      'tr',
      null,
      el(
        'td',
        null,
        el('div', { style: { fontWeight: '600' } }, svgIcon('book', { size: 14 }), ' 通用知识库'),
        el('div', { className: 'dash-muted', style: { fontSize: '12px' } }, '平台规则 / 违禁词 / 全局通用文档（独立知识库）'),
      ),
      el('td', null, selectorEl),
      el(
        'td',
        null,
        isBound
          ? el('span', { className: 'dash-tag tag-ok' }, '已绑定')
          : el('span', { className: 'dash-tag tag-neutral' }, '未绑定（可选）'),
      ),
    );
  }

  function renderBrandMappingRow(brand) {
    const map = brandsDraft.brand_dataset_map || {};
    const currentDsId = String(map[brand.brand_id] || '').trim();
    const isBound = Boolean(currentDsId);

    let selectorEl;
    if (datasets.length > 0) {
      const hasCurrentInList = !currentDsId || datasets.some((d) => d.id === currentDsId);
      selectorEl = el(
        'select',
        {
          className: 'dash-select',
          'aria-label': `${brand.name} 对应 Dify 知识库`,
          onChange: (e) => {
            setBrandDataset(brand.brand_id, e.target.value);
            draw();
          },
        },
        el('option', { value: '', selected: !currentDsId }, '— 未绑定知识库（暂不同步）—'),
        !hasCurrentInList
          ? el('option', { value: currentDsId, selected: true }, `已填 Dataset ID：${currentDsId}`)
          : null,
        ...datasets.map((d) =>
          el(
            'option',
            { value: d.id, selected: currentDsId === d.id },
            `${d.name} (${d.document_count} 文档)`,
          ),
        ),
      );
      selectorEl.value = currentDsId;
    } else {
      selectorEl = el('input', {
        type: 'text',
        className: 'dash-input dash-mono',
        'aria-label': `${brand.name || brand.brand_id} 对应 Dify Dataset ID`,
        placeholder: '留空即未绑定；或填 Dataset ID / 先在上方拉取知识库',
        value: currentDsId,
        onInput: (e) => {
          setBrandDataset(brand.brand_id, e.target.value);
          syncModuleDirtyUi('brands');
        },
      });
    }

    return el(
      'tr',
      null,
      el(
        'td',
        null,
        el('div', { style: { fontWeight: '600' } }, brand.name || brand.brand_id),
        el(
          'div',
          { className: 'dash-muted', style: { fontSize: '12px' } },
          `商品 ${brand.product_count ?? 0} 款${brand.publish_name && brand.publish_name !== brand.name ? ` · 发布名 ${brand.publish_name}` : ''}`,
        ),
      ),
      el('td', null, selectorEl),
      el(
        'td',
        null,
        isBound
          ? el('span', { className: 'dash-tag tag-ok' }, '已绑定')
          : el('span', { className: 'dash-tag tag-warn' }, '未绑定知识库'),
      ),
    );
  }

  function renderCapabilityBar() {
    const savedBoundCount = activeBrands.filter((b) => Boolean(savedCfg.brand_dataset_map[b.brand_id])).length;
    const mediaReady = Boolean(savedCfg.public_base_url);
    const datasetReady = Boolean(savedCfg.has_dataset_api_key);
    const brandSyncReady = mediaReady && datasetReady && savedBoundCount > 0;
    const chatReady = Boolean(savedCfg.has_chat_app_api_key);

    return el(
      'div',
      { className: 'dify-capability-bar', 'data-dify-capabilities': '1' },
      el(
        'span',
        { className: `dash-tag ${mediaReady ? 'tag-ok' : 'tag-warn'}` },
        svgIcon('external', { size: 13 }),
        mediaReady ? ' 媒体外链：已启用域名' : ' 媒体外链：未配置（同步 Dify 必配）',
      ),
      el(
        'span',
        {
          className: `dash-tag ${
            testState.datasetOk === false ? 'tag-danger' : datasetReady ? 'tag-ok' : 'tag-warn'
          }`,
        },
        svgIcon('book', { size: 13 }),
        testState.datasetOk === true
          ? ` 知识库 API：已连通（${datasets.length} 库）`
          : testState.datasetOk === false
            ? ' 知识库 API：测试未通'
            : datasetReady
              ? ' 知识库 API：已配置'
              : ' 知识库 API：未配置',
      ),
      el(
        'span',
        { className: `dash-tag ${brandSyncReady ? 'tag-ok' : 'tag-warn'}` },
        svgIcon('layers', { size: 13 }),
        brandSyncReady
          ? ` 品牌同步：可同步（${savedBoundCount}/${activeBrands.length}）`
          : savedBoundCount > 0 && !mediaReady
            ? ` 品牌同步：已绑 ${savedBoundCount} 个（待配外链域名）`
            : savedBoundCount > 0
              ? ` 品牌同步：已绑 ${savedBoundCount} 个（待配知识库 Key）`
              : ` 品牌同步：待绑定（0/${activeBrands.length}）`,
      ),
      el(
        'span',
        {
          className: `dash-tag ${
            testState.chatOk === false ? 'tag-danger' : chatReady ? 'tag-ok' : 'tag-neutral'
          }`,
        },
        svgIcon('message', { size: 13 }),
        testState.chatOk === true
          ? ' 统一问答：已连通'
          : testState.chatOk === false
            ? ' 统一问答：测试未通'
            : chatReady
              ? ' 统一问答：已启用'
              : ' 统一问答：未配置（可选）',
      ),
      el(
        'span',
        {
          className: `dash-tag ${
            testState.analyticsOk === false
              ? 'tag-danger'
              : savedCfg.has_analytics_app_api_key
                ? 'tag-ok'
                : 'tag-neutral'
          }`,
        },
        svgIcon('chart', { size: 13 }),
        testState.analyticsOk === true
          ? ' 经营分析：已连通'
          : testState.analyticsOk === false
            ? ' 经营分析：测试未通'
            : savedCfg.has_analytics_app_api_key
              ? ' 经营分析：已启用'
              : ' 经营分析：未配置（默认内置 AI 兜底）',
      ),
    );
  }

  function makeDirtyHint(modKey) {
    const dirty = getModuleDirty(modKey);
    const hint = el(
      'span',
      {
        className: 'dash-save-hint is-dirty',
        style: { display: dirty ? '' : 'none' },
      },
      dirty ? '有未保存修改' : '',
    );
    return hint;
  }

  function renderSecretKeyInput({ modKey, draft, dataInputName, placeholder, toggleLabel }) {
    const isSavedSentinel = !draft.touched && draft.hasSaved;
    const isRevealed = Boolean(revealedSecrets[modKey] && !isSavedSentinel && String(draft.value || '').length > 0);
    const inputEl = el('input', {
      type: isRevealed ? 'text' : 'password',
      className: 'dash-input',
      autocomplete: 'new-password',
      'data-dify-input': dataInputName,
      placeholder,
      value: getSecretDisplayValue(draft),
      onFocus: (e) => {
        handleSecretFocus(draft, e.target);
      },
      onInput: (e) => {
        handleSecretInput(draft, e.target.value, e.target);
        if (!draft.value) {
          revealedSecrets[modKey] = false;
          inputEl.type = 'password';
          inputEl.setAttribute('type', 'password');
          toggleBtn.textContent = '显示';
          toggleBtn.setAttribute('aria-pressed', 'false');
        }
        syncModuleDirtyUi(modKey);
      },
    });
    const toggleBtn = el(
      'button',
      {
        type: 'button',
        className: 'sp-pwd-toggle',
        'aria-pressed': isRevealed ? 'true' : 'false',
        'aria-label': isRevealed ? `隐藏${toggleLabel}` : `显示${toggleLabel}`,
        title: isSavedSentinel ? '已加密保存的密钥不支持明文回显，输入新密钥后可切换显示' : '切换密钥显示/隐藏',
        onClick: (e) => {
          e.preventDefault?.();
          e.stopPropagation?.();
          if (!draft.touched && draft.hasSaved) {
            revealedSecrets[modKey] = false;
            notices[modKey] = {
              tone: 'warn',
              text: `已加密保存的${toggleLabel}不支持明文回显，如需更换请直接输入新密钥后再切换显隐。`,
            };
            draw();
            return;
          }
          if (!String(draft.value || '')) {
            revealedSecrets[modKey] = false;
            return;
          }
          revealedSecrets[modKey] = !revealedSecrets[modKey];
          inputEl.type = revealedSecrets[modKey] ? 'text' : 'password';
          inputEl.setAttribute('type', revealedSecrets[modKey] ? 'text' : 'password');
          toggleBtn.textContent = revealedSecrets[modKey] ? '隐藏' : '显示';
          toggleBtn.setAttribute('aria-pressed', revealedSecrets[modKey] ? 'true' : 'false');
          toggleBtn.setAttribute('aria-label', revealedSecrets[modKey] ? `隐藏${toggleLabel}` : `显示${toggleLabel}`);
        },
      },
      isRevealed ? '隐藏' : '显示',
    );
    return el('div', { className: 'sp-pwd-wrap' }, inputEl, toggleBtn);
  }

  function renderMediaModule() {
    const dirty = isMediaDirty();
    const saving = busyScope === 'media:save';
    const ready = Boolean(savedCfg.public_base_url);
    const dirtyHint = makeDirtyHint('media');
    const openApiPreview = el(
      'code',
      { className: 'dash-mono dify-inline-url' },
      computeOpenApiUrl(mediaDraft.public_base_url),
    );
    const mcpPreview = el(
      'code',
      { className: 'dash-mono dify-inline-url' },
      computeMcpUrl(mediaDraft.public_base_url),
    );
    const saveBtn = el(
      'button',
      {
        type: 'button',
        className: dirty ? 'dash-btn dash-btn-sm dash-btn-save-dirty' : 'dash-btn dash-btn-sm',
        disabled: Boolean(busyScope),
        'data-dify-save': 'media',
        onClick: () => void handleSaveMedia(),
      },
      saving ? '保存中...' : '保存外链域名',
    );
    moduleUiRefs.media = { saveBtn, dirtyHint, openApiPreview, mcpPreview };

    const suggestedBridgeUrl = isNonLoopbackHttpUrl(bridgeBaseUrl) ? normalizeUrlCompare(bridgeBaseUrl) : '';
    const showSuggestBridgeBtn =
      Boolean(suggestedBridgeUrl) &&
      normalizeUrlCompare(mediaDraft.public_base_url) !== suggestedBridgeUrl;

    return el(
      'div',
      { className: 'dify-module-card', 'data-dify-module': 'media' },
      el(
        'div',
        { className: 'dify-module-head' },
        el(
          'div',
          null,
          el('div', { className: 'dify-module-title' }, '1. ', svgIcon('external', { size: 14 }), ' 对外媒体直链域名 & Dify 只读工具口子（MCP / OpenAPI）'),
          el(
            'div',
            { className: 'dash-muted dify-module-desc' },
            '独立生效：除提供同步知识库所需的媒体直链外，后端已统一开放 12 个只读工具（经营查数、按天走势、省市区分析、SKU 拆解、自由情景测算与目标反推、商品直链与本地知识库实时检索），供所有 Dify 应用通过 MCP 或 OpenAPI 按需回调（Header 鉴权：X-Ext-Token；同 NAS 部署可直接使用内网地址降延迟至 ~10ms）。',
          ),
        ),
        el(
          'span',
          { className: `dash-tag ${ready ? 'tag-ok' : 'tag-warn'}` },
          ready ? '已启用外链域名' : '未配置（同步 Dify 必配）',
        ),
      ),
      notices.media
        ? el('div', { className: `dash-notice ${notices.media.tone}`, style: { marginTop: '8px' } }, notices.media.text)
        : null,
      el(
        'div',
        { className: 'dash-form-grid', style: { marginTop: '10px' } },
        el(
          'label',
          { className: 'dash-field dash-field-full' },
          el('span', { className: 'dash-field-label' }, '对外媒体直链域名 (Public Base URL，用于视频/图片下载外链)'),
          el('input', {
            type: 'text',
            className: 'dash-input',
            'data-dify-input': 'public_base_url',
            placeholder: suggestedBridgeUrl
              ? `推荐填写 ${suggestedBridgeUrl}（必须含 http:// 或 https://）`
              : '如 https://media.example.com（同步 Dify 必填）',
            value: mediaDraft.public_base_url || '',
            onInput: (e) => {
              mediaDraft.public_base_url = e.target.value;
              syncModuleDirtyUi('media');
            },
          }),
        ),
      ),
      el(
        'div',
        { className: 'dify-tools-callout' },
        el(
          'div',
          { className: 'dash-muted dify-openapi-row' },
          el('span', null, svgIcon('sliders', { size: 13 }), ' MCP 地址（Dify 1.20+ 推荐直连）：'),
          mcpPreview,
        ),
        el(
          'div',
          { className: 'dash-muted dify-openapi-row' },
          el('span', null, svgIcon('box', { size: 13 }), ' OpenAPI 地址（自定义工具导入）：'),
          openApiPreview,
        ),
        el(
          'div',
          { className: 'dify-tool-copy-bar' },
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              'data-dify-action': 'copy_mcp',
              onClick: () => void handleCopyToolUrl('mcp'),
            },
            svgIcon('sliders', { size: 13 }),
            ' 复制 MCP 全量地址',
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              'data-dify-action': 'copy_openapi',
              onClick: () => void handleCopyToolUrl('openapi_all'),
            },
            svgIcon('box', { size: 13 }),
            ' 复制 OpenAPI 全量',
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              'data-dify-action': 'copy_openapi_analytics',
              onClick: () => void handleCopyToolUrl('openapi_analytics'),
            },
            svgIcon('chart', { size: 13 }),
            ' 仅经营与测算 (9个)',
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              'data-dify-action': 'copy_openapi_kb',
              onClick: () => void handleCopyToolUrl('openapi_kb'),
            },
            svgIcon('book', { size: 13 }),
            ' 仅知识库与商品 (3个)',
          ),
        ),
      ),
      el(
        'div',
        { className: 'dify-module-foot' },
        el('div', { className: 'dify-module-foot-left' }, dirtyHint),
        el(
          'div',
          { className: 'dify-module-actions' },
          showSuggestBridgeBtn
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  'data-dify-action': 'fill_bridge_url',
                  onClick: () => {
                    mediaDraft.public_base_url = suggestedBridgeUrl;
                    draw();
                  },
                },
                svgIcon('sparkles', { size: 13 }),
                ` 填入当前服务地址 (${suggestedBridgeUrl})`,
              )
            : null,
          saveBtn,
        ),
      ),
    );
  }

  function renderDatasetModule() {
    const dirty = isDatasetDirty();
    const saving = busyScope === 'dataset:save';
    const testing = busyScope === 'dataset:test';
    const clearing = busyScope === 'dataset:clear';
    const ready = Boolean(savedCfg.has_dataset_api_key);
    const dirtyHint = makeDirtyHint('dataset');
    const saveBtn = el(
      'button',
      {
        type: 'button',
        className: dirty ? 'dash-btn dash-btn-sm dash-btn-save-dirty' : 'dash-btn dash-btn-sm',
        disabled: Boolean(busyScope),
        'data-dify-save': 'dataset',
        onClick: () => void handleSaveDataset(),
      },
      saving ? '保存中...' : '保存知识库连接',
    );
    moduleUiRefs.dataset = { saveBtn, dirtyHint };

    return el(
      'div',
      { className: 'dify-module-card', 'data-dify-module': 'dataset' },
      el(
        'div',
        { className: 'dify-module-head' },
        el(
          'div',
          null,
          el('div', { className: 'dify-module-title' }, '2. ', svgIcon('book', { size: 14 }), ' Dify 知识库连接（Dataset API）'),
          el(
            'div',
            { className: 'dash-muted dify-module-desc' },
            '联通后可拉取 Dify 知识库列表并启用按品牌分库同步单品资源文档；无需等待配置聊天应用 Key，支持先填草稿直接试连。',
          ),
        ),
        el(
          'span',
          { className: `dash-tag ${ready ? 'tag-ok' : 'tag-warn'}` },
          ready ? `已加密保存 ${savedCfg.dataset_api_key_masked}` : '未配置 Dataset Key',
        ),
      ),
      notices.dataset
        ? el('div', { className: `dash-notice ${notices.dataset.tone}`, style: { marginTop: '8px' } }, notices.dataset.text)
        : null,
      el(
        'div',
        { className: 'dash-form-grid', style: { marginTop: '10px' } },
        el(
          'label',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, 'Dify 访问地址 (Base URL)'),
          el('input', {
            type: 'text',
            className: 'dash-input',
            'data-dify-input': 'base_url',
            placeholder: DEFAULT_DIFY_BASE_URL,
            value: datasetDraft.base_url || '',
            onInput: (e) => {
              datasetDraft.base_url = e.target.value;
              syncModuleDirtyUi('dataset');
            },
          }),
        ),
        el(
          'label',
          { className: 'dash-field' },
          el(
            'span',
            { className: 'dash-field-label' },
            `Dify 知识库 API Key（Dataset Key${ready ? ` · 已保存 ${savedCfg.dataset_api_key_masked}` : ''}）`,
          ),
          renderSecretKeyInput({
            modKey: 'dataset',
            draft: datasetKeyDraft,
            dataInputName: 'dataset_api_key',
            placeholder: ready
              ? '已清空（测试将按空 Key 试连；直接保存保留原密钥）'
              : '输入 Dify 知识库 API Key (dataset-...)',
            toggleLabel: '知识库 API Key',
          }),
        ),
      ),
      el(
        'div',
        { className: 'dify-module-foot' },
        el('div', { className: 'dify-module-foot-left' }, dirtyHint),
        el(
          'div',
          { className: 'dify-module-actions' },
          ready
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  disabled: Boolean(busyScope),
                  'data-dify-clear': 'dataset',
                  onClick: () => void handleClearDatasetKey(),
                },
                clearing ? '清除中...' : '清除 Key',
              )
            : null,
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              disabled: Boolean(busyScope),
              'data-dify-test': 'dataset',
              onClick: () => void handleTestDataset(),
            },
            testing ? '测试中...' : [svgIcon('refresh', { size: 13 }), ' 测试知识库并拉取列表'],
          ),
          saveBtn,
        ),
      ),
    );
  }

  function renderBrandsModule() {
    const dirty = isBrandsDirty();
    const saving = busyScope === 'brands:save';
    const syncing = busyScope === 'brands:sync';
    const matching = busyScope === 'brands:match';
    const draftBoundCount = activeBrands.filter((b) => Boolean(brandsDraft.brand_dataset_map[b.brand_id])).length;
    const savedBoundCount = activeBrands.filter((b) => Boolean(savedCfg.brand_dataset_map[b.brand_id])).length;
    const readyToSync = Boolean(savedCfg.has_dataset_api_key) && savedBoundCount > 0;
    const dirtyHint = makeDirtyHint('brands');
    const saveBtn = el(
      'button',
      {
        type: 'button',
        className: dirty ? 'dash-btn dash-btn-sm dash-btn-save-dirty' : 'dash-btn dash-btn-sm',
        disabled: Boolean(busyScope),
        'data-dify-save': 'brands',
        onClick: () => void handleSaveBrands(),
      },
      saving ? '保存中...' : '保存品牌映射',
    );
    moduleUiRefs.brands = { saveBtn, dirtyHint };

    return el(
      'div',
      { className: 'dify-module-card', 'data-dify-module': 'brands' },
      el(
        'div',
        { className: 'dify-module-head' },
        el(
          'div',
          null,
          el('div', { className: 'dify-module-title' }, '3. ', svgIcon('layers', { size: 14 }), ' 品牌 & 通用知识库 ↔ Dify 知识库映射与同步策略'),
          el(
            'div',
            { className: 'dash-muted dify-module-desc' },
            '按品牌将单品资源档案同步至对应品牌库；同时支持在「品牌与通用知识库」中单独整理品牌文档/通用文档（规则分段 + 可选 AI 润色预览确认）并独立上传至对应 Dify 知识库，两者互不干扰。',
          ),
        ),
        el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
          el(
            'span',
            { className: `dash-tag ${readyToSync ? 'tag-ok' : 'tag-warn'}` },
            `已绑定 ${draftBoundCount} / ${activeBrands.length} 个品牌`,
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              disabled: Boolean(busyScope),
              'data-dify-action': 'auto_match',
              onClick: () => void handleAutoMatchBrands(),
            },
            matching ? '拉取并匹配中...' : [svgIcon('sparkles', { size: 13 }), ' 按名称自动匹配'],
          ),
        ),
      ),
      notices.brands
        ? el('div', { className: `dash-notice ${notices.brands.tone}`, style: { marginTop: '8px' } }, notices.brands.text)
        : null,
      el(
        'div',
        { style: { marginTop: '10px' } },
        el(
          'table',
          { className: 'dash-table dash-table-compact' },
          el(
            'thead',
            null,
            el(
              'tr',
              null,
              el('th', { style: { width: '28%' } }, '分区 / 品牌'),
              el('th', null, '目标 Dify 知识库 (Dataset)'),
              el('th', { style: { width: '120px' } }, '绑定状态'),
            ),
          ),
          el('tbody', null, renderGlobalKbMappingRow(), ...activeBrands.map(renderBrandMappingRow)),
        ),
        activeBrands.length === 0
          ? el('div', { className: 'dash-muted', style: { padding: '6px 0 0', fontSize: '12px' } }, '暂无活跃品牌，可在「商品资料总览 → 管理品牌」创建品牌后再逐一绑定。')
          : null,
      ),
      el(
        'div',
        { className: 'dify-module-foot' },
        el(
          'div',
          { className: 'dify-module-foot-left', style: { flexWrap: 'wrap' } },
          el(
            'label',
            { className: 'dash-checkbox-row', style: { margin: '0' } },
            el('input', {
              type: 'checkbox',
              'data-dify-input': 'auto_sync_enabled',
              checked: Boolean(brandsDraft.auto_sync_enabled),
              onChange: (e) => {
                brandsDraft.auto_sync_enabled = e.target.checked;
                syncModuleDirtyUi('brands');
              },
            }),
            el('span', null, '前台改动或检测到手工增改留档文件时，自动同步单品文档到对应品牌知识库'),
          ),
          dirtyHint,
        ),
        el(
          'div',
          { className: 'dify-module-actions' },
          typeof syncBrands === 'function'
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  disabled: Boolean(busyScope),
                  'data-dify-action': 'sync_brands',
                  title: '按规则增量同步已绑定品牌与通用知识库中的品牌文档到对应 Dify 知识库（不动单品档案）',
                  onClick: () => void handleSyncBrandsDocs(),
                },
                busyScope === 'brands:sync_docs' ? '同步品牌文档中...' : [svgIcon('book', { size: 13 }), ' 同步品牌文档到 Dify'],
              )
            : null,
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              disabled: Boolean(busyScope),
              'data-dify-action': 'sync_products',
              onClick: () => void handleSyncProducts(),
            },
            syncing ? '同步中...' : [svgIcon('refresh', { size: 13 }), ' 同步已绑定产品到 Dify'],
          ),
          saveBtn,
        ),
      ),
    );
  }

  function renderChatModule() {
    const dirty = isChatDirty();
    const saving = busyScope === 'chat:save';
    const testing = busyScope === 'chat:test';
    const clearing = busyScope === 'chat:clear';
    const ready = Boolean(savedCfg.has_chat_app_api_key);
    const dirtyHint = makeDirtyHint('chat');
    const saveBtn = el(
      'button',
      {
        type: 'button',
        className: dirty ? 'dash-btn dash-btn-sm dash-btn-save-dirty' : 'dash-btn dash-btn-sm',
        disabled: Boolean(busyScope),
        'data-dify-save': 'chat',
        onClick: () => void handleSaveChat(),
      },
      saving ? '保存中...' : '保存问答配置',
    );
    const sharedUrlSpan = el(
      'span',
      null,
      chatDraft.editBaseUrlOpen
        ? '保存问答配置时将同步更新共用 Dify 访问地址'
        : `当前共用 Dify 访问地址：${resolveChatBaseUrl() || '（未填写）'}`,
    );
    moduleUiRefs.chat = { saveBtn, dirtyHint, sharedUrlSpan };

    return el(
      'div',
      { className: 'dify-module-card', 'data-dify-module': 'chat' },
      el(
        'div',
        { className: 'dify-module-head' },
        el(
          'div',
          null,
          el('div', { className: 'dify-module-title' }, '4. ', svgIcon('message', { size: 14 }), ' Dify 统一问答应用（Chat App API，独立可选）'),
          el(
            'div',
            { className: 'dash-muted dify-module-desc' },
            '独立接入 Dify 聊天应用（支持 SSE 流式输出与实时工具回调）；建议在 Dify 挂载上方「仅知识库与商品 (scope=kb)」工具，实现毫秒级精确型号/直链/条款查询（对外客服固定 pricing_mode=external 自动剥离内部报价）。',
          ),
        ),
        el(
          'span',
          { className: `dash-tag ${ready ? 'tag-ok' : 'tag-neutral'}` },
          ready ? `已启用 · ${savedCfg.chat_app_api_key_masked}` : '未配置（可选）',
        ),
      ),
      notices.chat
        ? el('div', { className: `dash-notice ${notices.chat.tone}`, style: { marginTop: '8px' } }, notices.chat.text)
        : null,
      el(
        'div',
        { className: 'dash-form-grid', style: { marginTop: '10px' } },
        el(
          'label',
          { className: chatDraft.editBaseUrlOpen ? 'dash-field' : 'dash-field dash-field-full' },
          el(
            'span',
            { className: 'dash-field-label' },
            `Dify 聊天应用 API Key（App Key${ready ? ` · 已加密保存 ${savedCfg.chat_app_api_key_masked}` : ''}）`,
          ),
          renderSecretKeyInput({
            modKey: 'chat',
            draft: chatKeyDraft,
            dataInputName: 'chat_app_api_key',
            placeholder: ready
              ? '已清空（测试将按空 Key 试连；直接保存保留原密钥）'
              : '输入 Dify 聊天 App API Key (app-...)',
            toggleLabel: '聊天应用 API Key',
          }),
        ),
        chatDraft.editBaseUrlOpen
          ? el(
              'label',
              { className: 'dash-field' },
              el('span', { className: 'dash-field-label' }, 'Dify 访问地址 (Base URL，与知识库共用)'),
              el('input', {
                type: 'text',
                className: 'dash-input',
                'data-dify-input': 'chat_base_url',
                placeholder: DEFAULT_DIFY_BASE_URL,
                value: chatDraft.base_url || '',
                onInput: (e) => {
                  chatDraft.base_url = e.target.value;
                  syncModuleDirtyUi('chat');
                },
              }),
            )
          : null,
      ),
      el(
        'div',
        { className: 'dash-muted dify-shared-url-row' },
        sharedUrlSpan,
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm',
            'data-dify-action': 'toggle_chat_base_url',
            onClick: () => {
              chatDraft.editBaseUrlOpen = !chatDraft.editBaseUrlOpen;
              if (chatDraft.editBaseUrlOpen) {
                chatDraft.base_url = String(datasetDraft.base_url || savedCfg.base_url || DEFAULT_DIFY_BASE_URL);
              }
              draw();
            },
          },
          chatDraft.editBaseUrlOpen ? '收起地址编辑' : '修改地址',
        ),
      ),
      el(
        'div',
        { className: 'dify-module-foot' },
        el('div', { className: 'dify-module-foot-left' }, dirtyHint),
        el(
          'div',
          { className: 'dify-module-actions' },
          ready
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  disabled: Boolean(busyScope),
                  'data-dify-clear': 'chat',
                  onClick: () => void handleClearChatKey(),
                },
                clearing ? '清除中...' : '清除 Key',
              )
            : null,
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              disabled: Boolean(busyScope),
              'data-dify-test': 'chat',
              onClick: () => void handleTestChat(),
            },
            testing ? '测试中...' : [svgIcon('refresh', { size: 13 }), ' 测试问答连通'],
          ),
          saveBtn,
        ),
      ),
    );
  }

  function renderAnalyticsModule() {
    const dirty = isAnalyticsDirty();
    const saving = busyScope === 'analytics:save';
    const testing = busyScope === 'analytics:test';
    const clearing = busyScope === 'analytics:clear';
    const ready = Boolean(savedCfg.has_analytics_app_api_key);
    const dirtyHint = makeDirtyHint('analytics');
    const saveBtn = el(
      'button',
      {
        type: 'button',
        className: dirty ? 'dash-btn dash-btn-sm dash-btn-save-dirty' : 'dash-btn dash-btn-sm',
        disabled: Boolean(busyScope),
        'data-dify-save': 'analytics',
        onClick: () => void handleSaveAnalytics(),
      },
      saving ? '保存中...' : '保存分析配置',
    );
    moduleUiRefs.analytics = { saveBtn, dirtyHint };

    return el(
      'div',
      { className: 'dify-module-card', 'data-dify-module': 'analytics' },
      el(
        'div',
        { className: 'dify-module-head' },
        el(
          'div',
          null,
          el('div', { className: 'dify-module-title' }, '5. ', svgIcon('chart', { size: 14 }), ' Dify 店铺经营分析应用（支持 v3 自由测算 Agent + SSE 流式）'),
          el(
            'div',
            { className: 'dash-muted dify-module-desc' },
            '推荐在 Dify 导入新版单 Agent（app_v3_agent.yml）并挂载上方只读工具，再切换到「v3 自由测算 Agent」模式：后端仅传 <2KB 轻概览，由 Agent 按需回调按天走势、省市区、SKU 拆解与自由测算引擎，响应更快更灵活。',
          ),
        ),
        el(
          'span',
          { className: `dash-tag ${ready ? 'tag-ok' : 'tag-neutral'}` },
          ready
            ? `已启用 · ${savedCfg.analytics_mode === 'v3_agent' ? 'v3 Agent' : 'v2 兼容'} · ${savedCfg.analytics_app_api_key_masked}`
            : '未配置（内置 AI 兜底）',
        ),
      ),
      notices.analytics
        ? el('div', { className: `dash-notice ${notices.analytics.tone}`, style: { marginTop: '8px' } }, notices.analytics.text)
        : null,
      el(
        'div',
        { className: 'dash-form-grid', style: { marginTop: '10px' } },
        el(
          'label',
          { className: 'dash-field' },
          el(
            'span',
            { className: 'dash-field-label' },
            `Dify 经营分析 App API Key（${ready ? `已加密保存 ${savedCfg.analytics_app_api_key_masked}` : '独立于资料库问答 App Key'}）`,
          ),
          renderSecretKeyInput({
            modKey: 'analytics',
            draft: analyticsKeyDraft,
            dataInputName: 'analytics_app_api_key',
            placeholder: ready
              ? '已清空（测试将按空 Key 试连；直接保存保留原密钥）'
              : '输入「店铺经营分析」App API Key (app-...)',
            toggleLabel: '经营分析 API Key',
          }),
        ),
        el(
          'label',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, '上下文与工具编排模式'),
          el(
            'select',
            {
              className: 'dash-select',
              'data-dify-input': 'analytics_mode',
              value: analyticsDraft.analytics_mode || 'v2_fact_pack',
              onChange: (e) => {
                analyticsDraft.analytics_mode = e.target.value === 'v3_agent' ? 'v3_agent' : 'v2_fact_pack';
                syncModuleDirtyUi('analytics');
              },
            },
            el(
              'option',
              { value: 'v3_agent', selected: analyticsDraft.analytics_mode === 'v3_agent' },
              'v3 自由测算 Agent（推荐：L0 轻概览 + 工具回调 + SSE 流式）',
            ),
            el(
              'option',
              { value: 'v2_fact_pack', selected: analyticsDraft.analytics_mode !== 'v3_agent' },
              'v2 兼容模式（推送精简事实包，兼容旧版 14 节点 Chatflow）',
            ),
          ),
        ),
      ),
      el(
        'div',
        { className: 'dify-module-foot' },
        el('div', { className: 'dify-module-foot-left' }, dirtyHint),
        el(
          'div',
          { className: 'dify-module-actions' },
          ready
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  disabled: Boolean(busyScope),
                  'data-dify-clear': 'analytics',
                  onClick: () => void handleClearAnalyticsKey(),
                },
                clearing ? '清除中...' : '清除 Key',
              )
            : null,
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              disabled: Boolean(busyScope),
              'data-dify-test': 'analytics',
              onClick: () => void handleTestAnalytics(),
            },
            testing ? '测试中...' : [svgIcon('refresh', { size: 13 }), ' 测试分析连通'],
          ),
          saveBtn,
        ),
      ),
    );
  }

  function draw() {
    moduleUiRefs = {};

    replaceChildrenStable(
      wrap,
      el(
        'div',
        {
          className: 'dash-section-head',
          style: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px', flexWrap: 'wrap' },
        },
        el(
          'div',
          null,
          el('h2', { style: { margin: '0', fontSize: '16px' } }, svgIcon('sparkles', { size: 16 }), ' Dify 按品牌分库同步与统一问答配置'),
          el(
            'div',
            { className: 'dash-muted', style: { fontSize: '12px', marginTop: '4px' } },
            '按功能拆分独立保存与测试：联通哪一部分即可启用对应能力，无需一次性配齐所有密钥。',
          ),
        ),
      ),
      renderCapabilityBar(),
      notices.global
        ? el('div', { className: `dash-notice ${notices.global.tone}`, style: { marginTop: '10px' } }, notices.global.text)
        : null,
      el(
        'div',
        { className: 'dify-modules-stack' },
        renderMediaModule(),
        renderDatasetModule(),
        renderBrandsModule(),
        renderChatModule(),
        renderAnalyticsModule(),
      ),
    );
  }

  draw();
  void init();
  return wrap;
}

/**
 * 渲染 Dify 文本回答中的 Markdown 链接与可点击 URL（零 innerHTML）。
 * 若历史档案仍返回相对路径 /s/...，自动补全为 mediaBaseUrl 避免扩展页内 404。
 */
function renderRichDifyText(text, mediaBaseUrl = '') {
  const container = el('div', {
    style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflowWrap: 'anywhere', minWidth: '0', lineHeight: '1.65' },
  });
  const raw = String(text || '');
  const base = normalizeUrlCompare(mediaBaseUrl);
  const tokenRe = /\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/s\/[^\s)]+)\)|(https?:\/\/[^\s)<>]+)/g;
  let lastIdx = 0;
  let match;
  while ((match = tokenRe.exec(raw)) !== null) {
    if (match.index > lastIdx) {
      container.appendChild(document.createTextNode(raw.slice(lastIdx, match.index)));
    }
    const label = match[1] || match[3];
    const rawHref = match[2] || match[3];
    const href = rawHref.startsWith('/s/') && base ? `${base}${rawHref}` : rawHref;
    container.appendChild(
      el(
        'a',
        {
          href,
          target: '_blank',
          rel: 'noopener noreferrer',
          style: { color: 'var(--sp-primary)', textDecoration: 'underline' },
        },
        label,
      ),
    );
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < raw.length) {
    container.appendChild(document.createTextNode(raw.slice(lastIdx)));
  }
  return container;
}

/**
 * 独立 Dify 资料库问答面板（按品牌知识库查视频/图片下载链、使用说明与品牌资料）。
 */
export function renderDifyChatPanel({
  onAskDify,
  onAskDifyStream = null,
  onOpenAiSettings,
  chatStore,
  mediaBaseUrl = '',
} = {}) {
  const state = chatStore || { conversationId: '', messages: [], sending: false, error: '' };
  const wrap = el('div', { className: 'dash-card', style: { display: 'flex', flexDirection: 'column', flex: '1', minHeight: '0', gap: '12px' } });

  let activeAbort = null;
  let lastAssistantParts = null;

  const msgListEl = el('div', {
    style: { flex: '1', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '10px', padding: '4px 0' },
  });

  const statusBarEl = el('div', {
    className: 'dash-muted',
    style: { display: 'none', fontSize: '12px', alignItems: 'center', gap: '6px' },
  });

  const inputEl = el('textarea', {
    rows: '2',
    className: 'dash-input ana-textarea',
    'aria-label': '向品牌知识库提问',
    style: { flex: '1', minHeight: '44px', resize: 'vertical' },
    placeholder: '问知识库：例如「发我一下某型号的发布视频」「有没有该款商品的使用说明」（Enter 发送，Shift+Enter 换行）',
    onKeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) {
        e.preventDefault?.();
        void sendNow();
      }
    },
  });

  const stopBtn = el(
    'button',
    {
      type: 'button',
      className: 'dash-btn',
      style: { display: 'none' },
      onClick: () => stopStream(),
    },
    svgIcon('ban', { size: 13 }),
    ' 停止',
  );

  const sendBtn = el(
    'button',
    {
      type: 'button',
      className: 'dash-btn dash-btn-primary',
      onClick: () => void sendNow(),
    },
    '发送',
  );

  const headerEl = el(
    'div',
    { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
    el(
      'div',
      { style: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' } },
      el('strong', null, '品牌知识问答'),
      el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '查视频 / 图片下载链 / 使用说明 / 品牌资料'),
    ),
    el(
      'div',
      { style: { display: 'flex', gap: '6px' } },
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-sm',
          onClick: () => {
            if (activeAbort) stopStream();
            state.conversationId = '';
            state.messages = [];
            state.error = '';
            renderMessageList();
            syncControls();
          },
        },
        '新对话',
      ),
      el('button', { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => onOpenAiSettings?.() }, 'Dify 配置'),
    ),
  );

  const composerEl = el(
    'div',
    { style: { display: 'flex', gap: '8px', alignItems: 'flex-end' } },
    inputEl,
    stopBtn,
    sendBtn,
  );

  appendChildren(wrap, headerEl, msgListEl, statusBarEl, composerEl);

  function isNearBottom() {
    const sh = Number(msgListEl.scrollHeight || 0);
    const ch = Number(msgListEl.clientHeight || 0);
    const st = Number(msgListEl.scrollTop || 0);
    if (sh <= 0 || ch <= 0) return true;
    return sh - (st + ch) <= 80;
  }

  function scrollToBottomIfNear(shouldScroll) {
    if (!shouldScroll) return;
    const target = Number(msgListEl.scrollHeight || 0);
    if (typeof msgListEl.scrollTo === 'function') {
      try {
        msgListEl.scrollTo({ top: target, behavior: 'smooth' });
        return;
      } catch {
        // fallback to direct scrollTop assignment
      }
    }
    if (typeof msgListEl.scrollHeight === 'number') {
      msgListEl.scrollTop = target;
    }
  }

  function renderBubbleStatus(statusSlot, m) {
    clearNode(statusSlot);
    if (m.streaming && m.streamStatus) {
      statusSlot.appendChild(
        el('div', { className: 'ana-stream-pill' }, el('span', { className: 'ana-stream-dot' }), el('span', null, m.streamStatus)),
      );
    }
  }

  function renderBubbleContent(bodySlot, m) {
    clearNode(bodySlot);
    bodySlot.appendChild(renderRichDifyText(m.content || (m.streaming ? '' : '（无内容）'), mediaBaseUrl));
  }

  function renderBubbleTraces(traceSlot, m) {
    clearNode(traceSlot);
    if (Array.isArray(m.tool_traces) && m.tool_traces.length > 0) {
      traceSlot.appendChild(
        el(
          'div',
          { className: 'dify-trace-pills' },
          ...m.tool_traces.map((t) =>
            el('span', { className: 'dify-trace-pill' }, svgIcon('sliders', { size: 12 }), ` ${formatDifyToolName(t.tool)}`),
          ),
        ),
      );
    }
  }

  function createMessageBubble(m) {
    const statusSlot = el('div');
    const bodySlot = el('div');
    const traceSlot = el('div');
    const bubbleEl = el(
      'div',
      {
        style: {
          alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
          maxWidth: '88%',
          minWidth: '0',
          overflowWrap: 'anywhere',
          padding: '10px 14px',
          borderRadius: '10px',
          background: m.role === 'user' ? 'var(--sp-primary-soft)' : (m.isError ? 'var(--sp-danger-bg)' : 'var(--sp-surface-warm)'),
          border: '1px solid var(--sp-border-soft)',
          fontSize: '13.5px',
        },
      },
      statusSlot,
      bodySlot,
      traceSlot,
    );
    renderBubbleStatus(statusSlot, m);
    renderBubbleContent(bodySlot, m);
    renderBubbleTraces(traceSlot, m);
    return { msg: m, bubbleEl, statusSlot, bodySlot, traceSlot };
  }

  function updateAssistantBubble(parts, m, { status = false, content = false, traces = false, bg = false } = {}) {
    if (!parts) return;
    if (bg && parts.bubbleEl?.style) {
      parts.bubbleEl.style.background = m.isError ? 'var(--sp-danger-bg)' : 'var(--sp-surface-warm)';
    }
    if (status) renderBubbleStatus(parts.statusSlot, m);
    if (content) renderBubbleContent(parts.bodySlot, m);
    if (traces) renderBubbleTraces(parts.traceSlot, m);
  }

  function renderMessageList() {
    clearNode(msgListEl);
    lastAssistantParts = null;
    if (state.messages.length === 0) {
      msgListEl.appendChild(
        el(
          'div',
          { className: 'dash-muted', style: { padding: '24px 12px', textAlign: 'center' } },
          el('div', { style: { fontWeight: '600', marginBottom: '8px' } }, '品牌知识问答'),
          el('div', { style: { fontSize: '12.5px', marginBottom: '12px' } }, '基于已同步的品牌资料库，快速查找对应型号的视频、主图素材与使用说明。'),
          el(
            'div',
            { style: { display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap' } },
            el('button', { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => void sendNow('列出最近更新的商品使用说明') }, '查使用说明示例'),
            el('button', { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => void sendNow('有哪些商品带有主图或发布视频资料？') }, '查视频资料示例'),
            el('button', { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => onOpenAiSettings?.() }, '去配置知识库问答'),
          ),
        ),
      );
      return;
    }
    for (const m of state.messages) {
      const parts = createMessageBubble(m);
      msgListEl.appendChild(parts.bubbleEl);
      if (m.role === 'assistant') {
        lastAssistantParts = parts;
      }
    }
  }

  function syncControls() {
    if (stopBtn.style) {
      stopBtn.style.display = state.sending && activeAbort ? '' : 'none';
    }
    sendBtn.disabled = Boolean(state.sending);
    sendBtn.textContent = state.sending ? '流式生成中...' : '发送';

    clearNode(statusBarEl);
    const activeStatus = state.sending
      ? (lastAssistantParts?.msg?.streamStatus || '正在等待 Dify 响应…')
      : '';
    if (activeStatus) {
      if (statusBarEl.style) statusBarEl.style.display = 'flex';
      statusBarEl.appendChild(el('span', { className: 'ana-stream-dot' }));
      statusBarEl.appendChild(el('span', null, activeStatus));
    } else if (statusBarEl.style) {
      statusBarEl.style.display = 'none';
    }
  }

  function stopStream() {
    if (activeAbort) {
      try {
        activeAbort();
      } catch {
        // ignore
      }
      activeAbort = null;
    }
    const last = state.messages[state.messages.length - 1];
    if (last && last.streaming) {
      last.streaming = false;
      last.streamStatus = '';
      if (!last.content) last.content = '（已手动停止生成）';
      if (lastAssistantParts && lastAssistantParts.msg === last) {
        updateAssistantBubble(lastAssistantParts, last, { status: true, content: true });
      }
    }
    state.sending = false;
    syncControls();
  }

  async function sendNow(presetText = '') {
    const q = String(presetText || inputEl?.value || '').trim();
    if (!q || state.sending) return;
    if (inputEl) inputEl.value = '';
    const wasEmpty = state.messages.length === 0;
    const userMsg = { role: 'user', content: q };
    state.messages.push(userMsg);
    state.sending = true;
    state.error = '';

    if (typeof onAskDifyStream === 'function') {
      const assistantMsg = { role: 'assistant', content: '', streaming: true, streamStatus: '已连接，等待响应…', tool_traces: [] };
      state.messages.push(assistantMsg);
      if (wasEmpty) {
        renderMessageList();
      } else {
        msgListEl.appendChild(createMessageBubble(userMsg).bubbleEl);
        const parts = createMessageBubble(assistantMsg);
        msgListEl.appendChild(parts.bubbleEl);
        lastAssistantParts = parts;
      }
      const activeParts = lastAssistantParts;
      syncControls();
      scrollToBottomIfNear(true);
      try {
        await onAskDifyStream(
          {
            query: q,
            conversation_id: state.conversationId || '',
          },
          {
            onAbortHandle: (fn) => {
              activeAbort = fn;
              syncControls();
            },
            onEvent: (ev) => {
              if (!ev || typeof ev !== 'object') return;
              const near = isNearBottom();
              if (ev.type === 'status') {
                assistantMsg.streamStatus = formatStreamStatusEvent(ev);
                updateAssistantBubble(activeParts, assistantMsg, { status: true });
                syncControls();
                scrollToBottomIfNear(near);
              } else if (ev.type === 'tool_trace') {
                assistantMsg.tool_traces.push(ev);
                updateAssistantBubble(activeParts, assistantMsg, { traces: true });
                scrollToBottomIfNear(near);
              } else if (ev.type === 'delta') {
                assistantMsg.content += String(ev.text || '');
                assistantMsg.streamStatus = '流式回复中…';
                updateAssistantBubble(activeParts, assistantMsg, { status: true, content: true });
                syncControls();
                scrollToBottomIfNear(near);
              } else if (ev.type === 'replace') {
                assistantMsg.content = String(ev.text || '');
                updateAssistantBubble(activeParts, assistantMsg, { content: true });
                scrollToBottomIfNear(near);
              } else if (ev.type === 'done') {
                if (ev.conversation_id) state.conversationId = ev.conversation_id;
                if (ev.answer) assistantMsg.content = ev.answer;
                if (Array.isArray(ev.tool_traces) && ev.tool_traces.length) {
                  assistantMsg.tool_traces = ev.tool_traces;
                }
                assistantMsg.streaming = false;
                assistantMsg.streamStatus = '';
                updateAssistantBubble(activeParts, assistantMsg, { status: true, content: true, traces: true });
                syncControls();
                scrollToBottomIfNear(near);
              }
            },
          },
        );
        if (!assistantMsg.content) assistantMsg.content = '（Dify 未返回文本内容）';
        assistantMsg.streaming = false;
        assistantMsg.streamStatus = '';
        updateAssistantBubble(activeParts, assistantMsg, { status: true, content: true, traces: true });
      } catch (err) {
        state.error = err?.message || String(err);
        assistantMsg.content = `调用 Dify 失败：${state.error}`;
        assistantMsg.isError = true;
        assistantMsg.streaming = false;
        assistantMsg.streamStatus = '';
        updateAssistantBubble(activeParts, assistantMsg, { status: true, content: true, bg: true });
      } finally {
        activeAbort = null;
        state.sending = false;
        syncControls();
        scrollToBottomIfNear(isNearBottom());
      }
      return;
    }

    if (wasEmpty) {
      renderMessageList();
    } else {
      msgListEl.appendChild(createMessageBubble(userMsg).bubbleEl);
    }
    syncControls();
    scrollToBottomIfNear(true);
    try {
      const res = await onAskDify({
        query: q,
        conversation_id: state.conversationId || '',
      });
      if (res?.conversation_id) state.conversationId = res.conversation_id;
      const replyMsg = {
        role: 'assistant',
        content: res?.answer || '（Dify 未返回文本内容）',
      };
      state.messages.push(replyMsg);
      const parts = createMessageBubble(replyMsg);
      msgListEl.appendChild(parts.bubbleEl);
      lastAssistantParts = parts;
    } catch (err) {
      state.error = err?.message || String(err);
      const errMsg = {
        role: 'assistant',
        content: `调用 Dify 失败：${state.error}`,
        isError: true,
      };
      state.messages.push(errMsg);
      const parts = createMessageBubble(errMsg);
      msgListEl.appendChild(parts.bubbleEl);
      lastAssistantParts = parts;
    } finally {
      state.sending = false;
      syncControls();
      scrollToBottomIfNear(isNearBottom());
    }
  }

  renderMessageList();
  syncControls();
  return wrap;
}
