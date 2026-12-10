/**
 * 统一数据源注册表（推广数据 + 订单明细 + 售后/退款明细）。
 *
 * 架构约定：
 * - 推广规格复用 shared/promo/specs/{pdd,tb}_specs.js，不重复定义；
 * - 订单/售后页仅在精确注册的 https host + 路径下匹配，绝不与发布页 / 素材空间冲突；
 * - 供 Floating Source Bar（content/datasource/source_bar.js）、侧边栏数据采集中心
 *   （sidepanel/datasource_hub.js）与 SW 消息处理器（background/finance_handlers.js）共用。
 */

import { PDD_PROMO_PLATFORM, PDD_REPORT_DOWNLOAD_URL } from '../promo/specs/pdd_specs.js';
import { TB_PROMO_PLATFORM } from '../promo/specs/tb_specs.js';

const PDD_MMS_SHOP_SELECTORS = Object.freeze({
  name: Object.freeze([
    '[class*="mall-name"]',
    '[class*="mallName"]',
    '[class*="shop-name"]',
    '[class*="shopName"]',
    '[data-testid*="mall"]',
    '.mms-header-mall-name',
  ]),
  idAttrs: Object.freeze([
    Object.freeze(['[data-mall-id]', 'data-mall-id']),
    Object.freeze(['[data-shop-id]', 'data-shop-id']),
  ]),
});

const TB_SELLER_SHOP_SELECTORS = Object.freeze({
  name: Object.freeze([
    // 千牛工作台（myseller.taobao.com）右上角账号区真实 DOM 选择器
    '.user-area-pop-up-panel [class*="shopName"]',
    '[class*="shopName--"]',
    '.user-area-pop-up-panel [class*="userName"]',
    '[class*="userName--"]',
    '[class*="header"] [class*="shopName"]',
    '[class*="header"] [class*="nick"]',
    '[class*="seller-name"]',
    '[class*="shop-name"]',
    '.site-nav-login-info-nick',
  ]),
  idAttrs: Object.freeze([
    Object.freeze(['[data-shop-id]', 'data-shop-id']),
    Object.freeze(['[data-seller-id]', 'data-seller-id']),
  ]),
});

export const DATASOURCE_REGISTRY = Object.freeze([
  Object.freeze({
    id: 'pdd.promo',
    platform: 'pdd',
    kind: 'promo',
    label: '推广数据（汇总 + 商品）',
    shortLabel: '推广数据',
    hosts: Object.freeze([...PDD_PROMO_PLATFORM.hosts]),
    entryUrl: PDD_REPORT_DOWNLOAD_URL,
    entryHints: PDD_PROMO_PLATFORM.entryHints,
    importer: 'promo',
    settleDays: 15,
    filePatterns: Object.freeze([/\.xlsx$/i]),
    accept: '.xlsx,.csv',
    loginHint: PDD_PROMO_PLATFORM.loginHint,
    limitsNote: '勾选「分天数据」+「商品推广」导 1 个 .xlsx 即可同时入库汇总与推广商品两张表',
    shopSelectors: PDD_PROMO_PLATFORM.shopSelectors,
    flow: PDD_PROMO_PLATFORM.flow,
  }),
  Object.freeze({
    id: 'pdd.orders',
    platform: 'pdd',
    kind: 'orders',
    label: '订单明细（对账报表）',
    shortLabel: '订单明细',
    hosts: Object.freeze(['mms.pinduoduo.com']),
    entryUrl: 'https://mms.pinduoduo.com/orders/list?tab=0',
    entryHints: Object.freeze([
      /mms\.pinduoduo\.com\/orders\/list/i,
      /mms\.pinduoduo\.com\/orders\/exportExcel/i,
    ]),
    importer: 'finance',
    settleDays: 30,
    filePatterns: Object.freeze([/orders_export/i, /订单/i, /\.csv$/i, /\.xlsx$/i]),
    accept: '.csv,.xlsx',
    loginHint: '请先在当前浏览器登录拼多多商家后台并进入「订单查询」',
    limitsNote: '一次最多导出 3 个月；两次导出间隔 ≥ 5 分钟；已生成报表保留 24 小时；推荐使用「自定义报表字段」勾选省/市/区及全部业务字段（同步支持对账报表）',
    shopSelectors: PDD_MMS_SHOP_SELECTORS,
    flow: Object.freeze([
      Object.freeze({ key: 'open', title: '打开订单查询', detail: '拼多多商家后台「订单查询」', actor: 'user', detect: 'entry' }),
      Object.freeze({ key: 'export', title: '点批量导出', detail: '页面右上角点击「批量导出」', actor: 'user' }),
      Object.freeze({ key: 'filter', title: '选时间与「对账报表」', detail: '选订单下单时间（≤3 个月），选「对账报表」或「自定义报表字段」（勾选省/市/区可启用地域分析）', actor: 'user' }),
      Object.freeze({ key: 'generate', title: '点生成报表', detail: '点击「生成报表」等待后台异步生成', actor: 'user' }),
      Object.freeze({ key: 'download', title: '下载 CSV 报表', detail: '点「查看已生成报表」进入导出列表下载 .csv', actor: 'user' }),
      Object.freeze({ key: 'import', title: '拖入插件试算', detail: '把 CSV 拖入下方导入区，核对本文件覆盖日期', actor: 'user', detect: 'import' }),
      Object.freeze({ key: 'confirm', title: '确认入库', detail: '核对新增/更新行数与覆盖区间，点「确认入库」', actor: 'user', detect: 'confirm' }),
    ]),
  }),
  Object.freeze({
    id: 'pdd.refunds',
    platform: 'pdd',
    kind: 'refunds',
    label: '售后 / 退款明细',
    shortLabel: '售后退款',
    hosts: Object.freeze(['mms.pinduoduo.com']),
    entryUrl: 'https://mms.pinduoduo.com/aftersales/aftersale_list?msfrom=mms_sidenav',
    entryHints: Object.freeze([/mms\.pinduoduo\.com\/aftersales\/aftersale_list/i]),
    importer: 'finance',
    settleDays: 30,
    filePatterns: Object.freeze([/售后/i, /\.xlsx$/i, /\.csv$/i]),
    accept: '.xlsx,.csv',
    loginHint: '请先在当前浏览器登录拼多多商家后台并进入「售后工作台」',
    limitsNote: '按申请时间筛选导出；买家昵称、运单号、操作人等隐私字段导入时自动去除',
    shopSelectors: PDD_MMS_SHOP_SELECTORS,
    flow: Object.freeze([
      Object.freeze({ key: 'open', title: '打开售后工作台', detail: '拼多多商家后台「售后工作台」', actor: 'user', detect: 'entry' }),
      Object.freeze({ key: 'filter', title: '设置申请时间筛选', detail: '选择上方建议的申请时间范围并查询', actor: 'user' }),
      Object.freeze({ key: 'export', title: '点批量导出', detail: '点击列表上方「批量导出」', actor: 'user' }),
      Object.freeze({ key: 'generate', title: '点确认生成', detail: '弹窗内点「确认生成」等待报表生成', actor: 'user' }),
      Object.freeze({ key: 'download', title: '查看已生成并导出', detail: '点「查看已生成报表」→ 点「导出」下载 .xlsx', actor: 'user' }),
      Object.freeze({ key: 'import', title: '拖入插件试算', detail: '把 xlsx 拖入下方导入区，核对本文件覆盖日期', actor: 'user', detect: 'import' }),
      Object.freeze({ key: 'confirm', title: '确认入库', detail: '核对行数与覆盖区间，点「确认入库」', actor: 'user', detect: 'confirm' }),
    ]),
  }),
  Object.freeze({
    id: 'tb.promo',
    platform: 'tb',
    kind: 'promo',
    label: '推广数据（万相台）',
    shortLabel: '推广数据',
    hosts: Object.freeze([...TB_PROMO_PLATFORM.hosts]),
    entryUrl: TB_PROMO_PLATFORM.homeUrl,
    entryHints: TB_PROMO_PLATFORM.entryHints,
    importer: 'promo',
    settleDays: 15,
    filePatterns: Object.freeze([/\.xlsx$/i, /\.csv$/i]),
    accept: '.xlsx,.csv',
    loginHint: TB_PROMO_PLATFORM.loginHint,
    limitsNote: '万相台 AI 无界分日报表可采至昨日（T-1），15 天累计成交归因结算期内数据可次日增量刷新；支持在报表页采集当前页或导入 .xlsx / .csv',
    shopSelectors: TB_PROMO_PLATFORM.shopSelectors,
    flow: TB_PROMO_PLATFORM.flow,
  }),
  Object.freeze({
    id: 'tb.orders',
    platform: 'tb',
    kind: 'orders',
    label: '订单明细（已卖出的宝贝）',
    shortLabel: '订单明细',
    hosts: Object.freeze(['myseller.taobao.com', 'trade.taobao.com']),
    entryUrl: 'https://myseller.taobao.com/home.htm/trade-platform/tp/sold',
    entryHints: Object.freeze([
      /myseller\.taobao\.com\/home\.htm\/trade-platform\/tp\/sold/i,
      /trade\.taobao\.com\/trade\/itemlist\/list_sold_items/i,
    ]),
    importer: 'finance',
    settleDays: 30,
    filePatterns: Object.freeze([/ExportOrderList/i, /订单/i, /宝贝/i, /\.csv$/i, /\.xlsx$/i]),
    accept: '.csv,.xlsx',
    loginHint: '请先在当前浏览器登录淘宝/千牛卖家中心并进入「已卖出的宝贝」',
    limitsNote: '按成交时间筛选批量导出；买家敏感隐私字段导入时自动去除',
    shopSelectors: TB_SELLER_SHOP_SELECTORS,
    flow: Object.freeze([
      Object.freeze({ key: 'open', title: '打开已卖出的宝贝', detail: '淘宝/千牛卖家中心「已卖出的宝贝」', actor: 'user', detect: 'entry' }),
      Object.freeze({ key: 'filter', title: '选成交时间', detail: '选择上方建议的成交时间范围并查询订单', actor: 'user' }),
      Object.freeze({ key: 'export', title: '点批量导出', detail: '点击列表上方「批量导出」生成订单报表', actor: 'user' }),
      Object.freeze({ key: 'download', title: '下载文件', detail: '在导出记录中下载生成的 .csv / .xlsx 文件', actor: 'user' }),
      Object.freeze({ key: 'import', title: '导入插件', detail: '将文件拖入下方导入区试算，核对本文件覆盖日期', actor: 'user', detect: 'import' }),
      Object.freeze({ key: 'confirm', title: '确认入库', detail: '核对新增/更新行数与覆盖区间，点「确认入库」', actor: 'user', detect: 'confirm' }),
    ]),
  }),
  Object.freeze({
    id: 'tb.refunds',
    platform: 'tb',
    kind: 'refunds',
    label: '售后 / 退款明细',
    shortLabel: '售后退款',
    hosts: Object.freeze(['myseller.taobao.com', 'refund2.taobao.com']),
    entryUrl: 'https://myseller.taobao.com/home.htm/trade-platform/refund-list',
    entryHints: Object.freeze([
      /myseller\.taobao\.com\/home\.htm\/trade-platform\/refund-list/i,
      /refund2\.taobao\.com/i,
    ]),
    importer: 'finance',
    settleDays: 30,
    filePatterns: Object.freeze([/退款/i, /售后/i, /refund/i, /\.xlsx$/i, /\.csv$/i]),
    accept: '.xlsx,.csv',
    loginHint: '请先在当前浏览器登录淘宝/千牛卖家中心并进入「退款管理」',
    limitsNote: '保持在「最近申请」（近 90 天；「历史退款」仅查 3 个月前），且必须将「售后状态」下拉改为「全部」（默认仅勾选「进行中的订单」会漏掉已完结退款）；买家昵称、运单号等隐私字段导入时自动去除',
    shopSelectors: TB_SELLER_SHOP_SELECTORS,
    flow: Object.freeze([
      Object.freeze({ key: 'open', title: '打开退款管理', detail: '淘宝/千牛卖家中心「退款管理」（保持在「最近申请」，勿切「历史退款」）', actor: 'user', detect: 'entry' }),
      Object.freeze({ key: 'filter', title: '选全部状态与时间', detail: '把「售后状态」下拉改为「全部」（去掉默认的「进行中的订单」），选上方建议的申请时间并点「搜索售后单」', actor: 'user' }),
      Object.freeze({ key: 'export', title: '点导出', detail: '点击列表上方「批量处理 → 导出」生成退款报表', actor: 'user' }),
      Object.freeze({ key: 'download', title: '下载文件', detail: '在导出记录中下载生成的 .xlsx / .csv 文件', actor: 'user' }),
      Object.freeze({ key: 'import', title: '导入插件', detail: '将文件拖入下方导入区试算，核对本文件覆盖日期', actor: 'user', detect: 'import' }),
      Object.freeze({ key: 'confirm', title: '确认入库', detail: '核对新增/更新行数与覆盖区间，点「确认入库」', actor: 'user', detect: 'confirm' }),
    ]),
  }),
]);

export const DATASOURCE_RISK_SHOP_KEY = (platform) => `${platform}:datasource`;

export function listDatasources(platform = '') {
  const plat = String(platform || '').trim().toLowerCase();
  return DATASOURCE_REGISTRY.filter((ds) => !plat || ds.platform === plat);
}

export function getDatasource(id) {
  const target = String(id || '').trim();
  if (!target) return null;
  return DATASOURCE_REGISTRY.find((ds) => ds.id === target) || null;
}

function safeHttpsUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    return u.protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
}

/**
 * 按 URL 匹配已登记数据源：
 * - 必须为 https 且 host 精确命中；
 * - 订单/售后页（importer === 'finance'）必须同时命中 entryHints（仅检查 host + pathname，防查询串伪造），
 *   确保绝不误匹配 mms.pinduoduo.com/goods/goods_add/* 或 /material/*。
 */
export function matchDatasourceByUrl(rawUrl) {
  const u = safeHttpsUrl(rawUrl);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  const hostPath = `${host}${u.pathname}`;
  for (const ds of DATASOURCE_REGISTRY) {
    if (!ds.hosts.includes(host)) continue;
    if (ds.importer === 'promo') return ds;
    if ((ds.entryHints || []).some((re) => re.test(hostPath))) return ds;
  }
  return null;
}

/** 当前 URL 是否为已登记的订单 / 售后采集页面（允许加载 source_bar 与调用财务导入/覆盖接口）。 */
export function isFinanceDatasourcePageUrl(rawUrl) {
  const ds = matchDatasourceByUrl(rawUrl);
  return Boolean(ds && ds.importer === 'finance');
}

export const isTrustedDatasourcePageUrl = isFinanceDatasourcePageUrl;

const ORDERS_NAME_RE = /orders_export|ExportOrderList|订单明细|对账报表/i;
const REFUNDS_NAME_RE = /售后|退款|refund|aftersale/i;
const PROMO_NAME_RE = /商品推广|推广商品|推广计划|多多招财|万相台|分天数据/i;

/**
 * 温和校验文件名与目标数据源是否匹配（返回 { ok, warning }，不硬拦截已改名文件）。
 */
export function checkFilenameHint(sourceOrId, filename) {
  const ds = typeof sourceOrId === 'string' ? getDatasource(sourceOrId) : sourceOrId;
  const name = String(filename || '').trim();
  if (!name) return { ok: false, warning: '文件名为空，请选择有效的报表文件' };

  if (!/\.(xlsx|csv)$/i.test(name)) {
    return {
      ok: false,
      warning: `暂仅支持 .xlsx 或 .csv 报表文件（当前文件：${name}）`,
    };
  }

  if (!ds) return { ok: true, warning: '' };

  if (ds.kind === 'orders') {
    if (REFUNDS_NAME_RE.test(name) && !ORDERS_NAME_RE.test(name)) {
      return {
        ok: false,
        warning: '文件名看起来像「售后 / 退款」报表，但当前目标是「订单明细」，请确认是否选错文件',
      };
    }
    if (PROMO_NAME_RE.test(name)) {
      return {
        ok: false,
        warning: '文件名看起来像「推广数据」报表，但当前目标是「订单明细」，请确认是否选错文件',
      };
    }
  } else if (ds.kind === 'refunds') {
    if (ORDERS_NAME_RE.test(name) && !REFUNDS_NAME_RE.test(name)) {
      return {
        ok: false,
        warning: '文件名看起来像「订单明细」报表，但当前目标是「售后 / 退款明细」，请确认是否选错文件',
      };
    }
    if (PROMO_NAME_RE.test(name)) {
      return {
        ok: false,
        warning: '文件名看起来像「推广数据」报表，但当前目标是「售后 / 退款明细」，请确认是否选错文件',
      };
    }
  } else if (ds.kind === 'promo') {
    if (ORDERS_NAME_RE.test(name) || REFUNDS_NAME_RE.test(name)) {
      return {
        ok: false,
        warning: '文件名看起来像「订单 / 售后」报表，但当前目标是「推广数据」，请确认是否选错文件',
      };
    }
  }

  return { ok: true, warning: '' };
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDate(v) {
  return typeof v === 'string' && ISO_DATE_RE.test(v);
}

/**
 * 预填「本文件覆盖日期」区间：取建议采集范围与文件内实际日期范围的并集（无建议时取文件日期）。
 */
export function computeDefaultCoverageRange(recommended, preview) {
  const starts = [];
  const ends = [];

  if (isIsoDate(recommended?.start)) starts.push(recommended.start);
  if (isIsoDate(recommended?.end)) ends.push(recommended.end);

  const sheets = Array.isArray(preview?.sheets) ? preview.sheets : [];
  for (const s of sheets) {
    const sMin = s?.rows_date_min || s?.date_start || '';
    const sMax = s?.rows_date_max || s?.date_end || '';
    if (isIsoDate(sMin)) starts.push(sMin);
    if (isIsoDate(sMax)) ends.push(sMax);
  }

  if (!starts.length && !ends.length) {
    return { coverageStart: '', coverageEnd: '' };
  }
  const all = [...starts, ...ends].sort();
  return {
    coverageStart: starts.length ? [...starts].sort()[0] : all[0],
    coverageEnd: ends.length ? [...ends].sort()[ends.length - 1] : all[all.length - 1],
  };
}
