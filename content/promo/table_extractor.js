/**
 * 推广报表 DOM 表格只读提取器（L1 纯本地 DOM 读取，不触发任何平台请求）。
 *
 * 兼容：
 * - 原生 <table>（含 thead 多级表头 rowspan/colspan）；
 * - Fusion / Antd 表头与表体拆分为两个 <table> 的固定表头结构；
 * - 锁定列（lock/fixed）重复渲染的副本表会被排除；
 * - role="grid" 的 div 表格。
 * 仅使用 querySelectorAll / closest / children / getAttribute / textContent 等基础 DOM API。
 */

import { matchMetricKey } from '../../shared/promo/metrics.js';

const DUPLICATE_LOCK_SELECTOR =
  '[class*="lock-left"],[class*="lock-right"],[class*="fixed-left"],[class*="fixed-right"],[class*="table-fixed-left"],[class*="table-fixed-right"]';
const SKIP_ROW_CLASS_RE = /(measure|placeholder|expanded-row|empty)/i;

function tagOf(node) {
  return String(node?.tagName || '').toUpperCase();
}

export function cellText(node) {
  if (!node) return '';
  const raw = typeof node.innerText === 'string' && node.innerText ? node.innerText : node.textContent || '';
  return String(raw)
    .split(/\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function intAttr(node, name) {
  const n = Number.parseInt(node?.getAttribute?.(name) || '1', 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 50) : 1;
}

function isDuplicateLockNode(node) {
  try {
    return Boolean(node?.closest?.(DUPLICATE_LOCK_SELECTOR));
  } catch {
    return false;
  }
}

function rowCells(tr) {
  return [...(tr?.children || [])].filter((c) => ['TD', 'TH'].includes(tagOf(c)));
}

function isHeaderRow(tr) {
  try {
    if (tr.closest?.('thead')) return true;
  } catch {
    // ignore
  }
  const cells = rowCells(tr);
  return cells.length > 0 && cells.every((c) => tagOf(c) === 'TH');
}

function shouldSkipRow(tr) {
  if (tr.getAttribute?.('aria-hidden') === 'true') return true;
  return SKIP_ROW_CLASS_RE.test(String(tr.getAttribute?.('class') || ''));
}

/** 多级表头 → 叶子列名（每列取最底层非空单元格文本）。 */
export function buildLeafHeaders(headerRows) {
  const grid = [];
  headerRows.forEach((tr, rowIdx) => {
    grid[rowIdx] = grid[rowIdx] || [];
    let col = 0;
    for (const cell of rowCells(tr)) {
      while (grid[rowIdx][col] !== undefined) col += 1;
      const colspan = intAttr(cell, 'colspan');
      const rowspan = intAttr(cell, 'rowspan');
      const text = cellText(cell).split('\n')[0] || '';
      for (let r = 0; r < rowspan; r += 1) {
        grid[rowIdx + r] = grid[rowIdx + r] || [];
        for (let c = 0; c < colspan; c += 1) {
          // 分组表头与叶子表头同列时，最终取最底层非空文本（叶子优先）
          grid[rowIdx + r][col + c] = text;
        }
      }
      col += colspan;
    }
  });
  const width = Math.max(0, ...grid.map((r) => r.length));
  const leaves = [];
  for (let c = 0; c < width; c += 1) {
    let label = '';
    for (let r = grid.length - 1; r >= 0; r -= 1) {
      const v = grid[r]?.[c];
      if (v) {
        label = v;
        break;
      }
    }
    leaves.push(label);
  }
  return leaves;
}

/** 读取一个表格容器（<table> 或包含表头/表体子表的包装元素）。 */
export function readTableContainer(container) {
  if (!container?.querySelectorAll) return { headers: [], rows: [] };
  const trs = [...container.querySelectorAll('tr')].filter((tr) => !isDuplicateLockNode(tr));
  const headerRows = trs.filter(isHeaderRow);
  const bodyRows = trs.filter((tr) => !isHeaderRow(tr) && !shouldSkipRow(tr));
  // 多个 thead（拆分表头）时仅取首个 thead 内的行
  let headerGroup = headerRows;
  if (headerRows.length) {
    const firstThead = headerRows[0].closest?.('thead');
    if (firstThead) headerGroup = headerRows.filter((tr) => tr.closest?.('thead') === firstThead);
  }
  const headers = buildLeafHeaders(headerGroup);
  const rows = [];
  for (const tr of bodyRows) {
    const cells = [];
    for (const cell of rowCells(tr)) {
      cells.push(cellText(cell));
      for (let i = 1; i < intAttr(cell, 'colspan'); i += 1) cells.push('');
    }
    if (cells.some(Boolean)) rows.push(cells);
  }
  return { headers, rows };
}

/** role="grid" 的 div 表格。 */
export function readRoleGrid(container) {
  if (!container?.querySelectorAll) return { headers: [], rows: [] };
  const headers = [...container.querySelectorAll('[role="columnheader"]')]
    .filter((n) => !isDuplicateLockNode(n))
    .map((n) => cellText(n).split('\n')[0] || '');
  const rows = [];
  for (const row of container.querySelectorAll('[role="row"]')) {
    if (isDuplicateLockNode(row)) continue;
    const cells = [...row.querySelectorAll('[role="gridcell"],[role="cell"]')].map(cellText);
    if (cells.length && cells.some(Boolean)) rows.push(cells);
  }
  return { headers, rows };
}

export function scoreTable(table) {
  const mapped = new Set((table.headers || []).map(matchMetricKey).filter(Boolean)).size;
  if (!mapped) return 0;
  return mapped * 5 + Math.min(table.rows.length, 500);
}

/** 在页面中按平台候选选择器找出「最像推广报表」的表格。 */
export function findBestTable(doc, selectors = ['table']) {
  if (!doc?.querySelectorAll) return null;
  let best = null;
  const seen = new Set();
  for (const selector of selectors) {
    let nodes = [];
    try {
      nodes = [...doc.querySelectorAll(selector)];
    } catch {
      nodes = [];
    }
    for (const node of nodes) {
      if (seen.has(node) || isDuplicateLockNode(node)) continue;
      seen.add(node);
      const table = node.getAttribute?.('role') === 'grid' ? readRoleGrid(node) : readTableContainer(node);
      const score = scoreTable(table);
      if (score > 0 && (!best || score > best.score)) best = { ...table, score, selector };
    }
  }
  return best;
}
