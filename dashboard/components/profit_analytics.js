/**
 * 经营驾驶舱视图（订单 + 售后 + 推广 + SKU 成本/费率 + 推广诊断，纯 DOM 构建，零 innerHTML）。
 */

import { el } from '../../shared/dom_primitives.js';
import { svgIcon } from '../../shared/icons.js';
import {
  QUICK_DATE_PRESETS,
  detectActiveDatePreset,
  renderCompletenessBanner,
  renderMarkdownBlocks,
} from './analytics_chat.js';
import { renderRegionAnalyticsTab } from './region_analytics.js';

export function createProfitAnalyticsState(overrides = {}) {
  return {
    tab: 'overview', // 'overview' | 'sales' | 'aftersales' | 'costs' | 'import' (兼容旧值 'region' | 'promo')
    salesSubTab: 'items', // 'items' | 'region' | 'promo'
    aftersalesSubTab: 'items', // 'items' | 'region'
    aftersalesFilter: 'all', // 'all' | 'high_return' | 'high_pre' | 'has_return'
    aftersalesSortBy: 'post_ship_return_rate',
    aftersalesSortDir: 'desc',
    platformFilter: 'all', // 'all' | 'pdd' | 'tb'
    shopKey: '',
    startDate: '',
    endDate: '',
    includePendingRefunds: true, // 默认把在途/处理中退货纳入真实退货率与保守净利
    sortBy: 'gross_gmv', // 'gross_gmv' | 'estimated_profit' | 'post_ship_return_rate' | 'promo_cost'
    sortDir: 'desc', // 'desc' | 'asc'
    itemFilter: 'all', // 'all' | 'loss' | 'high_return' | 'missing_cost'
    // 省 / 市 / 区地域分析状态
    regionMode: 'drill', // 'drill' | 'flat'
    regionLevel: 'province', // 'province' | 'city' | 'district'
    regionProvince: '',
    regionCity: '',
    regionItemId: '',
    regionSearch: '',
    regionQuickFilter: 'all', // 'all' | 'high_return' | 'high_pre'
    regionSortBy: 'effective_gmv',
    regionSortDir: 'desc',
    regionLoading: false,
    regionError: '',
    regionData: null,
    promoSummary: null, // 可直接导入 tb_promo_daily_summary.v1 本地快照
    promoSummaryError: '',
    loading: false,
    error: '',
    notice: null, // { tone: 'ok' | 'err', text: '' }
    overview: null,
    analysis: null,
    completeness: null,
    aiSummaryLoading: false,
    aiSummaryError: '',
    aiSummary: null,
    costs: [],
    // 导入区状态
    importPlatform: 'pdd',
    importShopKey: '',
    importShopName: '',
    importKind: '', // '' = 自动识别 | 'orders' | 'refunds'
    importCoverageStart: '',
    importCoverageEnd: '',
    importFile: null, // { filename, fileBase64, contentType }
    importLoading: false,
    importError: '',
    importPreview: null,
    importResult: null,
    // 店铺默认费率草稿
    defaultsDraft: null,
    defaultsSaving: false,
    // 单品/SKU 成本表单草稿
    costForm: {
      cost_key: '',
      platform: 'pdd',
      item_id: '',
      sku_code: '',
      label: '',
      unit_cost: '',
      shipping_cost: '',
      platform_fee_rate: '',
      return_shipping_cost: '',
      return_loss_rate: '',
      note: '',
    },
    costSaving: false,
    // 店铺 → 商品 → 多选 SKU 级联成本配置状态
    costCatalogShopKey: '',
    costCatalogLoading: false,
    costCatalogError: '',
    costCatalog: null,
    costSelectedItemId: '',
    costItemSearch: '',
    costSelectedSkuKeys: [],
    costManualMode: false,
    // 合并同平台重复店铺面板状态
    mergeOpen: false,
    mergeSourceKey: '',
    mergeTargetKey: '',
    mergeLoading: false,
    ...overrides,
  };
}

function fmtMoney(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '--';
  const n = Number(v);
  const sign = n < 0 ? '-' : '';
  return `${sign}¥${Math.abs(n).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPct(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '--';
  return `${(Number(v) * 100).toFixed(1)}%`;
}

function fmtRoi(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '--';
  return Number(v).toFixed(2);
}

function platformLabel(p) {
  if (p === 'tb') return '淘宝';
  if (p === 'pdd') return '拼多多';
  return String(p || '');
}

function sortItems(items, sortBy, sortDir = 'desc') {
  const list = [...(items || [])];
  const isAsc = sortDir === 'asc';
  const val = (it) => {
    const v = it?.[sortBy];
    if (v === null || v === undefined || Number.isNaN(Number(v))) {
      return isAsc ? 1e12 : -1e12;
    }
    return Number(v);
  };
  list.sort((a, b) => (isAsc ? val(a) - val(b) : val(b) - val(a)));
  return list;
}

function filterAnalysisItems(items, filterKey) {
  const list = Array.isArray(items) ? items : [];
  if (filterKey === 'loss') return list.filter((it) => Number(it.estimated_profit) < 0);
  if (filterKey === 'high_return') return list.filter((it) => Number(it.post_ship_return_rate || 0) >= 0.15);
  if (filterKey === 'missing_cost') return list.filter((it) => !it.cost_complete);
  return list;
}

function ariaSortValue(colKey, activeKey, sortDir = 'desc') {
  if (activeKey !== colKey) return 'none';
  return sortDir === 'asc' ? 'ascending' : 'descending';
}

function kpiCard(title, value, sub, tone = '', badge = '') {
  return el(
    'div',
    { className: `profit-kpi-card${tone ? ` tone-${tone}` : ''}` },
    badge
      ? el(
          'div',
          { className: 'profit-kpi-head' },
          el('div', { className: 'profit-kpi-title' }, title),
          el('span', { className: 'profit-kpi-badge' }, badge),
        )
      : el('div', { className: 'profit-kpi-title' }, title),
    el('div', { className: 'profit-kpi-value' }, value),
    sub ? el('div', { className: 'profit-kpi-sub' }, sub) : null,
  );
}

function renderOverviewTab(ps, callbacks) {
  const analysis = ps.analysis;
  const s = analysis?.summary || null;

  if (ps.loading && !analysis) {
    return el('div', { className: 'dash-card profit-empty' }, '正在加载经营利润与退货数据…');
  }
  if (!ps.shopKey) {
    return el(
      'div',
      { className: 'dash-card profit-empty' },
      el('div', { className: 'profit-empty-title' }, '尚未选择或导入店铺订单数据'),
      el(
        'div',
        { className: 'dash-muted' },
        '请先切换到「导入订单 / 售后表」拖入拼多多或淘宝导出的订单表与售后表（.xlsx / .csv），即可与已采集的推广报表自动合并计算单品退货率与利润。',
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-primary',
          onClick: () => callbacks.onTabChange('import'),
        },
        '去导入订单 / 售后表',
      ),
    );
  }
  if (!analysis || !s) {
    return el('div', { className: 'dash-card profit-empty' }, ps.error || '暂无分析结果');
  }

  const profitTone = s.estimated_profit > 0 ? 'ok' : s.estimated_profit < 0 ? 'err' : '';
  const returnTone = (s.post_ship_return_rate || 0) >= 0.15 ? 'warn' : '';
  const allItems = Array.isArray(analysis.items) ? analysis.items : [];
  const lossCount = allItems.filter((it) => Number(it.estimated_profit) < 0).length;
  const highReturnCount = allItems.filter((it) => Number(it.post_ship_return_rate || 0) >= 0.15).length;
  const missingCostCount = allItems.filter((it) => !it.cost_complete).length;
  const activeItemFilter = ps.itemFilter || 'all';
  const items = sortItems(filterAnalysisItems(allItems, activeItemFilter), ps.sortBy, ps.sortDir || 'desc');
  const topReasons = analysis.top_refund_reasons || [];
  const defaultMarginRate = Number(
    s.default_gross_margin_rate ?? analysis.shop_defaults?.default_gross_margin_rate ?? 0.4,
  );
  const defaultMarginPctText = `${(defaultMarginRate * 100).toFixed(0)}%`;

  const effectiveOrders =
    s.effective_orders != null
      ? Number(s.effective_orders)
      : Math.max(0, Number(s.total_orders || 0) - Number(s.pre_ship_refund_orders || 0));
  const shippedOrders = Number(s.shipped_orders || 0);
  const unshippedOrders =
    s.unshipped_orders != null ? Number(s.unshipped_orders) : Math.max(0, effectiveOrders - shippedOrders);
  const effectiveGmvSub =
    unshippedOrders > 0
      ? `有效 ${effectiveOrders} 单（已发 ${shippedOrders} / 待发 ${unshippedOrders}）· 已剔除秒退 ${s.pre_ship_refund_orders || 0} 单`
      : `已发 ${shippedOrders} 单 · 已剔除秒退 ${s.pre_ship_refund_orders || 0} 单`;

  const completenessGaps = Array.isArray(ps.completeness?.gaps) ? ps.completeness.gaps : [];
  const ordersMissingGap = completenessGaps.find((g) => g.kind === 'orders_missing');
  const promoMissingGap = completenessGaps.find((g) => g.kind === 'promo_missing');
  const hasSevereWindowMismatch = ps.completeness?.level === 'severe' && Boolean(ordersMissingGap || promoMissingGap);
  const mismatchNote = hasSevereWindowMismatch
    ? ordersMissingGap && promoMissingGap
      ? `缺 ${ordersMissingGap.missing_days || 0} 天订单与 ${promoMissingGap.missing_days || 0} 天推广`
      : ordersMissingGap
        ? `缺 ${ordersMissingGap.missing_days || 0} 天订单，跨天核算仅供参考`
        : `缺 ${promoMissingGap.missing_days || 0} 天推广，跨天核算仅供参考`
    : '';
  const missingCostCountSummary = s.missing_cost_count ?? missingCostCount;
  const baseProfitSub =
    s.cost_mode === 'sku_actual'
      ? `净利率 ${fmtPct(s.profit_margin)} · 采购 ${fmtMoney(s.goods_cost)}`
      : s.cost_mode === 'mixed'
        ? `净利率 ${fmtPct(s.profit_margin)} · 采购 ${fmtMoney(s.goods_cost)}（${missingCostCountSummary} 款按 ${defaultMarginPctText} 毛利估）`
        : `净利率 ${fmtPct(s.profit_margin)} · 按 ${defaultMarginPctText} 毛利估算`;
  const promoRatioSub = `全站费比 ${fmtPct(s.site_promo_ratio)} · 单品 ${fmtMoney(s.item_promo_cost)}${mismatchNote ? ` · ${mismatchNote}` : ''}`;
  const profitCardSub = `${baseProfitSub}${mismatchNote ? ` · ${mismatchNote}` : ''}`;

  const warnings = [];
  if (s.unallocated_promo_cost > 0.01) {
    warnings.push(
      el(
        'div',
        { className: 'profit-banner info' },
        `含 ${fmtMoney(s.unallocated_promo_cost)} 未拆分到单品的推广花费（如拼多多全店托管），已在「店铺估算净利」中整体扣除。`,
      ),
    );
  }
  if (!s.has_refund_table && s.total_orders > 0) {
    warnings.push(
      el(
        'div',
        { className: 'profit-banner info' },
        '当前店铺尚未导入独立售后/退款表，退货数据暂按订单表内退款字段兜底；导入售后表后可更精准拆分发货前/后退货与原因。',
      ),
    );
  }

  const includePending = s.include_pending_refunds !== false;
  const tableRows = items.map((it) => {
    const pCls = it.estimated_profit > 0 ? 'is-pos' : it.estimated_profit < 0 ? 'is-neg' : '';
    const rCls = (it.post_ship_return_rate || 0) >= 0.15 ? 'is-warn' : '';
    const effGmv = it.effective_gmv ?? it.gross_gmv;
    const effOrders = it.effective_orders ?? Math.max(0, (it.total_orders || 0) - (it.pre_ship_refund_orders || 0));
    const postCompleted = it.post_ship_completed_orders ?? Math.max(0, (it.post_ship_return_orders || 0) - (it.post_ship_pending_orders || 0));
    const postPending = it.post_ship_pending_orders ?? 0;
    const postAmount = it.post_ship_return_amount ?? it.total_refund_amount ?? 0;
    let returnBreakdown = '';
    if (postPending > 0) {
      returnBreakdown = includePending
        ? `已退 ${postCompleted} + 在途 ${postPending}`
        : `已退 ${postCompleted}（另在途 ${postPending}）`;
    } else if ((it.post_ship_return_orders || 0) > 0) {
      returnBreakdown = `已退 ${it.post_ship_return_orders} 单`;
    }
    return el(
      'tr',
      null,
      el(
        'td',
        { className: 'profit-col-item' },
        el('div', { className: 'profit-item-name', title: it.item_name }, it.item_name || it.item_id),
        el(
          'div',
          { className: 'dash-muted dash-mono' },
          `ID: ${it.item_id}`,
          it.sku_codes?.length ? ` · 编码: ${it.sku_codes.slice(0, 2).join('/')}` : '',
        ),
      ),
      el(
        'td',
        { className: 'num' },
        el('div', null, fmtMoney(effGmv)),
        el('div', { className: 'dash-muted' }, `${effOrders} 单 · 净 ${it.net_qty} 件`),
        (it.pre_ship_refund_orders || 0) > 0
          ? el('div', { className: 'dash-muted', style: { fontSize: '12px' } }, `已剔除秒退 ${it.pre_ship_refund_orders} 单`)
          : null,
      ),
      el('td', { className: 'num' }, fmtMoney(it.net_sales)),
      el(
        'td',
        { className: 'num' },
        el('div', { className: `profit-rate ${rCls}` }, `退货 ${fmtPct(it.post_ship_return_rate)}`),
        returnBreakdown ? el('div', { className: 'dash-muted' }, returnBreakdown) : null,
        el('div', { className: 'dash-muted' }, `退 ${fmtMoney(postAmount)}`),
      ),
      el(
        'td',
        { className: 'num' },
        el('div', null, fmtMoney(it.promo_cost)),
        el('div', { className: 'dash-muted' }, `ROI ${fmtRoi(it.promo_roi)} · 费比 ${fmtPct(it.site_promo_ratio)}`),
      ),
      el(
        'td',
        { className: 'num' },
        el('div', null, `货 ${fmtMoney(it.goods_cost)}`),
        el('div', { className: 'dash-muted' }, `运 ${fmtMoney(it.shipping_cost + it.return_shipping_cost)} · 扣 ${fmtMoney(it.platform_fee)}`),
        !it.cost_complete
          ? el('div', { className: 'dash-muted', style: { fontSize: '12px' } }, `按${defaultMarginPctText}毛利估算`)
          : null,
      ),
      el(
        'td',
        { className: 'num' },
        el('div', { className: `profit-val ${pCls}` }, fmtMoney(it.estimated_profit)),
        el(
          'div',
          { className: 'dash-muted' },
          `净利率 ${fmtPct(it.profit_margin)}${it.breakeven_roi ? ` · 保本ROI ${fmtRoi(it.breakeven_roi)}` : ''}`,
        ),
      ),
      el(
        'td',
        null,
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm',
            onClick: () => callbacks.onQuickEditCost(it),
          },
          it.cost_complete ? '调成本' : '配成本',
        ),
      ),
    );
  });

  const aiCard =
    callbacks.onGenerateAiSummary || callbacks.onAskAiDetail
      ? el(
          'div',
          { className: 'dash-card profit-ai-summary-card' },
          el(
            'div',
            { className: 'profit-card-head', style: { marginBottom: '0' } },
            el(
              'div',
              { className: 'profit-ai-title-wrap' },
              svgIcon('sparkles', { size: 15, className: 'profit-inline-icon' }),
              el('span', { className: 'profit-card-title' }, 'AI 利润与退货率总结'),
              ps.aiSummary?.engine
                ? el(
                    'span',
                    { className: 'dash-muted', style: { marginLeft: '8px', fontSize: '12px' } },
                    ps.aiSummary.engine === 'dify'
                      ? '来源：后端 AI 经营分析'
                      : ps.aiSummary.engine === 'byok'
                        ? '来源：后端内置 AI'
                        : '数据缺口拦截',
                  )
                : null,
            ),
            el(
              'div',
              { className: 'profit-form-row' },
              callbacks.onGenerateAiSummary
                ? el(
                    'button',
                    {
                      type: 'button',
                      className: 'dash-btn dash-btn-primary dash-btn-sm',
                      disabled: Boolean(ps.aiSummaryLoading),
                      onClick: () => callbacks.onGenerateAiSummary(),
                    },
                    ps.aiSummaryLoading ? 'AI 总结中…' : ps.aiSummary ? '重新生成 AI 总结' : '生成本期 AI 总结',
                  )
                : null,
              callbacks.onAskAiDetail
                ? el(
                    'button',
                    {
                      type: 'button',
                      className: 'dash-btn dash-btn-sm',
                      onClick: () => callbacks.onAskAiDetail(),
                    },
                    '进入 AI 深度追问 →',
                  )
                : null,
            ),
          ),
          ps.aiSummaryError ? el('div', { className: 'profit-banner err' }, ps.aiSummaryError) : null,
          ps.aiSummary
            ? el(
                'div',
                { className: 'profit-section-stack' },
                renderMarkdownBlocks(ps.aiSummary.answer_md || ''),
                Array.isArray(ps.aiSummary.citations) && ps.aiSummary.citations.length > 0
                  ? el(
                      'div',
                      { className: 'dash-muted', style: { fontSize: '12px' } },
                      `已核验 ${ps.aiSummary.citations.length} 项指标（所有数字均由代码计算校验，非模型编造）。`,
                    )
                  : null,
              )
            : el(
                'div',
                { className: 'dash-muted', style: { fontSize: '12.5px' } },
                '点击「生成本期 AI 总结」，直接按当前店铺与日期输出 3–5 条利润、发货前秒退率、发货后真实退货率及亏损单品核心结论（有缺口会在顶部标明）。',
              ),
        )
      : null;

  return el(
    'div',
    { className: 'profit-section-stack' },
    ps.completeness
      ? renderCompletenessBanner(ps.completeness, {
          onFixGap: callbacks.onFixGap || ((g) => {
            if (g.action_source_id === 'costs') callbacks.onTabChange('costs');
            else callbacks.onTabChange('import');
          }),
          onApplyOverlapRange: callbacks.onApplyOverlapRange || null,
        })
      : null,
    aiCard,
    lossCount > 0 || highReturnCount > 0 || missingCostCount > 0
      ? el(
          'div',
          { className: 'profit-alert-strip' },
          el('span', { className: 'dash-muted' }, '重点异常速览：'),
          lossCount > 0
            ? el(
                'button',
                {
                  type: 'button',
                  className: `profit-alert-pill is-err ${activeItemFilter === 'loss' ? 'is-active' : ''}`,
                  onClick: () => {
                    callbacks.onItemFilterChange?.(activeItemFilter === 'loss' ? 'all' : 'loss', { sortBy: 'estimated_profit', sortDir: 'asc' });
                  },
                },
                `亏损单品 ${lossCount} 款`,
              )
            : null,
          highReturnCount > 0
            ? el(
                'button',
                {
                  type: 'button',
                  className: `profit-alert-pill is-warn ${activeItemFilter === 'high_return' ? 'is-active' : ''}`,
                  onClick: () => {
                    callbacks.onItemFilterChange?.(activeItemFilter === 'high_return' ? 'all' : 'high_return', { sortBy: 'post_ship_return_rate', sortDir: 'desc' });
                  },
                },
                `高退货(≥15%) ${highReturnCount} 款`,
              )
            : null,
          missingCostCount > 0
            ? el(
                'button',
                {
                  type: 'button',
                  className: `profit-alert-pill ${activeItemFilter === 'missing_cost' ? 'is-active' : ''}`,
                  onClick: () => {
                    callbacks.onItemFilterChange?.(activeItemFilter === 'missing_cost' ? 'all' : 'missing_cost');
                  },
                },
                `待补成本 ${missingCostCount} 款`,
              )
            : null,
          activeItemFilter !== 'all'
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  onClick: () => callbacks.onItemFilterChange?.('all'),
                },
                '清除筛选',
              )
            : null,
        )
      : null,
    el(
      'div',
      { className: 'profit-kpi-grid' },
      kpiCard('有效实付成交', fmtMoney(s.effective_gmv ?? s.gross_gmv), effectiveGmvSub),
      kpiCard(
        '全店净实收',
        fmtMoney(s.net_sales),
        `发货后退货 ${fmtMoney(s.post_ship_return_amount ?? s.total_refund_amount)}`,
      ),
      kpiCard(
        includePending ? '发货后真实退货率（含在途）' : '发货后真实退货率（仅已完结）',
        fmtPct(s.post_ship_return_rate),
        (s.post_ship_pending_orders || 0) > 0
          ? includePending
            ? `共 ${s.post_ship_return_orders} 单（已退 ${s.post_ship_completed_orders ?? 0} + 在途 ${s.post_ship_pending_orders}）· ${fmtMoney(s.post_ship_return_amount)}`
            : `已退 ${s.post_ship_completed_orders ?? s.post_ship_return_orders} 单（另在途 ${s.post_ship_pending_orders}）· ${fmtMoney(s.post_ship_return_amount)}`
          : `${s.post_ship_return_orders} 单 · ${fmtMoney(s.post_ship_return_amount)}`,
        returnTone,
      ),
      kpiCard(
        '发货前秒退（已剔除）',
        fmtPct(s.pre_ship_refund_rate),
        `${s.pre_ship_refund_orders} 单 · 无运费货损，仅影响推广ROI`,
      ),
      kpiCard(
        '推广花费 / 全站费比',
        `${fmtMoney(s.total_promo_cost)}`,
        promoRatioSub,
        hasSevereWindowMismatch ? 'warn' : '',
        hasSevereWindowMismatch ? '口径错配' : '',
      ),
      kpiCard(
        '店铺估算净利',
        fmtMoney(s.estimated_profit),
        profitCardSub,
        hasSevereWindowMismatch ? 'warn' : profitTone,
        hasSevereWindowMismatch ? '口径错配·仅供参考' : '',
      ),
    ),
    ...warnings,
    topReasons.length
      ? el(
          'div',
          { className: 'dash-card profit-reasons-card' },
          el('span', { className: 'profit-reasons-label' }, '主要退货原因：'),
          ...topReasons.map((r) => el('span', { className: 'profit-reason-chip' }, `${r.reason} (${r.count})`)),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm profit-reasons-more',
              onClick: () => callbacks.onTabChange('aftersales'),
            },
            '进入售后分析 →',
          ),
        )
      : null,
    el(
      'div',
      { className: 'dash-card' },
      el(
        'div',
        { className: 'profit-card-head' },
        el('span', { className: 'profit-card-title' }, `单品推广 × 退货 × 利润明细（展示 ${items.length}/${allItems.length} 款）`),
        el(
          'div',
          { className: 'profit-sort-row' },
          el('span', { className: 'dash-muted' }, '排序：'),
          ...[
            ['gross_gmv', '按实付'],
            ['estimated_profit', '按净利'],
            ['post_ship_return_rate', '按退货率'],
            ['promo_cost', '按推广费'],
          ].map(([k, lbl]) => {
            const isActive = ps.sortBy === k;
            const arrow = isActive ? (ps.sortDir === 'asc' ? ' ↑' : ' ↓') : '';
            return el(
              'button',
              {
                type: 'button',
                className: `dash-btn dash-btn-sm ${isActive ? 'dash-btn-primary' : ''}`,
                title: isActive ? '再次点击切换升序 / 降序' : `按${lbl}排序`,
                onClick: () => callbacks.onSortChange(k),
              },
              `${lbl}${arrow}`,
            );
          }),
        ),
      ),
      items.length
        ? el(
            'div',
            { className: 'profit-table-wrap' },
            el(
              'table',
              { className: 'dash-table profit-table' },
              el(
                'thead',
                null,
                el(
                  'tr',
                  null,
                  el('th', null, '商品 / 编码'),
                  el('th', { className: 'num', 'aria-sort': ariaSortValue('gross_gmv', ps.sortBy, ps.sortDir) }, '有效实付'),
                  el('th', { className: 'num' }, '净实收'),
                  el('th', { className: 'num', 'aria-sort': ariaSortValue('post_ship_return_rate', ps.sortBy, ps.sortDir) }, '真实退货率 / 退货额'),
                  el('th', { className: 'num', 'aria-sort': ariaSortValue('promo_cost', ps.sortBy, ps.sortDir) }, '推广费 / 费比'),
                  el('th', { className: 'num' }, '采购 / 运费 / 扣点'),
                  el('th', { className: 'num', 'aria-sort': ariaSortValue('estimated_profit', ps.sortBy, ps.sortDir) }, '估算净利 / 保本ROI'),
                  el('th', null, '操作'),
                ),
              ),
              el('tbody', null, ...tableRows),
            ),
          )
        : el('div', { className: 'dash-muted profit-empty' }, '该日期区间内暂无订单或推广数据'),
    ),
  );
}

function renderSubSegmentedNav(items, activeKey, onSelect, ariaLabel) {
  return el(
    'div',
    { className: 'profit-sub-nav', role: 'tablist', 'aria-label': ariaLabel },
    ...items.map(([key, label]) => {
      const active = activeKey === key;
      return el(
        'button',
        {
          type: 'button',
          role: 'tab',
          'aria-selected': active ? 'true' : 'false',
          className: `profit-sub-btn${active ? ' is-active' : ''}`,
          onClick: () => onSelect(key),
        },
        label,
      );
    }),
  );
}

function renderSalesTab(ps, callbacks) {
  const analysis = ps.analysis;
  const s = analysis?.summary || null;
  const subTab = ps.salesSubTab || 'items';

  if (subTab === 'promo') {
    return el(
      'div',
      { className: 'profit-section-stack', 'data-panel': 'sales-tab' },
      el(
        'div',
        { className: 'profit-sub-bar' },
        renderSubSegmentedNav(
          [
            ['items', '按商品销售'],
            ['region', '按省市区分布'],
            ['promo', '推广日报诊断'],
          ],
          subTab,
          (k) => callbacks.onSubTabChange?.('sales', k),
          '销售情况二级视角',
        ),
        el(
          'span',
          { className: 'dash-muted' },
          '只读载入本地推广日报快照，定位花费异常与调整建议',
        ),
      ),
      renderPromoDiagnosticsTab(ps, callbacks),
    );
  }

  if (ps.loading && !analysis && subTab === 'items') {
    return el('div', { className: 'dash-card profit-empty' }, '正在加载销售与推广数据…');
  }
  if (!ps.shopKey) {
    return el(
      'div',
      { className: 'dash-card profit-empty' },
      el('div', { className: 'profit-empty-title' }, '尚未选择或导入店铺订单数据'),
      el('div', { className: 'dash-muted' }, '请先导入订单报表，即可查看按商品与按省市区的销售表现。'),
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-primary',
          onClick: () => callbacks.onTabChange('import'),
        },
        '去导入订单表',
      ),
    );
  }

  const allItems = Array.isArray(analysis?.items) ? analysis.items : [];
  const salesSortBy = ['gross_gmv', 'promo_cost', 'estimated_profit'].includes(ps.sortBy) ? ps.sortBy : 'gross_gmv';
  const sortedItems = sortItems(allItems, salesSortBy, ps.sortDir || 'desc');
  const effOrders = Number(s?.effective_orders ?? Math.max(0, Number(s?.total_orders || 0) - Number(s?.pre_ship_refund_orders || 0)));
  const effGmv = Number(s?.effective_gmv ?? s?.gross_gmv ?? 0);
  const aov = effOrders > 0 ? effGmv / effOrders : null;
  const totalPromo = Number(s?.total_promo_cost || 0);
  const overallRoi = totalPromo > 0 ? effGmv / totalPromo : null;

  const kpiStrip = s
    ? el(
        'div',
        { className: 'profit-kpi-grid profit-kpi-grid-4' },
        kpiCard(
          '有效实付成交',
          fmtMoney(effGmv),
          `有效 ${effOrders} 单（已发 ${s.shipped_orders || 0}）· 已剔除秒退 ${s.pre_ship_refund_orders || 0} 单`,
        ),
        kpiCard(
          '全店净实收',
          fmtMoney(s.net_sales),
          `均单客单价 ${fmtMoney(aov)} · 发货后退货 ${fmtMoney(s.post_ship_return_amount ?? s.total_refund_amount)}`,
        ),
        kpiCard(
          '推广花费 / 全站费比',
          fmtMoney(totalPromo),
          `全站费比 ${fmtPct(s.site_promo_ratio)} · 单品 ${fmtMoney(s.item_promo_cost)}${
            Number(s.unallocated_promo_cost || 0) > 0.01 ? ` · 全店托管 ${fmtMoney(s.unallocated_promo_cost)}` : ''
          }`,
        ),
        kpiCard(
          '全站成交 ROI / 净利',
          overallRoi !== null ? `ROI ${fmtRoi(overallRoi)}` : '--',
          `估算净利 ${fmtMoney(s.estimated_profit)} · 净利率 ${fmtPct(s.profit_margin)}`,
          Number(s.estimated_profit || 0) > 0 ? 'ok' : Number(s.estimated_profit || 0) < 0 ? 'err' : '',
        ),
      )
    : null;

  const salesItemsCard = el(
    'div',
    { className: 'dash-card' },
    el(
      'div',
      { className: 'profit-card-head' },
      el('span', { className: 'profit-card-title' }, `商品销售与推广明细（共 ${sortedItems.length} 款）`),
      el(
        'div',
        { className: 'profit-sort-row' },
        el('span', { className: 'dash-muted' }, '排序：'),
        ...[
          ['gross_gmv', '按实付'],
          ['promo_cost', '按推广费'],
          ['estimated_profit', '按净利'],
        ].map(([k, lbl]) => {
          const isActive = salesSortBy === k;
          const arrow = isActive ? (ps.sortDir === 'asc' ? ' ↑' : ' ↓') : '';
          return el(
            'button',
            {
              type: 'button',
              className: `dash-btn dash-btn-sm ${isActive ? 'dash-btn-primary' : ''}`,
              onClick: () => callbacks.onSortChange(k),
            },
            `${lbl}${arrow}`,
          );
        }),
      ),
    ),
    sortedItems.length
      ? el(
          'div',
          { className: 'profit-table-wrap' },
          el(
            'table',
            { className: 'dash-table profit-table' },
            el(
              'thead',
              null,
              el(
                'tr',
                null,
                el('th', null, '商品 / 编码'),
                el('th', { className: 'num', 'aria-sort': ariaSortValue('gross_gmv', salesSortBy, ps.sortDir) }, '有效实付 / 单量'),
                el('th', { className: 'num' }, '净实收 / 净件数'),
                el('th', { className: 'num', 'aria-sort': ariaSortValue('promo_cost', salesSortBy, ps.sortDir) }, '推广费 / ROI / 费比'),
                el('th', { className: 'num', 'aria-sort': ariaSortValue('estimated_profit', salesSortBy, ps.sortDir) }, '估算净利 / 保本ROI'),
                el('th', null, '操作'),
              ),
            ),
            el(
              'tbody',
              null,
              ...sortedItems.map((it) => {
                const pCls = it.estimated_profit > 0 ? 'is-pos' : it.estimated_profit < 0 ? 'is-neg' : '';
                const itemEffGmv = it.effective_gmv ?? it.gross_gmv;
                const itemEffOrders = it.effective_orders ?? Math.max(0, (it.total_orders || 0) - (it.pre_ship_refund_orders || 0));
                return el(
                  'tr',
                  null,
                  el(
                    'td',
                    { className: 'profit-col-item' },
                    el('div', { className: 'profit-item-name', title: it.item_name }, it.item_name || it.item_id),
                    el(
                      'div',
                      { className: 'dash-muted dash-mono' },
                      `ID: ${it.item_id}`,
                      it.sku_codes?.length ? ` · 编码: ${it.sku_codes.slice(0, 2).join('/')}` : '',
                    ),
                  ),
                  el(
                    'td',
                    { className: 'num' },
                    el('div', null, fmtMoney(itemEffGmv)),
                    el('div', { className: 'dash-muted' }, `${itemEffOrders} 单`),
                  ),
                  el(
                    'td',
                    { className: 'num' },
                    el('div', null, fmtMoney(it.net_sales)),
                    el('div', { className: 'dash-muted' }, `净 ${it.net_qty} 件`),
                  ),
                  el(
                    'td',
                    { className: 'num' },
                    el('div', null, fmtMoney(it.promo_cost)),
                    el('div', { className: 'dash-muted' }, `ROI ${fmtRoi(it.promo_roi)} · 费比 ${fmtPct(it.site_promo_ratio)}`),
                  ),
                  el(
                    'td',
                    { className: 'num' },
                    el('div', { className: `profit-val ${pCls}` }, fmtMoney(it.estimated_profit)),
                    el(
                      'div',
                      { className: 'dash-muted' },
                      `净利率 ${fmtPct(it.profit_margin)}${it.breakeven_roi ? ` · 保本ROI ${fmtRoi(it.breakeven_roi)}` : ''}`,
                    ),
                  ),
                  el(
                    'td',
                    null,
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm',
                        onClick: () => callbacks.onQuickEditCost(it),
                      },
                      it.cost_complete ? '调成本' : '配成本',
                    ),
                  ),
                );
              }),
            ),
          ),
        )
      : el('div', { className: 'dash-muted profit-empty' }, '该日期区间内暂无商品销售数据'),
  );

  const salesSubBar = el(
    'div',
    { className: 'profit-sub-bar' },
    renderSubSegmentedNav(
      [
        ['items', '按商品销售'],
        ['region', '按省市区分布'],
        ['promo', '推广日报诊断'],
      ],
      subTab,
      (k) => callbacks.onSubTabChange?.('sales', k),
      '销售情况二级视角',
    ),
    el(
      'span',
      { className: 'dash-muted' },
      subTab === 'region' ? '省 → 市 → 区销售分布下钻与热销主品排行' : '聚焦有效成交、推广费比与单品 ROI',
    ),
  );

  if (subTab === 'region') {
    return el(
      'div',
      { className: 'profit-section-stack', 'data-panel': 'sales-tab' },
      ps.completeness
        ? renderCompletenessBanner(ps.completeness, {
            onFixGap: callbacks.onFixGap || ((g) => callbacks.onTabChange(g.action_source_id === 'costs' ? 'costs' : 'import')),
            onApplyOverlapRange: callbacks.onApplyOverlapRange || null,
          })
        : null,
      salesSubBar,
      renderRegionAnalyticsTab(ps, callbacks, { focusMode: 'sales' }),
    );
  }

  return el(
    'div',
    { className: 'profit-section-stack', 'data-panel': 'sales-tab' },
    ps.completeness
      ? renderCompletenessBanner(ps.completeness, {
          onFixGap: callbacks.onFixGap || ((g) => callbacks.onTabChange(g.action_source_id === 'costs' ? 'costs' : 'import')),
          onApplyOverlapRange: callbacks.onApplyOverlapRange || null,
        })
      : null,
    kpiStrip,
    salesSubBar,
    salesItemsCard,
  );
}

function renderAftersalesTab(ps, callbacks) {
  const analysis = ps.analysis;
  const s = analysis?.summary || null;
  const subTab = ps.aftersalesSubTab || 'items';

  if (ps.loading && !analysis && subTab === 'items') {
    return el('div', { className: 'dash-card profit-empty' }, '正在加载售后退货与秒退数据…');
  }
  if (!ps.shopKey) {
    return el(
      'div',
      { className: 'dash-card profit-empty' },
      el('div', { className: 'profit-empty-title' }, '尚未选择或导入店铺数据'),
      el('div', { className: 'dash-muted' }, '请先导入订单表与售后表，即可查看发货后真实退货率、秒退率与省市区退货预警。'),
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-primary',
          onClick: () => callbacks.onTabChange('import'),
        },
        '去导入售后表',
      ),
    );
  }

  const allItems = Array.isArray(analysis?.items) ? analysis.items : [];
  const topReasons = Array.isArray(analysis?.top_refund_reasons) ? analysis.top_refund_reasons : [];
  const highReturnItems = allItems.filter((it) => Number(it.post_ship_return_rate || 0) >= 0.15);
  const highPreItems = allItems.filter((it) => Number(it.pre_ship_refund_rate || 0) >= 0.2);
  const includePending = s?.include_pending_refunds !== false;
  const effGmv = Number(s?.effective_gmv ?? s?.gross_gmv ?? 0);
  const postAmt = Number(s?.post_ship_return_amount ?? s?.total_refund_amount ?? 0);
  const postShareOfGmv = effGmv > 0 ? postAmt / effGmv : 0;
  const totalReturnShipCost = allItems.reduce((sum, it) => sum + Number(it.return_shipping_cost || 0), 0);

  const kpiStrip = s
    ? el(
        'div',
        { className: 'profit-kpi-grid profit-kpi-grid-4' },
        kpiCard(
          includePending ? '发货后真实退货率（含在途）' : '发货后真实退货率（仅已完结）',
          fmtPct(s.post_ship_return_rate),
          (s.post_ship_pending_orders || 0) > 0
            ? `共 ${s.post_ship_return_orders} 单（已退 ${s.post_ship_completed_orders ?? 0} + 在途 ${s.post_ship_pending_orders}）`
            : `共 ${s.post_ship_return_orders || 0} 单 / 已发 ${s.shipped_orders || 0} 单`,
          Number(s.post_ship_return_rate || 0) >= 0.15 ? 'warn' : 'ok',
        ),
        kpiCard(
          '发货后退货金额',
          fmtMoney(postAmt),
          `占有效成交 ${fmtPct(postShareOfGmv)} · 退货运费损耗 ${fmtMoney(totalReturnShipCost)}`,
          postAmt > 0 ? 'err' : '',
        ),
        kpiCard(
          '发货前秒退（已剔除）',
          fmtPct(s.pre_ship_refund_rate),
          `${s.pre_ship_refund_orders || 0} 单 · 无运费货损，仅拉低推广 ROI`,
          Number(s.pre_ship_refund_rate || 0) >= 0.2 ? 'warn' : '',
        ),
        kpiCard(
          '高退货预警商品（≥15%）',
          `${highReturnItems.length} 款`,
          topReasons[0] ? `Top 1 原因：${topReasons[0].reason}（${topReasons[0].count}）` : '暂无退货原因记录',
          highReturnItems.length > 0 ? 'warn' : 'ok',
        ),
      )
    : null;

  // 退货原因横向分布条卡片
  const totalReasonCount = topReasons.reduce((sum, r) => sum + Number(r.count || 0), 0);
  const reasonsCard = topReasons.length
    ? el(
        'div',
        { className: 'dash-card aftersales-reasons-card' },
        el(
          'div',
          { className: 'profit-card-head' },
          el('span', { className: 'profit-card-title' }, '主要退货原因分布'),
          el('span', { className: 'dash-muted' }, `统计前 ${topReasons.length} 项高频退货原因（共 ${totalReasonCount} 次）`),
        ),
        el(
          'div',
          { className: 'aftersales-reasons-bars' },
          ...topReasons.slice(0, 8).map((r) => {
            const share = totalReasonCount > 0 ? Number(r.count || 0) / totalReasonCount : 0;
            const widthPct = Math.max(4, Math.round(share * 100));
            return el(
              'div',
              { className: 'aftersales-reason-row' },
              el('span', { className: 'aftersales-reason-name', title: r.reason }, r.reason),
              el(
                'div',
                { className: 'aftersales-reason-track' },
                el('div', { className: 'aftersales-reason-fill', style: { width: `${widthPct}%` } }),
              ),
              el('span', { className: 'aftersales-reason-val' }, `${r.count} 次 · ${fmtPct(share)}`),
            );
          }),
        ),
      )
    : null;

  const curFilter = ps.aftersalesFilter || 'all';
  const curSortBy = ps.aftersalesSortBy || 'post_ship_return_rate';
  const curSortDir = ps.aftersalesSortDir || 'desc';
  const filteredItems = allItems.filter((it) => {
    if (curFilter === 'high_return') return Number(it.post_ship_return_rate || 0) >= 0.15;
    if (curFilter === 'high_pre') return Number(it.pre_ship_refund_rate || 0) >= 0.2;
    if (curFilter === 'has_return') return Number(it.post_ship_return_orders || 0) > 0 || Number(it.pre_ship_refund_orders || 0) > 0;
    return true;
  });
  const sortedItems = sortItems(filteredItems, curSortBy, curSortDir);

  const aftersalesItemsCard = el(
    'div',
    { className: 'dash-card' },
    el(
      'div',
      { className: 'profit-card-head' },
      el('span', { className: 'profit-card-title' }, `商品售后与退货明细（展示 ${sortedItems.length}/${allItems.length} 款）`),
      el(
        'div',
        { className: 'profit-sort-row' },
        ...[
          ['all', `全部 (${allItems.length})`],
          ['high_return', `高退货 ≥15% (${highReturnItems.length})`],
          ['high_pre', `高秒退 ≥20% (${highPreItems.length})`],
          ['has_return', '仅看有退货'],
        ].map(([fk, flbl]) =>
          el(
            'button',
            {
              type: 'button',
              className: `profit-alert-pill${fk === 'high_return' ? ' is-warn' : ''}${curFilter === fk ? ' is-active' : ''}`,
              onClick: () => callbacks.onAftersalesLocalChange?.({ aftersalesFilter: fk }),
            },
            flbl,
          ),
        ),
        el('span', { className: 'profit-toolbar-sep', 'aria-hidden': 'true' }),
        ...[
          ['post_ship_return_rate', '按发后退货率'],
          ['post_ship_return_amount', '按退货额'],
          ['pre_ship_refund_rate', '按秒退率'],
          ['gross_gmv', '按实付'],
        ].map(([sk, slbl]) => {
          const isActive = curSortBy === sk;
          const arrow = isActive ? (curSortDir === 'asc' ? ' ↑' : ' ↓') : '';
          return el(
            'button',
            {
              type: 'button',
              className: `dash-btn dash-btn-sm ${isActive ? 'dash-btn-primary' : ''}`,
              onClick: () =>
                callbacks.onAftersalesLocalChange?.({
                  aftersalesSortBy: sk,
                  aftersalesSortDir: isActive && curSortDir === 'desc' ? 'asc' : 'desc',
                }),
            },
            `${slbl}${arrow}`,
          );
        }),
      ),
    ),
    sortedItems.length
      ? el(
          'div',
          { className: 'profit-table-wrap' },
          el(
            'table',
            { className: 'dash-table profit-table' },
            el(
              'thead',
              null,
              el(
                'tr',
                null,
                el('th', null, '商品 / 编码'),
                el('th', { className: 'num', 'aria-sort': ariaSortValue('post_ship_return_rate', curSortBy, curSortDir) }, '发货后真实退货'),
                el('th', { className: 'num', 'aria-sort': ariaSortValue('post_ship_return_amount', curSortBy, curSortDir) }, '退货金额'),
                el('th', { className: 'num', 'aria-sort': ariaSortValue('pre_ship_refund_rate', curSortBy, curSortDir) }, '发货前秒退'),
                el('th', { className: 'num', 'aria-sort': ariaSortValue('gross_gmv', curSortBy, curSortDir) }, '有效单 / 实付'),
                el('th', { className: 'num' }, '退货运费损 / 净利'),
              ),
            ),
            el(
              'tbody',
              null,
              ...sortedItems.map((it) => {
                const rCls = (it.post_ship_return_rate || 0) >= 0.15 ? 'is-warn' : '';
                const pCls = it.estimated_profit > 0 ? 'is-pos' : it.estimated_profit < 0 ? 'is-neg' : '';
                const postCompleted =
                  it.post_ship_completed_orders ?? Math.max(0, (it.post_ship_return_orders || 0) - (it.post_ship_pending_orders || 0));
                const postPending = it.post_ship_pending_orders ?? 0;
                const postDetail =
                  postPending > 0
                    ? `已退 ${postCompleted} + 在途 ${postPending}`
                    : `${it.post_ship_return_orders || 0} 单`;
                const effOrders = it.effective_orders ?? Math.max(0, (it.total_orders || 0) - (it.pre_ship_refund_orders || 0));
                return el(
                  'tr',
                  null,
                  el(
                    'td',
                    { className: 'profit-col-item' },
                    el('div', { className: 'profit-item-name', title: it.item_name }, it.item_name || it.item_id),
                    el(
                      'div',
                      { className: 'dash-muted dash-mono' },
                      `ID: ${it.item_id}`,
                      it.sku_codes?.length ? ` · 编码: ${it.sku_codes.slice(0, 2).join('/')}` : '',
                    ),
                  ),
                  el(
                    'td',
                    { className: 'num' },
                    el('div', { className: `profit-rate ${rCls}` }, fmtPct(it.post_ship_return_rate)),
                    el('div', { className: 'dash-muted' }, postDetail),
                  ),
                  el('td', { className: 'num' }, fmtMoney(it.post_ship_return_amount ?? it.total_refund_amount)),
                  el(
                    'td',
                    { className: 'num' },
                    el('div', null, fmtPct(it.pre_ship_refund_rate)),
                    el('div', { className: 'dash-muted' }, `${it.pre_ship_refund_orders || 0} 单`),
                  ),
                  el(
                    'td',
                    { className: 'num' },
                    el('div', null, `${effOrders} 单`),
                    el('div', { className: 'dash-muted' }, fmtMoney(it.effective_gmv ?? it.gross_gmv)),
                  ),
                  el(
                    'td',
                    { className: 'num' },
                    el('div', null, `退运 ${fmtMoney(it.return_shipping_cost)}`),
                    el('div', { className: `profit-val ${pCls}` }, `净利 ${fmtMoney(it.estimated_profit)}`),
                  ),
                );
              }),
            ),
          ),
        )
      : el('div', { className: 'dash-muted profit-empty' }, '当前筛选条件下无匹配商品'),
  );

  const aftersalesSubBar = el(
    'div',
    { className: 'profit-sub-bar' },
    renderSubSegmentedNav(
      [
        ['items', '按商品退货'],
        ['region', '按省市区退货'],
      ],
      subTab,
      (k) => callbacks.onSubTabChange?.('aftersales', k),
      '售后情况二级视角',
    ),
    el(
      'span',
      { className: 'dash-muted' },
      subTab === 'region' ? '省 → 市 → 区退货率预警、秒退率与高频原因下钻' : '聚焦发货后真实退货、秒退异常与货损治理',
    ),
  );

  if (subTab === 'region') {
    const compactReasonsStrip = topReasons.length
      ? el(
          'div',
          { className: 'dash-card profit-reasons-card' },
          el('span', { className: 'profit-reasons-label' }, '主要退货原因分布：'),
          ...topReasons.slice(0, 6).map((r) => {
            const share = totalReasonCount > 0 ? Number(r.count || 0) / totalReasonCount : 0;
            return el('span', { className: 'profit-reason-chip' }, `${r.reason} (${r.count} · ${fmtPct(share)})`);
          }),
        )
      : null;

    return el(
      'div',
      { className: 'profit-section-stack', 'data-panel': 'aftersales-tab' },
      ps.completeness
        ? renderCompletenessBanner(ps.completeness, {
            onFixGap: callbacks.onFixGap || ((g) => callbacks.onTabChange(g.action_source_id === 'costs' ? 'costs' : 'import')),
            onApplyOverlapRange: callbacks.onApplyOverlapRange || null,
          })
        : null,
      aftersalesSubBar,
      compactReasonsStrip,
      renderRegionAnalyticsTab(ps, callbacks, { focusMode: 'aftersales' }),
    );
  }

  return el(
    'div',
    { className: 'profit-section-stack', 'data-panel': 'aftersales-tab' },
    ps.completeness
      ? renderCompletenessBanner(ps.completeness, {
          onFixGap: callbacks.onFixGap || ((g) => callbacks.onTabChange(g.action_source_id === 'costs' ? 'costs' : 'import')),
          onApplyOverlapRange: callbacks.onApplyOverlapRange || null,
        })
      : null,
    kpiStrip,
    reasonsCard,
    aftersalesSubBar,
    aftersalesItemsCard,
  );
}

function renderImportTab(ps, callbacks) {
  const shops = (ps.overview?.shops || []).filter((s) => s.platform === ps.importPlatform);
  const imports = ps.overview?.imports || [];
  const fileInput = el('input', {
    type: 'file',
    accept: '.xlsx,.csv',
    style: { display: 'none' },
    onChange: (e) => {
      const f = e.target?.files?.[0];
      if (f) callbacks.onPickFile(f);
      if (e.target) e.target.value = '';
    },
  });

  const pv = ps.importPreview;
  const res = ps.importResult;

  return el(
    'div',
    { className: 'profit-section-stack' },
    el(
      'div',
      { className: 'dash-card profit-import-card' },
      el('div', { className: 'profit-card-title' }, '导入官方订单表 / 售后退款表（.xlsx / .csv）'),
      el(
        'div',
        { className: 'dash-muted' },
        '拼多多：商家后台「订单列表」「售后列表」导出；淘宝：千牛「已卖出宝贝」「退款管理」导出。按订单号/售后单号自动去重，重复导入同一时间段不会翻倍。',
      ),
      el(
        'div',
        { className: 'profit-form-row' },
        el(
          'select',
          {
            className: 'dash-select',
            'aria-label': '导入平台',
            onChange: (e) => callbacks.onImportFieldChange({ importPlatform: e.target.value, importShopKey: '' }),
          },
          el('option', { value: 'pdd', selected: ps.importPlatform === 'pdd' }, '拼多多'),
          el('option', { value: 'tb', selected: ps.importPlatform === 'tb' }, '淘宝/天猫'),
        ),
        el(
          'select',
          {
            className: 'dash-select',
            'aria-label': '归属店铺',
            onChange: (e) => callbacks.onImportFieldChange({ importShopKey: e.target.value }),
          },
          el('option', { value: '', selected: !ps.importShopKey }, '新建或手填店铺名…'),
          ...shops.map((s) =>
            el('option', { value: s.shop_key, selected: ps.importShopKey === s.shop_key }, s.shop_name || s.shop_id || s.shop_key),
          ),
        ),
        !ps.importShopKey
          ? el('input', {
              type: 'text',
              className: 'dash-input',
              'aria-label': '新建或归属店铺名称',
              placeholder: '输入店铺名（与推广采集店铺名保持一致）',
              value: ps.importShopName || '',
              onInput: (e) => callbacks.onImportFieldChange({ importShopName: e.target.value }),
            })
          : null,
        el(
          'select',
          {
            className: 'dash-select',
            'aria-label': '报表类型',
            onChange: (e) => callbacks.onImportFieldChange({ importKind: e.target.value }),
          },
          el('option', { value: '', selected: !ps.importKind }, '自动识别（订单 / 售后）'),
          el('option', { value: 'orders', selected: ps.importKind === 'orders' }, '订单明细表'),
          el('option', { value: 'refunds', selected: ps.importKind === 'refunds' }, '售后 / 退款表'),
        ),
      ),
      el(
        'div',
        {
          className: 'profit-dropzone',
          onDragover: (e) => e.preventDefault?.(),
          onDrop: (e) => {
            e.preventDefault?.();
            const f = e.dataTransfer?.files?.[0];
            if (f) callbacks.onPickFile(f);
          },
        },
        fileInput,
        el('div', { className: 'profit-dropzone-text' }, '将导出的 .xlsx / .csv 拖入此处，或点击选择文件（先试算预览，确认后再入库）'),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-primary',
            disabled: ps.importLoading,
            onClick: () => fileInput.click?.(),
          },
          ps.importLoading ? '解析中…' : '选择文件',
        ),
      ),
      ps.importError ? el('div', { className: 'profit-banner err' }, ps.importError) : null,
      pv
        ? el(
            'div',
            { className: 'profit-preview-box' },
            el(
              'div',
              { className: 'profit-card-title' },
              `试算结果 · ${pv.filename || ''}（${pv.shop?.shop_name || pv.shop?.shop_id || ''}）`,
            ),
            ...(pv.sheets || []).map((sh) =>
              el(
                'div',
                { className: 'dash-muted' },
                `• ${sh.kind_label}（${sh.sheet_name}）：${sh.row_count} 行（将新增 ${sh.would_insert} · 更新 ${sh.would_update}）${sh.date_start ? ` · 日期 ${sh.date_start} ~ ${sh.date_end}` : ''}${sh.kind === 'orders' ? (sh.region_matched_rows > 0 ? ` · 含省市区 ${sh.region_matched_rows}/${sh.row_count} 行` : ' · 不含省市区列') : ''}`,
              ),
            ),
            el(
              'div',
              { className: 'profit-form-row', style: { marginTop: '4px' } },
              el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '本文件覆盖日期（用于记录 0 单日）：'),
              el('input', {
                type: 'date',
                className: 'dash-input profit-date-input',
                'aria-label': '覆盖开始日期',
                value: ps.importCoverageStart || '',
                onChange: (e) => callbacks.onImportFieldChange({ importCoverageStart: e.target.value, keepPreview: true }),
              }),
              el('span', { className: 'dash-muted' }, '至'),
              el('input', {
                type: 'date',
                className: 'dash-input profit-date-input',
                'aria-label': '覆盖结束日期',
                value: ps.importCoverageEnd || '',
                onChange: (e) => callbacks.onImportFieldChange({ importCoverageEnd: e.target.value, keepPreview: true }),
              }),
            ),
            el(
              'div',
              { className: 'profit-form-row' },
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-primary',
                  disabled:
                    ps.importLoading ||
                    !((pv.totals?.received ?? 0) > 0 || Boolean(ps.importCoverageStart && ps.importCoverageEnd)),
                  onClick: () => callbacks.onConfirmImport(),
                },
                ps.importLoading
                  ? '入库中…'
                  : (pv.totals?.received ?? 0) > 0
                    ? `确认入库 ${pv.totals?.received ?? 0} 行`
                    : '确认记录覆盖',
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn',
                  disabled: ps.importLoading,
                  onClick: () => callbacks.onClearImport(),
                },
                '取消',
              ),
            ),
          )
        : null,
      res
        ? el(
            'div',
            { className: 'profit-banner ok' },
            `✓ 入库完成（${res.shop?.shop_name || ''}）：新增 ${res.totals?.inserted ?? 0} 行 · 更新 ${res.totals?.updated ?? 0} 行`,
          )
        : null,
    ),
    el(
      'div',
      { className: 'dash-card' },
      el('div', { className: 'profit-card-title' }, '最近导入记录'),
      imports.length
        ? el(
            'div',
            { className: 'profit-table-wrap' },
            el(
              'table',
              { className: 'dash-table profit-table' },
              el(
                'thead',
                null,
                el(
                  'tr',
                  null,
                  el('th', null, '时间'),
                  el('th', null, '类型'),
                  el('th', null, '文件名'),
                  el('th', null, '日期区间'),
                  el('th', { className: 'num' }, '新增 / 更新'),
                ),
              ),
              el(
                'tbody',
                null,
                ...imports.map((imp) =>
                  el(
                    'tr',
                    null,
                    el('td', { className: 'dash-mono' }, String(imp.imported_at || '').slice(0, 16).replace('T', ' ')),
                    el('td', null, imp.kind === 'orders' ? '订单明细' : '售后退款'),
                    el('td', null, imp.filename || '-'),
                    el('td', { className: 'dash-mono' }, imp.date_start ? `${imp.date_start} ~ ${imp.date_end}` : '-'),
                    el('td', { className: 'num' }, `+${imp.inserted} / 更新 ${imp.updated}`),
                  ),
                ),
              ),
            ),
          )
        : el('div', { className: 'dash-muted' }, '暂无导入记录'),
    ),
  );
}

function filterCatalogItems(items, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return items;
  return items.filter((it) => {
    if (String(it.item_name || '').toLowerCase().includes(q)) return true;
    if (String(it.item_id || '').toLowerCase().includes(q)) return true;
    return (it.skus || []).some(
      (sk) =>
        String(sk.sku_code || '').toLowerCase().includes(q) ||
        String(sk.sku_spec || '').toLowerCase().includes(q),
    );
  });
}

function formatCatalogItemOption(it) {
  const totalSkus = Number(it.sku_count ?? it.total_sku_count ?? (it.skus || []).length ?? 0);
  const doneSkus = Number(it.configured_sku_count || 0);
  const pendingSkus = Math.max(0, totalSkus - doneSkus);
  const statusTag = pendingSkus > 0 ? `[待配 ${pendingSkus}/${totalSkus}]` : `[已配齐 ${totalSkus}/${totalSkus}]`;
  const rawName = String(it.item_name || it.item_id || '');
  const shortName = rawName.length > 28 ? `${rawName.slice(0, 28)}…` : rawName;
  const idTail = String(it.item_id || '').slice(-6);
  return `${statusTag} ${shortName}${idTail ? ` [ID:${idTail}]` : ''}（${it.orders || 0}单）`;
}

function renderCostPriceFields(f, callbacks) {
  return el(
    'div',
    { className: 'profit-cost-grid' },
    el(
      'label',
      { className: 'profit-field' },
      el('span', null, '单件采购成本（元，必填）'),
      el('input', {
        type: 'number',
        step: '0.01',
        min: '0',
        className: 'dash-input',
        placeholder: '如 48.5',
        value: String(f.unit_cost ?? ''),
        onInput: (e) => callbacks.onCostFormChange({ unit_cost: e.target.value }),
      }),
    ),
    el(
      'label',
      { className: 'profit-field' },
      el('span', null, '单件运费 / 快递包材（元，留空继承店铺默认）'),
      el('input', {
        type: 'number',
        step: '0.1',
        min: '0',
        className: 'dash-input',
        placeholder: '留空则自动继承店铺默认运费',
        value: String(f.shipping_cost ?? ''),
        onInput: (e) => callbacks.onCostFormChange({ shipping_cost: e.target.value }),
      }),
    ),
    el(
      'label',
      { className: 'profit-field' },
      el('span', null, '覆盖平台扣点率（%，留空继承店铺默认）'),
      el('input', {
        type: 'number',
        step: '0.1',
        min: '0',
        max: '100',
        className: 'dash-input',
        dataset: { rateUnit: 'percent', field: 'item_platform_fee_rate' },
        value:
          f.platform_fee_rate !== '' &&
          f.platform_fee_rate !== null &&
          f.platform_fee_rate !== undefined &&
          Number.isFinite(Number(f.platform_fee_rate))
            ? String(Math.round(Number(f.platform_fee_rate) * 10000) / 100)
            : '',
        onInput: (e) => {
          const raw = String(e.target?.value ?? '').trim();
          if (!raw) {
            callbacks.onCostFormChange({ platform_fee_rate: '' });
            return;
          }
          const v = Number(raw);
          if (Number.isFinite(v) && v >= 0 && v <= 100) {
            callbacks.onCostFormChange({ platform_fee_rate: Math.round(v * 10000) / 1000000 });
          }
        },
      }),
    ),
  );
}

function renderCostConfiguratorCard(ps, callbacks, defs) {
  const f = ps.costForm || {};
  const shops = ps.overview?.shops || [];
  const activeShopKey = ps.costCatalogShopKey || ps.shopKey || shops[0]?.shop_key || '';
  const catalog = ps.costCatalog && (!activeShopKey || ps.costCatalog.shop?.shop_key === activeShopKey)
    ? ps.costCatalog
    : null;
  const allItems = catalog?.items || [];
  const filteredItems = filterCatalogItems(allItems, ps.costItemSearch);
  const selectedItem =
    allItems.find((it) => it.item_id === ps.costSelectedItemId) ||
    filteredItems[0] ||
    null;
  const itemSkus = selectedItem?.skus || [];
  const validSkuKeySet = new Set(itemSkus.map((sk) => sk.cost_key));
  const selectedKeys = (ps.costSelectedSkuKeys || []).filter((k) => validSkuKeySet.has(k));
  const selectedKeySet = new Set(selectedKeys);
  const selectedSkus = itemSkus.filter((sk) => selectedKeySet.has(sk.cost_key));
  const unconfiguredSkus = itemSkus.filter((sk) => !sk.configured);
  const shopDefaultShip =
    catalog?.shop?.default_shipping_cost !== undefined && catalog?.shop?.default_shipping_cost !== null
      ? Number(catalog.shop.default_shipping_cost)
      : Number(defs?.shipping_cost ?? 0);

  const buildItemOptions = (items, curItemId) => {
    if (!items.length) {
      return [el('option', { value: '', selected: true }, '未匹配到商品，请修改搜索关键词')];
    }
    const opts = [];
    if (curItemId && !items.some((it) => it.item_id === curItemId)) {
      opts.push(el('option', { value: '', selected: true }, `已筛选出 ${items.length} 款商品，请选择…`));
    }
    for (const it of items) {
      opts.push(
        el('option', { value: it.item_id, selected: it.item_id === curItemId }, formatCatalogItemOption(it)),
      );
    }
    return opts;
  };

  const itemSelectEl = el(
    'select',
    {
      className: 'dash-select cost-item-select',
      'aria-label': '选择商品',
      onChange: (e) => {
        if (e.target.value) callbacks.onCostItemSelect?.(e.target.value);
      },
    },
    ...buildItemOptions(filteredItems, selectedItem?.item_id || ''),
  );

  const manualBody = el(
    'div',
    { className: 'cost-manual-stack' },
    el(
      'div',
      { className: 'dash-muted' },
      '适用于提前录入尚未产生订单的商家编码或商品 ID；已有订单的商品建议切换回「店铺 → 商品 → SKU 级联选择」。',
    ),
    el(
      'div',
      { className: 'profit-cost-grid' },
      el(
        'label',
        { className: 'profit-field' },
        el('span', null, '商家编码（推荐，可跨拼多多/淘宝共用）'),
        el('input', {
          type: 'text',
          className: 'dash-input',
          placeholder: '如 BCT0212-BK',
          value: f.sku_code || '',
          onInput: (e) => callbacks.onCostFormChange({ sku_code: e.target.value, cost_key: '' }),
        }),
      ),
      el(
        'label',
        { className: 'profit-field' },
        el('span', null, '或 平台 + 商品 ID（无商家编码时）'),
        el(
          'div',
          { className: 'profit-form-row' },
          el(
            'select',
            {
              className: 'dash-select',
              onChange: (e) => callbacks.onCostFormChange({ platform: e.target.value, cost_key: '' }),
            },
            el('option', { value: 'pdd', selected: f.platform === 'pdd' }, '拼多多'),
            el('option', { value: 'tb', selected: f.platform === 'tb' }, '淘宝'),
          ),
          el('input', {
            type: 'text',
            className: 'dash-input',
            placeholder: '商品 ID',
            value: f.item_id || '',
            onInput: (e) => callbacks.onCostFormChange({ item_id: e.target.value, cost_key: '' }),
          }),
        ),
      ),
      el(
        'label',
        { className: 'profit-field' },
        el('span', null, '商品名称 / 备注名'),
        el('input', {
          type: 'text',
          className: 'dash-input',
          placeholder: '便于辨认的名称',
          value: f.label || '',
          onInput: (e) => callbacks.onCostFormChange({ label: e.target.value }),
        }),
      ),
    ),
    renderCostPriceFields(f, callbacks),
    el(
      'div',
      { className: 'profit-form-row' },
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-primary',
          disabled: ps.costSaving,
          onClick: () => callbacks.onSaveCost(),
        },
        ps.costSaving ? '保存中…' : '保存成本配置',
      ),
    ),
  );

  const guidedBody = el(
    'div',
    { className: 'cost-guided-stack' },
    // Step 1: 店铺选择
    el(
      'div',
      { className: 'cost-step-block' },
      el(
        'div',
        { className: 'cost-step-head' },
        el('span', { className: 'cost-step-num' }, '1'),
        el('span', { className: 'cost-step-title' }, '选择店铺'),
      ),
      shops.length
        ? el(
            'select',
            {
              className: 'dash-select cost-step-select',
              'aria-label': '成本配置店铺',
              onChange: (e) => callbacks.onCostCatalogShopChange?.(e.target.value),
            },
            ...shops.map((s) =>
              el(
                'option',
                { value: s.shop_key, selected: s.shop_key === activeShopKey },
                `[${platformLabel(s.platform)}] ${s.shop_name || s.shop_key}`,
              ),
            ),
          )
        : el('div', { className: 'dash-muted' }, '请先导入订单数据，导入后可按店铺 → 商品 → SKU 勾选批量设置成本与运费。'),
    ),
    // Step 2: 商品选择
    shops.length
      ? el(
          'div',
          { className: 'cost-step-block' },
          el(
            'div',
            { className: 'cost-step-head' },
            el('span', { className: 'cost-step-num' }, '2'),
            el('span', { className: 'cost-step-title' }, '选择商品'),
            allItems.length
              ? el('span', { className: 'dash-muted' }, `共 ${allItems.length} 款历史在售商品（未配齐优先靠前）`)
              : null,
          ),
          ps.costCatalogLoading
            ? el('div', { className: 'dash-muted' }, '正在加载该店铺的商品与 SKU 目录…')
            : ps.costCatalogError
              ? el('div', { className: 'dash-notice dash-notice-err' }, ps.costCatalogError)
              : allItems.length
                ? el(
                    'div',
                    { className: 'cost-item-picker' },
                    el(
                      'div',
                      { className: 'cost-item-picker-row' },
                      el('input', {
                        type: 'search',
                        className: 'dash-input cost-item-search',
                        'aria-label': '搜索商品名称、ID 或商家编码',
                        placeholder: '按商品名 / 商品 ID / 商家编码快速筛选…',
                        value: ps.costItemSearch || '',
                        onInput: (e) => {
                          const q = e.target?.value ?? '';
                          callbacks.onCostItemSearchChange?.(q);
                          if (typeof itemSelectEl.replaceChildren === 'function') {
                            const nextFiltered = filterCatalogItems(allItems, q);
                            itemSelectEl.replaceChildren(...buildItemOptions(nextFiltered, selectedItem?.item_id || ''));
                          }
                        },
                      }),
                      itemSelectEl,
                    ),
                    selectedItem
                      ? el(
                          'div',
                          { className: 'cost-item-meta dash-muted' },
                          `商品 ID：${selectedItem.item_id} · 共 ${selectedItem.sku_count ?? itemSkus.length} 个 SKU（已配 ${selectedItem.configured_sku_count || 0} 个）· 历史 ${selectedItem.orders || 0} 单 / ${fmtMoney(selectedItem.gmv)}`,
                        )
                      : null,
                  )
                : el(
                    'div',
                    { className: 'dash-muted' },
                    '当前店铺暂无已导入订单的商品，可先去「数据导入」导入订单表，或点击右上角「手动输入编码 / 商品 ID」提前配置。',
                  ),
        )
      : null,
    // Step 3: SKU 多选
    selectedItem
      ? el(
          'div',
          { className: 'cost-step-block' },
          el(
            'div',
            { className: 'cost-step-head' },
            el('span', { className: 'cost-step-num' }, '3'),
            el('span', { className: 'cost-step-title' }, '选择 SKU（支持多选批量写入）'),
          ),
          el(
            'div',
            { className: 'cost-sku-toolbar' },
            el(
              'span',
              { className: 'cost-sku-count' },
              `已勾选 `,
              el('b', null, String(selectedKeys.length)),
              ` / ${itemSkus.length} 个 SKU`,
            ),
            el(
              'div',
              { className: 'cost-sku-quick-btns' },
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  disabled: itemSkus.length === 0 || selectedKeys.length === itemSkus.length,
                  onClick: () => callbacks.onCostSkuSelectBatch?.(itemSkus.map((sk) => sk.cost_key)),
                },
                `全选 (${itemSkus.length})`,
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  disabled: unconfiguredSkus.length === 0,
                  onClick: () => callbacks.onCostSkuSelectBatch?.(unconfiguredSkus.map((sk) => sk.cost_key)),
                },
                `仅选未配置 (${unconfiguredSkus.length})`,
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  disabled: selectedKeys.length === 0,
                  onClick: () => callbacks.onCostSkuSelectBatch?.([]),
                },
                '清空',
              ),
            ),
          ),
          el(
            'div',
            { className: 'cost-sku-grid' },
            ...itemSkus.map((sk) => {
              const checked = selectedKeySet.has(sk.cost_key);
              const cc = sk.current_cost;
              let statusText = '待配置';
              let statusCls = 'is-warn';
              if (sk.direct_configured && cc) {
                const shipTxt =
                  cc.shipping_cost !== null && cc.shipping_cost !== undefined
                    ? ` · 运 ${fmtMoney(cc.shipping_cost)}`
                    : '';
                statusText = `已配 ${fmtMoney(cc.unit_cost)}${shipTxt}`;
                statusCls = 'is-ok';
              } else if (sk.inherited_from_item && cc) {
                statusText = `继承整品 ${fmtMoney(cc.unit_cost)}`;
                statusCls = 'is-inherit';
              }
              return el(
                'label',
                {
                  className: `cost-sku-chip${checked ? ' is-selected' : ''}${sk.configured ? ' is-configured' : ' is-missing'}`,
                },
                el(
                  'div',
                  { className: 'cost-sku-chip-top' },
                  el('input', {
                    type: 'checkbox',
                    checked,
                    'aria-label': `选择 SKU ${sk.sku_spec || sk.sku_code || sk.cost_key}`,
                    onChange: () => callbacks.onCostSkuToggle?.(sk.cost_key),
                  }),
                  el('span', { className: 'cost-sku-spec' }, sk.sku_spec || sk.sku_code || '默认规格'),
                  el('span', { className: `cost-sku-status ${statusCls}` }, statusText),
                ),
                el(
                  'div',
                  { className: 'cost-sku-chip-meta' },
                  el(
                    'span',
                    { className: 'dash-mono' },
                    sk.sku_code ? `编码：${sk.sku_code}` : '无商家编码（按商品 ID 匹配）',
                  ),
                  el('span', null, `${sk.orders || 0} 单 · ${fmtMoney(sk.gmv)}`),
                ),
              );
            }),
          ),
        )
      : null,
    // Step 4: 设置采购成本与运费
    selectedItem
      ? el(
          'div',
          { className: 'cost-step-block' },
          el(
            'div',
            { className: 'cost-step-head' },
            el('span', { className: 'cost-step-num' }, '4'),
            el('span', { className: 'cost-step-title' }, '设置采购成本与运费'),
            el(
              'span',
              { className: 'dash-muted' },
              `店铺默认运费 ${fmtMoney(shopDefaultShip)}，运费留空将自动继承店铺默认`,
            ),
          ),
          el(
            'div',
            { className: 'cost-target-summary' },
            selectedSkus.length > 1
              ? `本次将把以下采购成本与运费统一批量写入已勾选的 ${selectedSkus.length} 个 SKU`
              : selectedSkus.length === 1
                ? `当前配置目标：${selectedSkus[0].sku_spec || selectedSkus[0].sku_code || selectedSkus[0].cost_key}${selectedSkus[0].sku_code ? `（${selectedSkus[0].sku_code}）` : ''}`
                : '请先在上方第 3 步勾选至少 1 个 SKU',
          ),
          renderCostPriceFields(f, callbacks),
          el(
            'div',
            { className: 'profit-form-row' },
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-primary',
                disabled: ps.costSaving || selectedKeys.length === 0,
                onClick: () => callbacks.onSaveCost(),
              },
              ps.costSaving
                ? '保存中…'
                : selectedKeys.length > 1
                  ? `批量保存已选 ${selectedKeys.length} 个 SKU 的成本与运费`
                  : '保存已选 SKU 的成本与运费',
            ),
          ),
        )
      : null,
  );

  return el(
    'div',
    { className: 'dash-card' },
    el(
      'div',
      { className: 'cost-config-head' },
      el('div', { className: 'profit-card-title' }, '商品 / SKU 成本与运费配置'),
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-sm',
          onClick: () => callbacks.onCostManualModeToggle?.(),
        },
        ps.costManualMode ? '返回店铺 → 商品 → SKU 级联选择' : '手动输入编码 / 商品 ID',
      ),
    ),
    ps.costManualMode ? manualBody : guidedBody,
  );
}

function renderCostsTab(ps, callbacks) {
  const defs = ps.defaultsDraft || ps.analysis?.shop_defaults || {
    shipping_cost: 0,
    platform_fee_rate: 0,
    return_shipping_cost: 0,
    return_loss_rate: 0,
    default_gross_margin_rate: 0.4,
  };
  const marginPctVal = Math.round(Number(defs.default_gross_margin_rate ?? 0.4) * 1000) / 10;
  const missing = ps.analysis?.missing_costs || [];
  const costs = ps.costs || [];

  return el(
    'div',
    { className: 'profit-section-stack' },
    ps.shopKey
      ? el(
          'div',
          { className: 'dash-card' },
          el('div', { className: 'profit-card-title' }, '当前店铺默认毛利率、费率与运费兜底（未单配的商品自动继承）'),
          el(
            'div',
            { className: 'profit-cost-grid' },
            el(
              'label',
              { className: 'profit-field' },
              el('span', null, '默认估算毛利率（%，默认 40%，未填 SKU 成本时自动按此估算）'),
              el('input', {
                type: 'number',
                step: '1',
                min: '0',
                max: '100',
                className: 'dash-input',
                value: String(marginPctVal),
                onInput: (e) => {
                  const raw = String(e.target?.value ?? '').trim();
                  if (!raw) return;
                  const v = Number(raw);
                  if (Number.isFinite(v) && v >= 0 && v <= 100) {
                    callbacks.onDefaultsChange({ default_gross_margin_rate: Math.round(v * 100) / 10000 });
                  }
                },
              }),
            ),
            el(
              'label',
              { className: 'profit-field' },
              el('span', null, '单均发货快递+包材（元）'),
              el('input', {
                type: 'number',
                step: '0.1',
                min: '0',
                className: 'dash-input',
                value: String(defs.shipping_cost ?? ''),
                onInput: (e) => callbacks.onDefaultsChange({ shipping_cost: e.target.value }),
              }),
            ),
            el(
              'label',
              { className: 'profit-field' },
              el('span', null, '默认平台扣点率（%，如 0.6 表示 0.6%）'),
              el('input', {
                type: 'number',
                step: '0.1',
                min: '0',
                max: '100',
                className: 'dash-input',
                dataset: { rateUnit: 'percent', field: 'default_platform_fee_rate' },
                value:
                  defs.platform_fee_rate !== '' && defs.platform_fee_rate !== null && defs.platform_fee_rate !== undefined && Number.isFinite(Number(defs.platform_fee_rate))
                    ? String(Math.round(Number(defs.platform_fee_rate) * 10000) / 100)
                    : '',
                onInput: (e) => {
                  const raw = String(e.target?.value ?? '').trim();
                  if (!raw) {
                    callbacks.onDefaultsChange({ platform_fee_rate: '' });
                    return;
                  }
                  const v = Number(raw);
                  if (Number.isFinite(v) && v >= 0 && v <= 100) {
                    callbacks.onDefaultsChange({ platform_fee_rate: Math.round(v * 10000) / 1000000 });
                  }
                },
              }),
            ),
            el(
              'label',
              { className: 'profit-field' },
              el('span', null, '退货单均运费险/退回成本（元）'),
              el('input', {
                type: 'number',
                step: '0.1',
                min: '0',
                className: 'dash-input',
                value: String(defs.return_shipping_cost ?? ''),
                onInput: (e) => callbacks.onDefaultsChange({ return_shipping_cost: e.target.value }),
              }),
            ),
            el(
              'label',
              { className: 'profit-field' },
              el('span', null, '退货货损率（%，0=可二次销售，10=按10%成本计损）'),
              el('input', {
                type: 'number',
                step: '1',
                min: '0',
                max: '100',
                className: 'dash-input',
                dataset: { rateUnit: 'percent', field: 'default_return_loss_rate' },
                value:
                  defs.return_loss_rate !== '' && defs.return_loss_rate !== null && defs.return_loss_rate !== undefined && Number.isFinite(Number(defs.return_loss_rate))
                    ? String(Math.round(Number(defs.return_loss_rate) * 10000) / 100)
                    : '',
                onInput: (e) => {
                  const raw = String(e.target?.value ?? '').trim();
                  if (!raw) {
                    callbacks.onDefaultsChange({ return_loss_rate: '' });
                    return;
                  }
                  const v = Number(raw);
                  if (Number.isFinite(v) && v >= 0 && v <= 100) {
                    callbacks.onDefaultsChange({ return_loss_rate: Math.round(v * 10000) / 1000000 });
                  }
                },
              }),
            ),
          ),
          el(
            'div',
            { className: 'profit-form-row' },
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-primary',
                disabled: ps.defaultsSaving,
                onClick: () => callbacks.onSaveDefaults(),
              },
              ps.defaultsSaving ? '保存中…' : '保存店铺默认参数',
            ),
          ),
        )
      : null,
    missing.length
      ? el(
          'div',
          { className: 'dash-card' },
          el('div', { className: 'profit-card-title' }, `待补录采购成本的商品 / SKU（${missing.length} 项）`),
          el(
            'div',
            { className: 'profit-missing-list' },
            ...missing.map((m) =>
              el(
                'div',
                { className: 'profit-missing-row' },
                el(
                  'div',
                  null,
                  el('b', null, m.label),
                  el('span', { className: 'dash-muted dash-mono' }, ` · ${m.cost_key} · ${m.orders} 单 / ${fmtMoney(m.gross_gmv)}`),
                ),
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-sm dash-btn-primary',
                    onClick: () => callbacks.onPickMissingCost(m),
                  },
                  '填入下方配置',
                ),
              ),
            ),
          ),
        )
      : null,
    renderCostConfiguratorCard(ps, callbacks, defs),
    el(
      'div',
      { className: 'dash-card' },
      el('div', { className: 'profit-card-title' }, `已配置的商品 / SKU 成本（${costs.length} 项）`),
      costs.length
        ? el(
            'div',
            { className: 'profit-table-wrap' },
            el(
              'table',
              { className: 'dash-table profit-table' },
              el(
                'thead',
                null,
                el(
                  'tr',
                  null,
                  el('th', null, '成本键'),
                  el('th', null, '名称'),
                  el('th', { className: 'num' }, '采购成本'),
                  el('th', { className: 'num' }, '快递覆写'),
                  el('th', { className: 'num' }, '扣点覆写'),
                  el('th', null, '操作'),
                ),
              ),
              el(
                'tbody',
                null,
                ...costs.map((c) =>
                  el(
                    'tr',
                    null,
                    el('td', { className: 'dash-mono' }, c.cost_key),
                    el('td', null, c.label || '-'),
                    el('td', { className: 'num' }, fmtMoney(c.unit_cost)),
                    el('td', { className: 'num' }, c.shipping_cost !== null && c.shipping_cost !== undefined ? fmtMoney(c.shipping_cost) : '继承默认'),
                    el('td', { className: 'num' }, c.platform_fee_rate !== null && c.platform_fee_rate !== undefined ? fmtPct(c.platform_fee_rate) : '继承默认'),
                    el(
                      'td',
                      null,
                      el(
                        'div',
                        { className: 'profit-form-row' },
                        el(
                          'button',
                          { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => callbacks.onEditExistingCost(c) },
                          '编辑',
                        ),
                        el(
                          'button',
                          { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => callbacks.onDeleteCost(c.cost_key) },
                          '删除',
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          )
        : el('div', { className: 'dash-muted' }, '暂无成本配置'),
    ),
  );
}

export function renderProfitAnalyticsView({ state: ps, callbacks }) {
  const allShops = ps.overview?.shops || [];
  const filteredShops =
    ps.platformFilter === 'all' ? allShops : allShops.filter((s) => s.platform === ps.platformFilter);
  const activeShop = allShops.find((s) => s.shop_key === ps.shopKey) || filteredShops[0] || null;
  const activePlat = activeShop?.platform || (ps.platformFilter !== 'all' ? ps.platformFilter : '');
  const samePlatShops = activePlat ? allShops.filter((s) => s.platform === activePlat) : [];
  let mergeGroup = samePlatShops.length >= 2 ? { platform: activePlat, shops: samePlatShops } : null;
  if (!mergeGroup) {
    for (const plat of ['tb', 'pdd']) {
      const list = allShops.filter((s) => s.platform === plat);
      if (list.length >= 2) {
        mergeGroup = { platform: plat, shops: list };
        break;
      }
    }
  }
  const mergeTargetKey =
    mergeGroup && mergeGroup.shops.some((s) => s.shop_key === ps.mergeTargetKey)
      ? ps.mergeTargetKey
      : mergeGroup
        ? (mergeGroup.shops.find((s) => s.shop_key === ps.shopKey) || mergeGroup.shops[0]).shop_key
        : '';
  const mergeSourceKey =
    mergeGroup &&
    mergeGroup.shops.some((s) => s.shop_key === ps.mergeSourceKey && s.shop_key !== mergeTargetKey)
      ? ps.mergeSourceKey
      : mergeGroup
        ? (mergeGroup.shops.find((s) => s.shop_key !== mergeTargetKey) || mergeGroup.shops[0]).shop_key
        : '';
  const describeShopForMerge = (s) => {
    const parts = [];
    const orders = Number(s?.finance?.order_lines || 0);
    const refunds = Number(s?.finance?.refund_count || 0);
    if (orders > 0) parts.push(`订单 ${orders} 行`);
    if (refunds > 0) parts.push(`售后 ${refunds} 条`);
    if (s?.last_collected_at) parts.push('含推广数据');
    const summary = parts.length ? parts.join(' · ') : '暂无导入数据';
    return `${s.shop_name || s.shop_id || s.shop_key}（${summary}）`;
  };
  const effectiveStart = ps.startDate || ps.analysis?.range?.start || '';
  const effectiveEnd = ps.endDate || ps.analysis?.range?.end || '';
  const activePreset = detectActiveDatePreset(effectiveStart, effectiveEnd, ps.overview?.today || '');
  const isCustomStart = Boolean(effectiveStart && activePreset === null);
  const isCustomEnd = Boolean(effectiveEnd && activePreset === null);

  const missingCostCount = Number(
    ps.analysis?.summary?.missing_cost_count ??
      (Array.isArray(ps.analysis?.items) ? ps.analysis.items.filter((it) => !it.cost_complete).length : 0),
  );
  const hasGapDot = ps.completeness?.level === 'severe' || ps.completeness?.level === 'partial';
  const normalizedTab =
    ps.tab === 'region' ? 'sales' : ps.tab === 'promo' ? 'sales' : ps.tab || 'overview';
  const isToolTab = ps.tab === 'import' || ps.tab === 'costs';

  return el(
    'main',
    { className: 'dash-main profit-main' },
    el(
      'header',
      { className: 'profit-cockpit-header' },
      el(
        'div',
        { className: 'profit-header-top' },
        el(
          'div',
          { className: 'profit-header-brand' },
          el('h1', { className: 'dash-page-title' }, '经营驾驶舱 · 利润与退货'),
          el('div', { className: 'dash-muted' }, '按总体经营、销售分布与售后退货分级看盘，省市区数据随业务视角按需下钻'),
        ),
        el(
          'div',
          { className: 'profit-util-nav', role: 'group', 'aria-label': '数据与成本配置工具' },
          el(
            'button',
            {
              type: 'button',
              className: `profit-util-btn${ps.tab === 'costs' ? ' is-active' : ''}`,
              'aria-pressed': ps.tab === 'costs' ? 'true' : 'false',
              onClick: () => callbacks.onTabChange('costs'),
            },
            svgIcon('sliders', { size: 14, className: 'profit-inline-icon' }),
            el('span', null, '成本与费率'),
            missingCostCount > 0 ? el('span', { className: 'profit-util-badge' }, String(missingCostCount)) : null,
          ),
          el(
            'button',
            {
              type: 'button',
              className: `profit-util-btn${ps.tab === 'import' ? ' is-active' : ''}`,
              'aria-pressed': ps.tab === 'import' ? 'true' : 'false',
              onClick: () => callbacks.onTabChange('import'),
            },
            svgIcon('layers', { size: 14, className: 'profit-inline-icon' }),
            el('span', null, '数据导入'),
            hasGapDot ? el('span', { className: 'profit-util-dot', 'aria-hidden': 'true' }) : null,
          ),
        ),
      ),
      el(
        'nav',
        { className: 'profit-primary-tabs', role: 'tablist', 'aria-label': '经营分析一级目录' },
        ...[
          ['overview', '总体情况'],
          ['sales', '销售情况'],
          ['aftersales', '售后情况'],
        ].map(([k, label]) => {
          const isActive = ps.tab !== 'costs' && ps.tab !== 'import' && normalizedTab === k;
          return el(
            'button',
            {
              type: 'button',
              role: 'tab',
              'aria-selected': isActive ? 'true' : 'false',
              className: `profit-primary-tab${isActive ? ' is-active' : ''}`,
              onClick: () => callbacks.onTabChange(k),
            },
            label,
          );
        }),
      ),
    ),
    ps.notice
      ? el('div', { className: `profit-banner ${ps.notice.tone === 'err' ? 'err' : 'ok'}` }, ps.notice.text)
      : null,
    ps.error ? el('div', { className: 'profit-banner err' }, ps.error) : null,
    isToolTab
      ? null
      : el(
          'div',
          { className: 'dash-card profit-toolbar-v2' },
      el(
        'div',
        { className: 'profit-toolbar-main' },
        el(
          'div',
          { className: 'profit-toolbar-group' },
          el(
            'select',
            {
              className: 'dash-select profit-platform-select',
              'aria-label': '筛选平台',
              onChange: (e) => callbacks.onFilterChange({ platformFilter: e.target.value }),
            },
            el('option', { value: 'all', selected: ps.platformFilter === 'all' }, '全部平台'),
            el('option', { value: 'pdd', selected: ps.platformFilter === 'pdd' }, '拼多多'),
            el('option', { value: 'tb', selected: ps.platformFilter === 'tb' }, '淘宝/天猫'),
          ),
          el(
            'select',
            {
              className: 'dash-select profit-shop-select',
              'aria-label': '选择店铺',
              onChange: (e) => callbacks.onFilterChange({ shopKey: e.target.value }),
            },
            !filteredShops.length ? el('option', { value: '' }, '暂无店铺（请先导入订单或推广报表）') : null,
            ...filteredShops.map((s) =>
              el(
                'option',
                { value: s.shop_key, selected: s.shop_key === ps.shopKey },
                `[${s.platform === 'pdd' ? '拼多多' : '淘宝'}] ${s.shop_name || s.shop_id || s.shop_key}`,
              ),
            ),
          ),
          mergeGroup && callbacks.onMergeShops
            ? el(
                'button',
                {
                  type: 'button',
                  className: `dash-btn dash-btn-sm${ps.mergeOpen ? ' dash-btn-primary' : ''}`,
                  title: '同一店铺在千牛与万相台被识别成不同名称时，可一键无损合并数据',
                  disabled: Boolean(ps.mergeLoading),
                  onClick: () =>
                    callbacks.onMergePanelChange?.({
                      mergeOpen: !ps.mergeOpen,
                      mergeTargetKey,
                      mergeSourceKey,
                    }),
                },
                ps.mergeOpen ? '收起合并' : '合并重复店铺',
              )
            : null,
        ),
        el('span', { className: 'profit-toolbar-sep', 'aria-hidden': 'true' }),
        el(
          'div',
          { className: 'profit-toolbar-group' },
          el('input', {
            type: 'date',
            className: `dash-input profit-date-input${isCustomStart ? ' is-active' : ''}`,
            'aria-label': '开始日期',
            value: effectiveStart,
            onChange: (e) => callbacks.onFilterChange({ startDate: e.target.value }),
          }),
          el('span', { className: 'dash-muted' }, '至'),
          el('input', {
            type: 'date',
            className: `dash-input profit-date-input${isCustomEnd ? ' is-active' : ''}`,
            'aria-label': '结束日期',
            value: effectiveEnd,
            onChange: (e) => callbacks.onFilterChange({ endDate: e.target.value }),
          }),
          callbacks.onQuickDatePreset
            ? el(
                'div',
                { className: 'ana-preset-group' },
                ...QUICK_DATE_PRESETS.map((d) => {
                  const isActive = activePreset === d;
                  return el(
                    'button',
                    {
                      type: 'button',
                      className: `ana-preset-btn${isActive ? ' is-active' : ''}`,
                      'aria-pressed': isActive ? 'true' : 'false',
                      disabled: !ps.shopKey || ps.loading,
                      onClick: () => callbacks.onQuickDatePreset(d),
                    },
                    d === 1 ? '昨日' : `近${d}天`,
                  );
                }),
              )
            : null,
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-primary profit-toolbar-refresh',
            disabled: ps.loading,
            onClick: () => callbacks.onRefresh(),
          },
          svgIcon('refresh', { size: 14, className: 'profit-inline-icon' }),
          el('span', null, ps.loading ? '计算中…' : '刷新分析'),
        ),
      ),
      el(
        'div',
        { className: 'profit-toolbar-sub' },
        el(
          'div',
          { className: 'profit-toolbar-group' },
          el('span', { className: 'dash-muted profit-toolbar-sub-label' }, '核算口径：'),
          callbacks.onMarginRateChange
            ? el(
                'label',
                { className: 'ana-margin-control', title: '未单独配置 SKU 成本时，按此默认毛利率动态估算利润' },
                el('span', { className: 'ana-control-label' }, '默认毛利'),
                el('input', {
                  type: 'number',
                  min: '0',
                  max: '100',
                  step: '1',
                  className: 'dash-input ana-margin-input',
                  'aria-label': '默认毛利率百分比',
                  disabled: !ps.shopKey || ps.defaultsSaving,
                  value: String(
                    Math.round(
                      Number(
                        ps.defaultsDraft?.default_gross_margin_rate ??
                          ps.analysis?.shop_defaults?.default_gross_margin_rate ??
                          0.4,
                      ) * 1000,
                    ) / 10,
                  ),
                  onChange: (e) => {
                    const raw = String(e.target?.value ?? '').trim();
                    if (!raw) return;
                    const v = Number(raw);
                    if (Number.isFinite(v) && v >= 0 && v <= 100) {
                      callbacks.onMarginRateChange(v);
                    }
                  },
                }),
                el('span', { className: 'ana-control-label' }, ps.defaultsSaving ? '保存中…' : '%'),
              )
            : null,
          el(
            'label',
            { className: 'ana-margin-control ana-toggle-control', title: '开启后把在途/处理中退货纳入真实退货率与保守净利；取消勾选可切回仅已完结退款' },
            el('input', {
              type: 'checkbox',
              'aria-label': '含在途退货',
              checked: ps.includePendingRefunds !== false,
              disabled: !ps.shopKey || ps.loading,
              onChange: (e) => callbacks.onFilterChange({ includePendingRefunds: Boolean(e.target?.checked) }),
            }),
            el('span', { className: 'ana-control-label' }, '含在途退货'),
          ),
        ),
        effectiveStart && effectiveEnd
          ? el('span', { className: 'dash-muted profit-toolbar-range-hint' }, `统计区间：${effectiveStart} ~ ${effectiveEnd}`)
          : null,
      ),
    ),
    !isToolTab && mergeGroup && ps.mergeOpen && callbacks.onMergeShops
      ? el(
          'div',
          { className: 'dash-card profit-merge-card', 'data-panel': 'shop-merge' },
          el(
            'div',
            { className: 'profit-card-head' },
            el(
              'strong',
              null,
              `合并同平台重复店铺（${mergeGroup.platform === 'tb' ? '淘宝/天猫' : '拼多多'}）`,
            ),
            el(
              'span',
              { className: 'dash-muted' },
              '将来源店铺的推广记录、订单、售后及全部扩展字段无损并入主店铺，并移除重复条目',
            ),
          ),
          el(
            'div',
            { className: 'profit-toolbar-group', style: { flexWrap: 'wrap', gap: '8px', marginTop: '8px' } },
            el('span', { className: 'dash-muted' }, '合并并移除：'),
            el(
              'select',
              {
                className: 'dash-select',
                'aria-label': '来源重复店铺',
                disabled: Boolean(ps.mergeLoading),
                onChange: (e) => callbacks.onMergePanelChange?.({ mergeSourceKey: e.target.value }),
              },
              ...mergeGroup.shops.map((s) =>
                el(
                  'option',
                  { value: s.shop_key, selected: s.shop_key === mergeSourceKey },
                  describeShopForMerge(s),
                ),
              ),
            ),
            el('span', { className: 'dash-muted' }, '→ 保留为主店铺：'),
            el(
              'select',
              {
                className: 'dash-select',
                'aria-label': '保留目标主店铺',
                disabled: Boolean(ps.mergeLoading),
                onChange: (e) => callbacks.onMergePanelChange?.({ mergeTargetKey: e.target.value }),
              },
              ...mergeGroup.shops.map((s) =>
                el(
                  'option',
                  { value: s.shop_key, selected: s.shop_key === mergeTargetKey },
                  describeShopForMerge(s),
                ),
              ),
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-primary',
                disabled: Boolean(ps.mergeLoading) || !mergeSourceKey || !mergeTargetKey || mergeSourceKey === mergeTargetKey,
                onClick: () => callbacks.onMergeShops(mergeSourceKey, mergeTargetKey),
              },
              ps.mergeLoading ? '合并中…' : '确认合并店铺',
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn',
                disabled: Boolean(ps.mergeLoading),
                onClick: () => callbacks.onMergePanelChange?.({ mergeOpen: false }),
              },
              '取消',
            ),
          ),
        )
      : null,
    ps.tab === 'overview'
      ? renderOverviewTab(ps, callbacks)
      : ps.tab === 'sales'
        ? renderSalesTab(ps, callbacks)
        : ps.tab === 'aftersales'
          ? renderAftersalesTab(ps, callbacks)
          : ps.tab === 'region'
            ? renderRegionAnalyticsTab(ps, callbacks, { focusMode: 'all' })
            : ps.tab === 'promo'
              ? renderPromoDiagnosticsTab(ps, callbacks)
              : ps.tab === 'import'
                ? renderImportTab(ps, callbacks)
                : renderCostsTab(ps, callbacks),
  );
}

function renderPromoDiagnosticsTab(ps, callbacks) {
  const summary = ps.promoSummary;
  const fileInput = el('input', {
    type: 'file',
    accept: '.json,application/json',
    style: { display: 'none' },
    onChange: async (e) => {
      const file = e.target?.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (parsed?.schema_version !== 'tb_promo_daily_summary.v1') {
          callbacks.onPromoSummaryLoaded?.(null, '仅支持 tb_promo_daily_summary.v1 标准总结 JSON 文件');
          return;
        }
        callbacks.onPromoSummaryLoaded?.(parsed, '');
      } catch (err) {
        callbacks.onPromoSummaryLoaded?.(null, `解析失败：${err?.message || err}`);
      }
    },
  });

  if (!summary) {
    return el(
      'div',
      { className: 'dash-card profit-empty' },
      fileInput,
      el('div', { className: 'profit-card-title' }, '推广只读诊断面板（直连 tb_promo_daily_summary.v1）'),
      el(
        'div',
        { className: 'dash-muted' },
        '载入本机 shoppilot-tb-promo 每日产出的 summaries/YYYY-MM-DD.v1.json，即可一屏查看账户余额、两周目标进度、红灯异常与直达后台操作步骤。',
      ),
      ps.promoSummaryError ? el('div', { className: 'profit-banner err' }, ps.promoSummaryError) : null,
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-primary',
          onClick: () => fileInput.click(),
        },
        '载入推广日报 JSON（.v1.json）',
      ),
    );
  }

  const ov = summary.overview || {};
  const t1 = ov.t1 || {};
  const d7 = ov.d7 || {};
  const reds = summary.findings?.red || [];
  const yellows = summary.findings?.yellow || [];
  const coldIgnored = summary.findings?.cold_start_ignore || [];

  return el(
    'div',
    { className: 'profit-section-stack' },
    fileInput,
    el(
      'div',
      { className: 'dash-card' },
      el(
        'div',
        { className: 'profit-card-head' },
        el(
          'div',
          null,
          el('div', { className: 'profit-card-title' }, `推广诊断快照 · ${summary.run_date || summary.stat_date || ''}`),
          el('div', { className: 'dash-muted' }, `统计日：${summary.stat_date || '-'} · 同步状态：${summary.sync?.status || '-'}`),
        ),
        el(
          'button',
          { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => fileInput.click() },
          '切换日报 JSON',
        ),
      ),
      el(
        'div',
        { className: 'profit-kpi-grid' },
        kpiCard('账户余额', fmtMoney(ov.balance), `在投计划 ${ov.active_plan_count ?? '-'} 个`, Number(ov.balance) < 100 ? 'err' : 'ok'),
        kpiCard('昨日花费 / CPC', fmtMoney(t1.cost), `CPC ${fmtMoney(t1.cpc)} · 点击 ${t1.clicks ?? '-'}`, ''),
        kpiCard('近7日 ROI / CPC', fmtRoi(d7.roi), `7日花费 ${fmtMoney(d7.cost)} · 7日CPC ${fmtMoney(d7.cpc)}`, Number(d7.roi) >= 5 ? 'ok' : 'warn'),
        kpiCard('红灯 / 黄灯异常', `${reds.length} 红 / ${yellows.length} 黄`, `冷启免打扰 ${coldIgnored.length} 款`, reds.length > 0 ? 'err' : 'ok'),
      ),
    ),
    reds.length
      ? el(
          'div',
          { className: 'dash-card' },
          el('div', { className: 'profit-card-title' }, `待处理红灯项（${reds.length}）`),
          el(
            'div',
            { className: 'profit-promo-list' },
            ...reds.map((f) =>
              el(
                'div',
                { className: 'profit-promo-finding is-red' },
                el(
                  'div',
                  { className: 'profit-promo-finding-head' },
                  el('strong', null, `[${f.target_name || f.code}] ${f.symptom || ''}`),
                  f.action_url
                    ? el(
                        'a',
                        {
                          className: 'dash-btn dash-btn-sm',
                          href: f.action_url,
                          target: '_blank',
                          rel: 'noopener noreferrer',
                        },
                        '直达后台',
                      )
                    : null,
                ),
                f.cause ? el('div', { className: 'dash-muted' }, `原因：${f.cause}`) : null,
                Array.isArray(f.solutions) && f.solutions.length
                  ? el('div', null, `建议动作：${f.solutions.join('；')}`)
                  : null,
              ),
            ),
          ),
        )
      : el('div', { className: 'profit-banner ok' }, '当前推广快照无红灯异常。'),
  );
}
