/**
 * 商品首张主图（封面）解析与缩略图 Blob URL 缓存加载器
 *
 * 供 Side Panel 与 Dashboard 商品列表复用，避免重复请求同一张主图原件。
 */

export const COVER_THUMB_WIDTH = 120;

export function resolveProductCoverSha256(product) {
  const direct = String(product?.cover_sha256 || '').trim();
  if (direct) return direct;
  if (!Array.isArray(product?.assets) || product.assets.length === 0) return '';
  const active = product.assets
    .filter((a) => a && a.disposition !== 'exclude' && String(a.sha256 || '').trim())
    .sort((a, b) => Number(a.position ?? a.ordinal ?? 0) - Number(b.position ?? b.ordinal ?? 0));
  const firstMain = active.find((a) => a.role === 'main');
  if (firstMain) return String(firstMain.sha256).trim();
  const first3x4 = active.find((a) => a.role === 'main_3x4');
  return first3x4 ? String(first3x4.sha256).trim() : '';
}

export function createCoverThumbLoader({
  fetchFile = null,
  createObjectUrl = (blob) => URL.createObjectURL(blob),
  revokeObjectUrl = (url) => URL.revokeObjectURL(url),
  cache = new Map(),
  thumbWidth = COVER_THUMB_WIDTH,
} = {}) {
  function getCached(sha256) {
    const key = String(sha256 || '').trim();
    if (!key) return '';
    const entry = cache.get(key);
    return typeof entry === 'string' ? entry : '';
  }

  async function load(sha256) {
    const key = String(sha256 || '').trim();
    if (!key || typeof fetchFile !== 'function') return '';
    if (cache.has(key)) return cache.get(key);

    const promise = Promise.resolve()
      .then(() => fetchFile(key, thumbWidth))
      .then((res) => {
        if (typeof res === 'string' && res.trim()) {
          cache.set(key, res.trim());
          return res.trim();
        }
        const file = res && typeof res === 'object' && 'ok' in res ? (res.ok ? res.data : null) : res;
        if (!file?.base64) {
          cache.delete(key);
          return '';
        }
        const bin = atob(file.base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) {
          bytes[i] = bin.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: file.contentType || 'image/jpeg' });
        const blobUrl = createObjectUrl(blob);
        if (!blobUrl) {
          cache.delete(key);
          return '';
        }
        cache.set(key, blobUrl);
        return blobUrl;
      })
      .catch(() => {
        cache.delete(key);
        return '';
      });

    cache.set(key, promise);
    return promise;
  }

  function revokeAll() {
    for (const val of cache.values()) {
      if (typeof val === 'string' && val.startsWith('blob:')) {
        try {
          revokeObjectUrl(val);
        } catch {
          // ignore
        }
      }
    }
    cache.clear();
  }

  return { getCached, load, revokeAll };
}
