/**
 * 推广报表行 → 规范化记录构建器（纯函数）。
 *
 * 输入两种来源：
 * - DOM 表格：{ headers: string[], rows: string[][] }（页面所见文本）；
 * - 被动捕获的接口 JSON 行：object[]（页面自身已发起的请求，插件不额外请求）。
 * 输出统一记录：{ stat_date, entity_id, entity_name, metrics, extra }，与后端 /promo/ingest 契约一致。
 */

import {
  PROMO_METRIC_KEYS,
  extractPrimaryMetricText,
  isDateHeader,
  isSummaryRowLabel,
  matchEntityRole,
  matchMetricKey,
  normalizeHeader,
  normalizeMetricValue,
  parseStatDate,
} from './metrics.js';

const MAX_EXTRA_COLUMNS = 80;
const DASH_ONLY_RE = /^[-—–]+$/;
const ID_IN_CELL_RE = /(?:ID|id|编号)\s*[:：]\s*([A-Za-z0-9_-]{3,40})/;

export const BUILD_ERRORS = Object.freeze({
  NO_METRICS: 'NO_METRICS',
  NEED_DATE: 'NEED_DATE',
  NEED_ENTITY: 'NEED_ENTITY',
  EMPTY: 'EMPTY',
});

function firstLine(text) {
  return String(text ?? '')
    .split(/\n+/)
    .map((s) => s.trim())
    .find(Boolean) || '';
}

/** 识别列角色：日期 / 实体 ID / 实体名称 / 指标；同一指标多列时仅取第一列。 */
export function analyzeHeaders(headers, entityKind) {
  const columns = { date: -1, entityId: -1, entityName: -1, metrics: {}, unmapped: [] };
  headers.forEach((header, idx) => {
    const label = String(header ?? '').trim();
    if (!label) return;
    if (columns.date < 0 && isDateHeader(label)) {
      columns.date = idx;
      return;
    }
    const role = entityKind !== 'account' ? matchEntityRole(label, entityKind) : null;
    if (role === 'id' && columns.entityId < 0) {
      columns.entityId = idx;
      return;
    }
    if (role === 'name' && columns.entityName < 0) {
      columns.entityName = idx;
      return;
    }
    const metricKey = matchMetricKey(label);
    if (metricKey && columns.metrics[metricKey] === undefined) {
      columns.metrics[metricKey] = idx;
      return;
    }
    columns.unmapped.push({ idx, label });
  });
  return columns;
}

/** 根据表头推断报表粒度（商品 > 计划 > 账户）。 */
export function inferEntityKindFromHeaders(headers) {
  const list = Array.isArray(headers) ? headers : [];
  if (list.some((h) => matchEntityRole(h, 'item'))) return 'item';
  if (list.some((h) => matchEntityRole(h, 'campaign'))) return 'campaign';
  const metricCount = new Set(list.map(matchMetricKey).filter(Boolean)).size;
  return metricCount >= 2 ? 'account' : '';
}

export function buildRecordsFromTable(table, { entityKind = 'account', fallbackDate = '', fallbackYear = null } = {}) {
  const headers = Array.isArray(table?.headers) ? table.headers.map((h) => String(h ?? '').trim()) : [];
  const rows = Array.isArray(table?.rows) ? table.rows : [];
  const columns = analyzeHeaders(headers, entityKind);
  const metricKeys = Object.keys(columns.metrics);
  const base = {
    records: [],
    headers,
    mappedMetrics: Object.fromEntries(metricKeys.map((k) => [k, headers[columns.metrics[k]]])),
    unmappedHeaders: columns.unmapped.map((c) => c.label),
    hasDateColumn: columns.date >= 0,
    warnings: [],
    skippedRows: 0,
    error: null,
  };
  if (!rows.length) return { ...base, error: BUILD_ERRORS.EMPTY };
  if (metricKeys.length < 1) return { ...base, error: BUILD_ERRORS.NO_METRICS };
  const fallback = parseStatDate(fallbackDate, { fallbackYear });
  if (columns.date < 0 && !fallback) return { ...base, error: BUILD_ERRORS.NEED_DATE };
  if (entityKind !== 'account' && columns.entityId < 0 && columns.entityName < 0) {
    return { ...base, error: BUILD_ERRORS.NEED_ENTITY };
  }

  let badNumbers = 0;
  let badDates = 0;
  for (const row of rows) {
    const cells = Array.isArray(row) ? row.map((c) => String(c ?? '').trim()) : [];
    if (!cells.some(Boolean)) continue;
    const firstCell = cells.find(Boolean) || '';
    const nameCell = columns.entityName >= 0 ? cells[columns.entityName] : '';
    const dateCell = columns.date >= 0 ? cells[columns.date] : '';
    if (isSummaryRowLabel(firstLine(firstCell)) || isSummaryRowLabel(firstLine(nameCell)) || isSummaryRowLabel(dateCell)) {
      base.skippedRows += 1;
      continue;
    }
    const statDate = columns.date >= 0 ? parseStatDate(dateCell, { fallbackYear }) : fallback;
    if (!statDate) {
      badDates += 1;
      base.skippedRows += 1;
      continue;
    }
    const metrics = {};
    for (const key of metricKeys) {
      // 表格单元格在开启「周期对比」时会包含对比期次行和涨跌幅，先提取本期主数值再解析
      const { value, ok } = normalizeMetricValue(key, extractPrimaryMetricText(cells[columns.metrics[key]]));
      if (!ok) badNumbers += 1;
      metrics[key] = value;
    }
    if (!Object.values(metrics).some((v) => v !== null)) {
      base.skippedRows += 1;
      continue;
    }
    let entityId = columns.entityId >= 0 ? firstLine(cells[columns.entityId]) : '';
    const entityName = columns.entityName >= 0 ? firstLine(nameCell) : '';
    if (!entityId && columns.entityName >= 0) {
      const m = String(nameCell).match(ID_IN_CELL_RE);
      if (m) entityId = m[1];
    }
    if (entityKind !== 'account' && !entityId && !entityName) {
      base.skippedRows += 1;
      continue;
    }
    // 遍历全部未映射列并先过滤空值/占位符再截断，保留推广场景/出价方式/新客等策略推导字段
    const extra = {};
    let extraCount = 0;
    for (const col of columns.unmapped) {
      if (extraCount >= MAX_EXTRA_COLUMNS) break;
      const v = cells[col.idx];
      if (v && !DASH_ONLY_RE.test(v)) {
        if (!Object.prototype.hasOwnProperty.call(extra, col.label)) extraCount += 1;
        extra[col.label] = v.slice(0, 200);
      }
    }
    base.records.push({ stat_date: statDate, entity_id: entityId, entity_name: entityName, metrics, extra });
  }
  if (badNumbers) base.warnings.push(`${badNumbers} 个指标单元格无法识别为数字，已按空值处理（未推算）`);
  if (badDates) base.warnings.push(`${badDates} 行日期无法识别，已跳过`);
  return base;
}

// ---------------------------------------------------------------------------
// 被动捕获 JSON
// ---------------------------------------------------------------------------

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** 深度遍历 JSON，收集「对象数组」候选（报表行通常位于 data.list / result.rows 等）。 */
export function findObjectArrays(json, { maxDepth = 6, maxArrays = 30 } = {}) {
  const out = [];
  const walk = (node, depth, path) => {
    if (out.length >= maxArrays || depth > maxDepth || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      if (node.length && node.every(isPlainObject)) out.push({ path, rows: node });
      node.slice(0, 3).forEach((child, i) => walk(child, depth + 1, `${path}[${i}]`));
      return;
    }
    for (const [k, v] of Object.entries(node)) walk(v, depth + 1, path ? `${path}.${k}` : k);
  };
  walk(json, 0, '');
  return out;
}

export function buildRecordsFromJsonRows(rows, { entityKind = 'account' } = {}) {
  const list = Array.isArray(rows) ? rows.filter(isPlainObject) : [];
  const keys = [...new Set(list.flatMap((r) => Object.keys(r)))];
  // 复用表头分析：JSON 字段名同样经过 normalizeHeader 别名匹配
  const headers = keys;
  const table = {
    headers,
    rows: list.map((r) =>
      keys.map((k) => {
        const v = r[k];
        if (v === null || v === undefined) return '';
        return typeof v === 'object' ? '' : String(v);
      }),
    ),
  };
  const result = buildRecordsFromTable(table, { entityKind });
  return { ...result, unmappedHeaders: result.unmappedHeaders.filter((h) => !/^_/.test(h)) };
}

/** 从多条被动捕获响应中挑选最像当前报表的一组记录（日期 + 指标覆盖最多者）。 */
export function extractFromCaptures(captures, { entityKind = 'account' } = {}) {
  let best = null;
  for (const cap of Array.isArray(captures) ? captures : []) {
    let json = null;
    try {
      json = typeof cap?.text === 'string' ? JSON.parse(cap.text) : cap?.json;
    } catch {
      continue;
    }
    for (const candidate of findObjectArrays(json)) {
      const built = buildRecordsFromJsonRows(candidate.rows, { entityKind });
      if (built.error || !built.records.length) continue;
      const score = built.records.length * 10 + Object.keys(built.mappedMetrics).length;
      if (!best || score > best.score) {
        best = { ...built, score, source: { url: String(cap.url || '').slice(0, 300), path: candidate.path } };
      }
    }
  }
  return best;
}

/** 合并多次采集（翻页）的记录：按 日期 + 实体 去重，后到覆盖先到。 */
export function recordKey(rec, entityKind) {
  if (entityKind === 'account') return `${rec.stat_date}|__account__`;
  return `${rec.stat_date}|${rec.entity_id ? `id:${rec.entity_id}` : `name:${normalizeHeader(rec.entity_name)}`}`;
}

export function mergeRecords(existing, incoming, entityKind) {
  const map = new Map((existing || []).map((r) => [recordKey(r, entityKind), r]));
  let added = 0;
  for (const rec of incoming || []) {
    const key = recordKey(rec, entityKind);
    if (!map.has(key)) added += 1;
    map.set(key, rec);
  }
  return { records: [...map.values()], added };
}

export function summarizeRecordDates(records) {
  const dates = [...new Set((records || []).map((r) => r.stat_date).filter(Boolean))].sort();
  return { count: dates.length, first: dates[0] || '', last: dates[dates.length - 1] || '' };
}

export { PROMO_METRIC_KEYS };
