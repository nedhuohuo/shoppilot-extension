/**
 * 省 / 市 / 区三维度销售与售后分析视图（方案 A：水平双轨对比条 + 省市区下钻/平铺明细表，纯 DOM 构建，零 innerHTML）。
 */

import { el } from '../../shared/dom_primitives.js';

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

function returnToneClass(rate) {
  if (rate === null || rate === undefined || Number.isNaN(Number(rate))) return 'is-muted';
  const n = Number(rate);
  if (n >= 0.15) return 'is-err';
  if (n >= 0.1) return 'is-warn';
  return 'is-ok';
}

function returnRiskLabel(tone) {
  if (tone === 'is-err') return '高风险';
  if (tone === 'is-warn') return '预警';
  return '';
}

function renderReturnPill(rate, prefix = '') {
  const tone = returnToneClass(rate);
  const riskLabel = returnRiskLabel(tone);
  return el(
    'span',
    { className: `region-ret-pill ${tone}` },
    `${prefix}${fmtPct(rate)}`,
    riskLabel ? el('span', { className: 'region-risk-tag' }, ` · ${riskLabel}`) : null,
  );
}

function kpiCard(title, value, sub, tone = '') {
  return el(
    'div',
    { className: `profit-kpi-card${tone ? ` tone-${tone}` : ''}` },
    el('div', { className: 'profit-kpi-title' }, title),
    el('div', { className: 'profit-kpi-value' }, value),
    sub ? el('div', { className: 'profit-kpi-sub' }, sub) : null,
  );
}

function sortRegionRows(rows, sortBy, sortDir = 'desc') {
  const list = [...(rows || [])];
  const isAsc = sortDir === 'asc';
  const val = (r) => {
    const v = r?.[sortBy];
    if (v === null || v === undefined || Number.isNaN(Number(v))) {
      return isAsc ? 1e12 : -1e12;
    }
    return Number(v);
  };
  list.sort((a, b) => (isAsc ? val(a) - val(b) : val(b) - val(a)));
  return list;
}

function filterRegionRows(rows, { search = '', quickFilter = 'all', minShipped = 3 } = {}) {
  const kw = String(search || '').trim().toLowerCase();
  return (rows || []).filter((r) => {
    if (kw) {
      const hay = `${r.name || ''} ${r.province || ''} ${r.city || ''} ${r.district || ''}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    if (quickFilter === 'high_return') {
      return Number(r.shipped_orders || 0) >= minShipped && Number(r.post_ship_return_rate || 0) >= 0.15;
    }
    if (quickFilter === 'high_pre') {
      return Number(r.total_orders || 0) >= minShipped && Number(r.pre_ship_refund_rate || 0) >= 0.2;
    }
    return true;
  });
}

function levelLabel(level) {
  if (level === 'city') return '市';
  if (level === 'district') return '区 / 县';
  return '省';
}

function parentTagForRow(r, level, provFilter, cityFilter) {
  if (level === 'city' && !provFilter && r.province && r.province !== r.city) {
    return r.province;
  }
  if (level === 'district' && !cityFilter) {
    if (r.province && r.city && r.province !== r.city) return `${r.province} · ${r.city}`;
    return r.city || r.province || '';
  }
  return '';
}

export function renderRegionAnalyticsTab(ps, callbacks = {}, options = {}) {
  const focusMode = options.focusMode || 'all'; // 'all' | 'sales' | 'aftersales'
  const isSalesOnly = focusMode === 'sales';
  const isAftersalesOnly = focusMode === 'aftersales';

  if (!ps.shopKey) {
    return el(
      'div',
      { className: 'dash-card profit-empty' },
      el('div', { className: 'profit-empty-title' }, '尚未选择店铺'),
      el('div', { className: 'dash-muted' }, '请先选择店铺或导入订单报表，即可按省 / 市 / 区查看分布数据。'),
    );
  }
  if (ps.regionLoading && !ps.regionData) {
    return el(
      'div',
      { className: 'dash-card profit-empty' },
      isSalesOnly
        ? '正在按省 / 市 / 区聚合销售分布数据…'
        : isAftersalesOnly
          ? '正在按省 / 市 / 区聚合售后退货数据…'
          : '正在按省 / 市 / 区聚合销售与售后数据…',
    );
  }
  if (ps.regionError && !ps.regionData) {
    return el('div', { className: 'profit-banner err' }, ps.regionError);
  }
  const data = ps.regionData;
  if (!data) {
    return el('div', { className: 'dash-card profit-empty' }, '暂无地域分析数据');
  }

  const cov = data.coverage || {};
  const kpis = data.kpis || {};
  const allRows = Array.isArray(data.rows) ? data.rows : [];
  const unmatchedRow = data.unmatched_row || null;
  const itemOptions = Array.isArray(data.item_options) ? data.item_options : [];
  const curLevel = ps.regionLevel || data.filter?.level || 'province';
  const curMode = ps.regionMode || 'drill';
  const curProv = ps.regionProvince || '';
  const curCity = ps.regionCity || '';
  const curItemId = ps.regionItemId || '';
  const curSearch = ps.regionSearch || '';
  const curQuickFilter = isSalesOnly ? 'all' : ps.regionQuickFilter || 'all';
  const defaultSortBy = isAftersalesOnly ? 'post_ship_return_rate' : 'effective_gmv';
  const curSortBy = ps.regionSortBy || defaultSortBy;
  const curSortDir = ps.regionSortDir || 'desc';
  const minShipped = Number(kpis.high_return_min_orders || 3);

  const hasAnyRegion = Number(cov.matched_orders || 0) > 0;
  if (!hasAnyRegion) {
    return el(
      'div',
      { className: 'profit-section-stack' },
      el(
        'div',
        { className: 'dash-card profit-empty' },
        el('div', { className: 'profit-empty-title' }, '当前时间段内的订单尚未包含省 / 市 / 区信息'),
        el(
          'div',
          { className: 'dash-muted' },
          '拼多多请在「订单查询 → 批量导出 → 自定义报表字段」中勾选「省、市、区」导出并重新导入（历史订单会自动无损补齐地区，不会产生重复单）；淘宝千牛导出的「已卖出的宝贝」自带收货地址，重导即可自动脱敏提取省市区。',
        ),
        callbacks.onTabChange
          ? el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-primary',
                onClick: () => callbacks.onTabChange('import'),
              },
              '去导入含省市区的订单表',
            )
          : null,
      ),
    );
  }

  const filteredRows = sortRegionRows(
    filterRegionRows(allRows, { search: curSearch, quickFilter: curQuickFilter, minShipped }),
    curSortBy,
    curSortDir,
  );
  const topBars = filteredRows.slice(0, 10);

  const onQueryChange = (patch) => callbacks.onRegionQueryChange?.(patch);
  const onLocalChange = (patch) => callbacks.onRegionLocalChange?.(patch);
  const onDrillRow = (r) => {
    if (!r.drillable) return;
    if (curLevel === 'province') {
      onQueryChange({
        regionMode: 'drill',
        regionLevel: 'city',
        regionProvince: r.province,
        regionCity: '',
      });
    } else if (curLevel === 'city') {
      onQueryChange({
        regionMode: 'drill',
        regionLevel: 'district',
        regionProvince: r.province,
        regionCity: r.city,
      });
    }
  };

  const coverageBanner =
    Number(cov.unmatched_orders || 0) > 0
      ? el(
          'div',
          { className: 'profit-banner info' },
          el(
            'span',
            null,
            `已识别地区订单 ${fmtPct(cov.coverage_rate)}（${cov.matched_orders}/${cov.total_orders} 单），另有 ${cov.unmatched_orders} 单未含省市区信息（已归入明细表底部「未识别地区」行，保证与全店总计一致）。`,
          ),
          callbacks.onTabChange
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  onClick: () => callbacks.onTabChange('import'),
                },
                '补导含地区订单',
              )
            : null,
        )
      : null;

  const topSales = kpis.top_sales_region;
  const topAov = kpis.top_aov_region;
  const highReturnCnt = Number(kpis.high_return_count || 0);
  const worstReturnRegion =
    allRows
      .filter((r) => Number(r.shipped_orders || 0) >= minShipped)
      .sort((a, b) => Number(b.post_ship_return_rate || 0) - Number(a.post_ship_return_rate || 0))[0] ||
    allRows
      .filter((r) => Number(r.post_ship_return_orders || 0) > 0)
      .sort((a, b) => Number(b.post_ship_return_orders || 0) - Number(a.post_ship_return_orders || 0))[0] ||
    null;

  const kpiCards = isSalesOnly
    ? [
        kpiCard(
          '覆盖省 / 市 / 区',
          `${cov.provinces_count || 0} 省 · ${cov.cities_count || 0} 市`,
          `共 ${cov.districts_count || 0} 个区/县 · 地区识别率 ${fmtPct(cov.coverage_rate)}`,
        ),
        kpiCard(
          `成交 Top 1 ${levelLabel(curLevel)}`,
          topSales ? topSales.name : '--',
          topSales ? `${fmtMoney(topSales.effective_gmv)} · 占比 ${fmtPct(topSales.sales_share)}（${topSales.effective_orders} 单）` : '暂无数据',
          topSales ? 'ok' : '',
        ),
        kpiCard(
          `最高客单价${levelLabel(curLevel)}`,
          topAov ? topAov.name : '--',
          topAov ? `均单 ${fmtMoney(topAov.avg_order_value)} · 有效 ${topAov.effective_orders} 单` : '暂无数据',
        ),
      ]
    : isAftersalesOnly
      ? [
          kpiCard(
            '覆盖省 / 市 / 区',
            `${cov.provinces_count || 0} 省 · ${cov.cities_count || 0} 市`,
            `共 ${cov.districts_count || 0} 个区/县 · 地区识别率 ${fmtPct(cov.coverage_rate)}`,
          ),
          kpiCard(
            `高退货预警${levelLabel(curLevel)}（≥15%）`,
            `${highReturnCnt} 个`,
            `发货后真实退货率 ≥ 15%（已发 ≥ ${minShipped} 单）`,
            highReturnCnt > 0 ? 'warn' : 'ok',
          ),
          kpiCard(
            `退货率最高${levelLabel(curLevel)}`,
            worstReturnRegion ? worstReturnRegion.name : '--',
            worstReturnRegion
              ? `发后退货 ${fmtPct(worstReturnRegion.post_ship_return_rate)} · ${worstReturnRegion.post_ship_return_orders}/${worstReturnRegion.shipped_orders} 单`
              : '暂无退货记录',
            worstReturnRegion && Number(worstReturnRegion.post_ship_return_rate || 0) >= 0.15 ? 'err' : '',
          ),
        ]
      : [
          kpiCard(
            '覆盖省 / 市 / 区',
            `${cov.provinces_count || 0} 省 · ${cov.cities_count || 0} 市`,
            `共 ${cov.districts_count || 0} 个区/县 · 识别率 ${fmtPct(cov.coverage_rate)}`,
          ),
          kpiCard(
            `成交 Top 1 ${levelLabel(curLevel)}`,
            topSales ? topSales.name : '--',
            topSales ? `${fmtMoney(topSales.effective_gmv)} · 占比 ${fmtPct(topSales.sales_share)}（${topSales.effective_orders} 单）` : '暂无数据',
            topSales ? 'ok' : '',
          ),
          kpiCard(
            `高退货预警${levelLabel(curLevel)}（≥15%）`,
            `${highReturnCnt} 个`,
            `发货后真实退货率 ≥ 15%（已发 ≥ ${minShipped} 单）`,
            highReturnCnt > 0 ? 'warn' : 'ok',
          ),
          kpiCard(
            `最高客单价${levelLabel(curLevel)}`,
            topAov ? topAov.name : '--',
            topAov ? `均单 ${fmtMoney(topAov.avg_order_value)} · 有效 ${topAov.effective_orders} 单` : '暂无数据',
          ),
        ];

  const kpiGrid = el('div', { className: 'profit-kpi-grid' }, ...kpiCards);

  // 视角切换 + 面包屑 + 筛选控制条
  const modeButtons = [
    ['drill', 'province', '下钻模式', curMode === 'drill'],
    ['flat', 'province', '全量看省', curMode === 'flat' && curLevel === 'province'],
    ['flat', 'city', '全量看市', curMode === 'flat' && curLevel === 'city'],
    ['flat', 'district', '全量看区', curMode === 'flat' && curLevel === 'district'],
  ];

  const isRootCurrent = !curProv;
  const breadcrumbs = [
    el(
      'button',
      {
        type: 'button',
        className: `region-crumb-btn${isRootCurrent ? ' is-current' : ''}`,
        'aria-current': isRootCurrent ? 'location' : null,
        onClick: isRootCurrent
          ? null
          : () =>
              onQueryChange({
                regionMode: 'drill',
                regionLevel: 'province',
                regionProvince: '',
                regionCity: '',
              }),
      },
      '全国（按省）',
    ),
  ];
  if (curProv) {
    const isProvCurrent = !curCity;
    breadcrumbs.push(el('span', { className: 'region-crumb-sep' }, '/'));
    breadcrumbs.push(
      el(
        'button',
        {
          type: 'button',
          className: `region-crumb-btn${isProvCurrent ? ' is-current' : ''}`,
          'aria-current': isProvCurrent ? 'location' : null,
          onClick: isProvCurrent
            ? null
            : () =>
                onQueryChange({
                  regionMode: 'drill',
                  regionLevel: 'city',
                  regionProvince: curProv,
                  regionCity: '',
                }),
        },
        `${curProv}（按市）`,
      ),
    );
  }
  if (curCity) {
    breadcrumbs.push(el('span', { className: 'region-crumb-sep' }, '/'));
    breadcrumbs.push(
      el('span', { className: 'region-crumb-btn is-current', 'aria-current': 'location' }, `${curCity}（按区/县）`),
    );
  }

  // Top 10 水平对比条与明细表局部刷新构建器（保证搜索框输入时不触发全页重绘导致失焦/打断中文 IME）
  const rangeBadge = data.range?.start && data.range?.end ? `（${data.range.start} ~ ${data.range.end}）` : '';
  const barsSub = isSalesOnly
    ? '点击地区可下钻至市 / 区；条长代表有效实付成交占比'
    : '点击地区可直接下钻；退货率色标：绿 <10% · 黄 10–15% · 红 ≥15%';
  const getBarsTitle = (count) =>
    isSalesOnly
      ? `Top ${count} ${levelLabel(curLevel)}销售占比排行${rangeBadge}`
      : isAftersalesOnly
        ? `Top ${count} ${levelLabel(curLevel)}发货后退货率预警排行${rangeBadge}`
        : `Top ${count} ${levelLabel(curLevel)}成交 × 退货率对比${rangeBadge}`;
  const getTableTitle = (count) =>
    isSalesOnly
      ? `${levelLabel(curLevel)}销售分布明细（展示 ${count}/${allRows.length} 个）`
      : isAftersalesOnly
        ? `${levelLabel(curLevel)}售后退货明细（展示 ${count}/${allRows.length} 个）`
        : `${levelLabel(curLevel)}销售 × 售后明细（展示 ${count}/${allRows.length} 个）`;
  const lowCoverageWarn =
    Number(cov.unmatched_orders || 0) > 0
      ? el(
          'div',
          { className: 'dash-muted', style: { fontSize: '12px', marginBottom: '8px' } },
          `当前仅统计已含省市区的 ${cov.matched_orders}/${cov.total_orders} 单（地区识别率 ${fmtPct(cov.coverage_rate)}）；其余 ${cov.unmatched_orders} 单历史订单未含省市区列（已归入下方明细表「未识别地区」行，如需看全量省市区退货分布，请在拼多多/千牛重新导出含省市区的订单表覆盖导入，不会重复计单）。`,
        )
      : null;

  const buildBarRows = (bars) => {
    const maxGmv = bars.reduce((m, r) => Math.max(m, Number(r.effective_gmv || 0)), 0);
    const maxRate = bars.reduce((m, r) => Math.max(m, Number(r.post_ship_return_rate || 0)), 0);
    return bars.map((r) => {
      const pctWidth = isAftersalesOnly
        ? maxRate > 0
          ? Math.max(2, Math.round((Number(r.post_ship_return_rate || 0) / maxRate) * 100))
          : 0
        : maxGmv > 0
          ? Math.max(2, Math.round((Number(r.effective_gmv || 0) / maxGmv) * 100))
          : 0;
      const pTag = parentTagForRow(r, curLevel, curProv, curCity);
      const rTone = returnToneClass(r.post_ship_return_rate);
      const barFillCls = isSalesOnly ? 'is-sales' : rTone;
      return el(
        'div',
        {
          className: `region-bar-row${r.drillable ? ' is-drillable' : ''}`,
          role: r.drillable ? 'button' : null,
          tabindex: r.drillable ? '0' : null,
          onClick: r.drillable ? () => onDrillRow(r) : null,
          onKeydown: r.drillable
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault?.();
                  onDrillRow(r);
                }
              }
            : null,
        },
        el(
          'div',
          { className: 'region-bar-label' },
          el('span', { className: 'region-bar-name' }, r.name),
          pTag ? el('span', { className: 'region-sub-tag' }, pTag) : null,
        ),
        el(
          'div',
          { className: 'region-bar-track' },
          el('div', {
            className: `region-bar-fill ${barFillCls}`,
            style: { width: `${pctWidth}%` },
          }),
        ),
        el(
          'div',
          { className: 'region-bar-metrics' },
          isSalesOnly
            ? el('span', { className: 'region-bar-gmv' }, `${fmtMoney(r.effective_gmv)} (${fmtPct(r.sales_share)})`)
            : isAftersalesOnly
              ? renderReturnPill(r.post_ship_return_rate, '发后退货 ')
              : el('span', { className: 'region-bar-gmv' }, `${fmtMoney(r.effective_gmv)} (${fmtPct(r.sales_share)})`),
          isSalesOnly
            ? el('span', { className: 'dash-muted' }, `${r.effective_orders} 单 · 净 ${fmtMoney(r.net_sales)}`)
            : isAftersalesOnly
              ? el(
                  'span',
                  { className: 'dash-muted' },
                  `${r.post_ship_return_orders}/${r.shipped_orders}单 · ${fmtMoney(r.post_ship_return_amount)} · 秒退 ${fmtPct(r.pre_ship_refund_rate)}`,
                )
              : renderReturnPill(r.post_ship_return_rate, '发后退货 '),
        ),
      );
    });
  };

  // 明细表（根据 focusMode 只呈现对应业务列，消除冗余宽表）
  const renderTableRow = (r, { isUnmatched = false } = {}) => {
    const pTag = isUnmatched ? '' : parentTagForRow(r, curLevel, curProv, curCity);
    const nameCell =
      !isUnmatched && r.drillable
        ? el(
            'button',
            {
              type: 'button',
              className: 'region-drill-btn',
              onClick: () => onDrillRow(r),
            },
            r.name,
            el('span', { className: 'region-drill-arrow' }, ` → ${r.child_count}${curLevel === 'province' ? '市' : '区'}`),
          )
        : el('span', { className: 'region-name-plain' }, r.name);

    const regionTd = el(
      'td',
      null,
      el('div', { className: 'region-cell-main' }, nameCell),
      pTag ? el('div', { className: 'dash-muted' }, pTag) : null,
    );
    const ordersTd = el(
      'td',
      { className: 'num' },
      el('div', null, `${r.effective_orders} 单`),
      el('div', { className: 'dash-muted' }, `占比 ${fmtPct(r.sales_share)} · 净 ${r.net_qty} 件`),
    );
    const gmvTd = el(
      'td',
      { className: 'num' },
      el('div', null, fmtMoney(r.effective_gmv)),
      el('div', { className: 'dash-muted' }, `净实收 ${fmtMoney(r.net_sales)}`),
    );
    const aovVal =
      r.avg_order_value != null
        ? r.avg_order_value
        : Number(r.effective_orders || 0) > 0
          ? Number(r.effective_gmv || 0) / Number(r.effective_orders)
          : null;
    const aovTd = el('td', { className: 'num' }, fmtMoney(aovVal));
    const preTd = el(
      'td',
      { className: 'num' },
      el('div', null, fmtPct(r.pre_ship_refund_rate)),
      el('div', { className: 'dash-muted' }, `${r.pre_ship_refund_orders} 单 · ${fmtMoney(r.pre_ship_refund_amount)}`),
    );
    const postTd = el(
      'td',
      { className: 'num' },
      renderReturnPill(r.post_ship_return_rate),
      el(
        'div',
        { className: 'dash-muted' },
        `${r.post_ship_return_orders}/${r.shipped_orders}单 · ${fmtMoney(r.post_ship_return_amount)}`,
      ),
    );
    const reasonTd = el(
      'td',
      null,
      r.top_refund_reason
        ? el('span', { className: 'profit-reason-chip' }, `${r.top_refund_reason.reason} (${r.top_refund_reason.count})`)
        : el('span', { className: 'dash-muted' }, '—'),
    );
    const topItemTd = el(
      'td',
      { className: 'profit-col-item' },
      r.top_item
        ? el(
            'div',
            null,
            el('div', { className: 'region-top-item-name', title: r.top_item.item_name }, r.top_item.item_name),
            el('div', { className: 'dash-muted' }, `${r.top_item.effective_orders} 单 · ${fmtMoney(r.top_item.effective_gmv)}`),
          )
        : el('span', { className: 'dash-muted' }, '—'),
    );

    if (isSalesOnly) {
      return el('tr', { className: isUnmatched ? 'region-unmatched-row' : '' }, regionTd, ordersTd, gmvTd, aovTd, topItemTd);
    }
    if (isAftersalesOnly) {
      return el('tr', { className: isUnmatched ? 'region-unmatched-row' : '' }, regionTd, postTd, preTd, reasonTd, gmvTd, topItemTd);
    }
    return el(
      'tr',
      { className: isUnmatched ? 'region-unmatched-row' : '' },
      regionTd,
      ordersTd,
      gmvTd,
      preTd,
      postTd,
      reasonTd,
      topItemTd,
    );
  };

  const sortOptions = isSalesOnly
    ? [
        ['effective_gmv', '按实付'],
        ['effective_orders', '按单数'],
        ['net_sales', '按净实收'],
        ['avg_order_value', '按客单价'],
      ]
    : isAftersalesOnly
      ? [
          ['post_ship_return_rate', '按发后退货率'],
          ['post_ship_return_amount', '按退货额'],
          ['pre_ship_refund_rate', '按秒退率'],
          ['effective_gmv', '按实付'],
        ]
      : [
          ['effective_gmv', '按实付'],
          ['effective_orders', '按单数'],
          ['post_ship_return_rate', '按发后退货率'],
          ['pre_ship_refund_rate', '按秒退率'],
          ['net_sales', '按净实收'],
        ];

  const tableHeaders = isSalesOnly
    ? [
        el('th', null, levelLabel(curLevel)),
        el('th', { className: 'num' }, '有效单 / 占比'),
        el('th', { className: 'num' }, '有效实付 / 净实收'),
        el('th', { className: 'num' }, '均单客单价'),
        el('th', null, '主力热销商品'),
      ]
    : isAftersalesOnly
      ? [
          el('th', null, levelLabel(curLevel)),
          el('th', { className: 'num' }, '发货后真实退货'),
          el('th', { className: 'num' }, '发货前秒退'),
          el('th', null, '高频退货原因'),
          el('th', { className: 'num' }, '有效实付 / 净实收'),
          el('th', null, '主力商品'),
        ]
      : [
          el('th', null, levelLabel(curLevel)),
          el('th', { className: 'num' }, '有效单 / 占比'),
          el('th', { className: 'num' }, '有效实付 / 净实收'),
          el('th', { className: 'num' }, '发货前秒退'),
          el('th', { className: 'num' }, '发货后真实退货'),
          el('th', null, '高频退货原因'),
          el('th', null, '主力热销商品'),
        ];

  const buildTableBodyNodes = (rows, kw) => {
    const out = rows.length
      ? rows.map((r) => renderTableRow(r))
      : [
          el(
            'tr',
            null,
            el('td', { colSpan: tableHeaders.length, className: 'dash-muted', style: { textAlign: 'center', padding: '20px' } }, '当前筛选条件下无匹配地区'),
          ),
        ];
    if (unmatchedRow && !kw && curQuickFilter === 'all') {
      out.push(renderTableRow(unmatchedRow, { isUnmatched: true }));
    }
    return out;
  };

  const barsTitleEl = el('span', { className: 'profit-card-title' }, topBars.length ? getBarsTitle(topBars.length) : '');
  const barsSubEl = el('span', { className: 'dash-muted' }, topBars.length ? barsSub : '');
  const barsListEl = el('div', { className: 'region-bars-list' }, ...buildBarRows(topBars));
  const barsCard = el(
    'div',
    { className: 'dash-card', style: topBars.length ? null : { display: 'none' } },
    el('div', { className: 'profit-card-head' }, barsTitleEl, barsSubEl),
    lowCoverageWarn,
    barsListEl,
  );

  const tableTitleEl = el('span', { className: 'profit-card-title' }, getTableTitle(filteredRows.length));
  const tbodyEl = el('tbody', null, ...buildTableBodyNodes(filteredRows, curSearch));

  const tableCard = el(
    'div',
    { className: 'dash-card' },
    el(
      'div',
      { className: 'profit-card-head' },
      tableTitleEl,
      el(
        'div',
        { className: 'profit-sort-row' },
        el('span', { className: 'dash-muted' }, '排序：'),
        ...sortOptions.map(([k, lbl]) => {
          const isActive = curSortBy === k;
          const arrow = isActive ? (curSortDir === 'asc' ? ' ↑' : ' ↓') : '';
          return el(
            'button',
            {
              type: 'button',
              className: `dash-btn dash-btn-sm ${isActive ? 'dash-btn-primary' : ''}`,
              onClick: () =>
                onLocalChange({
                  regionSortBy: k,
                  regionSortDir: isActive && curSortDir === 'desc' ? 'asc' : 'desc',
                }),
            },
            `${lbl}${arrow}`,
          );
        }),
      ),
    ),
    el(
      'div',
      { className: 'profit-table-wrap' },
      el(
        'table',
        { className: 'dash-table profit-table' },
        el('thead', null, el('tr', null, ...tableHeaders)),
        tbodyEl,
      ),
    ),
  );

  const resetBtn = el(
    'button',
    {
      type: 'button',
      className: 'dash-btn dash-btn-sm',
      onClick: () => {
        onLocalChange({ regionSearch: '', regionQuickFilter: 'all' });
        if (curItemId) onQueryChange({ regionItemId: '' });
      },
    },
    '重置筛选',
  );

  const controlFilterRow = el(
    'div',
    { className: 'region-controls-row' },
    el(
      'select',
      {
        className: 'dash-select region-item-select',
        'aria-label': '按单品筛选地域数据',
        onChange: (e) => onQueryChange({ regionItemId: e.target.value }),
      },
      el('option', { value: '', selected: !curItemId }, '全部商品（全店口径）'),
      ...itemOptions.map((opt) =>
        el(
          'option',
          { value: opt.item_id, selected: opt.item_id === curItemId },
          `${opt.item_name.slice(0, 22)}${opt.item_name.length > 22 ? '…' : ''} [ID:${String(opt.item_id || '').slice(-6)}]（${opt.effective_orders}单 · ${fmtMoney(opt.effective_gmv)}）`,
        ),
      ),
    ),
    el('input', {
      type: 'search',
      className: 'dash-input region-search-input',
      'data-region-search': '1',
      'aria-label': '搜索省市区名称',
      placeholder: `搜索${levelLabel(curLevel)}名称…`,
      value: curSearch,
      onInput: (e) => {
        const val = e.target?.value ?? '';
        if (typeof tbodyEl.replaceChildren === 'function') {
          ps.regionSearch = val;
          callbacks.onRegionSearchOnly?.(val);
          syncFilteredView(val);
          return;
        }
        if (callbacks.onRegionSearchOnly) {
          callbacks.onRegionSearchOnly(val);
        } else {
          onLocalChange({ regionSearch: val });
        }
      },
    }),
    !isSalesOnly
      ? el(
          'button',
          {
            type: 'button',
            className: `profit-alert-pill is-warn${curQuickFilter === 'high_return' ? ' is-active' : ''}`,
            onClick: () =>
              onLocalChange({
                regionQuickFilter: curQuickFilter === 'high_return' ? 'all' : 'high_return',
                regionSortBy: 'post_ship_return_rate',
                regionSortDir: 'desc',
              }),
          },
          `高退货(≥15%) ${highReturnCnt}`,
        )
      : null,
    !isSalesOnly
      ? el(
          'button',
          {
            type: 'button',
            className: `profit-alert-pill${curQuickFilter === 'high_pre' ? ' is-active' : ''}`,
            onClick: () =>
              onLocalChange({
                regionQuickFilter: curQuickFilter === 'high_pre' ? 'all' : 'high_pre',
                regionSortBy: 'pre_ship_refund_rate',
                regionSortDir: 'desc',
              }),
          },
          '高秒退(≥20%)',
        )
      : null,
    curQuickFilter !== 'all' || curSearch || curItemId ? resetBtn : null,
  );

  const syncFilteredView = (kw) => {
    const nextFiltered = sortRegionRows(
      filterRegionRows(allRows, { search: kw, quickFilter: curQuickFilter, minShipped }),
      curSortBy,
      curSortDir,
    );
    const nextTopBars = nextFiltered.slice(0, 10);
    if (typeof barsListEl.replaceChildren === 'function') {
      barsTitleEl.textContent = nextTopBars.length ? getBarsTitle(nextTopBars.length) : '';
      barsSubEl.textContent = nextTopBars.length ? barsSub : '';
      barsListEl.replaceChildren(...buildBarRows(nextTopBars));
      barsCard.style.display = nextTopBars.length ? '' : 'none';
    }
    if (typeof tbodyEl.replaceChildren === 'function') {
      tableTitleEl.textContent = getTableTitle(nextFiltered.length);
      tbodyEl.replaceChildren(...buildTableBodyNodes(nextFiltered, kw));
    }
    if (typeof controlFilterRow.append === 'function' && typeof resetBtn.remove === 'function') {
      const shouldShowReset = curQuickFilter !== 'all' || Boolean(kw) || Boolean(curItemId);
      if (shouldShowReset && !resetBtn.parentNode) {
        controlFilterRow.append(resetBtn);
      } else if (!shouldShowReset && resetBtn.parentNode) {
        resetBtn.remove();
      }
    }
  };

  const controlCard = el(
    'div',
    { className: 'dash-card region-controls-card' },
    el(
      'div',
      { className: 'region-controls-row' },
      el(
        'div',
        { className: 'region-mode-group', role: 'group', 'aria-label': '地域维度视角' },
        ...modeButtons.map(([mode, lvl, label, active]) =>
          el(
            'button',
            {
              type: 'button',
              className: `dash-btn dash-btn-sm${active ? ' dash-btn-primary' : ''}`,
              'aria-pressed': active ? 'true' : 'false',
              onClick: () => {
                if (mode === 'drill') {
                  onQueryChange({
                    regionMode: 'drill',
                    regionLevel: curCity ? 'district' : curProv ? 'city' : 'province',
                  });
                } else {
                  onQueryChange({
                    regionMode: 'flat',
                    regionLevel: lvl,
                    regionProvince: '',
                    regionCity: '',
                  });
                }
              },
            },
            label,
          ),
        ),
      ),
      curMode === 'drill'
        ? el('nav', { className: 'region-breadcrumb', 'aria-label': '地域下钻路径' }, ...breadcrumbs)
        : el('span', { className: 'dash-muted' }, `当前平铺展示全国全部${levelLabel(curLevel)}排行`),
      ps.regionLoading ? el('span', { className: 'dash-muted' }, '刷新中…') : null,
    ),
    controlFilterRow,
  );

  return el(
    'div',
    { className: 'profit-section-stack', 'data-panel': 'region-analytics', 'data-focus': focusMode },
    coverageBanner,
    kpiGrid,
    controlCard,
    barsCard,
    tableCard,
  );
}
