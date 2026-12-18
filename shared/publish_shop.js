/**
 * 多店铺发布隔离公共模块：
 * 1. 占位店铺识别（严禁向后端写入占位 shop_id / shop_name）；
 * 2. 页面 DOM 店铺提取过滤（屏蔽插件悬浮条自身文本）；
 * 3. 店铺解析优先级：DOM 实测店铺（自动登记/防跨店切换）> URL shopId 提示 > 浏览器配置上次确认店铺 > 未确认阻断；
 * 4. 浏览器配置级持久化（chrome.storage.local key: publishShopLast:${platform}）；
 * 5. 悬浮条统一店铺徽章与一键切换/新建/推广导入弹窗（零 innerHTML）。
 */

import { clearNode } from './dom_primitives.js';

export const FALLBACK_SHOP_IDS = Object.freeze(new Set([
  '',
  'default',
  '拼多多当前店铺',
  'pdd_current_shop',
  '淘宝当前店铺',
  '淘宝/千牛当前店铺',
  'tb_current_shop',
  '京东当前店铺',
  '京东/京麦当前店铺',
  'jd_current_shop',
]));

const EXTENSION_BAR_SELECTOR =
  '#sp-material-space-bar, #sp-publish-fill-bar, #sp-collector-bar, #sp-promo-bar, #sp-source-bar';

const MAX_DOM_SHOP_NAME_LEN = 60;

export function isPlaceholderShopId(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return true;
  return FALLBACK_SHOP_IDS.has(text) || FALLBACK_SHOP_IDS.has(text.toLowerCase());
}

export function isConfirmedPublishShop(shop) {
  if (!shop || typeof shop !== 'object') return false;
  return !isPlaceholderShopId(shop.shop_id) && !isPlaceholderShopId(shop.shop_name);
}

export function isExtensionBarNode(node) {
  return Boolean(node?.closest?.(EXTENSION_BAR_SELECTOR));
}

function isHiddenDomNode(node) {
  if (!node) return true;
  if (node.hidden) return true;
  if (node.style?.display === 'none' || node.style?.visibility === 'hidden') return true;
  return false;
}

function extractFirstLineText(node) {
  return (
    String(node?.textContent || '')
      .split(/\n+/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .find(Boolean) || ''
  );
}

/**
 * 在页面 DOM 中查找第一个位于插件悬浮条之外的有效元素。
 */
export function queryFirstPageElement(doc, selectors) {
  if (!doc) return null;
  for (const sel of selectors || []) {
    if (!sel) continue;
    try {
      if (typeof doc.querySelectorAll === 'function') {
        const nodes = Array.from(doc.querySelectorAll(sel) || []);
        for (const node of nodes) {
          if (!isExtensionBarNode(node)) return node;
        }
      } else if (typeof doc.querySelector === 'function') {
        const node = doc.querySelector(sel);
        if (node && !isExtensionBarNode(node)) return node;
      }
    } catch {
      // 忽略当前页面不支持的选择器
    }
  }
  return null;
}

/**
 * 从页面 DOM 提取真实店铺名称，自动忽略插件悬浮条、隐藏节点、过长文本及占位文案。
 */
export function findPageShopName(doc, selectors, textExtractor = extractFirstLineText) {
  if (!doc) return '';
  for (const sel of selectors || []) {
    if (!sel) continue;
    let nodes = [];
    try {
      if (typeof doc.querySelectorAll === 'function') {
        nodes = Array.from(doc.querySelectorAll(sel) || []);
      } else if (typeof doc.querySelector === 'function') {
        const one = doc.querySelector(sel);
        if (one) nodes = [one];
      }
    } catch {
      nodes = [];
    }
    for (const node of nodes) {
      if (isExtensionBarNode(node) || isHiddenDomNode(node)) continue;
      const candidate = String(textExtractor(node) || '').replace(/\s+/g, ' ').trim();
      if (!candidate || candidate.length > MAX_DOM_SHOP_NAME_LEN) continue;
      if (isPlaceholderShopId(candidate)) continue;
      return candidate;
    }
  }
  return '';
}

/**
 * 从页面 DOM 属性中提取真实平台店铺 ID（屏蔽插件悬浮条与占位值）。
 */
export function findPageShopIdAttr(doc, selectors, attrNames) {
  if (!doc) return '';
  for (const sel of selectors || []) {
    if (!sel) continue;
    let nodes = [];
    try {
      if (typeof doc.querySelectorAll === 'function') {
        nodes = Array.from(doc.querySelectorAll(sel) || []);
      } else if (typeof doc.querySelector === 'function') {
        const one = doc.querySelector(sel);
        if (one) nodes = [one];
      }
    } catch {
      nodes = [];
    }
    for (const node of nodes) {
      if (isExtensionBarNode(node)) continue;
      for (const attr of attrNames || []) {
        const val = String(node.getAttribute?.(attr) || '').trim();
        if (val && !isPlaceholderShopId(val)) return val;
      }
    }
  }
  return '';
}

export function publishShopStorageKey(platform) {
  return `publishShopLast:${String(platform || '').trim().toLowerCase()}`;
}

export async function readLastConfirmedShop(platform, storageArea = globalThis.chrome?.storage?.local) {
  const cleanPlatform = String(platform || '').trim().toLowerCase();
  if (!cleanPlatform || !storageArea?.get) return null;
  const key = publishShopStorageKey(cleanPlatform);
  try {
    const data = await storageArea.get(key);
    const saved = data?.[key];
    if (!isConfirmedPublishShop(saved)) return null;
    return {
      shop_id: String(saved.shop_id).trim(),
      shop_name: String(saved.shop_name).trim(),
      platform_shop_id: String(saved.platform_shop_id || '').trim(),
    };
  } catch {
    return null;
  }
}

export async function writeLastConfirmedShop(platform, shop, storageArea = globalThis.chrome?.storage?.local) {
  const cleanPlatform = String(platform || '').trim().toLowerCase();
  if (!cleanPlatform || !isConfirmedPublishShop(shop) || !storageArea?.set) return false;
  const key = publishShopStorageKey(cleanPlatform);
  try {
    await storageArea.set({
      [key]: {
        shop_id: String(shop.shop_id).trim(),
        shop_name: String(shop.shop_name).trim(),
        platform_shop_id: String(shop.platform_shop_id || '').trim(),
        updated_at: Date.now(),
      },
    });
    return true;
  } catch {
    return false;
  }
}

export function extractUrlShopHint(url) {
  const str = String(url || '');
  if (!str) return '';
  let params = null;
  try {
    const parsed = new URL(str, 'https://example.invalid');
    params = new URLSearchParams(parsed.searchParams);
    if (parsed.hash && parsed.hash.includes('?')) {
      const hp = new URLSearchParams(parsed.hash.slice(parsed.hash.indexOf('?') + 1));
      for (const [k, v] of hp.entries()) {
        if (!params.has(k)) params.set(k, v);
      }
    }
  } catch {
    return '';
  }
  const candidates = [
    params.get('shopId'),
    params.get('shop_id'),
    params.get('shopKey'),
    params.get('shop_key'),
  ];
  for (const raw of candidates) {
    const clean = String(raw || '').trim();
    if (clean && !isPlaceholderShopId(clean)) return clean;
  }
  return '';
}

export function normalizePublishShop(raw, fallbackPlatform = '') {
  if (!raw || typeof raw !== 'object') return null;
  const shopId = String(raw.shop_id ?? raw.shopId ?? '').trim();
  const shopName = String(raw.shop_name ?? raw.shopName ?? '').trim();
  if (isPlaceholderShopId(shopId) || isPlaceholderShopId(shopName)) return null;
  return {
    shop_id: shopId,
    platform: String(raw.platform || fallbackPlatform || '').trim().toLowerCase(),
    platform_shop_id: String(raw.platform_shop_id ?? raw.platformShopId ?? '').trim(),
    shop_name: shopName,
    created_at: String(raw.created_at || ''),
    updated_at: String(raw.updated_at || ''),
  };
}

export function normalizePublishShopList(rawList, platform = '') {
  const list = Array.isArray(rawList) ? rawList : [];
  const cleanPlatform = String(platform || '').trim().toLowerCase();
  const deduped = new Map();
  for (const item of list) {
    const shop = normalizePublishShop(item, cleanPlatform);
    if (!shop) continue;
    if (cleanPlatform && shop.platform && shop.platform !== cleanPlatform) continue;
    deduped.set(shop.shop_id, shop);
  }
  return Array.from(deduped.values());
}

export function matchRegisteredShop(shops, { shopId = '', platformShopId = '', shopName = '' } = {}) {
  const list = Array.isArray(shops) ? shops : [];
  const cleanShopId = isPlaceholderShopId(shopId) ? '' : String(shopId).trim();
  const cleanPlatformShopId = isPlaceholderShopId(platformShopId) ? '' : String(platformShopId).trim();
  const cleanShopName = isPlaceholderShopId(shopName) ? '' : String(shopName).trim();
  const lowerName = cleanShopName.toLowerCase();
  const lowerShopId = cleanShopId.toLowerCase();

  if (cleanShopId) {
    const byId = list.find((s) => s.shop_id === cleanShopId);
    if (byId) return byId;
  }
  if (cleanPlatformShopId) {
    const byPlatId = list.find((s) => s.platform_shop_id && s.platform_shop_id === cleanPlatformShopId);
    if (byPlatId) return byPlatId;
  }
  if (lowerName) {
    const byName = list.find((s) => s.shop_name.toLowerCase() === lowerName);
    if (byName) return byName;
  }
  if (cleanShopId && !cleanShopId.includes(':')) {
    const byHintPlatId = list.find((s) => s.platform_shop_id && s.platform_shop_id === cleanShopId);
    if (byHintPlatId) return byHintPlatId;
    const byHintName = list.find((s) => s.shop_name.toLowerCase() === lowerShopId);
    if (byHintName) return byHintName;
  }
  return null;
}

export function normalizePromoCandidates(rawCandidates, registeredShops = [], platform = '') {
  const list = Array.isArray(rawCandidates) ? rawCandidates : [];
  const cleanPlatform = String(platform || '').trim().toLowerCase();
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const itemPlatform = String(item.platform || cleanPlatform || '').trim().toLowerCase();
    if (cleanPlatform && itemPlatform && itemPlatform !== cleanPlatform) continue;
    const shopName = String(item.shop_name ?? item.shopName ?? '').trim();
    const platformShopId = String(item.platform_shop_id ?? item.shop_id ?? '').trim();
    const shopKey = String(item.shop_key ?? '').trim();
    if (isPlaceholderShopId(shopName)) continue;
    const alreadyRegistered = matchRegisteredShop(registeredShops, {
      platformShopId: isPlaceholderShopId(platformShopId) ? '' : platformShopId,
      shopName,
    });
    if (alreadyRegistered) continue;
    const dedupeKey = `${itemPlatform}:${(platformShopId || shopName).toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      platform: itemPlatform || cleanPlatform,
      shop_key: shopKey,
      shop_id: isPlaceholderShopId(platformShopId) ? '' : platformShopId,
      shop_name: shopName,
    });
  }
  return out;
}

/**
 * 解析当前悬浮条的有效发布店铺（防跨店优先级）：
 * 1. 页面 DOM 识别到真实店铺 -> 匹配已登记店铺或自动登记 -> 持久化 -> 若与原店铺或 URL 提示冲突则自动切换并告警；
 * 2. 页面 DOM 未识别 -> 匹配 URL shopId 提示（必须为已登记店铺）或浏览器配置上次确认店铺（必须为已登记店铺）；
 * 3. 均未命中 -> 返回 shop: null（调用方必须阻断锁定目录、上传、填充与回执，绝不传占位 shop_id）。
 */
export async function resolveActivePublishShop({
  platform,
  detected = null,
  registeredShops = [],
  urlHint = '',
  lastConfirmed = null,
  prevActiveShop = null,
  registerShop = null,
  saveLastConfirmed = null,
} = {}) {
  const cleanPlatform = String(platform || '').trim().toLowerCase();
  const shops = normalizePublishShopList(registeredShops, cleanPlatform);
  const cleanUrlHint = isPlaceholderShopId(urlHint) ? '' : String(urlHint).trim();

  const domPlatformShopId = isPlaceholderShopId(detected?.platformShopId)
    ? ''
    : String(detected.platformShopId).trim();
  const domShopName = isPlaceholderShopId(detected?.shopName)
    ? ''
    : String(detected.shopName).trim();
  const domRawShopId = isPlaceholderShopId(detected?.shopId)
    ? ''
    : String(detected.shopId).trim();
  const hasDomShop =
    detected?.shopDetected === true
      ? Boolean(domPlatformShopId || domShopName || domRawShopId)
      : detected?.shopDetected === false
        ? false
        : Boolean(domPlatformShopId || domShopName);

  if (hasDomShop) {
    let matched = matchRegisteredShop(shops, {
      shopId: domRawShopId,
      platformShopId: domPlatformShopId,
      shopName: domShopName,
    });
    let autoRegistered = false;
    let updatedShops = shops;

    if (!matched && typeof registerShop === 'function') {
      const registerName = domShopName || domPlatformShopId || domRawShopId;
      const createdRaw = await registerShop({
        platform: cleanPlatform,
        shop_name: registerName,
        ...(domPlatformShopId ? { platform_shop_id: domPlatformShopId } : {}),
      });
      const created = normalizePublishShop(createdRaw?.shop ?? createdRaw, cleanPlatform);
      if (created) {
        matched = created;
        autoRegistered = true;
        updatedShops = normalizePublishShopList([...shops, created], cleanPlatform);
      }
    }

    if (!matched) {
      return {
        shop: null,
        source: 'none',
        shops: updatedShops,
        autoRegistered: false,
        switchedFromPrev: false,
        mismatchWithUrlHint: false,
        warning: `已识别页面店铺「${domShopName || domPlatformShopId}」，但登记失败，请手动选择或新建店铺`,
      };
    }

    await saveLastConfirmed?.(matched);

    const switchedFromPrev = Boolean(
      isConfirmedPublishShop(prevActiveShop) && prevActiveShop.shop_id !== matched.shop_id,
    );
    const hintMatchedShop = cleanUrlHint ? matchRegisteredShop(updatedShops, { shopId: cleanUrlHint }) : null;
    const mismatchWithUrlHint = Boolean(
      cleanUrlHint &&
        (hintMatchedShop
          ? hintMatchedShop.shop_id !== matched.shop_id
          : cleanUrlHint !== matched.shop_id &&
            cleanUrlHint !== matched.platform_shop_id &&
            cleanUrlHint.toLowerCase() !== matched.shop_name.toLowerCase()),
    );

    let warning = '';
    if (switchedFromPrev) {
      warning = `检测到当前页面店铺已变为「${matched.shop_name}」（原为「${prevActiveShop.shop_name}」），已自动切换并清空原目录锁定与映射`;
    } else if (mismatchWithUrlHint) {
      const hintLabel = hintMatchedShop?.shop_name || cleanUrlHint;
      warning = `当前页面登录店铺为「${matched.shop_name}」，与跳转来源店铺「${hintLabel}」不一致，已自动切换为当前登录店铺以防止跨店串用`;
    }

    return {
      shop: matched,
      source: 'dom',
      shops: updatedShops,
      autoRegistered,
      switchedFromPrev,
      mismatchWithUrlHint,
      warning,
    };
  }

  if (cleanUrlHint) {
    const matchedHint = matchRegisteredShop(shops, { shopId: cleanUrlHint });
    if (matchedHint) {
      await saveLastConfirmed?.(matchedHint);
      const switchedFromPrev = Boolean(
        isConfirmedPublishShop(prevActiveShop) && prevActiveShop.shop_id !== matchedHint.shop_id,
      );
      return {
        shop: matchedHint,
        source: 'url_hint',
        shops,
        autoRegistered: false,
        switchedFromPrev,
        mismatchWithUrlHint: false,
        warning: '',
      };
    }
  }

  if (isConfirmedPublishShop(lastConfirmed)) {
    const matchedLast = matchRegisteredShop(shops, {
      shopId: lastConfirmed.shop_id,
      platformShopId: lastConfirmed.platform_shop_id,
      shopName: lastConfirmed.shop_name,
    });
    if (matchedLast) {
      return {
        shop: matchedLast,
        source: 'storage',
        shops,
        autoRegistered: false,
        switchedFromPrev: false,
        mismatchWithUrlHint: false,
        warning: '',
      };
    }
  }

  return {
    shop: null,
    source: 'none',
    shops,
    autoRegistered: false,
    switchedFromPrev: false,
    mismatchWithUrlHint: false,
    warning: '',
  };
}

/**
 * 从 PACK_LATEST 响应中读取当前店铺专属目录绑定；
 * 当响应包含 active_shop_binding / shop_bindings 契约字段时严格隔离，绝不回落读取其他店铺的目录。
 */
export function extractActiveShopBinding(packResp, activeShopId = '') {
  const raw = packResp?.data && typeof packResp.data === 'object' ? packResp.data : (packResp ?? {});
  const hasBindingContract = Boolean(
    raw &&
      typeof raw === 'object' &&
      (Object.prototype.hasOwnProperty.call(raw, 'active_shop_binding') ||
        Object.prototype.hasOwnProperty.call(raw, 'shop_bindings')),
  );
  if (!hasBindingContract) {
    return { hasBindingContract: false, binding: null, folderName: '', videoFolderName: '', hasExplicitVideoFolder: false };
  }

  const cleanShopId = isPlaceholderShopId(activeShopId) ? '' : String(activeShopId).trim();
  let binding = raw.active_shop_binding && typeof raw.active_shop_binding === 'object'
    ? raw.active_shop_binding
    : null;
  if (binding && cleanShopId && binding.shop_id && String(binding.shop_id).trim() !== cleanShopId) {
    binding = null;
  }

  if (!binding && cleanShopId) {
    const list = raw.shop_bindings;
    if (Array.isArray(list)) {
      binding = list.find((b) => b && String(b.shop_id || '').trim() === cleanShopId) || null;
    } else if (list && typeof list === 'object' && list[cleanShopId]) {
      binding = list[cleanShopId];
    }
  }

  if (!binding || typeof binding !== 'object') {
    return { hasBindingContract: true, binding: null, folderName: '', videoFolderName: '', hasExplicitVideoFolder: false };
  }
  const hasExplicitVideoFolder = Object.prototype.hasOwnProperty.call(binding, 'video_folder_name');
  return {
    hasBindingContract: true,
    binding,
    folderName: String(binding.folder_name ?? '').trim(),
    videoFolderName: String(binding.video_folder_name ?? '').trim(),
    hasExplicitVideoFolder,
  };
}

/**
 * 构造带 coreId、platform 与已确认 shopId 的跳转链接（绝不拼接占位 shopId）。
 */
export function buildShopScopedUrl(baseUrl, { coreId = '', platform = '', shopId = '' } = {}) {
  const base = String(baseUrl || '').trim();
  if (!base) return '';
  const params = [];
  const cleanCoreId = String(coreId || '').trim();
  const cleanPlatform = String(platform || '').trim();
  const cleanShopId = isPlaceholderShopId(shopId) ? '' : String(shopId).trim();
  if (cleanCoreId) params.push(`coreId=${encodeURIComponent(cleanCoreId)}`);
  if (cleanPlatform && (cleanCoreId || cleanShopId)) params.push(`platform=${encodeURIComponent(cleanPlatform)}`);
  if (cleanShopId) params.push(`shopId=${encodeURIComponent(cleanShopId)}`);
  if (params.length === 0) return base;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}${params.join('&')}`;
}

export const PUBLISH_SHOP_SWITCHER_CSS = `
.sp-shop-trigger {
  height: 28px;
  max-width: 175px;
  border-radius: 999px;
  border: 1px solid var(--sp-border);
  background: var(--sp-surface);
  color: var(--sp-fg);
  padding: 0 9px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  flex-shrink: 0;
}
.sp-shop-trigger:hover:not(:disabled) {
  background: #ebebf0;
}
.sp-shop-trigger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.sp-shop-trigger.confirmed {
  background: #eff6ff;
  border-color: #bfdbfe;
  color: #1d4ed8;
}
.sp-shop-trigger.unconfirmed {
  background: var(--sp-warn-bg);
  border-color: var(--sp-warn-border);
  color: #b45309;
}
.sp-shop-trigger-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 125px;
}
.sp-shop-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--sp-muted);
}
.sp-shop-trigger.confirmed .sp-shop-dot { background: #15803d; }
.sp-shop-trigger.unconfirmed .sp-shop-dot { background: #d97706; }
.sp-shop-popover {
  position: fixed;
  z-index: 2147483642;
  width: 310px;
  max-height: 400px;
  overflow-y: auto;
  background: rgba(255, 255, 255, 0.98);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border: 1px solid var(--sp-border);
  border-radius: 12px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.16), 0 2px 6px rgba(0, 0, 0, 0.08);
  padding: 10px;
  display: none;
  flex-direction: column;
  gap: 8px;
  font-family: var(--sp-font);
  font-size: 12px;
  color: var(--sp-fg);
}
.sp-shop-popover.is-open {
  display: flex;
}
.sp-shop-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--sp-border-soft);
}
.sp-shop-pop-title {
  font-weight: 600;
  font-size: 12.5px;
  color: var(--sp-fg);
}
.sp-shop-pop-hint {
  font-size: 12px;
  color: var(--sp-muted);
  line-height: 1.4;
}
.sp-shop-pop-hint.warn {
  padding: 6px 8px;
  border-radius: 7px;
  background: var(--sp-warn-bg);
  border: 1px solid var(--sp-warn-border);
  color: #92400e;
}
.sp-shop-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 160px;
  overflow-y: auto;
}
.sp-shop-item {
  width: 100%;
  border: 1px solid var(--sp-border-soft);
  border-radius: 8px;
  background: var(--sp-surface-warm);
  color: var(--sp-fg);
  padding: 6px 8px;
  font-size: 12px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  text-align: left;
}
.sp-shop-item:hover {
  background: var(--sp-surface);
  border-color: var(--sp-border);
}
.sp-shop-item.active {
  background: #eff6ff;
  border-color: #93c5fd;
  color: #1d4ed8;
  font-weight: 600;
}
.sp-shop-item-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1 1 auto;
  min-width: 0;
}
.sp-shop-item-sub {
  font-family: var(--sp-mono);
  font-size: 11px;
  color: var(--sp-muted);
  flex-shrink: 0;
}
.sp-shop-section-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--sp-fg-secondary);
  margin-top: 2px;
}
.sp-shop-create-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--sp-border-soft);
}
.sp-shop-create-input {
  height: 28px;
  width: 100%;
  border: 1px solid var(--sp-border);
  border-radius: 6px;
  background: #fff;
  color: var(--sp-fg);
  padding: 0 8px;
  font-size: 12px;
}
.sp-shop-create-input:focus {
  outline: none;
  border-color: var(--sp-primary);
  box-shadow: 0 0 0 2px rgba(0, 113, 227, 0.14);
}
.sp-shop-create-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.sp-shop-err {
  font-size: 12px;
  color: var(--sp-danger);
}
`;

function positionPopoverNearAnchor(popoverEl, anchorEl) {
  if (!popoverEl || !anchorEl || typeof anchorEl.getBoundingClientRect !== 'function') return;
  const rect = anchorEl.getBoundingClientRect();
  const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 800;
  const popWidth = 310;
  const left = Math.max(12, Math.min(rect.left, winW - popWidth - 12));
  const preferBelow = rect.bottom + 340 <= winH || rect.top < 240;
  popoverEl.style.left = `${Math.round(left)}px`;
  if (preferBelow) {
    popoverEl.style.top = `${Math.round(rect.bottom + 6)}px`;
    popoverEl.style.bottom = 'auto';
  } else {
    popoverEl.style.top = 'auto';
    popoverEl.style.bottom = `${Math.round(Math.max(12, winH - rect.top + 6))}px`;
  }
}

/**
 * Shadow DOM 悬浮条统一店铺切换弹窗状态控制器（零 innerHTML）。
 */
export class PublishShopSwitcher {
  constructor({
    shadow,
    el,
    platformLabel = '',
    getState,
    onSelectShop,
    onCreateShop,
    onImportPromoCandidate,
  }) {
    this.el = el;
    this.platformLabel = platformLabel;
    this.getState = getState;
    this.onSelectShop = onSelectShop;
    this.onCreateShop = onCreateShop;
    this.onImportPromoCandidate = onImportPromoCandidate;
    this.isOpen = false;
    this.lastTriggerEl = null;
    this.submitting = false;
    this.formError = '';
    this.draftShopName = '';
    this.draftPlatformShopId = '';

    this.popoverEl = el('div', {
      className: 'sp-shop-popover',
      role: 'dialog',
      'aria-label': `${platformLabel}店铺切换`,
    });
    shadow.append(this.popoverEl);

    this._onPointerDown = (ev) => this._handleDocumentPointerDown(ev);
    this._onKeyDown = (ev) => this._handleDocumentKeyDown(ev);
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('pointerdown', this._onPointerDown, true);
      document.addEventListener('keydown', this._onKeyDown, true);
    }
  }

  _handleDocumentPointerDown(ev) {
    if (!this.isOpen) return;
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
    if (path.includes(this.popoverEl) || (this.lastTriggerEl && path.includes(this.lastTriggerEl))) {
      return;
    }
    this.close();
  }

  _handleDocumentKeyDown(ev) {
    if (this.isOpen && ev.key === 'Escape') {
      this.close();
    }
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.formError = '';
    this.popoverEl.classList.remove('is-open');
  }

  async _handleSelectShop(shop) {
    this.close();
    await this.onSelectShop?.(shop);
  }

  async _handleImportCandidate(cand) {
    this.submitting = true;
    this.formError = '';
    this._renderPopover();
    try {
      await this.onImportPromoCandidate?.(cand);
      this.close();
    } catch (err) {
      this.formError = String(err?.message || err || '导入店铺失败');
    } finally {
      this.submitting = false;
      if (this.isOpen) this._renderPopover();
    }
  }

  async _handleCreateSubmit() {
    const cleanName = String(this.draftShopName || '').trim();
    const cleanPlatId = String(this.draftPlatformShopId || '').trim();
    if (!cleanName || isPlaceholderShopId(cleanName)) {
      this.formError = '请输入真实店铺名称（不能为占位默认名）';
      this._renderPopover();
      return;
    }
    this.submitting = true;
    this.formError = '';
    this._renderPopover();
    try {
      await this.onCreateShop?.({
        shop_name: cleanName,
        ...(cleanPlatId ? { platform_shop_id: cleanPlatId } : {}),
      });
      this.draftShopName = '';
      this.draftPlatformShopId = '';
      this.close();
    } catch (err) {
      this.formError = String(err?.message || err || '新建店铺失败');
    } finally {
      this.submitting = false;
      if (this.isOpen) this._renderPopover();
    }
  }

  _renderPopover() {
    const { el } = this;
    clearNode(this.popoverEl);
    const snap = this.getState?.() || {};
    const activeShop = snap.activeShop || null;
    const shops = Array.isArray(snap.publishShops) ? snap.publishShops : [];
    const promoCandidates = Array.isArray(snap.promoCandidates) ? snap.promoCandidates : [];
    const detectedName = String(snap.detectedShopName || '').trim();
    const shopSource = String(snap.shopSource || 'none');

    const head = el(
      'div',
      { className: 'sp-shop-pop-head' },
      el('span', { className: 'sp-shop-pop-title' }, `${this.platformLabel} · 选择发布店铺`),
      el('button', { type: 'button', className: 'sb-icon-btn', title: '关闭', onClick: () => this.close() }, '✕'),
    );

    const statusHint = activeShop
      ? el(
          'div',
          { className: 'sp-shop-pop-hint' },
          shopSource === 'dom'
            ? `页面自动识别：${activeShop.shop_name}（切换后将隔离目录与素材映射）`
            : `当前已选：${activeShop.shop_name}${detectedName ? ` · 页面识别：${detectedName}` : ''}`,
        )
      : el(
          'div',
          { className: 'sp-shop-pop-hint warn' },
          '尚未确认店铺，锁定目录、上传素材、发布填充与回执均已拦截。请先选择或新建店铺。',
        );

    const shopRows = shops.length
      ? shops.map((shop) => {
          const isCurrent = Boolean(activeShop && activeShop.shop_id === shop.shop_id);
          return el(
            'button',
            {
              type: 'button',
              className: `sp-shop-item ${isCurrent ? 'active' : ''}`,
              disabled: this.submitting,
              onClick: () => void this._handleSelectShop(shop),
            },
            el('span', { className: 'sp-shop-item-name', title: shop.shop_name }, shop.shop_name),
            el('span', { className: 'sp-shop-item-sub' }, isCurrent ? '✓ 当前' : (shop.platform_shop_id || '切换')),
          );
        })
      : [el('div', { className: 'sp-shop-pop-hint' }, '暂无已登记发布店铺，可在下方新建或从推广店铺导入。')];

    const promoBlock =
      promoCandidates.length > 0
        ? el(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
            el('div', { className: 'sp-shop-section-label' }, '从推广/利润一键导入'),
            ...promoCandidates.map((cand) =>
              el(
                'button',
                {
                  type: 'button',
                  className: 'sp-shop-item',
                  disabled: this.submitting,
                  onClick: () => void this._handleImportCandidate(cand),
                },
                el('span', { className: 'sp-shop-item-name', title: cand.shop_name }, cand.shop_name),
                el('span', { className: 'sp-shop-item-sub' }, '+ 导入使用'),
              ),
            ),
          )
        : null;

    const createForm = el(
      'div',
      { className: 'sp-shop-create-form' },
      el('div', { className: 'sp-shop-section-label' }, '+ 新建店铺'),
      el('input', {
        type: 'text',
        className: 'sp-shop-create-input',
        placeholder: '输入店铺名称（如：品牌旗舰店）',
        value: this.draftShopName,
        disabled: this.submitting,
        onInput: (ev) => {
          this.draftShopName = ev.target.value;
        },
      }),
      el('input', {
        type: 'text',
        className: 'sp-shop-create-input',
        placeholder: '平台店铺ID（选填，便于自动匹配）',
        value: this.draftPlatformShopId,
        disabled: this.submitting,
        onInput: (ev) => {
          this.draftPlatformShopId = ev.target.value;
        },
      }),
      this.formError ? el('div', { className: 'sp-shop-err' }, this.formError) : null,
      el(
        'div',
        { className: 'sp-shop-create-row' },
        el('span', { className: 'sp-shop-pop-hint' }, '按店铺独立隔离目录与映射'),
        el(
          'button',
          {
            type: 'button',
            className: 'sb-btn sb-btn-primary',
            disabled: this.submitting,
            onClick: () => void this._handleCreateSubmit(),
          },
          this.submitting ? '保存中...' : '新建并切换',
        ),
      ),
    );

    this.popoverEl.append(
      head,
      statusHint,
      el('div', { className: 'sp-shop-list' }, ...shopRows),
      promoBlock,
      createForm,
    );
  }

  renderTrigger({ activeShop, shopSource = 'none', disabled = false } = {}) {
    const { el } = this;
    const confirmed = isConfirmedPublishShop(activeShop);
    const labelText = confirmed ? activeShop.shop_name : '请先选择店铺';
    const sourceDesc =
      shopSource === 'dom'
        ? '页面已自动识别'
        : shopSource === 'url_hint'
          ? '来自工作台指定店铺'
          : shopSource === 'storage'
            ? '浏览器上次确认店铺'
            : shopSource === 'manual'
              ? '手动选择店铺'
              : '未确认店铺，点击选择或新建';
    const btn = el(
      'button',
      {
        type: 'button',
        className: `sp-shop-trigger ${confirmed ? 'confirmed' : 'unconfirmed'}`,
        'data-role': 'shop-switcher-trigger',
        'data-shop-confirmed': confirmed ? 'true' : 'false',
        'data-shop-id': confirmed ? activeShop.shop_id : '',
        disabled,
        title: `${confirmed ? `当前店铺：${activeShop.shop_name}` : '请先选择发布店铺'}（${sourceDesc}，点击切换）`,
        onClick: () => {
          this.lastTriggerEl = btn;
          if (this.isOpen) {
            this.close();
            return;
          }
          this.isOpen = true;
          this._renderPopover();
          positionPopoverNearAnchor(this.popoverEl, btn);
          this.popoverEl.classList.add('is-open');
        },
      },
      el('span', { className: 'sp-shop-dot' }),
      el('span', { className: 'sp-shop-trigger-label' }, labelText),
      el('span', null, '▾'),
    );
    this.lastTriggerEl = btn;
    return btn;
  }

  refreshPopover() {
    if (this.isOpen) this._renderPopover();
  }

  destroy() {
    this.close();
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('pointerdown', this._onPointerDown, true);
      document.removeEventListener('keydown', this._onKeyDown, true);
    }
    this.popoverEl.remove();
  }
}

export function createShopSwitcherController(options) {
  return new PublishShopSwitcher(options);
}
