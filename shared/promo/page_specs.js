/**
 * 推广报表页规格注册表（平台适配器聚合点）。
 *
 * 解耦约定：
 * - 平台差异（host、选择器、引导步骤、路由提示）只存在于 specs/<platform>_specs.js；
 * - 采集器 / 采集条 / 侧边栏只依赖本注册表的查询函数；新增平台 = 新增一个 specs 文件并在此登记；
 * - 数据集 ID 与后端 app/domain/promo/model.py PROMO_DATASETS 一一对应。
 */

import { PDD_PROMO_PLATFORM, PDD_PROMO_SPECS } from './specs/pdd_specs.js';
import { TB_PROMO_PLATFORM, TB_PROMO_SPECS } from './specs/tb_specs.js';
import { inferEntityKindFromHeaders } from './record_builder.js';

export const PROMO_PLATFORMS = Object.freeze({
  tb: TB_PROMO_PLATFORM,
  pdd: PDD_PROMO_PLATFORM,
});

export const PROMO_SPECS = Object.freeze([...TB_PROMO_SPECS, ...PDD_PROMO_SPECS]);

export const PROMO_RISK_SHOP_KEY = (platform) => `${platform}:promo`;

export function getPromoPlatform(platform) {
  return PROMO_PLATFORMS[platform] || null;
}

export function listPromoSpecs(platform) {
  return PROMO_SPECS.filter((s) => !platform || s.platform === platform);
}

export function getPromoSpec(specId) {
  return PROMO_SPECS.find((s) => s.id === specId) || null;
}

function safeUrl(rawUrl) {
  try {
    return new URL(String(rawUrl || ''));
  } catch {
    return null;
  }
}

/** 仅按 host 判定推广平台（https 且 host 精确匹配）。 */
export function matchPromoPlatform(rawUrl) {
  const u = safeUrl(rawUrl);
  if (!u || u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  for (const [platform, meta] of Object.entries(PROMO_PLATFORMS)) {
    if (meta.hosts.includes(host)) return platform;
  }
  return null;
}

export function isPromoPageUrl(rawUrl) {
  return Boolean(matchPromoPlatform(rawUrl));
}

/**
 * 推断当前页面对应的数据集：
 * 1. 表头推断粒度（商品 / 计划 / 账户）最可靠；
 * 2. 其次用户在采集条上的显式选择（preferredSpecId）；
 * 3. 再次 URL 路由提示；
 * 4. 最后回退该平台第一个数据集。
 */
export function resolvePromoSpec(rawUrl, { headers = [], preferredSpecId = '' } = {}) {
  const platform = matchPromoPlatform(rawUrl);
  if (!platform) return { platform: null, spec: null, reason: 'not_promo_page' };
  const specs = listPromoSpecs(platform);
  const kind = inferEntityKindFromHeaders(headers);
  if (kind) {
    const byKind = specs.find((s) => s.entityKind === kind);
    if (byKind) return { platform, spec: byKind, reason: 'headers' };
  }
  const u = safeUrl(rawUrl);
  const routeText = u ? `${u.pathname}${u.hash}` : '';
  const byRoute = specs.find((s) => (s.urlHints || []).some((re) => re.test(routeText)));
  const preferred = specs.find((s) => s.id === preferredSpecId);
  if (preferred) return { platform, spec: preferred, reason: 'preferred' };
  if (byRoute) return { platform, spec: byRoute, reason: 'route' };
  return { platform, spec: specs[0] || null, reason: 'default' };
}

/** 采集流程定义（侧边栏 / 采集条以「① → ② → ③」链式展示）。 */
export function buildPromoFlow(platform) {
  return [...(getPromoPlatform(platform)?.flow || [])];
}

/** 当前页面是否就是流程第一步要打开的入口页。 */
export function isPromoEntryPage(platform, rawUrl) {
  const meta = getPromoPlatform(platform);
  const u = safeUrl(rawUrl);
  if (!meta || !u) return false;
  const routeText = `${u.pathname}${u.hash}`;
  return (meta.entryHints || []).some((re) => re.test(routeText));
}

/**
 * 推导每一步的状态：done 已完成 / current 当前要做 / todo 未开始 / idle 今日无需执行。
 * 只有 entry / import / confirm 三类步骤插件能自动判断；平台上的人工步骤在文件导入后才视为完成。
 */
export function computeFlowState(flow, { onEntryPage = false, hasPreview = false, hasResult = false, needsCollect = true } = {}) {
  const steps = Array.isArray(flow) ? flow : [];
  if (!needsCollect && !hasPreview && !hasResult) {
    return { steps: steps.map((s) => ({ ...s, status: 'idle' })), currentKeys: [], allIdle: true };
  }
  const imported = hasPreview || hasResult;
  const entryDone = onEntryPage || imported;
  const out = steps.map((s) => {
    let status = 'todo';
    if (s.detect === 'entry') status = entryDone ? 'done' : 'current';
    else if (s.detect === 'import') status = imported ? 'done' : 'todo';
    else if (s.detect === 'confirm') status = hasResult ? 'done' : hasPreview ? 'current' : 'todo';
    else status = imported ? 'done' : entryDone ? 'current' : 'todo';
    return { ...s, status };
  });
  // 平台人工步骤全部"进行中"时，导入步骤也一并标为当前（用户随时可能已下载好文件）
  if (entryDone && !imported) {
    for (const s of out) if (s.detect === 'import') s.status = 'current';
  }
  return { steps: out, currentKeys: out.filter((s) => s.status === 'current').map((s) => s.key), allIdle: false };
}
