/**
 * 拼多多多多招财（yingxiao.pinduoduo.com）推广报表规格（已按真实页面实测对齐）。
 *
 * 真实流程（方案 A）：
 * - 入口：报表下载页 https://yingxiao.pinduoduo.com/tools/report/download
 * - 勾选「分天数据」+「商品推广（数据汇总 + 推广商品）」生成并下载 1 个 .xlsx，
 *   拖入或选入插件即可一次性试算并入库「商品推广汇总 · 分日」与「推广商品 · 分日」两张表；
 * - 店铺名自动从页面右上角 [data-part="mallName"] 读取，同时支持手动切换/输入。
 */

export const PDD_REPORT_DOWNLOAD_URL = 'https://yingxiao.pinduoduo.com/tools/report/download';
export const PDD_REPORT_OVERVIEW_URL = 'https://yingxiao.pinduoduo.com/goods/report/promotion/overView';

export const PDD_PROMO_PLATFORM = Object.freeze({
  platform: 'pdd',
  label: '拼多多 · 多多招财',
  hosts: ['yingxiao.pinduoduo.com'],
  homeUrl: PDD_REPORT_DOWNLOAD_URL,
  importRecommended: true,
  loginHint: '请先在当前浏览器登录该店铺的多多招财并进入「报表下载」页',
  shopSelectors: {
    name: [
      '[data-part="mallName"]',
      '[class*="AccountNew_mallName"]',
      '[class*="mallName"]',
      '[class*="mall-name"]',
      '[class*="shopName"]',
      '[class*="shop-name"]',
      '.header-mall-name',
    ],
    idAttrs: [
      ['[data-mall-id]', 'data-mall-id'],
      ['[data-shop-id]', 'data-shop-id'],
    ],
  },
  tableSelectors: ['.anq-table-wrapper', '[class*="TB_table"]', '[class*="table_"]', '.ant-table-wrapper', '[role="grid"]', 'table'],
  networkUrlHints: [/report/i, /data/i, /query/i, /list/i, /stat/i],
  // 采集流程（按顺序以「→」链式展示）：detect 表示插件可自动判断完成的步骤，其余为平台上的人工步骤
  flow: [
    { key: 'open', title: '打开报表下载页', detail: '多多招财顶部「工具」→「报表下载」', actor: 'user', detect: 'entry' },
    { key: 'date', title: '选分天数据和日期', detail: '数据维度选「分天数据」，日期选上方建议范围（可点「复制日期」）', actor: 'user' },
    { key: 'scope', title: '勾选商品推广', detail: '数据范围勾选「商品推广」（自动包含数据汇总 + 推广商品）', actor: 'user' },
    { key: 'download', title: '生成并下载报表', detail: '点「生成报表」，在下方列表点「下载」得到 .xlsx 文件', actor: 'user' },
    { key: 'import', title: '导入插件', detail: '把 .xlsx 拖到下方导入区，或点「选择文件」；插件自动解析并试算', actor: 'user', detect: 'import' },
    { key: 'confirm', title: '确认入库', detail: '核对试算的新增 / 更新行数，点「确认入库」', actor: 'user', detect: 'confirm' },
  ],
  entryHints: [/tools\/report\/download/i],
});

export const PDD_PROMO_SPECS = Object.freeze([
  {
    id: 'pdd.account_daily',
    platform: 'pdd',
    label: '商品推广汇总 · 分日',
    entityKind: 'account',
    entryUrl: PDD_REPORT_DOWNLOAD_URL,
    urlHints: [/tools\/report\/download/i, /goods\/report\/promotion\/overView/i, /promotionOverview/i],
  },
  {
    id: 'pdd.goods_daily',
    platform: 'pdd',
    label: '推广商品 · 分日',
    entityKind: 'item',
    entryUrl: PDD_REPORT_DOWNLOAD_URL,
    urlHints: [/goods\/promotion/i, /goods\/report/i],
  },
]);
