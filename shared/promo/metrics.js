/**
 * 推广数据指标规范化（纯函数，无 DOM / chrome 依赖，可在 Node 单测）。
 *
 * - 表头 / JSON 字段 → 规范指标键（与后端 app/domain/promo/model.py METRIC_KEYS 一致）；
 * - 只做「所见数值」的格式解析（千分位、货币符号、万/亿、百分号），严禁推算缺失值。
 */

export const PROMO_METRIC_KEYS = Object.freeze([
  'impressions',
  'clicks',
  'ctr',
  'cost',
  'deal_cost',
  'cpc',
  'orders',
  'gmv',
  'roi',
  'cost_per_order',
  'net_gmv',
  'net_roi',
  'net_orders',
  'net_cost_per_order',
  'net_gmv_ratio',
  'net_orders_ratio',
  'settled_gmv',
  'settled_roi',
  'settled_orders',
  'settled_cost_per_order',
  'gmv_settle_rate',
  'orders_settle_rate',
  'direct_gmv',
  'indirect_gmv',
  'direct_orders',
  'indirect_orders',
  'cart_adds',
  'favorites',
  'favorite_cost',
  'cost_per_favorite',
  'inquiries',
  'inquiry_cost',
  'cost_per_inquiry',
  'follows',
  'follow_cost',
  'cost_per_follow',
  'conversion_rate',
]);

export const PROMO_METRIC_LABELS = Object.freeze({
  impressions: '展现/曝光量',
  clicks: '点击量',
  ctr: '点击率',
  cost: '总花费',
  deal_cost: '成交花费',
  cpc: '平均点击花费',
  orders: '成交笔数',
  gmv: '交易额',
  roi: '实际投产比',
  cost_per_order: '每笔成交花费',
  net_gmv: '净交易额',
  net_roi: '净实际投产比',
  net_orders: '净成交笔数',
  net_cost_per_order: '每笔净成交花费',
  net_gmv_ratio: '净交易额占比',
  net_orders_ratio: '净成交笔数占比',
  settled_gmv: '结算交易额',
  settled_roi: '结算投产比',
  settled_orders: '结算成交笔数',
  settled_cost_per_order: '每笔结算成交花费',
  gmv_settle_rate: '交易额结算率',
  orders_settle_rate: '订单结算率',
  direct_gmv: '直接交易额',
  indirect_gmv: '间接交易额',
  direct_orders: '直接成交笔数',
  indirect_orders: '间接成交笔数',
  cart_adds: '加购数',
  favorites: '收藏量',
  favorite_cost: '收藏花费',
  cost_per_favorite: '平均收藏成本',
  inquiries: '询单量',
  inquiry_cost: '询单花费',
  cost_per_inquiry: '平均询单成本',
  follows: '关注量',
  follow_cost: '关注花费',
  cost_per_follow: '平均关注成本',
  conversion_rate: '点击转化率',
});

/** 比率类指标：页面带 % 时换算为 0~1 小数。 */
export const RATIO_METRICS = Object.freeze(
  new Set([
    'ctr',
    'conversion_rate',
    'net_gmv_ratio',
    'net_orders_ratio',
    'gmv_settle_rate',
    'orders_settle_rate',
  ]),
);

// 别名均为 normalizeHeader() 之后的形式（小写、去空白、去单位括号与提示图标）
export const METRIC_ALIASES = Object.freeze({
  impressions: ['展现量', '展现', '曝光量', '曝光', '展现数', 'impression', 'impressions', 'adpv', 'pv'],
  clicks: ['点击量', '点击', '点击数', 'click', 'clicks'],
  ctr: ['点击率', 'ctr'],
  cost: ['总花费', '花费', '消耗', '推广花费', '花费金额', 'spend', 'cost', 'charge'],
  deal_cost: ['成交花费'],
  cpc: ['平均点击花费', '点击单价', '平均点击扣费', '平均点击成本', 'cpc', 'ecpc'],
  orders: ['成交笔数', '总成交笔数', '订单量', '成交订单数', '订单数', '成交单量', 'ordernum', 'orders', 'alipayinshopnum'],
  gmv: ['交易额', '成交金额', '总成交金额', '成交额', '支付金额', 'gmv', 'alipayinshopamt', 'transactionamount'],
  roi: ['实际投产比', '投入产出比', '投产比', 'roi'],
  cost_per_order: ['每笔成交花费', '成交成本', '单笔成交花费'],
  net_gmv: ['净交易额'],
  net_roi: ['净实际投产比', '净投产比'],
  net_orders: ['净成交笔数'],
  net_cost_per_order: ['每笔净成交花费'],
  net_gmv_ratio: ['净交易额占比'],
  net_orders_ratio: ['净成交笔数占比'],
  settled_gmv: ['结算交易额'],
  settled_roi: ['结算投产比'],
  settled_orders: ['结算成交笔数'],
  settled_cost_per_order: ['每笔结算成交花费'],
  gmv_settle_rate: ['交易额结算率'],
  orders_settle_rate: ['订单结算率'],
  direct_gmv: ['直接交易额', '直接成交金额', '直接成交额', '直接引导成交金额'],
  indirect_gmv: ['间接交易额', '间接成交金额', '间接成交额', '间接引导成交金额'],
  direct_orders: ['直接成交笔数', '直接成交订单数', '直接成交单数', '直接引导成交笔数'],
  indirect_orders: ['间接成交笔数', '间接成交订单数', '间接成交单数', '间接引导成交笔数'],
  cart_adds: ['总购物车数', '加购数', '总加购数', '宝贝加购数', '商品加购数', '加购量', '加购次数', '购物车数', 'cartinshopnum'],
  favorites: ['收藏量', '总收藏数', '收藏数', '收藏宝贝数', '商品收藏数', '宝贝收藏数', '总收藏宝贝数'],
  favorite_cost: ['收藏花费'],
  cost_per_favorite: ['平均收藏成本'],
  inquiries: ['询单量'],
  inquiry_cost: ['询单花费'],
  cost_per_inquiry: ['平均询单成本'],
  follows: ['关注量'],
  follow_cost: ['关注花费'],
  cost_per_follow: ['平均关注成本'],
  conversion_rate: ['点击转化率', '成交转化率', '转化率', 'cvr'],
});

export const DATE_ALIASES = Object.freeze(['日期', '时间', '统计日期', '数据日期', '分日', 'thedate', 'date', 'statdate', 'dt']);

export const ENTITY_ALIASES = Object.freeze({
  campaign: {
    id: ['计划id', '推广计划id', 'campaignid', 'planid', 'adid'],
    name: ['计划名称', '推广计划', '推广计划名称', '计划名', '计划', 'campaignname', 'planname', 'adname'],
  },
  item: {
    id: ['宝贝id', '商品id', '主体id', 'itemid', 'goodsid'],
    name: ['宝贝名称', '商品名称', '主体名称', '推广商品', '推广宝贝', '宝贝', '商品', '主体', 'itemname', 'goodsname'],
  },
});

const SUMMARY_ROW_LABELS = new Set(['合计', '总计', '汇总', '全部', '总和', 'total', 'sum']);

export function normalizeHeader(text) {
  return String(text ?? '')
    .replace(/[\u200b-\u200d\ufeff\ue000-\uf8ff]/g, '') // 去掉零宽字符与阿里妈妈等平台表头内嵌的 iconfont 图标
    .replace(/[?？ⓘ①-⑩]/g, '')
    .replace(/[（(][^()（）]{0,8}[)）]\s*$/u, '') // 去掉末尾单位括号：花费(元) / 点击率(%)
    .replace(/\s+/g, '')
    .replace(/[:：]$/, '')
    .toLowerCase();
}

function buildAliasIndex(aliasMap) {
  const index = new Map();
  for (const [key, aliases] of Object.entries(aliasMap)) {
    for (const alias of aliases) index.set(normalizeHeader(alias), key);
  }
  return index;
}

const METRIC_INDEX = buildAliasIndex(METRIC_ALIASES);
const DATE_INDEX = new Set(DATE_ALIASES.map(normalizeHeader));

export function matchMetricKey(header) {
  return METRIC_INDEX.get(normalizeHeader(header)) || null;
}

export function isDateHeader(header) {
  return DATE_INDEX.has(normalizeHeader(header));
}

export function matchEntityRole(header, entityKind) {
  const aliases = ENTITY_ALIASES[entityKind];
  if (!aliases) return null;
  const norm = normalizeHeader(header);
  if (aliases.id.map(normalizeHeader).includes(norm)) return 'id';
  if (aliases.name.map(normalizeHeader).includes(norm)) return 'name';
  return null;
}

export function isSummaryRowLabel(text) {
  return SUMMARY_ROW_LABELS.has(normalizeHeader(text));
}

// 周期对比模式下单元格首行末尾附带的环/同比涨跌幅标签，例如 "11,695+706%"、"4.01%-24%"、"1,234 ↑12%"
const TRAILING_COMPARE_DELTA_RE =
  /^((?:[-+]?(?:[¥￥$][ \t\u00a0]*)?|[¥￥$][ \t\u00a0]*[-+]?)(?:\d[\d,，]*(?:\.\d+)?|\.\d+)[ \t\u00a0]*(?:%|万元?|亿元?|元)?)[ \t\u00a0]*(?:[↑↓▲▼][ \t\u00a0]*[+-]?|[+-])[ \t\u00a0]*\d[\d,，]*(?:\.\d+)?%$/;

/**
 * 提取 DOM 指标单元格中的本期主数值文本：
 * - 多行单元格（如开启「周期对比」时首行为本期、次行为对比期）仅取首个非空行；
 * - 剥离紧跟在主数值后的对比涨跌幅标签（如 +706% / -24% / ↑12%），保留独立负数（如 -12.5%）。
 */
export function extractPrimaryMetricText(raw) {
  if (typeof raw === 'number') return raw;
  const firstLine =
    String(raw ?? '')
      .split(/[\r\n]+/)
      .map((s) => s.trim())
      .find(Boolean) || '';
  if (!firstLine) return '';
  return firstLine.replace(TRAILING_COMPARE_DELTA_RE, '$1').trim();
}

/**
 * 解析页面展示数值：'1,234.5' / '¥12.30' / '3.21%' / '1.2万' / '-' → number | null。
 * 返回 { value, isPercent, ok }；无法识别（或含多行/多段数字）时 ok=false 且 value=null（不猜测、不拼接）。
 */
export function parseMetricNumber(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? { value: raw, isPercent: false, ok: true } : { value: null, isPercent: false, ok: false };
  }
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || /^[-—–]+$/.test(trimmed) || trimmed === '/' || trimmed.toLowerCase() === 'null') {
    return { value: null, isPercent: false, ok: true };
  }
  // 严禁把多行文本（例如 "873\n873"）跨行拼成一个数字
  if (/[\r\n]/.test(trimmed)) {
    return { value: null, isPercent: false, ok: false };
  }
  let text = trimmed
    .replace(/^([-+]?)[ \t\u00a0]*[¥￥$][ \t\u00a0]*/, '$1')
    .replace(/[ \t\u00a0]*元$/, '')
    .replace(/[,，]/g, '');
  let multiplier = 1;
  let isPercent = false;
  if (/[ \t\u00a0]*%$/.test(text)) {
    isPercent = true;
    text = text.replace(/[ \t\u00a0]*%$/, '');
  } else if (/[ \t\u00a0]*万$/.test(text)) {
    multiplier = 1e4;
    text = text.replace(/[ \t\u00a0]*万$/, '');
  } else if (/[ \t\u00a0]*亿$/.test(text)) {
    multiplier = 1e8;
    text = text.replace(/[ \t\u00a0]*亿$/, '');
  }
  if (!/^[-+]?(\d+(\.\d+)?|\.\d+)$/.test(text)) {
    return { value: null, isPercent, ok: false };
  }
  const num = Number(text) * multiplier;
  return Number.isFinite(num) ? { value: num, isPercent, ok: true } : { value: null, isPercent, ok: false };
}

/** 指标值规范化：比率类带 % 换算为小数，其余原样。 */
export function normalizeMetricValue(metricKey, raw) {
  const parsed = parseMetricNumber(raw);
  if (!parsed.ok || parsed.value === null) return { value: null, ok: parsed.ok };
  if (parsed.isPercent && RATIO_METRICS.has(metricKey)) {
    return { value: Math.round((parsed.value / 100) * 1e8) / 1e8, ok: true };
  }
  return { value: parsed.value, ok: true };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function isValidYmd(y, m, d) {
  if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * 解析统计日期：'2026-11-20' / '2026/11/20 周五' / '20261120' / '2026年11月20日' / '11-20'（需 fallbackYear）。
 * 返回 'YYYY-MM-DD' 或 ''。
 */
export function parseStatDate(raw, { fallbackYear = null } = {}) {
  if (typeof raw === 'number' && raw > 19000000 && raw < 21001231) raw = String(raw);
  const text = String(raw ?? '').trim();
  if (!text) return '';
  let m = text.match(/(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/);
  if (!m) m = text.match(/^(\d{4})(\d{2})(\d{2})(?!\d)/);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return isValidYmd(y, mo, d) ? `${y}-${pad2(mo)}-${pad2(d)}` : '';
  }
  const short = text.match(/^(\d{1,2})\s*[-/.月]\s*(\d{1,2})日?(?!\d)/);
  if (short && fallbackYear) {
    const [y, mo, d] = [Number(fallbackYear), Number(short[1]), Number(short[2])];
    return isValidYmd(y, mo, d) ? `${y}-${pad2(mo)}-${pad2(d)}` : '';
  }
  return '';
}
