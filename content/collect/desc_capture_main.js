/**
 * 淘宝/天猫商品页与详情 H5 页 MAIN World 只读捕获器（document_start 注入）
 *
 * 背景：
 * 1. 新版天猫/淘宝 PC 商品页（detail.tmall.com / item.taobao.com）在首屏加载后会自动发起
 *    `mtop.taobao.detail.getdesc` JSONP 请求；同页被动捕获可直接复用，0 次额外淘宝请求、免开后台标签页。
 * 2. 若商品页尚未触发或 layout 为空，回退后台打开 `pcADescUrl`（market.m.taobao.com/app/detail-project/desc/...），
 *    同样由本脚本被动捕获页面自身的 `mtop.taobao.detail.getdesc` JSONP 响应。
 *
 * 安全红线：
 * - 纯只读：不发起任何额外请求、不点击、不修改页面 DOM；
 * - 仅在页面自身插入 getdesc JSONP <script> 时包装其回调，把响应 JSON 文本写入 window.__PDD_EXT_DESC_CAPTURE__；
 * - 不读取 Cookie、不接触扩展配对 Token。
 */

(() => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__PDD_EXT_DESC_HOOK_INSTALLED__) return;
  window.__PDD_EXT_DESC_HOOK_INSTALLED__ = true;
  window.__PDD_EXT_DESC_CAPTURE__ = null;

  const API_MARK = 'mtop.taobao.detail.getdesc';
  const RISK_MARKS = ['RGV587_ERROR', 'FAIL_SYS_USER_VALIDATE', 'x5secdata', '_____tmd_____', '被挤爆啦'];
  const wrapped = new Set();
  let capturedFinal = false;

  function hasLayout(resp) {
    return Array.isArray(resp?.data?.components?.layout) && resp.data.components.layout.length > 0;
  }

  function hasRisk(text) {
    return RISK_MARKS.some((mark) => text.includes(mark));
  }

  function store(resp) {
    if (capturedFinal) return;
    let text = '';
    try {
      text = JSON.stringify(resp);
    } catch {
      return;
    }
    if (!text) return;
    const finalHit = hasLayout(resp) || hasRisk(text);
    if (!window.__PDD_EXT_DESC_CAPTURE__ || finalHit) {
      window.__PDD_EXT_DESC_CAPTURE__ = text;
    }
    if (finalHit) {
      capturedFinal = true;
    }
  }

  function wrapCallback(name) {
    if (!name || wrapped.has(name)) return;
    const original = window[name];
    if (typeof original !== 'function') return;
    wrapped.add(name);
    window[name] = function capturedJsonpCallback(...args) {
      store(args[0]);
      return original.apply(this, args);
    };
  }

  function inspectScript(node) {
    if (!node || node.tagName !== 'SCRIPT') return;
    const src = String(node.src || node.getAttribute?.('src') || '');
    if (!src.includes(API_MARK)) return;
    try {
      const callback = new URL(src, window.location.href).searchParams.get('callback');
      wrapCallback(callback);
    } catch {
      // ignore malformed src
    }
  }

  // 检查注入瞬间已挂载的 script 节点
  try {
    document.querySelectorAll('script').forEach(inspectScript);
  } catch {
    // ignore
  }

  // MutationObserver 回调为微任务，必然早于外链 JSONP 脚本下载完成后的执行时机
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        inspectScript(node);
      }
    }
  });
  observer.observe(document, { childList: true, subtree: true });

  // 捕获到完整 layout/风控后立即释放；商品页最长观察 120s（兼容懒加载），详情 H5 页最长 30s
  const isDescHost = window.location?.hostname === 'market.m.taobao.com';
  const stopAt = Date.now() + (isDescHost ? 30000 : 120000);
  const timer = setInterval(() => {
    if (capturedFinal || Date.now() > stopAt) {
      observer.disconnect();
      clearInterval(timer);
    }
  }, 500);
})();
