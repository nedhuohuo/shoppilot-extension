/**
 * 版本化扩展通信协议 v1（Extension <-> Local Companion Service & SW Message Bus）
 *
 * 安全约束：
 * - 所有 /api/ext/v1/* 请求必须且只能由 background/service_worker.js 携带 X-Ext-Token 发出；
 * - Content Script 仅通过 chrome.runtime.sendMessage 发送脱敏业务消息，绝不接触本地 Token。
 */

import { API_BASE_URL, APP_NAME } from './config.js';

export { API_BASE_URL, APP_NAME };
export const PROTOCOL_VERSION = 'v1';
export const DEFAULT_BRIDGE_URL = API_BASE_URL;

export const FEATURE_KEYS = Object.freeze({
  DATA_CAPTURE: 'data_capture',
  PLATFORM_PUBLISH: 'platform_publish',
  AI_CHAT: 'ai_chat',
  DATA_ANALYTICS: 'data_analytics',
});

export const DEFAULT_FEATURE_CATALOG = Object.freeze([
  {
    key: FEATURE_KEYS.DATA_CAPTURE,
    label: '数据抓取',
    description: '淘宝/天猫采集、短视频无水印导入、商品资料总览、DAM 素材与品牌知识库（含 /brands 门户）',
    default_enabled: true,
    ui_entries: ['商品资料总览', '品牌知识库', '淘宝采集浮条', '短视频导入'],
  },
  {
    key: FEATURE_KEYS.PLATFORM_PUBLISH,
    label: '平台发布',
    description: '三平台资料包编译与编辑、素材空间上传浮条、发布页填表浮条与三平台发布台账',
    default_enabled: true,
    ui_entries: ['三平台发布台账', '商品三平台资料包', '素材上传浮条', '发布填表浮条'],
  },
  {
    key: FEATURE_KEYS.AI_CHAT,
    label: 'AI 聊天',
    description: 'AI 资料库助手入口、AI/Dify 配置中心、AI 预整理对比卡片、知识库问答与公开外链分享',
    default_enabled: false,
    ui_entries: ['AI 资料库助手', 'AI/Dify 配置中心', 'AI 预整理卡片', '知识库问答'],
  },
  {
    key: FEATURE_KEYS.DATA_ANALYTICS,
    label: '数据分析',
    description: '推广/订单/退货数据采集浮条、数据采集中心、经营利润与退货分析、SKU 成本配置（配 AI 聊天解锁 AI 经营分析）',
    default_enabled: false,
    ui_entries: ['经营利润与退货', '数据采集中心', '推广采集浮条', '订单退货浮条'],
  },
]);

export function hasFeature(authState, featureKey) {
  if (!authState || !authState.authenticated) return false;
  if (authState.user?.role === 'admin') return true;
  return Boolean(authState.features && authState.features[featureKey]);
}
export const UNASSIGNED_SHOP_KEY = '__other__';
export const UNASSIGNED_SHOP_LABEL = '其他';
export const UNSET_BRAND_ID = '';
export const GLOBAL_KB_PARTITION_ID = '__global__';
export const GLOBAL_KB_PARTITION_LABEL = '通用知识库';

export const KB_CATEGORIES = Object.freeze([
  { key: 'brand_story', label: '品牌介绍 / 故事' },
  { key: 'product_manual', label: '产品手册 / 参数表' },
  { key: 'selling_points', label: '卖点 & 详情话术' },
  { key: 'visual_vi', label: '视觉规范 VI / Logo' },
  { key: 'compliance_auth', label: '授权 / 资质证书' },
  { key: 'service_faq', label: '客服 FAQ / 售后政策' },
  { key: 'platform_rules', label: '平台规则 / 违禁词' },
  { key: 'other', label: '其他' },
]);

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function normalizeBridgeUrl(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) return DEFAULT_BRIDGE_URL;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return DEFAULT_BRIDGE_URL;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return DEFAULT_BRIDGE_URL;
  }
}

export function isLoopbackBridgeUrl(rawUrl) {
  try {
    const parsed = new URL(normalizeBridgeUrl(rawUrl));
    return LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase());
  } catch {
    return true;
  }
}

/**
 * 生成 Chrome permissions API 所需的无端口主机匹配模式（如 https://nas.example.com/*）。
 */
export function bridgeOriginPattern(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) return '';
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return `${parsed.protocol}//${parsed.hostname}/*`;
  } catch {
    return '';
  }
}

export const API_ENDPOINTS = Object.freeze({
  health: '/api/ext/v1/health',
  authLogin: '/api/ext/v1/auth/login',
  authRegister: '/api/ext/v1/auth/register',
  authMe: '/api/ext/v1/auth/me',
  authLogout: '/api/ext/v1/auth/logout',
  authPassword: '/api/ext/v1/auth/password',
  authRotateDifyToken: '/api/ext/v1/auth/dify-token/rotate',
  authTotpSetup: '/api/ext/v1/auth/totp/setup',
  authTotpEnable: '/api/ext/v1/auth/totp/enable',
  authTotpDisable: '/api/ext/v1/auth/totp/disable',
  adminUsers: '/api/ext/v1/admin/users',
  adminUserDetail: (userId) => `/api/ext/v1/admin/users/${encodeURIComponent(userId)}`,
  adminUserPassword: (userId) => `/api/ext/v1/admin/users/${encodeURIComponent(userId)}/password`,
  adminUserRevokeSessions: (userId) => `/api/ext/v1/admin/users/${encodeURIComponent(userId)}/revoke-sessions`,
  adminUserFeatures: (userId) => `/api/ext/v1/admin/users/${encodeURIComponent(userId)}/features`,
  adminFeatureDefaults: '/api/ext/v1/admin/features/defaults',
  adminInvites: '/api/ext/v1/admin/invites',
  adminInviteRevoke: (inviteId) => `/api/ext/v1/admin/invites/${encodeURIComponent(inviteId)}/revoke`,
  adminAuditLogs: '/api/ext/v1/admin/audit-logs',
  extensionLatest: '/api/ext/v1/extension/latest',
  extensionDownload: '/api/ext/v1/extension/download',
  extensionPolicyMacos: '/api/ext/v1/extension/policy/macos',
  extensionPolicyWindows: '/api/ext/v1/extension/policy/windows',
  adminExtensionReleases: '/api/ext/v1/admin/extension/releases',
  collectCheck: '/api/ext/v1/collect/check',
  collectTbIngest: '/api/ext/v1/collect/tb/ingest',
  jobEvents: (jobId) => `/api/ext/v1/jobs/${encodeURIComponent(jobId)}/events`,
  jobStatus: (jobId) => `/api/ext/v1/jobs/${encodeURIComponent(jobId)}`,
  jobCancel: (jobId) => `/api/ext/v1/jobs/${encodeURIComponent(jobId)}/cancel`,
  shops: '/api/ext/v1/shops',
  publishShops: '/api/ext/v1/publish-shops',
  publishShopDetail: (shopId) => `/api/ext/v1/publish-shops/${encodeURIComponent(shopId)}`,
  publishShopsMerge: '/api/ext/v1/publish-shops/merge',
  publishShopsClaimLegacy: '/api/ext/v1/publish-shops/claim-legacy',
  brands: '/api/ext/v1/brands',
  brandDetail: (brandId) => `/api/ext/v1/brands/${encodeURIComponent(brandId)}`,
  productBrandSuggest: '/api/ext/v1/products/brand/suggest',
  productBrandBatch: '/api/ext/v1/products/brand/batch',
  productBrandBatchUndo: (batchId) => `/api/ext/v1/products/brand/batch/${encodeURIComponent(batchId)}/undo`,
  kbPartitions: '/api/ext/v1/kb/partitions',
  kbLibraryInfo: '/api/ext/v1/kb/library-info',
  kbSync: '/api/ext/v1/kb/sync',
  kbDocuments: '/api/ext/v1/kb/documents',
  kbDocumentUpload: '/api/ext/v1/kb/documents/upload',
  kbDocumentDetail: (docId) => `/api/ext/v1/kb/documents/${encodeURIComponent(docId)}`,
  kbDocumentFile: (docId) => `/api/ext/v1/kb/documents/${encodeURIComponent(docId)}/file`,
  kbDocumentText: (docId) => `/api/ext/v1/kb/documents/${encodeURIComponent(docId)}/text`,
  kbDocumentTrash: (docId) => `/api/ext/v1/kb/documents/${encodeURIComponent(docId)}/trash`,
  kbDocumentRestore: (docId) => `/api/ext/v1/kb/documents/${encodeURIComponent(docId)}/restore`,
  kbDocumentMove: (docId) => `/api/ext/v1/kb/documents/${encodeURIComponent(docId)}/move`,
  kbDocumentRollback: (docId) => `/api/ext/v1/kb/documents/${encodeURIComponent(docId)}/rollback`,
  kbSearch: '/api/ext/v1/kb/search',
  kbAsk: '/api/ext/v1/kb/ask',
  kbAskStream: '/api/ext/v1/kb/ask/stream',
  products: '/api/ext/v1/products',
  productsMerge: '/api/ext/v1/products/merge',
  productDetail: (coreId) => `/api/ext/v1/products/${encodeURIComponent(coreId)}`,
  productCorePatch: (coreId) => `/api/ext/v1/products/${encodeURIComponent(coreId)}/core`,
  productAssetsPatch: (coreId) => `/api/ext/v1/products/${encodeURIComponent(coreId)}/assets`,
  productAssetsDelete: (coreId) => `/api/ext/v1/products/${encodeURIComponent(coreId)}/assets`,
  productAssetDelete: (coreId, assetId) =>
    `/api/ext/v1/products/${encodeURIComponent(coreId)}/assets/${encodeURIComponent(assetId)}`,
  productAssetBackup: (coreId, assetId) =>
    `/api/ext/v1/products/${encodeURIComponent(coreId)}/assets/${encodeURIComponent(assetId)}/backup`,
  productAssetAdaptVideo: (coreId, assetId) =>
    `/api/ext/v1/products/${encodeURIComponent(coreId)}/assets/${encodeURIComponent(assetId)}/adapt-video`,
  videoTemplates: '/api/ext/v1/video/templates',
  productAssetUpload: (coreId) => `/api/ext/v1/products/${encodeURIComponent(coreId)}/assets/upload`,
  mediaImportVideo: '/api/ext/v1/media/import-video',
  packCompile: (coreId, platform) =>
    `/api/ext/v1/products/${encodeURIComponent(coreId)}/packs/${encodeURIComponent(platform)}/compile`,
  packLatest: (coreId, platform) =>
    `/api/ext/v1/products/${encodeURIComponent(coreId)}/packs/${encodeURIComponent(platform)}/latest`,
  packDraftPatch: (coreId, platform) =>
    `/api/ext/v1/products/${encodeURIComponent(coreId)}/packs/${encodeURIComponent(platform)}/draft`,
  packUploads: (coreId, platform) =>
    `/api/ext/v1/products/${encodeURIComponent(coreId)}/packs/${encodeURIComponent(platform)}/uploads`,
  packSyncAck: (coreId, platform) =>
    `/api/ext/v1/products/${encodeURIComponent(coreId)}/packs/${encodeURIComponent(platform)}/sync-ack`,
  packShopBinding: (coreId, platform) =>
    `/api/ext/v1/products/${encodeURIComponent(coreId)}/packs/${encodeURIComponent(platform)}/shop-binding`,
  materialMappings: '/api/ext/v1/materials/mappings',
  materialMappingsClear: '/api/ext/v1/materials/mappings/clear',
  materialFile: (sha256) => `/api/ext/v1/materials/file/${encodeURIComponent(sha256)}`,
  publicationReceipt: '/api/ext/v1/publications/receipt',
  publicationsList: '/api/ext/v1/publications',
  aiConfig: '/api/ext/v1/ai/config',
  aiTest: '/api/ext/v1/ai/test',
  aiModels: '/api/ext/v1/ai/models',
  aiModelsFetch: '/api/ext/v1/ai/models/fetch',
  aiSkills: '/api/ext/v1/ai/skills',
  aiRulebook: (platform) => `/api/ext/v1/ai/rulebooks/${encodeURIComponent(platform)}`,
  shares: '/api/ext/v1/shares',
  shareRevoke: (shareId) => `/api/ext/v1/shares/${encodeURIComponent(shareId)}/revoke`,
  difyConfig: '/api/ext/v1/dify/config',
  difyTest: '/api/ext/v1/dify/test',
  difyDatasets: '/api/ext/v1/dify/datasets',
  difySyncStatus: '/api/ext/v1/dify/sync/status',
  difySyncProducts: '/api/ext/v1/dify/sync/products',
  difySyncBrands: '/api/ext/v1/dify/sync/brands',
  difyBrandsPreview: '/api/ext/v1/dify/brands/preview',
  difyBrandsOrganize: '/api/ext/v1/dify/brands/organize',
  difyBrandDocRemove: (docId) => `/api/ext/v1/dify/brands/docs/${encodeURIComponent(docId)}`,
  difyProductDossier: (coreId) => `/api/ext/v1/dify/products/${encodeURIComponent(coreId)}/dossier`,
  difyChat: '/api/ext/v1/dify/chat',
  difyChatStream: '/api/ext/v1/dify/chat/stream',
  aiProposals: '/api/ext/v1/ai/proposals',
  aiProposalConfirm: (proposalId) => `/api/ext/v1/ai/proposals/${encodeURIComponent(proposalId)}/confirm`,
  aiChat: '/api/ext/v1/ai/chat',
  aiChatApply: '/api/ext/v1/ai/chat/apply',
  promoDatasets: '/api/ext/v1/promo/datasets',
  promoShops: '/api/ext/v1/promo/shops',
  promoPlan: '/api/ext/v1/promo/plan',
  promoGuide: '/api/ext/v1/promo/guide',
  promoIngest: '/api/ext/v1/promo/ingest',
  promoImportFile: '/api/ext/v1/promo/import-file',
  promoRecords: '/api/ext/v1/promo/records',
  financeOverview: '/api/ext/v1/finance/overview',
  financeAnalysis: '/api/ext/v1/finance/analysis',
  financeRegions: '/api/ext/v1/finance/regions',
  financeImportFile: '/api/ext/v1/finance/import-file',
  financeCosts: '/api/ext/v1/finance/costs',
  financeCostCatalog: '/api/ext/v1/finance/cost-catalog',
  financeCostDelete: (costKey) => `/api/ext/v1/finance/costs/${encodeURIComponent(costKey)}`,
  financeShopDefaults: '/api/ext/v1/finance/shop-defaults',
  financeShopsMerge: '/api/ext/v1/finance/shops/merge',
  datasourcesCoverage: '/api/ext/v1/datasources/coverage',
  analyticsCompleteness: '/api/ext/v1/analytics/completeness',
  analyticsChat: '/api/ext/v1/analytics/chat',
  analyticsChatStream: '/api/ext/v1/analytics/chat/stream',
});

export const CHAT_STREAM_PORT = 'shoppilot-chat-stream';

export const MSG = Object.freeze({
  // 基础与配置
  GET_BRIDGE_SETTINGS: 'ext.bridge.get_settings',
  SAVE_BRIDGE_SETTINGS: 'ext.bridge.save_settings',
  BRIDGE_SETTINGS_CHANGED: 'ext.bridge.settings_changed',
  HEALTH_CHECK: 'ext.bridge.health',
  OPEN_DASHBOARD: 'ext.ui.open_dashboard',
  OPEN_SIDE_PANEL: 'ext.ui.open_side_panel',
  OPEN_URL_TAB: 'ext.ui.open_url_tab',
  EXTENSION_CHECK_UPDATE: 'ext.update.check',
  EXTENSION_DOWNLOAD_UPDATE: 'ext.update.download',
  EXTENSION_DOWNLOAD_POLICY: 'ext.update.policy.download',
  EXTENSION_RELEASES_LIST: 'ext.update.admin.list',
  EXTENSION_OPEN_EXTENSIONS_PAGE: 'ext.update.open_extensions_page',

  // 多租户用户认证与管理员功能开关
  AUTH_GET_STATE: 'ext.auth.get_state',
  AUTH_REFRESH_ME: 'ext.auth.refresh_me',
  AUTH_LOGIN: 'ext.auth.login',
  AUTH_REGISTER: 'ext.auth.register',
  AUTH_LOGOUT: 'ext.auth.logout',
  AUTH_CHANGE_PASSWORD: 'ext.auth.change_password',
  AUTH_ROTATE_DIFY_TOKEN: 'ext.auth.rotate_dify_token',
  AUTH_TOTP_SETUP: 'ext.auth.totp.setup',
  AUTH_TOTP_ENABLE: 'ext.auth.totp.enable',
  AUTH_TOTP_DISABLE: 'ext.auth.totp.disable',
  AUTH_STATE_CHANGED: 'ext.auth.state_changed',
  ADMIN_USERS_LIST: 'ext.admin.users.list',
  ADMIN_USER_CREATE: 'ext.admin.users.create',
  ADMIN_USER_UPDATE: 'ext.admin.users.update',
  ADMIN_USER_RESET_PASSWORD: 'ext.admin.users.reset_password',
  ADMIN_USER_REVOKE_SESSIONS: 'ext.admin.users.revoke_sessions',
  ADMIN_USER_FEATURES_GET: 'ext.admin.users.features.get',
  ADMIN_USER_FEATURES_SET: 'ext.admin.users.features.set',
  ADMIN_FEATURE_DEFAULTS_GET: 'ext.admin.features.defaults.get',
  ADMIN_FEATURE_DEFAULTS_SET: 'ext.admin.features.defaults.set',
  ADMIN_INVITES_LIST: 'ext.admin.invites.list',
  ADMIN_INVITE_CREATE: 'ext.admin.invites.create',
  ADMIN_INVITE_REVOKE: 'ext.admin.invites.revoke',
  ADMIN_AUDIT_LOGS_LIST: 'ext.admin.audit_logs.list',

  // 商品采集
  COLLECT_CHECK: 'ext.collect.check',
  COLLECT_TB_START: 'ext.collect.tb.start',
  COLLECT_JOB_CANCEL: 'ext.collect.job.cancel',
  COLLECT_JOB_PROGRESS: 'ext.collect.job.progress', // SW -> Tab/SidePanel 广播
  CHECK_TB_LOGIN_COOKIES: 'ext.collect.tb.login_cookies',
  PROBE_TB_MAIN_WORLD: 'ext.collect.tb.probe_main_world',
  COLLECT_TB_DESC_CAPTURE: 'ext.collect.tb.desc_capture', // SW 后台打开详情 H5 页被动捕获 getdesc

  // 资料库与手动打包
  SHOPS_LIST: 'ext.shops.list',
  PUBLISH_SHOPS_LIST: 'ext.publish_shops.list',
  PUBLISH_SHOP_CREATE: 'ext.publish_shops.create',
  PUBLISH_SHOP_UPDATE: 'ext.publish_shops.update',
  PUBLISH_SHOPS_MERGE: 'ext.publish_shops.merge',
  PUBLISH_SHOPS_CLAIM_LEGACY: 'ext.publish_shops.claim_legacy',
  BRANDS_LIST: 'ext.brands.list',
  BRAND_CREATE: 'ext.brands.create',
  BRAND_UPDATE: 'ext.brands.update',
  BRAND_DELETE: 'ext.brands.delete',
  PRODUCT_BRAND_SUGGEST: 'ext.products.brand.suggest',
  PRODUCT_BRAND_BATCH: 'ext.products.brand.batch',
  PRODUCT_BRAND_BATCH_UNDO: 'ext.products.brand.batch.undo',

  // 品牌 / 通用知识库
  KB_PARTITIONS_LIST: 'ext.kb.partitions.list',
  KB_LIBRARY_INFO: 'ext.kb.library.info',
  KB_SYNC: 'ext.kb.sync',
  KB_DOCUMENTS_LIST: 'ext.kb.documents.list',
  KB_DOCUMENT_GET: 'ext.kb.documents.get',
  KB_DOCUMENT_CREATE: 'ext.kb.documents.create',
  KB_DOCUMENT_UPLOAD: 'ext.kb.documents.upload',
  KB_DOCUMENT_UPDATE: 'ext.kb.documents.update',
  KB_DOCUMENT_TRASH: 'ext.kb.documents.trash',
  KB_DOCUMENT_RESTORE: 'ext.kb.documents.restore',
  KB_DOCUMENT_PURGE: 'ext.kb.documents.purge',
  KB_DOCUMENT_MOVE: 'ext.kb.documents.move',
  KB_DOCUMENT_ROLLBACK: 'ext.kb.documents.rollback',
  KB_DOCUMENT_FILE_FETCH: 'ext.kb.documents.file.fetch',
  KB_DOCUMENT_TEXT_GET: 'ext.kb.documents.text.get',
  KB_SEARCH: 'ext.kb.search',
  KB_ASK: 'ext.kb.ask',
  PRODUCTS_LIST: 'ext.products.list',
  PRODUCT_CREATE: 'ext.products.create',
  PRODUCT_DETAIL: 'ext.products.detail',
  PRODUCT_DELETE: 'ext.products.delete',
  PRODUCT_MERGE: 'ext.products.merge',
  PRODUCT_CORE_PATCH: 'ext.products.core.patch',
  PRODUCT_ASSETS_PATCH: 'ext.products.assets.patch',
  PRODUCT_ASSET_DELETE: 'ext.products.assets.delete',
  PRODUCT_ASSET_BACKUP: 'ext.products.assets.backup',
  PRODUCT_ASSET_ADAPT_VIDEO: 'ext.products.assets.adapt_video',
  VIDEO_TEMPLATES_LIST: 'ext.video.templates.list',
  PRODUCT_ASSET_UPLOAD: 'ext.products.assets.upload',
  PACK_COMPILE: 'ext.packs.compile',
  PACK_LATEST: 'ext.packs.latest',
  PACK_DRAFT_PATCH: 'ext.packs.draft.patch',
  PACK_UPLOAD_RECORD: 'ext.packs.uploads.record',
  PACK_UPLOADS_LIST: 'ext.packs.uploads.list',
  PACK_SYNC_ACK: 'ext.packs.sync.ack',
  PACK_SHOP_BINDING_SAVE: 'ext.pack.shop_binding.save',

  // 素材空间上传与发布填充
  MATERIAL_MAPPINGS_GET: 'ext.materials.mappings.get',
  MATERIAL_MAPPINGS_SAVE: 'ext.materials.mappings.save',
  MATERIAL_MAPPINGS_CLEAR: 'ext.materials.mappings.clear',
  MATERIAL_FILE_FETCH: 'ext.materials.file.fetch', // SW 拉取文件返回 base64 供 DataTransfer 注入
  TB_PICKER_REGISTER: 'ext.tb.picker.register', // 跨域 sucai-selector-ng / videoSelector iframe 向 SW 注册活跃帧
  TB_PICKER_SELECT: 'ext.tb.picker.select', // 发布页经 SW 转发至跨域千牛素材选图/选视频 iframe 执行勾选
  PUBLICATION_RECEIPT_SAVE: 'ext.publications.receipt.save',
  PUBLICATIONS_LIST: 'ext.publications.list',

  // 风控全局熔断
  RISK_GET_STATE: 'ext.risk.get_state',
  RISK_TRIGGER_BREAK: 'ext.risk.trigger_break',
  RISK_RESET_MANUAL: 'ext.risk.reset_manual',
  RISK_STATE_CHANGED: 'ext.risk.state_changed',

  // 自定义 AI 能力（OpenAI 兼容 + 固定 Skill + Diff 卡片确认）
  AI_CONFIG_GET: 'ext.ai.config.get',
  AI_CONFIG_SAVE: 'ext.ai.config.save',
  AI_TEST_CONN: 'ext.ai.test',
  AI_MODELS_GET: 'ext.ai.models.get',
  AI_MODELS_FETCH: 'ext.ai.models.fetch',
  AI_SKILLS_LIST: 'ext.ai.skills.list',
  AI_RULEBOOK_SAVE: 'ext.ai.rulebook.save',
  AI_PROPOSAL_CREATE: 'ext.ai.proposal.create',
  AI_PROPOSAL_CONFIRM: 'ext.ai.proposal.confirm',
  AI_CHAT_SEND: 'ext.ai.chat.send',
  AI_CHAT_APPLY: 'ext.ai.chat.apply',

  // 公开分享直链与 Dify 知识库同步 / 统一问答
  SHARES_LIST: 'ext.shares.list',
  SHARE_CREATE: 'ext.shares.create',
  SHARE_REVOKE: 'ext.shares.revoke',
  DIFY_CONFIG_GET: 'ext.dify.config.get',
  DIFY_CONFIG_SAVE: 'ext.dify.config.save',
  DIFY_TEST: 'ext.dify.test',
  DIFY_DATASETS_LIST: 'ext.dify.datasets.list',
  DIFY_SYNC_STATUS: 'ext.dify.sync.status',
  DIFY_SYNC_PRODUCTS: 'ext.dify.sync.products',
  DIFY_SYNC_BRANDS: 'ext.dify.sync.brands',
  DIFY_BRANDS_PREVIEW: 'ext.dify.brands.preview',
  DIFY_BRANDS_ORGANIZE: 'ext.dify.brands.organize',
  DIFY_BRAND_DOC_REMOVE: 'ext.dify.brand.doc.remove',
  DIFY_PRODUCT_DOSSIER: 'ext.dify.product.dossier',
  DIFY_CHAT: 'ext.dify.chat',

  // 当前标签页上下文查询
  GET_ACTIVE_TAB_CONTEXT: 'ext.tab.context',

  // 小红书 / 抖音无水印视频解析与入库
  SOCIAL_VIDEO_INSPECT: 'ext.social.video.inspect',
  SOCIAL_VIDEO_IMPORT: 'ext.social.video.import',

  // 推广数据半自动采集（淘宝万相台 / 拼多多推广中心，按店铺存放）
  PROMO_DATASETS: 'ext.promo.datasets',
  PROMO_SHOPS: 'ext.promo.shops',
  PROMO_PLAN: 'ext.promo.plan',
  PROMO_GUIDE: 'ext.promo.guide',
  PROMO_INGEST: 'ext.promo.ingest',
  PROMO_IMPORT_FILE: 'ext.promo.import_file',
  PROMO_DETECT_SHOP: 'ext.promo.detect_shop',
  PROMO_RECORDS: 'ext.promo.records',
  PROMO_OPEN_PAGE: 'ext.promo.open_page',
  PROMO_INJECT_CAPTURE: 'ext.promo.inject_capture', // 用户显式开启后注入 MAIN world 被动接口捕获

  // 经营利润与退货分析（方案 C：订单 + 售后 + 推广 + SKU 成本）
  FINANCE_OVERVIEW: 'ext.finance.overview',
  FINANCE_ANALYSIS: 'ext.finance.analysis',
  FINANCE_REGIONS: 'ext.finance.regions',
  FINANCE_IMPORT_FILE: 'ext.finance.import_file',
  FINANCE_COSTS_LIST: 'ext.finance.costs.list',
  FINANCE_COST_CATALOG: 'ext.finance.cost_catalog',
  FINANCE_COST_SAVE: 'ext.finance.cost.save',
  FINANCE_COST_DELETE: 'ext.finance.cost.delete',
  FINANCE_SHOP_DEFAULTS_SAVE: 'ext.finance.shop_defaults.save',
  FINANCE_SHOPS_MERGE: 'ext.finance.shops.merge',

  // 统一数据源采集中心与经营分析 AI 问答
  DATASOURCES_COVERAGE: 'ext.datasources.coverage',
  DATASOURCE_OPEN_PAGE: 'ext.datasources.open_page',
  DATASOURCE_DATA_UPDATED: 'ext.datasources.data_updated', // SW -> 工作台 / 侧边栏广播入库完成
  DATASOURCE_TARGET_HINT_UPDATED: 'ext.datasources.target_hint_updated', // SW -> 采集页广播本次补采目标区间
  ANALYTICS_COMPLETENESS: 'ext.analytics.completeness',
  ANALYTICS_CHAT: 'ext.analytics.chat',
});

export const PLATFORM_URLS = Object.freeze({
  pdd: {
    label: '拼多多',
    materialSpace: 'https://mms.pinduoduo.com/material/upload',
    publish: 'https://mms.pinduoduo.com/goods/goods_add/index',
    endpointNote: '保存草稿（严禁自动上架）',
  },
  tb: {
    label: '淘宝/千牛',
    materialSpace: 'https://sucai.wangpu.taobao.com/',
    videoSpace: 'https://qn.taobao.com/home.htm/sucai-video/home',
    publish: 'https://item.upload.taobao.com/sell/v2/publish.htm',
    endpointNote: '保存草稿 / 放入仓库（严禁立即上架）',
  },
  jd: {
    label: '京东/京麦',
    materialSpace: 'https://wares-jdm.jd.com/material',
    publish: 'https://wares-jdm.jd.com/popPublish',
    endpointNote: '保存草稿 / 提交暂不上架（严禁自动上架）',
  },
});
