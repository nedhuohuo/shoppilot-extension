/**
 * 推广报表页店铺识别（只读 DOM）。
 *
 * 识别优先级：用户手动确认（持久化）> 页面 DOM 自动识别 > 未识别（要求用户填写，绝不混存到「未知店铺」）。
 */

function firstLine(text) {
  return (
    String(text ?? '')
      .split(/\n+/)
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .find(Boolean) || ''
  );
}

export function detectShopFromDom(doc, platformMeta) {
  const selectors = platformMeta?.shopSelectors || {};
  let shopId = '';
  let shopName = '';
  if (doc?.querySelector) {
    for (const [selector, attr] of selectors.idAttrs || []) {
      try {
        const node = doc.querySelector(selector);
        const v = String(node?.getAttribute?.(attr) || '').trim();
        if (/^[A-Za-z0-9_-]{2,64}$/.test(v)) {
          shopId = v;
          break;
        }
      } catch {
        // invalid selector in this page context
      }
    }
    for (const selector of selectors.name || []) {
      try {
        const node = doc.querySelector(selector);
        const text = firstLine(node?.innerText || node?.textContent || '');
        if (text && text.length <= 60) {
          shopName = text;
          break;
        }
      } catch {
        // ignore
      }
    }
  }
  return { shop_id: shopId, shop_name: shopName, source: shopId || shopName ? 'dom' : 'none' };
}

/** 合并手动覆盖与自动识别结果。 */
export function resolveShopContext({ override = null, detected = null } = {}) {
  const ov = override && (override.shop_name || override.shop_id) ? override : null;
  if (ov) {
    return {
      shop_id: String(ov.shop_id || '').trim(),
      shop_name: String(ov.shop_name || '').trim(),
      source: 'manual',
    };
  }
  if (detected && (detected.shop_name || detected.shop_id)) {
    return { shop_id: detected.shop_id || '', shop_name: detected.shop_name || '', source: 'dom' };
  }
  return { shop_id: '', shop_name: '', source: 'none' };
}

export function hasShopIdentity(shop) {
  return Boolean(String(shop?.shop_id || '').trim() || String(shop?.shop_name || '').trim());
}

export function shopStorageKey(platform) {
  return `promoShopOverride:${platform}`;
}

/**
 * 判断当前店铺上下文/本地锁定项是否指向同一店铺（按 shop_key / shop_id / shop_name 精确比对）。
 * 用于重复店铺合并后仅迁移原 source_shop 的标签页与锁定项，绝不误切同平台其他店铺。
 */
export function matchesShopIdentity(current, target, { currentShopKey = '' } = {}) {
  if (!target || typeof target !== 'object') return false;
  const curKey = String(currentShopKey || current?.shop_key || '').trim();
  const tgtKey = String(target.shop_key || '').trim();
  // 双方均有明确 shop_key 或 shop_id 时直接判定，不一致绝不回落到 shop_name 误伤同名店或目标主店
  if (curKey && tgtKey) return curKey === tgtKey;
  if (!current || typeof current !== 'object') return false;
  const curId = String(current.shop_id || '').trim();
  const tgtId = String(target.shop_id || '').trim();
  if (curId && tgtId) return curId === tgtId;
  const curName = String(current.shop_name || '').trim().toLowerCase();
  const tgtName = String(target.shop_name || '').trim().toLowerCase();
  return Boolean(curName && tgtName && curName === tgtName);
}

const DEFAULT_TARGET_HINT_TTL_MS = 15 * 60 * 1000;

/** 解析工作台下发的补采目标提示（保留 shop_key / shop_name / shop_id，避免跨店错采）。 */
export function parseTargetHint(raw, expectedSourceId, { ttlMs = DEFAULT_TARGET_HINT_TTL_MS, now = Date.now() } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  if (expectedSourceId && raw.source_id !== expectedSourceId) return null;
  if (!raw.start || !raw.end) return null;
  if (raw.ts && now - Number(raw.ts) > ttlMs) return null;
  return {
    start: String(raw.start),
    end: String(raw.end),
    shop_key: String(raw.shop_key || '').trim(),
    shop_name: String(raw.shop_name || '').trim(),
    shop_id: String(raw.shop_id || '').trim(),
    ts: Number(raw.ts || now),
  };
}

/** 从工作台目标提示及已登记店铺列表定位目标店铺，供采集条自动对齐。 */
export function findTargetHintShop(targetHint, knownShops = []) {
  if (!targetHint) return null;
  const list = Array.isArray(knownShops) ? knownShops : [];
  if (targetHint.shop_key) {
    const matched = list.find((s) => s?.shop_key === targetHint.shop_key);
    if (matched) {
      return {
        shop_key: matched.shop_key,
        shop_name: String(matched.shop_name || '').trim(),
        shop_id: String(matched.shop_id || '').trim(),
      };
    }
  }
  if (targetHint.shop_name || targetHint.shop_id) {
    return {
      shop_key: targetHint.shop_key || '',
      shop_name: targetHint.shop_name || '',
      shop_id: targetHint.shop_id || '',
    };
  }
  return null;
}

/**
 * 防止同店铺在不同页面被自动识别成两个名称（例如千牛店名 vs 万相台账号名）导致数据分裂：
 * 仅在自动识别名尚未建店、且同平台资料库已有已登记店铺时返回告警上下文。
 */
export function findSplitShopWarning({ shop, shopKnown, knownShops = [] } = {}) {
  if (shopKnown !== false) return null;
  if (!shop || shop.source !== 'dom' || !hasShopIdentity(shop)) return null;
  const list = Array.isArray(knownShops) ? knownShops.filter((s) => s?.shop_key) : [];
  if (!list.length) return null;
  return {
    detectedLabel: shop.shop_name || shop.shop_id,
    knownShops: list,
  };
}
