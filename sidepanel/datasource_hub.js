/**
 * 侧边栏统一「数据采集中心」卡片（纯渲染组件，零 innerHTML，依赖注入回调，可 Node 单测）。
 *
 * 统一汇聚单平台全部数据源（推广数据 + 订单明细 + 售后 / 退款明细）：
 * - 按店铺展示每类数据源的「已有 / 需要」二元状态（✓ 无需采集 / ● 需要采集 / ↻ 需要刷新）；
 * - 一键「去采集」打开 registry.js 中登记的官方入口页，一键展开「① → ② → ③」采集流程；
 * - 内置统一文件导入区：自动按所选数据源走推广或财务导入接口，财务报表支持试算核对与编辑「本文件覆盖日期」。
 */

import { el } from '../shared/dom_primitives.js';
import { svgIcon } from '../shared/icons.js';
import { getDatasource, listDatasources } from '../shared/datasources/registry.js';
import { buildDatasetStatusView } from '../shared/promo/scope_view.js';

export const DATASOURCE_HUB_PLATFORMS = Object.freeze([
  { key: 'pdd', label: '拼多多' },
  { key: 'tb', label: '淘宝/天猫' },
]);

export const MANUAL_SHOP_OPTION = '__manual__';
export const DETECTED_SHOP_OPTION = '__detected__';

export function createDatasourceHubState(overrides = {}) {
  const platform = overrides.platform === 'tb' ? 'tb' : 'pdd';
  const defaultSource = listDatasources(platform)[0]?.id || `${platform}.promo`;
  return {
    platform,
    shopKey: '',
    shopMode: 'auto', // 'auto' | 'existing' | 'manual'
    detectedShop: null, // { shop_id, shop_name, source }
    manualShopName: '',
    loading: false,
    error: '',
    fallbackNote: '',
    data: null,
    expandedSourceId: '',
    importSourceId: defaultSource,
    importFile: null, // { filename, fileBase64, contentType }
    importMode: 'incremental', // 'incremental' | 'overwrite'（仅推广导入使用）
    coverageStart: '',
    coverageEnd: '',
    filenameWarning: '',
    importLoading: false,
    importError: '',
    importPreview: null,
    importResult: null,
    ...overrides,
  };
}

/** 根据当前店铺选择模式解析提交给后端的店铺参数。 */
export function resolveHubShopSelection(hubState) {
  const h = hubState || {};
  if (h.shopMode === 'manual') {
    const name = String(h.manualShopName || '').trim();
    return name ? { shop_name: name, shop_id: '', shop_key: '', source: 'manual' } : null;
  }
  if (h.shopKey) {
    const known = (h.data?.shops || []).find((s) => s.shop_key === h.shopKey);
    return {
      shop_key: h.shopKey,
      shop_id: known?.shop_id || '',
      shop_name: known?.shop_name || '',
      source: 'existing',
    };
  }
  if (h.detectedShop && (h.detectedShop.shop_name || h.detectedShop.shop_id)) {
    return {
      shop_key: '',
      shop_id: String(h.detectedShop.shop_id || '').trim(),
      shop_name: String(h.detectedShop.shop_name || '').trim(),
      source: 'dom',
    };
  }
  return null;
}

/** 从 buildDatasetStatusView 结果推导明确的二元采集状态徽标。 */
export function deriveBinarySourceBadge(view) {
  if (!view || view.need.status === 'unknown') {
    return { text: '待计算', tone: 'neutral', pillClass: '' };
  }
  if (view.need.missingDays > 0 || view.need.status === 'missing') {
    return { text: '● 需要采集', tone: 'warn', pillClass: 'warn' };
  }
  if (view.need.staleDays > 0 || view.need.status === 'refresh') {
    return { text: '↻ 需要刷新', tone: 'primary', pillClass: 'primary' };
  }
  return { text: '✓ 无需采集', tone: 'success', pillClass: 'ok' };
}

function formatSourceNeedLine(v) {
  if (v.need.status === 'unknown') {
    return '需要：等待检查覆盖范围';
  }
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

function renderFlowChain(spec) {
  const flow = Array.isArray(spec?.flow) ? spec.flow : [];
  if (!flow.length) return null;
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
    spec.limitsNote ? el('div', { className: 'sp-ds-limits' }, `说明：${spec.limitsNote}`) : null,
  );
}

function buildViewForSource(spec, sourceData, today) {
  const datasetItem = {
    dataset: {
      dataset_id: sourceData?.id || spec.id,
      label: sourceData?.label || spec.label,
      entity_kind: 'account',
      settle_days: sourceData?.settle_days ?? spec.settleDays ?? 0,
      available_lag_days: sourceData?.available_lag_days ?? sourceData?.scope?.available_lag_days ?? 1,
    },
    scope: sourceData?.scope || null,
    coverage: sourceData?.coverage || {},
  };
  return buildDatasetStatusView(datasetItem, { today });
}

function setElementClassFlag(node, cls, active) {
  if (!node) return;
  if (node.classList) {
    node.classList.toggle(cls, Boolean(active));
    return;
  }
  const parts = String(node.className || '').split(/\s+/).filter(Boolean);
  const idx = parts.indexOf(cls);
  if (active && idx < 0) parts.push(cls);
  if (!active && idx >= 0) parts.splice(idx, 1);
  node.className = parts.join(' ');
}

function renderSourceRow(spec, sourceData, { hubState, today, onOpenPage, onToggleSteps }) {
  const v = buildViewForSource(spec, sourceData, today);
  const badge = deriveBinarySourceBadge(v);
  const expanded = hubState.expandedSourceId === spec.id;
  const needLine = formatSourceNeedLine(v);
  const lagNote =
    v.availableLagDays > 1 && v.latestAvailableDate
      ? `平台延迟：最新可采至 ${v.latestAvailableDate}，更近日期暂采不到属正常`
      : '';
  const rowTitle = sourceData?.label || spec.label;

  return el(
    'div',
    { className: 'sp-promo-row sp-ds-row', dataset: { sourceId: spec.id } },
    el(
      'div',
      { className: 'sp-card-title-row' },
      el('span', { className: 'sp-item-title', title: rowTitle }, rowTitle),
      el('span', { className: `sp-pill ${badge.pillClass}` }, badge.text),
    ),
    el('div', { className: 'sp-promo-meta' }, `已有：${v.have.headline}`),
    v.have.hasData && v.have.breakdown ? el('div', { className: 'sp-muted' }, v.have.breakdown) : null,
    v.have.gapsText ? el('div', { className: 'sp-promo-gap' }, v.have.gapsText) : null,
    el('div', { className: 'sp-muted' }, needLine),
    lagNote ? el('div', { className: 'sp-muted' }, lagNote) : null,
    expanded ? renderFlowChain(spec) : null,
    el(
      'div',
      { className: 'sp-ai-row' },
      el(
        'button',
        {
          type: 'button',
          className: 'sp-btn sp-btn-sm',
          onClick: () => onOpenPage(spec.id),
        },
        '去采集',
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'sp-btn sp-btn-sm',
          'aria-expanded': expanded ? 'true' : 'false',
          onClick: () => onToggleSteps(expanded ? '' : spec.id),
        },
        expanded ? '收起流程' : '采集流程',
      ),
    ),
  );
}

function renderUnifiedImportBox(
  hubState,
  platformSources,
  {
    shopSelection,
    onImportSourceChange,
    onPickFile,
    onConfirmImport,
    onClearImport,
    onImportModeChange,
    onCoverageChange,
  },
) {
  const activeSource =
    getDatasource(hubState.importSourceId) ||
    platformSources.find((s) => s.id === hubState.importSourceId) ||
    platformSources[0];
  const isFinance = activeSource?.importer === 'finance';

  const fileInput = el('input', {
    type: 'file',
    accept: activeSource?.accept || '.xlsx,.csv',
    style: { display: 'none' },
    onChange: (e) => {
      const f = e.target?.files?.[0];
      if (f) onPickFile(f);
      if (e.target) e.target.value = '';
    },
  });

  const pv = hubState.importPreview;
  const res = hubState.importResult;
  const busy = Boolean(hubState.importLoading);
  const shopLabel = shopSelection
    ? shopSelection.shop_name || shopSelection.shop_id || shopSelection.shop_key
    : '';

  const sourceSelect = el(
    'select',
    {
      className: 'sp-select sp-ds-source-select',
      'aria-label': '导入目标数据源',
      title: activeSource?.label || '导入目标数据源',
      disabled: busy,
      onChange: (e) => onImportSourceChange(e.target.value),
    },
    ...platformSources.map((s) =>
      el('option', { value: s.id, selected: s.id === activeSource?.id }, s.label),
    ),
  );

  let dragDepth = 0;
  const dropZone = el(
    'div',
    {
      className: 'sp-promo-import-zone',
      onDragenter: (e) => {
        e.preventDefault?.();
        dragDepth += 1;
        setElementClassFlag(dropZone, 'is-dragover', true);
      },
      onDragover: (e) => {
        e.preventDefault?.();
        setElementClassFlag(dropZone, 'is-dragover', true);
      },
      onDragleave: () => {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) setElementClassFlag(dropZone, 'is-dragover', false);
      },
      onDrop: (e) => {
        e.preventDefault?.();
        dragDepth = 0;
        setElementClassFlag(dropZone, 'is-dragover', false);
        const f = e.dataTransfer?.files?.[0];
        if (f) onPickFile(f);
      },
    },
    fileInput,
    el(
      'div',
      { className: 'sp-card-title-row' },
      el('span', { className: 'sp-item-title', title: '导入官方报表 (.xlsx / .csv)' }, '导入官方报表 (.xlsx / .csv)'),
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
    sourceSelect,
    el(
      'div',
      { className: 'sp-muted' },
      shopLabel
        ? `当前归属店铺：${shopLabel} · 可直接拖放「${activeSource?.shortLabel || ''}」报表试算入库`
        : '请先在上方确认或输入店铺名称，再选择或拖入官方导出的 .xlsx / .csv 文件',
    ),
  );

  const statusNodes = [];
  if (hubState.filenameWarning) {
    statusNodes.push(
      el(
        'div',
        { className: 'sp-notice warn', role: 'status', style: { display: 'flex', alignItems: 'center', gap: '6px' } },
        svgIcon('alert', { size: 14 }),
        el('span', null, hubState.filenameWarning),
      ),
    );
  }
  if (hubState.importError) {
    statusNodes.push(el('div', { className: 'sp-notice err', role: 'alert' }, hubState.importError));
  }

  if (res) {
    const t = res.totals || {};
    const resShop = res.shop?.shop_name || res.shop?.shop_id || '';
    if (isFinance) {
      statusNodes.push(
        el(
          'div',
          { className: 'sp-notice ok', role: 'status' },
          el('div', null, `入库完成${resShop ? `（${resShop}）` : ''}：新增 ${t.inserted ?? 0} 行 · 更新 ${t.updated ?? 0} 行`),
          ...(res.sheets || []).map((s) => {
            const cov =
              s.coverage_applied?.start && s.coverage_applied?.end
                ? ` · 覆盖 ${s.coverage_applied.start} ~ ${s.coverage_applied.end}`
                : '';
            return el(
              'div',
              { className: 'sp-muted' },
              `${s.kind_label || s.kind}：+${s.inserted ?? 0} / 更新 ${s.updated ?? 0}${cov}`,
            );
          }),
        ),
      );
    } else {
      statusNodes.push(
        el(
          'div',
          { className: 'sp-notice ok', role: 'status' },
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
        ),
      );
    }
  } else if (pv) {
    const t = pv.totals || {};
    const pvShop = pv.shop?.shop_name || pv.shop?.shop_id || '';
    const pvTitle = `试算结果${pv.filename ? ` · ${pv.filename}` : ''}${pvShop ? `（${pvShop}）` : ''}`;
    if (isFinance) {
      const totalRows = t.received ?? (t.would_insert ?? 0) + (t.would_update ?? 0);
      const canConfirm = totalRows > 0 || Boolean(hubState.coverageStart && hubState.coverageEnd);
      statusNodes.push(
        el(
          'div',
          { className: 'sp-promo-preview' },
          el('div', { className: 'sp-item-title', title: pvTitle }, pvTitle),
          ...(pv.sheets || []).map((s) => {
            const minD = s.rows_date_min || s.date_start || '';
            const maxD = s.rows_date_max || s.date_end || '';
            const dateText = minD && maxD ? ` · 文件日期 ${minD} ~ ${maxD}` : '';
            return el(
              'div',
              { className: 'sp-muted' },
              `${s.kind_label || s.kind}：新增 ${s.would_insert ?? 0} · 更新 ${s.would_update ?? 0}${dateText}`,
            );
          }),
          el(
            'div',
            { className: 'sp-ds-cov-field' },
            el('div', { className: 'sp-field-label' }, '本文件覆盖日期（用于标记空日期已采）'),
            el(
              'div',
              { className: 'sp-ds-date-row' },
              el('input', {
                type: 'date',
                className: 'sp-input sp-ds-date-input',
                'aria-label': '覆盖开始日期',
                value: hubState.coverageStart || '',
                disabled: busy,
                onChange: (e) => onCoverageChange('coverageStart', e.target.value),
              }),
              el('span', { className: 'sp-muted sp-ds-date-sep' }, '~'),
              el('input', {
                type: 'date',
                className: 'sp-input sp-ds-date-input',
                'aria-label': '覆盖结束日期',
                value: hubState.coverageEnd || '',
                disabled: busy,
                onChange: (e) => onCoverageChange('coverageEnd', e.target.value),
              }),
            ),
          ),
          el(
            'div',
            { className: 'sp-ai-row' },
            el(
              'button',
              {
                type: 'button',
                className: 'sp-btn sp-btn-primary sp-btn-sm',
                disabled: busy || !canConfirm,
                onClick: () => onConfirmImport(),
              },
              busy ? '入库中…' : totalRows > 0 ? `确认入库 ${totalRows} 行` : '确认记录覆盖',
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
        ),
      );
    } else {
      const canConfirm = Boolean(t.accepted) || Boolean(hubState.coverageStart && hubState.coverageEnd);
      statusNodes.push(
        el(
          'div',
          { className: 'sp-promo-preview' },
          el('div', { className: 'sp-item-title', title: pvTitle }, pvTitle),
          ...(pv.sheets || []).map((s) =>
            el(
              'div',
              { className: 'sp-muted' },
              `${s.dataset_label}：新增 ${s.summary?.would_insert ?? 0} · 更新 ${s.summary?.would_update ?? 0} · 跳过 ${s.summary?.skipped_settled ?? 0}`,
            ),
          ),
          el(
            'div',
            { className: 'sp-ds-cov-field' },
            el('div', { className: 'sp-field-label' }, '本文件覆盖日期（用于标记 0 消耗日已采）'),
            el(
              'div',
              { className: 'sp-ds-date-row' },
              el('input', {
                type: 'date',
                className: 'sp-input sp-ds-date-input',
                'aria-label': '推广覆盖开始日期',
                value: hubState.coverageStart || '',
                disabled: busy,
                onChange: (e) => onCoverageChange('coverageStart', e.target.value),
              }),
              el('span', { className: 'sp-muted sp-ds-date-sep' }, '~'),
              el('input', {
                type: 'date',
                className: 'sp-input sp-ds-date-input',
                'aria-label': '推广覆盖结束日期',
                value: hubState.coverageEnd || '',
                disabled: busy,
                onChange: (e) => onCoverageChange('coverageEnd', e.target.value),
              }),
            ),
          ),
          el(
            'label',
            { className: 'sp-promo-check' },
            el('input', {
              type: 'checkbox',
              checked: hubState.importMode === 'overwrite',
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
                disabled: busy || !canConfirm,
                onClick: () => onConfirmImport(),
              },
              busy ? '入库中…' : t.accepted ? `确认入库 ${t.accepted} 行` : '确认记录覆盖',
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
        ),
      );
    }
  }

  return el('div', { className: 'sp-promo-import' }, dropZone, ...statusNodes);
}

export function renderDatasourceHubCard({
  hubState,
  connected = true,
  isOnDatasourcePage = false,
  onPlatformChange = () => {},
  onShopChange = () => {},
  onManualShopNameChange = () => {},
  onManualShopCommit = () => {},
  onOpenPage = () => {},
  onToggleSteps = () => {},
  onRefresh = () => {},
  onImportSourceChange = () => {},
  onPickFile = () => {},
  onConfirmImport = () => {},
  onClearImport = () => {},
  onImportModeChange = () => {},
  onCoverageChange = () => {},
}) {
  const data = hubState.data;
  const platformSources = listDatasources(hubState.platform);
  const shops = Array.isArray(data?.shops) ? data.shops : [];
  const rawSources = Array.isArray(data?.sources) ? data.sources : [];
  const today = data?.today || '';
  const detectedName = String(hubState.detectedShop?.shop_name || '').trim();
  const detectedMatchesExisting = detectedName && shops.some((s) => s.shop_name === detectedName);
  const shopSelection = resolveHubShopSelection(hubState);

  const sourceMap = new Map();
  for (const s of rawSources) {
    if (s?.id) sourceMap.set(s.id, s);
    else if (s?.kind) sourceMap.set(`${hubState.platform}.${s.kind}`, s);
  }

  let selectedValue = '';
  if (hubState.shopMode === 'manual') {
    selectedValue = MANUAL_SHOP_OPTION;
  } else if (hubState.shopKey) {
    selectedValue = hubState.shopKey;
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
    options.push(el('option', { value: '', selected: selectedValue === '' }, '尚无已采集店铺（首次采集）'));
  }
  for (const s of shops) {
    const isDetected = detectedName && s.shop_name === detectedName;
    const label = `${s.shop_name || s.shop_id || s.shop_key}${isDetected ? '（当前页自动识别）' : ''}`;
    options.push(el('option', { value: s.shop_key, selected: selectedValue === s.shop_key }, label));
  }
  options.push(
    el('option', { value: MANUAL_SHOP_OPTION, selected: selectedValue === MANUAL_SHOP_OPTION }, '+ 手动输入店铺名称…'),
  );

  const shopSelectTitle =
    shopSelection?.shop_name || shopSelection?.shop_id || shopSelection?.shop_key || '选择采集店铺';
  const shopSelect = el(
    'select',
    {
      className: 'sp-select',
      'aria-label': '采集店铺',
      title: shopSelectTitle,
      onChange: (e) => onShopChange(e.target.value),
    },
    ...options,
  );

  const manualRow =
    hubState.shopMode === 'manual'
      ? el(
          'div',
          { className: 'sp-search-row' },
          el('input', {
            type: 'text',
            className: 'sp-input',
            placeholder: '输入店铺名称（如：千万里户外运动）',
            value: hubState.manualShopName || '',
            onInput: (e) => onManualShopNameChange(e.target.value),
          }),
          el(
            'button',
            { type: 'button', className: 'sp-btn sp-btn-sm', onClick: () => onManualShopCommit() },
            '应用',
          ),
        )
      : null;

  let headerPill = { cls: '', text: '半自动 · 按店铺存放' };
  if (isOnDatasourcePage) {
    headerPill = { cls: 'ok', text: '当前在采集页' };
  } else if (rawSources.length) {
    const needCount = platformSources.filter((spec) => {
      const sd = sourceMap.get(spec.id);
      const v = buildViewForSource(spec, sd, today);
      return v.need.hasAction;
    }).length;
    headerPill = needCount > 0 ? { cls: 'warn', text: `${needCount}/${platformSources.length} 项待采` } : { cls: 'ok', text: '✓ 全部最新' };
  }

  let body;
  if (!connected) {
    body = el('div', { className: 'sp-muted' }, '连接后端服务后显示各店铺推广、订单与售后数据覆盖及建议采集范围。');
  } else if (hubState.loading && !data) {
    body = el('div', { className: 'sp-muted' }, '正在读取各数据源覆盖情况…');
  } else if (hubState.error) {
    body = el('div', { className: 'sp-notice err', role: 'alert' }, hubState.error);
  } else {
    body = el(
      'div',
      { className: 'sp-list' },
      hubState.fallbackNote ? el('div', { className: 'sp-notice warn', role: 'status' }, hubState.fallbackNote) : null,
      ...platformSources.map((spec) =>
        renderSourceRow(spec, sourceMap.get(spec.id) || null, {
          hubState,
          today,
          onOpenPage,
          onToggleSteps,
        }),
      ),
    );
  }

  return el(
    'section',
    { className: 'sp-card', 'data-card': 'datasource-hub' },
    el(
      'div',
      { className: 'sp-card-title-row' },
      el('span', { className: 'sp-card-title' }, svgIcon('download', { size: 14 }), ' 数据采集中心'),
      el('span', { className: `sp-pill ${headerPill.cls}` }, headerPill.text),
    ),
    el(
      'div',
      { className: 'sp-seg-tabs' },
      ...DATASOURCE_HUB_PLATFORMS.map((p) =>
        el(
          'button',
          {
            type: 'button',
            className: `sp-seg-tab ${hubState.platform === p.key ? 'is-active' : ''}`,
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
      el(
        'button',
        {
          type: 'button',
          className: 'sp-btn sp-btn-sm',
          disabled: Boolean(hubState.loading),
          onClick: () => onRefresh(),
        },
        hubState.loading ? '刷新中…' : '刷新',
      ),
    ),
    manualRow,
    body,
    connected && !hubState.error
      ? renderUnifiedImportBox(hubState, platformSources, {
          shopSelection,
          onImportSourceChange,
          onPickFile,
          onConfirmImport,
          onClearImport,
          onImportModeChange,
          onCoverageChange,
        })
      : null,
  );
}
