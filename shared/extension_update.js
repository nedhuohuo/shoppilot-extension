/**
 * 浏览器扩展内部版本比对与更新下载纯辅助模块（零 innerHTML、零直接 fetch）。
 */

const VERSION_RE = /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){0,3}$/;

export function parseExtensionVersion(version) {
  const clean = String(version || '').trim();
  if (!clean || !VERSION_RE.test(clean)) return null;
  const parts = clean.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n) || n < 0 || n > 65535)) return null;
  return parts;
}

export function compareExtensionVersions(left, right) {
  const a = parseExtensionVersion(left);
  const b = parseExtensionVersion(right);
  if (!a || !b) return 0;
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av < bv) return -1;
    if (av > bv) return 1;
  }
  return 0;
}

export function evaluateExtensionUpdate(localVersion, remotePayload, { extensionId = '', checkedAt = '' } = {}) {
  const cleanLocal = String(localVersion || '').trim();
  const body =
    remotePayload && typeof remotePayload === 'object' && remotePayload.ok === true && 'data' in remotePayload
      ? remotePayload.data
      : remotePayload;

  const latest =
    body && typeof body === 'object'
      ? body.latest && typeof body.latest === 'object'
        ? body.latest
        : body.version
          ? body
          : null
      : null;

  if (!latest || !latest.version) {
    return {
      available: false,
      localVersion: cleanLocal,
      remoteVersion: '',
      hasUpdate: false,
      forceUpdate: false,
      latest: null,
      extensionId: String(extensionId || ''),
      checkedAt: checkedAt || new Date().toISOString(),
    };
  }

  const remoteVersion = String(latest.version || '').trim();
  const minVersion = String(latest.min_version || '').trim();
  const computedHasUpdate =
    Boolean(parseExtensionVersion(cleanLocal) && parseExtensionVersion(remoteVersion)) &&
    compareExtensionVersions(cleanLocal, remoteVersion) < 0;
  const computedForceUpdate =
    Boolean(minVersion && parseExtensionVersion(cleanLocal) && parseExtensionVersion(minVersion)) &&
    compareExtensionVersions(cleanLocal, minVersion) < 0;

  return {
    available: true,
    localVersion: cleanLocal,
    remoteVersion,
    hasUpdate: typeof body?.has_update === 'boolean' ? body.has_update : computedHasUpdate,
    forceUpdate: typeof body?.force_update === 'boolean' ? body.force_update : computedForceUpdate,
    latest: {
      version: remoteVersion,
      name: String(latest.name || 'ShopPilot 商翼工作台'),
      filename: String(latest.filename || `shoppilot-extension-v${remoteVersion}.zip`),
      sha256: String(latest.sha256 || ''),
      size_bytes: Number(latest.size_bytes || 0),
      file_count: Number(latest.file_count || 0),
      extension_id: String(latest.extension_id || ''),
      has_fixed_key: Boolean(latest.has_fixed_key || latest.extension_id),
      changelog: String(latest.changelog || ''),
      min_version: minVersion,
      published_at: String(latest.published_at || ''),
    },
    extensionId: String(extensionId || latest.extension_id || ''),
    checkedAt: checkedAt || new Date().toISOString(),
  };
}

export function formatReleaseSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export function triggerBase64FileDownload({ base64, filename = 'shoppilot-extension.zip', contentType = 'application/zip' }) {
  if (!base64 || typeof document === 'undefined') {
    throw new Error('缺少可下载的更新包数据');
  }
  const binary = atob(String(base64).replace(/^data:[^;]+;base64,/, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: contentType || 'application/zip' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename || 'shoppilot-extension.zip';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }, 4000);
}
