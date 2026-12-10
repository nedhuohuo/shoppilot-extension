/**
 * ShopPilot ↔ Dify 只读工具的人性化中文展示名称与状态格式化工具。
 */

export const DIFY_TOOL_LABELS = Object.freeze({
  listShops: '店铺与数据覆盖查询',
  getProfitSummary: '店铺利润与单品排行',
  getItemDeepDive: '单品与 SKU 深度拆解',
  getDailyTrend: '按天经营走势分析',
  getPromoAnalysis: '推广漏斗与计划分析',
  getRegionAnalysis: '省市区地域分析',
  getOrdersDrilldown: '脱敏订单与退货下钻',
  getSkuCosts: 'SKU 成本台账查询',
  simulateBusinessScenarios: '自由经营测算引擎',
  lookupProductAssets: '商品视频与图片直链',
  searchKnowledgeBase: '品牌知识库实时检索',
  getKnowledgeDocument: '知识文档全文读取',
});

export function formatDifyToolName(rawName) {
  const clean = String(rawName || '').trim();
  if (!clean) return '数据工具';
  if (DIFY_TOOL_LABELS[clean]) return DIFY_TOOL_LABELS[clean];
  // 兼容 Dify 拼接前缀（如 shoppilot_getDailyTrend 或 tool/getDailyTrend）
  for (const [key, label] of Object.entries(DIFY_TOOL_LABELS)) {
    if (clean.endsWith(key) || clean.toLowerCase().includes(key.toLowerCase())) {
      return label;
    }
  }
  return clean;
}

export function formatStreamStatusEvent(ev) {
  if (!ev || typeof ev !== 'object') return '处理中…';
  if (ev.tool) {
    return `正在调用：${formatDifyToolName(ev.tool)}…`;
  }
  const raw = String(ev.label || '').trim();
  if (!raw) return '分析中…';
  for (const [key, label] of Object.entries(DIFY_TOOL_LABELS)) {
    if (raw.includes(key)) {
      return raw.replace(key, label);
    }
  }
  return raw;
}
