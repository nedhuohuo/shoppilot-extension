/**
 * 被动风控哨兵（DOM + HTTP/URL 特征检测）
 *
 * 安全红线：
 * - 仅做被动检测与即刻上报熔断，严禁自动刷新、重试、点击滑块或尝试绕过任何风控/验证码。
 */

export const DOM_RISK_SELECTORS = Object.freeze([
  // 阿里系 / 淘宝 / 千牛 滑块与处罚弹窗
  { selector: '#nc_1_wrapper', code: 'DOM_SLIDER_NC', reason: '检测到阿里系滑块验证 (#nc_1_wrapper)' },
  { selector: '.nc-container', code: 'DOM_SLIDER_NC_CONTAINER', reason: '检测到滑块验证容器 (.nc-container)' },
  { selector: '#nocaptcha', code: 'DOM_NOCAPTCHA', reason: '检测到安全验证 (#nocaptcha)' },
  { selector: '#baxia-dialog-content', code: 'DOM_BAXIA_DIALOG', reason: '检测到霸下风控弹窗 (#baxia-dialog-content)' },
  { selector: '.baxia-dialog', code: 'DOM_BAXIA_MODAL', reason: '检测到霸下验证遮罩 (.baxia-dialog)' },
  { selector: '#sufei-dialog-content', code: 'DOM_SUFEI_DIALOG', reason: '检测到苏菲风控弹窗 (#sufei-dialog-content)' },
  { selector: '#J_Punish', code: 'DOM_PUNISH', reason: '检测到平台处罚拦截 (#J_Punish)' },

  // 拼多多验证与反爬弹窗
  { selector: '[class*="anti-content"]', code: 'DOM_PDD_ANTI_CONTENT', reason: '检测到拼多多安全校验弹窗 (anti-content)' },
  { selector: '[class*="verify-modal"]', code: 'DOM_PDD_VERIFY_MODAL', reason: '检测到拼多多验证弹窗 (verify-modal)' },
  { selector: '.pdd-captcha', code: 'DOM_PDD_CAPTCHA', reason: '检测到拼多多图形/滑块验证码 (.pdd-captcha)' },
  { selector: '#captcha-modal', code: 'DOM_CAPTCHA_MODAL', reason: '检测到验证码弹窗 (#captcha-modal)' },
  { selector: '[data-testid*="captcha"]', code: 'DOM_DATA_CAPTCHA', reason: '检测到安全验证码弹窗' },
  { selector: '[class*="slide-verify"]', code: 'DOM_SLIDE_VERIFY', reason: '检测到滑动拼图验证' },
  { selector: '.geetest_panel', code: 'DOM_GEETEST', reason: '检测到极验验证码 (.geetest_panel)' },

  // 京东 / 京麦 滑块与验证码弹窗
  { selector: '#JDJRV-wrap-loginsubmit', code: 'DOM_JD_CAPTCHA', reason: '检测到京东滑块验证 (#JDJRV-wrap-loginsubmit)' },
  { selector: '.JDJRV-bigimg', code: 'DOM_JD_SLIDER', reason: '检测到京东拼图验证 (.JDJRV-bigimg)' },
  { selector: '.JDJRV-slide-bg', code: 'DOM_JD_SLIDE_BG', reason: '检测到京东滑块条 (.JDJRV-slide-bg)' },
  { selector: '[class*="jd-captcha"]', code: 'DOM_JD_CAPTCHA_CLASS', reason: '检测到京东风控验证码' },
  { selector: '#captcha_modal', code: 'DOM_JD_CAPTCHA_MODAL', reason: '检测到验证码弹窗 (#captcha_modal)' },
]);

export const URL_RISK_PATTERNS = Object.freeze([
  { pattern: /\/punish/i, code: 'URL_PUNISH', reason: '页面命中平台风控拦截路径 (/punish)' },
  { pattern: /_____tmd_____/i, code: 'URL_TMD_CHALLENGE', reason: '页面命中风控校验路径 (_____tmd_____)' },
  { pattern: /x5sec/i, code: 'URL_X5SEC', reason: '页面命中 x5sec 安全校验' },
  { pattern: /(?:^|\/\/)login\./i, code: 'URL_LOGIN_EXPIRED', reason: '检测到跳转登录页，登录态可能已失效 (login.)' },
  { pattern: /passport\.jd\.com\/new\/login/i, code: 'URL_JD_LOGIN', reason: '检测到跳转京东登录页，登录态已失效' },
  { pattern: /mms\.pinduoduo\.com\/login/i, code: 'URL_PDD_LOGIN', reason: '检测到跳转拼多多商家登录页，登录态已失效' },
  { pattern: /sec\.taobao\.com/i, code: 'URL_TB_SEC', reason: '页面跳转至淘宝安全中心 (sec.taobao.com)' },
]);

export const HTTP_BODY_RISK_PATTERNS = Object.freeze([
  { pattern: /x5sec/i, code: 'HTTP_X5SEC', reason: '接口响应命中 x5sec 安全挑战' },
  { pattern: /RGV587/i, code: 'HTTP_RGV587', reason: '接口响应命中 RGV587 风控拦截' },
  { pattern: /FAIL_SYS_USER_VALIDATE/i, code: 'HTTP_USER_VALIDATE', reason: '接口响应要求人工验证 (FAIL_SYS_USER_VALIDATE)' },
  { pattern: /_____tmd_____/i, code: 'HTTP_TMD', reason: '接口响应命中 _____tmd_____ 校验' },
  { pattern: /\/punish/i, code: 'HTTP_PUNISH', reason: '接口响应重定向至 /punish 风控页' },
  { pattern: /verify_auth_token|captcha_required|need_verify|SLIDER_VERIFY/i, code: 'HTTP_VERIFY_REQUIRED', reason: '接口响应要求安全验证' },
]);

function isElementVisible(el, win) {
  if (!el) return false;
  if (el.hidden === true) return false;
  const inlineDisplay = el.style?.display;
  const inlineVisibility = el.style?.visibility;
  if (inlineDisplay === 'none' || inlineVisibility === 'hidden') {
    return false;
  }
  const attrHidden = typeof el.getAttribute === 'function' ? el.getAttribute('aria-hidden') : null;
  if (attrHidden === 'true') return false;

  if (win && typeof win.getComputedStyle === 'function') {
    try {
      const style = win.getComputedStyle(el);
      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
        return false;
      }
    } catch {
      // ignore in non-browser/mock environments
    }
  }
  return true;
}

/**
 * 纯函数：检测页面 DOM 与 URL 是否存在风控/验证码/处罚/登录失效信号。
 */
export function detectDomRisk(doc, url = '') {
  const currentUrl = String(url || doc?.location?.href || '');

  for (const rule of URL_RISK_PATTERNS) {
    if (rule.pattern.test(currentUrl)) {
      return {
        hit: true,
        source: 'url',
        code: rule.code,
        reason: rule.reason,
        signal: rule.pattern.source,
        url: currentUrl,
      };
    }
  }

  if (!doc || typeof doc.querySelector !== 'function') {
    return { hit: false };
  }

  const win = doc.defaultView || null;
  for (const rule of DOM_RISK_SELECTORS) {
    let matched = null;
    try {
      matched = doc.querySelector(rule.selector);
    } catch {
      matched = null;
    }
    if (matched && isElementVisible(matched, win)) {
      return {
        hit: true,
        source: 'dom',
        code: rule.code,
        reason: rule.reason,
        signal: rule.selector,
        url: currentUrl,
      };
    }
  }

  // 检查内嵌验证码 iframe（如 baxia / punish / captcha / login）
  if (typeof doc.querySelectorAll === 'function') {
    const iframes = doc.querySelectorAll('iframe') || [];
    for (const frame of iframes) {
      if (!isElementVisible(frame, win)) continue;
      const src = String(frame.getAttribute?.('src') || frame.src || '');
      if (!src) continue;
      if (/\/punish|_____tmd_____|x5sec|baxia|captcha|nocaptcha|sec\.taobao\.com/i.test(src)) {
        return {
          hit: true,
          source: 'dom_iframe',
          code: 'DOM_RISK_IFRAME',
          reason: `检测到风控验证弹窗 iframe (${src.slice(0, 64)})`,
          signal: src,
          url: currentUrl,
        };
      }
    }
  }

  return { hit: false };
}

/**
 * 纯函数：检测 HTTP 状态码、请求/跳转 URL 或响应片段中的风控特征。
 */
export function detectHttpRisk(status, url = '', bodySnippet = '') {
  const statusCode = Number(status || 0);
  const urlStr = String(url || '');
  const bodyStr = String(bodySnippet || '');

  if (statusCode === 429) {
    return {
      hit: true,
      source: 'http_status',
      code: 'HTTP_429_RATE_LIMIT',
      reason: '接口返回 HTTP 429 频率限制，已立即熔断暂停',
      status: 429,
      signal: '429',
      url: urlStr,
    };
  }
  if (statusCode === 403) {
    return {
      hit: true,
      source: 'http_status',
      code: 'HTTP_403_FORBIDDEN',
      reason: '接口返回 HTTP 403 访问拦截，已立即熔断暂停',
      status: 403,
      signal: '403',
      url: urlStr,
    };
  }

  for (const rule of URL_RISK_PATTERNS) {
    if (rule.pattern.test(urlStr)) {
      return {
        hit: true,
        source: 'http_url',
        code: rule.code,
        reason: rule.reason,
        status: statusCode,
        signal: rule.pattern.source,
        url: urlStr,
      };
    }
  }

  for (const rule of HTTP_BODY_RISK_PATTERNS) {
    if (rule.pattern.test(bodyStr)) {
      return {
        hit: true,
        source: 'http_body',
        code: rule.code,
        reason: rule.reason,
        status: statusCode,
        signal: rule.pattern.source,
        url: urlStr,
      };
    }
  }

  return { hit: false };
}

/**
 * 启动被动风控哨兵：
 * - 监听 DOM 变更（MutationObserver）与被动 HTTP 风控事件（CustomEvent）
 * - 任意命中立即回调 onRiskHit(hit)，绝不刷新页面或发起重试
 */
export function startRiskSentinel({
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
  onRiskHit = () => {},
  pollUrlIntervalMs = 1500,
} = {}) {
  let stopped = false;
  let triggered = false;
  let lastHit = null;
  let debounceTimer = null;
  let pollTimer = null;
  let observer = null;

  const notifyHit = (hit) => {
    if (stopped || !hit?.hit || triggered) return;
    triggered = true;
    lastHit = hit;
    try {
      onRiskHit(hit);
    } catch {
      // 防止回调异常影响哨兵状态
    }
  };

  const checkNow = () => {
    if (stopped) return { hit: false };
    const url = win?.location?.href || doc?.location?.href || '';
    const result = detectDomRisk(doc, url);
    if (result.hit) {
      notifyHit(result);
    }
    return result;
  };

  const scheduleCheck = () => {
    if (stopped || triggered) return;
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      checkNow();
    }, 80);
  };

  const onPassiveHttpEvent = (event) => {
    if (stopped || triggered) return;
    const detail = event?.detail || {};
    const hit = detectHttpRisk(detail.status, detail.url, detail.bodySnippet || detail.body || '');
    if (hit.hit) {
      notifyHit(hit);
    }
  };

  const onUrlEvent = () => {
    checkNow();
  };

  // 立即执行一次只读基线检查
  checkNow();

  // DOM MutationObserver
  const ObserverCtor = win?.MutationObserver || globalThis.MutationObserver;
  const targetRoot = doc?.documentElement || doc?.body;
  if (ObserverCtor && targetRoot) {
    try {
      observer = new ObserverCtor(() => {
        scheduleCheck();
      });
      observer.observe(targetRoot, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'src'],
      });
    } catch {
      observer = null;
    }
  }

  // 被动监听来自页面/主世界探针的 HTTP 风控事件与路由变更
  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('ext:http-risk', onPassiveHttpEvent);
    win.addEventListener('pdd-ext-risk-signal', onPassiveHttpEvent);
    win.addEventListener('hashchange', onUrlEvent);
    win.addEventListener('popstate', onUrlEvent);
  }

  if (pollUrlIntervalMs > 0 && win?.location) {
    let lastHref = String(win.location.href || '');
    pollTimer = setInterval(() => {
      if (stopped || triggered) return;
      const curHref = String(win.location?.href || '');
      if (curHref !== lastHref) {
        lastHref = curHref;
        checkNow();
      }
    }, pollUrlIntervalMs);
  }

  return {
    checkNow,
    reportHttpResponse(status, url, bodySnippet) {
      const hit = detectHttpRisk(status, url, bodySnippet);
      if (hit.hit) notifyHit(hit);
      return hit;
    },
    isTriggered() {
      return triggered;
    },
    getLastHit() {
      return lastHit;
    },
    reset() {
      triggered = false;
      lastHit = null;
    },
    stop() {
      stopped = true;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (observer) {
        try { observer.disconnect(); } catch { /* ignore */ }
        observer = null;
      }
      if (win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('ext:http-risk', onPassiveHttpEvent);
        win.removeEventListener('pdd-ext-risk-signal', onPassiveHttpEvent);
        win.removeEventListener('hashchange', onUrlEvent);
        win.removeEventListener('popstate', onUrlEvent);
      }
    },
  };
}
