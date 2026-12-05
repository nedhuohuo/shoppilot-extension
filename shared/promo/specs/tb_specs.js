/**
 * 淘宝 / 天猫 推广（阿里妈妈 · 万相台无界版）报表页规格。
 *
 * 页面路由会随平台改版变化：这里只用 host 判定平台，路由提示（urlHints）仅作为
 * 「当前是哪张报表」的弱信号；真正的报表粒度以表头推断 + 用户在采集条上的选择为准。
 * 真机实测后若选择器/路由有变化，只需修改本文件，不影响采集器与后端。
 */

export const TB_PROMO_PLATFORM = Object.freeze({
  platform: 'tb',
  label: '淘宝/天猫 · 阿里妈妈万相台',
  hosts: ['one.alimama.com'],
  homeUrl: 'https://one.alimama.com/index.html',
  loginHint: '请先在当前浏览器登录该店铺的阿里妈妈（万相台无界版）账号',
  shopSelectors: {
    name: [
      // 万相台无界版顶部账号区（Magix 稳定语义属性，避免依赖混淆 className）
      '[mx-view*="layout/user"] .ellipsis',
      '[mx-view*="layout/user"] .color-3',
      '[mx-view*="layout/user"]',
      '[class*="header"] [class*="shopName"]',
      '[class*="header"] [class*="nick"]',
      '[class*="userInfo"] [class*="name"]',
      '[class*="user-name"]',
      '.mx-header-user-name',
      '.header-user-name',
    ],
    idAttrs: [
      ['[data-shop-id]', 'data-shop-id'],
      ['[data-member-id]', 'data-member-id'],
    ],
  },
  // 包含 .list-card-table 以合并万相台拆分为两个 <table> 的固定表头与表体
  tableSelectors: ['.list-card-table', '.next-table', '.mx-table', '.ant-table-wrapper', '[role="grid"]', 'table'],
  networkUrlHints: [/report/i, /rpt/i, /data/i, /query/i, /list/i],
  flow: [
    { key: 'open', title: '打开万相台报表', detail: '阿里妈妈 → 万相台无界版 → 顶部「报表」', actor: 'user', detect: 'entry' },
    { key: 'view', title: '切到分日明细', detail: '选择账户 / 计划 / 宝贝报表，维度切到「分日」，确保每行一个日期', actor: 'user' },
    { key: 'date', title: '选择日期', detail: '日期选上方建议范围（可点「复制日期」），每页条数调到最大', actor: 'user' },
    { key: 'import', title: '采集当前页', detail: '点顶部「采集当前页」；有多页时翻页后再点一次（也可下载报表拖入导入区）', actor: 'user', detect: 'import' },
    { key: 'confirm', title: '确认入库', detail: '核对试算的新增 / 更新行数，点「确认入库」', actor: 'user', detect: 'confirm' },
  ],
  entryHints: [/report/i],
});

export const TB_PROMO_SPECS = Object.freeze([
  {
    id: 'tb.account_daily',
    platform: 'tb',
    label: '账户整体 · 分日',
    entityKind: 'account',
    entryUrl: TB_PROMO_PLATFORM.homeUrl,
    urlHints: [/report\/?(index|account|overview|home)?$/i, /account/i],
  },
  {
    id: 'tb.campaign_daily',
    platform: 'tb',
    label: '推广计划 · 分日',
    entityKind: 'campaign',
    entryUrl: TB_PROMO_PLATFORM.homeUrl,
    urlHints: [/campaign/i, /plan/i],
  },
  {
    id: 'tb.item_daily',
    platform: 'tb',
    label: '推广宝贝 · 分日',
    entityKind: 'item',
    entryUrl: TB_PROMO_PLATFORM.homeUrl,
    urlHints: [/item/i, /goods/i, /subject/i],
  },
]);
