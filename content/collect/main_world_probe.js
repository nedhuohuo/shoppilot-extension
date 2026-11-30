/**
 * 淘宝/天猫商品页 MAIN World 只读探针
 *
 * 严格复刻 platforms/tb/material/scripts/{context,risk,videos}.js：
 * - 纯只读：不点按钮、不修改页面 DOM、不读取 Cookie 值、不发起写入请求；
 * - 通信安全：通过同源 window.postMessage + 一次性 nonce 校验返回结果。
 */

export const PROBE_REQ_TYPE = 'PDD_EXT_TB_PROBE_REQ';
export const PROBE_RES_TYPE = 'PDD_EXT_TB_PROBE_RES';
export const PROBE_READY_TYPE = 'PDD_EXT_TB_PROBE_READY';

export const TB_RISK_SELECTORS = Object.freeze([
  '#nc_1_wrapper',
  '.nc-container',
  '#nocaptcha',
  '.nc_wrapper',
  '.nc_scale',
  '#baxia-dialog-content',
  '.baxia-dialog',
  '#J_Punish',
  'iframe[src*="punish"]',
  'iframe[src*="captcha"]',
  'iframe[src*="_____tmd_____"]',
]);

function isSelectorVisible(doc, selector) {
  try {
    const nodes = doc.querySelectorAll(selector);
    for (const node of nodes) {
      const rect = node.getBoundingClientRect?.();
      if (rect && rect.width > 0 && rect.height > 0) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function readRiskSignals(win = globalThis.window, doc = globalThis.document) {
  const ctx = win?.__ICE_APP_CONTEXT__;
  const contextReady =
    typeof ctx === 'object' &&
    ctx !== null &&
    Boolean(ctx?.loaderData?.home?.data?.res);
  return {
    url: String(win?.location?.href || ''),
    title: String(doc?.title || ''),
    context_ready: contextReady,
    body_text: String(doc?.body?.innerText || '').slice(0, 4000),
    hit_selectors: TB_RISK_SELECTORS.filter((sel) => isSelectorVisible(doc, sel)),
  };
}

export function readContextJson(win = globalThis.window) {
  const ctx = win?.__ICE_APP_CONTEXT__;
  if (typeof ctx !== 'object' || !ctx) return null;
  if (!ctx?.loaderData?.home?.data?.res) return null;
  try {
    return JSON.stringify(ctx);
  } catch {
    return null;
  }
}

export function readVideoUrls(doc = globalThis.document) {
  const urls = new Set();
  try {
    doc.querySelectorAll('video').forEach((video) => {
      if (video.src) urls.add(video.src);
      video.querySelectorAll('source').forEach((source) => {
        if (source.src) urls.add(source.src);
      });
    });
  } catch {
    // ignore
  }
  return [...urls];
}

export function readCapturedDesc(win = globalThis.window) {
  const raw = win?.__PDD_EXT_DESC_CAPTURE__;
  return typeof raw === 'string' && raw.trim() ? raw : null;
}

export function collectPageSnapshot(win = globalThis.window, doc = globalThis.document) {
  const risk = readRiskSignals(win, doc);
  const contextJson = readContextJson(win);
  const videoUrls = readVideoUrls(doc);
  const descPayload = readCapturedDesc(win);
  return {
    risk,
    contextJson,
    videoUrls,
    descPayload,
    capturedAt: new Date().toISOString(),
  };
}

function installMainWorldListener() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  // 严禁在扩展隔离世界（Content Script）安装监听器，否则会抢先拦截 PROBE_REQ_TYPE 并读不到页面 MAIN 世界全局变量
  if (typeof chrome !== 'undefined' && chrome?.runtime?.id) return;
  if (window.__PDD_EXT_TB_PROBE_INSTALLED__) return;
  window.__PDD_EXT_TB_PROBE_INSTALLED__ = true;

  const expectedOrigin = window.location.origin;

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (expectedOrigin && expectedOrigin !== 'null' && event.origin !== expectedOrigin) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type !== PROBE_REQ_TYPE || typeof msg.nonce !== 'string' || !msg.nonce) return;

    const snapshot = collectPageSnapshot(window, document);
    window.postMessage(
      {
        type: PROBE_RES_TYPE,
        nonce: msg.nonce,
        snapshot,
      },
      expectedOrigin && expectedOrigin !== 'null' ? expectedOrigin : '*',
    );
  });

  window.postMessage(
    { type: PROBE_READY_TYPE },
    expectedOrigin && expectedOrigin !== 'null' ? expectedOrigin : '*',
  );
}

installMainWorldListener();
