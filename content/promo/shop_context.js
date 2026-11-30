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
