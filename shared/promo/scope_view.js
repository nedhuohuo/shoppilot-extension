/**
 * 采集范围与资料库现状展示辅助（纯函数）：
 * - 将后端规划与覆盖明细转为结构化、具体的「已有什么 / 需要什么」视图模型；
 * - 供推广报表页悬浮抽屉（promo_bar.js）与侧边栏向导（promo_guide.js）共同复用。
 */

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toUtcDate(ymd) {
  const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function fmt(dt) {
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function expandRanges(ranges) {
  const out = [];
  for (const r of Array.isArray(ranges) ? ranges : []) {
    const start = toUtcDate(r?.start);
    const end = toUtcDate(r?.end);
    if (!start || !end || end < start) continue;
    for (let d = start; d <= end && out.length < 1000; d = new Date(d.getTime() + 86400000)) out.push(fmt(d));
  }
  return out;
}

export function compressDateStrings(dates) {
  const uniq = [...new Set((dates || []).filter((d) => toUtcDate(d)))].sort();
  if (!uniq.length) return [];
  const out = [];
  let start = uniq[0];
  let prev = uniq[0];
  let days = 1;
  for (let i = 1; i < uniq.length; i += 1) {
    const cur = uniq[i];
    const diff = toUtcDate(cur).getTime() - toUtcDate(prev).getTime();
    if (diff === 86400000) {
      prev = cur;
      days += 1;
    } else {
      out.push({ start, end: prev, days });
      start = cur;
      prev = cur;
      days = 1;
    }
  }
  out.push({ start, end: prev, days });
  return out;
}

export function shortDate(ymd) {
  return String(ymd || '').slice(5);
}

export function formatRange(range, { full = false } = {}) {
  if (!range?.start) return '';
  const s = full ? range.start : shortDate(range.start);
  const e = full ? range.end || range.start : shortDate(range.end || range.start);
  return range.end && range.end !== range.start ? `${s}~${e}` : s;
}

export function formatCollectedTime(isoOrDate, today = '') {
  const raw = String(isoOrDate || '').trim();
  if (!raw) return '';
  const m = raw.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/);
  if (!m) return raw;
  const datePart = m[1];
  const timePart = m[2] || '';
  const dayLabel = today && datePart === today ? '今日' : shortDate(datePart);
  return timePart ? `${dayLabel} ${timePart}` : dayLabel;
}

function sumRangeDays(ranges) {
  let total = 0;
  for (const r of Array.isArray(ranges) ? ranges : []) {
    if (typeof r?.days === 'number') total += r.days;
    else total += expandRanges([r]).length;
  }
  return total;
}

/** 规划 → 采集条短标签与色调。 */
export function describeScope(scope) {
  if (!scope) return { text: '采集范围待计算', tone: 'neutral' };
  if (!scope.recommended) {
    if (scope.fresh_unsettled_days) return { text: '无需采集 · 今日已完成', tone: 'success' };
    return { text: '无需采集 · 已全部结算', tone: 'success' };
  }
  const rec = scope.recommended;
  const parts = [`建议 ${shortDate(rec.start)}~${shortDate(rec.end)}`];
  if (scope.missing_days) parts.push(`缺${scope.missing_days}天`);
  if (scope.stale_days) parts.push(`刷新${scope.stale_days}天`);
  return { text: parts.join(' · '), tone: scope.missing_days ? 'warn' : 'primary' };
}

/** 缓冲记录覆盖了多少「需要采集」的日期（缺失 + 待刷新）。 */
export function computeScopeProgress(scope, records) {
  const needed = new Set([...expandRanges(scope?.missing), ...expandRanges(scope?.stale)]);
  const have = new Set((records || []).map((r) => r?.stat_date).filter(Boolean));
  const covered = [...needed].filter((d) => have.has(d)).length;
  const remaining = [...needed].filter((d) => !have.has(d)).sort();
  return { needed: needed.size, covered, remaining };
}

function entityUnit(entityKind) {
  if (entityKind === 'item') return '个商品';
  if (entityKind === 'campaign') return '个计划';
  return '';
}

/** 单张报表的具体「已有 + 需要」状态模型。 */
export function buildDatasetStatusView(item, { today = '' } = {}) {
  const ds = item?.dataset || {};
  const scope = item?.scope || null;
  const cov = item?.coverage || {};
  const effectiveToday = today || scope?.today || '';
  const entityKind = ds.entity_kind || 'account';
  const settleDays = scope?.settle_days ?? ds.settle_days ?? 0;
  const availableLagDays = Math.max(1, Number(scope?.available_lag_days ?? ds.available_lag_days ?? 1));
  const latestAvailableDate = String(scope?.window?.end || '');

  const missingDays = Number(scope?.missing_days || 0);
  const staleDays = Number(scope?.stale_days || 0);
  const freshScopeDays = Number(scope?.fresh_unsettled_days || 0);
  let pill = { text: '待计算', tone: 'neutral' };
  if (scope) {
    if (scope.status === 'missing' || missingDays > 0) {
      pill = { text: missingDays > 0 ? `需采集 · 缺 ${missingDays} 天` : '需采集', tone: 'warn' };
    } else if (scope.status === 'refresh' || staleDays > 0) {
      pill = { text: staleDays > 0 ? `需刷新 · ${staleDays} 天` : '需刷新', tone: 'primary' };
    } else if (freshScopeDays > 0) {
      pill = { text: '✓ 已完成（今日已更）', tone: 'success' };
    } else if (cov.days > 0) {
      pill = { text: '✓ 已完成（已结算）', tone: 'success' };
    } else {
      pill = { text: '✓ 已完成', tone: 'success' };
    }
  }

  const days = Number(cov.days || 0);
  const recordCount = Number(cov.record_count || 0);
  const entityCount = Number(cov.entity_count || 0);
  const settledDays = typeof cov.settled_days === 'number' ? cov.settled_days : Math.max(0, days - Number(cov.unsettled_days || 0));
  const unsettledDays = Number(cov.unsettled_days || 0);
  const freshUnsettledDays = Number(cov.fresh_unsettled_days ?? scope?.fresh_unsettled_days ?? 0);
  const lastCollectedText = formatCollectedTime(cov.last_collected_at || cov.last_collected_on, effectiveToday);
  const gaps = Array.isArray(cov.gaps) ? cov.gaps : [];
  const gapDays = sumRangeDays(gaps);

  let spanText = '';
  let headline = '暂无数据（0 天）';
  let breakdown = '资料库尚未入库该报表';
  if (days > 0) {
    spanText = cov.first_date === cov.last_date ? cov.first_date : `${cov.first_date} ~ ${cov.last_date}`;
    const countParts = [`${days} 天`];
    if (recordCount > 0) countParts.push(`${recordCount} 行`);
    const unit = entityUnit(entityKind);
    if (unit && entityCount > 0) countParts.push(`${entityCount} ${unit}`);
    headline = `${spanText}（${countParts.join(' · ')}）`;

    const parts = [];
    if (settledDays > 0) parts.push(`已结算 ${settledDays} 天`);
    if (unsettledDays > 0) {
      if (staleDays > 0 && freshUnsettledDays > 0) {
        parts.push(`待刷新 ${staleDays} 天`);
        parts.push(`今日已更 ${freshUnsettledDays} 天`);
      } else if (staleDays > 0) {
        parts.push(`待刷新 ${staleDays} 天`);
      } else if (freshUnsettledDays > 0) {
        parts.push(`${settleDays ? `${settleDays}天` : ''}结算期内 ${unsettledDays} 天（今日已更）`);
      } else {
        parts.push(`未结算 ${unsettledDays} 天`);
      }
    } else if (settledDays === 0) {
      parts.push(`共 ${days} 天`);
    }
    if (lastCollectedText) parts.push(`更新于 ${lastCollectedText}`);
    breakdown = parts.join(' · ');
  }

  const gapsText = gaps.length
    ? `中间缺口：${gaps.slice(0, 4).map((g) => formatRange(g)).join('、')}${gaps.length > 4 ? '…' : ''}（共 ${gapDays} 天）`
    : '';

  const rec = scope?.recommended || null;
  const recommendedText = rec ? `${rec.start} ~ ${rec.end}（${rec.days || expandRanges([rec]).length} 天）` : '';

  return {
    datasetId: ds.dataset_id || '',
    label: ds.label || ds.dataset_id || '',
    entityKind,
    settleDays,
    availableLagDays,
    latestAvailableDate,
    pill,
    have: {
      hasData: days > 0,
      days,
      recordCount,
      entityCount,
      spanText,
      headline,
      breakdown,
      gaps,
      gapsText,
      lastCollectedText,
    },
    need: {
      status: scope?.status || 'unknown',
      hasAction: Boolean(rec),
      firstTime: Boolean(scope?.first_time),
      recommended: rec,
      recommendedText,
      missing: scope?.missing || [],
      missingDays: Number(scope?.missing_days || 0),
      stale: scope?.stale || [],
      staleDays: Number(scope?.stale_days || 0),
      freshUnsettled: scope?.fresh_unsettled || [],
      freshUnsettledDays: Number(scope?.fresh_unsettled_days || 0),
      settledInRecommended: Number(scope?.settled_in_recommended || 0),
      backfill: scope?.backfill_range || null,
      maxLookbackStart: scope?.max_lookback_start || '',
    },
  };
}

function buildBackfillHint(backfill, maxLookbackStart, maxLookbackDays, { defaultLookbackDays = 30, importRecommended = false } = {}) {
  if (backfill?.start && backfill?.end) {
    const days = backfill.days || expandRanges([backfill]).length;
    const verb = importRecommended ? '可补导' : '可补采';
    const maxNote = maxLookbackStart ? `；平台最长可追溯至 ${maxLookbackStart}${maxLookbackDays ? `（${maxLookbackDays} 天）` : ''}` : '';
    return `如需补齐近 ${defaultLookbackDays || 30} 天，${verb} ${backfill.start} ~ ${backfill.end}（${days} 天）${maxNote}`;
  }
  return '';
}

/** 汇总「本次需要做什么」的核心结论，避免单表/多表信息割裂。 */
export function summarizeActionPlan({
  datasets = [],
  activeSpecId = '',
  today = '',
  importRecommended = false,
} = {}) {
  const list = Array.isArray(datasets) ? datasets : [];
  const views = list.map((item) => ({
    raw: item,
    view: buildDatasetStatusView(item, { today }),
  }));
  const hasAnyData = views.some((v) => v.view.have.hasData);
  const allFirstTime = views.length > 0 && views.every((v) => v.view.need.firstTime);

  if (!views.length) {
    return {
      needsCollect: false,
      verdictState: 'loading', // 'done' | 'collect' | 'refresh' | 'loading'
      verdictText: '正在检查采集状态',
      tone: 'neutral',
      badgeText: '待计算',
      headline: '正在根据资料库计算采集范围…',
      copyDateText: '',
      targetText: '',
      missingRanges: [],
      missingDays: 0,
      staleRanges: [],
      staleDays: 0,
      freshUnsettledRanges: [],
      freshUnsettledDays: 0,
      settleDays: 0,
      availableLagDays: 1,
      latestAvailableDate: '',
      settledInRecommended: 0,
      backfillHint: '',
      otherDatasetsNote: '',
      firstTime: false,
      hasAnyData: false,
    };
  }

  // 拼多多等「1 个文件覆盖多张表」模式：按全部报表合并给出唯一明确的导出建议
  if (importRecommended && views.length > 1) {
    const needing = views.filter((v) => v.view.need.hasAction);
    const missingDates = new Set();
    const staleDates = new Set();
    const freshDates = new Set();
    const backfillDates = new Set();
    let maxSettledInRec = 0;
    let settleDays = 0;
    let maxLookbackStart = '';
    let maxLookbackDays = 0;
    let defaultLookbackDays = 30;

    for (const { raw, view } of views) {
      settleDays = Math.max(settleDays, view.settleDays);
      for (const d of expandRanges(view.need.missing)) missingDates.add(d);
      for (const d of expandRanges(view.need.stale)) staleDates.add(d);
      for (const d of expandRanges(view.need.freshUnsettled)) freshDates.add(d);
      for (const d of expandRanges(view.need.backfill ? [view.need.backfill] : [])) backfillDates.add(d);
      maxSettledInRec = Math.max(maxSettledInRec, view.need.settledInRecommended);
      if (view.need.maxLookbackStart) maxLookbackStart = view.need.maxLookbackStart;
      if (raw?.dataset?.max_lookback_days) maxLookbackDays = raw.dataset.max_lookback_days;
      if (raw?.dataset?.default_lookback_days) defaultLookbackDays = raw.dataset.default_lookback_days;
    }
    // 同一天如果在某张表缺失，就不重复算到待刷新里
    for (const d of missingDates) staleDates.delete(d);

    const missingRanges = compressDateStrings([...missingDates]);
    const staleRanges = compressDateStrings([...staleDates]);
    const freshUnsettledRanges = compressDateStrings([...freshDates]);
    const missingDays = missingDates.size;
    const staleDays = staleDates.size;
    const freshUnsettledDays = freshDates.size;
    const maxLagDays = Math.max(1, ...views.map((v) => v.view.availableLagDays || 1));
    const latestAvail = views.find((v) => v.view.availableLagDays === maxLagDays && v.view.latestAvailableDate)?.view.latestAvailableDate || '';

    if (!needing.length) {
      const mergedBackfill = compressDateStrings([...backfillDates]);
      const backfillRange = mergedBackfill.length
        ? { start: mergedBackfill[0].start, end: mergedBackfill[mergedBackfill.length - 1].end, days: backfillDates.size }
        : null;
      const backfillHint = buildBackfillHint(backfillRange, maxLookbackStart, maxLookbackDays, {
        defaultLookbackDays,
        importRecommended: true,
      });
      return {
        needsCollect: false,
        verdictState: 'done',
        verdictText: '✓ 无需采集 · 已完成',
        tone: 'success',
        badgeText: freshUnsettledDays ? '今日已完成' : '已全部结算',
        headline: '今日数据已全部入库，无需再次采集',
        copyDateText: '',
        targetText: '',
        missingRanges: [],
        missingDays: 0,
        staleRanges: [],
        staleDays: 0,
        freshUnsettledRanges,
        freshUnsettledDays,
        settleDays,
        availableLagDays: maxLagDays,
        latestAvailableDate: latestAvail,
        settledInRecommended: 0,
        backfillHint,
        otherDatasetsNote: '',
        firstTime: false,
        hasAnyData,
      };
    }

    let allNeededDates = [...missingDates, ...staleDates].sort();
    // 兼容精简/旧版后端载荷（仅返回 recommended 而无 missing/stale 明细）
    if (!allNeededDates.length) {
      allNeededDates = [
        ...new Set(needing.flatMap((n) => expandRanges(n.view.need.recommended ? [n.view.need.recommended] : []))),
      ].sort();
    }
    const start = allNeededDates[0];
    const end = allNeededDates[allNeededDates.length - 1];
    const spanDays = expandRanges([{ start, end }]).length;
    // 剔除已包含在本次主建议区间内的补历史日期，避免重复提示
    const remainingBackfill = [...backfillDates].filter((d) => d < start || d > end).sort();
    const backfillRange = remainingBackfill.length
      ? { start: remainingBackfill[0], end: remainingBackfill[remainingBackfill.length - 1], days: remainingBackfill.length }
      : null;
    const backfillHint = buildBackfillHint(backfillRange, maxLookbackStart, maxLookbackDays, {
      defaultLookbackDays,
      importRecommended: true,
    });

    const badgeParts = [];
    if (missingDays) badgeParts.push(`缺 ${missingDays} 天`);
    if (staleDays) badgeParts.push(`待刷新 ${staleDays} 天`);
    if (!badgeParts.length) badgeParts.push(`共 ${spanDays} 天`);
    const targetNames = needing.map((v) => v.view.label).join(' + ');
    const targetText =
      needing.length === views.length
        ? `目标报表：${targetNames}（勾选「商品推广」导 1 个 .xlsx 即可全部覆盖）`
        : `需补报表：${targetNames}（勾选「商品推广」导出 .xlsx 导入即可自动补齐）`;

    return {
      needsCollect: true,
      verdictState: missingDays ? 'collect' : 'refresh',
      verdictText: missingDays ? '● 需要采集 · 未完成' : '↻ 需要刷新 · 数据未结算',
      tone: missingDays ? 'warn' : 'primary',
      badgeText: badgeParts.join(' · '),
      headline: allFirstTime
        ? `首次采集 · 建议导出 ${start} ~ ${end}（近 ${spanDays} 天）`
        : `建议导出 ${start} ~ ${end}（共 ${spanDays} 天）`,
      copyDateText: `${start} ~ ${end}`,
      targetText,
      missingRanges,
      missingDays,
      staleRanges,
      staleDays,
      freshUnsettledRanges,
      freshUnsettledDays,
      settleDays,
      availableLagDays: maxLagDays,
      latestAvailableDate: latestAvail,
      settledInRecommended: maxSettledInRec,
      backfillHint,
      otherDatasetsNote: '',
      firstTime: allFirstTime,
      hasAnyData,
    };
  }

  // 侧边栏总览模式（无特定 activeSpecId 的多表非导入平台，如淘宝）：跨全部报表汇总，避免误报绿灯
  if (!activeSpecId && views.length > 1) {
    const needing = views.filter((v) => v.view.need.hasAction);
    const anyMissing = needing.some((v) => v.view.need.missingDays > 0);
    const totalFresh = Math.max(0, ...views.map((v) => v.view.need.freshUnsettledDays));
    const maxSettle = Math.max(0, ...views.map((v) => v.view.settleDays));
    const maxLagDays = Math.max(1, ...views.map((v) => v.view.availableLagDays || 1));
    const latestAvail = views.find((v) => v.view.availableLagDays === maxLagDays && v.view.latestAvailableDate)?.view.latestAvailableDate || '';
    if (!needing.length) {
      return {
        needsCollect: false,
        verdictState: 'done',
        verdictText: '✓ 无需采集 · 已完成',
        tone: 'success',
        badgeText: totalFresh ? '今日已完成' : '已全部结算',
        headline: '今日数据已全部入库，无需再次采集',
        copyDateText: '',
        targetText: '',
        missingRanges: [],
        missingDays: 0,
        staleRanges: [],
        staleDays: 0,
        freshUnsettledRanges: [],
        freshUnsettledDays: totalFresh,
        settleDays: maxSettle,
        availableLagDays: maxLagDays,
        latestAvailableDate: latestAvail,
        settledInRecommended: 0,
        backfillHint: '',
        otherDatasetsNote: '',
        firstTime: false,
        hasAnyData,
      };
    }
    return {
      needsCollect: true,
      verdictState: anyMissing ? 'collect' : 'refresh',
      verdictText: anyMissing ? '● 需要采集 · 未完成' : '↻ 需要刷新 · 数据未结算',
      tone: anyMissing ? 'warn' : 'primary',
      badgeText: `${needing.length}/${views.length} 张表待采`,
      headline: `共 ${needing.length} 张报表待补充或刷新`,
      copyDateText: '',
      targetText: needing.map((n) => `${n.view.label}（${n.view.pill.text}）`).join('、'),
      missingRanges: [],
      missingDays: 0,
      staleRanges: [],
      staleDays: 0,
      freshUnsettledRanges: [],
      freshUnsettledDays: 0,
      settleDays: maxSettle,
      availableLagDays: maxLagDays,
      latestAvailableDate: latestAvail,
      settledInRecommended: 0,
      backfillHint: '',
      otherDatasetsNote: '',
      firstTime: allFirstTime,
      hasAnyData,
    };
  }

  // 淘宝等「逐表分别采集」页面模式：聚焦当前选中的报表，并附带其他报表待采提醒
  const active = views.find((v) => v.view.datasetId === activeSpecId) || views[0];
  const { raw, view } = active;
  const others = views.filter((v) => v.view.datasetId !== view.datasetId && v.view.need.hasAction);
  const otherDatasetsNote = others.length
    ? `其余待采报表：${others
        .map((o) => `${o.view.label}（${o.view.pill.text}）`)
        .join('、')}`
    : '';
  const backfillHint = buildBackfillHint(
    view.need.backfill,
    view.need.maxLookbackStart,
    raw?.dataset?.max_lookback_days,
    { defaultLookbackDays: raw?.dataset?.default_lookback_days || 30, importRecommended: Boolean(importRecommended) },
  );

  if (!view.need.hasAction) {
    return {
      needsCollect: false,
      verdictState: 'done',
      verdictText: '✓ 无需采集 · 已完成',
      tone: 'success',
      badgeText: view.need.freshUnsettledDays ? '今日已完成' : '已全部结算',
      headline: `「${view.label}」今日已完成，无需再次采集`,
      copyDateText: '',
      targetText: '',
      missingRanges: [],
      missingDays: 0,
      staleRanges: [],
      staleDays: 0,
      freshUnsettledRanges: view.need.freshUnsettled,
      freshUnsettledDays: view.need.freshUnsettledDays,
      settleDays: view.settleDays,
      availableLagDays: view.availableLagDays,
      latestAvailableDate: view.latestAvailableDate,
      settledInRecommended: 0,
      backfillHint,
      otherDatasetsNote,
      firstTime: false,
      hasAnyData,
    };
  }

  const rec = view.need.recommended;
  const spanDays = rec.days || expandRanges([rec]).length;
  const badgeParts = [];
  if (view.need.missingDays) badgeParts.push(`缺 ${view.need.missingDays} 天`);
  if (view.need.staleDays) badgeParts.push(`待刷新 ${view.need.staleDays} 天`);
  if (!badgeParts.length) badgeParts.push(`共 ${spanDays} 天`);

  return {
    needsCollect: true,
    verdictState: view.need.missingDays ? 'collect' : 'refresh',
    verdictText: view.need.missingDays ? '● 需要采集 · 未完成' : '↻ 需要刷新 · 数据未结算',
    tone: view.need.missingDays ? 'warn' : 'primary',
    badgeText: badgeParts.join(' · '),
    headline: view.need.firstTime
      ? `首次采集 · 建议选择 ${rec.start} ~ ${rec.end}（近 ${spanDays} 天）`
      : `建议选择 ${rec.start} ~ ${rec.end}（共 ${spanDays} 天）`,
    copyDateText: `${rec.start} ~ ${rec.end}`,
    targetText: `当前报表：${view.label}`,
    missingRanges: view.need.missing,
    missingDays: view.need.missingDays,
    staleRanges: view.need.stale,
    staleDays: view.need.staleDays,
    freshUnsettledRanges: view.need.freshUnsettled,
    freshUnsettledDays: view.need.freshUnsettledDays,
    settleDays: view.settleDays,
    availableLagDays: view.availableLagDays,
    latestAvailableDate: view.latestAvailableDate,
    settledInRecommended: view.need.settledInRecommended,
    backfillHint,
    otherDatasetsNote,
    firstTime: view.need.firstTime,
    hasAnyData,
  };
}
