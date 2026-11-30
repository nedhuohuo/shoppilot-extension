/**
 * 侧边栏「推广数据采集向导」卡片（纯渲染组件，依赖注入回调，可 Node 单测）。
 *
 * 支持：
 * - 自动读取当前推广页店铺名（如多多招财右上角）并允许下拉切换已登记店铺或手动输入新店铺；
 * - 展示当前店铺每张推广报表在资料库的覆盖情况与建议采集范围；
 * - 方案 A 报表导入：直接选择/拖入官方导出的 .xlsx / .csv → 试算每张 Sheet 的新增/更新/跳过 → 人工确认入库。
 */

import { el } from '../shared/dom_primitives.js';
import { buildPromoFlow, getPromoPlatform, getPromoSpec } from '../shared/promo/page_specs.js';
import { buildDatasetStatusView, formatRange, summarizeActionPlan } from '../shared/promo/scope_view.js';

export const PROMO_GUIDE_PLATFORMS = Object.freeze([
  { key: 'tb', label: '淘宝/天猫' },
  { key: 'pdd', label: '拼多多' },
]);

export const MANUAL_SHOP_OPTION = '__manual__';
export const DETECTED_SHOP_OPTION = '__detected__';

export function createPromoGuideState(overrides = {}) {
  return {
    platform: 'tb',
    shopKey: '',
    shopMode: 'auto', // 'auto' | 'existing' | 'manual'
    detectedShop: null, // { shop_id, shop_name, source }
    manualShopName: '',
    loading: false,
    error: '',
    data: null,
    expandedSpecId: '',
    importFile: null, // { filename, fileBase64, contentType }
    importMode: 'incremental', // 'incremental' | 'overwrite'
    importLoading: false,
    importError: '',
    importPreview: null,
    importResult: null,
    ...overrides,
  };
}

/** 根据当前选择模式解析提交给后端的店铺参数。 */
export function resolveGuideShopSelection(guideState) {
  const g = guideState || {};
  if (g.shopMode === 'manual') {
    const name = String(g.manualShopName || '').trim();
    return name ? { shop_name: name, shop_id: '', shop_key: '', source: 'manual' } : null;
  }
  if (g.shopKey) {
    const known = (g.data?.shops || []).find((s) => s.shop_key === g.shopKey);
    return {
      shop_key: g.shopKey,
      shop_id: known?.shop_id || '',
      shop_name: known?.shop_name || '',
      source: 'existing',
    };
  }
  if (g.detectedShop && (g.detectedShop.shop_name || g.detectedShop.shop_id)) {
    return {
      shop_key: '',
      shop_id: String(g.detectedShop.shop_id || '').trim(),
      shop_name: String(g.detectedShop.shop_name || '').trim(),
      source: 'dom',
    };
  }
  return null;
}

function pillClassForTone(tone) {
  if (tone === 'warn') return 'warn';
  if (tone === 'success') return 'ok';
  return '';
}

function renderActionSummary(datasets, { platformMeta, today }) {
  if (!datasets.length) return null;
  const action = summarizeActionPlan({
    datasets,
    today,
    importRecommended: Boolean(platformMeta?.importRecommended),
  });
  const details = [];
  if (action.targetText) details.push(action.targetText);
  if (action.missingDays > 0) {
    details.push(`缺失 ${action.missingDays} 天：${action.missingRanges.slice(0, 4).map((r) => formatRange(r)).join('、')}`);
  }
  if (action.staleDays > 0) {
    details.push(`待刷新 ${action.staleDays} 天：${action.staleRanges.slice(0, 4).map((r) => formatRange(r)).join('、')}`);
  }
  if (!action.copyDateText && action.freshUnsettledDays > 0) {
    details.push(`${action.freshUnsettledDays} 天仍在 ${action.settleDays} 天结算期内，今日已更新，次日可再刷新`);
  }
  if (action.backfillHint) details.push(`可选补历史：${action.backfillHint}`);
  if (action.otherDatasetsNote) details.push(action.otherDatasetsNote);
  return el(
    'div',
    { className: `sp-promo-summary tone-${action.tone}` },
    el(
      'div',
      { className: 'sp-card-title-row' },
      el('span', { className: `sp-promo-verdict tone-${action.tone}` }, action.verdictText || '采集状态'),
      el('span', { className: `sp-pill ${pillClassForTone(action.tone)}` }, action.badgeText),
    ),
    el('div', { className: 'sp-promo-summary-main' }, action.headline),
    ...details.map((d) => el('div', { className: 'sp-muted' }, d)),
  );
}

function renderFlowChain(flow) {
  const chain = [];
  flow.forEach((s, i) => {
    if (i > 0) chain.push(el('span', { className: 'sp-flow-arrow' }, '→'));
    chain.push(el('span', { className: 'sp-flow-step', title: s.detail }, `${i + 1} ${s.title}`));
  });
  return el(
    'div',
    { className: 'sp-promo-steps' },
    el('div', { className: 'sp-flow' }, ...chain),
    ...flow.map((s, i) => el('div', { className: 'sp-muted' }, `${i + 1} ${s.title}：${s.detail}`)),
  );
}

function formatRowNeedLine(v) {
  if (v.need.hasAction && v.need.recommended) {
    const rec = v.need.recommended;
    const span = `${rec.start} ~ ${rec.end}`;
    const detailParts = [];
    if (v.need.missingDays) detailParts.push(`缺 ${v.need.missingDays} 天`);
    if (v.need.staleDays) detailParts.push(`待刷新 ${v.need.staleDays} 天`);
    const suffix = detailParts.length ? `（${detailParts.join(' · ')}）` : rec.days ? `（${rec.days} 天）` : '';
    return `需要：建议 ${span}${suffix}`;
  }
  if (v.need.freshUnsettledDays > 0) {
    return `需要：今日已最新（${v.need.freshUnsettledDays} 天在 ${v.settleDays} 天结算期内，次日可刷新）`;
  }
  return '需要：已最新，无需采集';
}

function renderDatasetRow(item, { guideState, today, onOpenPage, onToggleSteps }) {
  const ds = item.dataset || {};
  const v = buildDatasetStatusView(item, { today });
  const spec = getPromoSpec(ds.dataset_id);
  const expanded = guideState.expandedSpecId === ds.dataset_id;
  const needLine = formatRowNeedLine(v);
  return el(
    'div',
    { className: 'sp-promo-row', dataset: { specId: ds.dataset_id } },
    el(
      'div',
      { className: 'sp-card-title-row' },
      el('span', { className: 'sp-item-title' }, v.label),
      el('span', { className: `sp-pill ${pillClassForTone(v.pill.tone)}` }, v.pill.text),
    ),
    el('div', { className: 'sp-promo-meta' }, `已有：${v.have.headline}`),
    v.have.hasData ? el('div', { className: 'sp-muted' }, v.have.breakdown) : null,
    v.have.gapsText ? el('div', { className: 'sp-promo-gap' }, v.have.gapsText) : null,
    el('div', { className: 'sp-muted' }, needLine),
    expanded
      ? renderFlowChain(buildPromoFlow(guideState.platform))
      : null,
    el(
      'div',
      { className: 'sp-ai-row' },
      el(
        'button',
        {
          type: 'button',
          className: 'sp-btn sp-btn-sm',
          disabled: !spec,
          onClick: () => onOpenPage(ds.dataset_id),
        },
        guideState.platform === 'pdd' ? '打开报表下载页' : '打开报表页',
      ),
      el(
        'button',
        { type: 'button', className: 'sp-btn sp-btn-sm', onClick: () => onToggleSteps(expanded ? '' : ds.dataset_id) },
        expanded ? '收起流程' : '采集流程',
      ),
    ),
  );
}

function renderImportBox(
  guideState,
  { shopSelection, onPickFile, onConfirmImport, onClearImport, onImportModeChange },
) {
  const fileInput = el('input', {
    type: 'file',
    accept: '.xlsx,.csv',
    style: { display: 'none' },
    onChange: (e) => {
      const f = e.target?.files?.[0];
      if (f) onPickFile(f);
      if (e.target) e.target.value = '';
    },
  });

  const pv = guideState.importPreview;
  const res = guideState.importResult;
  const busy = Boolean(guideState.importLoading);
  const shopLabel = shopSelection
    ? shopSelection.shop_name || shopSelection.shop_id || shopSelection.shop_key
    : '';

  const dropZone = el(
    'div',
    {
      className: 'sp-promo-import-zone',
      onDragover: (e) => e.preventDefault?.(),
      onDrop: (e) => {
        e.preventDefault?.();
        const f = e.dataTransfer?.files?.[0];
        if (f) onPickFile(f);
      },
    },
    fileInput,
    el(
      'div',
      { className: 'sp-card-title-row' },
      el('span', { className: 'sp-item-title' }, '导入官方报表 (.xlsx / .csv)'),
      el(
        'button',
        {
          type: 'button',
          className: 'sp-btn sp-btn-primary sp-btn-sm',
          disabled: busy,
          onClick: () => fileInput.click?.(),
        },
        busy ? '解析中…' : '选择文件',
      ),
    ),
    el(
      'div',
      { className: 'sp-muted' },
      shopLabel
        ? guideState.platform === 'pdd'
          ? `当前归属店铺：${shopLabel}（可拖入「报表下载」导出的 .xlsx，1 个文件同时入库汇总 + 商品分日）`
          : `当前归属店铺：${shopLabel}（可拖入导出的 .xlsx / .csv 报表文件，试算确认后入库）`
        : '请先在上方确认或输入店铺名称，再选择或拖入 .xlsx / .csv 报表文件',
    ),
  );

  let statusNode = null;
  if (guideState.importError) {
    statusNode = el('div', { className: 'sp-notice err' }, guideState.importError);
  } else if (res) {
    const t = res.totals || {};
    const resShop = res.shop?.shop_name || res.shop?.shop_id || '';
    statusNode = el(
      'div',
      { className: 'sp-notice ok' },
      el(
        'div',
        null,
        `入库完成${resShop ? `（${resShop}）` : ''}：新增 ${t.inserted ?? 0} 行 · 更新 ${t.updated ?? 0} 行 · 跳过已结算 ${t.skipped_settled ?? 0} 行`,
      ),
      ...(res.sheets || []).map((s) =>
        el(
          'div',
          { className: 'sp-muted' },
          `${s.dataset_label}：+${s.summary?.inserted ?? 0} / 更新 ${s.summary?.updated ?? 0}`,
        ),
      ),
    );
  } else if (pv) {
    const t = pv.totals || {};
    const pvShop = pv.shop?.shop_name || pv.shop?.shop_id || '';
    statusNode = el(
      'div',
      { className: 'sp-promo-preview' },
      el(
        'div',
        { className: 'sp-item-title' },
        `试算结果${pv.filename ? ` · ${pv.filename}` : ''}${pvShop ? `（${pvShop}）` : ''}`,
      ),
      ...(pv.sheets || []).map((s) =>
        el(
          'div',
          { className: 'sp-muted' },
          `${s.dataset_label}：新增 ${s.summary?.would_insert ?? 0} · 更新 ${s.summary?.would_update ?? 0} · 跳过 ${s.summary?.skipped_settled ?? 0}`,
        ),
      ),
      el(
        'label',
        { className: 'sp-promo-check' },
        el('input', {
          type: 'checkbox',
          checked: guideState.importMode === 'overwrite',
          onChange: (e) => onImportModeChange(e.target.checked ? 'overwrite' : 'incremental'),
        }),
        '覆盖已结算历史数据',
      ),
      el(
        'div',
        { className: 'sp-ai-row' },
        el(
          'button',
          {
            type: 'button',
            className: 'sp-btn sp-btn-primary sp-btn-sm',
            disabled: busy || !t.accepted,
            onClick: () => onConfirmImport(),
          },
          busy ? '入库中…' : `确认入库 ${t.accepted ?? 0} 行`,
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'sp-btn sp-btn-sm',
            disabled: busy,
            onClick: () => onClearImport(),
          },
          '取消',
        ),
      ),
    );
  }

  return el('div', { className: 'sp-promo-import' }, dropZone, statusNode);
}

export function renderPromoGuideCard({
  guideState,
  connected = true,
  isOnPromoPage = false,
  onPlatformChange = () => {},
  onShopChange = () => {},
  onManualShopNameChange = () => {},
  onManualShopCommit = () => {},
  onOpenPage = () => {},
  onToggleSteps = () => {},
  onRefresh = () => {},
  onPickFile = () => {},
  onConfirmImport = () => {},
  onClearImport = () => {},
  onImportModeChange = () => {},
}) {
  const data = guideState.data;
  const platformMeta = getPromoPlatform(guideState.platform);
  const shops = Array.isArray(data?.shops) ? data.shops : [];
  const datasets = Array.isArray(data?.datasets) ? data.datasets : [];
  const detectedName = String(guideState.detectedShop?.shop_name || '').trim();
  const detectedMatchesExisting = detectedName && shops.some((s) => s.shop_name === detectedName);
  const shopSelection = resolveGuideShopSelection(guideState);

  let selectedValue = '';
  if (guideState.shopMode === 'manual') {
    selectedValue = MANUAL_SHOP_OPTION;
  } else if (guideState.shopKey) {
    selectedValue = guideState.shopKey;
  } else if (detectedName) {
    selectedValue = DETECTED_SHOP_OPTION;
  }

  const options = [];
  if (detectedName && !detectedMatchesExisting) {
    options.push(
      el(
        'option',
        { value: DETECTED_SHOP_OPTION, selected: selectedValue === DETECTED_SHOP_OPTION },
        `${detectedName}（当前页自动识别）`,
      ),
    );
  }
  if (!options.length && !shops.length) {
    options.push(
      el('option', { value: '', selected: selectedValue === '' }, '尚无已采集店铺（首次采集）'),
    );
  }
  for (const s of shops) {
    const isDetected = detectedName && s.shop_name === detectedName;
    const label = `${s.shop_name || s.shop_id || s.shop_key}${isDetected ? '（当前页自动识别）' : ''}`;
    options.push(el('option', { value: s.shop_key, selected: selectedValue === s.shop_key }, label));
  }
  options.push(
    el('option', { value: MANUAL_SHOP_OPTION, selected: selectedValue === MANUAL_SHOP_OPTION }, '+ 手动输入店铺名称…'),
  );

  const shopSelect = el(
    'select',
    {
      className: 'sp-select',
      'aria-label': '推广店铺',
      onChange: (e) => onShopChange(e.target.value),
    },
    ...options,
  );

  const manualRow =
    guideState.shopMode === 'manual'
      ? el(
          'div',
          { className: 'sp-search-row' },
          el('input', {
            type: 'text',
            className: 'sp-input',
            placeholder: '输入店铺名称（如：千万里户外运动）',
            value: guideState.manualShopName || '',
            onInput: (e) => onManualShopNameChange(e.target.value),
          }),
          el(
            'button',
            { type: 'button', className: 'sp-btn sp-btn-sm', onClick: () => onManualShopCommit() },
            '应用',
          ),
        )
      : null;

  let body;
  if (!connected) {
    body = el('div', { className: 'sp-muted' }, '连接后端服务后显示各店铺推广数据覆盖与建议采集范围。');
  } else if (guideState.loading && !data) {
    body = el('div', { className: 'sp-muted' }, '正在读取资料库覆盖情况…');
  } else if (guideState.error) {
    body = el('div', { className: 'sp-notice err' }, guideState.error);
  } else {
    const today = data?.today || '';
    body = el(
      'div',
      { className: 'sp-list' },
      renderActionSummary(datasets, { platformMeta, today }),
      ...datasets.map((item) => renderDatasetRow(item, { guideState, today, onOpenPage, onToggleSteps })),
    );
  }

  return el(
    'section',
    { className: 'sp-card', 'data-card': 'promo-guide' },
    el(
      'div',
      { className: 'sp-card-title-row' },
      el('span', { className: 'sp-card-title' }, '📈 推广数据采集向导'),
      el('span', { className: `sp-pill ${isOnPromoPage ? 'ok' : ''}` }, isOnPromoPage ? '当前在推广页' : '半自动 · 按店铺存放'),
    ),
    el(
      'div',
      { className: 'sp-seg-tabs' },
      ...PROMO_GUIDE_PLATFORMS.map((p) =>
        el(
          'button',
          {
            type: 'button',
            className: `sp-seg-tab ${guideState.platform === p.key ? 'is-active' : ''}`,
            onClick: () => onPlatformChange(p.key),
          },
          p.label,
        ),
      ),
    ),
    el(
      'div',
      { className: 'sp-search-row' },
      shopSelect,
      el('button', { type: 'button', className: 'sp-btn sp-btn-sm', onClick: () => onRefresh() }, '刷新'),
    ),
    manualRow,
    body,
    connected && !guideState.error
      ? renderImportBox(guideState, {
          shopSelection,
          onPickFile,
          onConfirmImport,
          onClearImport,
          onImportModeChange,
        })
      : null,
    el(
      'div',
      { className: 'sp-muted' },
      guideState.platform === 'pdd'
        ? '推荐流程：进入「报表下载」→ 选分天数据 + 日期范围 + 勾选商品推广 → 生成并下载 .xlsx → 直接拖入上方即可同时入库汇总与商品分日。'
        : `${platformMeta?.loginHint || ''}。进入报表页后顶部会出现「推广数据采集」条：确认店铺 → 按建议选日期 → 采集当前页或导入报表 → 确认入库。`,
    ),
  );
}
