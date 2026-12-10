/**
 * 本地伴随服务 HTTP / SSE / 二进制通信客户端（仅运行于 Background Service Worker）
 *
 * 安全约束：
 * - X-Ext-Token 仅由 Service Worker 读取并附着于本地 /api/ext/v1/* 请求头；
 * - 绝不向任何 Content Script 或第三方网页暴露该 Token。
 */

import {
  DEFAULT_BRIDGE_URL,
  bridgeOriginPattern,
  isLoopbackBridgeUrl,
  normalizeBridgeUrl,
} from '../shared/protocol.js';

export { bridgeOriginPattern, isLoopbackBridgeUrl, normalizeBridgeUrl };

export class BridgeError extends Error {
  constructor(message, { status = 0, code = 'BRIDGE_ERROR', payload = null } = {}) {
    super(message);
    this.name = 'BridgeError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export function buildBridgeHeaders({
  token = '',
  sessionToken = '',
  contentType = 'application/json',
  accept = 'application/json',
  extra = {},
} = {}) {
  const headers = { ...extra };
  if (accept) headers.Accept = accept;
  if (contentType) headers['Content-Type'] = contentType;
  const cleanSession = String(sessionToken || '').trim();
  const cleanToken = String(token || '').trim();
  if (cleanSession) {
    headers.Authorization = `Bearer ${cleanSession}`;
  } else if (cleanToken) {
    headers['X-Ext-Token'] = cleanToken;
  }
  return headers;
}

export function buildQueryString(query) {
  if (!query || typeof query !== 'object') return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const encoded = params.toString();
  return encoded ? `?${encoded}` : '';
}

/**
 * 增量解析 SSE 文本流：按空行（\n\n 或 \r\n\r\n）切分完整事件，保留未闭合尾巴到 remainder。
 */
export function parseSseChunk(buffer) {
  const normalized = String(buffer || '').replace(/\r\n/g, '\n');
  const blocks = normalized.split('\n\n');
  const remainder = blocks.pop() ?? '';
  const events = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    let eventName = 'message';
    let id = null;
    const dataLines = [];

    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue; // keepalive / comment
      const colonIdx = line.indexOf(':');
      const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
      let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
      if (value.startsWith(' ')) value = value.slice(1);

      if (field === 'event') {
        eventName = value || 'message';
      } else if (field === 'data') {
        dataLines.push(value);
      } else if (field === 'id') {
        id = value;
      }
    }

    if (dataLines.length === 0) continue;
    const rawData = dataLines.join('\n');
    let parsedData = rawData;
    try {
      parsedData = JSON.parse(rawData);
    } catch {
      // 保留纯文本数据
    }
    events.push({
      event: eventName,
      id,
      rawData,
      data: parsedData,
    });
  }

  return { events, remainder };
}

export function arrayBufferToBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  const chunkSize = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

export function base64ToUint8Array(base64) {
  const clean = String(base64 || '').replace(/^data:[^;]+;base64,/, '');
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(clean, 'base64'));
  }
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function parseFilenameFromDisposition(headerValue) {
  if (!headerValue) return '';
  const utf8Match = headerValue.match(/filename\*=UTF-8''([^;\s]+)/i);
  if (utf8Match) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const plainMatch = headerValue.match(/filename="?([^";]+)"?/i);
  return plainMatch ? plainMatch[1] : '';
}

export function createBridgeClient({
  getConfig,
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  async function resolveConfig(overrides = null) {
    const cfg = (typeof getConfig === 'function' ? await getConfig() : {}) || {};
    const hasUrlOverride =
      overrides && typeof overrides.bridgeUrl === 'string' && overrides.bridgeUrl.trim() !== '';
    const hasTokenOverride = overrides && typeof overrides.bridgeToken === 'string';
    const hasSessionOverride = overrides && typeof overrides.sessionToken === 'string';
    return {
      bridgeUrl: normalizeBridgeUrl(hasUrlOverride ? overrides.bridgeUrl : cfg.bridgeUrl),
      bridgeToken: String(hasTokenOverride ? overrides.bridgeToken : cfg.bridgeToken || '').trim(),
      sessionToken: String(hasSessionOverride ? overrides.sessionToken : cfg.sessionToken || '').trim(),
    };
  }

  async function requestJson(path, { method = 'GET', query, body, signal, overrides } = {}) {
    const { bridgeUrl, bridgeToken, sessionToken } = await resolveConfig(overrides);
    const url = `${bridgeUrl}${path}${buildQueryString(query)}`;
    const hasBody = body !== undefined && method !== 'GET' && method !== 'HEAD';
    const headers = buildBridgeHeaders({
      token: bridgeToken,
      sessionToken,
      contentType: hasBody ? 'application/json' : '',
      accept: 'application/json',
    });

    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body: hasBody ? JSON.stringify(body) : undefined,
        signal,
      });
    } catch (error) {
      throw new BridgeError(`无法连接核心服务 (${bridgeUrl}): ${error?.message || error}`, {
        status: 0,
        code: 'NETWORK_UNREACHABLE',
      });
    }

    const text = await response.text();
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { raw: text };
      }
    }

    if (!response.ok) {
      const msg =
        payload?.error ||
        payload?.message ||
        payload?.detail ||
        `本地服务返回 HTTP ${response.status}`;
      throw new BridgeError(String(msg), {
        status: response.status,
        code: payload?.code || `HTTP_${response.status}`,
        payload,
      });
    }
    return payload;
  }

  async function requestBinaryBase64(path, { query, signal } = {}) {
    const { bridgeUrl, bridgeToken, sessionToken } = await resolveConfig();
    const url = `${bridgeUrl}${path}${buildQueryString(query)}`;
    const headers = buildBridgeHeaders({
      token: bridgeToken,
      sessionToken,
      contentType: '',
      accept: '*/*',
    });

    let response;
    try {
      response = await fetchImpl(url, { method: 'GET', headers, signal });
    } catch (error) {
      throw new BridgeError(`拉取素材文件失败: ${error?.message || error}`, {
        status: 0,
        code: 'NETWORK_UNREACHABLE',
      });
    }

    if (!response.ok) {
      throw new BridgeError(`素材文件获取失败 (HTTP ${response.status})`, {
        status: response.status,
        code: `HTTP_${response.status}`,
      });
    }

    const buf = await response.arrayBuffer();
    const contentType = response.headers?.get?.('content-type') || 'application/octet-stream';
    const disposition = response.headers?.get?.('content-disposition') || '';
    const xName = response.headers?.get?.('x-asset-filename') || '';
    let decodedXName = '';
    if (xName) {
      try { decodedXName = decodeURIComponent(xName); } catch { decodedXName = xName; }
    }
    const filename = parseFilenameFromDisposition(disposition) || decodedXName || 'asset.bin';
    return {
      base64: arrayBufferToBase64(buf),
      contentType,
      filename,
      size: buf.byteLength,
    };
  }

  async function uploadMultipart(path, { fileBase64, filename, contentType, fields = {}, signal } = {}) {
    const { bridgeUrl, bridgeToken, sessionToken } = await resolveConfig();
    const url = `${bridgeUrl}${path}`;
    const form = new FormData();
    for (const [key, val] of Object.entries(fields || {})) {
      if (val !== undefined && val !== null) {
        form.append(key, String(val));
      }
    }
    if (fileBase64) {
      const bytes = base64ToUint8Array(fileBase64);
      const blob = new Blob([bytes], { type: contentType || 'application/octet-stream' });
      form.append('file', blob, filename || 'upload.bin');
    }

    const headers = buildBridgeHeaders({
      token: bridgeToken,
      sessionToken,
      contentType: '',
      accept: 'application/json',
    });

    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: form,
        signal,
      });
    } catch (error) {
      throw new BridgeError(`补充素材上传失败: ${error?.message || error}`, {
        status: 0,
        code: 'NETWORK_UNREACHABLE',
      });
    }

    const text = await response.text();
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { raw: text };
      }
    }
    if (!response.ok) {
      throw new BridgeError(payload?.error || payload?.message || `上传失败 (HTTP ${response.status})`, {
        status: response.status,
        code: payload?.code || `HTTP_${response.status}`,
        payload,
      });
    }
    return payload;
  }

  async function subscribeSse(path, { method = 'GET', body = null, onEvent, onError, onClose, signal } = {}) {
    const { bridgeUrl, bridgeToken, sessionToken } = await resolveConfig();
    const url = `${bridgeUrl}${path}`;
    const hasBody = body !== undefined && body !== null && method !== 'GET';
    const headers = buildBridgeHeaders({
      token: bridgeToken,
      sessionToken,
      contentType: hasBody ? 'application/json' : '',
      accept: 'text/event-stream',
    });

    const fetchInit = { method, headers, signal };
    if (hasBody) {
      fetchInit.body = typeof body === 'string' ? body : JSON.stringify(body);
    }

    let response;
    try {
      response = await fetchImpl(url, fetchInit);
    } catch (error) {
      if (signal?.aborted) return;
      onError?.(error);
      throw error;
    }

    if (!response.ok || !response.body) {
      let detail = `SSE 订阅失败 (HTTP ${response.status})`;
      try {
        const rawErr = await response.text();
        if (rawErr) {
          const parsed = JSON.parse(rawErr);
          if (parsed?.error || parsed?.message) detail = String(parsed.error || parsed.message);
        }
      } catch {
        // ignore
      }
      const err = new BridgeError(detail, {
        status: response.status,
        code: `HTTP_${response.status}`,
      });
      onError?.(err);
      throw err;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const { events, remainder } = parseSseChunk(buffer);
        buffer = remainder;
        for (const evt of events) {
          onEvent?.(evt);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        const { events } = parseSseChunk(`${buffer}\n\n`);
        for (const evt of events) {
          onEvent?.(evt);
        }
      }
      onClose?.();
    } catch (error) {
      if (!signal?.aborted) {
        onError?.(error);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }
  }

  return {
    resolveConfig,
    requestJson,
    requestBinaryBase64,
    uploadMultipart,
    subscribeSse,
  };
}
