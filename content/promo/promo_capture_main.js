/**
 * 推广报表页 MAIN World 被动接口捕获器（可选，默认关闭）。
 *
 * 仅在用户于采集条中显式开启「接口被动捕获」后，由 Service Worker 通过 chrome.scripting 注入；
 * 开启后由用户自行在页面上翻页 / 重新查询，脚本只旁听页面自身已发起请求的 JSON 响应。
 *
 * 安全红线：
 * - 纯只读：不发起任何额外请求、不修改请求参数、不点击；
 * - 只保留去掉 query 的 URL 与响应文本（不含请求头 / Cookie）；
 * - 命中 429/403 或风控特征字时只上报信号，绝不重试或绕过。
 */

(() => {
  if (typeof window === 'undefined') return;
  if (window.__PDD_EXT_PROMO_CAPTURE__) return;
  window.__PDD_EXT_PROMO_CAPTURE__ = true;

  const TAG = '__pddExtPromo';
  const MAX_ITEMS = 40;
  const MAX_TEXT = 3 * 1024 * 1024;
  const RISK_MARKS = ['RGV587', 'FAIL_SYS_USER_VALIDATE', 'x5sec', '_____tmd_____', 'captcha', 'verify_auth_token'];
  const buffer = [];

  function stripQuery(url) {
    try {
      const u = new URL(String(url || ''), window.location.href);
      return `${u.origin}${u.pathname}`;
    } catch {
      return '';
    }
  }

  function looksJson(text) {
    const t = String(text || '').trimStart();
    return t.startsWith('{') || t.startsWith('[');
  }

  function postRisk(status, url, text) {
    window.postMessage(
      { [TAG]: 'risk', status, url: stripQuery(url), snippet: String(text || '').slice(0, 300) },
      window.location.origin,
    );
  }

  function record(url, status, text) {
    const body = String(text || '');
    if (status === 429 || status === 403 || RISK_MARKS.some((m) => body.slice(0, 4000).includes(m))) {
      postRisk(status, url, body);
    }
    if (!body || body.length > MAX_TEXT || !looksJson(body)) return;
    buffer.push({ url: stripQuery(url), status, text: body, ts: Date.now() });
    if (buffer.length > MAX_ITEMS) buffer.shift();
  }

  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function promoPassiveFetch(...args) {
      const pending = nativeFetch.apply(this, args);
      pending
        .then((resp) => {
          try {
            const url = resp.url || (args[0] && args[0].url) || String(args[0] || '');
            resp
              .clone()
              .text()
              .then((t) => record(url, resp.status, t))
              .catch(() => {});
          } catch {
            // ignore
          }
        })
        .catch(() => {});
      return pending;
    };
  }

  const XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    const nativeOpen = XHR.prototype.open;
    const nativeSend = XHR.prototype.send;
    XHR.prototype.open = function promoPassiveOpen(method, url, ...rest) {
      this.__pddExtPromoUrl = url;
      return nativeOpen.call(this, method, url, ...rest);
    };
    XHR.prototype.send = function promoPassiveSend(...args) {
      try {
        this.addEventListener('loadend', () => {
          try {
            const type = this.responseType;
            if (type && type !== 'text' && type !== 'json') return;
            const text = type === 'json' ? JSON.stringify(this.response) : this.responseText;
            record(this.responseURL || this.__pddExtPromoUrl, this.status, text);
          } catch {
            // ignore
          }
        });
      } catch {
        // ignore
      }
      return nativeSend.apply(this, args);
    };
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data[TAG] !== 'dump-request' || typeof data.nonce !== 'string') return;
    window.postMessage({ [TAG]: 'dump-response', nonce: data.nonce, captures: buffer.slice() }, window.location.origin);
  });

  window.postMessage({ [TAG]: 'ready' }, window.location.origin);
})();
