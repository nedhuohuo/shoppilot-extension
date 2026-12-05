/**
 * 推广数据半自动采集控制器（无 UI、无 chrome.* 直接依赖，全部依赖注入，可 Node 单测）。
 *
 * 流程：识别店铺 + 报表 → 向本地服务查询「资料库已覆盖情况 → 建议采集范围」→
 * 用户在平台页面选好日期后点「采集当前页」（可多页累积）→ 本地服务试算（dry run：新增 / 更新 / 跳过已结算）
 * → 用户点「确认入库」才真正落盘。全程不主动调用平台接口、不翻页、不点击平台按钮。
 */

import { MSG } from '../../shared/protocol.js';
import {
  BUILD_ERRORS,
  buildRecordsFromTable,
  extractFromCaptures,
  inferEntityKindFromHeaders,
  mergeRecords,
  summarizeRecordDates,
} from '../../shared/promo/record_builder.js';
import { PROMO_RISK_SHOP_KEY, getPromoSpec, listPromoSpecs, resolvePromoSpec } from '../../shared/promo/page_specs.js';
import { computeScopeProgress } from '../../shared/promo/scope_view.js';
import { hasShopIdentity } from './shop_context.js';

export const PROMO_STATES = Object.freeze({
  IDLE: 'idle',
  READY: 'ready',
  EXTRACTING: 'extracting',
  PREVIEWING: 'previewing',
  SUBMITTING: 'submitting',
  DONE: 'done',
  BLOCKED: 'blocked',
  ERROR: 'error',
});

const BUILD_ERROR_TEXT = Object.freeze({
  [BUILD_ERRORS.EMPTY]: '未在页面上找到推广报表表格：请先打开报表并等待数据加载完成',
  [BUILD_ERRORS.NO_METRICS]: '表格中没有可识别的推广指标列（展现 / 点击 / 花费 / 成交等）',
  [BUILD_ERRORS.NEED_DATE]: '当前表格没有「日期」列：请切换为分日视图；若当前确为单日数据，请在下方填写该统计日期',
  [BUILD_ERRORS.NEED_ENTITY]: '当前表格缺少计划 / 商品名称或 ID 列，与所选报表不一致：请切换报表或调整列设置',
});

function unwrap(resp) {
  if (resp && resp.ok === true) return { ok: true, data: resp.data };
  return { ok: false, error: String(resp?.error || '后台无响应') };
}

export function createPromoCollector({
  platform,
  sendMessage,
  readPage,
  readCaptures = null,
  onStateChange = () => {},
  initialShop = null,
  initialSpecId = '',
}) {
  if (!platform) throw new Error('createPromoCollector 需要 platform');
  const firstSpec = getPromoSpec(initialSpecId) || listPromoSpecs(platform)[0];
  const state = {
    status: PROMO_STATES.IDLE,
    platform,
    specId: firstSpec?.id || '',
    specReason: initialSpecId ? 'preferred' : 'default',
    manualSpec: Boolean(getPromoSpec(initialSpecId)),
    shop: initialShop || { shop_id: '', shop_name: '', source: 'none' },
    plan: null,
    planLoading: false,
    buffer: [],
    captureCount: 0,
    strategies: new Set(),
    lastExtract: null,
    preview: null,
    result: null,
    error: '',
    needDate: false,
    fallbackDate: '',
    mode: 'incremental',
    captureEnabled: false,
  };
  let planSeq = 0;
  let previewSeq = 0;
  let collecting = false;

  const emit = () => {
    try {
      onStateChange(getState());
    } catch {
      // UI 异常不影响控制器
    }
  };

  function getState() {
    const spec = getPromoSpec(state.specId);
    return {
      ...state,
      strategies: [...state.strategies],
      spec,
      bufferDates: summarizeRecordDates(state.buffer),
      progress: computeScopeProgress(state.plan?.scope, state.buffer),
    };
  }

  function set(patch) {
    Object.assign(state, patch);
    emit();
  }

  function currentEntityKind() {
    return getPromoSpec(state.specId)?.entityKind || 'account';
  }

  function resetBuffer() {
    previewSeq += 1;
    state.buffer = [];
    state.captureCount = 0;
    state.strategies = new Set();
    state.preview = null;
    state.lastExtract = null;
    state.result = null;
    // 递增 previewSeq 会丢弃在途试算结果，必须同步退出 PREVIEWING 防止状态机永久卡死
    if (state.status === PROMO_STATES.DONE || state.status === PROMO_STATES.PREVIEWING) {
      state.status = PROMO_STATES.READY;
    }
  }

  async function refreshPlan() {
    if (!state.specId) return null;
    const seq = ++planSeq;
    set({ planLoading: true });
    const resp = unwrap(
      await sendMessage({
        type: MSG.PROMO_PLAN,
        payload: {
          platform,
          dataset: state.specId,
          shop_id: state.shop.shop_id,
          shop_name: state.shop.shop_name,
        },
      }),
    );
    // 忽略被更晚切店/切表覆盖的过期响应，防止旧店铺数据污染新店铺状态
    if (seq !== planSeq) return null;
    if (!resp.ok) {
      set({
        planLoading: false,
        plan: null,
        error: state.status === PROMO_STATES.BLOCKED ? state.error : `采集范围计算失败：${resp.error}`,
      });
      return null;
    }
    set({
      planLoading: false,
      plan: resp.data,
      status: state.status === PROMO_STATES.IDLE ? PROMO_STATES.READY : state.status,
      error: state.status === PROMO_STATES.IDLE ? '' : state.error,
    });
    return resp.data;
  }

  async function setSpec(specId, { manual = true } = {}) {
    const spec = getPromoSpec(specId);
    if (!spec || spec.platform !== platform) return;
    if (spec.id !== state.specId) resetBuffer();
    set({ specId: spec.id, manualSpec: manual, specReason: manual ? 'preferred' : state.specReason, needDate: false });
    await refreshPlan();
  }

  async function setShop(shop) {
    const prevHadShop = hasShopIdentity(state.shop);
    const next = {
      shop_id: String(shop?.shop_id || '').trim(),
      shop_name: String(shop?.shop_name || '').trim(),
      source: shop?.source || 'manual',
    };
    const changed = next.shop_id !== state.shop.shop_id || next.shop_name !== state.shop.shop_name;
    // 仅在「已确认店铺 A → 切换为不同店铺 B」时清空缓冲以防跨店混存；
    // 从「未识别」首次确认当前页归属时保留已缓冲数据，刷新范围后自动试算。
    if (changed && prevHadShop) resetBuffer();
    else if (changed) {
      previewSeq += 1;
      state.preview = null;
      if (state.status === PROMO_STATES.PREVIEWING) state.status = PROMO_STATES.READY;
    }
    const isBlocked = state.status === PROMO_STATES.BLOCKED;
    set({
      shop: next,
      status: state.status === PROMO_STATES.ERROR ? PROMO_STATES.READY : state.status,
      error: isBlocked ? state.error : '',
    });
    const plan = await refreshPlan();
    // 首次确认店铺或范围恢复后重试保存同一店铺时，若缓冲已有数据且未熔断则自动补跑试算
    if (
      plan &&
      state.status !== PROMO_STATES.BLOCKED &&
      hasShopIdentity(state.shop) &&
      state.shop.shop_id === next.shop_id &&
      state.shop.shop_name === next.shop_name &&
      state.buffer.length &&
      !state.preview
    ) {
      await preview();
    }
  }

  function setFallbackDate(value) {
    set({ fallbackDate: String(value || '').trim() });
  }

  function setMode(mode) {
    set({ mode: mode === 'overwrite' ? 'overwrite' : 'incremental', preview: null });
  }

  function setCaptureEnabled(enabled) {
    set({ captureEnabled: Boolean(enabled) });
  }

  function block(reason) {
    set({ status: PROMO_STATES.BLOCKED, error: String(reason || '命中风控，已熔断暂停') });
  }

  async function checkRiskBreak() {
    const resp = unwrap(await sendMessage({ type: MSG.RISK_GET_STATE }));
    const brk = resp.ok ? resp.data?.breaks?.[PROMO_RISK_SHOP_KEY(platform)] : null;
    if (brk?.broken) {
      block(brk.reason || '全局风控熔断中，请人工处理后在侧边栏解除');
      return true;
    }
    return false;
  }

  function ingestPayload(dryRun) {
    const spec = getPromoSpec(state.specId);
    const strategies = [...state.strategies];
    return {
      platform,
      dataset: state.specId,
      shop: { shop_id: state.shop.shop_id, shop_name: state.shop.shop_name },
      mode: state.mode,
      dry_run: dryRun,
      strategy: strategies.length > 1 ? 'mixed' : strategies[0] || 'dom_table',
      page: {
        url: state.lastExtract?.url || '',
        title: state.lastExtract?.title || '',
        spec_id: spec?.id || '',
        headers: state.lastExtract?.headers || [],
        unmapped_headers: state.lastExtract?.unmappedHeaders || [],
      },
      records: state.buffer,
    };
  }

  async function preview() {
    if (state.status === PROMO_STATES.BLOCKED || !state.buffer.length) return null;
    if (!hasShopIdentity(state.shop)) {
      set({ status: PROMO_STATES.READY, error: '请先确认当前店铺（自动识别失败时手动填写店铺名），数据将按店铺分别存放' });
      return null;
    }
    const seq = ++previewSeq;
    set({ status: PROMO_STATES.PREVIEWING });
    const resp = unwrap(await sendMessage({ type: MSG.PROMO_INGEST, payload: ingestPayload(true) }));
    // 试算期间若发生切店清空或风控熔断，直接丢弃过期试算结果
    if (seq !== previewSeq || state.status === PROMO_STATES.BLOCKED) return null;
    if (!resp.ok) {
      set({ status: PROMO_STATES.ERROR, error: `入库试算失败：${resp.error}` });
      return null;
    }
    set({ status: PROMO_STATES.READY, preview: resp.data, error: '' });
    return resp.data;
  }

  /** 采集当前页：读取页面表格（或已开启的被动接口捕获），累积到本地缓冲后自动试算。 */
  async function collectCurrentPage() {
    if (
      collecting ||
      [PROMO_STATES.BLOCKED, PROMO_STATES.EXTRACTING, PROMO_STATES.PREVIEWING, PROMO_STATES.SUBMITTING].includes(state.status)
    ) {
      return null;
    }
    collecting = true;
    try {
      if (await checkRiskBreak()) return null;
      if (state.status === PROMO_STATES.BLOCKED) return null;
      set({ status: PROMO_STATES.EXTRACTING, error: '', result: null });

      let page;
      try {
        page = (await readPage()) || {};
      } catch (err) {
        if (state.status === PROMO_STATES.BLOCKED) return null;
        set({ status: PROMO_STATES.ERROR, error: `读取页面失败：${err?.message || err}` });
        return null;
      }
      if (state.status === PROMO_STATES.BLOCKED) return null;
      const headers = page.table?.headers || [];
      // 表头可识别粒度时自动纠正报表选择（用户手动选择时仅提示，不强改）
      const inferredKind = inferEntityKindFromHeaders(headers);
      const resolved = resolvePromoSpec(page.url, {
        headers,
        preferredSpecId: state.manualSpec ? state.specId : '',
      });
      let specWarning = '';
      if (resolved.spec && resolved.spec.id !== state.specId) {
        if (!state.manualSpec || resolved.reason === 'headers') {
          if (state.buffer.length) resetBuffer();
          state.specId = resolved.spec.id;
          state.specReason = resolved.reason;
          state.manualSpec = false;
          await refreshPlan();
          if (state.status === PROMO_STATES.BLOCKED) return null;
        }
      } else if (state.manualSpec && inferredKind && inferredKind !== currentEntityKind()) {
        specWarning = '表头看起来与所选报表不一致，请确认报表类型';
      }

      const entityKind = currentEntityKind();
      const fallbackYear = Number(String(state.plan?.scope?.today || '').slice(0, 4)) || new Date().getFullYear();
      const dom = page.table
        ? buildRecordsFromTable(page.table, { entityKind, fallbackDate: state.fallbackDate, fallbackYear })
        : { records: [], error: BUILD_ERRORS.EMPTY, headers: [], unmappedHeaders: [], mappedMetrics: {}, warnings: [] };

      let net = null;
      if (state.captureEnabled && typeof readCaptures === 'function') {
        try {
          net = extractFromCaptures(await readCaptures(), { entityKind });
        } catch {
          net = null;
        }
      }
      if (state.status === PROMO_STATES.BLOCKED) return null;

      let chosen = null;
      let strategy = 'dom_table';
      if (!dom.error && dom.records.length) chosen = dom;
      if (net && net.records.length && (!chosen || net.records.length > chosen.records.length)) {
        chosen = net;
        strategy = 'network_json';
      }
      if (!chosen) {
        set({
          status: PROMO_STATES.READY,
          needDate: dom.error === BUILD_ERRORS.NEED_DATE,
          error: BUILD_ERROR_TEXT[dom.error] || '当前页没有可入库的推广数据行',
          lastExtract: {
            url: page.url,
            title: page.title,
            headers: dom.headers || headers,
            unmappedHeaders: dom.unmappedHeaders || [],
            mappedMetrics: dom.mappedMetrics || {},
            warnings: dom.warnings || [],
            rowCount: 0,
            strategy,
          },
        });
        return null;
      }

      const merged = mergeRecords(state.buffer, chosen.records, entityKind);
      state.buffer = merged.records;
      state.captureCount += 1;
      state.strategies.add(strategy);
      state.needDate = false;
      state.lastExtract = {
        url: page.url,
        title: page.title,
        headers: chosen.headers,
        unmappedHeaders: chosen.unmappedHeaders,
        mappedMetrics: chosen.mappedMetrics,
        warnings: [...(chosen.warnings || []), ...(specWarning ? [specWarning] : [])],
        rowCount: chosen.records.length,
        added: merged.added,
        skippedRows: chosen.skippedRows || 0,
        strategy,
        source: chosen.source || null,
      };
      emit();
      await preview();
      return getState();
    } finally {
      collecting = false;
    }
  }

  async function submit() {
    if (!state.buffer.length) {
      set({ error: '缓冲区为空：请先点击「采集当前页」' });
      return null;
    }
    if (!hasShopIdentity(state.shop)) {
      set({ error: '请先确认当前店铺后再入库' });
      return null;
    }
    if (await checkRiskBreak()) return null;
    set({ status: PROMO_STATES.SUBMITTING, error: '' });
    const resp = unwrap(await sendMessage({ type: MSG.PROMO_INGEST, payload: ingestPayload(false) }));
    if (!resp.ok) {
      set({ status: PROMO_STATES.ERROR, error: `入库失败：${resp.error}` });
      return null;
    }
    resetBuffer();
    const nextPlan = resp.data?.plan
      ? { ...(state.plan || {}), ...resp.data.plan, shop: resp.data.shop, shop_known: true }
      : state.plan;
    set({ status: PROMO_STATES.DONE, result: resp.data, plan: nextPlan });
    return resp.data;
  }

  function clearBuffer() {
    resetBuffer();
    set({ status: PROMO_STATES.READY, error: '', result: null });
  }

  function resetBlocked() {
    set({ status: PROMO_STATES.READY, error: '' });
  }

  return {
    getState,
    refreshPlan,
    setSpec,
    setShop,
    setFallbackDate,
    setMode,
    setCaptureEnabled,
    collectCurrentPage,
    preview,
    submit,
    clearBuffer,
    block,
    resetBlocked,
  };
}
